import { useEffect, useId, useState } from 'react';
import { Drawer } from './Drawer';
import { api } from './api';
import { useDialog, useDialogForm, useConfirm, RequiredMark } from './Dialog';
import { MUT, fmtDate, fmtDateTime, fmtMoney, useFlash, StatusChip, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { Panel } from './RatesFunctions';
import { DataGrid, emptyState, type GridCol } from './DataGrid';
import { Explainer } from './ScreenTabs';
import { KpiTiles, DashCard } from './DashKit';
import { FileDocuments } from './FileDocuments';
import { CappedRegisterNotice, countRead, countUnavailable, isCapped, COUNT_UNREAD, type CountState } from './CappedRegisterNotice';
import { DateInput } from './DateInput';
import './styles/screens/batch4.css';

/* =============================================================================
 * THE THREE REGISTERS — the staff screens.
 *
 * The cemetery, leases and licences, and legal documents. One module because of
 * what they share rather than what they are about: one search across all three,
 * a dashboard each, documents against any record, and access control strict
 * enough that the legal register is readable only by the people a council
 * chooses.
 *
 * FIVE THINGS ARE DELIBERATE AND WORTH SAYING ONCE.
 *
 * 1. NO SCREEN SETS A PLOT'S STATUS. It is computed from the rights granted and
 *    the interments made, by the database, and the only thing an officer can say
 *    about the plot itself is that the ground will not take a grave. "Available"
 *    on an occupied grave is the one error in this register that cannot be
 *    apologised for, and a status two officers can each set by hand is that
 *    error waiting to happen.
 *
 * 2. THE RENT IS A SCHEDULE, NOT A FIELD. Each charge carries the amount, the
 *    frequency and the period it has been invoiced to, so "what is due" has one
 *    answer and running the generator twice cannot bill a tenant twice. A rent
 *    review creates a NEW charge and leaves the old amount readable.
 *
 * 3. A LEGAL DOCUMENT IS SUPERSEDED, NEVER OVERWRITTEN. The register is a
 *    chain, so "what was the agreement in March" has an answer.
 *
 * 4. THE CAUSE OF DEATH IS NOT SENT TO A SCREEN THAT MAY NOT SHOW IT. The
 *    service strips it, so it is not in the response and not in the browser's
 *    network log either, and the screen says a cause IS recorded rather than
 *    letting a withheld cause read as no cause.
 *
 * 5. AN INTERMENT IS CORRECTED, NEVER MOVED. The plot cannot be changed by
 *    editing the entry: if the body was moved, that is an exhumation recorded
 *    against this entry and a new interment in the plot it went to, which is
 *    what actually happened.
 * ===========================================================================*/

export const REGISTER_TABS = [
  { key: 'cemetery', label: 'Cemetery' },
  { key: 'plots', label: 'Plots and Graves' },
  { key: 'interments', label: 'Interments' },
  { key: 'rights', label: 'Rights of Burial' },
  { key: 'memorials', label: 'Memorials' },
  { key: 'leases', label: 'Leases and Licences' },
  { key: 'invoicing', label: 'Rent to Invoice' },
  { key: 'legal', label: 'Legal Documents' },
  { key: 'find', label: 'Search All Three' },
  { key: 'setup', label: 'Cemeteries and Sections' },
  { key: 'settings', label: 'Register Settings' },
];


const PLOT_STATUS: Record<string, { c: string; l: string }> = {
  available: { c: 'var(--lg-success)', l: 'Available' },
  reserved: { c: 'var(--lg-warning)', l: 'Reserved' },
  occupied: { c: 'var(--lg-blue-500-3)', l: 'Occupied' },
  full: { c: MUT, l: 'Full' },
  unavailable: { c: 'var(--lg-red-550)', l: 'Not available' },
  reclaimed: { c: MUT, l: 'Reclaimed' },
};
const RIGHT_STATE: Record<string, { c: string; l: string }> = {
  current: { c: 'var(--lg-success)', l: 'Held' },
  exercised: { c: 'var(--lg-blue-500-3)', l: 'Held and used' },
  transferred: { c: MUT, l: 'Transferred' },
  surrendered: { c: MUT, l: 'Surrendered' },
  expired: { c: 'var(--lg-red-550)', l: 'Expired' },
  cancelled: { c: MUT, l: 'Cancelled' },
};
const LEASE_STATE: Record<string, { c: string; l: string }> = {
  draft: { c: MUT, l: 'Draft' },
  current: { c: 'var(--lg-success)', l: 'Current' },
  holdover: { c: 'var(--lg-warning)', l: 'In holdover' },
  expired: { c: 'var(--lg-red-550)', l: 'Expired' },
  terminated: { c: MUT, l: 'Terminated' },
  surrendered: { c: MUT, l: 'Surrendered' },
};
const LEGAL_STATE: Record<string, { c: string; l: string }> = {
  draft: { c: MUT, l: 'Draft' },
  current: { c: 'var(--lg-success)', l: 'Current' },
  superseded: { c: MUT, l: 'Superseded' },
  expired: { c: 'var(--lg-warning)', l: 'Expired' },
  terminated: { c: MUT, l: 'Terminated' },
  archived: { c: 'var(--lg-blue-500-3)', l: 'Archived' },
};
const PLOT_TYPES: Array<[string, string]> = [
  ['single', 'Single grave'], ['double', 'Double grave'], ['family', 'Family vault'],
  ['niche', 'Niche'], ['ashes', 'Ashes plot'], ['vault', 'Vault'],
  ['memorial', 'Memorial only'], ['other', 'Other'],
];
const SECTION_KINDS: Array<[string, string]> = [
  ['lawn', 'Lawn graves'], ['monumental', 'Monumental'], ['niche_wall', 'Niche wall'],
  ['memorial_garden', 'Memorial garden'], ['ashes', 'Ashes'], ['vault', 'Vaults'],
  ['denominational', 'Denominational'], ['other', 'Other'],
];
const INTERMENT_KINDS: Array<[string, string]> = [
  ['burial', 'Burial'], ['ashes_interment', 'Interment of ashes'],
  ['ashes_scattering', 'Scattering of ashes'], ['entombment', 'Entombment'],
  ['exhumation', 'Exhumation only'], ['other', 'Other'],
];
const MEMORIAL_KINDS: Array<[string, string]> = [
  ['headstone', 'Headstone'], ['plaque', 'Plaque'], ['niche_plaque', 'Niche plaque'],
  ['monument', 'Monument'], ['kerbing', 'Kerbing'], ['other', 'Other'],
];
const LEASE_KINDS: Array<[string, string]> = [
  ['lease', 'Lease'], ['licence', 'Licence'], ['permissive_occupancy', 'Permissive occupancy'],
  ['easement', 'Easement'], ['agreement', 'Agreement'], ['other', 'Other'],
];
const REVIEW_KINDS: Array<[string, string]> = [
  ['none', 'No review'], ['cpi', 'Consumer Price Index'], ['fixed_percent', 'A fixed percentage'],
  ['market', 'Market review'], ['as_agreed', 'As agreed between the parties'],
];
const CHARGE_KINDS: Array<[string, string]> = [
  ['rent', 'Rent'], ['outgoings', 'Outgoings'], ['rates_recovery', 'Rates recovery'],
  ['insurance', 'Insurance recovery'], ['service', 'Service charge'], ['other', 'Other'],
];
const FREQUENCIES: Array<[string, string]> = [
  ['weekly', 'Weekly'], ['fortnightly', 'Fortnightly'], ['monthly', 'Monthly'],
  ['quarterly', 'Quarterly'], ['half_yearly', 'Half yearly'], ['annual', 'Annual'],
  ['one_off', 'One off'],
];
const OBLIGATION_KINDS: Array<[string, string]> = [
  ['insurance', 'Insurance'], ['certificate', 'Certificate'], ['inspection', 'Inspection'],
  ['report', 'Report'], ['maintenance', 'Maintenance'], ['payment', 'Payment'],
  ['licence', 'Licence'], ['other', 'Other'],
];
const LEGAL_CATEGORIES: Array<[string, string]> = [
  ['deed', 'Deed'], ['agreement', 'Agreement'], ['contract', 'Contract'],
  ['land_title', 'Land title'], ['easement', 'Easement'], ['covenant', 'Covenant'],
  ['court_order', 'Court order'], ['licence', 'Licence'], ['memorandum', 'Memorandum'],
  ['policy', 'Policy'], ['other', 'Other'],
];

function chip(map: Record<string, { c: string; l: string }>, v: string) {
  const s = map[v] || { c: MUT, l: String(v || '').replace(/_/g, ' ') };
  return <StatusChip label={s.l} color={s.c} />;
}
const label = (pairs: Array<[string, string]>, v: string) =>
  (pairs.find((p) => p[0] === v) || [v, String(v || '').replace(/_/g, ' ')])[1];
const today = () => new Date().toISOString().slice(0, 10);

export function RegistersWorkspace({ tab = 'cemetery', canEdit = true, canLegal = false, canSensitive = false, canInvoice = false, canConfig = false, onNavTab }:
{ tab?: string; canEdit?: boolean; canLegal?: boolean; canSensitive?: boolean; canInvoice?: boolean; canConfig?: boolean; onNavTab?: (k: string) => void }) {
  const [t, setT] = useState(tab);
  useEffect(() => setT(tab), [tab]);
  const go = (k: string) => { setT(k); onNavTab?.(k); };
  const heading = REGISTER_TABS.find((x) => x.key === t)?.label || 'Registers';
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Registers', heading)} />
      <div className="lg-p-5">
        {t === 'cemetery' && <CemeteryDashboard go={go} />}
        {t === 'plots' && <Plots canEdit={canEdit} canConfig={canConfig} canInvoice={canInvoice} canSensitive={canSensitive} />}
        {t === 'interments' && <Interments canEdit={canEdit} canInvoice={canInvoice} canSensitive={canSensitive} />}
        {t === 'rights' && <Rights canEdit={canEdit} canInvoice={canInvoice} />}
        {t === 'memorials' && <Memorials canEdit={canEdit} />}
        {t === 'leases' && <Leases canEdit={canEdit} canInvoice={canInvoice} go={go} />}
        {t === 'invoicing' && <Invoicing canInvoice={canInvoice} />}
        {t === 'legal' && <Legal canLegal={canLegal} />}
        {t === 'find' && <FindAll canLegal={canLegal} />}
        {t === 'setup' && <Setup canConfig={canConfig} />}
        {t === 'settings' && <Settings canConfig={canConfig} />}
      </div>
    </div>
  );
}

/* ---- Shared chrome ------------------------------------------------------- */
function Section({ title, children }: { title: string; children: any }) {
  return (
    <div className="lg-mb-5">
      <div className="lg-fw-700 lg-text-brand lg-fs-md lg-registers-workspace__section-box">{title}</div>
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

/* ---- The cemetery dashboard ---------------------------------------------- */
function CemeteryDashboard({ go }: { go: (t: string) => void }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.regCemeteryDashboard().then((r) => { setD(r); setErr(null); }).catch((e: any) => { setD(null); setErr(e.message); });
  }, []);
  /* THE LEAD IS ONE SENTENCE AND THE REASONING IS PUT AWAY, rather than
     deleted. Five hundred characters above a dashboard is read once by the
     person who configured the module and skipped by everybody who opens it
     every morning — and the two facts underneath it are the ones a new officer
     most needs, so they are kept and made findable. */
  return (
    <Panel title="The cemetery register"
      blurb="The one register in this product that is about a resident's family rather than about the council's own business.">
      <Explainer summary="What follows from that, and the one error here that cannot be apologised for">
        The register of interments is required by the Cemeteries and Crematoria Act 2013 and is
        retained as a State archive, so nothing here ever deletes one. And a plot&rsquo;s status is
        computed from the rights granted and the interments made, never set by hand: available on an
        occupied grave is the one error in this register that cannot be apologised for.
      </Explainer>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {!d ? (err ? null : <div className="lg-empty">Loading…</div>) : (
        <>
          <KpiTiles items={[
            { label: 'Plots available', value: d.counts.available, context: `of ${d.counts.plots} in the register`, severity: d.counts.available > 0 ? 'good' : 'crit', onClick: () => go('plots') },
            { label: 'Reserved', value: d.counts.reserved, context: 'a right of burial is held and nothing is interred', onClick: () => go('rights') },
            { label: 'Occupied or full', value: Number(d.counts.occupied || 0) + Number(d.counts.full || 0), context: `${d.counts.full} with no place left`, onClick: () => go('plots') },
            { label: 'Interments this year', value: d.activity.intermentsThisYear, context: `${d.activity.intermentsLast30} in the last 30 days`, onClick: () => go('interments') },
            { label: 'Years of space left', value: d.yearsOfSpaceLeft == null ? 'not computable' : d.yearsOfSpaceLeft, context: d.yearsOfSpaceLeft == null ? 'no interments this year to divide by' : 'at this year’s rate', severity: d.yearsOfSpaceLeft != null && d.yearsOfSpaceLeft < 5 ? 'crit' : 'info', onClick: () => go('plots') },
            { label: 'Rights expiring', value: (d.rightsExpiring || []).length, context: `within ${d.noticeDays} days`, severity: (d.rightsExpiring || []).length > 0 ? 'warn' : 'good', onClick: () => go('rights') },
            { label: 'Memorials to inspect', value: (d.memorialsDue || []).length, context: 'not inspected in three years', severity: (d.memorialsDue || []).length > 0 ? 'warn' : 'good', onClick: () => go('memorials') },
            { label: 'Memorials to approve', value: (d.memorialsUnapproved || []).length, context: 'applied for and not decided', severity: (d.memorialsUnapproved || []).length > 0 ? 'warn' : 'good', onClick: () => go('memorials') },
          ]} />
          {Number(d.activity.feesNotInvoiced) > 0 && (
            <div className="lg-hint">
              {d.activity.feesNotInvoiced} interment{Number(d.activity.feesNotInvoiced) === 1 ? '' : 's'} carr{Number(d.activity.feesNotInvoiced) === 1 ? 'ies' : 'y'} a fee
              that has not been invoiced. For an interment the fee is usually invoiced to the funeral director rather than to the family.
            </div>
          )}
          <DashCard title="Each cemetery" sub="and how much ground is left in it">
            <table className="lg-w-full lg-collapse">
              <thead><tr><th className="lg-th--last">Cemetery</th><th className="lg-text-right lg-th--last">Plots</th><th className="lg-text-right lg-th--last">Available</th><th className="lg-text-right lg-th--last">Interments</th></tr></thead>
              <tbody>
                {(d.byCemetery || []).map((c: any) => (
                  <tr key={c.id}><td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{c.name}</td><td className="lg-fs-base lg-text-right lg-tabular lg-registers-workspace__cemetery-dashboard-cell">{c.plots}</td>
                    <td className="lg-fs-base lg-text-right lg-tabular lg-registers-workspace__cemetery-dashboard-cell">{c.available}</td><td className="lg-fs-base lg-text-right lg-tabular lg-registers-workspace__cemetery-dashboard-cell">{c.interments}</td></tr>
                ))}
                {!(d.byCemetery || []).length && <tr><td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell" colSpan={4}><span className="lg-empty">No cemetery has been set up. Registers, Cemeteries and Sections is where that starts.</span></td></tr>}
              </tbody>
            </table>
            {Number(d.counts.mapped || 0) < Number(d.counts.plots || 0) && (
              <div className="lg-hint">
                {Number(d.counts.plots) - Number(d.counts.mapped)} plot(s) have no latitude and longitude, so they do not
                appear on the cemetery map and can only be found by section, row and number. That is how most councils work
                from a paper plan and it is not a fault: the coordinates go on each plot as the ground is surveyed.
              </div>
            )}
          </DashCard>
          <DashCard title="Rights of burial expiring" sub="a renewable interment right the council has to write about before it lapses, because the plot can otherwise be offered to somebody else while a family still believes they hold it">
            <table className="lg-w-full lg-collapse">
              <thead><tr><th className="lg-th--last">Reference</th><th className="lg-th--last">Holder</th><th className="lg-th--last">Plot</th><th className="lg-th--last">Expires</th></tr></thead>
              <tbody>
                {(d.rightsExpiring || []).map((r: any) => (
                  <tr key={r.id}><td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{r.reference}</td><td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{r.holderName}</td>
                    <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{r.plotReference}</td>
                    <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{fmtDate(r.expiresOn)}{r.alreadyExpired ? <StatusChip label="already expired" color="var(--lg-red-550)" /> : null}</td></tr>
                ))}
                {!(d.rightsExpiring || []).length && <tr><td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell" colSpan={4}><span className="lg-empty">Nothing is expiring inside the notice period.</span></td></tr>}
              </tbody>
            </table>
          </DashCard>
          <DashCard title="Memorials" sub="a leaning headstone is a hazard on council land, so a council inspects what it has approved">
            <table className="lg-w-full lg-collapse">
              <thead><tr><th className="lg-th--last">Plot</th><th className="lg-th--last">Kind</th><th className="lg-th--last">Last inspected</th><th className="lg-th--last">Condition</th></tr></thead>
              <tbody>
                {(d.memorialsDue || []).slice(0, 12).map((m: any) => (
                  <tr key={m.id}><td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{m.plotReference}</td><td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{label(MEMORIAL_KINDS, m.kind)}</td>
                    <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{m.lastInspected ? fmtDate(m.lastInspected) : <span className="lg-empty">never</span>}</td>
                    <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{m.condition || ''}</td></tr>
                ))}
                {!(d.memorialsDue || []).length && <tr><td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell" colSpan={4}><span className="lg-empty">Every memorial has been inspected inside three years.</span></td></tr>}
              </tbody>
            </table>
          </DashCard>
        </>
      )}
    </Panel>
  );
}

/* ---- The plot register, and the drawer over one plot --------------------- */
function Plots({ canEdit, canConfig, canInvoice, canSensitive }:
{ canEdit: boolean; canConfig: boolean; canInvoice: boolean; canSensitive: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [cemeteries, setCemeteries] = useState<any[]>([]);
  const [sections, setSections] = useState<any[]>([]);
  const [cemeteryId, setCemeteryId] = useState('');
  const [sectionId, setSectionId] = useState('');
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<any | null>(null);
  const [edit, setEdit] = useState<any | null>(null);
  const [range, setRange] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [count, setCount] = useState<CountState<{}>>(null);
  const { setFlash, flashRegion } = useFlash();
  const filters = { cemeteryId: cemeteryId || undefined, sectionId: sectionId || undefined, status: status || undefined, search: search || undefined };
  const load = () => {
    api.regPlots(filters).then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e.message); });
    api.regPlotTally(filters).then(setCount).catch(() => setCount(countUnavailable()));
  };
  useEffect(() => { load(); }, [cemeteryId, sectionId, status, search]);
  useEffect(() => {
    api.regCemeteries().then(setCemeteries).catch(() => setCemeteries([]));
    api.regSections().then(setSections).catch(() => setSections([]));
  }, []);
  const read = countRead(count);
  const openDrawer = (id: string) => api.regPlot(id).then(setOpen).catch((e: any) => setErr(e.message));
  const cols: GridCol[] = [
    { key: 'reference', label: 'Reference' },
    { key: 'cemeteryName', label: 'Cemetery' },
    { key: 'sectionName', label: 'Section', render: (r) => (r.sectionName || <span className="lg-empty">no section</span>) },
    { key: 'rowRef', label: 'Row' },
    { key: 'plotNumber', label: 'Plot' },
    { key: 'plotType', label: 'Type', render: (r) => label(PLOT_TYPES, r.plotType) },
    { key: 'capacity', label: 'Places', align: 'right',
      render: (r) => `${r.intermentCount} of ${r.capacity}` },
    { key: 'interred', label: 'Who is interred', render: (r) => (r.interred || <span className="lg-empty">nobody</span>) },
    { key: 'holders', label: 'Right held by', render: (r) => (r.holders || '') },
    { key: 'latitude', label: 'On the map', defaultHidden: true,
      render: (r) => (r.latitude != null && r.longitude != null ? 'yes' : <span className="lg-empty">no position</span>) },
    { key: 'status', label: 'Status', render: (r) => chip(PLOT_STATUS, r.status) },
  ];
  return (
    <Panel title="Plots and graves"
      blurb="The register an officer searches when a family rings. The status, the number of interments and the number of rights are all COMPUTED from the rights granted and the interments recorded: no screen in this product sets them, because a status two officers can each set by hand goes wrong the first time they both work on the same plot.">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-3 lg-mb-3 lg-items-end lg-wrap">
        <div className="lg-flex-1 lg-registers-workspace__div-i2">
          <label className="lg-label">Search</label>
          <input className="lg-input" value={search} onChange={(e) => setSearch(e.target.value)}
            placeholder="Cemetery, section, row or plot number" />
        </div>
        <div>
          <label className="lg-label">Cemetery</label>
          <select className="lg-input" value={cemeteryId} onChange={(e) => { setCemeteryId(e.target.value); setSectionId(''); }}>
            <option value="">Every cemetery</option>
            {cemeteries.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
        <div>
          <label className="lg-label">Section</label>
          <select className="lg-input" value={sectionId} onChange={(e) => setSectionId(e.target.value)}>
            <option value="">Every section</option>
            {sections.filter((s) => !cemeteryId || s.cemeteryId === cemeteryId)
              .map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </div>
        <div>
          <label className="lg-label">Status</label>
          <select className="lg-input" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Any status</option>
            {Object.entries(PLOT_STATUS).map(([k, v]) => <option key={k} value={k}>{v.l}</option>)}
          </select>
        </div>
        {canConfig
          ? <button className="lg-btn--ghost" onClick={() => setRange(true)}>Create a row of plots</button>
          : null}
      </div>
      {isCapped(count, rows.length) && (
        <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3 lg-fs-md lg-registers-workspace__plots-box">
          <span>Matching: <b>{read ? read.total.toLocaleString('en-AU') : COUNT_UNREAD}</b></span>
        </div>
      )}
      <CappedRegisterNotice shown={rows.length} count={count} noun="plots"
        advice={<>To find one grave, search by its section, row and number, or search the whole register by a name under Search All Three. The search runs over every plot rather than over the rows below.</>} />
      <DataGrid gridId="registers-plots" rows={rows} error={err} columns={cols}
        onRowClick={(r) => openDrawer(r.id)}
        onCreate={canEdit ? () => setEdit({ cemeteryId: cemeteryId || cemeteries[0]?.id, capacity: 1, plotType: 'single', isReservable: true }) : undefined}
        createLabel="New plot"
        actions={[{ label: 'Open', onClick: (r) => openDrawer(r.id) }]}
        empty={emptyState('No plot matches.',
          'A cemetery is set up in Registers, Cemeteries and Sections, and a row of numbered plots is created in one act rather than typed one at a time.')} />
      {open && <PlotDrawer plot={open} canEdit={canEdit} canInvoice={canInvoice} canSensitive={canSensitive}
        onClose={() => setOpen(null)}
        onChanged={(msg?: string) => { if (msg) setFlash(msg); api.regPlot(open.id).then(setOpen).catch(() => {}); load(); }}
        onEdit={() => setEdit(open)} />}
      {edit && <PlotDialog plot={edit} cemeteries={cemeteries} sections={sections}
        onClose={() => setEdit(null)}
        onSaved={(id: string) => { setEdit(null); setFlash('Saved.'); load(); if (open) api.regPlot(id).then(setOpen).catch(() => {}); }} />}
      {range && <PlotRangeDialog cemeteries={cemeteries} sections={sections} onClose={() => setRange(false)}
        onSaved={(msg: string) => { setRange(false); setFlash(msg); load(); }} />}
    </Panel>
  );
}

function PlotDrawer({ plot, canEdit, canInvoice, canSensitive, onClose, onChanged, onEdit }:
{ plot: any; canEdit: boolean; canInvoice: boolean; canSensitive: boolean; onClose: () => void; onChanged: (m?: string) => void; onEdit: () => void }) {
  const [right, setRight] = useState<any | null>(null);
  const [interment, setInterment] = useState<any | null>(null);
  const [memorial, setMemorial] = useState<any | null>(null);
  const [transfer, setTransfer] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const confirm = useConfirm();
  return (
    <Modal title={`Plot ${plot.reference}`} width={940} onClose={onClose}
      foot={<>
        <a className="lg-btn--ghost lg-registers-workspace__plot-drawer-link" href={api.regPlotPrintUrl(plot.id)} target="_blank" rel="noreferrer">Print the plot record</a>
        {canEdit ? <button className="lg-btn--ghost" onClick={onEdit}>Edit the plot</button> : null}
        <button className="lg-btn" onClick={onClose}>Close</button>
      </>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {confirm.node}
      <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3">
        <div><div className="lg-label">Cemetery</div><div>{plot.cemeteryName}</div></div>
        <div><div className="lg-label">Section</div><div>{plot.sectionName || <span className="lg-empty">none</span>}</div></div>
        <div><div className="lg-label">Row and plot</div><div>{plot.rowRef || '-'} {plot.plotNumber}</div></div>
        <div><div className="lg-label">Type</div><div>{label(PLOT_TYPES, plot.plotType)}</div></div>
        <div><div className="lg-label">Status</div><div>{chip(PLOT_STATUS, plot.status)}</div></div>
        <div><div className="lg-label">Places</div><div>{plot.intermentCount} of {plot.capacity}, {plot.remaining} left</div></div>
        <div><div className="lg-label">On the map</div><div>{plot.latitude != null && plot.longitude != null ? `${plot.latitude}, ${plot.longitude}` : <span className="lg-empty">no position recorded</span>}</div></div>
      </div>
      {!plot.isReservable && (
        <div className="lg-err" role="alert">
          This plot is marked as not reservable, so no right of burial can be granted over it and nothing can be interred
          in it. {plot.unavailableReason || 'No reason has been recorded, which is worth fixing: the reason is what stops somebody marking it available again next year.'}
        </div>
      )}
      {!!plot.historicRegisterLocation && (
        <div className="lg-hint">
          Entries made before this register was computerised are held at {plot.historicRegisterLocation}.
        </div>
      )}

      <Section title="Rights of burial">
        <table className="lg-w-full lg-collapse">
          <thead><tr><th className="lg-th--last">Reference</th><th className="lg-th--last">Holder</th><th className="lg-th--last">Granted</th><th className="lg-th--last">Expires</th><th className="lg-th--last">State</th><th className="lg-th--last">Fee</th><th className="lg-th--last"></th></tr></thead>
          <tbody>
            {(plot.rights || []).map((r: any) => (
              <tr key={r.id}>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{r.reference}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{r.holderName}{r.holderContact ? <div className="lg-hint">{r.holderContact}</div> : null}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{r.grantedDate ? fmtDate(r.grantedDate) : ''}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{r.expiresOn ? fmtDate(r.expiresOn) : <span className="lg-empty">perpetual</span>}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{chip(RIGHT_STATE, r.state)}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{r.feeAmount == null ? '' : fmtMoney(r.feeAmount)}{r.invoiceNumber ? <div className="lg-hint">invoiced {r.invoiceNumber}</div> : null}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">
                  {canEdit && (r.state === 'current' || r.state === 'exercised')
                    ? <button className="lg-btn--ghost" onClick={() => setTransfer(r)}>Transfer</button> : null}
                  {canEdit && r.state === 'current'
                    ? <button className="lg-btn--ghost" onClick={() => setRight(r)}>Edit</button> : null}
                  {canInvoice && !r.arInvoiceId && Number(r.feeAmount) > 0 && r.debtorId
                    ? <button className="lg-btn--ghost" onClick={async () => {
                        try { const x = await api.regInvoiceRight(r.id); onChanged(`Invoice ${x.invoiceNumber} raised for ${fmtMoney(x.total)}.`); }
                        catch (e: any) { setErr(e.message); }
                      }}>Invoice the fee</button> : null}
                </td>
              </tr>
            ))}
            {!(plot.rights || []).length && <tr><td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell" colSpan={7}><span className="lg-empty">No right of burial has been granted over this plot. That is ordinary: many families buy the grave at the funeral rather than beforehand.</span></td></tr>}
          </tbody>
        </table>
        {canEdit && plot.isReservable && Number(plot.rightCount) + Number(plot.intermentCount) < Number(plot.capacity)
          ? <button className="lg-btn--ghost" onClick={() => setRight({ plotId: plot.id, grantedDate: today() })}>Grant a right of burial</button>
          : canEdit
            ? <div className="lg-hint">
                A right cannot be granted over this plot: {!plot.isReservable
                  ? 'the ground is marked as not reservable.'
                  : `it takes ${plot.capacity} interment(s) and already has ${plot.rightCount} right(s) and ${plot.intermentCount} interment(s) against it. A plot cannot be granted twice.`}
              </div>
            : null}
      </Section>

      <Section title="Interments">
        <table className="lg-w-full lg-collapse">
          <thead><tr><th className="lg-th--last">Reference</th><th className="lg-th--last">Name</th><th className="lg-th--last">Died</th><th className="lg-th--last">Interred</th><th className="lg-th--last">Funeral director</th><th className="lg-th--last">Fee</th><th className="lg-th--last"></th></tr></thead>
          <tbody>
            {(plot.interments || []).map((i: any) => (
              <tr key={i.id}>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{i.reference}<div className="lg-hint">{label(INTERMENT_KINDS, i.kind)}</div></td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{i.deceasedName}{i.exhumedAt ? <StatusChip label={`exhumed ${fmtDate(i.exhumedAt)}`} color="var(--lg-warning)" /> : null}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{i.dateOfDeath ? fmtDate(i.dateOfDeath) : ''}{i.ageAtDeath ? <div className="lg-hint">{i.ageAtDeath}</div> : null}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{i.dateOfInterment ? fmtDate(i.dateOfInterment) : ''}{i.depthMetres ? <div className="lg-hint">{i.depthMetres} m</div> : null}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{i.funeralDirector || ''}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{i.feeAmount == null ? '' : fmtMoney(i.feeAmount)}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">
                  <button className="lg-btn--ghost" onClick={() => api.regInterment(i.id).then(setInterment).catch((e: any) => setErr(e.message))}>Open</button>
                </td>
              </tr>
            ))}
            {!(plot.interments || []).length && <tr><td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell" colSpan={7}><span className="lg-empty">Nothing has been interred in this plot.</span></td></tr>}
          </tbody>
        </table>
        {canEdit && plot.canInter
          ? <button className="lg-btn--ghost" onClick={() => setInterment({ plotId: plot.id, kind: 'burial' })}>Record an interment</button>
          : canEdit
            ? <div className="lg-hint">
                Nothing more can be interred here: {plot.status === 'unavailable' || plot.status === 'reclaimed'
                  ? `the plot is marked ${plot.status}.`
                  : `it takes ${plot.capacity} and already holds ${plot.intermentCount}.`} Raise the capacity on the plot if the ground genuinely takes more.
              </div>
            : null}
      </Section>

      <Section title="Memorials">
        <table className="lg-w-full lg-collapse">
          <thead><tr><th className="lg-th--last">Kind</th><th className="lg-th--last">Inscription</th><th className="lg-th--last">Mason</th><th className="lg-th--last">Installed</th><th className="lg-th--last">Last inspected</th><th className="lg-th--last"></th></tr></thead>
          <tbody>
            {(plot.memorials || []).map((m: any) => (
              <tr key={m.id}>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{label(MEMORIAL_KINDS, m.kind)}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{m.inscription || ''}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{m.mason || ''}{m.material ? <div className="lg-hint">{m.material}</div> : null}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{m.installedDate ? fmtDate(m.installedDate) : <span className="lg-empty">not installed</span>}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{m.lastInspected ? fmtDate(m.lastInspected) : <span className="lg-empty">never</span>}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">
                  {canEdit ? <button className="lg-btn--ghost" onClick={() => setMemorial(m)}>Edit</button> : null}
                  {canEdit && !m.approvedAt
                    ? <button className="lg-btn--ghost" onClick={async () => {
                        const answer = await confirm.ask({
                          title: 'Approve this memorial?',
                          consequence: 'Approving records that the council permitted this memorial, with your name and the time against it. Check the inscription and the material against what the section allows: a lawn section that permits a plaque only cannot take a headstone, and the approval is what the mason works from.',
                          confirmLabel: 'Approve the memorial',
                        });
                        if (answer === null) return;
                        try { await api.regApproveMemorial(m.id); onChanged('The memorial is approved.'); }
                        catch (e: any) { setErr(e.message); }
                      }}>Approve</button> : null}
                  {m.approvedAt ? <div className="lg-hint">approved {fmtDateTime(m.approvedAt)}{m.approvedByName ? ` by ${m.approvedByName}` : ''}</div> : null}
                </td>
              </tr>
            ))}
            {!(plot.memorials || []).length && <tr><td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell" colSpan={6}><span className="lg-empty">No memorial is recorded on this plot.</span></td></tr>}
          </tbody>
        </table>
        {canEdit ? <button className="lg-btn--ghost" onClick={() => setMemorial({ plotId: plot.id, kind: 'headstone' })}>Record a memorial</button> : null}
      </Section>

      {right && <RightDialog right={right} plot={plot} onClose={() => setRight(null)}
        onSaved={(msg: string) => { setRight(null); onChanged(msg); }} />}
      {transfer && <TransferDialog right={transfer} onClose={() => setTransfer(null)}
        onSaved={(msg: string) => { setTransfer(null); onChanged(msg); }} />}
      {interment && <IntermentDialog interment={interment} plot={plot} canSensitive={canSensitive} canInvoice={canInvoice}
        onClose={() => setInterment(null)} onSaved={(msg: string) => { setInterment(null); onChanged(msg); }} />}
      {memorial && <MemorialDialog memorial={memorial} interments={plot.interments || []}
        onClose={() => setMemorial(null)} onSaved={(msg: string) => { setMemorial(null); onChanged(msg); }} />}
    </Modal>
  );
}

/* ---- The plot dialogs ---------------------------------------------------- */
function PlotDialog({ plot, cemeteries, sections, onClose, onSaved }:
{ plot: any; cemeteries: any[]; sections: any[]; onClose: () => void; onSaved: (id: string) => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...plot });
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    try { const r = await api.regSavePlot(f); onSaved(r.id || plot.id); }
    catch (e: any) { setErr(e.message); }
  }
  return (
    <Modal title={plot.id ? `Plot ${plot.reference || plot.plotNumber}` : 'New plot'} width={700} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-hint lg-mb-3" >
        The STATUS is not on this form. It is computed from the rights granted and the interments recorded, so that an
        occupied grave can never read as available. What you can say here is that the GROUND will not take a grave, which
        the computation reads and no right or interment can overrule.
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('cemeteryId')}>Cemetery<RequiredMark /></label>
          <select {...form.require('cemeteryId', 'The cemetery', f.cemeteryId)} className="lg-input" value={f.cemeteryId || ''}
            onChange={(e) => setF({ ...f, cemeteryId: e.target.value, sectionId: '' })}>
            <option value="">Choose one</option>
            {cemeteries.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Section</label>
          <select className="lg-input" value={f.sectionId || ''} onChange={(e) => setF({ ...f, sectionId: e.target.value })}>
            <option value="">No section</option>
            {sections.filter((s) => s.cemeteryId === f.cemeteryId).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <div className="lg-hint">What kind of ground it is, which decides what memorial can go on it.</div>
        </div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Row</label>
          <input className="lg-input" value={f.rowRef || ''} onChange={(e) => setF({ ...f, rowRef: e.target.value })} placeholder="1" />
        </div>
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('plotNumber')}>Plot number<RequiredMark /></label>
          <input {...form.require('plotNumber', 'The plot number', f.plotNumber)} className="lg-input" value={f.plotNumber || ''}
            onChange={(e) => setF({ ...f, plotNumber: e.target.value })} placeholder="014" />
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Type</label>
          <select className="lg-input" value={f.plotType || 'single'} onChange={(e) => setF({ ...f, plotType: e.target.value })}>
            {PLOT_TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Places</label>
          <input type="number" min="1" className="lg-input" value={f.capacity ?? 1} onChange={(e) => setF({ ...f, capacity: e.target.value })} />
          <div className="lg-hint">How many interments the ground takes. A double grave is 2, a niche is 1.</div>
        </div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Latitude</label>
          <input className="lg-input" value={f.latitude ?? ''} onChange={(e) => setF({ ...f, latitude: e.target.value })} placeholder="-31.9540" />
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Longitude</label>
          <input className="lg-input" value={f.longitude ?? ''} onChange={(e) => setF({ ...f, longitude: e.target.value })} placeholder="151.7120" />
          <div className="lg-hint">Entered as the ground is surveyed. The cemetery map draws whatever has a position; the rest are still found by section, row and number.</div>
        </div>
      </div>
      <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-mt-2" >
        <input type="checkbox" checked={f.isReservable !== false} onChange={(e) => setF({ ...f, isReservable: e.target.checked })} />
        This ground can be reserved and dug
      </label>
      {f.isReservable === false && (
        <>
          <label className="lg-label">Why it cannot</label>
          <input className="lg-input" value={f.unavailableReason || ''} onChange={(e) => setF({ ...f, unavailableReason: e.target.value })}
            placeholder="Sewer main runs under this row. Surveyed 2021 and will not take a grave." />
          <div className="lg-hint">The reason is what stops somebody marking it available again next year.</div>
        </>
      )}
      <label className="lg-label">Notes</label>
      <textarea className="lg-input lg-registers-workspace__plot-dialog-textarea" value={f.notes || ''} onChange={(e) => setF({ ...f, notes: e.target.value })} />
    </Modal>
  );
}

function PlotRangeDialog({ cemeteries, sections, onClose, onSaved }:
{ cemeteries: any[]; sections: any[]; onClose: () => void; onSaved: (m: string) => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ cemeteryId: cemeteries[0]?.id || '', from: 1, to: 20, pad: 3, plotType: 'single', capacity: 1 });
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    try { const r = await api.regCreatePlotRange(f); onSaved(r.message); }
    catch (e: any) { setErr(e.message); }
  }
  return (
    <Modal title="Create a row of plots" width={660} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Create them</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-hint lg-mb-3" >
        A cemetery is laid out in rows of numbered plots, so the range is typed rather than three hundred plots. Plot
        numbers that already exist are reported and left alone rather than failing the whole range, because extending a
        row by ten is the ordinary use of this.
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('cemeteryId')}>Cemetery<RequiredMark /></label>
          <select {...form.require('cemeteryId', 'The cemetery', f.cemeteryId)} className="lg-input" value={f.cemeteryId || ''}
            onChange={(e) => setF({ ...f, cemeteryId: e.target.value, sectionId: '' })}>
            <option value="">Choose one</option>
            {cemeteries.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Section</label>
          <select className="lg-input" value={f.sectionId || ''} onChange={(e) => setF({ ...f, sectionId: e.target.value })}>
            <option value="">No section</option>
            {sections.filter((s) => s.cemeteryId === f.cemeteryId).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Row</label>
          <input className="lg-input" value={f.rowRef || ''} onChange={(e) => setF({ ...f, rowRef: e.target.value })} placeholder="1" />
        </div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">First number</label>
          <input type="number" className="lg-input" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Last number</label>
          <input type="number" className="lg-input" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Pad to</label>
          <input type="number" min="0" className="lg-input" value={f.pad} onChange={(e) => setF({ ...f, pad: e.target.value })} />
          <div className="lg-hint">3 gives 001 rather than 1, which is how most councils number them.</div></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Type</label>
          <select className="lg-input" value={f.plotType} onChange={(e) => setF({ ...f, plotType: e.target.value })}>
            {PLOT_TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></div>
        <div className="lg-flex-1"><label className="lg-label">Places each</label>
          <input type="number" min="1" className="lg-input" value={f.capacity} onChange={(e) => setF({ ...f, capacity: e.target.value })} /></div>
      </div>
    </Modal>
  );
}

function RightDialog({ right, plot, onClose, onSaved }:
{ right: any; plot?: any; onClose: () => void; onSaved: (m: string) => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...right });
  const [customers, setCustomers] = useState<any[]>([]);
  const [debtors, setDebtors] = useState<any[]>([]);
  const [plots, setPlots] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.regPickCustomers().then(setCustomers).catch(() => setCustomers([]));
    api.regPickDebtors().then(setDebtors).catch(() => setDebtors([]));
    if (!plot) api.regPickPlots().then(setPlots).catch(() => setPlots([]));
  }, []);
  async function save() {
    try { const r = await api.regSaveRight(f); onSaved(r.reference ? `${r.reference} saved.` : 'Saved.'); }
    catch (e: any) { setErr(e.message); }
  }
  return (
    <Modal title={right.id ? `Right of burial ${right.reference}` : 'Grant a right of burial'} width={720} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      {!right.id && (
        <div className="lg-hint lg-mb-3" >
          A right of burial is an INTEREST IN LAND, not a booking. It is the authority on which the council permits the
          next interment in the plot, it can be transferred and it can be inherited, so the holder is named on the right
          itself and not only linked to a customer record: a right granted in 1974 has a holder who was never in the
          customer register.
        </div>
      )}
      {!plot && !right.id && (
        <>
          <label className="lg-label" htmlFor={form.id('plotId')}>Plot<RequiredMark /></label>
          <select {...form.require('plotId', 'The plot', f.plotId)} className="lg-input" value={f.plotId || ''}
            onChange={(e) => setF({ ...f, plotId: e.target.value })}>
            <option value="">Choose one</option>
            {plots.map((p) => <option key={p.id} value={p.id}>{p.reference} ({(PLOT_STATUS[p.status] || { l: p.status }).l}, {p.intermentCount} of {p.capacity})</option>)}
          </select>
        </>
      )}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-2">
          <label className="lg-label" htmlFor={form.id('holderName')}>Who holds it<RequiredMark /></label>
          <input {...form.require('holderName', 'The holder', f.holderName)} className="lg-input" value={f.holderName || ''}
            onChange={(e) => setF({ ...f, holderName: e.target.value })} placeholder="Margaret Ellen Fitzgibbon" />
        </div>
        <div className="lg-flex-2">
          <label className="lg-label">Their customer record</label>
          <select className="lg-input" value={f.holderCustomerId || ''} onChange={(e) => setF({ ...f, holderCustomerId: e.target.value })}>
            <option value="">Not in the register</option>
            {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Phone</label>
          <input className="lg-input" value={f.holderContact || ''} onChange={(e) => setF({ ...f, holderContact: e.target.value })} /></div>
        <div className="lg-flex-2"><label className="lg-label">Postal address</label>
          <input className="lg-input" value={f.holderAddress || ''} onChange={(e) => setF({ ...f, holderAddress: e.target.value })} /></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Granted</label>
          <DateInput type="date" className="lg-input" value={f.grantedDate || ''} onChange={(e) => setF({ ...f, grantedDate: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Term in years</label>
          <input type="number" className="lg-input" value={f.termYears ?? ''} onChange={(e) => setF({ ...f, termYears: e.target.value })} placeholder="perpetual" />
          <div className="lg-hint">Left empty the right is perpetual. A renewable interment right under the Act has a term, and the expiry follows from it.</div></div>
        <div className="lg-flex-1"><label className="lg-label">Expires</label>
          <DateInput type="date" className="lg-input" value={f.expiresOn || ''} onChange={(e) => setF({ ...f, expiresOn: e.target.value })} />
          <div className="lg-hint">Computed from the term and the granted date where you leave it empty.</div></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Fee</label>
          <input type="number" step="0.01" className="lg-input" value={f.feeAmount ?? ''} onChange={(e) => setF({ ...f, feeAmount: e.target.value })} /></div>
        <div className="lg-flex-2"><label className="lg-label">Invoice the fee to</label>
          <select className="lg-input" value={f.debtorId || ''} onChange={(e) => setF({ ...f, debtorId: e.target.value })}>
            <option value="">Nobody chosen yet</option>
            {debtors.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
          <div className="lg-hint">A right can be held by one person and paid for by another, which is why this is a separate question.</div></div>
      </div>
      <label className="lg-label">Note</label>
      <textarea className="lg-input lg-registers-workspace__plot-dialog-textarea" value={f.note || ''} onChange={(e) => setF({ ...f, note: e.target.value })} />
      {right.id && (
        <Section title="Documents on this right of burial">
          <FileDocuments register="cemetery_right" recordId={right.id}
            title="The deed or receipt a family produces to prove they hold the plot" />
          <div className="lg-hint">
            This is the document a council is most often asked to find and least often can: a family produces a receipt
            from 1974 and the council has to be able to match it to the plot. Scanning it onto the right itself is what
            makes that possible.
          </div>
        </Section>
      )}
    </Modal>
  );
}

function TransferDialog({ right, onClose, onSaved }:
{ right: any; onClose: () => void; onSaved: (m: string) => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ transferDate: today() });
  const [customers, setCustomers] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.regPickCustomers().then(setCustomers).catch(() => setCustomers([])); }, []);
  async function save() {
    try { const r = await api.regTransferRight(right.id, f); onSaved(r.message); }
    catch (e: any) { setErr(e.message); }
  }
  return (
    <Modal title={`Transfer ${right.reference}`} width={640} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Transfer it</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-hint lg-mb-3" >
        A TRANSFER IS A NEW ROW, not an edit. {right.holderName}&rsquo;s right is marked transferred and names the one it
        went to, so the chain of who held this plot stays readable: a right that changed hands in 1998 and again in 2014
        is three facts rather than one current value.
        <br /><br />
        The TERM AND THE EXPIRY GO WITH THE RIGHT, not with the holder. A renewable right transferred in its tenth year
        has ten years left, not a fresh term, and resetting it would quietly extend the council&rsquo;s obligation by a
        whole term.
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-2">
          <label className="lg-label" htmlFor={form.id('holderName')}>Transferring to<RequiredMark /></label>
          <input {...form.require('holderName', 'The new holder', f.holderName)} className="lg-input" value={f.holderName || ''}
            onChange={(e) => setF({ ...f, holderName: e.target.value })} />
        </div>
        <div className="lg-flex-2">
          <label className="lg-label">Their customer record</label>
          <select className="lg-input" value={f.holderCustomerId || ''} onChange={(e) => setF({ ...f, holderCustomerId: e.target.value })}>
            <option value="">Not in the register</option>
            {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Phone</label>
          <input className="lg-input" value={f.holderContact || ''} onChange={(e) => setF({ ...f, holderContact: e.target.value })} /></div>
        <div className="lg-flex-2"><label className="lg-label">Postal address</label>
          <input className="lg-input" value={f.holderAddress || ''} onChange={(e) => setF({ ...f, holderAddress: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Transferred on</label>
          <DateInput type="date" className="lg-input" value={f.transferDate || ''} onChange={(e) => setF({ ...f, transferDate: e.target.value })} /></div>
      </div>
      <label className="lg-label">Why it transferred</label>
      <textarea className="lg-input lg-registers-workspace__plot-dialog-textarea" value={f.transferNote || ''} onChange={(e) => setF({ ...f, transferNote: e.target.value })}
        placeholder="Transferred to the holder's son on production of probate." />
    </Modal>
  );
}

/* ---- The interment register ---------------------------------------------- */
function Interments({ canEdit, canInvoice, canSensitive }:
{ canEdit: boolean; canInvoice: boolean; canSensitive: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [cemeteries, setCemeteries] = useState<any[]>([]);
  const [cemeteryId, setCemeteryId] = useState('');
  const [search, setSearch] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [open, setOpen] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [count, setCount] = useState<CountState<{}>>(null);
  const { setFlash, flashRegion } = useFlash();
  const filters = { cemeteryId: cemeteryId || undefined, search: search || undefined, from: from || undefined, to: to || undefined };
  const load = () => {
    api.regInterments(filters).then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e.message); });
    api.regIntermentTally(filters).then(setCount).catch(() => setCount(countUnavailable()));
  };
  useEffect(() => { load(); }, [cemeteryId, search, from, to]);
  useEffect(() => { api.regCemeteries().then(setCemeteries).catch(() => setCemeteries([])); }, []);
  const read = countRead(count);
  const cols: GridCol[] = [
    { key: 'reference', label: 'Reference' },
    { key: 'deceasedName', label: 'Deceased',
      render: (r) => (<>{r.deceasedName}{r.exhumedAt ? <StatusChip label="exhumed" color="var(--lg-warning)" /> : null}</>) },
    { key: 'kind', label: 'Kind', render: (r) => label(INTERMENT_KINDS, r.kind) },
    { key: 'dateOfDeath', label: 'Died', render: (r) => (r.dateOfDeath ? fmtDate(r.dateOfDeath) : '') },
    { key: 'ageAtDeath', label: 'Age', defaultHidden: true },
    { key: 'dateOfInterment', label: 'Interred', render: (r) => (r.dateOfInterment ? fmtDate(r.dateOfInterment) : '') },
    { key: 'plotReference', label: 'Plot' },
    { key: 'cemeteryName', label: 'Cemetery', defaultHidden: true },
    { key: 'funeralDirector', label: 'Funeral director' },
    { key: 'denomination', label: 'Denomination', defaultHidden: true },
    { key: 'feeAmount', label: 'Fee', align: 'right',
      render: (r) => (<>{r.feeAmount == null ? '' : fmtMoney(r.feeAmount)}
        {r.feeAmount != null && !r.arInvoiceId ? <span className="lg-hint lg-block" >not invoiced</span> : null}</>) },
  ];
  return (
    <Panel title="The register of interments"
      blurb="A statutory record, kept under section 61 of the Cemeteries and Crematoria Act 2013 and retained as a State archive.">
      <Explainer summary="What that means for deletion, erasure and an interment in the wrong grave">
        Nothing in this product deletes an interment, and a resident&rsquo;s right to erasure does
        not reach one. An interment in the wrong grave is not corrected by editing the plot, because
        that is not what happened: it is an exhumation recorded here and a new interment in the plot
        the body went to.
      </Explainer>
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-3 lg-mb-3 lg-items-end lg-wrap">
        <div className="lg-flex-1 lg-registers-workspace__div-i3">
          <label className="lg-label">Search</label>
          <input className="lg-input" value={search} onChange={(e) => setSearch(e.target.value)}
            placeholder="A name, or the interment reference" />
          <div className="lg-hint">The search a council actually does: somebody rings to ask where their grandmother is buried and has a name and a rough year.</div>
        </div>
        <div>
          <label className="lg-label">Cemetery</label>
          <select className="lg-input" value={cemeteryId} onChange={(e) => setCemeteryId(e.target.value)}>
            <option value="">Every cemetery</option>
            {cemeteries.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
        <div><label className="lg-label">Interred from</label>
          <DateInput type="date" className="lg-input" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
        <div><label className="lg-label">to</label>
          <DateInput type="date" className="lg-input" value={to} onChange={(e) => setTo(e.target.value)} /></div>
        <a className="lg-btn--ghost lg-registers-workspace__plot-drawer-link" href={api.regIntermentCsvUrl(cemeteryId || undefined)}>Download the register</a>
      </div>
      <div className="lg-hint">
        The download does NOT carry the cause of death. A spreadsheet leaves the council&rsquo;s control the moment it is
        saved, and the register the Act requires does not need a cause of death to be a register.
      </div>
      {isCapped(count, rows.length) && (
        <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3 lg-fs-md lg-registers-workspace__plots-box">
          <span>Matching: <b>{read ? read.total.toLocaleString('en-AU') : COUNT_UNREAD}</b></span>
        </div>
      )}
      <CappedRegisterNotice shown={rows.length} count={count} noun="interments"
        advice={<>Search by the name of the deceased. The search runs over the whole register rather than over the rows below, which is what somebody on the telephone needs.</>} />
      <DataGrid gridId="registers-interments" rows={rows} error={err} columns={cols}
        onRowClick={(r) => api.regInterment(r.id).then(setOpen).catch((e: any) => setErr(e.message))}
        actions={[{ label: 'Open', onClick: (r) => api.regInterment(r.id).then(setOpen).catch((e: any) => setErr(e.message)) }]}
        empty={emptyState('No interment matches.',
          'Interments are recorded against a plot, from the plot register or from here once there is a cemetery with plots in it.')} />
      {open && <IntermentDialog interment={open} canSensitive={canSensitive} canInvoice={canInvoice}
        onClose={() => setOpen(null)} onSaved={(msg: string) => { setOpen(null); setFlash(msg); load(); }} />}
    </Panel>
  );
}

function IntermentDialog({ interment, plot, canSensitive, canInvoice, onClose, onSaved }:
{ interment: any; plot?: any; canSensitive: boolean; canInvoice: boolean; onClose: () => void; onSaved: (m: string) => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...interment });
  const [customers, setCustomers] = useState<any[]>([]);
  const [debtors, setDebtors] = useState<any[]>([]);
  const [exhume, setExhume] = useState(false);
  const [cause, setCause] = useState<string>(interment.causeOfDeath || '');
  const [causeNote, setCauseNote] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.regPickCustomers().then(setCustomers).catch(() => setCustomers([]));
    api.regPickDebtors().then(setDebtors).catch(() => setDebtors([]));
  }, []);
  const rights = (plot?.rights || []).filter((r: any) => r.state === 'current' || r.state === 'exercised');
  async function save() {
    try { const r = await api.regSaveInterment(f); onSaved(r.reference ? `${r.reference} saved.` : 'Saved.'); }
    catch (e: any) { setErr(e.message); }
  }
  return (
    <Modal title={interment.id ? `Interment ${interment.reference}` : 'Record an interment'} width={880} onClose={onClose}
      foot={<>
        <button className="lg-btn--ghost" onClick={onClose}>Close</button>
        {interment.id && !interment.exhumedAt
          ? <button className="lg-btn--ghost" onClick={() => setExhume(true)}>Record an exhumation</button> : null}
        {interment.id && canInvoice && !interment.arInvoiceId && Number(interment.feeAmount) > 0 && interment.debtorId
          ? <button className="lg-btn--ghost" onClick={async () => {
              try { const x = await api.regInvoiceInterment(interment.id); onSaved(`Invoice ${x.invoiceNumber} raised for ${fmtMoney(x.total)}.`); }
              catch (e: any) { setErr(e.message); }
            }}>Invoice the fee</button> : null}
        {form.whyDisabled}
        <button {...form.saveButton(save)} className="lg-btn">Save</button>
      </>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      {!!interment.exhumedAt && (
        <div className="lg-err" role="alert">
          Recorded as exhumed on {fmtDate(interment.exhumedAt)}{interment.exhumedTo ? `, to ${interment.exhumedTo}` : ''}.
          The entry stays in the register, because the register has to be able to say the body was here and is not.
          {interment.exhumationAuthority ? <> Authority: {interment.exhumationAuthority}.</> : null}
        </div>
      )}
      {interment.id && (
        <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3">
          <div><div className="lg-label">Plot</div><div>{interment.plotReference || plot?.reference}</div></div>
          <div><div className="lg-label">Cemetery</div><div>{interment.cemeteryName || plot?.cemeteryName}</div></div>
          {interment.rightReference
            ? <div><div className="lg-label">Interred under</div><div>{interment.rightReference}, {interment.rightHolderName}</div></div>
            : <div><div className="lg-label">Interred under</div><div><span className="lg-empty">no right of burial</span></div></div>}
          {interment.invoiceNumber ? <div><div className="lg-label">Fee invoiced</div><div>{interment.invoiceNumber}</div></div> : null}
        </div>
      )}
      {!interment.id && (
        <div className="lg-hint lg-mb-3" >
          The plot cannot be changed later by editing this entry. If a body is moved, that is an exhumation recorded
          against the entry and a new interment in the plot it went to, which is what actually happened.
        </div>
      )}
      {!interment.id && rights.length > 0 && (
        <>
          <label className="lg-label">Interred under which right of burial</label>
          <select className="lg-input" value={f.rightId || ''} onChange={(e) => setF({ ...f, rightId: e.target.value })}>
            <option value="">No right of burial</option>
            {rights.map((r: any) => <option key={r.id} value={r.id}>{r.reference}, {r.holderName}</option>)}
          </select>
          <div className="lg-hint">The right is the authority on which the council permits the interment. Many families buy the grave at the funeral instead, and that is recorded as it happened: no right.</div>
        </>
      )}
      <Section title="The deceased">
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-2">
            <label className="lg-label" htmlFor={form.id('deceasedName')}>Name<RequiredMark /></label>
            <input {...form.require('deceasedName', 'The name of the deceased', f.deceasedName)} className="lg-input"
              value={f.deceasedName || ''} onChange={(e) => setF({ ...f, deceasedName: e.target.value })} />
          </div>
          <div className="lg-flex-1"><label className="lg-label">Kind</label>
            <select className="lg-input" value={f.kind || 'burial'} onChange={(e) => setF({ ...f, kind: e.target.value })}>
              {INTERMENT_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select></div>
        </div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1"><label className="lg-label">Date of birth</label>
            <DateInput type="date" className="lg-input" value={f.deceasedDateOfBirth || ''} onChange={(e) => setF({ ...f, deceasedDateOfBirth: e.target.value })} /></div>
          <div className="lg-flex-1"><label className="lg-label">Date of death</label>
            <DateInput type="date" className="lg-input" value={f.dateOfDeath || ''} onChange={(e) => setF({ ...f, dateOfDeath: e.target.value })} /></div>
          <div className="lg-flex-1"><label className="lg-label">Age at death</label>
            <input className="lg-input" value={f.ageAtDeath || ''} onChange={(e) => setF({ ...f, ageAtDeath: e.target.value })} placeholder="78 years" />
            <div className="lg-hint">Free text, because a register entry from 1924 says "3 months" and an estimate says "about 60".</div></div>
        </div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1"><label className="lg-label">Place of death</label>
            <input className="lg-input" value={f.placeOfDeath || ''} onChange={(e) => setF({ ...f, placeOfDeath: e.target.value })} /></div>
          <div className="lg-flex-2"><label className="lg-label">Last address</label>
            <input className="lg-input" value={f.lastAddress || ''} onChange={(e) => setF({ ...f, lastAddress: e.target.value })} /></div>
        </div>
        <label className="lg-label">Cause of death</label>
        {canSensitive && interment.id
          ? <>
              <div className="lg-flex lg-gap-2">
                <input className="lg-input lg-flex-1" value={cause} onChange={(e) => setCause(e.target.value)} />
                <button className="lg-btn--ghost" onClick={async () => {
                  try { const r = await api.regRecordCause(interment.id, { causeOfDeath: cause }); setCauseNote(r.message); }
                  catch (e: any) { setErr(e.message); }
                }}>Record the cause</button>
              </div>
              <div className="lg-hint">
                The most sensitive field in this product, and the only one in this module with a SAVE OF ITS OWN. It is
                not part of the interment save, because writing a cause of death is the same authority as reading one:
                a field the ordinary save could set is a field the ordinary save does set, and the officer who typed it
                would then not be allowed to read it back. Clearing the box and recording it takes it out again.
                It is never in a register list and never in the download.
              </div>
              {causeNote ? <div className="lg-hint"><b>{causeNote}</b></div> : null}
            </>
          : <div className="lg-hint">
              {interment.causeWithheld
                ? interment.causeWithheldReason
                : !interment.id
                  ? 'A cause of death is not entered when the interment is recorded. It is a separate act, by somebody holding the registers.sensitive permission, once the entry exists.'
                  : 'No cause of death is recorded. Reading or entering one needs the registers.sensitive permission, because it is health information about a deceased person.'}
            </div>}
      </Section>
      <Section title="The interment">
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1"><label className="lg-label">Date</label>
            <DateInput type="date" className="lg-input" value={f.dateOfInterment || ''} onChange={(e) => setF({ ...f, dateOfInterment: e.target.value })} /></div>
          <div className="lg-flex-1"><label className="lg-label">Time</label>
            <input className="lg-input" value={f.timeOfInterment || ''} onChange={(e) => setF({ ...f, timeOfInterment: e.target.value })} placeholder="14:00" /></div>
          <div className="lg-flex-1"><label className="lg-label">Depth in metres</label>
            <input type="number" step="0.1" className="lg-input" value={f.depthMetres ?? ''} onChange={(e) => setF({ ...f, depthMetres: e.target.value })} />
            <div className="lg-hint">What decides whether a second interment can go above it.</div></div>
          <div className="lg-flex-1"><label className="lg-label">Denomination</label>
            <input className="lg-input" value={f.denomination || ''} onChange={(e) => setF({ ...f, denomination: e.target.value })} /></div>
        </div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-2"><label className="lg-label">Funeral director</label>
            <input className="lg-input" value={f.funeralDirector || ''} onChange={(e) => setF({ ...f, funeralDirector: e.target.value })} /></div>
          <div className="lg-flex-1"><label className="lg-label">Their number</label>
            <input className="lg-input" value={f.funeralDirectorContact || ''} onChange={(e) => setF({ ...f, funeralDirectorContact: e.target.value })} /></div>
          <div className="lg-flex-2"><label className="lg-label">Officiant</label>
            <input className="lg-input" value={f.officiant || ''} onChange={(e) => setF({ ...f, officiant: e.target.value })} /></div>
        </div>
      </Section>
      <Section title="Who arranged it, and who pays">
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-2"><label className="lg-label">Applicant</label>
            <input className="lg-input" value={f.applicantName || ''} onChange={(e) => setF({ ...f, applicantName: e.target.value })} />
            <div className="lg-hint">The living person the council deals with, and the one it rings.</div></div>
          <div className="lg-flex-2"><label className="lg-label">Their customer record</label>
            <select className="lg-input" value={f.applicantCustomerId || ''} onChange={(e) => setF({ ...f, applicantCustomerId: e.target.value })}>
              <option value="">Not in the register</option>
              {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select></div>
          <div className="lg-flex-1"><label className="lg-label">Their number</label>
            <input className="lg-input" value={f.applicantContact || ''} onChange={(e) => setF({ ...f, applicantContact: e.target.value })} /></div>
        </div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1"><label className="lg-label">BDM reference</label>
            <input className="lg-input" value={f.bdmReference || ''} onChange={(e) => setF({ ...f, bdmReference: e.target.value })} placeholder="BDM 2024/004118" /></div>
          <div className="lg-flex-1"><label className="lg-label">Certificate of disposal</label>
            <input className="lg-input" value={f.disposalCertificateRef || ''} onChange={(e) => setF({ ...f, disposalCertificateRef: e.target.value })} /></div>
          <div className="lg-flex-1"><label className="lg-label">Fee</label>
            <input type="number" step="0.01" className="lg-input" value={f.feeAmount ?? ''} onChange={(e) => setF({ ...f, feeAmount: e.target.value })} /></div>
          <div className="lg-flex-2"><label className="lg-label">Invoice the fee to</label>
            <select className="lg-input" value={f.debtorId || ''} onChange={(e) => setF({ ...f, debtorId: e.target.value })}>
              <option value="">Nobody chosen yet</option>
              {debtors.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
            <div className="lg-hint">For an interment this is usually the funeral director rather than the family.</div></div>
        </div>
        <label className="lg-label">Note</label>
        <textarea className="lg-input lg-registers-workspace__plot-dialog-textarea" value={f.note || ''} onChange={(e) => setF({ ...f, note: e.target.value })} />
      </Section>
      {interment.id && (
        <Section title="Documents on this interment">
          <FileDocuments register="cemetery_interment" recordId={interment.id}
            title="The application, the certificate of disposal and the correspondence" />
        </Section>
      )}
      {exhume && <ExhumeDialog interment={interment} onClose={() => setExhume(false)}
        onSaved={(msg: string) => { setExhume(false); onSaved(msg); }} />}
    </Modal>
  );
}

function ExhumeDialog({ interment, onClose, onSaved }:
{ interment: any; onClose: () => void; onSaved: (m: string) => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ exhumedAt: today() });
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    try { const r = await api.regExhume(interment.id, f); onSaved(r.message); }
    catch (e: any) { setErr(e.message); }
  }
  return (
    <Modal title={`Record an exhumation from ${interment.reference}`} width={620} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Record it</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-hint lg-mb-3" >
        The entry is NOT deleted. The register has to be able to say that the body was here and is not, so the exhumation
        is recorded against the entry and the plot&rsquo;s own count follows from it.
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Exhumed on</label>
          <DateInput type="date" className="lg-input" value={f.exhumedAt || ''} onChange={(e) => setF({ ...f, exhumedAt: e.target.value })} /></div>
        <div className="lg-flex-2"><label className="lg-label">Moved to</label>
          <input className="lg-input" value={f.exhumedTo || ''} onChange={(e) => setF({ ...f, exhumedTo: e.target.value })}
            placeholder="Section B row 3 plot 014, or another cemetery" /></div>
      </div>
      <label className="lg-label" htmlFor={form.id('exhumationAuthority')}>Authority for the exhumation<RequiredMark /></label>
      <textarea {...form.require('exhumationAuthority', 'The authority', f.exhumationAuthority)} className="lg-input lg-registers-workspace__exhume-dialog-textarea"
        value={f.exhumationAuthority || ''} onChange={(e) => setF({ ...f, exhumationAuthority: e.target.value })}
        placeholder="Approval under clause 85 of the Public Health Regulation 2022, reference and date." />
      <div className="lg-hint">In NSW an exhumation needs an approval. The register is what proves the council had one.</div>
    </Modal>
  );
}

/* ---- Rights of burial, as their own register ----------------------------- */
function Rights({ canEdit, canInvoice }: { canEdit: boolean; canInvoice: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [cemeteries, setCemeteries] = useState<any[]>([]);
  const [cemeteryId, setCemeteryId] = useState('');
  const [state, setState] = useState('current');
  const [search, setSearch] = useState('');
  const [edit, setEdit] = useState<any | null>(null);
  const [transfer, setTransfer] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [count, setCount] = useState<CountState<{}>>(null);
  const confirm = useConfirm();
  const { setFlash, flashRegion } = useFlash();
  const filters = { cemeteryId: cemeteryId || undefined, state: state || undefined, search: search || undefined };
  const load = () => {
    api.regRights(filters).then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e.message); });
    api.regRightTally(filters).then(setCount).catch(() => setCount(countUnavailable()));
  };
  useEffect(() => { load(); }, [cemeteryId, state, search]);
  useEffect(() => { api.regCemeteries().then(setCemeteries).catch(() => setCemeteries([])); }, []);
  const read = countRead(count);
  const cols: GridCol[] = [
    { key: 'reference', label: 'Reference' },
    { key: 'holderName', label: 'Holder' },
    { key: 'plotReference', label: 'Plot' },
    { key: 'cemeteryName', label: 'Cemetery', defaultHidden: true },
    { key: 'grantedDate', label: 'Granted', render: (r) => (r.grantedDate ? fmtDate(r.grantedDate) : '') },
    { key: 'termYears', label: 'Term', render: (r) => (r.termYears ? `${r.termYears} years` : <span className="lg-empty">perpetual</span>) },
    { key: 'expiresOn', label: 'Expires', render: (r) => (r.expiresOn
      ? <>{fmtDate(r.expiresOn)}{r.expired ? <StatusChip label="expired" color="var(--lg-red-550)" /> : (r.expiringSoon ? <StatusChip label="expiring" color="var(--lg-warning)" /> : null)}</>
      : '') },
    { key: 'feeAmount', label: 'Fee', align: 'right',
      render: (r) => (<>{r.feeAmount == null ? '' : fmtMoney(r.feeAmount)}
        {r.feeAmount != null && !r.arInvoiceId ? <span className="lg-hint lg-block" >not invoiced</span> : null}</>) },
    { key: 'state', label: 'State', render: (r) => chip(RIGHT_STATE, r.state) },
  ];
  return (
    <Panel title="Rights of burial"
      blurb="The interest in the plot, granted to a living person. A transfer is a NEW record rather than an edit, so a right that changed hands in 1998 and again in 2014 is three facts and not one current value: the council needs all three, because a future interment is authorised on the strength of the right.">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {confirm.node}
      <div className="lg-flex lg-gap-3 lg-mb-3 lg-items-end lg-wrap">
        <div className="lg-flex-1 lg-registers-workspace__div-i2"><label className="lg-label">Search</label>
          <input className="lg-input" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="The holder's name, or the reference" /></div>
        <div><label className="lg-label">Cemetery</label>
          <select className="lg-input" value={cemeteryId} onChange={(e) => setCemeteryId(e.target.value)}>
            <option value="">Every cemetery</option>
            {cemeteries.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select></div>
        <div><label className="lg-label">State</label>
          <select className="lg-input" value={state} onChange={(e) => setState(e.target.value)}>
            <option value="">Every state, history included</option>
            {Object.entries(RIGHT_STATE).map(([k, v]) => <option key={k} value={k}>{v.l}</option>)}
          </select></div>
      </div>
      {isCapped(count, rows.length) && (
        <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3 lg-fs-md lg-registers-workspace__plots-box">
          <span>Matching: <b>{read ? read.total.toLocaleString('en-AU') : COUNT_UNREAD}</b></span>
        </div>
      )}
      <CappedRegisterNotice shown={rows.length} count={count} noun="rights of burial"
        advice={<>Search by the holder&rsquo;s name. The search runs over every right rather than over the rows below.</>} />
      <DataGrid gridId="registers-rights" rows={rows} error={err} columns={cols}
        onCreate={canEdit ? () => setEdit({ grantedDate: today() }) : undefined}
        createLabel="Grant a right of burial"
        actions={[
          ...(canEdit ? [{ label: 'Transfer', onClick: (r: any) => setTransfer(r) }] : []),
          ...(canEdit ? [{ label: 'Edit', onClick: (r: any) => setEdit(r) }] : []),
          ...(canEdit ? [{ label: 'Surrender', onClick: async (r: any) => {
            const answer = await confirm.ask({
              title: `Surrender ${r.reference}?`,
              consequence: 'The council is giving up a plot somebody paid for, and the plot goes back into the available count. A surrender needs a note saying what happened, because the note is what explains it to the next person who asks.',
              confirmLabel: 'Surrender the right',
              danger: true,
              reason: { label: 'What happened', hint: 'The family asked for it back, the right was bought out, probate could not be established.', required: true,
                requiredMessage: 'A surrender needs a note. The record is what explains why the council gave up a plot somebody paid for.' },
            });
            if (answer === null) return;
            try { const x = await api.regSurrenderRight(r.id, { note: answer }); setFlash(x.message); load(); }
            catch (e: any) { setErr(e.message); }
          } }] : []),
          ...(canInvoice ? [{ label: 'Invoice the fee', onClick: async (r: any) => {
            try { const x = await api.regInvoiceRight(r.id); setFlash(`Invoice ${x.invoiceNumber} raised for ${fmtMoney(x.total)}.`); load(); }
            catch (e: any) { setErr(e.message); }
          } }] : []),
        ]}
        empty={emptyState('No right of burial matches.',
          'A right is granted over a plot, from the plot register or from here. Many families buy the grave at the funeral instead, and that is recorded as an interment with no right.')} />
      {edit && <RightDialog right={edit} onClose={() => setEdit(null)}
        onSaved={(msg: string) => { setEdit(null); setFlash(msg); load(); }} />}
      {transfer && <TransferDialog right={transfer} onClose={() => setTransfer(null)}
        onSaved={(msg: string) => { setTransfer(null); setFlash(msg); load(); }} />}
    </Panel>
  );
}

/* ---- Memorials ----------------------------------------------------------- */
function Memorials({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [cemeteries, setCemeteries] = useState<any[]>([]);
  const [cemeteryId, setCemeteryId] = useState('');
  const [dueOnly, setDueOnly] = useState(false);
  const [edit, setEdit] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const confirm = useConfirm();
  const { setFlash, flashRegion } = useFlash();
  const load = () => api.regMemorials({ cemeteryId: cemeteryId || undefined, inspectionDue: dueOnly || undefined })
    .then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e.message); });
  useEffect(() => { load(); }, [cemeteryId, dueOnly]);
  useEffect(() => { api.regCemeteries().then(setCemeteries).catch(() => setCemeteries([])); }, []);
  const cols: GridCol[] = [
    { key: 'plotReference', label: 'Plot' },
    { key: 'deceasedName', label: 'For whom', render: (r) => (r.deceasedName || <span className="lg-empty">no interment named</span>) },
    { key: 'kind', label: 'Kind', render: (r) => label(MEMORIAL_KINDS, r.kind) },
    { key: 'inscription', label: 'Inscription' },
    { key: 'material', label: 'Material', defaultHidden: true },
    { key: 'mason', label: 'Mason' },
    { key: 'appliedDate', label: 'Applied', render: (r) => (r.appliedDate ? fmtDate(r.appliedDate) : '') },
    { key: 'approvedAt', label: 'Approved', render: (r) => (r.approvedAt ? fmtDate(r.approvedAt) : <StatusChip label="not approved" color="var(--lg-warning)" />) },
    { key: 'installedDate', label: 'Installed', render: (r) => (r.installedDate ? fmtDate(r.installedDate) : <span className="lg-empty">not installed</span>) },
    { key: 'lastInspected', label: 'Last inspected', render: (r) => (r.lastInspected
      ? <>{fmtDate(r.lastInspected)}{r.inspectionDue ? <StatusChip label="due" color="var(--lg-warning)" /> : null}</>
      : <StatusChip label="never" color="var(--lg-warning)" />) },
    { key: 'condition', label: 'Condition' },
  ];
  return (
    <Panel title="Memorials"
      blurb="A memorial is approved before it is installed, because the section decides what can go on the ground: a lawn section that permits a plaque only cannot take a headstone, and the approval is what the mason works from. A council then inspects what it has approved, because a leaning headstone is a hazard on council land.">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {confirm.node}
      <div className="lg-flex lg-gap-3 lg-mb-3 lg-items-end lg-wrap">
        <div><label className="lg-label">Cemetery</label>
          <select className="lg-input" value={cemeteryId} onChange={(e) => setCemeteryId(e.target.value)}>
            <option value="">Every cemetery</option>
            {cemeteries.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select></div>
        <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-pb-2" >
          <input type="checkbox" checked={dueOnly} onChange={(e) => setDueOnly(e.target.checked)} /> Only those due for inspection
        </label>
      </div>
      <DataGrid gridId="registers-memorials" rows={rows} error={err} columns={cols}
        actions={[
          ...(canEdit ? [{ label: 'Edit', onClick: (r: any) => setEdit(r) }] : []),
          ...(canEdit ? [{ label: 'Approve', onClick: async (r: any) => {
            if (r.approvedAt) { setErr('This memorial has already been approved.'); return; }
            const answer = await confirm.ask({
              title: 'Approve this memorial?',
              consequence: 'Approving records that the council permitted this memorial, with your name and the time against it. Check the inscription and the material against what the section allows: a lawn section that permits a plaque only cannot take a headstone.',
              confirmLabel: 'Approve the memorial',
            });
            if (answer === null) return;
            try { await api.regApproveMemorial(r.id); setFlash('The memorial is approved.'); load(); }
            catch (e: any) { setErr(e.message); }
          } }] : []),
        ]}
        empty={emptyState('No memorial is recorded.',
          'A memorial is recorded against the plot it stands on, from the plot register.')} />
      {edit && <MemorialDialog memorial={edit} interments={[]} onClose={() => setEdit(null)}
        onSaved={(msg: string) => { setEdit(null); setFlash(msg); load(); }} />}
    </Panel>
  );
}

function MemorialDialog({ memorial, interments, onClose, onSaved }:
{ memorial: any; interments: any[]; onClose: () => void; onSaved: (m: string) => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...memorial });
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    try { await api.regSaveMemorial(f); onSaved('Saved.'); }
    catch (e: any) { setErr(e.message); }
  }
  return (
    <Modal title={memorial.id ? 'Memorial' : 'Record a memorial'} width={660} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Kind</label>
          <select className="lg-input" value={f.kind || 'headstone'} onChange={(e) => setF({ ...f, kind: e.target.value })}>
            {MEMORIAL_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></div>
        {interments.length > 0 && (
          <div className="lg-flex-2"><label className="lg-label">For which interment</label>
            <select className="lg-input" value={f.intermentId || ''} onChange={(e) => setF({ ...f, intermentId: e.target.value })}>
              <option value="">Not tied to one</option>
              {interments.map((i) => <option key={i.id} value={i.id}>{i.deceasedName}</option>)}
            </select></div>
        )}
      </div>
      <label className="lg-label">Inscription</label>
      <textarea className="lg-input lg-registers-workspace__exhume-dialog-textarea" value={f.inscription || ''} onChange={(e) => setF({ ...f, inscription: e.target.value })} />
      <div className="lg-hint">Recorded as it is to be cut, because the approval is what the mason works from and what the family is held to.</div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Material</label>
          <input className="lg-input" value={f.material || ''} onChange={(e) => setF({ ...f, material: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Mason</label>
          <input className="lg-input" value={f.mason || ''} onChange={(e) => setF({ ...f, mason: e.target.value })} /></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Applied</label>
          <DateInput type="date" className="lg-input" value={f.appliedDate || ''} onChange={(e) => setF({ ...f, appliedDate: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Installed</label>
          <DateInput type="date" className="lg-input" value={f.installedDate || ''} onChange={(e) => setF({ ...f, installedDate: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Last inspected</label>
          <DateInput type="date" className="lg-input" value={f.lastInspected || ''} onChange={(e) => setF({ ...f, lastInspected: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Condition</label>
          <input className="lg-input" value={f.condition || ''} onChange={(e) => setF({ ...f, condition: e.target.value })} placeholder="Leaning, kerbing cracked" /></div>
      </div>
      <label className="lg-label">Note</label>
      <textarea className="lg-input lg-registers-workspace__memorial-dialog-textarea" value={f.note || ''} onChange={(e) => setF({ ...f, note: e.target.value })} />
    </Modal>
  );
}

/* ---- Leases and licences ------------------------------------------------- */
function Leases({ canEdit, canInvoice, go }: { canEdit: boolean; canInvoice: boolean; go: (t: string) => void }) {
  const [d, setD] = useState<any>(null);
  const [rows, setRows] = useState<any[]>([]);
  const [state, setState] = useState('');
  const [kind, setKind] = useState('');
  const [search, setSearch] = useState('');
  /* THE VIEW A TILE OPENS. Every figure on the dashboard above was a number an
     officer had to go and find by hand: "6 ending soon" with no way to see
     which six. The tile now sets this, the server defines what each view means
     (see `leaseViewSql`), and it appears in the filter row below so it can be
     seen and cleared like any other filter rather than silently narrowing the
     register. */
  const [view, setView] = useState('');
  const [open, setOpen] = useState<any | null>(null);
  const [edit, setEdit] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [count, setCount] = useState<CountState<{}>>(null);
  const { setFlash, flashRegion } = useFlash();
  const filters = { state: state || undefined, kind: kind || undefined, search: search || undefined, view: view || undefined };
  const load = () => {
    api.regLeases(filters).then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e.message); });
    api.regLeaseTally(filters).then(setCount).catch(() => setCount(countUnavailable()));
    api.regLeaseDashboard().then(setD).catch(() => setD(null));
  };
  useEffect(() => { load(); }, [state, kind, search, view]);
  const read = countRead(count);
  const openDrawer = (id: string) => api.regLease(id).then(setOpen).catch((e: any) => setErr(e.message));
  const cols: GridCol[] = [
    { key: 'reference', label: 'Reference' },
    { key: 'kind', label: 'Kind', render: (r) => label(LEASE_KINDS, r.kind) },
    { key: 'title', label: 'What it is' },
    { key: 'lesseeName', label: 'Lessee' },
    { key: 'premises', label: 'Premises' },
    { key: 'isCommunityLand', label: 'Community land', render: (r) => (r.isCommunityLand ? 'Yes' : '') },
    { key: 'annualRent', label: 'Annualised', align: 'right', render: (r) => fmtMoney(r.annualRent) },
    { key: 'startDate', label: 'Starts', defaultHidden: true, render: (r) => (r.startDate ? fmtDate(r.startDate) : '') },
    { key: 'endDate', label: 'Ends', render: (r) => (r.endDate
      ? <>{fmtDate(r.endDate)}{r.endingSoon ? <StatusChip label="inside the notice period" color="var(--lg-warning)" /> : null}</>
      : <span className="lg-empty">no end date</span>) },
    { key: 'noticeDueDate', label: 'Notice due', render: (r) => (r.noticeDueDate ? fmtDate(r.noticeDueDate) : '') },
    { key: 'nextReviewDate', label: 'Next review', defaultHidden: true, render: (r) => (r.nextReviewDate ? fmtDate(r.nextReviewDate) : '') },
    { key: 'overdueObligations', label: 'Attention', render: (r) => (Number(r.overdueObligations) > 0
      ? <StatusChip label={`${r.overdueObligations} obligation overdue`} color="var(--lg-red-550)" /> : null) },
    { key: 'state', label: 'State', render: (r) => chip(LEASE_STATE, r.state) },
  ];
  return (
    <Panel title="Leases and licences"
      blurb="A tenant or licensee occupying council property. A lease grants exclusive possession and a licence does not, which is a real difference in law, so they are kept apart on the register. The annualised figure is computed from the charges in force and is not a stored total, so it cannot disagree with what is being invoiced.">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {d && (
        <>
          <KpiTiles items={[
            { label: 'Current', value: d.counts.current, context: `${d.counts.leases} leases, ${d.counts.licences} licences`, severity: 'info',
              onClick: () => { setView(''); setKind(''); setState('current'); } },
            { label: 'In holdover', value: d.counts.holdover, context: 'ran out and nobody gave notice', severity: Number(d.counts.holdover) > 0 ? 'crit' : 'good',
              onClick: () => { setView(''); setKind(''); setState('holdover'); } },
            /* NO CHEVRON ON THIS ONE, deliberately. It is a sum of money, not a
               count of leases, so there is no list of eight annualised dollars
               to open. A tile that offered one would be lying about what it is,
               and the whole point of the affordance is that it tells the truth
               about which tiles go somewhere. */
            { label: 'Annualised income', value: fmtMoney(d.annualisedIncome), context: 'from the charges in force', severity: 'info' },
            { label: 'Ending soon', value: (d.ending || []).length, context: `within ${d.endNoticeDays} days`, severity: (d.ending || []).length > 0 ? 'warn' : 'good',
              onClick: () => { setState(''); setKind(''); setView('ending'); } },
            { label: 'Options to decide', value: (d.optionsDue || []).length, context: 'the lessee has to write by a date', severity: (d.optionsDue || []).length > 0 ? 'warn' : 'good',
              onClick: () => { setState(''); setKind(''); setView('optionsDue'); } },
            { label: 'Obligations outstanding', value: (d.obligations || []).length, context: `within ${d.obligationNoticeDays} days or already overdue`, severity: (d.obligations || []).length > 0 ? 'warn' : 'good',
              onClick: () => { setState(''); setKind(''); setView('obligations'); } },
            { label: 'Rent to invoice', value: d.dueToInvoice, context: fmtMoney(d.dueToInvoiceValue), severity: Number(d.dueToInvoice) > 0 ? 'warn' : 'good', onClick: () => go('invoicing') },
            { label: 'Rent in arrears', value: fmtMoney(d.arrearsBalance), context: `${d.arrearsLeases} lease(s) past the due date`, severity: Number(d.arrearsBalance) > 0 ? 'crit' : 'good',
              onClick: () => { setState(''); setKind(''); setView('arrears'); } },
          ]} />
          {Number(d.dueWithNoDebtor) > 0 && (
            <div className="lg-err" role="alert">
              {d.dueWithNoDebtor} charge{Number(d.dueWithNoDebtor) === 1 ? '' : 's'} due to be invoiced {Number(d.dueWithNoDebtor) === 1 ? 'has' : 'have'} no
              debtor on the lease, so there is nobody to invoice. Choose one on the lease and the generator will pick it up.
            </div>
          )}
          {!!(d.ending || []).some((l: any) => l.noticePassed) && (
            <div className="lg-err" role="alert">
              <strong>A lease is past the date the council had to write by.</strong> A lease requiring written notice
              either way extends itself for another term when nobody writes, and the council then cannot go to market or
              recover the premises. The leases concerned are in the register below, with the notice date on each.
            </div>
          )}
        </>
      )}
      <div className="lg-flex lg-gap-3 lg-mb-3 lg-items-end lg-wrap">
        <div className="lg-flex-1 lg-registers-workspace__div-i3"><label className="lg-label">Search</label>
          <input className="lg-input" value={search} onChange={(e) => setSearch(e.target.value)}
            placeholder="Reference, title, lessee or premises" /></div>
        <div><label className="lg-label">Kind</label>
          <select className="lg-input" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">Every kind</option>
            {LEASE_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></div>
        <div><label className="lg-label">State</label>
          <select className="lg-input" value={state} onChange={(e) => setState(e.target.value)}>
            <option value="">Any state</option>
            {Object.entries(LEASE_STATE).map(([k, v]) => <option key={k} value={k}>{v.l}</option>)}
          </select></div>
        <div><label className="lg-label">Needing attention</label>
          <select className="lg-input" value={view} onChange={(e) => setView(e.target.value)}>
            <option value="">Everything</option>
            <option value="ending">Ending soon</option>
            <option value="optionsDue">An option to decide</option>
            <option value="obligations">An obligation outstanding</option>
            <option value="arrears">Rent in arrears</option>
            <option value="reviewsDue">A rent review due</option>
          </select></div>
        <a className="lg-btn--ghost lg-registers-workspace__plot-drawer-link" href={api.regLeaseCsvUrl()}>Download the register</a>
      </div>
      {isCapped(count, rows.length) && (
        <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3 lg-fs-md lg-registers-workspace__plots-box">
          <span>Matching: <b>{read ? read.total.toLocaleString('en-AU') : COUNT_UNREAD}</b></span>
        </div>
      )}
      <CappedRegisterNotice shown={rows.length} count={count} noun="leases and licences"
        advice={<>Search by the lessee&rsquo;s name or the premises. The search runs over the whole register rather than over the rows below.</>} />
      <DataGrid gridId="registers-leases" rows={rows} error={err} columns={cols}
        onRowClick={(r) => openDrawer(r.id)}
        onCreate={canEdit ? () => setEdit({ kind: 'lease', state: 'draft', reviewKind: 'none' }) : undefined}
        createLabel="New lease or licence"
        actions={[{ label: 'Open', onClick: (r) => openDrawer(r.id) }]}
        empty={emptyState('No lease or licence matches.',
          'A council’s halls, sportsgrounds, kiosks, grazing licences, telecommunications leases and community tenancies all belong here. Each one needs its term, its rent as a charge with a frequency, and the period already invoiced, so the first invoice run picks up where the old system stopped.')} />
      {open && <LeaseDrawer lease={open} canEdit={canEdit} canInvoice={canInvoice}
        onClose={() => setOpen(null)}
        onChanged={(msg?: string) => { if (msg) setFlash(msg); api.regLease(open.id).then(setOpen).catch(() => {}); load(); }}
        onEdit={() => setEdit(open)} />}
      {edit && <LeaseDialog lease={edit} onClose={() => setEdit(null)}
        onSaved={(id: string) => { setEdit(null); setFlash('Saved.'); load(); if (open) api.regLease(id).then(setOpen).catch(() => {}); }} />}
    </Panel>
  );
}

function LeaseDrawer({ lease, canEdit, canInvoice, onClose, onChanged, onEdit }:
{ lease: any; canEdit: boolean; canInvoice: boolean; onClose: () => void; onChanged: (m?: string) => void; onEdit: () => void }) {
  const [charge, setCharge] = useState<any | null>(null);
  const [option, setOption] = useState<any | null>(null);
  const [obligation, setObligation] = useState<any | null>(null);
  const [review, setReview] = useState(false);
  const [community, setCommunity] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const confirm = useConfirm();
  useEffect(() => { api.regCommunityLand(lease.id).then(setCommunity).catch(() => setCommunity(null)); }, [lease.id]);
  const inForce = (lease.charges || []).filter((c: any) => !c.supersededBy);
  const history = (lease.charges || []).filter((c: any) => c.supersededBy);
  return (
    <Modal title={`${lease.reference} ${lease.title}`} width={980} onClose={onClose}
      foot={<>
        <a className="lg-btn--ghost lg-registers-workspace__plot-drawer-link" href={api.regLeasePrintUrl(lease.id)} target="_blank" rel="noreferrer">Print the lease record</a>
        {canEdit ? <button className="lg-btn--ghost" onClick={onEdit}>Edit the lease</button> : null}
        {canEdit && lease.state === 'draft'
          ? <button className="lg-btn--ghost" onClick={async () => {
              const c = community;
              if (c && !c.ok) {
                const answer = await confirm.ask({
                  title: 'Make this lease current with steps outstanding?',
                  consequence: <>{c.reasons.map((r: string, i: number) => <p key={i} className="lg-registers-workspace__lease-drawer-para">{r}</p>)}
                    <p className="lg-m-0">Making it current anyway records on the lease that these steps were outstanding, and the reason you give below, so the next person reading the file can see what was done.</p></>,
                  confirmLabel: 'Make it current anyway',
                  danger: true,
                  reason: { label: 'Why it is being made current now', required: true,
                    requiredMessage: 'A reason is needed, because the record is what explains a lease made current with the community land steps missing.' },
                });
                if (answer === null) return;
                try { const x = await api.regActivateLease(lease.id, { force: true, reason: answer }); onChanged(x.message); }
                catch (e: any) { setErr(e.message); }
                return;
              }
              try { const x = await api.regActivateLease(lease.id, {}); onChanged(x.message); }
              catch (e: any) { setErr(e.message); }
            }}>Make it current</button>
          : null}
        {canEdit && !['terminated', 'surrendered'].includes(lease.state)
          ? <button className="lg-btn--ghost" onClick={async () => {
              const answer = await confirm.ask({
                title: `Close ${lease.reference}?`,
                consequence: 'The lease is closed and every charge on it stops, so nothing more is invoiced. Invoices already raised and still unpaid stay in accounts receivable, where they are collected: closing the lease does not write them off.',
                confirmLabel: 'Close the lease',
                danger: true,
                reason: { label: 'What happened', required: true,
                  requiredMessage: 'A termination needs a note saying what happened. It is what the next person reading the file has.' },
              });
              if (answer === null) return;
              try { const x = await api.regTerminateLease(lease.id, { note: answer }); onChanged(x.message); }
              catch (e: any) { setErr(e.message); }
            }}>Close the lease</button>
          : null}
        <button className="lg-btn" onClick={onClose}>Close</button>
      </>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {confirm.node}
      <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3">
        <div><div className="lg-label">Kind</div><div>{label(LEASE_KINDS, lease.kind)}</div></div>
        <div><div className="lg-label">State</div><div>{chip(LEASE_STATE, lease.state)}</div></div>
        <div><div className="lg-label">Lessee</div><div>{lease.lesseeName}{lease.lesseeContact ? <div className="lg-hint">{lease.lesseeContact}</div> : null}</div></div>
        <div><div className="lg-label">Premises</div><div>{lease.premises}</div></div>
        <div><div className="lg-label">Term</div><div>{lease.startDate ? fmtDate(lease.startDate) : 'not recorded'} to {lease.endDate ? fmtDate(lease.endDate) : 'not recorded'}</div></div>
        <div><div className="lg-label">Notice due by</div><div>{lease.noticeDueDate ? fmtDate(lease.noticeDueDate) : <span className="lg-empty">no notice period</span>}</div></div>
        <div><div className="lg-label">Annualised charges</div><div>{fmtMoney(lease.annualRent)}</div></div>
        <div><div className="lg-label">Invoiced to</div><div>{lease.debtorName || <span className="lg-empty">nobody chosen</span>}</div></div>
      </div>
      {lease.state === 'holdover' && (
        <div className="lg-err" role="alert">
          This lease is IN HOLDOVER: it ran out and nobody gave notice either way, so the council is holding over on the
          old rent while it cannot go to market or recover the premises. The notice date watch in the reminders module is
          what prevents this, and it arrives switched off like every other watch.
        </div>
      )}
      {community && !community.ok && (
        <div className="lg-err" role="alert">
          {community.reasons.map((r: string, i: number) => <div key={i} className="lg-mb-2">{r}</div>)}
        </div>
      )}
      {community && community.ok && community.isCommunityLand && (
        <div className="lg-hint">
          This is community land and the steps are recorded: public notice {lease.publicNoticeDate ? `on ${fmtDate(lease.publicNoticeDate)}` : 'given'}
          {lease.ministerialConsentDate ? `, the Minister's consent on ${fmtDate(lease.ministerialConsentDate)}` : ''}.
          {community.termYears ? ` The term is ${community.termYears} years.` : ''}
        </div>
      )}

      <Section title="The charges in force">
        <table className="lg-w-full lg-collapse">
          <thead><tr><th className="lg-th--last">Charge</th><th className="lg-th--last">Description</th><th className="lg-text-right lg-th--last">Amount</th><th className="lg-th--last">Frequency</th><th className="lg-text-right lg-th--last">Annualised</th><th className="lg-th--last">From</th><th className="lg-th--last">Invoiced to</th><th className="lg-th--last"></th></tr></thead>
          <tbody>
            {inForce.map((c: any) => (
              <tr key={c.id}>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{label(CHARGE_KINDS, c.chargeKind)}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{c.description || ''}</td>
                <td className="lg-fs-base lg-text-right lg-tabular lg-registers-workspace__cemetery-dashboard-cell">{fmtMoney(c.amount)}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{label(FREQUENCIES, c.frequency)}</td>
                <td className="lg-fs-base lg-text-right lg-tabular lg-registers-workspace__cemetery-dashboard-cell">{fmtMoney(c.annualised)}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{c.effectiveFrom ? fmtDate(c.effectiveFrom) : ''}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{c.invoicedTo ? fmtDate(c.invoicedTo) : <span className="lg-empty">nothing yet</span>}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{canEdit ? <button className="lg-btn--ghost" onClick={() => setCharge(c)}>Edit</button> : null}</td>
              </tr>
            ))}
            {!inForce.length && <tr><td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell" colSpan={8}><span className="lg-empty">No charge is set up, so nothing is being invoiced. A lease with no rent schedule is invoiced for nothing, every quarter, silently.</span></td></tr>}
          </tbody>
        </table>
        {canEdit ? <button className="lg-btn--ghost" onClick={() => setCharge({ leaseId: lease.id, chargeKind: 'rent', frequency: 'monthly', effectiveFrom: lease.startDate || today(), isTaxable: true })}>Add a charge</button> : null}
        {canEdit && inForce.some((c: any) => c.chargeKind === 'rent')
          ? <button className="lg-btn--ghost" onClick={() => setReview(true)}>Record a rent review</button>
          : canEdit
            ? <div className="lg-hint">A rent review needs a rent charge to review. Add the rent first.</div>
            : null}
        {!!history.length && (
          <div className="lg-hint">
            {history.length} charge{history.length === 1 ? '' : 's'} superseded by a rent review and still readable:{' '}
            {history.map((c: any) => `${fmtMoney(c.amount)} per ${label(FREQUENCIES, c.frequency).toLowerCase()} to ${c.effectiveTo ? fmtDate(c.effectiveTo) : 'an open end'}`).join('; ')}.
            A review creates a new charge rather than editing the old one, so what the tenant was charged last year survives the review.
          </div>
        )}
      </Section>

      <Section title="Options">
        <table className="lg-w-full lg-collapse">
          <thead><tr><th className="lg-th--last">Option</th><th className="lg-th--last">Years</th><th className="lg-th--last">Exercise by</th><th className="lg-th--last">New end date</th><th className="lg-th--last">State</th><th className="lg-th--last"></th></tr></thead>
          <tbody>
            {(lease.options || []).map((o: any) => (
              <tr key={o.id}>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{o.optionNo}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{o.years || ''}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{o.exerciseBy ? fmtDate(o.exerciseBy) : ''}{o.lapsedByDate ? <StatusChip label="date has passed" color="var(--lg-red-550)" /> : null}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{o.newEndDate ? fmtDate(o.newEndDate) : ''}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{o.state === 'exercised' ? <StatusChip label={`exercised ${o.exercisedAt ? fmtDate(o.exercisedAt) : ''}`} color="var(--lg-success)" /> : <StatusChip label={o.state} color={o.state === 'available' ? 'var(--lg-warning)' : MUT} />}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">
                  {canEdit && o.state === 'available'
                    ? <>
                        <button className="lg-btn--ghost" onClick={async () => {
                          try { const x = await api.regDecideOption(o.id, { decision: 'exercised' }); onChanged(x.message); }
                          catch (e: any) { setErr(e.message); }
                        }}>Exercised</button>
                        <button className="lg-btn--ghost" onClick={async () => {
                          try { const x = await api.regDecideOption(o.id, { decision: 'lapsed' }); onChanged(x.message); }
                          catch (e: any) { setErr(e.message); }
                        }}>Lapsed</button>
                      </>
                    : null}
                  {canEdit ? <button className="lg-btn--ghost" onClick={() => setOption(o)}>Edit</button> : null}
                </td>
              </tr>
            ))}
            {!(lease.options || []).length && <tr><td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell" colSpan={6}><span className="lg-empty">No option is recorded.</span></td></tr>}
          </tbody>
        </table>
        {canEdit ? <button className="lg-btn--ghost" onClick={() => setOption({ leaseId: lease.id, optionNo: (lease.options || []).length + 1 })}>Add an option</button> : null}
        <div className="lg-hint">
          An option is exercised or it lapses, and both are facts with dates: "two by five years" on one field cannot say
          which of them was taken. Exercising one moves the lease&rsquo;s end date, which is the whole point of recording it.
        </div>
      </Section>

      <Section title="Obligations">
        <table className="lg-w-full lg-collapse">
          <thead><tr><th className="lg-th--last">Obligation</th><th className="lg-th--last">Who</th><th className="lg-th--last">Due</th><th className="lg-th--last">Evidence</th><th className="lg-th--last">State</th><th className="lg-th--last"></th></tr></thead>
          <tbody>
            {(lease.obligations || []).map((o: any) => (
              <tr key={o.id}>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{o.name}<div className="lg-hint">{label(OBLIGATION_KINDS, o.kind)}{o.recursMonths ? `, every ${o.recursMonths} month(s)` : ', one off'}</div></td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{o.responsible}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{o.dueDate ? fmtDate(o.dueDate) : ''}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{o.evidenceReference || ''}{o.evidenceExpiry ? <div className="lg-hint">expires {fmtDate(o.evidenceExpiry)}</div> : null}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{o.satisfiedAt
                  ? <StatusChip label="met" color="var(--lg-success)" />
                  : (o.overdue || o.evidenceExpired)
                    ? <StatusChip label={o.evidenceExpired ? 'evidence expired' : 'overdue'} color="var(--lg-red-550)" />
                    : <StatusChip label="outstanding" color="var(--lg-warning)" />}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">
                  {canEdit ? <button className="lg-btn--ghost" onClick={() => setObligation(o)}>Edit</button> : null}
                  {canEdit && !o.satisfiedAt
                    ? <button className="lg-btn--ghost" onClick={async () => {
                        try { const x = await api.regSatisfyObligation(o.id, {}); onChanged(x.message); }
                        catch (e: any) { setErr(e.message); }
                      }}>Record it as met</button> : null}
                </td>
              </tr>
            ))}
            {!(lease.obligations || []).length && <tr><td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell" colSpan={6}><span className="lg-empty">No obligation is recorded.</span></td></tr>}
          </tbody>
        </table>
        {canEdit ? <button className="lg-btn--ghost" onClick={() => setObligation({ leaseId: lease.id, kind: 'insurance', responsible: 'lessee', recursMonths: 12 })}>Add an obligation</button> : null}
        <div className="lg-hint">
          Satisfying a RECURRING obligation sets the next due date rather than ending it. An annual certificate of
          currency produced this year is due again next year, and an obligation that went quiet after the first
          certificate is how a council finds out in year three that its tenant has been uninsured.
        </div>
      </Section>

      <Section title="Rent reviews">
        <table className="lg-w-full lg-collapse">
          <thead><tr><th className="lg-th--last">Date</th><th className="lg-th--last">Kind</th><th className="lg-text-right lg-th--last">From</th><th className="lg-text-right lg-th--last">To</th><th className="lg-text-right lg-th--last">Movement</th><th className="lg-th--last">Effective</th><th className="lg-th--last">Working</th></tr></thead>
          <tbody>
            {(lease.reviews || []).map((r: any) => (
              <tr key={r.id}>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{fmtDate(r.reviewDate)}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{label(REVIEW_KINDS, r.kind)}</td>
                <td className="lg-fs-base lg-text-right lg-tabular lg-registers-workspace__cemetery-dashboard-cell">{fmtMoney(r.oldAmount)}</td>
                <td className="lg-fs-base lg-text-right lg-tabular lg-registers-workspace__cemetery-dashboard-cell">{fmtMoney(r.newAmount)}</td>
                <td className="lg-fs-base lg-text-right lg-tabular lg-registers-workspace__cemetery-dashboard-cell">{r.percentApplied == null ? '' : `${r.percentApplied}%`}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{r.effectiveFrom ? fmtDate(r.effectiveFrom) : ''}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{r.indexFrom && r.indexTo ? `${r.indexTo} over ${r.indexFrom}${r.indexSeries ? `, ${r.indexSeries}` : ''}` : (r.note || '')}</td>
              </tr>
            ))}
            {!(lease.reviews || []).length && <tr><td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell" colSpan={7}><span className="lg-empty">No rent review has been recorded.</span></td></tr>}
          </tbody>
        </table>
      </Section>

      <Section title="Invoices raised from this lease">
        <table className="lg-w-full lg-collapse">
          <thead><tr><th className="lg-th--last">Period</th><th className="lg-text-right lg-th--last">Amount</th><th className="lg-th--last">Invoice</th><th className="lg-th--last">Status</th><th className="lg-text-right lg-th--last">Balance</th><th className="lg-th--last">Raised</th></tr></thead>
          <tbody>
            {(lease.invoices || []).map((i: any) => (
              <tr key={i.id}>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{fmtDate(i.periodFrom)} to {fmtDate(i.periodTo)}</td>
                <td className="lg-fs-base lg-text-right lg-tabular lg-registers-workspace__cemetery-dashboard-cell">{fmtMoney(i.amount)}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{i.invoiceNumber || <span className="lg-empty">not linked</span>}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{i.invoiceStatus || ''}</td>
                <td className="lg-fs-base lg-text-right lg-tabular lg-registers-workspace__cemetery-dashboard-cell">{i.balance == null ? '' : fmtMoney(i.balance)}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{fmtDateTime(i.raisedAt)}{i.raisedByName ? <div className="lg-hint">{i.raisedByName}</div> : null}</td>
              </tr>
            ))}
            {!(lease.invoices || []).length && <tr><td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell" colSpan={6}><span className="lg-empty">Nothing has been invoiced from this lease yet.</span></td></tr>}
          </tbody>
        </table>
        <div className="lg-hint">
          One row per period invoiced, so what was charged for which period is readable from the register as well as from
          accounts receivable. A unique index on the period is what makes running the generator twice a database refusal
          rather than a duplicate the tenant disputes.
        </div>
      </Section>

      <Section title="Documents on this lease">
        <FileDocuments register="lease_agreement" recordId={lease.id}
          title="The executed agreement, the plan, the certificates and the notices" />
      </Section>

      {charge && <ChargeDialog charge={charge} onClose={() => setCharge(null)}
        onSaved={() => { setCharge(null); onChanged('Saved.'); }} />}
      {option && <OptionDialog option={option} onClose={() => setOption(null)}
        onSaved={() => { setOption(null); onChanged('Saved.'); }} />}
      {obligation && <ObligationDialog obligation={obligation} onClose={() => setObligation(null)}
        onSaved={() => { setObligation(null); onChanged('Saved.'); }} />}
      {review && <ReviewDialog lease={lease} onClose={() => setReview(false)}
        onSaved={(msg: string) => { setReview(false); onChanged(msg); }} />}
    </Modal>
  );
}

function LeaseDialog({ lease, onClose, onSaved }:
{ lease: any; onClose: () => void; onSaved: (id: string) => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...lease });
  const [customers, setCustomers] = useState<any[]>([]);
  const [debtors, setDebtors] = useState<any[]>([]);
  const [properties, setProperties] = useState<any[]>([]);
  const [contracts, setContracts] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.regPickCustomers().then(setCustomers).catch(() => setCustomers([]));
    api.regPickDebtors().then(setDebtors).catch(() => setDebtors([]));
    api.regPickProperties().then(setProperties).catch(() => setProperties([]));
    api.regPickContracts().then(setContracts).catch(() => setContracts([]));
  }, []);
  async function save() {
    try { const r = await api.regSaveLease(f); onSaved(r.id || lease.id); }
    catch (e: any) { setErr(e.message); }
  }
  const derivedNotice = f.endDate && f.noticeDays
    ? new Date(new Date(f.endDate).getTime() - Number(f.noticeDays) * 86400000).toISOString().slice(0, 10)
    : null;
  return (
    <Modal title={lease.id ? `${lease.reference} ${lease.title}` : 'New lease or licence'} width={820} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      {!lease.id && (
        <div className="lg-hint lg-mb-3" >
          The RENT is not on this form. It goes on the lease as a charge with an amount, a frequency and the period
          already invoiced, so the first invoice run after go-live picks up where the old system stopped rather than
          billing the tenant from the start of their lease.
        </div>
      )}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Kind</label>
          <select className="lg-input" value={f.kind || 'lease'} onChange={(e) => setF({ ...f, kind: e.target.value })}>
            {LEASE_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          <div className="lg-hint">A lease grants exclusive possession and a licence does not. That is a real difference in law and the register keeps them apart.</div></div>
        <div className="lg-flex-2">
          <label className="lg-label" htmlFor={form.id('title')}>What it is<RequiredMark /></label>
          <input {...form.require('title', 'The title', f.title)} className="lg-input" value={f.title || ''}
            onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="Glenview Memorial Hall" /></div>
        <div className="lg-flex-1"><label className="lg-label">Reference</label>
          <input className="lg-input" value={f.reference || ''} onChange={(e) => setF({ ...f, reference: e.target.value })}
            disabled={!!lease.id} placeholder="issued automatically" />
          <div className="lg-hint">Left empty the register issues one. A lease brought across keeps the number on the deed.</div></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-2">
          <label className="lg-label" htmlFor={form.id('lesseeName')}>Lessee<RequiredMark /></label>
          <input {...form.require('lesseeName', 'The lessee', f.lesseeName)} className="lg-input" value={f.lesseeName || ''}
            onChange={(e) => setF({ ...f, lesseeName: e.target.value })} /></div>
        <div className="lg-flex-2"><label className="lg-label">Their customer record</label>
          <select className="lg-input" value={f.lesseeCustomerId || ''} onChange={(e) => setF({ ...f, lesseeCustomerId: e.target.value })}>
            <option value="">Not in the register</option>
            {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select></div>
        <div className="lg-flex-1"><label className="lg-label">Contact</label>
          <input className="lg-input" value={f.lesseeContact || ''} onChange={(e) => setF({ ...f, lesseeContact: e.target.value })} /></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-2">
          <label className="lg-label" htmlFor={form.id('premises')}>Premises<RequiredMark /></label>
          <input {...form.require('premises', 'The premises', f.premises)} className="lg-input" value={f.premises || ''}
            onChange={(e) => setF({ ...f, premises: e.target.value })} /></div>
        <div className="lg-flex-2"><label className="lg-label">The council property it is on</label>
          <select className="lg-input" value={f.propertyId || ''} onChange={(e) => setF({ ...f, propertyId: e.target.value })}>
            <option value="">Not a property in the register</option>
            {properties.map((p) => <option key={p.id} value={p.id}>{p.address}</option>)}
          </select></div>
      </div>
      <label className="lg-label">Permitted use</label>
      <input className="lg-input" value={f.permittedUse || ''} onChange={(e) => setF({ ...f, permittedUse: e.target.value })}
        placeholder="Meetings, archive storage and a monthly public open day." />
      <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-mt-2" >
        <input type="checkbox" checked={f.isCommunityLand === true} onChange={(e) => setF({ ...f, isCommunityLand: e.target.checked })} />
        The land is classified as community land
      </label>
      {f.isCommunityLand === true && (
        <>
          <div className="lg-flex lg-gap-3">
            <div className="lg-flex-1"><label className="lg-label">Public notice given</label>
              <DateInput type="date" className="lg-input" value={f.publicNoticeDate || ''} onChange={(e) => setF({ ...f, publicNoticeDate: e.target.value })} /></div>
            <div className="lg-flex-1"><label className="lg-label">The Minister&rsquo;s consent</label>
              <DateInput type="date" className="lg-input" value={f.ministerialConsentDate || ''} onChange={(e) => setF({ ...f, ministerialConsentDate: e.target.value })} /></div>
          </div>
          <div className="lg-hint">
            Leasing or licensing community land requires public notice under section 47 or 47A of the Local Government
            Act, and a term over five years can require the Minister&rsquo;s consent. The product cannot give the consent;
            what it does is refuse to make the lease current with the steps missing, and name every one of them at once.
          </div>
        </>
      )}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Starts</label>
          <DateInput type="date" className="lg-input" value={f.startDate || ''} onChange={(e) => setF({ ...f, startDate: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Ends</label>
          <DateInput type="date" className="lg-input" value={f.endDate || ''} onChange={(e) => setF({ ...f, endDate: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Notice in days</label>
          <input type="number" min="0" className="lg-input" value={f.noticeDays ?? ''} onChange={(e) => setF({ ...f, noticeDays: e.target.value })} />
          <div className="lg-hint">{derivedNotice
            ? `Notice is then due by ${fmtDate(derivedNotice)}, which is the date the reminder watches.`
            : 'The notice date is computed from the end date and this number, so there is no date to mistype.'}</div></div>
        <div className="lg-flex-1"><label className="lg-label">State</label>
          <select className="lg-input" value={f.state || 'draft'} onChange={(e) => setF({ ...f, state: e.target.value })}>
            {Object.entries(LEASE_STATE).map(([k, v]) => <option key={k} value={k}>{v.l}</option>)}
          </select></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">How the rent moves</label>
          <select className="lg-input" value={f.reviewKind || 'none'} onChange={(e) => setF({ ...f, reviewKind: e.target.value })}>
            {REVIEW_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></div>
        {f.reviewKind === 'fixed_percent' && (
          <div className="lg-flex-1"><label className="lg-label">Percentage</label>
            <input type="number" step="0.01" className="lg-input" value={f.reviewPercent ?? ''} onChange={(e) => setF({ ...f, reviewPercent: e.target.value })} /></div>
        )}
        <div className="lg-flex-1"><label className="lg-label">Review month</label>
          <input type="number" min="1" max="12" className="lg-input" value={f.reviewMonth ?? ''} onChange={(e) => setF({ ...f, reviewMonth: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Next review due</label>
          <DateInput type="date" className="lg-input" value={f.nextReviewDate || ''} onChange={(e) => setF({ ...f, nextReviewDate: e.target.value })} /></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-2"><label className="lg-label">Invoice the rent to</label>
          <select className="lg-input" value={f.debtorId || ''} onChange={(e) => setF({ ...f, debtorId: e.target.value })}>
            <option value="">Nobody chosen yet</option>
            {debtors.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
          <div className="lg-hint">Without a debtor the invoice generator has nobody to invoice and reports the lease rather than skipping it quietly.</div></div>
        <div className="lg-flex-1"><label className="lg-label">Bond</label>
          <input type="number" step="0.01" className="lg-input" value={f.bondAmount ?? ''} onChange={(e) => setF({ ...f, bondAmount: e.target.value })} /></div>
        <div className="lg-flex-1 lg-pt-6">
          <label className="lg-hint lg-flex lg-items-center lg-gap-2" >
            <input type="checkbox" checked={f.bondHeld === true} onChange={(e) => setF({ ...f, bondHeld: e.target.checked })} /> The bond is held
          </label></div>
        <div className="lg-flex-2"><label className="lg-label">Managed as a contract</label>
          <select className="lg-input" value={f.contractId || ''} onChange={(e) => setF({ ...f, contractId: e.target.value })}>
            <option value="">Not linked to a contract</option>
            {contracts.map((c) => <option key={c.id} value={c.id}>{c.number} {c.title}</option>)}
          </select></div>
      </div>
      <label className="lg-label">Notes</label>
      <textarea className="lg-input lg-registers-workspace__plot-dialog-textarea" value={f.notes || ''} onChange={(e) => setF({ ...f, notes: e.target.value })} />
    </Modal>
  );
}

function ChargeDialog({ charge, onClose, onSaved }: { charge: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...charge });
  const [accounts, setAccounts] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.regPickAccounts().then(setAccounts).catch(() => setAccounts([])); }, []);
  async function save() {
    try { await api.regSaveCharge(f); onSaved(); }
    catch (e: any) { setErr(e.message); }
  }
  return (
    <Modal title={charge.id ? 'Charge on the lease' : 'Add a charge'} width={680} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      {!!charge.invoicedTo && (
        <div className="lg-hint lg-mb-3" >
          This charge has been invoiced to {fmtDate(charge.invoicedTo)}, so its AMOUNT cannot be changed: that would
          restate what the tenant has already been billed. A new amount from a date is a rent review, which creates the
          new charge and leaves this one readable.
        </div>
      )}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Charge</label>
          <select className="lg-input" value={f.chargeKind || 'rent'} onChange={(e) => setF({ ...f, chargeKind: e.target.value })}>
            {CHARGE_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></div>
        <div className="lg-flex-2"><label className="lg-label">Description</label>
          <input className="lg-input" value={f.description || ''} onChange={(e) => setF({ ...f, description: e.target.value })} /></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Amount per period</label>
          <input type="number" step="0.01" className="lg-input" value={f.amount ?? ''} onChange={(e) => setF({ ...f, amount: e.target.value })}
            disabled={!!charge.invoicedTo} /></div>
        <div className="lg-flex-1"><label className="lg-label">Frequency</label>
          <select className="lg-input" value={f.frequency || 'monthly'} onChange={(e) => setF({ ...f, frequency: e.target.value })}>
            {FREQUENCIES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></div>
        <div className="lg-flex-1 lg-pt-6">
          <label className="lg-hint lg-flex lg-items-center lg-gap-2" >
            <input type="checkbox" checked={f.isTaxable !== false} onChange={(e) => setF({ ...f, isTaxable: e.target.checked })} /> GST applies
          </label></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Effective from</label>
          <DateInput type="date" className="lg-input" value={f.effectiveFrom || ''} onChange={(e) => setF({ ...f, effectiveFrom: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Effective to</label>
          <DateInput type="date" className="lg-input" value={f.effectiveTo || ''} onChange={(e) => setF({ ...f, effectiveTo: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Already invoiced to</label>
          <DateInput type="date" className="lg-input" value={f.invoicedTo || ''} onChange={(e) => setF({ ...f, invoicedTo: e.target.value })} disabled={!!charge.id} />
          <div className="lg-hint">{charge.id
            ? 'Maintained by the invoice generator from here on.'
            : 'The last day the old system billed. This is what makes the first run pick up where it stopped rather than billing from the start of the lease.'}</div></div>
      </div>
      <label className="lg-label">Revenue account</label>
      <select className="lg-input" value={f.revenueAccountId || ''} onChange={(e) => setF({ ...f, revenueAccountId: e.target.value })}>
        <option value="">Use the register default</option>
        {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
      </select>
      <label className="lg-label">Note</label>
      <input className="lg-input" value={f.note || ''} onChange={(e) => setF({ ...f, note: e.target.value })} />
    </Modal>
  );
}

function OptionDialog({ option, onClose, onSaved }: { option: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...option });
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    try { await api.regSaveOption(f); onSaved(); }
    catch (e: any) { setErr(e.message); }
  }
  return (
    <Modal title={option.id ? `Option ${option.optionNo}` : 'Add an option'} width={600} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Option number</label>
          <input type="number" min="1" className="lg-input" value={f.optionNo ?? 1} onChange={(e) => setF({ ...f, optionNo: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Years</label>
          <input type="number" step="0.5" className="lg-input" value={f.years ?? ''} onChange={(e) => setF({ ...f, years: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Exercise by</label>
          <DateInput type="date" className="lg-input" value={f.exerciseBy || ''} onChange={(e) => setF({ ...f, exerciseBy: e.target.value })} />
          <div className="lg-hint">The date the lessee has to write by, which is the date the council has to be ready for.</div></div>
        <div className="lg-flex-1"><label className="lg-label">New end date</label>
          <DateInput type="date" className="lg-input" value={f.newEndDate || ''} onChange={(e) => setF({ ...f, newEndDate: e.target.value })} />
          <div className="lg-hint">Left empty, exercising it adds the years above to the lease&rsquo;s end date.</div></div>
      </div>
      <label className="lg-label">Note</label>
      <input className="lg-input" value={f.note || ''} onChange={(e) => setF({ ...f, note: e.target.value })} />
    </Modal>
  );
}

function ObligationDialog({ obligation, onClose, onSaved }: { obligation: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...obligation });
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    try { await api.regSaveObligation(f); onSaved(); }
    catch (e: any) { setErr(e.message); }
  }
  return (
    <Modal title={obligation.id ? obligation.name : 'Add an obligation'} width={680} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Kind</label>
          <select className="lg-input" value={f.kind || 'insurance'} onChange={(e) => setF({ ...f, kind: e.target.value })}>
            {OBLIGATION_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></div>
        <div className="lg-flex-2">
          <label className="lg-label" htmlFor={form.id('name')}>Name<RequiredMark /></label>
          <input {...form.require('name', 'The name', f.name)} className="lg-input" value={f.name || ''}
            onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Public liability certificate of currency" /></div>
        <div className="lg-flex-1"><label className="lg-label">Whose</label>
          <select className="lg-input" value={f.responsible || 'lessee'} onChange={(e) => setF({ ...f, responsible: e.target.value })}>
            <option value="lessee">The lessee</option><option value="council">The council</option><option value="both">Both</option>
          </select></div>
      </div>
      <label className="lg-label">What it requires</label>
      <textarea className="lg-input lg-registers-workspace__plot-dialog-textarea" value={f.detail || ''} onChange={(e) => setF({ ...f, detail: e.target.value })}
        placeholder="Twenty million dollars public liability, the council named as an interested party." />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Due</label>
          <DateInput type="date" className="lg-input" value={f.dueDate || ''} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Recurs every</label>
          <input type="number" min="1" className="lg-input" value={f.recursMonths ?? ''} onChange={(e) => setF({ ...f, recursMonths: e.target.value })} placeholder="months" />
          <div className="lg-hint">Left empty it is a one-off. With a number, satisfying it sets the next due date rather than ending it.</div></div>
        <div className="lg-flex-1"><label className="lg-label">Notice in days</label>
          <input type="number" min="0" className="lg-input" value={f.noticeDays ?? ''} onChange={(e) => setF({ ...f, noticeDays: e.target.value })} /></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-2"><label className="lg-label">Evidence produced</label>
          <input className="lg-input" value={f.evidenceReference || ''} onChange={(e) => setF({ ...f, evidenceReference: e.target.value })}
            placeholder="CoC 2024-118044" /></div>
        <div className="lg-flex-1"><label className="lg-label">Evidence expires</label>
          <DateInput type="date" className="lg-input" value={f.evidenceExpiry || ''} onChange={(e) => setF({ ...f, evidenceExpiry: e.target.value })} />
          <div className="lg-hint">Watched as well as the due date, because a certificate accepted last year expires on its own terms.</div></div>
      </div>
      <label className="lg-label">Note</label>
      <input className="lg-input" value={f.note || ''} onChange={(e) => setF({ ...f, note: e.target.value })} />
    </Modal>
  );
}

function ReviewDialog({ lease, onClose, onSaved }: { lease: any; onClose: () => void; onSaved: (m: string) => void }) {
  const form = useDialogForm();
  const rent = (lease.charges || []).find((c: any) => !c.supersededBy && c.chargeKind === 'rent');
  const [f, setF] = useState<any>({
    leaseId: lease.id, chargeId: rent?.id, kind: lease.reviewKind && lease.reviewKind !== 'none' ? lease.reviewKind : 'cpi',
    percent: lease.reviewPercent, reviewDate: today(), effectiveFrom: today(),
    indexSeries: 'Consumer Price Index, All Groups, Sydney',
  });
  const [preview, setPreview] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  async function doPreview() {
    try { const p = await api.regPreviewReview(f); setPreview(p); setErr(null); }
    catch (e: any) { setPreview(null); setErr(e.message); }
  }
  async function apply() {
    try { const r = await api.regApplyReview(f); onSaved(r.message); }
    catch (e: any) { setErr(e.message); }
  }
  return (
    <Modal title={`Rent review, ${lease.reference}`} width={720} onClose={onClose}
      foot={<>
        <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button className="lg-btn--ghost" onClick={doPreview}>Show the working</button>
        {preview && preview.ok
          ? <><>{form.whyDisabled}</><button {...form.saveButton(apply)} className="lg-btn">Apply the review</button></>
          : <div className="lg-hint">Show the working first. Nothing is applied until the figures are on the screen.</div>}
      </>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      <div className="lg-hint lg-mb-3" >
        Applying a review creates a NEW charge from the date you give and closes the old one the day before, so what the
        tenant was charged last year is still readable afterwards. The index numbers are entered rather than fetched: the
        Australian Bureau of Statistics series a lease names is the lease&rsquo;s own term, and a product that guessed
        would be wrong quietly.
      </div>
      {!rent && <div className="lg-err" role="alert">There is no rent charge in force on this lease to review. Add the rent first.</div>}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Kind</label>
          <select className="lg-input" value={f.kind} onChange={(e) => { setF({ ...f, kind: e.target.value }); setPreview(null); }}>
            {REVIEW_KINDS.filter(([k]) => k !== 'none').map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></div>
        <div className="lg-flex-1"><label className="lg-label">Review date</label>
          <DateInput type="date" className="lg-input" value={f.reviewDate || ''} onChange={(e) => setF({ ...f, reviewDate: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Effective from</label>
          <DateInput type="date" className="lg-input" value={f.effectiveFrom || ''} onChange={(e) => { setF({ ...f, effectiveFrom: e.target.value }); setPreview(null); }} />
          <div className="lg-hint">Must be after the period already invoiced, or the review would restate what the tenant has been billed.</div></div>
      </div>
      {f.kind === 'cpi' && (
        <>
          <div className="lg-flex lg-gap-3">
            <div className="lg-flex-1"><label className="lg-label">Index at the last review</label>
              <input type="number" step="0.1" className="lg-input" value={f.indexFrom ?? ''} onChange={(e) => { setF({ ...f, indexFrom: e.target.value }); setPreview(null); }} /></div>
            <div className="lg-flex-1"><label className="lg-label">Index now</label>
              <input type="number" step="0.1" className="lg-input" value={f.indexTo ?? ''} onChange={(e) => { setF({ ...f, indexTo: e.target.value }); setPreview(null); }} /></div>
          </div>
          <label className="lg-label">Which series</label>
          <input className="lg-input" value={f.indexSeries || ''} onChange={(e) => setF({ ...f, indexSeries: e.target.value })} />
          <div className="lg-hint">Kept with the two numbers, so the tenant can be shown the working.</div>
        </>
      )}
      {f.kind === 'fixed_percent' && (
        <>
          <label className="lg-label">Percentage</label>
          <input type="number" step="0.01" className="lg-input" value={f.percent ?? ''} onChange={(e) => { setF({ ...f, percent: e.target.value }); setPreview(null); }} />
        </>
      )}
      {(f.kind === 'market' || f.kind === 'as_agreed') && (
        <>
          <label className="lg-label">The new amount</label>
          <input type="number" step="0.01" className="lg-input" value={f.newAmount ?? ''} onChange={(e) => { setF({ ...f, newAmount: e.target.value }); setPreview(null); }} />
          <div className="lg-hint">A market or negotiated review is the amount agreed rather than a movement, so no percentage is computed.</div>
        </>
      )}
      {preview && (
        <div className="lg-mt-3 lg-p-3 lg-registers-workspace__review-dialog-panel">
          <div className="lg-flex lg-gap-6 lg-wrap">
            <div><div className="lg-label">From</div><div>{fmtMoney(preview.oldAmount)} per {label(FREQUENCIES, preview.frequency).toLowerCase()}</div></div>
            <div><div className="lg-label">To</div><div><b>{fmtMoney(preview.newAmount)}</b> per {label(FREQUENCIES, preview.frequency).toLowerCase()}</div></div>
            <div><div className="lg-label">Movement</div><div>{preview.percent == null ? 'not a percentage' : `${preview.percent}%`}</div></div>
            <div><div className="lg-label">A year</div><div>{fmtMoney(preview.annualisedChange)} more</div></div>
            <div><div className="lg-label">From</div><div>{fmtDate(preview.effectiveFrom)}</div></div>
          </div>
          {preview.working ? <div className="lg-hint lg-mt-2" >{preview.working}</div> : null}
          {!preview.ok && <div className="lg-err lg-mt-2" role="alert">{preview.reasons.join(' ')}</div>}
        </div>
      )}
    </Modal>
  );
}

/* ---- Rent to invoice ----------------------------------------------------- */
function Invoicing({ canInvoice }: { canInvoice: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [asAt, setAsAt] = useState(today());
  const [chosen, setChosen] = useState<Record<string, boolean>>({});
  const [result, setResult] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const confirm = useConfirm();
  const { setFlash, flashRegion } = useFlash();
  const load = () => api.regDueCharges(asAt)
    .then((r) => { setRows(r); setChosen({}); setErr(null); }).catch((e: any) => { setRows([]); setErr(e.message); });
  useEffect(() => { load(); }, [asAt]);
  const invoiceable = rows.filter((r) => !r.noDebtor);
  const picked = invoiceable.filter((r) => chosen[r.chargeId]);
  const total = (picked.length ? picked : invoiceable).reduce((t, r) => t + Number(r.amount || 0), 0);
  const noDebtor = rows.filter((r) => r.noDebtor);
  const cols: GridCol[] = [
    { key: 'pick', label: '', render: (r) => (r.noDebtor
      ? <span className="lg-empty">no debtor</span>
      : <input type="checkbox" checked={!!chosen[r.chargeId]} onChange={(e) => setChosen({ ...chosen, [r.chargeId]: e.target.checked })} />) },
    { key: 'reference', label: 'Lease' },
    { key: 'title', label: 'What it is' },
    { key: 'lesseeName', label: 'Lessee' },
    { key: 'chargeKind', label: 'Charge', render: (r) => label(CHARGE_KINDS, r.chargeKind) },
    { key: 'periodFrom', label: 'Period', render: (r) => `${fmtDate(r.periodFrom)} to ${fmtDate(r.periodTo)}` },
    { key: 'invoicedTo', label: 'Invoiced to', render: (r) => (r.invoicedTo ? fmtDate(r.invoicedTo) : <span className="lg-empty">nothing yet</span>) },
    { key: 'frequency', label: 'Frequency', render: (r) => label(FREQUENCIES, r.frequency) },
    { key: 'amount', label: 'Amount', align: 'right', render: (r) => fmtMoney(r.amount) },
    { key: 'isTaxable', label: 'GST', render: (r) => (r.isTaxable === false ? 'No' : 'Yes') },
  ];
  return (
    <Panel title="Rent due to be invoiced"
      blurb="One answer, computed from the charge schedule: each charge carries the period it has been invoiced to, so the next period starts the day after. Running this twice cannot bill a tenant twice, and that is a unique index in the database rather than a check in code. The period is trimmed to the lease's own end, so a lease that finished mid-quarter is not billed for the quarter.">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {confirm.node}
      <div className="lg-flex lg-gap-3 lg-mb-3 lg-items-end lg-wrap">
        <div><label className="lg-label">Due as at</label>
          <DateInput type="date" className="lg-input" value={asAt} onChange={(e) => setAsAt(e.target.value)} />
          <div className="lg-hint">A charge is due when its next period has started on or before this date.</div></div>
        <div className="lg-hint lg-pb-2" >
          {invoiceable.length} charge(s) ready, totalling <b>{fmtMoney(total)}</b> excluding GST
          {picked.length ? `, of which ${picked.length} selected` : ''}
        </div>
        {canInvoice && invoiceable.length > 0
          ? <button className="lg-btn" onClick={async () => {
              const list = picked.length ? picked : invoiceable;
              const answer = await confirm.ask({
                title: `Raise ${list.length} invoice line(s)?`,
                consequence: `This raises accounts receivable invoices for ${list.length} charge(s) totalling ${fmtMoney(list.reduce((t, r) => t + Number(r.amount || 0), 0))} excluding GST, one invoice per lease. The periods are claimed first, so a second run cannot bill the same period again; if an invoice fails to raise, its period is released and left due rather than being quietly marked as billed.`,
                confirmLabel: 'Raise the invoices',
              });
              if (answer === null) return;
              try {
                const r = await api.regGenerateInvoices({ asAt, chargeIds: picked.length ? picked.map((p) => p.chargeId) : undefined });
                setResult(r); setFlash(r.message); load();
              } catch (e: any) { setErr(e.message); }
            }}>Raise the invoices</button>
          : canInvoice
            ? null
            : <div className="lg-hint lg-pb-2" >Raising an invoice needs the registers.invoice permission, because it moves money.</div>}
      </div>
      {!!noDebtor.length && (
        <div className="lg-err" role="alert">
          <strong>{noDebtor.length} charge{noDebtor.length === 1 ? '' : 's'} {noDebtor.length === 1 ? 'is' : 'are'} due and {noDebtor.length === 1 ? 'has' : 'have'} no debtor on the lease, so there is nobody to invoice.</strong>{' '}
          {noDebtor.map((r) => r.reference).join(', ')}. Choose who the rent is invoiced to on each lease and the
          generator picks it up. They are named rather than skipped quietly, because a charge nobody invoices is a charge
          a council finds out about at the end of the year.
        </div>
      )}
      {result && (
        <div className="lg-mb-3 lg-p-3 lg-registers-workspace__invoicing-panel">
          <div><b>{result.raised}</b> invoice(s) raised, {fmtMoney(result.total)} in total.</div>
          {(result.invoices || []).map((i: any) => (
            <div key={i.invoiceId} className="lg-hint">{i.reference}: invoice {i.invoiceNumber}, {fmtMoney(i.total)} over {i.lines} line(s).</div>
          ))}
          {(result.problems || []).map((p: string, idx: number) => (
            <div key={idx} className="lg-hint lg-registers-workspace__invoicing-box">{p}</div>
          ))}
        </div>
      )}
      <DataGrid gridId="registers-due" rows={rows} error={err} columns={cols}
        empty={emptyState('Nothing is due to be invoiced.',
          'A charge becomes due when its next period starts. A lease with no charge on its schedule is invoiced for nothing, every quarter, and the go-live checklist reports that rather than leaving it silent.')} />
    </Panel>
  );
}

/* ---- The legal document register ----------------------------------------- */
function Legal({ canLegal }: { canLegal: boolean }) {
  const [d, setD] = useState<any>(null);
  const [rows, setRows] = useState<any[]>([]);
  const [category, setCategory] = useState('');
  const [state, setState] = useState('');
  const [currentOnly, setCurrentOnly] = useState(true);
  const [search, setSearch] = useState('');
  /* The view a tile opens. The server owns what each one means, so the list a
     tile opens is the list its count was taken from. See `legalViewSql`. */
  const [view, setView] = useState('');
  const [open, setOpen] = useState<any | null>(null);
  const [edit, setEdit] = useState<any | null>(null);
  const [supersede, setSupersede] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [count, setCount] = useState<CountState<{}>>(null);
  const confirm = useConfirm();
  const { setFlash, flashRegion } = useFlash();
  const filters = { category: category || undefined, state: state || undefined, currentOnly: currentOnly || undefined, search: search || undefined, view: view || undefined };
  const load = () => {
    api.regLegal(filters).then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e.message); });
    api.regLegalTally(filters).then(setCount).catch(() => setCount(countUnavailable()));
    api.regLegalDashboard().then(setD).catch(() => setD(null));
  };
  useEffect(() => { if (canLegal) load(); }, [category, state, currentOnly, search, view, canLegal]);
  const read = countRead(count);
  if (!canLegal) {
    return (
      <Panel title="Legal documents"
        blurb="Deeds, agreements, land titles, covenants, easements and court orders.">
        <div className="lg-empty">
          This register is readable only by a user holding the registers.legal permission, and that is why there is
          nothing on this screen rather than an empty list. A deed under negotiation or a court order about a named
          person is not material every officer who can look up a grave should be able to open. An administrator grants
          it under Administration, Users and Roles.
        </div>
      </Panel>
    );
  }
  const cols: GridCol[] = [
    { key: 'reference', label: 'Reference' },
    { key: 'category', label: 'Category', render: (r) => label(LEGAL_CATEGORIES, r.category) },
    { key: 'title', label: 'Title',
      render: (r) => (<>{r.title}{r.isConfidential ? <StatusChip label="confidential" color="var(--lg-red-550)" /> : null}</>) },
    { key: 'parties', label: 'Parties' },
    { key: 'versionNo', label: 'Version', align: 'right',
      render: (r) => (<>{r.versionNo}{r.supersededBy ? <span className="lg-hint lg-block" >superseded</span> : null}</>) },
    { key: 'executedDate', label: 'Executed', render: (r) => (r.executedDate ? fmtDate(r.executedDate) : '') },
    { key: 'actionDate', label: 'Action due', render: (r) => (r.actionDate
      ? <>{fmtDate(r.actionDate)}{r.actionDue ? <StatusChip label="due" color="var(--lg-warning)" /> : null}
          {r.actionDetail ? <span className="lg-hint lg-block" >{r.actionDetail}</span> : null}</>
      : '') },
    { key: 'expiryDate', label: 'Expires', render: (r) => (r.expiryDate
      ? <>{fmtDate(r.expiryDate)}{r.expiringSoon ? <StatusChip label="soon" color="var(--lg-warning)" /> : null}</> : '') },
    { key: 'physicalLocation', label: 'The original', render: (r) => (!r.originalHeld
      ? <span className="lg-empty">not held by the council</span>
      : (r.physicalLocation || <StatusChip label="held, location unknown" color="var(--lg-red-550)" />)) },
    { key: 'custodian', label: 'Custodian', defaultHidden: true },
    { key: 'leaseReference', label: 'Lease', defaultHidden: true },
    { key: 'contractNumber', label: 'Contract', defaultHidden: true },
    { key: 'state', label: 'State', render: (r) => chip(LEGAL_STATE, r.state) },
  ];
  return (
    <Panel title="Legal documents"
      blurb="Deeds, agreements, land titles, covenants, easements and court orders.">
      <Explainer summary="Why this is an index to paper, and why nothing here is overwritten">
        The register is an INDEX to instruments whose originals are usually paper, which is why each
        record says whether the council holds the original and where: a scanned deed under seal is
        not the instrument. A document is superseded, never overwritten, so what the agreement said
        in March has an answer.
      </Explainer>
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {confirm.node}
      {d && (
        <>
          <KpiTiles items={[
            { label: 'Current', value: d.counts.current, context: `of ${d.counts.total} in the register`, severity: 'info',
              onClick: () => { setView(''); setCategory(''); setState('current'); } },
            { label: 'Action dates due', value: (d.actionsDue || []).length, context: `within ${d.noticeDays} days`, severity: (d.actionsDue || []).length > 0 ? 'warn' : 'good',
              onClick: () => { setState(''); setCategory(''); setCurrentOnly(false); setView('actionsDue'); } },
            { label: 'Expiring', value: (d.expiring || []).length, context: `within ${d.noticeDays} days`, severity: (d.expiring || []).length > 0 ? 'warn' : 'good',
              onClick: () => { setState(''); setCategory(''); setCurrentOnly(false); setView('expiring'); } },
            { label: 'Originals unlocated', value: (d.originalsUnlocated || []).length, context: 'the council says it holds the paper and cannot say where', severity: (d.originalsUnlocated || []).length > 0 ? 'crit' : 'good',
              onClick: () => { setState(''); setCategory(''); setCurrentOnly(false); setView('originalsUnlocated'); } },
            { label: 'Later versions', value: d.counts.laterVersions, context: 'documents that supersede an earlier one', severity: 'info',
              onClick: () => { setState(''); setCategory(''); setCurrentOnly(false); setView('laterVersions'); } },
            { label: 'Waiting to archive', value: (d.archiveQueue || []).length, context: 'the records officer has not been told', severity: (d.archiveQueue || []).length > 0 ? 'warn' : 'good',
              onClick: () => { setState(''); setCategory(''); setCurrentOnly(false); setView('archiveQueue'); } },
          ]} />
          {!!(d.originalsUnlocated || []).length && (
            <div className="lg-err" role="alert">
              <strong>{(d.originalsUnlocated || []).length} instrument{(d.originalsUnlocated || []).length === 1 ? '' : 's'} the council says it holds the original of, with no location recorded.</strong>{' '}
              This is the finding that costs a council real money. A land title or an executed deed under seal has an
              original that matters, and a council that has scanned it and cannot say which safe it is in has lost it in
              every practical sense: nobody discovers the gap until there is a dealing to lodge.{' '}
              {(d.originalsUnlocated || []).map((x: any) => x.reference).join(', ')}.
            </div>
          )}
          {!!(d.archiveQueue || []).length && (
            <div className="lg-flex lg-gap-3 lg-items-center lg-wrap lg-mb-3">
              <div className="lg-hint">
                {(d.archiveQueue || []).length} document(s) are marked ready for the business classification scheme and
                the records officer has not been told.
              </div>
              <button className="lg-btn--ghost" onClick={async () => {
                try { const r = await api.regNotifyRecords(); setFlash(r.message); load(); }
                catch (e: any) { setErr(e.message); }
              }}>Tell the records officer</button>
            </div>
          )}
        </>
      )}
      <div className="lg-flex lg-gap-3 lg-mb-3 lg-items-end lg-wrap">
        <div className="lg-flex-1 lg-registers-workspace__div-i3"><label className="lg-label">Search</label>
          <input className="lg-input" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Reference, title, parties or description" /></div>
        <div><label className="lg-label">Category</label>
          <select className="lg-input" value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">Every category</option>
            {LEGAL_CATEGORIES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></div>
        <div><label className="lg-label">State</label>
          <select className="lg-input" value={state} onChange={(e) => setState(e.target.value)}>
            <option value="">Any state</option>
            {Object.entries(LEGAL_STATE).map(([k, v]) => <option key={k} value={k}>{v.l}</option>)}
          </select></div>
        <div><label className="lg-label">Needing attention</label>
          <select className="lg-input" value={view} onChange={(e) => setView(e.target.value)}>
            <option value="">Everything</option>
            <option value="actionsDue">An action date due</option>
            <option value="expiring">Expiring</option>
            <option value="originalsUnlocated">The original unlocated</option>
            <option value="archiveQueue">Waiting to archive</option>
            <option value="laterVersions">A later version of something</option>
            <option value="confidential">Confidential</option>
          </select></div>
        <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-pb-2" >
          <input type="checkbox" checked={currentOnly} onChange={(e) => setCurrentOnly(e.target.checked)} /> Only the head of each chain
        </label>
        <a className="lg-btn--ghost lg-registers-workspace__plot-drawer-link" href={api.regLegalCsvUrl()}>Download the register</a>
      </div>
      {isCapped(count, rows.length) && (
        <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3 lg-fs-md lg-registers-workspace__plots-box">
          <span>Matching: <b>{read ? read.total.toLocaleString('en-AU') : COUNT_UNREAD}</b></span>
        </div>
      )}
      <CappedRegisterNotice shown={rows.length} count={count} noun="legal documents"
        advice={<>Search by the parties or the title. The search runs over the whole register rather than over the rows below.</>} />
      <DataGrid gridId="registers-legal" rows={rows} error={err} columns={cols}
        onRowClick={(r) => api.regLegalDoc(r.id).then(setOpen).catch((e: any) => setErr(e.message))}
        onCreate={() => setEdit({ category: 'agreement', state: 'current', originalHeld: true })}
        createLabel="New legal document"
        actions={[
          { label: 'Open', onClick: (r) => api.regLegalDoc(r.id).then(setOpen).catch((e: any) => setErr(e.message)) },
          { label: 'Supersede', onClick: (r) => setSupersede(r) },
        ]}
        empty={emptyState('No legal document matches.',
          'Deeds, agreements, land titles, covenants, easements and court orders belong here, with where the paper original is kept and the dates somebody has to act on.')} />
      {open && <LegalDrawer doc={open} onClose={() => setOpen(null)}
        onChanged={(msg?: string) => { if (msg) setFlash(msg); api.regLegalDoc(open.id).then(setOpen).catch(() => {}); load(); }}
        onEdit={() => setEdit(open)} onSupersede={() => setSupersede(open)} />}
      {edit && <LegalDialog doc={edit} onClose={() => setEdit(null)}
        onSaved={(id: string) => { setEdit(null); setFlash('Saved.'); load(); if (open) api.regLegalDoc(id).then(setOpen).catch(() => {}); }} />}
      {supersede && <SupersedeDialog doc={supersede} onClose={() => setSupersede(null)}
        onSaved={(msg: string) => { setSupersede(null); setOpen(null); setFlash(msg); load(); }} />}
    </Panel>
  );
}

function LegalDrawer({ doc, onClose, onChanged, onEdit, onSupersede }:
{ doc: any; onClose: () => void; onChanged: (m?: string) => void; onEdit: () => void; onSupersede: () => void }) {
  const [err, setErr] = useState<string | null>(null);
  const confirm = useConfirm();
  return (
    <Modal title={`${doc.reference} ${doc.title}`} width={900} onClose={onClose}
      foot={<>
        {!doc.supersededBy ? <button className="lg-btn--ghost" onClick={onEdit}>Edit</button> : null}
        {!doc.supersededBy ? <button className="lg-btn--ghost" onClick={onSupersede}>Supersede it</button> : null}
        {doc.state !== 'current' && !doc.archiveReadyAt
          ? <button className="lg-btn--ghost" onClick={async () => {
              const answer = await confirm.ask({
                title: `Mark ${doc.reference} ready to archive?`,
                consequence: 'This records that the document can go to the council’s business classification scheme, and puts it in the queue the records officer is told about. It does not destroy anything: what the document is filed as, and how long it is kept, is the records manager’s decision on the Records Mapping screen.',
                confirmLabel: 'Mark it ready',
                reason: { label: 'Note', required: false, hint: 'Anything the records officer should know about the paper original.' },
              });
              if (answer === null) return;
              try { const r = await api.regMarkArchiveReady(doc.id, { note: answer || undefined }); onChanged(r.message); }
              catch (e: any) { setErr(e.message); }
            }}>Mark ready to archive</button>
          : null}
        <button className="lg-btn" onClick={onClose}>Close</button>
      </>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {confirm.node}
      {!!doc.supersededBy && (
        <div className="lg-err" role="alert">
          This is a SUPERSEDED version and is not edited: somebody relied on it as it was. The version chain below has
          the one that supersedes it.
        </div>
      )}
      <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3">
        <div><div className="lg-label">Category</div><div>{label(LEGAL_CATEGORIES, doc.category)}</div></div>
        <div><div className="lg-label">State</div><div>{chip(LEGAL_STATE, doc.state)}</div></div>
        <div><div className="lg-label">Version</div><div>{doc.versionNo}</div></div>
        <div><div className="lg-label">Parties</div><div>{doc.parties || <span className="lg-empty">not recorded</span>}</div></div>
        <div><div className="lg-label">Executed</div><div>{doc.executedDate ? fmtDate(doc.executedDate) : <span className="lg-empty">not recorded</span>}</div></div>
        <div><div className="lg-label">Expires</div><div>{doc.expiryDate ? fmtDate(doc.expiryDate) : <span className="lg-empty">no expiry</span>}</div></div>
        <div><div className="lg-label">Confidential</div><div>{doc.isConfidential ? 'Yes' : 'No'}</div></div>
      </div>
      {!!doc.actionDate && (
        <div className="lg-hint">
          <b>Action due {fmtDate(doc.actionDate)}:</b> {doc.actionDetail}
          <br />An action date is when somebody has to DO something about the document, which is not the same as the date
          it stops operating. Both are watched, and they are not the same reminder.
        </div>
      )}
      <Section title="Where the original is">
        {doc.originalHeld
          ? (doc.physicalLocation
              ? <div>{doc.physicalLocation}{doc.custodian ? <div className="lg-hint">Custodian: {doc.custodian}</div> : null}</div>
              : <div className="lg-err" role="alert">
                  The council says it holds the original and no location is recorded. A land title or an executed deed
                  under seal has an original that matters, and a council that has scanned it and cannot say which safe it
                  is in has lost it in every practical sense.
                </div>)
          : <div className="lg-empty">The council does not hold the original.</div>}
      </Section>
      <Section title="What it is about">
        <div className="lg-flex lg-gap-6 lg-wrap">
          {doc.propertyAddress ? <div><div className="lg-label">Property</div><div>{doc.propertyAddress}</div></div> : null}
          {doc.leaseReference ? <div><div className="lg-label">Lease</div><div>{doc.leaseReference} {doc.leaseTitle}</div></div> : null}
          {doc.contractNumber ? <div><div className="lg-label">Contract</div><div>{doc.contractNumber} {doc.contractTitle}</div></div> : null}
          {doc.partyCustomerName ? <div><div className="lg-label">Party</div><div>{doc.partyCustomerName}</div></div> : null}
          {doc.partyCreditorName ? <div><div className="lg-label">Party</div><div>{doc.partyCreditorName}</div></div> : null}
        </div>
        {doc.description ? <div className="lg-mt-2">{doc.description}</div> : null}
      </Section>
      <Section title="The version chain">
        <table className="lg-w-full lg-collapse">
          <thead><tr><th className="lg-th--last">Version</th><th className="lg-th--last">Reference</th><th className="lg-th--last">Title</th><th className="lg-th--last">Executed</th><th className="lg-th--last">State</th></tr></thead>
          <tbody>
            {(doc.chain || []).map((c: any) => (
              <tr key={c.id} className={`${((c.isThis)) ? 'lg-registers-workspace__tr-i4--v1a' : ''}`}>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{c.versionNo}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{c.reference}{c.isThis ? <span className="lg-hint"> this one</span> : null}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{c.title}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{c.executedDate ? fmtDate(c.executedDate) : ''}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{chip(LEGAL_STATE, c.state)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="lg-hint">
          A deed of variation does not replace the deed, it follows it. The chain reads from either end, so "what was the
          agreement in March" has an answer.
        </div>
      </Section>
      <Section title="Documents on this record">
        <FileDocuments register="legal_document" recordId={doc.id}
          title="The scanned instrument and anything filed with it" />
      </Section>
      {doc.notes ? <Section title="Notes"><div className="lg-pre-wrap">{doc.notes}</div></Section> : null}
    </Modal>
  );
}

function LegalDialog({ doc, onClose, onSaved }: { doc: any; onClose: () => void; onSaved: (id: string) => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...doc });
  const [customers, setCustomers] = useState<any[]>([]);
  const [creditors, setCreditors] = useState<any[]>([]);
  const [properties, setProperties] = useState<any[]>([]);
  const [leases, setLeases] = useState<any[]>([]);
  const [contracts, setContracts] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.regPickCustomers().then(setCustomers).catch(() => setCustomers([]));
    api.regPickCreditors().then(setCreditors).catch(() => setCreditors([]));
    api.regPickProperties().then(setProperties).catch(() => setProperties([]));
    api.regPickLeases().then(setLeases).catch(() => setLeases([]));
    api.regPickContracts().then(setContracts).catch(() => setContracts([]));
  }, []);
  async function save() {
    try { const r = await api.regSaveLegal(f); onSaved(r.id || doc.id); }
    catch (e: any) { setErr(e.message); }
  }
  return (
    <Modal title={doc.id ? `${doc.reference} ${doc.title}` : 'New legal document'} width={820} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Category</label>
          <select className="lg-input" value={f.category || 'agreement'} onChange={(e) => setF({ ...f, category: e.target.value })}>
            {LEGAL_CATEGORIES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          <div className="lg-hint">What decides the disposal class. A title and a piece of legal advice are not kept for the same length of time.</div></div>
        <div className="lg-flex-2">
          <label className="lg-label" htmlFor={form.id('title')}>Title<RequiredMark /></label>
          <input {...form.require('title', 'The title', f.title)} className="lg-input" value={f.title || ''}
            onChange={(e) => setF({ ...f, title: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Reference</label>
          <input className="lg-input" value={f.reference || ''} onChange={(e) => setF({ ...f, reference: e.target.value })}
            disabled={!!doc.id} placeholder="issued automatically" /></div>
      </div>
      <label className="lg-label">Description</label>
      <textarea className="lg-input lg-registers-workspace__legal-dialog-textarea" value={f.description || ''} onChange={(e) => setF({ ...f, description: e.target.value })} />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-2"><label className="lg-label">Parties</label>
          <input className="lg-input" value={f.parties || ''} onChange={(e) => setF({ ...f, parties: e.target.value })}
            placeholder="Glenview Shire Council and Two Rivers Catering Pty Ltd" /></div>
        <div className="lg-flex-1"><label className="lg-label">A resident party</label>
          <select className="lg-input" value={f.partyCustomerId || ''} onChange={(e) => setF({ ...f, partyCustomerId: e.target.value })}>
            <option value="">None</option>
            {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select></div>
        <div className="lg-flex-1"><label className="lg-label">A business party</label>
          <select className="lg-input" value={f.partyCreditorId || ''} onChange={(e) => setF({ ...f, partyCreditorId: e.target.value })}>
            <option value="">None</option>
            {creditors.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Executed</label>
          <DateInput type="date" className="lg-input" value={f.executedDate || ''} onChange={(e) => setF({ ...f, executedDate: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Commenced</label>
          <DateInput type="date" className="lg-input" value={f.commencedDate || ''} onChange={(e) => setF({ ...f, commencedDate: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Expires</label>
          <DateInput type="date" className="lg-input" value={f.expiryDate || ''} onChange={(e) => setF({ ...f, expiryDate: e.target.value })} />
          <div className="lg-hint">When it stops operating.</div></div>
        <div className="lg-flex-1"><label className="lg-label">Notice in days</label>
          <input type="number" min="0" className="lg-input" value={f.noticeDays ?? ''} onChange={(e) => setF({ ...f, noticeDays: e.target.value })} /></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Action date</label>
          <DateInput type="date" className="lg-input" value={f.actionDate || ''} onChange={(e) => setF({ ...f, actionDate: e.target.value })} />
          <div className="lg-hint">When somebody has to DO something about it, which is a different question from when it expires.</div></div>
        <div className="lg-flex-3">
          {f.actionDate
            ? <>
                <label className="lg-label" htmlFor={form.id('actionDetail')}>What has to be done<RequiredMark /></label>
                <input {...form.require('actionDetail', 'What has to be done', f.actionDetail)} className="lg-input"
                  value={f.actionDetail || ''} onChange={(e) => setF({ ...f, actionDetail: e.target.value })}
                  placeholder="The rent abatement ends. The rent reverts to the lease rate." />
                <div className="lg-hint">A date with nothing beside it produces a reminder nobody can act on, which is the reminder a council turns off.</div>
              </>
            : <>
                <label className="lg-label">What has to be done</label>
                <input className="lg-input" value={f.actionDetail || ''} onChange={(e) => setF({ ...f, actionDetail: e.target.value })} />
              </>}
        </div>
      </div>
      <Section title="Where the original is">
        <label className="lg-hint lg-flex lg-items-center lg-gap-2" >
          <input type="checkbox" checked={f.originalHeld !== false} onChange={(e) => setF({ ...f, originalHeld: e.target.checked })} />
          The council holds the paper original
        </label>
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-2"><label className="lg-label">Where</label>
            <input className="lg-input" value={f.physicalLocation || ''} onChange={(e) => setF({ ...f, physicalLocation: e.target.value })}
              placeholder="Strong room, administration building, deed box 3." />
            <div className="lg-hint">A scanned deed under seal is not the instrument. A council that cannot say which safe the paper is in has lost it in every practical sense.</div></div>
          <div className="lg-flex-1"><label className="lg-label">Custodian</label>
            <input className="lg-input" value={f.custodian || ''} onChange={(e) => setF({ ...f, custodian: e.target.value })} placeholder="Manager Governance" /></div>
        </div>
      </Section>
      <Section title="What it is about">
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1"><label className="lg-label">Property</label>
            <select className="lg-input" value={f.propertyId || ''} onChange={(e) => setF({ ...f, propertyId: e.target.value })}>
              <option value="">None</option>
              {properties.map((p) => <option key={p.id} value={p.id}>{p.address}</option>)}
            </select></div>
          <div className="lg-flex-1"><label className="lg-label">Lease or licence</label>
            <select className="lg-input" value={f.leaseId || ''} onChange={(e) => setF({ ...f, leaseId: e.target.value })}>
              <option value="">None</option>
              {leases.map((l) => <option key={l.id} value={l.id}>{l.reference} {l.title}</option>)}
            </select></div>
          <div className="lg-flex-1"><label className="lg-label">Contract</label>
            <select className="lg-input" value={f.contractId || ''} onChange={(e) => setF({ ...f, contractId: e.target.value })}>
              <option value="">None</option>
              {contracts.map((c) => <option key={c.id} value={c.id}>{c.number} {c.title}</option>)}
            </select></div>
        </div>
      </Section>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">State</label>
          <select className="lg-input" value={f.state || 'current'} onChange={(e) => setF({ ...f, state: e.target.value })}>
            {Object.entries(LEGAL_STATE).filter(([k]) => k !== 'superseded' && k !== 'archived').map(([k, v]) => <option key={k} value={k}>{v.l}</option>)}
          </select>
          <div className="lg-hint">Superseded and archived are not chosen here: superseding is its own act, and archiving is a step with the records officer in it.</div></div>
        <div className="lg-flex-1 lg-pt-6">
          <label className="lg-hint lg-flex lg-items-center lg-gap-2" >
            <input type="checkbox" checked={f.isConfidential === true} onChange={(e) => setF({ ...f, isConfidential: e.target.checked })} /> Marked confidential
          </label>
          <div className="lg-hint">The council&rsquo;s own marking on the record. The whole register already needs registers.legal to read.</div></div>
      </div>
      <label className="lg-label">Notes</label>
      <textarea className="lg-input lg-registers-workspace__plot-dialog-textarea" value={f.notes || ''} onChange={(e) => setF({ ...f, notes: e.target.value })} />
    </Modal>
  );
}

function SupersedeDialog({ doc, onClose, onSaved }: { doc: any; onClose: () => void; onSaved: (m: string) => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ title: `${doc.title}, as varied`, executedDate: today() });
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    try { const r = await api.regSupersedeLegal(doc.id, f); onSaved(r.message); }
    catch (e: any) { setErr(e.message); }
  }
  return (
    <Modal title={`Supersede ${doc.reference}`} width={700} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Create the new version</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-hint lg-mb-3" >
        A deed of variation does not REPLACE the deed, it follows it. {doc.reference} stays in the register exactly as it
        is and is marked superseded, pointing at the new version: somebody relied on it as it was, and the chain is what
        makes "what was the agreement in March" answerable. The parties, the property and the links carry across; the
        dates and the location of the original are asked again, because the new instrument has its own.
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Category</label>
          <select className="lg-input" value={f.category || doc.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
            {LEGAL_CATEGORIES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></div>
        <div className="lg-flex-2">
          <label className="lg-label" htmlFor={form.id('title')}>Title of the new version<RequiredMark /></label>
          <input {...form.require('title', 'The title', f.title)} className="lg-input" value={f.title || ''}
            onChange={(e) => setF({ ...f, title: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Reference</label>
          <input className="lg-input" value={f.reference || ''} onChange={(e) => setF({ ...f, reference: e.target.value })} placeholder="issued automatically" /></div>
      </div>
      <label className="lg-label">What the new version does</label>
      <textarea className="lg-input lg-registers-workspace__legal-dialog-textarea" value={f.description || ''} onChange={(e) => setF({ ...f, description: e.target.value })}
        placeholder="Varies the abatement in the original to run over three years rather than two." />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Executed</label>
          <DateInput type="date" className="lg-input" value={f.executedDate || ''} onChange={(e) => setF({ ...f, executedDate: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Commenced</label>
          <DateInput type="date" className="lg-input" value={f.commencedDate || ''} onChange={(e) => setF({ ...f, commencedDate: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Expires</label>
          <DateInput type="date" className="lg-input" value={f.expiryDate || ''} onChange={(e) => setF({ ...f, expiryDate: e.target.value })} /></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Action date</label>
          <DateInput type="date" className="lg-input" value={f.actionDate || ''} onChange={(e) => setF({ ...f, actionDate: e.target.value })} /></div>
        <div className="lg-flex-2"><label className="lg-label">What has to be done</label>
          <input className="lg-input" value={f.actionDetail || ''} onChange={(e) => setF({ ...f, actionDetail: e.target.value })} /></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-2"><label className="lg-label">Where the new original is</label>
          <input className="lg-input" value={f.physicalLocation || ''} onChange={(e) => setF({ ...f, physicalLocation: e.target.value })}
            placeholder={doc.physicalLocation || 'Strong room, deed box 3.'} /></div>
        <div className="lg-flex-1"><label className="lg-label">Custodian</label>
          <input className="lg-input" value={f.custodian || ''} onChange={(e) => setF({ ...f, custodian: e.target.value })} placeholder={doc.custodian || ''} /></div>
      </div>
    </Modal>
  );
}

/* ---- One search across all three ---------------------------------------- */
function FindAll({ canLegal }: { canLegal: boolean }) {
  const [q, setQ] = useState('');
  const [d, setD] = useState<any>(null);
  const [plot, setPlot] = useState<any | null>(null);
  const [lease, setLease] = useState<any | null>(null);
  const [legal, setLegal] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  async function run() {
    try { const r = await api.regSearch(q); setD(r); setErr(null); }
    catch (e: any) { setD(null); setErr(e.message); }
  }
  const REGISTERS: Record<string, string> = {
    interment: 'Interment', right: 'Right of burial', lease: 'Lease or licence', legal: 'Legal document',
  };
  return (
    <Panel title="Search all three registers"
      blurb="One box across the cemetery, the leases and the legal documents, which is what an officer on the telephone needs: somebody rings about a name and the officer does not know whether that is a grave, a tenant or a deed.">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-3 lg-mb-3 lg-items-end lg-wrap">
        <div className="lg-flex-1 lg-registers-workspace__div-i7"><label className="lg-label">Search for</label>
          <input className="lg-input" value={q} onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') run(); }}
            placeholder="A surname, a reference, a premises" /></div>
        <button className="lg-btn" onClick={run}>Search</button>
      </div>
      {!canLegal && (
        <div className="lg-hint">
          The legal document register is NOT in these results, because reading it needs the registers.legal permission.
          It is left out rather than reported as hidden: a result saying "one legal document matched, you may not see it"
          would tell you most of what you wanted to know.
        </div>
      )}
      {d && (
        <>
          <div className="lg-flex lg-gap-5 lg-wrap lg-mb-3 lg-fs-md lg-registers-workspace__plots-box">
            <span><b>{d.count}</b> match(es) for &ldquo;{d.term}&rdquo;</span>
            {(d.byRegister || []).map((b: any) => (
              <span key={b.register}>{REGISTERS[b.register] || b.register}: <b>{b.count}</b></span>
            ))}
          </div>
          <table className="lg-w-full lg-collapse">
            <thead><tr><th className="lg-th--last">Register</th><th className="lg-th--last">Reference</th><th className="lg-th--last">What or who</th><th className="lg-th--last">Where</th><th className="lg-th--last">Date</th><th className="lg-th--last"></th></tr></thead>
            <tbody>
              {(d.results || []).map((r: any) => (
                <tr key={`${r.register}-${r.id}`}>
                  <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{REGISTERS[r.register] || r.register}</td>
                  <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{r.reference}</td>
                  <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{r.title}</td>
                  <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{r.subtitle}</td>
                  <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{r.when ? fmtDate(r.when) : ''}{r.state ? <div className="lg-hint">{r.state}</div> : null}</td>
                  <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">
                    {(r.register === 'interment' || r.register === 'right')
                      ? <button className="lg-btn--ghost" onClick={() => api.regPlot(r.parentId).then(setPlot).catch((e: any) => setErr(e.message))}>Open the plot</button>
                      : r.register === 'lease'
                        ? <button className="lg-btn--ghost" onClick={() => api.regLease(r.id).then(setLease).catch((e: any) => setErr(e.message))}>Open the lease</button>
                        : <button className="lg-btn--ghost" onClick={() => api.regLegalDoc(r.id).then(setLegal).catch((e: any) => setErr(e.message))}>Open the document</button>}
                  </td>
                </tr>
              ))}
              {!(d.results || []).length && <tr><td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell" colSpan={6}><span className="lg-empty">Nothing matches.</span></td></tr>}
            </tbody>
          </table>
        </>
      )}
      {plot && <PlotDrawer plot={plot} canEdit={false} canInvoice={false} canSensitive={false}
        onClose={() => setPlot(null)} onChanged={() => api.regPlot(plot.id).then(setPlot).catch(() => {})} onEdit={() => {}} />}
      {lease && <LeaseDrawer lease={lease} canEdit={false} canInvoice={false}
        onClose={() => setLease(null)} onChanged={() => api.regLease(lease.id).then(setLease).catch(() => {})} onEdit={() => {}} />}
      {legal && <LegalDrawer doc={legal} onClose={() => setLegal(null)}
        onChanged={(m?: string) => { if (m) setFlash(m); api.regLegalDoc(legal.id).then(setLegal).catch(() => {}); }}
        onEdit={() => {}} onSupersede={() => {}} />}
    </Panel>
  );
}

/* ---- Cemeteries and sections -------------------------------------------- */
function Setup({ canConfig }: { canConfig: boolean }) {
  const [cemeteries, setCemeteries] = useState<any[]>([]);
  const [sections, setSections] = useState<any[]>([]);
  const [cemetery, setCemetery] = useState<any | null>(null);
  const [section, setSection] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const load = () => {
    api.regCemeteries().then(setCemeteries).catch((e: any) => setErr(e.message));
    api.regSections().then(setSections).catch(() => setSections([]));
  };
  useEffect(() => { load(); }, []);
  if (!canConfig) {
    return (
      <Panel title="Cemeteries and sections" blurb="The shape of the cemetery register.">
        <div className="lg-empty">
          Setting up a cemetery, its sections and its rows of plots needs the registers.config permission, because it
          decides the shape of the register every officer then works in. An administrator grants it under
          Administration, Users and Roles.
        </div>
      </Panel>
    );
  }
  return (
    <Panel title="Cemeteries and sections"
      blurb="Nothing here ships filled in, because a cemetery is real ground with a council's own numbering on it and none of that can be guessed. A section says what KIND of ground it is, which is what decides what memorial can go on a plot in it.">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <Section title="Cemeteries">
        <table className="lg-w-full lg-collapse">
          <thead><tr><th className="lg-th--last">Code</th><th className="lg-th--last">Name</th><th className="lg-th--last">Address</th><th className="lg-text-right lg-th--last">Sections</th><th className="lg-text-right lg-th--last">Plots</th><th className="lg-text-right lg-th--last">Available</th><th className="lg-th--last">Historic register</th><th className="lg-th--last"></th></tr></thead>
          <tbody>
            {cemeteries.map((c) => (
              <tr key={c.id}>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{c.code}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{c.name}{c.isActive === false ? <StatusChip label="not active" color={MUT} /> : null}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{c.address || ''}</td>
                <td className="lg-fs-base lg-text-right lg-tabular lg-registers-workspace__cemetery-dashboard-cell">{c.sectionCount}</td>
                <td className="lg-fs-base lg-text-right lg-tabular lg-registers-workspace__cemetery-dashboard-cell">{c.plotCount}</td>
                <td className="lg-fs-base lg-text-right lg-tabular lg-registers-workspace__cemetery-dashboard-cell">{c.availableCount}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{c.historicRegisterLocation || <span className="lg-empty">not recorded</span>}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell"><button className="lg-btn--ghost" onClick={() => setCemetery(c)}>Edit</button></td>
              </tr>
            ))}
            {!cemeteries.length && <tr><td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell" colSpan={8}><span className="lg-empty">No cemetery has been set up yet.</span></td></tr>}
          </tbody>
        </table>
        <button className="lg-btn--ghost" onClick={() => setCemetery({ isActive: true, sortOrder: 100 })}>Add a cemetery</button>
      </Section>
      <Section title="Sections">
        <table className="lg-w-full lg-collapse">
          <thead><tr><th className="lg-th--last">Cemetery</th><th className="lg-th--last">Code</th><th className="lg-th--last">Name</th><th className="lg-th--last">Ground</th><th className="lg-text-right lg-th--last">Plots</th><th className="lg-text-right lg-th--last">Available</th><th className="lg-th--last"></th></tr></thead>
          <tbody>
            {sections.map((s) => (
              <tr key={s.id}>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{s.cemeteryName}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{s.code}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{s.name}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell">{label(SECTION_KINDS, s.kind)}</td>
                <td className="lg-fs-base lg-text-right lg-tabular lg-registers-workspace__cemetery-dashboard-cell">{s.plotCount}</td>
                <td className="lg-fs-base lg-text-right lg-tabular lg-registers-workspace__cemetery-dashboard-cell">{s.availableCount}</td>
                <td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell"><button className="lg-btn--ghost" onClick={() => setSection(s)}>Edit</button></td>
              </tr>
            ))}
            {!sections.length && <tr><td className="lg-fs-base lg-registers-workspace__cemetery-dashboard-cell" colSpan={7}><span className="lg-empty">No section has been set up. A plot can sit directly in a cemetery, but a section is what says whether the ground takes a headstone or a plaque only.</span></td></tr>}
          </tbody>
        </table>
        {cemeteries.length
          ? <button className="lg-btn--ghost" onClick={() => setSection({ cemeteryId: cemeteries[0].id, kind: 'lawn', sortOrder: 100 })}>Add a section</button>
          : <div className="lg-hint">Add a cemetery first. A section belongs to one.</div>}
      </Section>
      {cemetery && <CemeteryDialog cemetery={cemetery} onClose={() => setCemetery(null)}
        onSaved={() => { setCemetery(null); setFlash('Saved.'); load(); }} />}
      {section && <SectionDialog section={section} cemeteries={cemeteries} onClose={() => setSection(null)}
        onSaved={() => { setSection(null); setFlash('Saved.'); load(); }} />}
    </Panel>
  );
}

function CemeteryDialog({ cemetery, onClose, onSaved }: { cemetery: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...cemetery });
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    try { await api.regSaveCemetery(f); onSaved(); }
    catch (e: any) { setErr(e.message); }
  }
  return (
    <Modal title={cemetery.id ? cemetery.name : 'Add a cemetery'} width={660} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('code')}>Code<RequiredMark /></label>
          <input {...form.require('code', 'The code', f.code)} className="lg-input" value={f.code || ''}
            onChange={(e) => setF({ ...f, code: e.target.value })} placeholder="GEN" />
          <div className="lg-hint">Part of how every plot is referenced, so it is short.</div></div>
        <div className="lg-flex-2">
          <label className="lg-label" htmlFor={form.id('name')}>Name<RequiredMark /></label>
          <input {...form.require('name', 'The name', f.name)} className="lg-input" value={f.name || ''}
            onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
      </div>
      <label className="lg-label">Address</label>
      <input className="lg-input" value={f.address || ''} onChange={(e) => setF({ ...f, address: e.target.value })} />
      <label className="lg-label">Description</label>
      <input className="lg-input" value={f.description || ''} onChange={(e) => setF({ ...f, description: e.target.value })} />
      <label className="lg-label">Where the historic register is held</label>
      <input className="lg-input" value={f.historicRegisterLocation || ''} onChange={(e) => setF({ ...f, historicRegisterLocation: e.target.value })}
        placeholder="Bound registers before 1994 are in the strong room, shelf 4." />
      <div className="lg-hint">
        For most councils everything before the system is still a bound book, and this is printed on the plot record so a
        family asking about an 1890s burial is told where to look rather than told there is no record.
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Sort order</label>
          <input type="number" className="lg-input" value={f.sortOrder ?? 100} onChange={(e) => setF({ ...f, sortOrder: e.target.value })} /></div>
        <div className="lg-flex-1 lg-pt-6">
          <label className="lg-hint lg-flex lg-items-center lg-gap-2" >
            <input type="checkbox" checked={f.isActive !== false} onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> Still in use
          </label></div>
      </div>
      <label className="lg-label">Notes</label>
      <textarea className="lg-input lg-registers-workspace__memorial-dialog-textarea" value={f.notes || ''} onChange={(e) => setF({ ...f, notes: e.target.value })} />
    </Modal>
  );
}

function SectionDialog({ section, cemeteries, onClose, onSaved }:
{ section: any; cemeteries: any[]; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...section });
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    try { await api.regSaveSection(f); onSaved(); }
    catch (e: any) { setErr(e.message); }
  }
  return (
    <Modal title={section.id ? section.name : 'Add a section'} width={620} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <label className="lg-label" htmlFor={form.id('cemeteryId')}>Cemetery<RequiredMark /></label>
      <select {...form.require('cemeteryId', 'The cemetery', f.cemeteryId)} className="lg-input" value={f.cemeteryId || ''}
        onChange={(e) => setF({ ...f, cemeteryId: e.target.value })}>
        <option value="">Choose one</option>
        {cemeteries.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('code')}>Code<RequiredMark /></label>
          <input {...form.require('code', 'The code', f.code)} className="lg-input" value={f.code || ''}
            onChange={(e) => setF({ ...f, code: e.target.value })} placeholder="A" /></div>
        <div className="lg-flex-2">
          <label className="lg-label" htmlFor={form.id('name')}>Name<RequiredMark /></label>
          <input {...form.require('name', 'The name', f.name)} className="lg-input" value={f.name || ''}
            onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Section A, lawn" /></div>
        <div className="lg-flex-1"><label className="lg-label">Ground</label>
          <select className="lg-input" value={f.kind || 'lawn'} onChange={(e) => setF({ ...f, kind: e.target.value })}>
            {SECTION_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          <div className="lg-hint">What decides what memorial can go on a plot here.</div></div>
      </div>
      <label className="lg-label">Description</label>
      <input className="lg-input" value={f.description || ''} onChange={(e) => setF({ ...f, description: e.target.value })}
        placeholder="Lawn graves, no kerbing permitted. Plaque only." />
      <label className="lg-label">Sort order</label>
      <input type="number" className="lg-input" value={f.sortOrder ?? 100} onChange={(e) => setF({ ...f, sortOrder: e.target.value })} />
    </Modal>
  );
}

/* ---- Settings ----------------------------------------------------------- */
function Settings({ canConfig }: { canConfig: boolean }) {
  const [f, setF] = useState<any>(null);
  const [accounts, setAccounts] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  useEffect(() => {
    api.regSettings().then(setF).catch((e: any) => setErr(e.message));
    api.regPickAccounts().then(setAccounts).catch(() => setAccounts([]));
  }, []);
  async function save() {
    try { const r = await api.regSaveSettings(f); setF(r); setFlash('Saved.'); }
    catch (e: any) { setErr(e.message); }
  }
  return (
    <Panel title="Register settings"
      blurb="The two revenue accounts arrive empty, which is the rule for every module in this product: an account that arrives in a seed is a decision nobody made, so the invoice routes refuse with a sentence naming this screen rather than posting somewhere plausible.">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {!f ? (err ? null : <div className="lg-empty">Loading…</div>) : (
        <>
          <Section title="Where the money posts">
            <div className="lg-flex lg-gap-3">
              <div className="lg-flex-1"><label className="lg-label">Cemetery revenue account</label>
                <select className="lg-input" value={f.cemeteryRevenueAccountId || ''} disabled={!canConfig}
                  onChange={(e) => setF({ ...f, cemeteryRevenueAccountId: e.target.value })}>
                  <option value="">Not chosen, so a cemetery fee cannot be invoiced</option>
                  {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
                </select></div>
              <div className="lg-flex-1"><label className="lg-label">Lease revenue account</label>
                <select className="lg-input" value={f.leaseRevenueAccountId || ''} disabled={!canConfig}
                  onChange={(e) => setF({ ...f, leaseRevenueAccountId: e.target.value })}>
                  <option value="">Not chosen, so the generator uses each charge&rsquo;s own account</option>
                  {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
                </select>
                <div className="lg-hint">Used where a charge names no account of its own.</div></div>
            </div>
          </Section>
          <Section title="How long before a date the officer is told">
            <div className="lg-flex lg-gap-3">
              <div className="lg-flex-1"><label className="lg-label">A right of burial expiring</label>
                <input type="number" min="0" className="lg-input" value={f.cemeteryRightNoticeDays ?? ''} disabled={!canConfig}
                  onChange={(e) => setF({ ...f, cemeteryRightNoticeDays: e.target.value })} /></div>
              <div className="lg-flex-1"><label className="lg-label">A lease ending</label>
                <input type="number" min="0" className="lg-input" value={f.leaseEndNoticeDays ?? ''} disabled={!canConfig}
                  onChange={(e) => setF({ ...f, leaseEndNoticeDays: e.target.value })} />
                <div className="lg-hint">Long by default, because a lease requiring notice either way has to be written about well before it ends.</div></div>
              <div className="lg-flex-1"><label className="lg-label">A lease obligation</label>
                <input type="number" min="0" className="lg-input" value={f.leaseObligationNoticeDays ?? ''} disabled={!canConfig}
                  onChange={(e) => setF({ ...f, leaseObligationNoticeDays: e.target.value })} /></div>
              <div className="lg-flex-1"><label className="lg-label">A legal action or expiry date</label>
                <input type="number" min="0" className="lg-input" value={f.legalActionNoticeDays ?? ''} disabled={!canConfig}
                  onChange={(e) => setF({ ...f, legalActionNoticeDays: e.target.value })} /></div>
            </div>
            <div className="lg-hint">
              These windows are what the dashboards use. The four reminders themselves are in the Reminders module, where
              every other date in this product is watched from, and all four arrive switched off.
            </div>
          </Section>
          <Section title="Who is told, and what a review reads">
            <label className="lg-label">Records officer</label>
            <input className="lg-input" value={f.recordsNotifyEmail || ''} disabled={!canConfig}
              onChange={(e) => setF({ ...f, recordsNotifyEmail: e.target.value })} placeholder="records@yourcouncil.nsw.gov.au" />
            <div className="lg-hint">
              Where a legal document marked ready for the business classification scheme is reported. Left empty, the
              register still lists them on the screen and says plainly that nobody has been told.
            </div>
            <label className="lg-label">Note about the CPI series</label>
            <textarea className="lg-input lg-registers-workspace__legal-dialog-textarea" value={f.cpiSeriesNote || ''} disabled={!canConfig}
              onChange={(e) => setF({ ...f, cpiSeriesNote: e.target.value })} />
            <div className="lg-hint">
              A note on the review screen rather than a data feed. The Australian Bureau of Statistics series a lease
              names is the lease&rsquo;s own term, so the two index numbers are entered by the officer reading the
              release: a product that guessed the series would be wrong quietly.
            </div>
          </Section>
          {canConfig
            ? <button className="lg-btn" onClick={save}>Save the settings</button>
            : <div className="lg-hint">Changing these needs the registers.config permission. They decide what every record in the register is held to.</div>}
          {f.updatedAt ? <div className="lg-hint">Last changed {fmtDateTime(f.updatedAt)}.</div> : null}
        </>
      )}
    </Panel>
  );
}
