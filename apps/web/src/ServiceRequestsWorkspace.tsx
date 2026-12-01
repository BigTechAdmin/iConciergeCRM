import { IntegrationPointer } from './IntegrationPointer';
import { Check } from './FormRow';
import { RichText } from './KbWorkspace';
import { Drawer } from './Drawer';
import { AiGovernanceCard } from './AiGovernance';
import { ChoiceList, choicesFromCsv, choicesToCsv } from './ChoiceList';
import { ContentManagerDocuments } from './ContentManagerDocuments';
import { FloatList } from './FloatList';
import { useEffect, useId, useRef, useState } from 'react';
import { api, auth, type SrTypeBulkField, type SrTypeBulkResult, type SrTypeBulkValue } from './api';
import { PURPLE, brandHex, MUT, fmtDate, fmtDateTime, fmtMoney, useFlash, StatusChip, cssVars, cssPx } from './ui';
import { useDialog, useDialogForm, RequiredMark, useConfirm } from './Dialog';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, GridCol, GridAction, emptyState } from './DataGrid';
import { CustomerTypeahead } from './CustomerTypeahead';
import { useCustomerOpener } from './CustomerDrawers';
import { TypeMappingPanel } from './RecordsMapping';
import { RecordSentencePanel } from './RecordSentence';
import { ScreenTabs, TabBadge, Lead } from './ScreenTabs';
import { OtherAuthorities, ReferDialog, ReferralPanel, ReferralSendList, SendOnDialog } from './OtherAuthorities';
import { FileDocuments } from './FileDocuments';
import { AssistantHandoffs, EmailIn, EmailReply, Surveys, SurveyPanel } from './CrmScreens3';
import { ComplaintsWorkspace, LetterTemplates, SendLetter, ServiceLevelsAdmin, SlaPanel, WhoViewed } from './CrmScreens';
import { SigningRegister } from './Signing45';
import { AiFeatures, SmartSearch, SuggestedReply, TriageQueue } from './CrmScreens2';
import { ContactCentre } from './ContactCentre';
import { CappedRegisterNotice, RegisterCountLine, countUnavailable, type CountState } from './CappedRegisterNotice';
import { Wizard, WizStep } from './Wizard';
import { StatPanel, Donut, DateRange, ShortcutGrid, DASH_CAT, defaultRange, fmtRange, Range, DIcon,
  KpiTiles, AreaTrend, DashCard, DashTwoCol, SERIES, type KpiTile, type TrendSeries,
  BarList, ChartTable, STATUS, fmtInt, type BarRow, type Slice } from './DashKit';
import { PasswordInput } from './PasswordInput';
import { DateInput } from './DateInput';
import './styles/screens/batch2.css';

/* Service Requests / CRM — the whole module: dashboard, searchable list with a
 * per-row action menu, kanban board, create/edit + rich detail with workflow,
 * request-type catalogue, ratings, and the statistics breakdowns. Linked to the
 * customer and property modules throughout. */

import { RequestWorkflowPanel, RuleEditor, TeamsAndAssignment, LocationRouting, StaffInbox, RejectionReport } from './SrWorkflowPanels';
import { FieldServicePanel } from './SecurityControls';
import { RelatedPanel, AutoMessagesControl, BreachReasonFields, BreachPanel, MentionBox, SocialConversation, SocialChannelsAdmin, type BreachValue } from './SrRelatedPanels';
export const SR_TABS: Array<{ key: string; label: string; perm?: string }> = [
  { key: 'dashboard', label: 'Dashboard' },
  { key: 'create', label: 'Create' },
  { key: 'search', label: 'Search' },
  { key: 'kanban', label: 'Kanban Board' },
  { key: 'my-open', label: 'My Open Service Requests' },
  { key: 'my-requests', label: 'My Requests' },
  { key: 'my-team', label: "My Team's Requests" },
  { key: 'drafts', label: 'Draft Requests' },
  { key: 'group', label: 'Group Requests' },
  { key: 'created-by-me', label: 'Requests Created By Me' },
  { key: 'created-by-staff', label: 'Requests Created By All Staff' },
  { key: 'created-by-customers', label: 'Requests Created By Customers' },
  // "Requests Submitted By Staff" used to sit here as a fourth entry. It
  // resolved to scope 'submitted-by-staff', which SrService treats identically
  // to 'created-by-staff' (`lodged_by='staff'` — same WHERE clause, same rows),
  // so the menu offered two differently-named links to one list. One name for
  // one list; the scope is still accepted by the API for any saved link.
  { key: 'possible-claims', label: 'Possible Claims' },
  { key: 'possible-hazards', label: 'Possible Hazards' },
  { key: 'types', label: 'Manage Request Types' },
  { key: 'workflows', label: 'Manage Workflows' },
  /* Build 32 (CRM compliance pack items 7 to 9). */
  { key: 'assignment', label: 'Teams and Assignment' },
  { key: 'routing', label: 'Location Routing' },
  /* Build 33 (CRM compliance pack item 16). */
  { key: 'channels', label: 'Social Media Channels' },
  { key: 'ratings', label: 'Requests Ratings' },
  { key: 'ai-settings', label: 'AI Intake Settings' },
  /* The other organisations that own things in this council's area, and which of
     the council's own request types belong to them. Beside the catalogue tabs
     because that is what it is — the half of the catalogue that is somebody
     else's — and not under Administration, because the people who know that a
     water main here is Sydney Water are the customer service staff who work in
     this module every day. */
  { key: 'authorities', label: 'Other Authorities' },
  /* CRM-02, CRM-03, CRM-05. Complaints and feedback are a register of their
     own (not a request type); they sit in this module because the people who
     handle them are the customer service staff who work here every day. */
  { key: 'complaints', label: 'Complaints and Feedback', perm: 'complaints.view' },
  /* CRM-06 and CRM-07. */
  { key: 'smart-search', label: 'Search by Meaning' },
  { key: 'triage', label: 'Triage Queue' },
  /* CRM-01. */
  { key: 'contact-centre', label: 'Contact Centre' },
  /* CRM-10. */
  { key: 'surveys', label: 'Customer Surveys' },
  /* CRM-09. */
  { key: 'email-in', label: 'Email In' },
  /* CRM-15. */
  { key: 'assistant-handoffs', label: 'Assistant Handoffs' },
  { key: 'service-levels', label: 'Service Levels and Escalation' },
  { key: 'letter-templates', label: 'Correspondence Templates', perm: 'correspondence.view' },
];
// Councillor Requests reuse the Service Requests workspace (kind='councillor').
// The nav is a focused subset — the areas the recordings exercise: dashboard,
// create, search, my-open, and the councillor request-type catalogue.
export const CR_TABS: Array<{ key: string; label: string }> = [
  { key: 'dashboard', label: 'Dashboard' },
  { key: 'create', label: 'Create' },
  { key: 'search', label: 'Search Councillor Requests' },
  { key: 'my-open', label: 'My Open Councillor Requests' },
  { key: 'my-requests', label: 'My Requests' },
  { key: 'created-by-me', label: 'Requests Created By Me' },
  { key: 'my-team', label: "My Team's Requests" },
  { key: 'types', label: 'Manage Councillor Request Types' },
];

export const SR_STAT_TABS: Array<{ key: string; label: string }> = [
  /* Build 48: the levels of the Org Structure (People & Payroll). */
  { key: 'bd-division', label: 'Breakdown by Directorate' },
  { key: 'bd-department', label: 'Breakdown by Department' },
  { key: 'bd-section', label: 'Breakdown by Section' },
  { key: 'bd-type', label: 'Breakdown by Request Type' },
  { key: 'monthly-bar', label: 'Monthly Request Types Bar Chart' },
  { key: 'reporting', label: 'Service Request Reporting' },
  { key: 'service-standards', label: 'Service Standards Reporting' },
  { key: 'rejections', label: 'Rejected Assignments' },
];

const ALL = [...SR_TABS, ...SR_STAT_TABS];

const SR_SCOPE_LABELS: Record<string, string> = {
  open: 'Currently Open Requests', overdue: 'Overdue Requests', 'nearly-due': 'Requests Nearly Due', finalised: 'Finalised Requests',
  // Opened by the dashboard's tiles. Each one is the same rule as the counter
  // behind the tile, so the list a tile opens always holds the number it showed.
  'due-this-week': 'Requests Due This Week', 'in-progress': 'Requests In Progress',
  'not-started': 'Requests Not Started',
  'age-0-7': 'Open Requests Received in the Last 7 Days', 'age-7-14': 'Open Requests Received 7 to 14 Days Ago',
  'age-15-30': 'Open Requests Received 15 to 30 Days Ago', 'age-30-plus': 'Open Requests Older Than 30 Days',
};
export function ServiceRequestsWorkspace({ tab = 'dashboard', canEdit = true, canSla = true, canAdmin = true, kind = 'service', can = () => false, onOpenCustomer: openCustomerElsewhere, onCreateCustomer, onSearchCustomers }: { tab?: string; canEdit?: boolean; canSla?: boolean; canAdmin?: boolean; kind?: string; can?: (p: string) => boolean; onOpenCustomer?: (id: string) => void; onCreateCustomer?: () => void; onSearchCustomers?: () => void }) {
  /* THE CUSTOMER OPENS BESIDE THE REQUEST, NOT INSTEAD OF IT (13 November
     staff testing). The shell's opener moves the whole screen to Customers,
     so the request list underneath was gone once the customer was closed. A
     customer drawer of this workspace's own opens on top and closes back to
     the list. The shell's opener is kept for anyone without customers.view
     rights here, where the local one is null. */
  const { openCustomer: openCustomerHere, customerDrawer } = useCustomerOpener();
  const onOpenCustomer = openCustomerHere || openCustomerElsewhere;
  /* ---- THE TAB, AND ONE REQUEST IT MAY NAME ----------------------------
     The dashboard on the HOME page is a different mount of the same component,
     and it reaches this workspace through the app shell's `onOpen(nav, tab)`,
     which carries a tab name and nothing else. So a request the board wants
     opened travels as `overdue#<id>`: the scope before the hash is an ordinary
     tab, and the id after it is handed to the list to open. Threading a second
     argument through the shell instead would have changed the signature every
     module's dashboard uses, for one link. */
  const [t, setT] = useState(() => String(tab || 'dashboard').split('#')[0]);
  // One request the dashboard asked to open, cleared once the list has opened it.
  const [openId, setOpenId] = useState<string | null>(() => String(tab || '').split('#')[1] || null);
  // Councillor Requests reuse this whole workspace, scoped to kind='councillor':
  // the module name, the request-type catalogue and every list/dashboard query
  // switch to the councillor set, so residents' service requests and councillors'
  // requests stay cleanly separated while sharing all the machinery.
  const councillor = kind === 'councillor';
  const moduleName = councillor ? 'Councillor Requests' : 'Service Requests';
  const label = ALL.find((x) => x.key === t)?.label || SR_SCOPE_LABELS[t] || moduleName;
  // 'submitted-by-staff' stays in the accepted list (it is the same server-side
  // scope as 'created-by-staff') so an old bookmark or saved deep link still
  // opens something sensible — it just isn't offered as a menu item any more.
  const listScopes = ['search', 'my-open', 'my-requests', 'my-team', 'drafts', 'group', 'created-by-me', 'created-by-staff', 'created-by-customers', 'submitted-by-staff', 'possible-claims', 'possible-hazards', 'open', 'overdue', 'nearly-due', 'finalised', 'due-this-week', 'in-progress', 'not-started', 'age-0-7', 'age-7-14', 'age-15-30', 'age-30-plus'];
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader(moduleName, label)} />
      {customerDrawer}
      <div className="lg-p-5">
        {/* ---- THE WAY BACK ------------------------------------------------
            Every tile, bar, slice and shortcut on the board opens one of the
            screens below, and until now none of them offered a way back to it:
            the only route was the left menu, or the Home tab strip, neither of
            which says it is where you came from. A dashboard you can only
            leave is a dashboard nobody drills into twice. */}
        {t !== 'dashboard' && (
          <div className="lg-mb-3">
            <button type="button" className="lg-btn--ghost lg-fs-sm lg-service-requests-workspace__padding-sp-1-sp-3"
              onClick={() => { setOpenId(null); setT('dashboard'); }}>
              ‹ Back to the {moduleName} dashboard
            </button>
          </div>
        )}
        {/* `onOpenRequest` opens ONE request from the dashboard rather than the
            list it sits in. The top-overdue table on the board names five
            requests by reference, and a row that opened the whole overdue list
            would be a link that does not go where it says. The id is held here
            rather than encoded into the tab string, so the list it lands in is
            still an ordinary scope. */}
        {t === 'dashboard' && <Dashboard kind={kind} moduleName={moduleName} onGo={setT} onOpenRequest={(id) => { setOpenId(id); setT('overdue'); }} onCreateCustomer={onCreateCustomer} onSearchCustomers={onSearchCustomers} />}
        {t === 'dashboard' && kind === 'service' && <><StaffInbox onOpenRequest={(id) => { setOpenId(id); setT('overdue'); }} /></>}
        {t === 'create' && <CreatePage canEdit={canEdit} kind={kind} />}
        {t === 'kanban' && <Kanban canEdit={canEdit} />}
        {/* The request-type catalogue and the workflows are CONFIGURATION, not
            casework: they decide what every resident can report and the stages
            every request moves through. `requests.admin` is offered in the role
            editor as exactly that ("Configure workflows & types"), but both
            screens were gated on `canEdit`, so anyone with Service Requests
            "Read & add/edit" could rewrite them. */}
        {t === 'types' && <ManageTypes canAdmin={canAdmin} kind={kind} />}
        {t === 'workflows' && <ManageWorkflows canAdmin={canAdmin} />}
        {t === 'assignment' && <TeamsAndAssignment canAdmin={canAdmin} />}
        {t === 'routing' && <LocationRouting canAdmin={canAdmin} />}
        {t === 'channels' && <SocialChannelsAdmin canAdmin={canAdmin} />}
        {t === 'rejections' && <RejectionReport />}
        {t === 'ratings' && <Ratings />}
        {t === 'ai-settings' && <><IntegrationPointer integration="ai" name="The AI provider" note="Which features use it is chosen below." /><AiFeatures canAdmin={canAdmin} /><AiGovernanceCard /></>}
        {t === 'smart-search' && <SmartSearch />}
        {t === 'triage' && <TriageQueue canEdit={canEdit} canAdmin={canAdmin} />}
        {t === 'surveys' && <Surveys canEdit={canEdit} canAdmin={canAdmin} />}
        {t === 'email-in' && <EmailIn canAdmin={canAdmin} />}
        {t === 'assistant-handoffs' && <AssistantHandoffs canEdit={canEdit} />}
        {t === 'contact-centre' && <ContactCentre canEdit={canEdit} canAdmin={canAdmin} onOpenCustomer={onOpenCustomer} onCreateCustomer={onCreateCustomer} />}
        {/* READING the register is not admin — an officer referring a request
            needs the list to choose from, and that is ordinary casework. The
            screen hides the editing controls without it, and the server refuses
            the writes regardless. */}
        {t === 'authorities' && <OtherAuthorities canAdmin={canAdmin} />}
        {t === 'complaints' && (can('complaints.view')
          ? <ComplaintsWorkspace canEdit={can('complaints.edit')} canAdmin={can('complaints.admin')} canRestricted={can('complaints.restricted')} />
          : <div className="lg-hint">Complaints and Feedback needs the complaints permission. Ask your administrator.</div>)}
        {t === 'service-levels' && <ServiceLevelsAdmin canAdmin={canAdmin} />}
        {t === 'letter-templates' && (can('correspondence.view')
          ? <><LetterTemplates canEdit={can('correspondence.templates')} /><SigningRegister canAdmin={can('correspondence.templates')} /></>
          : <div className="lg-hint">Correspondence templates need the correspondence permission. Ask your administrator.</div>)}
        {t.startsWith('bd-') && <Breakdown by={t.slice(3)} />}
        {t === 'monthly-bar' && <MonthlyBar />}
        {t === 'reporting' && <Reporting />}
        {t === 'service-standards' && <ServiceStandards />}
        {listScopes.includes(t) &&
          <RequestList key={t} scope={t === 'search' ? 'all' : t} title={label} canEdit={canEdit} canSla={canSla} kind={kind} moduleName={moduleName} onOpenCustomer={onOpenCustomer} openId={openId} onOpened={() => setOpenId(null)} />}
      </div>
    </div>
  );
}

/* ---- Status badge ----------------------------------------------------------
 * `Badge` was a private builder here and it is StatusChip from ui.ts now, with
 * the colour passed through `color`. That is the whole point of `color` existing:
 * A SERVICE REQUEST TYPE'S STAGE COLOUR IS SET BY THE COUNCIL, in this module's
 * own admin screens, so it cannot come from a meaning — and it still goes through
 * chipColors() inside StatusChip, exactly as it did here, which is what keeps the
 * hue the council chose while guaranteeing the text on it can be read. */
const Badge = ({ color, children }: { color?: string; children: any }) =>
  <StatusChip color={color} label={children} />;

// ---- Dashboard (redesigned) -------------------------------------------------
// Previous equal-length period, for period-over-period deltas.
function prevRange(r: Range): Range {
  const f = new Date(r.from + 'T00:00:00'), t = new Date(r.to + 'T00:00:00');
  const len = t.getTime() - f.getTime();
  const pt = new Date(f.getTime() - 86400000), pf = new Date(pt.getTime() - len);
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  return { from: iso(pf), to: iso(pt) };
}
// A signed percentage change, guarding division by zero.
/* A PERCENTAGE NEEDS SOMETHING TO BE A PERCENTAGE OF.
 *
 * This returned "+100%" whenever the previous period was zero, and a small
 * green or red chip saying +100% on a tile is read as a finding. It is not one.
 * On a council's first month, on a newly seeded install, and on any filter
 * narrow enough to have caught nothing last period, every tile wore one: the
 * screenshot that started this redesign had "+100%" under both Received and
 * Finalised, from a baseline of nothing.
 *
 * Worse than useless, because it is not merely absent information dressed as
 * present information, it is the LOUDEST thing on a quiet tile. Below the floor
 * the honest answer is no chip at all, and the sparkline beside it still carries
 * the shape.
 *
 * FIVE is the floor, and it is a judgement rather than a derivation: a move from
 * one to two really is a doubling and really is worth nothing, and somewhere
 * around five the ratio starts describing the register instead of describing
 * how empty last month was. */
const DELTA_FLOOR = 5;
function pctDelta(cur: any, prv: any): { text: string; r: number } | null {
  cur = Number(cur || 0); prv = Number(prv || 0);
  if (prv < DELTA_FLOOR) return null;
  const s = Math.round(((cur - prv) / prv) * 100);
  return { text: (s >= 0 ? '+' : '−') + Math.abs(s) + '%', r: s };
}
const daysOverdue = (due: any) => { if (!due) return 0; return Math.max(0, Math.floor((Date.now() - new Date(due).getTime()) / 86400000)); };

function Dashboard({ kind = 'service', moduleName = 'Service Requests', fill = false, onGo, onOpenRequest, onCreateCustomer, onSearchCustomers }: { kind?: string; moduleName?: string; fill?: boolean; onGo: (t: string) => void; onOpenRequest?: (id: string) => void; onCreateCustomer?: () => void; onSearchCustomers?: () => void }) {
  /* ===========================================================================
   * THE SERVICE REQUESTS DASHBOARD
   *
   * Rebuilt to the design Gloria supplied. What that design asks for, and what
   * had to be decided rather than copied, is worth writing down once:
   *
   * FIVE TILES, each with how it moved against the previous period of the same
   * length. Total, Open, Overdue, Due this week, Completed. Every one opens the
   * list it counts, and every list is the SAME rule as the counter behind the
   * tile, so a tile and the list it opens can never disagree about how many
   * there are.
   *
   * SIX FILTERS, and all six scope the WHOLE board: period and date range, team,
   * and then officer, category and division. They sit in two places because that
   * is where the design puts them, and the second group carries a line saying it
   * scopes everything, because a control inside one card that repaints the page
   * reads as belonging to that card.
   *
   * THE ONE PLACE THE DESIGN WAS READ RATHER THAN COPIED is the status donut.
   * The mockup shows Open, In Progress, Completed and Overdue as four slices
   * adding to 137% of a total they do not add up to. Overdue is not a status in
   * this register and could not be: it is a property OF open work, and both of
   * the first two slices can be overdue. Drawn as a fourth slice it would
   * double-count those requests and the ring would be a lie about a register
   * somebody is making decisions from. So the ring is the three states that
   * partition the register exactly, and overdue is drawn as what it is: a marked
   * share of the open work, named underneath, still one press from its list.
   * ========================================================================= */
  const [range, setRange] = useState<Range>(() => defaultRange(12));
  const [months, setMonths] = useState(12);
  const [officerId, setOfficerId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  /* Build 48 (Changes v12): the board is scoped by the Org Structure in People &
     Payroll, one select per level (Directorate, Department, Section, Team, by
     whatever names the council gave its levels). The deepest level chosen is
     the unit the board answers for, and it takes in every unit under it. */
  const [lvl, setLvl] = useState<Record<string, string>>({});
  const [levels, setLevels] = useState<Array<{ slot: string; name: string }>>([]);
  const unitId = lvl.team || lvl.section || lvl.department || lvl.directorate || '';
  const [mine, setMine] = useState('');
  const [q, setQ] = useState('');
  const [qMsg, setQMsg] = useState<string | null>(null);
  const [d, setD] = useState<any>(null);
  const [prev, setPrev] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  /* The chart's table view: closed by default, and `useId` rather than a literal
     because two of these boards (service and councillor) can render in the same
     document and `aria-controls` has to point at ONE element. */
  const [showTable, setShowTable] = useState(false);
  const tableId = useId();
  const [officers, setOfficers] = useState<any[]>([]);
  const [categories, setCategories] = useState<any[]>([]);
  const [units, setUnits] = useState<any[]>([]);
  const councillor = kind === 'councillor';
  const noun = councillor ? 'Councillor Request' : 'Service Request';

  // The catalogues the three selects are drawn from. Read once: they are
  // configuration, they do not change while somebody reads a dashboard, and
  // re-reading them on every filter change would put three more round trips in
  // front of every figure on the page.
  useEffect(() => {
    api.srOfficers().then((r) => setOfficers(r || [])).catch(() => setOfficers([]));
    api.srCategories().then((r) => setCategories(r || [])).catch(() => setCategories([]));
    api.srOrgUnits().then((r) => setUnits(r || [])).catch(() => setUnits([]));
    api.srStructure().then((r) => setLevels(r?.levels || [])).catch(() => setLevels([]));
  }, []);

  useEffect(() => {
    /* REFETCHING DOES NOT BLANK THE SCREEN. The figures already on the page are
       the right answer to the question asked a moment ago, which is a better
       thing to show than the word "Loading" while the next ones arrive. They are
       dimmed and made inert until they are replaced. */
    setLoading(true); setPrev(null);
    const scope = { officerId: officerId || undefined, categoryId: categoryId || undefined, unitId: unitId || undefined, kind, scope: mine || undefined };
    api.srDashboard({ from: range.from, to: range.to, ...scope })
      .then((r) => { setErr(null); setD(r); })
      .catch((e) => setErr(String(e.message || e)))
      .finally(() => setLoading(false));
    /* The previous period of the SAME LENGTH, which is what "vs. previous
       period" on each tile means. Deliberately silent on failure: without it the
       tiles simply carry no comparison, which is also what they carry for a
       council's first month. */
    const pr = prevRange(range);
    api.srDashboard({ from: pr.from, to: pr.to, ...scope }).then((p) => setPrev(p || null)).catch(() => setPrev(null));
  }, [range.from, range.to, officerId, categoryId, unitId, kind, mine]);

  /* The 300ms the rest of the product uses. Cleared on unmount and on every
     keystroke, so only the last one fires. */
  useEffect(() => {
    if (!q.trim()) { setQMsg(null); return; }
    const h = setTimeout(() => applySearch(), 300);
    return () => clearTimeout(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, officers.length, categories.length, units.length]);

  const k = d?.kpis;
  const SLOTS = ['directorate', 'department', 'section', 'team'];
  const levelName = (slot: string) => levels.find((l) => l.slot === slot)?.name || ({ directorate: 'Directorate', department: 'Department', section: 'Section', team: 'Team' } as any)[slot];
  /* The units offered at a level are those under the levels chosen above it. */
  const optionsFor = (slot: string) => units.filter((u: any) => u.slot === slot
    && SLOTS.slice(0, SLOTS.indexOf(slot)).every((up) => !lvl[up] || String(u[`${up}Id`] || '') === lvl[up]));
  /* Choosing a unit anywhere (a select, a bar, the search box) sets every level above it too. */
  const setUnit = (id: string) => {
    const u: any = units.find((x: any) => String(x.id) === String(id));
    if (!u) { setLvl({}); return; }
    setLvl({ directorate: u.directorateId || '', department: u.departmentId || '', section: u.sectionId || '', team: u.teamId || '' });
  };
  const chooseLevel = (slot: string, id: string) => {
    if (id) { setUnit(id); return; }
    const i = SLOTS.indexOf(slot);
    setLvl((x) => Object.fromEntries(SLOTS.map((k, j) => [k, j < i ? (x[k] || '') : ''])));
  };

  /* ---- WHAT IS CURRENTLY APPLIED, AS CHIPS ------------------------------
     Named, so the band can show each one with a cross of its own, and so a
     drill-down can be undone from where it was made rather than only by setting
     a select back to "All". `clear` is per filter: clearing everything is the
     wrong size of undo when somebody has picked a team and then a category. */
  const nameOf = (list: any[], id: string, fallback: string) =>
    String(list.find((x: any) => String(x.id || x.userId) === String(id))?.name
      || list.find((x: any) => String(x.id || x.userId) === String(id))?.displayName || fallback);
  const activeFilters = [
    officerId ? { key: 'officer', what: 'Officer', label: nameOf(officers, officerId, 'this officer'), clear: () => setOfficerId('') } : null,
    categoryId ? { key: 'category', what: 'Category', label: nameOf(categories, categoryId, 'this category'), clear: () => setCategoryId('') } : null,
    ...SLOTS.filter((slot) => lvl[slot]).map((slot) => ({ key: slot, what: levelName(slot), label: nameOf(units, lvl[slot], `this ${levelName(slot).toLowerCase()}`), clear: () => chooseLevel(slot, '') })),
  ].filter(Boolean) as Array<{ key: string; what: string; label: string; clear: () => void }>;
  const clearFilters = () => { setOfficerId(''); setCategoryId(''); setLvl({}); setQ(''); setQMsg(null); };

  const setPeriod = (m: number) => { setMonths(m); setRange(defaultRange(m)); };
  /* What the search box does. One pass over the four catalogues the selects are
     drawn from, longest-prefix-free and case-insensitive, applying the first
     match and saying which it was. A term that matches nothing says so rather
     than silently doing nothing, which is the failure mode of every search box
     that only ever works. */
  const applySearch = () => {
    const term = q.trim().toLowerCase();
    if (!term) { setQMsg(null); return; }
    const hit = (list: any[]) => list.find((x: any) => String(x.name || x.displayName || '').toLowerCase().includes(term));
    const o = officers.find((x: any) => String(x.name || x.displayName || '').toLowerCase().includes(term));
    if (o) { setOfficerId(String(o.id || o.userId)); setQMsg(`Scoped to the officer ${o.name || o.displayName}.`); return; }
    const c = hit(categories);
    if (c) { setCategoryId(String(c.id)); setQMsg(`Scoped to the category ${c.name}.`); return; }
    const un: any = hit(units);
    if (un) { setUnit(String(un.id)); setQMsg(`Scoped to the ${String(un.levelName || levelName(un.slot)).toLowerCase()} ${un.name}.`); return; }
    setQMsg(`Nothing here is called "${q.trim()}". This box matches an officer, a category or a unit of the Org Structure.`);
  };

  /* ---- THE TREND ---------------------------------------------------------
     Received against Completed, which is the pair the design shows and the pair
     that answers "are we keeping up": the gap between the lines IS the open pile
     changing. The series is six months of monthly totals; the period selector
     above changes which requests are counted everywhere else on the board. */
  const monthly: any[] = d?.monthly || [];
  const sReceived = monthly.map((mo) => Number(mo.received));
  const sFinal = monthly.map((mo) => Number(mo.finalised));
  const trend: TrendSeries[] = [
    { key: 'received', label: 'Received', color: SERIES.blue, values: sReceived },
    { key: 'completed', label: 'Completed', color: SERIES.aqua, values: sFinal },
  ];

  /* ---- THE FIVE TILES ----------------------------------------------------
     `delta` is this period against the previous one of the same length, and the
     DIRECTION of good differs per tile, which is the thing a generic arrow gets
     wrong: more completed is good, more overdue is not. pctDelta refuses to
     compute a percentage off a base below five, because a move from one to two
     is a doubling that means nothing. */
  const dl = (cur: any, prv: any, moreIsGood: boolean) => {
    const dd = pctDelta(cur, prv);
    if (!dd) return undefined;
    return { text: `${dd.text} vs. previous period`, kind: (dd.r === 0 ? 'flat' : (dd.r > 0) === moreIsGood ? 'good' : 'bad') as 'good' | 'bad' | 'flat' };
  };
  const pk = prev?.kpis;
  const tiles: KpiTile[] = k ? [
    { label: `Total ${councillor ? 'Councillor Requests' : 'Service Requests'}`, value: k.total ?? k.received, onClick: () => onGo('search'),
      spark: sReceived, sparkColor: SERIES.blue, delta: dl(k.received, pk?.received, true) },
    { label: 'Open', value: k.open, onClick: () => onGo('open'),
      context: Number(k.unassigned) > 0 ? `${fmtInt(k.unassigned)} with no officer` : undefined,
      delta: dl(k.open, pk?.open, false) },
    { label: 'Overdue', value: k.overdue, onClick: () => onGo('overdue'), severity: Number(k.overdue) > 0 ? 'crit' : 'good',
      context: Number(k.open) > 0 && Number(k.overdue) > 0 ? `${Math.round((Number(k.overdue) / Number(k.open)) * 100)}% of open work` : undefined,
      delta: dl(k.overdue, pk?.overdue, false) },
    { label: 'Due this week', value: k.dueThisWeek, onClick: () => onGo('due-this-week'), severity: Number(k.dueThisWeek) > 0 ? 'warn' : undefined,
      context: 'not yet late', delta: dl(k.dueThisWeek, pk?.dueThisWeek, false) },
    { label: 'Completed', value: k.finalised, onClick: () => onGo('finalised'), severity: 'good',
      spark: sFinal, sparkColor: STATUS.good.fg, delta: dl(k.finalised, pk?.finalised, true) },
  ] : [];

  /* ---- OPEN REQUESTS BY AGE ---------------------------------------------- */
  const oa = d?.openAge;
  const ageRows: BarRow[] = oa ? [
    /* Each bar opens the requests it counts (build 26, staff testing 16
       November: every bar opened all the open requests). */
    { key: 'd0to7', label: 'Less than 7 days', value: Number(oa.d0to7 || 0), onClick: () => onGo('age-0-7') },
    { key: 'd7to14', label: '7 to 14 days', value: Number(oa.d7to14 || 0), onClick: () => onGo('age-7-14') },
    { key: 'd15to30', label: '15 to 30 days', value: Number(oa.d15to30 || 0), onClick: () => onGo('age-15-30') },
    { key: 'd30plus', label: 'More than 30 days', value: Number(oa.d30plus || 0), onClick: () => onGo('age-30-plus') },
  ] : [];

  /* ---- BY CATEGORY AND BY TEAM -------------------------------------------
     Pressing a row does not merely open a list: it SCOPES THE WHOLE BOARD to
     that category or team, through the same selects above, so every tile, the
     trend and the overdue table then answer for it. That is the drill-down a
     breakdown is for, and it is why these rows set a filter rather than
     navigating away. */
  const BARS = 7;
  const catAll: any[] = d?.byCategory || [];
  const catRows: BarRow[] = catAll.slice(0, BARS).map((c: any) => ({
    key: c.id || c.name, label: c.name, value: Number(c.total),
    onClick: c.id ? () => setCategoryId(String(c.id)) : undefined,
  }));
  const catRest = catAll.slice(BARS);
  const teamAll: any[] = d?.byTeam || [];
  const teamRows: BarRow[] = teamAll.slice(0, BARS).map((t: any) => ({
    key: t.id || t.name, label: t.name, value: Number(t.total),
    onClick: t.id ? () => setUnit(String(t.id)) : undefined,
  }));
  const teamRest = teamAll.slice(BARS);

  /* ---- THE STATUS RING ---------------------------------------------------- */
  const bs = d?.byStatus;
  const statusSlices: Slice[] = bs ? [
    { label: 'Not started', value: Number(bs.notStarted || 0), color: SERIES.blue, item: 'not-started' },
    { label: 'In progress', value: Number(bs.inProgress || 0), color: SERIES.aqua, item: 'in-progress' },
    /* A palette hue rather than a grey typed in here. The design draws this
       slice grey, and a hex beside a validated set has been through none of the
       checks the set has: the kit's own note records a teal that measured 0.076
       chroma on a white card, under the floor at which a colour still reads as
       a colour. Slot three of the categorical theme is what a third identity is
       for. */
    { label: 'Completed', value: Number(bs.completed || 0), color: SERIES.violet, item: 'finalised' },
  ] : [];
  const statusTotal = statusSlices.reduce((n, s) => n + s.value, 0);

  const top: any[] = d?.topOverdue || [];

  return (
    <div className={`${((fill)) ? 'lg-service-requests-workspace__div-i18--v1a' : ''}`}>
      {/* ---- TITLE -------------------------------------------------------- */}
      <div className="lg-mb-4">
        <h1 className="lg-m-0 lg-fs-2xl lg-fw-800 lg-text-ink lg-service-requests-workspace__letter-spacing-neg-02em">{moduleName} Dashboard</h1>
        <div className="lg-fs-md lg-text-muted lg-mt-1">Home · Dashboards · {moduleName}</div>
      </div>

      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      {!d ? <div className="lg-text-muted">{err ? 'Not loaded.' : 'Loading…'}</div> : (
        <div className={`${((loading)) ? 'lg-service-requests-workspace__div-i29--v1a' : 'lg-service-requests-workspace__div-i29--v1b'}`}>
          <KpiTiles items={tiles} />
          {/* ---- THE FILTER BAND, DIRECTLY UNDER THE TILES ------------------
              Under the tiles rather than above them, which is where Gloria
              asked for it. The rule it still has to satisfy is the one that put
              it above them in the first place, and the rule is not "above": it
              is that a control which repaints the whole board must not read as
              belonging to one card. So this is a band of its own, full width,
              on its own surface, captioned with what it scopes — and it is NOT
              inside any DashCard, which is the arrangement that actually caused
              the trouble (three of these sat in the volume card's header, where
              picking an officer silently changed the five tiles above).

              It also carries the way BACK. Clicking a bar on "by category"
              scopes the board to that category, and the board then shows one
              bar, so the thing you clicked to get in is no longer there to
              click to get out. Every active filter is a chip with a cross on
              it, and there is a clear-all beside them. */}
          <div className="lg-service-requests-workspace__dashboard-card">
            <div className="lg-fs-sm lg-fw-700 lg-text-muted lg-uppercase lg-mb-2 lg-service-requests-workspace__letter-spacing-04em">
              Filter the whole dashboard
            </div>
            <div className="lg-flex lg-gap-3 lg-wrap lg-items-end">
              {/* Period, date range and team used to sit up beside the title,
                  which split the controls across two places on the screen and
                  left three of the six out of the band that says what they do.
                  All six are here now, in the one labelled band under the
                  tiles, in the order somebody narrows a board: who and what
                  first, when last, because the period already has a sensible
                  answer and the others do not. */}
              {/* ---- THE SEARCH BOX SCOPES THE BOARD -------------------
                  It matches what the three selects beside it hold: an
                  officer, a category, a division or a team, by name. That is
                  what the design's own placeholder asks for, and it is the
                  only thing a box here can honestly do: a box that said
                  "search" and then opened the register with the typed words
                  thrown away would be a control that lies about itself.
                  It says what it matched, or that it matched nothing. */}
              <div className="lg-service-requests-workspace__div-i1">
                {/* "Filter by", not "Search": this box does not search the register,
                    it scopes the board, and a label saying Search would promise the
                    other thing. It applies AS YOU TYPE, debounced at 300ms, which is
                    what the rest of this product does — it was Enter-only, and a key
                    nobody is told to press is a box that does nothing. */}
                <label className="lg-label" htmlFor="sr-dash-q">Filter by</label>
                <input id="sr-dash-q" className="lg-input" placeholder={`Officer, category, ${levelName('directorate').toLowerCase()} or ${levelName('department').toLowerCase()}…`} value={q}
                  onChange={(e) => { setQ(e.target.value); setQMsg(null); }}
                  onKeyDown={(e) => { if (e.key === 'Enter') applySearch(); }} />
              </div>
              <div>
                <label className="lg-label" htmlFor="sr-dash-mine">Requests</label>
                <MineFilter id="sr-dash-mine" value={mine} onChange={setMine} />
              </div>
              <div>
                <label className="lg-label" htmlFor="sr-dash-officer">Officer</label>
                <select id="sr-dash-officer" className="lg-input lg-service-requests-workspace__width-170px" value={officerId} onChange={(e) => setOfficerId(e.target.value)}>
                  <option value="">All officers</option>
                  {officers.map((o: any) => <option key={o.id || o.userId} value={o.id || o.userId}>{o.name || o.displayName}</option>)}
                </select>
              </div>
              <div>
                <label className="lg-label" htmlFor="sr-dash-cat">Category</label>
                <select id="sr-dash-cat" className="lg-input lg-service-requests-workspace__width-170px" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                  <option value="">All categories</option>
                  {categories.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
              {/* Build 48: one select per level of the Org Structure (People & Payroll). */}
              {SLOTS.filter((slot) => units.some((u: any) => u.slot === slot)).map((slot) => (
                <div key={slot}>
                  <label className="lg-label" htmlFor={`sr-dash-${slot}`}>{levelName(slot)}</label>
                  <select id={`sr-dash-${slot}`} className="lg-input lg-service-requests-workspace__width-170px" value={lvl[slot] || ''} onChange={(e) => chooseLevel(slot, e.target.value)}>
                    <option value="">{`All ${levelName(slot).toLowerCase()}s`}</option>
                    {optionsFor(slot).map((u: any) => <option key={u.id} value={u.id}>{u.name}</option>)}
                  </select>
                </div>
              ))}
              <div>
                <label className="lg-label" htmlFor="sr-dash-period">Period</label>
                <select id="sr-dash-period" className="lg-input lg-service-requests-workspace__width-160px" value={String(months)} onChange={(e) => setPeriod(Number(e.target.value))}>
                  <option value="3">Last 3 months</option>
                  <option value="6">Last 6 months</option>
                  <option value="12">Last 12 months</option>
                  <option value="24">Last 24 months</option>
                </select>
              </div>
              <div>
                <label className="lg-label" htmlFor="sr-dash-from">Date range</label>
                <div className="lg-flex lg-items-center lg-gap-2">
                  <DateInput id="sr-dash-from" className="lg-input" wrapClassName="lg-date-input--fill lg-service-requests-workspace__dateinput-wrap-i42" type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} />
                  <span aria-hidden className="lg-text-muted">–</span>
                  <DateInput aria-label="Date range, to" className="lg-input" wrapClassName="lg-date-input--fill lg-service-requests-workspace__dateinput-wrap-i63" type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} />
                </div>
              </div>
            </div>
            {!!qMsg && <div className="lg-fs-sm lg-text-muted lg-mt-2">{qMsg}</div>}
            {/* ---- WHAT IS APPLIED, AND HOW TO TAKE IT OFF -----------------
                One chip per active filter, each with its own cross, because
                "clear everything" is the wrong size of undo when somebody has
                picked a team and then a category and wants only the category
                gone. The chips are what makes a drill-down reversible. */}
            {activeFilters.length > 0 && (
              <div className="lg-flex lg-items-center lg-gap-2 lg-wrap lg-mt-3 lg-pt-3 lg-service-requests-workspace__border-top-1px-solid-page">
                <span className="lg-fs-sm lg-text-muted">Showing only:</span>
                {activeFilters.map((f) => (
                  <button key={f.key} type="button" onClick={f.clear} title={`Remove the ${f.what} filter`}
                    className="lg-inline-flex lg-items-center lg-gap-2 lg-fs-sm lg-fw-600 lg-text-ink lg-pointer lg-service-requests-workspace__dashboard-btn">
                    <span className="lg-text-muted lg-fw-500">{f.what}:</span> {f.label}
                    <span aria-hidden className="lg-text-muted lg-fw-700">×</span>
                  </button>
                ))}
                <button type="button" className="lg-btn--ghost lg-fs-sm lg-service-requests-workspace__padding-sp-1-sp-2" onClick={clearFilters}>
                  Clear all filters
                </button>
              </div>
            )}
          </div>

          <DashTwoCol
            main={
              <DashCard title={`${noun} volume`} sub="received and completed, by month"
                right={
                  <button type="button" className="lg-btn--ghost lg-fs-sm lg-service-requests-workspace__padding-sp-1-sp-3" onClick={() => onGo('monthly-bar')}>
                    Open the monthly report
                  </button>
                }
              >
                {monthly.length ? <>
                  <AreaTrend months={monthly.map((mo) => mo.label)} series={trend} height={210} />
                  {/* ---- THE CHART IS NEVER THE ONLY WAY TO READ ITS DATA ----
                      The same numbers as a table, behind a disclosure. A line
                      chart cannot be read by a screen reader, cannot be read at
                      all by somebody who cannot see it, and cannot be copied
                      into an email by anybody. The rebuilt board dropped this
                      and the staff navigation suite caught it, which is the
                      whole reason that assertion exists. */}
                  <ChartTable
                    id={tableId}
                    open={showTable}
                    onToggle={() => setShowTable((v) => !v)}
                    caption={`${noun}s received and completed, by month`}
                    columns={['Month', 'Received', 'Completed', 'Open at month end']}
                    rows={monthly.map((mo) => [mo.label, fmtInt(mo.received), fmtInt(mo.finalised), fmtInt(mo.open)])}
                  />
                </> : <div className="lg-text-muted lg-fs-md">No requests in this period.</div>}
              </DashCard>
            }
            rail={<>
              <DashCard title={`Open ${councillor ? 'councillor requests' : 'service requests'} by age`} sub="how long the open pile has been waiting">
                <BarList rows={ageRows} color={SERIES.blue} action="open these" empty="Nothing is open." />
              </DashCard>

              {/* ---- THE FIVE MOST OVERDUE -------------------------------
                  Each row opens THAT request, not the list it sits in. The
                  count in the subtitle says how many there are in all, so five
                  rows under a heading is not read as the whole of it. */}
              <DashCard
                title={`Top 5 overdue ${councillor ? 'councillor requests' : 'service requests'}`}
                sub={Number(k?.overdue) > 5 ? `the 5 longest overdue of ${fmtInt(k.overdue)}` : undefined}
                right={<button type="button" className="lg-btn--ghost lg-fs-sm lg-service-requests-workspace__padding-sp-1-sp-3" onClick={() => onGo('overdue')}>View all</button>}
                pad={false}
              >
                {top.length === 0 ? (
                  <div className="lg-p-4 lg-text-muted lg-fs-md">Nothing is overdue.</div>
                ) : (
                  <table className="lg-w-full lg-collapse lg-fs-md">
                    <thead>
                      <tr>
                        <th className="lg-service-requests-workspace__th-cell">#</th>
                        <th className="lg-service-requests-workspace__th-cell">Request</th>
                        <th className="lg-service-requests-workspace__th-cell">Category</th>
                        <th className="lg-text-right lg-service-requests-workspace__th-cell">Days overdue</th>
                        {/* Named for a screen reader and drawn as nothing: the
                            column holds the chevron, and a visible "Open" header
                            is a word the design does not have. `sr-only` is not
                            a class this app defines, so it was being rendered. */}
                        <th className="lg-service-requests-workspace__th-cell-2"><span className="lg-nowrap lg-service-requests-workspace__dashboard-layer">Open the request</span></th>
                      </tr>
                    </thead>
                    <tbody>
                      {top.map((r: any) => (
                        <tr key={r.id}>
                          <td colSpan={5} className="lg-p-0">
                            {/* ONE BUTTON PER ROW, spanning the row, because the
                                whole row is the target and a chevron nobody can
                                reach by keyboard is not a link. */}
                            <button
                              type="button"
                              onClick={() => (onOpenRequest ? onOpenRequest(r.id) : onGo('overdue'))}
                              title={r.description || r.type || r.reference}
                              className="lg-grid lg-items-center lg-gap-2 lg-w-full lg-text-left lg-pointer lg-service-requests-workspace__dashboard-btn-2 lg-service-requests-workspace__button-i2"
                            >
                              <span className="lg-fw-700 lg-text-ink">{r.reference}</span>
                              <span className="lg-text-ink lg-nowrap lg-service-requests-workspace__dashboard-span" title={r.type || r.description || 'Request'}>{r.type || r.description || 'Request'}</span>
                              <span className="lg-text-muted lg-nowrap lg-service-requests-workspace__dashboard-span" title={r.category}>{r.category}</span>
                              <span className="lg-text-right lg-fw-800 lg-service-requests-workspace__span-i3" style={cssVars({ '--lg-service-requests-workspace-i3-color': cssPx(STATUS.crit.fg) })}>{fmtInt(r.daysOverdue)}</span>
                              <span aria-hidden className="lg-text-muted lg-text-right">›</span>
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </DashCard>
            </>}
          />

          {/* ---- THE THREE BREAKDOWNS ---------------------------------- */}
          <div className="lg-grid lg-gap-4 lg-mt-4 lg-service-requests-workspace__div-i4">
            <DashCard title={`${noun}s by status`} sub="what the register is made of">
              {statusTotal === 0 ? <div className="lg-text-muted lg-fs-md">Nothing in this period.</div> : (
                <>
                  <Donut slices={statusSlices} onSlice={(s) => onGo(String(s.item || 'open'))} />
                  <div className="lg-mt-3">
                    {statusSlices.map((s) => (
                      <button key={s.label} type="button" onClick={() => onGo(String(s.item || 'open'))}
                        className="lg-flex lg-service-requests-workspace__legend-row">
                        <span className="lg-service-requests-workspace__dashboard-dot lg-service-requests-workspace__span-i5" style={cssVars({ '--lg-service-requests-workspace-i5-background': cssPx(s.color) })} aria-hidden />
                        <span className="lg-flex-1 lg-text-left lg-text-ink">{s.label}</span>
                        <span className="lg-fw-700 lg-text-ink">{fmtInt(s.value)}</span>
                        <span className="lg-text-muted lg-text-right lg-service-requests-workspace__width-52px">{statusTotal ? Math.round((s.value / statusTotal) * 100) : 0}%</span>
                      </button>
                    ))}
                    {/* OVERDUE IS NOT A SLICE. See the note at the top of this
                        component: it is a share of the open work, both of whose
                        states can be overdue, so it is named for what it is
                        rather than drawn as a fourth state the register does
                        not have. */}
                    <button type="button" onClick={() => onGo('overdue')} className="lg-mt-1 lg-pt-2 lg-flex lg-service-requests-workspace__legend-row-2">
                      <span className="lg-service-requests-workspace__dashboard-dot-2 lg-service-requests-workspace__span-i6" style={cssVars({ '--lg-service-requests-workspace-i6-background': cssPx(STATUS.crit.fg) })} aria-hidden />
                      <span className="lg-flex-1 lg-text-left lg-text-muted">of which overdue</span>
                      <span className="lg-fw-700 lg-service-requests-workspace__span-i7" style={cssVars({ '--lg-service-requests-workspace-i7-color': cssPx(STATUS.crit.fg) })}>{fmtInt(bs?.overdueOfOpen)}</span>
                      <span className="lg-text-muted lg-text-right lg-service-requests-workspace__width-52px">
                        {Number(k?.open) ? Math.round((Number(bs?.overdueOfOpen || 0) / Number(k.open)) * 100) : 0}%
                      </span>
                    </button>
                  </div>
                </>
              )}
            </DashCard>

            <DashCard title={`${noun}s by category`} sub={catRest.length ? `top ${BARS} of ${catAll.length}` : undefined}>
              {/* ---- THE WAY BACK, INSIDE THE CARD YOU DRILLED IN FROM ------
                  Pressing a bar scopes the whole board to that category, and
                  the card then has one bar in it, so the thing you pressed to
                  get in is gone and there is nothing left to press to get out.
                  The chips in the filter band undo it too; this undoes it from
                  where it was done, which is where somebody looks first. */}
              {!!categoryId && (
                <div className="lg-flex lg-items-center lg-justify-between lg-gap-3 lg-fs-md lg-text-muted lg-mb-3">
                  <span>Showing only <b className="lg-text-ink">{nameOf(categories, categoryId, 'one category')}</b>.</span>
                  <button type="button" className="lg-btn--ghost lg-fs-sm lg-service-requests-workspace__padding-sp-1-sp-2" onClick={() => setCategoryId('')}>Show all categories</button>
                </div>
              )}
              <BarList rows={catRows} color={SERIES.blue} action="scope the board to this" empty="Nothing in this period." />
              {catRest.length > 0 && (
                <div className="lg-fs-sm lg-text-muted lg-mt-2">
                  and {catRest.length} more {catRest.length === 1 ? 'category' : 'categories'}, {fmtInt(catRest.reduce((n: number, c: any) => n + Number(c.total), 0))} requests in all
                </div>
              )}
            </DashCard>

            <DashCard title={`${noun}s by ${levelName('department').toLowerCase()}`} sub={teamRest.length ? `top ${BARS} of ${teamAll.length}` : undefined}>
              {/* The same way back as the category card above, for the same
                  reason: a drill-down with no way out is a dead end. */}
              {!!unitId && (
                <div className="lg-flex lg-items-center lg-justify-between lg-gap-3 lg-fs-md lg-text-muted lg-mb-3">
                  <span>Showing only <b className="lg-text-ink">{nameOf(units, unitId, 'one unit')}</b>.</span>
                  <button type="button" className="lg-btn--ghost lg-fs-sm lg-service-requests-workspace__padding-sp-1-sp-2" onClick={() => setLvl({})}>Show the whole Org Structure</button>
                </div>
              )}
              <BarList rows={teamRows} color={SERIES.aqua} action="scope the board to this" empty="Nothing in this period." />
              {teamRest.length > 0 && (
                <div className="lg-fs-sm lg-text-muted lg-mt-2">
                  and {teamRest.length} more, {fmtInt(teamRest.reduce((n: number, t: any) => n + Number(t.total), 0))} requests in all
                </div>
              )}
            </DashCard>
          </div>

          <div className="lg-mt-4">
            <ShortcutGrid items={[
              { label: councillor ? 'Create Councillor Request' : 'Create Service Request', icon: 'bell', onClick: () => onGo('create') },
              { label: councillor ? 'Search Councillor Requests' : 'Search Service Requests', icon: 'search', onClick: () => onGo('search') },
              ...(councillor ? [] : [{ label: 'Kanban Board', icon: 'grid', onClick: () => onGo('kanban') }]),
              { label: 'Group Requests', icon: 'list-check', onClick: () => onGo('group') },
              { label: 'My Open Requests', icon: 'list-check', onClick: () => onGo('my-open') },
              /* Drafts are reachable from the dashboard (13 November staff
                 testing: a draft saved here could only be found again from the
                 menu). */
              { label: 'Draft Requests', icon: 'file', onClick: () => onGo('drafts') },
              ...(onCreateCustomer ? [{ label: 'Create Customer', icon: 'person-plus', onClick: onCreateCustomer }] : []),
              ...(onSearchCustomers ? [{ label: 'Search Customers', icon: 'search', onClick: onSearchCustomers }] : []),
            ]} />
          </div>
        </div>
      )}
    </div>
  );
}


// ---- Request list -----------------------------------------------------------
function RequestList({ scope, title, canEdit, canSla, kind = 'service', moduleName = 'Service Requests', onOpenCustomer, openId, onOpened }: { scope: string; title: string; canEdit: boolean; canSla?: boolean; kind?: string; moduleName?: string; onOpenCustomer?: (id: string) => void; openId?: string | null; onOpened?: () => void }) {
  const [rows, setRows] = useState<any[]>([]);
  const [reloadKey, setReloadKey] = useState(0);
  const [view, setView] = useState<{ id: string; tab?: string; action?: 'status' | 'reallocate' | 'finalise' } | null>(null);
  const [edit, setEdit] = useState<string | 'new' | null>(null);
  /* One request the dashboard named, opened as soon as this list mounts, and
     the request cleared afterwards so pressing the browser's back button or
     changing scope does not reopen it. */
  useEffect(() => { if (openId) { setView({ id: openId }); onOpened?.(); } /* eslint-disable-next-line */ }, [openId]);
  /* Was a private `banner` cleared by its own four-second setTimeout — one of
     the four this file held, at two different lengths for the same kind of
     sentence. One duration, one live region that is in the tree before there is
     anything to say, cleared on unmount. See useFlash in ui.ts. The register
     reload is keyed on `reloadKey`, so the message going away has never been
     what makes the list re-read. */
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const councillor = kind === 'councillor';
  // Swallowed before: a refused or failed load emptied the register, and an
  // empty service-request register reads as "nothing outstanding". DataGrid's
  // `error` puts the server's own message in a role="alert" cell instead.
  const [err, setErr] = useState<string | null>(null);
  /* "Assign to me" and "Delete" are the two WRITES on this cog menu, and both
     used to be bare awaits. A refusal rejected the promise, `reload` never ran,
     and the menu just closed: the request stayed on somebody else's name, or
     stayed in the register, with nothing said either way. */
  const [actionErr, setActionErr] = useState<string | null>(null);
  const { ask, node: confirmNode } = useConfirm();
  /* THE REGISTER SAYS WHEN IT IS NOT SHOWING EVERYTHING.
     It returns the most recent 500 and pages and filters those in the browser, so
     on a council with a real history the older requests are simply not on this
     screen - and an officer typing a filter was told "3 records" about a search of
     five hundred rows, with nothing to say so. Until server-side paging lands,
     the register at least stops presenting a capped list as the whole register.
     THIS SCREEN USED TO DRAW ITS OWN NOTICE AND ITS OWN COUNT LINE, and it also
     collapsed the count to `total > cap ? c : null` and threw a failed count away
     with `.catch(() => setCapped(null))`. Both of those took the notice off the
     screen entirely, so the register went back to presenting 500 of 250,000
     requests as all of them. It is on the shared CappedRegisterNotice now, which
     has a third state for "the count could not be read", and the advice below is
     the wording this screen had. */
  const [capped, setCapped] = useState<CountState>(null);
  useEffect(() => { api.srList({ scope, kind }).then((r) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e.message || e)); setRows([]); }); }, [scope, kind, reloadKey]);
  useEffect(() => {
    setCapped(null);
    api.srCount({ scope, kind }).then(setCapped).catch(() => setCapped(countUnavailable()));
  }, [scope, kind, reloadKey]);
  const reload = (m?: string) => { setActionErr(null); setReloadKey((k) => k + 1); if (m) setFlash(m); };

  const cols: GridCol[] = [
    { key: 'referenceNumber', label: 'Reference', width: 80 },
    { key: 'customer', label: 'Customer' },
    { key: 'property', label: 'Property' },
    { key: 'type', label: 'Category / Type' },
    { key: 'description', label: 'Description' },
    { key: 'status', label: 'Status', render: (r) => <Badge color={r.color}>{r.status}</Badge>, value: (r) => r.status },
    /* Build 48: from the Org Structure (People & Payroll), by the type's Responsible
       Officer's position. The Officer is whoever has the request now. */
    { key: 'directorate', label: 'Directorate', defaultHidden: true },
    { key: 'department', label: 'Department' },
    { key: 'section', label: 'Section', defaultHidden: true },
    { key: 'team', label: 'Team', defaultHidden: true },
    { key: 'officer', label: 'Officer' },
    { key: 'receivedDate', label: 'Received', render: (r) => fmtDate(r.receivedDate), value: (r) => r.receivedDate },
    { key: 'dueDate', label: 'Due', render: (r) => <span className={`${(r.overdue) ? 'lg-service-requests-workspace__span-i8--v1a' : 'lg-service-requests-workspace__span-i8--v1b'}`}>{fmtDate(r.dueDate)}</span>, value: (r) => r.dueDate },
    { key: 'finalisedDate', label: 'Finalised', render: (r) => fmtDate(r.finalisedDate), value: (r) => r.finalisedDate },
  ];
  // The per-row cog menu mirrors iConcierge's service-request action menu — but
  // each item jumps STRAIGHT to what it names (the relevant tab, or the status /
  // reallocate dialog) instead of dropping the officer on the Details tab.
  const isDraftRow = (r: any) => r.isDraft === true || scope === 'drafts';
  const actions: GridAction[] = [
    { label: 'View', onClick: (r) => setView({ id: r.id }) },
    { label: 'Comment', onClick: (r) => setView({ id: r.id, tab: 'comments' }) },
    /* A draft is not with the council yet, so it has no status to change, no
       officer to reallocate and nothing to finalise (build 26, staff testing 16
       November). Edit is how a draft is finished and submitted. */
    { label: 'Change Status', onClick: (r) => setView({ id: r.id, action: 'status' }), hide: (r) => !canEdit || isDraftRow(r) },
    { label: 'Finalise', onClick: (r) => setView({ id: r.id, action: 'finalise' }), hide: (r) => !canEdit || r.isFinal || isDraftRow(r) },
    { label: 'History', onClick: (r) => setView({ id: r.id, tab: 'history' }) },
    { label: 'Assign to me', onClick: async (r) => { setActionErr(null); try { await api.srAssignToMe(r.id); reload(`Assigned ${r.referenceNumber} to you.`); } catch (e: any) { setActionErr(String(e?.message || e)); } }, hide: (r) => !canEdit || isDraftRow(r) },
    { label: 'Reallocate', onClick: (r) => setView({ id: r.id, action: 'reallocate' }), hide: (r) => !canEdit || isDraftRow(r) },
    { label: 'Customer Details', onClick: (r) => r.customerId && onOpenCustomer?.(r.customerId), hide: (r) => !r.customerId },
    { label: 'Communication', onClick: (r) => setView({ id: r.id, tab: 'comms' }) },
    { label: 'Edit', onClick: (r) => setEdit(r.id), hide: () => !canEdit },
    { label: 'Delete', onClick: async (r) => {
      if (await ask({
        title: `Delete request ${r.referenceNumber}?`,
        consequence: 'The request leaves the register with its comments, communications, attachments and history. It cannot be recovered here, and the resident who reported it will no longer be able to see it.',
        confirmLabel: 'Delete the request',
        danger: true,
      }) === null) return;
      setActionErr(null); try { await api.srDelete(r.id); reload('Request deleted.'); } catch (e: any) { setActionErr(String(e?.message || e)); } }, hide: () => !canEdit },
  ];
  return (
    <div>
      {confirmNode}
      {flashRegion}
      {actionErr && <div className="lg-err lg-mb-3" role="alert">{actionErr}</div>}
      <div className="lg-flex lg-gap-3 lg-mb-3 lg-items-center">
        <div className="lg-ml-auto"><RegisterCountLine shown={rows.length} count={capped} noun="requests" /></div>
      </div>
      <CappedRegisterNotice shown={rows.length} count={capped} noun="requests"
        advice={<>Use the <b>scope</b> above to narrow the register, or open the request directly by its reference number.</>} />
      <DataGrid gridId={`${kind === 'councillor' ? 'cr' : 'sr'}:${scope}`} columns={cols} rows={rows} error={err} actions={actions}
        createLabel={canEdit ? (councillor ? 'Create a Councillor Request' : 'Create a Service Request') : undefined} onCreate={canEdit ? () => setEdit('new') : undefined}
        onRowClick={(r) => setView({ id: r.id })} empty={councillor ? 'No councillor requests match.' : 'No service requests match.'} />
      {view && <RequestView id={view.id} initialTab={view.tab} initialAction={view.action} canEdit={canEdit} canSla={canSla} onClose={() => setView(null)} onChanged={() => reload()} onOpenCustomer={onOpenCustomer} />}
      {edit && <RequestForm id={edit === 'new' ? null : edit} kind={kind} onClose={() => setEdit(null)} onSaved={(m) => { setEdit(null); reload(m); }} />}
    </div>
  );
}

// ---- Create page (tab) ------------------------------------------------------
function CreatePage({ canEdit, kind = 'service' }: { canEdit: boolean; kind?: string }) {
  const [done, setDone] = useState<string | null>(null);
  const [key, setKey] = useState(0);
  const [mode, setMode] = useState<'ai' | 'form'>('form');
  const [prefill, setPrefill] = useState<any>(null);
  const councillor = kind === 'councillor';
  if (!canEdit) return <div className="lg-text-muted">You don’t have permission to create {councillor ? 'councillor' : 'service'} requests.</div>;
  const reset = () => { setDone(null); setPrefill(null); setMode('form'); setKey((k) => k + 1); };
  return (
    <div>
      {done && <div className="lg-banner lg-mb-3 lg-service-requests-workspace__create-page-band" role="status">{done} <button className="lg-btn--ghost lg-ml-3" onClick={reset}>Create another</button></div>}
      {!done && <>
        {/* AI assist interprets free-text into a service-request type; councillor
            requests are lodged straight from the councillor's chosen claim type,
            so only the manual form applies there. */}
        {!councillor && (
          <div className="lg-inline-flex lg-p-1 lg-mb-4 lg-service-requests-workspace__create-page-band-2">
            {[['ai', 'AI assist'], ['form', 'Fill manually']].map(([k, l]) => (
              <button key={k} onClick={() => { setMode(k as any); if (k === 'form' && !prefill) setPrefill(null); }}
                className={`lg-pointer lg-fs-md lg-fw-600 lg-service-requests-workspace__create-page-btn ${(mode === k) ? 'lg-service-requests-workspace__button-i9--v1a' : 'lg-service-requests-workspace__button-i9--v1b'}`}>{l}</button>
            ))}
          </div>
        )}
        {!councillor && mode === 'ai' && <AiCreate onApply={(pf) => { setPrefill(pf); setMode('form'); setKey((k) => k + 1); }} />}
        {(councillor || mode === 'form') && <RequestForm key={key} id={null} kind={kind} inline prefill={prefill} onClose={() => {}} onSaved={(m) => setDone(m)} />}
      </>}
    </div>
  );
}

// ---- Speech-to-text hook (Web Speech API; Chrome/Edge) ----------------------
function useSpeech(onText: (t: string) => void) {
  const [listening, setListening] = useState(false);
  const [rec, setRec] = useState<any>(null);
  const supported = typeof window !== 'undefined' && !!((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition);
  const toggle = () => {
    if (!supported) return;
    if (listening && rec) { rec.stop(); return; }
    const Ctor = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    const r = new Ctor();
    r.lang = 'en-AU'; r.interimResults = false; r.continuous = false; r.maxAlternatives = 1;
    r.onresult = (e: any) => { const t = Array.from(e.results).map((x: any) => x[0].transcript).join(' '); onText(t); };
    r.onend = () => setListening(false);
    r.onerror = () => setListening(false);
    setRec(r); setListening(true); r.start();
  };
  return { listening, toggle, supported };
}

// ---- AI-assisted intake -----------------------------------------------------
function AiCreate({ onApply }: { onApply: (prefill: any) => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<any>(null);
  const [chosenType, setChosenType] = useState<any>(null);
  const [chosenLoc, setChosenLoc] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  const { listening, toggle, supported } = useSpeech((t) => setText((s) => (s ? s + ' ' : '') + t));
  /* Build 27: a photo read for the officer: what it shows, how urgent it looks,
     and the address from where it was taken. It goes on the request as an
     attachment. */
  const [photo, setPhoto] = useState<{ reading: any; file: any } | null>(null);
  const photoInput = useRef<HTMLInputElement | null>(null);

  async function interpret(override?: string, fromPhoto?: any) {
    const words = (override ?? text).trim();
    if (!words) return;
    setBusy(true); setErr(null); setRes(null);
    try {
      const r = await api.srAiInterpret(words);
      setRes(r);
      const photoType = fromPhoto?.typeId ? (r.candidates || []).find((c: any) => c.typeId === fromPhoto.typeId) || { typeId: fromPhoto.typeId, name: fromPhoto.typeName, category: fromPhoto.category, confidence: 0.9 } : null;
      setChosenType(photoType || r.best || null);
      const photoLoc = fromPhoto?.location?.propertyId ? { kind: 'property', id: fromPhoto.location.propertyId, label: fromPhoto.location.label } : null;
      setChosenLoc(photoLoc || r.locations?.[0] || null);
    } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  async function readPhoto(file?: File) {
    if (!file) return;
    setErr(null); setRes(null); setBusy(true);
    try {
      const [payload] = await filesToPayload([file]);
      const preview = await scaledJpeg(payload.dataBase64);
      const reading = await api.srPhotoRead({ image: { dataBase64: payload.dataBase64, contentType: payload.contentType }, preview: preview ? { dataBase64: preview } : null });
      setPhoto({ reading, file: payload });
      const where = reading.location?.label || '';
      const words = (reading.description || '').trim();
      const composed = words ? (where && !words.toLowerCase().includes(where.toLowerCase()) ? `${words.replace(/[.\s]+$/, '')} at ${where}.` : words) : (where ? `At ${where}.` : '');
      if (composed) { setText(composed); setBusy(false); await interpret(composed, reading); }
    } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); if (photoInput.current) photoInput.current.value = ''; }
  }
  function apply() {
    /* Was `disabled={!chosenType}`. Usually the best candidate is preselected,
       so the dead button only ever appeared when nothing matched — which is
       exactly the moment the officer needs a sentence rather than a grey
       rectangle. */
    if (!chosenType) { setErr('Choose which kind of request this is from the list above, then press this again. If none of them fits, create the request the ordinary way and pick the type yourself.'); return; }
    const pr = photo?.reading;
    const pf: any = {
      typeId: chosenType.typeId, description: res.transcript,
      priority: pr?.priority || res.suggestedPriority || 'normal', isPossibleHazard: !!res.isPossibleHazard || !!pr?.isHazard,
      _aiNote: `AI suggested “${chosenType.name}”${res.engine === 'llm' ? ' (LLM)' : ''}${pr ? `, read from the photo${pr.priority ? ` (urgency ${pr.priority})` : ''}${pr.location ? `, address from where it was taken` : ''}` : ''}`,
      ...(photo ? { _files: [photo.file] } : {}),
    };
    if (chosenLoc) {
      if (chosenLoc.kind === 'property') { pf.propertyId = chosenLoc.id; pf.propertyLabel = chosenLoc.label; pf.locationKind = 'address'; }
      else if (chosenLoc.kind === 'park') { pf.propertyId = chosenLoc.id; pf.propertyLabel = chosenLoc.label; pf.locationKind = 'asset'; }
      else { pf.location = chosenLoc.label; pf.locationKind = 'street'; }
    }
    onApply(pf);
  }
  const pct = (c: number) => Math.round((c || 0) * 100);
  const confColor = (c: number) => c >= 0.66 ? 'var(--lg-success)' : c >= 0.4 ? 'var(--lg-orange-650)' : MUT;

  return (
    <div className="lg-service-requests-workspace__max-width-720px">
      <div className="lg-p-5 lg-service-requests-workspace__ai-create-card">
        {/* The heading WAS the label and was not one, so the box had no
            accessible name at all. Same words, same weight, now tied to the
            control they describe. */}
        <label htmlFor={form.id('text')} className="lg-block lg-fw-700 lg-text-brand lg-mb-1">Describe the request in plain words<RequiredMark /></label>
        <div className="lg-fs-md lg-text-muted lg-mb-3">Speak or type what happened and where. The system will pick the right request type and match the location — you confirm before it’s created.</div>
        {form.banner}
        <div className="lg-service-requests-workspace__position-relative">
          <textarea {...form.require('text', 'A description of what happened', text)} value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. There's a dumped couch on the corner of Beardy Street and Marsh Street" className="lg-input lg-service-requests-workspace__ai-create-input" />
          {/* Left disabled, and it is not a required-field gap: there is nothing
              for the officer to fill in, the browser simply has no speech
              recognition. The sentence below the box says so in words rather
              than only in the tooltip, which a disabled button cannot open. */}
          <button title={supported ? (listening ? 'Stop' : 'Speak') : 'Voice input needs Chrome or Edge'} onClick={toggle} disabled={!supported}
            className={`lg-text-white lg-fs-xl lg-service-requests-workspace__ai-create-btn lg-service-requests-workspace__button-i10 ${(supported) ? 'lg-service-requests-workspace__button-i10--v1a' : 'lg-service-requests-workspace__button-i10--v1b'} ${(listening) ? 'lg-service-requests-workspace__button-i10--v2a' : 'lg-service-requests-workspace__button-i10--v2b'}`} style={cssVars({ '--lg-service-requests-workspace-i10-background': cssPx(listening ? 'var(--lg-red-550)' : (supported ? PURPLE : 'var(--lg-blue-150)')) })}>{listening ? '■' : <DIcon k="mic" size={16} />}</button>
        </div>
        {!supported && <div className="lg-fs-sm lg-text-muted lg-mt-1">Voice input needs Chrome or Edge — you can type instead.</div>}
        {err && <div className="lg-err lg-mt-2" role="alert">{err}</div>}
        <div className="lg-flex lg-gap-3 lg-mt-3">
          <button {...form.saveButton(() => interpret(), { busy })} className="lg-btn">{busy ? 'Thinking…' : 'Interpret'}</button>
          {/* Build 27: read the report from a photo instead. */}
          <input ref={photoInput} type="file" accept="image/*" hidden onChange={(e) => readPhoto(e.target.files?.[0])} />
          <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => photoInput.current?.click()}>Read a photo</button>
          {form.whyDisabled}
          {text && <button className="lg-btn--ghost" onClick={() => { setText(''); setRes(null); }}>Clear</button>}
        </div>
      </div>

      {photo && (
        <div className="lg-mt-3 lg-banner" role="status">
          <b>Read from the photo.</b>{' '}
          {photo.reading.location ? <>Address: {photo.reading.location.label}{photo.reading.location.distanceM != null && photo.reading.location.distanceM > 25 ? ` (about ${Math.round(photo.reading.location.distanceM)} m from where it was taken)` : ''}. </> : null}
          {photo.reading.priority ? <>Urgency: {photo.reading.priority}{photo.reading.isHazard ? ', looks like a safety hazard' : ''}. </> : null}
          {photo.reading.locationNote ? <>{photo.reading.locationNote} </> : null}
          {photo.reading.aiNote ? <>{photo.reading.aiNote} </> : null}
          The photo will be attached to the request. Check everything before you create it.
        </div>
      )}
      {res && (
        <div className="lg-mt-4 lg-p-5 lg-service-requests-workspace__ai-create-card-2">
          {res.lowConfidence && <div className="lg-fs-md lg-mb-3 lg-service-requests-workspace__ai-create-card-3">Not fully confident — please check the suggested type below.</div>}
          <div className="lg-fs-md lg-fw-700 lg-text-muted lg-uppercase lg-mb-2 lg-service-requests-workspace__letter-spacing-04px">Suggested request type</div>
          {(res.candidates || []).length === 0 && <div className="lg-text-muted">No matching request type found — switch to “Fill manually”.</div>}
          <div className="lg-flex lg-col lg-gap-2">
            {(res.candidates || []).map((c: any) => {
              const sel = chosenType?.typeId === c.typeId;
              return (
                /* ---- Choosing the request type ----------------------------
                   This is the primary intake flow, and each option was a
                   `<div onClick>` drawing its own radio-looking circle: no tab
                   stop, no role, no Enter or Space, and nothing telling a
                   screen reader that these were a set of choices or which one
                   was current. So the first decision in logging a service
                   request could only be made with a mouse (WCAG 2.1.1, Level A)
                   and could not be perceived as a choice at all (4.1.2).

                   A flush-styled <button> with aria-pressed keeps the card
                   exactly as it looks, gets keyboard operation for nothing, and
                   says out loud which option is selected. The drawn circle is
                   decoration now, so it is hidden from the accessibility tree
                   rather than being read as a stray graphic. */
                <button type="button" key={c.typeId} aria-pressed={sel} onClick={() => setChosenType(c)}
                  className={`lg-flex lg-items-center lg-gap-3 lg-pointer lg-w-full lg-text-left lg-service-requests-workspace__ai-create-btn-2 ${(sel) ? 'lg-service-requests-workspace__button-i11--v1a' : 'lg-service-requests-workspace__button-i11--v1b'}`}>
                  <span aria-hidden="true" className={`lg-shrink-0 lg-service-requests-workspace__ai-create-dot lg-service-requests-workspace__span-i12 ${(sel) ? 'lg-service-requests-workspace__span-i12--v1a' : 'lg-service-requests-workspace__span-i12--v1b'}`} style={cssVars({ '--lg-service-requests-workspace-i12-border': cssPx(`2px solid ${sel ? PURPLE : 'var(--lg-blue-150)'}`) })} />
                  <span className="lg-flex-1">
                    <span className="lg-block lg-fw-600 lg-fs-base">{c.name}</span>
                    <span className="lg-block lg-fs-sm lg-text-muted">{c.category}{c.actionGroup ? ` · ${c.actionGroup}` : ''}{c.slaMinutes ? ` · SLA ${Math.round(c.slaMinutes / 1440)}d` : ''}</span>
                  </span>
                  <span className="lg-text-right lg-service-requests-workspace__width-96px">
                    <span className="lg-block lg-fs-sm lg-fw-700 lg-service-requests-workspace__span-i13" style={cssVars({ '--lg-service-requests-workspace-i13-color': cssPx(confColor(c.confidence)) })}>{pct(c.confidence)}% confidence</span>
                    <span aria-hidden="true" className="lg-block lg-mt-1 lg-service-requests-workspace__ai-create-band"><span className="lg-block lg-service-requests-workspace__ai-create-span lg-service-requests-workspace__span-i14" style={cssVars({ '--lg-service-requests-workspace-i14-width': cssPx(`${pct(c.confidence)}%`), '--lg-service-requests-workspace-i14-background': cssPx(confColor(c.confidence)) })} /></span>
                  </span>
                </button>
              );
            })}
          </div>

          {(res.locations || []).length > 0 && <>
            <div className="lg-fs-md lg-fw-700 lg-text-muted lg-uppercase lg-service-requests-workspace__ai-create-box">Matched location</div>
            <div className="lg-flex lg-wrap lg-gap-2">
              {res.locations.map((l: any, i: number) => {
                const sel = chosenLoc && chosenLoc.kind === l.kind && chosenLoc.id === l.id;
                const ic = l.kind === 'park' ? 'park' : l.kind === 'street' ? 'road' : 'map-pin';
                return <button key={i} onClick={() => setChosenLoc(sel ? null : l)} className={`lg-inline-flex lg-gap-2 lg-items-center lg-fs-md lg-pointer lg-service-requests-workspace__ai-create-btn-3 ${(sel) ? 'lg-service-requests-workspace__button-i15--v1a' : 'lg-service-requests-workspace__button-i15--v1b'}`}><span className="lg-text-muted lg-inline-flex"><DIcon k={ic} size={14} /></span> {l.label} <span className="lg-text-muted lg-fs-xs">{l.kind}</span></button>;
              })}
            </div>
          </>}

          <div className="lg-flex lg-gap-4 lg-mt-4 lg-fs-md lg-service-requests-workspace__color-blue-750">
            <span>Priority: <b className="lg-service-requests-workspace__b-i16" style={cssVars({ '--lg-service-requests-workspace-i16-color': cssPx(res.suggestedPriority === 'urgent' ? 'var(--lg-red-550)' : res.suggestedPriority === 'high' ? 'var(--lg-orange-650)' : 'var(--lg-grey-650)') })}>{res.suggestedPriority}</b></span>
            {res.isPossibleHazard && <Badge color="var(--lg-red-550)">Possible hazard</Badge>}
            <span className="lg-ml-auto lg-text-muted">Engine: {res.engine === 'llm' ? 'LLM + built-in' : 'built-in'}</span>
          </div>

          <div className="lg-mt-4 lg-flex lg-gap-3">
            <button className="lg-btn" onClick={apply}>Use this → review &amp; create</button>
          </div>
        </div>
      )}
    </div>
  );
}

// ---- Request-type typeahead -------------------------------------------------
/* `inputId` exists so the label beside this can be tied to the box and so a
 * refused save can put the cursor in it — the request type is the one field on
 * that form that decides everything else about the request. */
function TypeAhead({ types, value, onChange, inputId, required }: { types: any[]; value?: string; onChange: (id: string) => void; inputId?: string; required?: boolean }) {
  const sel = types.find((t) => t.id === value);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const text = open ? q : (sel ? `${sel.category} › ${sel.name}` : '');
  const ql = q.trim().toLowerCase();
  /* EVERY TYPE CAN BE REACHED. The list used to stop at twelve, so an officer
     who clicked into the box to browse saw five types and no way to the rest.
     It now lists every match, scrolling, above everything else on the page. */
  const matches = ql ? types.filter((t) => `${t.category} ${t.name} ${t.synonyms || ''}`.toLowerCase().includes(ql)) : types;
  return (
    <div className="lg-service-requests-workspace__position-relative">
      <input id={inputId} aria-required={required || undefined} className="lg-input" value={text} placeholder="Start typing a request type…"
        onFocus={() => { setOpen(true); setQ(''); }}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onBlur={() => setTimeout(() => setOpen(false), 150)} />
      {open && (
        <FloatList className="lg-service-requests-workspace__floatlist-i64" maxHeight={320}>
          {matches.length === 0 && <div className="lg-text-muted lg-service-requests-workspace__hit">No matching request type</div>}
          {matches.map((t) => (
            /* A `<div onMouseDown>` and nothing else, so a request type could
               only be chosen with a mouse: WCAG 2.1.1 Keyboard, Level A. A
               <button> with onClick covers the mouse, Enter and Space alike —
               the input's blur closes this list on a 150ms timer, which a click
               comfortably beats, so nothing needed to change about the timing. */
            <button type="button" key={t.id} className="lg-block lg-w-full lg-text-left lg-pointer lg-service-requests-workspace__hit-2"
              onClick={() => { onChange(t.id); setOpen(false); setQ(''); }}>
              <span className="lg-fw-600">{t.name}</span> <span className="lg-text-muted">· {t.category}</span>
            </button>
          ))}
        </FloatList>
      )}
    </div>
  );
}

// ---- Location capture (built-in, per-type location mode) --------------------
function LocationCapture({ mode, custProps, value, onChange }: { mode: string; custProps: any[]; value: any; onChange: (patch: any) => void }) {
  const shortKind: any = { linked_property: 'linked', address: 'address', asset: 'asset', street: 'street', none: 'none' };
  const kindFromValue = shortKind[value.locationKind] || (value.propertyId ? 'address' : (value.location ? 'street' : ''));
  const [kind, setKind] = useState<string>(kindFromValue || (custProps.length ? 'linked' : 'address'));
  const [q, setQ] = useState(''); const [hitsL, setHitsL] = useState<any[]>([]);
  const mapKind: any = { linked: 'linked_property', address: 'address', asset: 'asset', street: 'street', none: 'none' };
  useEffect(() => {
    if ((kind === 'address' || kind === 'asset' || kind === 'street') && q.trim().length >= 2) {
      const sk = kind === 'street' ? 'street' : kind === 'asset' ? 'asset' : 'address';
      // Deliberately silent: a debounced address typeahead, re-run on the next
      // keystroke, so a banner would flash on and off while somebody types.
      api.srLocationSearch(q.trim(), sk).then(setHitsL).catch(() => setHitsL([]));
    } else setHitsL([]);
  }, [q, kind]);
  if (mode === 'none') return <div className="lg-fs-md lg-text-muted lg-service-requests-workspace__margin-sp-2-0">No location is required for this request type.</div>;
  const chosen = value.propertyId ? (value.propertyLabel || 'Selected property') : (value.location || '');
  const pick = (k: string, patch: any) => { onChange({ propertyId: null, propertyLabel: null, location: null, locationKind: mapKind[k], ...patch }); setQ(''); setHitsL([]); };
  const opts: Array<[string, string]> = [];
  if (custProps.length) opts.push(['linked', 'Linked property']);
  opts.push(['address', 'Address'], ['asset', 'Council Asset, Park or Reserve'], ['street', 'Street name only']);
  if (mode !== 'required') opts.push(['none', 'No Location']);
  return (
    <div>
      <label className="lg-block lg-service-requests-workspace__lbl">Location Type{mode === 'required' && <span className="lg-service-requests-workspace__color-red-550"> *</span>}</label>
      <select className="lg-input" value={kind} onChange={(e) => { setKind(e.target.value); if (e.target.value === 'none') pick('none', {}); else onChange({ propertyId: null, propertyLabel: null, location: null, locationKind: mapKind[e.target.value] }); }}>
        {opts.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </select>

      {chosen && kind !== 'none' && <div className="lg-mb-2 lg-inline-flex lg-service-requests-workspace__chip">{chosen} <button className="lg-service-requests-workspace__x" aria-label={`Clear the location, ${chosen}`} title="Clear the location" onClick={() => onChange({ propertyId: null, propertyLabel: null, location: null })}><span aria-hidden="true">×</span></button></div>}

      {kind === 'linked' && !value.propertyId && (
        <select className="lg-input" value="" onChange={(e) => { const p = custProps.find((x) => (x.propertyId || x.id) === e.target.value); if (p) onChange({ propertyId: p.propertyId || p.id, propertyLabel: p.address || p.formattedAddress || p.label, location: null, locationKind: 'linked_property' }); }}>
          <option value="">— Choose the customer's property —</option>
          {custProps.map((p) => <option key={p.propertyId || p.id} value={p.propertyId || p.id}>{p.address || p.formattedAddress || p.label}</option>)}
        </select>
      )}
      {kind === 'linked' && !custProps.length && <div className="lg-fs-sm lg-text-muted">This customer has no linked properties.</div>}

      {(kind === 'address' || kind === 'asset' || kind === 'street') && !chosen && (
        <div className="lg-service-requests-workspace__position-relative">
          <input className="lg-input" value={q} onChange={(e) => setQ(e.target.value)}
            placeholder={kind === 'street' ? 'Search a street…' : kind === 'asset' ? 'Search a park, reserve or council asset…' : 'Search an address…'} />
          {hitsL.length > 0 && <div className="lg-service-requests-workspace__hits">{hitsL.map((h) => (
            <div key={h.id} className="lg-service-requests-workspace__hit" onClick={() => {
              if (kind === 'street' || (h.kind && h.kind !== 'property')) pick(kind, { location: h.label });
              else pick(kind, { propertyId: h.id, propertyLabel: h.label });
            }}>{h.label}{h.kind === 'venue' ? <span className="lg-text-muted"> · venue or field</span> : h.kind === 'asset' ? <span className="lg-text-muted"> · council asset</span> : null}</div>
          ))}</div>}
        </div>
      )}
    </div>
  );
}

// ---- Request form (create/edit) --------------------------------------------
/** The friendly "this may already be reported" flag. Shows only de-identified
 *  details of the existing open request(s) — never who reported it. */
function DuplicateFlag({ matches, busy, onAddToExisting, onDifferent }: { matches: any[]; busy: boolean; onAddToExisting: (m: any) => void; onDifferent: () => void }) {
  const ago = (d: any) => {
    const days = Math.floor((Date.now() - new Date(d).getTime()) / 86400000);
    if (days <= 0) return 'today'; if (days === 1) return 'yesterday';
    if (days < 14) return `${days} days ago`; if (days < 60) return `${Math.round(days / 7)} weeks ago`;
    return `${Math.round(days / 30)} months ago`;
  };
  const one = matches.length === 1;
  // If every match is at a different (nearby) address rather than this exact
  // spot, soften the wording so it reads as "a nearby spot", not "here".
  const allNearby = matches.length > 0 && matches.every((m) => m.proximity === 'nearby');
  return (
    <div className="lg-service-requests-workspace__duplicate-flag-card">
      <div className="lg-flex lg-items-center lg-gap-2 lg-fw-700 lg-mb-1 lg-service-requests-workspace__color-amber-750">
        <span className="lg-text-muted lg-inline-flex"><DIcon k="search" size={15} /></span> {allNearby ? 'A nearby issue may already have been reported' : 'This may already have been reported'}
      </div>
      <div className="lg-fs-md lg-mb-3 lg-service-requests-workspace__color-amber-800">
        We found {one ? 'an open request' : `${matches.length} open requests`} for this issue at {allNearby ? 'a nearby location' : 'this location'}. You can add your report to {one ? 'it' : 'one of them'} — that helps us prioritise it — instead of creating a duplicate.
      </div>
      <div className="lg-flex lg-col lg-gap-2">
        {matches.map((m) => (
          <div key={m.id} className="lg-flex lg-items-center lg-justify-between lg-gap-3 lg-wrap lg-service-requests-workspace__duplicate-flag-card-2">
            <div className="lg-fs-md">
              <div className="lg-fw-600 lg-text-brand lg-flex lg-items-center lg-gap-2 lg-wrap">
                {m.type} <span className="lg-text-muted lg-fw-400">· {m.referenceNumber}</span>
                {m.proximity === 'nearby' && <span className="lg-fs-xs lg-fw-700 lg-service-requests-workspace__duplicate-flag-card-3">{m.distanceLabel || 'Nearby'}</span>}
              </div>
              <div className="lg-text-muted lg-fs-sm">{m.location || 'this location'} · reported {ago(m.receivedDate)} · <span className="lg-fw-600">{m.status}</span>{m.reports > 1 ? ` · ${m.reports} reports` : ''}</div>
            </div>
            <button className="lg-btn lg-fs-md lg-nowrap lg-service-requests-workspace__padding-sp-2-sp-3" disabled={busy} onClick={() => onAddToExisting(m)}>{busy ? 'Adding…' : 'Add my report to this'}</button>
          </div>
        ))}
      </div>
      <button className="lg-btn--ghost lg-mt-3 lg-fs-md lg-service-requests-workspace__padding-sp-2-sp-3" onClick={onDifferent}>No — this is a different issue</button>
    </div>
  );
}

function RequestForm({ id, onClose, onSaved, inline, prefill, kind = 'service' }: { id: string | null; onClose: () => void; onSaved: (msg: string) => void; inline?: boolean; prefill?: any; kind?: string }) {
  const [types, setTypes] = useState<any[]>([]);
  const [f, setF] = useState<any>(prefill ? { priority: 'normal', lodgedBy: 'staff', ...prefill, _files: undefined } : { priority: 'normal', lodgedBy: 'staff' });
  const [custQ, setCustQ] = useState(''); const [custHits, setCustHits] = useState<any[]>([]);
  const [fields, setFields] = useState<any[]>([]);
  const [files, setFiles] = useState<any[]>(() => prefill?._files || []);
  /* WHETHER THE PHOTOS ATTACHED WHILE CREATING A REQUEST GO TO THE CUSTOMER.
   *
   * This form had NO control for it and sent NO flag, so `is_public` fell to its
   * column default of false and every photograph an officer attached at the
   * counter was private — while the detail screen's upload, three feet away in
   * the same module, had a tick box for exactly this. The resident's card showed
   * an empty square where the picture should be, which reads as the council's
   * app being broken rather than as a decision somebody made.
   *
   * PRIVATE IS STILL THE DEFAULT, and that is deliberate rather than inherited.
   * The reported symptom would also disappear if photos attached here were
   * shared automatically, and that would be the wrong fix: a staff photo on a
   * service request is very often of somebody ELSE'S property, an internal
   * inspection, evidence in a dispute, or a shot of a street that has a
   * neighbour's house and number in the corner of it. Publishing those by
   * default, in a product whose first rule is that a resident only ever sees
   * their own information, would trade a visible bug for an invisible one.
   *
   * So: the same tick box, the same sentence as the detail screen and the
   * comment box ("Visible to the customer in the app"), and the same amber
   * confirm the comment box asks for — one vocabulary, whichever door the
   * officer came in through.
   */
  const [filesPublic, setFilesPublic] = useState(false);
  const [filesPublicConfirm, setFilesPublicConfirm] = useState(false);
  const [custProps, setCustProps] = useState<any[]>([]);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const [dupes, setDupes] = useState<any[]>([]); const [dupAck, setDupAck] = useState(false); const [dupBusy, setDupBusy] = useState(false);
  /* Only the ID and the aria-required are wanted from the kit here: this form
     already has the rest of the contract in its own shape — one red line that
     names what is missing and a wizard that refuses to step past it — and two
     "still needed" lines saying different things would be worse than one. */
  const typeForm = useDialogForm();
  // New requests open in the friendly step-by-step wizard; editing opens the
  // single form (you usually want to jump straight to one field). The toggle
  // lets either user switch. `step` tracks the wizard position.
  const [single, setSingle] = useState(!!id);
  const [step, setStep] = useState(0);

  // "Already reported?" — look for an open request of the same type at the same
  // location before this one is submitted (debounced as type/location change).
  useEffect(() => {
    setDupAck(false); setDupes([]);
    const typeId = f.typeId, propertyId = f.propertyId, locationText = (f.location || '').trim();
    if (!typeId || (!propertyId && !locationText)) return;
    const t = setTimeout(() => {
      // Deliberately silent: this is the "already reported?" hint, it re-runs
      // whenever the type or the location changes, and a failure means only
      // that the hint is not offered. Surfacing it would put a red banner on a
      // half-filled form about something the officer did not ask for.
      api.srCheckDuplicates({ typeId, propertyId, locationText, excludeId: f.id })
        .then((r) => setDupes(r.matches || [])).catch(() => setDupes([]));
    }, 350);
    return () => clearTimeout(t);
  }, [f.typeId, f.propertyId, f.location, f.id]);

  async function addToExisting(m: any) {
    setDupBusy(true); setErr(null);
    try {
      const r = await api.srCorroborate(m.id, { customerId: f.customerId || undefined });
      onSaved(`Thanks — your report was added to the existing request ${r.referenceNumber}. You can track it with that reference. Nothing further to do.`);
    } catch (e: any) { setErr(e.message || String(e)); } finally { setDupBusy(false); }
  }

  // Create picker shows only selectable types; when editing, load all so the
  // request's current type still resolves even if it's since expired/inactive.
  // The type catalogue was swallowed, and it is the first field of the form: a
  // failed load left the picker empty and a request could not be logged at all,
  // with nothing on screen saying why.
  useEffect(() => { api.srTypes(undefined, { selectable: !id, kind }).then(setTypes).catch((e: any) => setErr(String(e.message || e))); }, [id, kind]);
  // The chosen customer's properties. Swallowed before, so a failed load looked
  // exactly like a customer with no property on file and the request was logged
  // against a typed address instead of the right one.
  useEffect(() => { if (f.customerId) api.customer(f.customerId).then((c) => setCustProps(c?.properties || [])).catch((e: any) => { setCustProps([]); setErr(String(e.message || e)); }); else setCustProps([]); }, [f.customerId]);
  /* Editing an existing request. This one was the worst of the swallows in this
     form: if the read failed the form simply stayed BLANK, and saving it would
     have written those blanks over the request. The officer had no way to tell
     an empty form from a request that had not loaded. */
  useEffect(() => { if (id) api.srGet(id).then((r) => setF({ id, typeId: r.typeId, description: r.description, priority: r.priority, customerId: r.isAnonymous ? null : r.customerId, customerName: r.isAnonymous ? null : r.customer, isAnonymous: !!r.isAnonymous, propertyId: r.propertyId, propertyLabel: r.property, location: r.location, locationKind: r.locationKind, lodgedBy: r.lodgedBy, isPossibleClaim: r.isPossibleClaim, isPossibleHazard: r.isPossibleHazard, intakeData: r.intakeData || {} })).catch((e: any) => setErr(`This request could not be loaded, so the form below is blank rather than showing what was saved. Close it rather than saving. ${String(e.message || e)}`)); }, [id]);
  // The chosen type's extra questions. Swallowed before, so a failed load hid
  // the type's own required fields and the request was lodged without them.
  useEffect(() => { if (f.typeId) api.srTypeFields(f.typeId).then(setFields).catch((e: any) => { setFields([]); setErr(String(e.message || e)); }); else setFields([]); }, [f.typeId]);
  // Deliberately silent: a customer typeahead, re-run per keystroke.
  useEffect(() => { if (custQ.trim().length >= 2) api.searchCustomers(custQ).then(setCustHits).catch(() => setCustHits([])); else setCustHits([]); }, [custQ]);

  const selType = types.find((t) => t.id === f.typeId);

  // Flow-through: picking a customer defaults their current property (if the
  // location isn't already set); the officer can still change it.
  async function pickCustomer(h: any) {
    setF((s: any) => ({ ...s, customerId: h.id, customerName: h.name }));
    setCustQ(''); setCustHits([]);
    if (!f.propertyId && !(f.location || '').trim()) {
      try {
        const links = await api.resolveLinks({ customerId: h.id });
        if (links.property) setF((s: any) => (s.propertyId || (s.location || '').trim()) ? s : { ...s, propertyId: links.property.id, propertyLabel: links.property.address, location: null, locationKind: 'linked_property' });
      } catch { /* best effort */ }
    }
  }
  // Flow-through: picking a property with no customer set fills the owner/customer.
  async function handleLocation(patch: any) {
    setF((s: any) => ({ ...s, ...patch }));
    if (patch.propertyId && !f.customerId && !f.isAnonymous) {
      try {
        const links = await api.resolveLinks({ propertyId: patch.propertyId });
        if (links.customer) setF((s: any) => s.customerId ? s : { ...s, customerId: links.customer.id, customerName: links.customer.name });
      } catch { /* best effort */ }
    }
  }

  /* Set once the request exists, so the form cannot lodge a second one while it
     is still open reporting a part-failure. */
  const [saved, setSaved] = useState<string | null>(null);
  async function submit(asDraft: boolean) {
    if (saved) return;
    setErr(null);
    /* The request type used to be enforced ONLY by the Create button going dead
       — on the form an officer fills in at the counter with somebody waiting,
       and with no indication which of its controls it was waiting for. Every
       other requirement on this form was already named in this same red line, so
       this one is too, and the cursor goes into the picker. A draft may be saved
       without it, exactly as before: a draft is the place to put a request you
       cannot finish yet. */
    if (!asDraft && !f.typeId) {
      setErr('Choose a request type. It decides who the request is routed to and how long the council has to act on it, so nothing can be created without one — or save it as a draft and come back to it.');
      (document.getElementById(typeField.id) as HTMLElement | null)?.focus();
      return;
    }
    if (!asDraft) {
      /* Named AND focused, like the request-type refusal directly above: naming
         the question is only half an answer on a form whose questions are the
         council's own and can run past the fold. */
      const gaps = fields.filter((fd) => fd.isRequired && !((f.intakeData || {})[fd.fieldKey]));
      if (gaps.length) {
        setErr(`Please complete: ${gaps.map((fd) => fd.label).join(', ')}`);
        (document.getElementById(typeForm.id(intakeFieldName(gaps[0].fieldKey))) as HTMLElement | null)?.focus();
        return;
      }
    }
    const locMode = selType?.locationMode || 'optional';
    if (!asDraft && locMode === 'required' && !f.propertyId && !(f.location || '').trim()) { setErr('This request type requires a location.'); return; }
    if (!asDraft && dupes.length && !dupAck) { setErr('This may already have been reported — please add your report to the existing one, or confirm it’s a different issue, above.'); return; }
    /* Refused BEFORE the request is saved, unlike the file failures below: this
       is a question the officer can still answer, and creating the request first
       would leave them with a live request and a half-answered form. A DRAFT is
       refused on the same terms — the files are uploaded when the draft is
       saved, not when it is later promoted, so a draft is not a place the
       confirmation can be deferred to. */
    if (files.length && filesPublic && !filesPublicConfirm) {
      setErr(`Please tick “Confirm” to share ${files.length === 1 ? 'this file' : 'these files'} with the customer, or untick “Visible to the customer in the app” to keep ${files.length === 1 ? 'it' : 'them'} internal.`);
      return;
    }
    setBusy(true);
    try {
      const res = await api.srSave({ ...f, isDraft: asDraft });
      const newId = res.id || f.id;
      /* The request itself is saved by this point, so a file that will not
         upload must not lose it: keep going through the rest. What was wrong
         was the confirmation, which counted the files the officer CHOSE rather
         than the ones that actually attached, so "created with 3 attachments"
         was printed over three refusals. Failed names are collected and the
         form stays open saying so, rather than closing on a green banner. */
      const failedFiles: string[] = [];
      let attached = 0;
      if (newId && files.length) {
        for (const fl of files) {
          /* `isPublic` is sent EXPLICITLY, on every file, in both directions.
             The bug was that this call sent no flag at all and the server read
             an absent flag as false, so the form and the column default were
             arguing about something neither of them had been told. */
          try { await api.srAddAttachment(newId, { ...fl, isPublic: filesPublic }); attached++; }
          catch { failedFiles.push(fl.filename || fl.name || 'a file'); }
        }
      }
      const attachedNote = attached ? ` with ${attached} attachment${attached === 1 ? '' : 's'}` : '';
      if (failedFiles.length) {
        /* Created, so pressing Create again would lodge a second request. The
           buttons are closed off and the officer reads what happened. */
        setSaved(res.referenceNumber || 'the request');
        setErr(`${asDraft ? 'The draft was saved' : `Service request ${res.referenceNumber || ''} was created`}${attachedNote}, but ${failedFiles.length === 1 ? 'this file could not be attached' : 'these files could not be attached'}: ${failedFiles.join(', ')}. Open the request and add ${failedFiles.length === 1 ? 'it' : 'them'} again. Close this form, do not create it a second time.`);
        return;
      }
      onSaved(asDraft ? 'Draft saved.' : `Service request ${res.referenceNumber || ''} created${attachedNote}.`);
    } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }

  const locMode = selType?.locationMode || 'optional';
  const missingIntake = () => fields.filter((fd) => fd.isRequired && !((f.intakeData || {})[fd.fieldKey])).map((fd) => fd.label);

  // ---- field groups (shared by the wizard steps and the single form) --------
  const aiNote = prefill?._aiNote ? <div className="lg-fs-md lg-text-brand lg-mb-3 lg-service-requests-workspace__request-form-card">{prefill._aiNote} — please review and adjust before creating.</div> : null;
  const typeField = typeForm.require('typeId', 'Request type', f.typeId);
  const gIssue = (
    <>
      <label className="lg-block lg-service-requests-workspace__lbl" htmlFor={typeField.id}>Request Type<RequiredMark /></label>
      <TypeAhead inputId={typeField.id} required types={types} value={f.typeId} onChange={(id) => setF((s: any) => ({ ...s, typeId: id }))} />
      {selType && <div className="lg-fs-sm lg-text-muted lg-mt-1 lg-mb-3">
        {selType.publicDescription} · SLA {selType.slaMinutes ? Math.round(selType.slaMinutes / 1440) + ' business days' : '—'} · routed to {selType.actionGroup || '—'}
        {(selType.isPossibleHazard) && <Badge color="var(--lg-red-550)">Possible hazard</Badge>}
      </div>}
      <label className="lg-block lg-service-requests-workspace__lbl">Description</label>
      <textarea className="lg-input lg-service-requests-workspace__min-height-84px" value={f.description || ''} onChange={(e) => setF((s: any) => ({ ...s, description: e.target.value }))} />
    </>
  );
  const gWhoWhere = (
    <>
      <label className="lg-block lg-service-requests-workspace__lbl">Customer</label>
      {f.isAnonymous ? (
        <div className="lg-flex lg-items-center lg-gap-3 lg-mb-3 lg-service-requests-workspace__request-form-card-2">
          <span className="lg-text-muted lg-inline-flex"><DIcon k="eye-off" size={17} /></span>
          <div className="lg-flex-1 lg-fs-md"><b>Anonymous report</b><div className="lg-fs-sm lg-text-muted">No customer will be linked to this request.</div></div>
          <button className="lg-btn--ghost lg-fs-md lg-service-requests-workspace__padding-sp-1-sp-3" onClick={() => setF((s: any) => ({ ...s, isAnonymous: false }))}>Link a customer instead</button>
        </div>
      ) : (
        <>
          <CustomerTypeahead
            value={f.customerId ? { customerId: f.customerId, label: f.customerName || 'Selected customer' } : null}
            onChange={(v) => { if (!v?.customerId) setF((s: any) => ({ ...s, customerId: null, customerName: null })); else pickCustomer({ id: v.customerId, name: v.label }); }}
            placeholder="Search customers by name, ID, email or mobile… (＋ create if new)" />
          <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-text-muted lg-mt-1 lg-mb-2">
            <input type="checkbox" checked={false} onChange={(e) => { if (e.target.checked) setF((s: any) => ({ ...s, isAnonymous: true, customerId: null, customerName: null })); }} /> Lodge as an anonymous report (no customer)
          </label>
        </>
      )}
      <LocationCapture mode={locMode} custProps={custProps} value={f} onChange={handleLocation} />
      {dupes.length > 0 && !dupAck && <DuplicateFlag matches={dupes} busy={dupBusy} onAddToExisting={addToExisting} onDifferent={() => setDupAck(true)} />}
      {dupes.length > 0 && dupAck && <div className="lg-fs-sm lg-service-requests-workspace__request-form-box">You've confirmed this is a separate issue — a new request will be created.</div>}
    </>
  );
  const gDetails = (
    <>
      <IntakeFields fields={fields} answers={f.intakeData || {}} onChange={(a) => setF((s: any) => ({ ...s, intakeData: a }))} form={typeForm} />
      <label className="lg-block lg-service-requests-workspace__lbl">Photos &amp; files</label>
      <FilePicker files={files} onChange={setFiles} label="Add photo / file" />
      {/* Shown only once there is a file to decide about, exactly as the detail
          screen's upload panel does it: a visibility question about nothing is
          noise on a form an officer fills in at the counter. The sentence
          underneath is the default stated out loud — silence meaning "private"
          is what made the original defect invisible for so long, and it is not
          worth fixing the flag and leaving the silence. */}
      {files.length > 0 && (
        <div className="lg-mt-2">
          <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md">
            <input type="checkbox" checked={filesPublic} onChange={(e) => { setFilesPublic(e.target.checked); if (!e.target.checked) setFilesPublicConfirm(false); }} /> Visible to the customer in the app
          </label>
          {!filesPublic && (
            <div className="lg-fs-sm lg-text-muted lg-mt-1">
              {files.length === 1 ? 'This file is kept internal' : 'These files are kept internal'} — the customer will not see {files.length === 1 ? 'it' : 'them'} on their request. You can share {files.length === 1 ? 'it' : 'them'} later from the request.
            </div>
          )}
          {filesPublic && (
            <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mt-2 lg-service-requests-workspace__request-form-card-3">
              <input type="checkbox" checked={filesPublicConfirm} onChange={(e) => setFilesPublicConfirm(e.target.checked)} /> Confirm — {files.length === 1 ? 'this file' : 'these files'} will be visible to the customer
            </label>
          )}
        </div>
      )}
      <div className="lg-flex lg-gap-3 lg-mt-3">
        <div className="lg-flex-1">
          <label className="lg-block lg-service-requests-workspace__lbl">Priority</label>
          <select className="lg-input" value={f.priority} onChange={(e) => setF((s: any) => ({ ...s, priority: e.target.value }))}>
            {['low', 'normal', 'high', 'urgent'].map((p) => <option key={p} value={p}>{p[0].toUpperCase() + p.slice(1)}</option>)}
          </select>
        </div>
        <div className="lg-flex-1">
          <label className="lg-block lg-service-requests-workspace__lbl">Lodged by</label>
          <select className="lg-input" value={f.lodgedBy} onChange={(e) => setF((s: any) => ({ ...s, lodgedBy: e.target.value }))}>
            <option value="staff">Staff</option><option value="customer">Customer</option>
          </select>
        </div>
      </div>
      <label className="lg-flex lg-gap-2 lg-items-center lg-service-requests-workspace__lbl lg-service-requests-workspace__label-i17"><input type="checkbox" checked={!!f.isPossibleHazard} onChange={(e) => setF((s: any) => ({ ...s, isPossibleHazard: e.target.checked }))} /> Possible hazard</label>
      <label className="lg-flex lg-gap-2 lg-items-center lg-service-requests-workspace__lbl lg-service-requests-workspace__label-i17"><input type="checkbox" checked={!!f.isPossibleClaim} onChange={(e) => setF((s: any) => ({ ...s, isPossibleClaim: e.target.checked }))} /> Possible claim / insurance</label>
    </>
  );
  const reviewRow = (k: string, v: any, empty = '—') => (
    <div className="lg-flex lg-justify-between lg-gap-4 lg-fs-base lg-service-requests-workspace__request-form-box-2">
      <span className="lg-text-muted">{k}</span>
      <span className={`lg-text-right ${(v) ? 'lg-service-requests-workspace__span-i19--v1a' : 'lg-service-requests-workspace__span-i19--v1b'}`}>{v || empty}</span>
    </div>
  );
  const gReview = (
    <>
      <div className="lg-fs-md lg-text-muted lg-mb-3">Check the details below, then create the request.</div>
      <div className="lg-service-requests-workspace__request-form-card-4">
        {reviewRow('Request type', selType?.name)}
        {reviewRow('Reported by', f.isAnonymous ? 'Anonymous' : f.customerName)}
        {reviewRow('Location', f.propertyLabel || f.location)}
        {reviewRow('Description', f.description)}
        {reviewRow('Priority', f.priority ? f.priority[0].toUpperCase() + f.priority.slice(1) : '')}
        {/* The review step is the last place the decision can be changed before
            it becomes a fact on a resident's screen, so it says which way it
            went rather than only how many files there are. */}
        {reviewRow('Photos / files', files.length ? `${files.length} attached · ${filesPublic ? 'shared with the customer' : 'internal'}` : '')}
        {reviewRow('Routed to', selType?.actionGroup)}
        {reviewRow('Target (SLA)', selType?.slaMinutes ? Math.round(selType.slaMinutes / 1440) + ' business days' : '')}
      </div>
    </>
  );

  const steps: WizStep[] = [
    { n: 'The issue', s: 'Type & description' },
    { n: 'Who & where', s: 'Customer & location' },
    { n: 'Details', s: 'Fields, photos, priority' },
    { n: 'Review', s: 'Confirm & submit' },
  ];
  function validateStep(i: number): string | null {
    if (i === 0 && !f.typeId) return 'Choose a request type to continue.';
    if (i === 1) {
      if (locMode === 'required' && !f.propertyId && !(f.location || '').trim()) return 'This request type requires a location.';
      if (dupes.length && !dupAck) return 'This may already have been reported — add your report to the existing one, or confirm it’s a different issue, above.';
    }
    if (i === 2) {
      const m = missingIntake(); if (m.length) return `Please complete: ${m.join(', ')}`;
      /* The same refusal submit() makes, on the step that asks the question.
         Without it the officer ticks "visible to the customer", walks to Review,
         presses Create and is sent back to a control two steps behind them. */
      if (files.length && filesPublic && !filesPublicConfirm) {
        return `Please tick “Confirm” to share ${files.length === 1 ? 'this file' : 'these files'} with the customer, or untick “Visible to the customer in the app” to keep ${files.length === 1 ? 'it' : 'them'} internal.`;
      }
    }
    return null;
  }
  const goNext = () => { const e = validateStep(step); if (e) { setErr(e); return false; } setErr(null); setStep((s) => s + 1); return true; };
  const goBack = () => { setErr(null); setStep((s) => Math.max(0, s - 1)); };
  // Click a step marker to jump to it — backward freely, forward only after the
  // in-between steps validate (so a required field is never skipped).
  const goStep = (i: number) => {
    if (i === step) return;
    if (i < step) { setErr(null); setStep(i); return; }
    for (let k = step; k < i; k++) { const e = validateStep(k); if (e) { setErr(e); setStep(k); return; } }
    setErr(null); setStep(i);
  };

  /* `!!saved` ON BOTH BUTTONS BELOW IS THE "ALREADY SAVED, DO NOT SAVE TWICE"
     GUARD, which is one of the recognised shapes and not a required-field gap.
     This form stays open after a successful save so a part-failure (a photo that
     could not be attached) can be read where it happened, and the banner that
     reports it says in words not to create the request a second time. There is no
     field to name and nowhere to put a cursor. The form's own required fields are
     enforced by validateStep() as the officer moves between steps. */
  const draftBtn = <button className="lg-btn--ghost" title="This request has already been saved, so it must not be saved a second time." disabled={busy || !!saved} onClick={() => submit(true)}>Save as draft</button>;
  const stepBody = step === 0 ? <>{aiNote}{gIssue}</> : step === 1 ? gWhoWhere : step === 2 ? gDetails : gReview;

  const inner = single ? (
    <div className="lg-service-requests-workspace__max-width-640px">
      {err && <div className="lg-err" role="alert">{err}</div>}
      {aiNote}{gIssue}{gWhoWhere}{gDetails}
      <div className="lg-flex lg-gap-3 lg-mt-4">
        {!inline && <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>}
        {draftBtn}
        <button className="lg-btn" title="This request has already been saved, so it must not be saved a second time." disabled={busy || !!saved} onClick={() => submit(false)}>{busy ? 'Saving…' : id ? 'Save changes' : 'Create request'}</button>
        {!id && <button className="lg-btn--ghost lg-ml-auto" onClick={() => { setSingle(false); setStep(0); }}>Guided steps</button>}
      </div>
    </div>
  ) : (
    <div className="lg-service-requests-workspace__max-width-660px">
      {err && <div className="lg-err" role="alert">{err}</div>}
      <Wizard steps={steps} step={step} onNext={goNext} onBack={goBack} onStep={goStep} maxStep={steps.length - 1}
        onFinish={() => submit(false)} finishLabel={id ? 'Save changes' : 'Create request'} finishing={busy}
        extraFooter={draftBtn} single={single} onToggleSingle={() => setSingle((v) => !v)} footerError={err}>
        {stepBody}
      </Wizard>
    </div>
  );

  if (inline) return <div className="lg-p-5 lg-service-requests-workspace__ai-create-card-2">{inner}</div>;
  return <Modal guided={false} title={id ? 'Edit Service Request' : 'Create a Service Request'} onClose={onClose} wide>{inner}</Modal>;
}

// ---- Reusable create modal (used by the Customer module cog actions) --------
export function ServiceRequestCreateModal({ customerId, customerName, initialMode = 'form', onClose, onSaved }: { customerId?: string; customerName?: string; initialMode?: 'ai' | 'form'; onClose: () => void; onSaved?: (msg: string) => void }) {
  const [mode, setMode] = useState<'ai' | 'form'>(initialMode);
  const [prefill, setPrefill] = useState<any>(customerId ? { customerId, customerName } : null);
  const [done, setDone] = useState<string | null>(null);
  return (
    <Modal guided={false} title="Create a Service Request" onClose={onClose} wide>
      {done ? <div className="lg-banner lg-service-requests-workspace__create-page-band" role="status">{done} <button className="lg-btn--ghost lg-ml-3" onClick={onClose}>Close</button></div> : <>
        {customerName && <div className="lg-fs-md lg-text-muted lg-mb-3">Linked to <b>{customerName}</b></div>}
        <div className="lg-inline-flex lg-p-1 lg-mb-4 lg-service-requests-workspace__create-page-band-2">
          {[['ai', 'AI assist'], ['form', 'Fill manually']].map(([k, l]) => (
            <button key={k} onClick={() => setMode(k as any)} className={`lg-pointer lg-fs-md lg-fw-600 lg-service-requests-workspace__create-page-btn ${(mode === k) ? 'lg-service-requests-workspace__button-i20--v1a' : 'lg-service-requests-workspace__button-i20--v1b'}`}>{l}</button>
          ))}
        </div>
        {mode === 'ai' && <AiCreate onApply={(pf) => { setPrefill({ ...pf, customerId, customerName }); setMode('form'); }} />}
        {mode === 'form' && <RequestForm id={null} inline prefill={prefill} onClose={onClose} onSaved={(m) => { setDone(m); onSaved?.(m); }} />}
      </>}
    </Modal>
  );
}

// Reusable request detail modal (used by the Customer 360° list).
export function ServiceRequestViewModal({ id, canEdit = true, onClose, onChanged }: { id: string; canEdit?: boolean; onClose: () => void; onChanged?: () => void }) {
  return <RequestView id={id} canEdit={canEdit} canSla={false} onClose={onClose} onChanged={() => onChanged?.()} />;
}

// ---- Request detail view ----------------------------------------------------
function RequestView({ id, initialTab, initialAction, canEdit, canSla, onClose, onChanged, onOpenCustomer }: { id: string; initialTab?: string; initialAction?: 'status' | 'reallocate' | 'finalise'; canEdit: boolean; canSla?: boolean; onClose: () => void; onChanged: () => void; onOpenCustomer?: (id: string) => void }) {
  const [r, setR] = useState<any>(null);
  const [tab, setTab] = useState(initialTab || 'details');
  const [statuses, setStatuses] = useState<any[]>([]);
  const [officers, setOfficers] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  /* Was `msg` on a THREE second setTimeout, while the two registers behind this
     dialog used four for the same kind of sentence. One duration now. */
  const { setFlash, flashRegion } = useFlash('lg-flash--mb10');
  const [slaOpen, setSlaOpen] = useState(false);
  const [statusOpen, setStatusOpen] = useState(initialAction === 'status');
  const [reallocOpen, setReallocOpen] = useState(initialAction === 'reallocate');
  const [finaliseOpen, setFinaliseOpen] = useState(initialAction === 'finalise');
  // Recording that this request was referred to another authority. See
  // OtherAuthorities.tsx: nothing is transmitted, and it is not a status change.
  const [referOpen, setReferOpen] = useState(false);
  // Actually emailing the request to the authority, as opposed to recording that
  // somebody rang them. See OtherAuthorities.tsx: still no integration, but
  // something really leaves the building and the copy is kept.
  const [sendOpen, setSendOpen] = useState(false);
  /* Three failures were invisible here. The request itself was swallowed, so a
     refused or failed read left the dialog saying "Loading…" for ever; the
     status list and the officer list were swallowed, so their pickers came up
     empty; and `act` had a `try` with only a `finally`, so every action run
     through it (status change, reallocation, SLA extension) reported its own
     success message from `refresh(m)` only on success but said NOTHING at all
     when the server refused. */
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const load = () => api.srGet(id).then((v) => { setLoadErr(null); setR(v); }).catch((e: any) => setLoadErr(String(e.message || e)));
  const [meId, setMeId] = useState<string | null>(null);
  useEffect(() => { auth.me().then((u: any) => setMeId(u?.id || null)).catch(() => setMeId(null)); }, []);
  useEffect(() => { load(); api.srStatuses().then(setStatuses).catch((e: any) => setLoadErr(String(e.message || e))); api.srOfficers().then(setOfficers).catch((e: any) => setLoadErr(String(e.message || e))); }, [id]);
  const refresh = (m?: string) => { load(); onChanged(); if (m) setFlash(m); };
  if (!r) return <Modal title="Service Request" onClose={onClose}>{loadErr
    ? <div className="lg-err" role="alert">This request could not be loaded. {loadErr}</div>
    : <div className="lg-text-muted">Loading…</div>}</Modal>;

  const act = async (fn: () => Promise<any>, m: string) => {
    setBusy(true); setLoadErr(null);
    try { await fn(); refresh(m); }
    catch (e: any) { setLoadErr(String(e.message || e)); }
    finally { setBusy(false); }
  };
  /* WHY THERE IS A "RECORDS" TAB, AND WHY IT IS CALLED THAT.
   *
   * The classification and disposal panel was already here, correct and
   * complete, at the very bottom of Details, under eleven fields, the reported
   * details, the photographs and the whole document register. A records
   * specialist asked "when I map a service request to a classification and/or
   * disposal, how do I see this in the records within LGERP", which is the
   * question somebody asks when they have opened the record and not found it. A
   * council records officer will scroll less far than she did.
   *
   * "Records" is the word that person looks for, and it is the word a
   * development application already uses for the same panel (the sub-tab rail in
   * PlanningWorkspace). Two registers carrying one panel under two different
   * paths is the thing she has asked us not to do: it should not matter where
   * you are in the system. */
  /* ---- THE SIX FACES OF ONE REQUEST --------------------------------------
     Renderers rather than six inline blocks guarded by `tab === …`, so the
     shared strip can put each one inside a real tabpanel. This modal drew its
     own strip from a .map over plain buttons — six stops in the keyboard tab
     order inside a dialog, nothing announced as a tab set, and the Records
     panel's own link back ("file this request") had nothing to point at that a
     screen reader could follow. */
  const detailPanel = (key: string) => {
    if (key === 'jobs') return <RequestJobs requestId={id} canEdit={canEdit} />;
    /* Build 33: linked requests (item 10) and parent and child requests (item 11). */
    if (key === 'related') return <><RelatedPanel id={id} canEdit={canEdit && !r.isDraft} onChanged={(m) => refresh(m)} />{!r.isDraft && <FieldServicePanel requestId={id} canEdit={canEdit} />}</>;
    if (key === 'records') {
      /* WHAT THIS REQUEST IS FILED AS AND HOW LONG IT IS KEPT. `canEdit` here
         is the request's own edit permission; the per-document override itself
         is refused server-side without admin.config, and the panel is not
         drawn at all for somebody who may not read it. */
      return <RecordSentencePanel register="service_request" recordId={id} canEdit={canEdit} />;
    }
    if (key === 'workflow') return (
        <div>
          {(r.workflow || []).map((w: any) => (
            <div key={w.seq} className="lg-flex lg-gap-3 lg-items-center lg-service-requests-workspace__request-view-box">
              {/* A step that is not the current one sits on a pale disc, so its
                  number cannot be white: that measured 1.227:1 composited, where
                  4.5:1 is required. Wizard.tsx carried the same pattern and was
                  corrected the same way, by darkening the NUMBER rather than the
                  disc, so the strip still reads as done, current and to come. */}
              <span className={`lg-flex lg-items-center lg-justify-center lg-fs-sm lg-fw-700 lg-service-requests-workspace__request-view-dot ${(w.statusName === r.status) ? 'lg-service-requests-workspace__span-i21--v1a' : 'lg-service-requests-workspace__span-i21--v1b'}`}>{w.seq}</span>
              <div><div className={`${(w.statusName === r.status) ? 'lg-service-requests-workspace__div-i22--v1a' : 'lg-service-requests-workspace__div-i22--v1b'}`}>{w.statusName}</div><div className="lg-fs-sm lg-text-muted">{w.name}{w.slaHours ? ` · target ${w.slaHours}h` : ''}</div></div>
              {w.statusName === r.status && <Badge color={PURPLE}>Current</Badge>}
            </div>
          ))}
          {(!r.workflow || !r.workflow.length) && <div className="lg-text-muted">No workflow configured for this request type.</div>}
          {/* Build 32: the stage's checklist, branches, Finish stage and Reject assignment. */}
          {!r.isDraft && <RequestWorkflowPanel id={id} canEdit={canEdit} officerUserId={r.officerUserId} meId={meId} onChanged={(m) => refresh(m)} />}
        </div>
    );
    if (key === 'history') return <Timeline items={(r.history || []).map((h: any) => ({ when: h.changedAt, title: `${h.from ? h.from + ' → ' : ''}${h.to}`, sub: `${h.by || 'System'}${h.note ? ' — ' + h.note : ''}` }))} empty="No history yet." />;
    if (key === 'comments') return (<div>{canEdit && <SuggestedReply entity="service_request" id={id} onUse={(t) => { try { void navigator.clipboard?.writeText(t); } catch { /* clipboard blocked */ } setFlash('The draft is copied. Paste it into a comment, check it, and share it with the customer.'); }} />}<CommentTab id={id} comments={r.comments || []} canEdit={canEdit} onAdded={() => refresh()} /></div>);
    if (key === 'comms') return (<div><SocialConversation id={id} canEdit={canEdit} onChanged={(m) => refresh(m)} />{canEdit && <EmailReply requestId={id} />}{canEdit && <div className="lg-mb-3"><SendLetter entity="service_request" recordId={id} onSent={() => refresh()} /></div>}<CommTab id={id} comms={r.communications || []} canEdit={canEdit} onAdded={() => refresh()} /></div>);
    if (key === 'sla') return (<div><SlaPanel id={id} /><BreachPanel id={id} canEdit={canEdit} /><SurveyPanel requestId={id} canEdit={canEdit} /><WhoViewed entity="service_request" recordId={id} /></div>);
    return (
        <div className="lg-fs-base lg-service-requests-workspace__line-height-19">
          {/* ---- WHERE THIS WENT, AT THE TOP -----------------------------
              Above the eleven fields, not under them. An officer opening a
              request somebody else referred yesterday needs to know that before
              they ring the resident back, and a panel eleven rows down is a
              panel they find after they have already said the wrong thing. */}
          <ReferralPanel
            referral={r.referral}
            canEdit={canEdit}
            onChange={() => setReferOpen(true)}
            onClear={() => { void act(() => api.srClearReferral(id), 'Referral withdrawn.'); }}
          />
          {/* Beneath the referral, because the referral says where this is NOW
              and this says what has actually been sent and when, including the
              attempts that were refused or failed. The second question is the
              one an officer asks before ringing the resident back. */}
          <ReferralSendList sends={r.referralSends || []} />
          <Row l="Reference" v={r.referenceNumber} />
          <Row l="Category / Type" v={`${r.category || '—'} › ${r.type || '—'}`} />
          <Row l="Customer" v={r.customerId ? <button className="lg-service-requests-workspace__link" onClick={() => onOpenCustomer?.(r.customerId)}>{r.customer} ↗</button> : (r.isAnonymous ? <span className="lg-text-muted">Anonymous</span> : (r.customer || '—'))} />
          <Row l="Property" v={r.property || r.location || '—'} />
          <Row l="Description" v={r.description || '—'} />
          <Row l="Department" v={r.department || '—'} />
          <Row l="Org Structure" v={r.structurePath || 'Not in the Org Structure yet (the request type has no Responsible Officer)'} />
          <Row l="Officer" v={r.officer || 'Unassigned'} />
          <Row l="Action group" v={r.typeDetail?.actionGroup || '—'} />
          <Row l="Priority" v={r.priority ? String(r.priority).charAt(0).toUpperCase() + String(r.priority).slice(1) : ''} />
          <Row l="Lodged by" v={r.lodgedBy} />
          {r.rating && <Row l="Rating" v={'★'.repeat(r.rating) + ` (${r.rating}/5)`} />}

          {(r.typeFields || []).length > 0 && (r.typeFields || []).some((fd: any) => (r.intakeData || {})[fd.fieldKey] != null && (r.intakeData || {})[fd.fieldKey] !== '') && (
            <div className="lg-mt-3 lg-pt-3 lg-service-requests-workspace__border-top-1px-solid-page">
              <div className="lg-fs-sm lg-fw-700 lg-text-muted lg-uppercase lg-mb-1 lg-service-requests-workspace__letter-spacing-04px">Reported details</div>
              {(r.typeFields || []).filter((fd: any) => (r.intakeData || {})[fd.fieldKey] != null && (r.intakeData || {})[fd.fieldKey] !== '').map((fd: any) => {
                const v = (r.intakeData || {})[fd.fieldKey];
                return <Row key={fd.fieldKey} l={fd.label} v={typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v)} />;
              })}
            </div>
          )}

          {/* ---- WHERE IT IS, AND WHO SAYS SO ----------------------------
              The coordinate and its provenance are drawn together, always,
              because they are only useful together. A crew sent to a point
              deserves to know whether a person placed it, a phone did, or it is
              the centroid of a parcel: "read from the resident's photo" and
              "the middle of the rates parcel" are both a latitude and a
              longitude and they are not the same instruction.

              The accuracy is said out loud when it is poor enough to matter. A
              fix the phone itself called 800 m rough is a suburb, not a pin, and
              an officer dispatching from it should know before the crew does. */}
          {r.latitude != null && (
            <div className="lg-mt-3 lg-pt-3 lg-service-requests-workspace__border-top-1px-solid-page">
              <div className="lg-fs-sm lg-fw-700 lg-text-muted lg-uppercase lg-mb-1 lg-service-requests-workspace__letter-spacing-04px">Where it is</div>
              <Row l="Position" v={`${Number(r.latitude).toFixed(6)}, ${Number(r.longitude).toFixed(6)}`} />
              <Row l="How it was placed" v={LOCATION_SOURCE[String(r.locationSource || '')] || 'Not recorded'} />
              {r.locationAccuracyM != null && Number(r.locationAccuracyM) > 50 && (
                <Row l="Could be out by" v={`about ${Math.round(Number(r.locationAccuracyM))} m — treat as approximate`} />
              )}
            </div>
          )}

          <div className="lg-mt-3 lg-pt-3 lg-service-requests-workspace__border-top-1px-solid-page">
            <div className="lg-fs-sm lg-fw-700 lg-text-muted lg-uppercase lg-mb-2 lg-service-requests-workspace__letter-spacing-04px">Photos &amp; files</div>
            <RequestAttachments id={id} attachments={r.attachments || []} canEdit={canEdit} onChanged={() => refresh()} />
          </div>

          {/* THE WHOLE FILE, not just the photographs above. A request's
              documents live in two tables — the photographs a resident sent
              (property.sr_attachment) and anything an officer filed against the
              request (property.attachment) — and "Photos & files" showed one of
              them. The same component draws a development application's file and
              a permit's, from the one containment registry, so the two screens
              cannot come to disagree about what a file is. */}
          <div className="lg-mt-3 lg-pt-3 lg-service-requests-workspace__border-top-1px-solid-page">
            <FileDocuments register="service_request" recordId={id} canEdit={canEdit} title="Documents on this request" />
            <ContentManagerDocuments kind="service_request" id={id} />
            {/* THE SIGNPOST, where the panel used to be. Somebody who has just
                read the "Filed under" column is exactly the person who then
                wants to know what the REQUEST is filed as and who decided it,
                and leaving them to notice a tab they have already scrolled past
                is how the panel came to be invisible in the first place. A link
                and not a second copy of the panel: one place to maintain, and
                one place an officer learns. */}
            <button type="button" className="lg-fs-md lg-mt-3 lg-service-requests-workspace__link" onClick={() => setTab('records')}>
              How this request is classified and how long it is kept
            </button>
          </div>
        </div>
    );
  };

  const tabs: Array<[string, string]> = [['details', 'Details'], ['workflow', 'Workflow'], ['related', 'Related'], ['records', 'Records'], ['history', 'History'], ['comments', 'Comments'], ['comms', 'Communications'], ['sla', 'Service Level'], ['jobs', 'Jobs']];
  return (
    <Modal title={`Service Request ${r.referenceNumber}`} onClose={onClose} wide>
      {flashRegion}
      <div className="lg-flex lg-gap-2 lg-items-center lg-mb-3 lg-wrap">
        <Badge color={r.color}>{r.status}</Badge>
        {r.overdue && <Badge color="var(--lg-red-550)">Overdue</Badge>}
        {r.isPossibleHazard && <Badge color="var(--lg-red-550)">Hazard</Badge>}
        {r.isPossibleClaim && <Badge color="var(--lg-orange-650)">Claim</Badge>}
        {/* 26 November testing: one request per issue, with how many people reported it. */}
        {Number(r.additionalReports) > 0 && <Badge color="var(--lg-brand)">{`Reported by ${Number(r.additionalReports) + 1} people`}</Badge>}
        <span className="lg-fs-md lg-text-muted">Due {fmtDate(r.dueDate)} · Received {fmtDate(r.receivedDate)}</span>
        {r.slaOverridden && <Badge color={brandHex()}>SLA adjusted</Badge>}
        {canSla && r.typeDetail?.slaEditable !== false && <button className="lg-fs-md lg-service-requests-workspace__link" onClick={() => setSlaOpen(true)}>Adjust SLA</button>}
      </div>
      {slaOpen && <SlaEditor id={id} current={r} onClose={() => setSlaOpen(false)} onSaved={() => { setSlaOpen(false); refresh('SLA updated.'); }} />}
      {canEdit && r.isDraft && <div className="lg-banner lg-mb-3" role="status">This is a draft: it has not been lodged yet. Edit it to finish it and submit it.</div>}
      {canEdit && !r.isDraft && (
        <div className="lg-flex lg-gap-2 lg-wrap lg-mb-3">
          <button className="lg-btn--ghost" disabled={busy} onClick={() => setStatusOpen(true)}>Change status…</button>
          <button className="lg-btn--ghost" disabled={busy || r.isFinal} onClick={() => setFinaliseOpen(true)}>Finalise</button>
          <button className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.srAssignToMe(id), 'Assigned to you.')}>Assign to me</button>
          <button className="lg-btn--ghost" disabled={busy} onClick={() => setReallocOpen(true)}>Reallocate…</button>
          {/* Beside Reallocate, because the two are the same question asked of
              two different sets of people: who inside the council owns this, and
              which organisation outside it does. The wording says "record",
              never "send", for the reason the dialog spells out at length. */}
          <button className="lg-btn--ghost" disabled={busy} onClick={() => setReferOpen(true)}>
            {r.referral ? 'Change the referral…' : 'Refer to another authority…'}
          </button>
          {/* TWO BUTTONS, NOT ONE, and the words are the whole difference. The
              one above RECORDS what a person did out of band; this one actually
              emails the request to the authority and keeps the copy. Conflating
              them into a single "Refer" would be how an officer comes to believe
              that recording a referral sent something. */}
          <button className="lg-btn--ghost" disabled={busy} onClick={() => setSendOpen(true)}>Send this request to them…</button>
        </div>
      )}
      {/* Build 33 (item 14): automated customer messages for this request. */}
      {!r.isDraft && <div className="lg-mb-3"><AutoMessagesControl id={id} canEdit={canEdit} onChanged={(m) => refresh(m)} /></div>}
      {referOpen && <ReferDialog requestId={id} reference={r.referenceNumber} current={r.referral}
        onClose={() => setReferOpen(false)}
        onDone={() => { setReferOpen(false); refresh(r.referral ? 'Referral updated.' : 'Referral recorded. Nothing was sent, and the request is still open.'); }} />}
      {sendOpen && <SendOnDialog requestId={id} reference={r.referenceNumber}
        onClose={() => setSendOpen(false)}
        onDone={(m) => { setSendOpen(false); refresh(m); }} />}
      {finaliseOpen && <FinaliseDialog id={id} reference={r.referenceNumber} onClose={() => setFinaliseOpen(false)}
        onSaved={(m) => { setFinaliseOpen(false); refresh(m); }} />}
      {statusOpen && <ChangeStatusDialog current={r} statuses={statuses} onClose={() => setStatusOpen(false)}
        onSaved={(m) => { setStatusOpen(false); refresh(m); }} />}
      {reallocOpen && <ReallocateDialog current={r} officers={officers} onClose={() => setReallocOpen(false)}
        onSaved={(m) => { setReallocOpen(false); refresh(m); }} />}
      {/* The shared tab strip rather than a .map over plain buttons. The
          Details panel links across to Records ("file this request"), which is
          why the strip is CONTROLLED: a strip holding its own selection would
          have been left pointing at Details while Records was on the screen. */}
      <ScreenTabs remember="sr.detail" value={tab} onChange={(k) => setTab(k)}
        tabs={tabs.map(([k, l]) => ({ key: k, label: l, render: () => detailPanel(k) }))} />
    </Modal>
  );
}
/* M16 WP12.04: the works jobs raised from this request, with what they cost.
   Staff only; nothing here is ever shown to the resident. */
function RequestJobs({ requestId, canEdit }: { requestId: string; canEdit: boolean }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => api.jobsForRequest(requestId).then(setD).catch((e: any) => setErr(String(e.message || e)));
  // Build 32 (item 6): a work order, and its visits, can wait for one of the request's actions.
  const [acts, setActs] = useState<any[]>([]);
  useEffect(() => { load(); api.srRequestWorkflow(requestId).then((w: any) => setActs(w.actions || [])).catch(() => setActs([])); }, [requestId]);
  return (
    <div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {d && (d.jobs.length === 0 ? <p className="lg-text-muted">No works job has been raised from this request.</p> :
        <table className="lg-table"><thead><tr>{['Job', 'Status', 'Responsible officer', 'Waits for', 'Cost'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{d.jobs.map((j: any) => <tr key={j.id}><td className="lg-td">{j.jobNumber} {j.name}</td><td className="lg-td">{j.status}</td><td className="lg-td">{j.responsibleOfficer || ''}</td>
            <td className="lg-td">{canEdit && acts.length ? <select className="lg-input lg-m-0" aria-label={`What ${j.jobNumber} waits for`} value={j.waitsForAction || ''} onChange={async (e) => { setErr(null); try { await api.srJobWaitsFor(requestId, j.id, e.target.value || null); await load(); } catch (x: any) { setErr(String(x.message || x)); } }}>
              <option value="">Nothing</option>{acts.map((a: any) => <option key={a.key} value={a.key}>{a.label}{a.done ? ' (done)' : ''}</option>)}</select>
              : (acts.find((a: any) => a.key === j.waitsForAction)?.label || '')}</td>
            <td className="lg-td">{fmtMoney(j.cost)}</td></tr>)}
            <tr><td className="lg-td"><strong>Total</strong></td><td className="lg-td"></td><td className="lg-td"></td><td className="lg-td"></td><td className="lg-td"><strong>{fmtMoney(d.totalCost)}</strong></td></tr></tbody></table>)}
      {canEdit && <button type="button" className="lg-btn--ghost lg-mt-2" disabled={busy} onClick={async () => { setBusy(true); setErr(null); try { await api.jobFromRequest(requestId); await load(); } catch (e: any) { setErr(String(e.message || e)); } finally { setBusy(false); } }}>Raise a works job</button>}
    </div>
  );
}

// ---- Change status (with an optional customer-facing update) ----------------
// iConcierge changes status and, in the same step, lets the officer post a
// comment that can be shared with the customer. We match that and add a
// deliberate two-tick guard before anything is published to the resident.
function ChangeStatusDialog({ current, statuses, onClose, onSaved }: { current: any; statuses: any[]; onClose: () => void; onSaved: (m: string) => void }) {
  const [statusId, setStatusId] = useState('');
  const [comment, setComment] = useState('');
  const [share, setShare] = useState(false);
  const [confirmPublic, setConfirmPublic] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  /* The two required fields here were enforced twice over: named in `err` on the
     press AND holding the button dead, which meant the press that would have
     produced the sentence could not happen. They are the kit's now — marked,
     aria-required, named on a refusal and the cursor moved into the first one.
     The two ticks below are not fields and stay where they are. */
  const form = useDialogForm();
  const selStatus = statuses.find((s) => s.id === statusId);
  const isFinal = !!selStatus?.isFinal;
  /* Build 32: reopening a finalised request needs a reason (item 3), and a
     move the workflow does not allow can be made by a permitted officer with a
     reason (item 2). */
  const reopening = !!current.isFinal && !!selStatus && !selStatus.isFinal;
  const [reopenReason, setReopenReason] = useState('');
  const [refused, setRefused] = useState(false);
  const [override, setOverride] = useState(false);
  const [overrideReason, setOverrideReason] = useState('');
  const [breach, setBreach] = useState<BreachValue>({ code: '', text: '', needed: false, breached: false });
  async function save() {
    if (isFinal && breach.needed) { setErr('This request missed its service level. Choose a breach reason before finalising it.'); return; }
    if (share && !comment.trim()) { setErr('Add the update you want to share with the customer.'); return; }
    if (share && !confirmPublic) { setErr('Please tick “Confirm” to publish this update to the customer.'); return; }
    if (reopening && !reopenReason.trim()) { setErr('Say why the request is being reopened.'); return; }
    if (override && !overrideReason.trim()) { setErr('Give the reason for moving it outside the workflow.'); return; }
    setBusy(true); setErr(null);
    try {
      await api.srChangeStatus(current.id, { statusId, comment: comment.trim() || undefined, commentPublic: share,
        ...(reopening ? { reopenReason: reopenReason.trim() } : {}), ...(override ? { override: true, overrideReason: overrideReason.trim() } : {}),
        ...(isFinal && breach.code ? { breachReasonCode: breach.code, breachReasonText: breach.text.trim() } : {}) });
      onSaved(share && comment.trim() ? 'Status updated — the update was shared with the customer.' : isFinal ? 'Request finalised.' : 'Status updated.');
    } catch (e: any) { const m = String(e.message || e); setErr(m); if (/workflow does not allow/.test(m)) setRefused(true); setBusy(false); }
  }
  return (
    <Modal title={`Change status · ${current.referenceNumber}`} onClose={onClose} footer={
      <div className="lg-flex lg-gap-3">
        <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        {form.whyDisabled}
        <button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving…' : isFinal ? 'Finalise' : 'Save'}</button>
      </div>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      <div className="lg-fs-md lg-text-muted lg-mb-3">Current status: <b>{current.status}</b></div>
      <label className="lg-block lg-service-requests-workspace__lbl" htmlFor={form.id('statusId')}>New status<RequiredMark /></label>
      <select {...form.require('statusId', 'A new status', statusId)} className="lg-input" value={statusId} onChange={(e) => setStatusId(e.target.value)}>
        <option value="">— choose —</option>
        {statuses.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select>
      {isFinal && <div className="lg-fs-md lg-service-requests-workspace__change-status-dialog-card">Finalising this request — a closing comment is required below.</div>}
      {reopening && <>
        <label className="lg-block lg-service-requests-workspace__lbl" htmlFor="reopen-reason">Why is it being reopened?<RequiredMark /></label>
        <textarea id="reopen-reason" className="lg-input" value={reopenReason} onChange={(e) => setReopenReason(e.target.value)} placeholder="Recorded in the history; shared with the customer only if you tick the box below." />
        <div className="lg-hint">Reopening needs the Reopen finalised requests permission.</div>
      </>}
      {refused && <>
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mt-2"><input type="checkbox" checked={override} onChange={(e) => setOverride(e.target.checked)} /> Move it outside the workflow anyway (needs the Override the workflow permission)</label>
        {override && <><label className="lg-block lg-service-requests-workspace__lbl" htmlFor="override-reason">Reason for the override<RequiredMark /></label>
          <textarea id="override-reason" className="lg-input" value={overrideReason} onChange={(e) => setOverrideReason(e.target.value)} /></>}
      </>}
      {/* Required only when the chosen status closes the request, which is why
          the marker and the requirement both follow `isFinal`. */}
      <label className="lg-block lg-service-requests-workspace__lbl" htmlFor={form.id('comment')}>Comment {isFinal ? <RequiredMark /> : null} {share ? <span className="lg-text-success">(shared with the customer)</span> : <span className="lg-text-muted">({isFinal ? 'internal' : 'optional · internal'})</span>}</label>
      <textarea {...(isFinal ? form.require('comment', 'A closing comment', comment) : { id: form.id('comment') })} className="lg-input lg-service-requests-workspace__textarea-i23" value={comment} onChange={(e) => setComment(e.target.value)}
        placeholder={isFinal ? 'How was this request resolved? (required)' : share ? 'Let the customer know what’s happening…' : 'Add an internal note about this status change…'} />
      <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mt-1">
        <input type="checkbox" checked={share} onChange={(e) => { setShare(e.target.checked); if (!e.target.checked) setConfirmPublic(false); }} /> Also share this update with the customer in the app
      </label>
      {share && (
        <div className="lg-mt-2 lg-service-requests-workspace__change-status-dialog-card-2">
          <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-service-requests-workspace__color-amber-800">
            <input type="checkbox" checked={confirmPublic} onChange={(e) => setConfirmPublic(e.target.checked)} /> Confirm — this comment will be visible to the customer
          </label>
        </div>
      )}
      {isFinal && <BreachReasonFields id={current.id} value={breach} onChange={setBreach} />}
    </Modal>
  );
}

// ---- Reallocate to another action officer -----------------------------------
function ReallocateDialog({ current, officers, onClose, onSaved }: { current: any; officers: any[]; onClose: () => void; onSaved: (m: string) => void }) {
  const [officerId, setOfficerId] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  async function save() {
    setBusy(true); setErr(null);
    try {
      const o = officers.find((x) => x.id === officerId);
      await api.srReallocate(current.id, { officerUserId: officerId });
      onSaved(`Reallocated to ${o?.name || 'the selected officer'}.`);
    } catch (e: any) { setErr(e.message || String(e)); setBusy(false); }
  }
  return (
    <Modal title={`Reallocate · ${current.referenceNumber}`} onClose={onClose} footer={
      <div className="lg-flex lg-gap-3">
        <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        {form.whyDisabled}
        <button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving…' : 'Reallocate'}</button>
      </div>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      <div className="lg-fs-md lg-text-muted lg-mb-3">Currently assigned to: <b>{current.officer || 'Unassigned'}</b></div>
      <label className="lg-block lg-service-requests-workspace__lbl" htmlFor={form.id('officerId')}>New action officer<RequiredMark /></label>
      <select {...form.require('officerId', 'An action officer', officerId)} className="lg-input" value={officerId} onChange={(e) => setOfficerId(e.target.value)}>
        <option value="">— choose —</option>
        {officers.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
      </select>
    </Modal>
  );
}

function Row({ l, v }: { l: string; v: any }) { return <div className="lg-flex"><div className="lg-text-muted lg-service-requests-workspace__width-150px">{l}</div><div className="lg-flex-1">{v}</div></div>; }
function Timeline({ items, empty }: { items: any[]; empty: string }) {
  if (!items.length) return <div className="lg-text-muted">{empty}</div>;
  return <div>{items.map((it, i) => <div key={i} className="lg-flex lg-gap-3 lg-service-requests-workspace__request-view-box">
    <div className="lg-fs-sm lg-text-muted lg-service-requests-workspace__width-90px">{fmtDate(it.when)}</div>
    <div><div className="lg-fw-600 lg-fs-base">{it.title}</div><div className="lg-fs-md lg-text-muted">{it.sub}</div></div>
  </div>)}</div>;
}
/**
 * The four origins of a coordinate, in the words an officer needs.
 *
 * Not the stored codes. "photo" on a dispatch screen is not an instruction;
 * "read from the photo the resident took" tells a supervisor both how good the
 * position is and how to check it. The parcel case is the one most worth
 * spelling out, because it is the one that looks like a fix and is not: a
 * hotspot report that treats forty parcel centroids as forty sightings is
 * measuring the register rather than the street.
 */
const LOCATION_SOURCE: Record<string, string> = {
  photo: 'Read from the photo the resident took',
  device: 'The resident pressed “use my location”',
  property: 'The centre of the property in the council’s register',
  staff: 'Placed by an officer',
};

function RequestAttachments({ id, attachments, canEdit, onChanged }: { id: string; attachments: any[]; canEdit: boolean; onChanged: () => void }) {
  const [pending, setPending] = useState<any[]>([]);
  const [isPublic, setIsPublic] = useState(false);
  // The comment box's second tick, for the same reason and in the same words:
  // sharing is the irreversible half of this decision (see AttachmentVisibility
  // below on why un-sharing is not an undo), and a photograph is harder to check
  // at a glance than a sentence is.
  const [confirmPublic, setConfirmPublic] = useState(false);
  const [busy, setBusy] = useState(false);
  const { ask, node: confirmNode } = useConfirm();
  // The file whose visibility is being changed, or null. One dialog for the
  // panel rather than one per tile.
  const [visFile, setVisFile] = useState<any | null>(null);
  /* The upload had a `finally` and no `catch`, and the delete was a bare await.
     Either refusal rejected the promise, `onChanged` never ran, the file list
     stayed exactly as it was and nothing was said, so a refused upload was
     indistinguishable from one the officer had not pressed.

     Both the refusal and the confirmation go through useFlash now, which is the
     product's one banner: the live regions are rendered on every pass and only
     the MESSAGE is conditional, so a screen reader is not being asked to notice
     a region appearing; a failure stays until it is replaced; and a success
     clears itself after the one duration the whole app uses. */
  const flash = useFlash();
  const upload = async () => {
    if (!pending.length) return;
    if (isPublic && !confirmPublic) {
      flash.setFlash(`Please tick “Confirm” to share ${pending.length === 1 ? 'this file' : 'these files'} with the customer, or untick “Visible to the customer in the app” to keep ${pending.length === 1 ? 'it' : 'them'} internal.`, 'fail');
      return;
    }
    setBusy(true); flash.setFlash(null);
    try {
      for (const f of pending) await api.srAddAttachment(id, { ...f, isPublic });
      const n = pending.length;
      setPending([]); setIsPublic(false); setConfirmPublic(false); onChanged();
      flash.setFlash(`${n} file${n === 1 ? '' : 's'} uploaded — ${isPublic ? 'the customer can see ' + (n === 1 ? 'it' : 'them') + ' in the app' : (n === 1 ? 'it is' : 'they are') + ' internal'}.`);
    }
    catch (e: any) { flash.setFlash(String(e?.message || e), 'fail'); }
    finally { setBusy(false); }
  };
  const del = async (aid: string) => {
    if (await ask({
      title: 'Remove this file?',
      consequence: 'The file is deleted from the request and from the council\'s store. If the customer could see it in the app, it disappears from there too. Nothing here can bring it back, so it would have to be uploaded again.',
      confirmLabel: 'Remove the file',
      danger: true,
    }) === null) return;
    flash.setFlash(null);
    try { await api.srDeleteAttachment(aid); onChanged(); } catch (e: any) { flash.setFlash(String(e?.message || e), 'fail'); }
  };
  return (
    <div>
      {confirmNode}
      {flash.flashRegion}
      {attachments.length > 0
        ? <div className="lg-flex lg-wrap lg-gap-3 lg-items-start">{attachments.map((a: any) => (
            <div key={a.id} className="lg-service-requests-workspace__request-attachments-box">
              <AttachmentThumb att={a} />
              {/* WHAT THE PHOTOGRAPH ITSELF SAYS, under the thumbnail.
                  A resident's report now carries up to five, each with the
                  position and date its phone wrote into it, and that answers the
                  question an officer actually asks about a report that looks
                  wrong: five pictures taken four hundred metres apart are
                  somebody reporting a street rather than a pothole, and one
                  dated two years ago is a picture of something already fixed.
                  Drawn only when the photograph carries it, because most do
                  not and an empty line per tile is noise. */}
              {(a.takenOn || a.latitude != null) && (
                <div className="lg-fs-xs lg-text-muted lg-mt-1 lg-service-requests-workspace__line-height-13">
                  {a.takenOn ? <div title="The date the camera recorded">{String(a.takenOn).slice(0, 10)}</div> : null}
                  {a.latitude != null && (
                    <div title={`The camera recorded this position: ${a.latitude}, ${a.longitude}`}>
                      <DIcon k="map-pin" size={9} /> geotagged
                    </div>
                  )}
                </div>
              )}
              {canEdit && <button onClick={() => del(a.id)} aria-label={`Delete the attachment ${a.fileName || a.name || ''}`.trim()} title="Delete this attachment" className="lg-text-white lg-pointer lg-fs-sm lg-service-requests-workspace__request-attachments-btn"><span aria-hidden="true">×</span></button>}
              {/* A real control, not a hover affordance, and its accessible name
                  carries the file it is about — a grid of tiles otherwise offers
                  a screen reader eight buttons all called "Change". It is shown
                  only to an officer who may edit, because the route behind it
                  needs the same tier the upload does and a control the server
                  will refuse is worse than no control. */}
              {canEdit && (
                <button type="button" onClick={() => setVisFile(a)}
                  aria-label={`Change who can see ${a.filename || 'this file'} (currently ${a.isPublic ? 'shared with the customer' : 'internal'})`}
                  className="lg-fs-xs lg-mt-1 lg-block lg-text-left lg-service-requests-workspace__link">
                  Change
                </button>
              )}
            </div>))}</div>
        : <div className="lg-text-muted lg-fs-md">No files yet.</div>}
      {canEdit && (
        <div className="lg-mt-3 lg-pt-3 lg-service-requests-workspace__border-top-1px-dashed-grey-50">
          <FilePicker files={pending} onChange={setPending} />
          {pending.length > 0 && (
            <>
              <div className="lg-flex lg-gap-3 lg-items-center lg-mt-3 lg-wrap">
                <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={isPublic} onChange={(e) => { setIsPublic(e.target.checked); if (!e.target.checked) setConfirmPublic(false); }} /> Visible to the customer in the app</label>
                <button className="lg-btn" disabled={busy} onClick={upload}>{busy ? 'Uploading…' : `Upload ${pending.length} file${pending.length === 1 ? '' : 's'}`}</button>
              </div>
              {/* The default, said out loud. It used to be an unticked box and
                  nothing else, so "internal" was communicated by silence. */}
              {!isPublic && <div className="lg-fs-sm lg-text-muted lg-mt-1">{pending.length === 1 ? 'This file is kept internal' : 'These files are kept internal'} — the customer will not see {pending.length === 1 ? 'it' : 'them'} on their request.</div>}
              {isPublic && (
                <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mt-2 lg-service-requests-workspace__request-form-card-3">
                  <input type="checkbox" checked={confirmPublic} onChange={(e) => setConfirmPublic(e.target.checked)} /> Confirm — {pending.length === 1 ? 'this file' : 'these files'} will be visible to the customer
                </label>
              )}
            </>
          )}
        </div>
      )}
      {visFile && (
        <AttachmentVisibility att={visFile} onClose={() => setVisFile(null)}
          onDone={(m) => { setVisFile(null); onChanged(); flash.setFlash(m); }} />
      )}
    </div>
  );
}

/* =============================================================================
 * WHO CAN SEE THIS FILE — changing it after it has been uploaded.
 *
 * There was no way to change this at all. An officer who attached a photograph
 * privately and then wanted the resident to see it had to DELETE it and upload
 * it again, which throws away the capture date, the uploader, the disposal
 * sentence and the EDRMS mapping and replaces them with today's. The server side
 * of this (SrService.setAttachmentVisibility) explains why that is a records
 * failure rather than a fiddly workaround.
 *
 * A DIALOG RATHER THAN A SECOND TICK BOX ON THE TILE, for two reasons. A tile is
 * 86 pixels wide and there is no room in it for a sentence anybody would read,
 * and the two directions of this change are NOT symmetrical, so they do not both
 * fit behind one toggle:
 *
 *   • SHARING asks for the same amber confirm the comment box asks for. A photo
 *     deserves it MORE than a sentence does, not less: an officer can see at a
 *     glance what a sentence says, and cannot see what is in the corner of a
 *     photograph — the neighbour's house number, the other car's plate, the face
 *     at the window, the inspection of the property next door.
 *   • UN-SHARING asks for nothing, because hesitating over it is the wrong
 *     instinct: if a photograph should not be in front of the resident, the
 *     useful thing is for it to stop being shown now. What it DOES say is what
 *     it is not. It stops the file being shown from this moment on. It is not a
 *     recall: the resident may have opened it and their phone may have kept a
 *     copy. An officer who thinks they have unsent something will not do the
 *     things that actually deal with it.
 * ===========================================================================*/
function AttachmentVisibility({ att, onClose, onDone }: { att: any; onClose: () => void; onDone: (message: string) => void }) {
  const sharing = att.isPublic !== true;             // what pressing the button would DO
  const [confirmPublic, setConfirmPublic] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    if (sharing && !confirmPublic) { setErr('Please tick “Confirm” to make this file visible to the customer.'); return; }
    setBusy(true); setErr(null);
    try {
      await api.srSetAttachmentVisibility(att.id, sharing);
      onDone(sharing
        ? `“${att.filename}” is now visible to the customer in the app.`
        : `“${att.filename}” is no longer shown to the customer.`);
    } catch (e: any) { setErr(String(e?.message || e)); setBusy(false); }
  };
  return (
    <Modal title="Who can see this file?" onClose={onClose} footer={
      <div className="lg-flex lg-gap-3">
        <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button className="lg-btn" disabled={busy} onClick={save}>
          {busy ? 'Saving…' : sharing ? 'Share with the customer' : 'Stop showing it to the customer'}
        </button>
      </div>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-fs-base lg-fw-600 lg-mb-2">{att.filename}</div>
      <div className="lg-fs-md lg-text-muted lg-mb-3">
        {att.isPublic
          ? 'The customer can see this file on their request in the app.'
          : 'This file is internal. The customer cannot see it on their request in the app.'}
      </div>
      {sharing ? (
        <>
          <div className="lg-fs-md lg-mb-2">
            Sharing it puts it on the customer’s own request in the app, where they can open it and save it. Check what else is in the picture first: another property, a number plate, a street number, or a person who has not asked to be photographed.
          </div>
          <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-service-requests-workspace__request-form-card-3">
            <input type="checkbox" checked={confirmPublic} onChange={(e) => setConfirmPublic(e.target.checked)} /> Confirm — this file will be visible to the customer
          </label>
        </>
      ) : (
        <div className="lg-fs-md">
          This stops the file being shown to the customer from now on. It does not take it back: the customer has been able to see it until now, so they may already have opened it or kept a copy. If that matters, deal with it directly as well.
        </div>
      )}
    </Modal>
  );
}
/* A COMMENT BEING WRITTEN SURVIVES A LOOK AT ANOTHER TAB (testers, 6 November).
   The comment box lives in the Comment tab, and the tab is unmounted when the
   officer opens History or Details to check something, so a half-written
   comment was thrown away. The draft is held here, per request, for as long as
   the page is open, and cleared when the comment is posted. Nothing is written
   to the browser's storage: it is a draft, not a record. */
const commentDrafts = new Map<string, { body: string; files: any[]; toCustomer: boolean }>();
function CommentTab({ id, comments, canEdit, onAdded }: any) {
  const draft = commentDrafts.get(id);
  const [body, setBody] = useState(draft?.body || '');
  const [files, setFiles] = useState<any[]>(draft?.files || []);
  const [toCustomer, setToCustomer] = useState(!!draft?.toCustomer);
  useEffect(() => {
    if (body || files.length || toCustomer) commentDrafts.set(id, { body, files, toCustomer });
    else commentDrafts.delete(id);
  }, [id, body, files, toCustomer]);
  const [confirmPublic, setConfirmPublic] = useState(false);
  const [busy, setBusy] = useState(false);
  // Guard against accidentally publishing an internal note: sharing with the
  // customer needs a second, explicit tick (mirrors iConcierge's confirm step).
  const blocked = toCustomer && !confirmPublic;
  /* Build 33 (item 13): staff tagged with @ in an internal note. */
  const [mentions, setMentions] = useState<Array<{ id: string; name: string }>>([]);
  const [postErr, setPostErr] = useState<string | null>(null);
  const add = async () => {
    if ((!body.trim() && !files.length) || blocked) return;
    setBusy(true); setPostErr(null);
    try { await api.srComment(id, { body, isInternal: !toCustomer, attachments: files, mentions: toCustomer ? [] : mentions.map((m) => m.id) }); setBody(''); setFiles([]); setToCustomer(false); setConfirmPublic(false); setMentions([]); onAdded(); }
    catch (e: any) { setPostErr(String(e?.message || e)); }
    finally { setBusy(false); }
  };
  return <div>
    {canEdit && (
      <div className="lg-p-3 lg-mb-4 lg-service-requests-workspace__comment-tab-card">
        {postErr && <div className="lg-err lg-mb-2" role="alert">{postErr}</div>}
        <MentionBox value={body} onChange={setBody} mentions={mentions} onMentions={setMentions} enabled={!toCustomer} placeholder="Add a comment… (type @ to mention a colleague in an internal note)" />
        <FilePicker files={files} onChange={setFiles} label="Attach" />
        <div className="lg-flex lg-gap-3 lg-items-center lg-mt-3 lg-wrap">
          <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={toCustomer} onChange={(e) => { setToCustomer(e.target.checked); if (!e.target.checked) setConfirmPublic(false); }} /> Visible to the customer in the app</label>
          <button className="lg-btn lg-ml-auto" disabled={busy || (!body.trim() && !files.length) || blocked} onClick={add}>{busy ? 'Posting…' : 'Add comment'}</button>
        </div>
        {toCustomer && (
          <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mt-2 lg-service-requests-workspace__request-form-card-3">
            <input type="checkbox" checked={confirmPublic} onChange={(e) => setConfirmPublic(e.target.checked)} /> Confirm — this comment will be visible to the customer
          </label>
        )}
      </div>
    )}
    {comments.length === 0 && <div className="lg-text-muted">No comments yet.</div>}
    {comments.map((c: any, i: number) => (
      <div key={c.id || i} className="lg-service-requests-workspace__comment-tab-box">
        <div className="lg-flex lg-gap-2 lg-items-center">
          <span className="lg-fw-600 lg-fs-base">{c.author || 'Staff'}</span>
          <span className="lg-fs-sm lg-text-muted">{fmtDate(c.createdAt)}</span>
          {c.isInternal === false ? <Badge color="var(--lg-success)">Shared with customer</Badge> : <Badge color={MUT}>Internal</Badge>}
        </div>
        {c.body && c.body !== '(attachment)' && <div className="lg-fs-base lg-mt-1 lg-service-requests-workspace__color-blue-750">{c.body}</div>}
        {(c.attachments || []).length > 0 && <div className="lg-flex lg-wrap lg-gap-2 lg-mt-2">{c.attachments.map((a: any) => <AttachmentThumb key={a.id} att={a} />)}</div>}
      </div>
    ))}
  </div>;
}
function CommTab({ id, comms, canEdit, onAdded }: any) {
  const [f, setF] = useState<any>({ kind: 'phone', direction: 'inbound' }); const [busy, setBusy] = useState(false);
  const add = async () => { setBusy(true); try { await api.srCommunication(id, f); setF({ kind: 'phone', direction: 'inbound' }); onAdded(); } finally { setBusy(false); } };
  return <div>
    {canEdit && <div className="lg-flex lg-gap-2 lg-mb-3 lg-wrap">
      {/* Same unnamed pair as the waste booking drawer's communications log:
          a toolbar strip with no label and no heading strip above it. */}
      <select aria-label="How this communication happened" className="lg-input lg-mb-0 lg-service-requests-workspace__width-auto" value={f.kind} onChange={(e) => setF((s: any) => ({ ...s, kind: e.target.value }))}>{['phone', 'email', 'letter', 'note', 'sms'].map((k) => <option key={k}>{k}</option>)}</select>
      <select aria-label="Which way this communication went" className="lg-input lg-mb-0 lg-service-requests-workspace__width-auto" value={f.direction} onChange={(e) => setF((s: any) => ({ ...s, direction: e.target.value }))}><option value="inbound">Inbound</option><option value="outbound">Outbound</option></select>
      <input className="lg-input lg-mb-0 lg-flex-1" placeholder="Subject / note" value={f.subject || ''} onChange={(e) => setF((s: any) => ({ ...s, subject: e.target.value, body: e.target.value }))} />
      <button className="lg-btn" disabled={busy} onClick={add}>Log</button>
    </div>}
    <Timeline items={comms.map((c: any) => ({ when: c.occurredAt, title: `${c.kind} (${c.direction})`, sub: c.subject || c.body }))} empty="No communications logged." />
  </div>;
}

// ---- Kanban -----------------------------------------------------------------
function Kanban({ canEdit = true }: { canEdit?: boolean }) {
  const [lanes, setLanes] = useState<any[]>([]);
  const [view, setView] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ id: string; from: string } | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const [finalising, setFinalising] = useState<{ id: string; ref?: string } | null>(null);
  const [moving, setMoving] = useState<{ id: string; from: string; to: string; ref?: string; toName?: string } | null>(null);
  // Swallowed before: a refused or failed load emptied every lane, and an empty
  // Kanban reads as "no open requests" rather than "the board did not load".
  const [mine, setMine] = useState('');
  const load = () => api.srKanban(mine || undefined).then((r) => { setErr(null); setLanes(r); }).catch((e: any) => { setErr(String(e.message || e)); setLanes([]); });
  useEffect(() => { load(); }, [mine]);

  /* ---- The move, separated from the DROP that used to be its only caller ----
     Dragging a card was the only way to move a request between stages: a mouse
     gesture with no keyboard equivalent anywhere, which fails WCAG 2.1.1
     (Keyboard, Level A) and 2.5.7 (Dragging Movements, AA). The logic is
     unchanged, it just no longer lives inside the drop handler, so the "Move to"
     select on each card can call exactly the same thing. */
  async function moveTo(id: string, from: string, laneKey: string) {
    const d = { id, from };
    if (d.from === laneKey) return;
    // Finalising requires a closing comment — prompt for it instead of moving
    // silently. The move happens only once the comment is provided.
    if (laneKey === 'finalised') {
      const card = lanes.flatMap((l) => l.cards).find((c: any) => c.id === d.id);
      setFinalising({ id: d.id, ref: card?.referenceNumber });
      return;
    }
    /* A MOVE ASKS WHY (build 26, staff testing 16 November: "you can change the
       status in the kanban board without being prompted to leave a comment").
       The same comment box as Change status: it goes on the request's
       comments, and can be shared with the customer. */
    const card = lanes.flatMap((l) => l.cards).find((c: any) => c.id === d.id);
    setMoving({ id: d.id, from: d.from, to: laneKey, ref: card?.referenceNumber, toName: lanes.find((l) => l.key === laneKey)?.name });
  }
  async function commitMove(m: { id: string; from: string; to: string }, comment: string, commentPublic: boolean) {
    const d = { id: m.id, from: m.from }; const laneKey = m.to;
    // Optimistic move.
    setLanes((prev) => {
      let moved: any = null;
      const next = prev.map((l) => l.key === d.from ? { ...l, cards: l.cards.filter((c: any) => { if (c.id === d.id) { moved = c; return false; } return true; }), count: l.count - 1 } : l);
      return next.map((l) => l.key === laneKey && moved ? { ...l, cards: [moved, ...l.cards], count: l.count + 1 } : l);
    });
    setBusy(true); setErr(null);
    try { await api.srMoveStage(d.id, laneKey, { comment: comment.trim() || undefined, commentPublic }); } catch (e: any) { setErr(e.message || 'Could not move the request'); } finally { setBusy(false); load(); }
  }

  function drop(laneKey: string) {
    const d = drag; setOver(null); setDrag(null);
    if (!d) return;
    moveTo(d.id, d.from, laneKey);
  }

  return (
    <div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-3 lg-mb-3"><label className="lg-label" htmlFor="sr-kanban-mine">Requests</label><MineFilter id="sr-kanban-mine" value={mine} onChange={setMine} /></div>
      {canEdit && <div className="lg-fs-md lg-text-muted lg-mb-3">Tip: drag a card between columns to move the request to that stage.</div>}
      <div className={`lg-grid lg-gap-4 lg-service-requests-workspace__div-i24 ${(busy) ? 'lg-service-requests-workspace__div-i24--v1a' : 'lg-service-requests-workspace__div-i24--v1b'}`} style={cssVars({ '--lg-service-requests-workspace-i24-grid-template-columns': cssPx(`repeat(${lanes.length || 4}, 1fr)`) })}>
        {lanes.map((l) => (
          <div key={l.key}
            onDragOver={(e) => { if (drag && canEdit) { e.preventDefault(); setOver(l.key); } }}
            onDragLeave={() => setOver((o) => (o === l.key ? null : o))}
            onDrop={(e) => { e.preventDefault(); drop(l.key); }}
            className={`lg-p-3 lg-service-requests-workspace__kanban-box lg-service-requests-workspace__div-i25 ${(over === l.key) ? 'lg-service-requests-workspace__div-i25--v1a' : 'lg-service-requests-workspace__div-i25--v1b'}`} style={cssVars({ '--lg-service-requests-workspace-i25-border': cssPx(`1px ${over === l.key ? 'dashed var(--lg-brand)' : 'solid var(--lg-brand-edge)'}`) })}>
            <div className="lg-text-center lg-fw-700 lg-text-brand">{l.name}</div>
            <div className="lg-text-center lg-fs-sm lg-text-muted lg-mb-3">{l.count} Requests</div>
            {/* ---- The card, and the two things it has to be doable without a
                mouse --------------------------------------------------------
                It was one `<div onClick draggable>`: OPENING a request needed a
                click on a div with no tab stop and no key handling, and MOVING
                one between stages needed a drag, which a keyboard cannot
                perform at all. WCAG 2.1.1 (Keyboard, Level A) for both, and
                2.5.7 (Dragging Movements) for the drag.

                The wrapper keeps `draggable` and the drag handlers untouched, so
                the mouse behaves exactly as before. Inside it the card text is a
                real button that opens the request, and the "Move to" select
                calls the very same `moveTo` the drop handler calls, so a
                keyboard user has both actions with no new behaviour invented. */}
            {l.cards.map((c: any) => (
              <div key={c.id}
                draggable={canEdit}
                onDragStart={(e) => { setDrag({ id: c.id, from: l.key }); e.dataTransfer.effectAllowed = 'move'; }}
                onDragEnd={() => { setDrag(null); setOver(null); }}
                className={`lg-mb-2 lg-service-requests-workspace__kanban-band lg-service-requests-workspace__div-i26 ${(canEdit) ? 'lg-service-requests-workspace__div-i26--v1a' : 'lg-service-requests-workspace__div-i26--v1b'} ${(drag?.id === c.id) ? 'lg-service-requests-workspace__div-i26--v2a' : 'lg-service-requests-workspace__div-i26--v2b'}`} style={cssVars({ '--lg-service-requests-workspace-i26-border-left': cssPx(`4px solid ${c.overdue ? 'var(--lg-red-550)' : 'var(--lg-success)'}`) })}>
                <button type="button" onClick={() => setView(c.id)}
                  className="lg-block lg-w-full lg-text-left lg-p-0 lg-pointer lg-service-requests-workspace__kanban-btn">
                  <span className={`lg-block lg-fs-sm lg-fw-700 ${(c.overdue) ? 'lg-service-requests-workspace__span-i27--v1a' : 'lg-service-requests-workspace__span-i27--v1b'}`}>Reference No: {c.referenceNumber}</span>
                  <span className="lg-block lg-fs-md lg-fw-600 lg-service-requests-workspace__margin-sp-1-0">{c.type}</span>
                  <span className="lg-block lg-fs-sm lg-text-muted">{c.location}</span>
                </button>
                {canEdit && lanes.length > 1 && (
                  <select aria-label={`Move request ${c.referenceNumber} to another stage`} value=""
                    onChange={(e) => { const to = e.target.value; e.target.value = ''; if (to) moveTo(c.id, l.key, to); }}
                    className="lg-mt-2 lg-w-full lg-fs-sm lg-text-muted lg-service-requests-workspace__kanban-input">
                    <option value="">Move to…</option>
                    {lanes.filter((x) => x.key !== l.key).map((x) => <option key={x.key} value={x.key}>{x.name}</option>)}
                  </select>
                )}
              </div>
            ))}
          </div>
        ))}
      </div>
      {view && <RequestView id={view} canEdit={canEdit} onClose={() => setView(null)} onChanged={load} />}
      {finalising && <FinaliseDialog id={finalising.id} reference={finalising.ref}
        onClose={() => { setFinalising(null); load(); }}
        onSaved={() => { setFinalising(null); load(); }} />}
      {moving && <MoveCommentDialog reference={moving.ref} toName={moving.toName || moving.to}
        onClose={() => setMoving(null)}
        onMove={(comment, share) => { const m = moving; setMoving(null); commitMove(m, comment, share); }} />}
    </div>
  );
}

// ---- A move on the Kanban board, with its comment (26) -------------------------
function MoveCommentDialog({ reference, toName, onClose, onMove }: { reference?: string; toName: string; onClose: () => void; onMove: (comment: string, share: boolean) => void }) {
  const [comment, setComment] = useState('');
  const [share, setShare] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <Modal title={`Move ${reference || 'the request'} to ${toName}`} onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" onClick={() => {
        if (share && !comment.trim()) { setErr('Add the update you want to share with the customer, or untick sharing it.'); return; }
        onMove(comment, share);
      }}>Move</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <label className="lg-label" htmlFor="lg-kanban-move-comment">Comment</label>
      <textarea id="lg-kanban-move-comment" className="lg-input" rows={3} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Why it is moving, or what has been done" />
      <div className="lg-hint">Recorded on the request's comments. Leave it empty to move without a comment.</div>
      <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mt-2"><input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} /> Share this comment with the customer in the app</label>
    </Modal>
  );
}

// ---- Finalise a request (closing comment required) --------------------------
// Used when a card is dragged into the Kanban "Finalised" lane: finalising must
// always capture a comment explaining how the request was resolved.
function FinaliseDialog({ id, reference, onClose, onSaved }: { id: string; reference?: string; onClose: () => void; onSaved: (m: string) => void }) {
  const [comment, setComment] = useState('');
  const [share, setShare] = useState(false);
  const [confirmPublic, setConfirmPublic] = useState(false);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  /* Build 33: the breach reason (item 15) and the open children (item 11). */
  const [breach, setBreach] = useState<BreachValue>({ code: '', text: '', needed: false, breached: false });
  const [fam, setFam] = useState<any>(null);
  const [withChildren, setWithChildren] = useState(false);
  /* 26 November testing: closing an issue closes the requests linked to it in one go by default. */
  useEffect(() => { api.srFamily(id).then((f: any) => { setFam(f); if (Number(f?.openChildren) > 0) setWithChildren(true); }).catch(() => setFam(null)); }, [id]);
  async function save() {
    if (share && !confirmPublic) { setErr('Please tick “Confirm” to publish this update to the customer.'); return; }
    if (breach.needed) { setErr('This request missed its service level. Choose a breach reason before finalising it.'); return; }
    if (breach.code === 'OTHER' && !breach.text.trim()) { setErr('Say why, in your own words, when the breach reason is Other.'); return; }
    setBusy(true); setErr(null);
    try {
      const res: any = await api.srFinalise(id, { comment: comment.trim(), commentPublic: share, ...(breach.code ? { breachReasonCode: breach.code, breachReasonText: breach.text.trim() } : {}), ...(withChildren ? { finaliseChildren: true } : {}) });
      onSaved(withChildren ? `Request finalised, with ${res?.childrenFinalised ?? 0} child request${res?.childrenFinalised === 1 ? '' : 's'}${res?.failedChildren?.length ? `. Not finalised: ${res.failedChildren.join('; ')}` : ''}.` : 'Request finalised.');
    } catch (e: any) { setErr(e.message || String(e)); setBusy(false); }
  }
  return (
    <Modal title={`Finalise request${reference ? ' · ' + reference : ''}`} onClose={onClose} footer={
      <div className="lg-flex lg-gap-3">
        <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        {form.whyDisabled}
        <button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Finalising…' : 'Finalise'}</button>
      </div>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      <div className="lg-fs-md lg-mb-3 lg-service-requests-workspace__finalise-dialog-card">Finalising closes this request. A closing comment is required.</div>
      <label className="lg-block lg-service-requests-workspace__lbl" htmlFor={form.id('comment')}>Closing comment <RequiredMark /></label>
      <textarea {...form.require('comment', 'A closing comment', comment)} className="lg-input lg-service-requests-workspace__min-height-84px" autoFocus value={comment} onChange={(e) => setComment(e.target.value)} placeholder="How was this request resolved? (required)" />
      <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mt-1">
        <input type="checkbox" checked={share} onChange={(e) => { setShare(e.target.checked); if (!e.target.checked) setConfirmPublic(false); }} /> Also share this with the customer in the app
      </label>
      {share && (
        <div className="lg-mt-2 lg-service-requests-workspace__change-status-dialog-card-2">
          <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-service-requests-workspace__color-amber-800">
            <input type="checkbox" checked={confirmPublic} onChange={(e) => setConfirmPublic(e.target.checked)} /> Confirm — this comment will be visible to the customer
          </label>
        </div>
      )}
      <BreachReasonFields id={id} value={breach} onChange={setBreach} />
      {fam?.openChildren > 0 && <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mt-3">
        <input type="checkbox" checked={withChildren} onChange={(e) => setWithChildren(e.target.checked)} /> Also finalise its {fam.openChildren} linked request{fam.openChildren === 1 ? '' : 's'} with this closing comment (each customer is told under their own reference)
      </label>}
      <div className="lg-fs-md lg-text-muted lg-mt-2">Everyone who linked their report to this request is told when it is finalised, together with the person who lodged it.</div>
    </Modal>
  );
}

// ---- Manage request types ---------------------------------------------------

/* THE BULK ACTIONS THIS SCREEN OFFERS, and the ones it deliberately does not.
 *
 * Gloria's ask was "bulk make things public or not public, active or not active
 * etc", and the visible columns are the clue to the rest: a council setting up
 * its catalogue reassigns an action group across a dozen types when a team
 * reorganises, and sets the same service duration across a family of types in
 * one sitting. Those four are here.
 *
 * CATEGORY IS NOT, and the reason is worth writing down so nobody adds it as an
 * obvious omission. A type's category is STAMPED ON EVERY REQUEST created
 * against it (`service_request.category_id`, copied at creation and re-derived
 * when a request's type changes). Recategorising types in bulk would leave the
 * catalogue saying one thing and the requests already lodged saying another, and
 * there is no honest bulk answer to whether the history should be restated.
 * That is a decision somebody takes one type at a time, looking at it. An action
 * group is stamped the same way but means something different: it names who
 * works the request from here, so requests already open staying with the team
 * already working them is the correct outcome rather than a discrepancy, and the
 * confirmation says exactly that.
 */
type BulkAction = {
  key: string;
  /** What the officer picks in the action list. A full phrase, not a verb. */
  label: string;
  field: SrTypeBulkField;
  /** Fixed for the on/off actions; chosen in the dialog for the other two. */
  value?: SrTypeBulkValue;
  needs?: 'group' | 'days' | 'officer';
};
const BULK_ACTIONS: BulkAction[] = [
  { key: 'public-on', label: 'Make them public, so residents can lodge them', field: 'isPublic', value: true },
  { key: 'public-off', label: 'Make them not public, so residents cannot lodge them', field: 'isPublic', value: false },
  { key: 'active-on', label: 'Make them active, so they can be chosen for new requests', field: 'isActive', value: true },
  { key: 'active-off', label: 'Make them inactive, so they cannot be chosen for new requests', field: 'isActive', value: false },
  { key: 'group', label: 'Set the action group that new requests are routed to', field: 'actionGroupId', needs: 'group' },
  { key: 'sla', label: 'Set the service duration', field: 'slaMinutes', needs: 'days' },
  /* Build 48: places the types in the Org Structure, from the officer's position. */
  { key: 'officer', label: 'Set the Responsible Officer, which places them in the Org Structure', field: 'responsibleOfficerId', needs: 'officer' },
];

function ManageTypes({ canAdmin, kind = 'service' }: { canAdmin: boolean; kind?: string }) {
  const [rows, setRows] = useState<any[]>([]);
  const [edit, setEdit] = useState<any | 'new' | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const councillor = kind === 'councillor';
  const [selected, setSelected] = useState<string[]>([]);
  const [chosen, setChosen] = useState('');
  const [running, setRunning] = useState<BulkAction | null>(null);
  const [groups, setGroups] = useState<any[]>([]);
  const [outcome, setOutcome] = useState<SrTypeBulkResult | null>(null);
  const { ask, node: confirmNode } = useConfirm();
  const outcomeRef = useRef<HTMLDivElement>(null);
  // Both swallowed before: an empty type catalogue reads as a council that has
  // configured no request types, and an empty action-group list quietly removed
  // the choice of who a type routes to.
  const [err, setErr] = useState<string | null>(null);
  /* EVERYTHING THAT IS NOT THE CATALOGUE ITSELF. `err` above is the grid's own
     error cell, which DataGrid draws IN PLACE OF the empty state, so it is
     shown only when there are no rows — and it should only ever be about the
     read that fills those rows. The action groups and the two writes below
     were all reporting through it, which meant two things at once: a refused
     Delete was being offered as the reason the catalogue looked empty, and on
     a council that HAS request types (the normal case) a refused Delete or a
     failed action-group load was drawn nowhere at all and the menu simply
     closed. They get a banner of their own above the grid. */
  const [sideErr, setSideErr] = useState<string | null>(null);
  useEffect(() => { api.srTypes(undefined, { kind }).then((r) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e.message || e)); setRows([]); }); }, [kind, reloadKey]);
  useEffect(() => { if (canAdmin) api.srActionGroups().then((g) => { setGroups(g); setSideErr(null); }).catch((e: any) => { setGroups([]); setSideErr(`The action groups could not be loaded, so a type cannot be routed to a team. ${String(e.message || e)}`); }); }, [canAdmin]);
  /* The result is a sentence, and focus moves to it. Closing the dialog would
   * otherwise put focus back on a Continue button that has just been disabled by
   * the selection clearing, which drops a keyboard user at the top of the
   * document with nothing said. Landing them on what happened is both the
   * announcement and somewhere sensible to be. */
  useEffect(() => { if (outcome) outcomeRef.current?.focus(); }, [outcome]);

  /* A COUNCILLOR TYPE IS NEVER PUBLIC. The two catalogues never cross, and the
   * API refuses it. Leaving the action in the list so the server can say no
   * would be offering something that cannot work, so the councillor variant of
   * this screen does not offer it at all. */
  const available = BULK_ACTIONS.filter((a) => !(councillor && a.field === 'isPublic'));
  const statusStyle: any = { active: { c: 'var(--lg-success)', l: 'Active' }, expired: { c: 'var(--lg-red-550)', l: 'Expired' }, scheduled: { c: 'var(--lg-orange-650)', l: 'Scheduled' }, inactive: { c: MUT, l: 'Inactive' } };
  const cols: GridCol[] = [
    { key: 'name', label: 'Request Description' },
    { key: 'category', label: 'Category' },
    { key: 'slaMinutes', label: 'Service Duration', render: (r) => r.slaMinutes ? `${Math.round(r.slaMinutes / 1440)} days` : '—', value: (r) => r.slaMinutes || 0 },
    { key: 'actionGroup', label: 'Action Group' },
    /* Build 48: who the type belongs to, and where that puts it in the Org Structure. */
    { key: 'responsibleOfficer', label: 'Responsible Officer', render: (r) => r.responsibleOfficer || <span className="lg-text-muted">Not set</span>, value: (r) => r.responsibleOfficer || '' },
    { key: 'department', label: 'Department', render: (r) => r.department || r.structureUnit || '—', value: (r) => r.structurePath || '' },
    { key: 'status', label: 'Status', render: (r) => { const s = statusStyle[r.status] || statusStyle.active; return <Badge color={s.c}>{s.l}</Badge>; }, value: (r) => r.status },
    { key: 'isPublic', label: 'Public', render: (r) => r.isPublic ? <Badge color={PURPLE}>Public</Badge> : <span className="lg-text-muted">—</span>, value: (r) => r.isPublic ? 1 : 0 },
  ];
  const actions: GridAction[] = [
    { label: 'Edit', onClick: (r) => setEdit(r), hide: () => !canAdmin },
    { label: 'Duplicate', onClick: async (r) => { setSideErr(null); try { await api.srCloneType(r.id); setReloadKey((k) => k + 1); } catch (e: any) { setSideErr(e?.message || String(e)); } }, hide: () => !canAdmin },
    { label: 'Delete', onClick: async (r) => {
      if (await ask({
        title: `Delete request type "${r.name}"?`,
        consequence: 'The type leaves the catalogue with its target time and its routing, so nobody can choose it for a new request. Requests already lodged against it are not deleted. If you only want to stop it being used, make it inactive instead, which keeps the setup.',
        confirmLabel: 'Delete the request type',
        danger: true,
      }) === null) return;
      setSideErr(null); try { await api.srDeleteType(r.id); setReloadKey((k) => k + 1); } catch (e: any) { setSideErr(e?.message || String(e)); } }, hide: () => !canAdmin },
  ];
  const actionId = useId();
  return (
    <div>
      {confirmNode}
      {sideErr && <div className="lg-err lg-mb-3" role="alert">{sideErr}</div>}
      {/* What the last bulk change actually did, in words, and focusable so the
          officer is put on it when the dialog closes. `role="status"` rather
          than an alert: it is the report of something that worked. */}
      {outcome && (
        <div ref={outcomeRef} tabIndex={-1} role="status" aria-live="polite"
          className="lg-mb-4 lg-fs-md lg-service-requests-workspace__manage-types-card">
          <div className="lg-fw-600">{outcome.detail}</div>
          {outcome.outcomes.some((o) => o.changed) && (
            <ul className="lg-p-0 lg-service-requests-workspace__margin-sp-2-0-0-sp-5">
              {outcome.outcomes.filter((o) => o.changed).map((o) => <li key={o.id} className="lg-mb-1">{o.detail}</li>)}
            </ul>
          )}
          <button type="button" className="lg-btn--ghost lg-mt-3" onClick={() => setOutcome(null)}>Dismiss this summary</button>
        </div>
      )}
      <DataGrid gridId={councillor ? 'cr:types' : 'sr:types'} columns={cols} rows={rows} error={err} actions={actions}
        createLabel={canAdmin ? 'Add Request Type' : undefined} onCreate={canAdmin ? () => setEdit('new') : undefined}
        onRowClick={(r) => canAdmin && setEdit(r)} empty={councillor
          ? emptyState('No councillor request types yet.', 'A type is a kind of matter a councillor can raise on a resident\'s behalf, and it is kept separate from the resident service request catalogue on purpose. Add one with Add Request Type above, before councillors start using the app.')
          : emptyState('No request types yet.', 'A type is a kind of job a resident or an officer can ask the council to do, and it carries the target time and the team the job goes to. Add one with Add Request Type above, before anybody lodges a request.')}
        selection={canAdmin ? {
          selected, onChange: setSelected,
          rowLabel: (r: any) => String(r.name || 'this request type'),
          noun: 'request type', nounPlural: 'request types',
          bar: (ids: string[]) => (
            <>
              <label htmlFor={actionId} className="lg-fs-md">Bulk change</label>
              <select id={actionId} className="lg-input lg-mb-0 lg-fs-md lg-service-requests-workspace__manage-types-input"
                value={chosen} disabled={!ids.length} onChange={(e) => setChosen(e.target.value)}>
                <option value="">Choose what to change…</option>
                {available.map((a) => <option key={a.key} value={a.key}>{a.label}</option>)}
              </select>
              {/* Was `disabled={!ids.length || !chosen}`, a dead Continue beside a
                  select still reading "Choose what to change…". It stays live and
                  says which of the two it is waiting for, and puts the cursor in
                  the list when that is the one. */}
              <button type="button" className="lg-btn"
                onClick={() => {
                  if (!ids.length) { setSideErr('Tick the request types you want to change first, then choose what to change.'); return; }
                  if (!chosen) { setSideErr('Choose what to change from the list beside this button.'); document.getElementById(actionId)?.focus(); return; }
                  setSideErr(null); setRunning(available.find((a) => a.key === chosen) || null);
                }}>Continue…</button>
            </>
          ),
        } : undefined} />
      {running && (
        <BulkTypeChanges action={running} ids={selected} groups={groups}
          onClose={() => setRunning(null)}
          onDone={(res) => { setRunning(null); setChosen(''); setSelected([]); setOutcome(res); setReloadKey((k) => k + 1); }} />
      )}
      {edit && <TypeForm type={edit === 'new' ? null : edit} kind={kind} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); setReloadKey((k) => k + 1); }} />}
    </div>
  );
}
/**
 * The confirmation for a bulk change to the request-type catalogue.
 *
 * The preview it draws comes from the SERVER, not from the grid's copy of the
 * rows: the same code that will do the work decides what would change and writes
 * nothing while deciding. So the list of names an officer reads here cannot
 * disagree with what the button does, and it already accounts for a type a
 * colleague changed in the drawer a minute ago.
 *
 * It is a `Modal`, so focus moves into it and is trapped, Escape closes it, and
 * focus is restored on the way out, all of that being `useDialog`'s work, not this
 * component's.
 */
function BulkTypeChanges({ action, ids, groups, onClose, onDone }: {
  action: BulkAction; ids: string[]; groups: any[];
  onClose: () => void; onDone: (result: SrTypeBulkResult) => void;
}) {
  const [group, setGroup] = useState('');
  // A group has to be CHOSEN before anything is previewed, and "" is a real
  // answer ("route these nowhere"), so the fact that the officer has answered is
  // tracked separately rather than inferred from an empty string.
  const [groupChosen, setGroupChosen] = useState(false);
  const [days, setDays] = useState('');
  const [officers, setOfficers] = useState<any[]>([]);
  useEffect(() => { if (action.needs === 'officer') api.srStructureOfficers().then((r) => setOfficers(r || [])).catch((e: any) => setErr(String(e?.message || e))); }, [action.needs]);
  const [preview, setPreview] = useState<SrTypeBulkResult | null>(null);
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const ackId = useId(); const valueId = useId();

  const dayCount = /^\d+$/.test(days) ? Number(days) : NaN;
  const value: SrTypeBulkValue | undefined =
    action.needs === 'group' || action.needs === 'officer' ? (groupChosen ? (group || null) : undefined)
      : action.needs === 'days' ? (dayCount >= 1 && dayCount <= 365 ? dayCount * 1440 : undefined)
        : action.value;
  const groupName = group ? (groups.find((g) => g.id === group)?.name ?? null) : null;

  useEffect(() => {
    if (value === undefined) { setPreview(null); return; }
    let live = true;
    // A short wait so typing "10" in the days box is one preview and not two.
    const t = setTimeout(() => {
      api.srBulkTypes({ ids, field: action.field, value, preview: true })
        .then((r) => { if (live) { setPreview(r); setErr(null); } })
        .catch((e: any) => { if (live) { setPreview(null); setErr(e?.message || String(e)); } });
    }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [ids, action.field, value]);

  // Only a change to PUBLIC has to be said out loud, and only when something
  // would really become public. Turning publication off, or re-running a change
  // that has already happened, needs no second gate.
  const needsAck = !!preview?.requiresAcknowledgement;
  const nothingToDo = !!preview && preview.changed === 0;

  async function apply() {
    if (value === undefined) return;
    setBusy(true); setErr(null);
    try {
      onDone(await api.srBulkTypes({ ids, field: action.field, value, ...(needsAck ? { acknowledgePublic: true } : {}) }));
    } catch (e: any) { setErr(e?.message || String(e)); setBusy(false); }
  }

  const changing = (preview?.outcomes || []).filter((o) => o.changed);
  const unchanged = preview ? preview.unchanged : 0;
  const dayWord = Number.isFinite(dayCount) ? `${dayCount} day${dayCount === 1 ? '' : 's'}` : 'that many days';

  /* What becomes true. One paragraph per action, written out rather than
   * assembled from fragments, because these are the sentences that decide
   * whether somebody publishes an asbestos complaint by accident. */
  const consequence =
    action.field === 'isPublic' && action.value === true ? (
      <>
        Making a request type public does two things at once. A resident will be able to lodge it themselves in the resident app,
        and the AI intake will be able to classify a resident's own words as it, because a request type only joins the
        classifier's candidate set once it is public and active. A type that is not public is not quietly passed over: a resident
        who describes one is told to contact the council instead. Several types in a catalogue are deliberately not public for
        that reason, because they are regulatory or statutory matters a council opens with a statement rather than a web form,
        such as an asbestos complaint, illegal building work, industrial pollution, noxious weeds or a dog attack, and one of
        those may still be happening while the resident is typing. Read the names below and be sure every one of them is
        something a resident should be able to report online.
      </>
    ) : action.field === 'isPublic' ? (
      <>
        These request types will no longer be offered in the resident app, and the AI intake will stop classifying anything as
        them. A resident who describes one will be told to contact the council rather than having their words filed as the
        nearest type that is still public. Requests already lodged against them are not affected.
      </>
    ) : action.field === 'isActive' && action.value === false ? (
      <>
        These request types will no longer be available for a new request, from staff, from a resident or from the AI intake.
        Work already under way is not touched: every request already open against them keeps its type, its officer, its workflow
        and its due date, and staff carry on working it to the end. Retention is unaffected as well, because the records module
        sentences a request against its type's code, and an inactive type keeps its code and stays on the Records mapping screen
        marked inactive.
      </>
    ) : action.field === 'isActive' ? (
      <>
        These request types become available for new requests again. A type is only offered to residents in the app if it is
        public as well, so making one active does not by itself put it in front of anybody outside the council.
      </>
    ) : action.field === 'actionGroupId' ? (
      <>
        New requests of these types will be routed to {groupName ? <b>{groupName}</b> : 'no action group at all'}. Requests
        already open against them stay with the team already working them, because a request's action group is stamped on it when
        it is created and is not re-read from the catalogue afterwards.
      </>
    ) : action.field === 'responsibleOfficerId' ? (
      <>
        These request types take their Directorate, Department, Section and Team from where the Responsible Officer&apos;s position
        sits in the Org Structure, and their open requests move with them. A new request that nobody in the team takes goes to the
        Responsible Officer. Finalised requests keep where they were.
      </>
    ) : (
      <>
        A request lodged from now on will be given a due date {dayWord} after it is received. Requests already open against these
        types keep the due date they were already given, so nothing on the overdue list moves. To change one of those, change the
        SLA on the request itself, where the override records who changed it and why.
      </>
    );

  return (
    <Modal title="Change several request types at once" onClose={onClose} wide
      footer={<>
        <span className="lg-fs-sm lg-text-muted lg-service-requests-workspace__margin-right-auto">{action.label}</span>
        <button className="lg-btn--ghost" onClick={onClose}>Cancel, change nothing</button>
        {/* `!preview` is a LOADING state, not a required field: this dialog must
            not apply a bulk change before it has read back what the change would
            do, and there is nothing for the officer to fill in. It reads like a
            required-field gap to the census in staffnavtest.js and is left as it
            is for that reason. `nothingToDo` and the acknowledgement tick are
            both explained in words in the body above. */}
        <button className="lg-btn" title="Still reading back what this change would do." disabled={busy || !preview || nothingToDo || (needsAck && !ack)} onClick={apply}>
          {busy ? 'Applying…' : changing.length ? `Change ${changing.length} request type${changing.length === 1 ? '' : 's'}` : 'Change them'}
        </button>
      </>}>
      {err && <div className="lg-err" role="alert">{err}</div>}

      {action.needs === 'group' && (
        <>
          <label className="lg-block lg-service-requests-workspace__lbl" htmlFor={valueId}>Action group</label>
          <select id={valueId} className="lg-input" value={group}
            onChange={(e) => { setGroup(e.target.value); setGroupChosen(true); setAck(false); }}>
            <option value="">No action group</option>
            {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select>
        </>
      )}
      {action.needs === 'officer' && (
        <>
          <label className="lg-block lg-service-requests-workspace__lbl" htmlFor={valueId}>Responsible Officer</label>
          <select id={valueId} className="lg-input" value={group}
            onChange={(e) => { setGroup(e.target.value); setGroupChosen(true); setAck(false); }}>
            <option value="">No Responsible Officer</option>
            {officers.map((o: any) => <option key={o.id} value={o.id}>{o.name}{o.position ? ` (${o.position})` : ''}{o.path ? ` · ${o.path}` : ''}</option>)}
          </select>
        </>
      )}
      {action.needs === 'days' && (
        <>
          <label className="lg-block lg-service-requests-workspace__lbl" htmlFor={valueId}>Service duration (days)</label>
          <input id={valueId} className="lg-input lg-service-requests-workspace__max-width-160px" type="number" min={1} max={365} value={days}
            onChange={(e) => { setDays(e.target.value); setAck(false); }} />
        </>
      )}

      {value === undefined
        ? <div className="lg-fs-md lg-text-muted">
            Choose {action.needs === 'days' ? 'a whole number of days, between one day and a year' : 'an action group'} to see what would change.
          </div>
        : (
          <>
            <div className="lg-fs-md lg-mt-3 lg-service-requests-workspace__line-height-165">{consequence}</div>
            <div className="lg-group-head lg-mt-4" >
              {preview ? (changing.length ? `These ${changing.length === 1 ? 'is the request type' : `are the ${changing.length} request types`} that would change` : 'Nothing would change') : 'Working out what would change…'}
            </div>
            {preview && (
              <>
                <ul className="lg-p-0 lg-fs-md lg-service-requests-workspace__bulk-type-changes-ul">
                  {changing.map((o) => (
                    <li key={o.id} className="lg-mb-1">
                      <b>{o.name}</b>
                      {o.openRequests > 0 && <span className="lg-text-muted"> ({o.openRequests} open request{o.openRequests === 1 ? '' : 's'})</span>}
                      <div className="lg-text-muted">{o.detail}</div>
                    </li>
                  ))}
                </ul>
                {/* The ones that already read that way are said out loud too. An
                    officer who is told "12 changed" when two of them were already
                    right learns not to trust the number. */}
                <div className="lg-fs-md lg-text-muted lg-mt-3">{preview.detail}</div>
              </>
            )}
            {needsAck && (
              <label htmlFor={ackId} className="lg-flex lg-gap-2 lg-items-start lg-fs-md lg-mt-4 lg-p-3 lg-service-requests-workspace__bulk-type-changes-card">
                <input id={ackId} type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="lg-mt-1" />
                <span>I have read the list above, and every request type on it is one a resident should be able to lodge online.</span>
              </label>
            )}
          </>
        )}
    </Modal>
  );
}

function TypeForm({ type, onClose, onSaved, kind = 'service' }: { type: any | null; onClose: () => void; onSaved: () => void; kind?: string }) {
  const [cats, setCats] = useState<any[]>([]); const [groups, setGroups] = useState<any[]>([]); const [vendors, setVendors] = useState<any[]>([]);
  const [workflows, setWorkflows] = useState<any[]>([]);
  const [structures, setStructures] = useState<any[]>([]);
  // New councillor types are not public (never offered on the resident portal).
  const [f, setF] = useState<any>(type || { slaEditable: true, isActive: true, isPublic: kind === 'councillor' ? false : false, kind });
  const [seg, setSeg] = useState('details');
  const [fields, setFields] = useState<any[]>([]);
  const [fieldsLoaded, setFieldsLoaded] = useState(!type?.id);   // new type: nothing to load
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  /* DECLARED HERE RATHER THAN IN THE JSX, and that is load-bearing. The name box
     lives on the "details" segment, and this dialog has five segments: declaring
     the requirement where the box is drawn would mean that with any other segment
     open the form believed nothing was required and Save would post a nameless
     request type. `require()` reports the requirement on every render; the props
     it returns are spread onto the box when that segment happens to be the one on
     screen. */
  const nameField = form.require('name', 'A request type name', f.name);
  /* Six pickers, every one of them silent: two had no catch at all (an
     unhandled rejection and an empty dropdown) and four swallowed. Between them
     they decide the category, the action group, the vendor, the workflow, the
     org unit and the fee structure a request type routes to, so a failed load
     produced a type saved with none of them and nothing said about why the
     lists were empty. */
  useEffect(() => {
    const fail = (e: any) => setErr(String(e.message || e));
    api.srCategories().then(setCats).catch(fail); api.srActionGroups().then(setGroups).catch(fail); api.srVendors().then(setVendors).catch(fail);
    api.srWorkflows().then(setWorkflows).catch(fail); api.feeStructures().then(setStructures).catch(fail);
  }, []);
  // The type's own extra questions. Swallowed before, so a failed load left the
  // list blank and saving would have written that blank over the real fields.
  useEffect(() => { if (type?.id) api.srTypeFields(type.id).then((fs) => { setFields(fs); setFieldsLoaded(true); }).catch((e: any) => setErr(String(e.message || e))); }, [type?.id]);
  const days = (m: any) => m ? Math.round(m / 1440) : '';
  const set = (k: string) => (e: any) => setF((s: any) => ({ ...s, [k]: e.target.value }));
  /* Build 48 (Changes v12): the type's Directorate, Department, Section and
     Team are not chosen here. They are where its Responsible Officer's position
     sits in the Org Structure (People & Payroll), shown read-only, and they move
     when the officer's position does. */
  const [srStruct, setSrStruct] = useState<Awaited<ReturnType<typeof api.srStructure>> | null>(null);

  const [structOfficers, setStructOfficers] = useState<any[]>([]);
  useEffect(() => { api.srStructureOfficers().then((r) => setStructOfficers(r || [])).catch(() => setStructOfficers([])); }, []);
  const levelName = (slot: string) => srStruct?.levels?.find((l) => l.slot === slot)?.name || ({ directorate: 'Directorate', department: 'Department', section: 'Section', team: 'Team' } as any)[slot];
  const chooseOfficer = (id: string) => {
    const o = structOfficers.find((x: any) => x.id === id);
    setF((x: any) => ({ ...x, responsibleOfficerId: id || null, responsibleOfficer: o?.name || (id ? x.responsibleOfficer : null),
      ...(o ? { responsibleEmail: o.email || x.responsibleEmail, structurePath: o.path, directorate: o.directorate, department: o.department, section: o.section, team: o.team }
            : !id ? { structurePath: null, directorate: null, department: null, section: null, team: null } : {}) }));
  };
  const saveStructOpt = async (patch: any) => {
    try { await api.srSaveStructureOptions(patch); setSrStruct(await api.srStructure()); } catch (e: any) { setErr(String(e?.message || e)); }
  };
  useEffect(() => { api.srStructure().then(setSrStruct).catch(() => setSrStruct(null)); }, []);
  const teamUnit = groups.find((g: any) => g.id === f.actionGroupId)?.structurePath || null;
  const setFld = (i: number, patch: any) => setFields((fs) => fs.map((x, j) => j === i ? { ...x, ...patch } : x));
  async function save() {
    setBusy(true); setErr(null);
    try {
      // Only rewrite intake fields once we've actually loaded them, so saving an
      // existing type before its fields arrive can't wipe them.
      const dto: any = { ...f, kind: f.kind || kind, slaMinutes: f.slaDays != null && f.slaDays !== '' ? Number(f.slaDays) * 1440 : f.slaMinutes };
      if (fieldsLoaded) dto.fields = fields.filter((x) => x.label?.trim());
      await api.srSaveType(dto); onSaved();
    }
    catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  // 'Records' sits beside the SLA and the fee because it is one more fact
  // about the TYPE — where this kind of record files and how long the council
  // keeps it — decided once here rather than per document. See
  // apps/web/src/RecordsMapping.tsx and db/migrations/0219.
  const segs = [['details', 'Details'], ['sla', 'SLA & Routing'], ['fields', 'Intake Fields'],
                ['records', 'Records'], ['guidance', 'Guidance'], ['customer', 'Customer']];
  return (
    <Modal title={kind === 'councillor' ? 'Councillor Request Type' : 'Service Request Type'} onClose={onClose} wide
      footer={<><span className="lg-fs-sm lg-text-muted lg-service-requests-workspace__margin-right-auto">{f.name || 'New request type'}</span><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving…' : 'Save request type'}</button></>}>
      {form.banner}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-1 lg-mb-4 lg-service-requests-workspace__border-bottom-1px-solid-brand-edge">
        {segs.map(([k, l]) => <button key={k} onClick={() => setSeg(k)} className={`lg-pointer lg-fs-md lg-service-requests-workspace__type-form-btn ${(seg === k) ? 'lg-service-requests-workspace__button-i28--v1a' : 'lg-service-requests-workspace__button-i28--v1b'}`}>{l}</button>)}
      </div>

      {seg === 'details' && <div>
        <label className="lg-block lg-service-requests-workspace__lbl" htmlFor={nameField.id}>Request Type<RequiredMark /></label>
        <input {...nameField} className="lg-input" value={f.name || ''} onChange={set('name')} />
        <label className="lg-block lg-service-requests-workspace__lbl">Request Category</label>
        <select className="lg-input" value={f.categoryId || ''} onChange={set('categoryId')}><option value="">Not set</option>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        <label className="lg-block lg-service-requests-workspace__lbl">Public Description</label>
        <textarea className="lg-input lg-service-requests-workspace__min-height-60px" value={f.publicDescription || ''} onChange={set('publicDescription')} />
        <label className="lg-block lg-service-requests-workspace__lbl">Description Synonyms <span className="lg-fw-400 lg-text-muted">— help the AI match spoken requests</span></label>
        <input className="lg-input" value={f.synonyms || ''} onChange={set('synonyms')} placeholder="e.g. Abandoned, Vehicle, Car, Dumped" />
        <div className="lg-flex lg-gap-4 lg-mt-2">
          <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={!!f.isPossibleHazard} onChange={(e) => setF((s: any) => ({ ...s, isPossibleHazard: e.target.checked }))} /> Possible hazard</label>
          <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={!!f.isPossibleClaim} onChange={(e) => setF((s: any) => ({ ...s, isPossibleClaim: e.target.checked }))} /> Possible claim</label>
        </div>

        <div className="lg-mt-4 lg-p-4 lg-service-requests-workspace__comment-tab-card">
          <div className="lg-fs-md lg-fw-700 lg-text-brand lg-mb-2">Availability</div>
          <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mb-2"><input type="checkbox" checked={f.isActive !== false} onChange={(e) => setF((s: any) => ({ ...s, isActive: e.target.checked }))} /> Active <span className="lg-text-muted">— available to staff for new requests</span></label>
          <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={!!f.isPublic} onChange={(e) => setF((s: any) => ({ ...s, isPublic: e.target.checked }))} /> Publicly available <span className="lg-text-muted">— offered in the resident / mobile app</span></label>
          <div className="lg-flex lg-gap-3 lg-mt-2">
            <div className="lg-flex-1"><label className="lg-block lg-service-requests-workspace__lbl">Available from</label><DateInput type="date" className="lg-input" value={f.availableFrom ? String(f.availableFrom).slice(0, 10) : ''} onChange={set('availableFrom')} /></div>
            <div className="lg-flex-1"><label className="lg-block lg-service-requests-workspace__lbl">Expiry date</label><DateInput type="date" className="lg-input" value={f.expiryDate ? String(f.expiryDate).slice(0, 10) : ''} onChange={set('expiryDate')} /></div>
          </div>
          <div className="lg-fs-sm lg-text-muted lg-mt-2">Outside these dates (or when inactive) the type is hidden from new requests and the public app. Existing requests are unaffected.</div>
        </div>
      </div>}

      {seg === 'sla' && <div>
        <div className="lg-p-3 lg-mb-3 lg-service-requests-workspace__comment-tab-card">
          <div className="lg-fs-md lg-fw-700 lg-text-brand lg-mb-2">Fee</div>
          <label className="lg-block lg-service-requests-workspace__lbl">Fee structure <span className="lg-fw-400 lg-text-muted">— price this request through the Fees module</span></label>
          <select className="lg-input" value={f.feeStructureId || ''} onChange={(e) => setF((s: any) => ({ ...s, feeStructureId: e.target.value || null }))}>
            <option value="">None — use the flat fee below</option>
            {structures.map((s) => <option key={s.id} value={s.id}>{s.name}{s.moduleCode ? ` · ${s.moduleCode}` : ''}</option>)}
          </select>
          {f.feeStructureId
            ? <div className="lg-fs-sm lg-text-brand lg-mt-1">The structure's drivers (e.g. bins, collections) are added as intake questions and the fee is calculated by the engine when the request is lodged. The flat fee below is ignored.</div>
            : <div className="lg-flex lg-gap-3 lg-mt-2">
                <div className="lg-flex-1"><label className="lg-block lg-service-requests-workspace__lbl">Flat fee ($)</label><input className="lg-input" type="number" value={f.feeAmount ?? ''} onChange={(e) => setF((s: any) => ({ ...s, feeAmount: e.target.value === '' ? null : Number(e.target.value) }))} /></div>
              </div>}
        </div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1"><label className="lg-block lg-service-requests-workspace__lbl">Default SLA (business days)</label><input className="lg-input" type="number" value={f.slaDays ?? days(f.slaMinutes)} onChange={set('slaDays')} /></div>
          <div className="lg-flex-1"><label className="lg-block lg-service-requests-workspace__lbl">Response target (hours)</label><input className="lg-input" type="number" value={f.responseMinutes != null ? Math.round(f.responseMinutes / 60) : ''} onChange={(e) => setF((s: any) => ({ ...s, responseMinutes: e.target.value === '' ? null : Number(e.target.value) * 60 }))} /></div>
        </div>
        <label className="lg-flex lg-gap-2 lg-items-center lg-mt-3 lg-service-requests-workspace__lbl lg-service-requests-workspace__label-i17"><input type="checkbox" checked={f.slaEditable !== false} onChange={(e) => setF((s: any) => ({ ...s, slaEditable: e.target.checked }))} /> Allow permitted users to adjust the SLA on individual requests</label>
        <div className="lg-mt-3">
          <label className="lg-block lg-service-requests-workspace__lbl">Duplicate window (days)</label>
          <input className="lg-input lg-service-requests-workspace__max-width-160px" type="number" min={1} max={365} placeholder="default (90)"
            value={f.duplicateWindowDays ?? ''} onChange={(e) => setF((s: any) => ({ ...s, duplicateWindowDays: e.target.value === '' ? null : Number(e.target.value) }))} />
          <Lead tone="plain" className="lg-service-requests-workspace__lead-i30">How long an open request of this type keeps flagging new reports at the same/nearby location as possible duplicates. Short for fast-moving issues (e.g. a missed bin — 1–2 days); longer for slow ones (e.g. a pothole — a few weeks). Leave blank for the default (90 days).</Lead>
        </div>
        <div className="lg-service-requests-workspace__type-form-band" />
        <label className="lg-block lg-service-requests-workspace__lbl">Workflow</label>
        <select className="lg-input" value={f.workflowId || ''} onChange={set('workflowId')}><option value="">Default workflow</option>{workflows.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select>
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1"><label className="lg-block lg-service-requests-workspace__lbl">Action Group</label><select className="lg-input" value={f.actionGroupId || ''} onChange={set('actionGroupId')}><option value="">Not set</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></div>
          <div className="lg-flex-1"><label className="lg-block lg-service-requests-workspace__lbl">Third Party Vendor</label><select className="lg-input" value={f.vendorId || ''} onChange={set('vendorId')}><option value="">Not set</option>{vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></div>
        </div>
        <div className="lg-mt-3 lg-p-3 lg-service-requests-workspace__comment-tab-card">
          <div className="lg-fs-md lg-fw-700 lg-text-brand lg-mb-1">Org Structure</div>
          <Lead tone="plain" className="lg-service-requests-workspace__lead-i30">{`Service Requests follow the Org Structure set up in People & Payroll${srStruct?.structure ? ` (${srStruct.structure})` : ''}. Visibility, the dashboards, the lists, routing to teams and escalations all use it.`}</Lead>
          {srStruct && <>
            {/* Build 55: the one checkbox (FormRow.tsx): 16px, theme colour, 8px gap, the box on the first line. */}
            <Check className="lg-mt-2" checked={!!srStruct.restrictVisibility} onChange={(v) => saveStructOpt({ restrictVisibility: v })}>Who sees which request follows the Org Structure: an officer sees the requests allocated to them and the ones they created; a people leader also sees the requests of everyone whose position reports up to theirs; the manager of a unit sees every request in that unit and the units under it. Administrators of Service Requests see all.</Check>
            <Check checked={srStruct.notifyOfficer !== false} onChange={(v) => saveStructOpt({ notifyOfficer: v })}>Email the Responsible Officer every new request, with its details and the answers to the type's questions</Check>
          </>}
        </div>
        <div className="lg-mt-3">
          {/* Build 50 (Changes v13): one control, labelled. The list holds every
              person with a position in the Org Structure; the search box and the
              Responsible Email box are gone (the email follows the officer). */}
          <label className="lg-block lg-service-requests-workspace__lbl" htmlFor="sr-officer">Responsible Officer</label>
          <select id="sr-officer" className="lg-input" value={f.responsibleOfficerId || ''} onChange={(e) => chooseOfficer(e.target.value)}>
            <option value="">Not set</option>
            {f.responsibleOfficerId && !structOfficers.some((o: any) => o.id === f.responsibleOfficerId) && <option value={f.responsibleOfficerId}>{f.responsibleOfficer || 'The current officer'}</option>}
            {structOfficers.map((o: any) => <option key={o.id} value={o.id}>{o.name}{o.position ? ` (${o.position})` : ''}{o.path ? ` · ${o.path}` : ''}</option>)}
          </select>
          {f.responsibleOfficerId && <button type="button" className="lg-btn--ghost lg-fs-sm lg-mt-1" onClick={() => chooseOfficer('')}>Clear the Responsible Officer</button>}
          <Lead tone="plain" className="lg-service-requests-workspace__lead-i30">{`Choosing the officer fills the ${levelName('directorate')}, ${levelName('department')}, ${levelName('section')} and ${levelName('team')} from where their position sits in the Org Structure, and their email becomes the responsible email. Requests of this type with no officer go to them.`}</Lead>
        </div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1"><label className="lg-block lg-service-requests-workspace__lbl" htmlFor="sr-type-dir">{levelName('directorate')}</label><input id="sr-type-dir" className="lg-input" readOnly value={f.directorate || ''} placeholder="From the Responsible Officer" /></div>
          <div className="lg-flex-1"><label className="lg-block lg-service-requests-workspace__lbl" htmlFor="sr-type-dept">{levelName('department')}</label><input id="sr-type-dept" className="lg-input" readOnly value={f.department || ''} placeholder="From the Responsible Officer" /></div>
        </div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1"><label className="lg-block lg-service-requests-workspace__lbl" htmlFor="sr-type-sect">{levelName('section')}</label><input id="sr-type-sect" className="lg-input" readOnly value={f.section || ''} placeholder="From the Responsible Officer" /></div>
          <div className="lg-flex-1"><label className="lg-block lg-service-requests-workspace__lbl" htmlFor="sr-type-team">{levelName('team')}</label><input id="sr-type-team" className="lg-input" readOnly value={f.team || ''} placeholder="From the Responsible Officer" /></div>
        </div>
        <div className="lg-fs-sm lg-text-muted lg-mt-1">
          {f.responsibleOfficerId
            ? (f.structurePath ? `Org Structure: ${f.structurePath}. These follow the officer's position; to change them, choose another officer or move the position in People & Payroll, Org Structure.` : 'Saving fills these from the officer\'s position in the Org Structure.')
            : teamUnit ? `No Responsible Officer, so the type takes the unit of its action group: ${teamUnit}.` : 'No Responsible Officer and no action group unit, so requests of this type have no place in the Org Structure yet.'}
        </div>
      </div>}

      {seg === 'fields' && <div>
        <div className="lg-p-3 lg-mb-3 lg-service-requests-workspace__comment-tab-card">
          <div className="lg-fs-md lg-fw-700 lg-text-brand lg-mb-2">Location</div>
          <div className="lg-flex lg-gap-3 lg-items-center lg-wrap">
            {/* The word "Location" above this chooser is a plain <div>, not a
                label, and a select's options are not a label either, so this had
                no accessible name in either the create dialog or the record
                drawer. Named with the heading's own word first. */}
            <select aria-label="Location, whether a request of this type takes one" className="lg-input lg-mb-0 lg-service-requests-workspace__width-auto" value={f.locationMode || 'optional'} onChange={set('locationMode')}>
              <option value="required">Required — a location must be given</option>
              <option value="optional">Optional — a location can be given</option>
              <option value="none">Not required — this type has no location</option>
            </select>
            <span className="lg-fs-sm lg-text-muted">Lodgers choose Linked property, Address, Council asset / park, or Street.</span>
          </div>
        </div>
        <div className="lg-fs-md lg-text-muted lg-mb-3">The specific questions this request type asks when lodged (e.g. Abandoned Vehicles → number plate, how long it's been there). These appear on the create screen and in the resident app, and the answers are stored with each request.</div>
        <div className="lg-flex lg-col lg-gap-2">
          {fields.map((fd, i) => (
            <div key={i} className="lg-p-3 lg-service-requests-workspace__type-form-card">
              <div className="lg-flex lg-gap-2 lg-items-center">
                <input className="lg-input lg-mb-0 lg-flex-1 lg-fw-600" value={fd.label || ''} onChange={(e) => setFld(i, { label: e.target.value })} placeholder="Question / field label" />
                <button className="lg-text-danger lg-service-requests-workspace__mini-btn" aria-label={`Remove question ${i + 1}${fd.label ? `, ${fd.label}` : ''}`} title="Remove this question" onClick={() => setFields((fs) => fs.filter((_, j) => j !== i))}><span aria-hidden="true">✕</span></button>
              </div>
              <div className="lg-flex lg-gap-3 lg-mt-2 lg-wrap lg-items-end">
                <div><label className="lg-block lg-service-requests-workspace__mini-lbl">Type</label><select className="lg-service-requests-workspace__mini-inp" value={fd.fieldType || 'text'} onChange={(e) => setFld(i, { fieldType: e.target.value })}>{['text', 'textarea', 'number', 'date', 'select', 'phone', 'checkbox'].map((t) => <option key={t} value={t}>{t}</option>)}</select></div>
                {fd.fieldType === 'select' && <ChoiceList label={fd.label || `field ${i + 1}`} noCommas value={choicesFromCsv(fd.options)} onChange={(xs) => setFld(i, { options: choicesToCsv(xs) })} />}
                <label className="lg-flex lg-gap-1 lg-items-center lg-fs-sm lg-mb-1"><input type="checkbox" checked={!!fd.isRequired} onChange={(e) => setFld(i, { isRequired: e.target.checked })} /> Required</label>
                <label className="lg-flex lg-gap-1 lg-items-center lg-fs-sm lg-mb-1"><input type="checkbox" checked={fd.showPublic !== false} onChange={(e) => setFld(i, { showPublic: e.target.checked })} /> Ask in public app</label>
              </div>
              <input className="lg-w-full lg-mt-2 lg-service-requests-workspace__mini-inp" value={fd.helpText || ''} onChange={(e) => setFld(i, { helpText: e.target.value })} placeholder="Optional helper text shown under the field" />
            </div>
          ))}
        </div>
        <button className="lg-btn--ghost lg-mt-3" onClick={() => setFields((fs) => [...fs, { label: '', fieldType: 'text', isRequired: false, showPublic: true }])}>+ Add field</button>
      </div>}

      {seg === 'records' && <div>
        {/* `type?.code`, not `f.code`: a mapping is keyed on a type that
            EXISTS, and a code typed into a form that has not been saved yet
            would look mappable and then be refused on save. The panel says so
            when there is no key. */}
        <TypeMappingPanel entityCode="service_request_type" typeKey={type?.code || null} typeLabel={f.name || 'request'} />
      </div>}

      {/* Build 39 (Changes for Claude version 9): every Guidance and Customer field is formatted
          text (bold, headings, lists, links). The resident app and the assistant read the words. */}
      {seg === 'guidance' && <div>
        <label className="lg-block lg-service-requests-workspace__lbl">Service Request Overview</label>
        <RichText value={f.overview || ''} onChange={(html) => setF((x: any) => ({ ...x, overview: html }))} minHeight={110} />
        <label className="lg-block lg-service-requests-workspace__lbl">Information Required</label>
        <RichText value={f.informationRequired || ''} onChange={(html) => setF((x: any) => ({ ...x, informationRequired: html }))} minHeight={110} />
        <label className="lg-block lg-service-requests-workspace__lbl">Action By Council</label>
        <RichText value={f.actionByCouncil || ''} onChange={(html) => setF((x: any) => ({ ...x, actionByCouncil: html }))} minHeight={110} />
        <label className="lg-block lg-service-requests-workspace__lbl">Immediate Action Instructions</label>
        <RichText value={f.immediateAction || ''} onChange={(html) => setF((x: any) => ({ ...x, immediateAction: html }))} minHeight={110} />
      </div>}

      {seg === 'customer' && <div>
        <label className="lg-block lg-service-requests-workspace__lbl">Instructions for customers after submission</label>
        <RichText value={f.customerInstructions || ''} onChange={(html) => setF((x: any) => ({ ...x, customerInstructions: html }))} minHeight={140} />
        <div className="lg-fs-sm lg-text-muted lg-mt-2">Shown to the customer (and echoed by the AI intake) once they lodge a request of this type.</div>
      </div>}
    </Modal>
  );
}

// ---- SLA override editor (permission-gated) ---------------------------------
function SlaEditor({ id, current, onClose, onSaved }: { id: string; current: any; onClose: () => void; onSaved: () => void }) {
  const [mode, setMode] = useState<'date' | 'days'>('date');
  const [dueDate, setDueDate] = useState<string>(current?.dueDate ? String(current.dueDate).slice(0, 10) : '');
  const [days, setDays] = useState<string>('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  async function save() {
    setBusy(true); setErr(null);
    try {
      const dto: any = { reason };
      if (mode === 'date') { if (!dueDate) throw new Error('Pick a due date'); dto.dueDate = new Date(dueDate + 'T17:00:00').toISOString(); }
      else { if (days === '') throw new Error('Enter the number of business days'); dto.slaMinutes = Math.round(Number(days) * 1440); }
      await api.srOverrideSla(id, dto); onSaved();
    } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  return (
    <Modal title="Adjust SLA / due date" onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Update due date'}</button></>}>
      <div className="lg-service-requests-workspace__max-width-460px">
        {err && <div className="lg-err" role="alert">{err}</div>}
        <div className="lg-fs-md lg-text-muted lg-mb-3">The SLA is defaulted from the request type. As a permitted user you can adjust this request's due date; the change is recorded in the history with your name.</div>
        <div className="lg-inline-flex lg-p-1 lg-mb-3 lg-service-requests-workspace__create-page-band-2">
          {[['date', 'Set a due date'], ['days', 'Business days from received']].map(([k, l]) => <button key={k} onClick={() => setMode(k as any)} className={`lg-pointer lg-fs-md lg-fw-600 lg-service-requests-workspace__sla-editor-btn ${(mode === k) ? 'lg-service-requests-workspace__button-i32--v1a' : 'lg-service-requests-workspace__button-i32--v1b'}`}>{l}</button>)}
        </div>
        {mode === 'date'
          ? <><label className="lg-block lg-service-requests-workspace__lbl">New due date</label><DateInput type="date" className="lg-input" value={dueDate} onChange={(e) => setDueDate(e.target.value)} /></>
          : <><label className="lg-block lg-service-requests-workspace__lbl">Business days from received</label><input type="number" className="lg-input" value={days} onChange={(e) => setDays(e.target.value)} placeholder="e.g. 5" /></>}
        <label className="lg-block lg-service-requests-workspace__lbl">Reason for change</label>
        <input className="lg-input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. escalated by team leader" />
      </div>
    </Modal>
  );
}

// ---- Ratings & feedback (analytics) -----------------------------------------
const RTile = ({ value, suffix, label, color }: { value: any; suffix?: string; label: string; color: string }) => (
  <div className="lg-service-requests-workspace__r-tile-card lg-service-requests-workspace__div-i33">
    <div className="lg-fw-800 lg-service-requests-workspace__font-size-fs-2xl lg-service-requests-workspace__div-i34" style={cssVars({ '--lg-service-requests-workspace-i34-color': cssPx(color) })}>{value}{suffix ? <span className="lg-fs-lg lg-text-muted">{suffix}</span> : null}</div>
    <div className="lg-fs-sm lg-text-muted">{label}</div>
  </div>
);
/* THE STAR AMBER. It was '#f5a623', which measured 1.837:1 to 2.027:1 across
 * the 17 star strings on Requests Ratings — and on the distribution chart the
 * number of stars is the ONLY thing that says which rating a row is about, so
 * this is text carrying information, not decoration. '#8f5e00' is the same
 * amber carried down to 5.572:1 on white, well clear of 4.5 with no rounding
 * argument to have. The strings also now carry an aria-label saying the rating
 * in words, because a run of ★ and ☆ characters read aloud one at a time is not
 * a rating either.
 *
 * ---- WHY THE ROLE IS THERE AS WELL ------------------------------------------
 * The aria-label first went on a plain <span>, which is a generic element, and
 * ARIA prohibits a name on one: axe reported seventeen `aria-prohibited-attr`
 * results on this screen, and assistive technology commonly reads a generic
 * element's TEXT and ignores its name, so what a listener got was the star
 * characters themselves, one at a time, which is the thing the label was written
 * to prevent. `role="img"` is the role ARIA provides for a graphic made of text:
 * it permits a name, it makes the name replace the characters rather than sit
 * beside them, and the star string is then read as "4 out of 5". */
const STAR = 'var(--lg-amber-700-4)';
const stars = (n: number) => '★'.repeat(Math.max(0, Math.min(5, n || 0))) + '☆'.repeat(5 - Math.max(0, Math.min(5, n || 0)));
function DistBars({ dist, total, color }: { dist: Record<number, number>; total: number; color: string }) {
  return (
    <div className="lg-grid lg-gap-2">
      {[5, 4, 3, 2, 1].map((s) => {
        const n = Number(dist?.[s] || 0); const pct = total ? Math.round((n / total) * 100) : 0;
        return (
          <div key={s} className="lg-grid lg-items-center lg-gap-2 lg-fs-md lg-service-requests-workspace__div-i35">
            <span role="img" className="lg-service-requests-workspace__dist-bars-span" aria-label={`${s} star${s === 1 ? '' : 's'}`}>{'★'.repeat(s)}</span>
            <div className="lg-service-requests-workspace__dist-bars-band"><div className="lg-service-requests-workspace__dist-bars-box lg-service-requests-workspace__div-i36" style={cssVars({ '--lg-service-requests-workspace-i36-width': cssPx(`${pct}%`), '--lg-service-requests-workspace-i36-background': cssPx(color) })} /></div>
            <span className="lg-text-muted lg-text-right">{n} · {pct}%</span>
          </div>
        );
      })}
    </div>
  );
}

function Ratings() {
  const [d, setD] = useState<any>(null);
  const [tab, setTab] = useState<'ratings' | 'feedback'>('ratings');
  // Swallowed before: a failed load left this analytics screen on "Loading…".
  const [err, setErr] = useState<string | null>(null);
  /* The LOAD's failure, kept apart from `err` above, which also carries a
     refused "mark reviewed". Only the load's failure explains an empty grid;
     a refused toggle sitting in the grid's empty cell would read as the reason
     there are no ratings. The figures are dropped as well as the rows, because
     the tiles and the distribution bars above the grid come from the same read,
     and a stale average satisfaction score is the one number on this screen
     somebody quotes in a report. */
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const load = () => api.srRatings().then((r) => { setLoadErr(null); setD(r); }).catch((e: any) => { setD(null); setLoadErr(String(e.message || e)); });
  useEffect(() => { load(); }, []);
  if (!d) return <div className={`${(loadErr) ? 'lg-service-requests-workspace__div-i37--v1a' : 'lg-service-requests-workspace__div-i37--v1b'}`} role={loadErr ? 'alert' : undefined}>{loadErr ? `Ratings and feedback could not be loaded. ${loadErr}` : 'Loading…'}</div>;
  const fb = d.feedback || { average: 0, count: 0, positive: 0, distribution: {}, byCategory: [], items: [] };

  const ratingCols: GridCol[] = [
    { key: 'referenceNumber', label: 'Reference' },
    { key: 'type', label: 'Request Type' },
    { key: 'customer', label: 'Customer' },
    { key: 'rating', label: 'Overall', render: (r) => <span role="img" className="lg-service-requests-workspace__color-amber-700-4" aria-label={`${r.rating ?? 0} out of 5`}>{stars(r.rating)}</span>, value: (r) => r.rating },
    { key: 'ratingService', label: 'Service', render: (r) => (r.ratingService ?? '—') + (r.ratingService != null ? '/10' : ''), value: (r) => r.ratingService },
    { key: 'ratingApp', label: 'App', render: (r) => (r.ratingApp ?? '—') + (r.ratingApp != null ? '/10' : ''), value: (r) => r.ratingApp },
    { key: 'ratingContact', label: 'Wants contact', render: (r) => r.ratingContact ? <span className="lg-text-danger lg-fw-700">Yes</span> : '—', value: (r) => r.ratingContact ? 1 : 0 },
    { key: 'comment', label: 'Comment' },
    { key: 'ratedAt', label: 'Rated', render: (r) => fmtDate(r.ratedAt), value: (r) => r.ratedAt },
  ];
  const fbCols: GridCol[] = [
    { key: 'rating', label: 'Rating', render: (r) => r.rating ? <span role="img" className="lg-service-requests-workspace__color-amber-700-4" aria-label={`${r.rating} out of 5`}>{stars(r.rating)}</span> : '—', value: (r) => r.rating || 0 },
    { key: 'category', label: 'About', render: (r) => <span className="lg-capitalize">{r.category || 'other'}</span> },
    { key: 'message', label: 'Feedback' },
    { key: 'customer', label: 'Resident', render: (r) => r.customer || '—' },
    { key: 'createdAt', label: 'Sent', render: (r) => fmtDate(r.createdAt), value: (r) => r.createdAt },
    { key: 'status', label: 'Status', render: (r) => (
      /* No catch: a refused "mark reviewed" threw into an unhandled rejection,
         the row reloaded unchanged and the officer watched the chip refuse to
         change with nothing said about why. */
      <button className={`lg-btn--sm ${(r.status === 'reviewed') ? 'lg-service-requests-workspace__button-i38--v1a' : 'lg-service-requests-workspace__button-i38--v1b'}`}
        onClick={async () => { setErr(null); try { await api.srFeedbackReviewed(r.id, r.status !== 'reviewed'); } catch (e: any) { setErr(String(e.message || e)); } finally { load(); } }}>
        {r.status === 'reviewed' ? '✓ Reviewed' : 'Mark reviewed'}
      </button>
    ), value: (r) => r.status },
  ];

  return (
    <div>
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      {/* The shared tab strip. Two panels is still a tab set: one stop in the
          keyboard tab order with the arrows moving between them, and each panel
          announced as belonging to its tab. The count on App Feedback is on the
          TAB because it is the reason to open it. */}
      <ScreenTabs remember="sr.ratings" value={tab} onChange={(k) => setTab(k as any)} tabs={[
        { key: 'ratings', label: 'Request Ratings', render: () => (
          <>
        <div className="lg-flex lg-gap-4 lg-mb-4 lg-wrap">
          <RTile value={d.average || '—'} suffix="/5" label="Average satisfaction" color={PURPLE} />
          <RTile value={d.count} label="Ratings received" color="var(--lg-info)" />
          <RTile value={d.avgService || '—'} suffix="/10" label="Avg service score" color="var(--lg-teal-700-4)" />
          <RTile value={d.contactRequested || 0} label="Asked to be contacted" color="var(--lg-danger)" />
        </div>
        <div className="lg-grid lg-gap-4 lg-mb-4 lg-service-requests-workspace__div-i39">
          <div className="lg-service-requests-workspace__card">
            <div className="lg-service-requests-workspace__cardhead">Rating distribution</div>
            <DistBars dist={d.distribution} total={d.count} color={PURPLE} />
          </div>
          <div className="lg-service-requests-workspace__card">
            <div className="lg-service-requests-workspace__cardhead">Highest-rated request types</div>
            {(d.byType || []).length === 0 ? <div className="lg-text-muted lg-fs-md">No ratings yet.</div> : (
              <div className="lg-grid lg-gap-2">
                {(d.byType || []).slice(0, 6).map((t: any) => (
                  <div key={t.type} className="lg-grid lg-items-center lg-gap-2 lg-fs-md lg-service-requests-workspace__div-i40">
                    <span className="lg-nowrap lg-service-requests-workspace__dashboard-span" title={t.type}>{t.type}</span>
                    <span role="img" className="lg-service-requests-workspace__color-amber-700-4" aria-label={`${Math.round(t.average)} out of 5`}>{stars(Math.round(t.average))}</span>
                    <span className="lg-text-muted lg-text-right">{t.average} ({t.count})</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
        {(d.trend || []).length > 1 && (
          <div className="lg-mb-4 lg-service-requests-workspace__card">
            <div className="lg-service-requests-workspace__cardhead">Satisfaction trend (last 6 months)</div>
            <div className="lg-flex lg-gap-3 lg-items-end lg-service-requests-workspace__height-90px">
              {(d.trend || []).map((m: any) => (
                <div key={m.month} className="lg-flex-1 lg-text-center">
                  <div className="lg-service-requests-workspace__ratings-band lg-service-requests-workspace__div-i41" style={cssVars({ '--lg-service-requests-workspace-i41-height': cssPx(`${(m.average / 5) * 70}px`) })} title={`${m.average}/5`} />
                  <div className="lg-fs-xs lg-text-muted lg-mt-1">{m.month}</div>
                  <div className="lg-fs-xs lg-fw-700 lg-service-requests-workspace__color-blue-750">{m.average}</div>
                </div>
              ))}
            </div>
          </div>
        )}
        {/* Every FIGURE above covers every rating ever given: the average, the
            histogram, the by-type table and the trend are all aggregated in the
            database. Only the row list below stops at 500, which is why this
            screen was the most quietly misleading of the capped registers - the
            tile says 3,900 ratings and the grid underneath it, filtered, says a
            comment does not exist. The true total was already on the screen; the
            server now also says what the list's ceiling is so the two can be
            compared. */}
        <CappedRegisterNotice shown={(d.ratings || []).length} count={{ total: d.count || 0, cap: d.ratingsCap || 0 }} noun="ratings"
          advice={<>The figures above are for all {Number(d.count || 0).toLocaleString('en-AU')} ratings, so the average and the distribution are right even though the list is not complete. These are the most recent, so to find one resident's comment open their request from the Requests register and read the rating on it.</>} />
        <DataGrid gridId="sr:ratings" columns={ratingCols} rows={d.ratings} error={loadErr} empty={emptyState('No ratings yet.', 'A rating is a resident\'s score after their request was finalised, given in the app. They appear as requests are closed and residents answer.')} />
          </>
        ) },
        { key: 'feedback', label: 'App Feedback', badge: <TabBadge n={fb.count} />, render: () => (
          <>
        <div className="lg-flex lg-gap-4 lg-mb-4 lg-wrap">
          <RTile value={fb.average || '—'} suffix="/5" label="Average app rating" color={PURPLE} />
          <RTile value={fb.count} label="Feedback received" color="var(--lg-info)" />
          <RTile value={fb.count ? Math.round((fb.positive / fb.count) * 100) + '%' : '—'} label="Positive (4–5★)" color="var(--lg-success)" />
        </div>
        <div className="lg-grid lg-gap-4 lg-mb-4 lg-service-requests-workspace__div-i39">
          <div className="lg-service-requests-workspace__card">
            <div className="lg-service-requests-workspace__cardhead">App rating distribution</div>
            <DistBars dist={fb.distribution} total={fb.count} color="var(--lg-info)" />
          </div>
          <div className="lg-service-requests-workspace__card">
            <div className="lg-service-requests-workspace__cardhead">What residents are telling us about</div>
            {(fb.byCategory || []).length === 0 ? <div className="lg-text-muted lg-fs-md">No feedback yet.</div> : (
              <div className="lg-grid lg-gap-2">
                {(fb.byCategory || []).map((cx: any) => {
                  const pct = fb.count ? Math.round((cx.count / fb.count) * 100) : 0;
                  return (
                    <div key={cx.category} className="lg-grid lg-items-center lg-gap-2 lg-fs-md lg-service-requests-workspace__div-i43">
                      <span className="lg-capitalize">{cx.category}</span>
                      <div className="lg-service-requests-workspace__dist-bars-band"><div className="lg-service-requests-workspace__ratings-band-2 lg-service-requests-workspace__div-i44" style={cssVars({ '--lg-service-requests-workspace-i44-width': cssPx(`${pct}%`) })} /></div>
                      <span className="lg-text-muted lg-text-right">{cx.count}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
        {/* Same shape as the ratings tab: the three tiles, the distribution and
            the category bars are aggregated over every piece of feedback ever
            left, and only the list stops at 500. */}
        <CappedRegisterNotice shown={(fb.items || []).length} count={{ total: fb.count || 0, cap: fb.cap || 0 }} noun="comments"
          advice={<>The figures above are for all {Number(fb.count || 0).toLocaleString('en-AU')} pieces of feedback, so the averages and the category split are right even though the list is not complete. These are the most recent; older feedback stays in the database and is reachable from the resident's customer record.</>} />
        <DataGrid gridId="sr:feedback" columns={fbCols} rows={fb.items} error={loadErr} empty={emptyState('No app feedback yet.', 'Feedback is what residents write about the app itself, rather than about a request. It arrives from the feedback option in the resident app.')} />
          </>
        ) },
      ]} />
    </div>
  );
}

// ---- Breakdowns + reporting -------------------------------------------------
const BD_TITLE: Record<string, string> = { division: 'Directorate', department: 'Department', section: 'Section', team: 'Team', type: 'Request Type' };
const BD_SLOT: Record<string, string> = { division: 'directorate', department: 'department', section: 'section', team: 'team' };
function Breakdown({ by }: { by: string }) {
  const [range, setRange] = useState<Range>(() => defaultRange(12));
  const [rows, setRows] = useState<any[]>([]);
  const [drill, setDrill] = useState<{ value: string; total: number } | null>(null);
  /* Build 48: the level's name as the council's Org Structure has it. */
  const [levels, setLevels] = useState<Array<{ slot: string; name: string }>>([]);
  useEffect(() => { if (BD_SLOT[by]) api.srStructure().then((r) => setLevels(r?.levels || [])).catch(() => setLevels([])); }, [by]);
  const title = levels.find((l) => l.slot === BD_SLOT[by])?.name || BD_TITLE[by] || 'Type';
  // Swallowed before: "No requests in this period." on a failed load is a claim
  // about the council's workload rather than about the request.
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { setRows([]); api.srBreakdown(by, range.from, range.to).then((r) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e.message || e)); setRows([]); }); }, [by, range.from, range.to]);
  const max = Math.max(1, ...rows.map((r) => r.total));
  const slices = rows.map((r, i) => ({ label: r.name, value: r.total, color: DASH_CAT[i % DASH_CAT.length], item: r.name }));
  return (
    <div>
      <div className="lg-flex lg-justify-end lg-mb-4"><DateRange value={range} onChange={setRange} /></div>
      <StatPanel title={`Service Requests Received by ${title}`} titleSuffix={fmtRange(range)}>
        {rows.length === 0 ? (err
          ? <div className="lg-text-center lg-p-8 lg-service-requests-workspace__color-red-650" role="alert">{err}</div>
          : <div className="lg-text-muted lg-text-center lg-p-8">No requests in this period.</div>) : (
          <div className="lg-grid lg-gap-6 lg-items-center lg-service-requests-workspace__div-i45">
            <div>
              <div className="lg-fs-base lg-fw-600 lg-text-center lg-mb-2 lg-service-requests-workspace__color-blue-750">Received by {title} — click a slice to drill in</div>
              <Donut slices={slices} onSlice={(s: any) => setDrill({ value: s.item, total: Number(s.value) || 0 })} />
            </div>
            <div className="lg-service-requests-workspace__breakdown-card">
              <table className="lg-w-full lg-collapse lg-fs-base">
                <thead><tr>{['', 'Total', 'Open', 'Overdue', 'Finalised'].map((h, i) => <th key={i} className={`lg-text-muted lg-fs-sm lg-uppercase lg-service-requests-workspace__breakdown-head ${(i) ? 'lg-service-requests-workspace__th-i46--v1a' : 'lg-service-requests-workspace__th-i46--v1b'}`}>{h}</th>)}</tr></thead>
                <tbody>{rows.map((r, i) => <tr key={r.name} onClick={() => setDrill({ value: r.name, total: Number(r.total) || 0 })} className="lg-pointer">
                  <td className="lg-service-requests-workspace__breakdown-cell">
                    <div className="lg-flex lg-items-center lg-gap-2"><span className="lg-service-requests-workspace__dashboard-dot-2 lg-service-requests-workspace__span-i47" style={cssVars({ '--lg-service-requests-workspace-i47-background': cssPx(DASH_CAT[i % DASH_CAT.length]) })} />{r.name}</div>
                    <div className="lg-mt-1 lg-service-requests-workspace__breakdown-band"><div className="lg-service-requests-workspace__breakdown-box lg-service-requests-workspace__div-i48" style={cssVars({ '--lg-service-requests-workspace-i48-width': cssPx(`${(r.total / max) * 100}%`), '--lg-service-requests-workspace-i48-background': cssPx(DASH_CAT[i % DASH_CAT.length]) })} /></div>
                  </td>
                  <td className="lg-service-requests-workspace__cell-r">{r.total}</td><td className="lg-service-requests-workspace__cell-r">{r.open}</td><td className={`lg-service-requests-workspace__cell-r ${(r.overdue) ? 'lg-service-requests-workspace__td-i49--v1a' : 'lg-service-requests-workspace__td-i49--v1b'}`}>{r.overdue}</td><td className="lg-text-success lg-service-requests-workspace__cell-r">{r.finalised}</td>
                </tr>)}</tbody>
              </table>
            </div>
          </div>
        )}
      </StatPanel>
      {/* The slice's own total goes in with it. The breakdown counted it in the
          database, and the drill-down stops at 300, so without this the officer
          reads "Roads 4,200" in the table and "300 requests" in the window it
          opens, three seconds apart, and the smaller number looks like the answer. */}
      {drill && <BreakdownDrill by={by} title={title} value={drill.value} sliceTotal={drill.total} range={range} onClose={() => setDrill(null)} />}
    </div>
  );
}
function BreakdownDrill({ by, title, value, sliceTotal, range, onClose }: { by: string; title: string; value: string; sliceTotal: number; range: Range; onClose: () => void }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [view, setView] = useState<string | null>(null);
  // Swallowed before: the drill-down opened on an empty list, which reads as a
  // slice with no requests behind it rather than as a failed load.
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.srBreakdownRequests(by, value, range.from, range.to).then((r) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e.message || e)); setRows([]); }); }, [by, value]);
  return (
    <Modal title={`${title}: ${value}`} onClose={onClose} wide>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {!rows ? <div className="lg-text-muted">{err ? 'Not loaded.' : 'Loading…'}</div> : rows.length === 0 ? (err ? null : <div className="lg-text-muted">No requests.</div>) : (
        <div className="lg-flex lg-col lg-gap-2">
          {/* Was "{rows.length} requests", and the drill-down stops at 300 while
              the table behind it had already counted the slice in the database.
              `cap` is the number of rows actually handed over rather than a
              constant, so the comparison is total-from-the-database against
              rows-on-the-screen: a fact, not an inference about where the ceiling
              is. */}
          <CappedRegisterNotice shown={rows.length} count={{ total: sliceTotal, cap: rows.length }} noun="requests"
            advice={<>Open the <b>Requests</b> register and filter it there: that search runs in the database and will reach all {Number(sliceTotal).toLocaleString('en-AU')}. Narrowing the date range above also narrows what this drill-down asks for.</>} />
          <div className="lg-fs-md lg-text-muted lg-mb-1">
            {sliceTotal > rows.length
              ? `Showing ${rows.length.toLocaleString('en-AU')} of ${Number(sliceTotal).toLocaleString('en-AU')} requests`
              : `${rows.length} request${rows.length === 1 ? '' : 's'}`} · {fmtRange(range)}
          </div>
          {/* A `<div onClick>` before this, so opening a request from the
              drill-down was mouse-only (WCAG 2.1.1, Level A). */}
          {rows.map((r) => (
            <button type="button" key={r.id} onClick={() => setView(r.id)} className="lg-flex lg-gap-3 lg-items-center lg-w-full lg-text-left lg-pointer lg-service-requests-workspace__breakdown-drill-btn">
              <span className={`lg-fw-700 lg-fs-md lg-service-requests-workspace__width-90px ${(r.overdue) ? 'lg-service-requests-workspace__span-i50--v1a' : 'lg-service-requests-workspace__span-i50--v1b'}`}>{r.referenceNumber}</span>
              <span className="lg-flex-1 lg-fs-md">{r.type} <span className="lg-text-muted">· {r.location}</span></span>
              <Badge color={r.color}>{r.status}</Badge>
            </button>
          ))}
        </div>
      )}
      {view && <RequestView id={view} canEdit onClose={() => setView(null)} onChanged={() => {}} />}
    </Modal>
  );
}
function MonthlyBar() {
  const [d, setD] = useState<any>(null);
  // Swallowed before: a failed load left this chart on "Loading…" for ever.
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.srDashboard().then((r) => { setErr(null); setD(r); }).catch((e: any) => setErr(String(e.message || e))); }, []);
  if (!d) return <div className={`${(err) ? 'lg-service-requests-workspace__div-i51--v1a' : 'lg-service-requests-workspace__div-i51--v1b'}`} role={err ? 'alert' : undefined}>{err ? `This chart could not be loaded. ${err}` : 'Loading…'}</div>;
  const max = Math.max(1, ...d.monthly.map((m: any) => Math.max(m.received, m.finalised)));
  return <div className="lg-p-5 lg-service-requests-workspace__ai-create-card-2">
    <div className="lg-fw-700 lg-text-brand lg-mb-4">Requests received and finalised, last 6 months</div>
    <div className="lg-flex lg-gap-6 lg-items-end lg-service-requests-workspace__height-220px">
      {d.monthly.map((m: any) => <div key={m.ym} className="lg-flex-1 lg-flex lg-col lg-items-center lg-gap-1">
        {/* THE NUMBER ON EVERY BAR (build 26, staff testing 16 November: "there
            are no actual datapoints to view"). Each bar carries its count above
            it, and the same figures are in the table under the chart. */}
        <div className="lg-flex lg-gap-1 lg-items-end lg-service-requests-workspace__height-180px">
          <div className="lg-flex lg-col lg-items-center lg-justify-end"><span className="lg-fs-xs lg-fw-700" aria-hidden="true">{m.received}</span><div title={`Received ${m.received}`} className="lg-service-requests-workspace__monthly-bar-band lg-service-requests-workspace__div-i52" style={cssVars({ '--lg-service-requests-workspace-i52-height': cssPx(`${(m.received / max) * 160}px`) })} /></div>
          <div className="lg-flex lg-col lg-items-center lg-justify-end"><span className="lg-fs-xs lg-fw-700" aria-hidden="true">{m.finalised}</span><div title={`Finalised ${m.finalised}`} className="lg-service-requests-workspace__monthly-bar-band-2 lg-service-requests-workspace__div-i53" style={cssVars({ '--lg-service-requests-workspace-i53-height': cssPx(`${(m.finalised / max) * 160}px`) })} /></div>
        </div>
        <div className="lg-fs-sm lg-text-muted">{m.label}</div>
      </div>)}
    </div>
    <div className="lg-flex lg-gap-4 lg-justify-center lg-mt-3">
      <span className="lg-fs-sm lg-service-requests-workspace__color-blue-750"><span className="lg-inline-block lg-mr-1 lg-service-requests-workspace__monthly-bar-band-3" />Received</span>
      <span className="lg-fs-sm lg-service-requests-workspace__color-blue-750"><span className="lg-inline-block lg-mr-1 lg-service-requests-workspace__monthly-bar-band-4" />Finalised</span>
    </div>
    <table className="lg-table lg-table--plain lg-mt-4" aria-label="Requests received and finalised by month">
      <thead><tr><th>Month</th><th className="lg-text-right">Received</th><th className="lg-text-right">Finalised</th></tr></thead>
      <tbody>{d.monthly.map((m: any) => <tr key={m.ym}><td>{m.label}</td><td className="lg-text-right">{m.received}</td><td className="lg-text-right">{m.finalised}</td></tr>)}</tbody>
    </table>
  </div>;
}
function Reporting() {
  const [rows, setRows] = useState<any[]>([]);
  // Swallowed before: an empty grid under "No data." reads as a council with no
  // service requests at all.
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.srBreakdown('type').then((r) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e.message || e)); setRows([]); }); }, []);
  const cols: GridCol[] = [
    { key: 'name', label: 'Request Type' }, { key: 'total', label: 'Total', align: 'right' as const }, { key: 'open', label: 'Open', align: 'right' as const },
    { key: 'overdue', label: 'Overdue', align: 'right' as const }, { key: 'finalised', label: 'Finalised', align: 'right' as const },
  ];
  return <DataGrid gridId="sr:reporting" columns={cols} rows={rows} error={err} empty={emptyState('Nothing to report on yet.', 'This counts requests by type, status and time taken. The figures appear once residents have lodged requests and staff have worked through them.')} />;
}
function ServiceStandards() {
  const [rows, setRows] = useState<any[]>([]);
  // Swallowed before: "No finalised requests to measure yet." on a failed load
  // is a claim about the council's SLA performance, not about the request.
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.srServiceStandards().then((r) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e.message || e)); setRows([]); }); }, []);
  const cols: GridCol[] = [
    { key: 'type', label: 'Request Type' },
    { key: 'slaDays', label: 'SLA (days)', align: 'right' as const },
    { key: 'finalised', label: 'Finalised', align: 'right' as const },
    { key: 'onTime', label: 'On time', align: 'right' as const },
    { key: 'onTimePct', label: 'On-time %', align: 'right' as const, render: (r) => r.onTimePct == null ? '—' : <span className="lg-fw-700 lg-service-requests-workspace__span-i54" style={cssVars({ '--lg-service-requests-workspace-i54-color': cssPx(r.onTimePct >= 90 ? 'var(--lg-success)' : r.onTimePct >= 70 ? 'var(--lg-orange-650)' : 'var(--lg-red-550)') })}>{r.onTimePct}%</span>, value: (r) => r.onTimePct ?? -1 },
    { key: 'overdueOpen', label: 'Overdue (open)', align: 'right' as const },
  ];
  return <DataGrid gridId="sr:standards" columns={cols} rows={rows} error={err} empty="No finalised requests to measure yet." />;
}

// ---- Manage workflows -------------------------------------------------------
function ManageWorkflows({ canAdmin }: { canAdmin: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [edit, setEdit] = useState<any | 'new' | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  // Was a private `banner` on its own four-second setTimeout. See useFlash in ui.ts.
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  // Swallowed before: an empty workflow list reads as a council that has
  // configured none, and a request type would then be saved without one.
  const [err, setErr] = useState<string | null>(null);
  /* A REFUSED DELETE IS NOT A REASON THE LIST IS EMPTY. `err` is the grid's
     error cell, which is drawn in place of the empty state and so is only ever
     seen when there are no rows. Delete reported through it, which meant that
     on the only council where Delete is reachable at all — one that HAS
     workflows — a refusal was drawn nowhere and the menu just closed. */
  const [actionErr, setActionErr] = useState<string | null>(null);
  const { ask, node: confirmNode } = useConfirm();
  useEffect(() => { api.srWorkflows().then((r) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e.message || e)); setRows([]); }); }, [reloadKey]);
  const reload = (m?: string) => { setReloadKey((k) => k + 1); if (m) setFlash(m); };
  const cols: GridCol[] = [
    { key: 'name', label: 'Workflow', render: (r) => <span className="lg-fw-600">{r.name}{r.isDefault && <Badge color={PURPLE}>Default</Badge>}</span>, value: (r) => r.name },
    { key: 'code', label: 'Code' },
    { key: 'version', label: 'Version', render: (r) => <span>Version {r.version}{r.draftId && <Badge color={PURPLE}>Draft waiting</Badge>}</span>, value: (r) => Number(r.version) || 1 },
  ];
  const actions: GridAction[] = [
    { label: 'Edit', onClick: (r) => setEdit(r), hide: () => !canAdmin },
    { label: 'Delete', onClick: async (r) => {
      if (await ask({
        title: `Delete workflow "${r.name}"?`,
        consequence: 'The workflow goes with all of its stages, their checklists, their service durations and the teams each stage is routed to. Request types using it will need another one chosen before the next request is lodged. None of this can be recovered here.',
        confirmLabel: 'Delete the workflow',
        danger: true,
      }) === null) return;
      setActionErr(null); try { await api.srDeleteWorkflow(r.id); reload('Workflow deleted.'); } catch (e: any) { setActionErr(e?.message || String(e)); } }, hide: (r) => !canAdmin || r.isDefault },
  ];
  return (
    <div>
      {confirmNode}
      {flashRegion}
      {actionErr && <div className="lg-err lg-mb-3" role="alert">{actionErr}</div>}
      <div className="lg-fs-md lg-text-muted lg-mb-3">A workflow is the ordered set of stages a request moves through. Each stage has its own status, default SLA (editable per request), responsible team, a checklist, and the stages it can move to next.</div>
      <DataGrid gridId="sr:workflows" columns={cols} rows={rows} error={err} actions={actions}
        createLabel={canAdmin ? 'New workflow' : undefined} onCreate={canAdmin ? () => setEdit('new') : undefined}
        onRowClick={(r) => canAdmin && setEdit(r)} empty={emptyState('No workflows yet.', 'A workflow is the set of steps a kind of request goes through and who does each one. Add one where a request type needs more than lodge, work, close.')} />
      {edit && <WorkflowBuilder id={edit === 'new' ? null : edit.id} onClose={() => { setEdit(null); reload(); }} onSaved={(m?: string) => { setEdit(null); reload(m || 'Workflow saved.'); }} />}
    </div>
  );
}

/* THE STAGE NUMBER DISCS, WHICH CARRY WHITE TEXT.
 * Each of these paints a 22px disc with the stage's number on it in white, so
 * every one of them has to clear 4.5:1 against white. Three did not: the lime
 * '#65a30d' at 3.089:1, the pink '#ec4899' at 3.527:1 and the teal '#14b8a6' at
 * 2.489:1 (the first two were measured in the Manage Workflows dialog; the teal
 * is the fifth stage and only appears on a longer workflow, which is why it was
 * not in the report). They are replaced by the same hues carried far enough
 * down to be read: 5.47:1, 6.04:1 and 5.70:1. The six now run 5.11:1 to 6.04:1,
 * so a workflow of any length is legible.
 *
 * The teal is not simply darkened, it is replaced by a violet. A darkened teal
 * lands inside the brand's reserved hue band (174 degrees, plus or minus 10),
 * where a literal would still be the supplier's teal on a council that chose
 * navy — db/residentmoduletest.js refuses one, and rightly: a stage colour that
 * is the same hue as the brand does not read as a stage colour. */
const STAGE_COLORS = ['var(--lg-blue-500)', 'var(--lg-orange-700-3)', 'var(--lg-olive-750)', 'var(--lg-magenta-600)', 'var(--lg-violet-400)', 'var(--lg-green-750-4)'];
function WorkflowBuilder({ id: idIn, onClose, onSaved }: { id: string | null; onClose: () => void; onSaved: (m?: string) => void }) {
  /* Build 32 (item 5): a published workflow is never changed in place. Saving
     it saves its draft, and the builder stays open on the draft until it is
     published. */
  const [id, setId] = useState<string | null>(idIn);
  const [info, setInfo] = useState<string | null>(null);
  const [compareWith, setCompareWith] = useState('');
  const [diff, setDiff] = useState<any>(null);
  const [statuses, setStatuses] = useState<any[]>([]);
  const [groups, setGroups] = useState<any[]>([]);
  const [wf, setWf] = useState<any>({ name: '', isDefault: false, steps: [], transitions: [] });
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  /* The status list had no catch at all and the action groups were swallowed,
     so a failed load left both dropdowns on every stage empty. Worse, the
     workflow itself was swallowed: opening an existing workflow whose read
     failed showed the EMPTY new-workflow shape, and saving that would have
     replaced a council's stages with nothing. */
  useEffect(() => {
    const fail = (e: any) => setErr(String(e.message || e));
    api.srStatuses().then(setStatuses).catch(fail); api.srActionGroups().then(setGroups).catch(fail);
  }, []);
  useEffect(() => {
    if (id) api.srWorkflow(id).then(setWf).catch((e: any) => setErr(`This workflow could not be loaded, so the stages below are blank rather than showing what was saved. Close it rather than saving. ${String(e.message || e)}`));
    else setWf({ name: '', isDefault: false, steps: [
      { statusCode: 'received', name: 'Logged & acknowledged', slaHours: 24, actions: [], isStart: true },
      { statusCode: 'finalised', name: 'Resolved & finalised', slaHours: 0, isTerminal: true, actions: [] },
    ], transitions: [] });
  }, [id]);

  const setStep = (i: number, patch: any) => setWf((w: any) => ({ ...w, steps: w.steps.map((s: any, j: number) => j === i ? { ...s, ...patch } : s) }));
  const addStep = () => setWf((w: any) => ({ ...w, steps: [...w.steps, { statusCode: 'actioned', name: 'New stage', slaHours: 48, actions: [] }] }));
  const removeStep = (i: number) => setWf((w: any) => ({ ...w, steps: w.steps.filter((_: any, j: number) => j !== i), transitions: [] }));
  const moveStep = (i: number, dir: number) => setWf((w: any) => { const s = [...w.steps]; const j = i + dir; if (j < 0 || j >= s.length) return w; [s[i], s[j]] = [s[j], s[i]]; return { ...w, steps: s, transitions: [] }; });
  const addAction = (i: number) => setStep(i, { actions: [...(wf.steps[i].actions || []), { label: '', isRequired: false }] });
  const setAction = (i: number, k: number, patch: any) => setStep(i, { actions: wf.steps[i].actions.map((a: any, m: number) => m === k ? { ...a, ...patch } : a) });
  const delAction = (i: number, k: number) => setStep(i, { actions: wf.steps[i].actions.filter((_: any, m: number) => m !== k) });

  // transitions helper: is from-seq (1-based) → to-seq allowed?
  const seqOf = (i: number) => i + 1;
  const hasTrans = (f: number, t: number) => (wf.transitions || []).some((x: any) => Number(x.fromSeq) === f && Number(x.toSeq) === t);
  const toggleTrans = (f: number, t: number) => setWf((w: any) => {
    const on = (w.transitions || []).some((x: any) => Number(x.fromSeq) === f && Number(x.toSeq) === t);
    return { ...w, transitions: on ? w.transitions.filter((x: any) => !(Number(x.fromSeq) === f && Number(x.toSeq) === t)) : [...(w.transitions || []), { fromSeq: f, toSeq: t }] };
  });

  async function save() {
    setBusy(true); setErr(null); setInfo(null);
    try {
      const r: any = await api.srSaveWorkflow({ ...wf, id: id || undefined });
      if (r?.draft) { setId(r.id); setWf(await api.srWorkflow(r.id)); setInfo(`Saved as draft version ${r.version}. Requests keep using the published version until you publish this draft.`); }
      else onSaved('Workflow saved.');
    }
    catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  const publish = async () => { setBusy(true); setErr(null); try { const r: any = await api.srPublishWorkflow(id!); onSaved(`Version ${r.version} is published. New requests use it${r.requestTypesMoved ? ` (${r.requestTypesMoved} request type${r.requestTypesMoved === 1 ? '' : 's'} moved to it)` : ''}; running requests stay on the version they started with.`); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } };
  const discard = async () => { setBusy(true); setErr(null); try { await api.srDiscardWorkflow(id!); onSaved('The draft was discarded.'); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } };
  const compare = async (other: string) => { setCompareWith(other); setDiff(null); if (!other || !id) return; try { const vo = (wf.versions || []).find((v: any) => v.id === other); const older = vo && Number(vo.version) > Number(wf.version); setDiff(older ? await api.srCompareWorkflows(id, other) : await api.srCompareWorkflows(other, id)); } catch (e: any) { setErr(e.message || String(e)); } };
  const published = (wf.versions || []).find((v: any) => v.state === 'published');
  const moveRunning = async (fromId: string) => { setBusy(true); setErr(null); try { const r: any = await api.srMoveRequestsToVersion({ fromId, toId: published.id }); setInfo(`${r.moved} running request${r.moved === 1 ? '' : 's'} moved to version ${published.version}.`); setWf(await api.srWorkflow(id!)); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } };
  const allActions = (wf.steps || []).flatMap((st: any, i: number) => (st.actions || []).filter((a: any) => a.label?.trim()).map((a: any, k: number) => ({ stepSeq: i + 1, actionSeq: k + 1, label: a.label })));
  const setBranch = (i: number, k: number, patch: any) => setStep(i, { branches: (wf.steps[i].branches || []).map((b: any, m: number) => (m === k ? { ...b, ...patch } : b)) });
  const transIndex = (f: number, t: number) => (wf.transitions || []).findIndex((x: any) => Number(x.fromSeq) === f && Number(x.toSeq) === t);
  const setTrans = (f: number, t: number, v: any) => setWf((w: any) => ({ ...w, transitions: w.transitions.map((x: any) => (Number(x.fromSeq) === f && Number(x.toSeq) === t ? { ...v, fromSeq: f, toSeq: t } : x)) }));
  return (
    <Modal title={id ? 'Edit workflow' : 'New workflow'} onClose={onClose} wide
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving…' : 'Save workflow'}</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {info && <div className="lg-banner lg-mb-2" role="status">{info}</div>}
      {form.banner}
      {form.requiredLegend}
      {id && wf.version && <div className="lg-srwf__version">
        <span><b>Version {wf.version}</b>, {wf.state === 'draft' ? 'draft (not used by any request yet)' : wf.state === 'archived' ? 'archived (cannot be changed)' : 'published (saving makes a draft)'}</span>
        {wf.runningRequests > 0 && <span className="lg-text-muted">{wf.runningRequests} running request{wf.runningRequests === 1 ? '' : 's'} on this version</span>}
        {wf.state === 'published' && (wf.versions || []).some((v: any) => v.state === 'draft') && <button className="lg-btn--ghost lg-btn--sm" onClick={async () => { const d = wf.versions.find((v: any) => v.state === 'draft'); setId(d.id); setWf(await api.srWorkflow(d.id)); setInfo(null); }}>Open the waiting draft</button>}
        {wf.state === 'draft' && <><button className="lg-btn" disabled={busy} onClick={publish}>Publish this draft</button><button className="lg-btn--ghost" disabled={busy} onClick={discard}>Discard the draft</button></>}
        {(wf.versions || []).length > 1 && <label className="lg-fs-md">Compare with <select className="lg-input lg-srwf__inline" value={compareWith} onChange={(e) => void compare(e.target.value)}><option value="">Choose a version…</option>{wf.versions.filter((v: any) => v.id !== id).map((v: any) => <option key={v.id} value={v.id}>Version {v.version} ({v.state})</option>)}</select></label>}
      </div>}
      {diff && <div className="lg-srwf__card lg-mb-3"><b>Changes from version {diff.a.version} to version {diff.b.version}</b>
        {diff.changes.length === 0 ? <div className="lg-fs-md lg-text-muted">No differences.</div> : <ul className="lg-fs-md">{diff.changes.map((c: any, i: number) => <li key={i}><b>{c.area}:</b> {c.change}</li>)}</ul>}</div>}
      {published && (wf.versions || []).filter((v: any) => v.state === 'archived' && v.runningRequests > 0).map((v: any) => (
        <div key={v.id} className="lg-fs-md lg-mb-2">{v.runningRequests} running request{v.runningRequests === 1 ? ' is' : 's are'} still on version {v.version}. <button className="lg-btn--ghost lg-btn--sm" disabled={busy} onClick={() => moveRunning(v.id)}>Move them to version {published.version}</button></div>))}
      <div className="lg-flex lg-gap-3 lg-items-end">
        <div className="lg-flex-1"><label className="lg-block lg-service-requests-workspace__lbl" htmlFor={form.id('name')}>Workflow name<RequiredMark /></label><input {...form.require('name', 'A workflow name', wf.name)} className="lg-input" value={wf.name || ''} onChange={(e) => setWf((w: any) => ({ ...w, name: e.target.value }))} placeholder="e.g. Ranger investigation workflow" /></div>
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-service-requests-workspace__padding-sp-2-0"><input type="checkbox" checked={!!wf.isDefault} onChange={(e) => setWf((w: any) => ({ ...w, isDefault: e.target.checked }))} /> Default workflow</label>
      </div>

      {/* A workflow with no stages is not a workflow, and that was the second
          thing holding the Save button dead with nothing said. It is declared
          here, where the stages are, so a refusal names it in reading order
          after the name and points at the first stage's own box. */}
      <label className="lg-fs-md lg-fw-700 lg-text-muted lg-uppercase lg-block lg-service-requests-workspace__ai-create-box"
        htmlFor={form.require('steps', 'At least one stage', (wf.steps || []).length ? 'y' : '').id}>Stages<RequiredMark /></label>
      <div className="lg-flex lg-col lg-gap-3">
        {(wf.steps || []).map((st: any, i: number) => (
          <div key={i} className="lg-p-3 lg-service-requests-workspace__type-form-card lg-service-requests-workspace__div-i55" style={cssVars({ '--lg-service-requests-workspace-i55-border-left': cssPx(`4px solid ${STAGE_COLORS[i % STAGE_COLORS.length]}`) })}>
            <div className="lg-flex lg-gap-2 lg-items-center">
              <div className="lg-text-white lg-fs-sm lg-fw-700 lg-flex lg-items-center lg-justify-center lg-service-requests-workspace__workflow-builder-dot lg-service-requests-workspace__div-i56" style={cssVars({ '--lg-service-requests-workspace-i56-background': cssPx(STAGE_COLORS[i % STAGE_COLORS.length]) })}>{i + 1}</div>
              <input {...(i === 0 ? { id: form.id('steps') } : {})} className="lg-input lg-mb-0 lg-flex-1 lg-fw-600" value={st.name || ''} onChange={(e) => setStep(i, { name: e.target.value })} placeholder="Stage name" />
              {/* Icon-only, and `title` alone is not a reliable accessible name.
                  The label names the stage, so "move up" is not ambiguous when a
                  workflow has six of them. */}
              <button title="Move up" aria-label={`Move stage ${i + 1}${st.name ? `, ${st.name}` : ''} up`} className="lg-service-requests-workspace__mini-btn" onClick={() => moveStep(i, -1)}>↑</button>
              <button title="Move down" aria-label={`Move stage ${i + 1}${st.name ? `, ${st.name}` : ''} down`} className="lg-service-requests-workspace__mini-btn" onClick={() => moveStep(i, 1)}>↓</button>
              <button title="Remove stage" aria-label={`Remove stage ${i + 1}${st.name ? `, ${st.name}` : ''}`} className="lg-text-danger lg-service-requests-workspace__mini-btn" onClick={() => removeStep(i)}>✕</button>
            </div>
            <div className="lg-flex lg-gap-3 lg-mt-2 lg-wrap">
              <div><label className="lg-block lg-service-requests-workspace__mini-lbl">Status</label><select className="lg-service-requests-workspace__mini-inp" value={st.statusId || statuses.find((x) => x.code === st.statusCode)?.id || ''} onChange={(e) => { const s = statuses.find((x) => x.id === e.target.value); setStep(i, { statusId: e.target.value, statusCode: s?.code }); }}>{statuses.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div>
              <div><label className="lg-block lg-service-requests-workspace__mini-lbl">Default SLA (hours)</label><input type="number" className="lg-service-requests-workspace__mini-inp-2" value={st.slaHours ?? ''} onChange={(e) => setStep(i, { slaHours: e.target.value === '' ? null : Number(e.target.value) })} /></div>
              <div><label className="lg-block lg-service-requests-workspace__mini-lbl">Responsible team</label><select className="lg-service-requests-workspace__mini-inp" value={st.actionGroupId || ''} onChange={(e) => setStep(i, { actionGroupId: e.target.value })}><option value="">Not set</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></div>
              <label className="lg-flex lg-gap-1 lg-items-center lg-fs-sm lg-mt-4"><input type="checkbox" checked={!!st.isTerminal} onChange={(e) => setStep(i, { isTerminal: e.target.checked })} /> Final stage</label>
            </div>
            <div className="lg-mt-2">
              <label className="lg-block lg-service-requests-workspace__mini-lbl">Checklist / required actions</label>
              {(st.actions || []).map((a: any, k: number) => (
                <div key={k} className="lg-flex lg-gap-2 lg-items-center lg-mt-1">
                  <input className="lg-flex-1 lg-service-requests-workspace__mini-inp" value={a.label || ''} onChange={(e) => setAction(i, k, { label: e.target.value })} placeholder="e.g. Photograph the site" />
                  <label className="lg-flex lg-gap-1 lg-items-center lg-fs-sm lg-text-muted"><input type="checkbox" checked={!!a.isRequired} onChange={(e) => setAction(i, k, { isRequired: e.target.checked })} /> required</label>
                  {/* Build 32 (item 6): what this action waits for. */}
                  {allActions.some((x: any) => x.stepSeq < i + 1 || (x.stepSeq === i + 1 && x.actionSeq !== k + 1)) && (
                    (() => { const opts = allActions.filter((x: any) => x.stepSeq < i + 1 || (x.stepSeq === i + 1 && x.actionSeq !== k + 1));
                      const sel = (a.dependsOn || []).map((d: any) => `${d.stepSeq}.${d.actionSeq}`);
                      const names = opts.filter((x: any) => sel.includes(`${x.stepSeq}.${x.actionSeq}`)).map((x: any) => x.label);
                      return <details className="lg-srwf__deps">
                        <summary className="lg-fs-sm" title="Choose the actions this one waits for">{names.length ? `Waits for: ${names.join(', ')}` : 'Waits for nothing'}</summary>
                        <div className="lg-srwf__deps-list">{opts.map((x: any) => { const key = `${x.stepSeq}.${x.actionSeq}`; return (
                          <label key={key} className="lg-flex lg-gap-1 lg-items-center lg-fs-sm"><input type="checkbox" checked={sel.includes(key)}
                            onChange={(e) => setAction(i, k, { dependsOn: (e.target.checked ? [...sel, key] : sel.filter((y: string) => y !== key)).map((v: string) => { const [p1, p2] = v.split('.').map(Number); return { stepSeq: p1, actionSeq: p2 }; }) })} /> {x.stepSeq < i + 1 ? `Stage ${x.stepSeq}: ` : ''}{x.label}</label>); })}</div>
                      </details>; })()
                  )}
                  <button className="lg-text-danger lg-service-requests-workspace__mini-btn" aria-label={`Remove action ${k + 1} from stage ${i + 1}`} title="Remove action" onClick={() => delAction(i, k)}>✕</button>
                </div>
              ))}
              <button className="lg-btn--ghost lg-fs-sm lg-mt-2 lg-service-requests-workspace__padding-sp-1-sp-3" onClick={() => addAction(i)}>+ Add action</button>
            </div>
            {/* Build 32 (item 4): parallel branches on this stage. */}
            <details className="lg-mt-2" open={(st.branches || []).length > 0}>
              <summary className="lg-fs-md">Parallel branches ({(st.branches || []).length})</summary>
              <div className="lg-fs-sm lg-text-muted lg-mb-1">Split the stage into two or more pieces of work that run at the same time, each with its own team, officer, service level and checklist. The customer still sees one status.</div>
              {(st.branches || []).map((b: any, k: number) => (
                <div key={k} className="lg-flex lg-gap-2 lg-items-end lg-wrap lg-mt-1">
                  <div><label className="lg-block lg-service-requests-workspace__mini-lbl">Branch</label><input className="lg-service-requests-workspace__mini-inp" value={b.name || ''} onChange={(e) => setBranch(i, k, { name: e.target.value })} placeholder="e.g. Inspection" /></div>
                  <div><label className="lg-block lg-service-requests-workspace__mini-lbl">Team</label><select className="lg-service-requests-workspace__mini-inp" value={b.actionGroupId || ''} onChange={(e) => setBranch(i, k, { actionGroupId: e.target.value || null })}><option value="">Not set</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></div>
                  <div><label className="lg-block lg-service-requests-workspace__mini-lbl">Service level (hours)</label><input type="number" className="lg-service-requests-workspace__mini-inp-2" value={b.slaHours ?? ''} onChange={(e) => setBranch(i, k, { slaHours: e.target.value === '' ? null : Number(e.target.value) })} /></div>
                  <div className="lg-flex-1"><label className="lg-block lg-service-requests-workspace__mini-lbl">Checklist (one per line)</label><textarea className="lg-service-requests-workspace__mini-inp" value={Array.isArray(b.checklist) ? b.checklist.map((x: any) => x?.label ?? x).join('\n') : b.checklist || ''} onChange={(e) => setBranch(i, k, { checklist: e.target.value.split('\n') })} /></div>
                  <button className="lg-text-danger lg-service-requests-workspace__mini-btn" aria-label={`Remove branch ${k + 1} from stage ${i + 1}`} title="Remove branch" onClick={() => setStep(i, { branches: st.branches.filter((_: any, m: number) => m !== k) })}>✕</button>
                </div>))}
              <div className="lg-flex lg-gap-3 lg-items-center lg-mt-2">
                <button className="lg-btn--ghost lg-fs-sm lg-service-requests-workspace__padding-sp-1-sp-3" onClick={() => setStep(i, { branches: [...(st.branches || []), { name: '', checklist: [] }] })}>+ Add a branch</button>
                {(st.branches || []).length > 1 && <label className="lg-fs-sm">Move on when <select className="lg-service-requests-workspace__mini-inp" value={st.joinRule || 'all'} onChange={(e) => setStep(i, { joinRule: e.target.value })}><option value="all">all branches are complete</option><option value="any">any one branch is complete</option></select></label>}
              </div>
            </details>
          </div>
        ))}
      </div>
      <button className="lg-btn--ghost lg-mt-3" onClick={addStep}>+ Add stage</button>

      {(wf.steps || []).length > 1 && <>
        <div className="lg-fs-md lg-fw-700 lg-text-muted lg-uppercase lg-service-requests-workspace__workflow-builder-box">Allowed transitions</div>
        <div className="lg-fs-sm lg-text-muted lg-mb-2">Tick which stages each stage can move to. Leave all unticked to use a sensible default (forward + finalise).</div>
        <div className="lg-gridwrap">
          <table className="lg-collapse lg-fs-sm">
            <thead><tr><th className="lg-p-2"></th>{wf.steps.map((s: any, j: number) => <th key={j} className="lg-p-2 lg-text-muted lg-fw-600">→ {j + 1}</th>)}</tr></thead>
            <tbody>
              {wf.steps.map((s: any, i: number) => (
                <tr key={i}>
                  <td className="lg-p-2 lg-text-muted lg-nowrap">{i + 1}. {s.name}</td>
                  {/* The diagonal: a stage cannot move to itself, so there is no
                      checkbox there. The placeholder was 'var(--lg-grey-150)', measured at
                      1.358:1 on four nodes in the Manage Workflows drawer and two
                      in its dialog. It is now the muted-text token, which is
                      5.78:1, and it is marked aria-hidden because it says nothing
                      a screen reader needs: the row and the column heading
                      already say which pair of stages a cell is about. */}
                  {wf.steps.map((_: any, j: number) => (
                    <td key={j} className="lg-text-center lg-p-2">{i === j ? <span aria-hidden="true" className="lg-text-muted">·</span> : <input type="checkbox" checked={hasTrans(seqOf(i), seqOf(j))} onChange={() => toggleTrans(seqOf(i), seqOf(j))} />}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mt-2"><input type="checkbox" checked={wf.enforceTransitions !== false} onChange={(e) => setWf((w: any) => ({ ...w, enforceTransitions: e.target.checked }))} /> Only allow the moves ticked above (anyone with the Override the workflow permission can still move a request elsewhere, giving a reason)</label>
        {/* Build 32 (item 1): conditions on each allowed move. When a stage
            finishes, the first move (in order) whose conditions are met is
            taken; failing that the default; with neither, the officer chooses. */}
        {(wf.transitions || []).length > 0 && <>
          <div className="lg-fs-md lg-fw-700 lg-text-muted lg-uppercase lg-service-requests-workspace__workflow-builder-box">Automatic branching</div>
          <div className="lg-fs-sm lg-text-muted lg-mb-2">Add conditions to a move so a finished stage goes the right way by itself. Tested on the request's type, category, priority, hazard and claim flags, channel, suburb, zone or ward, and the request type's own questions.</div>
          {[...wf.transitions].sort((x: any, y: any) => x.fromSeq - y.fromSeq || x.toSeq - y.toSeq).map((t: any) => transIndex(t.fromSeq, t.toSeq) >= 0 && (
            <details key={`${t.fromSeq}-${t.toSeq}`} open={(t.conditions || []).length > 0 || !!t.isDefault}>
              <summary className="lg-fs-md">{t.fromSeq}. {wf.steps[t.fromSeq - 1]?.name} → {t.toSeq}. {wf.steps[t.toSeq - 1]?.name}{(t.conditions || []).length ? ` (${t.conditions.length} condition${t.conditions.length === 1 ? '' : 's'})` : ''}{t.isDefault ? ', default' : ''}</summary>
              <RuleEditor rule={t} onChange={(v) => setTrans(t.fromSeq, t.toSeq, v)} />
            </details>))}
        </>}
      </>}
    </Modal>
  );
}

// ---- AI intake settings -----------------------------------------------------
/** Build 39: the models offered, with the council's current choice kept even if the list does not hold it. */
type AiModels = { source: 'provider' | 'built-in'; models: Array<{ id: string; name: string; note: string | null }>; recommended: string };
const BUILT_IN_MODELS: AiModels['models'] = [
  { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', note: 'Fastest and least expensive; reads sentences and photos. Recommended.' },
  { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', note: 'More capable, slower and dearer.' },
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', note: 'Most capable of the three, slowest and dearest.' },
];
function modelChoices(m: AiModels | null, current?: string | null) {
  const list = m?.models?.length ? m.models : BUILT_IN_MODELS;
  return current && !list.some((x) => x.id === current) ? [...list, { id: current, name: `${current} (the model saved now)`, note: 'Not in the current list. Choose one from the list if Test the AI reports a problem.' }] : list;
}

export function AiSettings({ canAdmin }: { canAdmin: boolean }) {
  const [models, setModels] = useState<AiModels | null>(null);
  useEffect(() => { if (canAdmin) api.srAiModels().then(setModels).catch(() => setModels(null)); }, [canAdmin]);
  const [test, setTest] = useState<{ ok: boolean; steps: Array<{ step: string; ok: boolean; detail: string }> } | null>(null);
  const [testing, setTesting] = useState(false);
  const runTest = async () => { setTesting(true); setTest(null); try { setTest(await api.srAiTest()); } catch (e: any) { setTest({ ok: false, steps: [{ step: 'Test', ok: false, detail: String(e?.message || e) }] }); } finally { setTesting(false); } };
  const [cfg, setCfg] = useState<any>(null);
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  // Was `msg` on its own three-second setTimeout. See useFlash in ui.ts.
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  /* The fallback shape stays, because this screen has to render SOMETHING to be
     usable. What was wrong was showing it silently: a failed read drew the
     panel as "AI off, built-in only" and an administrator reading that had no
     way to know it described a failed request rather than the council's actual
     saved settings, which is how a configured API key gets overwritten. */
  useEffect(() => { api.srAiConfig().then((c) => { setErr(null); setCfg(c); }).catch((e: any) => { setErr(`These settings could not be read, so what is shown below is a default rather than what is saved. Do not save until it loads. ${String(e.message || e)}`); setCfg({ enabled: false, provider: 'builtin', minConfidence: 0.35, hasKey: false }); }); }, []);
  if (!cfg) return <div className="lg-text-muted">Loading…</div>;
  const set = (k: string, v: any) => setCfg((c: any) => ({ ...c, [k]: v }));
  async function save() {
    setBusy(true); setErr(null); setFlash(null);
    try { const saved = await api.srSaveAiConfig({ ...cfg, apiKey: apiKey || undefined }); setCfg(saved); setApiKey(''); setFlash('AI settings saved.'); api.srAiModels().then(setModels).catch(() => undefined); }
    catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  return (
    <div className="lg-service-requests-workspace__max-width-640px">
      <div className="lg-p-5 lg-service-requests-workspace__ai-create-card-2">
        {flashRegion}
        {err && <div className="lg-err" role="alert">{err}</div>}
        <div className="lg-fw-700 lg-text-brand lg-fs-lg">AI intake</div>
        <Lead tone="plain" className="lg-service-requests-workspace__lead-i57">
          Connect a language model (recommended: <b>Anthropic Claude</b>) to give both the staff intake and the resident app's AI request true natural-language understanding — the model reads the description, works out the request type by meaning, and pulls out the address and details. The on-device matcher is always there as an automatic fallback if the model is switched off or unreachable, so intake never breaks.
        </Lead>

        <div className="lg-flex lg-items-center lg-gap-3 lg-service-requests-workspace__padding-sp-3-0">
          <label className="lg-flex lg-gap-2 lg-items-center lg-fw-600 lg-fs-base">
            <input type="checkbox" disabled={!canAdmin} checked={!!cfg.enabled} onChange={(e) => {
              const on = e.target.checked;
              setCfg((c: any) => {
                const next = { ...c, enabled: on };
                // Turning it on for the first time defaults to Claude with the right endpoint/model.
                if (on && (!c.provider || c.provider === 'builtin')) {
                  next.provider = 'anthropic';
                  if (!c.endpoint) next.endpoint = 'https://api.anthropic.com/v1/messages';
                  if (!c.model) next.model = 'claude-haiku-5-5';
                }
                return next;
              });
            }} /> Use a language model for natural-language understanding
          </label>
          <Badge color={cfg.enabled ? 'var(--lg-success)' : MUT}>{cfg.enabled ? 'AI on' : 'Built-in only'}</Badge>
        </div>

        {cfg.enabled && <div className="lg-pt-3 lg-service-requests-workspace__border-top-1px-solid-page">
          <label className="lg-block lg-service-requests-workspace__lbl">Provider</label>
          <select className="lg-input" disabled={!canAdmin} value={cfg.provider && cfg.provider !== 'builtin' ? cfg.provider : 'anthropic'} onChange={(e) => {
            const prov = e.target.value;
            // Prefill sensible endpoint/model defaults when switching provider (only
            // when the field is empty or holds the other provider's default).
            const defs: Record<string, { endpoint: string; model: string }> = {
              anthropic: { endpoint: 'https://api.anthropic.com/v1/messages', model: 'claude-haiku-5-5' },
              openai: { endpoint: 'https://api.openai.com/v1/chat/completions', model: 'gpt-4o-mini' },
              azure: { endpoint: '', model: '' }, custom: { endpoint: '', model: '' },
            };
            const known = ['https://api.anthropic.com/v1/messages', 'https://api.openai.com/v1/chat/completions', ''];
            const knownModels = ['claude-3-5-haiku-latest', 'claude-haiku-5-5', 'gpt-4o-mini', ''];
            setCfg((c: any) => ({ ...c, provider: prov,
              endpoint: (!c.endpoint || known.includes(c.endpoint)) ? defs[prov].endpoint : c.endpoint,
              model: (!c.model || knownModels.includes(c.model)) ? defs[prov].model : c.model }));
          }}>
            <option value="anthropic">Anthropic (Claude) — recommended</option>
            <option value="openai">OpenAI-compatible</option><option value="azure">Azure OpenAI</option><option value="custom">Custom endpoint</option>
          </select>
          <label className="lg-block lg-service-requests-workspace__lbl">Endpoint URL</label>
          <input className="lg-input" disabled={!canAdmin} value={cfg.endpoint || ''} onChange={(e) => set('endpoint', e.target.value)} placeholder={cfg.provider === 'anthropic' ? 'https://api.anthropic.com/v1/messages' : 'https://api.openai.com/v1/chat/completions'} />
          {/* WHERE THE TEXT GOES. Appendix A of BTC-SPEC-CRM-001 asks whether AI
              processing stays in Australia. The answer is the endpoint, so the
              screen says it beside the endpoint rather than in a document. */}
          <div role="note" className="lg-fs-sm lg-text-muted lg-mt-1 lg-service-requests-workspace__line-height-145">
            {(!cfg.endpoint || /api\.anthropic\.com|api\.openai\.com/i.test(cfg.endpoint))
              ? 'Where it is processed: this is the provider\'s own public API, which is not stated to process in Australia, so request text sent to it leaves Australia. For processing in Australia, use the provider\'s Australian regional endpoint (for example through Amazon Bedrock or Google Vertex AI in an Australian region) and record it in the council\'s sub-processor list.'
              : 'Where it is processed: at the endpoint above. Record its region in the council\'s sub-processor list.'}
          </div>
          {/* Build 39 (Changes for Claude version 9): the Claude models as a list, the provider's own
              where it answers, Claude Haiku 5.5 recommended (fastest and least expensive, and it reads
              sentences and photos). Other providers keep a typed model name. */}
          <label className="lg-block lg-service-requests-workspace__lbl" htmlFor="ai-model">Model</label>
          {(!cfg.provider || cfg.provider === 'anthropic') ? (
            <select id="ai-model" className="lg-input" disabled={!canAdmin} value={cfg.model || models?.recommended || 'claude-haiku-5-5'} onChange={(e) => set('model', e.target.value)}>
              {modelChoices(models, cfg.model).map((m) => <option key={m.id} value={m.id}>{m.name}{m.id === (models?.recommended || 'claude-haiku-5-5') ? ' (recommended)' : ''}</option>)}
            </select>
          ) : (
            <input id="ai-model" className="lg-input" disabled={!canAdmin} value={cfg.model || ''} onChange={(e) => set('model', e.target.value)} placeholder="gpt-4o-mini" />
          )}
          {(!cfg.provider || cfg.provider === 'anthropic') && <div className="lg-fs-sm lg-text-muted lg-mt-1">{modelChoices(models, cfg.model).find((m) => m.id === (cfg.model || models?.recommended || 'claude-haiku-5-5'))?.note || ''}{models?.source === 'provider' ? ' The list is the models your key can use.' : ' Save a key to see the exact models your key can use.'}</div>}
          {/* Build 28: not every model can read an image. */}
          <label className="lg-block lg-service-requests-workspace__lbl" htmlFor="ai-photo-model">Model for reading photos</label>
          {(!cfg.provider || cfg.provider === 'anthropic') ? (
            <select id="ai-photo-model" className="lg-input" disabled={!canAdmin} value={cfg.photoModel || ''} onChange={(e) => set('photoModel', e.target.value || null)}>
              <option value="">The model above</option>
              {modelChoices(models, cfg.photoModel).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          ) : (
            <input id="ai-photo-model" className="lg-input" disabled={!canAdmin} value={cfg.photoModel || ''} onChange={(e) => set('photoModel', e.target.value)} placeholder="Leave blank to use the model above" />
          )}
          <div className="lg-fs-sm lg-text-muted lg-mt-1">Used when a resident or officer reports a problem from a photo. Every current Claude model reads photos, so the model above is normally right. Use Test the AI below to check it.</div>
          <label className="lg-block lg-service-requests-workspace__lbl">API key {cfg.hasKey && <span className="lg-text-success lg-fw-400">— a key is stored (leave blank to keep it)</span>}</label>
          <PasswordInput className="lg-input" type="password" disabled={!canAdmin} value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={cfg.hasKey ? '••••••••' : (cfg.provider === 'anthropic' ? 'Paste your Anthropic key (sk-ant-…)' : 'Paste key')} autoComplete="new-password" />
          <div className="lg-fs-sm lg-text-muted lg-mt-1">{cfg.provider === 'anthropic'
            ? 'Get a key at console.anthropic.com. It is stored in your council’s own database and only used server-side to understand requests.'
            : 'The key is stored in your council’s own database and only used server-side to classify requests.'}</div>
        </div>}

        <label className="lg-mt-3 lg-block lg-service-requests-workspace__lbl">Minimum confidence to auto-pick a type</label>
        <input className="lg-input lg-service-requests-workspace__max-width-160px" type="number" step="0.05" min="0" max="1" disabled={!canAdmin} value={cfg.minConfidence ?? 0.35} onChange={(e) => set('minConfidence', e.target.value === '' ? null : Number(e.target.value))} />
        <div className="lg-fs-sm lg-text-muted lg-mt-1">Below this, the intake flags the suggestion for review rather than treating it as confident.</div>

        {canAdmin
          ? <div className="lg-mt-4 lg-flex lg-gap-2 lg-wrap"><button className="lg-btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save AI settings'}</button>
              <button className="lg-btn--ghost" disabled={busy || testing} onClick={runTest}>{testing ? 'Testing…' : 'Test the AI'}</button></div>
          : <div className="lg-mt-4 lg-fs-md lg-text-muted">You need administrator rights to change these settings.</div>}
        {/* TEST THE AI (build 28): the saved settings, a sentence and a photo,
            each answered in words, so "it is set up but does not work" has a
            reason on the screen. Save first: the test uses what is saved. */}
        {/* Build 37: what happened to the last photo a person actually sent, so a
            photo that is not being read has its reason here, not only the test image's. */}
        {cfg.lastPhoto && <div className={`lg-mt-3 lg-fs-md ${cfg.lastPhoto.ok ? 'lg-text-success' : 'lg-text-danger'}`}>
          <b>The last photo a person sent:</b> {fmtDateTime(cfg.lastPhoto.readAt)}, {cfg.lastPhoto.ok ? 'read by the AI' : `not read. ${cfg.lastPhoto.detail || ''}`} ({cfg.lastPhoto.model || 'model not known'}, {Math.round(Number(cfg.lastPhoto.bytes || 0) / 1024)} KB, {cfg.lastPhoto.seconds} seconds)
        </div>}
        {test && <div className="lg-mt-3" role="status" aria-live="polite">
          <div className="lg-fw-700 lg-mb-1">{test.ok ? 'The AI is working, including reading photos.' : 'The AI is not fully working:'}</div>
          <ul className="lg-m-0">{test.steps.map((s) => <li key={s.step} className={s.ok ? 'lg-text-success' : 'lg-text-danger'}><b>{s.step}:</b> {s.ok ? 'working. ' : 'not working. '}{s.detail}</li>)}</ul>
        </div>}
      </div>
    </div>
  );
}


// ---- A copy of a photo small enough for the AI to read (build 27) ------------
async function scaledJpeg(dataUrlOrB64: string, edge = 1280): Promise<string | undefined> {
  try {
    const src = dataUrlOrB64.startsWith('data:') ? dataUrlOrB64 : `data:image/jpeg;base64,${dataUrlOrB64}`;
    const img: HTMLImageElement = await new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = () => reject(new Error('no copy')); i.src = src; });
    const scale = Math.min(1, edge / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(img.naturalWidth * scale)); c.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = c.getContext('2d'); if (!ctx) return undefined;
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.8).replace(/^data:image\/jpeg;base64,/, '');
  } catch { return undefined; }
}

// ---- Attachments: helpers + UI ---------------------------------------------
async function filesToPayload(fileList: FileList | File[]): Promise<any[]> {
  const out: any[] = [];
  for (const file of Array.from(fileList)) {
    const dataBase64 = await new Promise<string>((resolve, reject) => {
      const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.onerror = () => reject(r.error); r.readAsDataURL(file);
    });
    out.push({ filename: file.name, contentType: file.type || 'application/octet-stream', dataBase64, byteSize: file.size, isImage: (file.type || '').startsWith('image/') });
  }
  return out;
}

function AttachmentThumb({ att }: { att: any }) {
  const [src, setSrc] = useState<string | null>(att.dataBase64 || null);
  useEffect(() => {
    let revoke: string | null = null;
    // Deliberately silent: this fetches a thumbnail's object URL. A failure
    // leaves the placeholder in place, which is what the tile shows anyway for
    // a non-image attachment, and a banner per thumbnail would be noise.
    if (!att.dataBase64 && att.isImage && att.id) api.srAttachmentObjectUrl(att.id).then((u) => { revoke = u; setSrc(u); }).catch(() => {});
    return () => { if (revoke) URL.revokeObjectURL(revoke); };
  }, [att.id]);
  /* Opening the file is not a thumbnail: the officer clicked it and asked for
     it. A swallowed failure here meant clicking an attachment did nothing at
     all, which is indistinguishable from a click that missed. */
  const [openErr, setOpenErr] = useState<string | null>(null);
  const open = async () => {
    setOpenErr(null);
    if (att.dataBase64) { const w = window.open(); if (w) w.document.write(`<style>iframe{border:0;width:100%;height:100%}</style><iframe src="${att.dataBase64}"></iframe>`); return; }
    if (att.id) { try { window.open(await api.srAttachmentObjectUrl(att.id), '_blank'); } catch (e: any) { setOpenErr(String(e?.message || e)); } }
  };
  return (
    <div onClick={open} title={att.filename} className="lg-pointer lg-service-requests-workspace__width-86px">
      <div className="lg-flex lg-items-center lg-justify-center lg-service-requests-workspace__attachment-thumb-card">
        {att.isImage && src ? <img src={src} className="lg-w-full lg-service-requests-workspace__attachment-thumb-img" /> : <div className="lg-text-muted lg-inline-flex"><DIcon k={att.isImage ? 'image' : 'paperclip'} size={24} /></div>}
      </div>
      <div title={att.filename} className="lg-fs-xs lg-text-muted lg-mt-1 lg-nowrap lg-service-requests-workspace__dashboard-span">
        {att.filename}
      </div>
      {/* WHO CAN SEE THIS FILE, IN WORDS.
          This was a green ● with a `title` of "Visible to the customer", and a
          public photograph was the only one that carried anything at all. Three
          faults in one character: a `title` is not announced by a screen reader
          and is not shown on a touch screen, so the marking was invisible to
          anybody who was not hovering a mouse over it; colour was the only thing
          distinguishing the two states, which WCAG 1.4.1 is about; and SILENCE
          MEANT PRIVATE, so "nobody has said" and "the customer cannot see this"
          looked identical — which is exactly the confusion that let a wizard
          that sent no flag at all ship.
          Now both states say what they are, in the same two words the comment
          timeline uses a few hundred lines up, so an officer learns one
          vocabulary for the request rather than one per tab. Only on a SAVED
          file: a tile in the picker is a file that has not been uploaded yet and
          has no visibility to report. */}
      {att.id && typeof att.isPublic === 'boolean' && (
        <div className={`lg-fs-xs lg-mt-0 lg-service-requests-workspace__line-height-13 ${(att.isPublic) ? 'lg-service-requests-workspace__div-i58--v1a' : 'lg-service-requests-workspace__div-i58--v1b'}`}>
          {att.isPublic ? 'Shared with customer' : 'Internal'}
        </div>
      )}
      {openErr && <div className="lg-err lg-mb-0 lg-mt-1 lg-fs-xs lg-service-requests-workspace__padding-sp-1-sp-2" role="alert">{openErr}</div>}
    </div>
  );
}

function FilePicker({ files, onChange, label = 'Add photo / file' }: { files: any[]; onChange: (f: any[]) => void; label?: string }) {
  const [busy, setBusy] = useState(false);
  const [pickErr, setPickErr] = useState<string | null>(null);
  /* THE TILE IS A BUTTON, NOT A LABEL, and that is the second thing the comment
     stripper's blind spot was hiding (this file's `accept="image/*"` is what
     opened the fake comment). It used to be a `<label>` wrapping an
     `<input type="file">` with `display: 'none'`. A label is not in the tab
     order and an input with `display: none` is not focusable, so the ONLY way to
     attach a photo to a service request was with a mouse: no tab stop, nothing
     for a screen reader to announce, nothing for voice control to say (WCAG
     2.1.1). Every other picker in this app already does it this way, with a ref
     and a real control that clicks the hidden input (CouncilIdentity,
     DocumentTemplates, RatesImport, EmailLetterhead, ProcessWorkspace), so this
     is the house pattern rather than a new one. The style is carried across
     unchanged, plus the two declarations a <button> needs to keep a browser from
     drawing its own chrome over it, so the tile looks exactly as it did. */
  const fileRef = useRef<HTMLInputElement | null>(null);
  const onPick = async (e: any) => {
    if (!e.target.files?.length) return;
    setBusy(true); setPickErr(null);
    /* A file that cannot be READ used to disappear: filesToPayload rejects and
       the finally put the tile back as though nothing had been asked. */
    try { onChange([...files, ...(await filesToPayload(e.target.files))]); }
    catch (err: any) { setPickErr(`That file could not be read, so it has not been attached. ${String(err?.message || err)}`); }
    finally { setBusy(false); e.target.value = ''; }
  };
  return (
    <div>
      <div className="lg-flex lg-wrap lg-gap-3 lg-items-start">
        {files.map((f, i) => (
          <div key={i} className="lg-service-requests-workspace__position-relative">
            <AttachmentThumb att={f} />
            <button onClick={() => onChange(files.filter((_, j) => j !== i))} aria-label={`Remove the file ${f.fileName || f.name || i + 1}`} title="Remove this file" className="lg-text-white lg-pointer lg-fs-sm lg-service-requests-workspace__request-attachments-btn"><span aria-hidden="true">×</span></button>
          </div>
        ))}
        <button type="button" onClick={() => fileRef.current?.click()} className="lg-flex lg-col lg-items-center lg-justify-center lg-pointer lg-text-brand lg-text-center lg-gap-1 lg-service-requests-workspace__file-picker-btn">
          <span className="lg-fs-2xl" aria-hidden="true">{busy ? '…' : '＋'}</span><span className="lg-fs-xs lg-service-requests-workspace__padding-0-sp-1">{label}</span>
        </button>
        <input ref={fileRef} type="file" accept="image/*,application/pdf,.doc,.docx,.xls,.xlsx,.csv,.txt" multiple onChange={onPick} className="lg-service-requests-workspace__input-i59" />
      </div>
      {pickErr && <div className="lg-err lg-mt-2" role="alert">{pickErr}</div>}
    </div>
  );
}

/* THE COUNCIL'S OWN MANDATORY INTAKE QUESTIONS, ON THE STAFF SIDE.
 *
 * This whole component sat inside the comment-stripper blind spot that
 * db/staffnavtest.js has now closed (the `/*` in `accept="image/*"` on the file
 * picker forty lines above opened a comment that swallowed it), so none of the
 * required-field, marker or colour-token checks in that suite had ever read it.
 * What they would have found is the same defect WasteWorkspace's renderField was
 * converted for, and the note there says it best: the asterisk promised
 * something nothing kept.
 *
 * It drew `<span style={{ color: '#c82020' }}> *</span>` beside every mandatory
 * question, which is a marker with three problems. It states nothing to
 * assistive technology: with no `aria-required` on the control, a screen reader
 * announces an ordinary edit box. It states the wrong thing to a screen reader
 * that reads the label, because a11y.ts pairs this caption with the control at
 * runtime, so the bare "*" lands INSIDE the field's accessible name. And it was
 * a colour written out by hand where S.req is the token every other required
 * marker in the product draws from, so the one asterisk in the app that nothing
 * could see was also the one asterisk in the app painted its own colour.
 *
 * `require()` is the one place that marks and enforces together (Dialog.tsx),
 * and `<RequiredMark />` is the marker it expects: aria-hidden, because
 * `aria-required` on the control is what states the requirement. An optional
 * question still goes through `field()`, which keeps it out of the required
 * list. save() already refused a press that left one of these empty and named
 * them; what it did not do was put the cursor in the first one, which it now
 * does, the same way the request-type refusal directly above it does.
 */
function IntakeFields({ fields, answers, onChange, form }: { fields: any[]; answers: any; onChange: (a: any) => void; form: ReturnType<typeof useDialogForm> }) {
  if (!fields?.length) return null;
  const a = answers || {};
  const set = (k: string, v: any) => onChange({ ...a, [k]: v });
  return (
    <div className="lg-mt-2 lg-p-3 lg-service-requests-workspace__comment-tab-card">
      <div className="lg-fs-md lg-fw-700 lg-text-brand lg-mb-1">Details for this request type</div>
      {fields.map((fd) => {
        const props = fd.isRequired
          ? form.require(intakeFieldName(fd.fieldKey), fd.label, a[fd.fieldKey])
          : form.field(intakeFieldName(fd.fieldKey));
        return (
          <div key={fd.fieldKey}>
            <label className="lg-block lg-service-requests-workspace__lbl" htmlFor={fd.isRequired ? form.id(intakeFieldName(fd.fieldKey)) : undefined}>{fd.label}{fd.isRequired && <RequiredMark />}</label>
            {fd.fieldType === 'textarea' ? <textarea {...props} className="lg-input lg-service-requests-workspace__textarea-i60" value={a[fd.fieldKey] || ''} onChange={(e) => set(fd.fieldKey, e.target.value)} />
              : fd.fieldType === 'select' ? <select {...props} className="lg-input" value={a[fd.fieldKey] || ''} onChange={(e) => set(fd.fieldKey, e.target.value)}><option value="">Not set</option>{String(fd.options || '').split(',').map((o: string) => o.trim()).filter(Boolean).map((o: string) => <option key={o} value={o}>{o}</option>)}</select>
                : fd.fieldType === 'checkbox' ? <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input {...props} type="checkbox" checked={a[fd.fieldKey] === true || a[fd.fieldKey] === 'true'} onChange={(e) => set(fd.fieldKey, e.target.checked)} /> Yes</label>
                  : <input {...props} type={fd.fieldType === 'number' ? 'number' : fd.fieldType === 'date' ? 'date' : 'text'} className="lg-input" value={a[fd.fieldKey] || ''} onChange={(e) => set(fd.fieldKey, e.target.value)} />}
            {fd.helpText && <div className="lg-fs-xs lg-text-muted lg-mb-2 lg-service-requests-workspace__margin-top-neg-4px">{fd.helpText}</div>}
          </div>
        );
      })}
    </div>
  );
}
/** One name for a council-defined intake question, so the form that declares the
 *  field and the refusal that focuses it cannot disagree about its id. */
const intakeFieldName = (fieldKey: string) => `intake_${fieldKey}`;

// ---- Modal shell ------------------------------------------------------------
/**
 * The module-local modal. Dialog semantics, initial focus, a focus trap, Escape
 * to close and focus restoration all come from `useDialog` — this used to be a
 * bare overlay div with a "×" you could only reach with a mouse.
 */
/* Build 38 (Changes for Claude version 8): one form position across the product. This module's
   forms opened as a centred box; they now open as every other form does, through the shared
   Drawer: a new record as a page where Create Customer opens, an existing one beside the screen. */
function Modal({ title, onClose, children, footer, wide, guided }: { title: string; onClose: () => void; children: any; footer?: any; wide?: boolean; guided?: boolean }) {
  return <Drawer title={title} width={wide ? 900 : 620} onClose={onClose} footer={footer} guided={guided}>{children}</Drawer>;
}

// Home landing reuses this module dashboard as a tab.
export { Dashboard as SrDashboard };

/** Build 46 (Changes v11): the three personal filters every request query offers. */
function MineFilter({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  return (
    <select id={id} className="lg-input lg-service-requests-workspace__width-170px" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Every request I can see</option>
      <option value="my-requests">My Requests</option>
      <option value="created-by-me">Requests Created by Me</option>
      <option value="my-team">My Team's Requests</option>
    </select>
  );
}
