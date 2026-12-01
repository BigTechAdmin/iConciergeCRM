import { useEffect, useRef, useState } from 'react';
import { ChoiceList, choicesFromCsv, choicesToCsv } from './ChoiceList';
import { FloatList } from './FloatList';
import { VenueHireRules, VenueClosuresAndChanges } from './VenueHireRules';
import { VenueEventsPanel } from './VenueEvents';
import { SportsgroundSeasons, InternalRooms, LibraryAdmin } from './Bookings43';
import { VenueProgramsPanel } from './VenuePrograms';
import { VenueDebtorRules } from './VenueDebtorRules';
import { api } from './api';
import { MUT, PURPLE, BRAND, BRAND_WASH, BRAND_EDGE, chipColors, openPrintSheet, fmtDate, fmtDateTime, fmtMoney, useFlash, StatusChip, cssVars, cssPx } from './ui';
import { ScreenTabs, TabBadge, Lead } from './ScreenTabs';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, GridCol, GridAction, emptyState, EmptyStateLink } from './DataGrid';
import { Drawer } from './Drawer';
import { useCustomerOpener, CustomerNameLink, customerNameLink } from './CustomerDrawers';
import { useConfirm, useDialogForm, RequiredMark, type ConfirmRequest } from './Dialog';
import { useSuggestionKeys } from './a11y';
import { Wizard, WizardStepper, type WizStep } from './Wizard';
/* The card form, the brand sniff and the "is this enough of a card to send"
   check used to live in this file, because venue hire was the only staff screen
   that took one. Permits take a card now too, so they moved out rather than
   being copied: two card forms end up disagreeing about what a valid expiry is.
   What this screen renders is unchanged. */
import { CardFields, cardPayDto, cardReady } from './CardFields';
/* THE BOOKING'S FILE. `GET /api/records/file/venue_booking/:id` has always
 * answered and nothing rendered it — a hire booking carries a certificate of
 * currency, a risk assessment and a signed hire agreement, all of them held,
 * classified and sentenced, and none of them reachable from the booking. One
 * component draws every register's file; see FileDocuments.tsx. */
import { FileDocuments } from './FileDocuments';
import { SendLetter } from './CrmScreens';
import { CappedRegisterNotice, countRead, countUnavailable, isCapped, COUNT_UNREAD, type CountState } from './CappedRegisterNotice';
import { ensureLeaflet, watchTiles, LEAFLET_UNREACHABLE, osmTileUrl, osmAttribution } from './MapView';
import { DashHeader, StatSearch, ShortcutGrid, DASH_CAT, defaultRange, Range,
  KpiTiles, AreaTrend, SplitMeter, DashCard, DashTwoCol, SERIES, type KpiTile, type TrendSeries } from './DashKit';
import type { MenuAction } from './App';
import { TicketingWorkspace } from './TicketingWorkspace';
import { DateInput } from './DateInput';
import './styles/screens/batch1.css';

/* Venue Hire — metadata-driven bookable venues with per-venue hire rates, bond
 * and custom fields; availability with double-booking prevention; a request →
 * approve/decline → confirm → complete workflow; and money that ties to the GL
 * (hire fee to AR, refundable bond held in 2500). */

export const VENUE_TABS = [
  { key: 'dashboard', label: 'Dashboard' },
  { key: 'browse', label: 'Browse Venues & Fields' },
  { key: 'bookings', label: 'Bookings' },
  { key: 'calendar', label: 'Bookings Calendar' },
  { key: 'masters', label: 'Master Venues & Fields' },
  { key: 'fees', label: 'Fee Schedules' },
  { key: 'incomplete', label: 'Incomplete Hours or Fees' },
  { key: 'breakdown', label: 'Breakdown by Field or Venue' },
  { key: 'map', label: 'Venues & Fields Map' },
  { key: 'venuetypes', label: 'Venue Types' },
  { key: 'facilitytypes', label: 'Facility Types' },
  { key: 'eventtypes', label: 'Event Types' },
  { key: 'debtorrules', label: 'Debtor Rules on Bookings' },
  { key: 'hirerules', label: 'Hire Terms, Pricing & Resources' },
  { key: 'closures', label: 'Closures & Changes' },
  { key: 'multispace', label: 'Several Spaces in One Booking' },
  { key: 'events', label: 'Events, Proposals & Orders' },
  { key: 'programs', label: 'Programs & Public View' },
  { key: 'ticketing', label: 'Ticketing' },
  /* Build 43: seasonal allocation, the council's own rooms, and libraries. */
  { key: 'seasons', label: 'Sportsground Seasons' },
  { key: 'rooms', label: 'Internal Rooms' },
  { key: 'library', label: 'Library Loans & Membership' },
  { key: 'settings', label: 'Settings' },
];

const toLocalInput = (d: any) => { if (!d) return ''; const x = new Date(d); const p = (n: number) => String(n).padStart(2, '0'); return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}T${p(x.getHours())}:${p(x.getMinutes())}`; };
const STATUS: Record<string, { c: string; l: string }> = {
  tentative: { c: 'var(--lg-teal-750-2)', l: 'Tentative' },
  requested: { c: 'var(--lg-warning)', l: 'Requested' }, approved: { c: 'var(--lg-success)', l: 'Approved' }, declined: { c: 'var(--lg-red-550)', l: 'Declined' },
  confirmed: { c: 'var(--lg-info)', l: 'Confirmed' }, cancelled: { c: 'var(--lg-grey-550)', l: 'Cancelled' }, completed: { c: 'var(--lg-teal-750-3)', l: 'Completed' },
  lapsed: { c: MUT, l: 'Lapsed' },
};
/* Was `background: s.c + '22', color: s.c`. Two failures in one line. The tint
   is the same colour at 13%, which put the blue "Scheduled"/"Confirmed" chip at
   4.496:1 on white; and `'22'` is an ALPHA suffix, so on the booking drawer's
   teal header the tint let the header through and the same chip measured
   1.364:1. chipColors fixes both: it darkens only as far as it must, keeping
   the hue, and the fill it returns is opaque. See ui.ts. */
/* The shared chip, keeping this module's own configured colour per status. The
   private span it replaces was the same shape and the same chipColors() call;
   what goes is a forty-seventh private answer to "how is a chip drawn", not a
   colour. See StatusChip in ui.ts. */
function Badge({ status }: { status: string }) { const s = STATUS[status] || { c: MUT, l: status }; return <StatusChip label={s.l} color={s.c} />; }
const BOND: Record<string, string> = { none: '', held: 'Bond held', refunded: 'Bond refunded', forfeited: 'Bond forfeited' };
const AMENITIES = [
  { key: 'kitchen', label: 'Kitchen' }, { key: 'restroom', label: 'Restroom' },
  { key: 'tables', label: 'Tables' }, { key: 'chairs', label: 'Chairs' },
  { key: 'aircon', label: 'Air Conditioning' }, { key: 'av', label: 'Audio Visual' },
  { key: 'parking', label: 'Parking' }, { key: 'disabled', label: 'Disabled Access' },
  { key: 'wifi', label: 'Wi-Fi' }, { key: 'stage', label: 'Stage' },
  { key: 'heating', label: 'Heating' }, { key: 'kiosk', label: 'Kiosk / Bar' },
];
const AMEN_MAP: Record<string, { label: string }> = Object.fromEntries(AMENITIES.map((a) => [a.key, a]));
const amenList = (v: any): { key: string; label: string }[] => (Array.isArray(v.amenities) ? v.amenities : []).map((k: string) => (AMEN_MAP[k] ? { key: k, label: AMEN_MAP[k].label } : null)).filter(Boolean) as any;

// Clean monochrome line-icons (no emoji) for a professional, consistent look.
const Svg = ({ size = 17, children }: { size?: number; children: any }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" className="lg-shrink-0">{children}</svg>
);
function Ico({ k, size = 17 }: { k: string; size?: number }) {
  switch (k) {
    case 'capacity': return <Svg size={size}><circle cx="9" cy="7" r="3.1" /><path d="M2.5 20v-1.4A4 4 0 0 1 6.5 14.6h5A4 4 0 0 1 15.5 18.6V20" /><path d="M16 14.7a4 4 0 0 1 3 3.9V20" /><path d="M15.4 4.2a3.1 3.1 0 0 1 0 5.9" /></Svg>;
    case 'pin': return <Svg size={size}><path d="M12 21s-6-5.2-6-10a6 6 0 0 1 12 0c0 4.8-6 10-6 10z" /><circle cx="12" cy="11" r="2.1" /></Svg>;
    case 'kitchen': return <Svg size={size}><path d="M5 2v5a2 2 0 0 0 2 2 2 2 0 0 0 2-2V2" /><path d="M7 9v13" /><path d="M17 2c-1.6 1-2.6 3-2.6 6.4V13h3V2z" /><path d="M17.4 13v9" /></Svg>;
    case 'restroom': return <Svg size={size}><circle cx="12" cy="5" r="2.3" /><path d="M12 8v6" /><path d="M8 11l4-2 4 2" /><path d="M9.6 22l1.2-6M14.4 22l-1.2-6" /></Svg>;
    case 'tables': return <Svg size={size}><rect x="3" y="8" width="18" height="2.6" rx="1" /><path d="M5.5 10.6V18M18.5 10.6V18" /></Svg>;
    case 'chairs': return <Svg size={size}><path d="M7 4v7h10V4" /><path d="M7 11l-1 8M17 11l1 8" /><path d="M6 15h12" /></Svg>;
    case 'aircon': return <Svg size={size}><path d="M12 2.5v19M3.5 7 20.5 17M20.5 7 3.5 17" /><path d="M12 5.5 9.6 3.3M12 5.5 14.4 3.3M12 18.5l-2.4 2.2M12 18.5l2.4 2.2" /></Svg>;
    case 'av': return <Svg size={size}><rect x="2.5" y="4.5" width="19" height="12" rx="2" /><path d="M8 20h8M12 16.5V20" /></Svg>;
    case 'parking': return <Svg size={size}><rect x="3.5" y="3.5" width="17" height="17" rx="3.5" /><path d="M9.5 16.5v-9H13a2.6 2.6 0 0 1 0 5.2H9.5" /></Svg>;
    case 'disabled': return <Svg size={size}><circle cx="11" cy="4.2" r="1.8" /><path d="M9.6 7.6 10 12h4.2l2.8 4.6" /><path d="M15 8.4h-5" /><circle cx="10" cy="15.5" r="5" /></Svg>;
    case 'wifi': return <Svg size={size}><path d="M4.5 10.5a11 11 0 0 1 15 0" /><path d="M8 14a6 6 0 0 1 8 0" /><circle cx="12" cy="18" r="0.7" fill="currentColor" stroke="none" /></Svg>;
    case 'stage': return <Svg size={size}><path d="M12 3.5 14.2 9 20 9.3l-4.5 3.7L17 19l-5-3.2L7 19l1.5-6.3L4 9.3 9.8 9z" /></Svg>;
    case 'heating': return <Svg size={size}><path d="M12 3s5 4 5 9a5 5 0 0 1-10 0c0-2 1-3.5 1.6-4 .3 1.6 2 1.8 2 0C10.6 5.6 12 3 12 3z" /></Svg>;
    case 'kiosk': return <Svg size={size}><path d="M5 8h11v4a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4z" /><path d="M16 9h1.6a2 2 0 0 1 0 4H16" /><path d="M7 3v2M10 3v2M13 3v2" /></Svg>;
    case 'building': return <Svg size={size}><rect x="4" y="3" width="16" height="18" rx="1.5" /><path d="M8 7h2M14 7h2M8 11h2M14 11h2M8 15h2M14 15h2" /><path d="M10 21v-3h4v3" /></Svg>;
    default: return <Svg size={size}><circle cx="12" cy="12" r="3" /></Svg>;
  }
}

export function VenueWorkspace({ tab = 'dashboard', action, canEdit = true, canConfig = true, canVenueConfig = false }: { tab?: string; action?: MenuAction | null; canEdit?: boolean; canConfig?: boolean; canVenueConfig?: boolean }) {
  const [t, setT] = useState(tab);
  useEffect(() => { setT(tab); }, [tab]);
  /* Where a dashboard tile was pointing (13 November staff testing). The
     Tentative tile opened the calendar and the Halls and Parks tiles opened
     every venue; each tile now opens its own list, already narrowed. */
  const [goOpts, setGoOpts] = useState<{ status?: string; group?: string; venueId?: string } | null>(null);
  const go = (to: string, opts?: { status?: string; group?: string; create?: boolean; venueId?: string }) => {
    if (opts?.create) { setBookFor({}); return; }
    setGoOpts(opts || null); setT(to);
  };
  const label = (VENUE_TABS.find((x) => x.key === t) || VENUE_TABS[0]).label;
  // Deep-link from the Customer 360 "Book a Venue" — open a new booking pre-linked to that customer.
  const [bookFor, setBookFor] = useState<{ id?: string; name?: string } | null>(null);
  /* One shared confirmation, one duration, cleared on unmount. See useFlash in
     ui.ts for why six seconds and why the live region is always mounted. */
  const { setFlash, flashRegion } = useFlash('lg-flash--inset');
  useEffect(() => { if (action?.kind === 'create') setBookFor({ id: action.id, name: action.name }); }, [action?.nonce]);
  /* ONE customer drawer for the whole module, threaded down to wherever a
     hirer's name is drawn (the bookings register, the booking itself, the
     calendar's day list). `openCustomer` is null without customers.view, and
     CustomerNameLink then renders the name as the plain text it was. */
  const { openCustomer, customerDrawer } = useCustomerOpener();
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Venues & Fields', label)} />
      {flashRegion}
      {customerDrawer}
      {bookFor && <BookingForm initialCustomerId={bookFor.id} initialCustomerName={bookFor.name}
        onClose={() => setBookFor(null)} onSaved={() => { setBookFor(null); setFlash('Venue booking created for the customer — they will be notified, and it’s recorded in their Communications.'); }} />}
      <div className="lg-p-5">
        {t === 'dashboard' && <Dashboard onGo={go} />}
        {t === 'browse' && <Venues canEdit={canEdit} initialGroup={goOpts?.group} />}
        {t === 'bookings' && <Bookings canEdit={canEdit} onOpenCustomer={openCustomer} initialStatus={goOpts?.status} />}
        {t === 'calendar' && <BookingsCalendar canEdit={canEdit} onOpenCustomer={openCustomer} />}
        {t === 'settings' && <VenueSettings canEdit={canEdit} />}
        {t === 'debtorrules' && <VenueDebtorRules canEdit={canEdit} canConfig={canConfig} />}
        {t === 'hirerules' && <VenueHireRules canConfig={canConfig} />}
        {t === 'closures' && <VenueClosuresAndChanges canEdit={canEdit} canConfig={canConfig} />}
        {t === 'multispace' && <MultiSpace canEdit={canEdit} />}
        {t === 'events' && <VenueEventsPanel canEdit={canEdit} canConfig={canConfig} />}
        {t === 'programs' && <VenueProgramsPanel canEdit={canEdit} canConfig={canConfig} />}
        {t === 'ticketing' && <TicketingWorkspace canEdit={canEdit} canConfig={canConfig} />}
        {t === 'seasons' && <SportsgroundSeasons canConfig={canVenueConfig} />}
        {t === 'rooms' && <InternalRooms canConfig={canVenueConfig} />}
        {t === 'library' && <LibraryAdmin canConfig={canVenueConfig} />}
        {t === 'masters' && <Masters canEdit={canEdit} />}
        {t === 'fees' && <FeeSchedules key={goOpts?.venueId || 'fees'} canEdit={canEdit} initialVenueId={goOpts?.venueId} />}
        {t === 'incomplete' && <Incomplete canEdit={canEdit} onFees={(venueId) => go('fees', { venueId })} />}
        {t === 'breakdown' && <Breakdown onGo={setT} />}
        {t === 'map' && <VenueMap />}
        {/* The three type catalogues classify every venue and every booking, so they
            are council-wide configuration (admin.config) rather than hire casework. */}
        {t === 'venuetypes' && <TypeManager kind="venue" canEdit={canConfig} />}
        {t === 'facilitytypes' && <TypeManager kind="facility" canEdit={canConfig} />}
        {t === 'eventtypes' && <TypeManager kind="event" canEdit={canConfig} />}
      </div>
    </div>
  );
}

function Tile({ label, value, color }: { label: string; value: any; color?: string }) {
  return <div className="lg-venue-workspace__box-bg-white-bordered lg-venue-workspace__div-i1">
    <div className="lg-fw-800 lg-venue-workspace__box-fs26 lg-venue-workspace__div-i2" style={cssVars({ '--lg-venue-workspace-i2-color': cssPx(color || PURPLE) })}>{value}</div>
    <div className="lg-fs-md lg-text-muted lg-mt-1">{label}</div>
  </div>;
}
function Dashboard({ onGo }: { onGo: (t: string, opts?: { status?: string; group?: string; create?: boolean }) => void }) {
  const [range, setRange] = useState<Range>(() => defaultRange(12));
  const [venue, setVenue] = useState<{ id: string; label: string } | null>(null);
  const [d, setD] = useState<any>(null);
  // Swallowed into setD(null) before, so a failed load drew a dashboard of empty
  // tiles that reads as a quiet month rather than as data that never arrived.
  const [dashErr, setDashErr] = useState<string | null>(null);
  useEffect(() => { setD(null); api.venueDashboard({ from: range.from, to: range.to, venueId: venue?.id }).then((r) => { setDashErr(null); setD(r); }).catch((e: any) => { setDashErr(String(e.message || e)); setD(null); }); }, [range.from, range.to, venue]);
  const searchVenue = async (q: string) => { const vs = await api.venues(true).catch(() => []); const lo = q.toLowerCase(); return (vs as any[]).filter((v) => (v.name || '').toLowerCase().includes(lo)).slice(0, 8).map((v) => ({ id: v.id, label: v.name, sub: v.facilityType || v.category })); };
  const k = d?.kpis;
  const monthly: any[] = d?.monthly || [];
  const sReceived = monthly.map((m) => Number(m.received) || 0);
  const sConfirmed = monthly.map((m) => Number(m.confirmed) || 0);
  const sTentative = monthly.map((m) => Number(m.tentative) || 0);
  const trend: TrendSeries[] = [
    { key: 'received', label: 'Received', color: SERIES.blue, values: sReceived, fill: true },
    { key: 'confirmed', label: 'Confirmed', color: SERIES.aqua, values: sConfirmed },
    { key: 'tentative', label: 'Tentative', color: SERIES.orange, values: sTentative },
  ];
  const tiles: KpiTile[] = k ? [
    { label: 'Total Received Bookings', value: k.received, onClick: () => onGo('bookings'), spark: sReceived, sparkColor: SERIES.blue },
    { label: 'Confirmed Bookings', value: k.confirmed, onClick: () => onGo('bookings', { status: 'confirmed' }), severity: 'good', spark: sConfirmed, sparkColor: 'var(--lg-teal-750)' },
    { label: 'Tentative Bookings', value: k.tentative, onClick: () => onGo('bookings', { status: 'tentative' }), severity: k.tentative > 0 ? 'warn' : undefined },
    { label: 'All Venues & Fields', value: k.allVenues, onClick: () => onGo('browse') },
    { label: 'Halls & Community Centres', value: k.halls, onClick: () => onGo('browse', { group: 'halls' }) },
    { label: 'Parks & Sportsfields', value: k.parks, onClick: () => onGo('browse', { group: 'parks' }) },
  ] : [];
  const cust = Number(d?.lodgedBy?.customer || 0), staff = Number(d?.lodgedBy?.staff || 0);
  const breakdown: any[] = d?.breakdown || [];
  return (
    <div>
      <DashHeader title="Venues & Fields Dashboard" range={range} onRange={setRange} />
      {dashErr && <div className="lg-err lg-mb-3" role="alert">{dashErr}</div>}
      {!d ? <div className="lg-text-muted">{dashErr ? 'Not loaded.' : 'Loading…'}</div> : <>
        <KpiTiles items={tiles} />
        <DashTwoCol
          main={
            <DashCard title="Venues & Fields Bookings" sub="Received · Confirmed · Tentative, by month"
              right={<StatSearch label="Venue Name:" placeholder="Search a venue or field…" search={searchVenue} active={venue} onPick={(x) => setVenue(x)} />}>
              {monthly.length ? <AreaTrend months={monthly.map((m) => m.label)} series={trend} />
                : <div className="lg-text-muted lg-fs-md lg-text-center lg-venue-workspace__box-padded">No bookings in this period.</div>}
            </DashCard>
          }
          rail={<>
            <DashCard title="Bookings Lodged By">
              <SplitMeter parts={[
                { label: 'Customer', value: cust, color: SERIES.blue, onClick: () => onGo('bookings') },
                { label: 'Staff', value: staff, color: 'var(--lg-teal-700-2)', onClick: () => onGo('bookings') },
              ]} />
            </DashCard>
            <DashCard title="Breakdown by Field or Venue">
              {breakdown.length ? <SplitMeter parts={breakdown.map((b: any, i: number) => ({ label: b.label, value: Number(b.value) || 0, color: DASH_CAT[i % DASH_CAT.length], onClick: () => b.id && setVenue({ id: b.id, label: b.label }) }))} />
                : <div className="lg-text-muted lg-fs-md">No bookings by venue in this period.</div>}
            </DashCard>
          </>}
        />
        <div className="lg-mt-4">
        <ShortcutGrid items={[
          { label: 'Create a Booking', icon: 'calendar-plus', onClick: () => onGo('bookings', { create: true }) },
          { label: 'Bookings Calendar', icon: 'calendar', onClick: () => onGo('calendar') },
          { label: 'Browse Venues & Fields', icon: 'building', onClick: () => onGo('browse') },
          { label: 'Venues & Fields Map', icon: 'map-pin', onClick: () => onGo('map') },
          { label: 'Fee Schedules', icon: 'money', onClick: () => onGo('fees') },
          { label: 'Breakdown by Field or Venue', icon: 'chart', onClick: () => onGo('breakdown') },
        ]} />
        </div>
      </>}
    </div>
  );
}

// ---- Bookings (Search Bookings register) ------------------------------------
/* The register narrowed to one kind of booking, from a dashboard tile or the
   chips above the grid. "Confirmed" is the dashboard's own meaning: approved,
   confirmed or completed. */
const BOOKING_VIEWS: Array<{ key: string; label: string; test: (r: any) => boolean }> = [
  { key: '', label: 'All bookings', test: () => true },
  { key: 'tentative', label: 'Tentative holds', test: (r) => r.status === 'tentative' },
  { key: 'requested', label: 'Waiting for approval', test: (r) => r.status === 'requested' },
  { key: 'confirmed', label: 'Confirmed', test: (r) => ['approved', 'confirmed', 'completed'].includes(r.status) },
  { key: 'cancelled', label: 'Cancelled or declined', test: (r) => ['cancelled', 'declined', 'lapsed'].includes(r.status) },
];
function Bookings({ canEdit, onOpenCustomer, initialStatus }: { canEdit: boolean; onOpenCustomer: ((id: string) => void) | null; initialStatus?: string }) {
  const [viewKey, setViewKey] = useState<string>(initialStatus || '');
  useEffect(() => { setViewKey(initialStatus || ''); }, [initialStatus]);
  const [rows, setRows] = useState<any[]>([]); const [edit, setEdit] = useState<boolean>(false); const [view, setView] = useState<string | null>(null);
  const [editId, setEditId] = useState<string | null>(null); const [viewTab, setViewTab] = useState<'details' | 'fees' | 'payments'>('details');
  const [busy, setBusy] = useState(false); const [confirmId, setConfirmId] = useState<string | null>(null); const [cancelId, setCancelId] = useState<string | null>(null);
  /* Was a private `banner` + `flash` + `setTimeout` pair, one of about thirty. */
  const { setFlash: flash, flashRegion } = useFlash('lg-mb-3');
  // Swallowed before: a refused or failed load left an empty booking register,
  // which reads as "no bookings" rather than "the list did not come back".
  // DataGrid's `error` puts the server's message in a role="alert" cell instead.
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.venueBookings().then((r) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e.message || e)); setRows([]); });
  /* The register returns 500 bookings ORDERED BY START DATE DESCENDING and the
     grid filters THOSE in the browser. A hall booked most evenings and both days
     of the weekend carries around 400 bookings a year on its own, so a council
     with a dozen halls, sportsgrounds and meeting rooms passes 500 in the first
     few months and never comes back under it.
     The descending order made the cap worse than a random cut: it kept the most
     distant FUTURE bookings and dropped everything behind them, so an officer
     looking for last Saturday's booking to settle a bond dispute was shown a
     register of next year's and told the booking did not exist.
     The fee total comes back summed over the WHOLE register. Hire income read off
     a screen that silently added up 500 of 1,400 bookings is not a rough figure,
     it is a wrong one, and it goes into a report about whether the halls pay for
     themselves. */
  const [count, setCount] = useState<CountState<{ totalFees: number }>>(null);
  const loadCount = () => api.venueBookingsCount().then(setCount).catch(() => setCount(countUnavailable()));
  useEffect(() => { load(); loadCount(); }, []);
  const read = countRead(count);
  const cols: GridCol[] = [
    { key: 'bookingNumber', label: 'Reference', render: (r) => r.seriesNumber || r.bookingNumber, value: (r) => r.seriesNumber || r.bookingNumber },
    { key: 'seriesSeq', label: 'Recurrence', render: (r) => r.seriesSeq != null ? <span title="Occurrence in the series">↻ {r.seriesSeq}</span> : '—', value: (r) => r.seriesSeq != null ? r.seriesSeq : '' },
    { key: 'customer', label: 'Customer', render: (r) => customerNameLink({ id: r.customerId, name: r.customer, onOpen: onOpenCustomer }), value: (r) => r.customer || '' },
    { key: 'venue', label: 'Venue' },
    { key: 'eventName', label: 'Subject' },
    { key: 'createdAt', label: 'Received', render: (r) => fmtDateTime(r.createdAt) },
    { key: 'startAt', label: 'Start', render: (r) => fmtDateTime(r.startAt) },
    { key: 'endAt', label: 'End', render: (r) => fmtDateTime(r.endAt) },
    { key: 'total', label: 'Total', align: 'right', render: (r) => fmtMoney(r.total), value: (r) => Number(r.total) || 0 },
    { key: 'status', label: 'Status', render: (r) => <Badge status={r.status} /> },
  ];
  async function act(id: string, fn: () => Promise<any>) { setBusy(true); setErr(null); try { await fn(); load(); loadCount(); } catch (e: any) { setErr(e?.message || 'Action failed'); } finally { setBusy(false); } }
  const openView = (id: string, tab: 'details' | 'fees' | 'payments') => { setViewTab(tab); setView(id); };
  const actions: GridAction[] = [
    { label: 'Edit', onClick: (r) => setEditId(r.id) },
    { label: 'Approve booking', onClick: (r) => act(r.id, () => api.venueApprove(r.id, {})), hide: (r) => r.status !== 'requested' },
    { label: 'Confirm hold → request', onClick: (r) => act(r.id, () => api.venueConfirmHold(r.id)), hide: (r) => r.status !== 'tentative' },
    { label: 'Confirm booking', onClick: (r) => act(r.id, () => api.venueConfirm(r.id)), hide: (r) => r.status !== 'approved' },
    { label: 'Decline', onClick: (r) => act(r.id, () => api.venueDecline(r.id, { notes: 'Declined' })), hide: (r) => r.status !== 'requested' },
    // One entry opens the booking; fees and payments are tabs inside it (they
    // previously opened the very same page, so three menu items were redundant).
    { label: 'View (details, fees & payments)', onClick: (r) => openView(r.id, 'details') },
    { label: 'Confirmation (PDF)', onClick: (r) => printBookingConfirmation(r.id, setErr) },
    { label: 'Delete / cancel', onClick: (r) => setCancelId(r.id), hide: (r) => ['completed', 'cancelled', 'declined'].includes(r.status) },
  ];
  return (<>
    {flashRegion}
    {isCapped(count, rows.length) && (
      <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3 lg-fs-md lg-venue-workspace__box-blue-750">
        {/* Both ride on the count. Hire income goes into a report about whether
            the halls pay for themselves, so it says it could not be read. */}
        <span>Bookings taken: <b>{read ? read.total.toLocaleString('en-AU') : COUNT_UNREAD}</b></span>
        <span>Hire fees: <b>{read ? fmtMoney(read.totalFees) : COUNT_UNREAD}</b></span>
      </div>
    )}
    <CappedRegisterNotice shown={rows.length} count={count} noun="bookings"
      advice={<>These are the 500 nearest the far end of the calendar, so a past booking is the one most likely to be missing. To reach a particular date, use <b>Bookings Calendar</b>, which fetches a week or a month at a time from the database rather than filtering this page. To reach one hirer's bookings, open them from their customer record. The Excel and PDF buttons below export only the {rows.length.toLocaleString('en-AU')} bookings on this page{read ? <>, not all {read.total.toLocaleString('en-AU')}</> : <>, and the register holds more than that</>}.</>} />
    <div className="lg-flex lg-gap-2 lg-wrap lg-mb-3" role="group" aria-label="Which bookings to show">
      {BOOKING_VIEWS.map((v) => (
        <button key={v.key || 'all'} type="button" className={viewKey === v.key ? 'lg-btn' : 'lg-btn--ghost'} aria-pressed={viewKey === v.key} onClick={() => setViewKey(v.key)}>
          {v.label} ({rows.filter(v.test).length})
        </button>
      ))}
    </div>
    <DataGrid gridId="venue-bookings" quickFilters={false} empty={emptyState(viewKey ? 'No bookings of this kind.' : 'No venue bookings yet.', 'A booking is a hirer using a council hall, field or facility at a given time. Residents book through the app, or staff take a booking here.')} columns={cols} rows={rows.filter((BOOKING_VIEWS.find((v) => v.key === viewKey) || BOOKING_VIEWS[0]).test)} error={err} createLabel={canEdit ? 'Create a Booking' : undefined} onCreate={canEdit ? () => setEdit(true) : undefined} onRowClick={(r) => openView(r.id, 'details')} actions={canEdit ? actions : [{ label: 'View', onClick: (r) => openView(r.id, 'details') }, { label: 'Confirmation (PDF)', onClick: (r) => printBookingConfirmation(r.id, setErr) }]}
      /* The grid's own Export (Excel, PDF or CSV) is the one export now. The
         second "Excel" button here wrote a CSV, and Excel turned its dates into
         "########" (13 November staff testing). */ />
    {edit && <BookingForm onClose={() => setEdit(false)} onSaved={() => { setEdit(false); load(); loadCount(); flash('Booking created — the hirer will be notified (a confirmation is emailed when council email is set up, and recorded in their Communications).'); }} />}
    {editId && <BookingForm editId={editId} onClose={() => setEditId(null)} onSaved={() => { setEditId(null); load(); loadCount(); flash('Booking updated.'); }} />}
    {view && <BookingView id={view} canEdit={canEdit} initialTab={viewTab} onClose={() => setView(null)} onChanged={load} onOpenCustomer={onOpenCustomer} />}
    {cancelId && <CancelBookingDialog id={cancelId} onClose={() => setCancelId(null)} onDone={() => { setCancelId(null); load(); loadCount(); }} />}
  </>);
}

// Cancel a booking, with the option to refund the hire fee (less a cancellation fee).
function CancelBookingDialog({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: () => void }) {
  const [fin, setFin] = useState<any>(null);
  const [reason, setReason] = useState('');
  const [refund, setRefund] = useState(true);
  const [feePct, setFeePct] = useState<string>('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  /* Both were swallowed, and both decide MONEY: the finance call is what is
     already paid, and the settings call is the cancellation fee percentage. A
     failed load silently produced a cancellation quoted at a 0% fee against an
     unknown paid amount, with nothing on screen saying the figures were not
     read. */
  useEffect(() => {
    api.venueBookingFinance(id).then(setFin).catch((e: any) => { setFin({}); setErr(String(e.message || e)); });
    api.venueSettings().then((s) => setFeePct(String(s?.cancellationFeePct ?? 0))).catch((e: any) => setErr(String(e.message || e)));
  }, [id]);
  const refundable = Number(fin?.refundableFee || 0);
  const retain = Math.round((Math.max(0, Math.min(100, Number(feePct) || 0)) / 100) * Number(fin?.netPaidFee || 0) * 100) / 100;
  const willRefund = refund ? Math.max(0, Math.round((refundable - retain) * 100) / 100) : 0;
  async function go() {
    setBusy(true); setErr(null);
    try {
      await api.venueCancel(id, { reason: reason || 'Cancelled by staff', refundHireFee: refund && refundable > 0, cancellationFeePct: Number(feePct) || 0 });
      onDone();
    } catch (e: any) { setErr(e.message || 'Could not cancel'); } finally { setBusy(false); }
  }
  return (
    <div className="lg-flex lg-items-center lg-justify-center lg-venue-workspace__box-fixed-bg-shade" onClick={onClose}>
      <div className="lg-p-6 lg-venue-workspace__box-w440-max-w" onClick={(e) => e.stopPropagation()}>
        <div className="lg-fw-700 lg-fs-lg lg-text-ink lg-mb-2">Cancel booking?</div>
        {err && <div className="lg-err" role="alert">{err}</div>}
        <div className="lg-fs-base lg-mb-3 lg-venue-workspace__box-blue-750-lh1_5">This cancels the booking and refunds any bond held. This can’t be undone.</div>
        <label className="lg-label">Reason</label>
        <input className="lg-input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason for cancellation" />
        {refundable > 0.005 && (
          <div className="lg-p-3 lg-mt-3 lg-venue-workspace__box-bg-grey-25-4-bordered">
            <label className="lg-label lg-flex lg-gap-2 lg-items-center" ><input type="checkbox" checked={refund} onChange={(e) => setRefund(e.target.checked)} /> Refund the hire fee ({fmtMoney(refundable)} paid)</label>
            {refund && (<>
              <div className="lg-flex lg-gap-2 lg-items-center lg-mt-1">
                <span className="lg-fs-md lg-text-muted">Retain cancellation fee</span>
                <input className="lg-input lg-venue-workspace__input-w70" type="number" min={0} max={100} value={feePct} onChange={(e) => setFeePct(e.target.value)} /><span className="lg-fs-md">%</span>
              </div>
              <div className="lg-hint">Refund to the hirer: <b>{fmtMoney(willRefund)}</b>{retain > 0 ? ` (retaining ${fmtMoney(retain)})` : ''}.</div>
            </>)}
          </div>
        )}
        <div className="lg-flex lg-gap-2 lg-justify-end lg-mt-4">
          <button className="lg-btn--ghost" onClick={onClose}>Keep booking</button>
          <button className="lg-btn lg-venue-workspace__btn-bg-red-550" disabled={busy} onClick={go}>{busy ? 'Cancelling…' : 'Cancel booking'}</button>
        </div>
      </div>
    </div>
  );
}

// A minimal confirm dialog for destructive actions.
function ConfirmDialog({ title, body, confirmLabel, onCancel, onConfirm, busy }: { title: string; body: string; confirmLabel: string; onCancel: () => void; onConfirm: () => void; busy?: boolean }) {
  return (
    <div className="lg-flex lg-items-center lg-justify-center lg-venue-workspace__box-fixed-bg-shade" onClick={onCancel}>
      <div className="lg-p-6 lg-venue-workspace__box-w380-max-w" onClick={(e) => e.stopPropagation()}>
        <div className="lg-fw-700 lg-fs-lg lg-text-ink lg-mb-2">{title}</div>
        <div className="lg-fs-base lg-mb-4 lg-venue-workspace__box-blue-750-lh1_5">{body}</div>
        <div className="lg-flex lg-gap-2 lg-justify-end">
          <button className="lg-btn--ghost" onClick={onCancel}>Keep booking</button>
          <button className="lg-btn lg-venue-workspace__btn-bg-red-550" disabled={busy} onClick={onConfirm}>{confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}

// Fetch a booking's confirmation and open a printable "Booking Confirmed" document.
/* `onError` rather than `alert`: this helper is module-level and has no
   error line of its own, so the screen that calls it hands one in. An alert
   here was a browser box that a screen reader never sees. */
async function printBookingConfirmation(id: string, onError?: (m: string) => void) {
  try {
    const c = await api.venueBookingConfirmation(id);
    const feeRows = (c.lines || []).map((l: any) => `<tr><td>${l.label}${l.note ? `<div class="note">${l.note}</div>` : ''}</td><td class="c">${Number.isInteger(l.qty) ? l.qty : Number(l.qty).toFixed(2)}</td><td class="r">${fmtMoney(l.amount)}</td><td class="r">${l.gstApplies ? fmtMoney(l.gst) : '—'}</td></tr>`).join('');
    const body = `
      <h1>Booking Confirmed</h1>
      <div class="hdr"><div><b>Customer:</b> ${c.customer || ''}</div><div><b>Debtor Number:</b> ${c.debtorNumber || ''}</div></div>
      <p><b>${c.status === 'confirmed' ? 'Confirmed' : 'Booking'} Reference Number:</b> ${c.reference} for ${c.venue || ''}</p>
      <ul><li>Start date and time: ${fmtDateTime(c.startAt)}</li><li>End date and time: ${fmtDateTime(c.endAt)}</li></ul>
      ${c.feeCategoryName ? `<p><b>Hirer category:</b> ${c.feeCategoryName}</p>` : ''}
      <p>The following fees apply to your booking:</p>
      <table><thead><tr><th>Fee Type</th><th class="c">Quantity</th><th class="r">Amount (Inc. GST)</th><th class="r">GST</th></tr></thead>
        <tbody>${feeRows}<tr class="tot"><td><b>Total Fee</b></td><td></td><td class="r"><b>${fmtMoney(c.grandTotal)}</b></td><td class="r"><b>${fmtMoney(c.totalGst)}</b></td></tr></tbody></table>
      ${c.surcharge > 0 ? '<p class="note">A credit card surcharge applies to transactions made by a credit card.</p>' : ''}`;
    const blocked = openPrintSheet(`Booking ${c.reference}`, body);
    if (blocked) onError?.(blocked);
  } catch (e: any) { onError?.(e?.message || 'Could not load the confirmation.'); }
}


function Picker({ label, placeholder, search, onPick, value }: { label: string; placeholder: string; search: (q: string) => Promise<any[]>; onPick: (item: any) => void; value?: string }) {
  const [q, setQ] = useState(''); const [hits, setHits] = useState<any[]>([]);
  // Deliberately silent: a debounced typeahead, re-run on the next keystroke, so
  // a banner here would flash on and off while somebody is typing.
  useEffect(() => { if (!q || q.length < 2) { setHits([]); return; } const h = setTimeout(() => search(q).then(setHits).catch(() => setHits([])), 250); return () => clearTimeout(h); }, [q]);
  return (
    <div className="lg-mb-3">
      <label className="lg-label">{label}</label>
      {value ? <div className="lg-flex lg-gap-2 lg-items-center"><span className="lg-fs-md lg-venue-workspace__text-bg-brand-tint-bordered">{value}</span><button className="lg-btn--ghost lg-fs-sm lg-venue-workspace__btn-padded" onClick={() => onPick(null)}>Change</button></div>
        : <><input className="lg-input" placeholder={placeholder} value={q} onChange={(e) => setQ(e.target.value)} />
          {hits.length > 0 && <div className="lg-mt-1 lg-venue-workspace__box-max-h220-bordered">{hits.map((h) => {
            const sub = [h.mobile, h.email, h.address].filter(Boolean).join('  ·  ');
            return <div key={h.id} className="lg-pointer lg-fs-md lg-venue-workspace__box-rule-bottom-padded" onClick={() => { onPick(h); setQ(''); setHits([]); }}>
              <div className="lg-fw-600 lg-venue-workspace__box-blue-750">{h.name || h.address}{h.customerNumber ? <span className="lg-text-muted lg-fw-400"> · {h.customerNumber}</span> : null}</div>
              {sub && <div className="lg-fs-sm lg-text-muted lg-mt-0">{sub}</div>}
            </div>;
          })}</div>}</>}
    </div>
  );
}

// 30-minute time options + weekday pills (0=Sun..6=Sat, matching the expandOccurrences rule).
const TIME_OPTS: string[] = (() => { const o: string[] = []; for (let h = 0; h < 24; h++) for (const m of ['00', '30']) o.push(`${String(h).padStart(2, '0')}:${m}`); return o; })();
const DOW_PILLS: Array<[number, string]> = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [0, 'Sun']];
const isoFrom = (date: string, time: string) => { if (!date || !time) return ''; const d = new Date(`${date}T${time}:00`); return isNaN(d.getTime()) ? '' : d.toISOString(); };
const fmtHrs = (startIso: string, endIso: string) => { const h = (new Date(endIso).getTime() - new Date(startIso).getTime()) / 3600000; return h > 0 ? `${h % 1 === 0 ? h : h.toFixed(1)} hr${h === 1 ? '' : 's'}` : ''; };

// A clean labelled row: label on the left, control on the right.
function FieldRow({ label, hint, children }: { label: any; hint?: string; children: any }) {
  return (
    <div className="lg-flex lg-items-center lg-justify-between lg-gap-3 lg-venue-workspace__box-rule-bottom-padded-2">
      <div><div className="lg-fs-md lg-text-ink lg-fw-500">{label}</div>{hint && <div className="lg-fs-sm lg-text-muted">{hint}</div>}</div>
      <div>{children}</div>
    </div>
  );
}

const BOOKING_STEPS = ['Hirer and venue', 'Date and time', 'Event details', 'Price'];
const localYmd = (v: any) => { const d = new Date(v); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export function BookingForm({ onClose, onSaved, editId, initialVenueId, initialStart, initialEnd, initialCustomerId, initialCustomerName }: { onClose: () => void; onSaved: () => void; editId?: string; initialVenueId?: string; initialStart?: string; initialEnd?: string; initialCustomerId?: string; initialCustomerName?: string }) {
  const isEdit = !!editId;
  const dpart = (iso?: string) => { if (!iso) return { date: '', time: '' }; const d = new Date(iso); const p = (n: number) => String(n).padStart(2, '0'); return { date: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, time: `${p(d.getHours())}:${p(Math.floor(d.getMinutes() / 30) * 30)}` }; };
  const [venues, setVenues] = useState<any[]>([]);
  const s0 = dpart(initialStart), e0 = dpart(initialEnd);
  const [f, setF] = useState<any>({ rateBasis: 'hourly', intakeData: {}, venueId: initialVenueId || '', date: s0.date, startTime: s0.time || '10:00', endTime: e0.time || '12:00', customerId: initialCustomerId, customerName: initialCustomerName });
  const [fields, setFields] = useState<any[]>([]);
  const [avail, setAvail] = useState<any>(null);
  const [eventTypes, setEventTypes] = useState<any[]>([]);
  const [feeCats, setFeeCats] = useState<any[]>([]);
  const [costs, setCosts] = useState<any>(null);
  const [policy, setPolicy] = useState<any>(null);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  /* Build 39: a repeat ends after a number of times or on a date, and its dates can then be
     varied by hand (removeDates / addDates). */
  const [rep, setRep] = useState<{ on: boolean; frequency: string; times: string; days: number[]; endMode: 'count' | 'until'; until: string; removeDates: string[]; addDates: string[] }>({ on: false, frequency: 'weekly', times: '4', days: [], endMode: 'count', until: '', removeDates: [], addDates: [] });
  const [addDate, setAddDate] = useState('');
  /* Build 39: Guided steps or List, remembered per workstation; and the free times offered
     when the chosen time clashes. */
  const [layout, setLayoutState] = useState<'guided' | 'list'>(() => { try { return localStorage.getItem('lg.bookingLayout') === 'list' ? 'list' : 'guided'; } catch { return 'guided'; } });
  const setLayout = (v: 'guided' | 'list') => { setLayoutState(v); try { localStorage.setItem('lg.bookingLayout', v); } catch { /* storage unavailable */ } };
  const [bstep, setBstep] = useState(0);
  const [alts, setAlts] = useState<any[] | null>(null);
  // Venue search/filter (find the right venue without knowing its name) + the
  // availability-slot picker (pick a duration, see the free time slots).
  const [vFilter, setVFilter] = useState<{ q: string; facility: string; amenity: string }>({ q: '', facility: '', amenity: '' });
  const [venueOpen, setVenueOpen] = useState(false);
  const [slotDur, setSlotDur] = useState(120);
  const [slots, setSlots] = useState<any[] | null>(null);
  const [slotBusy, setSlotBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [applyScope, setApplyScope] = useState<'this' | 'following' | 'all'>('this');   // series edit scope
  // Notice-period waiver: shown only when the server rejects a booking made
  // inside the venue's minimum-notice window; staff tick to override + give a reason.
  const [waiveNotice, setWaiveNotice] = useState(false); const [waiveReason, setWaiveReason] = useState('');
  // The same, for the venue's operating hours. A council DOES take out-of-hours
  // bookings at the counter — a 6am rowing club start at a field that opens at 8 —
  // so staff can override, deliberately and on the record. The resident app has no
  // equivalent: it only ever offers times inside the hours.
  const [waiveHours, setWaiveHours] = useState(false);
  // What the venue's hours are on the chosen date, straight from the server, so the
  // form can say "open 08:00–20:00 on Wednesdays" instead of leaving staff to guess
  // why a time was refused.
  const [dayHours, setDayHours] = useState<{ bookable: boolean; reason: string | null; openTime: string | null; closeTime: string | null } | null>(null);
  // Inline payment step (staff "make booking → take payment")
  const [phase, setPhase] = useState<'details' | 'payment'>('details');
  const [created, setCreated] = useState<any>(null); const [fin, setFin] = useState<any>(null); const [paid, setPaid] = useState(false);
  /* The whole series, when the booking made was a repeat (crm-2026-11-06a): the
     payment step took the first date's invoice only, so a four-week series was
     offered for payment as one week. */
  const [series, setSeries] = useState<any>(null);
  /* Bookings that were created but whose approval the API refused. Kept apart
     from `err` so it survives onto the confirmation screen. */
  const [approveErr, setApproveErr] = useState<string | null>(null);
  const [pay, setPay] = useState<any>({ method: 'card' }); const [surchargePct, setSurchargePct] = useState(0); const [gwMode, setGwMode] = useState('');

  const startAt = isoFrom(f.date, f.startTime), endAt = isoFrom(f.date, f.endTime);
  /* The five lists the booking form is built from: venues, event types, fee
     categories, the card surcharge and the payment gateway. All five were
     swallowed. A failed load left a form that could not be completed, and worse,
     the surcharge silently fell back to 0% so a card payment was quoted without
     it, with nothing on screen saying the figure had not been read. */
  useEffect(() => { api.venues(true).then(setVenues).catch((e: any) => setErr(String(e.message || e))); api.venueEventTypes().then(setEventTypes).catch((e: any) => setErr(String(e.message || e))); api.venueFeeCategories().then((c) => setFeeCats((c || []).filter((x: any) => x.isActive !== false))).catch((e: any) => setErr(String(e.message || e))); api.venueSettings().then((s) => setSurchargePct(Number(s?.cardSurchargePct || 0))).catch((e: any) => setErr(String(e.message || e))); api.paymentGateways().then((gs) => { const d = gs.find((g) => g.isDefault) || gs[0]; setGwMode(d?.mode || ''); }).catch((e: any) => setErr(String(e.message || e))); }, []);
  useEffect(() => {
    if (!editId) return;
    api.venueBooking(editId).then((b) => {
      const sd = dpart(b.startAt), ed = dpart(b.endAt);
      setF({ id: b.id, venueId: b.venueId, customerId: b.customerId, customerName: b.customer, eventName: b.eventName, eventType: b.eventType, purpose: b.purpose,
        attendees: b.attendees, rateBasis: b.rateBasis || 'hourly', date: sd.date, startTime: sd.time, endTime: ed.time, intakeData: b.intakeData || {},
        contactName: b.contactName, contactPhone: b.contactPhone, feeCategoryId: b.feeCategoryId, specialEvent: b.specialEvent, applicationFeePaid: b.applicationFeePaid, insuranceMeets: b.insuranceMeets,
        setupTimeAllowed: b.setupTimeAllowed, status: b.status, seriesId: b.seriesId, seriesNumber: b.seriesNumber, seriesSeq: b.seriesSeq,
        concessionPct: b.concessionPct ?? '', hireFeeOverride: b.feeOverride ?? '', discountReason: b.discountReason ?? '' });
    /* The server's own message is kept: 'Could not load the booking to edit'
       was a generic replacement that told the officer nothing about whether it
       was a refusal, a deleted booking or a network failure. The form below
       stays blank either way, so the sentence says not to save it. */
    }).catch((e: any) => setErr(`This booking could not be loaded, so the form below is blank rather than showing what was saved. Close it rather than saving. ${String(e?.message || e)}`));
  }, [editId]);
  // The venue's tentative-hold policy. Swallowed before, so a failed load simply
  // stopped the form mentioning the hold period at all.
  useEffect(() => { if (f.venueId) api.venueTentativePolicy(f.venueId).then(setPolicy).catch((e: any) => { setPolicy(null); setErr(String(e.message || e)); }); else setPolicy(null); }, [f.venueId]);
  // The venue's own answer for the chosen date — asked for rather than derived, so
  // this form and the booking endpoint can never disagree about opening hours.
  useEffect(() => {
    if (!f.venueId || !f.date) { setDayHours(null); return; }
    let live = true;
    api.venueOpenings(f.venueId, f.date, f.date)
      .then((r: any) => { if (live) setDayHours((r?.days || [])[0] || null); })
      // Deliberately silent: this only draws the "Open 9am to 5pm on this date"
      // hint. The server validates the booking against the venue's hours on save
      // and answers with the override prompt, so a missing hint cannot let a
      // booking through that the hours would refuse.
      .catch(() => { if (live) setDayHours(null); });
    return () => { live = false; };
  }, [f.venueId, f.date]);
  // The venue's own booking questions. Swallowed before, so a failed load hid
  // the venue's required fields and the booking was taken without them.
  useEffect(() => { if (f.venueId) api.venueFields(f.venueId).then((r) => setFields((r || []).filter((fld: any) => fld.fieldKey !== 'event_type'))).catch((e: any) => { setFields([]); setErr(String(e.message || e)); }); else setFields([]); }, [f.venueId]);
  useEffect(() => {
    if (f.venueId && startAt && endAt && new Date(endAt) > new Date(startAt)) {
      /* These two are the clash check and the price. Both were swallowed, so a
         failed call quietly removed the "this slot is taken" warning and the fee
         breakdown at once, and the officer went on to book and quote from a
         screen that showed neither. Both now say so. */
      api.venueAvailability(f.venueId, startAt, endAt, isEdit ? f.id : undefined).then((r) => { setAvail(r); }).catch((e: any) => { setAvail(null); setErr(`Availability could not be checked for this time, so no clash warning is shown below. ${String(e.message || e)}`); });
      api.venueCostsPreview({ venueId: f.venueId, rateBasis: f.rateBasis, startAt, endAt, feeCategoryId: f.feeCategoryId || undefined, applicationFeePaid: f.applicationFeePaid === true, insuranceMeets: f.insuranceMeets === true, concessionPct: f.concessionPct || undefined, hireFeeOverride: f.hireFeeOverride || undefined, discountReason: f.discountReason || undefined, recurrence: !isEdit ? buildRecurrence() : undefined }).then(setCosts).catch((e: any) => { setCosts(null); setErr(`The fee breakdown could not be calculated, so no price is shown below. ${String(e.message || e)}`); });
    } else { setAvail(null); setCosts(null); }
  }, [f.venueId, startAt, endAt, f.rateBasis, f.feeCategoryId, f.applicationFeePaid, f.insuranceMeets, f.concessionPct, f.hireFeeOverride, f.discountReason, rep.on, rep.frequency, rep.times, rep.days.join(','), rep.endMode, rep.until, rep.removeDates.join(','), rep.addDates.join(',')]);
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  const setField = (k: string, v: any) => setF((p: any) => ({ ...p, intakeData: { ...p.intakeData, [k]: v } }));
  const venue = venues.find((v) => v.id === f.venueId);
  /* Build 39: when the chosen time clashes, offer the free times of the same length that day,
     nearest first. */
  useEffect(() => {
    if (!avail || avail.available || !f.venueId || !f.date || !startAt || !endAt) { setAlts(null); return; }
    const mins = Math.round((new Date(endAt).getTime() - new Date(startAt).getTime()) / 60000);
    if (!(mins > 0)) { setAlts(null); return; }
    let live = true;
    api.venueTimes(f.venueId, f.date, mins, isEdit ? f.id : undefined).then((r: any) => {
      if (!live) return;
      const want = new Date(startAt).getTime();
      setAlts([...(r?.slots || [])].sort((a: any, b: any) => Math.abs(new Date(a.startAt).getTime() - want) - Math.abs(new Date(b.startAt).getTime() - want)).slice(0, 6)
        .sort((a: any, b: any) => (a.start < b.start ? -1 : 1)));
    }).catch(() => { if (live) setAlts([]); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [avail, f.venueId, f.date, startAt, endAt]);
  const toggleDay = (d: number) => setRep((r) => ({ ...r, days: r.days.includes(d) ? r.days.filter((x) => x !== d) : [...r.days, d].sort((a, b) => a - b) }));

  // Only bookable spaces are selectable (a master venue isn't itself bookable),
  // narrowed by the staff filter: name search, required facility, and — when the
  // attendee count is set — spaces big enough to hold them.
  const facilityOpts = Array.from(new Set(venues.map((v) => v.facilityType).filter(Boolean))).sort();
  const wantAttendees = Number(f.attendees) || 0;
  const bookableVenues = venues.filter((v) => v.isBookable !== false && (v.childCount || 0) === 0);
  const filteredVenues = bookableVenues.filter((v) => {
    if (vFilter.q && !`${v.name} ${v.parentName || ''} ${v.category || ''}`.toLowerCase().includes(vFilter.q.toLowerCase())) return false;
    if (vFilter.facility && v.facilityType !== vFilter.facility) return false;
    if (wantAttendees && v.capacity != null && Number(v.capacity) > 0 && Number(v.capacity) < wantAttendees) return false;
    /* Build 39: search by facility (amenity) and by the event type chosen above. A venue that
       names no event types takes any. */
    if (vFilter.amenity && !(Array.isArray(v.amenities) && v.amenities.includes(vFilter.amenity))) return false;
    if (f.eventType && Array.isArray(v.eventTypes) && v.eventTypes.length && !v.eventTypes.includes(f.eventType)) return false;
    return true;
  });
  // Keep the currently-selected venue visible even if it falls outside the filter.
  const venueOptions = venue && !filteredVenues.some((v) => v.id === venue.id) ? [venue, ...filteredVenues] : filteredVenues;
  /* ---- THE VENUE LIST, FROM THE KEYBOARD -------------------------------------
   * This list was a stack of `<div onMouseDown>` in a box 260 pixels tall that
   * scrolls, with nothing focusable in it and no tab stop of its own. A keyboard
   * user could see the first few venues of a council's register and reach none
   * of the rest, and could not choose any of them at all (WCAG 2.1.1, Level A).
   * The shared hook in a11y.ts gives it Down / Up / Enter / Escape, scrolls the
   * highlighted venue into view, and marks the box up as the combobox's list so
   * a screen reader is told which one is current. The mouse path is unchanged. */
  const pickVenue = (v: any) => { set('venueId', v.id); setVenueOpen(false); };
  const venueKeys = useSuggestionKeys(venueOptions, venueOpen, pickVenue, () => setVenueOpen(false));

  async function findSlots() {
    if (!f.venueId || !f.date) { setErr('Pick a venue and a date first, then find available times.'); return; }
    setSlotBusy(true); setErr(null);
    // When a booking is being moved it must not be treated as a clash with itself,
    // or the slot picker hides the times the save would actually accept.
    try {
      const r = await api.venueTimes(f.venueId, f.date, slotDur, isEdit ? f.id : undefined, buildRecurrence());
      setSlots(r?.slots || []);
      if (!(r?.slots || []).length && r?.reason) setErr(r.reason);
    }
    catch (e: any) { setErr(e.message || 'Could not load available times'); setSlots([]); }
    finally { setSlotBusy(false); }
  }
  function pickSlot(s: any) { setF((p: any) => ({ ...p, startTime: s.start, endTime: s.end })); setSlots(null); }

  function buildRecurrence() {
    if (!rep.on) return undefined;
    const r: any = { frequency: rep.frequency === 'fortnightly' ? 'weekly' : rep.frequency, interval: rep.frequency === 'fortnightly' ? 2 : 1 };
    if (rep.endMode === 'until' && /^\d{4}-\d{2}-\d{2}$/.test(rep.until)) r.until = rep.until;
    else r.count = Math.max(1, Math.min(Number(rep.times) || 1, 52));
    if (rep.removeDates.length) r.removeDates = rep.removeDates;
    if (rep.addDates.length) r.addDates = rep.addDates;
    if (r.frequency === 'weekly') r.daysOfWeek = rep.days.length ? rep.days : (startAt ? [new Date(startAt).getDay()] : []);
    return r;
  }

  async function save(tentative = false) {
    setBusy(true); setErr(null); setNote(null);
    try {
      if (isEdit) {
        await api.saveVenueBooking({ id: f.id, venueId: f.venueId, customerId: f.customerId, feeCategoryId: f.feeCategoryId || null,
          eventName: f.eventName, eventType: f.eventType, purpose: f.purpose, attendees: f.attendees, rateBasis: f.rateBasis, startAt, endAt,
          intakeData: f.intakeData, contactName: f.contactName, contactPhone: f.contactPhone,
          specialEvent: f.specialEvent, applicationFeePaid: f.applicationFeePaid, insuranceMeets: f.insuranceMeets, setupTimeAllowed: f.setupTimeAllowed,
          concessionPct: f.concessionPct || null, hireFeeOverride: f.hireFeeOverride || null, discountReason: f.discountReason || null,
          overrideHours: waiveHours || undefined, overrideReason: waiveHours && waiveReason ? waiveReason : undefined, overrideCapacity: f.overrideCapacity || undefined,
          applyTo: f.seriesId ? (applyScope || 'this') : undefined });
        onSaved(); return;
      }
      const recurrence = tentative ? undefined : buildRecurrence();
      const res: any = await api.saveVenueBooking({ venueId: f.venueId, customerId: f.customerId, feeCategoryId: f.feeCategoryId || undefined, eventName: f.eventName, eventType: f.eventType, purpose: f.purpose, attendees: f.attendees, rateBasis: f.rateBasis, startAt, endAt, intakeData: f.intakeData, contactName: f.contactName, contactPhone: f.contactPhone, specialEvent: f.specialEvent, applicationFeePaid: f.applicationFeePaid, insuranceMeets: f.insuranceMeets, concessionPct: f.concessionPct || undefined, hireFeeOverride: f.hireFeeOverride || undefined, discountReason: f.discountReason || undefined, tentative, recurrence, overrideCapacity: f.overrideCapacity || undefined, overrideNotice: waiveNotice || undefined, overrideHours: waiveHours || undefined, overrideReason: (waiveNotice || waiveHours) && waiveReason ? waiveReason : undefined });
      if (tentative) { onSaved(); return; }
      const bookings: any[] = recurrence ? (res.booked || []) : [res];
      const skipped = recurrence ? (res.skipped?.length || 0) : 0;
      // "Make booking" → approve so the invoice is raised and it's ready to pay/confirm.
      /* The approval is a WRITE, and it used to be swallowed: a booking whose
         approval was refused stayed pending while the next screen said it had
         been "created and confirmed", and on the no-customer path the drawer
         simply closed with nothing said. The refusals are counted and the first
         message the server sent is kept, so neither outcome is reported as a
         confirmation. */
      let approveFailed = 0; let approveMsg = '';
      for (const b of bookings) { try { await api.venueApprove(b.id, {}); } catch (ae: any) { approveFailed++; if (!approveMsg) approveMsg = String(ae?.message || ae); } }
      const notConfirmed = approveFailed
        ? `${approveFailed} of ${bookings.length} booking${bookings.length === 1 ? '' : 's'} could not be confirmed and ${approveFailed === 1 ? 'is' : 'are'} still pending, so no invoice has been raised for ${approveFailed === 1 ? 'it' : 'them'}. ${approveMsg}`.trim()
        : '';
      setApproveErr(notConfirmed || null);
      const first = bookings[0];
      if (first && f.customerId) {
        const finance = await api.venueBookingFinance(first.id).catch(() => null);
        setCreated({ ...first, seriesCount: recurrence ? bookings.length : 1, skipped });
        const ser = recurrence && bookings.length > 1 ? await api.venueSeries(first.id).catch(() => null) : null;
        setSeries(ser);
        setFin(finance); setPay({ method: 'card', amount: ser ? Number(ser.outstanding).toFixed(2) : finance?.invoice ? Number(finance.invoice.balance).toFixed(2) : '' });
        setPhase('payment');
      } else if (notConfirmed) {
        /* Nothing is closed on a refusal. The booking exists, so the drawer is
           not resubmitted; the officer reads what happened and closes it. */
        setErr(notConfirmed);
      } else {
        onSaved();
      }
    } catch (e: any) { setErr(e.message || 'Could not save'); } finally { setBusy(false); }
  }

  const startEnd = startAt && endAt && new Date(endAt) > new Date(startAt);
  const canSubmit = !busy && f.venueId && f.customerId != null && startEnd && (!avail || avail.available) && Number(f.attendees) > 0;
  const autoSurcharge = (pay.method === 'card' && surchargePct > 0 && (pay.surchargeAmount === '' || pay.surchargeAmount == null)) ? Math.round((Number(pay.amount || 0) * surchargePct / 100) * 100) / 100 : 0;
  const seriesSurcharge = series && pay.method === 'card' && surchargePct > 0 ? Math.round(Number(series.outstanding || 0) * surchargePct) / 100 : 0;
  async function takePayment() {
    setBusy(true); setErr(null);
    try {
      const dto: any = { amount: pay.amount !== '' && pay.amount != null ? Number(pay.amount) : undefined, method: pay.method, cardHolder: pay.cardHolder || f.customerName || undefined, surchargeAmount: pay.surchargeAmount ? Number(pay.surchargeAmount) : undefined };
      if (pay.method === 'card') Object.assign(dto, cardPayDto(pay));
      if (series) {
        // One charge for every date still owing; a receipt is written per date.
        const { amount: _a, surchargeAmount: _s, ...rest } = dto;
        await api.venueSeriesPayment(created.id, rest);
        setPaid(true);
        try { setSeries(await api.venueSeries(created.id)); setFin(await api.venueBookingFinance(created.id)); } catch { /* best effort */ }
        return;
      }
      await api.venueTakePayment(created.id, dto);
      // Stay on the success screen so staff can hand the customer their
      // confirmation/receipt PDF before finishing (matches the legacy flow).
      setPaid(true);
      try { setFin(await api.venueBookingFinance(created.id)); } catch { /* best effort */ }
    } catch (e: any) { setErr(e.message || 'Payment failed'); } finally { setBusy(false); }
  }

  // ---- Payment phase (inline after making the booking) ----------------------
  if (phase === 'payment' && created) {
    const inv = fin?.invoice;
    return (
      <Drawer title={`Booking ${created.seriesNumber || created.bookingNumber} — ${paid ? 'confirmation' : 'take payment'}`} onClose={onSaved} width={620}
        footer={paid
          ? <><button className="lg-btn--ghost" onClick={() => printBookingConfirmation(created.id)}>Download confirmation (PDF)</button><button className="lg-btn" onClick={onSaved}>Done</button></>
          : <><button className="lg-btn--ghost" onClick={() => printBookingConfirmation(created.id)}>Confirmation (PDF)</button><button className="lg-btn--ghost" onClick={onSaved}>Finish without payment</button>
          {/* LEFT DEAD DELIBERATELY, and none of the three halves is a required
              field. `!inv` is the invoice this booking raised, still being read
              back from the server — there is nothing to type and nowhere to put a
              cursor, and taking a payment before the amount owing has been read
              back is exactly the press that must not happen. `balance <= 0.005`
              makes the button's own label read "Process payment $0.00", which
              says what it is waiting for. And `cardReady(pay)` is the card panel
              below, whose own fields say what they still want. */}
          {series
            ? <button className="lg-btn" disabled={busy || Number(series.outstanding) <= 0.005 || (pay.method === 'card' && !cardReady(pay))} onClick={takePayment}>{busy ? 'Processing…' : `Process payment for the series ${fmtMoney(Number(series.outstanding) + seriesSurcharge)}`}</button>
            : <button className="lg-btn" title="The invoice for this booking is still being read back, so the amount owing is not known yet." disabled={busy || !inv || Number(inv.balance) <= 0.005 || (pay.method === 'card' && !cardReady(pay))} onClick={takePayment}>{busy ? 'Processing…' : `Process payment ${fmtMoney(Number(inv?.balance || 0) + autoSurcharge)}`}</button>}</>}>
        {err && <div className="lg-err" role="alert">{err}</div>}
        {approveErr && <div className="lg-err" role="alert">{approveErr}</div>}
        <div className={`lg-banner ${((paid)) ? 'lg-venue-workspace__div-i32--v1a' : ''}`} role="status">{paid ? '✓ Payment received — ' : ''}Booking <b>{created.seriesNumber || created.bookingNumber}</b> created{created.seriesCount > 1 ? ` — a series of ${created.seriesCount} occurrence${created.seriesCount === 1 ? '' : 's'}` : ''}{approveErr ? '.' : ' and confirmed.'}{created.skipped ? ` ${created.skipped} date(s) were skipped (already booked).` : ''}{paid ? ' Download the confirmation below to give to the customer.' : ''}</div>
        {series && <SeriesDatesSummary series={series} />}
        {series && !paid ? (<>
          <div className="lg-fw-700 lg-fs-base lg-venue-workspace__box-blue-750-spaced">Payment method</div>
          <div className="lg-flex lg-gap-2 lg-mb-3">
            {[['card', 'Credit Card'], ['cash', 'Cash']].map(([m, l]) => (
              <button key={m} type="button" onClick={() => setPay((p: any) => ({ ...p, method: m }))} className={`lg-pointer lg-fs-md lg-fw-600 lg-venue-workspace__btn-bordered-rounded ${(pay.method === m) ? 'lg-venue-workspace__button-i3--v1a' : 'lg-venue-workspace__button-i3--v1b'}`}>{l}</button>
            ))}
          </div>
          <div className="lg-hint">Every date of the series is paid in one {pay.method === 'card' ? 'card charge' : 'cash payment'} of {fmtMoney(Number(series.outstanding) + seriesSurcharge)}{seriesSurcharge > 0 ? `, including the ${surchargePct}% card surcharge of ${fmtMoney(seriesSurcharge)}` : ''}. A receipt is written against each date.{Number(series.bondAmount) > 0.005 ? ` The refundable bond of ${fmtMoney(series.bondAmount)} is held separately and is not part of this payment.` : ''}</div>
          {pay.method === 'card' && (
            <div className="lg-mt-3 lg-venue-workspace__box-bg-brand-wash-bordered">
              <div className="lg-fw-700 lg-fs-md lg-mb-1 lg-venue-workspace__box-blue-750">Credit card details</div>
              <CardFields v={pay} set={(patch) => setPay((p: any) => ({ ...p, ...patch }))} holderDefault={f.customerName} testMode={gwMode === 'simulator'} />
            </div>
          )}
        </>) : series ? null : paid ? (
          inv ? <div className="lg-flex lg-gap-5 lg-fs-md lg-venue-workspace__box-spaced"><span>Invoice <b>{inv.invoiceNumber}</b></span><span>Total <b>{fmtMoney(inv.total)}</b></span><span>Balance <b className={`${(Number(inv.balance) > 0.005) ? 'lg-venue-workspace__b-i4--v1a' : 'lg-venue-workspace__b-i4--v1b'}`}>{fmtMoney(inv.balance)}</b></span></div> : null
        ) : !inv ? <div className="lg-hint">No invoice to pay on this booking.</div> : (<>
          <div className="lg-flex lg-gap-5 lg-fs-md lg-venue-workspace__box-spaced-2"><span>Invoice <b>{inv.invoiceNumber}</b></span><span>Total <b>{fmtMoney(inv.total)}</b></span><span>Balance <b className={`${(Number(inv.balance) > 0.005) ? 'lg-venue-workspace__b-i5--v1a' : 'lg-venue-workspace__b-i5--v1b'}`}>{fmtMoney(inv.balance)}</b></span></div>
          <div className="lg-fw-700 lg-fs-base lg-mb-2 lg-venue-workspace__box-blue-750">Payment method</div>
          <div className="lg-flex lg-gap-2 lg-mb-3">
            {[['card', 'Credit Card'], ['cash', 'Cash']].map(([m, l]) => (
              <button key={m} type="button" onClick={() => setPay((p: any) => ({ ...p, method: m }))} className={`lg-pointer lg-fs-md lg-fw-600 lg-venue-workspace__btn-bordered-rounded ${(pay.method === m) ? 'lg-venue-workspace__button-i6--v1a' : 'lg-venue-workspace__button-i6--v1b'}`}>{l}</button>
            ))}
          </div>
          <div className="lg-venue-workspace__box-max-w220"><label className="lg-label">Amount</label><input className="lg-input" type="number" min={0} step="0.01" value={pay.amount ?? ''} onChange={(e) => setPay((p: any) => ({ ...p, amount: e.target.value }))} /></div>
          {pay.method === 'card' && (
            <div className="lg-mt-3 lg-venue-workspace__box-bg-brand-wash-bordered">
              <div className="lg-fw-700 lg-fs-md lg-mb-1 lg-venue-workspace__box-blue-750">Credit card details</div>
              <CardFields v={pay} set={(patch) => setPay((p: any) => ({ ...p, ...patch }))} holderDefault={f.customerName} testMode={gwMode === 'simulator'} />
            </div>
          )}
          {pay.method === 'card' && autoSurcharge > 0 && <div className="lg-hint">A {surchargePct}% credit-card surcharge of <b>{fmtMoney(autoSurcharge)}</b> applies — total charged {fmtMoney(Number(pay.amount || 0) + autoSurcharge)}.</div>}
          <div className="lg-hint">Card payments are processed through the BPOINT gateway. We store only the card type + last 4 digits — never the full number. Cash payments carry no surcharge.</div>
        </>)}
      </Drawer>
    );
  }

  // ---- Details phase --------------------------------------------------------
  /* Start and end times on the venue's own interval (crm-2026-11-05d): every
     15 minutes at a venue that takes 15-minute steps, every 30 elsewhere. The
     time already on the booking stays in the list even when it is off-step. */
  const stepMin = Math.max(5, Number(venue?.durationStepMinutes) || 30);
  const timeOpts = (() => {
    const out: string[] = [];
    for (let m = 0; m < 24 * 60; m += stepMin) out.push(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
    for (const t of [f.startTime, f.endTime]) if (t && !out.includes(t)) out.push(t);
    return out.sort();
  })();
  const minDurMin = Math.round((Number(venue?.minHours) || 0) * 60);
  const durOpts = (() => {
    const out: number[] = [];
    const lo = Math.max(stepMin, minDurMin || stepMin);
    for (let m = Math.ceil(lo / stepMin) * stepMin; m <= 12 * 60 && out.length < 48; m += stepMin) out.push(m);
    return out;
  })();
  const overCapacity = !!venue && Number(venue.capacity) > 0 && Number(f.attendees) > Number(venue.capacity);
  return (
    <Drawer guided={false} title={isEdit ? 'Edit booking details' : 'New venue booking'} onClose={onClose} width={760}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        {layout === 'guided' && <button type="button" className="lg-btn--ghost" title={bstep === 0 ? 'This is the first step.' : undefined} disabled={bstep === 0} onClick={() => setBstep(bstep - 1)}>‹ Back</button>}
        {layout === 'guided' && bstep < BOOKING_STEPS.length - 1 && <button type="button" className="lg-btn--ghost" onClick={() => setBstep(bstep + 1)}>Next ›</button>}
        {!isEdit && policy?.enabled && <button className="lg-btn--ghost lg-text-brand lg-venue-workspace__btn-border-color" disabled={!canSubmit} onClick={() => save(true)} title={`Held for ${policy.holdHours}h, then must be confirmed`}>{busy ? '…' : 'Place tentative hold'}</button>}
        <button className="lg-btn" disabled={!canSubmit} onClick={() => save(false)}>{busy ? 'Saving…' : isEdit ? 'Save changes' : 'Make booking'}</button></>}>
      {!isEdit && venue && Number(venue.minNoticeDays) > 0 && (
        <div className="lg-fs-md lg-mb-3 lg-venue-workspace__box-bg-grey-50-14-bordered">
          {venue.name} requires at least {venue.minNoticeDays} day{Number(venue.minNoticeDays) === 1 ? '' : 's'}’ notice.
        </div>
      )}
      {/* What the venue's hours are on the chosen day, from the server. Staff booking
          at the counter should see the rule before the refusal, not after it. */}
      {dayHours && (dayHours.openTime || !dayHours.bookable) && (
        <div className="lg-fs-md lg-mb-3 lg-venue-workspace__box-bg-brand-wash-bordered-2">
          {dayHours.openTime ? `Open ${dayHours.openTime}–${dayHours.closeTime} on this date.` : dayHours.reason}
        </div>
      )}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {/* Booking outside the hours is a decision, so it is offered as one — ticked,
          reasoned, and written to the booking's history. */}
      {err && /operating hours|is closed on/i.test(err) && (
        <div className="lg-mb-3 lg-venue-workspace__box-bg-grey-50-14-bordered-2">
          <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-fw-600 lg-pointer lg-venue-workspace__label-orange-700">
            <input type="checkbox" checked={waiveHours} onChange={(e) => setWaiveHours(e.target.checked)} /> Book outside operating hours
          </label>
          {waiveHours && <input className="lg-input lg-mt-2" placeholder="Reason (recorded on the booking)" value={waiveReason} onChange={(e) => setWaiveReason(e.target.value)} />}
          <div className={`lg-fs-sm lg-venue-workspace__box-amber-650-2 ${(waiveHours) ? 'lg-venue-workspace__div-i7--v1a' : 'lg-venue-workspace__div-i7--v1b'}`}>Tick, then press “{isEdit ? 'Save changes' : 'Make booking'}” again to book outside the venue's hours.</div>
        </div>
      )}
      {!isEdit && err && /notice/i.test(err) && (
        <div className="lg-mb-3 lg-venue-workspace__box-bg-grey-50-14-bordered-2">
          <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-fw-600 lg-pointer lg-venue-workspace__label-orange-700">
            <input type="checkbox" checked={waiveNotice} onChange={(e) => setWaiveNotice(e.target.checked)} /> Waive the notice period for this booking
          </label>
          {waiveNotice && <input className="lg-input lg-mt-2" placeholder="Reason (recorded on the booking)" value={waiveReason} onChange={(e) => setWaiveReason(e.target.value)} />}
          <div className={`lg-fs-sm lg-venue-workspace__box-amber-650-2 ${(waiveNotice) ? 'lg-venue-workspace__div-i8--v1a' : 'lg-venue-workspace__div-i8--v1b'}`}>Tick, then press “Make booking” again to override the minimum notice.</div>
        </div>
      )}
      {note && <div className="lg-banner" role="status">{note}</div>}
      {isEdit && f.seriesId && (
        <div className="lg-mb-3 lg-venue-workspace__box-bg-brand-wash-bordered-3">
          <div className="lg-fw-700 lg-fs-md lg-mb-2 lg-venue-workspace__box-blue-750">This booking repeats ({f.seriesNumber} · occurrence {f.seriesSeq}). Apply your changes to:</div>
          <div className="lg-flex lg-gap-2 lg-wrap">
            {([['this', 'This occurrence'], ['following', 'This & following'], ['all', 'All occurrences']] as Array<[typeof applyScope, string]>).map(([v, lbl]) => {
              const on = applyScope === v; return <button key={v} type="button" onClick={() => setApplyScope(v)} className={`lg-pointer lg-fs-md lg-fw-600 lg-venue-workspace__btn-bordered-rounded-2 ${(on) ? 'lg-venue-workspace__button-i9--v1a' : 'lg-venue-workspace__button-i9--v1b'}`}>{lbl}</button>;
            })}
          </div>
          {applyScope !== 'this' && <div className="lg-hint">Venue, hirer, fee, event details and the time-of-day apply across {applyScope === 'all' ? 'every occurrence' : 'this and later occurrences'} — each keeps its own date. Paid occurrences whose price would change are skipped.</div>}
        </div>
      )}
      {isEdit && <div className="lg-banner lg-mb-3" role="status">You can change the venue, hirer, fee tier, times and details. Changing the price re-issues the (unpaid) invoice; a booking with a payment must be refunded or rebooked to change its price.</div>}
      {/* Build 39 (Changes for Claude version 9): Guided steps or List. The hirer comes first,
          then the number of attendees and the event type, which narrow the venues offered; the
          date and time come after the venue so only its open dates and free times are offered;
          the concession and price adjustment sit with the price at the end. */}
      <div className="lg-flex lg-justify-end lg-mb-3">
        <div className="lg-flex lg-guided-form__toggle" role="group" aria-label="Layout">
          {([['guided', 'Guided steps'], ['list', 'List']] as const).map(([k, lbl]) => (
            <button key={k} type="button" aria-pressed={layout === k} onClick={() => setLayout(k)}
              className={`lg-pointer lg-fs-md lg-fw-600 lg-guided-form__toggle-btn${layout === k ? ' lg-guided-form__toggle-btn--on' : ''}`}>{lbl}</button>
          ))}
        </div>
      </div>
      {layout === 'guided' && <div className="lg-guided-form__bar lg-mb-4"><WizardStepper steps={BOOKING_STEPS.map((n, k) => ({ n, s: `Step ${k + 1} of ${BOOKING_STEPS.length}` }))} step={bstep} maxStep={BOOKING_STEPS.length - 1} onStep={setBstep} /></div>}
      {(layout === 'list' || bstep === 0) && <section aria-label="Hirer and venue">
        {layout === 'list' && <h3 className="lg-booking-section">Hirer and venue</h3>}
      {isEdit ? <><label className="lg-label">Hirer (customer)</label><Picker label={<></> as any} placeholder={f.customerName || 'Search customers…'} search={api.searchCustomers} value={f.customerName} onPick={(c) => setF((p: any) => ({ ...p, customerId: c?.id, customerName: c?.name }))} /></>
        : <Picker label={<>Hirer (customer) <span className="lg-req">*</span></> as any} placeholder="Search customers…" search={api.searchCustomers} value={f.customerName} onPick={(c) => setF((p: any) => ({ ...p, customerId: c?.id, customerName: c?.name }))} />}
      {feeCats.length > 0 && (<>
        <label className="lg-label">Hirer category (fee tier)</label>
        <select className="lg-input" value={f.feeCategoryId || ''} onChange={(e) => set('feeCategoryId', e.target.value)}><option value="">Venue default rate</option>{feeCats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
      </>)}
      <label className="lg-label">No of attendees <span className="lg-req">*</span></label><input className="lg-input" type="number" min={0} value={f.attendees || ''} onChange={(e) => set('attendees', Number(e.target.value))} aria-describedby={overCapacity ? 'vb-capacity' : undefined} />
      {overCapacity && (
        <div id="vb-capacity" role="alert" className="lg-fs-md lg-venue-workspace__box-bg-grey-50-2-bordered">
          {venue.name} holds up to {venue.capacity} people. Lower the number or choose a larger venue.
          <label className="lg-flex lg-gap-2 lg-items-center lg-mt-2 lg-venue-workspace__box-blue-750"><input type="checkbox" checked={!!f.overrideCapacity} onChange={(e) => set('overrideCapacity', e.target.checked)} /> Allow more than the venue's capacity for this booking</label>
        </div>
      )}

      {!(Number(f.attendees) > 0) && <div className="lg-hint">Enter the number of attendees. Only venues that hold them are offered.</div>}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-2"><label className="lg-label">Event name / subject</label><input className="lg-input" value={f.eventName || ''} onChange={(e) => set('eventName', e.target.value)} /></div>
        <div className="lg-flex-1"><label className="lg-label">Event type</label>
          <select className="lg-input" value={f.eventType || ''} onChange={(e) => set('eventType', e.target.value)}><option value="">Not set</option>{eventTypes.map((t) => <option key={t.id} value={t.name}>{t.name}</option>)}</select></div>
      </div>

      <label className="lg-label">Venue <span className="lg-req">*</span></label>
      {isEdit ? (
        <select className="lg-input" value={f.venueId || ''} onChange={(e) => set('venueId', e.target.value)}>
          <option value="">Select a venue…</option>
          {venues.map((v) => <option key={v.id} value={v.id}>{v.name}{v.parentName ? ` (${v.parentName})` : ''}{v.capacity ? ` · cap ${v.capacity}` : ''}</option>)}
        </select>
      ) : venue ? (
        <div>
        <div className="lg-flex lg-items-center lg-justify-between lg-venue-workspace__box-bg-brand-wash-bordered-4">
          <span className="lg-fs-base"><b>{venue.name}</b>{venue.parentName ? ` (${venue.parentName})` : ''}{venue.capacity ? ` · cap ${venue.capacity}` : ''}</span>
          <button className="lg-btn--sm" onClick={() => { set('venueId', ''); setVFilter((p) => ({ ...p, q: '' })); setVenueOpen(true); }}>Change</button>
        </div>
        {/* A WHOLE GROUND IS NOT HIRED, ONE OF ITS FIELDS IS (13 November staff
            testing). Opened on a master venue, the form said to book a
            sub-venue and offered no way to choose one. Its bookable spaces are
            listed here, one press each. */}
        {venue.isBookable === false && (
          <div className="lg-mt-2" role="group" aria-label={`Choose a space or field of ${venue.name}`}>
            <div className="lg-fs-md lg-mb-2">{venue.name} is booked one space or field at a time. Choose which one:</div>
            <div className="lg-flex lg-gap-2 lg-wrap">
              {venues.filter((v) => v.parentId === venue.id && v.isBookable !== false).map((v) => (
                <button key={v.id} type="button" className="lg-btn--ghost" onClick={() => set('venueId', v.id)}>{v.name}{v.capacity ? ` · cap ${v.capacity}` : ''}</button>
              ))}
              {venues.filter((v) => v.parentId === venue.id && v.isBookable !== false).length === 0 && <span className="lg-text-muted lg-fs-md">It has no bookable spaces yet. Add one under Venue Masters &amp; Fields.</span>}
            </div>
          </div>
        )}
        </div>
      ) : (
        // A single combobox: typing filters and shows matching venues right here to
        // click — no more "type in one box, then pick again in a separate dropdown".
        <div className="lg-venue-workspace__box-relative">
          <div className="lg-flex lg-gap-2 lg-wrap">
            <input className="lg-input lg-flex-2 lg-mb-0 lg-venue-workspace__input-i10" placeholder="Start typing a venue or field name…" value={vFilter.q}
              {...venueKeys.inputProps}
              onChange={(e) => { setVFilter((p) => ({ ...p, q: e.target.value })); setVenueOpen(true); }}
              onFocus={() => setVenueOpen(true)} onBlur={() => setTimeout(() => setVenueOpen(false), 160)} />
            {facilityOpts.length > 0 && (
              /* The venue combobox is an input and a chooser side by side under
                  one "Venue" label. The label pass in a11y.ts gives the label to
                  the INPUT, correctly, and the chooser beside it was then left
                  with no name at all: Chromium announced "combo box". Named for
                  what it narrows, in the words of its own first option. */
              <select aria-label="Narrow the venues to one facility type" className="lg-input lg-flex-1 lg-mb-0 lg-venue-workspace__select-i11" value={vFilter.facility} onChange={(e) => { setVFilter((p) => ({ ...p, facility: e.target.value })); setVenueOpen(true); }}>
                <option value="">Any facility</option>{facilityOpts.map((ft) => <option key={ft} value={ft}>{ft}</option>)}
              </select>
            )}
            {/* Build 39: search by the facilities a venue has. */}
            <select aria-label="Narrow the venues to those with this facility" className="lg-input lg-flex-1 lg-mb-0 lg-venue-workspace__select-i11" value={vFilter.amenity} onChange={(e) => { setVFilter((p) => ({ ...p, amenity: e.target.value })); setVenueOpen(true); }}>
              <option value="">With any facilities</option>{AMENITIES.map((a) => <option key={a.key} value={a.key}>{a.label}</option>)}
            </select>
          </div>
          {/* The listbox holds options and nothing else: the "nothing matched"
              line is drawn in a plain box of its own, because a listbox with a
              run of prose in it is not a listbox. */}
          {venueOpen && venueOptions.length === 0 && (
            <FloatList className="lg-venue-workspace__floatlist-i42">
              <div className="lg-text-muted lg-fs-md lg-venue-workspace__box-padded-2">No bookable spaces match{vFilter.facility ? ` the “${vFilter.facility}” filter` : ''}{wantAttendees ? ` for ${wantAttendees}+ attendees` : ''}.</div>
            </FloatList>
          )}
          {venueOpen && venueOptions.length > 0 && (
            <FloatList {...venueKeys.listProps} aria-label="Matching venues"
              className="lg-venue-workspace__floatlist-i43" maxHeight={260}>
              {venueOptions.map((v, i) => (
                <div key={v.id} {...venueKeys.optionProps(i)}
                  className={`lg-menu-item lg-block lg-menu-item--option${i === venueKeys.active ? ' lg-menu-item--active' : ''}`}
                  onMouseDown={() => pickVenue(v)}>
                  <div className="lg-fs-md"><b>{v.name}</b>{v.parentName ? <span className="lg-text-muted lg-fw-400"> · {v.parentName}</span> : ''}</div>
                  <div className="lg-fs-sm lg-text-muted">{[v.facilityType || v.category, v.capacity ? `cap ${v.capacity}` : '', v.hourlyRate != null ? `${fmtMoney(v.hourlyRate)}/hr` : ''].filter(Boolean).join('  ·  ')}</div>
                </div>
              ))}
            </FloatList>
          )}
        </div>
      )}
      {!isEdit && !venue && wantAttendees > 0 && <div className="lg-hint">Showing spaces that seat at least {wantAttendees} (set by the number of attendees above).</div>}
      {venue && <div className="lg-hint">Rates: {fmtMoney(venue.hourlyRate)}/hr · {fmtMoney(venue.dailyRate)}/day · bond {fmtMoney(venue.bondAmount)}{venue.capacity ? ` · capacity ${venue.capacity}` : ''}{venue.facilityType ? ` · ${venue.facilityType}` : ''}</div>}
      </section>}
      {(layout === 'list' || bstep === 1) && <section aria-label="Date and time">
        {layout === 'list' && <h3 className="lg-booking-section">Date and time</h3>}
      {/* Clean date + start/end time */}
      <div className="lg-flex lg-gap-3">
        <div className="lg-venue-workspace__div-i12"><label className="lg-label">Date <span className="lg-req">*</span></label><DateInput className="lg-input" type="date" value={f.date || ''} onChange={(e) => set('date', e.target.value)} /></div>
        <div className="lg-flex-1"><label className="lg-label">Start <span className="lg-req">*</span></label><select className="lg-input" value={f.startTime} onChange={(e) => set('startTime', e.target.value)}>{timeOpts.map((t) => <option key={t} value={t}>{t}</option>)}</select></div>
        <div className="lg-flex-1"><label className="lg-label">End <span className="lg-req">*</span></label><select className="lg-input" value={f.endTime} onChange={(e) => set('endTime', e.target.value)}>{timeOpts.map((t) => <option key={t} value={t}>{t}</option>)}</select></div>
      </div>
      {startEnd && <div className="lg-hint">Duration: {fmtHrs(startAt, endAt)}</div>}
      {avail && startEnd && <div className={`lg-fs-md lg-fw-600 lg-venue-workspace__box-spaced-3 ${(avail.available) ? 'lg-venue-workspace__div-i13--v1a' : 'lg-venue-workspace__div-i13--v1b'}`}>{avail.available ? '✓ Available for that time' : (() => { const c = avail.conflicts?.[0]; const w = c && c.venueId && c.venueId !== f.venueId ? ` on ${c.venueName}` : ''; return `✗ Clashes with booking ${c?.bookingNumber || 'another'}${w}`; })()}</div>}

      {alts && avail && !avail.available && (
        <div className="lg-mb-3 lg-venue-workspace__box-bg-page-bordered" role="status">
          <div className="lg-fs-md lg-fw-600 lg-mb-2">That time clashes. Free times of the same length on this day:</div>
          {alts.length ? <div className="lg-flex lg-gap-2 lg-wrap">{alts.map((a: any) => <button key={a.startAt} type="button" className="lg-btn--ghost" onClick={() => pickSlot(a)}>{a.start}–{a.end}</button>)}</div>
            : <div className="lg-hint">No free time of this length is left on this day. Try another date.</div>}
        </div>
      )}

      {/* Availability-slot picker — pick a duration and see the free start times on
          the chosen date, instead of guessing start/end and checking for clashes. */}
      {f.venueId && f.date && (
        <div className="lg-venue-workspace__box-bg-page-bordered">
          <div className="lg-flex lg-gap-2 lg-items-center lg-wrap">
            <span className="lg-fs-md lg-fw-600 lg-text-muted">Find available times for</span>
            {/* The words "Find available times for" are in a `<span>`, not a
                `<label>`, so nothing associated them and this chooser had no
                name. Named with the sentence it completes on screen. */}
            <select aria-label="Find available times for this long" className="lg-input lg-mb-0 lg-venue-workspace__select-w-auto" value={slotDur} onChange={(e) => setSlotDur(Number(e.target.value))}>
              {(durOpts.includes(slotDur) ? durOpts : [...durOpts, slotDur].sort((a, b) => a - b)).map((m) => <option key={m} value={m}>{fmtMinutes(m)}</option>)}
            </select>
            <button type="button" className="lg-btn--ghost lg-venue-workspace__btn-padded-2" disabled={slotBusy} onClick={findSlots}>{slotBusy ? 'Searching…' : 'Find times'}</button>
          </div>
          {slots && (slots.length ? (
            <div className="lg-flex lg-gap-2 lg-wrap lg-mt-2">
              {slots.map((s, i) => <button key={i} type="button" onClick={() => pickSlot(s)} className="lg-text-brand lg-pointer lg-fs-md lg-fw-600 lg-venue-workspace__btn-bg-white-bordered">{s.start}–{s.end}</button>)}
            </div>
          ) : <div className="lg-hint lg-mt-2" >No free {fmtMinutes(slotDur)} slots on this date{rep.on ? ' that are also free on every date of the series' : ''}. Try another date or duration.</div>)}
          {rep.on && <div className="lg-hint lg-mt-2" >With Repeat on, only the times that are free on every date of the series are offered.</div>}
          {minDurMin > 0 && <div className="lg-hint lg-mt-1" >{venue?.name} is booked for at least {fmtMinutes(minDurMin)}, in steps of {stepMin} minutes.</div>}
        </div>
      )}

      {/* Recurring — with a weekday picker for weekly */}
      {!isEdit && <label className="lg-label lg-flex lg-gap-2 lg-items-center lg-mt-3" ><input type="checkbox" checked={rep.on} onChange={(e) => setRep((r) => ({ ...r, on: e.target.checked }))} /> Repeat this booking</label>}
      {!isEdit && rep.on && (
        <div className="lg-venue-workspace__box-bg-page-bordered-2">
          <div className="lg-flex lg-gap-3 lg-items-end">
            <div className="lg-flex-1"><label className="lg-label">How often</label><select className="lg-input" value={rep.frequency} onChange={(e) => setRep((r) => ({ ...r, frequency: e.target.value }))}><option value="weekly">Weekly</option><option value="fortnightly">Fortnightly</option><option value="monthly">Monthly</option></select></div>
            <div className="lg-flex-1"><label className="lg-label" htmlFor="vb-rep-end">Ends</label>
              <select id="vb-rep-end" className="lg-input" value={rep.endMode} onChange={(e) => setRep((r) => ({ ...r, endMode: e.target.value as any }))}>
                <option value="count">After a number of times</option>
                <option value="until">On a date</option>
              </select></div>
            {rep.endMode === 'count'
              ? <div className="lg-flex-1"><label className="lg-label">Number of times</label><input className="lg-input" type="number" min={1} max={52} value={rep.times} onChange={(e) => setRep((r) => ({ ...r, times: e.target.value }))} /></div>
              : <div className="lg-flex-1"><label className="lg-label" htmlFor="vb-rep-until">End on</label><DateInput id="vb-rep-until" className="lg-input" type="date" value={rep.until} onChange={(e: any) => setRep((r) => ({ ...r, until: e.target.value }))} /></div>}
          </div>
          {(rep.frequency === 'weekly' || rep.frequency === 'fortnightly') && (
            <div className="lg-mt-2">
              <label className="lg-label">On these days</label>
              <div className="lg-flex lg-gap-2 lg-wrap">
                {DOW_PILLS.map(([d, lbl]) => { const on = rep.days.includes(d); return (
                  <button key={d} type="button" onClick={() => toggleDay(d)} className={`lg-pointer lg-fs-md lg-fw-600 lg-venue-workspace__btn-bordered-rounded-2 ${(on) ? 'lg-venue-workspace__button-i14--v1a' : 'lg-venue-workspace__button-i14--v1b'}`}>{lbl}</button>
                ); })}
              </div>
              <div className="lg-hint">Defaults to the booking’s own weekday if none are picked. Each date is availability-checked; clashes are skipped.</div>
            </div>
          )}
          {/* Build 39: vary the dates the rule gives. Remove a date from the list below the
              price, or add one here; the price is worked out on the dates finally chosen. */}
          <div className="lg-mt-3">
            <label className="lg-label" htmlFor="vb-add-date">Add a date to the series</label>
            <div className="lg-flex lg-gap-2 lg-items-center">
              <DateInput id="vb-add-date" className="lg-input lg-m-0 lg-venue-workspace__div-i12" type="date" value={addDate} onChange={(e: any) => setAddDate(e.target.value)} />
              <button type="button" className="lg-btn--ghost" title={addDate ? 'Add this date' : 'Choose a date first'} disabled={addDate === ''} onClick={() => { setRep((r) => ({ ...r, addDates: Array.from(new Set([...r.addDates, addDate])).sort(), removeDates: r.removeDates.filter((d) => d !== addDate) })); setAddDate(''); }}>Add date</button>
            </div>
            {(rep.removeDates.length > 0 || rep.addDates.length > 0) && <div className="lg-hint">
              {rep.addDates.length > 0 && <>Added: {rep.addDates.map(fmtDate).join(', ')}. </>}
              {rep.removeDates.length > 0 && <>Removed: {rep.removeDates.map(fmtDate).join(', ')}. </>}
              <button type="button" className="lg-btn--ghost lg-fs-sm" onClick={() => setRep((r) => ({ ...r, addDates: [], removeDates: [] }))}>Undo these changes</button>
            </div>}
          </div>
        </div>
      )}
      {policy?.enabled && !rep.on && <div className="lg-fs-md lg-text-brand lg-venue-workspace__box-bg-brand-wash-bordered-5">You can place a <b>tentative hold</b> instead — it reserves this slot for <b>{policy.holdHours} hour{Number(policy.holdHours) === 1 ? '' : 's'}</b>, after which it must be confirmed or released.</div>}

      </section>}
      {(layout === 'list' || bstep === 2) && <section aria-label="Event details">
        {layout === 'list' && <h3 className="lg-booking-section">Event details</h3>}
      {/* Additional details — clean stacked rows */}
      {venue && (Number(venue.applicationFee) > 0 || venue.minPublicLiability != null) && (
        <div className="lg-mt-3">
          <div className="lg-fw-700 lg-fs-md lg-mb-1 lg-venue-workspace__box-blue-750">Additional details</div>
          <FieldRow label="Is this a special event?"><YesNoInput value={f.specialEvent} onChange={(v) => set('specialEvent', v === 'Yes')} /></FieldRow>
          {Number(venue.applicationFee) > 0 && <FieldRow label="Application fee already paid?" hint={`Fee ${fmtMoney(venue.applicationFee)}`}><YesNoInput value={f.applicationFeePaid} onChange={(v) => set('applicationFeePaid', v === 'Yes')} /></FieldRow>}
          {venue.minPublicLiability != null && <FieldRow label="Public-liability cover meets the minimum?" hint={`Minimum ${fmtMoney(venue.minPublicLiability)}`}><YesNoInput value={f.insuranceMeets} onChange={(v) => set('insuranceMeets', v === 'Yes')} /></FieldRow>}
        </div>
      )}

      {/* Custom fields — Yes/No ones as clean rows */}
      {fields.length > 0 && (
        <div className="lg-mt-3">
          {fields.map((fld) => (fld.fieldType === 'yesno' || fld.fieldType === 'checkbox')
            ? <FieldRow key={fld.id} label={<>{fld.label}{fld.isRequired && <span className="lg-req"> *</span>}</>} hint={fld.helpText}><YesNoInput value={f.intakeData[fld.fieldKey]} onChange={(v) => setField(fld.fieldKey, v)} /></FieldRow>
            : (
              <div key={fld.id}>
                <label className="lg-label">{fld.label} {fld.isRequired && <span className="lg-req">*</span>}</label>
                {fld.fieldType === 'select' ? <select className="lg-input" value={f.intakeData[fld.fieldKey] || ''} onChange={(e) => setField(fld.fieldKey, e.target.value)}><option value="">Not set</option>{(fld.options || '').split(',').map((o: string) => <option key={o} value={o.trim()}>{o.trim()}</option>)}</select>
                  : fld.fieldType === 'textarea' ? <textarea className="lg-input lg-venue-workspace__textarea-min-h50" value={f.intakeData[fld.fieldKey] || ''} onChange={(e) => setField(fld.fieldKey, e.target.value)} />
                    : <input className="lg-input" type={fld.fieldType === 'number' ? 'number' : fld.fieldType === 'date' ? 'date' : 'text'} value={f.intakeData[fld.fieldKey] || ''} onChange={(e) => setField(fld.fieldKey, e.target.value)} />}
                {fld.helpText && <div className="lg-hint">{fld.helpText}</div>}
              </div>
            ))}
        </div>
      )}

        {!(venue && (Number(venue.applicationFee) > 0 || venue.minPublicLiability != null)) && fields.length === 0 && <div className="lg-text-muted lg-fs-md">{venue ? 'This venue asks no further questions.' : 'Choose a venue first.'}</div>}
      </section>}
      {(layout === 'list' || bstep === 3) && <section aria-label="Price">
        {layout === 'list' && <h3 className="lg-booking-section">Price</h3>}
      {/* Concession / manual price adjustment (staff discretion) */}
      <details className="lg-mt-2 lg-venue-workspace__details-bordered-rounded">
        <summary className="lg-pointer lg-fs-md lg-fw-600 lg-text-muted lg-venue-workspace__summary-padded">Concession / price adjustment{(Number(f.concessionPct) > 0 || (f.hireFeeOverride !== '' && f.hireFeeOverride != null)) ? ' · applied' : ''}</summary>
        <div className="lg-pb-2">
          <div className="lg-flex lg-gap-3">
            <div className="lg-flex-1"><label className="lg-label">Concession %</label><input className="lg-input" type="number" min={0} max={100} step="0.01" placeholder="e.g. 50" value={f.concessionPct ?? ''} onChange={(e) => set('concessionPct', e.target.value)} disabled={f.hireFeeOverride !== '' && f.hireFeeOverride != null} /></div>
            <div className="lg-flex-1"><label className="lg-label">Or manual fee (hire+supervision)</label><input className="lg-input" type="number" min={0} step="0.01" placeholder="override $" value={f.hireFeeOverride ?? ''} onChange={(e) => set('hireFeeOverride', e.target.value)} disabled={Number(f.concessionPct) > 0} /></div>
          </div>
          <label className="lg-label">Reason</label>
          <input className="lg-input" value={f.discountReason ?? ''} onChange={(e) => set('discountReason', e.target.value)} placeholder="e.g. Pensioner concession, community group, goodwill" />
          <div className="lg-hint">A concession % discounts the hire + supervision charge; a manual fee replaces it. Shown as its own line on the invoice and receipt.</div>
        </div>
      </details>
      {/* Itemised fee breakdown */}
      {costs && Array.isArray(costs.lines) && (
        <div className="lg-fs-md lg-venue-workspace__box-bg-brand-wash-bordered-6">
          <table className="lg-w-full lg-collapse">
            <thead><tr className="lg-text-muted"><th className="lg-text-left lg-fw-600 lg-venue-workspace__head-padded">Fee</th><th className="lg-text-right lg-fw-600">Qty</th><th className="lg-text-right lg-fw-600">Amount</th><th className="lg-text-right lg-fw-600">GST</th></tr></thead>
            <tbody>
              {costs.lines.map((l: any, i: number) => (<tr key={i}><td className="lg-venue-workspace__head-padded">{l.label}</td><td className="lg-text-right">{Number.isInteger(l.qty) ? l.qty : Number(l.qty).toFixed(2)}</td><td className="lg-text-right">{fmtMoney(l.amount)}</td><td className="lg-text-right">{l.gstApplies ? fmtMoney(l.gst) : '—'}</td></tr>))}
              <tr className="lg-fw-700 lg-venue-workspace__row-rule-top"><td className="lg-venue-workspace__head-padded">Total fee</td><td /><td className="lg-text-right">{fmtMoney(costs.grandTotal)}</td><td className="lg-text-right">{fmtMoney(costs.totalGst)}</td></tr>
              {/* WHY THE PAYMENT IS LESS THAN THE TOTAL (13 November staff
                  testing: $578.75 here, then "Process payment $478.75"). The
                  bond is in the total because the hirer hands it over, but it
                  is held, not charged, so the card payment is the fees alone.
                  Both are said here, so the next screen's figure is one the
                  officer has already seen. */}
              {Number(costs.bondAmount) > 0.005 && <tr><td className="lg-venue-workspace__head-padded">Less the refundable bond (held, not charged)</td><td /><td className="lg-text-right">-{fmtMoney(costs.bondAmount)}</td><td /></tr>}
              {Number(costs.bondAmount) > 0.005 && <tr className="lg-fw-700"><td className="lg-venue-workspace__head-padded">Payable for the booking</td><td /><td className="lg-text-right">{fmtMoney(Number(costs.grandTotal) - Number(costs.bondAmount))}</td><td /></tr>}
            </tbody>
          </table>
          {costs.series && <div className="lg-hint">For the whole series: {costs.count} date{costs.count === 1 ? '' : 's'} × {Number(costs.hoursEach).toFixed(2).replace(/\.00$/, '')} hours = {Number(costs.hours).toFixed(2).replace(/\.00$/, '')} hours. One-off fees (bond, application, insurance) are on the first date only.</div>}
          {costs.series && <SeriesDates occurrences={costs.occurrences} actions={isEdit ? undefined : (o: any) => <button type="button" className="lg-btn--ghost lg-fs-sm" title="Take this date out of the series" onClick={() => { const d = localYmd(o.startAt); setRep((r) => ({ ...r, removeDates: Array.from(new Set([...r.removeDates, d])).sort(), addDates: r.addDates.filter((x) => x !== d) })); }}>Remove</button>} />}
        </div>
      )}
        {!costs && <div className="lg-text-muted lg-fs-md lg-mt-2">The price is shown once a venue, date and time are chosen.</div>}
      </section>}
    </Drawer>
  );
}

export function BookingView({ id, canEdit, onClose, onChanged, initialTab, onEdit, onOpenCustomer }: { id: string; canEdit: boolean; onClose: () => void; onChanged: () => void; initialTab?: 'details' | 'fees' | 'payments'; onEdit?: (id: string) => void; onOpenCustomer?: ((id: string) => void) | null }) {
  const [b, setB] = useState<any>(null); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const [fin, setFin] = useState<any>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  // Both swallowed before: a failed load left the drawer on "Loading…" for ever
  // and the fees tab blank, with nothing saying the booking had not been read.
  const load = () => {
    api.venueBooking(id).then((r) => { setErr(null); setB(r); }).catch((e: any) => setErr(String(e.message || e)));
    api.venueBookingFinance(id).then(setFin).catch((e: any) => { setFin(null); setErr(String(e.message || e)); });
  };
  useEffect(() => { load(); }, [id]);
  async function act(fn: () => Promise<any>) { setBusy(true); setErr(null); try { await fn(); load(); onChanged(); } catch (e: any) { setErr(e.message); } finally { setBusy(false); } }
  if (!b) return <Drawer title="Booking" onClose={onClose}><div className="lg-text-muted">Loading…</div></Drawer>;
  return (
    <Drawer title={`Booking ${b.bookingNumber || ''}`} subtitle={<span className="lg-ml-2"><Badge status={b.status} /></span>} onClose={onClose} width={620}
      footer={canEdit ? <div className="lg-flex lg-gap-2 lg-wrap">
        {b.status === 'tentative' && <button className="lg-btn lg-venue-workspace__btn-bg-brand" disabled={busy} onClick={() => act(() => api.venueConfirmHold(id))}>Confirm hold</button>}
        {b.status === 'requested' && <><button className="lg-btn" disabled={busy} onClick={() => act(() => api.venueApprove(id, {}))}>Approve</button><button className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.venueDecline(id, { notes: 'Declined' }))}>Decline</button></>}
        {b.status === 'approved' && <button className="lg-btn" disabled={busy} onClick={() => act(() => api.venueConfirm(id))}>Confirm</button>}
        {(b.status === 'approved' || b.status === 'confirmed') && <><button className="lg-btn" disabled={busy} onClick={() => act(() => api.venueComplete(id, {}))}>Complete (refund bond)</button><button className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.venueComplete(id, { forfeitBond: true }))}>Complete — forfeit bond</button></>}
        {onEdit && !['completed', 'cancelled', 'declined'].includes(b.status) && <button className="lg-btn--ghost" disabled={busy} onClick={() => { onEdit(id); onClose(); }}>Edit booking</button>}
        {['requested', 'approved', 'confirmed'].includes(b.status) && <button className="lg-btn--ghost lg-venue-workspace__btn-red-550" disabled={busy} onClick={() => setCancelOpen(true)}>Cancel</button>}
        <button className="lg-btn--ghost" onClick={() => printBookingConfirmation(id)}>Confirmation (PDF)</button>
      </div> : <div className="lg-flex lg-gap-2"><button className="lg-btn--ghost" onClick={() => printBookingConfirmation(id)}>Confirmation (PDF)</button></div>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {b.status === 'tentative' && <HoldBanner expiresAt={b.holdExpiresAt} />}
      <Row k="Venue" v={b.venue} /><Row k="Event" v={b.eventName} />{b.eventType && <Row k="Event type" v={b.eventType} />}<Row k="Hirer" v={<CustomerNameLink id={b.customerId} name={b.customer} onOpen={onOpenCustomer || null} />} />
      <Row k="Start" v={fmtDateTime(b.startAt)} /><Row k="End" v={fmtDateTime(b.endAt)} /><Row k="Attendees" v={b.attendees} />
      {b.feeCategoryName && <Row k="Fee category" v={b.feeCategoryName} />}
      {b.durationMinutes != null && <Row k="Duration" v={`${(b.durationMinutes / 60)} hr`} />}
      {b.setupTimeAllowed != null && <Row k="Setup/packdown time" v={b.setupTimeAllowed ? 'Yes' : 'No'} />}
      {b.specialEvent != null && <Row k="Special event" v={b.specialEvent ? 'Yes' : 'No'} />}
      <BookingFeeTable b={b} />
      <Row k="Bond" v={`${fmtMoney(b.bondAmount)} — ${BOND[b.bondStatus] || 'not held'}`} />
      {b.applicationFeePaid != null && <Row k="Application fee already paid?" v={b.applicationFeePaid ? 'Yes' : 'No'} />}
      {b.insuranceMeets != null && <Row k="Public-liability cover meets minimum?" v={b.insuranceMeets ? 'Yes' : 'No'} />}
      {b.insuranceDocName && <Row k="Insurance certificate" v={b.insuranceDocName} />}
      {b.paymentOption && <Row k="Payment option" v={b.paymentOption === 'within_2h' ? 'Pay within 2 hours' : 'Pay now'} />}
      {b.paymentOption === 'within_2h' && b.payBy && b.status !== 'completed' && <Row k="Pay by" v={fmtDateTime(b.payBy)} />}
      {b.conditions && <Row k="Conditions" v={b.conditions} />}
      {b.decisionNotes && <Row k="Decision notes" v={b.decisionNotes} />}
      {b.seriesId && <SeriesPanel id={id} canEdit={canEdit} reloadKey={`${b.status}:${(fin?.payments || []).length}`} onChanged={() => { load(); onChanged(); }} />}
      {canEdit && <PaymentPanel bookingId={id} fin={fin} autoOpen={initialTab === 'payments'} onPaid={() => { load(); onChanged(); }} />}
      {/* THE SERVER DECIDES WHETHER FILING IS ALLOWED HERE. No `canEdit` is
          passed on: this component's own `canEdit` is the booking WORKFLOW's
          permission (approve, confirm, refund a bond), which is not the same
          question as "may this person put a document on the file", and passing
          it would be the client-side permission guess that made a rate
          assessment's file read-only for officers who could file all along. */}
      <div className="lg-mt-5 lg-pt-4 lg-venue-workspace__box-rule-top">
        <FileDocuments register="venue_booking" recordId={id} title="Documents on this booking" />
      </div>
      {/* Build 45 (FRM-05): a hire agreement or any letter from a template, by
          email, as a PDF, or sent for signature (the hirer, then the officer). */}
      {canEdit && <div className="lg-mt-5 lg-pt-4 lg-venue-workspace__box-rule-top">
        <h3 className="lg-group-head">Letters and agreements</h3>
        <SendLetter entity="venue_booking" recordId={id} onSent={() => load()} />
      </div>}
      <BookingHistory id={id} reloadKey={`${b.status}:${(fin?.payments || []).length}`} />
      {cancelOpen && <CancelBookingDialog id={id} onClose={() => setCancelOpen(false)} onDone={() => { setCancelOpen(false); load(); onChanged(); }} />}
    </Drawer>
  );
}

// The booking's activity trail — created / approved / confirmed / completed /
// cancelled, plus payments and refunds — so staff can see who did what and when.
function BookingHistory({ id, reloadKey }: { id: string; reloadKey?: any }) {
  const [items, setItems] = useState<any[] | null>(null);
  // Swallowed before: a failed load hid the whole History block, so the audit
  // trail of who approved, confirmed or cancelled simply was not there, and
  // nothing on screen distinguished that from a booking nobody had touched.
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.venueBookingHistory(id).then((r) => { setErr(null); setItems(r); }).catch((e: any) => { setErr(String(e.message || e)); setItems([]); }); }, [id, reloadKey]);
  if (err) return <div className="lg-mt-4 lg-pt-4 lg-venue-workspace__box-rule-top-2"><div className="lg-err" role="alert">The booking history could not be loaded. {err}</div></div>;
  if (!items || !items.length) return null;
  return (
    <div className="lg-mt-4 lg-pt-4 lg-venue-workspace__box-rule-top-2">
      <div className="lg-fw-700 lg-fs-base lg-mb-3 lg-venue-workspace__box-blue-750">History</div>
      {items.map((it) => (
        <div key={it.id} className="lg-flex lg-gap-3 lg-venue-workspace__box-rule-bottom-padded-3">
          <div className="lg-fs-sm lg-text-muted lg-shrink-0 lg-venue-workspace__box-w118">{fmtDateTime(it.at)}</div>
          <div>
            <div className="lg-fw-600 lg-fs-md">{it.eventType}</div>
            <div className="lg-fs-md lg-text-muted">{it.actor || 'System'}{it.detail ? ` — ${it.detail}` : ''}</div>
          </div>
        </div>
      ))}
    </div>
  );
}

// Itemised fee breakdown for a booking (matches the resident's Payment screen):
// banded Venue Hire / Supervision fees, Application Fee, Public Liability Insurance
// Fee — each GST-inclusive with the GST component shown, plus a total. Fetches the
// same breakdown the resident saw so staff and resident always agree.
function BookingFeeTable({ b }: { b: any }) {
  const [bd, setBd] = useState<any>(null);
  /* Swallowed before, and the fallback is the damaging part: with no breakdown
     this component drops to a single "Hire fee" line from `b.hireFee`, so a
     failed load silently replaced the itemised, GST-shown figures the resident
     saw with a different, smaller-looking one. */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.venueBookingCosts(b.id).then((r) => { setErr(null); setBd(r); }).catch((e: any) => { setErr(String(e.message || e)); setBd(null); }); }, [b.id]);
  const rows: Array<{ label: string; qty: number | string; amount: number; gst: number; gstApplies: boolean }> =
    (bd?.lines || []).filter((l: any) => l.label !== 'Bond' && l.amount > 0)
      .map((l: any) => ({ label: l.label, qty: l.qty, amount: Number(l.amount), gst: Number(l.gst), gstApplies: l.gstApplies }));
  if (err) return <div className="lg-err" role="alert">The fee breakdown could not be loaded, so the itemised figures are not shown. {err}</div>;
  if (!rows.length) return <Row k="Hire fee" v={fmtMoney(b.hireFee)} />;
  const total = rows.reduce((s, r) => s + r.amount, 0);
  const totalGst = rows.reduce((s, r) => s + r.gst, 0);
  return (
    <div className="lg-venue-workspace__box-spaced">
      <table className="lg-w-full lg-collapse lg-venue-workspace__table-bordered-rounded">
        <thead><tr className="lg-venue-workspace__row-bg-brand-wash">
          <th className="lg-text-left lg-text-muted lg-fw-600 lg-fs-md lg-venue-workspace__head-rule-bottom-padded">Fee</th>
          <th className="lg-text-muted lg-fw-600 lg-fs-md lg-text-right lg-nowrap lg-venue-workspace__head-rule-bottom-padded">Qty</th>
          <th className="lg-text-muted lg-fw-600 lg-fs-md lg-text-right lg-nowrap lg-venue-workspace__head-rule-bottom-padded">Amount (inc. GST)</th>
          <th className="lg-text-muted lg-fw-600 lg-fs-md lg-text-right lg-nowrap lg-venue-workspace__head-rule-bottom-padded">GST</th>
        </tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              <td className="lg-text-left lg-fs-md lg-venue-workspace__head-rule-bottom-padded">{r.label}</td>
              <td className="lg-fs-md lg-text-right lg-nowrap lg-venue-workspace__head-rule-bottom-padded">{Number.isInteger(r.qty as number) ? r.qty : (r.qty as number).toFixed(2)}</td>
              <td className="lg-fs-md lg-text-right lg-nowrap lg-venue-workspace__head-rule-bottom-padded">{fmtMoney(r.amount)}</td>
              <td className="lg-fs-md lg-text-right lg-nowrap lg-venue-workspace__head-rule-bottom-padded">{r.gstApplies ? fmtMoney(r.gst) : '—'}</td>
            </tr>
          ))}
          <tr className="lg-fw-700">
            <td className="lg-text-left lg-fs-md lg-venue-workspace__cell-rule-bottom-padded">Total Fees</td>
            <td className="lg-fs-md lg-text-right lg-nowrap lg-venue-workspace__cell-rule-bottom-padded" />
            <td className="lg-fs-md lg-text-right lg-nowrap lg-venue-workspace__cell-rule-bottom-padded">{fmtMoney(total)}</td>
            <td className="lg-fs-md lg-text-right lg-nowrap lg-venue-workspace__cell-rule-bottom-padded">{fmtMoney(totalGst)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

// Staff take-payment against the booking's hire-fee invoice → AR + payments register + GL.
function PaymentPanel({ bookingId, fin, onPaid, autoOpen }: { bookingId: string; fin: any; onPaid: () => void; autoOpen?: boolean }) {
  const [open, setOpen] = useState(false);
  const [p, setP] = useState<any>({ method: 'card' });
  const [surchargePct, setSurchargePct] = useState(0); const [gwMode, setGwMode] = useState('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const inv = fin?.invoice; const payments: any[] = fin?.payments || [];
  const set = (k: string, v: any) => setP((s: any) => ({ ...s, [k]: v }));
  // The card surcharge and the gateway mode. Both swallowed before, so a failed
  // load silently quoted a card payment at a 0% surcharge.
  useEffect(() => { api.venueSettings().then((s) => setSurchargePct(Number(s?.cardSurchargePct || 0))).catch((e: any) => setErr(String(e.message || e))); api.paymentGateways().then((gs) => { const d = gs.find((g) => g.isDefault) || gs[0]; setGwMode(d?.mode || ''); }).catch((e: any) => setErr(String(e.message || e))); }, []);
  useEffect(() => { if (autoOpen && fin?.canTake && !open) { setOpen(true); set('amount', Number(fin.outstanding || (fin.invoice ? fin.invoice.balance : 0)).toFixed(2)); } /* eslint-disable-next-line */ }, [autoOpen, fin]);
  // The card surcharge that will auto-apply (unless staff type an explicit amount).
  const autoSurcharge = (p.method === 'card' && surchargePct > 0 && (p.surchargeAmount === '' || p.surchargeAmount == null))
    ? Math.round((Number(p.amount || 0) * surchargePct / 100) * 100) / 100 : 0;
  const [refOpen, setRefOpen] = useState(false); const [ref, setRef] = useState<any>({});
  async function take() {
    setBusy(true); setErr(null);
    try {
      const dto: any = { amount: p.amount !== '' && p.amount != null ? Number(p.amount) : undefined, method: p.method, cardHolder: p.cardHolder || undefined, gateway: p.gateway || undefined, surchargeAmount: p.surchargeAmount ? Number(p.surchargeAmount) : undefined, notes: p.notes || undefined };
      if (p.method === 'card') Object.assign(dto, cardPayDto(p));
      await api.venueTakePayment(bookingId, dto);
      setOpen(false); setP({ method: 'card' }); onPaid();
    } catch (e: any) { setErr(e.message || 'Payment failed'); } finally { setBusy(false); }
  }
  async function doRefund() {
    setBusy(true); setErr(null);
    try {
      await api.venueRefund(bookingId, { amount: ref.amount !== '' && ref.amount != null ? Number(ref.amount) : undefined, reason: ref.reason || undefined });
      setRefOpen(false); setRef({}); onPaid();
    } catch (e: any) { setErr(e.message || 'Refund failed'); } finally { setBusy(false); }
  }
  if (!fin) return null;
  return (
    <div className="lg-mt-4 lg-pt-4 lg-venue-workspace__box-rule-top-2">
      <div className="lg-flex lg-items-center lg-justify-between">
        <div className="lg-fw-700 lg-fs-base lg-venue-workspace__box-blue-750">Payment</div>
        {fin.canTake && !open && <button className="lg-btn lg-fs-md lg-venue-workspace__btn-padded-3" onClick={() => { setOpen(true); set('amount', Number(fin.outstanding || (inv ? inv.balance : 0)).toFixed(2)); }}>Take payment</button>}
      </div>
      {!inv ? <div className="lg-hint">No hire-fee invoice yet — approve the booking to raise it.</div>
        : <div className="lg-flex lg-gap-5 lg-fs-md lg-venue-workspace__box-spaced">
            <span>Invoice <b>{inv.invoiceNumber}</b></span><span>Total <b>{fmtMoney(inv.total)}</b></span>
            <span>Paid <b>{fmtMoney(inv.paid)}</b></span><span>Balance <b className={`${(Number(inv.balance) > 0.005) ? 'lg-venue-workspace__b-i15--v1a' : 'lg-venue-workspace__b-i15--v1b'}`}>{fmtMoney(inv.balance)}</b></span>
          </div>}
      {fin.extraInvoice && fin.extraInvoice.status !== 'cancelled' && (
        <div className="lg-flex lg-gap-5 lg-fs-md lg-venue-workspace__box-bg-grey-25-4-bordered-2">
          <span>Amendment invoice <b>{fin.extraInvoice.invoiceNumber}</b></span><span>Extra <b>{fmtMoney(fin.extraInvoice.total)}</b></span><span>Balance <b>{fmtMoney(fin.extraInvoice.balance)}</b></span>
        </div>
      )}
      {open && (
        <div className="lg-p-4 lg-mt-2 lg-venue-workspace__box-bg-brand-wash-bordered-7">
          {err && <div className="lg-err" role="alert">{err}</div>}
          <div className="lg-flex lg-gap-3">
            <div className="lg-flex-1"><label className="lg-label">Amount</label><input className="lg-input" type="number" min={0} step="0.01" value={p.amount ?? ''} onChange={(e) => set('amount', e.target.value)} /></div>
            <div className="lg-flex-1"><label className="lg-label">Method</label>
              <select className="lg-input" value={p.method} onChange={(e) => set('method', e.target.value)}>
                {['card', 'eftpos', 'cash', 'eft', 'bpay', 'cheque'].map((m) => <option key={m} value={m}>{m.toUpperCase()}</option>)}
              </select></div>
          </div>
          {p.method === 'card' ? (
            <div className="lg-mt-1 lg-venue-workspace__box-bg-white-bordered-2">
              <div className="lg-fw-700 lg-fs-md lg-mb-1 lg-venue-workspace__box-blue-750">Credit card details</div>
              <CardFields v={p} set={(patch) => setP((s: any) => ({ ...s, ...patch }))} holderDefault={p.cardHolder} testMode={gwMode === 'simulator'} />
              <div className="lg-mt-2"><label className="lg-label">Surcharge <span className="lg-text-muted lg-fw-400">(optional — auto {autoSurcharge > 0 ? fmtMoney(autoSurcharge) : ''})</span></label><input className="lg-input lg-venue-workspace__input-max-w160" type="number" min={0} step="0.01" placeholder={autoSurcharge > 0 ? autoSurcharge.toFixed(2) : ''} value={p.surchargeAmount || ''} onChange={(e) => set('surchargeAmount', e.target.value)} /></div>
            </div>
          ) : (
            <div className="lg-flex lg-gap-3">
              <div className="lg-flex-1"><label className="lg-label">Reference <span className="lg-text-muted lg-fw-400">(optional)</span></label><input className="lg-input" value={p.bankReceipt || ''} onChange={(e) => set('bankReceipt', e.target.value)} /></div>
            </div>
          )}
          {p.method === 'card' && autoSurcharge > 0 && <div className="lg-hint">A {surchargePct}% credit-card surcharge of <b>{fmtMoney(autoSurcharge)}</b> applies automatically (total charged {fmtMoney(Number(p.amount || 0) + autoSurcharge)}). Type an amount to override.</div>}
          <label className="lg-label">Note <span className="lg-text-muted lg-fw-400">(optional)</span></label>
          <input className="lg-input" value={p.notes || ''} onChange={(e) => set('notes', e.target.value)} />
          <div className="lg-hint">Posts to the payments register, settles the AR invoice and the general ledger.</div>
          <div className="lg-flex lg-gap-2 lg-mt-3">
            <button className="lg-btn" disabled={busy || (p.method === 'card' && !cardReady(p))} onClick={take}>{busy ? 'Processing…' : 'Take payment'}</button>
            <button className="lg-btn--ghost" disabled={busy} onClick={() => { setOpen(false); setErr(null); }}>Cancel</button>
          </div>
        </div>
      )}
      {/* Refund */}
      {fin.canRefund && !open && (
        <div className="lg-mt-2">
          {!refOpen ? (
            <div className="lg-flex lg-items-center lg-gap-3 lg-fs-md">
              <span className="lg-text-muted">Refundable: <b>{fmtMoney(fin.refundableFee)}</b></span>
              <button className="lg-btn--ghost lg-fs-md lg-venue-workspace__btn-orange-650-padded" onClick={() => { setRefOpen(true); setRef({ amount: Number(fin.refundableFee).toFixed(2), reason: '' }); }}>↩ Refund</button>
            </div>
          ) : (
            <div className="lg-p-3 lg-venue-workspace__box-bg-grey-25-4-bordered-3">
              <div className="lg-fw-700 lg-fs-md lg-mb-2 lg-venue-workspace__box-orange-700-10">Refund the hirer</div>
              <div className="lg-flex lg-gap-3">
                <div className="lg-flex-1"><label className="lg-label">Amount <span className="lg-text-muted lg-fw-400">(max {fmtMoney(fin.refundableFee)})</span></label><input className="lg-input" type="number" min={0} step="0.01" max={fin.refundableFee} value={ref.amount ?? ''} onChange={(e) => setRef((r: any) => ({ ...r, amount: e.target.value }))} /></div>
                <div className="lg-flex-2"><label className="lg-label">Reason</label><input className="lg-input" value={ref.reason || ''} onChange={(e) => setRef((r: any) => ({ ...r, reason: e.target.value }))} placeholder="e.g. overpayment, goodwill, event cancelled" /></div>
              </div>
              <div className="lg-hint">Reverses the payment to the general ledger and records a refund receipt. Refunds back to the same card/method the hirer paid with.</div>
              <div className="lg-flex lg-gap-2 lg-mt-2">
                {/* LEFT DEAD DELIBERATELY: the button's own label is the reason.
                    With nothing entered it reads "Refund $0.00", which names the
                    amount it is waiting for in the words of the action itself. */}
                <button className="lg-btn lg-venue-workspace__btn-bg-orange-650" title="Enter a refund amount of more than nothing." disabled={busy || !(Number(ref.amount) > 0)} onClick={doRefund}>{busy ? 'Refunding…' : `Refund ${fmtMoney(Number(ref.amount) || 0)}`}</button>
                <button className="lg-btn--ghost" disabled={busy} onClick={() => { setRefOpen(false); setErr(null); }}>Cancel</button>
              </div>
            </div>
          )}
        </div>
      )}
      {payments.length > 0 && (
        <div className="lg-mt-3">
          {payments.map((t) => {
            const isRefund = t.action !== 'payment';
            return (
            <div key={t.id} className="lg-flex lg-gap-3 lg-items-center lg-fs-md lg-venue-workspace__box-rule-top-padded">
              <span className="lg-fw-600">{t.councilReceipt}</span>
              <span className={`lg-fs-xs lg-fw-700 ${(isRefund) ? 'lg-venue-workspace__span-i16--v1a' : 'lg-venue-workspace__span-i16--v1b'}`}>{isRefund ? (t.isBond ? 'BOND REFUND' : 'REFUND') : 'PAYMENT'}</span>
              <span className={`${(isRefund) ? 'lg-venue-workspace__span-i17--v1a' : 'lg-venue-workspace__span-i17--v1b'}`}>{fmtMoney(t.amount)}</span>
              <span className="lg-text-muted">{(t.method || '').toUpperCase()}{t.cardLast4 ? ` ••${t.cardLast4}` : ''}</span>
              <span className="lg-text-muted lg-ml-auto">{t.status}{t.processedOn ? ' · ' + fmtDateTime(t.processedOn) : ''}</span>
            </div>
          ); })}
        </div>
      )}
    </div>
  );
}
function Row({ k, v }: { k: string; v: any }) { return <div className="lg-flex lg-gap-3 lg-fs-base lg-venue-workspace__box-padded-3"><div className="lg-text-muted lg-venue-workspace__box-w130">{k}</div><div className="lg-flex-1 lg-fw-500">{v ?? '—'}</div></div>; }

// A Yes/No pair for a booking custom field (stores the string 'Yes' / 'No').
function YesNoInput({ value, onChange }: { value: any; onChange: (v: string) => void }) {
  const norm = value === true || value === 'Yes' ? 'Yes' : value === false || value === 'No' ? 'No' : '';
  return (
    <div className="lg-flex lg-gap-2">
      <button type="button" className={`lg-venue-workspace__button-i53 ${((norm === 'Yes')) ? 'lg-venue-workspace__button-i53--v1a' : 'lg-venue-workspace__button-i53--v1b'}`} onClick={() => onChange('Yes')}>Yes</button>
      <button type="button" className={`lg-venue-workspace__button-i53 ${((norm === 'No')) ? 'lg-venue-workspace__button-i59--v1a' : 'lg-venue-workspace__button-i59--v1b'}`} onClick={() => onChange('No')}>No</button>
    </div>
  );
}

// A live-ish countdown banner for a tentative hold.
function HoldBanner({ expiresAt }: { expiresAt: any }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(t); }, []);
  if (!expiresAt) return <div className="lg-mb-2 lg-fs-md lg-text-brand lg-venue-workspace__box-bg-brand-wash-bordered-8">Tentative hold — confirm it to make the booking firm.</div>;
  const ms = new Date(expiresAt).getTime() - now; const lapsed = ms <= 0;
  const hrs = Math.floor(Math.abs(ms) / 3600000); const mins = Math.floor((Math.abs(ms) % 3600000) / 60000);
  return (
    <div className={`lg-mb-2 lg-fs-md lg-venue-workspace__box-rounded-padded lg-venue-workspace__div-i18 ${(lapsed) ? 'lg-venue-workspace__div-i18--v1a' : 'lg-venue-workspace__div-i18--v1b'}`} style={cssVars({ '--lg-venue-workspace-i18-border': cssPx(`1px solid ${lapsed ? 'var(--lg-red-100)' : BRAND_EDGE}`) })}>
      {lapsed ? <><b>This hold has lapsed.</b> Confirming may fail if the slot was taken.</> : <><b>Tentative hold</b> — expires in {hrs > 0 ? `${hrs}h ` : ''}{mins}m ({fmtDateTime(expiresAt)}). Confirm to make it firm.</>}
    </div>
  );
}

// ---- Bookings Calendar (resource timeline + week + list) --------------------
const CAL_START = 6, CAL_END = 23;   // visible hours in the day timeline
const calStartOfDay = (d: Date) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const calAddDays = (d: Date, n: number) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const calStartOfWeek = (d: Date) => { const x = calStartOfDay(d); return calAddDays(x, -((x.getDay() + 6) % 7)); }; // Monday
// 24 hour, pinned. An undefined locale gives a US workstation 2:30 PM in the
// middle of an Australian booking sheet.
const hhmm = (d: any) => { const x = new Date(d); return isNaN(x.getTime()) ? '—' : `${String(x.getHours()).padStart(2, '0')}:${String(x.getMinutes()).padStart(2, '0')}`; };
const isoLocal = (d: Date) => { const p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };

function BookingsCalendar({ canEdit, onOpenCustomer }: { canEdit: boolean; onOpenCustomer: ((id: string) => void) | null }) {
  const [view, setView] = useState<'day' | 'week' | 'month' | 'list'>('day');
  const [anchor, setAnchor] = useState<Date>(() => calStartOfDay(new Date()));
  const [facilityType, setFacilityType] = useState(''); const [masterId, setMasterId] = useState('');
  const [ftypes, setFtypes] = useState<any[]>([]); const [masters, setMasters] = useState<any[]>([]);
  const [data, setData] = useState<any>(null); const [loading, setLoading] = useState(false);
  const [viewId, setViewId] = useState<string | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [create, setCreate] = useState<{ venueId: string; start: string; end: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);

  // The calendar's two filters. Both swallowed before, so a failed load left
  // "All venues" and "All types" as the only options with nothing said.
  useEffect(() => { api.venueVenueTypes().then((ts) => setFtypes((ts || []).filter((t: any) => !['Show all', 'Select all'].includes(t.name)))).catch((e: any) => setErr(String(e.message || e))); api.venueMasters().then(setMasters).catch((e: any) => setErr(String(e.message || e))); }, []);
  const range = () => {
    if (view === 'day') return { from: anchor, to: calAddDays(anchor, 1) };
    if (view === 'week') { const s = calStartOfWeek(anchor); return { from: s, to: calAddDays(s, 7) }; }
    if (view === 'month') { const s = calStartOfWeek(new Date(anchor.getFullYear(), anchor.getMonth(), 1)); return { from: s, to: calAddDays(s, 42) }; }
    return { from: calStartOfDay(anchor), to: calAddDays(anchor, 30) };
  };
  const load = () => {
    const { from, to } = range(); setLoading(true);
    api.venueCalendar({ from: from.toISOString(), to: to.toISOString(), facilityType: facilityType || undefined, masterId: masterId || undefined })
      .then((r) => { setErr(null); setData(r); }).catch((e: any) => { setErr(String(e.message || e)); setData(null); }).finally(() => setLoading(false));
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [view, anchor, facilityType, masterId]);

  const venues: any[] = data?.venues || [];
  /* Build 39: Month moves a month at a time and the Agenda 30 days at a time,
     so the Agenda pages back through past bookings as well as forward. */
  const step = view === 'week' ? 7 : view === 'list' ? 30 : 1;
  const move = (dir: number) => setAnchor((a) => view === 'month' ? new Date(a.getFullYear(), a.getMonth() + dir, 1)
    : calAddDays(view === 'week' ? calStartOfWeek(a) : a, dir * step));
  const unit = view === 'week' ? 'week' : view === 'month' ? 'month' : view === 'list' ? '30 days' : 'day';
  /* The week and list headings printed the day and the month and NO YEAR, so a
     week paged back to last September was indistinguishable from this one, and
     all three followed the workstation's locale rather than the council's. The
     weekday word stays (it is a day name, not a date); the date itself is now
     dd/mm/yyyy from the shared formatter. */
  const title = view === 'week'
    ? `Week of ${fmtDate(calStartOfWeek(anchor))}`
    : view === 'list' ? `30 days from ${fmtDate(anchor)}`
      : view === 'month' ? anchor.toLocaleDateString('en-AU', { month: 'long', year: 'numeric' })
      : `${anchor.toLocaleDateString(undefined, { weekday: 'long' })} ${fmtDate(anchor)}`;

  return (
    <div>
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-3 lg-wrap lg-items-center lg-mb-4">
        <div className="lg-flex lg-gap-1 lg-p-1 lg-venue-workspace__box-bg-brand-tint-rounded">
          {(['day', 'week', 'month', 'list'] as const).map((v) => (
            <button key={v} onClick={() => setView(v)} aria-pressed={view === v} className={`lg-fs-md lg-fw-600 lg-pointer lg-capitalize lg-venue-workspace__btn-borderless-rounded ${(view === v) ? 'lg-venue-workspace__button-i19--v1a' : 'lg-venue-workspace__button-i19--v1b'}`}>{v === 'list' ? 'agenda' : v}</button>
          ))}
        </div>
        <div className="lg-flex lg-gap-2 lg-items-center">
          {/* The two chevrons were the whole accessible name of these buttons:
              a screen reader read "single left pointing angle quotation mark,
              button" and nothing said what they moved. WCAG 4.1.2 Name, Role,
              Value, Level A. The name follows the view, because the same pair
              steps a day in day view and a week in week view. */}
          <button className="lg-btn--ghost lg-venue-workspace__btn-padded-2" aria-label={`Previous ${unit}`} title={`Previous ${unit}`} onClick={() => move(-1)}>‹</button>
          <button className="lg-btn--ghost lg-venue-workspace__btn-padded-2" onClick={() => setAnchor(calStartOfDay(new Date()))}>Today</button>
          <button className="lg-btn--ghost lg-venue-workspace__btn-padded-2" aria-label={`Next ${unit}`} title={`Next ${unit}`} onClick={() => move(1)}>›</button>
        </div>
        <div className="lg-fw-700 lg-fs-lg lg-text-ink lg-venue-workspace__div-i20">{title}</div>
        <div className="lg-flex-1" />
        {/* A booking can be made from the calendar in every view (13 November
            staff testing): this button, a free time in the day view, or the +
            in any day of the week view. */}
        {canEdit && <button type="button" className="lg-btn" onClick={() => setCreate({ venueId: '', start: '', end: '' })}>+ New booking</button>}
        <select aria-label="Filter by venue" className="lg-input lg-m-0 lg-venue-workspace__select-max-w170" value={masterId} onChange={(e) => { setMasterId(e.target.value); }}><option value="">All venues</option>{masters.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select>
        <select aria-label="Filter by facility type" className="lg-input lg-m-0 lg-venue-workspace__input-max-w160" value={facilityType} onChange={(e) => setFacilityType(e.target.value)}><option value="">All types</option>{ftypes.map((t) => <option key={t.id} value={t.name}>{t.name}</option>)}</select>
      </div>

      <Legend />

      {loading && !data ? <div className="lg-text-muted lg-mt-4">Loading…</div>
        : venues.length === 0 ? <div className="lg-text-muted lg-mt-4">No bookable spaces match these filters.</div>
          : view === 'day' ? <DayTimeline venues={venues} anchor={anchor} canEdit={canEdit} onOpen={setViewId} onCreate={setCreate} />
            : view === 'week' ? <WeekGrid venues={venues} anchor={anchor} onOpen={setViewId} onPickDay={(d) => { setAnchor(calStartOfDay(d)); setView('day'); }}
                onCreate={canEdit ? (venueId, d) => setCreate({ venueId, start: isoLocal(new Date(d.getTime() + 9 * 3600000)), end: isoLocal(new Date(d.getTime() + 10 * 3600000)) }) : undefined} />
              : view === 'month' ? <MonthGrid venues={venues} anchor={anchor} onOpen={setViewId} onPickDay={(d) => { setAnchor(calStartOfDay(d)); setView('day'); }} />
                : <AgendaList venues={venues} onOpen={setViewId} />}

      {viewId && <BookingView id={viewId} canEdit={canEdit} onClose={() => setViewId(null)} onChanged={load} onEdit={canEdit ? (bid) => setEditId(bid) : undefined} onOpenCustomer={onOpenCustomer} />}
      {editId && <BookingForm editId={editId} onClose={() => setEditId(null)} onSaved={() => { setEditId(null); load(); }} />}
      {create && <BookingForm initialVenueId={create.venueId} initialStart={create.start} initialEnd={create.end} onClose={() => setCreate(null)} onSaved={() => { setCreate(null); load(); }} />}
    </div>
  );
}

/* TENTATIVE MEANS NOT YET FIRM: a hold, or a booking that has not been paid
   for. Only holds were drawn dashed, so a calendar full of unpaid bookings
   looked as settled as one where every hirer had paid (testers, 6 November).
   A completed booking is never tentative, paid or not: it has happened. */
function isTentative(b: any) { return b.status === 'tentative' || (!!b.unpaid && b.status !== 'completed'); }
function Legend() {
  const keys = ['tentative', 'requested', 'approved', 'confirmed', 'completed'];
  return (
    <div className="lg-flex lg-gap-4 lg-wrap lg-items-center lg-fs-sm lg-text-muted lg-venue-workspace__box-spaced-4">
      {keys.map((k) => <span key={k} className="lg-inline-flex lg-gap-2 lg-items-center"><span className="lg-venue-workspace__text-w11-h11 lg-venue-workspace__span-i21" style={cssVars({ '--lg-venue-workspace-i21-background': cssPx(STATUS[k].c + '33'), '--lg-venue-workspace-i21-border': cssPx(`1.5px ${k === 'tentative' ? 'dashed' : 'solid'} ${STATUS[k].c}`) })} />{k === 'tentative' ? 'Tentative (a hold, or not paid yet)' : STATUS[k].l}</span>)}
      <span className="lg-inline-flex lg-gap-2 lg-items-center"><span className="lg-venue-workspace__text-w11-h11-3" />Available</span>
    </div>
  );
}

// Day view: venues as rows, hours across. Bookings positioned by time; open hours white, closed faint.
function DayTimeline({ venues, anchor, canEdit, onOpen, onCreate }: { venues: any[]; anchor: Date; canEdit: boolean; onOpen: (id: string) => void; onCreate: (c: { venueId: string; start: string; end: string }) => void }) {
  const HOURS = CAL_END - CAL_START; const PXH = 58; const LABEL = 172; const ROWH = 48;
  const dayStart = calStartOfDay(anchor).getTime();
  const wd = (anchor.getDay() + 6) % 7; // Monday=0
  const toX = (h: number) => (Math.max(CAL_START, Math.min(CAL_END, h)) - CAL_START) * PXH;
  const trackClick = (venue: any, e: any) => {
    if (!canEdit) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const hour = Math.floor(CAL_START + (e.clientX - rect.left) / PXH);
    const s = new Date(dayStart + hour * 3600000); const en = new Date(dayStart + (hour + 1) * 3600000);
    onCreate({ venueId: venue.id, start: isoLocal(s), end: isoLocal(en) });
  };
  return (
    <div className="lg-venue-workspace__box-bg-white-bordered-3">
      <div tabIndex={0} role="region" aria-label="Bookings timeline — scroll sideways for later in the day" className="lg-venue-workspace__box-scroll">
        <div className="lg-venue-workspace__div-i22" style={cssVars({ '--lg-venue-workspace-i22-min-width': cssPx(LABEL + HOURS * PXH) })}>
          {/* hour header */}
          <div className="lg-flex lg-venue-workspace__box-bg-brand-wash-rule-bottom">
            <div className="lg-shrink-0 lg-venue-workspace__box-w172-rule-right" />
            <div className="lg-venue-workspace__box-h30-relative">
              {Array.from({ length: HOURS + 1 }, (_, i) => CAL_START + i).map((h) => (
                <div key={h} className="lg-fs-xs lg-text-muted lg-pt-2 lg-venue-workspace__box-absolute-top lg-venue-workspace__div-i23" style={cssVars({ '--lg-venue-workspace-i23-left': cssPx((h - CAL_START) * PXH) })}>{h % 12 === 0 ? 12 : h % 12}{h < 12 ? 'a' : 'p'}</div>
              ))}
            </div>
          </div>
          {venues.map((v) => {
            const oh = (v.hours || []).find((x: any) => x.dayOfWeek === wd && !x.isClosed);
            const openA = oh ? Math.max(CAL_START, parseInt((oh.openTime || '00:00').slice(0, 2), 10)) : CAL_START;
            const closeB = oh ? Math.min(CAL_END, parseInt((oh.closeTime || '23:00').slice(0, 2), 10)) : CAL_END;
            return (
              <div key={v.id} className="lg-flex lg-venue-workspace__box-min-h48-rule-bottom">
                {/* ---- The timeline from a keyboard ------------------------
                    The track below is a `<div onClick>` that reads the pointer's
                    x position to work out an hour, so it is not just unfocusable,
                    it has nothing a key press could mean. Booking a venue was
                    therefore mouse-only: WCAG 2.1.1, Level A. The track keeps its
                    click for the mouse, and this row label carries a real button
                    that opens the same create flow for this venue at the start of
                    its opening hours, which a keyboard user can then adjust in
                    the form like any other field. */}
                <div className="lg-shrink-0 lg-fs-md lg-venue-workspace__box-w172-rule-right-2">
                  <div className="lg-fw-600 lg-venue-workspace__box-blue-750-lh1_2">{v.name}</div>
                  {v.facilityType && <div className="lg-fs-xs lg-text-muted">{v.facilityType}</div>}
                  {canEdit && <button type="button" aria-label={`New booking at ${v.name}`} title="New booking"
                    onClick={() => onCreate({ venueId: v.id, start: isoLocal(new Date(dayStart + openA * 3600000)), end: isoLocal(new Date(dayStart + (openA + 1) * 3600000)) })}
                    className="lg-p-0 lg-mt-1 lg-fs-xs lg-fw-600 lg-text-brand lg-pointer lg-venue-workspace__btn-bg-none-borderless">+ Book</button>}
                </div>
                <div onClick={(e) => trackClick(v, e)} className={`lg-venue-workspace__box-h48-relative lg-venue-workspace__div-i24 ${(canEdit) ? 'lg-venue-workspace__div-i24--v1a' : 'lg-venue-workspace__div-i24--v1b'}`} style={cssVars({ '--lg-venue-workspace-i24-width': cssPx(HOURS * PXH) })}>
                  {/* open-hours band */}
                  <div className="lg-venue-workspace__box-absolute-bg-white lg-venue-workspace__div-i25" style={cssVars({ '--lg-venue-workspace-i25-left': cssPx(toX(openA)), '--lg-venue-workspace-i25-width': cssPx(toX(closeB) - toX(openA)) })} />
                  {/* hour gridlines */}
                  {Array.from({ length: HOURS + 1 }, (_, i) => i).map((i) => <div key={i} className="lg-venue-workspace__box-w1-absolute lg-venue-workspace__div-i26" style={cssVars({ '--lg-venue-workspace-i26-left': cssPx(i * PXH) })} />)}
                  {(v.bookings || []).map((b: any) => {
                    const s = (new Date(b.startAt).getTime() - dayStart) / 3600000;
                    const e = (new Date(b.endAt).getTime() - dayStart) / 3600000;
                    if (e <= CAL_START || s >= CAL_END) return null;
                    const left = toX(s); const width = Math.max(20, toX(e) - toX(s)); const cc = chipColors((STATUS[b.status] || STATUS.requested).c);
                    const tent = isTentative(b);
                    return (
                      /* Each booking block was a `<div onClick>`, so opening a
                         booking from the timeline was mouse-only. A flush-styled
                         <button> looks identical and is focusable.

                         The colours were the chip defect twice over: a fill of
                         the status colour at 15% ('26', or 9% when tentative)
                         with the full-strength colour on it, and then the time
                         underneath faded to `opacity: .85` on top of that. At
                         10 and 11 pixels. The fill now comes from chipColors,
                         tentative is said by the dashed border rather than by
                         washing the fill out further, and nothing is faded. */
                      <button type="button" key={b.id} onClick={(ev) => { ev.stopPropagation(); onOpen(b.id); }} title={`${b.eventName || 'Booking'} · ${hhmm(b.startAt)}–${hhmm(b.endAt)} · ${(STATUS[b.status] || {}).l || b.status}${b.unpaid && b.status !== 'tentative' ? ' · not paid yet, so tentative' : ''}`}
                        className="lg-pointer lg-text-left lg-venue-workspace__btn-absolute-rounded lg-venue-workspace__button-i27" style={cssVars({ '--lg-venue-workspace-i27-left': cssPx(left + 2), '--lg-venue-workspace-i27-width': cssPx(width - 4), '--lg-venue-workspace-i27-height': cssPx(ROWH - 10), '--lg-venue-workspace-i27-background': cssPx(tent ? 'var(--lg-white)' : cc.background), '--lg-venue-workspace-i27-border': cssPx(`1.5px ${tent ? 'dashed' : 'solid'} ${cc.color}`) })}>
                        <span className="lg-block lg-fs-xs lg-fw-700 lg-nowrap lg-venue-workspace__text-clip-ellipsis lg-venue-workspace__span-i28" style={cssVars({ '--lg-venue-workspace-i28-color': cssPx(cc.color) })} title={b.eventName || b.customer || 'Booking'}>{b.eventName || b.customer || 'Booking'}</span>
                        <span className="lg-block lg-fs-xs lg-venue-workspace__span-i29" style={cssVars({ '--lg-venue-workspace-i29-color': cssPx(cc.color) })}>{hhmm(b.startAt)}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      {canEdit && <div className="lg-fs-sm lg-text-muted lg-venue-workspace__box-rule-top-padded-2">Tip: click an empty slot to start a booking there, or use "+ Book" beside a venue name.</div>}
    </div>
  );
}

// Week view: venues as rows, 7 day columns; each cell lists that day's bookings.
function WeekGrid({ venues, anchor, onOpen, onPickDay, onCreate }: { venues: any[]; anchor: Date; onOpen: (id: string) => void; onPickDay: (d: Date) => void; onCreate?: (venueId: string, day: Date) => void }) {
  const start = calStartOfWeek(anchor);
  const days = Array.from({ length: 7 }, (_, i) => calAddDays(start, i));
  const LABEL = 172;
  return (
    <div className="lg-venue-workspace__box-bg-white-bordered-3">
      <div tabIndex={0} role="region" aria-label="Bookings timeline — scroll sideways for later in the day" className="lg-venue-workspace__box-scroll">
        <div className="lg-venue-workspace__div-i30" style={cssVars({ '--lg-venue-workspace-i30-min-width': cssPx(LABEL + 7 * 120) })}>
          <div className="lg-flex lg-venue-workspace__box-bg-brand-wash-rule-bottom-2">
            <div className="lg-shrink-0 lg-venue-workspace__box-w172-rule-right" />
            {days.map((d) => { const today = calStartOfDay(new Date()).getTime() === d.getTime(); return (
              <div key={d.getTime()} onClick={() => onPickDay(d)} className={`lg-flex-1 lg-text-center lg-fs-sm lg-pointer lg-venue-workspace__box-padded-4 lg-venue-workspace__div-i31 ${(today) ? 'lg-venue-workspace__div-i31--v1a' : 'lg-venue-workspace__div-i31--v1b'}`}>
                {d.toLocaleDateString(undefined, { weekday: 'short' })}<br /><span className="lg-fs-base">{d.getDate()}</span>
              </div>); })}
          </div>
          {venues.map((v) => (
            <div key={v.id} className="lg-flex lg-venue-workspace__box-rule-bottom">
              <div className="lg-shrink-0 lg-fs-md lg-venue-workspace__box-w172-rule-right-2">
                <div className="lg-fw-600 lg-venue-workspace__box-blue-750">{v.name}</div>
                {v.facilityType && <div className="lg-fs-xs lg-text-muted">{v.facilityType}</div>}
              </div>
              {days.map((d) => {
                const d0 = d.getTime(), d1 = calAddDays(d, 1).getTime();
                const items = (v.bookings || []).filter((b: any) => new Date(b.startAt).getTime() < d1 && new Date(b.endAt).getTime() > d0);
                return (
                  <div key={d.getTime()} className="lg-flex-1 lg-p-1 lg-flex lg-col lg-gap-1 lg-venue-workspace__box-min-h42-rule-left lg-venue-workspace__div-i31 lg-cal-cell">
                    {onCreate && v.isBookable !== false && <button type="button" className="lg-cal-add" aria-label={`Book ${v.name} on ${d.toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long' })}`} title="Make a booking on this day" onClick={() => onCreate(v.id, d)}>+</button>}
                    {/* Same defect as the Badge above, and worse here because this
                        text is 10.5px: the fill was the status colour at 13%
                        (8% when tentative) with the full-strength colour on top
                        of it. A tentative booking was the least readable thing
                        on the calendar. The fill now comes from chipColors, and
                        tentative is said by the DASHED border rather than by
                        washing the fill out further. */}
                    {items.map((b: any) => { const cc = chipColors((STATUS[b.status] || STATUS.requested).c); const tent = isTentative(b); return (
                      <div key={b.id} onClick={() => onOpen(b.id)} title={`${b.eventName || 'Booking'} · ${(STATUS[b.status] || {}).l}${b.unpaid && b.status !== 'tentative' ? ' · not paid yet, so tentative' : ''}`} className="lg-fs-xs lg-pointer lg-fw-600 lg-nowrap lg-venue-workspace__box-rounded-clip lg-venue-workspace__div-i33" style={cssVars({ '--lg-venue-workspace-i33-background': cssPx(tent ? 'var(--lg-white)' : cc.background), '--lg-venue-workspace-i33-border': cssPx(`1px ${tent ? 'dashed' : 'solid'} ${cc.color}`), '--lg-venue-workspace-i33-color': cssPx(cc.color) })}>{hhmm(b.startAt)} {b.eventName || b.customer || ''}</div>
                    ); })}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/* Build 39 (Changes for Claude version 9): the Month view. Six weeks from the Monday on or
   before the 1st, every venue's bookings in each day, three shown and the rest counted. A day
   opens in the Day view. */
function MonthGrid({ venues, anchor, onOpen, onPickDay }: { venues: any[]; anchor: Date; onOpen: (id: string) => void; onPickDay: (d: Date) => void }) {
  const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  const start = calStartOfWeek(first);
  const days = Array.from({ length: 42 }, (_, i) => calAddDays(start, i));
  const all: any[] = [];
  for (const v of venues) for (const b of (v.bookings || [])) all.push({ ...b, venueName: v.name });
  all.sort((a, b) => new Date(a.startAt).getTime() - new Date(b.startAt).getTime());
  const today = calStartOfDay(new Date()).getTime();
  return (
    <div className="lg-cal-month" role="grid" aria-label={`Bookings in ${first.toLocaleDateString('en-AU', { month: 'long', year: 'numeric' })}`}>
      {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <div key={d} role="columnheader" className="lg-cal-month__head">{d}</div>)}
      {days.map((d) => {
        const d0 = d.getTime(), d1 = calAddDays(d, 1).getTime();
        const items = all.filter((b) => new Date(b.startAt).getTime() < d1 && new Date(b.endAt).getTime() > d0);
        const other = d.getMonth() !== first.getMonth();
        return (
          <div key={d0} role="gridcell" className={`lg-cal-month__cell${other ? ' lg-cal-month__cell--other' : ''}${d0 === today ? ' lg-cal-month__cell--today' : ''}`}>
            <button type="button" className="lg-cal-month__day" title="Open this day" aria-label={`Open ${d.toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long' })}`} onClick={() => onPickDay(d)}>{d.getDate()}</button>
            {items.slice(0, 3).map((b) => (
              <button type="button" key={b.id} className={`lg-cal-month__item${isTentative(b) ? ' lg-cal-month__item--tentative' : ''}`} title={`${b.venueName} · ${b.eventName || b.customer || 'Booking'} · ${(STATUS[b.status] || {}).l || b.status}`} onClick={() => onOpen(b.id)}>
                {hhmm(b.startAt)} {b.venueName}
              </button>
            ))}
            {items.length > 3 && <button type="button" className="lg-cal-month__more" onClick={() => onPickDay(d)}>+{items.length - 3} more</button>}
          </div>
        );
      })}
    </div>
  );
}

// List/agenda view: bookings across the window, grouped by day.
function AgendaList({ venues, onOpen }: { venues: any[]; onOpen: (id: string) => void }) {
  const all: any[] = [];
  for (const v of venues) for (const b of (v.bookings || [])) all.push({ ...b, venueName: v.name });
  all.sort((a, b) => new Date(a.startAt).getTime() - new Date(b.startAt).getTime());
  if (!all.length) return <div className="lg-text-muted lg-mt-2">No bookings in this period.</div>;
  const groups: Record<string, any[]> = {};
  for (const b of all) { const key = new Date(b.startAt).toDateString(); (groups[key] = groups[key] || []).push(b); }
  return (
    <div className="lg-flex lg-col lg-gap-4">
      {Object.entries(groups).map(([day, items]) => (
        <div key={day}>
          {/* This group heading carried no year, so an agenda day from last
              September read exactly like one from this September. The weekday
              word is a day name and stays; the date is now dd/mm/yyyy. */}
          <div className="lg-fs-md lg-fw-700 lg-text-muted lg-mb-2">{new Date(day).toLocaleDateString(undefined, { weekday: 'long' })} {fmtDate(day)}</div>
          <div className="lg-flex lg-col lg-gap-2">
            {items.map((b) => (
              /* A `<div onClick>` before this, so opening a booking from the
                 calendar's list view was mouse-only (WCAG 2.1.1, Level A). */
              <button type="button" key={b.id} onClick={() => onOpen(b.id)} className="lg-flex lg-gap-3 lg-items-center lg-w-full lg-text-left lg-pointer lg-venue-workspace__btn-bg-white-bordered-2">
                <span className="lg-fw-600 lg-fs-md lg-venue-workspace__text-w120">{hhmm(b.startAt)}–{hhmm(b.endAt)}</span>
                <span className="lg-flex-1 lg-fs-md">{b.venueName} — {b.eventName || b.customer || 'Booking'} <span className="lg-text-muted">({b.bookingNumber})</span></span>
                <Badge status={b.status} />{b.unpaid && b.status !== 'tentative' && b.status !== 'completed' && <span className="lg-fs-xs lg-text-muted lg-ml-2">Not paid yet</span>}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

// ---- Venue settings (council-wide tentative rules) --------------------------
function VenueSettings({ canEdit }: { canEdit: boolean }) {
  const [s, setS] = useState<any>(null); const [busy, setBusy] = useState(false); const [saved, setSaved] = useState(false); const [err, setErr] = useState<string | null>(null);
  // Swallowed before: a failed load drew the settings form from defaults rather
  // than from what the council had saved, with nothing saying so, and saving it
  // would then have written those defaults over the real settings.
  useEffect(() => { api.venueSettings().then((r) => { setErr(''); setS(r); }).catch((e: any) => setErr(`These settings could not be read, so what is shown is a default rather than what is saved. Do not save until it loads. ${String(e.message || e)}`)); }, []);
  if (!s) return <div className="lg-text-muted">Loading…</div>;
  const set = (k: string, v: any) => { setS((p: any) => ({ ...p, [k]: v })); setSaved(false); };
  async function save() { setBusy(true); setErr(null); try { const r = await api.saveVenueSettings(s); setS(r); setSaved(true); } catch (e: any) { setErr(e.message); } finally { setBusy(false); } }
  return (
    <div className="lg-venue-workspace__box-max-w560">
      <div className="lg-p-5 lg-venue-workspace__box-bg-white-bordered-4">
        {err && <div className="lg-err" role="alert">{err}</div>}

        {/* ---- THE BOOKING PROCESS ------------------------------------------
            First, because it is the decision that shapes everything a hirer
            experiences, and because it is the one a council is most likely to
            want to change. Both answers are real processes and the product runs
            either: this is not a tick that enables a feature. */}
        <div className="lg-fw-700 lg-fs-lg lg-text-ink lg-mb-1">How a booking is paid for</div>
        <div className="lg-fs-md lg-text-muted lg-mb-3">The council-wide process. Any venue can override it in its own editor (Details tab).</div>
        <select className="lg-input lg-venue-workspace__select-max-w440" value={s.bookingsRequireApproval ? 'approve' : 'now'} disabled={!canEdit}
          onChange={(e) => set('bookingsRequireApproval', e.target.value === 'approve')}>
          <option value="now">A hirer books and pays straight away</option>
          <option value="approve">Staff approve the booking first, then the hirer can pay</option>
        </select>
        <div className="lg-hint">
          {s.bookingsRequireApproval
            ? 'A resident booking in the app is told their request is with the council. No invoice is raised until it is approved, so there is nothing to refund if it is declined, and they are notified when the fee can be paid.'
            : 'A resident completes the whole booking in one sitting, with no staff member in the middle. The hire fee is invoiced on the spot and they pay it by card there and then.'}
        </div>

        <div className="lg-mt-5 lg-pt-4 lg-venue-workspace__box-rule-top">
          <div className="lg-fw-700 lg-fs-lg lg-text-ink lg-mb-1">Tentative (provisional) holds</div>
          <div className="lg-fs-md lg-text-muted lg-mb-4">These are the council-wide defaults. Any venue can override them in its own editor (Details tab).</div>
        </div>
        <label className="lg-flex lg-items-center lg-gap-2 lg-fs-base lg-mb-4">
          <input type="checkbox" checked={!!s.tentativeEnabled} disabled={!canEdit} onChange={(e) => set('tentativeEnabled', e.target.checked)} />
          Allow tentative holds on bookings
        </label>
        <label className="lg-label">Hold duration (hours before it must be confirmed)</label>
        <input className="lg-input lg-venue-workspace__input-max-w160" type="number" min={0.25} step="0.25" value={s.tentativeHoldHours ?? ''} disabled={!canEdit || !s.tentativeEnabled} onChange={(e) => set('tentativeHoldHours', e.target.value)} />
        <div className="lg-hint">e.g. 2 = a hold lapses 2 hours after it's placed unless confirmed. 48 = two days.</div>
        <label className="lg-flex lg-items-center lg-gap-2 lg-fs-base lg-venue-workspace__label-spaced">
          <input type="checkbox" checked={!!s.tentativeCustomerEnabled} disabled={!canEdit || !s.tentativeEnabled} onChange={(e) => set('tentativeCustomerEnabled', e.target.checked)} />
          Let customers place their own tentative holds
        </label>
        <div className="lg-hint">Applies to the customer self-service channel (the native mobile app).</div>
        <div className="lg-mt-4 lg-pt-4 lg-venue-workspace__box-rule-top">
          <div className="lg-fw-700 lg-fs-base lg-text-ink lg-mb-1">Business hours (for fee banding)</div>
          <div className="lg-fs-md lg-text-muted lg-mb-3">Weekday hours within this window are charged at the Business Hours rate; anything outside (and weekends) uses the After Hours rate.</div>
          <div className="lg-flex lg-gap-3 lg-items-end">
            <div><label className="lg-label">Start (hour)</label><input className="lg-input lg-venue-workspace__input-w90" type="number" min={0} max={23} value={s.businessStartHour ?? 8} disabled={!canEdit} onChange={(e) => set('businessStartHour', Number(e.target.value))} /></div>
            <div><label className="lg-label">End (hour)</label><input className="lg-input lg-venue-workspace__input-w90" type="number" min={1} max={24} value={s.businessEndHour ?? 18} disabled={!canEdit} onChange={(e) => set('businessEndHour', Number(e.target.value))} /></div>
            <div className="lg-text-muted lg-fs-md lg-pb-3">e.g. 8 to 18 = 8:00 am–6:00 pm</div>
          </div>
          <div className="lg-mt-4">
            <label className="lg-label">Credit-card surcharge (%)</label>
            <input className="lg-input lg-venue-workspace__text-w120" type="number" min={0} step="0.01" value={s.cardSurchargePct ?? 0.7} disabled={!canEdit} onChange={(e) => set('cardSurchargePct', Number(e.target.value))} />
            <div className="lg-hint">Added automatically to card payments (0 = none). e.g. 0.7 = a 0.7% surcharge on all credit-card transactions.</div>
          </div>
          <div className="lg-mt-4">
            <label className="lg-label">Cancellation fee (%)</label>
            <input className="lg-input lg-venue-workspace__text-w120" type="number" min={0} max={100} step="0.01" value={s.cancellationFeePct ?? 0} disabled={!canEdit} onChange={(e) => set('cancellationFeePct', Number(e.target.value))} />
            <div className="lg-hint">The share of a paid hire fee retained when a booking is cancelled with a refund (0 = full refund). Staff can override per cancellation.</div>
          </div>
        </div>
        {canEdit && <div className="lg-mt-5 lg-flex lg-gap-3 lg-items-center">
          <button className="lg-btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save settings'}</button>
          {saved && <span className="lg-text-success lg-fs-md lg-fw-600">✓ Saved</span>}
        </div>}
      </div>
      <FeeCategories canEdit={canEdit} />
    </div>
  );
}

// Named hire tiers (Fee Categories) — each carries a per-hour venue-hire rate and
// a per-hour supervision rate, chosen by the hirer on the booking form.
// Each rate on a fee category can be a manual amount OR linked to an adopted fee
// item from the Fees & Charges module (whose amount then comes from the current
// financial-year fee schedule). Six components: hire (business/after), supervision
// (business/after), application, insurance.
const FEE_COMPONENTS: Array<{ rate: string; link: string; eff: string; label: string }> = [
  { rate: 'hourlyRate', link: 'hireFeeId', eff: 'effHourlyRate', label: 'Venue hire — business hours ($/hr)' },
  { rate: 'afterHoursRate', link: 'afterHoursFeeId', eff: 'effAfterHoursRate', label: 'Venue hire — after hours ($/hr)' },
  { rate: 'supervisionRate', link: 'supervisionFeeId', eff: 'effSupervisionRate', label: 'Supervision — business hours ($/hr)' },
  { rate: 'afterHoursSupervisionRate', link: 'afterHoursSupervisionFeeId', eff: 'effAfterHoursSupervisionRate', label: 'Supervision — after hours ($/hr)' },
  { rate: 'applicationFee', link: 'applicationFeeId', eff: 'effApplicationFee', label: 'Application fee' },
  { rate: 'insuranceFee', link: 'insuranceFeeId', eff: 'effInsuranceFee', label: 'Insurance fee' },
];

function FeeCategories({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[] | null>(null); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const [feeOpts, setFeeOpts] = useState<any[]>([]);
  const blank = { name: '', hourlyRate: 0, afterHoursRate: 0, supervisionRate: 0, afterHoursSupervisionRate: 0, applicationFee: 0, insuranceFee: 0 };
  const [draft, setDraft] = useState<any>(blank); const [adding, setAdding] = useState(false);
  // Both swallowed before: a failed load left the hire-tier list empty, which
  // reads as a council that has adopted no fee categories at all.
  const load = () => api.venueFeeCategories().then((r) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e.message || e)); setRows([]); });
  useEffect(() => { load(); api.venueFeeOptions().then(setFeeOpts).catch((e: any) => { setFeeOpts([]); setErr(String(e.message || e)); }); }, []);
  async function saveRow(r: any) { setBusy(true); setErr(null); try { await api.saveVenueFeeCategory(r); await load(); } catch (e: any) { setErr(e.message); } finally { setBusy(false); } }
  async function add() { if (!draft.name.trim()) { setErr('A fee category needs a name'); return; } await saveRow(draft); setDraft(blank); setAdding(false); }
  const upd = (id: string, k: string, v: any) => setRows((rs) => rs!.map((x) => x.id === id ? { ...x, [k]: v } : x));
  const componentRow = (r: any, c: typeof FEE_COMPONENTS[0], setter: (k: string, v: any) => void) => {
    const linked = !!r[c.link];
    return (
      <div key={c.rate} className="lg-flex lg-items-center lg-gap-2 lg-venue-workspace__box-padded-3">
        <div className="lg-fs-md lg-text-ink lg-venue-workspace__box-w220">{c.label}</div>
        <input aria-label={`${c.label} — rate`} className="lg-input lg-venue-workspace__input-w90-padded" type="number" min={0} step="0.01" value={linked ? '' : (r[c.rate] ?? 0)} placeholder={linked ? 'from fee' : ''} disabled={!canEdit || linked} onChange={(e) => setter(c.rate, Number(e.target.value))} />
        <span className="lg-fs-sm lg-text-muted">or</span>
        <select aria-label={`${c.label} — fee schedule line`} className="lg-input lg-venue-workspace__select-max-w240-padded lg-venue-workspace__select-i34" value={r[c.link] || ''} disabled={!canEdit} onChange={(e) => setter(c.link, e.target.value || null)}>
          <option value="">— manual rate —</option>
          {feeOpts.map((f) => <option key={f.id} value={f.id}>{f.name}{f.amount != null ? ` (${fmtMoney(f.amount)})` : ''}</option>)}
        </select>
        {linked && r[c.eff] != null && <span className="lg-fs-sm lg-text-success lg-fw-600">= {fmtMoney(r[c.eff])}</span>}
      </div>
    );
  };
  return (
    <div className="lg-mt-5">
      <div className="lg-p-5 lg-venue-workspace__box-bg-white-bordered-4">
        <div className="lg-fw-700 lg-fs-lg lg-text-ink lg-mb-1">Fee categories (hire tiers)</div>
        <Lead tone="plain" className="lg-venue-workspace__lead-i35">The hirer picks one of these when booking. For each component, set a manual GST-inclusive rate <b>or</b> link it to an adopted fee item — a linked rate is driven by the current fee schedule (Fees &amp; Charges), so it stays current when the council adopts new fees. Bookings are banded by the business-hours window (Settings).</Lead>
        {err && <div className="lg-err" role="alert">{err}</div>}
      </div>
      {rows === null ? <div className="lg-text-muted lg-mt-3">Loading…</div> : rows.map((r) => (
        <div key={r.id} className="lg-p-4 lg-mt-3 lg-venue-workspace__box-bg-white-bordered-4">
          <div className="lg-flex lg-items-center lg-gap-3 lg-mb-2">
            <input aria-label="Fee tier name" className="lg-input lg-fw-600 lg-venue-workspace__input-max-w260-padded" value={r.name} disabled={!canEdit} onChange={(e) => upd(r.id, 'name', e.target.value)} />
            <label className="lg-fs-md lg-text-ink lg-flex lg-items-center lg-gap-1"><input type="checkbox" checked={r.isActive !== false} disabled={!canEdit} onChange={(e) => upd(r.id, 'isActive', e.target.checked)} /> Active</label>
            <div className="lg-flex-1" />
            {canEdit && <button className="lg-btn lg-venue-workspace__btn-padded-3" disabled={busy} onClick={() => saveRow(r)}>Save</button>}
          </div>
          {FEE_COMPONENTS.map((c) => componentRow(r, c, (k, v) => upd(r.id, k, v)))}
        </div>
      ))}
      {canEdit && (adding ? (
        <div className="lg-p-4 lg-mt-3 lg-venue-workspace__box-bg-brand-wash-bordered-7">
          <div className="lg-flex lg-items-center lg-gap-3 lg-mb-2">
            <input aria-label="New fee tier name" className="lg-input lg-venue-workspace__input-max-w260-padded" placeholder="New tier name" value={draft.name} onChange={(e) => setDraft((d: any) => ({ ...d, name: e.target.value }))} />
            <div className="lg-flex-1" />
            <button className="lg-btn--ghost lg-venue-workspace__btn-padded-2" onClick={() => { setAdding(false); setDraft(blank); }}>Cancel</button>
            <button className="lg-btn lg-venue-workspace__btn-padded-3" disabled={busy} onClick={add}>Add category</button>
          </div>
          {FEE_COMPONENTS.map((c) => componentRow(draft, c, (k, v) => setDraft((d: any) => ({ ...d, [k]: v }))))}
        </div>
      ) : <button className="lg-btn--ghost lg-mt-3" onClick={() => setAdding(true)}>+ Add fee category</button>)}
    </div>
  );
}

// ---- Venues (card gallery) --------------------------------------------------
const TEAL = 'var(--lg-teal-700-3)';
function Photo({ v, height, radius }: { v: any; height: number; radius: number }) {
  return v.heroImage
    ? <div className="lg-venue-workspace__box-bg-image lg-venue-workspace__div-i36" style={cssVars({ '--lg-venue-workspace-i36-height': cssPx(height), '--lg-venue-workspace-i36-border-radius': cssPx(radius), '--lg-venue-workspace-i36-background-image': cssPx(`url(${v.heroImage})`) })} />
    : <div className="lg-flex lg-items-center lg-justify-center lg-venue-workspace__box-bg-grey-50-3-bd lg-venue-workspace__div-i37" style={cssVars({ '--lg-venue-workspace-i37-height': cssPx(height), '--lg-venue-workspace-i37-border-radius': cssPx(radius) })}><Ico k="building" size={40} /></div>;
}
function VenueCard({ v, canEdit, onBook, onDetails, onAvailability }: { v: any; canEdit: boolean; onBook: () => void; onDetails: () => void; onAvailability?: () => void }) {
  const tags = (v.tags || '').split(',').map((t: string) => t.trim()).filter(Boolean);
  const items = [{ key: 'capacity', label: `Capacity: ${v.capacity ?? '—'}` }, ...amenList(v)];
  return (
    <div className="lg-flex lg-col lg-venue-workspace__box-bg-white-bordered-5">
      <div className="lg-p-3 lg-pb-0 lg-pointer lg-venue-workspace__box-relative" onClick={onDetails}>
        <Photo v={v} height={176} radius={12} />
        <span className={`lg-fs-xs lg-fw-700 lg-inline-flex lg-items-center lg-gap-1 lg-venue-workspace__text-absolute-bg-white ${(v.isActive) ? 'lg-venue-workspace__span-i38--v1a' : 'lg-venue-workspace__span-i38--v1b'}`}>
          <span className={`lg-venue-workspace__text-w7-h7 ${(v.isActive) ? 'lg-venue-workspace__span-i39--v1a' : 'lg-venue-workspace__span-i39--v1b'}`} />{v.isActive ? 'Active' : 'Inactive'}
        </span>
      </div>
      <div className="lg-text-center lg-pointer lg-venue-workspace__box-padded-5" onClick={onDetails}>
        <div className="lg-fw-700 lg-fs-lg lg-venue-workspace__box-blue-850-lh1_3">{v.name}</div>
        {v.category && <div className="lg-fs-sm lg-text-muted lg-mt-1">{v.category}</div>}
        {v.locationText && <div className="lg-fs-md lg-mt-2 lg-venue-workspace__box-teal-700-3">{v.locationText}</div>}
      </div>
      <div className="lg-venue-workspace__box-padded-6">
        <div className="lg-grid lg-venue-workspace__box-gap lg-venue-workspace__div-i40">
          {items.map((a) => (
            <span key={a.key} className="lg-inline-flex lg-gap-2 lg-items-center lg-fs-md lg-venue-workspace__box-blue-750"><span className="lg-text-muted lg-inline-flex"><Ico k={a.key} size={16} /></span>{a.label}</span>
          ))}
        </div>
        {tags.length > 0 && <div className="lg-flex lg-wrap lg-gap-2 lg-mt-3">{tags.map((t: string) => <span key={t} className="lg-fs-sm lg-venue-workspace__text-bg-grey-50-3-rounded">{t}</span>)}</div>}
      </div>
      <div className="lg-flex lg-items-center lg-justify-between lg-gap-3 lg-venue-workspace__box-padded-spaced">
        {/* Build 39: the lowest hourly hire from the Fees module for this financial year. */}
        <span className="lg-fs-md lg-text-muted">{v.fromHourly != null ? <>From {fmtMoney(v.fromHourly)}<span className="lg-text-muted">/hr</span></> : 'Price on request'}</span>
        <span className="lg-flex lg-gap-2">
          {onAvailability && v.isBookable !== false && <button type="button" onClick={onAvailability} className="lg-btn--ghost lg-fs-md lg-venue-workspace__btn-rounded-padded">Availability</button>}
          {canEdit && <button onClick={onBook} className="lg-btn lg-fs-md lg-venue-workspace__btn-rounded-padded">Book now</button>}
        </span>
      </div>
    </div>
  );
}
/* The same tests the dashboard counts with (venue.service dashboard), so the
   Halls and Parks tiles open exactly the venues they counted. */
const VENUE_GROUPS: Array<{ key: string; label: string; test: (v: any) => boolean }> = [
  { key: '', label: 'All venues & fields', test: () => true },
  { key: 'halls', label: 'Halls & community centres', test: (v) => v.isBookable !== false && /hall|room|centre|community|meeting/i.test(`${v.facilityType || ''} ${v.category || ''}`) },
  { key: 'parks', label: 'Parks & sportsfields', test: (v) => v.isBookable !== false && /park|sport|field|oval|ground|reserve|pavilion/i.test(`${v.facilityType || ''} ${v.category || ''}`) },
];
function Venues({ canEdit, initialGroup }: { canEdit: boolean; initialGroup?: string }) {
  const [avail, setAvail] = useState<any | null>(null);
  const [bookAt, setBookAt] = useState<{ venueId: string; start: string; end: string } | null>(null);
  const [group, setGroup] = useState<string>(initialGroup || '');
  useEffect(() => { setGroup(initialGroup || ''); }, [initialGroup]);
  const [rows, setRows] = useState<any[]>([]); const [edit, setEdit] = useState<any | null>(null); const [detail, setDetail] = useState<any | null>(null); const [book, setBook] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // Swallowed before: a failed load left the venue gallery empty and looking
  // like a council with no venues.
  const load = () => api.venues().then((r) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e.message || e)); setRows([]); });
  useEffect(() => { load(); }, []);
  /* CARDS OR A LIST (build 26, staff testing 16 November: "is there an option to
     browse venues and fields in list format rather than the large icons?").
     Remembered for this officer in this browser only. */
  const [asList, setAsList] = useState<boolean>(() => { try { return localStorage.getItem('lg.venues.view') === 'list'; } catch { return false; } });
  const pickView = (list: boolean) => { setAsList(list); try { localStorage.setItem('lg.venues.view', list ? 'list' : 'cards'); } catch { /* private window */ } };
  const shown = rows.filter((VENUE_GROUPS.find((g) => g.key === group) || VENUE_GROUPS[0]).test);
  const listCols: GridCol[] = [
    { key: 'name', label: 'Venue or field', render: (v) => <span className="lg-fw-600">{v.name}</span>, value: (v) => v.name },
    { key: 'parentName', label: 'Part of', render: (v) => v.parentName || '', value: (v) => v.parentName || '' },
    { key: 'facilityType', label: 'Type', value: (v) => v.facilityType || v.category || '' , render: (v) => v.facilityType || v.category || '' },
    { key: 'capacity', label: 'Capacity', align: 'right' },
    { key: 'locationText', label: 'Where', render: (v) => v.locationText || '', value: (v) => v.locationText || '' },
    { key: 'fromHourly', label: 'From (per hour)', align: 'right', render: (v) => (v.fromHourly != null ? fmtMoney(v.fromHourly) : ''), value: (v) => Number(v.fromHourly) || 0 },
    { key: 'isBookable', label: 'Bookable', render: (v) => (v.isBookable === false ? 'No (master)' : 'Yes'), value: (v) => (v.isBookable === false ? 'No (master)' : 'Yes') },
  ];
  return (
    <div>
      <div className="lg-flex lg-items-center lg-justify-between lg-mb-4">
        <div className="lg-flex lg-gap-2 lg-wrap lg-items-center" role="group" aria-label="Which venues to show">
          {VENUE_GROUPS.map((g) => (
            <button key={g.key || 'all'} type="button" className={group === g.key ? 'lg-btn' : 'lg-btn--ghost'} aria-pressed={group === g.key} onClick={() => setGroup(g.key)}>{g.label} ({rows.filter(g.test).length})</button>
          ))}
        </div>
        <span className="lg-flex lg-gap-2 lg-items-center">
          <span className="lg-flex lg-gap-1" role="group" aria-label="Show the venues as">
            <button type="button" className={asList ? 'lg-btn--ghost' : 'lg-btn'} aria-pressed={!asList} onClick={() => pickView(false)}>Cards</button>
            <button type="button" className={asList ? 'lg-btn' : 'lg-btn--ghost'} aria-pressed={asList} onClick={() => pickView(true)}>List</button>
          </span>
          {canEdit && <button className="lg-btn" onClick={() => setEdit({ fields: [], isActive: true })}>+ New venue</button>}
        </span>
      </div>
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      {rows.length === 0 ? (err
        ? <div className="lg-venue-workspace__box-red-650" role="alert">The venue list could not be loaded.</div>
        : <div className="lg-text-muted">No venues configured yet.</div>)
        : asList
          ? <DataGrid gridId="venue-browse-list" columns={listCols} rows={shown} error={err} empty="No venues or fields in this group. Choose All venues & fields above, or add one with New venue." onRowClick={(v) => setDetail(v)}
              actions={[{ label: 'Details', onClick: (v: any) => setDetail(v) }, ...(canEdit ? [{ label: 'Book', onClick: (v: any) => setBook(v.id), hide: (v: any) => v.isBookable === false }, { label: 'Edit', onClick: (v: any) => setEdit(v) }] : [])]} />
          : <div className="lg-grid lg-gap-5 lg-venue-workspace__div-i41">
          {shown.map((v) => <VenueCard key={v.id} v={v} canEdit={canEdit} onBook={() => setBook(v.id)} onDetails={() => setDetail(v)} onAvailability={() => setAvail(v)} />)}
        </div>}
      {detail && <VenueDetails venue={detail} canEdit={canEdit} onClose={() => setDetail(null)} onEdit={() => { setEdit(detail); setDetail(null); }} onBook={() => { setBook(detail.id); setDetail(null); }} />}
      {edit && <VenueForm venue={edit} canEdit={canEdit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
      {book && <BookingForm initialVenueId={book} onClose={() => setBook(null)} onSaved={() => { setBook(null); load(); }} />}
      {avail && <VenueAvailability venue={avail} canEdit={canEdit} onClose={() => setAvail(null)}
        onBookAt={(start, end) => { setBookAt({ venueId: avail.id, start, end }); setAvail(null); }} />}
      {bookAt && <BookingForm initialVenueId={bookAt.venueId} initialStart={bookAt.start} initialEnd={bookAt.end} onClose={() => setBookAt(null)} onSaved={() => { setBookAt(null); load(); }} />}
    </div>
  );
}

/* Build 39 (Changes for Claude version 9): a venue's availability. A month at a time, each day
   open or shut with the reason, from the same rules a booking is saved against (hours, public
   holidays, closures, notice). A day shows its free and taken times, and a free time can be
   booked from here. */
/** The few words a day of the availability calendar has room for; the full reason is its title. */
const shortReason = (r?: string | null) => !r ? '' : /already passed/i.test(r) ? 'Past' : /public holiday/i.test(r) ? 'Public holiday'
  : /closed that day/i.test(r) ? 'Closure' : /is closed on/i.test(r) ? 'Closed' : /notice/i.test(r) ? 'Notice period' : 'Not available';
function VenueAvailability({ venue, canEdit, onClose, onBookAt }: { venue: any; canEdit: boolean; onClose: () => void; onBookAt: (start: string, end: string) => void }) {
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [days, setDays] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [day, setDay] = useState<string | null>(null);
  const [times, setTimes] = useState<any | null>(null);
  const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const start = calStartOfWeek(month);
  useEffect(() => {
    setErr(null);
    api.venueOpenings(venue.id, ymd(start), ymd(calAddDays(start, 41)))
      .then((r: any) => setDays(r?.days || [])).catch((e: any) => { setDays([]); setErr(String(e.message || e)); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [venue.id, month]);
  const minutes = Math.max(30, Math.round((Number(venue.minHours) || 1) * 60));
  useEffect(() => {
    if (!day) { setTimes(null); return; }
    api.venueTimes(venue.id, day, minutes).then(setTimes).catch((e: any) => setTimes({ error: String(e.message || e) }));
  }, [venue.id, day, minutes]);
  const byDate = new Map(days.map((d) => [d.date, d]));
  const cells = Array.from({ length: 42 }, (_, i) => calAddDays(start, i));
  const label = month.toLocaleDateString('en-AU', { month: 'long', year: 'numeric' });
  return (
    <Drawer title={`Availability: ${venue.name}`} onClose={onClose} width={860} guided={false}>
      <div className="lg-flex lg-gap-2 lg-items-center lg-mb-3">
        <button type="button" className="lg-btn--ghost" aria-label="Previous month" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}>‹</button>
        <div className="lg-fw-700 lg-fs-lg lg-text-brand">{label}</div>
        <button type="button" className="lg-btn--ghost" aria-label="Next month" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}>›</button>
        <span className="lg-ml-auto lg-fs-sm lg-text-muted">Green days can be booked. Choose a day to see its times.</span>
      </div>
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      <div className="lg-cal-month" role="grid" aria-label={`Availability in ${label}`}>
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <div key={d} role="columnheader" className="lg-cal-month__head">{d}</div>)}
        {cells.map((d) => {
          const k = ymd(d); const info = byDate.get(k);
          const other = d.getMonth() !== month.getMonth();
          const ok = !!info?.bookable;
          return (
            <div key={k} role="gridcell" className={`lg-cal-month__cell lg-cal-avail${other ? ' lg-cal-month__cell--other' : ''}${ok ? ' lg-cal-avail--open' : ' lg-cal-avail--shut'}${day === k ? ' lg-cal-avail--picked' : ''}`}>
              <button type="button" className="lg-cal-avail__btn" title={ok ? `Open ${info.openTime || ''} to ${info.closeTime || ''}` : (info?.reason || 'Not available')} disabled={ok === false}
                aria-label={`${d.toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long' })}: ${ok ? 'available' : (info?.reason || 'not available')}`} onClick={() => setDay(k)}>
                <span className="lg-cal-month__day">{d.getDate()}</span>
                <span className="lg-fs-xs">{ok ? `${info.openTime || ''}–${info.closeTime || ''}` : shortReason(info?.reason)}</span>
              </button>
            </div>
          );
        })}
      </div>
      {day && <div className="lg-mt-4">
        <div className="lg-fw-700 lg-text-brand lg-mb-2">{new Date(`${day}T00:00:00`).toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}, {minutes}-minute times</div>
        {!times ? <div className="lg-text-muted">Loading…</div>
          : times.error ? <div className="lg-err" role="alert">{times.error}</div>
          : times.reason && !(times.allSlots || []).length ? <div className="lg-text-muted">{times.reason}</div>
          : <div className="lg-flex lg-wrap lg-gap-2">
            {(times.allSlots || []).map((t: any) => (
              <button key={t.startAt} type="button" className={t.taken ? 'lg-btn--ghost lg-cal-avail__slot--taken' : 'lg-btn--ghost lg-cal-avail__slot'} title={t.taken ? 'Already booked or closed' : canEdit ? 'Book this time' : 'Free'}
                disabled={t.taken || canEdit === false} onClick={() => onBookAt(isoLocal(new Date(t.startAt)), isoLocal(new Date(t.endAt)))}>
                {t.start}–{t.end}{t.taken ? ' (taken)' : ''}
              </button>
            ))}
            {!(times.allSlots || []).length && <span className="lg-text-muted">No times left on this day.</span>}
          </div>}
      </div>}
    </Drawer>
  );
}
function VenueDetails({ venue, canEdit, onClose, onEdit, onBook }: { venue: any; canEdit: boolean; onClose: () => void; onEdit: () => void; onBook: () => void }) {
  const tags = (venue.tags || '').split(',').map((t: string) => t.trim()).filter(Boolean);
  return (
    <Drawer title={venue.name} subtitle={venue.category ? <span className="lg-ml-2 lg-venue-workspace__text-faded">· {venue.category}</span> : undefined} onClose={onClose} width={560}
      footer={canEdit ? <><button className="lg-btn--ghost" onClick={onEdit}>Edit venue</button><button className="lg-btn" onClick={onBook}>Book now</button></> : undefined}>
      <div className="lg-mb-4"><Photo v={venue} height={190} radius={12} /></div>
      {venue.description && <p className="lg-fs-base lg-mt-0 lg-venue-workspace__box-blue-750">{venue.description}</p>}
      <Row k="Location" v={venue.locationText} /><Row k="Capacity" v={venue.capacity} />
      <Row k="Hourly rate" v={fmtMoney(venue.hourlyRate)} /><Row k="Daily rate" v={fmtMoney(venue.dailyRate)} />
      {Number(venue.sessionRate) > 0 && <Row k="Session rate" v={fmtMoney(venue.sessionRate)} />}
      <Row k="Bond" v={fmtMoney(venue.bondAmount)} /><Row k="Bookings today" v={venue.bookingsToday || 0} />
      {venue.contactName && <Row k="Contact" v={`${venue.contactName}${venue.contactPhone ? ' · ' + venue.contactPhone : ''}`} />}
      {Number(venue.minNoticeDays) > 0 && <Row k="Notice required" v={`${venue.minNoticeDays} day${Number(venue.minNoticeDays) === 1 ? '' : 's'}`} />}
      {venue.parkingNotes && <Row k="Parking" v={venue.parkingNotes} />}
      {venue.hireConditions && <Row k="Hire conditions" v={venue.hireConditions} />}
      {tags.length > 0 && <div className="lg-flex lg-wrap lg-gap-2 lg-mt-3">{tags.map((t: string) => <span key={t} className="lg-fs-sm lg-fw-600 lg-venue-workspace__text-bg-grey-50-10-bordered">{t}</span>)}</div>}
      {amenList(venue).length > 0 && <div className="lg-mt-3"><div className="lg-label">Facilities & amenities</div><div className="lg-grid lg-fs-md lg-mt-2 lg-venue-workspace__box-blue-750-gap lg-venue-workspace__div-i40">{amenList(venue).map((a) => <span key={a.key} className="lg-inline-flex lg-gap-2 lg-items-center"><span className="lg-text-muted lg-inline-flex"><Ico k={a.key} size={16} /></span>{a.label}</span>)}</div></div>}
    </Drawer>
  );
}
const DOW = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/* ---------------------------------------------------------------------------
 * DELETING A VENUE.
 *
 * A venue keyed in error had no way out of the register at all: the DELETE
 * endpoint existed and nothing on any screen ever called it, so the only advice
 * was "untick Active", which is the right answer for a hall the council still
 * has and has stopped hiring out, and no answer at all for a hall that was never
 * real.
 *
 * The rule this block is built to: the officer is never offered a button that
 * the server is going to refuse. The counts come from the venue list the editor
 * has just reloaded, so when something is in the way it is named here, with what
 * to do about it, and there is no delete button on screen to press. When nothing
 * is in the way the button appears and the question names what goes with the
 * venue. The server checks again regardless and its refusal still surfaces in
 * the drawer's error banner, because the list was read a moment ago and a
 * colleague can take a booking in that moment.
 * ------------------------------------------------------------------------ */
type VenueDeleteFacts = {
  id: string; name: string;
  bookingCount: number; childCount: number; exclusionCount: number;
  hoursCount: number; fieldCount: number; feeValueCount: number;
};
const countOf = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** "a, b and c", a list a person reads rather than a comma-separated dump. */
const andList = (parts: string[]) => parts.length <= 1 ? (parts[0] || '')
  : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
/** The counts, only when the row genuinely carries them. A missing count is not
 *  a zero: reading one as "nothing is attached" is how a delete gets offered for
 *  a venue with six rooms hanging off it. */
function venueDeleteFacts(row: any): VenueDeleteFacts | null {
  if (!row || !row.id || typeof row.bookingCount !== 'number' || typeof row.exclusionCount !== 'number') return null;
  return {
    id: String(row.id), name: String(row.name || 'this venue'),
    bookingCount: Number(row.bookingCount) || 0, childCount: Number(row.childCount) || 0,
    exclusionCount: Number(row.exclusionCount) || 0, hoursCount: Number(row.hoursCount) || 0,
    fieldCount: Number(row.fieldCount) || 0, feeValueCount: Number(row.feeValueCount) || 0,
  };
}
function VenueDeleteBlock({ facts, ask, onDeleted }: {
  facts: VenueDeleteFacts | null;
  ask: (r: ConfirmRequest) => Promise<string | null>;
  onDeleted: (name: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!facts) return (
    <div className="lg-mt-5 lg-pt-4 lg-venue-workspace__box-rule-top"><h2 className="lg-text-brand lg-venue-workspace__heading-inherit-font-fs-base">Delete this venue</h2>
      <p className="lg-fs-md lg-venue-workspace__para-blue-750-lh1_5">Checking what is recorded against this venue…</p></div>
  );

  const inTheWay: Array<{ what: string; fix: string }> = [];
  if (facts.bookingCount) inTheWay.push({
    what: countOf(facts.bookingCount, 'booking', 'bookings'),
    fix: 'A hire record is kept. This venue can never be deleted, and unticking “Active (offered for hire)” on the Bookings and payment tab is the way to retire it.',
  });
  if (facts.childCount) inTheWay.push({
    what: countOf(facts.childCount, 'sub-venue (a room or field inside it)', 'sub-venues (the rooms or fields inside it)'),
    fix: 'Open each one and change “Part of (master venue)” on its Details tab, or delete it first. Deleting this venue would leave them as top-level venues with nothing to say which building they are in.',
  });
  if (facts.exclusionCount) inTheWay.push({
    what: countOf(facts.exclusionCount, 'space that shares its availability', 'spaces that share its availability'),
    fix: 'Clear the ticks on the Availability tab first. Those rules are what stop a room being booked while the space around it is booked.',
  });

  if (inTheWay.length) return (
    <div className="lg-mt-5 lg-pt-4 lg-venue-workspace__box-rule-top">
      <h2 className="lg-text-brand lg-venue-workspace__heading-inherit-font-fs-base">Delete this venue</h2>
      <p className="lg-fs-md lg-venue-workspace__para-blue-750-lh1_5">
        “{facts.name}” cannot be deleted: {andList(inTheWay.map((b) => b.what))} {inTheWay.length === 1 && inTheWay[0].what.startsWith('1 ') ? 'is' : 'are'} recorded
        against it, and deleting the venue would take {inTheWay.length === 1 && inTheWay[0].what.startsWith('1 ') ? 'it' : 'them'} too.
      </p>
      <ul className="lg-pl-5 lg-fs-md lg-venue-workspace__list-blue-750-lh1_5">
        {inTheWay.map((b) => <li key={b.what} className="lg-mb-1"><b>{b.what}.</b> {b.fix}</li>)}
      </ul>
    </div>
  );

  const goes: string[] = [];
  if (facts.hoursCount) goes.push('its opening hours');
  if (facts.fieldCount) goes.push(countOf(facts.fieldCount, 'custom booking field', 'custom booking fields'));
  if (facts.feeValueCount) goes.push(countOf(facts.feeValueCount, 'fee schedule value', 'fee schedule values'));
  const retireInstead = 'To stop offering the venue without deleting anything, untick “Active (offered for hire)” on the Bookings and payment tab instead.';

  async function remove() {
    if (!facts) return;
    const answer = await ask({
      title: `Delete “${facts.name}” permanently?`,
      consequence: goes.length
        ? `The venue goes, and with it ${andList(goes)}. No booking, sub-venue or shared-availability rule is recorded against it.\n\nThis cannot be undone. ${retireInstead}`
        : `The venue goes. Nothing at all is recorded against it.\n\nThis cannot be undone. ${retireInstead}`,
      confirmLabel: 'Delete the venue',
      danger: true,
    });
    if (answer === null) return;
    setBusy(true); setErr(null);
    try { await api.deleteVenue(facts.id); onDeleted(facts.name); }
    catch (e: any) { setErr(e?.message || 'Could not delete the venue'); }
    finally { setBusy(false); }
  }

  return (
    <div className="lg-mt-5 lg-pt-4 lg-venue-workspace__box-rule-top">
      <h2 className="lg-text-brand lg-venue-workspace__heading-inherit-font-fs-base">Delete this venue</h2>
      <p className="lg-fs-md lg-venue-workspace__para-blue-750-lh1_5">
        Nothing is recorded against “{facts.name}”, so it can be removed from the register.
        {goes.length ? ` Deleting it also deletes ${andList(goes)}.` : ''} {retireInstead}
      </p>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <button className="lg-btn--ghost lg-venue-workspace__btn-red-600-5-border-color" disabled={busy} onClick={remove}>
        {busy ? 'Deleting…' : 'Delete this venue'}
      </button>
    </div>
  );
}

/* Build 39 (Changes for Claude version 9): the Pricing tab is gone. Hire prices come from the
   Fees module for the financial year (the fee items linked below and the fee categories in
   Venue settings), so nothing priced is keyed on the venue any more. What else was on it now
   sits on "Bookings and payment"; event types and the photo moved to "Events and Facilities". */
const VENUE_FORM_TABS = [['details', 'Details'], ['facilities', 'Events and Facilities'], ['hours', 'Hours'], ['booking', 'Bookings and payment'], ['availability', 'Availability'], ['contact', 'Contact'], ['fields', 'Booking fields']];
function VenueForm({ venue, canEdit, onClose, onSaved, initialTab }: { venue: any; canEdit?: boolean; onClose: () => void; onSaved: () => void; initialTab?: string }) {
  const [f, setF] = useState<any>({ hourlyRate: 0, dailyRate: 0, sessionRate: 0, bondAmount: 0, feeTaxable: true, requiresApproval: null, minHours: 1, isActive: true, applicationFee: 0, insuranceFee: 0, minPublicLiability: '', fields: [], ...venue, amenities: Array.isArray(venue.amenities) ? venue.amenities : [] });
  // The event types this venue takes (crm-2026-11-05d); none ticked means any.
  const [allEventTypes, setAllEventTypes] = useState<any[]>([]);
  useEffect(() => { api.venueEventTypes().then((r) => setAllEventTypes((r || []).filter((t: any) => t.isActive !== false))).catch(() => setAllEventTypes([])); }, []);
  const [feeOpts, setFeeOpts] = useState<any[]>([]);
  const [allVenues, setAllVenues] = useState<any[]>([]);
  const [vtab, setVtab] = useState(initialTab || 'details');
  const [hours, setHours] = useState<any[]>(() => Array.from({ length: 7 }, (_, d) => ({ dayOfWeek: d, openTime: '', closeTime: '', isClosed: false })));
  const [hoursDirty, setHoursDirty] = useState(false);
  const [copyHoursFrom, setCopyHoursFrom] = useState('');
  const copyForm = useDialogForm();
  const [exclCandidates, setExclCandidates] = useState<any[]>([]); const [exclSel, setExclSel] = useState<string[]>([]); const [exclDirty, setExclDirty] = useState(false);
  const [facilityTypes, setFacilityTypes] = useState<any[]>([]);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null); const [note, setNote] = useState('');
  const { ask, node: confirmNode } = useConfirm();
  // The row from the list this drawer has just reloaded, not the row that was on
  // screen when it opened: the delete block reads its counts, and a count that
  // was true five minutes ago is the wrong thing to offer a delete on.
  const liveRow = venue.id ? allVenues.find((v) => v.id === venue.id) : null;
  useEffect(() => {
    /* Six loads, every one swallowed, and two of them fill a form that is then
       SAVED: the venue's custom fields and its operating hours. A failed load
       left both blank, and pressing Save wrote those blanks over what the
       council had. The rest are pickers that came up empty with nothing said. */
    if (venue.id && !venue.fields) api.venueFields(venue.id).then((flds) => setF((p: any) => ({ ...p, fields: flds }))).catch((e: any) => setErr(`This venue's custom fields could not be read, so the list below is blank rather than showing what was saved. Close rather than saving. ${String(e.message || e)}`));
    api.venueFeeOptions().then(setFeeOpts).catch((e: any) => setErr(String(e.message || e))); api.venues().then(setAllVenues).catch((e: any) => setErr(String(e.message || e))); api.venueVenueTypes().then((ts) => setFacilityTypes((ts || []).filter((t: any) => !['Show all', 'Select all'].includes(t.name)))).catch((e: any) => setErr(String(e.message || e)));
    if (venue.id) { api.venueHours(venue.id).then((rows) => setHours((prev) => prev.map((d) => { const m = rows.find((r: any) => r.dayOfWeek === d.dayOfWeek); return m ? { dayOfWeek: d.dayOfWeek, openTime: (m.openTime || '').slice(0, 5), closeTime: (m.closeTime || '').slice(0, 5), isClosed: m.isClosed } : d; }))).catch((e: any) => setErr(`This venue's operating hours could not be read, so the days below show defaults rather than what was saved. Close rather than saving. ${String(e.message || e)}`)); api.venueExclusions(venue.id).then((r) => { setExclCandidates(r.candidates || []); setExclSel(r.excluded || []); }).catch((e: any) => setErr(String(e.message || e))); }
  }, []);
  // For a brand-new sub-venue we can't call venueExclusions (no id yet), but we
  // already know its master (f.parentId), so offer the master + its existing
  // sub-spaces as shareable candidates here. doSave() persists the ticked links
  // straight after the venue is created — so shared spaces can be set at creation.
  useEffect(() => {
    if (venue.id || !f.parentId || !allVenues.length) return;
    const cands = allVenues.filter((v) => v.id === f.parentId || v.parentId === f.parentId);
    setExclCandidates(cands.map((v) => ({ id: v.id, name: v.name, facilityType: v.facilityType })));
  }, [venue.id, f.parentId, allVenues]);
  const toggleExcl = (id: string) => { setExclSel((p) => p.includes(id) ? p.filter((x) => x !== id) : [...p, id]); setExclDirty(true); };
  const setHour = (d: number, k: string, v: any) => { setHours((p) => p.map((h) => h.dayOfWeek === d ? { ...h, [k]: v } : h)); setHoursDirty(true); };
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  const setFld = (i: number, k: string, v: any) => setF((p: any) => { const fields = [...p.fields]; fields[i] = { ...fields[i], [k]: v }; return { ...p, fields }; });
  const toggleAmen = (k: string) => setF((p: any) => ({ ...p, amenities: p.amenities.includes(k) ? p.amenities.filter((x: string) => x !== k) : [...p.amenities, k] }));
  const feeSel = (label: string, key: string, kinds: string[]) => (
    <div className="lg-flex-1 lg-venue-workspace__div-i1">
      <label className="lg-label">{label}</label>
      <select className="lg-input" value={f[key] || ''} onChange={(e) => set(key, e.target.value || null)}>
        <option value="">— manual rate —</option>
        {feeOpts.filter((o) => kinds.includes(o.feeKind)).map((o) => <option key={o.id} value={o.id}>{o.name}{o.amount != null ? ` (${fmtMoney(o.amount)})` : ''}</option>)}
      </select>
    </div>
  );
  const form = useDialogForm();
  /* Name lives on the Details TAB of this drawer, and require() is called from
     inside that tab's JSX, so on any other tab the form declares nothing and
     "Still needed" is empty. That is the honest answer for a tabbed form: a
     refused press can only send the cursor to a control that is on screen. Name
     is filled before a venue can be created at all, so the case that matters —
     a new venue saved from the Details tab — is the one that is covered. */
  /* Build 39: Opens and Closes are gone from the Hours tab. A day's bookable window runs from
     the earliest of its business-hours and after-hours starts to the latest of their ends, so
     no booking can start before business hours or finish after the after hours. A day with no
     bands at all keeps the window it had. */
  const windowFromBands = () => {
    const byDay = (f.businessHoursByDay || {}) as Record<string, any>;
    return hours.map((h) => {
      if (h.isClosed) return h;
      const e = byDay[String((h.dayOfWeek + 1) % 7)];
      const weekday = h.dayOfWeek <= 4;
      const c = e ? (e.none ? { from: '', to: '', afterFrom: e.afterFrom || '', afterTo: e.afterTo || '' } : e)
        : { from: weekday ? f.businessHoursFrom || '' : '', to: weekday ? f.businessHoursTo || '' : '', afterFrom: f.afterHoursFrom || '', afterTo: f.afterHoursTo || '' };
      const starts = [c.from, c.afterFrom].filter(Boolean).map((x: string) => x.slice(0, 5)).sort();
      const ends = [c.to, c.afterTo].filter(Boolean).map((x: string) => x.slice(0, 5) === '23:59' ? '24:00' : x.slice(0, 5)).sort();
      if (!starts.length || !ends.length) return h;
      return { ...h, openTime: starts[0], closeTime: ends[ends.length - 1] === '24:00' ? '23:59' : ends[ends.length - 1] };
    });
  };
  async function doSave() { setBusy(true); setErr(null); try { const res: any = await api.saveVenue(f); const vid = (res && res.id) || f.id; if (vid && hoursDirty) await api.saveVenueHours(vid, windowFromBands()); if (vid && exclDirty) await api.saveVenueExclusions(vid, exclSel); onSaved(); } catch (e: any) { setErr(e.message); } finally { setBusy(false); } }
  return (
    <Drawer title={venue.id ? 'Edit venue' : 'New venue'} onClose={onClose} width={940}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(doSave, { busy })} className="lg-btn">Save</button></>}>
      {form.banner}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-inline-flex lg-p-1 lg-mb-4 lg-wrap lg-venue-workspace__box-bg-brand-tint-rounded">
        {VENUE_FORM_TABS.map(([k, l]) => (
          <button key={k} onClick={() => setVtab(k)} className={`lg-pointer lg-fs-md lg-fw-600 lg-venue-workspace__btn-borderless-rounded-2 ${(vtab === k) ? 'lg-venue-workspace__button-i44--v1a' : 'lg-venue-workspace__button-i44--v1b'}`}>{l}</button>
        ))}
      </div>
      {vtab === 'details' && (<div>
      <label className="lg-label" htmlFor={form.id('name')}>Name <RequiredMark /></label><input {...form.require('name', 'Name', f.name)} className="lg-input" value={f.name || ''} onChange={(e) => set('name', e.target.value)} />
      <label className="lg-label">Description</label><textarea className="lg-input lg-venue-workspace__textarea-min-h46" value={f.description || ''} onChange={(e) => set('description', e.target.value)} />
      <label className="lg-label">Location / address</label><input className="lg-input" value={f.locationText || ''} onChange={(e) => set('locationText', e.target.value)} />
      <div className="lg-flex lg-gap-3 lg-mt-1">
        <div className="lg-flex-1"><label className="lg-label">Latitude (map)</label><input className="lg-input" type="number" step="0.000001" placeholder="e.g. -30.5126" value={f.latitude ?? ''} onChange={(e) => set('latitude', e.target.value)} /></div>
        <div className="lg-flex-1"><label className="lg-label">Longitude (map)</label><input className="lg-input" type="number" step="0.000001" placeholder="e.g. 151.6655" value={f.longitude ?? ''} onChange={(e) => set('longitude', e.target.value)} /></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Category / subtitle</label><input className="lg-input" placeholder="e.g. Court, Hall" value={f.category || ''} onChange={(e) => set('category', e.target.value)} /></div>
        <div className="lg-flex-1"><label className="lg-label">Capacity</label><input className="lg-input" type="number" min={0} value={f.capacity || ''} onChange={(e) => set('capacity', Number(e.target.value))} /></div>
        <div className="lg-flex-1"><label className="lg-label">Min. notice (days)</label><input className="lg-input" type="number" min={0} step={1} placeholder="0 = none" value={f.minNoticeDays ?? ''} onChange={(e) => set('minNoticeDays', e.target.value === '' ? '' : Number(e.target.value))} />
          <div className="lg-hint">Bookings must be made this many days ahead (staff can waive).</div></div>
      </div>
      <label className="lg-label">Parking</label><input className="lg-input" placeholder="e.g. 40 spaces on-site, overflow on the grass verge" value={f.parkingNotes || ''} onChange={(e) => set('parkingNotes', e.target.value)} />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Venue type</label>
          <select className="lg-input" value={f.facilityType || ''} onChange={(e) => set('facilityType', e.target.value)}>
            <option value="">— select —</option>
            {facilityTypes.map((t) => <option key={t.id} value={t.name}>{t.name}</option>)}
            {f.facilityType && !facilityTypes.some((t) => t.name === f.facilityType) && <option value={f.facilityType}>{f.facilityType}</option>}
          </select>
          <div className="lg-hint">The kind of venue (Hall, Sportsground, Community Centre…). Amenities like kitchen or Wi-Fi are set on the Facilities tab.</div></div>
        <div className="lg-flex-1"><label className="lg-label">Part of (master venue)</label>
          <select className="lg-input" value={f.parentId || ''} onChange={(e) => set('parentId', e.target.value || null)}>
            <option value="">— none (top-level venue) —</option>
            {allVenues.filter((x) => x.id !== f.id).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
          <div className="lg-hint">Pick a master to make this a sub-venue (room / field) inside it.</div></div>
      </div>
      <label className="lg-flex lg-gap-2 lg-items-center lg-mt-2 lg-fs-md"><input type="checkbox" checked={f.isBookable !== false} onChange={(e) => set('isBookable', e.target.checked)} /> This is a bookable space (untick for a master / container that only groups sub-venues)</label>
      {/* Only for a venue that exists, and only for somebody who may edit one.
          On the Details tab because that is where a venue's identity is, and it
          is the tab the drawer opens on, so the one place an officer looking to
          remove a venue they have just keyed will actually look. */}
      {venue.id && canEdit && <VenueDeleteBlock facts={venueDeleteFacts(liveRow)} ask={ask} onDeleted={() => { onSaved(); }} />}
      </div>)}

      {vtab === 'facilities' && (<div>
      {/* ACTIVITY TAGS ARE GONE FROM THE FORM (build 26, staff testing 16
          November: "is there a purpose to the activity tags when the next thing
          you do is select event types?"). There was not: nothing searched them,
          and the event types below are what residents and staff search by. A
          venue that already has tags keeps them, shown on its details. */}
      {/* Moved here from the Pricing tab (crm-2026-11-06a), beside the activity tags. */}
      <div className="lg-fw-700 lg-text-brand lg-mt-4 lg-mb-1">Event types this venue takes</div>
        <div className="lg-fs-sm lg-text-muted lg-mb-2">When a resident searches by event type, only venues that take it are offered. Leave them all unticked to offer this venue for any event.</div>
        <div className="lg-flex lg-wrap lg-mb-2 lg-venue-workspace__box-gap-2">
          {allEventTypes.map((t: any) => {
            const list: string[] = Array.isArray(f.eventTypes) ? f.eventTypes : [];
            const on = list.includes(t.name);
            return <label key={t.id} className="lg-fs-md lg-inline-flex lg-gap-2 lg-items-center"><input type="checkbox" checked={on} onChange={(e) => set('eventTypes', e.target.checked ? [...list, t.name] : list.filter((x) => x !== t.name))} /> {t.name}</label>;
          })}
          {!allEventTypes.length && <span className="lg-fs-md lg-text-muted">No event types are set up yet (Venue settings).</span>}
        </div>
      <label className="lg-label">Photo</label>
      <div className="lg-flex lg-gap-3 lg-items-center lg-mb-2">
        {f.heroImage && <div className="lg-venue-workspace__box-w96-h60 lg-venue-workspace__div-i45" style={cssVars({ '--lg-venue-workspace-i45-background-image': cssPx(`url(${f.heroImage})`) })} />}
        {/* `onerror` as well as `onload`. This line sat inside the comment
            stripper blind spot that db/staffnavtest.js has now closed (the
            wildcard in the accept attribute opened a fake comment that swallowed
            it), and what nobody could see is that a photo the browser failed to
            read did NOTHING AT ALL: no preview, no message, the same "Photo"
            prompt still on screen and an officer pressing it again. Every other
            failure on this form is reported, in the useEffect above, and this was
            the one that was not. */}
        <input type="file" accept="image/*" onChange={(e) => { const file = e.target.files?.[0]; if (!file) return; const rd = new FileReader(); rd.onload = () => set('heroImage', String(rd.result)); rd.onerror = () => setErr(`"${file.name}" could not be read, so the photo has not been attached. Save it again from wherever you edited it, or choose another file.`); rd.readAsDataURL(file); }} />
        {f.heroImage && <button className="lg-btn--ghost lg-fs-sm lg-venue-workspace__btn-padded-4" onClick={() => set('heroImage', '')}>Remove</button>}
      </div>
        <div className="lg-fw-700 lg-text-brand lg-mt-4 lg-mb-2">Facilities &amp; amenities</div>
        <div className="lg-grid lg-venue-workspace__box-gap-3 lg-venue-workspace__div-i46">
          {AMENITIES.map((a) => (
            <label key={a.key} className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-pointer">
              <input type="checkbox" checked={f.amenities.includes(a.key)} onChange={() => toggleAmen(a.key)} /><span className="lg-text-muted lg-inline-flex"><Ico k={a.key} size={15} /></span>{a.label}
            </label>
          ))}
        </div>
      </div>)}

      {vtab === 'booking' && (<div>
        <div className="lg-fw-700 lg-text-brand lg-mb-1">Prices, from the Fees module</div>
        <div className="lg-fs-sm lg-text-muted lg-mb-2">This venue is charged from the Fees module for the current financial year: the fee items linked here, and the fee category chosen on each booking (Venue settings, Fee categories), which splits the hire into business hours and after hours from the Hours tab. Prices are changed in Fees and Charges, not here.</div>
        <div className="lg-flex lg-gap-3 lg-wrap">
          {feeSel('Hourly fee item', 'hourlyFeeId', ['per_unit', 'flat'])}
          {feeSel('Daily fee item', 'dailyFeeId', ['per_unit', 'flat'])}
          {feeSel('Session fee item', 'sessionFeeId', ['per_unit', 'flat'])}
          {feeSel('Bond fee item', 'bondFeeId', ['bond'])}
        </div>
        {venue.id && !f.hourlyFeeId && Number(venue.hourlyRateManual) > 0 && <div className="lg-hint">No hourly fee item is linked yet, so the hourly rate saved on this venue before ({fmtMoney(venue.hourlyRateManual)}) is still used. Link a fee item to price it from the Fees module.</div>}
        <div className="lg-flex lg-gap-3 lg-mt-3">
          <div className="lg-venue-workspace__div-i47"><label className="lg-label">Min public liability ($)</label><input className="lg-input" type="number" min={0} step="1000" placeholder="none required" value={f.minPublicLiability ?? ''} onChange={(e) => set('minPublicLiability', e.target.value)} /></div>
        </div>
        {/* ---- Approval, as a three-way rather than a tick ---------------------
            A tick cannot say "inherit", and inherit is what nearly every venue
            wants: the council sets its process once under Venue Settings, and a
            single hall its committee must approve overrides it here. It was a
            tick until migration 0284, which is why it read "requires approval"
            on every venue a council ever created, and the resident booking path
            then ignored it entirely, so nobody ever found out. */}
        <div className="lg-mt-3">
          <label className="lg-label" htmlFor="venue-approval">Paying for a booking at this venue</label>
          <select id="venue-approval" className="lg-input lg-venue-workspace__select-max-w420"
            value={f.requiresApproval == null ? '' : f.requiresApproval ? 'on' : 'off'}
            onChange={(e) => set('requiresApproval', e.target.value === '' ? null : e.target.value === 'on')}>
            <option value="">Use the council default</option>
            <option value="off">Pay straight away (no approval needed)</option>
            <option value="on">Approve first, then the hirer can pay</option>
          </select>
          <div className="lg-hint">
            Leave this on the council default unless this venue is different. Pay straight away means a resident books
            and pays in one sitting. Approve first means the booking waits for a staff decision, no invoice is raised
            until it is approved, and the hirer is told when they can pay.
          </div>
        </div>
        <label className="lg-flex lg-gap-2 lg-items-center lg-mt-2 lg-fs-md"><input type="checkbox" checked={f.isActive} onChange={(e) => set('isActive', e.target.checked)} /> Active (offered for hire)</label>
        <div className="lg-mt-4 lg-pt-3 lg-venue-workspace__box-rule-top">
          <label className="lg-label">Tentative holds for this venue</label>
          <select className="lg-input lg-venue-workspace__select-max-w320" value={f.tentativeEnabled == null ? '' : f.tentativeEnabled ? 'on' : 'off'} onChange={(e) => set('tentativeEnabled', e.target.value === '' ? null : e.target.value === 'on')}>
            <option value="">Use council default</option>
            <option value="on">Allow tentative holds</option>
            <option value="off">Do not allow tentative holds</option>
          </select>
          <div className="lg-mt-2">
            <label className="lg-label">Hold duration override (hours)</label>
            <input className="lg-input lg-venue-workspace__input-max-w160" type="number" min={0.25} step="0.25" placeholder="council default" value={f.tentativeHoldHours ?? ''} onChange={(e) => set('tentativeHoldHours', e.target.value === '' ? null : e.target.value)} />
            <div className="lg-hint">Leave blank to inherit the council-wide hold duration. Set e.g. 2 to require confirmation within 2 hours for this venue.</div>
          </div>
        </div>
      </div>)}

      {vtab === 'hours' && (<div>
        {/* ONE ROW PER DAY, WITH EVERYTHING THAT DAY IS (General Requirements,
            6 November). Opening hours, business hours and after hours used to be
            three separate places: a list of days, one set of business-hours
            times for the whole week, and a table underneath for days that
            differed. A hall open late on a Thursday and with business hours on a
            Saturday morning is now set on the Thursday and Saturday rows, and the
            fee is worked out from that day's own row. A day with no business
            hours is charged at the after-hours rate all day. */}
        <div className="lg-fw-700 lg-text-brand lg-mb-1">Operating, business and after hours</div>
        <div className="lg-fs-sm lg-text-muted lg-mb-2">Set each day's business hours and after hours. Together they are the hours the venue can be booked: a booking may start no earlier than the business hours start and must finish by the end of after hours. A booking that runs across the two is charged its business hours at the business-hours rate and the rest at the after-hours rate of the booking's fee category (Fees module), and the fee schedule shows each with its quantity. Leave a day's business hours blank and it is after hours all day.</div>
        {(() => {
          const byDay = (f.businessHoursByDay || {}) as Record<string, any>;
          const keyOf = (dow: number) => String((dow + 1) % 7);           // hours rows are Monday = 0, the bands are Sunday = 0
          const weekday = (dow: number) => dow <= 4;
          const current = (dow: number) => {
            const e = byDay[keyOf(dow)];
            if (!e) return weekday(dow)
              ? { from: f.businessHoursFrom || '', to: f.businessHoursTo || '', afterFrom: f.afterHoursFrom || '', afterTo: f.afterHoursTo || '', inherited: true }
              : { from: '', to: '', afterFrom: f.afterHoursFrom || '', afterTo: f.afterHoursTo || '', inherited: true };
            if (e.none) return { from: '', to: '', afterFrom: e.afterFrom || '', afterTo: e.afterTo || '', inherited: false };
            return { from: e.from || '', to: e.to || '', afterFrom: e.afterFrom || '', afterTo: e.afterTo || '', inherited: false };
          };
          const putBand = (dow: number, k: string, v: string) => {
            const c: any = { ...current(dow), [k]: v };
            const next = { ...byDay };
            next[keyOf(dow)] = bandOf(c);
            set('businessHoursByDay', next);
            setHoursDirty(true);   // the opening window follows the bands (build 39)
          };
          /* A day with no business hours can still have after hours (build 39), now that the
             bands are the whole of a day's hours. */
          const bandOf = (c: any) => (!c.from && !c.to)
            ? (c.afterFrom || c.afterTo ? { none: true, afterFrom: c.afterFrom, afterTo: c.afterTo } : { none: true })
            : { from: c.from, to: c.to, afterFrom: c.afterFrom, afterTo: c.afterTo };
          /* Build 39: "Copy Monday to all days" and "Copy Saturday to Sunday", the closed tick with it. */
          const copyDay = (src: number, targets: number[]) => {
            const m = current(src); const next = { ...byDay };
            for (const d of targets) next[keyOf(d)] = bandOf(m);
            set('businessHoursByDay', next);
            const so = hours.find((x) => x.dayOfWeek === src)!;
            targets.forEach((d) => setHour(d, 'isClosed', so.isClosed));
          };
          const th = (t: string) => <th key={t} className="lg-text-left lg-fs-sm lg-text-muted lg-fw-600 lg-venue-workspace__head-rule-bottom-padded-2">{t}</th>;
          const noBizCouncil = !f.businessHoursFrom && !f.businessHoursTo;
          return (<>
            <div className="lg-venue-workspace__box-scroll">
              <table className="lg-w-full lg-collapse lg-fs-md lg-mb-2">
                <thead><tr>{['Day', 'Closed', 'Business hours from', 'Business hours to', 'After hours from', 'After hours to'].map(th)}</tr></thead>
                <tbody>{hours.map((h) => {
                  const day = DOW[h.dayOfWeek]; const c = current(h.dayOfWeek);
                  return (<tr key={h.dayOfWeek} className="lg-venue-workspace__row-rule-bottom">
                    <td className="lg-fw-600 lg-venue-workspace__cell-w96-padded">{day}</td>
                    <td className="lg-venue-workspace__head-padded"><input type="checkbox" aria-label={`${day} closed`} checked={h.isClosed} onChange={(e) => setHour(h.dayOfWeek, 'isClosed', e.target.checked)} /></td>
                    {h.isClosed ? <td colSpan={4} className="lg-text-muted lg-fs-md lg-venue-workspace__head-padded">Closed all day, so it cannot be booked.</td> : <>
                      <td className="lg-venue-workspace__head-padded"><input type="time" aria-label={`${day} business hours from`} className="lg-input lg-venue-workspace__input-w110-padded" value={c.from} onChange={(e) => putBand(h.dayOfWeek, 'from', e.target.value)} /></td>
                      <td className="lg-venue-workspace__head-padded"><input type="time" aria-label={`${day} business hours to`} className="lg-input lg-venue-workspace__input-w110-padded" value={c.to} onChange={(e) => putBand(h.dayOfWeek, 'to', e.target.value)} /></td>
                      <td className="lg-venue-workspace__head-padded"><input type="time" aria-label={`${day} after hours from`} className="lg-input lg-venue-workspace__input-w110-padded" value={c.afterFrom} onChange={(e) => putBand(h.dayOfWeek, 'afterFrom', e.target.value)} /></td>
                      <td className="lg-venue-workspace__head-padded"><input type="time" aria-label={`${day} after hours to`} className="lg-input lg-venue-workspace__input-w110-padded" value={c.afterTo} onChange={(e) => putBand(h.dayOfWeek, 'afterTo', e.target.value)} /></td>
                    </>}
                  </tr>);
                })}</tbody>
              </table>
            </div>
            <div className="lg-flex lg-gap-3 lg-items-center lg-wrap lg-mb-2">
              <button type="button" className="lg-btn--ghost lg-fs-md lg-venue-workspace__btn-padded-4" onClick={() => copyDay(0, [1, 2, 3, 4, 5, 6])}>Copy Monday to all days</button>
              <button type="button" className="lg-btn--ghost lg-fs-md lg-venue-workspace__btn-padded-4" onClick={() => copyDay(5, [6])}>Copy Saturday to Sunday</button>
              {noBizCouncil && <span className="lg-fs-sm lg-text-muted">A weekday whose business hours have never been set here uses the council's business hours from Venue settings.</span>}
            </div>
            {/* Build 39: public holidays, from the council's Public Holidays register. */}
            <label className="lg-flex lg-gap-2 lg-items-center lg-mt-2 lg-fs-md"><input type="checkbox" checked={f.availablePublicHolidays !== false} onChange={(e) => set('availablePublicHolidays', e.target.checked)} /> Available on public holidays</label>
            <div className="lg-hint">Untick and neither staff nor residents can book this venue on a public holiday in the council's Public Holidays register. Staff can still override a single booking.</div>
          </>);
        })()}
        {/* Durations and the two hour bands (crm-2026-11-05d). The minimum is
            held as hours on the venue, and shown here in minutes, which is how
            a booking officer thinks about it ("60 minutes, in 15-minute steps"). */}
        <div className="lg-fw-700 lg-text-brand lg-mt-4 lg-mb-1">Booking duration</div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1"><label className="lg-label" htmlFor="venue-min-duration">Minimum event duration (minutes)</label><input id="venue-min-duration" className="lg-input" type="number" min={5} step={5} value={Math.round((Number(f.minHours) || 1) * 60)} onChange={(e) => set('minHours', Math.max(5, Number(e.target.value) || 60) / 60)} /></div>
          <div className="lg-flex-1"><label className="lg-label" htmlFor="venue-step">Booking interval (minutes)</label>
            <select id="venue-step" className="lg-input" value={f.durationStepMinutes ?? ''} onChange={(e) => set('durationStepMinutes', e.target.value === '' ? null : Number(e.target.value))}>
              <option value="">30 minutes (standard)</option>
              {[5, 10, 15, 20, 30, 45, 60, 90, 120].map((m) => <option key={m} value={m}>{m} minutes</option>)}
            </select></div>
        </div>
        <div className="lg-fs-sm lg-text-muted lg-mb-2">Event durations and start times are offered in steps of the interval, starting at the minimum. For example a 60-minute minimum in 15-minute steps offers 60, 75, 90 minutes and so on.</div>
        {venue.id && <div className="lg-flex lg-gap-3 lg-items-center lg-mt-3 lg-wrap lg-pt-3 lg-venue-workspace__box-rule-top-3">
          {/* Named for what it does, in the words of its own first option: a
              select's options are not a label, so this had no name at all. */}
          <select {...copyForm.require('copyHoursFrom', 'The venue to copy hours from', copyHoursFrom)} aria-label="Copy hours from another venue (optional)" className="lg-input lg-venue-workspace__select-w220-padded" value={copyHoursFrom} onChange={(e) => setCopyHoursFrom(e.target.value)}><option value="">Copy hours from (optional)…</option>{allVenues.filter((v) => v.id !== venue.id).map((v) => <option key={v.id} value={v.id}>{v.parentName ? `${v.parentName} — ` : ''}{v.name}</option>)}</select>
          <button {...copyForm.saveButton(async () => { setBusy(true); setNote(''); try { await api.venueCopyHours(venue.id, copyHoursFrom); const rows = await api.venueHours(venue.id); setHours((prev) => prev.map((d) => { const m = rows.find((r: any) => r.dayOfWeek === d.dayOfWeek); return m ? { dayOfWeek: d.dayOfWeek, openTime: (m.openTime || '').slice(0, 5), closeTime: (m.closeTime || '').slice(0, 5), isClosed: m.isClosed } : { dayOfWeek: d.dayOfWeek, openTime: '', closeTime: '', isClosed: false }; })); setHoursDirty(false); setNote('Hours copied.'); } finally { setBusy(false); } }, { busy })} className="lg-btn--ghost lg-fs-md lg-venue-workspace__btn-padded-2">Copy</button>
          {copyForm.banner}
          {((venue.childCount || 0) > 0 || venue.parentId) && <button className="lg-btn--ghost lg-fs-md lg-venue-workspace__btn-padded-2" disabled={busy} onClick={async () => { setBusy(true); setNote(''); try { if (hoursDirty) { await api.saveVenueHours(venue.id, hours); setHoursDirty(false); } const r = await api.venueApplyHoursToFields(venue.id); setNote(`Applied hours to ${r.applied} field${r.applied === 1 ? '' : 's'}.`); } finally { setBusy(false); } }}>Apply to all fields in this master</button>}
          {note && <span className="lg-fs-md lg-text-success">{note}</span>}
        </div>}
      </div>)}

      {vtab === 'availability' && (<div>
        <div className="lg-fw-700 lg-text-brand lg-mb-2">Shared availability</div>
        <div className="lg-fs-md lg-text-muted lg-mb-3">When this space is booked, also block these other spaces for the same time (e.g. adjoining rooms, or a combined space vs its halves). A master venue and its sub-spaces already block each other automatically.</div>
        {!venue.id && !f.parentId ? <div className="lg-text-muted lg-fs-md">Choose a master venue (on the Details tab) or save this venue first, then pick which spaces share its availability.</div>
          : exclCandidates.length === 0 ? <div className="lg-text-muted lg-fs-md">No related spaces to configure. Add sub-venues/fields under a master to use this.</div>
          : <div className="lg-flex lg-col lg-gap-2">{exclCandidates.map((c) => (
            <label key={c.id} className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-pointer">
              <input type="checkbox" checked={exclSel.includes(c.id)} onChange={() => toggleExcl(c.id)} />{c.name}{c.facilityType ? <span className="lg-text-muted"> · {c.facilityType}</span> : null}
            </label>))}
          </div>}
      </div>)}

      {vtab === 'contact' && (<div>
        <div className="lg-fw-700 lg-text-brand lg-mb-2">Contact &amp; conditions</div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1"><label className="lg-label">Contact name</label><input className="lg-input" value={f.contactName || ''} onChange={(e) => set('contactName', e.target.value)} /></div>
          <div className="lg-flex-1"><label className="lg-label">Contact phone</label><input className="lg-input" value={f.contactPhone || ''} onChange={(e) => set('contactPhone', e.target.value)} /></div>
        </div>
        <label className="lg-label">Hire conditions</label><textarea className="lg-input lg-venue-workspace__textarea-min-h46" value={f.hireConditions || ''} onChange={(e) => set('hireConditions', e.target.value)} />
        <label className="lg-label">Access notes</label><textarea className="lg-input lg-venue-workspace__textarea-min-h40" value={f.accessNotes || ''} onChange={(e) => set('accessNotes', e.target.value)} />
      </div>)}

      {vtab === 'fields' && (<div>
        <div className="lg-fw-700 lg-text-brand lg-mb-2">Custom booking fields</div>
        {(f.fields || []).map((fld: any, i: number) => (
          <div key={i} className="lg-flex lg-gap-2 lg-mb-2 lg-items-center lg-wrap">
            <input className="lg-input lg-flex-2 lg-venue-workspace__input-i48" placeholder="Label" value={fld.label || ''} onChange={(e) => setFld(i, 'label', e.target.value)} />
            {/* Found while re-measuring the button below: axe reported
                `select-name` on this control, which has no visible label of its
                own and never had a programmatic one. It is not on a menu
                destination, so no sweep had reached it. WCAG 4.1.2 (A). */}
            <select aria-label={`What kind of answer the ${fld.label || 'unnamed'} booking field takes`} className="lg-input lg-venue-workspace__select-w110" value={fld.fieldType || 'text'} onChange={(e) => setFld(i, 'fieldType', e.target.value)}>{['text', 'textarea', 'number', 'date', 'select', 'phone', 'checkbox', 'yesno'].map((x) => <option key={x}>{x}</option>)}</select>
            {fld.fieldType === 'select' && <ChoiceList label={fld.label || `field ${i + 1}`} noCommas value={choicesFromCsv(fld.options)} onChange={(xs) => setFld(i, 'options', choicesToCsv(xs))} />}
            <label className="lg-fs-sm lg-flex lg-gap-1 lg-items-center"><input type="checkbox" checked={!!fld.isRequired} onChange={(e) => setFld(i, 'isRequired', e.target.checked)} /> req</label>
            {/* Named, for the same reason as the fee-line controls below: the
                accessible name of a button whose only content is a cross is the
                cross. This one carried no `title` either, so a screen reader
                had nothing at all to fall back on. */}
            <button className="lg-btn--ghost lg-venue-workspace__btn-red-550-padded" aria-label={`Remove the ${fld.label || 'unnamed'} booking field`} title="Remove this field" onClick={() => setF((p: any) => ({ ...p, fields: p.fields.filter((_: any, j: number) => j !== i) }))}><span aria-hidden="true">×</span></button>
          </div>
        ))}
        <button className="lg-btn--ghost lg-fs-md lg-venue-workspace__btn-padded-4" onClick={() => setF((p: any) => ({ ...p, fields: [...(p.fields || []), { label: '', fieldType: 'text' }] }))}>+ Add field</button>
      </div>)}
      {confirmNode}
    </Drawer>
  );
}

// ---- Master venues & fields (hierarchy) -------------------------------------
function Chip({ children, tone = 'var(--lg-grey-50-9)', color = 'var(--lg-blue-650)' }: { children: any; tone?: string; color?: string }) {
  return <span className="lg-fs-sm lg-fw-600 lg-venue-workspace__text-rounded-padded lg-venue-workspace__span-i50" style={cssVars({ '--lg-venue-workspace-i50-background': cssPx(tone), '--lg-venue-workspace-i50-color': cssPx(color) })}>{children}</span>;
}
function Masters({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [edit, setEdit] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // Swallowed before: an empty list here reads as "no master venues set up".
  const load = () => api.venueMasters().then((r) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e.message || e)); setRows([]); });
  useEffect(() => { load(); }, []);
  return (
    <div>
      <Lead>
        <b>How sub-venues work:</b> create a top-level venue (a hall, a sportsground), then use <b>+ Add sub-venue</b> on it to create the spaces inside it (rooms, fields). A sub-venue is just a venue with its <i>“Part of (master venue)”</i> set — you can also set that on the Details tab of any venue. Untick <i>“bookable”</i> on a venue that only groups its sub-venues.
      </Lead>
      <div className="lg-flex lg-items-center lg-justify-between lg-mb-4">
        <div className="lg-fs-md lg-text-muted">{rows.length} top-level venue{rows.length === 1 ? '' : 's'}</div>
        {canEdit && <button className="lg-btn" onClick={() => setEdit({ fields: [], isActive: true, isBookable: true })}>+ New venue</button>}
      </div>
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      <div className="lg-flex lg-col lg-gap-3">
        {rows.map((m) => (
          <div key={m.id} className="lg-venue-workspace__box-bg-white-bordered-6">
            <div className="lg-flex lg-items-center lg-justify-between lg-gap-3 lg-venue-workspace__box-padded-7">
              <div className="lg-flex lg-items-center lg-gap-2">
                <span className="lg-text-muted lg-inline-flex"><Ico k="building" size={18} /></span>
                <span className="lg-fw-700 lg-venue-workspace__text-blue-850">{m.name}</span>
                {m.facilityType && <Chip>{m.facilityType}</Chip>}
                {!m.isBookable && <Chip tone="var(--lg-page)" color={BRAND}>Master · not bookable</Chip>}
                {(m.children || []).length > 0 && <Chip tone={BRAND_WASH} color={BRAND}>{m.children.length} field{m.children.length === 1 ? '' : 's'}</Chip>}
              </div>
              {canEdit && <div className="lg-flex lg-gap-2">
                <button className="lg-btn lg-fs-md lg-venue-workspace__btn-padded-4" onClick={() => setEdit({ fields: [], isActive: true, isBookable: true, parentId: m.id, facilityType: 'Field' })}>+ Add sub-venue</button>
                <button className="lg-btn--ghost lg-fs-md lg-venue-workspace__btn-padded-4" onClick={() => setEdit({ ...m })}>Edit</button>
              </div>}
            </div>
            {(m.children || []).length > 0 && <div className="lg-venue-workspace__box-rule-top-3">
              {m.children.map((ch: any) => (
                <div key={ch.id} className={`lg-flex lg-items-center lg-justify-between lg-fs-md lg-venue-workspace__box-rule-top-padded-3 ${(canEdit) ? 'lg-venue-workspace__div-i51--v1a' : 'lg-venue-workspace__div-i51--v1b'}`} onClick={() => canEdit && setEdit({ ...ch })}>
                  <div className="lg-venue-workspace__box-blue-750">{ch.name} {ch.capacity != null && <span className="lg-text-muted">· cap {ch.capacity}</span>}</div>
                  <span className="lg-text-muted lg-fs-sm">{ch.isBookable ? 'Bookable' : 'Container'}</span>
                </div>
              ))}
            </div>}
          </div>
        ))}
      </div>
      {edit && <VenueForm venue={edit} canEdit={canEdit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </div>
  );
}

// ---- Fee schedule wizard ----------------------------------------------------
function FeeSchedules({ canEdit, initialVenueId }: { canEdit: boolean; initialVenueId?: string }) {
  const [venues, setVenues] = useState<any[]>([]); const [fys, setFys] = useState<any[]>([]);
  const [venueId, setVenueId] = useState(initialVenueId || ''); const [fyId, setFyId] = useState('');
  const [sched, setSched] = useState<any>(null); const [step, setStep] = useState(0);
  const [vals, setVals] = useState<Record<string, { amount: any; amountAfter: any }>>({});
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState('');
  /* `act` is the CONFIRMATION of a copy, an apply or a fee-line save, and
     nothing else. It used to carry the refusals too, coloured by a regular
     expression run over the message text, so "Fee lines could not be saved"
     matched /save/ and was painted green. A refusal now goes to `actErr`, its
     own red alert, and is never the same region as a confirmation. */
  const [copyFrom, setCopyFrom] = useState(''); const [act, setAct] = useState(''); const [actErr, setActErr] = useState('');
  const copyFeeForm = useDialogForm();
  const [editLines, setEditLines] = useState(false);
  const [lines, setLines] = useState<any[]>([]); const [removedLines, setRemovedLines] = useState<string[]>([]);
  /* The venue and year pickers were swallowed, and so was the schedule itself:
     a failed read left the amounts blank and "Save" would then have written
     blanks over a council's adopted fees for the year. */
  const [err, setErr] = useState('');
  useEffect(() => {
    const fail = (e: any) => setErr(String(e.message || e));
    api.venues().then(setVenues).catch(fail);
    api.venueFinancialYears().then((f) => { setFys(f); const cur = f.find((y: any) => y.isCurrent) || f[0]; if (cur) setFyId(cur.id); }).catch(fail);
  }, []);
  const load = () => { if (!venueId) { setSched(null); return; } api.venueFeeScheduleFor(venueId, fyId).then((s) => { setErr(''); setSched(s); const m: any = {}; s.sections.forEach((sec: any) => sec.components.forEach((c: any) => { if (!c.inherited) m[c.id] = { amount: c.amount ?? '', amountAfter: c.amountAfter ?? '' }; })); setVals(m); setEditLines(false); setMsg(''); setAct(''); setActErr(''); }).catch((e: any) => { setSched(null); setErr(`This fee schedule could not be read. Do not save until it loads. ${String(e.message || e)}`); }); };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [venueId, fyId]);
  const setVal = (cid: string, k: string, v: any) => setVals((p) => { const cur: any = { ...(p[cid] || {}) }; if (cur.amount === undefined) cur.amount = ''; if (cur.amountAfter === undefined) cur.amountAfter = ''; cur[k] = v; return { ...p, [cid]: cur }; });
    /* A refused save used to go into `msg`, which is the GREEN role="status"
     banner, so a council told it could not change its adopted fees for the year
     read "Fees saved." in green. The refusal goes to the red region instead. */
  async function save() { setBusy(true); setMsg(''); setErr(''); try { const values = Object.entries(vals).map(([componentId, v]) => ({ componentId, amount: v.amount, amountAfter: v.amountAfter })); await api.saveVenueFeeSchedule(venueId, fyId, values); setMsg('Fees saved.'); load(); } catch (e: any) { setErr(e.message || 'Could not save'); } finally { setBusy(false); } }
  const sections = sched?.sections || [];
  const sec = sections[step];
  const pfx = (t: string) => t === 'percentage' ? '' : '$';
  const sfx = (t: string) => t === 'percentage' ? '%' : '';
  const venue = venues.find((v) => v.id === venueId);
  const isFamily = !!venue && ((venue.childCount || 0) > 0 || !!venue.parentId);
  async function doCopy() { if (!copyFrom) return; setBusy(true); setAct(''); setActErr(''); try { const r = await api.venueCopyFees(venueId, copyFrom, fyId); setAct(`Copied ${r.copied} fee value${r.copied === 1 ? '' : 's'}.`); load(); } catch (e: any) { setActErr(e.message || String(e)); } finally { setBusy(false); } }
  async function doApply() { setBusy(true); setAct(''); setActErr(''); try { const r = await api.venueApplyFeesToFields(venueId, fyId); setAct(`Applied these fees to ${r.applied} field${r.applied === 1 ? '' : 's'}.`); } catch (e: any) { setActErr(e.message || String(e)); } finally { setBusy(false); } }
  // structure editing (edit fee lines) for the active section
  const startEditLines = () => { setLines((sec?.components || []).map((c: any) => ({ id: c.id, name: c.name, groupLabel: c.groupLabel || '', valueType: c.valueType, splitHours: c.splitHours, sectionId: sec.id }))); setRemovedLines([]); setEditLines(true); };
  const mutLines = (fn: (a: any[]) => any[]) => setLines((p) => fn([...p]));
  const updLine = (i: number, k: string, v: any) => mutLines((a) => { a[i] = { ...a[i], [k]: v }; return a; });
  const addLine = () => mutLines((a) => [...a, { name: '', valueType: 'amount', splitHours: false, groupLabel: '', sectionId: sec.id, _new: true }]);
  const delLine = (i: number) => { const l = lines[i]; if (l.id) setRemovedLines((r) => [...r, l.id]); mutLines((a) => { a.splice(i, 1); return a; }); };
  const moveLine = (i: number, d: number) => mutLines((a) => { const j = i + d; if (j < 0 || j >= a.length) return a; [a[i], a[j]] = [a[j], a[i]]; return a; });
  async function saveLines() { setBusy(true); setAct(''); setActErr(''); try { let order = 10; for (const l of lines) { if (!l.name || !l.name.trim()) continue; await api.saveVenueFeeComponent({ id: l.id, sectionId: sec.id, name: l.name.trim(), groupLabel: l.groupLabel || null, valueType: l.valueType, splitHours: !!l.splitHours, sortOrder: order }); order += 10; } for (const id of removedLines) await api.deleteVenueFeeComponent(id); setAct('Fee lines saved.'); load(); } catch (e: any) { setActErr(e.message || String(e)); } finally { setBusy(false); } }
  return (
    <div>
      <div className="lg-flex lg-gap-3 lg-wrap lg-items-end lg-mb-4">
        <div><label className="lg-label">Venue / field</label>
          <select className="lg-input lg-venue-workspace__select-i52" value={venueId} onChange={(e) => setVenueId(e.target.value)}>
            <option value="">Choose a venue or field…</option>
            {venues.map((v) => <option key={v.id} value={v.id}>{v.parentName ? `${v.parentName} — ` : ''}{v.name}{!v.isBookable ? ' (master)' : ''}</option>)}
          </select></div>
        <div><label className="lg-label">Financial year</label>
          {/* Wide enough for its own longest value. At the bare S.input width
              this clipped "2026/2027 Rating Year (current)" mid-word, with no
              ellipsis, so the control showed "2026/2027 Rating Year (cu". */}
          <select className="lg-input lg-venue-workspace__select-i52" value={fyId} onChange={(e) => setFyId(e.target.value)}>{fys.map((y) => <option key={y.id} value={y.id}>{y.label || y.code}{y.isCurrent ? ' (current)' : ''}</option>)}</select></div>
      </div>
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      {!sched ? <div className="lg-text-muted">Pick a venue or field to view and edit its fees. Sub-venues inherit their master’s fees unless you set their own.</div> : <>
        {venue && !venue.isBookable && <div className="lg-text-brand lg-fs-md lg-mb-3 lg-venue-workspace__box-bg-page-bordered-3">This is a master venue — the values you set here become the default for every field beneath it.</div>}
        {canEdit && <div className="lg-flex lg-gap-3 lg-items-center lg-wrap lg-mb-4 lg-venue-workspace__box-bg-brand-wash-bordered-8">
          {/* OPTIONAL, AND SAID SO (13 November staff testing). A red "Still
              needed: The venue to copy fees from" sat beside this box all the
              time, so it read as the screen refusing to let the fees be edited
              until they were copied from somewhere. Copying is a shortcut and
              nothing else: the words say that, and the reminder only appears
              once somebody presses Copy without choosing a venue. */}
          <span className="lg-fs-md lg-text-muted">If you would like to copy fees from another venue, select it here:</span>
          <select {...copyFeeForm.require('copyFrom', 'The venue to copy fees from', copyFrom)} aria-label="Copy fees from another venue (optional)" className="lg-input lg-venue-workspace__select-w220-padded" value={copyFrom} onChange={(e) => setCopyFrom(e.target.value)}>
            <option value="">Copy fees from (optional)…</option>
            {venues.filter((v) => v.id !== venueId).map((v) => <option key={v.id} value={v.id}>{v.parentName ? `${v.parentName} — ` : ''}{v.name}</option>)}
          </select>
          <button {...copyFeeForm.saveButton(doCopy, { busy })} className="lg-btn--ghost lg-fs-md lg-venue-workspace__btn-padded-2">Copy</button>
          {copyFeeForm.banner}
          {isFamily && <button className="lg-btn--ghost lg-fs-md lg-venue-workspace__btn-padded-2" disabled={busy} onClick={doApply}>Apply these fees to all fields in this master</button>}
          <div className="lg-flex-1" />
          <span className="lg-fs-sm lg-text-muted">Fee lines are created centrally in <b>Fees &amp; Charges → Venue Fee Wizard / Venue Fee Lines</b>. Here you set the amounts per venue.</span>
          {act && <span className="lg-fs-md lg-text-success" role="status">{act}</span>}
          {actErr && <span className="lg-err lg-mb-0 lg-fs-md lg-venue-workspace__btn-padded-4" role="alert">{actErr}</span>}
        </div>}
        <div className="lg-flex lg-gap-2 lg-wrap lg-mb-5">
          {sections.map((s: any, i: number) => (
            <button key={s.id} onClick={() => { setStep(i); if (editLines) setEditLines(false); }} className={`lg-inline-flex lg-items-center lg-gap-2 lg-fs-md lg-fw-600 lg-pointer lg-venue-workspace__btn-rounded-padded-2 lg-venue-workspace__button-i54 ${(i === step) ? 'lg-venue-workspace__button-i54--v1a' : 'lg-venue-workspace__button-i54--v1b'}`} style={cssVars({ '--lg-venue-workspace-i54-border': cssPx('1px solid ' + (i === step ? PURPLE : 'var(--lg-grey-100)')) })}>
              <span className={`lg-fs-xs lg-inline-flex lg-items-center lg-justify-center lg-venue-workspace__text-w18-h18 ${(i === step) ? 'lg-venue-workspace__span-i55--v1a' : 'lg-venue-workspace__span-i55--v1b'}`}>{i + 1}</span>{s.name}
            </button>
          ))}
        </div>
        {sec && editLines ? (
          <div className="lg-venue-workspace__box-max-w760-bg-white">
            <div className="lg-fw-700 lg-text-brand lg-mb-1">Edit fee lines — {sec.name}</div>
            <div className="lg-fs-sm lg-text-muted lg-mb-3">Changes here update the fee lines for <b>every</b> venue (this is the shared structure). The amounts stay per venue.</div>
            {lines.map((l, i) => (
              <div key={l.id || `n${i}`} className="lg-flex lg-gap-2 lg-items-center lg-wrap lg-venue-workspace__box-rule-bottom-padded-4">
                {/* Icon-only: the triangles WERE the accessible name, so a
                    screen reader read two unnamed buttons on every fee line.
                    WCAG 4.1.2, Level A. */}
                <div className="lg-flex lg-col lg-gap-0 lg-venue-workspace__box-w40"><button className="lg-text-muted lg-fs-xs lg-pointer lg-p-0 lg-flex lg-items-center lg-justify-center lg-venue-workspace__btn-w40-h15" aria-label={`Move ${l.name || 'this fee line'} up`} title="Move up" onClick={() => moveLine(i, -1)}><span aria-hidden="true">▲</span></button><button className="lg-text-muted lg-fs-xs lg-pointer lg-p-0 lg-flex lg-items-center lg-justify-center lg-venue-workspace__btn-w40-h15" aria-label={`Move ${l.name || 'this fee line'} down`} title="Move down" onClick={() => moveLine(i, 1)}><span aria-hidden="true">▼</span></button></div>
                <input className="lg-input lg-venue-workspace__input-padded lg-venue-workspace__input-i56" placeholder="Fee line name" value={l.name || ''} onChange={(e) => updLine(i, 'name', e.target.value)} />
                <input className="lg-input lg-venue-workspace__input-padded lg-venue-workspace__input-i57" placeholder="Sub-heading (optional)" value={l.groupLabel || ''} onChange={(e) => updLine(i, 'groupLabel', e.target.value)} />
                <select aria-label={`How ${l.name || 'this fee line'} is expressed`} className="lg-input lg-venue-workspace__select-w130-padded" value={l.valueType} onChange={(e) => updLine(i, 'valueType', e.target.value)}>{Object.entries(TYPE_LABEL).map(([k, lb]) => <option key={k} value={k}>{lb}</option>)}</select>
                <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-venue-workspace__box-blue-750"><input type="checkbox" checked={!!l.splitHours} onChange={(e) => updLine(i, 'splitHours', e.target.checked)} /> split</label>
                <button className="lg-fs-lg lg-pointer lg-p-0 lg-flex lg-items-center lg-justify-center lg-venue-workspace__btn-w28-h28" aria-label={`Remove ${l.name || 'this fee line'}`} title="Remove fee line" onClick={() => delLine(i)}><span aria-hidden="true">×</span></button>
              </div>
            ))}
            <div className="lg-flex lg-justify-between lg-mt-3">
              <button className="lg-btn--ghost lg-fs-md lg-venue-workspace__btn-padded-2" onClick={addLine}>+ Add fee line</button>
              <button className="lg-btn" disabled={busy} onClick={saveLines}>{busy ? 'Saving…' : 'Save fee lines'}</button>
            </div>
          </div>
        ) : sec && (
        <div className="lg-venue-workspace__box-max-w720-bg-white">
          <div className="lg-fw-700 lg-text-brand lg-mb-1">{sec.name} <span className="lg-fw-400 lg-text-muted lg-fs-sm">Inc GST</span></div>
          {(() => { const groups: string[] = []; sec.components.forEach((c: any) => { const g = c.groupLabel || ''; if (!groups.includes(g)) groups.push(g); }); return groups.map((g) => (
            <div key={g} className="lg-mt-4">
              {g && <div className="lg-fw-600 lg-fs-md lg-venue-workspace__box-blue-750-spaced-2">{g}</div>}
              {sec.components.filter((c: any) => (c.groupLabel || '') === g).map((c: any) => (
                <div key={c.id} className="lg-flex lg-items-center lg-gap-3 lg-mb-3 lg-wrap">
                  <div className="lg-flex-1 lg-fs-md lg-venue-workspace__box-blue-750 lg-venue-workspace__div-i58">{c.name}{c.valueType === 'bond' && <Chip tone="var(--lg-amber-100-2)" color="var(--lg-orange-700-6)"> bond</Chip>}{c.inherited && !(vals[c.id]) && <span className="lg-fs-sm lg-ml-2 lg-venue-workspace__box-teal-700-3">inherited from {c.inheritedFrom}</span>}</div>
                  <div className="lg-flex lg-gap-3 lg-items-center">
                    <div>
                      {c.splitHours && <div className="lg-fs-xs lg-text-muted lg-mb-1">Business hours</div>}
                      <div className="lg-inline-flex lg-items-center lg-gap-1"><span className="lg-text-muted">{pfx(c.valueType)}</span>
                        <input disabled={!canEdit} className="lg-input lg-text-right lg-venue-workspace__select-w110" type="number" step="0.01"
                          value={vals[c.id]?.amount ?? ''} placeholder={c.inherited && c.amount != null ? String(c.amount) : ''}
                          onChange={(e) => setVal(c.id, 'amount', e.target.value)} /><span className="lg-text-muted">{sfx(c.valueType)}</span></div>
                    </div>
                    {c.splitHours && <div>
                      <div className="lg-fs-xs lg-text-muted lg-mb-1">After hours</div>
                      <div className="lg-inline-flex lg-items-center lg-gap-1"><span className="lg-text-muted">$</span>
                        <input disabled={!canEdit} className="lg-input lg-text-right lg-venue-workspace__select-w110" type="number" step="0.01"
                          value={vals[c.id]?.amountAfter ?? ''} placeholder={c.inherited && c.amountAfter != null ? String(c.amountAfter) : ''}
                          onChange={(e) => setVal(c.id, 'amountAfter', e.target.value)} /></div>
                    </div>}
                  </div>
                </div>
              ))}
            </div>
          )); })()}
          <div className="lg-flex lg-items-center lg-justify-between lg-mt-5 lg-pt-4 lg-venue-workspace__box-rule-top-3">
            <div className="lg-flex lg-gap-2">
              <button className="lg-btn--ghost" disabled={step === 0} onClick={() => setStep((s) => Math.max(0, s - 1))}>Previous</button>
              <button className="lg-btn--ghost" disabled={step >= sections.length - 1} onClick={() => setStep((s) => Math.min(sections.length - 1, s + 1))}>Next</button>
            </div>
            <div className="lg-flex lg-gap-3 lg-items-center">
              {msg && <span className="lg-fs-md lg-text-success">{msg}</span>}
              {canEdit && <button className="lg-btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save fees'}</button>}
            </div>
          </div>
          <div className="lg-fs-sm lg-text-muted lg-mt-3">Tip: leave a field blank to inherit the master’s value (for a sub-venue) or to leave it unset.</div>
        </div>)}
      </>}
    </div>
  );
}

// ---- Venue Fee Wizard (guided; surfaced in the Fees module) -----------------
// A friendlier, step-by-step way to set a venue/field's fee schedule for a year:
// pick the venue + year (and optionally copy last year's), then step through each
// fee section entering amounts, and Review before saving. The numbered stepper is
// clickable so you can jump straight to any section.
export function VenueFeeWizard({ canEdit }: { canEdit: boolean }) {
  const [venues, setVenues] = useState<any[]>([]); const [fys, setFys] = useState<any[]>([]);
  const [venueId, setVenueId] = useState(''); const [fyId, setFyId] = useState('');
  const [sched, setSched] = useState<any>(null);
  const [vals, setVals] = useState<Record<string, { amount: any; amountAfter: any }>>({});
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  const [copyFrom, setCopyFrom] = useState('');
  // The venue and year pickers were swallowed: a failed load left the wizard's
  // first step with nothing to choose and nothing said about why.
  useEffect(() => {
    const fail = (e: any) => setErr(String(e.message || e));
    api.venues().then(setVenues).catch(fail);
    api.venueFinancialYears().then((f) => { setFys(f); const cur = f.find((y: any) => y.isCurrent) || f[0]; if (cur) setFyId(cur.id); }).catch(fail);
  }, []);
  const load = () => { if (!venueId) { setSched(null); return; } api.venueFeeScheduleFor(venueId, fyId).then((s) => { setSched(s); const m: any = {}; s.sections.forEach((sec: any) => sec.components.forEach((c: any) => { if (!c.inherited) m[c.id] = { amount: c.amount ?? '', amountAfter: c.amountAfter ?? '' }; })); setVals(m); }).catch((e) => setErr(String(e.message || e))); };
  useEffect(() => { load(); setStep(0); /* eslint-disable-next-line */ }, [venueId, fyId]);
  const setVal = (cid: string, k: string, v: any) => setVals((p) => { const cur: any = { ...(p[cid] || {}) }; if (cur.amount === undefined) cur.amount = ''; if (cur.amountAfter === undefined) cur.amountAfter = ''; cur[k] = v; return { ...p, [cid]: cur }; });
  const sections: any[] = sched?.sections || [];
  const venue = venues.find((v) => v.id === venueId);
  const fy = fys.find((y) => y.id === fyId);
  const pfx = (t: string) => t === 'percentage' ? '' : '$';
  const sfx = (t: string) => t === 'percentage' ? '%' : '';

  async function doCopy() { if (!copyFrom) return; setBusy(true); setErr(''); setMsg(''); try { const r = await api.venueCopyFees(venueId, copyFrom, fyId); setMsg(`Copied ${r.copied} fee value${r.copied === 1 ? '' : 's'} — adjust below.`); load(); } catch (e: any) { setErr(e.message || 'Could not copy'); } finally { setBusy(false); } }
  async function save() { setBusy(true); setErr(''); setMsg(''); try { const values = Object.entries(vals).map(([componentId, v]) => ({ componentId, amount: v.amount, amountAfter: v.amountAfter })); await api.saveVenueFeeSchedule(venueId, fyId, values); setMsg('Fee schedule saved.'); load(); } catch (e: any) { setErr(e.message || 'Could not save'); } finally { setBusy(false); } }
  // Add a custom fee LINE to the central catalogue (it becomes available to every
  // venue; the amount you enter here links it to this venue for this year).
  async function addLine(sectionId: string, nl: { name: string; valueType: string; splitHours: boolean }) {
    if (!nl.name.trim()) return; setBusy(true); setErr(''); setMsg('');
    try { await api.saveVenueFeeComponent({ sectionId, name: nl.name.trim(), valueType: nl.valueType, splitHours: nl.splitHours }); setMsg(`Added "${nl.name.trim()}" — enter its amount and save.`); load(); }
    catch (e: any) { setErr(e.message || 'Could not add the fee'); } finally { setBusy(false); }
  }
  async function addSection(name: string) {
    if (!name.trim()) return; setBusy(true); setErr(''); setMsg('');
    try { const r = await api.saveVenueFeeSection({ name: name.trim() }); setMsg(`Added section "${name.trim()}".`); await load(); setTimeout(() => { const idx = (sched?.sections || []).findIndex((s: any) => s.id === r.id); if (idx >= 0) setStep(idx + 1); }, 200); }
    catch (e: any) { setErr(e.message || 'Could not add the section'); } finally { setBusy(false); }
  }

  // steps: 0 = Setup, 1..n = sections, n+1 = Review
  const steps: WizStep[] = [{ n: 'Setup', s: 'Venue & year' }, ...sections.map((s: any) => ({ n: s.name, s: 'Enter amounts' })), { n: 'Review', s: 'Confirm & save' }];
  const isSetup = step === 0;
  const isReview = step === steps.length - 1 && sections.length > 0;
  const sec = !isSetup && !isReview ? sections[step - 1] : null;
  const filled = Object.values(vals).filter((v) => v.amount !== '' && v.amount != null).length;

  const sectionBody = (s: any) => {
    const groups: string[] = []; s.components.forEach((c: any) => { const g = c.groupLabel || ''; if (!groups.includes(g)) groups.push(g); });
    return (
      <div className="lg-venue-workspace__box-max-w720">
        <div className="lg-fw-700 lg-text-brand lg-mb-1">{s.name} <span className="lg-fw-400 lg-text-muted lg-fs-sm">Inc GST</span></div>
        {groups.map((g) => (
          <div key={g} className="lg-mt-4">
            {g && <div className="lg-fw-600 lg-fs-md lg-venue-workspace__box-blue-750-spaced-2">{g}</div>}
            {s.components.filter((c: any) => (c.groupLabel || '') === g).map((c: any) => (
              <div key={c.id} className="lg-flex lg-items-center lg-gap-3 lg-mb-3 lg-wrap">
                <div className="lg-flex-1 lg-fs-md lg-venue-workspace__box-blue-750 lg-venue-workspace__div-i58">{c.name}{c.valueType === 'bond' && <Chip tone="var(--lg-amber-100-2)" color="var(--lg-orange-700-6)"> bond</Chip>}{c.inherited && !(vals[c.id]) && <span className="lg-fs-sm lg-ml-2 lg-venue-workspace__box-teal-700-3">inherited from {c.inheritedFrom}</span>}</div>
                <div className="lg-flex lg-gap-3 lg-items-center">
                  <div>
                    {c.splitHours && <div className="lg-fs-xs lg-text-muted lg-mb-1">Business hours</div>}
                    <div className="lg-inline-flex lg-items-center lg-gap-1"><span className="lg-text-muted">{pfx(c.valueType)}</span>
                      <input disabled={!canEdit} className="lg-input lg-text-right lg-mb-0 lg-venue-workspace__select-w110" type="number" step="0.01"
                        value={vals[c.id]?.amount ?? ''} placeholder={c.inherited && c.amount != null ? String(c.amount) : ''}
                        onChange={(e) => setVal(c.id, 'amount', e.target.value)} /><span className="lg-text-muted">{sfx(c.valueType)}</span></div>
                  </div>
                  {c.splitHours && <div>
                    <div className="lg-fs-xs lg-text-muted lg-mb-1">After hours</div>
                    <div className="lg-inline-flex lg-items-center lg-gap-1"><span className="lg-text-muted">$</span>
                      <input disabled={!canEdit} className="lg-input lg-text-right lg-mb-0 lg-venue-workspace__select-w110" type="number" step="0.01"
                        value={vals[c.id]?.amountAfter ?? ''} placeholder={c.inherited && c.amountAfter != null ? String(c.amountAfter) : ''}
                        onChange={(e) => setVal(c.id, 'amountAfter', e.target.value)} /></div>
                  </div>}
                </div>
              </div>
            ))}
          </div>
        ))}
        {canEdit && <AddFeeLineInline sectionName={s.name} busy={busy} onAdd={(nl) => addLine(s.id, nl)} />}
        <div className="lg-fs-sm lg-text-muted lg-mt-3">Leave a field blank to inherit the master venue's value (for a sub-venue) or to leave it unset. New fee lines are added to the central catalogue (available to every venue); the amount you set here links the fee to this venue.</div>
      </div>
    );
  };

  return (
    <div>
      <p className="lg-fs-md lg-mt-0 lg-venue-workspace__box-blue-750">A guided way to set a venue or field's fee schedule for a financial year — pick the venue and year, optionally copy last year's fees, then step through each fee section. Click any numbered step to jump straight to it.</p>
      {msg && <div className="lg-banner lg-mb-3 lg-venue-workspace__box-bg-success-wash-green-750" role="status">{msg}</div>}
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}

      {!venueId || sections.length === 0 ? (
        // Setup only until a venue is chosen and its sections load.
        <div className="lg-p-5 lg-venue-workspace__box-max-w640-bg-white">
          <SetupFields venues={venues} fys={fys} venueId={venueId} setVenueId={setVenueId} fyId={fyId} setFyId={setFyId} copyFrom={copyFrom} setCopyFrom={setCopyFrom} doCopy={doCopy} busy={busy} canEdit={canEdit} />
        </div>
      ) : (
        <Wizard steps={steps} step={step} onStep={setStep} maxStep={steps.length - 1}
          onNext={() => { setStep((s) => Math.min(steps.length - 1, s + 1)); return true; }}
          onBack={() => setStep((s) => Math.max(0, s - 1))}
          onFinish={save} finishLabel={busy ? 'Saving…' : 'Save fee schedule'} finishing={busy}>
          {isSetup && <div className="lg-venue-workspace__box-max-w640">
            <SetupFields venues={venues} fys={fys} venueId={venueId} setVenueId={setVenueId} fyId={fyId} setFyId={setFyId} copyFrom={copyFrom} setCopyFrom={setCopyFrom} doCopy={doCopy} busy={busy} canEdit={canEdit} />
            {canEdit && <div className="lg-mt-4 lg-pt-4 lg-venue-workspace__box-rule-top-3">
              <AddSectionInline busy={busy} onAdd={addSection} />
            </div>}
          </div>}
          {sec && sectionBody(sec)}
          {isReview && <div className="lg-venue-workspace__box-max-w640">
            <div className="lg-fw-700 lg-text-brand lg-mb-3">Review</div>
            <div className="lg-p-4 lg-fs-base lg-venue-workspace__box-bordered-rounded">
              <Row k="Venue / field" v={venue ? `${venue.parentName ? venue.parentName + ' — ' : ''}${venue.name}` : '—'} />
              <Row k="Financial year" v={fy ? (fy.label || fy.code) : '—'} />
              <Row k="Fee sections" v={String(sections.length)} />
              <Row k="Amounts entered" v={`${filled} value${filled === 1 ? '' : 's'}`} />
            </div>
            <div className="lg-fs-md lg-text-muted lg-mt-3">Saving writes these amounts for {fy ? (fy.label || fy.code) : 'the selected year'}. You can come back and adjust any section at any time.</div>
          </div>}
        </Wizard>
      )}
    </div>
  );
}
function AddFeeLineInline({ sectionName, busy, onAdd }: { sectionName: string; busy: boolean; onAdd: (nl: { name: string; valueType: string; splitHours: boolean }) => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(''); const [valueType, setValueType] = useState('amount'); const [splitHours, setSplitHours] = useState(false);
  const form = useDialogForm();
  if (!open) return <button className="lg-btn--ghost lg-mt-3" onClick={() => setOpen(true)}>+ Add a fee to “{sectionName}”</button>;
  return (
    <div className="lg-mt-3 lg-p-3 lg-venue-workspace__box-bg-grey-25-bordered">
      <div className="lg-fw-600 lg-fs-md lg-mb-2">Add a custom fee to “{sectionName}”</div>
      <div className="lg-flex lg-gap-2 lg-items-center lg-wrap">
        <input {...form.require('name', 'Fee name', name)} autoFocus className="lg-input lg-mb-0 lg-venue-workspace__input-i60" placeholder="Fee name (e.g. Extra cleaning) *" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && name.trim()) { onAdd({ name, valueType, splitHours }); setOpen(false); setName(''); } }} />
        <select aria-label="How this fee line is expressed" className="lg-input lg-mb-0 lg-venue-workspace__select-w150" value={valueType} onChange={(e) => setValueType(e.target.value)}>
          <option value="amount">Amount ($)</option><option value="bond">Bond ($)</option><option value="percentage">Percentage (%)</option>
        </select>
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-venue-workspace__box-blue-750"><input type="checkbox" checked={splitHours} onChange={(e) => setSplitHours(e.target.checked)} /> business/after-hours split</label>
        <button {...form.saveButton(() => { onAdd({ name, valueType, splitHours }); setOpen(false); setName(''); }, { busy })} className="lg-btn">Add fee</button>
        <button className="lg-btn--ghost" onClick={() => { setOpen(false); setName(''); }}>Cancel</button>
        {form.whyDisabled}
      </div>
      {form.banner}
      <div className="lg-fs-sm lg-text-muted lg-mt-2">This creates the fee once in the central catalogue (Fees &amp; Charges → Venue Fee Lines) and makes it available to every venue.</div>
    </div>
  );
}
function AddSectionInline({ busy, onAdd }: { busy: boolean; onAdd: (name: string) => void }) {
  const [open, setOpen] = useState(false); const [name, setName] = useState('');
  const form = useDialogForm();
  if (!open) return <button className="lg-btn--ghost" onClick={() => setOpen(true)}>+ Add a fee section</button>;
  return (
    <div className="lg-flex lg-gap-2 lg-items-center lg-wrap">
      <input {...form.require('name', 'Section name', name)} autoFocus className="lg-input lg-mb-0 lg-venue-workspace__input-i61" placeholder="Section name (e.g. Kitchen & Catering) *" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && name.trim()) { onAdd(name); setOpen(false); setName(''); } }} />
      <button {...form.saveButton(() => { onAdd(name); setOpen(false); setName(''); }, { busy })} className="lg-btn">Add section</button>
      <button className="lg-btn--ghost" onClick={() => { setOpen(false); setName(''); }}>Cancel</button>
      {form.whyDisabled}
      {form.banner}
    </div>
  );
}
function SetupFields({ venues, fys, venueId, setVenueId, fyId, setFyId, copyFrom, setCopyFrom, doCopy, busy, canEdit }: any) {
  const copyForm = useDialogForm();
  return (
    <>
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-flex-1 lg-venue-workspace__div-i62"><label className="lg-label">Venue / field<span className="lg-text-danger"> *</span></label>
          <select className="lg-input lg-w-full" value={venueId} onChange={(e) => setVenueId(e.target.value)}>
            <option value="">Choose a venue or field…</option>
            {venues.map((v: any) => <option key={v.id} value={v.id}>{v.parentName ? `${v.parentName} — ` : ''}{v.name}{!v.isBookable ? ' (master)' : ''}</option>)}
          </select></div>
        <div className="lg-venue-workspace__box-w220"><label className="lg-label">Financial year</label>
          <select className="lg-input lg-w-full" value={fyId} onChange={(e) => setFyId(e.target.value)}>{fys.map((y: any) => <option key={y.id} value={y.id}>{y.label || y.code}{y.isCurrent ? ' (current)' : ''}</option>)}</select></div>
      </div>
      {venueId && canEdit && <div className="lg-flex lg-gap-2 lg-items-end lg-mt-3">
        <div className="lg-flex-1"><label className="lg-label">If you would like to copy fees from another venue, select it here (optional)</label>
          <select {...copyForm.require('copyFrom', 'The venue to copy fees from', copyFrom)} className="lg-input lg-w-full" value={copyFrom} onChange={(e) => setCopyFrom(e.target.value)}>
            <option value="">Copy fees from (optional)…</option>
            {venues.filter((v: any) => v.id !== venueId).map((v: any) => <option key={v.id} value={v.id}>{v.parentName ? `${v.parentName} — ` : ''}{v.name}</option>)}
          </select></div>
        <button {...copyForm.saveButton(doCopy, { busy })} className="lg-btn--ghost">Copy</button>
      </div>}
      {copyForm.banner}
      {!venueId && <div className="lg-fs-md lg-text-muted lg-mt-3">Pick a venue to start the guided fee schedule.</div>}
    </>
  );
}

// ---- Incomplete hours or fees ----------------------------------------------
function Incomplete({ onFees, canEdit = false }: { onFees?: (venueId: string) => void; canEdit?: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  // Swallowed before, and this is the one register whose empty state is a claim:
  // "Nothing outstanding — every venue has hours and fees set." A failed load
  // said that while it was not known to be true.
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.venueIncomplete().then((r) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e.message || e)); setRows([]); }); }, []);
  const cols: GridCol[] = [
    { key: 'name', label: 'Venue / field' },
    { key: 'facilityType', label: 'Facility' },
    { key: 'parentName', label: 'Part of', render: (r) => r.parentName || '—' },
    { key: 'missing', label: 'Missing', render: (r) => <span className="lg-inline-flex lg-gap-2">{r.missingHours && <Chip tone="var(--lg-red-50)" color="var(--lg-red-600-2)">Hours</Chip>}{r.missingFees && <Chip tone="var(--lg-amber-100-2)" color="var(--lg-orange-700-6)">Fees</Chip>}</span> },
    /* FIX IT FROM HERE (build 26, staff testing 16 November). The list named
       what was missing and left the officer to go and find where to set it. */
    ...(canEdit ? [{ key: 'fix', label: 'Fix', value: () => '', render: (r: any) => <span className="lg-inline-flex lg-gap-2">
      {r.missingHours && <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={(e) => { e.stopPropagation(); openHours(r.id); }}>Set hours</button>}
      {r.missingFees && onFees && <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={(e) => { e.stopPropagation(); onFees(r.id); }}>Set fees</button>}
    </span> }] : []),
  ];
  const [editVenue, setEditVenue] = useState<any | null>(null);
  const reload = () => api.venueIncomplete().then((r) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e.message || e)); setRows([]); });
  const openHours = (id: string) => { api.venues().then((vs: any[]) => { const v = vs.find((x) => x.id === id); if (v) setEditVenue(v); else setErr('That venue could not be found. Refresh the list and try again.'); }).catch((e: any) => setErr(String(e.message || e))); };
  return (<>
    <div className="lg-fs-md lg-text-muted lg-mb-3">Bookable venues and fields that are missing their operating hours or a fee schedule for the current financial year.{canEdit ? ' Set hours opens the venue at its Hours tab; Set fees opens its fee schedule.' : ''}</div>
    <DataGrid gridId="venue-incomplete" columns={cols} rows={rows} error={err} empty="Nothing outstanding. Every venue has its hours and its fees set." />
    {editVenue && <VenueForm venue={editVenue} canEdit={canEdit} initialTab="hours" onClose={() => setEditVenue(null)} onSaved={() => { setEditVenue(null); reload(); }} />}
  </>);
}

// ---- Breakdown by field or venue -------------------------------------------
/* `onGo` is the workspace's own tab setter, the same one Dashboard is already
   handed. The empty state below names Master Venues & Fields, which is a tab of
   THIS workspace, so the officer reading it already holds whatever the module
   required to open the screen and there is nothing further to gate on. */
function Breakdown({ onGo }: { onGo: (t: string) => void }) {
  const [rows, setRows] = useState<any[]>([]);
  // Swallowed before: an empty breakdown reads as a council with no venues.
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.venueBreakdown().then((r) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e.message || e)); setRows([]); }); }, []);
  const cols: GridCol[] = [
    { key: 'name', label: 'Venue / field', render: (r) => <span className={`${(r.parentName) ? 'lg-venue-workspace__span-i63--v1a' : 'lg-venue-workspace__span-i63--v1b'}`}>{r.name}</span> },
    { key: 'facilityType', label: 'Facility' },
    { key: 'parentName', label: 'Part of', render: (r) => r.parentName || '—' },
    { key: 'bookings', label: 'Bookings', align: 'right' },
    { key: 'feeValue', label: 'Hire fee value', align: 'right', render: (r) => fmtMoney(r.feeValue) },
    { key: 'bondsHeld', label: 'Bonds held', align: 'right', render: (r) => fmtMoney(r.bondsHeld) },
  ];
  return <DataGrid gridId="venue-breakdown" columns={cols} rows={rows} error={err} empty={emptyState('No venues yet.', <>A venue is a hall, field or facility the council hires out. Add them under <EmptyStateLink onGo={() => onGo('masters')}>Master Venues &amp; Fields</EmptyStateLink>, with their hours and their fees, before anybody can book one.</>)} />;
}

// ---- Fee-line configuration (inline editor; surfaced in the Fees module) -----
const TYPE_LABEL: Record<string, string> = { amount: 'Amount ($)', bond: 'Bond ($)', percentage: 'Percentage (%)' };
export function VenueFeeLinesEditor({ canEdit }: { canEdit: boolean }) {
  const [sections, setSections] = useState<any[]>([]);
  const [removed, setRemoved] = useState<string[]>([]);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  // Swallowed before: a failed load left the shared fee structure blank, and
  // "Save changes" on a blank structure is how a council's fee lines get wiped.
  const load = () => api.venueFeeSections().then((s) => { setErr(''); setSections(s.map((sec: any) => ({ ...sec, components: sec.components.map((c: any) => ({ ...c })) }))); setRemoved([]); setDirty(false); setMsg(''); }).catch((e: any) => setErr(String(e.message || e)));
  useEffect(() => { load(); }, []);
  const mut = (fn: (secs: any[]) => any[]) => { setSections((prev) => fn(prev.map((s) => ({ ...s, components: [...s.components] })))); setDirty(true); setMsg(''); };
  const upd = (si: number, ci: number, k: string, v: any) => mut((s) => { s[si].components[ci] = { ...s[si].components[ci], [k]: v }; return s; });
  const add = (si: number) => mut((s) => { s[si].components.push({ name: '', valueType: 'amount', splitHours: false, groupLabel: '', sectionId: s[si].id, _new: true }); return s; });
  const del = (si: number, ci: number) => { const c = sections[si].components[ci]; if (c.id) setRemoved((r) => [...r, c.id]); mut((s) => { s[si].components.splice(ci, 1); return s; }); };
  const move = (si: number, ci: number, dir: number) => mut((s) => { const arr = s[si].components; const j = ci + dir; if (j < 0 || j >= arr.length) return s; [arr[ci], arr[j]] = [arr[j], arr[ci]]; return s; });
  /* A refusal used to be written into `msg` as well, and the one region that
     showed it picked its colour by comparing the text to the literal "Saved.".
     So a refused write was shown in the same place a confirmation is, carried no
     role at all, and any message the server happened to phrase as "Saved." would
     have been painted green. The refusal now goes to `err`, which already has a
     red alert of its own below. */
  async function save() {
    setBusy(true); setMsg(''); setErr('');
    try {
      for (const sec of sections) { let order = 10; for (const c of sec.components) { if (!c.name || !c.name.trim()) continue; await api.saveVenueFeeComponent({ id: c.id, sectionId: sec.id, name: c.name.trim(), groupLabel: c.groupLabel || null, valueType: c.valueType, splitHours: !!c.splitHours, sortOrder: order }); order += 10; } }
      for (const id of removed) await api.deleteVenueFeeComponent(id);
      setMsg('Saved.'); load();
    } catch (e: any) { setErr(e.message || 'Could not save'); } finally { setBusy(false); }
  }
  const headCell = (t: string, w: any) => <div className={`lg-fs-xs lg-fw-700 lg-text-muted lg-uppercase lg-venue-workspace__box-tracked lg-venue-workspace__div-i64 ${(typeof w === 'number') ? '' : 'lg-venue-workspace__div-i64--v1b'}`} style={cssVars({ '--lg-venue-workspace-i64-width': cssPx(w), '--lg-venue-workspace-i64-flex': !(typeof w === 'number') ? w : undefined })}>{t}</div>;
  return (
    <div>
      <div className="lg-flex lg-items-center lg-justify-between lg-gap-3 lg-mb-4 lg-wrap">
        <div className="lg-fs-md lg-text-muted lg-venue-workspace__box-max-w600">The <b>central catalogue</b> of venue fee lines. Create and organise them once here (by section); the dollar amounts are then set per venue and financial year in the <b>Venue Fee Wizard</b> or on each venue. You can also add a custom fee straight from the wizard.</div>
        {/* BOTH LEFT DEAD DELIBERATELY, and `!dirty` is not a required field: it
            is "nothing has been changed", so there is no field to name and nothing
            for either button to do. Discard and Save changes on an untouched
            catalogue are both no-ops, and a live button that does nothing is
            worse than a dead one that cannot. This is the whole editor, not one
            control, so there is nowhere to put a cursor either. */}
        {canEdit && <div className="lg-flex lg-gap-3 lg-items-center">{msg && <span className="lg-fs-md lg-text-success" role="status">{msg}</span>}<button className="lg-btn--ghost" title="Nothing has been changed yet, so there is nothing to discard." disabled={!dirty || busy} onClick={load}>Discard</button><button className="lg-btn" title="Nothing has been changed yet." disabled={!dirty || busy} onClick={save}>{busy ? 'Saving…' : 'Save changes'}</button></div>}
      </div>
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      {canEdit && <div className="lg-mb-4"><AddSectionInline busy={busy} onAdd={async (name: string) => { try { await api.saveVenueFeeSection({ name }); load(); } catch (e: any) { setErr(e.message || 'Could not add'); } }} /></div>}
      {/* ====================================================================
          ONE FEE SECTION AT A TIME.

          Measured across all 245 staff screens this was the third longest in
          the product at 3.4 screens: every fee section stacked, each with its
          own column header and its own rows, so the last section was two and a
          half screens below the fold.

          A council sets up hall hire fees on one day and sportsground fees on
          another. They are not compared, so nothing is lost by putting them
          side by side, and the count on each tab is what the stack made
          somebody scroll to find out.

          Everything that is about the WHOLE catalogue stays above the strip:
          the explanation, "add a section", and Discard and Save changes. Those
          last two matter most — `dirty` spans every section, so a Save button
          that lived inside a tab would be a Save for edits made on another one.
          ================================================================= */}
      {sections.length > 1 ? (
        <ScreenTabs remember="venue-fee-lines" tabs={sections.map((s, si) => ({
          key: String(s.id),
          label: s.name,
          badge: <TabBadge n={s.components.length} title={`${s.components.length} fee line(s) in ${s.name}`} />,
          render: () => (
            <div className="lg-venue-workspace__box-bg-white-bordered-7">
          <div key={s.id} className="lg-venue-workspace__box-bg-white-bordered-7">
            {/* No heading: the tab above already carries the section's name
                and its count, and a panel that repeats its own tab's name is
                the duplicate heading this pass removed elsewhere. */}
            {s.components.length > 0 && (
              <div className="lg-flex lg-gap-3 lg-items-center lg-venue-workspace__box-rule-bottom-padded-5">
                {canEdit && <div className="lg-venue-workspace__box-w40" />}
                {headCell('Fee line', '2 1 160px')}
                {headCell('Sub-heading', '1.4 1 120px')}
                {headCell('Type', 132 as any)}
                {headCell('Hours split', 150 as any)}
                {canEdit && <div className="lg-venue-workspace__box-w30" />}
              </div>
            )}
            {s.components.map((c: any, ci: number) => (
              <div key={c.id || `new-${ci}`} className="lg-flex lg-gap-3 lg-items-center lg-venue-workspace__box-rule-bottom-padded-6">
                {canEdit && <div className="lg-flex lg-col lg-gap-0 lg-venue-workspace__box-w40">
                  {/* ---- THE WORDS GO IN `aria-label`, NOT IN `title` ---------
                      A `title` is exposed to assistive technology as the
                      DESCRIPTION, not as the name, so the accessible name of
                      each of these was the triangle itself. Measured on the
                      running build: a screen reader announced "black
                      up-pointing triangle", and a voice-control user had no
                      name to say, so the control could not be operated by voice
                      at all. 99 of the 103 glyph-named buttons in the whole
                      product were the three on each row of this editor.
                      The name says WHICH fee line, because a register of them
                      all reading "Move up" thirty-three times over is a list a
                      screen-reader user cannot navigate. The glyph is
                      decoration and is hidden, so it cannot creep back into the
                      name. WCAG 1.1.1 (A), 4.1.2 (A), 2.5.3 (A). */}
                  <button className="lg-text-muted lg-fs-xs lg-pointer lg-p-0 lg-flex lg-items-center lg-justify-center lg-venue-workspace__btn-w40-h15" aria-label={`Move ${c.name || 'this fee line'} up`} title="Move up" onClick={() => move(si, ci, -1)}><span aria-hidden="true">▲</span></button>
                  <button className="lg-text-muted lg-fs-xs lg-pointer lg-p-0 lg-flex lg-items-center lg-justify-center lg-venue-workspace__btn-w40-h15" aria-label={`Move ${c.name || 'this fee line'} down`} title="Move down" onClick={() => move(si, ci, 1)}><span aria-hidden="true">▼</span></button>
                </div>}
                <input disabled={!canEdit} className="lg-input lg-venue-workspace__input-padded lg-venue-workspace__input-i65" placeholder="Fee line name" value={c.name || ''} onChange={(e) => upd(si, ci, 'name', e.target.value)} />
                <input disabled={!canEdit} className="lg-input lg-venue-workspace__input-padded lg-venue-workspace__input-i66" placeholder="(optional)" value={c.groupLabel || ''} onChange={(e) => upd(si, ci, 'groupLabel', e.target.value)} />
                <select disabled={!canEdit} aria-label={`How ${c.name || 'this fee line'} is expressed`} className="lg-input lg-venue-workspace__select-w132-padded" value={c.valueType} onChange={(e) => upd(si, ci, 'valueType', e.target.value)}>{Object.entries(TYPE_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
                <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-venue-workspace__label-w150-blue-750"><input type="checkbox" disabled={!canEdit} checked={!!c.splitHours} onChange={(e) => upd(si, ci, 'splitHours', e.target.checked)} /> Business/after</label>
                {canEdit && <button className="lg-fs-lg lg-pointer lg-p-0 lg-flex lg-items-center lg-justify-center lg-venue-workspace__btn-w30-h30" aria-label={`Remove ${c.name || 'this fee line'}`} title="Remove fee line" onClick={() => del(si, ci)}><span aria-hidden="true">×</span></button>}
              </div>
            ))}
            {canEdit && <button className="lg-btn--ghost lg-mt-3 lg-fs-md lg-venue-workspace__btn-padded-2" onClick={() => add(si)}>+ Add fee line</button>}
          </div>
            </div>
          ),
        }))} />
      ) : (
      <div className="lg-flex lg-col lg-gap-4">
        {sections.map((s, si) => (
          <div key={s.id} className="lg-venue-workspace__box-bg-white-bordered-7">
          <div key={s.id} className="lg-venue-workspace__box-bg-white-bordered-7">
            <div className="lg-flex lg-items-center lg-justify-between lg-mb-3">
              <div className="lg-fw-700 lg-text-brand">{s.name} <span className="lg-fw-400 lg-text-muted lg-fs-md">· {s.components.length} line{s.components.length === 1 ? '' : 's'}</span></div>
            </div>
            {s.components.length > 0 && (
              <div className="lg-flex lg-gap-3 lg-items-center lg-venue-workspace__box-rule-bottom-padded-5">
                {canEdit && <div className="lg-venue-workspace__box-w40" />}
                {headCell('Fee line', '2 1 160px')}
                {headCell('Sub-heading', '1.4 1 120px')}
                {headCell('Type', 132 as any)}
                {headCell('Hours split', 150 as any)}
                {canEdit && <div className="lg-venue-workspace__box-w30" />}
              </div>
            )}
            {s.components.map((c: any, ci: number) => (
              <div key={c.id || `new-${ci}`} className="lg-flex lg-gap-3 lg-items-center lg-venue-workspace__box-rule-bottom-padded-6">
                {canEdit && <div className="lg-flex lg-col lg-gap-0 lg-venue-workspace__box-w40">
                  {/* ---- THE WORDS GO IN `aria-label`, NOT IN `title` ---------
                      A `title` is exposed to assistive technology as the
                      DESCRIPTION, not as the name, so the accessible name of
                      each of these was the triangle itself. Measured on the
                      running build: a screen reader announced "black
                      up-pointing triangle", and a voice-control user had no
                      name to say, so the control could not be operated by voice
                      at all. 99 of the 103 glyph-named buttons in the whole
                      product were the three on each row of this editor.
                      The name says WHICH fee line, because a register of them
                      all reading "Move up" thirty-three times over is a list a
                      screen-reader user cannot navigate. The glyph is
                      decoration and is hidden, so it cannot creep back into the
                      name. WCAG 1.1.1 (A), 4.1.2 (A), 2.5.3 (A). */}
                  <button className="lg-text-muted lg-fs-xs lg-pointer lg-p-0 lg-flex lg-items-center lg-justify-center lg-venue-workspace__btn-w40-h15" aria-label={`Move ${c.name || 'this fee line'} up`} title="Move up" onClick={() => move(si, ci, -1)}><span aria-hidden="true">▲</span></button>
                  <button className="lg-text-muted lg-fs-xs lg-pointer lg-p-0 lg-flex lg-items-center lg-justify-center lg-venue-workspace__btn-w40-h15" aria-label={`Move ${c.name || 'this fee line'} down`} title="Move down" onClick={() => move(si, ci, 1)}><span aria-hidden="true">▼</span></button>
                </div>}
                <input disabled={!canEdit} className="lg-input lg-venue-workspace__input-padded lg-venue-workspace__input-i65" placeholder="Fee line name" value={c.name || ''} onChange={(e) => upd(si, ci, 'name', e.target.value)} />
                <input disabled={!canEdit} className="lg-input lg-venue-workspace__input-padded lg-venue-workspace__input-i66" placeholder="(optional)" value={c.groupLabel || ''} onChange={(e) => upd(si, ci, 'groupLabel', e.target.value)} />
                <select disabled={!canEdit} aria-label={`How ${c.name || 'this fee line'} is expressed`} className="lg-input lg-venue-workspace__select-w132-padded" value={c.valueType} onChange={(e) => upd(si, ci, 'valueType', e.target.value)}>{Object.entries(TYPE_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
                <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-venue-workspace__label-w150-blue-750"><input type="checkbox" disabled={!canEdit} checked={!!c.splitHours} onChange={(e) => upd(si, ci, 'splitHours', e.target.checked)} /> Business/after</label>
                {canEdit && <button className="lg-fs-lg lg-pointer lg-p-0 lg-flex lg-items-center lg-justify-center lg-venue-workspace__btn-w30-h30" aria-label={`Remove ${c.name || 'this fee line'}`} title="Remove fee line" onClick={() => del(si, ci)}><span aria-hidden="true">×</span></button>}
              </div>
            ))}
            {canEdit && <button className="lg-btn--ghost lg-mt-3 lg-fs-md lg-venue-workspace__btn-padded-2" onClick={() => add(si)}>+ Add fee line</button>}
          </div>
          </div>
        ))}
      </div>
      )}
    </div>
  );
}

// ---- Venues & Fields map ----------------------------------------------------
/* WHEN THE STREET MAP CANNOT BE FETCHED (13 November staff testing: "I don't
   even know what's happening here"). The street map comes from the internet,
   and a council PC without it was shown a grey box and a paragraph about
   unpkg.com. Now the venues are still drawn where they are in relation to one
   another, on a plain plan made here with nothing fetched, each one named, with
   the list under it and one short line saying the street map is not available. */
function OfflinePlan({ rows }: { rows: any[] }) {
  const pts = rows.map((r) => ({ r, lat: Number(r.latitude), lng: Number(r.longitude) })).filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
  const W = 1000, H = 440, pad = 60;
  const minLat = Math.min(...pts.map((p) => p.lat)), maxLat = Math.max(...pts.map((p) => p.lat));
  const minLng = Math.min(...pts.map((p) => p.lng)), maxLng = Math.max(...pts.map((p) => p.lng));
  const spanLat = Math.max(maxLat - minLat, 0.0005), spanLng = Math.max(maxLng - minLng, 0.0005);
  const x = (lng: number) => pad + ((lng - minLng) / spanLng) * (W - 2 * pad);
  const y = (lat: number) => H - pad - ((lat - minLat) / spanLat) * (H - 2 * pad);
  return (
    <>
      <div className="lg-offline-plan__note" role="status">The street map is not available on this computer, so the venues are shown on a plain plan instead (north is up). Their places are exact; only the streets are missing.</div>
      <details className="lg-offline-plan__why"><summary>For your IT team</summary>{LEAFLET_UNREACHABLE}</details>
      <svg className="lg-offline-plan__svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Plan of ${pts.length} venue${pts.length === 1 ? '' : 's'}`}>
        <rect className="lg-offline-plan__ground" x="0" y="0" width={W} height={H} rx="8" />
        {pts.map((p) => (
          <g key={p.r.id || p.r.name}>
            <circle className="lg-offline-plan__dot" cx={x(p.lng)} cy={y(p.lat)} r="9" />
            {/* Named on the side with room, so a venue near the right edge is not cut off. */}
            <text className="lg-offline-plan__label" x={x(p.lng) > W * 0.62 ? x(p.lng) - 14 : x(p.lng) + 14} y={y(p.lat) + 5} textAnchor={x(p.lng) > W * 0.62 ? 'end' : 'start'}>{p.r.name}</text>
          </g>
        ))}
      </svg>
      <table className="lg-table lg-table--plain lg-mt-2">
        <thead><tr><th>Venue or field</th><th>Type</th><th>Where</th><th>Latitude</th><th>Longitude</th></tr></thead>
        <tbody>{pts.map((p) => <tr key={p.r.id || p.r.name}><td>{p.r.name}</td><td>{p.r.facilityType || ''}</td><td>{p.r.locationText || ''}</td><td>{p.lat.toFixed(5)}</td><td>{p.lng.toFixed(5)}</td></tr>)}</tbody>
      </table>
    </>
  );
}

function VenueMap() {
  const [rows, setRows] = useState<any[]>([]); const mapEl = useRef<HTMLDivElement>(null); const [ready, setReady] = useState(false);
  const [mapFailed, setMapFailed] = useState(false);
  // Swallowed before: a failed load showed "No venues have map coordinates yet."
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.venueMap().then((r) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e.message || e)); setRows([]); }); }, []);
  /* The third copy of the same silent failure: `onload` with no `onerror`, so a
   * blocked CDN left a 480px empty box under "Venues and fields plotted from
   * their map coordinates" — a sentence that makes the emptiness read as "no
   * venues have coordinates", which is a different problem an officer would then
   * go and try to fix in the data. Shared loader, and the box says what happened. */
  useEffect(() => {
    let cancelled = false;
    ensureLeaflet()
      .then(() => { if (!cancelled) setReady(true); })
      .catch(() => { if (!cancelled) setMapFailed(true); });
    return () => { cancelled = true; };
  }, []);
  useEffect(() => {
    const L = (window as any).L;
    if (!ready || !L || !mapEl.current || rows.length === 0) return;
    const map = L.map(mapEl.current);
    watchTiles(L.tileLayer(osmTileUrl(), { maxZoom: 19, attribution: osmAttribution() }).addTo(map), () => setMapFailed(true));
    const pts: any[] = [];
    rows.forEach((r) => { const p = [Number(r.latitude), Number(r.longitude)]; pts.push(p); L.marker(p).addTo(map).bindPopup(`<b>${r.name}</b>${r.facilityType ? `<br>${r.facilityType}` : ''}${r.locationText ? `<br>${r.locationText}` : ''}`); });
    try { map.fitBounds(pts, { padding: [34, 34] }); if (pts.length === 1) map.setView(pts[0], 15); } catch { map.setView(pts[0] || [-33.87, 151.21], 12); }
    setTimeout(() => map.invalidateSize(), 60);
    return () => { map.remove(); };
  }, [ready, rows]);
  return (
    <div>
      <div className="lg-fs-md lg-text-muted lg-mb-3">Venues and fields plotted from their map coordinates. Set a venue’s latitude / longitude on its Details tab to place it here.</div>
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      {rows.length === 0
        ? <div className={`${(err) ? 'lg-venue-workspace__div-i69--v1a' : 'lg-venue-workspace__div-i69--v1b'}`} role={err ? 'alert' : undefined}>{err ? 'The venue map could not be loaded.' : 'No venues have map coordinates yet.'}</div>
        : (
          <div className="lg-venue-workspace__box-h480-relative">
            <div ref={mapEl} className="lg-venue-workspace__box-h-bordered" />
            {mapFailed && <div className="lg-offline-plan"><OfflinePlan rows={rows} /></div>}
          </div>
        )}
    </div>
  );
}

// ---- Facility / Event type management (configurable lookups) -----------------
const SPORTS_SEASONS = ['Summer', 'Winter', 'All year', 'Spring', 'Autumn'];
function TypeManager({ kind, canEdit }: { kind: 'facility' | 'event' | 'venue'; canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [edit, setEdit] = useState<any | 'new' | null>(null);
  const [msg, setMsg] = useState('');
  const { ask, node: confirmNode } = useConfirm();
  const listFn = kind === 'facility' ? api.venueFacilityTypes : kind === 'venue' ? api.venueVenueTypes : api.venueEventTypes;
  const saveFn = kind === 'facility' ? api.saveVenueFacilityType : kind === 'venue' ? api.saveVenueVenueType : api.saveVenueEventType;
  const delFn = kind === 'facility' ? api.deleteVenueFacilityType : kind === 'venue' ? api.deleteVenueVenueType : api.deleteVenueEventType;
  /* The load was swallowed and the delete had no catch at all, so a refused
     retire set "retired." from a line that only runs when the call resolves,
     while a REJECTED call threw into an unhandled rejection: the officer saw
     nothing, the type stayed in the list, and it read as a broken button. */
  const [err, setErr] = useState<string | null>(null);
  const load = () => listFn().then((r) => { setErr(null); setRows(r || []); }).catch((e: any) => { setErr(String(e.message || e)); setRows([]); });
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [kind]);
  const noun = kind === 'facility' ? 'facility type' : kind === 'venue' ? 'venue type' : 'event type';
  const usedLabel = kind === 'facility' ? 'venue' : 'booking';
  async function remove(r: any) {
    const used = Number(r.usageCount) || 0;
    const consequence = used > 0
      ? `“${r.name}” is used by ${used} ${usedLabel}${used === 1 ? '' : 's'}. Retiring it takes it out of the pickers, so nobody can choose it for anything new. Those ${used} ${usedLabel}${used === 1 ? '' : 's'} keep their value and are not changed.`
      : `The ${noun} is taken out of the pickers, so nobody can choose it for anything new. Nothing already saved changes, and you can add it again if the council needs it back.`;
    if (await ask({
      title: `Retire the ${noun} “${r.name}”?`,
      consequence,
      confirmLabel: `Retire the ${noun}`,
      danger: true,
    }) === null) return;
    setErr(''); setMsg('');
    try { await delFn(r.id); setMsg(`“${r.name}” retired.`); }
    catch (e: any) { setErr(String(e.message || e)); }
    finally { load(); }
  }
  const title = kind === 'facility' ? 'Facility Types' : kind === 'venue' ? 'Venue Types' : 'Event Types';
  const help = kind === 'facility' ? 'The facility/amenity types a venue can offer (Kitchen, Air conditioning, Parking…).'
    : kind === 'venue' ? 'The venue types a hirer can search by (Hall, Meeting Room, Theatre…). Include “Show all” to let them list every venue.'
    : 'The event types a hirer can pick for a booking (Wedding, Meeting, Market…). Include “Show all” for no filter.';
  return (
    <div className="lg-venue-workspace__box-max-w640">
      {confirmNode}
      <div className="lg-flex lg-items-center lg-justify-between lg-mb-3 lg-gap-3">
        <div className="lg-fs-md lg-text-muted">{help}</div>
        <div className="lg-flex lg-gap-3 lg-items-center lg-shrink-0">
          {msg && <span className="lg-fs-md lg-text-success">{msg}</span>}
          {canEdit && <button className="lg-btn" onClick={() => setEdit('new')}>+ New {noun}</button>}
        </div>
      </div>
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      <div className="lg-venue-workspace__box-bg-white-bordered-6">
        <div className="lg-fw-700 lg-text-brand lg-venue-workspace__box-rule-bottom-padded-7">{title}</div>
        {rows.length === 0 && (err
          ? <div className="lg-p-6 lg-text-center lg-fs-md lg-venue-workspace__box-red-650" role="alert">{err}</div>
          : <div className="lg-p-6 lg-text-muted lg-text-center lg-fs-md">None yet.</div>)}
        {rows.map((r) => (
          <div key={r.id} className="lg-flex lg-gap-3 lg-items-center lg-venue-workspace__box-rule-bottom-padded-8">
            <div className="lg-flex-1 lg-venue-workspace__div-i70">
              <div className="lg-fw-600 lg-fs-base lg-venue-workspace__box-blue-750">{r.name}
                {kind === 'event' && r.sportsSeason && <span className="lg-ml-2 lg-fs-xs lg-fw-700 lg-venue-workspace__text-bg-grey-50-16-rounded">{r.sportsSeason}</span>}
              </div>
              {r.description && <div className="lg-fs-sm lg-text-muted lg-mt-1">{r.description}</div>}
            </div>
            {kind !== 'venue' && Number(r.usageCount) > 0 && <span className="lg-fs-sm lg-text-muted lg-shrink-0">used by {r.usageCount} {usedLabel}{Number(r.usageCount) === 1 ? '' : 's'}</span>}
            {canEdit && <><button className="lg-btn--ghost lg-fs-sm lg-venue-workspace__btn-padded-4" onClick={() => setEdit({ ...r })}>Edit</button>
              <button className="lg-btn--ghost lg-fs-sm lg-venue-workspace__btn-red-550-padded-2" onClick={() => remove(r)}>Retire</button></>}
          </div>
        ))}
      </div>
      {edit && <TypeForm kind={kind} noun={noun} initial={edit === 'new' ? {} : edit} saveFn={saveFn} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); setMsg('Saved.'); load(); }} />}
    </div>
  );
}
function TypeForm({ kind, noun, initial, saveFn, onClose, onSaved }: { kind: string; noun: string; initial: any; saveFn: (dto: any) => Promise<any>; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<any>({ isActive: true, ...initial });
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  const form = useDialogForm();
  async function save() { setBusy(true); setErr(null); try { await saveFn({ id: f.id, name: (f.name || '').trim(), description: f.description || null, sportsSeason: f.sportsSeason || null, sortOrder: f.sortOrder }); onSaved(); } catch (e: any) { setErr(e.message || 'Could not save'); } finally { setBusy(false); } }
  return (
    <Drawer title={f.id ? `Edit ${noun}` : `New ${noun}`} onClose={onClose} width={460}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving…' : 'Save'}</button></>}>
      {form.banner}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <label className="lg-label" htmlFor={form.id('name')}>Name <RequiredMark /></label>
      <input {...form.require('name', 'Name', f.name)} className="lg-input" value={f.name || ''} onChange={(e) => set('name', e.target.value)} autoFocus />
      <label className="lg-label">Description</label>
      <textarea className="lg-input lg-venue-workspace__textarea-min-h60" placeholder="What this type is for (shown to staff)" value={f.description || ''} onChange={(e) => set('description', e.target.value)} />
      {kind === 'event' && (<>
        <label className="lg-label">Sports season <span className="lg-text-muted lg-fw-400">(for seasonal sportsground hire)</span></label>
        <select className="lg-input" value={f.sportsSeason || ''} onChange={(e) => set('sportsSeason', e.target.value)}>
          <option value="">— none —</option>
          {SPORTS_SEASONS.map((s) => <option key={s} value={s}>{s}</option>)}
          {f.sportsSeason && !SPORTS_SEASONS.includes(f.sportsSeason) && <option value={f.sportsSeason}>{f.sportsSeason}</option>}
        </select>
      </>)}
    </Drawer>
  );
}

// Home landing reuses this module dashboard as a tab.
export { Dashboard as VenueDashboard };

/* BR-21: several spaces booked together under one reference, one invoice and
   one payment; each space keeps its own times and clash check. */
function MultiSpace({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [venues, setVenues] = useState<any[]>([]); const [sel, setSel] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null); const [ok, setOk] = useState<string | null>(null);
  const [f, setF] = useState<any>({ customerId: '', customerName: '', eventName: '', items: [{ venueId: '', date: '', start: '', end: '' }, { venueId: '', date: '', start: '', end: '' }] });
  const load = () => api.venueCarts().then(setRows).catch((e: any) => setErr(e.message));
  useEffect(() => { load(); api.venues(true).then((v) => setVenues((v || []).filter((x: any) => x.isBookable !== false))).catch(() => undefined); }, []);
  const iso = (d: string, t: string) => (d && t ? new Date(`${d}T${t}:00`).toISOString() : '');
  const setItem = (i: number, p: any) => setF({ ...f, items: f.items.map((x: any, j: number) => (j === i ? { ...x, ...p } : x)) });
  /* SEASONAL (crm-2026-11-05d): the same spaces every week for a season,
     under the one booking, each date checked and priced on its own. */
  const [season, setSeason] = useState<{ on: boolean; frequency: string; times: string; days: number[] }>({ on: false, frequency: 'weekly', times: '12', days: [] });
  const [quote, setQuote] = useState<any>(null);
  const recurrence = () => season.on ? {
    frequency: season.frequency === 'fortnightly' ? 'weekly' : season.frequency, interval: season.frequency === 'fortnightly' ? 2 : 1,
    count: Math.max(1, Math.min(Number(season.times) || 1, 52)), ...(season.days.length ? { daysOfWeek: season.days } : {}),
  } : undefined;
  const payload = () => ({ customerId: f.customerId, eventName: f.eventName, recurrence: recurrence(), items: f.items.filter((x: any) => x.venueId).map((x: any) => ({ venueId: x.venueId, startAt: iso(x.date, x.start), endAt: iso(x.date, x.end), rateBasis: 'hourly' })) });
  const price = async () => { setErr(null); setOk(null); try { setQuote(await api.venueQuoteCart(payload())); } catch (e: any) { setErr(e.message); } };
  const create = async () => {
    setErr(null); setOk(null);
    try {
      const r: any = await api.venueCreateCart(payload());
      setOk(`${r.cartNumber} booked: ${r.spaces.length} booking${r.spaces.length === 1 ? '' : 's'}${r.skipped?.length ? `, ${r.skipped.length} date${r.skipped.length === 1 ? '' : 's'} skipped (${r.skipped[0].reason})` : ''}. Approve it to raise the one invoice.`); setSel(r); setQuote(null); load();
    } catch (e: any) { setErr(e.message); }
  };
  const approve = async (id: string) => { setErr(null); setOk(null); try { const r: any = await api.venueApproveCart(id); setOk(`${r.cartNumber} approved and invoiced on ${r.invoiceNumber}.`); setSel(r); load(); } catch (e: any) { setErr(e.message); } };
  return (
    <div className="lg-p-1">
      {err && <div className="lg-err" role="alert">{err}</div>}
      {ok && <div className="lg-banner lg-mb-2" role="status">{ok}</div>}
      <p className="lg-text-muted lg-fs-md lg-mt-0">The hall and the foyer for one event, or several fields over a weekend: each space has its own times and is checked for clashes on its own, and together they are one booking, one invoice and one payment. If any space cannot be booked, none are. Cancelling one space credits its share off the invoice.</p>
      {canEdit && <div className="lg-p-4 lg-mb-4 lg-venue-workspace__box-bordered-rounded-2">
        <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
          <div className="lg-venue-workspace__div-i71"><Picker label={'Hirer (customer)'} placeholder="Search customers…" search={api.searchCustomers} value={f.customerName} onPick={(c) => setF((p: any) => ({ ...p, customerId: c?.id, customerName: c?.name }))} /></div>
          <label className="lg-label">Event<input className="lg-input" value={f.eventName} onChange={(e) => setF({ ...f, eventName: e.target.value })} /></label>
        </div>
        {f.items.map((x: any, i: number) => <div key={i} className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mt-2">
          <label className="lg-label">Space {i + 1}<select className="lg-input" value={x.venueId} onChange={(e) => setItem(i, { venueId: e.target.value })}><option value="">Choose</option>{venues.map((v: any) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label>
          <label className="lg-label">Date<DateInput type="date" className="lg-input" value={x.date} onChange={(e) => setItem(i, { date: e.target.value })} /></label>
          <label className="lg-label">From<input type="time" className="lg-input" value={x.start} onChange={(e) => setItem(i, { start: e.target.value })} /></label>
          <label className="lg-label">To<input type="time" className="lg-input" value={x.end} onChange={(e) => setItem(i, { end: e.target.value })} /></label>
          {f.items.length > (season.on ? 1 : 2) && <button type="button" className="lg-btn--ghost" onClick={() => setF({ ...f, items: f.items.filter((_: any, j: number) => j !== i) })}>Remove</button>}
        </div>)}
        <label className="lg-label lg-flex lg-gap-2 lg-items-center lg-mt-3" ><input type="checkbox" checked={season.on} onChange={(e) => setSeason({ ...season, on: e.target.checked })} /> Repeat for a season (every space, on every date)</label>
        {season.on && <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
          <label className="lg-label">How often<select className="lg-input" value={season.frequency} onChange={(e) => setSeason({ ...season, frequency: e.target.value })}><option value="weekly">Weekly</option><option value="fortnightly">Fortnightly</option><option value="monthly">Monthly</option></select></label>
          <label className="lg-label">Number of times<input className="lg-input" type="number" min={1} max={52} value={season.times} onChange={(e) => setSeason({ ...season, times: e.target.value })} /></label>
          {season.frequency !== 'monthly' && <div><div className="lg-label">On these days</div><div className="lg-flex lg-gap-2">{DOW_PILLS.map(([d, lbl]) => { const on = season.days.includes(d); return <button key={d} type="button" aria-pressed={on} onClick={() => setSeason({ ...season, days: on ? season.days.filter((x) => x !== d) : [...season.days, d].sort() })} className={`lg-pointer lg-fs-md lg-fw-600 lg-venue-workspace__btn-bordered-rounded-2 ${(on) ? 'lg-venue-workspace__button-i72--v1a' : 'lg-venue-workspace__button-i72--v1b'}`}>{lbl}</button>; })}</div></div>}
        </div>}
        <div className="lg-flex lg-gap-2 lg-mt-2">
          <button type="button" className="lg-btn--ghost" onClick={() => setF({ ...f, items: [...f.items, { venueId: '', date: f.items[f.items.length - 1]?.date || '', start: '', end: '' }] })}>Add a space</button>
          <button type="button" className="lg-btn--ghost" onClick={price}>Check and price</button>
          <button type="button" className="lg-btn" onClick={create}>Book the spaces</button>
        </div>
        {quote && (
          <div className="lg-mt-3 lg-fs-md">
            <div className="lg-fw-700">{quote.dates} booking{quote.dates === 1 ? '' : 's'}, {Number(quote.hours).toFixed(2).replace(/\.00$/, '')} hours, fees {fmtMoney(quote.total)}{Number(quote.bondAmount) > 0 ? ` plus bond ${fmtMoney(quote.bondAmount)}` : ''}.{quote.unavailable ? ` ${quote.unavailable} date${quote.unavailable === 1 ? '' : 's'} cannot be booked and would be skipped.` : ''}</div>
            {(quote.spaces || []).map((sp: any) => <div key={sp.venueId} className="lg-mt-2"><div className="lg-fw-600">{sp.venue}: {sp.count} date{sp.count === 1 ? '' : 's'}, {fmtMoney(sp.total)}</div><SeriesDates occurrences={sp.occurrences} /></div>)}
          </div>
        )}
      </div>}
      <table className="lg-table"><thead><tr>{['Booking', 'Hirer', 'Event', 'Spaces', 'Status', 'Invoice', 'Owing', ''].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id}><td className="lg-td">{r.cartNumber}</td><td className="lg-td">{r.customer || ''}</td><td className="lg-td">{r.eventName || ''}</td><td className="lg-td">{r.spaces}</td><td className="lg-td">{r.status}</td><td className="lg-td">{r.invoiceNumber || ''}</td><td className="lg-td">{r.balance == null ? '' : fmtMoney(r.balance)}</td>
          <td className="lg-td"><button type="button" className="lg-btn--ghost" onClick={async () => setSel(await api.venueCart(r.id))}>Open</button>{' '}{canEdit && r.status === 'requested' && <button type="button" className="lg-btn--ghost" onClick={() => approve(r.id)}>Approve and invoice</button>}</td></tr>)}
          {!rows.length && <tr><td className="lg-td" colSpan={8}>No bookings of several spaces yet.</td></tr>}</tbody></table>
      {sel && <table className="lg-table lg-mt-3" ><thead><tr>{['Space booking', 'Venue', 'From', 'To', 'Status', 'Share of invoice'].map((h) => <th key={h} className="lg-th">{h}</th>)}</tr></thead>
        <tbody>{sel.spaces.map((x: any) => <tr key={x.id}><td className="lg-td">{x.bookingNumber}</td><td className="lg-td">{x.venue}</td><td className="lg-td">{new Date(x.startAt).toLocaleString('en-AU')}</td><td className="lg-td">{new Date(x.endAt).toLocaleString('en-AU')}</td><td className="lg-td">{x.status}</td><td className="lg-td">{x.share == null ? '' : fmtMoney(x.share)}</td></tr>)}</tbody></table>}
    </div>
  );
}

/** "1 hour 30 minutes", "45 minutes", "2 hours". */
function fmtMinutes(m: number) {
  const h = Math.floor(m / 60), r = m % 60;
  const hs = h ? `${h} hour${h === 1 ? '' : 's'}` : '';
  const ms = r ? `${r} minute${r === 1 ? '' : 's'}` : '';
  return [hs, ms].filter(Boolean).join(' ') || '0 minutes';
}

/** Every date of a series with its own time, hours and fee, and why a date
 *  cannot be booked when it cannot (crm-2026-11-05d). */
function SeriesDates({ occurrences, actions }: { occurrences: any[]; actions?: (o: any) => any }) {
  if (!Array.isArray(occurrences) || !occurrences.length) return null;
  const t = (v: string) => new Date(v).toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit', hour12: false });
  return (
    <table className="lg-w-full lg-collapse lg-mt-2">
      <thead><tr className="lg-text-muted">{['#', 'Reference', 'Date', 'Time', 'Hours', 'Fee', ''].map((h) => <th key={h} className={`lg-fw-600 lg-venue-workspace__head-padded ${(h === 'Hours' || h === 'Fee') ? 'lg-venue-workspace__th-i73--v1a' : 'lg-venue-workspace__th-i73--v1b'}`}>{h}</th>)}</tr></thead>
      <tbody>{occurrences.map((o: any, i: number) => (
        <tr key={o.id || i} className={`${(o.available === false || o.live === false) ? 'lg-venue-workspace__tr-i74--v1a' : 'lg-venue-workspace__tr-i74--v1b'}`}>
          <td className="lg-venue-workspace__head-padded">{o.seriesSeq || o.seq || i + 1}</td>
          <td className="lg-venue-workspace__head-padded">{o.bookingNumber || ''}</td>
          <td className="lg-venue-workspace__head-padded">{localDate(o.startAt)}</td>
          <td className="lg-venue-workspace__head-padded">{t(o.startAt)} to {t(o.endAt)}</td>
          <td className="lg-text-right lg-venue-workspace__head-padded">{Number(o.hours || 0).toFixed(2).replace(/\.00$/, '')}</td>
          <td className="lg-text-right lg-venue-workspace__head-padded">{o.available === false ? '' : fmtMoney(o.total)}</td>
          <td className={`lg-venue-workspace__head-padded ${(o.available === false) ? 'lg-venue-workspace__td-i75--v1a' : 'lg-venue-workspace__td-i75--v1b'}`}>{o.available === false ? o.reason : o.live === false ? o.status : (actions ? actions(o) : '')}</td>
        </tr>
      ))}</tbody>
    </table>
  );
}

/* =============================================================================
 * THE SERIES THIS DATE BELONGS TO (crm-2026-11-05d)
 *
 * A repeat booking showed one date's hours and one date's fee. This lists every
 * date with its own time interval, hours and fee, adds them up (dates × hours),
 * takes payment for the whole series on one card transaction, and moves a single
 * date or every date on one weekday. The server checks each new time against
 * every other booking (and the series' own dates) before anything moves, so a
 * change that would double-book is refused whole.
 * ========================================================================== */
function SeriesPanel({ id, canEdit, reloadKey, onChanged }: { id: string; canEdit: boolean; reloadKey?: string; onChanged: () => void }) {
  const [sum, setSum] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<Record<string, { date: string; start: string; end: string }>>({});
  const [byDay, setByDay] = useState<{ weekday: string; start: string; end: string }>({ weekday: '', start: '', end: '' });
  const [card, setCard] = useState<{ open: boolean; number: string; mm: string; yy: string; cvn: string; holder: string }>({ open: false, number: '', mm: '', yy: '', cvn: '', holder: '' });
  const load = () => api.venueSeries(id).then((r) => { setSum(r); setErr(null); }).catch((e: any) => setErr(String(e.message || e)));
  useEffect(() => { load(); }, [id, reloadKey]);
  if (!sum) return err ? <div className="lg-err" role="alert">{err}</div> : null;
  const hm = (v: string) => new Date(v).toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit', hour12: false });
  const ymd = (v: string) => { const d = new Date(v); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const run = async (fn: () => Promise<any>, done: (r: any) => string) => {
    setBusy(true); setErr(null); setOk(null);
    try { const r = await fn(); setOk(done(r)); setEditing({}); await load(); onChanged(); }
    catch (e: any) { setErr(String(e.message || e)); }
    finally { setBusy(false); }
  };
  const changes = Object.entries(editing).map(([oid, v]) => ({ id: oid, date: v.date, start: v.start, end: v.end }));
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  return (
    <div className="lg-mt-4 lg-venue-workspace__box-bg-brand-wash-bordered-9">
      <div className="lg-fw-700 lg-text-brand">This series: {sum.seriesNumber}</div>
      <div className="lg-fs-md lg-text-muted lg-venue-workspace__box-spaced-5">
        {sum.count} date{sum.count === 1 ? '' : 's'} × {Number(sum.hoursEach).toFixed(2).replace(/\.00$/, '')} hours = {Number(sum.hours).toFixed(2).replace(/\.00$/, '')} hours.
        Fees for the whole series {fmtMoney(sum.total)}{Number(sum.bondAmount) > 0 ? `, plus a refundable bond of ${fmtMoney(sum.bondAmount)}` : ''}. Still owed {fmtMoney(sum.outstanding)}.
      </div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {ok && <div className="lg-banner lg-mb-2" role="status">{ok}</div>}
      <table className="lg-w-full lg-collapse lg-fs-md lg-venue-workspace__table-bg-white-rounded">
        <thead><tr className="lg-text-muted">{['#', 'Reference', 'Date', 'Time', 'Hours', 'Fee', 'Owed', ''].map((h) => <th key={h} className={`lg-fw-600 lg-venue-workspace__btn-padded ${(['Hours', 'Fee', 'Owed'].includes(h)) ? 'lg-venue-workspace__th-i76--v1a' : 'lg-venue-workspace__th-i76--v1b'}`}>{h}</th>)}</tr></thead>
        <tbody>{(sum.occurrences || []).map((o: any) => {
          const e = editing[o.id];
          return (
            <tr key={o.id} className={`lg-venue-workspace__box-rule-top ${(o.live) ? 'lg-venue-workspace__tr-i77--v1a' : 'lg-venue-workspace__tr-i77--v1b'}`}>
              <td className="lg-venue-workspace__btn-padded">{o.seriesSeq}</td>
              <td className="lg-venue-workspace__btn-padded">{o.bookingNumber}</td>
              <td className="lg-venue-workspace__btn-padded">{e ? <DateInput aria-label={`New date for ${o.bookingNumber}`} type="date" className="lg-input" wrapClassName="lg-venue-workspace__dateinput-wrap-i67" value={e.date} onChange={(ev) => setEditing({ ...editing, [o.id]: { ...e, date: ev.target.value } })} /> : localDate(o.startAt)}</td>
              <td className="lg-nowrap lg-venue-workspace__btn-padded">{e ? (
                <span className="lg-inline-flex lg-gap-1">
                  <input aria-label={`New start for ${o.bookingNumber}`} type="time" className="lg-input lg-mb-0 lg-venue-workspace__input-w96" value={e.start} onChange={(ev) => setEditing({ ...editing, [o.id]: { ...e, start: ev.target.value } })} />
                  <input aria-label={`New finish for ${o.bookingNumber}`} type="time" className="lg-input lg-mb-0 lg-venue-workspace__input-w96" value={e.end} onChange={(ev) => setEditing({ ...editing, [o.id]: { ...e, end: ev.target.value } })} />
                </span>) : `${hm(o.startAt)} to ${hm(o.endAt)}`}</td>
              <td className="lg-text-right lg-venue-workspace__btn-padded">{Number(o.hours || 0).toFixed(2).replace(/\.00$/, '')}</td>
              <td className="lg-text-right lg-venue-workspace__btn-padded">{o.live ? fmtMoney(o.total) : o.status}</td>
              <td className="lg-text-right lg-venue-workspace__btn-padded">{o.live ? fmtMoney(o.outstanding) : ''}</td>
              <td className="lg-text-right lg-venue-workspace__btn-padded">{canEdit && o.live && new Date(o.startAt).getTime() > Date.now() && (e
                ? <button type="button" className="lg-btn--ghost" onClick={() => { const n = { ...editing }; delete n[o.id]; setEditing(n); }}>Undo</button>
                : <button type="button" className="lg-btn--ghost" onClick={() => setEditing({ ...editing, [o.id]: { date: ymd(o.startAt), start: hm(o.startAt), end: hm(o.endAt) } })}>Change</button>)}</td>
            </tr>
          );
        })}</tbody>
      </table>
      {canEdit && changes.length > 0 && (
        <div className="lg-flex lg-gap-2 lg-mt-2">
          <button type="button" className="lg-btn" disabled={busy} onClick={() => run(() => api.venueSeriesReschedule(id, { changes }), (r) => `${r.moved} date${r.moved === 1 ? '' : 's'} moved. The hours and fees are recalculated.${r.failed?.length ? ` Not moved: ${r.failed.join('; ')}` : ''}`)}>Save {changes.length} change{changes.length === 1 ? '' : 's'}</button>
          <button type="button" className="lg-btn--ghost" onClick={() => setEditing({})}>Discard</button>
        </div>
      )}
      {canEdit && (
        <div className="lg-flex lg-gap-2 lg-items-end lg-wrap lg-mt-3">
          <label className="lg-label">Change every<select className="lg-input lg-mb-0" value={byDay.weekday} onChange={(e) => setByDay({ ...byDay, weekday: e.target.value })}><option value="">Choose a day</option>{days.map((d, i) => <option key={d} value={i}>{d}</option>)}</select></label>
          <label className="lg-label">From<input type="time" className="lg-input lg-mb-0" value={byDay.start} onChange={(e) => setByDay({ ...byDay, start: e.target.value })} /></label>
          <label className="lg-label">To<input type="time" className="lg-input lg-mb-0" value={byDay.end} onChange={(e) => setByDay({ ...byDay, end: e.target.value })} /></label>
          <button type="button" className="lg-btn--ghost" aria-busy={busy}
            onClick={() => (byDay.weekday === '' || !byDay.start || !byDay.end) ? setErr('Choose the day of the week and the new From and To times first.') : run(() => api.venueSeriesReschedule(id, { weekday: Number(byDay.weekday), start: byDay.start, end: byDay.end }), (r) => `${r.moved} ${days[Number(byDay.weekday)]} date${r.moved === 1 ? '' : 's'} moved to ${byDay.start} to ${byDay.end}.`)}>Apply to those dates</button>
        </div>
      )}
      {canEdit && sum.canPay && Number(sum.outstanding) > 0.005 && (
        <div className="lg-mt-3">
          {!card.open ? <button type="button" className="lg-btn" onClick={() => setCard({ ...card, open: true })}>Take payment for the whole series ({fmtMoney(sum.outstanding)})</button> : (
            <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
              <label className="lg-label">Card holder<input className="lg-input lg-mb-0" value={card.holder} onChange={(e) => setCard({ ...card, holder: e.target.value })} /></label>
              <label className="lg-label">Card number<input className="lg-input lg-mb-0" inputMode="numeric" autoComplete="off" value={card.number} onChange={(e) => setCard({ ...card, number: e.target.value })} /></label>
              <label className="lg-label">MM<input className="lg-input lg-mb-0 lg-venue-workspace__input-w56" value={card.mm} onChange={(e) => setCard({ ...card, mm: e.target.value })} /></label>
              <label className="lg-label">YY<input className="lg-input lg-mb-0 lg-venue-workspace__input-w56" value={card.yy} onChange={(e) => setCard({ ...card, yy: e.target.value })} /></label>
              <label className="lg-label">CVN<input className="lg-input lg-mb-0 lg-venue-workspace__input-w64" autoComplete="off" value={card.cvn} onChange={(e) => setCard({ ...card, cvn: e.target.value })} /></label>
              <button type="button" className="lg-btn" disabled={busy} onClick={() => run(() => api.venueSeriesPayment(id, { method: 'card', cardNumber: card.number, expiryMonth: card.mm, expiryYear: card.yy, cvn: card.cvn, cardHolder: card.holder }), (r) => { setCard({ open: false, number: '', mm: '', yy: '', cvn: '', holder: '' }); return `${fmtMoney(r.charged)} taken for ${r.paid} date${r.paid === 1 ? '' : 's'} of the series.`; })}>Charge the card</button>
              <button type="button" className="lg-btn--ghost" onClick={() => setCard({ open: false, number: '', mm: '', yy: '', cvn: '', holder: '' })}>Cancel</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** The dates of a series just made, with what each costs and what is still owed
 *  (crm-2026-11-06a), shown on the payment step so the officer takes payment
 *  for the series they can see rather than for its first date. */
function SeriesDatesSummary({ series }: { series: any }) {
  const hm = (v: string) => new Date(v).toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit', hour12: false });
  return (
    <div className="lg-fs-md lg-venue-workspace__box-spaced">
      <div className="lg-fs-md lg-mb-2">
        Series <b>{series.seriesNumber}</b>: {series.count} date{series.count === 1 ? '' : 's'} × {Number(series.hoursEach).toFixed(2).replace(/\.00$/, '')} hours = {Number(series.hours).toFixed(2).replace(/\.00$/, '')} hours.
        Fees for the whole series <b>{fmtMoney(series.total)}</b>{Number(series.bondAmount) > 0 ? `, plus a refundable bond of ${fmtMoney(series.bondAmount)}` : ''}. Still owed <b className={`${(Number(series.outstanding) > 0.005) ? 'lg-venue-workspace__b-i78--v1a' : 'lg-venue-workspace__b-i78--v1b'}`}>{fmtMoney(series.outstanding)}</b>.
      </div>
      <table className="lg-w-full lg-collapse lg-venue-workspace__table-bg-white">
        <thead><tr className="lg-text-muted">{['Reference', 'Date', 'Time', 'Hours', 'Fee', 'Owed'].map((h) => <th key={h} className={`lg-fw-600 lg-venue-workspace__btn-padded ${(['Hours', 'Fee', 'Owed'].includes(h)) ? 'lg-venue-workspace__th-i79--v1a' : 'lg-venue-workspace__th-i79--v1b'}`}>{h}</th>)}</tr></thead>
        <tbody>{(series.occurrences || []).filter((o: any) => o.live).map((o: any) => (
          <tr key={o.id} className="lg-venue-workspace__box-rule-top">
            <td className="lg-venue-workspace__btn-padded">{o.bookingNumber}</td>
            <td className="lg-venue-workspace__btn-padded">{localDate(o.startAt)}</td>
            <td className="lg-venue-workspace__btn-padded">{hm(o.startAt)} to {hm(o.endAt)}</td>
            <td className="lg-text-right lg-venue-workspace__btn-padded">{Number(o.hours || 0).toFixed(2).replace(/\.00$/, '')}</td>
            <td className="lg-text-right lg-venue-workspace__btn-padded">{fmtMoney(o.total)}</td>
            <td className="lg-text-right lg-venue-workspace__btn-padded">{fmtMoney(o.outstanding)}</td>
          </tr>))}</tbody>
      </table>
    </div>
  );
}

/** A booking instant as the date on this computer's calendar, DD/MM/YYYY.
 *  fmtDate reads a date-only value and would show the UTC date of a morning
 *  booking, a day early. */
function localDate(v: string) {
  const d = new Date(v);
  return isNaN(d.getTime()) ? '' : `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
}
