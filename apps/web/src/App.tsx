import { Fragment, useEffect, useId, useRef, useState } from 'react';
import { readDensity, saveDensity, applyDensity, DENSITIES } from './density';
import { staffMobileWanted, setStaffMobile, StaffMobileBar, StaffMobileHome, MobileWasteRun } from './StaffMobile';
import { useFlash, cssVars, cssPx } from './ui';
import { CouncilLogo, SidebarCouncilMark, useMenuCopyright, useMenuPoweredBy, councilIdentity, useCouncilIdentity } from './branding';
import { applyPendingTheme } from './theme';
import { EnvironmentBanner } from './EnvironmentBanner';
import { EnvironmentChip, ChipView, useEnvironmentChip } from './EnvironmentChip';
import { PropertyScreen } from './PropertyScreen';
import { CustomerScreen } from './CustomerScreen';
import { EntityGrid } from './EntityGrid';
import { StreetForm, SuburbForm } from './RegisterForms';
/* The one place dialog behaviour lives: role, initial focus, a focus trap,
 * Escape to close, everything behind it inert, focus restored on the way out.
 * See Dialog.tsx and ChangePasswordDialog below. */
import { useDialog, useConfirm } from './Dialog';
import { FieldDesigner } from './FieldDesigner';
import { FieldCanvas } from './FieldCanvas';
import { ResidentAppSettings } from './ResidentAppSettings';
import { ModulesSettings } from './ModulesSettings';
import { moduleIsOn, useEnabledModules } from './ModuleSwitches';
import { ImportExportWizard } from './ImportExportWizard';
import { LookupRegister } from './LookupRegister';
import { NumberingRegister } from './NumberingRegister';
import { GisSettings } from './GisSettings';
import { TemplatesScreen } from './DocumentTemplates';
import { CouncilIdentityScreen } from './CouncilIdentity';
import { PublicHolidays } from './PublicHolidays';
import { Reminders } from './Reminders';
import { RecordsClassification } from './RecordsClassification';
import { RecordsMapping, publishRecordsMappingOpener, type RecordsMappingTarget } from './RecordsMapping';
import { DisposalAuthorities } from './DisposalAuthorities';
import { DisposalRuns } from './DisposalRuns';
import { PropertyClaims } from './PropertyClaims';
import { ResidentPropertyLinks } from './ResidentPropertyLinks';
import { AuditTrail } from './AuditTrail';
import { PrivacyWorkspace } from './PrivacyWorkspace';
import { RatesWorkspace, RATES_TABS, RATES_GROUP, RATES_GROUP_ORDER, RATES_ELSEWHERE } from './RatesWorkspace';
import { WaterWorkspace, WATER_TABS } from './WaterWorkspace';
import { JobCostingWorkspace, JOB_TABS, FIELD_TAB_KEYS } from './JobCostingWorkspace';
import { PlantWorkspace, PLANT_TABS } from './PlantWorkspace';
import { StoresWorkspace, STORES_TABS } from './StoresWorkspace';
import { ContractsWorkspace, CONTRACT_TABS } from './ContractsWorkspace';
import { RegistersWorkspace, REGISTER_TABS } from './RegistersWorkspace';
import { FinanceWorkspace, FINANCE_TABS, FINANCE_FOLDERS, financeFolderOf } from './FinanceWorkspace';
import { LegacyArchive } from './LegacyArchive';
import { CertificatesWorkspace } from './CertificatesWorkspace';
import { LanguagePicker, StaffLanguageSync } from './LanguagePicker';
import { LanguagesAdmin } from './LanguagesAdmin';
import { AddressRequests } from './PropertyInfo';
import { MenuLayoutScreen, recordMenuShape } from './MenuLayoutScreen';
import { FieldInspections, FieldCapturesPanel } from './FieldInspections';
import { RateNoticeTemplate } from './RateNoticeTemplate';
import { EnvironmentArrivalAlert } from './EnvironmentSwitch';
import { StaffAssistant, registerAssistantScreen } from './StaffAssistant';
import { MenuIcon, defaultItemIcon, isMenuIcon } from './MenuIcons';
import { ArWorkspace, AR_TABS } from './ArWorkspace';
import { ApWorkspace, AP_TABS } from './ApWorkspace';
import { AssetsWorkspace, ASSET_TABS } from './AssetsWorkspace';
import { OrganisationWorkspace, PEOPLE_TABS } from './OrganisationWorkspace';
import { ApprovalsWorkspace } from './ApprovalsWorkspace';
import { IntegrationAdmin } from './IntegrationAdmin';
import { SelfServiceWorkspace } from './SelfServiceWorkspace';
import { OfflineIndicator } from './OfflineIndicator';
import { RateSetup } from './RateSetup';
import { MigrationWizard } from './MigrationWizard';
import { RecordsExport } from './RecordsExport';
import { EdrmsDropFolder } from './EdrmsDropFolder';
import { EncryptionAtRest } from './EncryptionAtRest';
import { PushCredentials } from './PushCredentials';
import { ServiceRequestsWorkspace, ServiceRequestViewModal, SR_TABS, SR_STAT_TABS, CR_TABS } from './ServiceRequestsWorkspace';
import { ProposalsScreen } from './ProposalsScreen';
import { PropertyToolsScreen } from './PropertyToolsScreen';
import { FeesWorkspace } from './FeesWorkspace';
import { PaymentsWorkspace, PaymentGatewaysScreen } from './PaymentsWorkspace';
import { CostAllocationWorkspace } from './CostAllocationWorkspace';
import { ProcurementWorkspace } from './ProcurementWorkspace';
import { PlanningWorkspace, PLAN_TABS } from './PlanningWorkspace';
import { ContributionsWorkspace, CONTRIB_TABS } from './ContributionsWorkspace';
import { PermitsWorkspace, PERMIT_TABS } from './PermitsWorkspace';
import { ParkingWorkspace, PARKING_TABS } from './ParkingWorkspace';
import { InfringementsWorkspace, INF_TABS } from './InfringementsWorkspace';
import { AnimalsWorkspace, ANIMAL_TABS } from './AnimalsWorkspace';
import { OrdersWorkspace, ORDER_TABS } from './OrdersWorkspace';
import { HealthWorkspace, HEALTH_TABS } from './HealthWorkspace';
import { PoolFireWorkspace, POOLFIRE_TABS } from './PoolFireWorkspace';
import { WasteWorkspace, WASTE_TABS } from './WasteWorkspace';
import { VenueWorkspace, VENUE_TABS } from './VenueWorkspace';
import { RangeWorkspace } from './RangeWorkspace';
import { KbWorkspace, KB_TABS } from './KbWorkspace';
import { CouncilServicesWorkspace, COUNCIL_SERVICE_TABS } from './CouncilServicesWorkspace';
import { AddressTypes } from './AddressTypes';
import { ConfigPromotion } from './ConfigPromotion';
import { TitleTypesScreen } from './TitleTypes';
import { LandParcels } from './LandParcels';
import { Backups, BackupRestore, RefreshTestFromLive } from './Backups';
import { ClassificationBand, ExportRequestsScreen, SecuritySettingsScreen, noteNavModule } from './SecurityControls';
import { HomeDashboards } from './HomeDashboards';
import { CommunityWorkspace, COMMUNITY_TABS } from './CommunityWorkspace';
import { GovernanceWorkspace, GOVERNANCE_TABS } from './GovernanceWorkspace';
import { ProcessWorkspace, PROCESS_TABS } from './ProcessWorkspace';
import { NotificationsWorkspace, NOTIFICATION_TABS } from './NotificationsWorkspace';
import { AppointmentsWorkspace, APPOINTMENT_TABS } from './AppointmentsWorkspace';
import { ItsmWorkspace, ITSM_TABS } from './ItsmWorkspace';
import { ScreenBuilder } from './ScreenBuilder';
import { FormsRuntime } from './FormsRuntime';
import { QueryBuilder } from './QueryBuilder';
import { Reports } from './Reports';
import { NavigationDesigner } from './NavigationDesigner';
import { CustomTarget } from './CustomTarget';
import { lcNav, NavItem as LcNavItem, type MenuLayout, fetchBuild } from './api';
import { FocusContext, ScreenNav, ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { NavIcon } from './NavIcon';
import { UserAdmin } from './UserAdmin';
import { SystemHealth } from './SystemHealth';
import { Login, ChangePassword } from './Login';
import { api, auth, getToken, setToken, setUnauthorizedHandler } from './api';
import { grants, publishPermissions } from './permissions';
import { useSuggestionKeys } from './a11y';
import { UserManuals } from './UserManuals';
import { OpenTabs, type OpenTab } from './OpenTabs';
import { IntegrationsHub } from './IntegrationsHub';
import { HostedCheckoutHost } from './HostedCheckout';
/* THE ONE TABLE OF MODULE NAMES. The menu below is generated from it, the
   breadcrumb resolves through it and `openModule` routes through it, so the
   three lists this app used to keep cannot disagree again. See Modules.ts. */
import {
  centralModules, moduleByName, moduleByKey, moduleIcon, screenMenuLabel,
  type Nav, type ModuleKey, type ModuleName, type ModuleRoute,
} from './Modules';
/* The classes that replaced the last inline styles (10 November). Imported
   after every screen, so they come last in the stylesheet and win over a shared
   class of the same weight, exactly as the inline styles they replaced did. */
import './styles/screens/z-inline.css';

/* The router's list of destinations moved to Modules.ts, next to the menu's
   names and the breadcrumb's names, because it was the third of the three lists
   that had to agree and did not. Re-exported so nothing that imported it from
   here has to change. See the header of Modules.ts. */
export type { Nav };

// Which screens have a metadata-backed entity that authorised users can shape
// in-context with the "Design this screen" tool. Every entity here has custom-field
// support in the metadata engine, so the designer can add/reorder/hide its fields.
const DESIGNABLE: Partial<Record<Nav, { entity: string; label: string }>> = {
  customers: { entity: 'customer', label: 'Customer' },
  property: { entity: 'property', label: 'Property' },
  streets: { entity: 'street', label: 'Street' },
  suburbs: { entity: 'suburb', label: 'Suburb' },
  assets: { entity: 'asset', label: 'Asset' },
  planning: { entity: 'da_application', label: 'Development Application' },
  permits: { entity: 'permit', label: 'Permit' },
};
export type MenuAction = { nav: Nav; kind: string; nonce: number; id?: string; name?: string; returnTo?: Nav };

/**
 * WHAT A SCREEN SOMEBODY MAY NOT OPEN LOOKS LIKE.
 *
 * Seven screens were written as `{nav === 'x' && can('p') && <Screen/>}`, so when
 * the permission was not held React rendered `false` and the main area was
 * EMPTY: no heading, no sentence, no explanation. The menu entry is gated the
 * same way, so most people never see it, but the go-live checklist's "Fix this"
 * buttons are a live route into one of them (Encryption & Storage) and the app
 * restores the last screen you were on, so a role change on Monday morning lands
 * somebody on a white rectangle.
 *
 * An empty page is also an accessibility defect in its own right: a11y.ts mirrors
 * `main h1` into <title>, so with no heading rendered the browser tab, the window
 * list and the first thing a screen reader announces all keep the PREVIOUS
 * screen's name. The person is told nothing, twice over.
 *
 * So a refusal is a screen: the same purple title bar every other screen has,
 * with the same <h1> in it, and a sentence NAMING the permission required, so
 * that what an officer takes to their administrator is "I need disposal.view"
 * rather than "it is broken".
 */
function NoAccess({ module, screen, permission }: { module: ModuleName; screen: string; permission: string }) {
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader(module, screen)} />
      <div className="lg-p-6 lg-app__div-i1">
        <div className="lg-banner" role="status">
          <b>You do not have access to {screen}.</b>
          <div className="lg-mt-2">
            This screen needs the <b>{permission}</b> permission. Ask whoever administers roles for your
            council to add it to your role, or use the menu to go somewhere else.
          </div>
        </div>
      </div>
    </div>
  );
}

export function App() {
  // Auth gate: undefined = checking, null = signed out, object = signed in.
  const [me, setMe] = useState<any | null | undefined>(undefined);
  /* THE ONE PLACE THE PROFILE LANDS.
   *
   * Everything permission-aware in this app is handed a prop computed from
   * `can(...)` below, and that is still the rule. `publishPermissions` is for the
   * handful of LEAF panels reached through so many intermediate components that a
   * prop would have to be threaded through screens the permission means nothing
   * to. See permissions.ts. It is published here, in the one function that ever
   * learns who is signed in, so it cannot go stale against `me`: signing out
   * publishes an empty set, which denies everything. */
  const arrive = (u: any | null) => { publishPermissions(u?.permissions); setMe(u); };
  useEffect(() => {
    setUnauthorizedHandler(() => arrive(null));
    if (!getToken()) { arrive(null); return; }
    auth.me().then(arrive).catch(() => arrive(null));
  }, []);
  // After sign-in, load the full profile (with permissions) rather than trusting
  // the lighter login payload, so the permission-aware menu is correct.
  const loadMe = () => auth.me().then(arrive).catch(() => arrive(null));

  /* =========================================================================
   * SIGNING OUT, OF LGERP AND OF THE IDENTITY PROVIDER.
   *
   * The administrator's SSO settings carry a box, ticked by default, reading
   * "On sign-out, also sign out of the identity provider, important on shared
   * counter PCs". Nothing honoured it. Sign-out sent POST /api/auth/logout and
   * stopped, `auth.ssoEndSession` had no call site anywhere in the product, and
   * the provider's own cookie survived, so the next person at a shared counter
   * clicked "Sign in with SSO" and was silently signed in as the officer who had
   * just left, with their permissions and their name on everything they did.
   *
   * THE ORDER MATTERS, AND IT IS THE ORDER apps/api/src/auth/sso.controller.ts
   * states:
   *
   *  1. ASK FIRST, while the session is still valid. The end-session URL is read
   *     behind the session; a request made after the token is cleared is a 401
   *     and the provider's cookie would stay exactly where it was.
   *  2. SIGN OUT LOCALLY REGARDLESS. `auth.logout()` destroys the session and
   *     clears the token whatever the provider said, because a sign-out that
   *     could fail because a remote service is down is not a sign-out. Every
   *     failure path below still reaches `arrive(null)`.
   *  3. ONLY THEN navigate. The server answers `{ url: null }` when SSO is off,
   *     when the provider publishes no end-session endpoint, or when the box is
   *     unticked, so there is no configuration for this client to branch on:
   *     a URL means go, and nothing else does.
   * ======================================================================= */
  const signOut = async () => {
    let idpUrl: string | null = null;
    try {
      idpUrl = (await auth.ssoEndSession())?.url ?? null;
    } catch {
      // A provider that cannot be reached must never keep somebody signed in.
      idpUrl = null;
    }
    try { await auth.logout(); } catch { /* the local session goes either way */ }
    // Belt-and-braces with auth.logout(), which already clears it: the one thing
    // that must be true after this line is that this browser holds no session.
    setToken(null);
    arrive(null);
    if (idpUrl) window.location.assign(idpUrl);
  };
  /* The environment band sits OUTSIDE the auth gate, above all three states —
     the blank frame while the session is being checked, the sign-in page, and
     the app itself.
       Signing in is the single most common moment to be in the wrong window,
     because it is the moment somebody has two of them open and is choosing
     between them; a band that waited for a session would appear after the
     mistake it exists to prevent. It renders nothing at all in production. In a
     test environment it fixes itself across the top of the window and publishes
     its MEASURED height as `--lg-chrome-top`, which is the hook the sidebar
     below already reads (`height: calc(100vh - var(--lg-chrome-top, 0px))`,
     `top: var(--lg-chrome-top, 0px)`). See EnvironmentBanner.tsx. */
  const banner = <><EnvironmentBanner /><HostedCheckoutHost /></>;
  if (me === undefined) return <>{banner}<div className="lg-app__div-i2" /></>;
  if (me === null) return <>{banner}<Login onLoggedIn={loadMe} /></>;
  return <>{banner}<Shell me={me} onSignOut={() => { void signOut(); }} onMe={arrive} /></>;
}

/* =============================================================================
 * CHANGING YOUR PASSWORD IS A DIALOG, AND IT NOW BEHAVES LIKE ONE.
 *
 * This is the only modal in the staff application that was hand-rolled where it
 * stood rather than routed through `useDialog`, because it is opened from the
 * account menu in the sidebar rather than from a register toolbar, so it was
 * never in the set that the shared treatment reached.
 *
 * What was measured on the shipped build, with the dialog open:
 *
 *   • Tab left it on 20 of 25 presses, landing on "Collapse to standard width",
 *     "Accounts Payable" and the dashboard behind it. There was no focus trap.
 *   • Escape did not close it. The handler was on the dialog element, which is
 *     right, but nothing put focus inside the dialog to begin with, so the key
 *     was delivered somewhere else.
 *   • Not one focusable element outside it was `inert`, and the accessibility
 *     tree still held the whole Home screen, its heading and every sidebar
 *     button, so a screen-reader user could wander straight out of it.
 *   • It contained no heading of any level.
 *
 * WCAG 2.4.3 Focus Order (A) and 1.3.1 Info and Relationships (A). Every dialog
 * opened from a register toolbar already does all of this correctly, so the fix
 * is not new behaviour, it is the same wrapper: `useDialog` moves focus to the
 * container on open, traps Tab, closes on Escape, marks everything the dialog
 * covers `inert` and `aria-hidden`, and restores focus to the account menu on
 * the way out. The title becomes a real <h2> that also names the dialog, so the
 * name and the structure come from one element and cannot drift.
 *
 * It has to be its own component, because `useDialog` is a hook and the dialog
 * is rendered conditionally.
 *
 * ---- The residue, and why `returnFocusTo` exists ----------------------------
 * Routing it through `useDialog` closed everything above and left one thing:
 * measured again, focus landed on `<body>` when the dialog closed, either way
 * of closing it. Two reasons, and the second is the one that mattered:
 *
 *   • the menu item it was opened from is unmounted when the menu closes behind
 *     the dialog, so there is nothing to hand focus back to; and
 *   • `ChangePassword` focuses its first field on mount, and a child's effect
 *     runs BEFORE its parent's, so by the time `useDialog` looked at
 *     `document.activeElement` it was one of the dialog's OWN inputs. The
 *     dialog remembered its own field as its opener, and that field goes with
 *     it.
 *
 * `useDialog` now refuses to remember anything inside itself, and takes a
 * nominated destination from the caller. The account menu's TRIGGER is still on
 * the screen when the dialog closes and is where the user came from, so that is
 * what is nominated. See the note over `useDialog` in Dialog.tsx.
 * ========================================================================== */
function ChangePasswordDialog({ onClose, returnFocusTo }: { onClose: () => void; returnFocusTo?: { current: HTMLElement | null } }) {
  const dialog = useDialog(onClose, { returnFocusTo });
  const titleId = useId();
  return (
    <div className="lg-flex lg-items-center lg-justify-center lg-app__div-i3" onClick={onClose}>
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="lg-app__div-i4" onClick={(e) => e.stopPropagation()}>
        <h2 id={titleId} className="lg-m-0 lg-text-white lg-fw-600 lg-fs-xl lg-app__h2-i5">Change your password</h2>
        <div className="lg-p-5"><ChangePassword onDone={onClose} onCancel={onClose} /></div>
      </div>
    </div>
  );
}

/* ===========================================================================
 * A SCROLL BOX A KEYBOARD CAN REACH.  WCAG 2.1.1 Keyboard (A), with 1.4.10.
 *
 * The narrow-viewport rules in index.html give a hand-rolled <table> a
 * horizontal scroll box of its own, so a wide table scrolls instead of the whole
 * page. That is the right answer for a mouse and for a finger, and on its own it
 * is the wrong answer for a keyboard: a box that scrolls but holds no focusable
 * control cannot be scrolled without a pointer, so the columns past its right
 * edge end up reachable by everyone except the people 1.4.10 exists for.
 * Measured with axe at 320 CSS pixels, four screens said exactly that
 * (`scrollable-region-focusable`), and they were the screens whose tables are
 * plain figures with no link or button inside them to tab to.
 *
 * A stylesheet cannot add `tabindex`, and the tables concerned are hand-rolled
 * across more than thirty files, so this marks them once, here, for all of them.
 * It covers `.lg-gridwrap` as well, because a register with no link and no
 * button in it has the same problem for the same reason: measured at 320 px,
 * five registers were already failing this rule before any of the reflow work.
 *
 * Three things make it safe rather than clever:
 *   - it only ever marks a box that is ACTUALLY scrolling and holds nothing
 *     focusable of its own, so at desktop width almost nothing is marked and the
 *     tab order stays what it was;
 *   - it takes the marking off again as soon as the box stops scrolling, so
 *     widening a window back to desktop leaves no stray tab stop behind;
 *   - the box is named, so it announces as something rather than as an anonymous
 *     focusable div: the table's own <caption> where it has one, and otherwise
 *     the heading the table sits under.
 * ========================================================================= */
function useReachableTableScrollBoxes() {
  useEffect(() => {
    const main = document.getElementById('lg-main');
    if (!main) return;
    const clean = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 80);
    const nameFor = (box: HTMLElement, table: HTMLTableElement) => {
      const cap = table.querySelector('caption');
      if (cap && clean(cap.textContent || '')) return clean(cap.textContent || '');
      // The heading this table sits under: walk back through earlier siblings,
      // then up a level and back again, which is the order a reader meets them.
      let n: Element | null = box;
      while (n && n !== main) {
        let p: Element | null = n.previousElementSibling;
        while (p) {
          const h = p.matches('h1, h2, h3, h4, h5, h6') ? p : p.querySelector('h1, h2, h3, h4, h5, h6');
          if (h && clean(h.textContent || '')) return clean(h.textContent || '');
          p = p.previousElementSibling;
        }
        n = n.parentElement;
      }
      return 'Table';
    };
    // What axe asks, and the right question: is there already something in here
    // a keyboard can land on? If there is, the box scrolls itself into view when
    // that control is reached and nothing needs adding.
    const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    let queued = 0;
    const mark = () => {
      queued = 0;
      for (const table of Array.from(main.querySelectorAll('table'))) {
        const box = table.parentElement;
        if (!box) continue;
        const scrolls = box.scrollWidth > box.clientWidth + 1 && !box.querySelector(FOCUSABLE);
        const marked = box.getAttribute('data-lg-tablescroll') === '1';
        if (scrolls && !marked && !box.hasAttribute('tabindex')) {
          box.setAttribute('data-lg-tablescroll', '1');
          box.setAttribute('tabindex', '0');
          box.setAttribute('role', 'group');
          box.setAttribute('aria-label', nameFor(box, table) + ', scrolls sideways');
        } else if (!scrolls && marked) {
          box.removeAttribute('data-lg-tablescroll');
          box.removeAttribute('tabindex');
          box.removeAttribute('role');
          box.removeAttribute('aria-label');
        }
      }
    };
    const schedule = () => { if (!queued) queued = requestAnimationFrame(mark); };
    schedule();
    const mo = new MutationObserver(schedule);
    mo.observe(main, { childList: true, subtree: true });
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    ro?.observe(main);
    window.addEventListener('resize', schedule);
    return () => {
      mo.disconnect();
      ro?.disconnect();
      window.removeEventListener('resize', schedule);
      if (queued) cancelAnimationFrame(queued);
    };
  }, []);
}

function Shell({ me, onSignOut, onMe }: { me: any; onSignOut: () => void; onMe: (u: any) => void }) {
  /* Build 56: this officer's compact or comfortable layout. */
  useEffect(() => { applyDensity(readDensity(me?.id)); }, [me?.id]);
  useReachableTableScrollBoxes();
  const [nav, setNav] = useState<Nav>('home');
  /* Build 53 (Changes v16): the staff mobile view. */
  const [staffMobile, setStaffMobileOn] = useState<boolean>(() => staffMobileWanted());
  useEffect(() => { const h = (e: Event) => { const on = !!(e as CustomEvent).detail?.on; setStaffMobile(on); setStaffMobileOn(on); setNav('home'); }; window.addEventListener('lgerp:staff-mobile', h); return () => window.removeEventListener('lgerp:staff-mobile', h); }, []);
  const [action, setAction] = useState<MenuAction | null>(null);
  const [ratesTab, setRatesTab] = useState('assessments');
  const [waterTab, setWaterTab] = useState('dashboard');
  const [jobTab, setJobTab] = useState('dashboard');
  const [plantTab, setPlantTab] = useState('dashboard');
  const [storesTab, setStoresTab] = useState('dashboard');
  const [contractTab, setContractTab] = useState('dashboard');
  const [registerTab, setRegisterTab] = useState('cemetery');
  const [financeTab, setFinanceTab] = useState('dashboard');
  const [arTab, setArTab] = useState('dashboard');
  const [apTab, setApTab] = useState('dashboard');
  const [assetTab, setAssetTab] = useState('dashboard');
  const [peopleTab, setPeopleTab] = useState('structure');
  const [srTab, setSrTab] = useState('dashboard');
  const [crTab, setCrTab] = useState('dashboard');
  const [planTab, setPlanTab] = useState('dashboard');
  const [contribTab, setContribTab] = useState('dashboard');
  const [permitTab, setPermitTab] = useState('dashboard');
  const [parkingTab, setParkingTab] = useState('parking');
  const [infTab, setInfTab] = useState('dashboard');
  const [animalTab, setAnimalTab] = useState('dashboard');
  const [orderTab, setOrderTab] = useState('dashboard');
  const [healthTab, setHealthTab] = useState('dashboard');
  const [poolfireTab, setPoolfireTab] = useState('dashboard');
  const [wasteTab, setWasteTab] = useState('dashboard');
  const [venueTab, setVenueTab] = useState('dashboard');
  const [kbTab, setKbTab] = useState('dashboard');
  const [itsmTab, setItsmTab] = useState('dashboard');
  const [commTab, setCommTab] = useState('dashboard');
  const [govTab, setGovTab] = useState('reports');
  const [pmapTab, setPmapTab] = useState('register');
  const [notifTab, setNotifTab] = useState('messages');
  const [apptTab, setApptTab] = useState('list');
  const [csvcTab, setCsvcTab] = useState('dashboard');
  const [certTab, setCertTab] = useState('issue');
  const [feesTab, setFeesTab] = useState('catalogue');
  const [rangeTab, setRangeTab] = useState('board');
  const [procTab, setProcTab] = useState('dashboard');
  // The full-page "Configure Fields" designer (one at a time). Opening it sets the
  // entity; ANY navigation closes it, so clicking another menu item always shows
  // that item rather than leaving the fields overlay stuck on top.
  const [fields, setFields] = useState<string | null>(null);
  // The currently-selected menu item (so the highlight follows what was clicked,
  // including actions like Configure Fields — not just the "Search X" screens).
  const [activeKey, setActiveKey] = useState('property');
  // Bumped on every menu click. Used to re-key the destination screen so any
  // drawer/wizard it had open is cleared — clicking a menu item always lands you
  // on a fresh view of that screen, even within the same module.
  const [viewKey, setViewKey] = useState(0);
  /* The menu drawer below 960px (9 November): see "The shell below 960px" in
     styles/components.css. Closed whenever a screen is chosen; Escape or the
     backdrop closes it and gives focus back to the Menu button; while it is
     open the screen behind it is inert, so Tab stays in the menu. */
  const [navOpen, setNavOpen] = useState(false);
  const menuToggleRef = useRef<HTMLButtonElement>(null);
  /* Focus goes back to the Menu button AFTER the drawer has been hidden, in
     an effect, not in the handler: focusing it first and then hiding the
     element that held focus left the browser on <body>. */
  const returnFocusToToggle = useRef(false);
  const closeNav = () => { returnFocusToToggle.current = true; setNavOpen(false); };
  useEffect(() => { setNavOpen(false); applyPendingTheme(); }, [activeKey, viewKey]);
  useEffect(() => {
    const main = document.getElementById('lg-main');
    if (!navOpen) {
      main?.removeAttribute('inert');
      if (returnFocusToToggle.current) { returnFocusToToggle.current = false; menuToggleRef.current?.focus(); }
      return;
    }
    main?.setAttribute('inert', '');
    const first = document.querySelector<HTMLElement>('#lg-sidebar input, #lg-sidebar button');
    first?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); returnFocusToToggle.current = true; setNavOpen(false); } };
    /* Capture phase: the menu's own search box answers Escape (it clears the
       search) and stops it there, which left the drawer open. */
    document.addEventListener('keydown', onKey, true);
    /* Widening the window past 960px with the drawer open must not leave the
       screen inert behind a menu that is now an ordinary column. */
    const mq = window.matchMedia('(min-width: 960px)');
    const onWide = () => { if (mq.matches) setNavOpen(false); };
    mq.addEventListener?.('change', onWide);
    return () => { document.removeEventListener('keydown', onKey, true); mq.removeEventListener?.('change', onWide); main?.removeAttribute('inert'); };
  }, [navOpen]);
  // Focus mode: when true the left menu is hidden and the current screen fills the
  // whole window (toggled by the pop-out control in every screen's title bar).
  // Screens open full-width by default; the title-bar toggle minimises back to
  // the centred card.
  const [full, setFull] = useState(true);
  const [changingPw, setChangingPw] = useState(false);
  /* A service request opened from the global search in the header. There is no
     deep link into one from the router — the workspace takes a tab, not a record
     — so the shell shows the request's own view over whatever screen the officer
     was on, which is also what the register's "View" action does. Closing it
     leaves them exactly where they were, which is the point: looking a request
     up must not cost them the screen they were working on. */
  const [srView, setSrView] = useState<string | null>(null);
  /* The account menu's own trigger, remembered when the menu opens the Change
     Password dialog, so focus has somewhere real to go when the dialog closes.
     The menu ITEM cannot be that destination: it is unmounted with the menu.
     See ChangePasswordDialog above. */
  const pwTrigger = useRef<HTMLElement | null>(null);
  const nonce = useRef(0);
  const can = (perm: string) => grants(me?.permissions, perm);
  // In-context "Design this screen" — the entity currently being designed (null = closed).
  const [designing, setDesigning] = useState(false);

  /* WHICH MAPPING AN OFFICER ARRIVING FROM A RECORD ASKED FOR.
   *
   * The Records classification & disposal answer sits on twelve registers and is
   * reached through several intermediate components on each, so the way back to
   * Administration → Records Mapping is a PUBLISHED opener rather than a prop
   * threaded through a dozen screens the mapping means nothing to. Exactly the
   * reasoning permissions.ts gives for `holdsPermission`, and the effect below
   * is the only place this app ever hands one out. */
  const [mappingFocus, setMappingFocus] = useState<RecordsMappingTarget | null>(null);

  const closeFields = () => setFields(null);
  const openFields = (entity: string, key: string) => { setFields(entity); setAction(null); setActiveKey(key); };
  // "Search X" — just switch modules and clear any pending action. Ordinary
  // navigation also drops any mapping an officer was sent to from a record, so
  // opening Records Mapping from the menu is the top of the list and not
  // whatever drawer the last record asked for.
  const [integrationKey, setIntegrationKey] = useState<string | null>(null);
  const onNav = (n: Nav) => { setIntegrationKey(null); setMappingFocus(null); closeFields(); setDesigning(false); setNav(n); setAction(null); setActiveKey(n); setViewKey((k) => k + 1); };
  /* A summary elsewhere in the app (the property's Summary tab, a person's roles
     on the register) asks the shell to open the module that holds the rows. */
  const onNavRef = useRef(onNav); onNavRef.current = onNav;
  const openModuleRef = useRef<((n: string, tab?: string) => void) | null>(null);
  useEffect(() => {
    /* With a tab, the module opens at that tab, the way its dashboard tiles do. */
    const h = (e: Event) => {
      const d = (e as CustomEvent).detail || {};
      if (typeof d.nav !== 'string' || !d.nav) return;
      if (typeof d.tab === 'string' && d.tab && openModuleRef.current) openModuleRef.current(d.nav, d.tab);
      else onNavRef.current(d.nav as Nav);
    };
    window.addEventListener('lgerp:open-module', h);
    return () => window.removeEventListener('lgerp:open-module', h);
  }, []);
  /* THE WAY BACK TO THE MAPPING, HANDED OUT ONCE.
   *
   * Republished on every render rather than once on mount, so the closure a leaf
   * calls is never a stale one, and withdrawn on unmount so nothing offers a
   * route into a screen that is no longer mounted. `setMappingFocus` after
   * `onNav` because onNav clears it: both are queued in one batch and applied in
   * order, so the target survives. */
  useEffect(() => {
    publishRecordsMappingOpener((target) => { onNav('recordsmapping'); setMappingFocus(target); });
    return () => publishRecordsMappingOpener(null);
  });
  // A module action from the menu (Configure fields / Import / Export).
  const onAction = (n: Nav, kind: string, returnTo?: Nav) => { closeFields(); nonce.current += 1; setNav(n); setAction({ nav: n, kind, nonce: nonce.current, returnTo }); setActiveKey(`${n}:${kind}`); setViewKey((k) => k + 1); };
  // Select a Rates function from the left menu.
  const onRatesTab = (key: string) => { closeFields(); setNav('rates'); setRatesTab(key); setAction(null); setActiveKey(`rates:${key}`); setViewKey((k) => k + 1); };
  // Select a Water Billing function from the left menu.
  const onWaterTab = (key: string) => { closeFields(); setNav('water'); setWaterTab(key); setAction(null); setActiveKey(`water:${key}`); setViewKey((k) => k + 1); };
  // Select a Job Costing function from the left menu.
  const onJobTab = (key: string) => { closeFields(); setNav('jobs'); setJobTab(key); setAction(null); setActiveKey(`jobs:${key}`); setViewKey((k) => k + 1); };
  // Select a Plant and Fleet function from the left menu.
  const onPlantTab = (key: string) => { closeFields(); setNav('plant'); setPlantTab(key); setAction(null); setActiveKey(`plant:${key}`); setViewKey((k) => k + 1); };
  const onStoresTab = (key: string) => { closeFields(); setNav('stores'); setStoresTab(key); setAction(null); setActiveKey(`stores:${key}`); setViewKey((k) => k + 1); };
  const onContractTab = (key: string) => { closeFields(); setNav('contracts'); setContractTab(key); setAction(null); setActiveKey(`contracts:${key}`); setViewKey((k) => k + 1); };
  const onRegisterTab = (key: string) => { closeFields(); setNav('registers'); setRegisterTab(key); setAction(null); setActiveKey(`registers:${key}`); setViewKey((k) => k + 1); };
  // Home landing → open a module (optionally at a given tab) from its dashboard.
  const onOpenModule = (n: string, tab?: string) => {
    const t = tab || 'dashboard';
    switch (n) {
      case 'servicerequests': return onSrTab(t);
      case 'councillorrequests': return onCrTab(t);
      case 'finance': return onFinanceTab(t);
      case 'ar': return onArTab(t);
      case 'ap': return onApTab(t);
      case 'assets': return onAssetTab(t);
      case 'planning': return onPlanTab(t);
      case 'contributions': return onContribTab(t);
      case 'permits': return onPermitTab(t);
      case 'parking': return onParkingTab(t);
      case 'infringements': return onInfTab(t);
      case 'animals': return onAnimalTab(t);
      case 'orders': return onOrderTab(t);
      case 'health': return onHealthTab(t);
      case 'poolfire': return onPoolFireTab(t);
      case 'waste': return onWasteTab(t);
      case 'venue': return onVenueTab(t);
      case 'kb': return onKbTab(t);
      case 'community': return onCommTab(t);
      case 'people': return onPeopleTab(t);
      // Procurement was missing from this switch, so every Procurement shortcut
      // on the Home dashboard (a PO awaiting approval, Requisitions, Budget)
      // fell through to `onNav('procurement')` — which opened the module on its
      // Dashboard tab, i.e. straight back where you clicked from.
      case 'procurement': return onProcTab(t);
      /* Administration, Integrations, opened at one connection (the pointer a
         module shows where its settings used to be). */
      case 'integrations': onNav('integrations' as Nav); setIntegrationKey(tab || null); return;
      default: return onNav(n as Nav);
    }
  };
  openModuleRef.current = onOpenModule;

  // Select a General Ledger / Accounts Receivable function from the left menu.
  const onFinanceTab = (key: string) => { closeFields(); setNav('finance'); setFinanceTab(key); setAction(null); setActiveKey(`finance:${key}`); setViewKey((k) => k + 1); };
  const onArTab = (key: string) => { closeFields(); setNav('ar'); setArTab(key); setAction(null); setActiveKey(`ar:${key}`); setViewKey((k) => k + 1); };
  const onApTab = (key: string) => { closeFields(); setNav('ap'); setApTab(key); setAction(null); setActiveKey(`ap:${key}`); setViewKey((k) => k + 1); };
  const onAssetTab = (key: string) => { closeFields(); setNav('assets'); setAssetTab(key); setAction(null); setActiveKey(`assets:${key}`); setViewKey((k) => k + 1); };
  const onPeopleTab = (key: string) => { closeFields(); setNav('people'); setPeopleTab(key); setAction(null); setActiveKey(`people:${key}`); setViewKey((k) => k + 1); };
  const onSrTab = (key: string) => { closeFields(); setNav('servicerequests'); setSrTab(key); setAction(null); setActiveKey(`sr:${key}`); setViewKey((k) => k + 1); };
  /* THE SCREEN POP (CRM-01). The contact centre's agent workspace opens this
     app with ?ccpop=1&ani=...&contactId=... on an inbound call; the call screen
     reads the rest of the address itself. Once, on the first render. */
  const ccPopDone = useRef(false);
  useEffect(() => {
    if (ccPopDone.current) return;
    ccPopDone.current = true;
    try { if (new URLSearchParams(window.location.search).has('ccpop') && can('requests.view')) onSrTab('contact-centre'); } catch { /* no window */ }
  }, []);
  const onCrTab = (key: string) => { closeFields(); setNav('councillorrequests'); setCrTab(key); setAction(null); setActiveKey(`cr:${key}`); setViewKey((k) => k + 1); };
  const onPlanTab = (key: string) => { closeFields(); setNav('planning'); setPlanTab(key); setAction(null); setActiveKey(`plan:${key}`); setViewKey((k) => k + 1); };
  const onContribTab = (key: string) => { closeFields(); setNav('contributions'); setContribTab(key); setAction(null); setActiveKey(`contrib:${key}`); setViewKey((k) => k + 1); };
  const onPermitTab = (key: string) => { closeFields(); setNav('permits'); setPermitTab(key); setAction(null); setActiveKey(`permits:${key}`); setViewKey((k) => k + 1); };
  const onParkingTab = (key: string) => { closeFields(); setNav('parking'); setParkingTab(key); setAction(null); setActiveKey(`parking:${key}`); setViewKey((k) => k + 1); };
  const onInfTab = (key: string) => { closeFields(); setNav('infringements'); setInfTab(key); setAction(null); setActiveKey(`inf:${key}`); setViewKey((k) => k + 1); };
  const onAnimalTab = (key: string) => { closeFields(); setNav('animals'); setAnimalTab(key); setAction(null); setActiveKey(`animals:${key}`); setViewKey((k) => k + 1); };
  const onOrderTab = (key: string) => { closeFields(); setNav('orders'); setOrderTab(key); setAction(null); setActiveKey(`orders:${key}`); setViewKey((k) => k + 1); };
  const onHealthTab = (key: string) => { closeFields(); setNav('health'); setHealthTab(key); setAction(null); setActiveKey(`health:${key}`); setViewKey((k) => k + 1); };
  const onPoolFireTab = (key: string) => { closeFields(); setNav('poolfire'); setPoolfireTab(key); setAction(null); setActiveKey(`poolfire:${key}`); setViewKey((k) => k + 1); };
  const onWasteTab = (key: string) => { closeFields(); setNav('waste'); setWasteTab(key); setAction(null); setActiveKey(`waste:${key}`); setViewKey((k) => k + 1); };
  const onVenueTab = (key: string) => { closeFields(); setNav('venue'); setVenueTab(key); setAction(null); setActiveKey(`venue:${key}`); setViewKey((k) => k + 1); };
  const onKbTab = (key: string) => { closeFields(); setNav('kb'); setKbTab(key); setAction(null); setActiveKey(`kb:${key}`); setViewKey((k) => k + 1); };
  const onItsmTab = (key: string) => { closeFields(); setNav('itsm'); setItsmTab(key); setAction(null); setActiveKey(`itsm:${key}`); setViewKey((k) => k + 1); };
  const onCommTab = (key: string) => { closeFields(); setNav('community'); setCommTab(key); setAction(null); setActiveKey(`community:${key}`); setViewKey((k) => k + 1); };
  const onGovTab = (key: string) => { closeFields(); setNav('governance'); setGovTab(key); setAction(null); setActiveKey(`governance:${key}`); setViewKey((k) => k + 1); };
  const onPmapTab = (key: string) => { closeFields(); setNav('processmap'); setPmapTab(key); setAction(null); setActiveKey(`processmap:${key}`); setViewKey((k) => k + 1); };
  const onNotifTab = (key: string) => { closeFields(); setNav('notifications'); setNotifTab(key); setAction(null); setActiveKey(`notifications:${key}`); setViewKey((k) => k + 1); };
  const onCertTab = (key: string) => { closeFields(); setNav('certificates'); setCertTab(key); setAction(null); setActiveKey(`certificates:${key}`); setViewKey((k) => k + 1); };
  const onCsvcTab = (key: string) => { closeFields(); setNav('councilsvc'); setCsvcTab(key); setAction(null); setActiveKey(`councilsvc:${key}`); setViewKey((k) => k + 1); };
  const onApptTab = (key: string) => { closeFields(); setNav('appointments'); setApptTab(key); setAction(null); setActiveKey(`appointments:${key}`); setViewKey((k) => k + 1); };
  const onFeesTab = (key: string) => { closeFields(); setNav('fees'); setFeesTab(key); setAction(null); setActiveKey(`fees:${key}`); setViewKey((k) => k + 1); };
  const onRangeTab = (key: string) => { closeFields(); setNav('range'); setRangeTab(key); setAction(null); setActiveKey(`range:${key}`); setViewKey((k) => k + 1); };
  const onProcTab = (key: string) => { closeFields(); setNav('procurement'); setProcTab(key); setAction(null); setActiveKey(`procurement:${key}`); setViewKey((k) => k + 1); };
  /**
   * The go-live readiness checklist links each finding to the screen that fixes
   * it. The API states those targets as hash paths (`#/admin/users`) because it
   * has no idea what this client's navigation looks like; this app has never used
   * hash routing, so the hashes are resolved here into real navigation. A target
   * this build has no screen for resolves to null and the checklist then shows no
   * button for it, a dead "Fix this" is worse than none at all.
   *
   * ---- AND A TARGET THIS PERSON MAY NOT OPEN RESOLVES TO NULL TOO -------------
   * This used to map every target to navigation with no permission check at all,
   * while the comment on the keyring case below claimed the opposite. Signed in
   * as the role the wizard exists for (finance.view + migration.run, the cutover
   * officer db/offsectest.js builds), the readiness endpoint answered with 13
   * loud items, every one of them carrying a fixHref, and pressing "Fix this" on
   * eight of them landed on a screen whose every request answered 403, Users &
   * Roles, Service Request Types, Rate Assessments, the org chart, and on one,
   * Encryption & Storage, on a completely blank page, because that screen is
   * `nav === 'encryption' && can('admin.users')` and so renders nothing at all
   * without the permission.
   *
   * So each target now names the permission the screen it opens actually needs,
   * checked against the controller rather than against the nav entry's comment:
   * Disposal Authorities, for one, reads on `admin.config` and not on
   * `disposal.view` (disposal.controller.ts, @Get('authorities')), whatever the
   * note beside its nav entry says. Where the permission is not held this hands
   * back null, and LoudItem draws no button, the same answer it gives for a
   * target this build has no screen for, and for the same reason.
   */
  const resolveFix = (href: string): (() => void) | null => {
    /* THE PERMISSION CHECK, ON EVERY TARGET, IN ONE PLACE.
       `gate` returns the navigation only when the signed-in person holds every
       permission the screen it opens actually needs; otherwise null, which is
       the same answer this function already gave for a target this build has no
       screen for, and LoudItem draws no button for either. The permissions were
       checked against the CONTROLLERS rather than against the nav entries'
       comments: Disposal Authorities, for one, reads on `admin.config` and not on
       `disposal.view` (disposal.controller.ts, @Get('authorities')), whatever the
       note beside its nav entry says. */
    const gate = (perms: string[], go: () => void) => (perms.every((p) => can(p)) ? go : null);
    switch (href) {
      // The council's own NAME and CODE, and the contact block its documents
      // print. This used to resolve to nothing ON PURPOSE: nothing in the app
      // could change any of them, platform.council.name and .code were returned
      // by the config API and written by nothing, and Administration → Council
      // Details edits the default LOCATION fields of a new property, so the
      // checklist's loudest failure showed no button rather than one that went
      // somewhere unable to help. There is a screen now. `admin.config` is what
      // ConfigController requires on GET and PATCH /api/config/council-identity
      // and /council-code, explicitly.
      case '#/admin/council-identity': return gate(['admin.config'], () => onNav('councilidentity'));
      // Kept so a checklist served by an older API build still lands somewhere
      // useful instead of nowhere.
      case '#/settings': return gate(['admin.config'], () => onNav('councilidentity'));
      case '#/settings/holidays': return gate(['admin.config'], () => onNav('publicholidays'));
      case '#/settings/reminders': return gate(['admin.config'], () => onNav('reminders'));
      // Rate Setup → Financial Years. Every panel on that screen SAVES, and each
      // of those posts needs rates.edit, which is what the nav entry asks for too.
      case '#/finance/years': return gate(['rates.edit'], () => onNav('rateconfig'));
      case '#/finance/journals': return gate(['finance.view'], () => onFinanceTab('journals'));
      case '#/fees': return gate(['finance.view'], () => onFeesTab('catalogue'));
      case '#/rates': return gate(['rates.view'], () => onRatesTab('assessments'));
      case '#/water': return gate(['water.view'], () => onWaterTab('dashboard'));
      case '#/jobs': return gate(['jobs.view'], () => onJobTab('dashboard'));
      case '#/plant': return gate(['plant.view'], () => onPlantTab('dashboard'));
      case '#/stores': return gate(['stores.view'], () => onStoresTab('dashboard'));
      case '#/contracts': return gate(['contracts.view'], () => onContractTab('dashboard'));
      case '#/rates/config': return gate(['rates.edit'], () => onNav('rateconfig'));
      case '#/admin/users': return gate(['admin.users'], () => onNav('users'));
      // Number Formats READS /api/metadata/sequences, which MetadataController
      // derives as property.view, and WRITES it under an explicit admin.config.
      // Both, therefore, the same pair the nav entry now asks for.
      case '#/admin/sequences': return gate(['admin.config', 'property.view'], () => onNav('numbering'));
      // Routing + action groups. Writing a request type is
      // @RequirePermission('requests.admin') on every catalogue route in
      // sr.controller.ts.
      case '#/sr/settings': return gate(['requests.admin'], () => onSrTab('types'));
      case '#/org': return gate(['people.view'], () => onPeopleTab('structure'));
      // The wizard itself, whose every load step needs migration.run, which is
      // what its own nav entry asks for.
      case '#/setup': return gate(['migration.run'], () => onNav('setup'));
      /* The two recordkeeping screens the go-live checklist and the wizard's
         Records step hand off to. They are NOT on the same permission, which is
         why they are written out separately: Records Mapping reads on
         `disposal.view` (type-mapping.controller.ts) so the records manager whose
         work list it is can open it, while Disposal Authorities reads on
         `admin.config` (disposal.controller.ts) and sits in the admin.config half
         of the Administration menu. */
      case '#/admin/records-mapping': return gate(['disposal.view'], () => onNav('recordsmapping'));
      case '#/admin/disposal': return gate(['admin.config'], () => onNav('disposal'));
      /* The keyring item on the go-live checklist. What actually satisfies that
         item is a line in local-config.ps1 and a restart, which no screen can
         do, so this is not "the screen that fixes it" in the way the others are.
         It is still the right destination: Encryption & Storage is where the
         keyring's path and its key fingerprint are shown, and those are exactly
         what somebody needs in hand before they can make the off-machine copy
         and write down where they put it. `admin.users`, the same permission the
         nav entry and the screen gate ask for, so it is offered only where the
         screen is, which is what the note here used to claim while the code
         checked nothing at all. */
      case '#/admin/encryption': return gate(['admin.users'], () => onNav('encryption'));
      /* ---- THE MODULE CHECKS ------------------------------------------------
         "Switched on and nothing behind it" (api/src/config/modules.readiness.ts).
         Every one of these items offers two fixes, and BOTH are navigable: the
         register where the thing is built, and Administration → Modules for the
         council that should not have had the module on. A checklist line whose
         only button fills in a register the council does not want is a checklist
         line that gets the wrong answer.
         Permissions are the ones the destination screen's own controller asks
         for, read from the controllers rather than from the menu. */
      case '#/admin/modules': return gate(['admin.config'], () => onNav('modules'));
      case '#/venues': return gate(['venue.view'], () => onVenueTab('masters'));
      case '#/waste/kerbside': return gate(['waste.view'], () => onWasteTab('kerbside'));
      case '#/governance/councillors': return gate(['governance.view'], () => onGovTab('councillors'));
      case '#/governance/committees': return gate(['governance.view'], () => onGovTab('committees'));
      case '#/community/consultations': return gate(['community.view'], () => onCommTab('consultations'));
      case '#/contributions': return gate(['planning.view'], () => onContribTab('plans'));
      case '#/infringements': return gate(['infringements.view'], () => onInfTab('register'));
      case '#/companion-animals': return gate(['animals.view'], () => onAnimalTab('register'));
      case '#/orders': return gate(['orders.view'], () => onOrderTab('register'));
      case '#/health': return gate(['health.view'], () => onHealthTab('register'));
      // Both readiness checks in this module point here: the pool classes a
      // council has to confirm, and the schedules nobody has keyed yet.
      case '#/poolfire': return gate(['poolfire.view'], () => onPoolFireTab('classes'));
      case '#/firesafety': return gate(['poolfire.view'], () => onPoolFireTab('firesafety'));
      case '#/assets/plans': return gate(['assets.view'], () => onAssetTab('plans'));
      default: return null;
    }
  };
  // Book an appointment for a customer (from the customer action menu), pre-linked.
  const onBookAppointment = (id: string, name?: string) => { closeFields(); setDesigning(false); nonce.current += 1; setNav('appointments'); setApptTab('list'); setAction({ nav: 'appointments', kind: 'create', nonce: nonce.current, id, name }); setActiveKey('appointments:list'); setViewKey((k) => k + 1); };
  // Deep-link into another module to open a specific record (used by cross-module links).
  const onOpenRecord = (n: Nav, kind: string, id: string) => { closeFields(); nonce.current += 1; setNav(n); setAction({ nav: n, kind, nonce: nonce.current, id }); setActiveKey(n); setViewKey((k) => k + 1); };
  /* ==========================================================================
   * OPENING A MODULE, FROM THE ONE TABLE.
   *
   * This used to be a hand-written switch on the breadcrumb's text — the THIRD
   * independent list of module names in this app, and the one that decided what
   * a breadcrumb segment actually did when it was pressed. It listed 26 names.
   * The breadcrumbs were passing 40, so fourteen of them fell through to
   * `default: return onNav('home')`: the segment looked like a link, and what it
   * did was discard the officer's context and land them on Home.
   *
   * The names now come from Modules.ts and so does the destination. `openRoute`
   * is the only thing left that has to know which tab-setter belongs to which
   * nav key, and a module the table says has no route is not drawn as a link at
   * all (see Breadcrumb in ScreenChrome.tsx), so nothing can reach here with
   * nowhere to go.
   * ======================================================================== */
  const openRoute = (r: ModuleRoute) => {
    const t = r.tab;
    if (t) {
      switch (r.nav) {
        case 'rates': return onRatesTab(t);
        case 'water': return onWaterTab(t);
        case 'jobs': return onJobTab(t);
        case 'plant': return onPlantTab(t);
        case 'stores': return onStoresTab(t);
        case 'contracts': return onContractTab(t);
        case 'registers': return onRegisterTab(t);
        case 'finance': return onFinanceTab(t);
        case 'ar': return onArTab(t);
        case 'ap': return onApTab(t);
        case 'assets': return onAssetTab(t);
        case 'people': return onPeopleTab(t);
        case 'servicerequests': return onSrTab(t);
        case 'councillorrequests': return onCrTab(t);
        case 'planning': return onPlanTab(t);
        case 'contributions': return onContribTab(t);
        case 'permits': return onPermitTab(t);
        case 'parking': return onParkingTab(t);
        case 'infringements': return onInfTab(t);
        case 'animals': return onAnimalTab(t);
        case 'orders': return onOrderTab(t);
        case 'health': return onHealthTab(t);
        case 'poolfire': return onPoolFireTab(t);
        case 'waste': return onWasteTab(t);
        case 'venue': return onVenueTab(t);
        case 'range': return onRangeTab(t);
        case 'certificates': return onCertTab(t);
        case 'kb': return onKbTab(t);
        case 'itsm': return onItsmTab(t);
        case 'community': return onCommTab(t);
        case 'governance': return onGovTab(t);
        case 'processmap': return onPmapTab(t);
        case 'notifications': return onNotifTab(t);
        case 'appointments': return onApptTab(t);
        case 'councilsvc': return onCsvcTab(t);
        case 'fees': return onFeesTab(t);
        case 'procurement': return onProcTab(t);
        default: break;
      }
    }
    return onNav(r.nav);
  };
  // Breadcrumb navigation: open a module's landing screen from its header crumb.
  const openModule = (label: string) => {
    const route = moduleByName(label)?.route;
    return route ? openRoute(route) : onNav('home');
  };
  /* A SCREEN INSIDE a module, by its nav key, permission-checked.
     `openModule` above opens a module's LANDING screen, which is all a breadcrumb
     needs and is why three empty states naming "Administration, Set Up Your
     Council" could not be turned into controls: Administration's landing screen
     is Council Identity. This is the missing half.
     It resolves through `resolveFix`, the go-live checklist's own resolver, so
     the permission each screen needs is stated in ONE place and was read off the
     controllers rather than off the nav entries' comments. A key with no entry
     there, or one this officer may not open, comes back null — and
     `EmptyStateLink` draws the words rather than a button that would 403. */
  const SCREEN_HREF: Record<string, string> = {
    setup: '#/setup',
    councilidentity: '#/admin/council-identity',
    users: '#/admin/users',
    numbering: '#/admin/sequences',
    publicholidays: '#/settings/holidays',
    reminders: '#/settings/reminders',
    rateconfig: '#/rates/config',
    org: '#/org',
  };
  const openScreen = (nav: string): (() => void) | null => {
    const href = SCREEN_HREF[nav];
    return href ? resolveFix(href) : null;
  };
  const onOpenProperty = (id: string) => onOpenRecord('property', 'open', id);
  const onOpenCustomer = (id: string) => onOpenRecord('customers', 'open', id);
  // Route the Customers dashboard's actions to the right screen.
  /* ---- The open-screen tabs (OpenTabs.tsx) --------------------------------
     A screen joins the strip when it is opened and takes the name the screen
     gives itself (the first part of the document title, which a11y.ts keeps in
     step with the heading on show). Kept in this browser, ten at most. */
  const OPEN_TABS_KEY = 'lg-open-tabs';
  const [openTabs, setOpenTabs] = useState<OpenTab[]>(() => { try { const v = JSON.parse(localStorage.getItem(OPEN_TABS_KEY) || '[]'); return Array.isArray(v) ? v.filter((t: any) => t && typeof t.key === 'string' && !/^[.\u2026\s]*$/.test(String(t.label || ''))).slice(-10) : []; } catch { return []; } });
  const keepTabs = (next: OpenTab[]) => { try { localStorage.setItem(OPEN_TABS_KEY, JSON.stringify(next)); } catch { /* a private window: the strip still works for this visit */ } return next; };
  useEffect(() => {
    if (!activeKey || activeKey === 'home' || activeKey === 'property' && nav === 'home') return;
    let done = false;
    const capture = () => {
      if (done) return;
      const parts = (document.title || '').split(',').map((x) => x.trim()).filter(Boolean);
      /* A screen still loading is titled "…" for a moment. The tab used to take
         that as its name and keep it, so it read "..." (13 November staff
         testing). A placeholder is skipped and the tab waits for the real title. */
      if (!parts.length || /^[.\u2026\s]*$/.test(parts[0]) || /^loading/i.test(parts[0])) return;
      done = true;
      // "Bookings, Waste Bookings, <council>" reads "Waste Bookings · Bookings", so two screens
      // with the same name in different modules (Booking Calendar) can be told apart.
      const label = parts.length >= 3 ? `${parts[1]} · ${parts[0]}` : (parts[0] || activeKey);
      setOpenTabs((prev) => keepTabs(prev.some((t) => t.key === activeKey)
        ? prev.map((t) => (t.key === activeKey ? { ...t, label } : t))
        : [...prev, { key: activeKey, label }].slice(-10)));
    };
    const titleEl = document.querySelector('title');
    const mo = titleEl && typeof MutationObserver !== 'undefined' ? new MutationObserver(capture) : null;
    if (mo && titleEl) mo.observe(titleEl, { childList: true, characterData: true, subtree: true });
    let r2 = 0; const r1 = requestAnimationFrame(() => { r2 = requestAnimationFrame(() => requestAnimationFrame(capture)); });
    return () => { mo?.disconnect(); cancelAnimationFrame(r1); cancelAnimationFrame(r2); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey]);
  /* A TAB OPENS THE SCREEN IT NAMES (13 November staff testing: pressing an
     open tab sometimes left a blank page). Five modules name their screens
     with a short prefix ("sr:search", "plan:register"), and the tab handed the
     prefix to the router as if it were the module, which has no screen called
     "sr" and drew nothing. The prefixes are turned back into their modules. */
  const TAB_PREFIX: Record<string, string> = { sr: 'servicerequests', cr: 'councillorrequests', plan: 'planning', contrib: 'contributions', inf: 'infringements' };
  const openTabKey = (key: string) => {
    const i = key.indexOf(':');
    if (i < 0) return onNav(key as Nav);
    const pre = key.slice(0, i);
    return openRoute({ nav: (TAB_PREFIX[pre] || pre) as Nav, tab: key.slice(i + 1) });
  };
  const closeTab = (key: string) => setOpenTabs((prev) => keepTabs(prev.filter((t) => t.key !== key)));
  const onCustomerAction = (action: string, id?: string) => {
    /* A SHORTCUT ON THE DASHBOARD COMES BACK TO THE DASHBOARD. Closing a
       screen opened from Home used to drop the officer on the customer list,
       somewhere they never asked to go; `returnTo` sends them back to where the
       shortcut was. */
    if (action === 'create') return onAction('customers', 'create', 'home');
    if (action === 'merge') return onAction('customers', 'merge', 'home');
    if (action === 'settings') return onAction('customers', 'settings', 'home');
    if (action === 'export') return onAction('customers', 'export', 'home');
    if (action === 'open' && id) return onOpenRecord('customers', 'open', id);
    return onNav('customers'); // search
  };
  const [customTarget, setCustomTarget] = useState<LcNavItem | null>(null);
  // A custom nav item of type `url` used to navigate to a page whose ENTIRE
  // content was one link reading "Open <label> ↗" — a menu click that produced
  // another thing to click. The menu item now does the thing it names and opens
  // the link straight away, leaving the current screen where it was.
  // (`noopener,noreferrer` because these URLs are administrator-entered and may
  // point outside the council network.)
  const onOpenCustom = (item: LcNavItem) => {
    if (item.targetType === 'url') {
      const href = (item.url || item.targetKey || '').trim();
      if (href) window.open(href, '_blank', 'noopener,noreferrer');
      return;
    }
    closeFields(); setCustomTarget(item); setNav('customtarget'); setAction(null); setActiveKey('custom:' + (item.id || item.label)); setViewKey((k) => k + 1);
  };
  const onOpenApplication = (id: string) => onOpenRecord('planning', 'open', id);
  const onOpenPermit = (id: string) => onOpenRecord('permits', 'open', id);
  // Open the live Waste / Venue booking modules with a "new booking for this customer" intent.
  const onBookFor = (n: Nav, id: string, name?: string) => { closeFields(); setDesigning(false); nonce.current += 1; setNav(n); setAction({ nav: n, kind: 'create', nonce: nonce.current, id, name }); setActiveKey(n); setViewKey((k) => k + 1); };
  const onBookWaste = (id: string, name?: string) => onBookFor('waste', id, name);
  const onBookVenue = (id: string, name?: string) => onBookFor('venue', id, name);
  // Log a financial-hardship application in Rates, pre-linked to this customer.
  const onLogHardship = (id: string, name?: string) => { closeFields(); setDesigning(false); nonce.current += 1; setNav('rates'); setRatesTab('hardship'); setAction({ nav: 'rates', kind: 'hardship', nonce: nonce.current, id, name }); setActiveKey('rates:hardship'); setViewKey((k) => k + 1); };

  const forProperty = action && action.nav === 'property' ? action : null;
  const forCustomers = action && action.nav === 'customers' ? action : null;
  const forStreets = action && action.nav === 'streets' ? action : null;
  const forSuburbs = action && action.nav === 'suburbs' ? action : null;
  const forRates = action && action.nav === 'rates' ? action : null;
  const forAppointments = action && action.nav === 'appointments' ? action : null;
  const forPlanning = action && action.nav === 'planning' ? action : null;
  const forPermits = action && action.nav === 'permits' ? action : null;
  const forWaste = action && action.nav === 'waste' ? action : null;
  const forVenue = action && action.nav === 'venue' ? action : null;

  return (
    <FocusContext.Provider value={{ full, toggle: () => setFull((f) => !f) }}>
    <ScreenNav.Provider value={{ home: () => onNav('home'), openModule, openScreen }}>
    {/* ====================================================================
        THE ONE EXCLUSION IN HERE, AND WHY IT IS NOT COSMETIC.

        `overflow: visible !important` exists so the full-bleed card is not
        clipped by its own `overflow: hidden` when the screen is popped out. It
        was applied to EVERY direct child of <main>, and one of those children
        is the page overlay that PageShell renders — a `position: fixed` box
        pinned to the viewport which does its own scrolling, and which the
        migration wizard and the field designer are rendered inside.

        Forcing a fixed box's overflow to `visible` does not make its content
        reachable. It makes it UNREACHABLE: a fixed element does not extend the
        document, so the window has nothing extra to scroll, and the box itself
        has stopped being a scroll container. Measured on "Set up your council"
        at a 900px viewport: 1,721px of content in a 900px box, `scrollTop`
        refusing to move off zero, and 821px — fourteen of the thirty-two steps
        — rendered and impossible to get to. Focus mode is the DEFAULT
        (`useState(true)` above), so this was every session, not an unusual one.
        It was reported as "there are items I cannot scroll to", which is
        exactly what it was.

        The exclusion is written as `:not(.lg-content-overlay)` rather than by
        lowering the rule, because the rule is right for everything else: an
        ordinary screen's direct child IS the card, and that one does need the
        override. A page overlay is the only child of <main> that scrolls
        itself, so it is the only one that must be left alone.
        ==================================================================== */}
    <style>{`.lg-focus > *:not(.lg-classification-band), .lg-focus .lg-screen { max-width: none !important; margin: 0 !important; border-radius: 0 !important; border-left: none !important; border-right: none !important; } .lg-focus > *:not(.lg-content-overlay):not(.lg-open-tabs):not(.lg-classification-band) { min-height: calc(100vh - 116px - var(--lg-chrome-top, 0px)); overflow: visible !important; } .lg-focus > .lg-open-tabs ~ *:not(.lg-content-overlay):not(.lg-classification-band) { min-height: calc(100vh - 152px - var(--lg-chrome-top, 0px)); }`}</style>
    {/* `lg-shell` is the hook the narrow-viewport reflow rules in index.html use
        to stack the menu above the content (WCAG 1.4.10). It carries no styling
        of its own at desktop widths. */}
    <div className={`lg-shell${navOpen ? ' lg-nav-open' : ''}${staffMobile ? ' lg-staffm' : ''} lg-app__div-i6`}>
      {/* Landmarks. The app had none — no <nav>, no <main>, no <header> in 121
          files — so a screen-reader user had no way to jump past a 200-item menu
          to the screen they had just opened; the only way through was to arrow
          over every menu row, every time. The sidebar is the <nav>, the content
          area below is the <main>, and this skip link (the first thing in the
          tab order, invisible until focused) jumps straight between them. */}
      <a href="#lg-main" className="lg-skip">Skip to main content</a>
      {/* THE MENU BUTTON, below 960px only (9 November). The menu is a drawer
          there rather than a block stacked above the screen. A <nav> of its
          own, so a page overlay that makes the rest of the page inert leaves
          it alone (useCoveredInert spares navigation): it is the way back to
          the menu. Hidden by CSS at 960px and wider. */}
      {staffMobile && <StaffMobileBar councilName={councilIdentity().name || 'iConciergeCRM'} atHome={nav === 'home'} onHome={() => onNav('home')} onFullApp={() => { setStaffMobile(false); setStaffMobileOn(false); }} onSignOut={onSignOut} who={me?.displayName || null} />}
      <nav className="lg-mobilebar" aria-label="Menu button">
        <button ref={menuToggleRef} type="button" className="lg-menu-toggle" aria-expanded={navOpen} aria-controls="lg-sidebar"
          onClick={() => setNavOpen((o) => !o)}>
          <span aria-hidden="true">{navOpen ? '✕' : '☰'}</span> {navOpen ? 'Close menu' : 'Menu'}
        </button>
        <span className="lg-mobilebar-name" translate="no" title={councilIdentity().name || 'iConciergeCRM'}>{councilIdentity().name || 'iConciergeCRM'}</span>
      </nav>
      {navOpen && <div className="lg-nav-backdrop" aria-hidden="true" onClick={closeNav} />}
      <Sidebar nav={nav} activeKey={activeKey} me={me} can={can} onSignOut={onSignOut} onChangePw={(trigger) => { pwTrigger.current = trigger; setChangingPw(true); }} onNav={onNav} onAction={onAction} openRoute={openRoute} onOpenCustomer={onOpenCustomer} onOpenProperty={onOpenProperty} onOpenRequest={(id) => setSrView(id)} ratesTab={ratesTab} onRatesTab={onRatesTab} onWaterTab={onWaterTab} onJobTab={onJobTab} onPlantTab={onPlantTab} onStoresTab={onStoresTab} onContractTab={onContractTab} onRegisterTab={onRegisterTab} onFinanceTab={onFinanceTab} onArTab={onArTab} onApTab={onApTab} onAssetTab={onAssetTab} onPeopleTab={onPeopleTab} onSrTab={onSrTab} onCrTab={onCrTab} onPlanTab={onPlanTab} onContribTab={onContribTab} onPermitTab={onPermitTab} onParkingTab={onParkingTab} onInfTab={onInfTab} onAnimalTab={onAnimalTab} onOrderTab={onOrderTab} onHealthTab={onHealthTab} onPoolFireTab={onPoolFireTab} onWasteTab={onWasteTab} onVenueTab={onVenueTab} onKbTab={onKbTab} onCommTab={onCommTab} onGovTab={onGovTab} onPmapTab={onPmapTab} onNotifTab={onNotifTab} onApptTab={onApptTab} onCsvcTab={onCsvcTab} onFeesTab={onFeesTab} onRangeTab={onRangeTab} onProcTab={onProcTab} onOpenCustom={onOpenCustom} onPlanFields={() => openFields('da_application', 'plan:fields')} onAssetFields={() => openFields('asset', 'assets:fields')} onPermitFields={() => openFields('permit', 'permits:fields')} />
      {fields && <FieldDesigner entity={fields} onClose={closeFields} onDone={closeFields} />}
      {changingPw && <ChangePasswordDialog returnFocusTo={pwTrigger} onClose={() => setChangingPw(false)} />}
      {srView && <ServiceRequestViewModal id={srView} canEdit={can('requests.edit')} onClose={() => setSrView(null)} />}
      {/* The bottom gutter is not decoration. Two controls are position:fixed in
          the bottom-right corner — the "Design this screen" button and the
          offline chip — and a register's pager lands in exactly that corner. On
          Customers the FAB covered "Page 1 of 1 - 14 records" and the whole of
          Next; on Property Attributes, which has two pages, the offline chip hid
          Next completely, so an officer scrolled to the bottom of a 49-row
          register and could not reach page two. Reserving the height those two
          occupy lets the page scroll far enough that the pager clears them. */}
      <main id="lg-main" tabIndex={-1} className={`${(full ? 'lg-focus' : undefined) || ''} lg-app__main-i7`}
            >
        {/* Build 34 (CRM compliance pack item 25): the council's security classification, on every screen. */}
        <ClassificationBand nav={nav} />
        <EnvironmentArrivalAlert userId={me?.id} />
        <OpenTabs tabs={openTabs} activeKey={activeKey} onOpen={openTabKey} onClose={closeTab} onCloseAll={() => setOpenTabs(keepTabs([]))} onCloseOthers={(keep) => setOpenTabs((prev) => keepTabs(prev.filter((t) => t.key === keep)))} />
        {nav === 'home' && staffMobile && <StaffMobileHome name={me?.displayName || null} onOpen={(t) => (t.tab ? openRoute({ nav: t.nav as Nav, tab: t.tab }) : onNav(t.nav as Nav))} />}
        {nav === 'home' && !staffMobile && <HomeDashboards can={can} canEdit={can} onOpen={onOpenModule} userName={me?.displayName || null} onCreateCustomer={() => onAction('customers', 'create')} onCustomerAction={onCustomerAction} userId={me?.id} />}
        {nav === 'property' && <PropertyScreen key={viewKey} action={forProperty} can={can} />}
        {nav === 'customers' && <CustomerScreen key={viewKey} action={forCustomers} onReturn={(n) => onNav(n as Nav)} can={can} canDesign={can('admin.config')} onOpenApplication={onOpenApplication} onOpenPermit={onOpenPermit} onOpenProperty={onOpenProperty} onBookWaste={onBookWaste} onBookVenue={onBookVenue} onLogHardship={onLogHardship} onBookAppointment={onBookAppointment} />}
        {/* Rates is eight permissions, not one — see RatesWorkspace. `can` is
            passed through so each function can hide the actions its holder
            cannot perform, instead of offering thirty buttons that 403. */}
        {nav === 'rates' && <RatesWorkspace key={viewKey} tab={ratesTab} action={forRates} can={can} />}
        {/* Water Billing separates the officer who bills from the officer who
            receipts and from the one who escalates a debt, because somebody who
            can do all three can write off what they have taken. The server
            enforces water.bill, water.receipt and water.recovery; these hide the
            buttons rather than offering ones that 403. */}
        {nav === 'water' && <WaterWorkspace key={viewKey} tab={waterTab} canEdit={can('water.edit')} canBill={can('water.bill')} canReceipt={can('water.receipt')} canRecover={can('water.recovery')} onNavTab={(k) => { setWaterTab(k); setActiveKey(`water:${k}`); }} />}
        {/* Job costing separates the officer who codes work from the officer who
            sets up the codes, the agency schedules and the thresholds, and from
            the one who bills somebody for the work. The controller enforces
            jobs.config, jobs.schedule and jobs.claim; these hide the buttons. */}
        {nav === 'jobs' && <JobCostingWorkspace key={viewKey} tab={jobTab} canEdit={can('jobs.edit')} canConfig={can('jobs.config')} canSchedule={can('jobs.schedule')} canClaim={can('jobs.claim')} onNavTab={(k) => { setJobTab(k); setActiveKey(`jobs:${k}`); }} />}
        {/* Plant separates reading a meter and booking a service from setting
            the charge-out rates and the tax-credit rates, and from posting a
            journal. The controller enforces plant.rates and plant.recover. */}
        {nav === 'plant' && <PlantWorkspace key={viewKey} tab={plantTab} canEdit={can('plant.edit')} canRates={can('plant.rates')} canRecover={can('plant.recover')} onNavTab={(k) => { setPlantTab(k); setActiveKey(`plant:${k}`); }} />}
        {/* Stores separates four acts beyond the read/edit ladder, which is what
            F250 asks for: handing stock over the counter, receipting a delivery
            onto the balance sheet, ADJUSTING the figures without anything
            moving, and setting up the accounts every issue posts through. The
            controller enforces all four. */}
        {nav === 'stores' && <StoresWorkspace key={viewKey} tab={storesTab} canEdit={can('stores.edit')} canIssue={can('stores.issue')} canReceipt={can('stores.receipt')} canAdjust={can('stores.adjust')} canConfig={can('stores.config')} onNavTab={(k) => { setStoresTab(k); setActiveKey(`stores:${k}`); }} />}
        {/* Contract management separates three acts beyond the read/edit ladder:
            varying a contract or releasing a retention changes what the council
            is committed to or holding, the performance permission gates a READ
            because the comment comes back on it, and config decides what every
            contract is held to. The controller enforces all three, and the
            service STRIPS a performance comment from any response that does not
            hold the permission rather than relying on this screen. */}
        {nav === 'contracts' && <ContractsWorkspace key={viewKey} tab={contractTab} canEdit={can('contracts.edit')} canVary={can('contracts.vary')} canPerformance={can('contracts.performance')} canConfig={can('contracts.config')} onNavTab={(k) => { setContractTab(k); setActiveKey(`contracts:${k}`); }} />}
        {nav === 'registers' && <RegistersWorkspace key={viewKey} tab={registerTab} canEdit={can('registers.edit')} canLegal={can('registers.legal')} canSensitive={can('registers.sensitive')} canInvoice={can('registers.invoice')} canConfig={can('registers.config')} onNavTab={(k) => { setRegisterTab(k); setActiveKey(`registers:${k}`); }} />}
        {nav === 'finance' && <FinanceWorkspace key={viewKey} tab={financeTab} canEdit={can('finance.edit')} canCoa={can('finance.coa')} canAdmin={can('finance.admin')} canBudgetApprove={can('budget.approve')} />}
        {nav === 'ar' && <ArWorkspace key={viewKey} tab={arTab} canEdit={can('receivables.edit')} canRun={can('finance.dunning')} canDecide={can('finance.arrangement')} canConfig={can('finance.config')} />}
        {nav === 'ap' && <ApWorkspace key={viewKey} tab={apTab} canEdit={can('finance.edit')} />}
        {nav === 'assets' && <AssetsWorkspace key={viewKey} tab={assetTab} canEdit={can('assets.edit')} />}
        {/* Approving pay, submitting a salary round and recording an STP
            lodgement are segregated duties with their own server-side
            permissions; people.edit is NOT enough for any of them. LGERP does
            not lodge with the ATO itself: see apps/api/src/stp/stp.service.ts. */}
        {nav === 'people' && <OrganisationWorkspace key={viewKey} tab={peopleTab} canEdit={can('people.edit')}
          canPayrollApprove={can('payroll.approve')} canSalarySubmit={can('salary.submit')} canStpLodge={can('stp.lodge')}
          canConfigureApprovals={can('approvals.configure')} />}
        {nav === 'rateconfig' && <RateSetup key={viewKey} />}
        {nav === 'streets' && <RegisterScreen key={viewKey} kind="street" action={forStreets} can={can} />}
        {nav === 'suburbs' && <RegisterScreen key={viewKey} kind="suburb" action={forSuburbs} can={can} />}
        {nav === 'attributes' && <LookupRegister key={viewKey} setCode="PROPERTY_ATTRIBUTE" title="Property Attributes" singular="Attribute" configurable />}
        {nav === 'numbering' && <NumberingRegister key={viewKey} />}
        {nav === 'gis' && <GisSettings key={viewKey} />}
        {nav === 'doctemplates' && <TemplatesScreen key={viewKey} />}
        {/* Build 60 (Changes v20): Council Details is part of Council Identity; an old link to it opens there. */}
        {(nav === 'council' || nav === 'councilidentity') && <CouncilIdentityScreen key={viewKey} canEdit={can('admin.config')} canDefaults={can('admin.config') && can('property.edit')} />}
        {nav === 'publicholidays' && <PublicHolidays key={viewKey} canEdit={can('admin.config')} />}
        {nav === 'addresstypes' && <AddressTypes key={viewKey} canEdit={can('admin.config')} />}
        {nav === 'configtransfer' && can('admin.config') && <ConfigPromotion key={viewKey} />}
        {nav === 'titletypes' && <TitleTypesScreen key={viewKey} canEdit={can('admin.config')} />}
        {nav === 'landparcels' && <LandParcels key={viewKey} canEdit={can('property.edit')} onOpenProperty={onOpenProperty} />}
        {nav === 'securitysettings' && can('admin.config') && <SecuritySettingsScreen key={viewKey} />}
        {nav === 'exportrequests' && <ExportRequestsScreen key={viewKey} />}
        {nav === 'languages' && <LanguagesAdmin key={viewKey} canEdit={can('admin.config')} />}
        {nav === 'reminders' && <Reminders key={viewKey} canEdit={can('admin.config')} />}
        {nav === 'recordsclass' && <RecordsClassification key={viewKey} canEdit={can('admin.config')} onOpenDisposal={() => onNav('disposal')} onOpenMapping={() => onNav('recordsmapping')} />}
        {nav === 'recordsmapping' && <RecordsMapping key={viewKey} canEdit={can('admin.config')} focus={mappingFocus} onOpenDisposal={() => onNav('disposal')} />}
        {/* Sentencing and disposal. `onOpenSetup` sends a records manager to the
            migration wizard, because an authority's class list is loaded through
            the same CSV loader as every other council dataset — there is no
            second import mechanism for it and there should not be. */}
        {nav === 'disposal' && <DisposalAuthorities key={viewKey} canEdit={can('admin.config')}
          /* RECORDING A REVIEW DECISION IS NOT CONFIGURING ANYTHING. It is the
             records officer's own judgement about one record, on the one tab of
             this screen that is a work list rather than a register of settings —
             so it carries the module's write permission, not admin.config. */
          canRecordDates={can('disposal.edit')} onOpenSetup={() => onNav('setup')} />}
        {nav === 'disposalruns' && !can('disposal.view')
          && <NoAccess module="Information Management" screen="Disposal & Holds" permission="disposal.view" />}
        {nav === 'disposalruns' && can('disposal.view') && <DisposalRuns key={viewKey}
          canPropose={can('disposal.propose')} canAuthorise={can('disposal.authorise')}
          canExecute={can('disposal.execute')} canHold={can('disposal.hold')}
          /* WRITING THE OUTCOME RULES is `admin.config`, not `disposal.propose`.
             Answering a question a rule asked is the records officer's own work;
             changing what a whole register is sentenced as by outcome is the same
             weight of decision as the classification map, and it changes the class
             every future application gets with no error if it is wrong. See
             apps/api/src/disposal/outcome.controller.ts. */
          canConfigure={can('admin.config')}
          /* Recording the event a retention runs from, and the decision on a
             class where no date falls due on its own. See
             apps/api/src/disposal/disposal.controller.ts. */
          canRecordDates={can('disposal.edit')} />}
        {nav === 'propertyclaims' && <PropertyClaims key={viewKey} canEdit={can('customers.edit')} onOpenCustomer={onOpenCustomer} />}
        {nav === 'residentlinks' && <ResidentPropertyLinks key={viewKey} canEdit={can('customers.edit')} onOpenCustomer={onOpenCustomer} />}
        {/* Gated the same way the nav entry is: an erasure is irreversible, and a
            deep link into it for somebody with no privacy permission should show
            nothing rather than a screen of buttons that all 403. */}
        {nav === 'privacy' && !can('privacy.view')
          && <NoAccess module="Privacy & Erasure" screen="Erasure Requests" permission="privacy.view" />}
        {nav === 'privacy' && can('privacy.view') && <PrivacyWorkspace key={viewKey}
          canAssess={can('privacy.assess')} canExecute={can('privacy.execute')} canHold={can('privacy.hold')} canBreach={can('privacy.breach')} canEditViews={can('privacy.edit')} canConfig={can('admin.config')} />}
        {nav === 'users' && <UserAdmin key={viewKey} />}
        {/* Any signed-in staff member, no permission required — it is their own
            account. See the note on UserAdmin's `selfOnly`. */}
        {nav === 'mysecurity' && <UserAdmin key={viewKey} selfOnly />}
        {/* Gated the same way the nav entry is. The screen is reachable from a
            saved deep link, and the API refuses without admin.health anyway —
            this stops it rendering an empty page and a 403 for someone who
            simply should not be offered it. */}
        {nav === 'systemhealth' && !can('admin.health')
          && <NoAccess module="Administration" screen="System Health" permission="admin.health" />}
        {nav === 'systemhealth' && can('admin.health') && <SystemHealth key={viewKey} />}
        {nav === 'backups' && can('admin.health') && <Backups key={viewKey} />}
        {nav === 'restore' && can('admin.config') && <BackupRestore key={viewKey} />}
        {nav === 'refreshtest' && can('admin.config') && <RefreshTestFromLive key={viewKey} />}
        {nav === 'setup' && <MigrationWizard key={viewKey} canRun={can('migration.run')} can={can} resolveFix={resolveFix} />}
        {/* Gated the same way the nav entry is, and on the SAME pair the API
            requires. An export writes a decrypted copy of every document the
            council holds, so migration.run alone is not enough — see the note on
            RecordsExportController. Rendering it for somebody who holds only one
            of the two would be a screen whose every button 403s. */}
        {nav === 'recordsexport' && !(can('migration.run') && can('admin.config'))
          && <NoAccess module="Information Management" screen="Export for EDRMS" permission="migration.run and admin.config" />}
        {nav === 'recordsexport' && can('migration.run') && can('admin.config') && <RecordsExport key={viewKey} />}
        {/* Gated the same way the nav entry is, and split the same way the API
            splits it (EdrmsController): READING is `disposal.view` OR
            `admin.config`, because "where is that document" is the records
            officer's own work list and they deliberately do not hold the keys to
            the machine. CHANGING anything — switching it on, writing a pass,
            reading the return folder, requeueing — needs admin.config AND
            migration.run, the pair Export for EDRMS requires, because it decides
            where the council's records live. */}
        {nav === 'edrmsdrop' && !(can('disposal.view') || can('admin.config'))
          && <NoAccess module="Information Management" screen="EDRMS Drop Folder" permission="disposal.view or admin.config" />}
        {nav === 'edrmsdrop' && (can('disposal.view') || can('admin.config'))
          && <EdrmsDropFolder key={viewKey} canConfigure={can('admin.config') && can('migration.run')} />}
        {/* Encryption at rest and attachment storage. `admin.users` throughout,
            matching every route it calls: the key that seals the council's five
            stored credentials is the key that seals every photograph a resident
            ever sent in, so it is the same blast radius as resetting somebody's
            password and their second factor. There is no read-only half of this
            screen to give anybody else, because the status IS the sensitive part
            (which credentials this server can no longer read). */}
        {nav === 'encryption' && !can('admin.users')
          && <NoAccess module="Administration" screen="Encryption & Storage" permission="admin.users" />}
        {nav === 'encryption' && can('admin.users') && <EncryptionAtRest key={viewKey} />}
        {/* THE APPROVALS INBOX ON ITS OWN, for somebody who decides requests
            without working in People and Payroll: a finance manager approving
            journals, say. approvals.view follows people.view until a role sets
            it apart, so for everybody else this is the same inbox as People,
            Approvals. Which requests they can decide is still the org chart's
            answer. */}
        {nav === 'approvals' && !can('approvals.view')
          && <NoAccess module="People & Payroll" screen="Approvals inbox" permission="approvals.view" />}
        {nav === 'approvals' && can('approvals.view') && <div key={viewKey} className="lg-app">
          <ScreenTitleBar {...moduleHeader('People & Payroll', 'Approvals inbox')} />
          <div className="lg-p-5"><ApprovalsWorkspace canEdit={can('approvals.edit')} canConfigure={can('approvals.configure')} /></div>
        </div>}
        {nav === 'integrations' && (can('admin.config')
          ? <IntegrationsHub key={viewKey} can={can} initial={integrationKey} onOpen={(n, t) => openRoute({ nav: n as Nav, tab: t })} />
          : <NoAccess module="Administration" screen="Integrations" permission="admin.config" />)}
        {nav === 'integration' && !can('admin.users')
          && <NoAccess module="Administration" screen="Integration" permission="admin.users" />}
        {nav === 'integration' && can('admin.users') && <IntegrationAdmin key={viewKey} />}
        {nav === 'audittrail' && !can('audit.view')
          && <NoAccess module="Administration" screen="Audit Trail" permission="audit.view" />}
        {nav === 'audittrail' && can('audit.view') && <AuditTrail key={viewKey} canSeal={can('audit.admin')} />}
        {nav === 'legacyarchive' && <LegacyArchive key={viewKey} />}
        {nav === 'ratenotice' && <RateNoticeTemplate key={viewKey} canEdit={can('rates.config')} />}
        {(nav === 'field' || nav === 'fieldcaptures') && !can('field.view')
          && <NoAccess module="Field Inspections" screen={nav === 'field' ? 'Field Inspections' : 'Field Captures'} permission="field.view" />}
        {nav === 'field' && can('field.view') && <FieldInspections key={viewKey} />}
        {nav === 'fieldcaptures' && can('field.view') && <FieldCapturesPanel key={viewKey} />}
        {nav === 'menulayout' && <MenuLayoutScreen key={viewKey} canEdit={can('admin.config')} />}
        {nav === 'certificates' && <CertificatesWorkspace key={viewKey} tab={certTab} onOpenProperty={onOpenProperty} canEdit={can('property.edit')} canConfig={can('admin.config')} />}
        {nav === 'addressing' && <AddressRequests key={viewKey} canEdit={can('property.edit')} canConfig={can('admin.config')} onOpenProperty={onOpenProperty} />}
        {/* The council's Apple and Google push credentials. Reading is
            `notifications.view` and writing `notifications.edit`, which is what
            PushAdminController's module gate derives, so the screen is offered
            to anybody who may look at how residents are contacted, and the boxes
            are disabled for anybody who may not change it. */}
        {nav === 'pushcredentials' && !can('notifications.view')
          && <NoAccess module="Notifications" screen="Push Credentials" permission="notifications.view" />}
        {nav === 'pushcredentials' && can('notifications.view')
          && <PushCredentials key={viewKey} canEdit={can('notifications.edit')} />}
        {nav === 'servicerequests' && <ServiceRequestsWorkspace key={viewKey} tab={srTab} can={can} canEdit={can('requests.edit')} canSla={can('requests.sla')} canAdmin={can('requests.admin')} onOpenCustomer={onOpenCustomer} onCreateCustomer={() => onAction('customers', 'create')} onSearchCustomers={() => onNav('customers')} />}
        {nav === 'councillorrequests' && <ServiceRequestsWorkspace key={viewKey} tab={crTab} kind="councillor" canEdit={can('requests.edit')} canSla={can('requests.sla')} canAdmin={can('requests.admin')} onOpenCustomer={onOpenCustomer} onCreateCustomer={() => onAction('customers', 'create')} onSearchCustomers={() => onNav('customers')} />}
        {nav === 'proposals' && <ProposalsScreen key={viewKey} canEdit={can('property.edit')} />}
        {nav === 'propertytools' && <PropertyToolsScreen key={viewKey} canEdit={can('property.edit')} />}
        {nav === 'fees' && <FeesWorkspace key={viewKey} tab={feesTab} canEdit={can('finance.edit')} />}
        {nav === 'payments' && <PaymentsWorkspace key={viewKey} canEdit={can('finance.edit')} />}
        {/* The gateways moved out of a drawer on Payment Transactions and into
            Administration, where the rest of the council's configuration is.
            Gated on admin.config, which is what the save route has always
            needed: it used to sit behind a button that finance.edit could open
            and only admin.config could use. */}
        {/* TechnologyOne, under Administration, Integrations (9 November). The
            same panel Developer Contributions used to carry, with the same gate. */}
        {nav === 'technologyone' && (can('planning.view')
          ? <ContributionsWorkspace key={viewKey} tab="technologyone" canEdit={can('planning.edit')} canWik={can('planning.wik')} canConfig={can('planning.config')} />
          : <NoAccess module="Administration" screen="TechnologyOne" permission="planning.view" />)}
        {nav === 'paygateways' && (can('admin.config')
          ? <PaymentGatewaysScreen key={viewKey} />
          : <NoAccess module="Administration" screen="Payment Gateways" permission="admin.config" />)}
        {nav === 'costalloc' && <CostAllocationWorkspace key={viewKey} canEdit={can('finance.edit')} />}
        {nav === 'procurement' && <ProcurementWorkspace key={viewKey} tab={procTab} canEdit={can('procurement.edit')} canApprove={can('procurement.approve')} />}
        {nav === 'planning' && <PlanningWorkspace key={viewKey} tab={planTab} action={forPlanning} canEdit={can('planning.edit')} canConfig={can('admin.config')} canDetermine={can('planning.determine')} onOpenProperty={onOpenProperty} onOpenCustomer={onOpenCustomer} />}
        {nav === 'contributions' && <ContributionsWorkspace key={viewKey} tab={contribTab} canEdit={can('planning.edit')} canWik={can('planning.wik')} canConfig={can('planning.config')} />}
        {nav === 'permits' && <PermitsWorkspace key={viewKey} tab={permitTab} action={forPermits} canEdit={can('permits.edit')} canConfig={can('admin.config')} onOpenCustomer={onOpenCustomer} onOpenProperty={onOpenProperty} />}
        {/* Its own module and its own nav key. A parking officer holding only
            `parking.enforce` is sent to the check whatever tab they arrived
            on, because every other screen here would refuse them and leave
            them looking at an empty one. */}
        {nav === 'parking' && <ParkingWorkspace key={viewKey} tab={can('parking.view') ? parkingTab : 'parking-check'} canEdit={can('parking.edit')} canConfig={can('admin.config')} canEnforce={can('parking.enforce')} canView={can('parking.view')} onOpenCustomer={onOpenCustomer} onOpenProperty={onOpenProperty} />}
        {/* Three permissions, and the screen agrees with the server about them:
            `canEdit` is `infringements.edit` (writing and serving a notice),
            `canDecide` is `infringements.decide` (withdrawing one, deciding a
            review, accepting a nomination, referring one). A kerbside officer
            is not shown a button that is going to refuse them. */}
        {nav === 'infringements' && <InfringementsWorkspace key={viewKey} tab={infTab} canEdit={can('infringements.edit')} canDecide={can('infringements.decide')} canConfig={can('admin.config')} />}
        {/* The ladder plus three, and the screen agrees with the server about
            each: `canDeclare` is `animals.declare` (a statutory decision with an
            appeal attached), `canImpound` is `animals.impound` (seizing an
            animal and deciding its outcome, which includes destroying it), and
            `canConfig` is `animals.config` (the holding periods the Act puts a
            floor under). A counter officer is not shown a button that is going
            to refuse them. */}
        {nav === 'animals' && <AnimalsWorkspace key={viewKey} tab={animalTab} canEdit={can('animals.edit')} canDeclare={can('animals.declare')} canImpound={can('animals.impound')} canConfig={can('animals.config')} />}
        {/* ORDERS AND NOTICES. `canGive` is the statutory decision (giving the
            order, deciding on representations, extending, revoking, the appeal),
            `canWork` is recording work the council carried out and billing for
            it, and `canConfig` is the catalogue and its confirmation. An
            inspector holds edit and none of the three. */}
        {nav === 'orders' && <OrdersWorkspace key={viewKey} tab={orderTab} canEdit={can('orders.edit')} canGive={can('orders.give')} canWork={can('orders.work')} canConfig={can('orders.config')} />}
        {nav === 'health' && <HealthWorkspace key={viewKey} tab={healthTab} canEdit={can('health.edit')} canReview={can('health.review')} canConfig={can('health.config')} />}
        {nav === 'poolfire' && <PoolFireWorkspace key={viewKey} tab={poolfireTab} canEdit={can('poolfire.edit')} canCertify={can('poolfire.certify')} canExempt={can('poolfire.exempt')} canConfig={can('poolfire.config')} />}
        {nav === 'waste' && <WasteWorkspace key={viewKey} tab={wasteTab} action={forWaste} canEdit={can('waste.edit')} canAdmin={can('waste.edit')} canConfig={can('admin.config')} onNavTab={onWasteTab} />}
        {nav === 'venue' && <VenueWorkspace key={viewKey} tab={venueTab} action={forVenue} canEdit={can('venue.edit')} canConfig={can('admin.config')} canVenueConfig={can('venue.config')} />}
        {nav === 'range' && <RangeWorkspace key={viewKey} tab={rangeTab} canEdit={can('venue.edit')} />}
        {nav === 'kb' && <KbWorkspace key={viewKey} tab={kbTab} canEdit={can('kb.edit')} onNavTab={onKbTab} />}
        {nav === 'itsm' && <ItsmWorkspace key={viewKey} tab={itsmTab} can={can} />}
        {nav === 'community' && <CommunityWorkspace key={viewKey} tab={commTab} canEdit={can('community.edit')} can={can} />}
        {/* Council Meetings asks the API what this officer may do (my-access)
            rather than being handed one boolean: the module has nine
            permissions, and the two sharpest of them — reading a confidential
            paper, and signing a late-item exception — are exactly the ones a
            second copy of the rules over here would get wrong. */}
        {nav === 'governance' && <GovernanceWorkspace key={viewKey} tab={govTab} canConfig={can('admin.config')} />}
        {/* Process mapping. Six permissions, and the screens are handed each
            one rather than deciding for themselves: drawing a map, deciding it
            is now what the council does, reviewing it and running it are four
            different acts and the module keeps them apart. */}
        {nav === 'processmap' && <ProcessWorkspace key={viewKey} tab={pmapTab} canEdit={can('process.edit')} canPublish={can('process.publish')} canReview={can('process.review')} canRun={can('process.run')} canAdmin={can('process.admin')} />}
        {/* Sending is its own permission: composing a notice and broadcasting it
            to every resident in the council are different acts, and there is no
            un-send. */}
        {nav === 'notifications' && <NotificationsWorkspace key={viewKey} tab={notifTab} canEdit={can('notifications.edit')} canSend={can('notifications.send')} canAdmin={can('notifications.admin')} />}
        {nav === 'councilsvc' && <CouncilServicesWorkspace key={viewKey} tab={csvcTab} canEdit={can('councilsvc.edit')} canConfig={can('councilsvc.config')} canBill={can('councilsvc.bill')} canRegister={can('councilsvc.register')} onNavTab={(k) => { setCsvcTab(k); setActiveKey(`councilsvc:${k}`); }} />}
        {nav === 'appointments' && <AppointmentsWorkspace key={viewKey} tab={apptTab} action={forAppointments} canEdit={can('appointments.edit')} />}
        {nav === 'screens' && <ScreenBuilder key={viewKey} canEdit={can('lowcode.edit')} />}
        {/* Reading what people have SENT IN through a form sits behind the same
            permission as designing one: the entries carry residents' own words
            and contact details, which is not something every staff login should
            be able to browse. */}
        {nav === 'forms' && <FormsRuntime key={viewKey} canViewSubmissions={can('lowcode.view')} canManage={can('lowcode.edit')} />}
        {nav === 'querybuilder' && <QueryBuilder key={viewKey} canEdit={can('lowcode.edit')} />}
        {nav === 'reports' && <Reports key={viewKey} />}
        {nav === 'navdesigner' && <NavigationDesigner key={viewKey} canEdit={can('lowcode.edit')} />}
        {nav === 'customtarget' && customTarget && <CustomTarget key={viewKey} targetType={customTarget.targetType} targetKey={(customTarget.targetKey || customTarget.url) as string} label={customTarget.label} />}
        {nav === 'residentapp' && <ResidentAppSettings key={viewKey} onOpenModules={() => onNav('modules')} />}
        {nav === 'modules' && <ModulesSettings key={viewKey} />}
        {nav === 'myworkspace' && <SelfServiceWorkspace key={viewKey} />}
        {/* Build 54 (Changes v17): waste collections in the field, from the staff mobile view. */}
        {nav === 'mobilewaste' && !can('waste.view') && <NoAccess module="Waste Bookings" screen="Waste collections" permission="waste.view" />}
        {nav === 'mobilewaste' && can('waste.view') && <MobileWasteRun key={viewKey} canEdit={can('waste.edit')} />}
      </main>


      {/* In-context screen designer — available on every metadata-backed screen for
          authorised users. Shapes the real screen; changes save for everyone. */}
      {can('admin.config') && DESIGNABLE[nav] && (
        <button className="lg-noprint lg-flex lg-items-center lg-gap-2 lg-text-white lg-fs-base lg-fw-700 lg-pointer lg-app__button-i8" title={`Design the ${DESIGNABLE[nav]!.label} screen`} onClick={() => setDesigning(true)}
          >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" /></svg>
          Design this screen
        </button>
      )}
      {designing && DESIGNABLE[nav] && (
        <FieldCanvas entity={DESIGNABLE[nav]!.entity} entityLabel={DESIGNABLE[nav]!.label}
          onClose={() => setDesigning(false)} onChanged={() => setViewKey((k) => k + 1)} />
      )}
      {/* Connectivity + sync status; lets the user keep working offline. */}
      <OfflineIndicator />
    </div>
    </ScreenNav.Provider>
    </FocusContext.Provider>
  );
}

function RegisterScreen({ kind, action, can }: { kind: 'street' | 'suburb'; action: MenuAction | null; can?: (p: string) => boolean }) {
  const [modal, setModal] = useState<{ mode: 'create' | 'edit'; id?: string } | null>(null);
  const [showFields, setShowFields] = useState(false);
  const [showIE, setShowIE] = useState(false);
  /* A refused street delete used to be written into the GREEN banner, so a
     street still sitting in the register read as deleted. Both messages are the
     shared hook's now: the confirmation on the one product-wide timer, the
     refusal on none — a refusal used to be cleared after 6 seconds, which times
     out the only account of what went wrong. */
  const { setFlash, flashRegion } = useFlash('lg-flash--page');
  const { ask, node: confirmNode } = useConfirm();
  const [reloadKey, setReloadKey] = useState(0);
  const view = kind === 'street' ? 'STREETS' : 'SUBURBS';
  const entityLabel = kind === 'street' ? 'Street' : 'Suburb';
  const createLabel = kind === 'street' ? 'Create Street' : 'Create Suburb';
  const Form = kind === 'street' ? StreetForm : SuburbForm;
  const saved = (m: string) => { setModal(null); setShowFields(false); setShowIE(false); setFlash(m); setReloadKey((k) => k + 1); };

  // Respond to a menu action (Configure fields / Import-Export).
  useEffect(() => {
    if (!action) return;
    if (action.kind === 'fields') setShowFields(true);
    else if (action.kind === 'create') setModal({ mode: 'create' });
    else if (action.kind === 'export') setShowIE(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [action?.nonce]);

  return (
    <div>
      {confirmNode}
      {flashRegion}
      <EntityGrid viewCode={view} createLabel={createLabel} reloadKey={reloadKey} permModule="property" can={can}
        onCreate={() => setModal({ mode: 'create' })}
        onAction={async (code, id) => {
          if (code === 'edit' || code === 'view') setModal({ mode: 'edit', id });
          else if (code === 'delete' && kind === 'street') {
            if (await ask({
              title: 'Delete this street?',
              consequence: 'The street is removed from the register, so it can no longer be chosen on a property, a service request or an address lookup. Properties already recorded against it keep the address they have, and the street cannot be brought back.',
              confirmLabel: 'Delete the street',
              danger: true,
            }) === null) return;
            try { await api.deleteStreet(id); saved('Street deleted.'); }
            catch (e: any) { setFlash(e.message || 'Could not delete street.', 'fail'); }
          }
        }} />
      {modal && <Form id={modal.id ?? null} initialFull={modal.mode === 'create'} onClose={() => setModal(null)} onSaved={saved} />}
      {showFields && <FieldDesigner entity={kind} onClose={() => setShowFields(false)} onDone={saved} />}
      {showIE && <ImportExportWizard viewCode={view} entity={kind} entityLabel={entityLabel} onClose={() => setShowIE(false)} onDone={saved} />}
    </div>
  );
}

type NavItem = { key: string; label: string; onClick?: () => void };

/**
 * The expand/collapse caret on a menu row.
 *
 * It used to be the text glyphs "▸" and "▾". Two problems with those, both of
 * which show up beside the line icons the rest of the row is drawn with:
 * they are whatever weight and size the user's emoji/symbol font decides (the
 * closed one is noticeably lighter and smaller than the open one in the fonts
 * Windows picks), and a font that has neither renders a tofu box in the middle
 * of the navigation. Drawn as an SVG on `currentColor` it is the same stroke
 * weight as NavIcon beside it, it rotates instead of swapping to a different
 * shape, and it cannot be missing.
 *
 * `aria-hidden` on purpose: the state is already announced by the
 * `aria-expanded` on the button this sits inside. Announcing it twice is worse
 * than not announcing it.
 */
function Chev({ open, size = 13 }: { open: boolean; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"
      className={`lg-shrink-0 lg-app__svg-i9 ${(open) ? 'lg-app__svg-i9--v1a' : 'lg-app__svg-i9--v1b'}`}>
      <path d="M9 5l7 7-7 7" />
    </svg>
  );
}

/* ---- The account menu, and why it exists ---------------------------------
 * "Change password", "My security" and "Sign out" used to be a PINNED FOOTER
 * across the bottom of the sidebar: a fixed ~60px strip that the scrolling menu
 * could never use, on every screen, for the whole working day, to hold three
 * controls an officer touches about once a month between them.
 *
 * They are not deleted — a control an officer needs must not become one they
 * have to hunt for — they are folded into the user block at the TOP, which is
 * where every product this one is measured against puts them and where a user
 * looks for them. Nothing is now pinned below the list, so the list runs to the
 * bottom edge of the window.
 *
 * The semantics are the ones a menu button owes: `aria-haspopup="menu"` and
 * `aria-expanded` on the trigger, `role="menu"` / `role="menuitem"` on the
 * popup, focus moved into the menu when it opens and BACK to the trigger when
 * it closes, arrow keys/Home/End between the items, and Escape to close. A
 * pointer user gets outside-click to dismiss. Without the focus return, a
 * keyboard user who pressed Escape would be left with focus on <body> and
 * would have to tab in from the top of the page again.
 */
function AccountMenu({ me, onChangePw, onMySecurity, onManuals, onSignOut }:
  { me: any; onChangePw: (trigger: HTMLElement | null) => void; onMySecurity: () => void; onManuals: () => void; onSignOut: () => void }) {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const items = () => Array.from(popRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') || []);
  // Dismiss on a click anywhere else. `mousedown` rather than `click` so the
  // menu is gone before the thing underneath it reacts.
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      const t = e.target as Node;
      if (btnRef.current?.contains(t) || popRef.current?.contains(t)) return;
      setOpen(false);
    };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);
  // Opening puts focus on the first item, which is what makes the menu usable
  // from the keyboard at all.
  useEffect(() => { if (open) items()[0]?.focus(); }, [open]);
  const close = (refocus = true) => { setOpen(false); if (refocus) btnRef.current?.focus(); };
  const run = (fn: () => void) => { setOpen(false); btnRef.current?.focus(); fn(); };
  const move = (from: HTMLElement, delta: number | 'first' | 'last') => {
    const all = items();
    const i = all.indexOf(from as HTMLButtonElement);
    const next = delta === 'first' ? 0 : delta === 'last' ? all.length - 1 : (i + delta + all.length) % all.length;
    all[next]?.focus();
  };
  const initials = me?.displayName
    ? me.displayName.split(/\s+/).filter(Boolean).slice(0, 2).map((w: string) => w[0]).join('').toUpperCase()
    : '';
  const menuItem = (label: string, onClick: () => void, strong = false) => (
    <button type="button" role="menuitem" tabIndex={-1} onClick={() => run(onClick)}
      
      className={`lg-nav-item lg-block lg-w-full lg-text-left lg-text-white lg-fs-md lg-pointer lg-app__button-i10 ${(strong) ? 'lg-app__button-i10--v1a' : 'lg-app__button-i10--v1b'}`}>{label}</button>
  );
  return (
    <div className="lg-app__div-i11"
      onKeyDown={(e) => {
        if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
        // Tab must leave the menu, not cycle inside it: the items are
        // tabIndex -1, so the browser lands on the menu search box below.
        if (e.key === 'Tab' && open) { setOpen(false); return; }
        if (!open) return;
        const t = e.target as HTMLElement;
        if (t.getAttribute('role') !== 'menuitem') return;
        if (e.key === 'ArrowDown') { e.preventDefault(); move(t, 1); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); move(t, -1); }
        else if (e.key === 'Home') { e.preventDefault(); move(t, 'first'); }
        else if (e.key === 'End') { e.preventDefault(); move(t, 'last'); }
      }}>
      {/* The accessible name is the VISIBLE text ("Hi Gloria Jean", and the role
          beneath it) rather than an aria-label of our own — WCAG 2.5.3 Label in
          Name, so a voice-control user can say what they can see. The chevron
          and the initials disc are aria-hidden; the disc is a decorative
          restatement of the name next to it. */}
      <button ref={btnRef} type="button" className="lg-nav-item lg-flex lg-items-center lg-gap-2 lg-w-full lg-text-left lg-pointer lg-text-white lg-app__button-i12" aria-haspopup="menu" aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        >
        {/* ---- WHY THIS DISC IS A DARKER WELL, NOT A LIGHTER CHIP ------------
            It was rgba(255,255,255,.18) over the menu's own white wash on the
            brand teal, which renders var(--lg-teal-600), and the initials on it are white
            at 11.5px/700. Measured on the composited render that is 4.15:1
            against the 4.5:1 that small text needs (WCAG 1.4.3, AA), on all 286
            signed-in screens.
            Lightening the fill moves it the WRONG way: white text on a lighter
            surface has less contrast, not more. Darkening is the only direction
            that works while the initials stay white, so the disc is now a black
            overlay on the same brand surface, which keeps it brand-derived (any
            council colour, no hex here) and measures 8.3:1. Its white hairline
            is what still reads it as a disc. */}
        <span aria-hidden="true" className="lg-shrink-0 lg-flex lg-items-center lg-justify-center lg-fs-sm lg-fw-700 lg-app__span-i13">
          {initials || <svg width="17" height="17" viewBox="0 0 24 24" fill="rgba(255,255,255,.92)"><path d="M12 12a5 5 0 1 0 0-10 5 5 0 0 0 0 10Zm0 2c-4.4 0-8 2.7-8 6v2h16v-2c0-3.3-3.6-6-8-6Z" /></svg>}
        </span>
        <span className="lg-flex-1 lg-app__span-i14">
          <span className="lg-block lg-fs-base lg-fw-700 lg-nowrap lg-app__span-i15" title={`Hi ${me?.displayName || 'there'}`}>Hi {me?.displayName || 'there'}</span>
          {me?.roleName && <span className="lg-block lg-fs-xs lg-nowrap lg-app__span-i16" title={me.roleName}>{me.roleName}</span>}
        </span>
        <Chev open={open} />
      </button>
      <StaffLanguageSync />
      {open && (
        <div ref={popRef} role="menu" aria-label="Your account"
          className="lg-p-1 lg-app__div-i17">
          {/* The dialog this opens outlives the menu, so it is handed THIS
              button to give focus back to. Handing it the menu item would hand
              it an element that is unmounted a moment later. */}
          {/* 22: the language this staff member sees, saved against them. */}
          <div className="lg-p-2"><LanguagePicker signedIn /></div>
          {menuItem('Change password', () => onChangePw(btnRef.current))}
          {menuItem('My security', onMySecurity)}
          {menuItem('User manuals and FAQs', onManuals)}
          {/* Build 56: compact or comfortable, kept per officer on this browser. */}
          {/* Build 61: comfortable, compact or high density; the one in use is not offered again. */}
          {DENSITIES.filter((d) => d.key !== readDensity(me?.id)).map((d) => <Fragment key={d.key}>{menuItem(d.label, () => saveDensity(me?.id, d.key))}</Fragment>)}
          {menuItem('Mobile view (for the field)', () => window.dispatchEvent(new CustomEvent('lgerp:staff-mobile', { detail: { on: true } })))}
          {menuItem('Sign out ↪', onSignOut, true)}
        </div>
      )}
    </div>
  );
}

/* =============================================================================
 * ONE SEARCH BOX, AND IT LOOKS FOR RECORDS.
 *
 * ---- What was wrong ---------------------------------------------------------
 * The only search anywhere in the shell searched MENU LABELS. To find a customer
 * — the single most common thing anybody at a council does with this product —
 * an officer expanded Customers, opened the customer register, waited for it to
 * load and then typed into a column filter: three clicks and a page load, from
 * every screen in the product, every time. Meanwhile the endpoints for a proper
 * search already existed and NOTHING in the staff app called them for this:
 *
 *   GET /api/customers/search/find      (api.searchCustomers)
 *   GET /api/property-tools/search      (api.searchPropertiesTool)
 *   GET /api/sr/requests?q=…&scope=all  (api.srList)
 *
 * ---- What this is -----------------------------------------------------------
 * The one box in the header now looks in all three AND still searches the menu,
 * because taking that away would be a straight loss: somebody who types "rates"
 * wants the Rates section, not a ratepayer. The two kinds of answer are drawn as
 * separate groups with their own headings, so nobody has to work out which is
 * which, and the menu below the box still filters exactly as it did.
 *
 * ---- The four things that make it usable rather than merely present ---------
 *   • DEBOUNCED. One request 250ms after the officer stops typing, not one per
 *     keystroke, and a stale answer arriving after the term has moved on is
 *     dropped by sequence number rather than overwriting what is on screen.
 *   • KEYBOARD-COMPLETE. `useSuggestionKeys` from a11y.ts — the same hook the
 *     customer typeahead uses, rather than a fourth hand-written key handler —
 *     gives Down/Up through the results, Enter to open and Escape to dismiss,
 *     with the combobox/listbox roles and `aria-activedescendant` that tell a
 *     screen reader how many matches there are and which one is current. The
 *     count is also spoken through a polite live region that is on the page
 *     BEFORE it has anything to say, because a live region added at the same
 *     moment as its first message is commonly not announced at all (the same
 *     reason DataGrid's selection bar is always drawn).
 *   • A FAILED SEARCH SAYS SO. If a lookup is refused or the server cannot be
 *     reached, the results area says which half failed. It never renders "No
 *     matches", which would be the same class of lie as a register reporting
 *     itself empty when the read was refused.
 *   • PERMISSION-SCOPED, TWICE. All three routes are behind the API's own module
 *     gates — customers.controller.ts is @PermModule('customers'),
 *     property-tools.controller.ts is @PermModule('property') and
 *     sr.controller.ts is @PermModule('requests'), and AuthGuard derives
 *     `<module>.view` for a GET — so the SERVER is what actually stops an
 *     officer seeing a record they could not open, and there is no
 *     unauthenticated route anywhere near this. The client asks only for the
 *     halves whose permission this officer holds, read from the same table row
 *     the module's menu section is gated on, so the box does not fire three
 *     requests that will 403 and does not report a failure that is really a
 *     refusal.
 * ========================================================================== */
type SearchHit = { key: string; group: string; title: string; sub?: string; go: () => void };

function GlobalSearch({ q, setQ, can, openRoute, onOpenCustomer, onOpenProperty, onOpenRequest }: {
  q: string; setQ: (v: string) => void; can: (p: string) => boolean;
  openRoute: (r: ModuleRoute) => void;
  onOpenCustomer: (id: string) => void; onOpenProperty: (id: string) => void; onOpenRequest: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [found, setFound] = useState<{ customers: any[]; properties: any[]; requests: any[] }>({ customers: [], properties: [], requests: [] });
  const [failed, setFailed] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const seq = useRef(0);
  const term = q.trim();
  const statusId = useId();

  /* The permission each half is offered on, READ FROM THE TABLE rather than
     written here, so it is by construction the same permission that decides
     whether the officer is offered that module in the menu at all. */
  const custPerm = moduleByKey('customers')?.perm[0] || 'customers.view';
  const propPerm = moduleByKey('property')?.perm[0] || 'property.view';
  const reqPerm = moduleByKey('servicerequests')?.perm[0] || 'requests.view';

  useEffect(() => {
    clearTimeout(timer.current);
    if (term.length < 2) { setFound({ customers: [], properties: [], requests: [] }); setFailed([]); setBusy(false); return; }
    setBusy(true);
    const mine = ++seq.current;
    /* `allowed ? ask : nothing`, and a rejection becomes `ok: false` rather than
       an empty list, which is what lets the results area tell "found nothing"
       apart from "could not look". */
    const ask = (allowed: boolean, run: () => Promise<any[]>) => (allowed
      ? run().then((r) => ({ ok: true, rows: r || [] })).catch(() => ({ ok: false, rows: [] as any[] }))
      : Promise.resolve({ ok: true, rows: [] as any[] }));
    timer.current = setTimeout(() => {
      Promise.all([
        ask(can(custPerm), () => api.searchCustomers(term)),
        ask(can(propPerm), () => api.searchPropertiesTool(term)),
        ask(can(reqPerm), () => api.srList({ q: term, scope: 'all' })),
      ]).then(([c, p, r]) => {
        if (mine !== seq.current) return;   // the term has moved on; this answer is stale
        setFound({ customers: c.rows.slice(0, 5), properties: p.rows.slice(0, 5), requests: r.rows.slice(0, 5) });
        setFailed([...(c.ok ? [] : ['customers']), ...(p.ok ? [] : ['properties']), ...(r.ok ? [] : ['service requests'])]);
        setBusy(false);
      });
    }, 250);
    return () => clearTimeout(timer.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [term]);

  // Menu matches come from the one table, so a module is offered here on exactly
  // the permission, under exactly the name, and subject to exactly the council
  // switch the menu section uses. A search result into a module this council has
  // switched off would be the one door left open after the menu closed them all.
  const menuHits: SearchHit[] = term.length >= 1
    ? centralModules(can, moduleIsOn)
      .filter((m) => m.menu.toLowerCase().includes(term.toLowerCase()) && m.route)
      .slice(0, 5)
      .map((m) => ({ key: `menu:${m.key}`, group: 'Menu', title: m.menu, go: () => openRoute(m.route!) }))
    : [];
  const hits: SearchHit[] = [
    ...menuHits,
    ...found.customers.map((c: any) => ({
      key: `cust:${c.id}`, group: 'Customers', title: c.name || c.customerNumber,
      sub: [c.customerNumber, c.address, c.mobile].filter(Boolean).join('  ·  '),
      go: () => onOpenCustomer(c.id),
    })),
    ...found.properties.map((pr: any) => ({
      key: `prop:${pr.id}`, group: 'Properties', title: pr.address || pr.propertyNumber,
      sub: pr.propertyNumber, go: () => onOpenProperty(pr.id),
    })),
    ...found.requests.map((r: any) => ({
      key: `req:${r.id}`, group: 'Service requests', title: `${r.referenceNumber || ''} ${r.type || ''}`.trim() || 'Service request',
      sub: [r.status, r.customer, r.property].filter(Boolean).join('  ·  '),
      go: () => onOpenRequest(r.id),
    })),
  ];

  /* The guard is not defensive noise: the highlight is an INDEX, and the list it
     indexes into shrinks while the officer keeps typing, so Enter can arrive with
     a highlight that is past the end of the results it was set against. */
  const pick = (h: SearchHit | undefined) => { if (!h) return; setOpen(false); setQ(''); h.go(); };
  const keys = useSuggestionKeys(hits, open, pick, () => setOpen(false));
  // A new term is a new list; carrying the old highlight into it would open
  // whatever happened to land in that position.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { keys.setActive(-1); }, [term]);
  const showPanel = open && term.length >= 1;

  /* What the live region says. "Searching…" while a lookup is in flight, the
     counts when it lands, and the failure when there is one — never "no
     matches" over a search that did not run. */
  const counts = [
    menuHits.length ? `${menuHits.length} menu` : '',
    found.customers.length ? `${found.customers.length} customer${found.customers.length === 1 ? '' : 's'}` : '',
    found.properties.length ? `${found.properties.length} propert${found.properties.length === 1 ? 'y' : 'ies'}` : '',
    found.requests.length ? `${found.requests.length} service request${found.requests.length === 1 ? '' : 's'}` : '',
  ].filter(Boolean).join(', ');
  const spoken = term.length < 1 ? ''
    : failed.length ? `Could not search ${failed.join(' or ')}.`
      : busy ? 'Searching…'
        : counts ? `${counts} match “${term}”.`
          : `Nothing matches “${term}”.`;

  const groupsInOrder = ['Menu', 'Customers', 'Properties', 'Service requests'];
  let optionIndex = -1;

  return (
    <div className="lg-mt-2 lg-app__div-i11">
      <input value={q} onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        {...keys.inputProps}
        onKeyDown={(e) => {
          // Escape has to close the panel even when there is nothing in it to
          // arrow through, which is the one case the shared hook returns early.
          if (e.key === 'Escape') { e.preventDefault(); setOpen(false); return; }
          keys.inputProps.onKeyDown(e);
        }}
        onFocus={() => setOpen(true)}
        // A blur that is a click on a result must let the click land first.
        onBlur={() => setTimeout(() => setOpen(false), 160)}
        aria-label="Search customers, properties, service requests and the menu"
        aria-describedby={statusId}
        /* "Search menu" stays at the front of the placeholder deliberately: it
           is what the box used to be, it is what five of the screenshot tools
           in db/ look for, and an officer who learnt the menu search has to be
           able to see that it is still here. */
        placeholder="Search menu or records…"
        className="lg-w-full lg-text-white lg-fs-md lg-app__input-i19" />
      {q && <button type="button" onClick={() => { setQ(''); setOpen(false); }} aria-label="Clear the search" className="lg-pointer lg-fs-base lg-app__button-i20">✕</button>}
      {/* Always in the document, never conditionally mounted — see the note on
          the live region above. */}
      <div id={statusId} role="status" aria-live="polite" className="lg-visually-hidden lg-nowrap lg-app__div-i21"
        >{spoken}</div>
      {showPanel && (
        <div className="lg-app__div-i22">
          {failed.length > 0 && (
            <div role="alert" className="lg-fs-sm lg-app__div-i23">
              Could not search {failed.join(' or ')}. The menu matches below are still complete; the record list is not.
            </div>
          )}
          {hits.length > 0 && (
            <div {...keys.listProps} aria-label={`Matches for ${term}`}>
              {groupsInOrder.map((g) => {
                const inGroup = hits.filter((h) => h.group === g);
                if (!inGroup.length) return null;
                return (
                  <div key={g} role="presentation">
                    <div aria-hidden="true" className="lg-fs-xs lg-fw-700 lg-uppercase lg-text-muted lg-app__div-i24">{g}</div>
                    {inGroup.map((h) => {
                      optionIndex += 1;
                      const i = optionIndex;
                      return (
                        <div key={h.key} {...keys.optionProps(i)}
                          className={`lg-pointer lg-app__div-i25 ${(i === keys.active) ? 'lg-app__div-i25--v1a' : 'lg-app__div-i25--v1b'}`}
                          onMouseDown={(e) => { e.preventDefault(); pick(h); }}>
                          {/* The group is repeated into each option's accessible
                              name: a listbox's own grouping is not reliably
                              announced, and "Smith" alone does not say whether
                              it is a customer or a menu entry. */}
                          <div className="lg-fs-md"><span className="lg-sr-only lg-app__span-i26">{g}: </span><b>{h.title}</b></div>
                          {h.sub && <div className="lg-fs-sm lg-text-muted lg-mt-0">{h.sub}</div>}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          )}
          {/* "Nothing matched" is only ever said about a search that RAN. */}
          {hits.length === 0 && failed.length === 0 && (
            <div className="lg-fs-md lg-text-muted lg-app__div-i27">
              {busy ? 'Searching…' : term.length < 2 ? 'Keep typing to search customers, properties and service requests.' : `Nothing matches “${term}”.`}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/* ---- "SEARCH" IN THE NAME OF EVERY SEARCH SCREEN (Changes for Claude version 8) -------------
   "Where a Search grid form is included, Please add the word Search before what is being
   searched. For example, the Bookings menu item should be Search bookings." Keyed by the menu
   entry; the screen's heading (the register's own name) is unchanged, as with Search Properties
   and Search Customers already. */
export const SEARCH_MENU: Record<string, string> = {
  'appointments:list': 'Search Customer Appointments',
  'proposals': 'Search Subdivision / Consolidation Proposals',
  'propertyclaims': 'Search Property Claims',
  'residentlinks': 'Search Resident Property Links',
  'plan:applications': 'Search All Applications',
  'plan:applications:complying': 'Search Complying Development',
  'plan:applications:construction': 'Search Construction Certificates',
  'plan:applications:development': 'Search Development Applications',
  'plan:applications:modification': 'Search Modifications (s4.55)',
  'plan:applications:occupation': 'Search Occupation Certificates',
  'plan:applications:approval': 'Search s68 Approvals',
  'plan:applications:subdivision': 'Search Subdivisions',
  'certificates:orders': 'Search Certificate Orders',
  'certificates:register': 'Search Certificates',
  'certificates:s721': 'Search Section 721 Certificates',
  'rates:s721': 'Search Section 721 Certificates',
  'animals:register': 'Search Animals',
  'animals:incidents': 'Search Attacks & Nuisance',
  'animals:declarations': 'Search Dangerous Dog Declarations',
  'contracts:register': 'Search Contracts',
  'contracts:variations': 'Search Variations',
  'contracts:securities': 'Search Retentions and Guarantees',
  'contracts:milestones': 'Search Milestones and Reviews',
  'contracts:lessons': 'Search Lessons Learned',
  'contracts:performance': 'Search Contractor Performance',
  'contrib:plans': 'Search Contribution Plans',
  'contrib:register': 'Search Contributions',
  'contrib:projects': 'Search Infrastructure Projects',
  'contrib:agreements': 'Search Planning Agreements',
  'contrib:securities': 'Search Securities',
  'contrib:wik': 'Search Works in Kind',
  'finance:commitments': 'Search Commitments',
  'finance:costcentres': 'Search Cost Centres',
  'finance:projects': 'Search Projects',
  'finance:grants': 'Search Grants',
  'finance:investments': 'Search Investments',
  'finance:journals': 'Search Journals',
  'finance:borrowings': 'Search Loans & Borrowings',
  'finance:standing': 'Search Standing Journals',
  'payments': 'Search Payment Transactions',
  'ar:arrangements': 'Search Arrangements',
  'ar:bondclaims': 'Search Bond Refund Claims',
  'ar:debtors': 'Search Debtors',
  'ar:queries': 'Search Invoice Queries',
  'ar:invoices': 'Search Invoices',
  'ap:bills': 'Search Bills',
  'ap:creditors': 'Search Creditors',
  'health:register': 'Search Regulated Premises',
  'inf:register': 'Search Penalty Notices',
  'jobs:register': 'Search Jobs & Work Orders',
  'jobs:private': 'Search Private Works',
  'jobs:claims': 'Search Agency Claims',
  'jobs:schedules': 'Search Agency Schedules',
  'kb:articles': 'Search Articles',
  'orders:register': 'Search Orders & Notices',
  'orders:impounded': 'Search Impounded Goods',
  'orders:surrenders': 'Search Vehicle Surrenders',
  'people:claims': 'Search Claims Against Council',
  'people:employees': 'Search Employees',
  'people:positions': 'Search Positions',
  'people:recruitment': 'Search Recruitment',
  'people:whs_register': 'Search WHS Register',
  'plant:register': 'Search Plant and Fleet',
  'plant:chargeouts': 'Search Charge-outs',
  'plant:disposal': 'Search Disposals',
  'plant:fuel': 'Search Fuel',
  'poolfire:firesafety': 'Search Fire Safety Register',
  'poolfire:pools': 'Search Swimming Pools',
  'privacy': 'Search Erasure Requests',
  'procurement:contracts': 'Search Contracts Register',
  'procurement:orders': 'Search Purchase Orders',
  'procurement:requisitions': 'Search Requisitions',
  'procurement:tenders': 'Search Tenders & Quotes',
  'rates:assessments': 'Search Assessments',
  'rates:exemptions': 'Search Exemptions',
  'rates:rebateapps': 'Search Rebate Applications',
  'rates:classreq': 'Search Rating Classification Requests',
  'registers:interments': 'Search Interments',
  'registers:leases': 'Search Leases and Licences',
  'registers:legal': 'Search Legal Documents',
  'registers:memorials': 'Search Memorials',
  'registers:plots': 'Search Plots and Graves',
  'registers:rights': 'Search Rights of Burial',
  'councilsvc:records': 'Search All Records',
  'councilsvc:enterprises': 'Search Council Enterprises',
  'councilsvc:registry': 'Search Registry & Licensing',
  'councilsvc:utilities': 'Search Utility Accounts',
  'councilsvc:licences': 'Search Driver Licences',
  'councilsvc:photocards': 'Search Photo Identity Cards',
  'councilsvc:vehicles': 'Search Vehicle Registry',
  'councilsvc:biznames': 'Search Business Names',
  'councilsvc:liquor': 'Search Liquor Licences',
  'councilsvc:wcemployers': 'Search Workers Comp Employers',
  'councilsvc:wcclaims': 'Search Workers Comp Claims',
  'councilsvc:titles': 'Search Land Titles Register',
  'councilsvc:dealings': 'Search Land Dealings',
  'councilsvc:entaccounts': 'Search Trade Accounts',
  'councilsvc:entorders': 'Search Orders for Collection',
  'councilsvc:plates': 'Search Number Plates',
  'councilsvc:lighterage': 'Search Lighterage',
  'councilsvc:airport': 'Search Airport Movements',
  'councilsvc:radio': 'Search Radio Advertising',
  'venue:bookings': 'Search Bookings',
  'waste:bookings': 'Search Bookings',
  'assets:register': 'Search Assets',
  'community:consultations': 'Search Consultations',
  'community:organisations': 'Search Organisations',
  'community:participants': 'Search Participants',
  'community:plaques': 'Search Plaque Nominations',
  'community:volunteers': 'Search Volunteer Applications',
  'governance:meetings': 'Search Meetings & Agendas',
  'governance:committees': 'Search Committees',
  'governance:councillors': 'Search Elected Members',
  'governance:actions': 'Search Actions Arising',
  'governance:interests': 'Search Interest Register',
  'governance:speakers': 'Search Public Speakers',
  'fees:charges': 'Search Charges',
  'fees:catalogue': 'Search Fees',
  'permits:register': 'Search Permits',
  'permits:inspections': 'Search Final Inspections',
  'permits:reviews': 'Search Reviews of Determination',
  'sr:search': 'Search Service Requests',
  'stores:catalogue': 'Search Catalogue',
  'stores:receipts': 'Search Receipts',
  'stores:issues': 'Search Issues and Returns',
  'stores:transfers': 'Search Transfers',
  'stores:movements': 'Search Stock Movements',
  'stores:stocktakes': 'Search Stocktakes',
  'addressing': 'Search Street Address Requests',
  'waste:bins': 'Search Bin Service Requests',
  'waste:assisted': 'Search Assisted Bin Services',
  'water:accounts': 'Search Water Accounts',
  'water:bills': 'Search Water Bills',
  'water:readings': 'Search Readings',
  'water:billing': 'Search Billing Runs',
  'parking:parking-register': 'Search Parking Permits',
};
const searchNamed = (it: NavItem): NavItem => (SEARCH_MENU[it.key] ? { ...it, label: SEARCH_MENU[it.key] } : it);

function Sidebar({ activeKey, me, can, onSignOut, onChangePw, onNav, onAction, openRoute, onOpenCustomer, onOpenProperty, onOpenRequest, onRatesTab, onWaterTab, onJobTab, onPlantTab, onStoresTab, onContractTab, onRegisterTab, onFinanceTab, onArTab, onApTab, onAssetTab, onPeopleTab, onSrTab, onCrTab, onPlanTab, onContribTab, onPermitTab, onParkingTab, onInfTab, onAnimalTab, onOrderTab, onHealthTab, onPoolFireTab, onWasteTab, onVenueTab, onKbTab, onCommTab, onGovTab, onPmapTab, onNotifTab, onApptTab, onCsvcTab, onFeesTab, onRangeTab, onProcTab, onOpenCustom, onPlanFields, onAssetFields, onPermitFields }:
  { nav: Nav; activeKey: string; me: any; can: (p: string) => boolean; onSignOut: () => void; onChangePw: (trigger: HTMLElement | null) => void; onNav: (n: Nav) => void; onAction: (n: Nav, kind: string) => void; openRoute: (r: ModuleRoute) => void; onOpenCustomer: (id: string) => void; onOpenProperty: (id: string) => void; onOpenRequest: (id: string) => void; ratesTab: string; onRatesTab: (key: string) => void; onWaterTab: (key: string) => void; onJobTab: (key: string) => void; onPlantTab: (key: string) => void; onStoresTab: (key: string) => void; onContractTab: (key: string) => void; onRegisterTab: (key: string) => void; onFinanceTab: (key: string) => void; onArTab: (key: string) => void; onApTab: (key: string) => void; onAssetTab: (key: string) => void; onPeopleTab: (key: string) => void; onSrTab: (key: string) => void; onCrTab: (key: string) => void; onPlanTab: (key: string) => void; onContribTab: (key: string) => void; onPermitTab: (key: string) => void; onParkingTab: (key: string) => void; onInfTab: (key: string) => void; onAnimalTab: (key: string) => void; onOrderTab: (key: string) => void; onHealthTab: (key: string) => void; onPoolFireTab: (key: string) => void; onWasteTab: (key: string) => void; onVenueTab: (key: string) => void; onKbTab: (key: string) => void; onCommTab: (key: string) => void; onGovTab: (key: string) => void; onPmapTab: (key: string) => void; onNotifTab: (key: string) => void; onApptTab: (key: string) => void; onCsvcTab: (key: string) => void; onFeesTab: (key: string) => void; onRangeTab: (key: string) => void; onProcTab: (key: string) => void; onOpenCustom: (item: LcNavItem) => void; onPlanFields: () => void; onAssetFields: () => void; onPermitFields: () => void }) {
  const [manualsOpen, setManualsOpen] = useState(false);
  const [assistOpen, setAssistOpen] = useState(false);
  const councilShort = useCouncilIdentity().shortName;
  /* =========================================================================
   * THE MENU USED TO OPEN FULLY COLLAPSED, ON DAY ONE AS WELL AS DAY 200.
   *
   * Every section started closed, so the first thing a new officer saw was 32
   * shut headings and nothing saying which of them held their job. That is the
   * right menu for somebody who has used the product for six months and wants a
   * short, scannable list; it is a wall on the first morning, when the only way
   * to find out where "log a service request" lives is to open all 32 and read
   * them.
   *
   * Two changes, and neither of them opens everything:
   *
   *   • THE SECTION HOLDING THE SCREEN YOU ARE ON IS OPEN. The effect further
   *     down opens it whenever the current screen changes, using the index the
   *     menu fills in as it is drawn (`groupOf`). It only ever opens; it never
   *     closes a section somebody collapsed for themselves.
   *   • ON A BROWSER THAT HAS NEVER SEEN THIS OFFICER, exactly ONE section is
   *     open to begin with: the most central module their permissions admit, in
   *     the order Modules.ts declares (customers, property, requests, rates
   *     before the back office). One section is a starting point; all 32 open is
   *     the same wall with more scrolling.
   *
   * Their own choice still wins. The map is written to localStorage on every
   * change and read back here, so a returning officer gets exactly the sections
   * they left open, including none of them.
   * ======================================================================= */
  /* Which modules this council runs. Everything is on until the answer arrives
     and if it never does — see ModuleSwitches.ts for why that is the safe way
     round. */
  const modOn = useEnabledModules();
  const openKey = `lgerp:nav-open:${me?.id || 'default'}`;
  const [open, setOpen] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem(openKey);
      if (raw) { const saved = JSON.parse(raw); if (saved && typeof saved === 'object') return saved; }
    } catch { /* storage blocked: the first-run menu below is still right */ }
    const first = centralModules(can, moduleIsOn)[0];
    return first ? { [first.menu]: true } : {};
  });
  useEffect(() => { try { localStorage.setItem(openKey, JSON.stringify(open)); } catch { /* ignore */ } }, [openKey, open]);
  const [customNav, setCustomNav] = useState<Array<{ section: string; items: LcNavItem[] }>>([]);
  // DELIBERATE: these are the council's OWN low-code menu entries, added on top
  // of the built-in navigation. If they will not load the standard menu is
  // whole and every built-in screen is still reachable, so there is nothing an
  // officer can act on and a banner over the menu would be noise.
  useEffect(() => { lcNav.runtime().then(setCustomNav).catch(() => {}); }, []);
  const [q, setQ] = useState('');
  /* OPENING ONE HEADING CLOSES THE OTHERS (16 November, Gloria: "I find it
     hard to display/collapse the menu items"). Every heading anyone had ever
     opened stayed open, so the menu grew until the heading just clicked was
     drawn below the bottom of the screen. Now one heading is open at a time
     (its folders keep their own state, and Favourites is left alone), and the
     heading just opened is scrolled to the top of the menu so its screens are
     in view. Collapse all still closes everything. */
  const toggle = (k: string, el?: HTMLElement | null) => {
    setOpen((o) => {
      if (o[k]) return { ...o, [k]: false };
      const next: Record<string, boolean> = {};
      /* Build 59: the heading opens with its folders closed, so only the folder names show. */
      for (const [key, v] of Object.entries(o)) next[key] = key.startsWith(`${k}:`) ? false : key.includes(':') || key.startsWith('__') ? v : false;
      next[k] = true;
      return next;
    });
    if (el) requestAnimationFrame(() => { try { el.scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch { /* old browser: no scroll */ } });
  };
  const searching = q.trim() !== '';
  const matches = (label: string) => !searching || label.toLowerCase().includes(q.trim().toLowerCase());

  const navIcon = (label: string) => <NavIcon label={moduleIcon(label)} size={16} className="lg-nav-icon--dim" />;
  /* A heading's icon: the council's choice on Menu Layout, else the module's own. */
  const headIcon = (label: string) => { const pick = menuPrefs.layout.sections?.[label]?.icon; return isMenuIcon(pick) ? <MenuIcon name={pick} size={16} className="lg-nav-icon--dim" /> : navIcon(label); };
  /* A sub heading's icon (Changes v3: "an indicator icon for a submenu"). */
  const groupIcon = (label: string, sub: string) => <MenuIcon name={menuPrefs.layout.groups?.[`${label}:${sub}`]?.icon} fallback="folder" size={14} className="lg-nav-group__icon" />;

  /* ---- THE MENU IS GENERATED FROM THE ONE TABLE ---------------------------
   * Each top-level section's LABEL, its icon and the permission it is offered
   * on are READ FROM Modules.ts rather than written out again here. That is the
   * whole point: the menu's names, the breadcrumb's names and the router's
   * destinations were three separate lists, and nothing kept any two of them
   * agreeing. The ITEMS below are still each module's own exported tab list,
   * which db/staffnavtest.js asserts, so a module's tabs and its menu rows
   * cannot drift either.
   *
   * `menu(key)` is the label; `inMenu(key)` is "this module has a section and
   * this officer may be offered it". A module row with an empty `menu` (Driving
   * Range, Accounts Receivable, My Workspace) has no section of its own — its
   * rows are drawn inside another module's. */
  const menu = (key: ModuleKey) => moduleByKey(key)?.menu || '';
  /* A MODULE THIS COUNCIL HAS SWITCHED OFF IS NOT OFFERED.
     Permission answers "may this officer"; the switch answers "does this council
     run it at all", and they are different questions with different answers: a
     council that does not hire out venues has nobody who should see the Venues
     section, however senior. The switch is enforced on the server either way —
     this is why the menu does not offer a door that answers 403. */
  const inMenu = (key: ModuleKey) => {
    const m = moduleByKey(key);
    return !!m && !!m.menu && (m.perm.length === 0 || m.perm.some((p) => can(p))) && modOn(key);
  };
  /* ---- PARKING'S OWN MENU SECTION ---------------------------------------
     Built here rather than inline because its rows are offered on DIFFERENT
     permissions from one another: the plate check carries `parking.enforce`,
     and the seeded parking officer role holds that and nothing else, so their
     menu is ONE ROW LONG. That is the whole point of giving the check a
     permission of its own rather than letting an enforcement contractor's
     login read the register. The permission each row needs is read off
     PARKING_TABS, so a new screen cannot arrive on the wrong one. */
  const permitRows: NavItem[] = [...PERMIT_TABS.map((t) => ({ key: `permits:${t.key}`, label: t.label, onClick: () => onPermitTab(t.key) }))];
  const parkingRows: NavItem[] = [...PARKING_TABS.map((t) => ({
    key: `parking:${t.key}`, label: t.label, onClick: () => onParkingTab(t.key),
    /* The permission this row needs: its own where it declares one, and the
       module's otherwise. Read off PARKING_TABS rather than written out again
       here, so a new parking screen cannot arrive in the menu on the wrong
       permission. */
    needs: t.perm || 'parking.view',
  }))].filter((r) => can(r.needs)).map(({ needs, ...r }) => r);
  /* ---- AND INFRINGEMENTS' OWN, for the same reason in a different shape.
     Every row needs `infringements.view` except the dashboard, which an
     issuing-only officer should still land somewhere on: a role with
     `.issue` and no `.view` has no register to read, so the four reading
     rows are not drawn for them. The settings row is config, like every
     other catalogue other people's records are created from. */
  const infRows: NavItem[] = [...INF_TABS.map((t) => ({
    key: `inf:${t.key}`, label: t.label, onClick: () => onInfTab(t.key),
    needs: t.key === 'settings' ? 'admin.config' : 'infringements.view',
  }))].filter((r) => can(r.needs)).map(({ needs, ...r }) => r);
  /* ---- AND COMPANION ANIMALS' OWN. Its settings row carries the holding
     periods, which the Act puts a floor under, so it is offered on
     `animals.config` rather than on the module's own view. Read off
     ANIMAL_TABS, so a new screen cannot arrive in the menu on the wrong
     permission. */
  const animalRows: NavItem[] = [...ANIMAL_TABS.map((t) => ({
    key: `animals:${t.key}`, label: t.label, onClick: () => onAnimalTab(t.key),
    needs: t.perm || 'animals.view',
  }))].filter((r) => can(r.needs)).map(({ needs, ...r }) => r);
  /* ---- AND ORDERS AND NOTICES' OWN. The catalogue and the settings rows are
     offered on `orders.config` rather than on the module's own view, because
     confirming a provision against the Act decides whether an order can be
     given at all. Read off ORDER_TABS, so a new screen cannot arrive in the
     menu on the wrong permission. */
  const orderRows: NavItem[] = [...ORDER_TABS.map((t) => ({
    key: `orders:${t.key}`, label: t.label, onClick: () => onOrderTab(t.key),
    needs: t.perm || 'orders.view',
  }))].filter((r) => can(r.needs)).map(({ needs, ...r }) => r);
  /* ---- AND FOOD AND HEALTH INSPECTIONS' OWN. The risk classes and the rating
     settings are offered on `health.config` rather than on the module's own
     view, because the band thresholds decide what every rating in the area
     means and the frequencies decide what the whole program does. Read off
     HEALTH_TABS, so a new screen cannot arrive in the menu on the wrong
     permission. */
  const healthRows: NavItem[] = [...HEALTH_TABS.map((t) => ({
    key: `health:${t.key}`, label: t.label, onClick: () => onHealthTab(t.key),
    needs: t.perm || 'health.view',
  }))].filter((r) => can(r.needs)).map(({ needs, ...r }) => r);
  /* ---- AND POOL & FIRE SAFETY'S OWN. The classes and the settings are offered
     on `poolfire.config` rather than on the module's own view, because
     confirming a class is what the statutory annual report figures are counted
     off and every period in the module is set on the settings screen. Read off
     POOLFIRE_TABS, so a new screen cannot arrive in the menu on the wrong
     permission. */
  const poolfireRows: NavItem[] = [...POOLFIRE_TABS.map((t) => ({
    key: `poolfire:${t.key}`, label: t.label, onClick: () => onPoolFireTab(t.key),
    needs: t.perm || 'poolfire.view',
  }))].filter((r) => can(r.needs)).map(({ needs, ...r }) => r);
  /* WHICH SECTION A SCREEN LIVES IN, so the group holding the screen you are on
   * can be opened for you (see the note on `open` above). It is filled in by
   * `section` / `moduleSection` as the menu is built, from the same rows the
   * menu is drawn from, rather than being a hand-written map that would be one
   * more list to keep in step. */
  const groupOf = useRef(new Map<string, string>());
  /* Which folder (heading:folder) holds a screen, so moving to a screen inside
     a closed folder opens it, without forcing it to stay open afterwards. */
  const folderOf = useRef(new Map<string, string>());
  groupOf.current = new Map();
  /** How many menu rows the sections below actually drew for the current
   *  search term. See the note where the old ALL_LABELS array used to be. */
  const drawn = useRef(0);
  drawn.current = 0;
  /* ---- FAVOURITES AND THE COUNCIL'S MENU LAYOUT (11 November) -------------
     Favourites are the officer's own and live on the server, so they follow
     the officer to any browser. The layout is the council's: the name, place
     and visibility of each heading and sub heading. Neither grants anything:
     a favourite is only drawn while the menu still offers that row. */
  const [menuPrefs, setMenuPrefs] = useState<{ favourites: Array<{ key: string; label: string }>; layout: MenuLayout }>({ favourites: [], layout: {} });
  useEffect(() => { api.myMenu().then((r) => setMenuPrefs({ favourites: r.favourites || [], layout: r.layout || {} })).catch(() => { /* the menu as shipped */ }); }, []);
  useEffect(() => {
    const f = (e: Event) => { const d = (e as CustomEvent).detail; if (d) setMenuPrefs((p) => ({ ...p, layout: d })); };
    window.addEventListener('lg-menu-layout', f);
    return () => window.removeEventListener('lg-menu-layout', f);
  }, []);
  const sectionLayout = (label: string) => menuPrefs.layout.sections?.[label] || {};
  const groupLayout = (label: string, sub: string) => menuPrefs.layout.groups?.[`${label}:${sub}`] || {};
  const disp = (label: string) => sectionLayout(label).label || label;
  const dispGroup = (label: string, sub: string) => groupLayout(label, sub).label || sub;
  const orderGroups = <T extends { sub: string }>(label: string, gs: T[]): T[] => gs
    .filter((g) => !groupLayout(label, g.sub).hidden || searching)
    .map((g, i) => ({ g, i, o: groupLayout(label, g.sub).order }))
    .sort((a, b) => (a.o ?? 1000 + a.i) - (b.o ?? 1000 + b.i))
    .map((x) => x.g);
  const itemByKey = useRef(new Map<string, NavItem>());
  const isFav = (key: string) => menuPrefs.favourites.some((f) => f.key === key);
  const toggleFav = (it: NavItem) => {
    const next = isFav(it.key) ? menuPrefs.favourites.filter((f) => f.key !== it.key) : [...menuPrefs.favourites, { key: it.key, label: it.label }];
    setMenuPrefs((p) => ({ ...p, favourites: next }));
    api.saveMenuFavourites(next).then((r) => setMenuPrefs((p) => ({ ...p, favourites: r.favourites || next }))).catch(() => { /* kept for this visit */ });
  };
  /* Build 59 (Changes v19): "Collapse all must collapse all sub folders as well." Every
     heading and every folder starts closed, so closing everything is an empty state. */
  const collapseAll = () => setOpen(() => ({}));
  /* Open the section that holds the screen you are on — see the long note on
     `open` above. It never closes anything, so a section somebody deliberately
     collapsed stays collapsed; and it runs when the SCREEN changes rather than
     on every render, so collapsing the group you are standing in does not fight
     back. `groupOf` is filled in as the menu is drawn, which is why this reads
     it from an effect rather than during the render that fills it. */
  useEffect(() => {
    const g = groupOf.current.get(activeKey);
    if (g) setOpen((o) => (o[g] ? o : { ...o, [g]: true }));
    const f = folderOf.current.get(activeKey);
    if (f) setOpen((o) => (o[f] ? o : { ...o, [f]: true }));
  }, [activeKey]);

  /* CONFIGURING THE PROPERTY MODULE TAKES TWO PERMISSIONS, NOT ONE.
   *
   * Five screens on the Administration menu, and all eight "Configure Fields"
   * entries, were offered on `admin.config` alone while every request they make
   * goes to a controller carrying @PermModule('property'), metadata.controller.ts,
   * documents.controller.ts, gis.controller.ts. Signed in with admin.config and
   * nothing else, all of them answered 403 "property.view required": the menu
   * offered a screen and the screen then told the officer they needed a
   * permission the menu had never heard of. Four of the five displayed that error
   * honestly, which is worse rather than better, because the officer reads it as
   * the product contradicting itself.
   *
   * Both halves are real, so both are asked for. The READS on those controllers
   * derive property.view from the module tag; the WRITES beside them carry an
   * explicit @RequirePermission('admin.config'). It is property.VIEW and not
   * property.edit because nothing any of these screens posts is gated on
   * property.edit.
   *
   * (The mirror is also true and is left alone deliberately: records_officer
   * holds property.* and no admin.config, so it still cannot see these. That is
   * correct, they are configuration screens, and every write on them needs
   * admin.config.)
   *
   * Written as named constants rather than inline `can(…) && can(…)` because the
   * name is the explanation, and because the menu is read by db/staffnavtest.js
   * and db/residentmoduletest.js, which both resolve them.
   */
  const canConfigureProperty = can('admin.config') && can('property.view');
  /* Council Details is the fifth, and it is property.EDIT rather than view: the
     screen does exactly one thing, and that one thing is
     PATCH /api/config/property-defaults, which config.controller.ts gates
     @RequirePermission('property.edit'). Without it the form saved nothing. */
  const canConfigureCouncilDefaults = can('admin.config') && can('property.edit');

  // ---- Every navigation row is a real <button> --------------------------------
  // The entire left-hand menu used to be `<div onClick>`: no tabIndex, no role,
  // no key handler. That is WCAG 2.1.1 (Keyboard) at Level A, and it did not
  // merely degrade the experience — a keyboard or screen-reader user could not
  // reach a single module, so the whole application was closed to them. Real
  // buttons bring focus order, Enter/Space activation, the button role and the
  // focus ring for free, which is why they are worth the extra reset styling.
  //
  // `aria-current="page"` marks the item you are on, so a screen reader can
  // answer "where am I?" the same way the white left-edge bar answers it visually.
  const item = (it: NavItem, sub = false, nested = false) => {
    const active = it.key === activeKey;
    /* `disabled={!it.onClick}` below is LEFT DEAD DELIBERATELY, and this is not a
       form at all: it is a MENU ITEM whose module this build does not route
       anywhere. A menu that pretends to open something it cannot is the defect
       this whole suite is named after, so the entry is drawn and visibly inert
       rather than silently doing nothing. There is no field, no value and nowhere
       to put a cursor. */
    if (it.onClick) {
      itemByKey.current.set(it.key, it);
      // Every row the officer can open, for Ask iConcierge (12 November).
      registerAssistantScreen(it.key, it.label, groupOf.current.get(it.key) || '', it.onClick);
    }
    const fav = isFav(it.key);
    return (
      <div key={it.key} className="lg-nav-row">
        <button type="button" className={`${(it.onClick ? 'lg-nav-item' : undefined) || ''} lg-app__button-i18 ${(sub) ? 'lg-app__button-i18--v1a' : 'lg-app__button-i18--v1b'}${nested ? ' lg-nav-item--nested' : ''} ${(it.onClick) ? 'lg-app__button-i18--v2a' : 'lg-app__button-i18--v2b'} ${(active) ? 'lg-app__button-i18--v3a' : 'lg-app__button-i18--v3b'}`}
          onClick={it.onClick} title={it.onClick ? undefined : 'This module is not available in this build.'} disabled={!it.onClick} data-menu-key={it.key} aria-current={active ? 'page' : undefined}
          style={cssVars({ '--lg-app-i18-color': cssPx(active ? 'var(--lg-white)' : it.onClick ? 'var(--lg-white)' : 'rgba(255,255,255,.55)') })}>{sub
            ? <span className="lg-nav-item__in"><MenuIcon name={menuPrefs.layout.items?.[it.key]?.icon} fallback={defaultItemIcon(it.label)} size={14} className="lg-nav-item__icon" /><span className="lg-nav-item__text">{it.label}</span></span>
            : it.label}</button>
        {it.onClick && (
          <button type="button" className={`lg-nav-star${fav ? ' lg-nav-star--on' : ''}`} aria-pressed={fav}
            aria-label={fav ? `Remove ${it.label} from favourites` : `Add ${it.label} to favourites`} title={fav ? 'Remove from favourites' : 'Add to favourites'}
            onClick={() => toggleFav(it)}><span aria-hidden="true">{fav ? '★' : '☆'}</span></button>
        )}
      </div>
    );
  };
  /* The officer's favourites, at the top of the menu, in the order starred. */
  const favouritesBlock = () => {
    const rows = menuPrefs.favourites.map((f) => itemByKey.current.get(f.key)).filter(Boolean) as NavItem[];
    if (!rows.length || searching) return null;
    const isOpen = open['__favourites'] !== false;
    return (
      <div key="__favourites">
        <button type="button" className="lg-nav-item lg-pointer lg-fs-base lg-fw-600 lg-text-white lg-flex lg-justify-between lg-items-center lg-gap-2 lg-app__button-i38" onClick={() => setOpen((o) => ({ ...o, __favourites: !isOpen }))} aria-expanded={isOpen}>
          <span className="lg-flex lg-items-center lg-gap-3"><span aria-hidden="true" className="lg-nav-fav-icon">★</span>Favourites</span><Chev open={isOpen} />
        </button>
        {isOpen && <div>{rows.map((it) => item(it, true))}</div>}
      </div>
    );
  };
  // A section: header (collapsible) + its items, sorted A→Z and filtered by the
  // search box. When searching, a section with no matches is hidden entirely and
  // matching sections are forced open.
  /* `groups` draws named sub-groups after the section's own rows: Administration
     keeps every integration under one "Integrations" heading (7 November), so
     the outside systems are found in one place rather than one by one. */
  /* =========================================================================
     THE EVERYDAY SCREENS FIRST, THE UPKEEP IN FOLDERS (14 November, Changes for
     Claude v4: "maintenance, configuration or processing tasks in all menus
     are grouped in folders and separately from the general enquiry and data
     entry screens").
     Every section is split the same way, by what each screen is for, read
     from its name: the screens that set the module up (settings, types,
     categories, templates, fee schedules, workflows, rules) go in a folder
     called Setup and Maintenance, and the periodic runs (levy and interest
     runs, imports and exports, batches, year end) in one called Processing.
     Both folders start closed, so the section opens on the enquiry and data
     entry screens an officer uses every day. A section that is configuration
     through and through (Administration, Information Management) is left as
     it is, and one already arranged by hand (Rates) keeps its own folders. */
  const ADMIN_SETUP = /\b(settings?|set ?up|configur\w*|types?|categor(y|ies)|templates?|workflows?|rules?|lookups?|catalogues?|fee schedules?|fee lines?|wizard|masters?|numbering|sequences?|codes?|maintenance|checklists?|parameters?|polic(y|ies)|mappings?|holidays?|zones?|bands?|thresholds?|routing|action groups?|service levels?|matrix|designer|reference data|chart of accounts|duplicate detection)\b/i;
  const ADMIN_PROC = /\b(runs?|batch(es)?|levy|levies|generate|generation|year[- ]?end|rollover|roll ?over|bulk|dunning|recalculat\w*|revaluations?|imports?|exports?|extracts?|bank files?|direct debit files?|month[- ]end|period close|purge|post to the ledger)\b/i;
  const NOT_ADMIN = /dashboard|breakdown|bar chart|\bmap\b|browse|^all |search|my |calendar|register\b|enquir/i;
  const SETUP_FOLDER = 'Setup and Maintenance', PROC_FOLDER = 'Processing';
  const WHOLLY_ADMIN = /administration|information management|integration|setting|reporting/i;
  const kindOfScreen = (l: string): 'setup' | 'proc' | 'general' => (NOT_ADMIN.test(l) ? 'general' : ADMIN_PROC.test(l) ? 'proc' : ADMIN_SETUP.test(l) ? 'setup' : 'general');
  const splitByUse = (label: string, arr: NavItem[]) => {
    if (WHOLLY_ADMIN.test(label)) return { general: arr, folders: [] as Array<{ sub: string; items: NavItem[]; closed?: boolean }> };
    const setup = arr.filter((it) => kindOfScreen(it.label) === 'setup');
    const proc = arr.filter((it) => kindOfScreen(it.label) === 'proc');
    const general = arr.filter((it) => kindOfScreen(it.label) === 'general');
    // A section with nothing everyday left in it is not split: a folder holding
    // the only screens a section has would just be one more press.
    if (!general.length) return { general: arr, folders: [] as Array<{ sub: string; items: NavItem[]; closed?: boolean }> };
    const folders: Array<{ sub: string; items: NavItem[]; closed?: boolean }> = [];
    const az = (xs: NavItem[]) => [...xs].sort((a, b) => a.label.localeCompare(b.label));
    if (proc.length) folders.push({ sub: PROC_FOLDER, items: az(proc), closed: true });
    if (setup.length) folders.push({ sub: SETUP_FOLDER, items: az(setup), closed: true });
    return { general, folders };
  };
  const section = (label: string, arrIn: NavItem[], groupsIn: Array<{ sub: string; items: NavItem[]; closed?: boolean }> = []) => {
    /* Changes for Claude version 8: a menu entry that opens a search grid says so ("Search Bookings"). */
    arrIn = arrIn.map(searchNamed);
    groupsIn = groupsIn.map((g) => ({ ...g, items: g.items.map(searchNamed) }));
    const split = splitByUse(label, arrIn);
    const arr = split.general;
    const groups: Array<{ sub: string; items: NavItem[]; closed?: boolean }> = [...groupsIn, ...split.folders];
    recordMenuShape(label, groups.filter((g) => g.items.length).map((g) => g.sub), [...arr.map((it) => ({ key: it.key, label: it.label, group: '' })), ...groups.flatMap((g) => g.items.map((it) => ({ key: it.key, label: it.label, group: g.sub })))]);
    for (const it of arr) { groupOf.current.set(it.key, label); noteNavModule(it.key, label); }
    for (const g of groups) for (const it of g.items) { groupOf.current.set(it.key, label); folderOf.current.set(it.key, `${label}:${g.sub}`); noteNavModule(it.key, label); }
    // Ask iConcierge knows every row in the section, open or collapsed.
    for (const it of [...arr, ...groups.flatMap((g) => g.items)]) if (it.onClick) registerAssistantScreen(it.key, it.label, label, it.onClick);
    const shown = arr.filter((it) => matches(it.label)).sort((a, b) => a.label.localeCompare(b.label));
    const shownGroups = groups.map((g) => ({ sub: g.sub, closed: g.closed, items: g.items.filter((it) => matches(it.label) || matches(g.sub)) })).filter((g) => g.items.length);
    drawn.current += shown.length + shownGroups.reduce((n, g) => n + g.items.length, 0);
    if (searching && shown.length === 0 && shownGroups.length === 0) return null;
    const isOpen = searching || open[label];
    return (
      <div key={label}>
        <button type="button" className="lg-nav-item lg-pointer lg-fs-base lg-fw-600 lg-text-white lg-flex lg-justify-between lg-items-center lg-gap-2 lg-app__button-i38" onClick={(e) => toggle(label, e.currentTarget)} aria-expanded={!!isOpen}
          >
          <span className="lg-flex lg-items-center lg-gap-3">{headIcon(label)}{disp(label)}</span><Chev open={!!isOpen} />
        </button>
        {isOpen && <div>{shown.map((it) => item(it, true))}</div>}
        {isOpen && orderGroups(label, shownGroups).map((g) => {
          const gk = `${label}:${g.sub}`;
          const anyActive = g.items.some((it) => it.key === activeKey);
          /* The Setup and Processing folders start closed; the rest start open.
             The folder holding the screen you are on is opened when you arrive
             (folderOf, above) but is no longer FORCED open: it used to ignore
             a click to close it for as long as you stayed on that screen. */
          /* Build 59 (Changes v19): "entering a main menu item should only display the
             collapsed sub folders". Every folder starts closed; the one holding the
             screen you are on is opened when you arrive (folderOf, above). */
          const gOpen = searching || open[gk] === true;
          return (
            <div key={gk}>
              <button type="button" className={`lg-nav-item lg-nav-group lg-flex lg-justify-between lg-items-center lg-w-full lg-pointer lg-fw-700 lg-app__button-i39 ${(anyActive) ? 'lg-app__button-i39--v1a' : 'lg-app__button-i39--v1b'}`} aria-expanded={!!gOpen} onClick={() => setOpen((o) => ({ ...o, [gk]: !gOpen }))}
                >
                <span className="lg-nav-group__in">{groupIcon(label, g.sub)}<span>{dispGroup(label, g.sub)}</span></span><Chev open={!!gOpen} size={12} />
              </button>
              {gOpen && g.items.map((it) => item(it, true, true))}
            </div>
          );
        })}
      </div>
    );
  };
  // A module section with named sub-modules (e.g. Financials → General Ledger,
  // Accounts Receivable, Accounts Payable). Each sub-module is a real, clickable
  // section of its own: click its name to enter it (opens its dashboard), and it
  // expands to reveal its screens as menu items. It is not a passive label.
  const moduleSection = (label: string, groupsIn: Array<{ sub: string; items: NavItem[]; onOpen?: () => void; keep?: boolean }>) => {
    /* The same split as section(), across the sub-modules: each keeps its
       everyday screens, and the setup and processing screens of all of them
       are gathered into the two folders at the foot, each named for the
       sub-module it belongs to where its own name does not already say. */
    const setupAll: NavItem[] = [], procAll: NavItem[] = [];
    const groups: Array<{ sub: string; items: NavItem[]; onOpen?: () => void; closed?: boolean }> = WHOLLY_ADMIN.test(label) ? groupsIn : groupsIn.map((g) => {
      /* A folder a module draws on purpose (Financials, GL Setup) keeps all its screens. */
      if ((g as any).keep) return g;
      const sp = splitByUse(g.sub, g.items);
      if (!sp.folders.length) return g;
      const named = (it: NavItem) => (it.label.toLowerCase().includes(g.sub.toLowerCase().split(' ')[0]) ? it : { ...it, label: `${it.label} (${g.sub})` });
      for (const f of sp.folders) (f.sub === PROC_FOLDER ? procAll : setupAll).push(...f.items.map(named));
      return { ...g, items: sp.general };
    });
    const az = (xs: NavItem[]) => [...xs].sort((a, b) => a.label.localeCompare(b.label));
    if (procAll.length) groups.push({ sub: PROC_FOLDER, items: az(procAll), closed: true });
    if (setupAll.length) groups.push({ sub: SETUP_FOLDER, items: az(setupAll), closed: true });
    recordMenuShape(label, groups.filter((g) => g.items.length).map((g) => g.sub), groups.flatMap((g) => g.items.map((it) => ({ key: it.key, label: it.label, group: g.sub }))));
    for (const g of groups) for (const it of g.items) { groupOf.current.set(it.key, label); folderOf.current.set(it.key, `${label}:${g.sub}`); noteNavModule(it.key, label); }
    for (const g of groups) for (const it of g.items) if (it.onClick) registerAssistantScreen(it.key, it.label, label, it.onClick);
    const filtered = groups
      .map((g) => ({ sub: g.sub, onOpen: g.onOpen, closed: g.closed, items: g.items.filter((it) => matches(it.label)).sort((a, b) => a.label.localeCompare(b.label)) }))
      .filter((g) => g.items.length);
    for (const g of filtered) drawn.current += g.items.length;
    if (searching && filtered.length === 0) return null;
    const isOpen = searching || open[label];
    return (
      <div key={label}>
        <button type="button" className="lg-nav-item lg-pointer lg-fs-base lg-fw-600 lg-text-white lg-flex lg-justify-between lg-items-center lg-gap-2 lg-app__button-i38" onClick={(e) => toggle(label, e.currentTarget)} aria-expanded={!!isOpen}
          >
          <span className="lg-flex lg-items-center lg-gap-3">{headIcon(label)}{disp(label)}</span><Chev open={!!isOpen} />
        </button>
        {isOpen && orderGroups(label, filtered).map((g) => {
          const gk = `${label}:${g.sub}`;
          const gOpen = searching || open[gk] === true;   // Build 59: every sub folder starts closed
          const anyActive = g.items.some((it) => it.key === activeKey);
          return (
            <div key={g.sub}>
              {/* Two DISTINCT actions lived in one div: the label opened the
                  sub-module, the chevron expanded it. They are two buttons now,
                  each separately reachable and separately labelled. */}
              <div className={`lg-nav-item lg-nav-group lg-flex lg-justify-between lg-items-center lg-fw-700 lg-app__div-i28 ${(anyActive) ? 'lg-app__div-i28--v1a' : 'lg-app__div-i28--v1b'}`}>
                <button type="button" className="lg-flex-1 lg-p-0 lg-pointer lg-app__button-i41"
                  onClick={() => { g.onOpen?.(); setOpen((o) => ({ ...o, [gk]: true })); }}><span className="lg-nav-group__in">{groupIcon(label, g.sub)}<span>{dispGroup(label, g.sub)}</span></span></button>
                <button type="button" aria-label={`${gOpen ? 'Collapse' : 'Expand'} ${g.sub}`} aria-expanded={!!gOpen}
                  onClick={(e) => { e.stopPropagation(); setOpen((o) => ({ ...o, [gk]: !gOpen })); }}
                  className="lg-pointer lg-flex lg-items-center lg-app__button-i42"><Chev open={!!gOpen} size={12} /></button>
              </div>
              {gOpen && g.items.map((it) => item(it, true, true))}
            </div>
          );
        })}
      </div>
    );
  };

  /* ---- "No menu items match" IS COUNTED, NOT LISTED -----------------------
   * This was a hand-written array of every menu label in the product, kept
   * beside the menu and agreeing with it only by somebody remembering. It was a
   * fourth list of names, and it was already stale: it still said "Search
   * Properties" and "Search Customers", so the day those rows were renamed it
   * would have told an officer who typed "properties" that nothing matched
   * while the row sat on the screen under the message.
   * `section` and `moduleSection` now add up what they actually drew, which
   * cannot be wrong about what is on the screen because it IS what is on the
   * screen. It is read below, after the sections have rendered. */

  const menuCopyright = useMenuCopyright();
  const menuPoweredBy = useMenuPoweredBy();
  const envChip = useEnvironmentChip();
  /* THE BUILD THE SERVER IS RUNNING, at the foot of the menu (11 November): an
     old server window still running is the commonest reason a change seems
     missing, and this says which build is answering without opening /health. */
  const [serverBuild, setServerBuild] = useState<string | null>(null);
  useEffect(() => { fetchBuild().then(setServerBuild); }, []);
  const sectionEls = (() => {
          // Every top-level section, rendered alphabetically (sub-items are sorted
          // A→Z inside section()/moduleSection()).
          const ratesMenuGroups = (() => {
              /* RATES IN FIVE GROUPS (11 November, Changes for Claude v1): the
                 everyday work and enquiries apart from the periodic runs, the
                 valuations, debt recovery and disputes, and the configuration.
                 The certificates (603, 721) moved to Certificates, a heading of
                 their own. Every row still comes from RATES_TABS, so the menu
                 and the screen cannot drift; RATES_GROUP only says where each
                 row sits, and a tab nobody placed lands in the everyday group. */
              const rows = [...RATES_TABS.map((t) => ({ key: `rates:${t.key}`, label: t.label, onClick: () => onRatesTab(t.key) }))].map((it) => (it.key === 'rates:s603' ? { ...it, label: 'Section 603 Certificates' } : it.key === 'rates:s721' ? { ...it, label: 'Section 721 Certificates' } : it));
              const rest = [
                // Every panel on the Rates Configuration screen SAVES (years,
                // categories, charges, rebates, GL accounts…), and each of those
                // posts needs rates.edit. Offering the screen to a read-only
                // officer is offering nine tabs of buttons that all 403.
                ...(can('rates.edit') ? [{ key: 'rateconfig', label: screenMenuLabel('rates', 'Rates Configuration'), onClick: () => onNav('rateconfig') }] : []),
                // The council's wording on the rate notice (12 November). Saving it is rates.config.
                { key: 'ratenotice', label: screenMenuLabel('rates', 'Rate Notice Template'), onClick: () => onNav('ratenotice') },
                ...(canConfigureProperty ? [{ key: 'rates:fields', label: 'Configure Fields', onClick: () => { onRatesTab('assessments'); onAction('rates', 'fields'); } }] : []),
              ];
              const groupOfRow = (k: string) => RATES_GROUP[k.replace(/^rates:/, '')] || (k === 'rateconfig' || k === 'rates:fields' || k === 'ratenotice' ? 'config' : 'daily');
              const all = [...rows, ...rest];
              return RATES_GROUP_ORDER.map(([g, sub]) => ({ sub, items: all.filter((it) => groupOfRow(it.key) === g) }));
          })();
          /* Build 59 (Changes v19): "Streets and Suburbs should be under the Properties menu",
             "Service Request Statistics should be under Service Requests" and "Cost Allocation
             should be a sub folder of Financials". Each is a folder in its parent now, offered
             on the same permission as before; the old heading stays only for an officer who
             has that screen without the parent. */
          const streetItems: NavItem[] = [
              { key: 'streets', label: screenMenuLabel('streets', 'Streets'), onClick: () => onNav('streets') },
              ...(can('property.view') ? [{ key: 'addressing', label: 'Street Address Requests', onClick: () => onNav('addressing') }] : []),
              // 31: the council's own street, level and unit types (administrators change them).
              ...(can('property.view') ? [{ key: 'addresstypes', label: 'Address Types', onClick: () => onNav('addresstypes') }] : []),
              ...(can('property.edit') ? [{ key: 'streets:export', label: 'Import / Export', onClick: () => onAction('streets', 'export') }] : []),
              ...(canConfigureProperty ? [{ key: 'streets:fields', label: 'Configure Fields', onClick: () => onAction('streets', 'fields') }] : []),
            ];
          const suburbItems: NavItem[] = [
              { key: 'suburbs', label: screenMenuLabel('suburbs', 'Suburbs'), onClick: () => onNav('suburbs') },
              ...(can('property.edit') ? [{ key: 'suburbs:export', label: 'Import / Export', onClick: () => onAction('suburbs', 'export') }] : []),
              ...(canConfigureProperty ? [{ key: 'suburbs:fields', label: 'Configure Fields', onClick: () => onAction('suburbs', 'fields') }] : []),
            ];
          const srStatItems: NavItem[] = [...SR_STAT_TABS.map((t) => ({ key: `sr:${t.key}`, label: t.label, onClick: () => onSrTab(t.key) }))];
          const costAllocItems: NavItem[] = [{ key: 'costalloc', label: 'Cost Allocation', onClick: () => onNav('costalloc') }];
          const secs: Array<{ label: string; el: any } | false> = [
            inMenu('property') && { label: menu('property'), el: section(menu('property'), [
              { key: 'property', label: screenMenuLabel('property', 'Properties'), onClick: () => onNav('property') },
              /* `property.edit` and ONLY property.edit. `property.import` was a
                 permission that granted nothing: the role editor offered it as a
                 tick and this entry was shown for it, but no route in the API
                 checks it anywhere (it is the one string of the 68 this app gates
                 on that the server never reads), and Import Titles writes through
                 the property routes, which derive property.edit. So the tick
                 opened a menu item onto a screen that refused every save. The
                 tick is gone from the role editor too; see UserAdmin.tsx. */
              ...(can('property.edit') ? [{ key: 'property:import', label: 'Import Titles', onClick: () => onAction('property', 'import') }] : []),
              ...(can('property.edit') ? [{ key: 'property:export', label: 'Import / Export', onClick: () => onAction('property', 'export') }] : []),
              ...(canConfigureProperty ? [{ key: 'property:fields', label: 'Configure Fields', onClick: () => onAction('property', 'fields') }] : []),
              { key: 'proposals', label: screenMenuLabel('property', 'Subdivision / Consolidation Proposals'), onClick: () => onNav('proposals') },
              // Build 35: the council's own title formats, for any state or territory.
              // Build 38: the land parcels register, where owners are recorded and properties made from parcels.
              { key: 'landparcels', label: screenMenuLabel('property', 'Land Parcels'), onClick: () => onNav('landparcels') },
              { key: 'titletypes', label: 'Title Types', onClick: () => onNav('titletypes') },
              { key: 'propertytools', label: screenMenuLabel('property', 'Notifications & Extracts'), onClick: () => onNav('propertytools') },
            ], [
              ...(inMenu('streets') ? [{ sub: menu('streets') || 'Streets', items: streetItems }] : []),
              ...(inMenu('suburbs') ? [{ sub: menu('suburbs') || 'Suburbs', items: suburbItems }] : []),
            ]) },
            inMenu('customers') && { label: menu('customers'), el: section(menu('customers'), [
              { key: 'customers', label: screenMenuLabel('customers', 'Customers'), onClick: () => onNav('customers') },
              ...(can('customers.edit') ? [{ key: 'customers:create', label: 'Create Customer', onClick: () => onAction('customers', 'create') }] : []),
              ...(can('customers.merge') ? [{ key: 'customers:merge', label: 'Merge Customers', onClick: () => onAction('customers', 'merge') }] : []),
              { key: 'customers:duplicates', label: 'Possible Duplicate Customers', onClick: () => onAction('customers', 'duplicates') },
              ...(can('customers.edit') ? [{ key: 'customers:export', label: 'Import / Export', onClick: () => onAction('customers', 'export') }] : []),
              ...(canConfigureProperty ? [{ key: 'customers:fields', label: 'Configure Fields', onClick: () => onAction('customers', 'fields') }] : []),
              ...(can('customers.edit') ? [{ key: 'customers:settings', label: 'Duplicate Detection', onClick: () => onAction('customers', 'settings') }] : []),
              ...(can('customers.edit') ? [{ key: 'residentlinks', label: 'Resident Property Links', onClick: () => onNav('residentlinks') }] : []),
              ...(can('customers.edit') ? [{ key: 'propertyclaims', label: 'Property Claims', onClick: () => onNav('propertyclaims') }] : []),
            ]) },
            // Its own top-level section rather than an item under Customers: the
            // people who do this work are the privacy officer and the records
            // manager, and neither of them lives in the customer register.
            inMenu('privacy') && { label: menu('privacy'), el: section(menu('privacy'), [
              { key: 'privacy', label: 'Erasure Requests', onClick: () => onNav('privacy') },
            ]) },
            inMenu('rates') && { label: menu('rates'), el: section(menu('rates'), [], ratesMenuGroups) },
            /* CERTIFICATES, A HEADING OF THEIR OWN (11 November). Issuing any
               certificate type (10.7, 603, 721, 735A and the rest) and the
               register of every one issued, beside the two rates certificate
               screens that used to sit under Rates. */
            inMenu('certificates') && { label: menu('certificates'), el: section(menu('certificates'), [
              ...(can('property.view') ? [
                { key: 'certificates:issue', label: 'Issue a Certificate', onClick: () => openRoute({ nav: 'certificates', tab: 'issue' }) },
                { key: 'certificates:register', label: 'Certificate Register', onClick: () => openRoute({ nav: 'certificates', tab: 'register' }) },
                { key: 'certificates:orders', label: 'Certificate Orders', onClick: () => openRoute({ nav: 'certificates', tab: 'orders' }) },
              ] : []),
              ...(can('rates.view') ? [...RATES_TABS.filter((t) => RATES_ELSEWHERE.has(t.key)).map((t) => ({ key: `certificates:${t.key}`, label: t.key === 's603' ? 'Section 603 Certificates' : t.key === 's721' ? 'Section 721 Certificates' : t.label, onClick: () => onRatesTab(t.key) }))] : []),
            ]) },
            inMenu('water') && { label: menu('water'), el: section(menu('water'), [
              ...WATER_TABS.map((t) => ({ key: `water:${t.key}`, label: t.label, onClick: () => onWaterTab(t.key) })),
            ]) },
            inMenu('jobs') && { label: menu('jobs'), el: section(menu('jobs'), [
              ...JOB_TABS.filter((t) => !FIELD_TAB_KEYS.includes(t.key)).map((t) => ({ key: `jobs:${t.key}`, label: t.label, onClick: () => onJobTab(t.key) })),
            ]) },
            /* FIELD WORK (25): the field side of works, with My Jobs first. */
            inMenu('fieldwork') && { label: menu('fieldwork'), el: section(menu('fieldwork'), [
              ...FIELD_TAB_KEYS.map((k) => JOB_TABS.find((t) => t.key === k)!).filter(Boolean).map((t) => ({ key: `jobs:${t.key}`, label: t.label, onClick: () => onJobTab(t.key) })),
            ]) },
            inMenu('plant') && { label: menu('plant'), el: section(menu('plant'), [
              ...PLANT_TABS.map((t) => ({ key: `plant:${t.key}`, label: t.label, onClick: () => onPlantTab(t.key) })),
            ]) },
            inMenu('stores') && { label: menu('stores'), el: section(menu('stores'), [
              ...STORES_TABS.map((t) => ({ key: `stores:${t.key}`, label: t.label, onClick: () => onStoresTab(t.key) })),
            ]) },
            inMenu('contracts') && { label: menu('contracts'), el: section(menu('contracts'), [
              ...CONTRACT_TABS.map((t) => ({ key: `contracts:${t.key}`, label: t.label, onClick: () => onContractTab(t.key) })),
            ]) },
            inMenu('registers') && { label: menu('registers'), el: section(menu('registers'), [
              ...REGISTER_TABS.map((t) => ({ key: `registers:${t.key}`, label: t.label, onClick: () => onRegisterTab(t.key) })),
            ]) },
            /* ---- ONE DESTINATION, ONE MENU ROW ----------------------------
             * Each of these three sub-modules is a REAL button that opens its
             * dashboard (`onOpen`), and each also listed a child row called
             * "Dashboard" that opened exactly the same screen. Two rows, one
             * destination: measured in a browser, "General Ledger" and its own
             * "Dashboard" both answered the document title "General Ledger ·
             * Dashboard, Financials, Demo Regional Council", and the same on
             * Accounts Receivable and Accounts Payable. Those were the last
             * three duplicated titles in the product (WCAG 2.4.2 Page Titled,
             * Level A), out of 292 screens.
             *
             * The duplicate ROW is what goes, not the title. Giving the two
             * rows different titles would mean inventing a distinction that
             * does not exist: it is one screen, and the browser tab would then
             * say something different depending on which row you happened to
             * press. Removing the child row costs nothing, because the row that
             * remains is the sub-module's own name, it is already focusable and
             * already named, and it is the row a person reads as "go into
             * General Ledger".
             *
             * The `...X_TABS.map(` spread is deliberately left intact, and the
             * one row is dropped after it: db/staffnavtest.js asserts that these
             * menus are still built from the workspace's own exported tab list,
             * which is what stops the menu and the screen drifting apart. The
             * tab itself stays in that list because it is what names the screen
             * in the title bar. */
            inMenu('finance') && { label: menu('finance'), el: moduleSection(menu('finance'), [
              /* Build 52 (Changes v15): Financials has four folders of its own:
                 General Ledger, Budgeting, Financial Statements and GL Setup, as
                 FINANCE_FOLDERS in FinanceWorkspace says, beside AR and AP. */
              { sub: 'General Ledger', onOpen: () => onFinanceTab('dashboard'), items: [...[...FINANCE_TABS.map((t) => ({ key: `finance:${t.key}`, label: t.label, onClick: () => onFinanceTab(t.key) }))].filter((it) => it.key !== 'finance:dashboard' && financeFolderOf(it.key.slice(8)) === 'General Ledger'), { key: 'payments', label: 'Payment Transactions', onClick: () => onNav('payments') },
                /* The inbox here is for a finance officer who decides requests (journals,
                   write-offs) without working in People and Payroll, so it needs both this
                   group's own permission and the inbox's. Anybody else with the inbox has it
                   under People and Payroll, Approvals. */
                ...((can('finance.view') && can('approvals.view')) ? [{ key: 'approvals', label: 'Approvals Inbox', onClick: () => onNav('approvals') }] : [])] },
              ...Object.keys(FINANCE_FOLDERS).map((folder) => ({ sub: folder, keep: true, onOpen: () => onFinanceTab(FINANCE_FOLDERS[folder][0]), items: [...FINANCE_TABS.map((t) => ({ key: `finance:${t.key}`, label: t.label, onClick: () => onFinanceTab(t.key) }))].filter((it) => financeFolderOf(it.key.slice(8)) === folder) })),
              { sub: 'Accounts Receivable', onOpen: () => onArTab('dashboard'), items: [...AR_TABS.map((t) => ({ key: `ar:${t.key}`, label: t.label, onClick: () => onArTab(t.key) }))].filter((it) => it.key !== 'ar:dashboard') },
              { sub: 'Accounts Payable', onOpen: () => onApTab('dashboard'), items: [...AP_TABS.map((t) => ({ key: `ap:${t.key}`, label: t.label, onClick: () => onApTab(t.key) }))].filter((it) => it.key !== 'ap:dashboard') },
              ...(inMenu('costalloc') ? [{ sub: menu('costalloc') || 'Cost Allocation', keep: true, onOpen: () => onNav('costalloc'), items: costAllocItems }] : []),
            ]) },
            !inMenu('finance') && inMenu('costalloc') && { label: menu('costalloc'), el: section(menu('costalloc'), costAllocItems) },
            inMenu('procurement') && { label: menu('procurement'), el: section(menu('procurement'), [
              { key: 'procurement:dashboard', label: 'Procurement & Purchasing', onClick: () => onProcTab('dashboard') },
              { key: 'procurement:requisitions', label: 'Requisitions', onClick: () => onProcTab('requisitions') },
              { key: 'procurement:orders', label: 'Purchase Orders', onClick: () => onProcTab('orders') },
              { key: 'procurement:tenders', label: 'Tenders & Quotes', onClick: () => onProcTab('tenders') },
              { key: 'procurement:rfq', label: 'RFQ Evaluation', onClick: () => onProcTab('rfq') },
              { key: 'procurement:match', label: 'Match Invoices', onClick: () => onProcTab('match') },
              { key: 'procurement:panels', label: 'Panels and Quote Bands', onClick: () => onProcTab('panels') },
              { key: 'procurement:contracts', label: 'Contracts Register', onClick: () => onProcTab('contracts') },
              { key: 'procurement:kpis', label: 'Contract KPIs', onClick: () => onProcTab('kpis') },
              { key: 'procurement:claims', label: 'Expense Claims', onClick: () => onProcTab('claims') },
              { key: 'procurement:reports', label: 'Procurement Reports', onClick: () => onProcTab('reports') },
              { key: 'procurement:budget', label: 'Budget Availability', onClick: () => onProcTab('budget') },
              { key: 'procurement:orderemails', label: 'Order Emails and Receipts', onClick: () => onProcTab('orderemails') },
              /* The seventh tab. ProcurementWorkspace declares seven and renders
                 a Settings panel for the last of them; this list had six, so the
                 s55 tender threshold, the delegation limits and the rest of the
                 module's configuration were reachable only by opening Procurement
                 and noticing the tab strip inside. This is the one hand-written
                 nav list in the app rather than a map over the workspace's own
                 TABS, which is how it drifted. Offered on the group's own
                 procurement.view, like every other tab here: the Save button
                 inside the panel is already gated on procurement.approve. */
              { key: 'procurement:settings', label: 'Procurement Settings', onClick: () => onProcTab('settings') },
            ]) },
            inMenu('planning') && { label: menu('planning'), el: section(menu('planning'), [...PLAN_TABS.map((t) => ({ key: `plan:${t.key}`, label: t.label, onClick: () => onPlanTab(t.key) })), ...(canConfigureProperty ? [{ key: 'plan:fields', label: 'Configure Fields', onClick: onPlanFields }] : [])]) },
            inMenu('contributions') && { label: menu('contributions'), el: section(menu('contributions'), [...CONTRIB_TABS.map((t) => ({ key: `contrib:${t.key}`, label: t.label, onClick: () => onContribTab(t.key) }))]) },
            inMenu('permits') && { label: menu('permits'), el: section(menu('permits'), [
              ...permitRows,
              ...(canConfigureProperty ? [{ key: 'permits:fields', label: 'Configure Fields', onClick: onPermitFields }] : []),
            ]) },
            inMenu('parking') && { label: menu('parking'), el: section(menu('parking'), parkingRows) },
            inMenu('infringements') && { label: menu('infringements'), el: section(menu('infringements'), infRows) },
            inMenu('animals') && { label: menu('animals'), el: section(menu('animals'), animalRows) },
            inMenu('orders') && { label: menu('orders'), el: section(menu('orders'), orderRows) },
            inMenu('health') && { label: menu('health'), el: section(menu('health'), healthRows) },
            inMenu('poolfire') && { label: menu('poolfire'), el: section(menu('poolfire'), poolfireRows) },
            // Field inspections (13c): capture offline on a phone or tablet, and the office queue.
            inMenu('field') && { label: menu('field'), el: section(menu('field'), [
              { key: 'field', label: 'Field Inspections', onClick: () => onNav('field') },
              { key: 'fieldcaptures', label: 'Field Captures', onClick: () => onNav('fieldcaptures') },
            ]) },
            // All SEVEN tabs of the Fees workspace. Four of them (Charges, Fee
            // Structures, Venue Fee Wizard, Venue Fee Lines) used to be reachable
            // only by opening Fees and finding the tab strip inside, so they were
            // invisible to anyone using the menu to find their way around.
            // Charges sits second because it is the register a revenue officer
            // comes here for, and it is gated by nothing beyond the group's own
            // finance.view: the whole fees controller is @PermModule('finance'),
            // so GET /api/fees/charges needs finance.view and the Cancel action
            // inside the tab is already hidden without finance.edit.
            inMenu('fees') && { label: menu('fees'), el: section(menu('fees'), [
              { key: 'fees:catalogue', label: 'Fees', onClick: () => onFeesTab('catalogue') },
              { key: 'fees:charges', label: 'Charges', onClick: () => onFeesTab('charges') },
              { key: 'fees:modules', label: 'Fee Modules', onClick: () => onFeesTab('modules') },
              { key: 'fees:categories', label: 'Fee Categories', onClick: () => onFeesTab('categories') },
              { key: 'fees:structures', label: 'Fee Structures', onClick: () => onFeesTab('structures') },
              { key: 'fees:venuewizard', label: 'Venue Fee Wizard', onClick: () => onFeesTab('venuewizard') },
              { key: 'fees:venuelines', label: 'Venue Fee Lines', onClick: () => onFeesTab('venuelines') },
            ]) },
            inMenu('assets') && { label: menu('assets'), el: section(menu('assets'), [...ASSET_TABS.map((t) => ({ key: `assets:${t.key}`, label: t.label, onClick: () => onAssetTab(t.key) })), ...(canConfigureProperty ? [{ key: 'assets:fields', label: 'Configure Fields', onClick: onAssetFields }] : [])]) },
            inMenu('people') && { label: menu('people'), el: section(menu('people'), [...PEOPLE_TABS.map((t) => ({ key: `people:${t.key}`, label: t.label, onClick: () => onPeopleTab(t.key) }))]) },
            inMenu('servicerequests') && { label: menu('servicerequests'), el: section(menu('servicerequests'), [...SR_TABS.map((t) => ({ key: `sr:${t.key}`, label: t.label, onClick: () => onSrTab(t.key), offered: !t.perm || can(t.perm) }))].filter((r) => r.offered),
              inMenu('srstats') ? [{ sub: menu('srstats') || 'Service Request Statistics', items: srStatItems }] : []) },
            inMenu('councillorrequests') && { label: menu('councillorrequests'), el: section(menu('councillorrequests'), [...CR_TABS.map((t) => ({ key: `cr:${t.key}`, label: t.label, onClick: () => onCrTab(t.key) }))]) },
            inMenu('waste') && { label: menu('waste'), el: section(menu('waste'), [...WASTE_TABS.map((t) => ({ key: `waste:${t.key}`, label: t.label, onClick: () => onWasteTab(t.key) }))]) },
            /* DRIVING RANGE UNDER ITS OWN SUB HEADING (11 November, Changes for
               Claude v1: "All Driving Range items should be grouped under a sub
               heading called Driving Range"). */
            inMenu('venue') && { label: menu('venue'), el: section(menu('venue'), [
              ...VENUE_TABS.map((t) => ({ key: `venue:${t.key}`, label: t.label, onClick: () => onVenueTab(t.key) })),
            ], [{ sub: 'Driving Range', items: [
                { key: 'range:dashboard', label: 'Dashboard', onClick: () => onRangeTab('dashboard') },
                { key: 'range:board', label: 'Bay Board', onClick: () => onRangeTab('board') },
                { key: 'range:bookings', label: 'Bookings', onClick: () => onRangeTab('bookings') },
                { key: 'range:coaching', label: 'Coaching', onClick: () => onRangeTab('coaching') },
                { key: 'range:programs', label: 'Programs', onClick: () => onRangeTab('programs') },
                { key: 'range:households', label: 'Households', onClick: () => onRangeTab('households') },
                { key: 'range:vouchers', label: 'Vouchers', onClick: () => onRangeTab('vouchers') },
                { key: 'range:payments', label: 'Payments', onClick: () => onRangeTab('payments') },
                { key: 'range:closures', label: 'Closures', onClick: () => onRangeTab('closures') },
                { key: 'range:balls', label: 'Ball Accounts', onClick: () => onRangeTab('balls') },
                { key: 'range:bays', label: 'Bays', onClick: () => onRangeTab('bays') },
                { key: 'range:products', label: 'Products', onClick: () => onRangeTab('products') },
                { key: 'range:devices', label: 'Devices', onClick: () => onRangeTab('devices') },
                { key: 'range:notifications', label: 'Notifications', onClick: () => onRangeTab('notifications') },
                { key: 'range:config', label: 'Configuration', onClick: () => onRangeTab('config') },
            ] }]) },
            inMenu('kb') && { label: menu('kb'), el: section(menu('kb'), [...KB_TABS.map((t) => ({ key: `kb:${t.key}`, label: t.label, onClick: () => onKbTab(t.key) }))]) },
            // Build 41: IT Service Management, opened through openRoute so the Sidebar needs no new prop.
            inMenu('itsm') && { label: menu('itsm'), el: section(menu('itsm'), [...ITSM_TABS.map((t) => ({ key: `itsm:${t.key}`, label: t.label, onClick: () => openRoute({ nav: 'itsm', tab: t.key }) }))]) },
            inMenu('community') && { label: menu('community'), el: section(menu('community'), [...COMMUNITY_TABS.map((t) => ({ key: `community:${t.key}`, label: t.label, onClick: () => onCommTab(t.key) }))]) },
            // The governance module. `governance.view` is the door; the nine
            // permissions behind it decide what each screen offers, and the
            // screens ask the server for that rather than reading the token.
            inMenu('governance') && { label: menu('governance'), el: section(menu('governance'), [...GOVERNANCE_TABS.map((t) => ({ key: `governance:${t.key}`, label: t.label, onClick: () => onGovTab(t.key) }))]) },
            // Process mapping. `process.view` is the door; publishing, reviewing,
            // running and retiring are separate grants the screens are handed.
            inMenu('processmap') && { label: menu('processmap'), el: section(menu('processmap'), [...PROCESS_TABS.map((t) => ({ key: `processmap:${t.key}`, label: t.label, onClick: () => onPmapTab(t.key) }))]) },
            // Push Credentials sits here rather than under Administration
            // because it is where push and notification administration already
            // lives, and because its permission is the notifications module's:
            // PushAdminController is @PermModule('notifications'), so reading is
            // notifications.view and saving notifications.edit. Putting it in
            // the Administration group instead would have gated it on a
            // permission that group does not admit, which is a menu item nobody
            // holding the right permission could reach.
            inMenu('notifications') && { label: menu('notifications'), el: section(menu('notifications'), [
              ...NOTIFICATION_TABS.map((t) => ({ key: `notifications:${t.key}`, label: t.label, onClick: () => onNotifTab(t.key) })),
            ]) },
            /* Utilities, Registry & Enterprises (14 November, renamed 15
               November): the everyday screens first (one per group of
               services), the billing runs under Processing and the catalogue
               under Setup and Maintenance, said here rather than guessed. */
            inMenu('councilsvc') && { label: menu('councilsvc'), el: section(menu('councilsvc'),
              COUNCIL_SERVICE_TABS.filter((t) => ['dashboard', 'utilities', 'registry', 'enterprises', 'records', 'due'].includes(t.key)).map((t) => ({ key: `councilsvc:${t.key}`, label: t.label, onClick: () => onCsvcTab(t.key) })),
              [
                /* 29 (20 November): the registers and the enterprises' own
                   screens in two folders, so the six everyday screens are not
                   lost in a list of thirty-one. */
                { sub: 'Registers', closed: true, items: ['licences', 'photocards', 'vehicles', 'mvdue', 'biznames', 'liquor', 'wcemployers', 'wcclaims', 'wcdue', 'titles', 'dealings', 'searches'].map((k) => COUNCIL_SERVICE_TABS.find((t) => t.key === k)!).map((t) => ({ key: `councilsvc:${t.key}`, label: t.label, onClick: () => onCsvcTab(t.key) })) },
                { sub: 'Enterprise Operations', closed: true, items: ['bonded', 'timber', 'entaccounts', 'entorders', 'lighterage', 'airport', 'radio'].map((k) => COUNCIL_SERVICE_TABS.find((t) => t.key === k)!).map((t) => ({ key: `councilsvc:${t.key}`, label: t.label, onClick: () => onCsvcTab(t.key) })) },
                { sub: 'Processing', closed: true, items: COUNCIL_SERVICE_TABS.filter((t) => t.key === 'runs').map((t) => ({ key: `councilsvc:${t.key}`, label: t.label, onClick: () => onCsvcTab(t.key) })) },
                { sub: 'Setup and Maintenance', closed: true, items: COUNCIL_SERVICE_TABS.filter((t) => ['types', 'packs', 'ltfees', 'plates', 'mvfees', 'dlfees', 'regfees', 'wcrates', 'entprices', 'entrates'].includes(t.key)).map((t) => ({ key: `councilsvc:${t.key}`, label: t.label, onClick: () => onCsvcTab(t.key) })) },
              ]) },
            inMenu('appointments') && { label: menu('appointments'), el: section(menu('appointments'), [...APPOINTMENT_TABS.map((t) => ({ key: `appointments:${t.key}`, label: t.label, onClick: () => onApptTab(t.key) }))]) },
            // Opening a published form runs the low-code RUNTIME, which the API
            // gates on `lowcode.run` (LowcodeRuntimeController). Designing one is
            // a different, higher permission — that is Form Builder above.
            /* FORMS (18 November): the council's own forms, filled in and reviewed
               (lowcode.run), and the Form Builder that designs them (lowcode.view),
               under one heading. */
            (inMenu('forms') || (can('lowcode.view') && modOn('screens'))) && { label: menu('forms'), el: section(menu('forms'), [
              ...(can('lowcode.run') && modOn('forms') ? [{ key: 'forms', label: 'Forms', onClick: () => onNav('forms') }] : []),
              ...(can('lowcode.view') && modOn('screens') ? [{ key: 'screens', label: 'Form Builder', onClick: () => onNav('screens') }] : []),
            ]) },
            /* The Query Builder is drawn inside Reporting (11 November): see the
               Reporting section below. */
            // Reports runs PUBLISHED METADATA QUERIES — arbitrary allow-listed
            // reads across the database, which is exactly the kind of thing that
            // should not be offered to every login. It had no gate at all. The
            // low-code query runtime is gaining a server-side permission check;
            // `lowcode.run` is the matching client half (the SERVER one is what
            // actually protects the data — this only stops the UI offering a
            // screen that will refuse to load).
            /* REPORTING (11 November, Changes for Claude v1): the reports and the
               Query Builder that designs them, under one heading. Each row keeps
               its own gate: running a report is lowcode.run, designing one is
               lowcode.view. */
            inMenu('reports') && { label: menu('reports'), el: section(menu('reports'), [
              ...(can('lowcode.run') ? [{ key: 'reports', label: 'Reports', onClick: () => onNav('reports') }] : []),
              // Build 34 (item 27): exports waiting for approval, and the approved ones to download.
              { key: 'exportrequests', label: 'Export Requests', onClick: () => onNav('exportrequests') },
              ...(can('lowcode.view') && modOn('querybuilder') ? [{ key: 'querybuilder', label: 'Query Builder', onClick: () => onNav('querybuilder') }] : []),
            ]) },
            inMenu('navdesigner') && { label: menu('navdesigner'), el: section(menu('navdesigner'), [{ key: 'navdesigner', label: menu('navdesigner'), onClick: () => onNav('navdesigner') }]) },
            !inMenu('servicerequests') && inMenu('srstats') && { label: menu('srstats'), el: section(menu('srstats'), srStatItems) },
            /* Build 59: Streets and Suburbs are folders under Properties; a heading of their own only for an officer without Properties. */
            !inMenu('property') && inMenu('streets') && { label: menu('streets'), el: section(menu('streets'), streetItems) },
            !inMenu('property') && inMenu('suburbs') && { label: menu('suburbs'), el: section(menu('suburbs'), suburbItems) },
            // `migration.run` belongs in this list because "Set Up Your Council"
            // below is gated on it and on nothing else. Without it the GROUP was
            // hidden from the one person that permission exists for: a cutover
            // officer holding finance.view + migration.run — the role
            // db/offsectest.js builds and calls "the person a council actually
            // gives this to" — signed in, was allowed by the API to open every
            // migration route, and found no Administration menu at all, so the
            // wizard was unreachable. The item's own gate was right; the group
            // above it quietly overruled it. And this app has no URL routing, so
            // there is no deep link to fall back on. A permission that grants
            // nothing reachable is not a permission.
            /* INFORMATION MANAGEMENT (11 November, Changes for Claude v1: "All
               records, classification, disposal, edrms, retention etc. document
               management related items should sit under its own Information
               Management module menu outside of Administration menu"). Every
               row keeps the gate it had under Administration. */
            inMenu('infomgmt') && { label: menu('infomgmt'), el: section(menu('infomgmt'), [
              ...(can('admin.config') ? [
                { key: 'recordsclass', label: 'Records & Classification', onClick: () => onNav('recordsclass') },
                { key: 'disposal', label: 'Disposal Authorities', onClick: () => onNav('disposal') },
              ] : []),
              ...(can('disposal.view') ? [
                // Reads on Records Mapping are `disposal.view`, so the Records
                // Manager — the person whose work list the unmapped count IS —
                // can see it without holding the keys to the machine. Saving a
                // mapping still needs admin.config; see
                // apps/api/src/disposal/type-mapping.controller.ts.
                { key: 'recordsmapping', label: 'Records Mapping', onClick: () => onNav('recordsmapping') },
                { key: 'disposalruns', label: screenMenuLabel('infomgmt', 'Disposal & Holds'), onClick: () => onNav('disposalruns') },
              ] : []),
              // The EDRMS drop folder is the list that answers "where is that
              // document"; its reads are on either permission. It is also listed
              // under Administration, Integrations, with the outside systems.
              ...(can('disposal.view') || can('admin.config')
                ? [{ key: 'edrmsdrop', label: 'EDRMS Drop Folder', onClick: () => onNav('edrmsdrop') }] : []),
              // Export for EDRMS needs BOTH permissions, because the API needs
              // both: it decrypts and writes out the whole corpus, which is a
              // bypass of every per-record permission and of encryption at rest.
              // A cutover officer holding migration.run for a fortnight is not
              // being given that, so they are not offered it either.
              ...(can('migration.run') && can('admin.config')
                ? [{ key: 'recordsexport', label: 'Export for EDRMS', onClick: () => onNav('recordsexport') }] : []),
              // The legacy archive. Offered to every officer who reaches this
              // section: what each one sees in it is decided record by record by
              // the module it came from.
              { key: 'legacyarchive', label: screenMenuLabel('infomgmt', 'Legacy Archive'), onClick: () => onNav('legacyarchive') },
            ]) },
            inMenu('admin') && { label: menu('admin'), el: section(menu('admin'), [
              ...(can('admin.users') ? [{ key: 'users', label: screenMenuLabel('admin', 'Users & Roles'), onClick: () => onNav('users') }] : []),
              // Build 33 (CRM compliance pack item 18): carry configuration from test to production.
              ...(can('admin.config') ? [{ key: 'configtransfer', label: 'Configuration Promotion', onClick: () => onNav('configtransfer') }] : []),
              // Build 34 (items 24 to 27): classification, malware scanning and export approval.
              ...(can('admin.config') ? [{ key: 'securitysettings', label: 'Security Settings', onClick: () => onNav('securitysettings') }] : []),
              // Encryption & Attachment Storage. `admin.users` is the API's own
              // gate on all eight routes it calls, and it is already in this
              // group's guard above, so granting it grants something reachable.
              // It is not admin.health: "is it working" is a status question a
              // duty officer can be given, whereas this page can rotate the key
              // that everything is sealed under.
              ...(can('admin.users') ? [{ key: 'encryption', label: screenMenuLabel('admin', 'Encryption & Storage'), onClick: () => onNav('encryption') }] : []),
              // The audit trail, on its own permission so the seeded Auditor role
              // reaches it without being given anything that changes the system.
              ...(can('audit.view') ? [{ key: 'audittrail', label: screenMenuLabel('admin', 'Audit Trail'), onClick: () => onNav('audittrail') }] : []),
              // "Set Up Your Council" is the migration wizard, and EVERY load
              // step on it requires `migration.run` (MigrationController). It was
              // nav-gated on admin.config alone, so a configuration administrator
              // could walk the whole wizard, map their columns, press Load and
              // only then be told no. Gating the NAV ENTRY is the right half to
              // fix: the wizard has no purpose other than loading data, so a
              // walkable-but-unfinishable version of it is worse than no menu
              // item. (The Load buttons are gated too — see MigrationWizard —
              // because the screen is still reachable from a saved deep link.)
              ...(can('migration.run') ? [{ key: 'setup', label: 'Set Up Your Council', onClick: () => onNav('setup') }] : []),
              // The EDRMS drop folder is offered on EITHER permission, because
              // its reads are (EdrmsController.requireRead). It is the list that
              // answers "where is that document", and a records officer holds
              // disposal.view and deliberately not admin.config — putting the one
              // work list that matters behind the one permission the person who
              // has to work it does not have is the mistake Records Mapping
              // already documents. Every control that CHANGES something is gated
              // inside the screen on the admin.config + migration.run pair.
              ...((can('admin.config') || canConfigureCouncilDefaults) ? [
                { key: 'councilidentity', label: 'Council Identity', onClick: () => onNav('councilidentity') },
              ] : []),
              /* The four configuration screens whose endpoints belong to the
                 PROPERTY module rather than to admin.config, and Council Details,
                 which is the same story one tier up. See canConfigureProperty. */
              ...(canConfigureProperty ? [
                { key: 'numbering', label: 'Number Formats', onClick: () => onNav('numbering') },
                { key: 'attributes', label: 'Property Attributes', onClick: () => onNav('attributes') },
                { key: 'doctemplates', label: screenMenuLabel('admin', 'Document Templates'), onClick: () => onNav('doctemplates') },
              ] : []),
              /* Build 60 (Changes v20): Council Details is now the Location defaults of
                 Council Identity, so it has no menu entry of its own. */
              ...(can('admin.config') ? [
                { key: 'publicholidays', label: 'Public Holidays', onClick: () => onNav('publicholidays') },
                { key: 'languages', label: 'Languages', onClick: () => onNav('languages') },
                { key: 'reminders', label: 'Reminders', onClick: () => onNav('reminders') },
                { key: 'modules', label: 'Modules', onClick: () => onNav('modules') },
                { key: 'menulayout', label: 'Menu Layout', onClick: () => onNav('menulayout') },
                { key: 'residentapp', label: 'Resident App', onClick: () => onNav('residentapp') },
              ] : []),
            ], [{
              /* Build 60 (Changes v20): "move the Backup, System Health and Restore menu items
                 under one Folder within the Administration lefthand menu and call it System
                 Health and Maintenance." Each keeps the permission it had: System Health its own
                 so an IT contact or duty officer can be told "is it working?" without being able
                 to change the configuration; Backups the same; Restore needs admin.config. */
              sub: 'System Health and Maintenance', items: [
                ...(can('admin.health') ? [{ key: 'systemhealth', label: 'System Health', onClick: () => onNav('systemhealth') }] : []),
                ...(can('admin.health') ? [{ key: 'backups', label: 'Backups', onClick: () => onNav('backups') }] : []),
                ...(can('admin.config') ? [{ key: 'restore', label: 'Restore', onClick: () => onNav('restore') }] : []),
                ...(can('admin.config') ? [{ key: 'refreshtest', label: 'Refresh Test from Live', onClick: () => onNav('refreshtest') }] : []),
              ],
            }, {
              /* EVERY OUTSIDE SYSTEM UNDER ONE HEADING (7 November). The overview
                 lists all of them with whether each is on, and sets up the ones
                 whose settings are a panel of their own; the screens that were
                 separate rows (API clients, maps and GIS, payment gateways, push
                 credentials) sit here beside it. Each keeps the gate it had. */
              sub: 'Integrations', items: [
                ...(can('admin.config') ? [{ key: 'integrations', label: 'All Integrations', onClick: () => onNav('integrations') }] : []),
                ...(can('admin.users') ? [{ key: 'integration', label: 'API Clients & Webhooks', onClick: () => onNav('integration') }] : []),
                ...(canConfigureProperty ? [{ key: 'gis', label: 'Maps, GIS, SMS & Microsoft 365', onClick: () => onNav('gis') }] : []),
                ...(can('admin.config') ? [{ key: 'paygateways', label: 'Payment Gateways', onClick: () => onNav('paygateways') }] : []),
                ...(can('planning.view') ? [{ key: 'technologyone', label: 'TechnologyOne', onClick: () => onNav('technologyone') }] : []),
                ...(can('notifications.view') ? [{ key: 'pushcredentials', label: 'Push Credentials', onClick: () => onNav('pushcredentials') }] : []),
                /* The EDRMS drop folder is a connection to the council's records
                   system, so it sits with the other outside systems (10 November). */
                ...(can('disposal.view') || can('admin.config')
                  ? [{ key: 'edrmsdrop:integrations', label: 'EDRMS Drop Folder', onClick: () => onNav('edrmsdrop') }] : []),
              ],
            }]) },
          ];
          /* THE COUNCIL'S OWN ORDER, NAMES AND HIDDEN HEADINGS (11 November):
             a heading the administrator placed comes in that order, the rest
             follow A to Z by the name shown. */
          return (secs.filter(Boolean) as Array<{ label: string; el: any }>)
            .filter((x) => !sectionLayout(x.label).hidden || searching)
            .sort((a, b) => {
              const oa = sectionLayout(a.label).order, ob = sectionLayout(b.label).order;
              if (oa != null || ob != null) return (oa ?? 9999) - (ob ?? 9999) || disp(a.label).localeCompare(disp(b.label));
              return disp(a.label).localeCompare(disp(b.label));
            })
            .map((x) => x.el);
  })();
  const favouritesEl = favouritesBlock();
  return (
    /* =======================================================================
       THE MENU CUT OFF AT THE TOP AND AT THE BOTTOM. THIS IS THE LAYOUT.
       =======================================================================
       The sidebar is a NON-SCROLLING flex column of exactly two parts: a
       bounded header, and the menu list which takes everything else.

       ---- What was wrong ---------------------------------------------------
       There used to be THREE parts, and the middle one — the only part anybody
       navigates with — got what the other two left over:

         header  216px measured  logo, the council's name in caps on its own
                                 line, a 66px avatar disc, "Hi <name>", the
                                 role, and the search box, all stacked
         list    flex: 1         the actual menu
         footer  ~83px           a pinned strip holding three links

       On a 1366x768 laptop — the machine a council customer-service desk
       actually has — that left the list 469 of 768 pixels. The menu therefore
       began 216px down the sidebar and stopped 83px short of the bottom of the
       window, with its scrollbar floating in the middle of a full-height teal
       column: "the left hand menu cuts off the top and the bottom", which is
       exactly what it looked like and exactly what it was.

       ---- What holds it right now ------------------------------------------
       • The header is bounded and compact (~130px, and less on a council with
         no logo file): ONE line for whose council this is, ONE row for who you
         are — which is also the button that holds Change password / My
         security / Sign out, see AccountMenu — and the search box.
       • NOTHING is pinned below the list. `flex: 1; minHeight: 0` on the list
         means it takes every remaining pixel and its scroll region ends at the
         bottom edge of the window. `minHeight: 0` is the load-bearing half:
         without it a flex child refuses to shrink below its content and grows
         straight through the bottom of the nav instead of scrolling.
       • The scroll stays on the LIST, never on the <nav>. When it was the other
         way round the header was `position: sticky` over a scrolling menu, so a
         row you scrolled — or TABBED — past went underneath it and was
         completely hidden: measured at zero visible pixels, which is WCAG
         2.4.11 Focus Not Obscured (AA in 2.2) and left 69 rows failing 2.5.8
         Target Size for being covered. A non-scrolling nav cannot do that.

       `--lg-chrome-top` is a hook, not a feature: it is 0 unless something
       above the app shell (a "TEST ENVIRONMENT" banner, say) sets it, and then
       the sidebar sits under that band instead of hanging 100vh off the top of
       a document that is now taller than the window. Nothing sets it today and
       the arithmetic collapses to `100vh` / `top: 0`. */
    <nav className="lg-sidebar lg-text-white lg-shrink-0 lg-flex lg-col lg-app__nav-i29" id="lg-sidebar" aria-label="Main menu">
      <header className="lg-shrink-0 lg-app__header-i30">
        {/* Whose system this is — kept, and kept to one line.
            The menu carried no name and no mark at all, so the only thing
            telling a staff member which council's system they had open was the
            data on screen — and an officer who works across a shared services
            arrangement has two of these open at once. That is why this line
            survived the header being cut down: it is the one thing in the old
            header that answered a question you cannot answer any other way.
            The logo renders only when brand.json names a file (CouncilLogo
            returns null otherwise, so this whole line is 0px on a council with
            no logo); the name is always drawn, falling back to the product
            name. `aria-hidden` because the <nav> already announces itself as
            "Main menu" and this is a heading for the eye. */}
        {/* The council's logo replaces its code when one is uploaded on Council
            Identity (11 November); otherwise the short name, as before. */}
        <div aria-hidden="true" className="lg-flex lg-items-center lg-gap-2 lg-app__div-i31">
          <SidebarCouncilMark fallback={councilShort} />
        </div>
        {/* WHICH SYSTEM THIS IS, SAID OUT LOUD, IN BOTH DIRECTIONS.
            Directly under the council's name and above the account button,
            because "whose council is this" and "which copy of it is this" are
            the same question asked twice and get answered in the same glance.
            It is permanent, visible without scrolling, cannot be dismissed, is
            behind no hover and no menu, and is not interactive, so it never
            takes focus and never enters the tab order.
              It is NOT the pink band and does not replace it: a non-production
            install still gets the full-width alert across every screen. This is
            the quiet half, and its whole point is that production says
            "Production environment" rather than saying nothing, because an
            absence cannot be told apart from a band that failed to load. See
            EnvironmentChip.tsx, which explains every state, including the two
            that must never be reported as production. */}
        {/* (Changes v3, 12 November) Production is said quietly at the foot of
            the menu, beside the build number. Every other state (test,
            training, unknown, a mismatch) stays up here, where it cannot be
            missed, as well as raising its band. */}
        {envChip.state !== 'production' && envChip.state !== 'checking' && <ChipView chip={envChip} className="lg-pt-0 lg-pl-1 lg-pr-1 lg-pb-2" />}
        {/* Who you are, and the account actions that used to be pinned across
            the bottom of the menu. */}
        <AccountMenu me={me} onChangePw={onChangePw} onMySecurity={() => onNav('mysecurity')} onManuals={() => setManualsOpen(true)} onSignOut={onSignOut} />
        {manualsOpen && <UserManuals onClose={() => setManualsOpen(false)} />}
        {/* The one search box. It searches RECORDS as well as the menu, and the
            menu list below still filters on the same term — see GlobalSearch. */}
        <GlobalSearch q={q} setQ={setQ} can={can} openRoute={openRoute}
          onOpenCustomer={onOpenCustomer} onOpenProperty={onOpenProperty} onOpenRequest={onOpenRequest} />
        {/* Ask iConcierge, the staff assistant (12 November). */}
        <button type="button" className="lg-nav-assist" onClick={() => setAssistOpen(true)} aria-expanded={assistOpen}>
          <span aria-hidden="true">✦</span> Ask iConcierge
        </button>
        <StaffAssistant open={assistOpen} onClose={() => setAssistOpen(false)} />
      </header>
      {/* The scrolling region — everything the header does not use, ending at
          the bottom edge of the window. `minHeight: 0` is what lets a flex child
          actually shrink and scroll instead of growing past its parent, and the
          10px of bottom padding is INSIDE the scroll box, so the last row is
          still fully reachable rather than sitting under a pinned strip. */}
      <div className="lg-navlist lg-flex-1 lg-app__div-i33">
        <div className="lg-app__div-i34">
          <button className={`lg-nav-item lg-flex lg-items-center lg-gap-2 lg-w-full lg-text-left lg-pointer lg-fs-base lg-fw-700 lg-text-white lg-app__button-i35 ${(activeKey === 'home') ? 'lg-app__button-i35--v1a' : 'lg-app__button-i35--v1b'}`} onClick={() => onNav('home')}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 11l9-8 9 8" /><path d="M5 10v10h14V10" /></svg>Home</button>
          <button className={`lg-nav-item lg-flex lg-items-center lg-gap-2 lg-w-full lg-text-left lg-pointer lg-fs-base lg-fw-700 lg-text-white lg-app__button-i35 ${(activeKey === 'myworkspace') ? 'lg-app__button-i36--v1a' : 'lg-app__button-i36--v1b'}`} onClick={() => onNav('myworkspace')}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="8" r="4" /><path d="M4 21c0-4 4-6 8-6s8 2 8 6" /></svg>My Workspace</button>
          {/* COLLAPSE ALL (11 November, Changes for Claude v1). One press closes
              every heading, so a long menu goes back to its list of modules. */}
          <div className="lg-nav-tools">
            <button type="button" className="lg-nav-tool" onClick={collapseAll} title="Close every heading in the menu">Collapse all</button>
          </div>
        </div>
        {favouritesEl}
        {sectionEls}
        {/* Administrator-defined menu items were rendered for EVERY user with no
            filter at all. An item of type `screen` or `query` opens the low-code
            runtime — a published metadata form or an allow-listed query over the
            database — which the API gates on `lowcode.run`. A `url` item is
            only a hyperlink and needs nothing.
            (The server-side gate on the runtime endpoints is what actually
            protects the data; this is the matching client half.) */}
        {customNav.map((sec) => {
          const items = sec.items.filter((it) => it.targetType === 'url' || can('lowcode.run'));
          if (!items.length) return null;
          return section(sec.section, items.map((it) => ({ key: 'custom:' + (it.id || it.label), label: it.label, onClick: () => onOpenCustom(it) })));
        })}
        {searching && drawn.current === 0 && <div className="lg-fs-md lg-app__div-i37">No menu items match “{q}”.</div>}
        {/* The copyright line, at the foot of the menu (11 November). Inside the
            scrolling list rather than pinned under it, so it never takes room
            from the menu; Council Identity sets the words. */}
        {/* Centred, the year always this year, and "Powered by iConciergeCRM"
            unless the council turns it off on Council Identity (Changes v3). */}
        <div className="lg-nav-copyright">
          <div className="lg-nav-copyright__line">{menuCopyright}</div>
          {menuPoweredBy && (
            <div className="lg-nav-powered">
              <span className="lg-nav-powered__by">Powered by</span>
              {/* The product's logo as a picture rather than typed words (14
                  November, Changes for Claude v4). public/brand holds the file,
                  so BTC's own artwork replaces it by replacing that one file. */}
              <img className="lg-nav-powered__logo" src="/brand/iconciergecrm-white.svg" alt="iConciergeCRM" />
            </div>
          )}
          {/* Production, said quietly beside the build (Gloria chose this place, 12 November). */}
          <div className="lg-nav-copyright__build">
            {(envChip.state === 'production' || envChip.state === 'checking') && <EnvironmentChip className="lg-nav-env" />}
            {serverBuild && <span>Build {serverBuild}</span>}
          </div>
        </div>
      </div>
      {/* Nothing goes here. A pinned block below the list is the second half of
          "cuts off at the top and the bottom" — see the note on the <nav>. The
          three account controls that used to live here are in AccountMenu, in
          the header, reachable without scrolling. */}
    </nav>
  );
}
