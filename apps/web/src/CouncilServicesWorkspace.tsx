import { DateInput } from './DateInput';
import { LicenceDashboard, DriverLicencesList, PhotoIdCards, LicensingFees } from './DriverLicences';
import { BusinessNames, LiquorLicences, RegistryFees } from './RegistersBl';
import { WcEmployers, WcClaims, WcDue, WcRates } from './WorkersComp';
import { EnterpriseOutlet, TradeAccounts, EnterpriseOrders, EnterprisePrices } from './EnterpriseSales';
import { Lighterage, AirportMovements, RadioAdvertising, EnterpriseRates } from './EnterpriseServices';
import { VehicleDashboard, VehicleRegistry, RegistrationsDue, NumberPlates, VehicleFees } from './MotorVehicles';
import { LandTitlesDashboard, LandTitlesRegister, LandDealings, LandTitleSearches, LandTitleFees } from './LandTitles';
import { useEffect, useState } from 'react';
import { api } from './api';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, type GridCol, type GridAction } from './DataGrid';
import { Drawer } from './Drawer';
import { RequiredMark, useDialogForm } from './Dialog';
import { CustomerTypeahead, type CustomerPick } from './CustomerTypeahead';
import { KpiTiles, ShortcutGrid, type KpiTile } from './DashKit';
import { fmtDate, fmtMoney, useFlash, StatusChip } from './ui';
import './styles/screens/council-services.css';

/* =============================================================================
 * UTILITIES, REGISTRY & ENTERPRISES, THE STAFF SCREENS (14 November, Changes
 * for Claude v4; narrowed and renamed 15 November).
 *
 * The services a council runs that no other module handles: utility accounts,
 * registry and licensing, and council trading enterprises (see
 * apps/api/src/council-services). No council is named on the menu.
 *
 *   Dashboard            what is waiting, live, due for renewal, booked today
 *   Utility Accounts     the records of each group, opened to approve or
 *   Registry & Licensing decline, suspend, renew, take a reading
 *   Council Enterprises
 *   All Records          every record, whatever its group
 *   Due for Renewal      licences and cards ending in the next 30 days
 *   Billing Runs         (Processing) one invoice per account for a period
 *   Service Types        (Setup and Maintenance) the catalogue, and confirming
 *   Service Packs        (Setup and Maintenance) load the service pack, and see
 *                        which services other modules already handle
 *
 * A type is used only once the council has confirmed it: its fee, its term and
 * the rule it relies on are the council's to state.
 * ===========================================================================*/
export const MODULE_TITLE = 'Utilities, Registry & Enterprises';
/** The three menu groups, each the services of one category (the API holds the
 *  same list in council-packs.ts SERVICE_GROUPS). */
export const SERVICE_GROUP_TABS = [
  { key: 'utilities', label: 'Utility Accounts', category: 'Utilities', blurb: 'Electricity, telephone and internet: new accounts, changes, notices, solar, contractors and rebates. Accounts are billed each period in a Billing Run from the meter readings taken on each account.',
    registers: [] as Array<{ tab: string; label: string; sub: string }> },
  { key: 'registry', label: 'Registry & Licensing', category: 'Registry and licensing', blurb: 'Registrations, licences and lodgements made with the council as registry. Driver licences, photo cards, vehicles, business names, liquor licences, workers compensation and land titles each have a register of their own, opened from the cards below.',
    registers: [
      { tab: 'licences', label: 'Driver Licences', sub: 'Tests, licence classes, demerit points and cards' },
      { tab: 'photocards', label: 'Photo Identity Cards', sub: 'Issue and replace photo identity cards' },
      { tab: 'vehicles', label: 'Vehicle Registry', sub: 'Register, inspect, renew and transfer vehicles' },
      { tab: 'biznames', label: 'Business Names', sub: 'Register, renew and lapse business names' },
      { tab: 'liquor', label: 'Liquor Licences', sub: 'Licences, nominees, conditions and inspections' },
      { tab: 'wcemployers', label: 'Workers Comp Employers', sub: 'Employer policies, wage declarations and claims' },
      { tab: 'titles', label: 'Land Titles Register', sub: 'Titles, dealings, searches and lost titles' },
    ] },
  { key: 'enterprises', label: 'Council Enterprises', category: 'Council enterprises', blurb: 'The council\u2019s trading businesses. Rock sales and plant hire are lodged here; the bonded store, timber, cargo, the airport and radio each have a screen of their own, opened from the cards below.',
    registers: [
      { tab: 'bonded', label: 'Bonded Liquor Store', sub: 'Stock, trade accounts and monthly statements' },
      { tab: 'timber', label: 'Treated Timber Plant', sub: 'Treated timber stock and orders for collection' },
      { tab: 'entaccounts', label: 'Trade Accounts', sub: 'Open and manage trade accounts' },
      { tab: 'lighterage', label: 'Lighterage', sub: 'Ship calls and cargo consignments' },
      { tab: 'airport', label: 'Airport Movements', sub: 'Landings and parking charges' },
      { tab: 'radio', label: 'Radio Advertising', sub: 'Advertising bookings and scripts' },
    ] },
];
export const COUNCIL_SERVICE_TABS = [
  { key: 'dashboard', label: 'Dashboard' },
  ...SERVICE_GROUP_TABS.map((g) => ({ key: g.key, label: g.label })),
  { key: 'records', label: 'All Records' },
  { key: 'licences', label: 'Driver Licences' },
  { key: 'photocards', label: 'Photo Identity Cards' },
  { key: 'biznames', label: 'Business Names' },
  { key: 'liquor', label: 'Liquor Licences' },
  { key: 'wcemployers', label: 'Workers Comp Employers' },
  { key: 'wcclaims', label: 'Workers Comp Claims' },
  { key: 'wcdue', label: 'Wage Declarations Due' },
  { key: 'bonded', label: 'Bonded Liquor Store' },
  { key: 'timber', label: 'Treated Timber Plant' },
  { key: 'entaccounts', label: 'Trade Accounts' },
  { key: 'entorders', label: 'Orders for Collection' },
  { key: 'lighterage', label: 'Lighterage' },
  { key: 'airport', label: 'Airport Movements' },
  { key: 'radio', label: 'Radio Advertising' },
  { key: 'vehicles', label: 'Vehicle Registry' },
  { key: 'mvdue', label: 'Registrations Due' },
  { key: 'titles', label: 'Land Titles Register' },
  { key: 'dealings', label: 'Land Dealings' },
  { key: 'searches', label: 'Title Searches' },
  { key: 'due', label: 'Due for Renewal' },
  { key: 'runs', label: 'Billing Runs' },
  { key: 'types', label: 'Service Types' },
  { key: 'packs', label: 'Service Packs' },
  { key: 'ltfees', label: 'Land Title Fees' },
  { key: 'plates', label: 'Number Plates' },
  { key: 'mvfees', label: 'Vehicle Fees' },
  { key: 'dlfees', label: 'Licensing Fees' },
  { key: 'regfees', label: 'Registry Fees' },
  { key: 'wcrates', label: 'Workers Comp Rates' },
  { key: 'entprices', label: 'Enterprise Price Lists' },
  { key: 'entrates', label: 'Enterprise Rates' },
];
const KIND_LABEL: Record<string, string> = { licence: 'Licence or registration', account: 'Billed account', booking: 'Booking', membership: 'Membership or card', request: 'One-off application or notice' };
/** The order the cards are shown in: the accounts first, the one-off applications last. */
const KIND_ORDER: Record<string, number> = { account: 0, licence: 1, booking: 2, membership: 3, request: 4 };
const STATUS_TONE: Record<string, string> = { applied: 'var(--lg-warning)', active: 'var(--lg-success)', suspended: 'var(--lg-red-550)', expired: 'var(--lg-grey-550)', cancelled: 'var(--lg-grey-550)', declined: 'var(--lg-red-550)', completed: 'var(--lg-info)' };
const statusLabel = (s: string, kind?: string) => (s === 'applied' ? 'Waiting for a decision' : kind === 'request' && s === 'active' ? 'Approved, being actioned' : kind === 'request' && s === 'completed' ? 'Done' : s.charAt(0).toUpperCase() + s.slice(1));
/** What a service costs, said in a line (the same words the resident app uses). */
function priceLine(t: any): string {
  const per = t.billingCycle ? ({ monthly: 'a month', quarterly: 'a quarter', half_yearly: 'every six months', annual: 'a year' } as Record<string, string>)[t.billingCycle] || '' : '';
  const parts: string[] = [];
  const byUnit = t.unitRate != null && Number(t.unitRate) > 0;
  if (t.kind === 'booking' && byUnit) parts.push(`${fmtMoney(t.unitRate)} a ${t.unitLabel || 'unit'}`);
  else {
    if (t.feeAmount != null && Number(t.feeAmount) > 0) parts.push(`${fmtMoney(t.feeAmount)}${per ? ` ${per}` : ''}`);
    if (byUnit) parts.push(`${fmtMoney(t.unitRate)} a ${t.unitLabel || 'unit'}`);
  }
  if (!parts.length) parts.push(t.confirmed ? 'No fee' : 'Fee not set yet');
  if (t.termMonths) parts.push(`lasts ${t.termMonths} months`);
  return parts.join(' · ');
}

export function CouncilServicesWorkspace({ tab = 'dashboard', canEdit, canConfig, canBill, canRegister = false, onNavTab }: { tab?: string; canEdit: boolean; canConfig: boolean; canBill: boolean; canRegister?: boolean; onNavTab?: (t: string) => void }) {
  const [t, setT] = useState(tab);
  useEffect(() => { setT(tab); }, [tab]);
  const go = (k: string) => { setT(k); onNavTab?.(k); };
  const label = (COUNCIL_SERVICE_TABS.find((x) => x.key === t) || COUNCIL_SERVICE_TABS[0]).label;
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader(MODULE_TITLE, label)} />
      <div className="lg-p-5">
        {t === 'dashboard' && <Dashboard onGo={go} />}
        {SERVICE_GROUP_TABS.map((g) => t === g.key && <Records key={g.key} canEdit={canEdit} canBill={canBill} group={g} canConfig={canConfig} onSetup={go} />)}
        {t === 'records' && <Records canEdit={canEdit} canBill={canBill} />}
        {t === 'titles' && <><LandTitlesDashboard onGo={go} /><div className="lg-mt-4"><LandTitlesRegister canEdit={canEdit} canRegister={canRegister} /></div></>}
        {t === 'dealings' && <LandDealings canEdit={canEdit} canRegister={canRegister} />}
        {t === 'searches' && <LandTitleSearches canEdit={canEdit} />}
        {t === 'ltfees' && <LandTitleFees canConfig={canConfig} />}
        {t === 'vehicles' && <><VehicleDashboard onGo={go} /><div className="lg-mt-4"><VehicleRegistry canEdit={canEdit} /></div></>}
        {t === 'mvdue' && <RegistrationsDue />}
        {t === 'plates' && <NumberPlates canConfig={canConfig} />}
        {t === 'mvfees' && <VehicleFees canConfig={canConfig} />}
        {t === 'licences' && <><LicenceDashboard onGo={go} /><div className="lg-mt-4"><DriverLicencesList canEdit={canEdit} canRegister={canRegister} /></div></>}
        {t === 'photocards' && <PhotoIdCards canEdit={canEdit} />}
        {t === 'dlfees' && <LicensingFees canConfig={canConfig} />}
        {t === 'biznames' && <BusinessNames canEdit={canEdit} canRegister={canRegister} />}
        {t === 'liquor' && <LiquorLicences canEdit={canEdit} canRegister={canRegister} />}
        {t === 'regfees' && <RegistryFees canConfig={canConfig} />}
        {t === 'wcemployers' && <WcEmployers canEdit={canEdit} canRegister={canRegister} />}
        {t === 'wcclaims' && <WcClaims canEdit={canEdit} canRegister={canRegister} />}
        {t === 'wcdue' && <WcDue />}
        {t === 'wcrates' && <WcRates canConfig={canConfig} />}
        {t === 'bonded' && <EnterpriseOutlet outlet="bonded_store" canEdit={canEdit} />}
        {t === 'timber' && <EnterpriseOutlet outlet="timber_plant" canEdit={canEdit} />}
        {t === 'entaccounts' && <TradeAccounts canEdit={canEdit} canRegister={canRegister} />}
        {t === 'entorders' && <EnterpriseOrders canEdit={canEdit} />}
        {t === 'entprices' && <EnterprisePrices canConfig={canConfig} />}
        {t === 'lighterage' && <Lighterage canEdit={canEdit} />}
        {t === 'airport' && <AirportMovements canEdit={canEdit} />}
        {t === 'radio' && <RadioAdvertising canEdit={canEdit} canRegister={canRegister} />}
        {t === 'entrates' && <EnterpriseRates canConfig={canConfig} />}
        {t === 'due' && <Records canEdit={canEdit} canBill={canBill} dueOnly />}
        {t === 'runs' && <Runs canBill={canBill} />}
        {t === 'types' && <Types canConfig={canConfig} />}
        {t === 'packs' && <Packs canConfig={canConfig} onTypes={() => go('types')} />}
      </div>
    </div>
  );
}

function Dashboard({ onGo }: { onGo: (t: string) => void }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.csvcDashboard().then(setD).catch((e: any) => setErr(String(e?.message || e))); }, []);
  const tiles: KpiTile[] = d ? [
    { label: 'Waiting for a decision', value: d.applied, onClick: () => onGo('records'), severity: d.applied > 0 ? 'warn' : undefined },
    { label: 'Live services', value: d.active, onClick: () => onGo('records'), severity: 'good' },
    { label: 'Due for renewal in 30 days', value: d.dueForRenewal, onClick: () => onGo('due'), severity: d.dueForRenewal > 0 ? 'warn' : undefined },
    { label: 'Booked for today', value: d.bookedToday, onClick: () => onGo('records') },
    { label: 'Service types', value: d.types, onClick: () => onGo('types') },
    { label: 'Types the council has not confirmed', value: d.unconfirmedTypes, onClick: () => onGo('types'), severity: d.unconfirmedTypes > 0 ? 'crit' : 'good' },
  ] : [];
  return (
    <div>
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      {!d ? <div className="lg-text-muted">{err ? 'Not loaded.' : 'Loading…'}</div> : <>
        <KpiTiles items={tiles} />
        <p className="lg-fs-md lg-mt-3 lg-mb-0"><b>To lodge an application for a customer</b>, open Utility Accounts, Registry & Licensing or Council Enterprises: each starts with a card for every service it offers, with a button to lodge it.</p>
        {d.types === 0 && <div className="lg-banner lg-mt-3" role="status">No services are set up yet. Load the service pack under Service Packs, or add a service under Service Types.</div>}
        <div className="lg-mt-4">
          <ShortcutGrid items={[
            ...SERVICE_GROUP_TABS.map((g) => ({ label: g.label, icon: 'list-check', onClick: () => onGo(g.key) })),
            { label: 'All Records', icon: 'list-check', onClick: () => onGo('records') },
            { label: 'Due for Renewal', icon: 'clock', onClick: () => onGo('due') },
            { label: 'Billing Runs', icon: 'invoice', onClick: () => onGo('runs') },
            { label: 'Service Types', icon: 'file', onClick: () => onGo('types') },
            { label: 'Service Packs', icon: 'folder', onClick: () => onGo('packs') },
          ]} />
        </div>
      </>}
    </div>
  );
}

// ---- records -------------------------------------------------------------------
type ServiceGroup = (typeof SERVICE_GROUP_TABS)[number];
function Records({ canEdit, canBill, dueOnly, group, canConfig = false, onSetup }: { canEdit: boolean; canBill: boolean; dueOnly?: boolean; group?: ServiceGroup; canConfig?: boolean; onSetup?: (tab: string) => void }) {
  const [rows, setRows] = useState<any[]>([]);
  const [types, setTypes] = useState<any[]>([]);
  const [typeId, setTypeId] = useState(''); const [status, setStatus] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [view, setView] = useState<string | null>(null);
  const [create, setCreate] = useState<false | string>(false);
  const [packLeft, setPackLeft] = useState(0);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => (dueOnly ? api.csvcDue(30) : api.csvcRecords({ typeId: typeId || undefined, status: status || undefined, group: group?.key }))
    .then((r: any[]) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e?.message || e)); setRows([]); });
  useEffect(() => { load(); }, [typeId, status, dueOnly, group?.key]); // eslint-disable-line react-hooks/exhaustive-deps
  // In a group, only that group's services are offered to filter by or lodge.
  useEffect(() => { api.csvcTypes().then((r: any[]) => setTypes(group ? r.filter((x) => x.category === group.category) : r)).catch(() => setTypes([])); }, [group?.key]); // eslint-disable-line react-hooks/exhaustive-deps
  // How many of the pack's services for this group are not loaded yet, so the
  // button to add them is offered only when there is something to add.
  useEffect(() => { if (!group) return; api.csvcPacks().then((ps: any[]) => setPackLeft(ps.reduce((n, p) => n + (p.names || []).filter((x: any) => x.category === group.category && !x.loaded).length, 0))).catch(() => setPackLeft(0)); }, [group?.key]); // eslint-disable-line react-hooks/exhaustive-deps
  const ready = types.filter((x) => x.isActive && x.confirmed);
  const hasKind = (k: string) => (group ? types.some((x) => x.kind === k) : true);
  const cols: GridCol[] = [
    { key: 'reference', label: 'Reference' },
    { key: 'typeName', label: 'Service' },
    { key: 'customer', label: 'Customer' },
    { key: 'status', label: 'Status', render: (r) => <StatusChip label={statusLabel(r.status, r.kind)} color={STATUS_TONE[r.status] || 'var(--lg-grey-550)'} />, value: (r) => statusLabel(r.status, r.kind) },
    { key: 'startsOn', label: 'From', render: (r) => fmtDate(r.startsOn) },
    { key: 'expiresOn', label: 'Until', render: (r) => fmtDate(r.expiresOn), defaultHidden: !dueOnly && !hasKind('licence') && !hasKind('membership') },
    { key: 'bookedFor', label: 'Booked for', render: (r) => fmtDate(r.bookedFor), defaultHidden: dueOnly || !hasKind('booking') },
    { key: 'invoiceBalance', label: 'Owing', align: 'right', render: (r) => (r.invoiceBalance == null ? '' : fmtMoney(r.invoiceBalance)), value: (r) => Number(r.invoiceBalance) || 0 },
    { key: 'createdAt', label: 'Lodged', render: (r) => fmtDate(r.createdAt) },
  ];
  const actions: GridAction[] = [{ label: 'Open', onClick: (r) => setView(r.id) }];
  return (<>
    {flashRegion}
    {group && <p className="lg-fs-md lg-mt-0">{group.blurb}</p>}
    {/* 29: how to apply, first. A card for every service this group offers,
        each with its own button to lodge it, then the registers that live on
        their own screens. */}
    {group && (types.length > 0 || group.registers.length > 0) && (
      <section className="lg-csvc-hub" aria-label={`Apply or lodge: ${group.label}`}>
        <div className="lg-csvc-hub__head"><h2 className="lg-csvc-hub__title">Apply or lodge</h2>
          {canEdit && ready.length > 0 && <span className="lg-fs-md lg-text-muted">Choose the service, then the customer. A resident can apply for the same services in the resident app.</span>}</div>
        {types.length > 0 && <div className="lg-csvc-hub__grid">
          {[...types].sort((a, b) => (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9) || String(a.name).localeCompare(String(b.name))).map((x) => {
            const ok = x.isActive && x.confirmed;
            return (
              <div key={x.id} className="lg-csvc-card">
                <div className="lg-csvc-card__top"><div><div className="lg-csvc-card__name">{x.name}</div><div className="lg-csvc-card__kind">{KIND_LABEL[x.kind] || x.kind}{x.residentOnline ? ' · in the resident app' : ''}</div></div>
                  {ok ? <StatusChip label="Ready" color="var(--lg-success)" /> : <StatusChip label={x.isActive ? 'Not confirmed' : 'Switched off'} color={x.isActive ? 'var(--lg-warning)' : 'var(--lg-grey-550)'} />}</div>
                {x.description && <div className="lg-csvc-card__desc" title={x.description}>{x.description}</div>}
                <div className="lg-csvc-card__price">{priceLine(x)}</div>
                <div className="lg-csvc-card__foot">
                  {ok && canEdit && <button className="lg-btn" onClick={() => setCreate(x.id)}>Lodge for a customer</button>}
                  {!ok && canConfig && onSetup && <button className="lg-btn--ghost lg-btn--sm" onClick={() => onSetup('types')}>Set the fee and confirm</button>}
                  {!ok && !canConfig && <span className="lg-fs-sm lg-text-muted">An administrator confirms it under Service Types before it can be lodged.</span>}
                  {ok && !canEdit && <span className="lg-fs-sm lg-text-muted">Open records below.</span>}
                </div>
              </div>
            );
          })}
        </div>}
        {group.registers.length > 0 && onSetup && <>
          <div className="lg-csvc-section">Registers with a screen of their own</div>
          <div className="lg-csvc-hub__grid">
            {group.registers.map((g) => (
              <div key={g.tab} className="lg-csvc-card lg-csvc-card--register">
                <div className="lg-csvc-card__name">{g.label}</div>
                <div className="lg-csvc-card__desc">{g.sub}</div>
                <div className="lg-csvc-card__foot"><button className="lg-btn--ghost lg-btn--sm" onClick={() => onSetup(g.tab)}>Open {g.label}</button></div>
              </div>
            ))}
          </div>
        </>}
      </section>
    )}
    {/* 25: nothing to choose until the council has set the services up. Say so, and where. */}
    {group && ready.length === 0 && (
      <div className="lg-banner lg-mb-3" role="status">
        <b>No services are ready to lodge here yet.</b> {types.length === 0
          ? 'Each service is added once, from the service pack or by hand, then given its fee and rules and confirmed.'
          : `${types.length} ${types.length === 1 ? 'service is' : 'services are'} added and waiting for the council to set the fee and confirm ${types.length === 1 ? 'it' : 'them'}.`}
        {canConfig && onSetup && <span className="lg-flex lg-gap-2 lg-mt-2">
          {packLeft > 0 && <button className="lg-btn" onClick={() => onSetup('packs')}>Add {packLeft} {packLeft === 1 ? 'service' : 'services'} from the pack</button>}
          {types.length > 0 && <button className="lg-btn--ghost lg-btn--sm" onClick={() => onSetup('types')}>Set fees and confirm, under Service Types</button>}
        </span>}
        {!canConfig && <> Ask an administrator to set them up under Setup and Maintenance, Service Types.</>}
      </div>
    )}
    {group && <h2 className="lg-csvc-hub__title lg-mb-2">Records</h2>}
    {!dueOnly && (
      <div className="lg-flex lg-gap-3 lg-wrap lg-mb-3">
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md">Service
          <select className="lg-input lg-m-0" value={typeId} onChange={(e) => setTypeId(e.target.value)}>
            <option value="">Every service</option>
            {types.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select></label>
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md">Status
          <select className="lg-input lg-m-0" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Every status</option>
            {['applied', 'active', 'suspended', 'expired', 'cancelled', 'declined', 'completed'].map((s) => <option key={s} value={s}>{statusLabel(s)}</option>)}
          </select></label>
      </div>
    )}
    {dueOnly && <p className="lg-fs-md lg-mt-0">Licences and memberships ending in the next 30 days, the soonest first. Open one to renew it: the renewal starts the day after this one ends and raises the fee for the new term.</p>}
    <DataGrid gridId={dueOnly ? 'csvc-due' : group ? `csvc-${group.key}` : 'csvc-records'} columns={cols} rows={rows} error={err} actions={actions} onRowClick={(r) => setView(r.id)}
      createLabel={canEdit && !dueOnly && (!group || ready.length > 0) ? 'Lodge for a customer' : undefined} onCreate={canEdit && !dueOnly && (!group || ready.length > 0) ? () => setCreate('') : undefined}
      empty={<div className="lg-text-muted">{dueOnly ? 'Nothing is due for renewal in the next 30 days.' : group ? `Nothing lodged under ${group.label} yet. Lodge one from a card above, or a resident applies in the app.` : 'Nothing lodged yet.'}</div>} />
    {create !== false && <RecordForm types={types.filter((x) => x.isActive)} initialTypeId={create || undefined} onClose={() => setCreate(false)} onSaved={(m) => { setCreate(false); setFlash(m); load(); }} />}
    {view && <RecordView id={view} canEdit={canEdit} canBill={canBill} onClose={() => setView(null)} onChanged={(m) => { if (m) setFlash(m); load(); }} />}
  </>);
}

/** The questions a type asks, drawn as a form. */
function DetailFields({ fields, value, onChange, form }: { fields: any[]; value: Record<string, any>; onChange: (v: Record<string, any>) => void; form: ReturnType<typeof useDialogForm> }) {
  return (<>{(fields || []).map((f: any) => {
    const v = value[f.key] ?? '';
    const props = f.required ? form.require(`d_${f.key}`, f.label, v === '' ? '' : String(v)) : { id: form.id(`d_${f.key}`) };
    return (
      <div key={f.key} className="lg-mb-3">
        <label className="lg-label" htmlFor={form.id(`d_${f.key}`)}>{f.label}{f.required && <RequiredMark />}</label>
        {f.type === 'select' ? (
          <select {...props} className="lg-input" value={v} onChange={(e) => onChange({ ...value, [f.key]: e.target.value })}>
            <option value="">Choose…</option>{(f.options || []).map((o: string) => <option key={o} value={o}>{o}</option>)}
          </select>
        ) : f.type === 'yesno' ? (
          <select {...props} className="lg-input" value={v} onChange={(e) => onChange({ ...value, [f.key]: e.target.value })}>
            <option value="">Choose…</option><option value="Yes">Yes</option><option value="No">No</option>
          </select>
        ) : f.type === 'textarea' ? (
          <textarea {...props} className="lg-input" value={v} onChange={(e) => onChange({ ...value, [f.key]: e.target.value })} />
        ) : (
          <input {...props} className="lg-input" type={f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : 'text'} value={v} onChange={(e) => onChange({ ...value, [f.key]: e.target.value })} />
        )}
      </div>
    );
  })}</>);
}

function RecordForm({ types, initialTypeId, onClose, onSaved }: { types: any[]; initialTypeId?: string; onClose: () => void; onSaved: (m: string) => void }) {
  const form = useDialogForm();
  const [typeId, setTypeId] = useState(initialTypeId || '');
  const [cust, setCust] = useState<CustomerPick | null>(null);
  const [details, setDetails] = useState<Record<string, any>>({});
  const [bookedFor, setBookedFor] = useState(''); const [quantity, setQuantity] = useState('1'); const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const t = types.find((x) => x.id === typeId);
  async function save() {
    setBusy(true);
    try {
      const r: any = await api.csvcCreateRecord({ typeId, customerId: cust?.customerId, details, bookedFor: bookedFor || undefined, quantity: t?.kind === 'booking' ? quantity : undefined, notes: notes || undefined });
      onSaved(`${r.reference} lodged${r.status === 'active' ? ' and live' : ', waiting for a decision'}.`);
    } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); }
  }
  return (
    <Drawer title={t ? `Lodge: ${t.name}` : 'Lodge a service for a customer'} onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Lodging…' : 'Lodge'}</button></>}>
      {form.banner}
      <label className="lg-label" htmlFor={form.id('type')}>Service<RequiredMark /></label>
      <select {...form.require('type', 'Service', typeId)} className="lg-input" value={typeId} onChange={(e) => { setTypeId(e.target.value); setDetails({}); }}>
        <option value="">{types.length ? 'Choose a service…' : 'No services are set up yet'}</option>
        {types.map((x) => <option key={x.id} value={x.id} disabled={!x.confirmed}>{x.name}{x.confirmed ? '' : ' (not confirmed yet)'}</option>)}
      </select>
      {!types.length && <div className="lg-hint lg-mt-2">The council has not set up any services to lodge. An administrator adds them under Setup and Maintenance, Service Packs or Service Types, then confirms each one.</div>}
      {t && !t.confirmed && <div className="lg-err lg-mt-2" role="alert">This service has not been confirmed by the council yet, so nothing can be lodged against it.</div>}
      {t?.description && <p className="lg-fs-md lg-text-muted">{t.description}</p>}
      {t && <div className="lg-fs-md lg-mb-2"><b>{priceLine(t)}</b>{t.requiresApproval ? '. An officer decides it once lodged.' : '. It is live as soon as it is lodged.'}</div>}
      {t?.documentsNote && <div className="lg-banner lg-mb-2" role="note">{t.documentsNote}</div>}
      <label className="lg-label lg-mt-3">Customer<RequiredMark /></label>
      <span hidden {...form.require('cust', 'Customer', cust?.customerId || '')} />
      <CustomerTypeahead value={cust} onChange={setCust} placeholder="Search customers by name, ID, email or mobile…" />
      {t?.kind === 'booking' && (<div className="lg-flex lg-gap-3 lg-mt-3">
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('date')}>Date<RequiredMark /></label><DateInput {...form.require('date', 'Date', bookedFor)} type="date" className="lg-input" value={bookedFor} onChange={(e) => setBookedFor(e.target.value)} /></div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('qty')}>{t.unitLabel ? `Number of ${t.unitLabel}s` : 'Quantity'}<RequiredMark /></label><input {...form.require('qty', 'Quantity', quantity)} type="number" min={1} className="lg-input" value={quantity} onChange={(e) => setQuantity(e.target.value)} /></div>
      </div>)}
      {t && <div className="lg-mt-3"><DetailFields fields={t.fields} value={details} onChange={setDetails} form={form} /></div>}
      {t && <><label className="lg-label">Notes for the council (not shown to the customer)</label><textarea className="lg-input" value={notes} onChange={(e) => setNotes(e.target.value)} /></>}
    </Drawer>
  );
}

function RecordView({ id, canEdit, canBill, onClose, onChanged }: { id: string; canEdit: boolean; canBill: boolean; onClose: () => void; onChanged: (m?: string) => void }) {
  const [r, setR] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [reading, setReading] = useState(''); const [readOn, setReadOn] = useState('');
  const load = () => api.csvcRecord(id).then(setR).catch((e: any) => setErr(String(e?.message || e)));
  useEffect(() => { load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = async (fn: () => Promise<any>, msg: string) => {
    setBusy(true); setErr(null);
    try { await fn(); await load(); onChanged(msg); } catch (e: any) { setErr(String(e?.message || e)); } finally { setBusy(false); }
  };
  return (
    <Drawer title={r ? `${r.typeName} ${r.reference}` : 'Service record'} width={720} onClose={onClose}
      footer={<button className="lg-btn--ghost" onClick={onClose}>Close</button>}>
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      {!r ? <div className="lg-text-muted">Loading…</div> : <>
        <div className="lg-mb-3"><StatusChip label={statusLabel(r.status, r.kind)} color={STATUS_TONE[r.status] || 'var(--lg-grey-550)'} /> <span className="lg-fs-md lg-text-muted">{KIND_LABEL[r.kind] || r.kind} · lodged by {r.lodgedBy === 'resident' ? 'the customer in the app' : 'staff'} on {fmtDate(r.createdAt)}</span></div>
        <table className="lg-table lg-table--plain lg-csvc-answers"><tbody>
          <tr><th>Customer</th><td>{r.customer}</td></tr>
          {r.address && <tr><th>Property</th><td>{r.address}</td></tr>}
          {r.startsOn && <tr><th>From</th><td>{fmtDate(r.startsOn)}</td></tr>}
          {r.expiresOn && <tr><th>Until</th><td>{fmtDate(r.expiresOn)}</td></tr>}
          {r.bookedFor && <tr><th>Booked for</th><td>{fmtDate(r.bookedFor)}{r.quantity != null ? ` · ${r.quantity}` : ''}</td></tr>}
          {Object.entries(r.details || {}).map(([k, v]) => <tr key={k}><th>{(r.fieldLabels || {})[k] || k}</th><td>{/^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? fmtDate(String(v)) : String(v)}</td></tr>)}
          {r.invoiceNumber && <tr><th>Fee invoice</th><td>{r.invoiceNumber} · {fmtMoney(r.invoiceTotal)} · {Number(r.invoiceBalance) > 0.005 ? `${fmtMoney(r.invoiceBalance)} owing` : 'paid'}</td></tr>}
          {r.decisionNote && <tr><th>Decision note</th><td>{r.decisionNote}</td></tr>}
          {r.notes && <tr><th>Council notes</th><td>{r.notes}</td></tr>}
        </tbody></table>
        {canEdit && r.status === 'applied' && (
          <div className="lg-mt-4">
            <label className="lg-label">Note (required to decline; the customer is told)</label>
            <textarea className="lg-input" value={note} onChange={(e) => setNote(e.target.value)} />
            <div className="lg-flex lg-gap-2 lg-mt-2">
              <button className="lg-btn" disabled={busy} onClick={() => act(() => api.csvcDecide(id, { decision: 'approve', note: note || undefined }), `${r.reference} approved.`)}>Approve</button>
              <button className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.csvcDecide(id, { decision: 'decline', note }), `${r.reference} declined.`)}>Decline</button>
            </div>
          </div>
        )}
        {canEdit && r.status !== 'applied' && (
          <div className="lg-flex lg-gap-2 lg-wrap lg-mt-4">
            {r.status === 'active' && <button className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.csvcStatus(id, { status: 'suspended' }), `${r.reference} suspended.`)}>Suspend</button>}
            {r.status === 'suspended' && <button className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.csvcStatus(id, { status: 'active' }), `${r.reference} restored.`)}>Restore</button>}
            {r.status === 'active' && (r.kind === 'booking' || r.kind === 'request') && <button className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.csvcStatus(id, { status: 'completed' }), `${r.reference} completed.`)}>Mark completed</button>}
            {['active', 'suspended'].includes(r.status) && <button className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.csvcStatus(id, { status: 'cancelled' }), `${r.reference} cancelled.`)}>Cancel</button>}
            {['active', 'expired'].includes(r.status) && ['licence', 'membership'].includes(r.kind) && r.expiresOn && <button className="lg-btn" disabled={busy} onClick={() => act(() => api.csvcRenew(id), 'Renewed for the next term.')}>Renew</button>}
            {canBill && !r.feeInvoiceId && r.status === 'active' && r.kind !== 'account' && <button className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.csvcFee(id), 'Fee raised on the customer’s account.')}>Raise the fee</button>}
          </div>
        )}
        {r.kind === 'account' && (<>
          <h3 className="lg-mt-4">Readings</h3>
          {canEdit && r.status === 'active' && <div className="lg-flex lg-gap-2 lg-items-end lg-mb-2">
            <div><label className="lg-label">Read on</label><DateInput type="date" className="lg-input" value={readOn} onChange={(e) => setReadOn(e.target.value)} /></div>
            <div><label className="lg-label">Reading</label><input type="number" className="lg-input" value={reading} onChange={(e) => setReading(e.target.value)} /></div>
            <button className="lg-btn--ghost" disabled={busy} onClick={() => (reading.trim() ? act(() => api.csvcReading(id, { readOn: readOn || undefined, reading }), 'Reading saved.') : setErr('Type the reading on the meter first, then press Add the reading.'))}>Add the reading</button>
          </div>}
          {(r.readings || []).length === 0 ? <div className="lg-text-muted lg-fs-md">No readings yet.</div> : (
            <table className="lg-table lg-table--plain"><thead><tr><th>Read on</th><th className="lg-text-right">Reading</th><th className="lg-text-right">Used</th><th>Billed</th></tr></thead>
              <tbody>{r.readings.map((x: any) => <tr key={x.id}><td>{fmtDate(x.readOn)}</td><td className="lg-text-right">{x.reading}</td><td className="lg-text-right">{x.usage}</td><td>{x.billed ? 'Yes' : 'Not yet'}</td></tr>)}</tbody></table>)}
          <h3 className="lg-mt-4">Charges</h3>
          {(r.charges || []).length === 0 ? <div className="lg-text-muted lg-fs-md">Not billed yet.</div> : (
            <table className="lg-table lg-table--plain"><thead><tr><th>Period</th><th>Invoice</th><th className="lg-text-right">Amount</th></tr></thead>
              <tbody>{r.charges.map((x: any) => <tr key={x.id}><td>{fmtDate(x.periodFrom)} to {fmtDate(x.periodTo)}</td><td>{x.invoiceNumber || ''}</td><td className="lg-text-right">{fmtMoney(x.amount)}</td></tr>)}</tbody></table>)}
        </>)}
      </>}
    </Drawer>
  );
}

// ---- billing runs (Processing) ----------------------------------------------------
function Runs({ canBill }: { canBill: boolean }) {
  const [types, setTypes] = useState<any[]>([]);
  const [runs, setRuns] = useState<any[]>([]);
  const [typeId, setTypeId] = useState(''); const [from, setFrom] = useState(''); const [to, setTo] = useState('');
  const [preview, setPreview] = useState<any>(null);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => { api.csvcRuns().then(setRuns).catch((e: any) => setErr(String(e?.message || e))); };
  useEffect(() => { api.csvcTypes().then((ts: any[]) => setTypes(ts.filter((x) => x.kind === 'account'))).catch(() => setTypes([])); load(); }, []);
  const doPreview = async () => { setBusy(true); setErr(null); try { setPreview(await api.csvcPreviewRun({ typeId, periodFrom: from, periodTo: to })); } catch (e: any) { setErr(String(e?.message || e)); setPreview(null); } finally { setBusy(false); } };
  const doRun = async () => { setBusy(true); setErr(null); try { const r: any = await api.csvcRun({ typeId, periodFrom: from, periodTo: to }); setFlash(`${r.accounts} account${r.accounts === 1 ? '' : 's'} billed, ${fmtMoney(r.total)} in all.`); setPreview(null); load(); } catch (e: any) { setErr(String(e?.message || e)); } finally { setBusy(false); } };
  // A legitimate disabled state, said in the button's title: there is nothing to bill.
  const canBillNow = !!preview && preview.type.confirmed && preview.lines.length > 0;
  return (<>
    {flashRegion}
    <p className="lg-fs-md lg-mt-0">Bill one account service for one period: the charge for the period, plus each unit used since the last bill from the readings. Preview first; each account then gets one invoice on its customer’s account, and a service is billed for a period once.</p>
    {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
    <div className="lg-flex lg-gap-3 lg-wrap lg-items-end lg-mb-3">
      <div><label className="lg-label" htmlFor={form.id('svc')}>Account service<RequiredMark /></label><select {...form.require('svc', 'Account service', typeId)} className="lg-input" value={typeId} onChange={(e) => { setTypeId(e.target.value); setPreview(null); }}><option value="">Choose…</option>{types.map((x) => <option key={x.id} value={x.id}>{x.name}{x.confirmed ? '' : ' (not confirmed)'}</option>)}</select></div>
      <div><label className="lg-label" htmlFor={form.id('from')}>From<RequiredMark /></label><DateInput {...form.require('from', 'From', from)} type="date" className="lg-input" value={from} onChange={(e) => { setFrom(e.target.value); setPreview(null); }} /></div>
      <div><label className="lg-label" htmlFor={form.id('to')}>To<RequiredMark /></label><DateInput {...form.require('to', 'To', to)} type="date" className="lg-input" value={to} onChange={(e) => { setTo(e.target.value); setPreview(null); }} /></div>
      <button {...form.saveButton(doPreview, { busy })} className="lg-btn--ghost">Preview the run</button>
      {form.whyDisabled}
    </div>
    {form.banner}
    {preview && <div className="lg-mb-4">
      <table className="lg-table lg-table--plain"><thead><tr><th>Account</th><th>Customer</th><th className="lg-text-right">Used</th><th className="lg-text-right">Charge for the period</th><th className="lg-text-right">Usage charge</th><th className="lg-text-right">Total</th></tr></thead>
        <tbody>{preview.lines.map((l: any) => <tr key={l.recordId}><td>{l.reference}</td><td>{l.customer}</td><td className="lg-text-right">{l.usage} {preview.type.unitLabel || ''}</td><td className="lg-text-right">{fmtMoney(l.supply)}</td><td className="lg-text-right">{fmtMoney(l.usageCharge)}</td><td className="lg-text-right">{fmtMoney(l.amount)}</td></tr>)}
          <tr className="lg-fw-700"><td colSpan={5}>{preview.lines.length} account{preview.lines.length === 1 ? '' : 's'}</td><td className="lg-text-right">{fmtMoney(preview.total)}</td></tr></tbody></table>
      {!preview.type.confirmed && <div className="lg-err lg-mt-2" role="alert">This service has not been confirmed by the council, so it cannot be billed.</div>}
      {canBill && <button className="lg-btn lg-mt-2" title={canBillNow ? undefined : 'Nothing can be billed for this preview: the service is not confirmed, or no account has anything to charge.'} disabled={busy || !canBillNow} onClick={doRun}>{busy ? 'Billing…' : `Bill ${preview.lines.length} account${preview.lines.length === 1 ? '' : 's'}`}</button>}
    </div>}
    <h3>Runs so far</h3>
    {runs.length === 0 ? <div className="lg-text-muted lg-fs-md">No billing runs yet.</div> : (
      <table className="lg-table lg-table--plain"><thead><tr><th>Service</th><th>Period</th><th className="lg-text-right">Accounts</th><th className="lg-text-right">Total</th><th>Run on</th></tr></thead>
        <tbody>{runs.map((x) => <tr key={x.id}><td>{x.typeName}</td><td>{fmtDate(x.periodFrom)} to {fmtDate(x.periodTo)}</td><td className="lg-text-right">{x.records}</td><td className="lg-text-right">{fmtMoney(x.total)}</td><td>{fmtDate(x.runAt)}</td></tr>)}</tbody></table>)}
  </>);
}

// ---- service types (Setup and Maintenance) ------------------------------------------
function Types({ canConfig }: { canConfig: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [edit, setEdit] = useState<any | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.csvcTypes().then((r: any[]) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e?.message || e)); setRows([]); });
  useEffect(() => { load(); }, []);
  const confirmType = async (x: any) => { try { await api.csvcConfirmType(x.id); setFlash(`${x.name} confirmed. It can now be lodged${x.residentOnline ? ', and is offered in the resident app' : ''}.`); load(); } catch (e: any) { setErr(String(e?.message || e)); } };
  const cols: GridCol[] = [
    { key: 'name', label: 'Service' }, { key: 'category', label: 'Menu group', render: (r) => SERVICE_GROUP_TABS.find((g) => g.category === r.category)?.label || r.category || 'Other', value: (r) => SERVICE_GROUP_TABS.find((g) => g.category === r.category)?.label || r.category || 'Other' },
    { key: 'kind', label: 'Kind', render: (r) => KIND_LABEL[r.kind] || r.kind },
    { key: 'feeAmount', label: 'Charge', align: 'right', render: (r) => priceLine(r), value: (r) => Number(r.feeAmount) || 0 },
    { key: 'residentOnline', label: 'In the app', render: (r) => (r.residentOnline ? 'Yes' : 'No') },
    { key: 'confirmed', label: 'Confirmed by the council', render: (r) => (r.confirmed ? <StatusChip label="Confirmed" color="var(--lg-success)" /> : <StatusChip label="Awaiting the council’s check" color="var(--lg-warning)" />), value: (r) => (r.confirmed ? 'Confirmed' : 'Awaiting') },
    { key: 'isActive', label: 'Offered', render: (r) => (r.isActive ? 'Yes' : 'No'), value: (r) => (r.isActive ? 'Yes' : 'No') },
    { key: 'pack', label: 'From the service pack', render: (r) => (r.pack ? 'Yes' : ''), defaultHidden: true },
    { key: 'openRecords', label: 'Open records', align: 'right' },
  ];
  const actions: GridAction[] = canConfig ? [
    { label: 'Edit', onClick: (r) => setEdit(r) },
    { label: 'Confirm the fee, term and rules', onClick: (r) => confirmType(r), hide: (r) => r.confirmed },
  ] : [];
  return (<>
    {flashRegion}
    <p className="lg-fs-md lg-mt-0">Each service is used only once the council has confirmed it: its fee, its term and the rule it relies on are the council’s to state. Changing the fee or the term of a confirmed service clears the confirmation until it is checked again.</p>
    <DataGrid gridId="csvc-types" columns={cols} rows={rows} error={err} actions={actions} onRowClick={canConfig ? (r) => setEdit(r) : undefined}
      createLabel={canConfig ? 'Add a service' : undefined} onCreate={canConfig ? () => setEdit({ kind: 'licence', requiresApproval: true, fields: [], isActive: true, feeTaxable: true, numberPrefix: 'CS' }) : undefined}
      empty={<div className="lg-text-muted">No services yet. Load the service pack under Service Packs, or add one here.</div>} />
    {edit && <TypeForm type={edit} onClose={() => setEdit(null)} onSaved={(m) => { setEdit(null); setFlash(m); load(); }} />}
  </>);
}

function TypeForm({ type, onClose, onSaved }: { type: any; onClose: () => void; onSaved: (m: string) => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...type, fields: [...(type.fields || [])] });
  const [busy, setBusy] = useState(false);
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  const setField = (i: number, patch: any) => setF((p: any) => ({ ...p, fields: p.fields.map((x: any, j: number) => (j === i ? { ...x, ...patch } : x)) }));
  async function save() {
    setBusy(true);
    try {
      const body = { ...f, fields: (f.fields || []).map((x: any) => ({ ...x, options: x.type === 'select' ? String(x.optionsText ?? (x.options || []).join(', ')).split(',').map((o: string) => o.trim()).filter(Boolean) : undefined })) };
      const r: any = f.id ? await api.csvcUpdateType(f.id, body) : await api.csvcCreateType(body);
      onSaved(`${f.name} saved.${r.confirmationCleared ? ' Its fee or term changed, so it needs confirming again before it is used.' : ''}`);
    } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); }
  }
  return (
    <Drawer title={f.id ? `Service: ${type.name}` : 'Add a service'} width={760} onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving…' : 'Save'}</button></>}>
      {form.banner}
      {f.checkNote && <div className="lg-banner lg-mb-3" role="note"><b>What the council confirms:</b> {f.checkNote}</div>}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-2"><label className="lg-label" htmlFor={form.id('name')}>Name<RequiredMark /></label><input {...form.require('name', 'Name', f.name || '')} className="lg-input" value={f.name || ''} onChange={(e) => set('name', e.target.value)} /></div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('code')}>Code<RequiredMark /></label><input {...form.require('code', 'Code', f.code || '')} className="lg-input" value={f.code || ''} onChange={(e) => set('code', e.target.value)} /></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('cat')}>Menu group</label>
          <select id={form.id('cat')} className="lg-input" value={f.category || ''} onChange={(e) => set('category', e.target.value)}>
            <option value="">Other (shown under All Records)</option>
            {SERVICE_GROUP_TABS.map((g) => <option key={g.key} value={g.category}>{g.label}</option>)}
            {f.category && !SERVICE_GROUP_TABS.some((g) => g.category === f.category) && <option value={f.category}>{f.category}</option>}
          </select></div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('kind')}>Kind<RequiredMark /></label>
          <select {...form.require('kind', 'Kind', f.kind || '')} className="lg-input" value={f.kind || ''} onChange={(e) => set('kind', e.target.value)}>{Object.entries(KIND_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
        <div className="lg-flex-1"><label className="lg-label">Reference prefix</label><input className="lg-input" value={f.numberPrefix || ''} onChange={(e) => set('numberPrefix', e.target.value)} /></div>
      </div>
      <label className="lg-label">What it is</label><textarea className="lg-input" value={f.description || ''} onChange={(e) => set('description', e.target.value)} />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">{f.kind === 'account' ? 'Charge for each period ($)' : f.kind === 'booking' ? 'Fee for the booking ($)' : 'Fee ($)'}</label><input type="number" min={0} step="0.01" className="lg-input" value={f.feeAmount ?? ''} onChange={(e) => set('feeAmount', e.target.value)} /></div>
        <div className="lg-flex-1"><label className="lg-label">Fee wording on the invoice</label><input className="lg-input" value={f.feeLabel || ''} onChange={(e) => set('feeLabel', e.target.value)} /></div>
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mt-4"><input type="checkbox" checked={f.feeTaxable !== false} onChange={(e) => set('feeTaxable', e.target.checked)} /> GST applies</label>
      </div>
      <div className="lg-flex lg-gap-3">
        {f.kind === 'account' && <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('cycle')}>Billed<RequiredMark /></label>
          <select {...form.require('cycle', 'Billed', f.billingCycle || '')} className="lg-input" value={f.billingCycle || ''} onChange={(e) => set('billingCycle', e.target.value)}><option value="">Choose…</option><option value="monthly">Monthly</option><option value="quarterly">Quarterly</option><option value="half_yearly">Half-yearly</option><option value="annual">Yearly</option></select></div>}
        {(f.kind === 'licence' || f.kind === 'membership') && <div className="lg-flex-1"><label className="lg-label">Term in months (blank for no expiry)</label><input type="number" min={1} max={240} className="lg-input" value={f.termMonths ?? ''} onChange={(e) => set('termMonths', e.target.value)} /></div>}
        {(f.kind === 'account' || f.kind === 'booking') && <div className="lg-flex-1"><label className="lg-label">Unit (kWh, night, seat, tonne)</label><input className="lg-input" value={f.unitLabel || ''} onChange={(e) => set('unitLabel', e.target.value)} /></div>}
        {(f.kind === 'account' || f.kind === 'booking') && <div className="lg-flex-1"><label className="lg-label">Charge for each unit ($)</label><input type="number" min={0} step="0.0001" className="lg-input" value={f.unitRate ?? ''} onChange={(e) => set('unitRate', e.target.value)} /></div>}
        {f.kind === 'booking' && <div className="lg-flex-1"><label className="lg-label">Places each day (blank for no limit)</label><input type="number" min={1} className="lg-input" value={f.dailyCapacity ?? ''} onChange={(e) => set('dailyCapacity', e.target.value)} /></div>}
      </div>
      <div className="lg-flex lg-gap-4 lg-mt-2 lg-wrap">
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={!!f.requiresApproval} onChange={(e) => set('requiresApproval', e.target.checked)} /> An officer decides each application</label>
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={!!f.residentOnline} onChange={(e) => set('residentOnline', e.target.checked)} /> Residents can apply in the app</label>
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={f.isActive !== false} onChange={(e) => set('isActive', e.target.checked)} /> Offered</label>
      </div>
      <label className="lg-label lg-mt-3">Documents or checks needed (shown to the applicant)</label><textarea className="lg-input" value={f.documentsNote || ''} onChange={(e) => set('documentsNote', e.target.value)} />
      <label className="lg-label">What the council confirms before using it</label><textarea className="lg-input" value={f.checkNote || ''} onChange={(e) => set('checkNote', e.target.value)} />
      <h3 className="lg-mt-4">Questions the applicant answers</h3>
      {(f.fields || []).map((x: any, i: number) => (
        <div key={i} className="lg-flex lg-gap-2 lg-items-end lg-mb-2 lg-wrap">
          <div className="lg-flex-2"><label className="lg-label">Question</label><input className="lg-input" value={x.label || ''} onChange={(e) => setField(i, { label: e.target.value, key: x.key || e.target.value.replace(/[^A-Za-z0-9]/g, '').slice(0, 30) })} /></div>
          <div className="lg-flex-1"><label className="lg-label">Answer</label><select className="lg-input" value={x.type || 'text'} onChange={(e) => setField(i, { type: e.target.value })}>{[['text', 'Text'], ['textarea', 'Paragraph'], ['number', 'Number'], ['date', 'Date'], ['select', 'Choice'], ['yesno', 'Yes or no']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
          {x.type === 'select' && <div className="lg-flex-2"><label className="lg-label">Choices, separated by commas</label><input className="lg-input" value={x.optionsText ?? (x.options || []).join(', ')} onChange={(e) => setField(i, { optionsText: e.target.value })} /></div>}
          <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={!!x.required} onChange={(e) => setField(i, { required: e.target.checked })} /> Required</label>
          <button type="button" className="lg-btn--ghost lg-btn--sm" aria-label={`Remove the question ${x.label || i + 1}`} onClick={() => setF((p: any) => ({ ...p, fields: p.fields.filter((_: any, j: number) => j !== i) }))}>Remove</button>
        </div>
      ))}
      <button type="button" className="lg-btn--ghost" onClick={() => setF((p: any) => ({ ...p, fields: [...(p.fields || []), { key: '', label: '', type: 'text', required: false }] }))}>Add a question</button>
    </Drawer>
  );
}

// ---- service packs (Setup and Maintenance) ------------------------------------------
function Packs({ canConfig, onTypes }: { canConfig: boolean; onTypes: () => void }) {
  const [packs, setPacks] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.csvcPacks().then(setPacks).catch((e: any) => setErr(String(e?.message || e)));
  useEffect(() => { load(); }, []);
  const loadPack = async (code: string) => {
    setBusy(code); setErr(null);
    try { const r: any = await api.csvcLoadPack(code); setFlash(`${r.added} service${r.added === 1 ? '' : 's'} added${r.alreadyThere ? `, ${r.alreadyThere} already here and left as they are` : ''}. Each one now waits for the council to confirm its fee and rules under Service Types.`); load(); }
    catch (e: any) { setErr(String(e?.message || e)); } finally { setBusy(null); }
  };
  return (<>
    {flashRegion}
    <p className="lg-fs-md lg-mt-0">Services no other module of iConciergeCRM handles. Loading a pack adds its services without fees, each waiting for the council to confirm it. A service already here is left exactly as it is.</p>
    {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
    {packs.map((p) => (
      <div key={p.code} className="lg-dup-group">
        <div className="lg-flex lg-gap-3 lg-items-center lg-wrap lg-mb-2">
          <b>{p.council}</b><span className="lg-fs-md lg-text-muted">{p.types} services · {p.loaded} loaded</span>
          <span className="lg-flex-1" />
          {canConfig && p.loaded < p.types && <button className="lg-btn" disabled={busy !== null} onClick={() => loadPack(p.code)}>{busy === p.code ? 'Loading…' : p.loaded ? `Load the other ${p.types - p.loaded}` : 'Load this pack'}</button>}
          {p.loaded === p.types && <StatusChip label="Every service is loaded" color="var(--lg-success)" />}
          {p.loaded > 0 && <button className="lg-btn--ghost" onClick={onTypes}>Confirm them under Service Types</button>}
        </div>
        <p className="lg-fs-sm lg-text-muted lg-mt-0">{p.source}.</p>
        {SERVICE_GROUP_TABS.map((g) => { const list = p.names.filter((n: any) => n.category === g.category); return list.length === 0 ? null : (
          <div key={g.key} className="lg-mb-3">
            <div className="lg-csvc-section">{g.label} ({list.length})</div>
            <table className="lg-table lg-table--plain"><thead><tr><th>Service</th><th>Kind</th><th>Loaded</th></tr></thead>
              <tbody>{list.map((n: any) => <tr key={n.code}><td>{n.name}</td><td>{KIND_LABEL[n.kind] || n.kind}</td><td>{n.loaded ? 'Yes' : 'No'}</td></tr>)}</tbody></table>
          </div>); })}
      </div>
    ))}
    {packs[0]?.handledElsewhere?.length > 0 && (
      <div className="lg-dup-group">
        <b>Already handled in another module</b>
        <p className="lg-fs-md lg-text-muted lg-mt-1">These are not set up here, so nobody manages the same service in two places.</p>
        <table className="lg-table lg-table--plain"><thead><tr><th>Service</th><th>Where it is handled</th></tr></thead>
          <tbody>{packs[0].handledElsewhere.map((h: any) => <tr key={h.service}><td>{h.service}</td><td>{h.where}</td></tr>)}</tbody></table>
      </div>
    )}
  </>);
}
