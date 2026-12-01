import { useEffect, useRef, useState } from 'react';
import { ChoiceList, choicesFromCsv, choicesToCsv } from './ChoiceList';
import { api } from './api';
import { AuthImg } from './AuthImg';
import { MUT, PURPLE, BRAND_EDGE, brandHex, openPrintSheet, fmtDate, fmtDateTime, fmtMoney as sharedMoney, useFlash, StatusChip, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, GridCol, emptyState } from './DataGrid';
import { Drawer } from './Drawer';
import { useCustomerOpener, CustomerNameLink } from './CustomerDrawers';
import { useConfirm, useDialogForm, RequiredMark, type ConfirmRequest } from './Dialog';
import { DashHeader, StatSearch, ShortcutGrid, DASH_CAT, defaultRange, Range, DIcon,
  KpiTiles, AreaTrend, SplitMeter, DashCard, DashTwoCol, SERIES, type KpiTile, type TrendSeries } from './DashKit';
import { TypeMappingPanel } from './RecordsMapping';
import { CustomerTypeahead } from './CustomerTypeahead';
import { ensureLeaflet, watchTiles, LEAFLET_UNREACHABLE, osmTileUrl, osmAttribution } from './MapView';
import { KerbsideSetup } from './KerbsideSetup';
import { CappedRegisterNotice, countRead, countUnavailable, isCapped, COUNT_UNREAD, type CountState } from './CappedRegisterNotice';
import type { MenuAction } from './App';
import { DateInput } from './DateInput';
import './styles/screens/batch5.css';
import { AssistedBins } from './ResidentServices';
import { BinRequests } from './CouncilForms';

/* Waste Bookings — bulky/hard-waste kerbside first, fully metadata-driven so each
 * council configures its own booking types + custom fields. Includes per-address
 * annual entitlements (over-limit fees billed to AR/GL), capacity-limited
 * collection slots, AI-guided intake, an A–Z "which bin?" disposal guide, and the
 * iWasteless reuse noticeboard. */

export const WASTE_TABS = [
  { key: 'dashboard', label: 'Dashboard' },
  /* Kerbside sits second, straight after the dashboard and ahead of the
     bookings, because it is the service every household has. Bulky waste is a
     handful of bookings a week; the rounds are what forty thousand residents
     open the app to ask about. */
  { key: 'kerbside', label: 'Kerbside Collections' },
  { key: 'bookings', label: 'Bookings' },
  { key: 'today', label: "Today's Collections" },
  { key: 'future', label: 'Future Collections' },
  { key: 'calendar', label: 'Booking Calendar' },
  { key: 'annual', label: 'Annual Parameters' },
  { key: 'noticeboard', label: 'iWasteless Noticeboard' },
  { key: 'guide', label: 'Which Bin? Guide' },
  /* Carry-out collections for households that cannot take bins out (21d). */
  { key: 'assisted', label: 'Assisted Bin Services' },
  /* Extra, larger, smaller or returned bins (24). */
  { key: 'bins', label: 'Bin Service Requests' },
  { key: 'slots', label: 'Collection Slots' },
  { key: 'types', label: 'Booking Types' },
  /* Build 36: the collection zones, filed under Setup and Maintenance (the word
     "zones" puts it there), opening Kerbside Collections at its zones. */
  { key: 'zones', label: 'Collection Zones' },
];

// Was an undefined locale, which is the workstation's: $1.234,56 on a machine
// set to a European locale, in the middle of an Australian fee schedule.
const fmtMoney = sharedMoney;

// A date picker that only offers days collections actually run on (from the
// council's annual parameters), each marked with remaining capacity — so staff
// can't pick a Wednesday when there are no Wednesday runs, and full days are
// disabled up front instead of failing on save. Falls back to a plain date field
// if no collection calendar is configured (or it can't be loaded) so bookings
// are never blocked. An out-of-calendar current value (e.g. an existing booking
// whose day was later switched off) stays selectable so it isn't silently lost.
/* WHY THIS ONE NAMES ITSELF RATHER THAN LEANING ON ITS `<label>`.
 *
 * The label pass in a11y.ts pairs a `<label>` with the first control after it
 * and writes `for`/`id` once. This component SWAPS THE TAG of the control it
 * renders as the calendar arrives: a disabled `<input type=date>` while the days
 * are loading, then a `<select>` (or a plain date input when no calendar is
 * configured). The label's `for` still points at the id the input had, the
 * `<select>` that replaced it is a different element with no id, and the pass
 * skips a label that already has a `for` — so the chooser ended up with no
 * accessible name at all, which is what a browser audit measured on the new
 * waste booking dialog.
 *
 * An explicit `aria-label` does not go stale when the tag changes, and the pass
 * leaves a control that already has one alone, so the two cannot disagree. The
 * text is the caller's own visible label, so nothing here is invented. */
/* `field` is how this picker takes part in the required-field rule in Dialog.tsx.
   It is spread onto whichever control the day list left us with — the select of
   available days, or the plain date input the failed-calendar fallback drops back
   to — so a refused press can name this field and put the cursor in it either
   way. The loading placeholder gets it too: it is disabled for a moment only. */
function CollectionDatePicker({ value, onChange, bookingId, label, field }: { value: string; onChange: (iso: string) => void; bookingId?: string; label: string; field?: Record<string, unknown> }) {
  const [days, setDays] = useState<any[] | null>(null);
  // Deliberate, and the comment above this component explains why: an empty day
  // list drops the control back to a plain date field, so a failed calendar load
  // never blocks a booking being taken. The officer still gets a usable field.
  useEffect(() => { api.wasteCalendar(undefined, undefined, bookingId).then((r: any) => setDays(r?.days || [])).catch(() => setDays([])); }, [bookingId]);
  const v = (value || '').slice(0, 10);
  if (days === null) return <DateInput {...(field || {})} className="lg-input" aria-label={label} type="date" value={v} disabled placeholder="Loading available days…" onChange={() => {}} />;
  if (days.length === 0) return <DateInput {...(field || {})} className="lg-input" aria-label={label} type="date" value={v} onChange={(e) => onChange(e.target.value)} />;
  const inList = days.some((d) => d.date === v);
  return (
    <select {...(field || {})} className="lg-input" aria-label={label} value={v} onChange={(e) => onChange(e.target.value)}>
      <option value="">Choose an available collection day…</option>
      {v && !inList && <option value={v}>{fmtDate(v)} (current)</option>}
      {days.map((d) => <option key={d.date} value={d.date} disabled={d.max > 0 && d.available <= 0}>{fmtDate(d.date)} · {d.day}{d.max > 0 ? ` — ${d.available > 0 ? `${d.available} left` : 'full'}` : ''}</option>)}
    </select>
  );
}
const STATUS: Record<string, { c: string; l: string }> = {
  draft: { c: MUT, l: 'Draft' }, requested: { c: 'var(--lg-warning)', l: 'Requested' }, scheduled: { c: 'var(--lg-info)', l: 'Scheduled' },
  collected: { c: 'var(--lg-success)', l: 'Collected' }, cancelled: { c: 'var(--lg-red-550)', l: 'Cancelled' },
};
function Badge({ status }: { status: string }) {
  const s = STATUS[status] || { c: MUT, l: status };
  // Was `background: s.c + '22', color: s.c`: the blue "Scheduled" chip on
  // Future Collections measured 4.496:1. chipColors keeps the hue and returns
  // an opaque fill with real margin above 4.5 — and it is now reached through
  // the shared StatusChip, same shape and same colour, one implementation fewer.
  return <StatusChip label={s.l} color={s.c} />;
}

export function WasteWorkspace({ tab = 'dashboard', action, canEdit = true, canAdmin = true, canConfig = true, onNavTab }: { tab?: string; action?: MenuAction | null; canEdit?: boolean; canAdmin?: boolean; canConfig?: boolean; onNavTab?: (k: string) => void }) {
  const label = (WASTE_TABS.find((x) => x.key === tab) || WASTE_TABS[0]).label;
  const go = (k: string) => onNavTab?.(k);
  // Deep-link from the Customer 360 "Book a Waste Collection" — open a new booking
  // pre-linked to that customer, without leaving whatever tab we're on.
  const [bookFor, setBookFor] = useState<{ id?: string; name?: string } | null>(null);
  /* Was a private `banner` cleared after 5000 ms, while the bookings register a
     few lines down used 6000 for the same kind of sentence. One duration now. */
  const { setFlash, flashRegion } = useFlash('lg-flash--inset');
  useEffect(() => { if (action?.kind === 'create') setBookFor({ id: action.id, name: action.name }); }, [action?.nonce]);
  /* ONE customer drawer for the whole module, threaded to wherever the booking's
     customer is named. Null without customers.view, and CustomerNameLink then
     leaves the name as the plain text it was — which for a waste officer who
     holds no customer permission is the right answer, not a missing link. */
  const { openCustomer, customerDrawer } = useCustomerOpener();
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Waste Bookings', label)} />
      {customerDrawer}
      {flashRegion}
      {bookFor && <BookingForm id={null} initialCustomerId={bookFor.id} initialCustomerName={bookFor.name}
        onClose={() => setBookFor(null)} onSaved={() => { setBookFor(null); setFlash('Waste booking created for the customer.'); }} />}
      <div className="lg-p-5">
        {tab === 'dashboard' && <Dashboard go={go} onBook={canEdit ? () => setBookFor({}) : undefined} />}
        {tab === 'kerbside' && <KerbsideSetup canEdit={canEdit} canAdmin={canConfig} />}
        {tab === 'zones' && <KerbsideSetup canEdit={canEdit} canAdmin={canConfig} initialSection="rounds" />}
        {tab === 'bookings' && <Bookings canEdit={canEdit} onOpenCustomer={openCustomer} />}
        {tab === 'today' && <TodaysCollections canEdit={canEdit} />}
        {tab === 'future' && <FutureCollections canEdit={canEdit} onOpenCustomer={openCustomer} />}
        {tab === 'calendar' && <BookingCalendar />}
        {tab === 'annual' && <AnnualParameters canEdit={canAdmin} />}
        {tab === 'noticeboard' && <Noticeboard canEdit={canEdit} />}
        {tab === 'guide' && <Guide canEdit={canAdmin} />}
        {tab === 'assisted' && <AssistedBins canEdit={canEdit} canConfig={canConfig} />}
        {tab === 'bins' && <BinRequests canEdit={canEdit} canConfig={canConfig} />}
        {tab === 'slots' && <Slots canEdit={canAdmin} onAnnual={() => go('annual')} />}
        {/* The booking-type catalogue is what a resident may book and the intake it
            demands — council-wide configuration (admin.config), unlike the depot,
            slots and annual calendar above, which stay the waste team's own. */}
        {tab === 'types' && <Types canEdit={canConfig} />}
      </div>
    </div>
  );
}

function Tile({ label, value, color }: { label: string; value: any; color?: string }) {
  return <div className="lg-waste-workspace__tile-box lg-waste-workspace__div-i1">
    <div className="lg-fw-800 lg-waste-workspace__tile-box-2 lg-waste-workspace__div-i2" style={cssVars({ '--lg-waste-workspace-i2-color': cssPx(color || PURPLE) })}>{value}</div>
    <div className="lg-fs-md lg-text-muted lg-mt-1">{label}</div>
  </div>;
}
function Dashboard({ go, onBook }: { go: (t: string) => void; onBook?: () => void }) {
  const [range, setRange] = useState<Range>(() => defaultRange(12));
  const [type, setType] = useState<{ id: string; label: string } | null>(null);
  const [d, setD] = useState<any>(null);
  // Swallowed into setD(null) before, so a failed load drew a dashboard of empty
  // tiles that reads as a quiet month rather than as data that never arrived.
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { setD(null); api.wasteDashboard({ from: range.from, to: range.to, typeId: type?.id }).then((r) => { setErr(null); setD(r); }).catch((e: any) => { setErr(String(e.message || e)); setD(null); }); }, [range.from, range.to, type]);
  const searchType = async (q: string) => { const ts = await api.wasteTypes(true).catch(() => []); const lo = q.toLowerCase(); return (ts as any[]).filter((t) => (t.name || '').toLowerCase().includes(lo)).slice(0, 8).map((t) => ({ id: t.id, label: t.name })); };
  const k = d?.kpis;
  const weekly: any[] = d?.weekly || [];
  const bookingsSeries = weekly.map((w) => Number(w.bookings) || 0);
  const trend: TrendSeries[] = [
    { key: 'bookings', label: 'Waste bookings', color: SERIES.blue, values: bookingsSeries, fill: true },
  ];
  const tiles: KpiTile[] = k ? [
    { label: 'Bookings Received', value: k.received, onClick: () => go('bookings'), spark: bookingsSeries, sparkColor: SERIES.blue },
    { label: 'Pending', value: k.pending, onClick: () => go('bookings'), severity: k.pending > 0 ? 'warn' : undefined },
    { label: 'Lodged by Customer', value: k.lodgedByCustomer, onClick: () => go('bookings') },
    { label: 'On iWasteless', value: k.iwasteless, onClick: () => go('noticeboard') },
    { label: 'Collected', value: k.collected, onClick: () => go('bookings'), severity: 'good' },
  ] : [];
  const cust = Number(d?.lodgedBy?.customer || 0), staff = Number(d?.lodgedBy?.staff || 0);
  const byType: any[] = d?.byType || [];
  return (
    <div>
      <DashHeader title="Waste Bookings Dashboard" range={range} onRange={setRange} extra={<NextAvailable />} />
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      {!d ? <div className="lg-text-muted">{err ? 'Not loaded.' : 'Loading…'}</div> : <>
        <KpiTiles items={tiles} />
        <DashTwoCol
          main={
            <DashCard title="Waste Bookings" sub="Weekly volume"
              right={<StatSearch label="Booking Type:" placeholder="Search a booking type…" search={searchType} active={type} onPick={(x) => setType(x)} />}>
              {weekly.length ? <AreaTrend months={weekly.map((w) => w.label)} series={trend} />
                : <div className="lg-text-muted lg-fs-md lg-text-center lg-waste-workspace__dashboard-box">No bookings in this period.</div>}
            </DashCard>
          }
          rail={<>
            <DashCard title="Waste Bookings Lodged By">
              <SplitMeter parts={[
                { label: 'Customer', value: cust, color: SERIES.blue, onClick: () => go('bookings') },
                { label: 'Staff', value: staff, color: 'var(--lg-teal-700-2)', onClick: () => go('bookings') },
              ]} />
            </DashCard>
            <DashCard title="Breakdown by Type">
              {byType.length ? <SplitMeter parts={byType.map((b: any, i: number) => ({ label: b.label, value: Number(b.value) || 0, color: DASH_CAT[i % DASH_CAT.length], onClick: () => b.id && setType({ id: b.id, label: b.label }) }))} />
                : <div className="lg-text-muted lg-fs-md">No bookings by type in this period.</div>}
            </DashCard>
          </>}
        />
        <div className="lg-mt-4">
        <ShortcutGrid items={[
          /* Opens the booking form, which is what it says. It used to open the
             register of bookings, one more click away from booking anything. */
          { label: 'Book a Waste Collection', icon: 'calendar-plus', onClick: () => (onBook ? onBook() : go('bookings')) },
          { label: 'Search Waste Bookings', icon: 'search', onClick: () => go('bookings') },
          { label: 'Collection Slots', icon: 'clock', onClick: () => go('slots') },
          { label: 'iWasteless Noticeboard', icon: 'truck', onClick: () => go('noticeboard') },
          { label: 'Which Bin? Guide', icon: 'list-check', onClick: () => go('guide') },
          { label: 'Booking Types', icon: 'grid', onClick: () => go('types') },
        ]} />
        </div>
      </>}
    </div>
  );
}

// ---- Bookings ---------------------------------------------------------------
function Bookings({ canEdit, onOpenCustomer }: { canEdit: boolean; onOpenCustomer: ((id: string) => void) | null }) {
  const [rows, setRows] = useState<any[]>([]);
  const [edit, setEdit] = useState<string | null>(null);
  const [view, setView] = useState<string | null>(null);
  /* Was a private `banner` + `flash` + `setTimeout` pair. See useFlash in ui.ts. */
  const { setFlash: flash, flashRegion } = useFlash('lg-mb-3');
  // Swallowed before: a refused or failed load left an empty register, which on
  // a bookings screen reads as "no bookings" rather than "the list did not come
  // back". DataGrid's `error` puts the server's own message in a role="alert"
  // cell in place of the empty row.
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.wasteBookings().then((r) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e.message || e)); setRows([]); });
  /* The register returns the 500 most recently CREATED bookings and the grid
     filters THOSE in the browser. This is the highest-volume booking register in
     the product - a council offering kerbside clean-ups to 20,000 households
     takes tens of thousands of them - so the screen was showing roughly the last
     few weeks and calling itself the booking register. A resident ringing about a
     collection booked last quarter could not be found by typing the reference
     into the column filter, and the officer's honest answer from this screen was
     that no such booking had ever been made.
     The fee total comes back summed over the WHOLE register, because waste
     charges reconcile against AR and a figure covering only the most recent 500
     bookings will not reconcile against anything. */
  const [count, setCount] = useState<CountState<{ totalFees: number }>>(null);
  const loadCount = () => api.wasteBookingsCount().then(setCount).catch(() => setCount(countUnavailable()));
  useEffect(() => { load(); loadCount(); }, []);
  const read = countRead(count);
  const cols: GridCol[] = [
    { key: 'bookingNumber', label: 'Reference' },
    { key: 'type', label: 'Type' },
    { key: 'location', label: 'Address' },
    { key: 'collectionDate', label: 'Collection', render: (r) => fmtDate(r.collectionDate) },
    { key: 'status', label: 'Status', render: (r) => <Badge status={r.status} /> },
    { key: 'fee', label: 'Fee', align: 'right', render: (r) => r.chargeable ? fmtMoney(r.feeAmount) : 'Free' },
    /* SAID IN WORDS. The column was a green recycling arrow and nothing else,
       and testers could not tell what it meant. It now reads "Listed", with the
       arrow beside it, and its title says where. */
    { key: 'iwasteless', label: 'On iWasteless', render: (r) => r.iwasteless ? <span title="These items are offered on the iWasteless noticeboard, so a neighbour can claim them before collection" className="lg-text-success lg-inline-flex lg-items-center lg-gap-1 lg-fs-md lg-fw-600"><DIcon k="recycle" size={15} />Listed</span> : <span className="lg-text-muted lg-fs-md">No</span> },
  ];
  return (
    <>
      {flashRegion}
      {isCapped(count, rows.length) && (
        <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3 lg-fs-md lg-waste-workspace__bookings-box">
          {/* Both ride on the count. Fees raised is reconciled against the
              ledger, so it says it could not be read rather than reading nil. */}
          <span>Bookings taken: <b>{read ? read.total.toLocaleString('en-AU') : COUNT_UNREAD}</b></span>
          <span>Fees raised: <b>{read ? fmtMoney(read.totalFees) : COUNT_UNREAD}</b></span>
        </div>
      )}
      <CappedRegisterNotice shown={rows.length} count={count} noun="bookings"
        advice={<>These are the most recently booked, so an older collection is the one most likely to be missing. For a collection on a particular day use <b>Today's Collections</b>, <b>Future Collections</b> or <b>Booking Calendar</b>, which each fetch their day or week from the database. For one household's bookings, open the property or the customer: their record lists every booking ever made against it.</>} />
      <DataGrid gridId="waste-bookings" columns={cols} rows={rows} error={err}
        createLabel={canEdit ? 'New booking' : undefined} onCreate={canEdit ? () => setEdit('new') : undefined}
        onRowClick={(r) => setView(r.id)}
        actions={canEdit ? [
          { label: 'View', onClick: (r) => setView(r.id) },
          { label: 'Edit booking', onClick: (r) => setEdit(r.id), hide: (r) => r.status === 'collected' || r.status === 'cancelled' },
        ] : undefined}
        empty={emptyState('No waste bookings yet.', 'A booking is a household asking for a bulky waste collection on a given day. Residents book through the app, or staff take one here.')} />
      {edit && <BookingForm id={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onSaved={(created) => { const isNew = edit === 'new'; setEdit(null); load(); loadCount(); flash(isNew ? `Waste booking ${created?.bookingNumber ? created.bookingNumber + ' ' : ''}created${created?.customerId ? ' — the customer will be notified' : ''}.` : 'Waste booking updated.'); }} />}
      {view && <BookingView id={view} canEdit={canEdit} onClose={() => setView(null)} onChanged={() => { load(); loadCount(); }} onOpenCustomer={onOpenCustomer} />}
    </>
  );
}

function Picker({ label, placeholder, search, onPick, value }: { label: string; placeholder: string; search: (q: string) => Promise<any[]>; onPick: (item: any) => void; value?: string }) {
  const [q, setQ] = useState(''); const [hits, setHits] = useState<any[]>([]);
  useEffect(() => { if (!q || q.length < 2) { setHits([]); return; } const h = setTimeout(() => search(q).then(setHits).catch(() => setHits([])), 250); return () => clearTimeout(h); }, [q]);
  return (
    <div className="lg-mb-3">
      <label className="lg-label">{label}</label>
      {value ? <div className="lg-flex lg-gap-2 lg-items-center"><span className="lg-fs-md lg-waste-workspace__picker-text">{value}</span><button className="lg-btn--ghost lg-fs-sm lg-waste-workspace__picker-btn" onClick={() => onPick(null)}>Change</button></div>
        : <><input className="lg-input" placeholder={placeholder} value={q} onChange={(e) => setQ(e.target.value)} />
          {hits.length > 0 && <div className="lg-mt-1 lg-waste-workspace__picker-box">{hits.map((h) => <div key={h.id} className="lg-pointer lg-fs-md lg-waste-workspace__picker-box-2" onClick={() => { onPick(h); setQ(''); setHits([]); }}>
            <div className="lg-fw-600 lg-waste-workspace__bookings-box">{h.name || h.address}</div>
            {(h.propertyNumber || h.customerNumber) && <div className="lg-fs-sm lg-text-muted">{h.propertyNumber || h.customerNumber}</div>}
          </div>)}</div>}</>}
    </div>
  );
}

export function BookingForm({ id, onClose, onSaved, initialCustomerId, initialCustomerName, initialPropertyId, initialPropertyName }: { id: string | null; onClose: () => void; onSaved: (saved?: any) => void; initialCustomerId?: string; initialCustomerName?: string; initialPropertyId?: string; initialPropertyName?: string }) {
  const [types, setTypes] = useState<any[]>([]);
  const [f, setF] = useState<any>({ items: [{ description: '', quantity: 1 }], intakeData: {}, customerId: initialCustomerId, customerName: initialCustomerName, propertyId: initialPropertyId, propertyName: initialPropertyName });
  const [fields, setFields] = useState<any[]>([]);
  const [ent, setEnt] = useState<any>(null);
  const [slots, setSlots] = useState<any[]>([]);
  const [custProps, setCustProps] = useState<any[]>([]);
  const [propSearch, setPropSearch] = useState(false);   // "use a different address" toggle
  const [photo, setPhoto] = useState<{ name: string; type: string; data: string } | null>(null);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  // These three drive the whole intake form: which booking types exist, the
  // extra questions a type asks, and the collection slots it can be booked into.
  // All were swallowed, so a failed load left a form that simply could not be
  // completed, with nothing on screen to say the lists had failed rather than
  // being empty.
  useEffect(() => { api.wasteTypes(true).then(setTypes).catch((e: any) => setErr(String(e.message || e))); }, []);
  useEffect(() => { if (!f.typeId) { setFields([]); setEnt(null); return; } api.wasteTypeFields(f.typeId).then(setFields).catch((e: any) => setErr(String(e.message || e))); api.wasteSlots({ typeId: f.typeId, upcomingOnly: true }).then(setSlots).catch((e: any) => setErr(String(e.message || e))); }, [f.typeId]);
  // The property's remaining free-collection entitlement. Swallowed before, so a
  // failure hid the "2 of 3 used this year" line and a booking was taken with no
  // idea whether a fee applied.
  useEffect(() => { if (f.typeId && f.propertyId) api.wasteEntitlement(f.typeId, f.propertyId).then(setEnt).catch((e: any) => { setEnt(null); setErr(String(e.message || e)); }); else setEnt(null); }, [f.typeId, f.propertyId]);
  // Editing an existing booking: prefill the whole form so it opens exactly like
  // the creation dialog (type, address, items, oversized, collection day, notes)
  // rather than a stripped-back view with the date buried at the bottom.
  useEffect(() => {
    if (!id) return;
    api.wasteBooking(id).then((b: any) => setF((p: any) => ({
      ...p, id: b.id, typeId: b.typeId,
      customerId: b.customerId, customerName: b.customer,
      propertyId: b.propertyId, propertyName: b.location, locationText: b.location_text,
      items: (b.items && b.items.length) ? b.items.map((it: any) => ({ description: it.description, quantity: it.quantity })) : [{ description: '', quantity: 1 }],
      oversized: !!b.oversized, collectionDate: (b.collectionDate || '').slice(0, 10), slotId: b.slot_id || '',
      description: b.description || '', contactName: b.contactName || '', contactPhone: b.contactPhone || '',
      intakeData: b.intakeData || {}, iwasteless: !!b.iwasteless,
    }))).catch((e: any) => setErr(`This booking could not be loaded, so the form below is blank rather than showing what was saved. ${String(e.message || e)}`));
  }, [id]);
  // When a customer is picked, pull their properties (primary/current first) and
  // auto-fill the address — still changeable, with the others in a dropdown.
  useEffect(() => {
    setPropSearch(false);
    if (!f.customerId) { setCustProps([]); return; }
    api.customer(f.customerId).then((c: any) => {
      if (c?.fullName) setF((p: any) => (p.customerName ? p : { ...p, customerName: c.fullName }));
      const props = (c?.properties || []).filter((p: any) => p.propertyId);
      setCustProps(props);
      // Don't clobber a property that's already set (e.g. when editing an existing
      // booking, or if staff picked one manually) — only auto-fill when empty.
      if (props.length) { const primary = props[0]; setF((p: any) => p.propertyId ? p : { ...p, propertyId: primary.propertyId, propertyName: primary.address }); }
      else setPropSearch(true);
      /* Opened from a property (26): that property stays chosen even when it is
         not one of the customer's linked properties, so it is shown by name. */
      if (initialPropertyId && !props.some((p: any) => p.propertyId === initialPropertyId)) setPropSearch(true);
      // Deliberate: this only auto-fills the customer's own property. On a
      // failure the form falls back to the address search below, which is the
      // same path a customer with no linked property takes, so nothing is
      // guessed and nothing is written that the officer did not choose.
    }).catch(() => { setCustProps([]); setPropSearch(true); });
  }, [f.customerId]);
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  const setField = (k: string, v: any) => setF((p: any) => ({ ...p, intakeData: { ...p.intakeData, [k]: v } }));
  const type = types.find((x) => x.id === f.typeId);
  const reqFields = fields.filter((fl) => fl.isRequired);
  const optFields = fields.filter((fl) => !fl.isRequired);
  /* `onerror` as well as `onload`. The picker this reads from sat inside the
     comment stripper blind spot db/staffnavtest.js has now closed, and the
     handler had the same hole the venue photo did: a file the browser could not
     read left the form exactly as it was, with no preview and nothing said, so
     the resident's photo of the items was simply missing from the booking. */
  function pickPhoto(file?: File) {
    if (!file) { setPhoto(null); return; }
    const rd = new FileReader();
    rd.onload = () => setPhoto({ name: file.name, type: file.type, data: String(rd.result) });
    rd.onerror = () => setErr(`"${file.name}" could not be read, so no photo has been attached to this booking. Choose another file, or leave the photo out: it is optional.`);
    rd.readAsDataURL(file);
  }
  /* Set once the booking exists, so a part-failure that keeps this form open
     cannot lodge a second booking. */
  const [saved, setSaved] = useState(false);
  async function save() {
    if (saved) return;
    setBusy(true); setErr(null);
    try {
      const booking: any = await api.saveWasteBooking({ id: id || undefined, typeId: f.typeId, customerId: f.customerId, propertyId: f.propertyId, locationText: f.locationText, description: f.description, items: (f.items || []).filter((i: any) => i.description), intakeData: f.intakeData, iwasteless: f.iwasteless, oversized: !!f.oversized, collectionDate: f.collectionDate, slotId: f.slotId, contactName: f.contactName, contactPhone: f.contactPhone });
      /* The photo upload is a WRITE and it was swallowed as "photo optional",
         then the drawer closed on a confirmation. It is not optional to the
         officer who attached it: an iWasteless listing without its photograph is
         the one thing the noticeboard is for. The booking is saved by this
         point, so it is kept, but the drawer stays open and says what happened
         rather than reporting a clean save. */
      if (f.iwasteless && photo && booking?.id) {
        try { await api.wasteAddPhoto(booking.id, { filename: photo.name, contentType: photo.type, dataBase64: photo.data, isPublic: true }); }
        catch (pe: any) {
          setSaved(true);
          setErr(`The booking was saved${booking.bookingNumber ? ` as ${booking.bookingNumber}` : ''}, but the photo "${photo.name}" could not be attached, so it is not on the iWasteless noticeboard. Open the booking and add it again. Close this form, do not create the booking a second time. ${String(pe?.message || pe)}`);
          return;
        }
      }
      onSaved(booking);
    } catch (e: any) { setErr(e.message || 'Could not save'); } finally { setBusy(false); }
  }
  /* THE COUNCIL'S OWN QUESTIONS ARE REQUIRED FIELDS LIKE ANY OTHER.
     These are drawn from `waste_type_fields`, so which of them exist and which
     are mandatory is the council's decision, not this screen's — and the
     asterisk was already drawn beside every mandatory one. What was missing is
     the other half of it: the save button tested only the booking type, so a
     form could be saved with every starred question of the council's own empty,
     and the marker promised something nothing kept. require() is the one place
     that marks and enforces together, so the promise and the press now agree,
     and a refused press names the officer's own council's wording back to them.
     An optional field still goes through field() rather than require(), which is
     what keeps it out of the "Still needed" line. */
  const renderField = (fld: any) => {
    const props = fld.isRequired
      ? form.require(`cf_${fld.fieldKey}`, fld.label, f.intakeData[fld.fieldKey])
      : form.field(`cf_${fld.fieldKey}`);
    return (
      <div key={fld.id}>
        <label className="lg-label" htmlFor={fld.isRequired ? form.id(`cf_${fld.fieldKey}`) : undefined}>{fld.label} {fld.isRequired && <RequiredMark />}</label>
        {fld.fieldType === 'select'
          ? <select {...props} className="lg-input" value={f.intakeData[fld.fieldKey] || ''} onChange={(e) => setField(fld.fieldKey, e.target.value)}><option value="">Not set</option>{(fld.options || '').split(',').map((o: string) => <option key={o} value={o.trim()}>{o.trim()}</option>)}</select>
          : fld.fieldType === 'textarea' ? <textarea {...props} className="lg-input lg-waste-workspace__booking-form-textarea" value={f.intakeData[fld.fieldKey] || ''} onChange={(e) => setField(fld.fieldKey, e.target.value)} />
            : fld.fieldType === 'checkbox' ? <input {...props} type="checkbox" checked={!!f.intakeData[fld.fieldKey]} onChange={(e) => setField(fld.fieldKey, e.target.checked)} />
              : <input {...props} className="lg-input" type={fld.fieldType === 'number' ? 'number' : fld.fieldType === 'date' ? 'date' : 'text'} value={f.intakeData[fld.fieldKey] || ''} onChange={(e) => setField(fld.fieldKey, e.target.value)} />}
        {fld.helpText && <div className="lg-hint">{fld.helpText}</div>}
      </div>
    );
  };
  return (
    <Drawer title={id ? 'Edit waste booking' : 'New waste booking'} onClose={onClose} width={620}
      /* `saved` stays on the button and is the recognised double-submit guard:
         once the booking exists this form stays open to report a part-failure
         (the photo that could not be attached), and the sentence in the error
         region above says in words not to create the booking a second time. */
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy: busy || saved })} className="lg-btn">{busy ? 'Saving…' : (id ? 'Save changes' : 'Create booking')}</button></>}>
      {form.banner}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.requiredLegend}
      <label className="lg-label" htmlFor={form.id('typeId')}>Booking type <RequiredMark /></label>
      <select {...form.require('typeId', 'Booking type', f.typeId)} className="lg-input" value={f.typeId || ''} onChange={(e) => set('typeId', e.target.value)}>
        <option value="">Select a type…</option>
        {types.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
      </select>
      {type?.description && <div className="lg-hint lg-mt-1">{type.description}</div>}
      <label className="lg-label">Customer</label>
      <CustomerTypeahead value={f.customerId ? { customerId: f.customerId, customerName: f.customerName, label: f.customerName } : null}
        onChange={(v) => setF((p: any) => ({ ...p, customerId: v?.customerId, customerName: v?.customerName || v?.label, propertyId: undefined, propertyName: undefined }))} placeholder="Search customers by name, ID, email or mobile…" />
      <div className="lg-waste-workspace__booking-form-box"/>
      {custProps.length > 0 && !propSearch ? (
        <div className="lg-mb-3">
          <label className="lg-label">Property</label>
          <select className="lg-input" value={f.propertyId || ''} onChange={(e) => { if (e.target.value === '__other') { setPropSearch(true); setF((p: any) => ({ ...p, propertyId: undefined, propertyName: undefined })); return; } const pr = custProps.find((x) => x.propertyId === e.target.value); setF((p: any) => ({ ...p, propertyId: pr?.propertyId, propertyName: pr?.address })); }}>
            {custProps.map((pr, i) => <option key={pr.propertyId} value={pr.propertyId}>{pr.address}{i === 0 ? '  (primary)' : ''}{pr.role ? ` · ${pr.role}` : ''}</option>)}
            <option value="__other">Search a different address…</option>
          </select>
          <div className="lg-hint">Auto-filled from {f.customerName || 'the customer'}’s record{custProps.length > 1 ? ` — ${custProps.length} linked properties` : ''}.</div>
        </div>
      ) : (
        <>
          <Picker label="Property" placeholder="Search address…" search={api.searchPropertiesTool} value={f.propertyName} onPick={(pr) => setF((p: any) => ({ ...p, propertyId: pr?.id, propertyName: pr?.address }))} />
          {custProps.length > 0 && !f.propertyName && <button className="lg-btn--ghost lg-fs-sm lg-mb-2 lg-waste-workspace__booking-form-btn" onClick={() => setPropSearch(false)}>← Use one of {f.customerName || 'the customer'}’s properties</button>}
        </>
      )}
      {ent && <div className={`lg-fs-md lg-waste-workspace__booking-form-box-2 lg-waste-workspace__div-i3 ${(ent.willBeChargeable) ? 'lg-waste-workspace__div-i3--v1a' : 'lg-waste-workspace__div-i3--v1b'}`} style={cssVars({ '--lg-waste-workspace-i3-border': cssPx(`1px solid ${ent.willBeChargeable ? 'var(--lg-orange-150)' : 'var(--lg-green-150)'}`) })}>
        {ent.unlimited ? `Unlimited ${type?.name || ''} collections at no extra cost. This booking is not counted against any allowance.` : ent.willBeChargeable ? `This address has used its ${ent.freePerYear} free ${type?.name} collection(s) for ${ent.financialYear} — a fee of ${fmtMoney(ent.fee)} will be raised.` : `${ent.remaining} of ${ent.freePerYear} free collection(s) remaining this year (${ent.financialYear}).`}
      </div>}
      {/* The property's allowance for the calendar year (9 November): every
          booking type together, set on Annual Parameters. Refused on save when
          it would go over, so it is said here first. */}
      {ent?.property?.limit != null && (() => {
        const p = ent.property; const left = Math.max(0, p.limit - p.used);
        const over = left <= 0;
        return (
          <div role="status" className={`lg-fs-md lg-waste-workspace__booking-form-box-3 lg-waste-workspace__div-i4 ${(over) ? 'lg-waste-workspace__div-i4--v1a' : 'lg-waste-workspace__div-i4--v1b'}`} style={cssVars({ '--lg-waste-workspace-i4-border': cssPx(`1px solid ${over ? 'var(--lg-danger, var(--lg-danger))' : 'var(--lg-brand-edge)'}`) })}>
            {over ? `This property has reached the maximum number of bookings for ${p.year} (${p.limit}). A new booking cannot be made for this year.`
              : `${left} of ${p.limit} bookings left for this property in ${p.year}.`}
            {p.oversizedItem ? ` A booking with ${p.oversizedMinQty} or more of “${p.oversizedItem}” is oversized and counts as ${p.oversizedCountsAs}.` : ''}
          </div>
        );
      })()}
      {/* WHAT IS BEING COLLECTED IS REQUIRED (build 26, staff testing 16
          November: "a collection could be booked with virtually no information
          about what is being collected"). The first item has to be named; the
          crew's notes stay optional. */}
      <label className="lg-label" htmlFor={form.id('item0')}>What is being collected <RequiredMark /></label>
      {(f.items || []).map((it: any, i: number) => (
        <div key={i} className="lg-flex lg-gap-2 lg-mb-2">
          <input {...(i === 0 ? form.require('item0', 'What is being collected (the first item)', String(it.description || '').trim()) : {})} className="lg-input lg-flex-1" placeholder="e.g. 3-seater couch" value={it.description} onChange={(e) => setF((p: any) => { const items = [...p.items]; items[i] = { ...items[i], description: e.target.value }; return { ...p, items }; })} />
          {/* The description box beside this one is named from its placeholder;
              this had neither a placeholder nor a label, so it was announced as
              "spin button" with nothing to say what is being counted. */}
          <input className="lg-input lg-waste-workspace__booking-form-input" aria-label={`How many of item ${i + 1}`} type="number" min={1} value={it.quantity} onChange={(e) => setF((p: any) => { const items = [...p.items]; items[i] = { ...items[i], quantity: Number(e.target.value) }; return { ...p, items }; })} />
        </div>
      ))}
      <button className="lg-btn--ghost lg-fs-md lg-waste-workspace__booking-form-btn-2" onClick={() => setF((p: any) => ({ ...p, items: [...(p.items || []), { description: '', quantity: 1 }] }))}>+ Add item</button>
      {/* Oversized flag — surfaces on the crew run sheet + collection map at booking time. */}
      <label className="lg-label lg-flex lg-gap-2 lg-items-center lg-mt-3"><input type="checkbox" checked={!!f.oversized} onChange={(e) => set('oversized', e.target.checked)} /> Oversized collection — needs special handling</label>
      <div className="lg-hint">Flags this booking as oversized on the crew’s run sheet and the collection map (e.g. items too large for a standard truck, or needing two people).</div>
      {/* Required custom fields (e.g. "Where will items be placed?") — up near the top. */}
      {reqFields.map(renderField)}
      <label className="lg-label lg-mt-3">Collection day</label>
      {slots.length > 0 ? <select className="lg-input" value={f.slotId || ''} onChange={(e) => set('slotId', e.target.value)}><option value="">Choose a slot…</option>{slots.map((s) => <option key={s.id} value={s.id} disabled={s.remaining <= 0}>{fmtDate(s.slotDate)} · {s.zone || 'Any zone'} — {s.remaining > 0 ? `${s.remaining} left` : 'full'}</option>)}</select>
        : <CollectionDatePicker label="Collection day" value={f.collectionDate || ''} onChange={(v) => set('collectionDate', v)} bookingId={id || undefined} />}
      {/* iWasteless — above the free-text notes, with an inline photo upload. */}
      {type?.iwastelessEnabled && (
        <div className="lg-mt-4 lg-waste-workspace__booking-form-box-4 lg-waste-workspace__div-i5">
          <label className="lg-flex lg-gap-2 lg-items-start lg-pointer">
            <input type="checkbox" checked={!!f.iwasteless} onChange={(e) => set('iwasteless', e.target.checked)} className="lg-mt-1"/>
            <span className="lg-fs-md lg-text-brand"><b>Offer these items on the iWasteless noticeboard</b><br />Still usable? Let a neighbour claim it before collection. The kerbside address, the items listed above and the collection date are shown to every resident signed in to the app. The notes for the crew are never shown on the noticeboard.</span>
          </label>
          {f.iwasteless && (
            <div className="lg-mt-3">
              <label className="lg-label lg-text-brand">Photo of the items <span className="lg-fw-400 lg-waste-workspace__booking-form-text">(optional — helps neighbours)</span></label>
              <input type="file" accept="image/*" onChange={(e) => pickPhoto(e.target.files?.[0])} className="lg-fs-md"/>
              {/* BRAND_EDGE, not a baked hex. This border was a supplier teal sitting
                  inside the brand's reserved hue band, so on a council that chose navy
                  the photo preview kept a teal edge matching nothing else on screen.
                  It survived every sweep because it sat in a region the gate's comment
                  stripper was swallowing whole: the file picker's accept attribute
                  three lines above contains a star followed by a slash, which the old
                  stripper read as the start of a comment and then ran to the next real
                  comment terminator, taking these lines with it. The stripper is a
                  proper lexer now and lives in db/stripcomments.js. */}
              {photo && <div className="lg-mt-2"><img src={photo.data} alt="Preview of the photo you selected" className="lg-waste-workspace__booking-form-img lg-waste-workspace__img-i6" /></div>}
            </div>
          )}
        </div>
      )}
      {/* Free-text notes last. */}
      <label className="lg-label lg-mt-3">Notes for the crew</label>
      <div className="lg-hint">Seen by council staff and the crew only. Never shown on the iWasteless noticeboard.</div>
      <textarea className="lg-input lg-waste-workspace__booking-form-textarea-2" value={f.description || ''} onChange={(e) => set('description', e.target.value)} />
      {optFields.map(renderField)}
    </Drawer>
  );
}

export function BookingView({ id, canEdit, onClose, onChanged, onOpenCustomer }: { id: string; canEdit: boolean; onClose: () => void; onChanged: () => void; onOpenCustomer?: ((id: string) => void) | null }) {
  const [b, setB] = useState<any>(null); const [busy, setBusy] = useState(false);
  const [resched, setResched] = useState(false); const [newDate, setNewDate] = useState('');
  const reschedForm = useDialogForm();
  const [err, setErr] = useState<string | null>(null);
  const { ask, node: confirmNode } = useConfirm();
  // Swallowed before: a failed load left the drawer on "Loading…" for ever.
  const load = () => api.wasteBooking(id).then((r) => { setErr(null); setB(r); }).catch((e: any) => setErr(String(e.message || e)));
  useEffect(() => { load(); }, [id]);
  async function act(fn: () => Promise<any>) { setBusy(true); setErr(null); try { await fn(); load(); onChanged(); } catch (e: any) { setErr(e.message || 'Something went wrong'); } finally { setBusy(false); } }
  /* `onerror` as well as `onload`, for the same reason as pickPhoto above: the
     POST's failure was reported by act() and the READ's failure was not, so a
     file the browser could not open left the noticeboard photo missing and the
     officer with no way of telling that from a photo that had uploaded. */
  function uploadPhoto(file: File) {
    const rd = new FileReader();
    rd.onload = () => act(() => api.wasteAddPhoto(id, { filename: file.name, contentType: file.type, dataBase64: String(rd.result), isPublic: true }));
    rd.onerror = () => setErr(`"${file.name}" could not be read, so no photo has been added to this booking.`);
    rd.readAsDataURL(file);
  }
  if (!b) return <Drawer title="Booking" onClose={onClose}><div className="lg-text-muted">Loading…</div></Drawer>;
  const pending = b.status !== 'collected' && b.status !== 'cancelled';
  const cancelBtn = (override = false) => act(() => api.wasteCancel(id, { reason: 'Cancelled by officer', override }));
  return (
    <Drawer title={`Booking ${b.bookingNumber || ''}`} subtitle={<span className="lg-ml-2"><Badge status={b.status} /></span>} onClose={onClose} width={640}
      footer={canEdit ? <>
        {pending && <button className="lg-btn" disabled={busy} onClick={() => act(() => api.wasteCollect(id))}>Mark collected</button>}
        {pending && b.canModify && <button className="lg-btn--ghost" disabled={busy} onClick={() => { setResched((r) => !r); setNewDate((b.collectionDate || '').slice(0, 10)); }}>Change date</button>}
        {pending && b.canModify && <button className="lg-btn--ghost lg-waste-workspace__button-i7" disabled={busy} onClick={() => cancelBtn(false)}>Cancel booking</button>}
        {pending && !b.canModify && <button className="lg-btn--ghost lg-waste-workspace__button-i7" disabled={busy} onClick={async () => {
          if (await ask({
            title: 'Override the cut-off and cancel this booking anyway?',
            consequence: 'Changes closed before collection, so the run may already be planned around this booking. Cancelling it now marks it cancelled, releases the slot and records the override against your name. The resident is not collected and would have to book again.',
            confirmLabel: 'Cancel the booking',
            danger: true,
          }) === null) return;
          cancelBtn(true);
        }}>Cancel booking (override)</button>}
      </> : undefined}>
      {confirmNode}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <Row k="Type" v={b.type} /><Row k="Address" v={b.location} /><Row k="Customer" v={<CustomerNameLink id={b.customerId} name={b.customer} onOpen={onOpenCustomer || null} />} />
      <Row k="Collection date" v={fmtDate(b.collectionDate)} /><Row k="Fee" v={b.chargeable ? `${fmtMoney(b.feeAmount)} (over entitlement)` : 'Free (within entitlement)'} />
      {b.arInvoiceId && <Row k="Billed" v="AR invoice raised" />}
      {pending && (
        <div className={`lg-fs-md lg-waste-workspace__booking-view-box lg-waste-workspace__div-i9 ${(b.canModify) ? 'lg-waste-workspace__div-i9--v1a' : 'lg-waste-workspace__div-i9--v1b'}`} style={cssVars({ '--lg-waste-workspace-i9-border': cssPx(`1px solid ${b.canModify ? BRAND_EDGE : 'var(--lg-orange-150)'}`) })}>
          {/* The cut-off used to print with no year and in the workstation's locale, so
              a US-configured machine rendered it back to front and a deadline in a
              different year read as though it were this one. */}
          {b.canModify ? <>Changes and cancellations are open{b.changeDeadline ? ` until ${fmtDateTime(b.changeDeadline)}` : ''}.</> : <>Changes have closed (past the cut-off before collection). Staff can still override.</>}
        </div>
      )}
      {resched && b.canModify && (
        <div className="lg-p-3 lg-waste-workspace__booking-view-box-2">
          <label className="lg-label" htmlFor={reschedForm.id('newDate')}>New collection date<RequiredMark /></label>
          {reschedForm.banner}
          <div className="lg-flex lg-gap-2 lg-items-center">
            <div className="lg-waste-workspace__booking-view-box-3"><CollectionDatePicker label="New collection date" field={reschedForm.require('newDate', 'New collection date', newDate)} value={newDate} onChange={setNewDate} bookingId={id} /></div>
            <button {...reschedForm.saveButton(() => act(async () => { await api.wasteReschedule(id, { collectionDate: newDate }); setResched(false); }), { busy })} className="lg-btn">Save new date</button>
            {reschedForm.whyDisabled}
          </div>
        </div>
      )}
      {(b.items || []).length > 0 && <div className="lg-waste-workspace__booking-view-box-4"><div className="lg-label">Items</div>{b.items.map((it: any) => <div key={it.id} className="lg-fs-md">• {it.quantity}× {it.description}</div>)}</div>}
      {/* THE BOOKING TYPE'S OWN QUESTIONS, AND THEIR ANSWERS. An access note
          (or where the items will be left) was saved with the booking and then
          drawn nowhere, so an officer who added one and opened the booking again
          could not see it and thought it had been lost. Every question the
          booking type asks is shown here with what was answered. */}
      {(b.fields || []).length > 0 && (
        <div className="lg-waste-workspace__booking-view-box-4">
          {(b.fields || []).map((f: any) => {
            const v = (b.intakeData || {})[f.fieldKey];
            const shown = v === true ? 'Yes' : v === false ? 'No' : (v == null || String(v).trim() === '') ? null : String(v);
            return <Row key={f.fieldKey} k={f.label} v={shown ?? <span className="lg-text-muted lg-fw-400">Not answered</span>} />;
          })}
        </div>
      )}
      {/* Every photo the resident sent, whether or not the items are on the
          noticeboard. The photos used to be drawn only inside the iWasteless
          panel, so an ordinary booking's photos never showed to staff at all
          (Gloria's 5 November evening list). */}
      {(() => {
        const imgs = (b.attachments || []).filter((a: any) => a.isImage).slice().reverse();
        return (
          <div className="lg-waste-workspace__booking-view-box-5">
            <div className="lg-label">{imgs.length > 1 ? `Photos (${imgs.length})` : 'Photo'}</div>
            {imgs.length === 0 ? <div className="lg-fs-md lg-text-muted">No photo was supplied.</div> : (
              <div className="lg-flex lg-wrap lg-gap-2">
                {imgs.map((a: any, i: number) => (
                  <a key={a.id} href={api.wasteAttachmentUrl(a.id)} target="_blank" rel="noreferrer" title={`Open photo ${i + 1} full size`}>
                    <AuthImg alt={`Photo ${i + 1} attached to this booking`} url={() => api.wasteAttachmentUrl(a.id)} className="lg-waste-workspace__authimg-i10" />
                  </a>
                ))}
              </div>
            )}
            {canEdit && !b.iwasteless && <input type="file" accept="image/*" aria-label="Add a photo to this booking" className="lg-mt-2" onChange={(e) => e.target.files?.[0] && uploadPhoto(e.target.files[0])} />}
          </div>
        );
      })()}
      {b.iwasteless && (
        <div className="lg-mt-3 lg-waste-workspace__booking-form-box-4 lg-waste-workspace__div-i5">
          <div className="lg-fw-700 lg-text-brand lg-mb-2">Listed on the iWasteless noticeboard {b.noticeboard?.status ? `(${b.noticeboard.status})` : ''}</div>
          {!b.attachments?.some((a: any) => a.isImage) && canEdit && <div className="lg-fs-md lg-text-brand lg-mb-2">Add a photo so neighbours can see the item:</div>}
          {/* No `<label>` beside this one, only a `<div>` of prose above it, so
              the label pass in a11y.ts has nothing to associate and Chromium
              computes an empty name. Named from the sentence the sighted user
              is already reading. */}
          {canEdit && <input type="file" accept="image/*" aria-label="Add a photo so neighbours can see the item" onChange={(e) => e.target.files?.[0] && uploadPhoto(e.target.files[0])} />}
        </div>
      )}
      <WasteActivity id={id} canEdit={canEdit} reloadKey={b.status} notes={b.description || null} notesAt={b.createdAt || b.created_at || null} />
    </Drawer>
  );
}
function Row({ k, v }: { k: string; v: any }) { return <div className="lg-flex lg-gap-3 lg-fs-base lg-waste-workspace__row-box"><div className="lg-text-muted lg-waste-workspace__row-box-2">{k}</div><div className="lg-flex-1 lg-fw-500">{v ?? '—'}</div></div>; }

// Comments (with an optional customer-visible flag), a communications log, and the
// booking's activity history — matching the service-request action menu.
function WasteActivity({ id, canEdit, reloadKey, notes, notesAt }: { id: string; canEdit: boolean; reloadKey?: any; notes?: string | null; notesAt?: string | null }) {
  const [history, setHistory] = useState<any[]>([]);
  const [comms, setComms] = useState<any[]>([]);
  const [body, setBody] = useState(''); const [toCustomer, setToCustomer] = useState(false); const [confirmPublic, setConfirmPublic] = useState(false);
  const [busy, setBusy] = useState(false);
  const [comm, setComm] = useState<any>({ kind: 'phone', direction: 'inbound' });
  // Both were swallowed, so a failed load showed an empty history and an empty
  // communications log, which reads as "nobody has touched this booking" rather
  // than "the record of who did did not load".
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const load = () => {
    api.wasteBookingHistory(id).then((r) => { setLoadErr(null); setHistory(r); }).catch((e: any) => { setLoadErr(String(e.message || e)); setHistory([]); });
    api.wasteBookingComms(id).then(setComms).catch((e: any) => { setLoadErr(String(e.message || e)); setComms([]); });
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [id, reloadKey]);
  const comments = history.filter((h) => h.eventType === 'comment');
  const commentForm = useDialogForm();
  const commForm = useDialogForm();
  /* `blocked` is the amber "Confirm — this comment will be visible to the
     customer" tick drawn directly under the button. It is not a required FIELD
     with somewhere to put a cursor: it is a second look at a decision that
     cannot be taken back, and the sentence beside the tick is the reason. */
  const blocked = toCustomer && !confirmPublic;
  /* This write had a `try` with only a `finally`, so a refused comment cleared
     the box and the tick as though it had been posted. The officer watched their
     note vanish and no comment appear, with nothing said. Clearing now happens
     only on success. */
  const addComment = async () => {
    if (!body.trim() || blocked) return;
    setBusy(true); setLoadErr(null);
    try { await api.wasteBookingComment(id, { body, showCustomer: toCustomer }); setBody(''); setToCustomer(false); setConfirmPublic(false); load(); }
    catch (e: any) { setLoadErr(String(e.message || e)); }
    finally { setBusy(false); }
  };
  /* Same shape as addComment above: a `try` with only a `finally`, so a refused
     communications entry reset the form as though it had been logged. */
  const addComm = async () => {
    setBusy(true); setLoadErr(null);
    try { await api.wasteAddComm(id, comm); setComm({ kind: 'phone', direction: 'inbound' }); load(); }
    catch (e: any) { setLoadErr(String(e.message || e)); }
    finally { setBusy(false); }
  };
  return (
    <div className="lg-mt-4 lg-pt-3 lg-waste-workspace__waste-activity-box">
      {loadErr && <div className="lg-err lg-mb-3" role="alert">{loadErr}</div>}
      {/* Comments */}
      <div className="lg-fw-700 lg-fs-base lg-mb-2 lg-waste-workspace__bookings-box">Comments</div>
      {canEdit && (
        <div className="lg-p-3 lg-mb-3 lg-waste-workspace__waste-activity-box-2">
          <textarea {...commentForm.require('body', 'The comment', body)} className="lg-input lg-mb-2 lg-waste-workspace__waste-activity-textarea" placeholder="Add a comment… *" value={body} onChange={(e) => setBody(e.target.value)} />
          {commentForm.banner}
          <div className="lg-flex lg-gap-3 lg-items-center lg-wrap">
            <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={toCustomer} onChange={(e) => { setToCustomer(e.target.checked); if (!e.target.checked) setConfirmPublic(false); }} /> Visible to the customer</label>
            {commentForm.whyDisabled}
            <button {...commentForm.saveButton(addComment, { busy: busy || blocked })} className="lg-btn lg-ml-auto lg-fs-md lg-waste-workspace__waste-activity-btn">Add comment</button>
          </div>
          {toCustomer && (
            <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mt-2 lg-waste-workspace__waste-activity-label">
              <input type="checkbox" checked={confirmPublic} onChange={(e) => setConfirmPublic(e.target.checked)} /> Confirm — this comment will be visible to the customer
            </label>
          )}
        </div>
      )}
      {/* ONE PLACE FOR WHAT HAS BEEN SAID ABOUT A BOOKING. The notes written when
          it was booked used to sit in a "Notes" line above, apart from the
          comments, and testers did not know which to read. They are now the
          first entry here, marked as the booking notes; everything after them is
          a comment, shared with the customer or internal. */}
      {notes && (
        <div className="lg-waste-workspace__waste-activity-box-3">
          <div className="lg-flex lg-gap-2 lg-items-center">
            <span className="lg-fw-600 lg-fs-md">Notes for the crew</span>
            {notesAt && <span className="lg-fs-sm lg-text-muted">{fmtDateTime(notesAt)}</span>}
            <span className="lg-fs-sm lg-text-muted">given when it was booked</span>
          </div>
          <div className="lg-fs-base lg-mt-1 lg-pre-wrap lg-waste-workspace__bookings-box">{notes}</div>
        </div>
      )}
      {comments.length === 0 ? (notes ? null : <div className="lg-text-muted lg-fs-md lg-mb-2">No comments yet.</div>)
        : comments.map((c) => (
          <div key={c.id} className="lg-waste-workspace__waste-activity-box-3">
            <div className="lg-flex lg-gap-2 lg-items-center">
              <span className="lg-fw-600 lg-fs-md">{c.actor || 'Staff'}</span>
              <span className="lg-fs-sm lg-text-muted">{fmtDateTime(c.at)}</span>
              {c.isInternal === false ? <span className="lg-fs-xs lg-fw-700 lg-text-success lg-waste-workspace__waste-activity-text">Shared with customer</span> : <span className="lg-fs-sm lg-text-muted">Internal</span>}
            </div>
            <div className="lg-fs-base lg-mt-1 lg-waste-workspace__bookings-box">{c.detail}</div>
          </div>
        ))}

      {/* Communications */}
      <div className="lg-fw-700 lg-fs-base lg-waste-workspace__waste-activity-box-4">Communications</div>
      {canEdit && (
        <div className="lg-flex lg-gap-2 lg-mb-3 lg-wrap">
          {/* A toolbar strip with no `<label>` and no headings above it, so
              neither naming rule in a11y.ts reaches these two and Chromium
              computed an empty name for both: a screen reader said "combo box"
              twice in a row with nothing to tell them apart. */}
          <select aria-label="How this communication happened" className="lg-input lg-mb-0 lg-waste-workspace__waste-activity-select" value={comm.kind} onChange={(e) => setComm((s: any) => ({ ...s, kind: e.target.value }))}>{['phone', 'email', 'letter', 'note', 'sms'].map((k) => <option key={k}>{k}</option>)}</select>
          <select aria-label="Which way this communication went" className="lg-input lg-mb-0 lg-waste-workspace__waste-activity-select" value={comm.direction} onChange={(e) => setComm((s: any) => ({ ...s, direction: e.target.value }))}><option value="inbound">Inbound</option><option value="outbound">Outbound</option></select>
          <input {...commForm.require('subject', 'Subject / note', comm.subject)} className="lg-input lg-mb-0 lg-flex-1 lg-waste-workspace__input-i12" placeholder="Subject / note *" value={comm.subject || ''} onChange={(e) => setComm((s: any) => ({ ...s, subject: e.target.value, body: e.target.value }))} />
          <button {...commForm.saveButton(addComm, { busy })} className="lg-btn--ghost lg-waste-workspace__waste-activity-btn-2">Log</button>
          {commForm.whyDisabled}
        </div>
      )}
      {commForm.banner}
      {comms.length === 0 ? <div className="lg-text-muted lg-fs-md">No communications logged.</div>
        : comms.map((cm, i) => (
          <div key={i} className="lg-fs-md lg-waste-workspace__waste-activity-box-3">
            <span className="lg-capitalize lg-fw-600">{cm.kind}</span> · {cm.direction} · <span className="lg-text-muted">{fmtDateTime(cm.occurredAt)}</span>
            {cm.subject && <div className="lg-waste-workspace__bookings-box">{cm.subject}</div>}
          </div>
        ))}

      {/* History */}
      <div className="lg-fw-700 lg-fs-base lg-waste-workspace__waste-activity-box-4">History</div>
      {history.length === 0 ? <div className="lg-text-muted lg-fs-md">No history yet.</div>
        : history.map((h) => (
          <div key={h.id} className="lg-flex lg-gap-3 lg-waste-workspace__waste-activity-box-3">
            <div className="lg-fs-sm lg-text-muted lg-shrink-0 lg-waste-workspace__waste-activity-box-5">{fmtDateTime(h.at)}</div>
            <div><div className="lg-fw-600 lg-fs-md lg-capitalize">{h.eventType === 'comment' ? 'Comment' : h.eventType}</div><div className="lg-fs-md lg-text-muted">{h.actor || 'System'}{h.detail ? ` — ${h.detail}` : ''}</div></div>
          </div>
        ))}
    </div>
  );
}

// ---- iWasteless noticeboard -------------------------------------------------
// The board carries five statuses. This screen used to ask the API for 'active'
// and nothing else, with no filter to change it — so the moment a listing was
// claimed or withdrawn it VANISHED from the staff view and there was no history
// of it anywhere. That mattered more once the resident-facing "claim" button was
// removed: staff "Mark claimed" is now the only way a listing is ever claimed,
// so the record of who did it and when is the only record there is.
//
// "All" is assembled client-side from the individual statuses because the API
// takes exactly one status per call and defaults to 'active'; five small reads
// is a fair price for a complete board and needs no server change.
const NB_STATUSES: Array<[string, string]> = [
  ['active', 'Available'], ['claimed', 'Claimed'], ['collected', 'Collected'],
  ['withdrawn', 'Withdrawn'], ['expired', 'Expired'],
];
const NB_STATUS_STYLE: Record<string, { bg: string; fg: string }> = {
  active: { bg: 'var(--lg-success)', fg: 'var(--lg-white)' }, claimed: { bg: 'var(--lg-cyan-700-2)', fg: 'var(--lg-white)' },
  collected: { bg: 'var(--lg-blue-650)', fg: 'var(--lg-white)' }, withdrawn: { bg: MUT, fg: 'var(--lg-white)' },
  expired: { bg: 'var(--lg-orange-650)', fg: 'var(--lg-white)' },
};
function Noticeboard({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [status, setStatus] = useState<string>('active');
  const [loading, setLoading] = useState(true);
  /* Each status read was swallowed into an empty list, so a failure that took
     out one status quietly removed a whole section of the board and the count
     beside the heading went on saying a number as though it were complete.
     Failures are collected and named instead; the statuses that DID load still
     render, because a partly-loaded board is more use than none. */
  const [err, setErr] = useState<string | null>(null);
  const load = () => {
    setLoading(true); setErr(null);
    const wanted = status === 'all' ? NB_STATUSES.map(([k]) => k) : [status];
    const failed: string[] = [];
    Promise.all(wanted.map((st) => api.wasteNoticeboard(st).catch(() => { failed.push(st); return []; })))
      .then((lists) => { setRows(lists.flat()); if (failed.length) setErr(`These listings could not be loaded: ${failed.map((k) => (NB_STATUSES.find(([x]) => x === k) || [k, k])[1]).join(', ')}. The board below is incomplete.`); })
      .finally(() => setLoading(false));
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [status]);
  const statusLabel = (k: string) => (NB_STATUSES.find(([x]) => x === k) || [k, k])[1];
  return (
    <div>
      <div className="lg-flex lg-items-center lg-gap-3 lg-mb-4 lg-wrap">
        <div className="lg-fs-lg lg-fw-700 lg-text-brand">iWasteless — items free to a good home</div>
        {err && <div className="lg-err lg-m-0 lg-w-full" role="alert">{err}</div>}
        <div className="lg-fs-md lg-text-muted">{loading ? 'Loading…' : `${rows.length} listing${rows.length === 1 ? '' : 's'}`}</div>
        <div className="lg-flex-1"/>
        <label htmlFor="nb-status" className="lg-label lg-mb-0">Show</label>
        <select id="nb-status" className="lg-input lg-mb-0 lg-waste-workspace__waste-activity-select" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="active">Available now</option>
          {NB_STATUSES.filter(([k]) => k !== 'active').map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          <option value="all">All listings (history)</option>
        </select>
      </div>
      {rows.length === 0 ? <div className="lg-text-muted">{loading ? 'Loading…' : status === 'active' ? 'No items are currently listed. Residents can opt in when they make a booking.' : `No ${statusLabel(status).toLowerCase()} listings.`}</div>
        : <div className="lg-grid lg-gap-5 lg-waste-workspace__div-i13">
          {rows.map((l) => (
            <div key={l.id} className="lg-flex lg-col lg-waste-workspace__noticeboard-box lg-waste-workspace__div-i5">
              <div className="lg-waste-workspace__noticeboard-box-2">
                {l.photoUrl && l.photoAttachmentId ? <AuthImg alt={l.title ? `Photo of ${l.title}` : 'Noticeboard photo'} url={() => api.wasteAttachmentUrl(l.photoAttachmentId)} className="lg-waste-workspace__authimg-i15" /> : <div className="lg-flex lg-items-center lg-justify-center lg-waste-workspace__noticeboard-box-3"><span className="lg-inline-flex lg-waste-workspace__noticeboard-text"><DIcon k="recycle" size={44} /></span></div>}
                {(() => { const st = NB_STATUS_STYLE[l.status] || NB_STATUS_STYLE.active; return (
                  <span className="lg-fs-sm lg-fw-800 lg-uppercase lg-waste-workspace__noticeboard-text-2 lg-waste-workspace__span-i16" style={cssVars({ '--lg-waste-workspace-i16-background': cssPx(st.bg), '--lg-waste-workspace-i16-color': cssPx(st.fg) })}>
                    {l.status === 'active' ? 'Free' : statusLabel(l.status)}
                  </span>
                ); })()}
                {l.type && <span className="lg-text-brand lg-fs-xs lg-fw-700 lg-waste-workspace__noticeboard-text-3">{l.type}</span>}
              </div>
              <div className="lg-flex lg-col lg-gap-2 lg-flex-1 lg-waste-workspace__noticeboard-box-4">
                <div className="lg-fw-700 lg-fs-base lg-text-brand lg-waste-workspace__noticeboard-box-5">{l.description || 'Household items'}</div>
                <div className="lg-fs-md lg-flex lg-gap-2 lg-items-center lg-waste-workspace__bookings-box"><span className="lg-inline-flex lg-waste-workspace__booking-form-text"><DIcon k="map-pin" size={14} /></span>{l.displayLocation || 'Kerbside'}</div>
                <div className="lg-fs-md lg-text-muted lg-flex lg-gap-2 lg-items-center"><span className="lg-inline-flex lg-waste-workspace__booking-form-text"><DIcon k="calendar" size={14} /></span>Out for collection {fmtDate(l.proposedCollectionDate)}</div>
                {/* Only an ACTIVE listing can be claimed or withdrawn — the API
                    refuses a claim on anything else — so on a claimed or
                    withdrawn one the card is a history record, not a control. */}
                {/* Neither write had a catch: a refused claim or withdrawal
                    threw into an unhandled rejection, the card reloaded
                    unchanged, and nothing was said, so it read as a button that
                    did not work. */}
                {canEdit && l.status === 'active' && <div className="lg-flex lg-gap-2 lg-pt-2 lg-waste-workspace__noticeboard-box-6">
                  <button className="lg-text-white lg-fs-md lg-fw-700 lg-pointer lg-waste-workspace__noticeboard-btn" onClick={async () => { setErr(null); try { await api.wasteClaim(l.id, {}); } catch (e: any) { setErr(String(e.message || e)); } finally { load(); } }}>Mark claimed</button>
                  <button className="lg-btn--ghost lg-fs-md lg-waste-workspace__waste-activity-btn-2" onClick={async () => { setErr(null); try { await api.wasteWithdraw(l.id); } catch (e: any) { setErr(String(e.message || e)); } finally { load(); } }}>Remove</button>
                </div>}
              </div>
            </div>
          ))}
        </div>}
    </div>
  );
}

// ---- Which bin? guide -------------------------------------------------------
function Guide({ canEdit }: { canEdit: boolean }) {
  const [q, setQ] = useState(''); const [rows, setRows] = useState<any[]>([]); const [edit, setEdit] = useState<any | null>(null);
  // Swallowed before: a failed search left an empty card grid, which reads as
  // "the council does not take that item" and is exactly the wrong answer to
  // give a resident at a counter.
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.wasteGuide(q).then((r) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e.message || e)); setRows([]); });
  useEffect(() => { const h = setTimeout(load, 200); return () => clearTimeout(h); }, [q]);
  return (
    <div>
      <div className="lg-flex lg-gap-3 lg-mb-4">
        <input className="lg-input lg-waste-workspace__guide-input" placeholder="Search an item… e.g. fridge, batteries, glass" value={q} onChange={(e) => setQ(e.target.value)} />
        {canEdit && <button className="lg-btn" onClick={() => setEdit({})}>+ Add item</button>}
      </div>
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      <div className="lg-grid lg-gap-3 lg-waste-workspace__div-i13">
        {rows.map((g) => (
          <div key={g.id} className={`lg-waste-workspace__guide-box ${(canEdit) ? 'lg-waste-workspace__div-i18--v1a' : 'lg-waste-workspace__div-i18--v1b'}`} onClick={() => canEdit && setEdit(g)}>
            <div className="lg-fw-700 lg-fs-base lg-text-brand">{g.itemName}</div>
            <div className={`lg-fs-md lg-fw-600 lg-mt-1 ${(g.isBookable) ? 'lg-waste-workspace__div-i19--v1a' : 'lg-waste-workspace__div-i19--v1b'}`}>{g.method}</div>
            {g.instructions && <div className="lg-fs-md lg-text-muted lg-mt-1">{g.instructions}</div>}
          </div>
        ))}
        {rows.length === 0 && <div className="lg-text-muted">No matching items.</div>}
      </div>
      {edit && <GuideForm entry={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </div>
  );
}
/* Both writes here were silent: Save had a `try` with only a `finally`, and
   Delete had no catch at all. A refusal left the drawer open with nothing said
   on Save, and on Delete threw into an unhandled rejection while the entry
   stayed exactly where it was. */
function GuideForm({ entry, onClose, onSaved }: { entry: any; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<any>({ ...entry }); const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  return (
    <Drawer title={entry.id ? 'Edit guide entry' : 'New guide entry'} onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(async () => { setBusy(true); setErr(null); try { await api.saveWasteGuide(f); onSaved(); } catch (e: any) { setErr(String(e.message || e)); } finally { setBusy(false); } }, { busy })} className="lg-btn">Save</button></>}>
      {form.banner}
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      {form.requiredLegend}
      <label className="lg-label" htmlFor={form.id('itemName')}>Item <RequiredMark /></label><input {...form.require('itemName', 'Item', f.itemName)} className="lg-input" value={f.itemName || ''} onChange={(e) => set('itemName', e.target.value)} />
      <label className="lg-label">Also known as (synonyms)</label><input className="lg-input" value={f.synonyms || ''} onChange={(e) => set('synonyms', e.target.value)} />
      <label className="lg-label" htmlFor={form.id('method')}>Disposal method <RequiredMark /></label><input {...form.require('method', 'Disposal method', f.method)} className="lg-input" placeholder="e.g. Yellow recycling bin" value={f.method || ''} onChange={(e) => set('method', e.target.value)} />
      <label className="lg-label">Instructions</label><textarea className="lg-input lg-waste-workspace__booking-form-textarea-2" value={f.instructions || ''} onChange={(e) => set('instructions', e.target.value)} />
      <label className="lg-flex lg-gap-2 lg-items-center lg-mt-2 lg-fs-md"><input type="checkbox" checked={!!f.isBookable} onChange={(e) => set('isBookable', e.target.checked)} /> This item needs a booking (not a kerbside bin)</label>
      {entry.id && <button className="lg-btn--ghost lg-mt-4 lg-waste-workspace__button-i7" onClick={async () => { setErr(null); try { await api.deleteWasteGuide(entry.id); onSaved(); } catch (e: any) { setErr(String(e.message || e)); } }}>Delete entry</button>}
    </Drawer>
  );
}

// ---- Collection slots -------------------------------------------------------
function Slots({ canEdit, onAnnual }: { canEdit: boolean; onAnnual?: () => void }) {
  const [rows, setRows] = useState<any[]>([]); const [edit, setEdit] = useState<any | null>(null);
  // Swallowed before: an empty grid under "No upcoming collection slots." reads
  // as a council that has scheduled none, not as a failed load.
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.wasteSlots({ upcomingOnly: true }).then((r) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e.message || e)); setRows([]); });
  useEffect(() => { load(); }, []);
  const cols: GridCol[] = [
    { key: 'slotDate', label: 'Date', render: (r) => fmtDate(r.slotDate) },
    { key: 'zone', label: 'Zone' },
    { key: 'capacity', label: 'Capacity', align: 'right' },
    { key: 'booked', label: 'Booked', align: 'right' },
    { key: 'remaining', label: 'Remaining', align: 'right', render: (r) => <span className={`lg-fw-700 ${(r.remaining > 0) ? 'lg-waste-workspace__span-i21--v1a' : 'lg-waste-workspace__span-i21--v1b'}`}>{r.remaining}</span> },
  ];
  const [run, setRun] = useState(false);
  const { setFlash, flashRegion } = useFlash();
  /* THE DAYS A BOOKING CAN ACTUALLY BE MADE FOR (build 26, staff testing 16
     November: the booking form offered upcoming days that this screen did not
     show). Those days come from Annual Parameters, the weekdays collections run
     and how many each day takes, not from slots, which are an optional extra for
     a zone or a one-off day. Both are shown here now, each saying where it is
     changed. */
  const [days, setDays] = useState<any[]>([]);
  const [daysErr, setDaysErr] = useState<string | null>(null);
  useEffect(() => { api.wasteCalendar().then((r: any) => { setDaysErr(null); setDays((r?.days || []).slice(0, 12)); }).catch((e: any) => setDaysErr(String(e.message || e))); }, []);
  return (<>
    {flashRegion}
    <div className="lg-card lg-mb-4 lg-p-4">
      <div className="lg-flex lg-justify-between lg-items-center lg-gap-3 lg-wrap">
        <div><div className="lg-fw-700">Collection days from Annual Parameters</div>
          <div className="lg-fs-md lg-text-muted">The days a booking can be made for, and how many each day takes. These are what the booking form offers. Change the weekdays or the number per day under Annual Parameters.</div></div>
        {canEdit && onAnnual && <button type="button" className="lg-btn--ghost" onClick={onAnnual}>Change under Annual Parameters</button>}
      </div>
      {daysErr && <div className="lg-err lg-mt-2" role="alert">The collection days could not be loaded. {daysErr}</div>}
      {!daysErr && days.length === 0 && <div className="lg-text-muted lg-mt-2">No collection days are set for the coming months. Set the weekdays under Annual Parameters.</div>}
      {days.length > 0 && <table className="lg-table lg-table--plain lg-mt-3" aria-label="Upcoming collection days">
        <thead><tr><th>Date</th><th>Day</th><th className="lg-text-right">Per day</th><th className="lg-text-right">Booked</th><th className="lg-text-right">Left</th></tr></thead>
        <tbody>{days.map((d) => <tr key={d.date}><td>{fmtDate(d.date)}</td><td>{d.day}</td><td className="lg-text-right">{d.max > 0 ? d.max : 'No limit'}</td><td className="lg-text-right">{d.current}</td><td className="lg-text-right">{d.max > 0 ? d.available : ''}</td></tr>)}</tbody>
      </table>}
    </div>
    <div className="lg-fw-700 lg-mb-2">Collection slots</div>
    <div className="lg-fs-md lg-text-muted lg-mb-3">Optional: a slot is a day with its own capacity, for a zone or a one-off collection day. When a booking type has slots, the booking form offers those instead of the days above.</div>
    {/* A RUN OF SLOTS IN ONE GO. A council schedules bulky waste by the week
        (every Tuesday in the north, every Thursday in the south), and adding a
        slot a day at a time meant the register was empty until somebody had
        typed in a year of Tuesdays, so testers saw no upcoming slots at all. */}
    {canEdit && <div className="lg-flex lg-justify-end lg-mb-3"><button className="lg-btn--ghost" onClick={() => setRun(true)}>Create a run of slots</button></div>}
    <DataGrid gridId="waste-slots" columns={cols} rows={rows} error={err} createLabel={canEdit ? 'New slot' : undefined} onCreate={canEdit ? () => setEdit({}) : undefined} onRowClick={canEdit ? (r) => setEdit(r) : undefined} empty={emptyState('No upcoming collection slots.', 'A slot is a day with capacity for bulky waste collections, and it is what stops a crew being given forty jobs on one Tuesday. Add one with New slot above, or a whole run of them (for example every Tuesday for the next six months) with Create a run of slots.')} />
    {edit && <SlotForm slot={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    {run && <SlotRunForm existing={rows} onClose={() => setRun(false)} onDone={(n, skipped) => { setRun(false); load(); setFlash(`${n} collection slot${n === 1 ? '' : 's'} created${skipped ? `, ${skipped} date${skipped === 1 ? '' : 's'} skipped because a slot for that zone was already there` : ''}.`); }} />}
  </>);
}
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
function SlotRunForm({ existing, onClose, onDone }: { existing: any[]; onClose: () => void; onDone: (created: number, skipped: number) => void }) {
  const today = new Date(); const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const inSix = new Date(today); inSix.setMonth(inSix.getMonth() + 6);
  const [f, setF] = useState<any>({ from: iso(today), to: iso(inSix), days: [1], zone: '', capacity: 25 });
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  const dates = (() => {
    if (!f.from || !f.to || !(f.days || []).length) return [] as string[];
    const out: string[] = []; const d = new Date(f.from + 'T00:00:00'); const end = new Date(f.to + 'T00:00:00');
    while (d <= end && out.length < 400) { const dow = (d.getDay() + 6) % 7; if (f.days.includes(dow)) out.push(iso(d)); d.setDate(d.getDate() + 1); }
    return out;
  })();
  const taken = new Set((existing || []).filter((r) => (r.zone || '') === (f.zone || '')).map((r) => String(r.slotDate || '').slice(0, 10)));
  const toMake = dates.filter((d) => !taken.has(d));
  const save = async () => {
    if (!toMake.length) { setErr('There are no new dates in that range: choose at least one weekday, or a range that does not already have slots for this zone.'); return; }
    setBusy(true); setErr(null); let n = 0;
    try { for (const d of toMake) { await api.saveWasteSlot({ slotDate: d, zone: f.zone || null, capacity: Number(f.capacity) || 1 }); n++; } onDone(n, dates.length - toMake.length); }
    catch (e: any) { setErr(`${n} slot${n === 1 ? ' was' : 's were'} created before this was refused: ${String(e.message || e)}`); }
    finally { setBusy(false); }
  };
  return (
    <Drawer title="Create a run of collection slots" onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Creating…' : `Create ${toMake.length} slot${toMake.length === 1 ? '' : 's'}`}</button></>}>
      {form.banner}
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('from')}>From <RequiredMark /></label><DateInput {...form.require('from', 'From', f.from)} className="lg-input" type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('to')}>To <RequiredMark /></label><DateInput {...form.require('to', 'To', f.to)} className="lg-input" type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></div>
      </div>
      <div className="lg-label">On these days</div>
      <div className="lg-flex lg-wrap lg-gap-3 lg-mb-3">
        {WEEKDAYS.map((w, i) => <label key={w} className="lg-flex lg-gap-1 lg-items-center lg-fs-md"><input type="checkbox" checked={(f.days || []).includes(i)} onChange={(e) => setF({ ...f, days: e.target.checked ? [...f.days, i] : f.days.filter((x: number) => x !== i) })} />{w}</label>)}
      </div>
      <label className="lg-label">Zone / run</label><input className="lg-input" value={f.zone} onChange={(e) => setF({ ...f, zone: e.target.value })} placeholder="Leave blank for the whole council area" />
      <label className="lg-label">Capacity of each slot</label><input className="lg-input" type="number" min={1} value={f.capacity} onChange={(e) => setF({ ...f, capacity: e.target.value })} />
      <div className="lg-hint">{dates.length === 0 ? 'Choose a range and at least one weekday.' : `${toMake.length} new slot${toMake.length === 1 ? '' : 's'}${dates.length > toMake.length ? `, and ${dates.length - toMake.length} date${dates.length - toMake.length === 1 ? '' : 's'} already have a slot for this zone and will be left as they are` : ''}. Up to 400 dates at a time.`}</div>
    </Drawer>
  );
}
/* Same two silent writes as the guide form above: Save had only a `finally`,
   Delete had no catch at all. A refused save on a collection slot is exactly the
   kind of thing that must be said out loud, because the slot is what bookings
   are taken against. */
function SlotForm({ slot, onClose, onSaved }: { slot: any; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<any>({ capacity: 25, ...slot }); const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  return (
    <Drawer title={slot.id ? 'Edit collection slot' : 'New collection slot'} onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(async () => { setBusy(true); setErr(null); try { await api.saveWasteSlot(f); onSaved(); } catch (e: any) { setErr(String(e.message || e)); } finally { setBusy(false); } }, { busy })} className="lg-btn">Save</button></>}>
      {form.banner}
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      <label className="lg-label" htmlFor={form.id('slotDate')}>Date <RequiredMark /></label><DateInput {...form.require('slotDate', 'Date', f.slotDate)} className="lg-input" type="date" value={(f.slotDate || '').slice(0, 10)} onChange={(e) => set('slotDate', e.target.value)} />
      <label className="lg-label">Zone / run</label><input className="lg-input" value={f.zone || ''} onChange={(e) => set('zone', e.target.value)} />
      <label className="lg-label">Capacity</label><input className="lg-input" type="number" min={1} value={f.capacity} onChange={(e) => set('capacity', Number(e.target.value))} />
      {slot.id && <button className="lg-btn--ghost lg-mt-4 lg-waste-workspace__button-i7" onClick={async () => { setErr(null); try { await api.deleteWasteSlot(slot.id); onSaved(); } catch (e: any) { setErr(String(e.message || e)); } }}>Remove slot</button>}
    </Drawer>
  );
}

// ---- Booking types (config) -------------------------------------------------
function Types({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [edit, setEdit] = useState<any | null>(null);
  // Swallowed before: "No booking types configured." on a failed load is a
  // statement about the council's configuration, not about the request.
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.wasteTypes().then((r) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e.message || e)); setRows([]); });
  useEffect(() => { load(); }, []);
  const cols: GridCol[] = [
    { key: 'name', label: 'Type' },
    { key: 'freePerYear', label: 'Free / year', align: 'right', render: (r: any) => (r.unlimitedFree ? 'Unlimited' : r.freePerYear) },
    { key: 'overLimitFee', label: 'Over-limit fee', align: 'right', render: (r) => fmtMoney(r.overLimitFee) },
    { key: 'fieldCount', label: 'Custom fields', align: 'right' },
    { key: 'iwastelessEnabled', label: 'iWasteless', render: (r) => r.iwastelessEnabled ? 'on' : 'off' },
    { key: 'isActive', label: 'Active', render: (r) => r.isActive ? 'Yes' : 'No' },
  ];
  return (<>
    <DataGrid gridId="waste-types" columns={cols} rows={rows} error={err} createLabel={canEdit ? 'New type' : undefined} onCreate={canEdit ? () => setEdit({ fields: [] }) : undefined} onRowClick={canEdit ? (r) => setEdit(r) : undefined} empty={emptyState('No booking types configured.', 'A type is what a resident may book and what the council needs to know to do it. Add at least one before the booking option appears in the resident app.')} />
    {edit && <TypeForm type={edit} canEdit={canEdit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
  </>);
}
/* ---------------------------------------------------------------------------
 * DELETING A BOOKING TYPE.
 *
 * "Active (offered to residents)" is the right answer for a service the council
 * has stopped offering, and it is not an answer at all for a type keyed in error
 * that has never been booked. The DELETE endpoint for that case already existed
 * and nothing on any screen called it, so the type sat in the list for ever,
 * unticked, being scrolled past.
 *
 * Same rule as the venue editor: the officer is never offered a button the
 * server is going to refuse. The counts come from the type list this drawer has
 * just reloaded, so when something is in the way it is named here with what to
 * do about it and there is no button on screen. The server checks again anyway
 * and its refusal surfaces in the drawer's error banner.
 * ------------------------------------------------------------------------ */
type WasteTypeDeleteFacts = {
  id: string; name: string;
  bookingCount: number; slotCount: number; guideCount: number; retentionCount: number;
  fieldCount: number; retiredSlotCount: number;
};
const countOf = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** "a, b and c", a list a person reads rather than a comma-separated dump. */
const andList = (parts: string[]) => parts.length <= 1 ? (parts[0] || '')
  : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
/** The counts, only when the row genuinely carries them. A missing count is not
 *  a zero: reading one as "nothing uses this type" is how a delete gets offered
 *  for a type the whole collection calendar hangs off. */
function wasteTypeDeleteFacts(row: any): WasteTypeDeleteFacts | null {
  if (!row || !row.id || typeof row.bookingCount !== 'number' || typeof row.slotCount !== 'number') return null;
  return {
    id: String(row.id), name: String(row.name || 'this booking type'),
    bookingCount: Number(row.bookingCount) || 0, slotCount: Number(row.slotCount) || 0,
    guideCount: Number(row.guideCount) || 0, retentionCount: Number(row.retentionCount) || 0,
    fieldCount: Number(row.fieldCount) || 0, retiredSlotCount: Number(row.retiredSlotCount) || 0,
  };
}
function WasteTypeDeleteBlock({ facts, ask, onDeleted }: {
  facts: WasteTypeDeleteFacts | null;
  ask: (r: ConfirmRequest) => Promise<string | null>;
  onDeleted: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!facts) return (
    <div className="lg-waste-workspace__waste-type-delete-block-wrap"><h2 className="lg-waste-workspace__waste-type-delete-block-head">Delete this booking type</h2>
      <p className="lg-waste-workspace__waste-type-delete-block-body">Checking what uses this booking type…</p></div>
  );

  const inTheWay: Array<{ what: string; fix: string }> = [];
  if (facts.bookingCount) inTheWay.push({
    what: countOf(facts.bookingCount, 'booking', 'bookings'),
    fix: 'A collection that was booked is kept. This type can never be deleted, and unticking “Active (offered to residents)” above is the way to withdraw it.',
  });
  if (facts.slotCount) inTheWay.push({
    what: countOf(facts.slotCount, 'live collection slot on the calendar', 'live collection slots on the calendar'),
    fix: 'Switch them off on the Collection Slots screen first. They are the dated collection days and capacities rostered for this service.',
  });
  if (facts.guideCount) inTheWay.push({
    what: countOf(facts.guideCount, 'A to Z disposal guide entry', 'A to Z disposal guide entries'),
    fix: 'Point each entry at another type, or untick “bookable” on it, on the Disposal Guide screen. Otherwise a resident is offered “book a collection” for a type that no longer exists.',
  });
  if (facts.retentionCount) inTheWay.push({
    what: countOf(facts.retentionCount, 'retention sentence', 'retention sentences'),
    fix: 'A records officer has set how long bookings of this type are kept, in the panel below. Clear that mapping first, deliberately, so the decision is not left pointing at a type code that nothing resolves.',
  });

  if (inTheWay.length) return (
    <div className="lg-waste-workspace__waste-type-delete-block-wrap">
      <h2 className="lg-waste-workspace__waste-type-delete-block-head">Delete this booking type</h2>
      <p className="lg-waste-workspace__waste-type-delete-block-body">
        “{facts.name}” cannot be deleted: {andList(inTheWay.map((b) => b.what))} {inTheWay.length === 1 && inTheWay[0].what.startsWith('1 ') ? 'is' : 'are'} recorded
        against it, and deleting the type would take {inTheWay.length === 1 && inTheWay[0].what.startsWith('1 ') ? 'it' : 'them'} too.
      </p>
      <ul className="lg-pl-5 lg-waste-workspace__waste-type-delete-block-body lg-waste-workspace__waste-type-delete-block-list">
        {inTheWay.map((b) => <li key={b.what} className="lg-mb-1"><b>{b.what}.</b> {b.fix}</li>)}
      </ul>
    </div>
  );

  const withdrawInstead = 'To withdraw the service without deleting anything, untick “Active (offered to residents)” above instead.';
  // Named here as well as in the refusal: a switched-off slot does not stand in
  // the way, but it does go, and an officer who switched one off last month
  // should read that before answering rather than discover it afterwards.
  const goes: string[] = [];
  if (facts.fieldCount) goes.push(countOf(facts.fieldCount, 'custom intake field', 'custom intake fields'));
  if (facts.retiredSlotCount) goes.push(countOf(facts.retiredSlotCount, 'switched-off collection slot', 'switched-off collection slots'));

  async function remove() {
    if (!facts) return;
    const answer = await ask({
      title: `Delete “${facts.name}” permanently?`,
      consequence: goes.length
        ? `The booking type goes, and with it ${andList(goes)}. No booking, live collection slot, disposal guide entry or retention sentence uses it.\n\nThis cannot be undone. ${withdrawInstead}`
        : `The booking type goes. Nothing at all uses it.\n\nThis cannot be undone. ${withdrawInstead}`,
      confirmLabel: 'Delete the booking type',
      danger: true,
    });
    if (answer === null) return;
    setBusy(true); setErr(null);
    try { await api.deleteWasteType(facts.id); onDeleted(); }
    catch (e: any) { setErr(e?.message || 'Could not delete the booking type'); }
    finally { setBusy(false); }
  }

  return (
    <div className="lg-waste-workspace__waste-type-delete-block-wrap">
      <h2 className="lg-waste-workspace__waste-type-delete-block-head">Delete this booking type</h2>
      <p className="lg-waste-workspace__waste-type-delete-block-body">
        Nothing uses “{facts.name}”, so it can be removed from the list.
        {goes.length ? ` Deleting it also deletes ${andList(goes)}.` : ''} {withdrawInstead}
      </p>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <button className="lg-btn--ghost lg-waste-workspace__button-i23" disabled={busy} onClick={remove}>
        {busy ? 'Deleting…' : 'Delete this booking type'}
      </button>
    </div>
  );
}

function TypeForm({ type, canEdit, onClose, onSaved }: { type: any; canEdit?: boolean; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<any>({ freePerYear: 0, overLimitFee: 0, leadDays: 3, iwastelessEnabled: true, isActive: true, fields: [], ...type });
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const [liveRow, setLiveRow] = useState<any | null>(null);
  const { ask, node: confirmNode } = useConfirm();
  // Swallowed before, and this list is SAVED: a failed load left the custom
  // fields blank and pressing Save wrote that blank over the type's real fields.
  useEffect(() => { if (type.id && !type.fields) api.wasteTypeFields(type.id).then((flds) => setF((p: any) => ({ ...p, fields: flds }))).catch((e: any) => setErr(`This type's custom fields could not be read, so the list below is blank rather than showing what was saved. Close rather than saving. ${String(e.message || e)}`)); }, []);
  // The type as the server has it right now, not as the grid had it when this
  // drawer opened. The delete block reads its counts, and a count that was true
  // when the screen was last loaded is the wrong thing to offer a delete on.
  // Deliberately quiet: this is only the live copy of the row, used to decide
  // whether the delete block can offer a delete. Without it the block simply
  // does not offer one, which is the safe direction to fail in.
  useEffect(() => { if (type.id) api.wasteTypes().then((rows) => setLiveRow((rows || []).find((r: any) => r.id === type.id) || null)).catch(() => {}); }, [type.id]);
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  const form = useDialogForm();
  const setFld = (i: number, k: string, v: any) => setF((p: any) => { const fields = [...p.fields]; fields[i] = { ...fields[i], [k]: v }; return { ...p, fields }; });
  return (
    <Drawer title={type.id ? 'Edit booking type' : 'New booking type'} onClose={onClose} width={640}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(async () => { setBusy(true); setErr(null); try { await api.saveWasteType(f); onSaved(); } catch (e: any) { setErr(e.message); } finally { setBusy(false); } }, { busy })} className="lg-btn">Save</button></>}>
      {form.banner}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <label className="lg-label" htmlFor={form.id('name')}>Name <RequiredMark /></label><input {...form.require('name', 'Name', f.name)} className="lg-input" value={f.name || ''} onChange={(e) => set('name', e.target.value)} />
      <label className="lg-label">Description</label><textarea className="lg-input lg-waste-workspace__booking-form-textarea" value={f.description || ''} onChange={(e) => set('description', e.target.value)} />
      <label className="lg-label">Keywords for AI intake (comma-separated)</label><input className="lg-input" value={f.synonyms || ''} onChange={(e) => set('synonyms', e.target.value)} />
      {/* UNLIMITED AT NO EXTRA COST (11 November, Changes for Claude v1). A
          type ticked here is never charged and uses none of the free
          collections or the property's yearly allowance, so the two boxes
          below have nothing to say and are not offered. */}
      <label className="lg-flex lg-gap-2 lg-items-center lg-mt-2 lg-fs-md"><input type="checkbox" checked={!!f.unlimitedFree} onChange={(e) => set('unlimitedFree', e.target.checked)} /> Unlimited bookings at no extra cost (not counted against any allowance)</label>
      {!f.unlimitedFree && (<>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Free collections / year</label><input className="lg-input" type="number" min={0} value={f.freePerYear} onChange={(e) => set('freePerYear', Number(e.target.value))} /></div>
        <div className="lg-flex-1"><label className="lg-label">Over-limit fee ($)</label><input className="lg-input" type="number" min={0} step="0.01" value={f.overLimitFee} onChange={(e) => set('overLimitFee', Number(e.target.value))} /></div>
      </div>
      <label className="lg-flex lg-gap-2 lg-items-center lg-mt-2 lg-fs-md"><input type="checkbox" checked={f.overLimitFeeTaxable} onChange={(e) => set('overLimitFeeTaxable', e.target.checked)} /> Over-limit fee attracts GST</label>
      </>)}
      <label className="lg-flex lg-gap-2 lg-items-center lg-mt-2 lg-fs-md"><input type="checkbox" checked={f.iwastelessEnabled} onChange={(e) => set('iwastelessEnabled', e.target.checked)} /> Offer the iWasteless reuse noticeboard for this type</label>
      <label className="lg-flex lg-gap-2 lg-items-center lg-mt-2 lg-fs-md"><input type="checkbox" checked={f.isActive} onChange={(e) => set('isActive', e.target.checked)} /> Active (offered to residents)</label>
      <div className="lg-mt-4 lg-pt-3 lg-waste-workspace__type-form-box">
        <div className="lg-fw-700 lg-text-brand lg-mb-2">Custom intake fields</div>
        {(f.fields || []).map((fld: any, i: number) => (
          <div key={fld._k || fld.id || i} className="lg-flex lg-gap-2 lg-mb-2 lg-items-center lg-wrap">
            {/* This row is a flex strip with no headings and no labels, so the
                label pass in a11y.ts has nothing to derive a name from: the
                boxes with a placeholder got one, the chooser got nothing and was
                announced as "combo box". Each control now says which field of
                which row it belongs to, because there is one row per custom
                field and the row number is the only thing telling them apart. */}
            <input className="lg-input lg-flex-2 lg-waste-workspace__input-i24" aria-label={`Label, custom field ${i + 1}`} placeholder="Label" value={fld.label || ''} onChange={(e) => setFld(i, 'label', e.target.value)} />
            <select className="lg-input lg-waste-workspace__type-form-select" aria-label={`Custom field ${i + 1}${fld.label ? ` (${fld.label})` : ''}: what kind of answer`} value={fld.fieldType || 'text'} onChange={(e) => setFld(i, 'fieldType', e.target.value)}>{['text', 'textarea', 'number', 'date', 'select', 'phone', 'checkbox'].map((x) => <option key={x}>{x}</option>)}</select>
            {/* THE CHOICES, ONE PER LINE (9 November testing notes: "Where will
                items be placed?" should be configurable). They were one
                comma-separated box nobody recognised as the list. */}
            {fld.fieldType === 'select' && <ChoiceList label={fld.label || `field ${i + 1}`} noCommas value={choicesFromCsv(fld.options)} onChange={(xs) => setFld(i, 'options', choicesToCsv(xs))} />}
            <label className="lg-fs-sm lg-flex lg-gap-1 lg-items-center"><input type="checkbox" checked={!!fld.isRequired} onChange={(e) => setFld(i, 'isRequired', e.target.checked)} /> req</label>
            {/* The remove-row cross had no name and no title: Chromium computed
                U+D7 and a screen reader read the codepoint. */}
            <button className="lg-btn--ghost lg-waste-workspace__picker-btn lg-waste-workspace__button-i7" aria-label={`Remove custom field ${i + 1}${fld.label ? `, ${fld.label}` : ''}`} title="Remove this field" onClick={() => setF((p: any) => ({ ...p, fields: p.fields.filter((_: any, j: number) => j !== i) }))}><span aria-hidden="true">×</span></button>
          </div>
        ))}
        <button className="lg-btn--ghost lg-fs-md lg-waste-workspace__booking-form-btn-2" onClick={() => setF((p: any) => ({ ...p, fields: [...(p.fields || []), { label: '', fieldType: 'text', _k: `k${p.fields.length}_${Date.now()}` }] }))}>+ Add field</button>
      </div>
      {/* WHERE A BOOKING OF THIS TYPE FILES. A mattress collection and an
          illegal-dumping clean-up are not kept for the same reasons or for the
          same length of time, and every booking carries photographs. The SAME
          panel, with the same picker inside it, as the Service Request Type,
          Application Type and Permit Type forms. Only on a SAVED type: a mapping
          is keyed on a type code that exists. */}
      {type.id && (f.code || type.code) && <div className="lg-mt-4 lg-pt-3 lg-waste-workspace__type-form-box">
        <TypeMappingPanel entityCode="waste_booking_type" typeKey={f.code || type.code} typeLabel={f.name || 'booking'} />
      </div>}
      {/* Last in the drawer, and only for a type that exists: the retention panel
          above is one of the four things that can stand in the way, so an officer
          reading the refusal has just scrolled past the thing it names. */}
      {type.id && canEdit && <WasteTypeDeleteBlock facts={wasteTypeDeleteFacts(liveRow)} ask={ask} onDeleted={onSaved} />}
      {confirmNode}
    </Drawer>
  );
}

// ---- Today's Collections + Navigation Plan ----------------------------------
const todayIso = () => new Date().toISOString().slice(0, 10);
function csvDownload(name: string, header: string[], rows: any[][]) {
  const esc = (v: any) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const csv = [header.join(','), ...rows.map((r) => r.map(esc).join(','))].join('\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  const a = document.createElement('a'); a.href = url; a.download = name; a.click(); URL.revokeObjectURL(url);
}
function TodaysCollections({ canEdit }: { canEdit: boolean }) {
  const [date, setDate] = useState(todayIso());
  const [rows, setRows] = useState<any[]>([]);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [nav, setNav] = useState(false);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  // Swallowed before: an empty run list reads as "nothing to collect today",
  // which is the one thing a field crew must not be told by mistake.
  const load = () => api.wasteCollections(date).then((r) => { setErr(null); setRows(r.rows || []); setSel(new Set()); }).catch((e: any) => { setErr(String(e.message || e)); setRows([]); });
  useEffect(() => { load(); }, [date]);
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const pending = rows.filter((r) => r.status !== 'collected');
  const allSel = pending.length > 0 && pending.every((r) => sel.has(r.id));
  async function completeSelected() {
    if (!sel.size) return; setBusy(true); setErr(null);
    try { await api.wasteBulkComplete([...sel]); load(); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  }
  function exportCsv() {
    csvDownload(`waste-collections-${date}.csv`, ['Reference', 'Collection Address', 'Location', 'Additional Details', 'Description', 'Oversized', 'Status', 'Finalised'],
      rows.map((r) => [r.referenceNumber, r.address, r.location || '', r.additionalDetails || '', r.description || '', r.oversized ? 'Yes' : 'No', r.status, r.finalised ? 'Yes' : 'No']));
  }
  return (
    <div>
      <div className="lg-flex lg-gap-3 lg-items-center lg-wrap lg-mb-4">
        <label className="lg-fs-md lg-text-muted">Collection day</label>
        <DateInput type="date" className="lg-input lg-waste-workspace__dateinput-i8" wrapClassName="lg-date-input--fill lg-waste-workspace__dateinput-wrap-i8" value={date} onChange={(e) => setDate(e.target.value)} />
        <button className="lg-btn" onClick={() => setNav(true)} disabled={pending.length === 0}>Navigation Plan</button>
        {canEdit && <button className="lg-btn--ghost" onClick={completeSelected} disabled={busy || sel.size === 0}>Complete selected ({sel.size})</button>}
        <div className="lg-flex-1"/>
        {/* LEFT DEAD DELIBERATELY, and it is not a required field: there is
            nothing to type and nowhere to put a cursor. What it is waiting for is
            ROWS, and the register below already says in words that it has none
            ("No matching items." / the grid's own empty state), which is the same
            shape as a visible sentence above a dead button. An export of an empty
            register would hand the officer a file with a header row in it. */}
        <button className="lg-btn--ghost" onClick={exportCsv} title="The register below has no rows for this collection day, so there is nothing to export." disabled={!rows.length}>Excel (CSV)</button>
      </div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-waste-workspace__todays-collections-box">
        <table className="lg-w-full lg-collapse">
          <thead><tr>
            <th className="lg-th--last lg-waste-workspace__todays-collections-th lg-waste-workspace__todays-collections-head-cell"><input type="checkbox" aria-label="Select every row" checked={allSel} onChange={(e) => setSel(e.target.checked ? new Set(pending.map((r) => r.id)) : new Set())} /></th>
            {['Reference No.', 'Collection Address', 'Location', 'Additional Details', 'Description', 'Oversized', 'Status', 'Finalised'].map((h) => <th key={h} className="lg-th--last lg-waste-workspace__todays-collections-th">{h}</th>)}
          </tr></thead>
          <tbody>
            {rows.length === 0 ? <tr><td colSpan={9} className="lg-text-center lg-text-muted lg-p-8 lg-waste-workspace__todays-collections-cell">No collections scheduled for this day.</td></tr>
              : rows.map((r) => (
                <tr key={r.id} className={`${(r.status === 'collected') ? 'lg-waste-workspace__tr-i26--v1a' : 'lg-waste-workspace__tr-i26--v1b'}`}>
                  <td className="lg-waste-workspace__todays-collections-td">{r.status !== 'collected' && <input type="checkbox" aria-label="Select this collection" checked={sel.has(r.id)} onChange={() => toggle(r.id)} />}</td>
                  <td className="lg-fw-700 lg-text-brand lg-waste-workspace__todays-collections-td">{r.referenceNumber}</td>
                  <td className="lg-waste-workspace__todays-collections-td">{r.address}</td>
                  <td className="lg-waste-workspace__todays-collections-td">{r.location || '—'}</td>
                  <td className="lg-waste-workspace__todays-collections-td">{r.additionalDetails || '—'}</td>
                  <td className="lg-waste-workspace__todays-collections-td">{r.description || '—'}</td>
                  <td className="lg-waste-workspace__todays-collections-td">{r.oversized ? <span className="lg-fw-700 lg-waste-workspace__todays-collections-text">Yes</span> : 'No'}</td>
                  <td className="lg-waste-workspace__todays-collections-td"><Badge status={r.status} /></td>
                  <td className="lg-waste-workspace__todays-collections-td">{r.finalised ? '✓' : ''}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
      {nav && <NavPlanMap date={date} onClose={() => setNav(false)} />}
    </div>
  );
}

function NavPlanMap({ date, onClose }: { date: string; onClose: () => void }) {
  const [plan, setPlan] = useState<any>(null);
  const [ready, setReady] = useState(!!(window as any).L);
  const [mapFailed, setMapFailed] = useState(false);
  const mapEl = useRef<HTMLDivElement | null>(null);
  // Swallowed before: a failed load left the run plan blank, on a screen a
  // driver is standing over, with nothing saying the stops had not been read.
  const [planErr, setPlanErr] = useState<string | null>(null);
  /** A blocked pop-up on the run sheet, said on the screen rather than alerted. */
  const [printErr, setPrintErr] = useState<string | null>(null);
  /** What the copy did, announced; cleared when the plan changes. */
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => { setCopied(null); setPrintErr(null); }, [date]);
  useEffect(() => { api.wasteNavigationPlan(date).then((r) => { setPlanErr(null); setPlan(r); }).catch((e: any) => { setPlanErr(String(e.message || e)); setPlan(null); }); }, [date]);
  /* This injected its own <script> with an `onload` and NO `onerror`, so a
   * council whose proxy blocks unpkg.com got a blank rectangle where the run
   * plan should be — for ever, with nothing said, on a screen a driver is
   * standing over. It shares MapView's loader now, which fails out loud; the
   * numbered stop list and the "Open in Google Maps" link below are unaffected,
   * and they are the half of this screen that gets used in a truck. */
  useEffect(() => {
    let cancelled = false;
    ensureLeaflet()
      .then(() => { if (!cancelled) setReady(true); })
      .catch(() => { if (!cancelled) setMapFailed(true); });
    return () => { cancelled = true; };
  }, []);
  useEffect(() => {
    const L = (window as any).L; if (!ready || !L || !mapEl.current || !plan) return;
    mapEl.current.innerHTML = '';
    const map = L.map(mapEl.current);
    watchTiles(L.tileLayer(osmTileUrl(), { maxZoom: 19, attribution: osmAttribution() }).addTo(map), () => setMapFailed(true));
    const depot = [Number(plan.depot.lat), Number(plan.depot.lng)];
    const pts: any[] = [depot];
    L.marker(depot).addTo(map).bindPopup(`<b>${plan.depot.name}</b> (start / end)`);
    const line = [depot];
    plan.stops.forEach((s: any) => {
      const p = [Number(s.lat), Number(s.lng)]; pts.push(p); line.push(p);
      const icon = L.divIcon({ className: '', html: `<div class="lg-waste-workspace__stop-pin">${s.seq}</div>`, iconSize: [24, 24], iconAnchor: [12, 12] });
      L.marker(p, { icon }).addTo(map).bindPopup(`<b>${s.seq}. ${s.referenceNumber}</b><br>${s.address}${s.oversized ? '<br><b class="lg-waste-workspace__pin-oversized">Oversized</b>' : ''}`);
    });
    line.push(depot);
    L.polyline(line, { color: brandHex(), weight: 3, opacity: .7, dashArray: '6 6' }).addTo(map);
    map.fitBounds(L.latLngBounds(pts).pad(0.15));
  }, [ready, plan]);
  /* THE ADDRESSES, NOT THE PINS (build 26, staff testing 16 November: Google
     Maps showed different streets from the run). Each stop was handed to Google
     as its latitude and longitude, so wherever a property's pin was out (as it is
     on any property mapped from a rough centroid) Google went to the pin, not to
     the house. The crew drives to the address, so the address is what is sent;
     the pin is used only for a stop that has no address. */
  const gmapsUrl = plan && plan.stops.length
    ? `https://www.google.com/maps/dir/${[`${plan.depot.lat},${plan.depot.lng}`, ...plan.stops.map((s: any) => (s.address ? encodeURIComponent(String(s.address)) : `${s.lat},${s.lng}`)), `${plan.depot.lat},${plan.depot.lng}`].join('/')}`
    : null;

  /* ---- THE RUN, AS SOMETHING THE DRIVER CAN TAKE WITH THEM -----------------
   *
   * "Open in Google Maps" was the ONLY way off this screen with the run, and it
   * is a one-way door: a new tab on somebody else's website, with no history
   * behind it, so the browser's Back button is dead and nothing on the page
   * says LGERP is still sitting in the tab underneath. It also cannot work at
   * all on a council machine with no internet — the same machine that has
   * already failed to draw the map above it.
   *
   * A printed run sheet is what a driver in a truck actually wants, it works
   * with no internet, and it leaves the product open behind it. It is offered
   * FIRST for that reason.
   */
  const printRun = () => {
    if (!plan) return;
    const esc = (v: any) => String(v ?? '').replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[ch] as string));
    const rows = plan.stops.map((s: any) =>
      `<tr><td class="c b">${s.seq}</td><td>${esc(s.referenceNumber)}</td>`
      + `<td>${esc(s.address)}${s.oversized ? ' <b>· Oversized</b>' : ''}</td>`
      + `<td class="r">${esc(s.legKm)} km</td><td class="w90"></td></tr>`).join('');
    const blocked = openPrintSheet(`Run sheet ${date}`, `<h1>Collection run — ${esc(date)}</h1>`
      + `<div class="hdr"><div><b>${plan.count}</b> stop${plan.count === 1 ? '' : 's'} from <b>${esc(plan.depot.name)}</b></div>`
      + `<div>approx <b>${esc(plan.totalKm)} km</b> round trip</div></div>`
      + `<table><thead><tr><th class="w40">#</th><th>Reference</th><th>Address</th>`
      + `<th class="r w80">Leg</th><th>Collected</th></tr></thead><tbody>${rows}</tbody></table>`
      + `<p class="note">Nearest-neighbour order from the depot. The last column is for the crew to tick off; `
      + `completing a collection in iConciergeCRM is what updates the resident's booking.</p>`);
    setPrintErr(blocked);
  };

  /* Copying is the other half of the same problem, for a crew who want the
     addresses in a phone's own maps app rather than on paper. It never leaves
     the page, so there is nothing to come back from. */
  const copyRun = async () => {
    if (!plan) return;
    const text = [`Collection run ${date} — ${plan.count} stop(s) from ${plan.depot.name}, approx ${plan.totalKm} km`,
      ...plan.stops.map((s: any) => `${s.seq}. ${s.referenceNumber}  ${s.address}${s.oversized ? '  (Oversized)' : ''}`)].join('\n');
    try { await navigator.clipboard.writeText(text); setCopied('The run is on your clipboard, ready to paste.'); }
    catch { setCopied('This browser would not let the page copy. Select the list above and copy it by hand.'); }
  };

  return (
    <Drawer title={`Navigation Plan — ${date}`} onClose={onClose} width={860} initialFull
      footer={<>
        <button className="lg-btn--ghost" onClick={onClose}>Close</button>
        {plan && plan.stops.length > 0 && <button className="lg-btn--ghost" onClick={copyRun}>Copy the run</button>}
        {plan && plan.stops.length > 0 && <button className="lg-btn" onClick={printRun}>Print run sheet</button>}
        {/* LEAVES THE PRODUCT, AND NOW SAYS SO BEFORE IT IS PRESSED. The ↗ on
            its own was not enough: it opened a new tab on Google Maps with no
            history behind it, so Back was dead and nothing said LGERP was still
            open underneath. The words carry it now, and the sentence under the
            run says what happens and how to get back. */}
        {gmapsUrl && <a href={gmapsUrl} target="_blank" rel="noreferrer" className="lg-btn--ghost lg-waste-workspace__nav-plan-map-link"
          title="Opens Google Maps in a separate browser tab. iConciergeCRM stays open in this one.">Open in Google Maps (new tab) ↗</a>}
      </>}>
      {planErr && <div className="lg-err" role="alert">The run plan could not be loaded. {planErr}</div>}
      {printErr && <div className="lg-err" role="alert">{printErr}</div>}
      <div role="status" aria-live="polite">
        {copied && <div className="lg-mb-3 lg-fs-md lg-waste-workspace__nav-plan-map-box">{copied}</div>}
      </div>
      {!plan ? <div className="lg-text-muted">{planErr ? 'Not loaded.' : 'Optimising route…'}</div> : plan.stops.length === 0 ? <div className="lg-text-muted">No collections to route for this day.</div> : (
        <div>
          <div className="lg-fs-base lg-mb-3 lg-waste-workspace__bookings-box">
            Optimised run of <b>{plan.count}</b> stop{plan.count === 1 ? '' : 's'} from <b>{plan.depot.name}</b> — approx <b>{plan.totalKm} km</b> round trip (nearest-neighbour).
          </div>
          <div className="lg-mb-3 lg-waste-workspace__nav-plan-map-box-2">
            <div ref={mapEl} className="lg-waste-workspace__nav-plan-map-box-3"/>
            {mapFailed && (
              <div className="lg-flex lg-items-center lg-justify-center lg-p-4 lg-text-center lg-fs-sm lg-text-muted lg-waste-workspace__nav-plan-map-box-4 lg-waste-workspace__div-i27">{LEAFLET_UNREACHABLE} The numbered run below is the whole plan and is unaffected.</div>
            )}
          </div>
          <div className="lg-flex lg-col lg-gap-2">
            {plan.stops.map((s: any) => (
              <div key={s.id} className="lg-flex lg-gap-3 lg-items-center lg-fs-md lg-waste-workspace__nav-plan-map-box-5">
                <span className="lg-text-white lg-flex lg-items-center lg-justify-center lg-fs-sm lg-fw-700 lg-shrink-0 lg-waste-workspace__nav-plan-map-text">{s.seq}</span>
                <span className="lg-fw-700 lg-text-brand lg-waste-workspace__nav-plan-map-text-2">{s.referenceNumber}</span>
                <span className="lg-flex-1">{s.address}{s.oversized ? <span className="lg-fw-700 lg-waste-workspace__todays-collections-text"> · Oversized</span> : ''}</span>
                <span className="lg-text-muted">{s.legKm} km</span>
              </div>
            ))}
          </div>
          {/* ---- WHAT EACH WAY OFF THIS SCREEN ACTUALLY DOES ----------------
              Said under the run, where somebody deciding how to take it with
              them is already looking, rather than left to be discovered by
              pressing the button. "Open in Google Maps" opens a tab on another
              website with no history behind it: the browser's Back button does
              nothing there, which is what made it feel like a one-way door out
              of the product. Nothing is wrong — LGERP is still in the tab it
              was in — and that is the sentence that was missing.

              The addresses leaving the council is worth stating too. It is one
              line, it is true, and a records officer reading this screen is
              exactly the person who would want to have been told. */}
          <div className="lg-fs-md lg-text-muted lg-mt-4 lg-pt-3 lg-waste-workspace__nav-plan-map-box-6">
            <b>Print run sheet</b> gives the crew the numbered run on paper, with a column to tick off, and needs no internet.
            {' '}<b>Copy the run</b> puts it on the clipboard for a phone.
            {' '}<b>Open in Google Maps</b> leaves iConciergeCRM: it opens Google Maps in a <b>separate browser tab</b>, so come back by closing
            that tab or clicking this one — the browser's Back button will not work there, because the new tab has nothing behind it.
            {' '}It needs internet access{mapFailed ? ', and this machine could not reach the map provider a moment ago, so it may not load either' : ''},
            {' '}and it sends each stop's coordinates to Google.
          </div>
        </div>
      )}
    </Drawer>
  );
}

// ---- Future Collections (field crew's forward run list) ---------------------
const dayName = (iso: string) => new Date(iso + 'T00:00:00').toLocaleDateString(undefined, { weekday: 'long' });
function FutureCollections({ canEdit, onOpenCustomer }: { canEdit: boolean; onOpenCustomer: ((id: string) => void) | null }) {
  const [rows, setRows] = useState<any[]>([]);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [navDate, setNavDate] = useState<string | null>(null);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const [view, setView] = useState<string | null>(null);
  // Swallowed before, same as today's run list: an empty forward list reads as
  // "nothing booked" rather than "the list did not load".
  const load = () => api.wasteUpcomingCollections().then((r) => { setErr(null); setRows(r.rows || []); setSel(new Set()); }).catch((e: any) => { setErr(String(e.message || e)); setRows([]); });
  useEffect(() => { load(); }, []);
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  async function completeSelected() {
    if (!sel.size) return; setBusy(true); setErr(null);
    try { await api.wasteBulkComplete([...sel]); load(); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  }
  function exportCsv() {
    csvDownload('waste-future-collections.csv', ['Collection date', 'Reference', 'Collection Address', 'Location', 'Additional Details', 'Description', 'Oversized', 'Status'],
      rows.map((r) => [r.collectionDate ? fmtDate(r.collectionDate) : 'Awaiting date', r.referenceNumber, r.address, r.location || '', r.additionalDetails || '', r.description || '', r.oversized ? 'Yes' : 'No', r.status]));
  }
  // Group by collection date (undated last).
  const groups: { key: string; label: string; date: string | null; items: any[] }[] = [];
  const byKey = new Map<string, any>();
  for (const r of rows) {
    const key = r.collectionDate ? String(r.collectionDate).slice(0, 10) : 'none';
    if (!byKey.has(key)) { const g = { key, label: key === 'none' ? 'Awaiting a collection date' : `${dayName(key)} ${fmtDate(key)}`, date: key === 'none' ? null : key, items: [] as any[] }; byKey.set(key, g); groups.push(g); }
    byKey.get(key).items.push(r);
  }
  return (
    <div>
      <div className="lg-flex lg-gap-3 lg-items-center lg-wrap lg-mb-4">
        <div className="lg-fs-base lg-text-muted"><b>{rows.length}</b> pending collection{rows.length === 1 ? '' : 's'} scheduled ahead</div>
        {canEdit && <button className="lg-btn--ghost" onClick={completeSelected} disabled={busy || sel.size === 0}>Complete selected ({sel.size})</button>}
        <div className="lg-flex-1"/>
        {/* LEFT DEAD DELIBERATELY, and it is not a required field: there is
            nothing to type and nowhere to put a cursor. What it is waiting for is
            ROWS, and the register below already says in words that it has none
            ("No matching items." / the grid's own empty state), which is the same
            shape as a visible sentence above a dead button. An export of an empty
            register would hand the officer a file with a header row in it. */}
        <button className="lg-btn--ghost" onClick={exportCsv} title="There are no pending collections listed, so there is nothing to export." disabled={!rows.length}>Excel (CSV)</button>
      </div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {rows.length === 0 ? <div className="lg-p-8 lg-text-center lg-text-muted lg-waste-workspace__future-collections-box">No pending collections.</div>
        : <div className="lg-flex lg-col lg-gap-4">
          {groups.map((g) => {
            const gPending = g.items.filter((r) => r.status !== 'collected');
            const allSel = gPending.length > 0 && gPending.every((r) => sel.has(r.id));
            return (
              <div key={g.key} className="lg-waste-workspace__future-collections-box-2">
                <div className="lg-flex lg-items-center lg-gap-3 lg-waste-workspace__future-collections-box-3">
                  <div className="lg-fw-700 lg-text-brand lg-fs-base">{g.label}</div>
                  <div className="lg-fs-md lg-text-muted">{g.items.length} stop{g.items.length === 1 ? '' : 's'}</div>
                  <div className="lg-flex-1"/>
                  {g.date && <button className="lg-btn lg-fs-md lg-waste-workspace__waste-activity-btn-2" onClick={() => setNavDate(g.date)}>Navigation Plan</button>}
                </div>
                <table className="lg-w-full lg-collapse">
                  <thead><tr>
                    <th className="lg-th--last lg-waste-workspace__todays-collections-th lg-waste-workspace__todays-collections-head-cell">{canEdit && <input type="checkbox" aria-label="Select every row" checked={allSel} onChange={(e) => setSel((s) => { const n = new Set(s); gPending.forEach((r) => e.target.checked ? n.add(r.id) : n.delete(r.id)); return n; })} />}</th>
                    {['Reference No.', 'Collection Address', 'Location', 'Additional Details', 'Description', 'Oversized', 'Status'].map((h) => <th key={h} className="lg-th--last lg-waste-workspace__todays-collections-th">{h}</th>)}
                  </tr></thead>
                  <tbody>
                    {/* ---- Opening a collection from the keyboard --------------
                        The row was a `<tr onClick>`: not focusable, no key
                        handling, so the booking behind a stop could only be
                        opened with a mouse (WCAG 2.1.1, Level A). role="button"
                        on the row itself would be wrong, a row with a button
                        role stops being a row and its cells lose the parent
                        their implicit roles need. The reference number is a real
                        button carrying the same action, and the row keeps its
                        onClick for the mouse. */}
                    {g.items.map((r) => (
                      <tr key={r.id} onClick={() => setView(r.id)} className="lg-pointer">
                        <td className="lg-waste-workspace__future-collections-td" onClick={(e) => e.stopPropagation()}>{canEdit && <input type="checkbox" aria-label="Select this collection" checked={sel.has(r.id)} onChange={() => toggle(r.id)} />}</td>
                        <td className="lg-fw-700 lg-text-brand lg-waste-workspace__future-collections-td"><button type="button" onClick={(e) => { e.stopPropagation(); setView(r.id); }} className="lg-p-0 lg-fw-700 lg-pointer lg-text-left lg-waste-workspace__future-collections-btn">{r.referenceNumber}</button></td>
                        <td className="lg-waste-workspace__future-collections-td">{r.address}</td>
                        <td className="lg-waste-workspace__future-collections-td">{r.location || '—'}</td>
                        <td className="lg-waste-workspace__future-collections-td">{r.additionalDetails || '—'}</td>
                        <td className="lg-waste-workspace__future-collections-td">{r.description || '—'}</td>
                        <td className="lg-waste-workspace__future-collections-td">{r.oversized ? <span className="lg-fw-700 lg-waste-workspace__todays-collections-text">Yes</span> : 'No'}</td>
                        <td className="lg-waste-workspace__future-collections-td"><Badge status={r.status} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          })}
        </div>}
      {navDate && <NavPlanMap date={navDate} onClose={() => setNavDate(null)} />}
      {view && <BookingView id={view} canEdit={canEdit} onClose={() => setView(null)} onChanged={load} onOpenCustomer={onOpenCustomer} />}
    </div>
  );
}

// ---- Booking Calendar (derived from annual parameters) ----------------------
function BookingCalendar() {
  const [data, setData] = useState<any>(null);
  const [to, setTo] = useState(() => new Date(Date.now() + 120 * 86400000).toISOString().slice(0, 10));
  const from = todayIso();
  // Swallowed before: a failed load left an empty calendar with no rows, which
  // reads as a year with no collection days configured.
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.wasteCalendar(from, to).then((r) => { setErr(null); setData(r); }).catch((e: any) => { setErr(String(e.message || e)); setData(null); }); }, [to]);
  function exportCsv() {
    if (!data) return;
    csvDownload('waste-booking-calendar.csv', ['Date', 'Day', 'Current Bookings', 'Available Bookings'], data.days.map((d: any) => [d.date, d.day, d.current, d.available]));
  }
  return (
    <div>
      <div className="lg-flex lg-gap-3 lg-items-center lg-wrap lg-mb-4">
        <div className="lg-fs-md lg-text-muted">Collection days from <b>{fmtDate(from)}</b> to</div>
        <DateInput type="date" aria-label="Show collections up to" className="lg-input lg-waste-workspace__dateinput-i8" wrapClassName="lg-date-input--fill lg-waste-workspace__dateinput-wrap-i11" value={to} onChange={(e) => setTo(e.target.value)} />
        <div className="lg-flex-1"/>
        {/* LEFT DEAD DELIBERATELY, and it is not a required field: there is
            nothing to type and nowhere to put a cursor. What it is waiting for is
            THE FIGURES, and the panel below says so while they are still loading or could not be read, which is the same
            shape as a visible sentence above a dead button. An export of an empty
            register would hand the officer a file with a header row in it. */}
        <button className="lg-btn--ghost" onClick={exportCsv} title="The figures are still loading, or they could not be read." disabled={!data}>Excel (CSV)</button>
      </div>
      <div className="lg-fs-md lg-text-muted lg-mb-3">Which days run, and how many collections each allows, are set in <b>Annual Parameters</b>.</div>
      <div className="lg-waste-workspace__future-collections-box-2">
        <table className="lg-w-full lg-collapse">
          <thead><tr>{['Date', 'Day', 'Current Bookings', 'Available Bookings'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>
            {!data ? <tr><td colSpan={4} className={`lg-waste-workspace__booking-calendar-td ${(err) ? 'lg-waste-workspace__td-i28--v1a' : 'lg-waste-workspace__td-i28--v1b'}`} role={err ? 'alert' : undefined}>{err ? `The booking calendar could not be loaded. ${err}` : 'Loading…'}</td></tr>
              : data.days.length === 0 ? <tr><td colSpan={4} className="lg-text-muted lg-text-center lg-p-8 lg-waste-workspace__booking-calendar-cell">No collection days configured in this period. Set up a calendar year in Annual Parameters.</td></tr>
                : data.days.map((d: any) => (
                  <tr key={d.date}>
                    <td className="lg-waste-workspace__booking-calendar-td">{fmtDate(d.date)}</td><td className="lg-waste-workspace__booking-calendar-td">{d.day}</td>
                    <td className="lg-waste-workspace__booking-calendar-td">{d.current}</td>
                    <td className={`lg-fw-700 lg-waste-workspace__booking-calendar-td ${(d.available > 0) ? 'lg-waste-workspace__td-i29--v1a' : 'lg-waste-workspace__td-i29--v1b'}`}>{d.available}</td>
                  </tr>
                ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ---- Annual Parameters (per-year, per-weekday capacity) ---------------------
const WD = [['mon', 'Monday'], ['tue', 'Tuesday'], ['wed', 'Wednesday'], ['thu', 'Thursday'], ['fri', 'Friday'], ['sat', 'Saturday'], ['sun', 'Sunday']];
function AnnualParameters({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [edit, setEdit] = useState<any | null>(null);
  const [settings, setSettings] = useState<any>(null); const [savedS, setSavedS] = useState(false);
  /* Everything here was silent: both loads swallowed, and both writes with no
     catch at all. `saveSettings` set "Saved" from a line that only runs when the
     call resolves, but a REFUSED save threw into an unhandled rejection and the
     officer saw nothing whatever; `addYear` did the same and simply reloaded the
     unchanged list. */
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.wasteYearConfigs().then((r) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e.message || e)); setRows([]); });
  useEffect(() => { load(); api.wasteSettings().then(setSettings).catch((e: any) => setErr(String(e.message || e))); }, []);
  async function saveSettings() {
    setErr(null);
    try { const r = await api.saveWasteSettings({ changeCutoffHours: Number(settings.changeCutoffHours) || 0 }); setSettings(r); setSavedS(true); }
    catch (e: any) { setSavedS(false); setErr(String(e.message || e)); }
  }
  async function addYear() {
    const next = rows && rows.length ? Math.max(...rows.map((r) => r.year)) + 1 : new Date().getFullYear();
    setErr(null);
    try { await api.addWasteYear(next); }
    catch (e: any) { setErr(String(e.message || e)); }
    finally { load(); }
  }
  return (
    <div>
      <div className="lg-flex lg-items-center lg-justify-between lg-mb-4">
        <div className="lg-fs-base lg-text-muted">For each calendar year: how many bookings each property may make, which weekdays are collection days, and the most bookings each day takes.</div>
        {canEdit && <button className="lg-btn" onClick={addYear}>+ Add calendar year</button>}
      </div>
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      {settings && (
        <div className="lg-mb-4 lg-flex lg-items-center lg-gap-3 lg-wrap lg-waste-workspace__guide-box">
          <span className="lg-fs-base lg-fw-600 lg-waste-workspace__bookings-box">Change / cancellation cut-off</span>
          <span className="lg-fs-md lg-text-muted">Close changes</span>
          <input type="number" min={0} aria-label="Close changes this many hours before the collection day" className="lg-input lg-m-0 lg-waste-workspace__nav-plan-map-text-2" value={settings.changeCutoffHours ?? 0} disabled={!canEdit} onChange={(e) => { setSettings((s: any) => ({ ...s, changeCutoffHours: e.target.value })); setSavedS(false); }} />
          <span className="lg-fs-md lg-text-muted">hours before the collection day <span className="lg-text-muted">(0 = the night before)</span></span>
          {canEdit && <button className="lg-btn lg-waste-workspace__waste-activity-btn" onClick={saveSettings}>Save</button>}
          {savedS && <span className="lg-text-success lg-fs-md lg-fw-600">✓ Saved</span>}
        </div>
      )}
      <div className="lg-waste-workspace__todays-collections-box">
        <table className="lg-w-full lg-collapse lg-waste-workspace__table-i30">
          <thead><tr><th className="lg-text-left lg-waste-workspace__annual-parameters-head-cell">Year</th><th className="lg-waste-workspace__annual-parameters-th">Per property</th>{WD.map(([, name]) => <th key={name} className="lg-waste-workspace__annual-parameters-th" colSpan={2}>{name}</th>)}<th className="lg-waste-workspace__annual-parameters-th"></th></tr>
            <tr><th className="lg-waste-workspace__annual-parameters-th"></th><th className="lg-fs-xs lg-waste-workspace__annual-parameters-th">Bookings</th>{WD.map(([c]) => <><th key={c + 'a'} className="lg-fs-xs lg-waste-workspace__annual-parameters-th">Runs</th><th key={c + 'b'} className="lg-fs-xs lg-waste-workspace__annual-parameters-th">Max</th></>)}<th className="lg-waste-workspace__annual-parameters-th"></th></tr>
          </thead>
          <tbody>
            {!rows ? <tr><td colSpan={17} className="lg-text-muted lg-waste-workspace__annual-parameters-td">Loading…</td></tr>
              : rows.length === 0 ? <tr><td colSpan={17} className="lg-text-muted lg-p-6 lg-waste-workspace__annual-parameters-cell">No calendar years yet — add one.</td></tr>
                : rows.map((r) => (
                  <tr key={r.year}>
                    <td className="lg-text-left lg-fw-700 lg-waste-workspace__annual-parameters-cell-2">{r.year}</td>
                    <td className="lg-waste-workspace__annual-parameters-td">{r.propertyEntitlement == null ? 'No limit' : r.propertyEntitlement}<div className="lg-fs-xs lg-text-muted">{r.cleanupsPerYear ?? 4} clean-ups</div>{r.oversizedRule ? <div className="lg-fs-xs lg-text-muted">{r.oversizedMinQty}+ {String(r.oversizedItem).toLowerCase()} = {r.oversizedCountsAs}</div> : null}</td>
                    {WD.map(([c]) => <>
                      <td key={c + 'on'} className={`lg-fw-600 lg-waste-workspace__annual-parameters-td ${(r[`${c}On`]) ? 'lg-waste-workspace__td-i31--v1a' : 'lg-waste-workspace__td-i31--v1b'}`}>{r[`${c}On`] ? 'Yes' : 'No'}</td>
                      <td key={c + 'max'} className="lg-waste-workspace__annual-parameters-td">{r[`${c}On`] ? r[`${c}Max`] : 0}</td>
                    </>)}
                    <td className="lg-waste-workspace__annual-parameters-td">{canEdit && <button className="lg-btn--ghost lg-fs-sm lg-waste-workspace__booking-form-btn-2" onClick={() => setEdit(r)}>Edit</button>}</td>
                  </tr>
                ))}
          </tbody>
        </table>
      </div>
      {edit && <YearConfigForm cfg={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </div>
  );
}
function YearConfigForm({ cfg, onClose, onSaved }: { cfg: any; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<any>({ ...cfg });
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  async function save() { setBusy(true); setErr(null); try { await api.saveWasteYearConfig(f); onSaved(); } catch (e: any) { setErr(e.message); } finally { setBusy(false); } }
  return (
    <Drawer title={`Collection parameters — ${cfg.year}`} onClose={onClose} width={520}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {/* THE PROPERTY'S ALLOWANCE AND THE OVERSIZED RULE (9 November). */}
      <div className="lg-fw-700 lg-text-brand lg-waste-workspace__year-config-form-box">Bookings per property</div>
      <div className="lg-flex lg-gap-3 lg-items-center lg-wrap lg-mb-2">
        <label htmlFor="wy-ent" className="lg-fs-base">Each property may make</label>
        <input id="wy-ent" type="number" min={0} className="lg-input lg-m-0 lg-waste-workspace__nav-plan-map-text-2" value={f.propertyEntitlement ?? ''} placeholder="No limit"
          onChange={(e) => set('propertyEntitlement', e.target.value === '' ? null : Number(e.target.value))} />
        <span className="lg-fs-base">bookings in {cfg.year}</span>
      </div>
      <div className="lg-fs-sm lg-text-muted lg-mb-3">All booking types together. Leave it blank for no limit. A booking that would go over is refused, by staff and in the resident app.</div>
      <label className="lg-flex lg-gap-2 lg-items-center lg-fs-base lg-mb-2">
        <input type="checkbox" checked={!!f.oversizedRule} onChange={(e) => set('oversizedRule', e.target.checked)} /> Count an oversized booking as more than one
      </label>
      {f.oversizedRule && (
        <div className="lg-flex lg-gap-2 lg-items-center lg-wrap lg-mb-3 lg-fs-base">
          <input aria-label="Number of items" type="number" min={1} className="lg-input lg-m-0 lg-waste-workspace__booking-form-input" value={f.oversizedMinQty ?? 2} onChange={(e) => set('oversizedMinQty', Number(e.target.value))} />
          <span>or more of</span>
          <input aria-label="Item that makes a booking oversized" className="lg-input lg-m-0 lg-waste-workspace__year-config-form-input" value={f.oversizedItem ?? 'Mattress'} onChange={(e) => set('oversizedItem', e.target.value)} />
          <span>counts as</span>
          <input aria-label="Counts as this many bookings" type="number" min={1} className="lg-input lg-m-0 lg-waste-workspace__booking-form-input" value={f.oversizedCountsAs ?? 2} onChange={(e) => set('oversizedCountsAs', Number(e.target.value))} />
          <span>bookings</span>
        </div>
      )}
      {/* Build 36: the number of scheduled kerbside clean-ups each property has in the year. */}
      <div className="lg-fw-700 lg-text-brand lg-waste-workspace__year-config-form-box-2">Scheduled kerbside clean-ups</div>
      <div className="lg-flex lg-gap-3 lg-items-center lg-wrap lg-mb-2">
        <label htmlFor="wy-clean" className="lg-fs-base">Each property has up to</label>
        <input id="wy-clean" type="number" min={1} max={12} className="lg-input lg-m-0 lg-waste-workspace__nav-plan-map-text-2" value={f.cleanupsPerYear ?? 4}
          onChange={(e) => set('cleanupsPerYear', e.target.value === '' ? null : Number(e.target.value))} />
        <span className="lg-fs-base">scheduled clean-up dates in {cfg.year}</span>
      </div>
      <div className="lg-fs-sm lg-text-muted lg-mb-3">The dates are set for each property on the property's Waste and Parking section, or for many properties at once with Bulk update on the property list.</div>
      <div className="lg-fw-700 lg-text-brand lg-waste-workspace__year-config-form-box-2">Collection days and the most bookings each day</div>
      <div className="lg-fs-sm lg-text-muted lg-mb-1">A day that is full is not offered on the booking calendar, by staff or in the resident app.</div>
      {WD.map(([c, name]) => (
        <div key={c} className="lg-flex lg-gap-3 lg-items-center lg-waste-workspace__waste-activity-box-3">
          <label className="lg-flex lg-gap-2 lg-items-center lg-fs-base lg-waste-workspace__year-config-form-label">
            <input type="checkbox" checked={!!f[`${c}On`]} onChange={(e) => set(`${c}On`, e.target.checked)} /> {name}
          </label>
          <span className="lg-fs-md lg-text-muted">Most bookings that day</span>
          <input type="number" min={0} className="lg-input lg-m-0 lg-waste-workspace__type-form-select" value={f[`${c}Max`] ?? 0} disabled={!f[`${c}On`]} onChange={(e) => set(`${c}Max`, Number(e.target.value))} />
        </div>
      ))}
    </Drawer>
  );
}

// Home landing reuses this module dashboard as a tab.
export { Dashboard as WasteDashboard };

/* =============================================================================
 * THE FIRST DAY THAT CAN STILL BE BOOKED (11 November, Changes for Claude v1:
 * "In the Waste Bookings Dashboard, please add the first available booking date
 * with the number of available bookings for the date ... Also show a calendar
 * or dropdown list with the consecutive available dates and their
 * corresponding remaining bookings").
 *
 * Read from the same day verdicts the booking calendar and the resident app
 * use (GET /api/waste/bookable-days), so this cannot offer a day a booking
 * would be refused on. A day is listed when collections run on it and it has
 * room left. The window is the next 120 days.
 * ===========================================================================*/
const WEEKDAY_FULL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export function niceIsoDay(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  const wd = WEEKDAY_FULL[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${wd} ${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`;
}
function NextAvailable() {
  const [days, setDays] = useState<Array<{ date: string; available: number }> | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    const today = new Date();
    const iso = (t: Date) => `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
    const to = new Date(today.getTime() + 120 * 86400000);
    api.wasteBookableDays(iso(today), iso(to))
      .then((r) => setDays(r.days.filter((x) => x.bookable && (x.available ?? 0) > 0).map((x) => ({ date: x.date, available: Number(x.available) }))))
      .catch(() => { setErr(true); setDays([]); });
  }, []);
  if (days === null) return <div className="lg-waste-next lg-text-muted lg-fs-md">Checking the next available day…</div>;
  if (err) return <div className="lg-waste-next lg-text-muted lg-fs-md">The next available day could not be read.</div>;
  if (!days.length) return <div className="lg-waste-next lg-fs-md"><span className="lg-fw-700">No collection days available</span> <span className="lg-text-muted">in the next 120 days. Check Annual Parameters.</span></div>;
  const first = days[0];
  return (
    <div className="lg-waste-next lg-flex lg-items-center lg-gap-3 lg-wrap" aria-live="polite">
      <div className="lg-fs-md">
        <span className="lg-text-muted">First available: </span>
        <span className="lg-fw-700">{niceIsoDay(first.date)}</span>
        <span> - {first.available} booking{first.available === 1 ? '' : 's'} remaining</span>
      </div>
      <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md">
        <span className="lg-text-muted">Next available days</span>
        <select className="lg-input lg-m-0 lg-waste-next__select" aria-label="Next available collection days and the bookings remaining on each" defaultValue="">
          <option value="" disabled>{days.length} day{days.length === 1 ? '' : 's'} with room</option>
          {days.map((x) => <option key={x.date} value={x.date}>{niceIsoDay(x.date)} - {x.available} remaining</option>)}
        </select>
      </label>
    </div>
  );
}

