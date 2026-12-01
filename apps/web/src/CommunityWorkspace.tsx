import { useEffect, useId, useMemo, useState } from 'react';
import { GrantRounds, GrantApplications, GrantAssessment, GrantFunding } from './CommunityGrants';
import { ChoiceList, choicesFromCsv, choicesToCsv } from './ChoiceList';
import { Lead } from './ScreenTabs';
import { api, svy44Api } from './api';
import { PURPLE, BRAND, fmtDate, fmtMoney, useFlash, StatusChip, type StatusTone, cssVars, cssPx } from './ui';
import { useConfirm, useDialogForm, RequiredMark } from './Dialog';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { KpiRow, StatPanel, DashBody, TrendChart, DIcon, KpiTiles, DashCard, DashTwoCol, AreaTrend, Worklist, SERIES, KpiTile, WorkItem, TrendSeries } from './DashKit';
import { DataGrid, GridCol, GridAction, emptyState } from './DataGrid';
import { Drawer } from './Drawer';
import { AttendeePanel, CommunityAccess, typeStyle } from './EventAttendees';
import { EventSearchScreen, EventTypesScreen } from './EventSearch';
import { CappedRegisterNotice, RegisterCountLine, countUnavailable, isCapped, type CountState } from './CappedRegisterNotice';
import { DateInput } from './DateInput';
import './styles/screens/batch5.css';
import { VolunteerApplications, PlaqueNominations } from './ResidentDealings';
import { SurveysScreen, SubBrandsScreen } from './Surveys44';
import { CampaignWorkflow, CampaignStatus, MailSettings } from './Marketing45';

/* Community & Stakeholder Engagement CRM — the central contact database that
 * replaces the team's community spreadsheet. Organisations + the people who
 * represent them, segmented by the old tag columns (Consulates, Grant Recipients,
 * Schools, committees…), with mail-out / SMS campaigns, event & deadline
 * reminders and a periodic "please confirm your details" prompt. */

export const COMMUNITY_TABS = [
  { key: 'dashboard', label: 'Dashboard' },
  { key: 'consultations', label: 'Consultations' },
  { key: 'reporting', label: 'Reporting' },
  { key: 'participants', label: 'Participants' },
  { key: 'moderation', label: 'Moderation' },
  { key: 'contacts', label: 'Contacts' },
  { key: 'organisations', label: 'Organisations' },
  { key: 'segments', label: 'Segments' },
  { key: 'campaigns', label: 'Mail-outs & SMS' },
  // Build 45: approval, tracking, the domain check, suppressions and engagement.
  { key: 'mailsettings', label: 'Mail-out Settings' },
  /* Customer experience surveys and the council's other brands (build 44). */
  { key: 'surveys', label: 'Surveys' },
  { key: 'subbrands', label: 'Sub-brands' },
  { key: 'reminders', label: 'Reminders' },
  { key: 'events', label: 'Events Calendar' },
  { key: 'eventsearch', label: 'Event Search' },
  { key: 'eventtypes', label: 'Event Types' },
  /* Volunteering and plaque nominations from the resident app (21c). */
  { key: 'volunteers', label: 'Volunteer Applications' },
  { key: 'plaques', label: 'Plaque Nominations' },
  /* Community grants the council gives (build 42). */
  { key: 'grantrounds', label: 'Grant Rounds' },
  { key: 'grantapps', label: 'Grant Applications' },
  { key: 'grantassess', label: 'Grant Assessment' },
  { key: 'grantfunding', label: 'Grant Funding' },
  /* Last, and named exactly what the API already calls it. `deliverOne` in
   * event-management.service.ts tells an officer whose live SMS failed to "Set
   * Community Engagement → Settings back to simulator", and until this tab
   * existed that instruction named a screen nobody could open. */
  { key: 'settings', label: 'Settings' },
];
/* THE CHIPS ARE CONTROLS, so they are drawn on <button>s.
 *
 * Every chip in this file was a <span onClick>: not focusable, not operable by
 * Enter or Space, and announced as plain text. On the mail-out and reminder
 * screens those chips are what set the AUDIENCE, so a keyboard user could
 * compose a campaign and had no way at all to choose who it went to (WCAG
 * 2.1.1, Level A). `fontFamily` and `textAlign` are added here because a button
 * does not inherit them; everything else the style already sets. Nothing
 * changes on screen. */

/* A chip that CANNOT be changed must not be a disabled button: a disabled
 * button is taken out of the accessibility tree, so the segments a read-only
 * officer is looking at would stop being announced altogether. Where the chip
 * is not operable it stays a plain span, which is what it honestly is. */
function Chip({ on, pressed, label, onClick }: { on: boolean; pressed: boolean; label: string; onClick: () => void }) {
  if (!on) return <span className={`lg-community-workspace__span-i11 ${((pressed)) ? 'lg-community-workspace__span-i11--v1a' : 'lg-community-workspace__span-i11--v1b'}`} style={cssVars({ '--lg-community-workspace-i11-border': cssPx(`1px solid ${(pressed) ? PURPLE : 'var(--lg-line)'}`) })}>{label}{pressed ? ' (selected)' : ''}</span>;
  return <button type="button" aria-pressed={pressed} className={`lg-community-workspace__button-i13 ${((pressed)) ? 'lg-community-workspace__button-i13--v1a' : 'lg-community-workspace__button-i13--v1b'}`} style={cssVars({ '--lg-community-workspace-i13-border': cssPx(`1px solid ${(pressed) ? PURPLE : 'var(--lg-line)'}`) })} onClick={onClick}>{label}</button>;
}

const ORG_TYPES = ['charity', 'school', 'consulate', 'religious', 'club', 'resident_group', 'government', 'business', 'community', 'other'];
/** Mirrors the LIMIT in CommunityService.listParticipants. Kept here only so the
 *  screen can be honest about a capped list; the server remains the authority. */

export function CommunityWorkspace({ tab = 'dashboard', canEdit = true, can = () => false }: { tab?: string; canEdit?: boolean; can?: (p: string) => boolean }) {
  // The left menu sets `tab`; the dashboard can also navigate internally (with a
  // pre-applied contact filter) so its KPI banners behave like the other modules.
  const [view, setView] = useState(tab);
  const [contactFilter, setContactFilter] = useState<any>(null);
  const [openEventId, setOpenEventId] = useState<string | null>(null);
  /**
   * What this officer may actually do, ASKED OF THE SERVER.
   *
   * The application shell hands this component one `canEdit` boolean, which was
   * the whole permission model when the module had two permissions. It now has
   * six, and the alternative to asking would be a second copy of the permission
   * rules living over here, drifting against the real ones — the mistake this
   * product has a standing rule against. Until the answer arrives nothing extra
   * is offered, so a slow reply hides buttons rather than showing ones that
   * would 403.
   */
  const [access, setAccess] = useState<CommunityAccess>({
    view: true, edit: canEdit, delete: canEdit, attendees: false, send: false, export: false,
    // Fail closed until my-access answers: never offer catalogue editing on a guess.
    config: false,
  });
  const [types, setTypes] = useState<any[]>([]);
  /* DELIBERATE, both of these. `access` starts fail-closed (see above), so a
     my-access call that cannot be answered leaves the officer with view-only
     rather than with capabilities they may not hold; and an empty event-type
     catalogue only removes the colour coding, not the events. Neither absence
     is something the officer can act on, and a banner over the whole module for
     either would be noise.
     What it may NOT do is stay silent on the Event Types screen, where the
     catalogue is the register itself: there the failure is handed down as
     `typesError` so the grid says it rather than drawing "No event types yet."
     over a catalogue that was never read. */
  const [typesErr, setTypesErr] = useState<string | null>(null);
  const loadTypes = () => api.commEventTypes().then((r) => { setTypes(r); setTypesErr(null); })
    .catch((e: any) => { setTypes([]); setTypesErr(`The event type catalogue could not be loaded, so none are listed. ${e?.message || String(e)}`.trim()); });
  useEffect(() => {
    api.commMyAccess().then((a) => setAccess(a)).catch(() => {});
    loadTypes();
  }, []);
  useEffect(() => { setView(tab); setContactFilter(null); }, [tab]);
  const goContacts = (filter?: any) => { setContactFilter(filter || {}); setView('contacts'); };
  const go = (v: string) => { setContactFilter(null); setView(v); };
  /* One confirmation, one duration, cleared on unmount — useFlash in ui.ts.
     Seven components on this one screen each held their own `msg` state, two of
     them on their own timer (6 seconds in the campaign header, 5 in the events
     panel) and five on no timer at all, so a green sentence could sit on the
     screen for the rest of the session. */
  const { setFlash, flashRegion } = useFlash();
  /* `flash` is the GREEN banner, and the screens below used to push refusals
     into it as well, so a failed load or a refused write was drawn as success.
     `fail` is the same idea in red, with its own region, and neither ever
     holds what the other is for. */
  const [failMsg, setFailMsg] = useState<string | null>(null);
  const flash = (m: string) => { setFailMsg(null); setFlash(m); };
  const fail = (m: string) => { setFlash(null); setFailMsg(m); };
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Community Engagement', (COMMUNITY_TABS.find((t) => t.key === view) || {}).label || 'Dashboard')} />
      <div className="lg-p-5 lg-community-workspace__box">
        {flashRegion}
        {failMsg && <div className="lg-err" role="alert">{failMsg}</div>}
        {view === 'dashboard' && <Dashboard canEdit={canEdit} goContacts={goContacts} go={go} />}
        {view === 'consultations' && <Consultations canEdit={canEdit} />}
        {view === 'reporting' && <Reporting />}
        {view === 'participants' && <Participants canEdit={canEdit} />}
        {view === 'moderation' && <Moderation canEdit={canEdit} />}
        {view === 'contacts' && <Contacts canEdit={canEdit} initialFilter={contactFilter} />}
        {view === 'organisations' && <Organisations canEdit={canEdit} />}
        {view === 'segments' && <Segments canEdit={canEdit} />}
        {view === 'campaigns' && <Campaigns canEdit={canEdit} can={can} />}
        {view === 'mailsettings' && <MailSettings can={can} />}
        {view === 'surveys' && <SurveysScreen can={can} />}
        {view === 'subbrands' && <SubBrandsScreen can={can} />}
        {view === 'reminders' && <Reminders canEdit={canEdit} />}
        {view === 'events' && <EventsCalendar canEdit={canEdit} access={access} types={types} />}
        {/* Search and the calendar open the SAME drawer, so an event found by
            searching behaves exactly like one clicked on the calendar. */}
        {/* The search's empty state names the Events Calendar, a tab of this same
            screen and the only place New event lives, so it is handed this
            workspace's own tab navigation — and only when `canEdit` holds, since
            the sentence is telling somebody to CREATE an event. */}
        {view === 'eventsearch' && <EventSearchScreen types={types} access={access} onOpen={setOpenEventId} onGoCalendar={canEdit ? () => go('events') : null} />}
        {/* The event-type catalogue is the schema every event is created from, so
            the server holds it to admin.config rather than community.edit. `access`
            comes from /api/community/my-access, which now reports that as `config` —
            so the screen offers New/Edit/Delete only to someone the API will accept. */}
        {view === 'eventtypes' && <EventTypesScreen types={types} typesError={typesErr} canEdit={access.config} canDelete={access.config}
          onChanged={loadTypes} onFlash={flash} onFail={fail} />}
        {view === 'settings' && <SendingSettings canEdit={access.edit} />}
        {view === 'volunteers' && <VolunteerApplications canEdit={canEdit} />}
        {view === 'plaques' && <PlaqueNominations canEdit={canEdit} />}
        {view === 'grantrounds' && <GrantRounds can={can} />}
        {view === 'grantapps' && <GrantApplications can={can} />}
        {view === 'grantassess' && <GrantAssessment can={can} />}
        {view === 'grantfunding' && <GrantFunding can={can} />}
        {openEventId && <LoadedEventDrawer id={openEventId} access={access} types={types}
          onClose={() => setOpenEventId(null)} onFlash={flash} onFail={fail} />}
      </div>
    </div>
  );
}

/** Opens the shared event drawer for an id (from the search screen). Loads the
 *  event first so the drawer sees the same shape the calendar gives it. */
function LoadedEventDrawer({ id, access, types, onClose, onFlash, onFail }:
  { id: string; access: CommunityAccess; types: any[]; onClose: () => void; onFlash: (m: string) => void; onFail: (m: string) => void }) {
  const [ev, setEv] = useState<any | null>(null);
  const [segments, setSegments] = useState<any[]>([]);
  const [orgs, setOrgs] = useState<any[]>([]);
  const [nonce, setNonce] = useState(0);
  /* All three reported their failure through onFlash, the green banner. */
  const load = (eid: string) => api.commEvent(eid).then((e) => { setEv(e); setNonce((k) => k + 1); }).catch((e) => onFail(e.message || String(e)));
  useEffect(() => {
    load(id);
    // These only fill pickers inside the drawer; the event itself reports its
    // own failure through onFail above.
    api.commSegments().then(setSegments).catch((e: any) => onFail(`The segments could not be loaded, so no audience can be chosen. ${e?.message || ''}`.trim()));
    api.commOrganisations().then(setOrgs).catch((e: any) => onFail(`The organisations could not be loaded, so no host can be chosen. ${e?.message || ''}`.trim()));
    /* eslint-disable-next-line */
  }, [id]);
  if (!ev) return null;
  return <EventDrawer key={nonce} draft={ev} segments={segments} orgs={orgs} types={types} access={access}
    canEdit={access.edit} onClose={onClose} onSaved={onClose} onFlash={onFlash} reopen={load} />;
}

// ============================================================================
//  Dashboard  (clickable KPI banners, a donut, drill-through segments)
// ============================================================================
const DONUT_COLORS = ['var(--lg-teal-750-3)', 'var(--lg-blue-550-2)', 'var(--lg-success)', 'var(--lg-orange-700-4)', 'var(--lg-red-550)', 'var(--lg-teal-700)', 'var(--lg-magenta-550)', 'var(--lg-olive-750)', 'var(--lg-teal-750-3)', 'var(--lg-teal-750-2)'];
function Dashboard({ canEdit, goContacts, go }: { canEdit: boolean; goContacts: (filter?: any) => void; go: (v: string) => void }) {
  const [d, setD] = useState<any>(null);
  /* Swallowed, this left "Loading…" on the screen for ever: the tile saying how
     many comments are waiting to be moderated simply never arrived, and nothing
     said so. */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.commDashboard().then((r) => { setD(r); setErr(null); }).catch((e: any) => { setD(null); setErr(e?.message || String(e)); }); }, []);
  if (err) return <div className="lg-err" role="alert">The community dashboard could not be loaded, so none of its figures are shown. {err}</div>;
  if (!d) return <div className="lg-text-muted">Loading…</div>;
  const t = d.totals || {};
  const cs = d.consult || {};
  const segs = (d.bySegment || []).slice(0, 7);
  const maxSeg = Math.max(1, ...segs.map((s: any) => s.count));

  const tiles: KpiTile[] = [
    { label: 'Contacts', value: t.contacts ?? 0, onClick: () => goContacts({}) },
    { label: 'Open consultations', value: cs.openConsultations ?? 0, onClick: () => go('consultations') },
    { label: 'Participants', value: cs.participants ?? 0, onClick: () => go('participants') },
    { label: 'To moderate', value: cs.commentsToModerate ?? 0, onClick: () => go('moderation'), severity: cs.commentsToModerate ? 'crit' : 'good' },
    { label: 'Need a refresh', value: t.needsUpdate ?? 0, onClick: () => goContacts({ needsUpdate: true }), severity: t.needsUpdate ? 'warn' : 'good' },
  ];

  // 14-day page-view + response trend from the hub.
  const days: any[] = d.pageviewsByDay || [];
  const trend: TrendSeries[] = [
    { key: 'views', label: 'Page views', color: SERIES.blue, values: days.map((x) => Number(x.views) || 0), fill: true },
    { key: 'responses', label: 'Responses', color: SERIES.aqua, values: days.map((x) => Number(x.responses) || 0) },
  ];

  const liveItems: WorkItem[] = (d.liveConsultations || []).slice(0, 5).map((p: any) => ({
    id: p.id, title: p.title,
    meta: [p.category, p.closesAt ? `closes ${fmtDate(p.closesAt)}` : ''].filter(Boolean).join(' · '),
    tag: p.closed ? 'closed' : `${p.participantCount} in`, tagKind: p.closed ? 'mut' : 'good',
    onClick: () => go('consultations'),
  }));
  const reminderItems: WorkItem[] = (d.upcoming || []).slice(0, 4).map((r: any) => ({
    id: r.id, title: r.title, meta: fmtDate(r.dueDate),
    tag: String(r.kind).replace('_', ' '), tagKind: 'info', onClick: () => go('reminders'),
  }));
  const quickActions = [
    { label: 'Consultations', onClick: () => go('consultations') },
    { label: cs.commentsToModerate ? `Moderate ${cs.commentsToModerate}` : 'Moderation', onClick: () => go('moderation') },
    { label: 'Reporting', onClick: () => go('reporting') },
    { label: 'Search Contacts', onClick: () => goContacts({}) },
    ...(canEdit ? [{ label: 'Send a Mail-out', onClick: () => go('campaigns') }] : []),
    { label: 'Participants', onClick: () => go('participants') },
  ];

  return (
    <div>
      <KpiTiles items={tiles} />
      <DashTwoCol
        main={<>
          <DashCard title="Engagement activity" sub="page views & responses · last 14 days"
            right={<button className="lg-community-workspace__dashboard-link-btn" onClick={() => go('reporting')}>Open full reporting →</button>}>
            {days.length ? <AreaTrend months={days.map((x) => x.label)} series={trend} />
              : <div className="lg-text-muted lg-fs-md lg-text-center lg-community-workspace__dashboard-box">No engagement activity yet.</div>}
          </DashCard>
          <DashCard title="Top segments" sub="click a bar to see those contacts"
            right={<button className="lg-community-workspace__dashboard-link-btn" onClick={() => go('segments')}>View all segments →</button>}>
            {segs.length === 0 && <div className="lg-text-muted lg-fs-md">No segmented contacts yet.</div>}
            {segs.map((s: any, i: number) => (
              /* The card's own subtitle says "click a bar to see those
                 contacts", and the click was the only way to do it: a
                 <div onClick> cannot be reached or operated from a keyboard
                 (WCAG 2.1.1). A real button, styled flush.

                 Its name was then "Show the 2 contacts in Community
                 organisations" while the bar paints the segment name first and
                 the figure last: the same words, in the wrong order, so a name
                 beginning "show the 2" does not contain what the officer reads
                 and saying "community organisations 2" matches nothing
                 (WCAG 2.5.3 Label in Name, Level A). The bar's own words lead
                 now and the action follows them. */
              <button key={s.id || s.name} type="button" onClick={() => goContacts({ segmentCodes: [s.code] })}
                aria-label={`${s.name}, ${s.count}, show these contacts`}
                className="lg-w-full lg-text-left lg-flex lg-items-center lg-gap-3 lg-pointer lg-community-workspace__dashboard-btn">
                <div className="lg-fs-md lg-nowrap lg-community-workspace__dashboard-box-2" title={`${s.name} · ${s.grouping}`}>{s.name}</div>
                <div className="lg-flex-1 lg-community-workspace__dashboard-box-3">
                  <div className={`lg-community-workspace__dashboard-box-4 lg-community-workspace__div-i1 ${(s.count) ? 'lg-community-workspace__div-i1--v1a' : 'lg-community-workspace__div-i1--v1b'}`} style={cssVars({ '--lg-community-workspace-i1-width': cssPx(`${Math.round((s.count / maxSeg) * 100)}%`), '--lg-community-workspace-i1-background': cssPx(DONUT_COLORS[i % DONUT_COLORS.length]) })} />
                </div>
                <b className="lg-text-right lg-text-brand lg-community-workspace__dashboard-strong">{s.count}</b>
              </button>
            ))}
          </DashCard>
        </>}
        rail={<>
          <DashCard title="Live consultations" pad={false}>
            <Worklist items={liveItems} empty="No published consultations." />
          </DashCard>
          <DashCard title="Upcoming reminders" pad={false}>
            <Worklist items={reminderItems} empty="Nothing scheduled." />
          </DashCard>
          <DashCard title="Quick actions">
            <div className="lg-grid lg-gap-2 lg-community-workspace__div-i2">
              {quickActions.map((a, i) => (
                <button key={i} onClick={a.onClick} className="lg-btn--ghost lg-fs-md lg-text-center lg-community-workspace__dashboard-btn-2">{a.label}</button>
              ))}
            </div>
          </DashCard>
        </>}
      />
    </div>
  );
}

// ============================================================================
//  Reporting  (real-time engagement report across all consultations)
// ============================================================================
function Reporting() {
  const [rep, setRep] = useState<any>(null);
  const [from, setFrom] = useState(''); const [to, setTo] = useState('');
  const [drill, setDrill] = useState<string>('');
  /* No catch at all, so a failed report left "Loading…" on the screen for ever
     and became an unhandled rejection. */
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.engHubReport(from || undefined, to || undefined).then((r) => { setRep(r); setErr(null); }).catch((e: any) => { setRep(null); setErr(e?.message || String(e)); });
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [from, to]);
  if (err) return <div className="lg-err" role="alert">The engagement report could not be produced. {err}</div>;
  if (!rep) return <div className="lg-text-muted">Loading…</div>;
  const q = rep.quantitative;
  function exportCsv() {
    const rows: any[][] = [['Community engagement report'], ['Range', from || 'all time', 'to', to || 'today'], [''],
      ['Metric', 'Value'], ['Consultations', q.consultations], ['Open', q.open], ['Page views', q.pageViews],
      ['Responses', q.responses], ['Respondents', q.respondents], ['Registered participants', q.participantsTotal],
      ['Comments approved', q.commentsApproved], ['Comments pending', q.commentsPending], [''],
      ['Consultation', 'Status', 'Page views', 'Participants', 'Responses', 'Pending comments']];
    (rep.consultations || []).forEach((c: any) => rows.push([c.title, c.closed ? 'closed' : c.status, c.pageViews, c.participants, c.responses, c.pendingComments]));
    rows.push(['']);
    const addBreak = (title: string, arr: any[]) => { rows.push([title, 'Count']); arr.forEach((x) => rows.push([x.label, x.count])); rows.push(['']); };
    addBreak('By suburb', rep.demographics.bySuburb); addBreak('By age', rep.demographics.byAge); addBreak('By gender', rep.demographics.byGender);
    downloadCsv('community-engagement-report.csv', rows.map((r) => r.map(String)));
  }
  const Bars = ({ data }: { data: any[] }) => {
    const max = Math.max(1, ...data.map((x) => x.count));
    return <div>{data.map((x: any, i: number) => (
      <div key={x.label + i} className="lg-flex lg-items-center lg-gap-2 lg-community-workspace__reporting-box">
        <div className="lg-fs-sm lg-nowrap lg-community-workspace__reporting-box-2" title={x.label}>{x.label}</div>
        <div className="lg-flex-1 lg-community-workspace__reporting-box-3"><div className={`lg-community-workspace__reporting-box-4 lg-community-workspace__div-i3 ${(x.count) ? 'lg-community-workspace__div-i3--v1a' : 'lg-community-workspace__div-i3--v1b'}`} style={cssVars({ '--lg-community-workspace-i3-width': cssPx(`${Math.round((x.count / max) * 100)}%`), '--lg-community-workspace-i3-background': cssPx(DONUT_COLORS[i % DONUT_COLORS.length]) })} /></div>
        <b className="lg-text-right lg-fs-md lg-community-workspace__reporting-strong">{x.count}</b>
      </div>))}</div>;
  };
  return (
    <div>
      <div className="lg-flex lg-gap-3 lg-items-center lg-mb-4 lg-wrap">
        <span className="lg-fs-md lg-text-muted">Real-time engagement reporting across all consultations.</span>
        <label className="lg-fs-md lg-text-muted lg-ml-auto">From <DateInput type="date" className="lg-input lg-community-workspace__dateinput-i16" wrapClassName="lg-date-input--fill lg-date-input--inline lg-community-workspace__dateinput-wrap-i16" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="lg-fs-md lg-text-muted">To <DateInput type="date" className="lg-input lg-community-workspace__dateinput-i16" wrapClassName="lg-date-input--fill lg-date-input--inline lg-community-workspace__dateinput-wrap-i34" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        {(from || to) && <button className="lg-btn--sm" onClick={() => { setFrom(''); setTo(''); }}>Clear</button>}
        <button className="lg-btn--ghost" onClick={exportCsv}>Export (CSV / Excel)</button>
      </div>
      <KpiRow items={[
        { label: 'Consultations', value: q.consultations ?? 0, tone: PURPLE },
        { label: 'Open now', value: q.open ?? 0, tone: 'var(--lg-info)' },
        { label: 'Page views', value: q.pageViews ?? 0, tone: 'var(--lg-teal-700)' },
        { label: 'Responses', value: q.responses ?? 0, tone: 'var(--lg-success)' },
        { label: 'Participants', value: q.participantsTotal ?? 0, tone: BRAND },
        { label: 'Comments (pending)', value: q.commentsPending ?? 0, tone: (q.commentsPending ? 'var(--lg-red-550)' : 'var(--lg-success)') },
      ]} />
      <div className="lg-community-workspace__card">
        <div className="lg-group-head">Activity over time — page views &amp; responses</div>
        <TrendChart series={rep.byDay || []} yLabel="Per day"
          lines={[{ key: 'views', color: PURPLE, label: 'Page views' }, { key: 'responses', color: 'var(--lg-teal-700)', label: 'Responses' }]} />
      </div>
      <DashBody
        main={<StatPanel title="Consultations" titleSuffix="participation by project">
          <table className="lg-table lg-fs-md">
            <thead><tr><th className="lg-th--last">Consultation</th><th className="lg-th--last lg-text-right">Views</th><th className="lg-th--last lg-text-right">People</th><th className="lg-th--last lg-text-right">Responses</th><th className="lg-th--last"></th></tr></thead>
            <tbody>
              {(rep.consultations || []).length === 0 && <tr><td className="lg-td" colSpan={5}><span className="lg-empty">No consultations yet.</span></td></tr>}
              {(rep.consultations || []).map((c: any) => (
                <tr key={c.id}>
                  <td className="lg-td"><b>{c.title}</b> <span className="lg-inline-block lg-community-workspace__tag lg-community-workspace__span-i4" style={cssVars({ '--lg-community-workspace-i4-background': cssPx(c.closed ? 'var(--lg-amber-50)' : c.status === 'archived' ? 'var(--lg-page)' : 'var(--lg-grey-50-5)'), '--lg-community-workspace-i4-color': cssPx(c.closed ? 'var(--lg-amber-650)' : c.status === 'archived' ? PURPLE : 'var(--lg-green-750)') })}>{c.closed ? 'closed' : c.status}</span>{c.pendingComments ? <span className="lg-text-danger lg-ml-1 lg-inline-block lg-community-workspace__reporting-text">{c.pendingComments} to moderate</span> : null}</td>
                  <td className="lg-td lg-text-right">{c.pageViews}</td>
                  <td className="lg-td lg-text-right">{c.participants}</td>
                  <td className="lg-td lg-text-right">{c.responses}</td>
                  <td className="lg-td lg-text-right"><button className="lg-btn--sm" onClick={() => setDrill(drill === c.id ? '' : c.id)}>{drill === c.id ? 'Hide' : 'Details'}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </StatPanel>}
        side={<>
          <div className="lg-community-workspace__card"><div className="lg-group-head">By suburb</div><Bars data={rep.demographics.bySuburb} /></div>
          <div className="lg-community-workspace__card"><div className="lg-group-head">By age</div><Bars data={rep.demographics.byAge} /></div>
          <div className="lg-community-workspace__card"><div className="lg-group-head">By gender</div><Bars data={rep.demographics.byGender} /></div>
        </>}
      />
      {drill && <div className="lg-mt-1 lg-community-workspace__card">
        <div className="lg-flex lg-justify-between lg-items-center lg-mb-2">
          <div className="lg-group-head">Detailed results — {(rep.consultations.find((c: any) => c.id === drill) || {}).title}</div>
          <button className="lg-btn--sm" onClick={() => setDrill('')}>Close</button>
        </div>
        <ReportTab project={{ id: drill }} />
      </div>}
    </div>
  );
}

// ============================================================================
//  Contacts  (standard search screen: filter panel + DataGrid with actions)
// ============================================================================
/**
 * WHAT REFERS TO THIS PERSON, IN THE WORDS THE QUESTION USES.
 *
 * The register list and the contact detail both carry these four counts, and
 * both delete buttons ask the same question, so the phrasing lives in one place.
 * Two buttons that destroy the same thing and describe it differently is how an
 * officer learns to trust the wording of one of them and not the other.
 *
 * Returns an empty list when nothing is in the way, which is the only case where
 * the delete goes through.
 */
function contactHolds(c: any): string[] {
  const held: string[] = [];
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  if (Number(c?.grantCount) > 0) held.push(plural(Number(c.grantCount), 'grant record', 'grant records'));
  if (Number(c?.attendanceCount) > 0) held.push(plural(Number(c.attendanceCount), 'event attendance', 'event attendances'));
  if (Number(c?.messageCount) > 0) held.push(plural(Number(c.messageCount), 'mail-out message', 'mail-out messages'));
  if (Number(c?.timelineCount) > 0) held.push(plural(Number(c.timelineCount), 'logged message', 'logged messages'));
  return held;
}

function Contacts({ canEdit, initialFilter }: { canEdit: boolean; initialFilter?: any }) {
  const bulkForm = useDialogForm();
  const [segments, setSegments] = useState<any[]>([]);
  const [rows, setRows] = useState<any[]>([]);
  const [filteredRows, setFilteredRows] = useState<any[]>([]);   // rows currently matching the column filters
  const [segSel, setSegSel] = useState<string[]>([]);            // set once from a dashboard drill-through
  const [showBulk, setShowBulk] = useState(false);
  const [edit, setEdit] = useState<any | null>(null);
  const [bulkSeg, setBulkSeg] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [initApplied, setInitApplied] = useState(false);
  // Retired contacts are off the register by default, which is what retiring one
  // is for. This toggle is what makes unticking Active reversible, and unticking
  // Active is what the delete refusal below tells an officer to do instead.
  const [showRetired, setShowRetired] = useState(false);
  const { ask, node: confirmNode } = useConfirm();

  /* =========================================================================
   * THIS REGISTER IS SEARCHED IN THE DATABASE, FROM ITS OWN HEADER ROW.
   *
   * WHAT WAS WRONG. The read returned the first 500 contacts ordered by surname
   * and the grid filtered, sorted and paged THOSE in the browser. A council's
   * community contact directory is every named person at every school, sporting
   * club, chamber of commerce, progress association, church, service club, agency
   * and business it deals with, plus everyone who has asked to be kept informed.
   * It does not stay under five hundred, and it is exactly the register somebody
   * searches BY NAME. So an officer looking up the contact for a club in the far
   * half of the alphabet typed the name into the column filter and was told the
   * council does not know them — a register that hides records while presenting
   * itself as complete.
   *
   * WHAT IT DOES NOW. Every one of these cells is a control the screen owns, wired
   * to the query, with `serverFiltered` on the grid so nothing is filtered in the
   * browser. The search therefore reaches the whole directory rather than the
   * page, and the notice above says how many contacts there are when the answer
   * still will not fit.
   *
   * WHY THE CONTROLS ARE IN THE HEADER ROW AND NOT IN A BAND ABOVE IT. Because
   * that row IS this product's search on every register, staff have learned it
   * once, and a band above a grid that has its own filter row gives the screen two
   * search fields stacked on each other that disagree about what they search. It
   * was tried twice in this very module — on Participants and on Event Search —
   * and rejected twice; db/residentmoduletest.js now fails a screen that does it.
   *
   * WHY THE NAME COLUMN HAS THE ONLY TEXT BOX. One server parameter (`q`) searches
   * the first name, the surname, the email address, the organisation's name and
   * the person's position, together. Giving three columns a box each would be
   * three names for one parameter, each appearing to narrow its own column while
   * in fact widening the search to all five things. So there is one cell and its
   * placeholder says what it looks at, because nowhere else on the screen could.
   * Email and Mobile get no cell at all: they are inside `q`, and for a user
   * without `community.attendees` they are masked, so a filter on them would be
   * searching values the officer cannot even read.
   * ======================================================================= */
  // Any incoming drill-through filter (e.g. clicking a dashboard segment) SEEDS
  // these controls rather than being applied behind them: a filter an officer can
  // see in the header row is one they can change, and one they arrived at from a
  // dashboard tile used to be invisible and permanent.
  const [qInput, setQInput] = useState('');
  const [q, setQ] = useState('');
  const [orgType, setOrgType] = useState<string>(initialFilter?.orgType || '');
  const [inLga, setInLga] = useState<string>(initialFilter?.inLga == null ? '' : (initialFilter.inLga ? 'yes' : 'no'));
  const [needsUpdate, setNeedsUpdate] = useState<boolean>(!!initialFilter?.needsUpdate);
  /* Applies as you type — no Search button, which would only confirm what has
     already happened. 300ms is what the rest of the app debounces at, and it is
     what makes a directory of tens of thousands affordable to search as you go. */
  useEffect(() => { const h = setTimeout(() => setQ(qInput.trim()), 300); return () => clearTimeout(h); }, [qInput]);

  useEffect(() => {
    api.commSegments().then(setSegments)
      .catch((e: any) => setErr(`The segments could not be loaded, so the segment filter and the bulk tag picker will be empty. ${e?.message || ''}`.trim()));
  }, []);
  /* Resolve an incoming segmentCodes filter to segment ids once segments load.
     Only the FIRST is taken now, because the filter is a visible control in the
     header row rather than a hidden condition behind the register: a select
     showing one segment while the query used three would be a screen telling the
     officer something other than what it did. A drill-through from the dashboard
     names one segment anyway — the tile that sends several does not exist. */
  useEffect(() => {
    if (initApplied || !segments.length) return;
    if (initialFilter?.segmentCodes?.length) {
      const first = segments.find((s) => initialFilter.segmentCodes.includes(s.code));
      if (first) setSegSel([first.id]);
    }
    setInitApplied(true);
  }, [segments, initialFilter, initApplied]);

  /* This had no catch at all, so a refused or broken read became an unhandled
     rejection and the contacts register drew empty, which is also exactly what
     a filter matching nobody looks like. */
  /* Every control on the header row goes into this one object, and the count below
     is given the SAME object — so the number in the notice and the rows under it
     can never be answers to different questions. */
  const filter = {
    q: q || undefined,
    segmentIds: segSel,
    orgType: orgType || undefined,
    inLga: inLga === '' ? undefined : inLga === 'yes',
    needsUpdate: needsUpdate || undefined,
    includeInactive: showRetired || undefined,
  };
  const filterKey = JSON.stringify(filter);
  const load = () => {
    setBusy(true);
    api.commContacts(filter)
      .then((r) => { setRows(r); setErr(null); })
      .catch((e: any) => { setRows([]); setErr(e?.message || String(e)); })
      .finally(() => setBusy(false));
  };
  /* THE THIRD STATE MATTERS HERE. `countUnavailable()` rather than null in the
     catch, because null means "not asked yet" and would take the notice off the
     screen entirely — which is the capped-register defect restored in full by any
     failed count, on the register where it does the most damage. The cap belongs
     to the endpoint and applies whether or not the count answered. */
  const [count, setCount] = useState<CountState>(null);
  const loadCount = () => api.commContactsCount(filter).then(setCount).catch(() => setCount(countUnavailable()));
  useEffect(() => { load(); loadCount(); /* eslint-disable-next-line */ }, [filterKey]);

  const segName = (id: string) => (segments.find((s) => s.id === id) || {}).name || '';

  async function applyBulk(mode: 'add' | 'remove') {
    const targets = filteredRows.length ? filteredRows : rows;
    if (!bulkSeg || !targets.length) return;
    if (await ask({
      title: `${mode === 'add' ? 'Add' : 'Remove'} “${segName(bulkSeg)}” ${mode === 'add' ? 'to' : 'from'} all ${targets.length} listed contact(s)?`,
      consequence: mode === 'add'
        ? `All ${targets.length} contact(s) now listed are tagged “${segName(bulkSeg)}” in one go, so anything sent to that segment reaches them. You can untag them again later.`
        : `The “${segName(bulkSeg)}” tag comes off all ${targets.length} contact(s) now listed, so they drop out of anything sent to that segment. The contact records themselves are not changed, and you can tag them again.`,
      confirmLabel: mode === 'add' ? 'Tag the contacts' : 'Untag the contacts',
      danger: mode === 'remove',
    }) === null) return;
    /* Uncaught: a refused bulk tag closed the bulk bar, skipped the reload and
       left the list looking tagged when nothing had been written. */
    try { await api.commBulkTag(targets.map((r) => r.id), [bulkSeg], mode); setErr(null); setBulkSeg(''); setShowBulk(false); load(); }
    catch (e: any) { setErr(`No contact was tagged. ${e?.message || String(e)}`.trim()); }
  }
  async function verify(c: any) {
    /* Uncaught: a refused verification left the "needs updating" flag exactly
       as it was, with nothing said. */
    try { await api.commVerifyContact(c.id); setErr(null); load(); }
    catch (e: any) { setErr(`${c?.fullName || 'That contact'} was not marked as verified. ${e?.message || String(e)}`.trim()); }
  }
  /*
   * DELETE A CONTACT, THE ONE DELETE IN THIS MODULE THAT WAS ALWAYS REACHABLE.
   *
   * It used to be a `confirm('Delete this contact?')` in front of a hard DELETE,
   * and the hard DELETE cascaded: every grant the council had recorded against
   * that person went with them, and so did every seat they had held at a council
   * event. The API now refuses while anything refers to them and returns the
   * counts, and 0249 makes the database refuse as well.
   *
   * The register already knows the counts, so the question names what is in the
   * way before the click rather than after it. The server is still the authority
   * and it counts things the grid cannot see, so its refusal is shown in an
   * alert region rather than swallowed, which is what used to happen: the old
   * call had no catch at all, so a rejected delete looked exactly like a
   * successful one.
   */
  async function del(c: any) {
    const held = contactHolds(c);
    const who = [c.firstName, c.surname].filter(Boolean).join(' ') || 'this contact';
    const answer = await ask({
      title: `Delete ${who}?`,
      consequence: held.length
        ? `${held.join(', ')} refer to ${who}, so this will be refused. Untick Active on the contact instead: they come off the register and out of every audience, and everything that names them keeps naming them.`
        : `Nothing on this screen refers to ${who}, so the record can go. Their segment tags go with them, and this cannot be undone.`,
      confirmLabel: 'Delete contact',
      danger: true,
    });
    if (answer === null) return;
    setErr(null);
    try { await api.commDeleteContact(c.id); load(); }
    catch (e: any) { setErr(e.message || String(e)); }
  }

  const columns: GridCol[] = [
    // Unticking Active is what the delete refusal offers instead, so the register
    // has to show when somebody has done it. The badge rides on the name rather
    // than taking a column of its own: the grid remembers its column order per
    // user, and a column that only exists while "Include retired" is ticked would
    // be missing from that remembered order and never render at all.
    { key: 'name', label: 'Name', value: (r) => [r.title, r.firstName, r.surname].filter(Boolean).join(' '),
      render: (r) => <div>
        <b>{[r.title, r.firstName, r.surname].filter(Boolean).join(' ') || '—'}</b>
        {r.isActive === false && <span className="lg-ml-2 lg-inline-block lg-community-workspace__tag lg-community-workspace__contacts-text">retired</span>}
        {r.position && <div className="lg-fs-sm lg-text-muted">{r.position}</div>}
      </div>,
      // THE ONE TEXT BOX ON THE SCREEN. `q` searches five things at once, and this
      // placeholder is the only place that could say so.
      filterCell: (
        <input aria-label="Search every contact the council holds, by name, organisation, position or email"
          placeholder="Name, organisation, position, email…" className="lg-filter-input lg-community-workspace__cell-ctl" value={qInput}
          onChange={(e) => setQInput(e.target.value)} />
      ) },
    { key: 'organisation', label: 'Organisation', value: (r) => r.organisation || '', render: (r) => r.organisation || <span className="lg-empty">—</span> },
    { key: 'orgType', label: 'Type', value: (r) => (r.orgType || '').replace('_', ' '), render: (r) => r.orgType ? (r.orgType as string).replace('_', ' ') : <span className="lg-empty">—</span>,
      filterCell: (
        <select aria-label="Show only contacts at one kind of organisation" className="lg-filter-input lg-community-workspace__cell-ctl lg-community-workspace__contacts-select" value={orgType} onChange={(e) => setOrgType(e.target.value)}>
          <option value="">Any type</option>
          {ORG_TYPES.map((t) => <option key={t} value={t}>{t.replace('_', ' ')}</option>)}
        </select>
      ) },
    { key: 'segments', label: 'Segments', value: (r) => (r.segments || []).join(', '),
      render: (r) => <>{(r.segments || []).slice(0, 3).map((s: string) => <span key={s} className="lg-inline-block lg-community-workspace__tag">{s}</span>)}{(r.segments || []).length > 3 && <span className="lg-fs-xs lg-text-muted">+{r.segments.length - 3}</span>}</>,
      // The segment filter used to be reachable only by arriving from a dashboard
      // tile, which made it invisible and unchangeable once applied. One segment at
      // a time here; the server takes a list, so widening this to several later is
      // a change to this cell and nothing else.
      filterCell: (
        <select aria-label="Show only contacts tagged with one segment" className="lg-filter-input lg-community-workspace__cell-ctl lg-community-workspace__contacts-select-2"
          value={segSel[0] || ''} onChange={(e) => setSegSel(e.target.value ? [e.target.value] : [])}>
          <option value="">Any segment</option>
          {segments.map((sg) => <option key={sg.id} value={sg.id}>{sg.name}</option>)}
        </select>
      ) },
    // Masked for anyone without `community.attendees` — the API sends
    // `contactDetailsMasked` and a partial value, and this says so rather than
    // showing `j•••@…` as if it were the address. A cell that looks like data
    // but isn't is how somebody ends up pasting it into an email.
    { key: 'email', label: 'Email',
      render: (r) => r.contactDetailsMasked
        ? <span className="lg-empty" title="You do not have permission to see contact details">{r.hasEmail ? r.email : '—'}</span>
        : (r.email || <span className="lg-empty">—</span>) },
    { key: 'mobile', label: 'Mobile',
      render: (r) => r.contactDetailsMasked
        ? <span className="lg-empty" title="You do not have permission to see contact details">{r.hasMobile ? r.mobile : '—'}</span>
        : (r.mobile || <span className="lg-empty">—</span>) },
    { key: 'inLga', label: 'In LGA', defaultHidden: true, value: (r) => (r.inLga ? 'Yes' : 'No'), render: (r) => (r.inLga ? 'Yes' : 'No'),
      filterCell: (
        <select aria-label="Show only contacts inside, or only outside, the local government area" className="lg-filter-input lg-community-workspace__cell-ctl lg-community-workspace__contacts-select-3" value={inLga} onChange={(e) => setInLga(e.target.value)}>
          <option value="">Either</option>
          <option value="yes">In the LGA</option>
          <option value="no">Outside it</option>
        </select>
      ) },
    { key: 'needsUpdate', label: 'Details', value: (r) => (r.needsUpdate ? 'Needs update' : 'Current'),
      render: (r) => r.needsUpdate ? <span className="lg-text-danger lg-inline-block lg-community-workspace__reporting-text">needs update</span> : <span className="lg-fs-sm lg-community-workspace__contacts-text-2">current</span>,
      // One-way on purpose: the server's `needsUpdate` narrows to the stale ones,
      // and there is no parameter for "only the current ones", so offering it would
      // be a control that quietly did nothing.
      filterCell: (
        <select aria-label="Show only contacts whose details are overdue for confirmation" className="lg-filter-input lg-community-workspace__cell-ctl lg-community-workspace__contacts-select"
          value={needsUpdate ? 'stale' : ''} onChange={(e) => setNeedsUpdate(e.target.value === 'stale')}>
          <option value="">Any</option>
          <option value="stale">Needs update</option>
        </select>
      ) },
  ];
  const actions: GridAction[] = [
    { label: 'Open', onClick: (r) => setEdit(r) },
    { label: 'Mark details confirmed today', onClick: verify, hide: () => !canEdit },
    { label: 'Delete', onClick: del, hide: () => !canEdit },
  ];
  const searching = !!(q || orgType || inLga || needsUpdate || segSel.length);

  return (
    <div>
      {/* Bulk tag — an action on whatever the column filters currently show; revealed
          on demand so it isn't permanent clutter. Searching is the column filters. */}
      {showBulk && canEdit && (
        <div className="lg-flex lg-gap-3 lg-items-center lg-wrap lg-mb-3 lg-community-workspace__contacts-box">
          {/* THE ROWS ON SCREEN, said as such. With the grid `serverFiltered` these
              ARE the contacts the search matched — but only up to the endpoint's
              cap, so on a register the notice above says is short, this button
              tags a page and not the match. Saying "shown below" rather than
              "matching" is the difference between a bulk action an officer can
              reason about and one that quietly does four fifths of the job. */}
          <span className="lg-fs-md lg-text-muted">
            Apply a segment tag to the <b>{(filteredRows.length || rows.length)}</b> contact(s) listed below
            {isCapped(count, rows.length) ? ', which is this page of the register rather than everything the search matched' : ''}:
          </span>
          {/* ONE required field, TWO presses. Both buttons want the same segment,
              so they share one form: whichever is pressed names the same missing
              select and puts the cursor in the same place. */}
          <select {...bulkForm.require('bulkSeg', 'The segment to apply', bulkSeg)} aria-label="The segment to apply to the contacts shown below" className="lg-input lg-mb-0 lg-community-workspace__contacts-select-4" value={bulkSeg} onChange={(e) => setBulkSeg(e.target.value)}>
            <option value="">Choose a segment… *</option>
            {segments.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <button {...bulkForm.saveButton(() => applyBulk('add'))} className="lg-btn">Add tag</button>
          <button {...bulkForm.saveButton(() => applyBulk('remove'))} className="lg-btn--ghost">Remove tag</button>
          {bulkForm.whyDisabled}
          {bulkForm.banner}
          <button className="lg-btn--ghost lg-ml-auto" onClick={() => setShowBulk(false)}>Close</button>
        </div>
      )}

      {rows.some((r: any) => r.contactDetailsMasked) && (
        <div className="lg-mb-3 lg-fs-md lg-text-muted lg-community-workspace__contacts-box-2">
          Email and mobile numbers are hidden. You can see who the council knows and which
          organisation they belong to; seeing an individual's contact details needs the
          <b> Community: attendees &amp; contact details</b> permission.
        </div>
      )}
      {/* The server refuses a delete on things this screen cannot see, so its
          sentence is shown rather than lost. Permanently mounted would announce
          nothing on a screen with no error, so it is mounted when there is one
          and a screen reader reads it as it appears. */}
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}

      <CappedRegisterNotice shown={rows.length} count={count} noun="contacts"
        advice={<>Narrow it in the header row below. Those cells run on the server across the whole directory, including the contacts that are not listed here, so a name typed into the first one will find the person wherever they are in it.</>} />

      <DataGrid gridId="community:contacts" columns={columns} rows={rows} error={err} actions={actions} serverFiltered
        onRowClick={(r) => setEdit(r)} createLabel={canEdit ? 'New contact' : undefined} onCreate={canEdit ? () => setEdit({}) : undefined}
        onFilteredChange={setFilteredRows}
        toolbarExtra={<>
          <RegisterCountLine shown={rows.length} count={count} noun="contacts" />
          {/* A scope over the whole query rather than a predicate on a column — the
              same place and shape as Property's "Show retired". */}
          <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center lg-community-workspace__contacts-label">
            <input type="checkbox" checked={showRetired} onChange={(e) => setShowRetired(e.target.checked)} />
            Include retired
          </label>
          {searching && <button className="lg-btn--ghost lg-fs-md lg-community-workspace__contacts-btn"
            onClick={() => { setQInput(''); setQ(''); setOrgType(''); setInLga(''); setNeedsUpdate(false); setSegSel([]); }}>Clear the search</button>}
          {canEdit && <button className="lg-btn--ghost" onClick={() => setShowBulk((v) => !v)}>Bulk tag…</button>}
        </>}
        empty={busy
          ? 'Loading…'
          : searching
            ? emptyState('No contact matches this search.', <>This looked at every contact the council holds, not just the ones on the page, so nothing here matches what you typed. Clear the search to see the register again.</>)
            : emptyState('No contacts yet.', 'A contact is a named person at a community organisation, business or agency the council deals with. Add one with the button above, or add the organisation first and record its people against it. These are who you then invite to an event or a consultation.')} />

      {edit && <ContactDrawer contact={edit} segments={segments} canEdit={canEdit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
      {confirmNode}
    </div>
  );
}

function ContactDrawer({ contact, segments, canEdit, onClose, onSaved }: { contact: any; segments: any[]; canEdit: boolean; onClose: () => void; onSaved: () => void }) {
  const isNew = !contact.id;
  /* A NEW contact starts with both consent boxes EMPTY. They used to start
     ticked, which is the same assumption the column default and the importer
     were making, in the one place a person could actually have been asked: an
     officer entering a contact at the counter met two ticks already in place and
     saved them without deciding anything. Silence is not agreement, and a
     pre-ticked consent box is worse than a default because it looks like a
     record of a conversation. */
  const [f, setF] = useState<any>(contact.id ? null : { preferredChannel: 'email', consentEmail: false, consentSms: false, segmentIds: [] });
  const [orgs, setOrgs] = useState<any[]>([]);
  const [tabv, setTabv] = useState('details');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const { ask, node: confirmNode } = useConfirm();
  useEffect(() => { api.commOrganisations().then(setOrgs).catch((e: any) => setErr(`The organisations could not be loaded, so no organisation can be chosen. ${e?.message || ''}`.trim())); }, []);
  useEffect(() => {
    if (contact.id) api.commContact(contact.id).then((c) => setF({ ...c, segmentIds: (c.segments || []).map((s: any) => s.id) }));
  }, [contact.id]);
  if (!f) return null;
  const set = (k: string) => (e: any) => setF((s: any) => ({ ...s, [k]: e.target.value }));
  const toggleSeg = (id: string) => setF((s: any) => ({ ...s, segmentIds: (s.segmentIds || []).includes(id) ? s.segmentIds.filter((x: string) => x !== id) : [...(s.segmentIds || []), id] }));

  async function save() {
    setBusy(true); setErr(null);
    try { await api.commSaveContact(f); onSaved(); }
    catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  async function verify() { await api.commVerifyContact(f.id); const c = await api.commContact(f.id); setF({ ...c, segmentIds: (c.segments || []).map((s: any) => s.id) }); }
  /*
   * THE SECOND DELETE BUTTON, WHICH HAS TO MEAN THE SAME THING AS THE FIRST.
   *
   * The grid's row action and this footer button both removed a contact, and
   * both used to do it behind a one-line `confirm` with no catch. They now ask
   * the same question in the same words (see contactHolds) and show the same
   * refusal, because two buttons that destroy the same record and describe it
   * differently teach an officer to trust one of them and not the other.
   *
   * The drawer knows the counts exactly, having loaded the contact itself, so
   * the question is specific. The server is still the authority and its sentence
   * lands in the alert region at the top of the drawer.
   */
  async function remove() {
    const held = contactHolds(f);
    const who = [f.firstName, f.surname].filter(Boolean).join(' ') || 'this contact';
    const answer = await ask({
      title: `Delete ${who}?`,
      consequence: held.length
        ? `${held.join(', ')} refer to ${who}, so this will be refused. Untick Active instead: they come off the register and out of every audience, and their grants, event attendance and message history keep naming them.\n\nIf the person has asked to be removed, that is a privacy erasure request, which takes their details out of the record without destroying what the council has to be able to report.`
        : `Nothing refers to ${who}, so the record can go. Their segment tags go with them, and this cannot be undone.`,
      confirmLabel: 'Delete contact',
      danger: true,
    });
    if (answer === null) return;
    setBusy(true); setErr(null);
    try { await api.commDeleteContact(f.id); onSaved(); }
    catch (e: any) { setErr(e.message || String(e)); }
    finally { setBusy(false); }
  }

  const grouped: Record<string, any[]> = {};
  for (const s of segments) (grouped[s.grouping || 'Other'] ||= []).push(s);

  return (
    <Drawer title={isNew ? 'New contact' : [f.title, f.firstName, f.surname].filter(Boolean).join(' ') || 'Contact'} width={620} onClose={onClose}
      footer={canEdit ? <>
        {!isNew && <button className="lg-btn--ghost lg-text-danger lg-community-workspace__contact-drawer-btn lg-community-workspace__button-i5" disabled={busy} onClick={remove}>Delete</button>}
        <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button className="lg-btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save contact'}</button>
      </> : <button className="lg-btn--ghost" onClick={onClose}>Close</button>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-1 lg-mb-4 lg-community-workspace__contact-drawer-box">
        {[['details', 'Details'], ['segments', 'Segments'], ...(isNew ? [] : [['grants', 'Grant history'], ['timeline', 'Timeline']])].map(([k, l]) => (
          <button key={k} onClick={() => setTabv(k)} className={`lg-pointer lg-fs-md lg-community-workspace__contact-drawer-btn-2 ${(tabv === k) ? 'lg-community-workspace__button-i6--v1a' : 'lg-community-workspace__button-i6--v1b'}`}>{l}</button>
        ))}
      </div>

      {tabv === 'details' && <div>
        {!isNew && (f.needsUpdate || (!f.lastVerifiedAt)) && (
          <div className="lg-mb-3 lg-fs-md lg-flex lg-justify-between lg-items-center lg-community-workspace__contact-drawer-box-2">
            <span>Details last confirmed: <b>{f.lastVerifiedAt ? fmtDate(f.lastVerifiedAt) : 'never'}</b></span>
            {canEdit && <button className="lg-btn--sm" onClick={verify}>Mark confirmed today</button>}
          </div>
        )}
        <div className="lg-flex lg-gap-3">
          <div className="lg-community-workspace__contact-drawer-box-3"><label className="lg-block lg-community-workspace__lbl">Title</label><input className="lg-input" value={f.title || ''} onChange={set('title')} /></div>
          <div className="lg-flex-1"><label className="lg-block lg-community-workspace__lbl">First name</label><input className="lg-input" value={f.firstName || ''} onChange={set('firstName')} /></div>
          <div className="lg-flex-1"><label className="lg-block lg-community-workspace__lbl">Surname</label><input className="lg-input" value={f.surname || ''} onChange={set('surname')} /></div>
        </div>
        <label className="lg-block lg-community-workspace__lbl">Organisation</label>
        <select className="lg-input" value={f.organisationId || ''} onChange={set('organisationId')}>
          <option value="">— none —</option>
          {orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
        <label className="lg-block lg-community-workspace__lbl">Position / role</label>
        <input className="lg-input" value={f.position || ''} onChange={set('position')} />
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1"><label className="lg-block lg-community-workspace__lbl">Email</label><input className="lg-input" value={f.email || ''} onChange={set('email')} /></div>
          <div className="lg-flex-1"><label className="lg-block lg-community-workspace__lbl">Mobile</label><input className="lg-input" value={f.mobile || ''} onChange={set('mobile')} /></div>
        </div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1"><label className="lg-block lg-community-workspace__lbl">Phone</label><input className="lg-input" value={f.phone || ''} onChange={set('phone')} /></div>
          <div className="lg-flex-1"><label className="lg-block lg-community-workspace__lbl">Suburb</label><input className="lg-input" value={f.suburb || ''} onChange={set('suburb')} /></div>
          <div className="lg-community-workspace__contact-drawer-box-3"><label className="lg-block lg-community-workspace__lbl">Postcode</label><input className="lg-input" value={f.postcode || ''} onChange={set('postcode')} /></div>
        </div>
        <div className="lg-flex lg-gap-4 lg-mt-3 lg-items-center lg-wrap">
          <label className="lg-fs-md">Preferred channel:
            <select className="lg-input lg-mb-0 lg-inline-block lg-ml-2 lg-community-workspace__contacts-select-4" value={f.preferredChannel || 'email'} onChange={set('preferredChannel')}>
              <option value="email">Email</option><option value="sms">SMS</option><option value="post">Post</option></select>
          </label>
          {/* `=== true` rather than `!== false`, so a value that failed to load
              renders as NOT consented. The old test drew a tick for undefined,
              which is the one direction a consent box must never guess in. */}
          <label className="lg-fs-md lg-flex lg-gap-1 lg-items-center"><input type="checkbox" checked={f.consentEmail === true} onChange={(e) => setF((s: any) => ({ ...s, consentEmail: e.target.checked }))} /> Email consent</label>
          <label className="lg-fs-md lg-flex lg-gap-1 lg-items-center"><input type="checkbox" checked={f.consentSms === true} onChange={(e) => setF((s: any) => ({ ...s, consentSms: e.target.checked }))} /> SMS consent</label>
          <label className="lg-fs-md lg-flex lg-gap-1 lg-items-center"><input type="checkbox" checked={!!f.inLga} onChange={(e) => setF((s: any) => ({ ...s, inLga: e.target.checked }))} /> In LGA</label>
          <label className="lg-fs-md lg-flex lg-gap-1 lg-items-center"><input type="checkbox" checked={!!f.unsubscribed} onChange={(e) => setF((s: any) => ({ ...s, unsubscribed: e.target.checked }))} /> Unsubscribed</label>
        </div>
        <label className="lg-block lg-community-workspace__lbl">Notes</label>
        <textarea className="lg-input lg-community-workspace__contact-drawer-textarea" value={f.notes || ''} onChange={set('notes')} />
        {/* The retirement switch the register has always listed on and the delete
            refusal points at, which until now the drawer never showed, so there
            was no way to do the thing the refusal asks for. New contacts are
            active and do not need to be told so. */}
        {!isNew && <>
          <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center lg-mt-3">
            <input type="checkbox" checked={f.isActive !== false} disabled={!canEdit}
              onChange={(e) => setF((s: any) => ({ ...s, isActive: e.target.checked }))} /> Active
          </label>
          <Lead tone="plain" className="lg-community-workspace__lead-i7">
            Untick to retire a contact the council no longer deals with. They come off the register and out of every
            mail-out and reminder audience, and their grants, event attendance and message history keep naming them.
            Tick <b>Include retired</b> above the list to find them again.
          </Lead>
        </>}
      </div>}

      {tabv === 'segments' && <div>
        <div className="lg-fs-md lg-text-muted lg-mb-3">The lists this contact belongs to. These drive who a mail-out or reminder reaches.</div>
        {Object.entries(grouped).map(([grp, arr]) => (
          <div key={grp} className="lg-mb-3">
            <div className="lg-fs-sm lg-text-muted lg-fw-700 lg-mb-1">{grp}</div>
            {arr.map((s) => (
              <Chip key={s.id} on={canEdit} pressed={(f.segmentIds || []).includes(s.id)} label={s.name} onClick={() => toggleSeg(s.id)} />
            ))}
          </div>
        ))}
      </div>}

      {/* The re-read after a grant change had no catch, so a failure here left
          the grant list showing what it held before the change. */}
      {tabv === 'grants' && <GrantHistory contact={f} canEdit={canEdit} onChange={async () => { try { const c = await api.commContact(f.id); setErr(null); setF({ ...c, segmentIds: (c.segments || []).map((s: any) => s.id) }); } catch (e: any) { setErr(`The grant history could not be re-read, so what is listed is from before the change. ${e?.message || String(e)}`.trim()); } }} />}

      {tabv === 'timeline' && <div>
        {(f.communications || []).length === 0 && <div className="lg-text-muted lg-fs-md">No messages logged yet.</div>}
        {(f.communications || []).map((m: any) => (
          <div key={m.id} className="lg-pl-3 lg-mb-3 lg-community-workspace__div-i8">
            <div className="lg-fs-sm lg-text-muted">{fmtDate(m.occurredAt)} · {m.kind} · {m.direction}</div>
            <div className="lg-fw-600 lg-fs-md">{m.subject}</div>
            {m.body && <div className="lg-fs-md lg-text-muted lg-pre-wrap">{m.body}</div>}
          </div>
        ))}
      </div>}
      {confirmNode}
    </Drawer>
  );
}

function GrantHistory({ contact, canEdit, onChange }: { contact: any; canEdit: boolean; onChange: () => void }) {
  const grantForm = useDialogForm();
  const [adding, setAdding] = useState<any | null>(null);
  const grants = contact.grants || [];
  /* Both writes were uncaught. A refused save closed the little form and lost
     what had been typed while the list stayed as it was, and a refused delete
     left the grant on the record with nothing said either way. */
  const [err, setErr] = useState<string | null>(null);
  const { ask, node: confirmNode } = useConfirm();
  async function save() {
    try { await api.commSaveGrant({ ...adding, contactId: contact.id, organisationId: contact.organisationId }); setErr(null); setAdding(null); onChange(); }
    catch (e: any) { setErr(`That grant was not saved. ${e?.message || String(e)}`.trim()); }
  }
  async function del(id: string) {
    if (await ask({
      title: 'Remove this grant record?',
      consequence: 'The grant comes off this contact’s history for good, along with its program, financial year, amount and status. There is no way to get it back, so it would have to be entered again from scratch.',
      confirmLabel: 'Remove the grant',
      danger: true,
    }) === null) return;
    try { await api.commDeleteGrant(id); setErr(null); onChange(); }
    catch (e: any) { setErr(`That grant record was not removed. ${e?.message || String(e)}`.trim()); }
  }
  return (
    <div>
      {confirmNode}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {grants.length === 0 && !adding && <div className="lg-text-muted lg-fs-md lg-mb-3">No grant history recorded.</div>}
      {grants.map((g: any) => (
        <div key={g.id} className="lg-flex lg-justify-between lg-community-workspace__grant-history-box">
          <div><b>{g.grantName}</b> <span className={`lg-inline-block lg-community-workspace__tag ${(g.status === 'awarded' || g.status === 'acquitted') ? 'lg-community-workspace__span-i9--v1a' : 'lg-community-workspace__span-i9--v1b'}`}>{g.status}</span>
            <div className="lg-fs-sm lg-text-muted">{[g.program, g.financialYear, g.amount == null ? '' : fmtMoney(g.amount)].filter(Boolean).join(' · ')}</div></div>
          {canEdit && <button className="lg-btn--sm" aria-label={`Remove the ${g.grantName} grant`} onClick={() => del(g.id)}><span aria-hidden="true">✕</span></button>}
        </div>
      ))}
      {canEdit && !adding && <button className="lg-btn--ghost lg-mt-3" onClick={() => setAdding({ status: 'applied' })}>+ Add grant</button>}
      {adding && <div className="lg-mt-3 lg-community-workspace__card">
        <label className="lg-block lg-community-workspace__lbl" htmlFor={grantForm.id('grantName')}>Grant name<RequiredMark /></label><input {...grantForm.require('grantName', 'Grant name', adding.grantName)} className="lg-input" value={adding.grantName || ''} onChange={(e) => setAdding({ ...adding, grantName: e.target.value })} />
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1"><label className="lg-block lg-community-workspace__lbl">Program</label><input className="lg-input" value={adding.program || ''} onChange={(e) => setAdding({ ...adding, program: e.target.value })} /></div>
          <div className="lg-community-workspace__grant-history-box-2"><label className="lg-block lg-community-workspace__lbl">Financial year</label><input className="lg-input" placeholder="2025/26" value={adding.financialYear || ''} onChange={(e) => setAdding({ ...adding, financialYear: e.target.value })} /></div>
        </div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-community-workspace__grant-history-box-3"><label className="lg-block lg-community-workspace__lbl">Amount</label><input className="lg-input" type="number" value={adding.amount ?? ''} onChange={(e) => setAdding({ ...adding, amount: e.target.value })} /></div>
          <div className="lg-flex-1"><label className="lg-block lg-community-workspace__lbl">Status</label><select className="lg-input" value={adding.status} onChange={(e) => setAdding({ ...adding, status: e.target.value })}>{['applied', 'awarded', 'declined', 'acquitted'].map((s) => <option key={s} value={s}>{s}</option>)}</select></div>
        </div>
        {grantForm.banner}
        <div className="lg-flex lg-gap-2 lg-mt-2 lg-items-center">
          <button {...grantForm.saveButton(save)} className="lg-btn">Save</button>
          <button className="lg-btn--ghost" onClick={() => setAdding(null)}>Cancel</button>
          {grantForm.whyDisabled}
        </div>
      </div>}
    </div>
  );
}

// ============================================================================
//  Organisations
// ============================================================================
/**
 * The third register in this module, and it was the third different way of
 * finding a row: Contacts filtered by column, Participants had a search box AND
 * a column filter row, and this one had a search box, a Search button and a bare
 * table with no filter row, no ▦ Columns and no pager at all.
 *
 * It is a DataGrid now, like its two siblings, and the search box is gone with
 * it. The endpoint it used matched name, industry and suburb — all three are
 * columns here, and the whole register is returned in one call (no LIMIT), so
 * the filter row searches the same rows the old box did and additionally covers
 * Contacts and In LGA.
 */
function Organisations({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [edit, setEdit] = useState<any | null>(null);
  /* No catch at all, so a refused or broken read became an unhandled rejection
     and the register drew "No organisations" about a council that has them. */
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.commOrganisations().then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e?.message || String(e)); });
  useEffect(() => { load(); /* eslint-disable-next-line */ }, []);
  const columns: GridCol[] = [
    { key: 'name', label: 'Name', render: (o) => <b>{o.name}</b> },
    { key: 'orgType', label: 'Type', value: (o) => String(o.orgType || '').replace('_', ' '),
      render: (o) => <span className="lg-capitalize">{String(o.orgType || '').replace('_', ' ')}</span> },
    { key: 'industry', label: 'Industry', render: (o) => o.industry || <span className="lg-empty">—</span> },
    { key: 'suburb', label: 'Suburb', render: (o) => o.suburb || <span className="lg-empty">—</span> },
    // `inLga` used to be glued onto the Suburb cell as " · in LGA", which meant
    // it could not be filtered or sorted on and reads as part of the suburb name.
    { key: 'inLga', label: 'In LGA', value: (o) => (o.inLga ? 'Yes' : 'No'), render: (o) => (o.inLga ? 'Yes' : 'No') },
    { key: 'contactCount', label: 'Contacts', align: 'right', value: (o) => String(o.contactCount ?? 0) },
    // Active is the module's way of retiring an organisation, and it is what the
    // register is told to use instead of deleting one that has a history. It had
    // no column here, so an officer who unticked it saw the row look exactly the
    // same afterwards and reasonably concluded nothing had happened. Words, not a
    // colour, so it reads the same to anyone.
    { key: 'isActive', label: 'Status', value: (o) => (o.isActive === false ? 'Inactive' : 'Active'),
      render: (o) => (o.isActive === false
        ? <span className="lg-text-muted lg-inline-block lg-community-workspace__organisations-text">Inactive</span>
        : <span className="lg-text-muted">Active</span>) },
  ];
  return (
    <div>
      <DataGrid gridId="community:organisations" columns={columns} rows={rows} error={err}
        onRowClick={(o) => setEdit(o)}
        actions={[{ label: 'Open', onClick: (o) => setEdit(o) }]}
        createLabel={canEdit ? 'New organisation' : undefined} onCreate={canEdit ? () => setEdit({}) : undefined}
        empty={emptyState('No organisations yet.', 'An organisation is a community group, business or agency the council works with. Add one here and its people become contacts you can invite and consult.')} />
      {edit && <OrgDrawer org={edit} canEdit={canEdit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </div>
  );
}
function OrgDrawer({ org, canEdit, onClose, onSaved }: { org: any; canEdit: boolean; onClose: () => void; onSaved: () => void }) {
  const isNew = !org.id;
  const [f, setF] = useState<any>(org.id ? null : { state: 'NSW' });
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const { ask, node: confirmNode } = useConfirm();
  useEffect(() => { if (org.id) api.commOrganisation(org.id).then(setF); }, [org.id]);
  if (!f) return null;
  const set = (k: string) => (e: any) => setF((s: any) => ({ ...s, [k]: e.target.value }));
  async function save() { setBusy(true); setErr(null); try { await api.commSaveOrganisation(f); onSaved(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } }
  /*
   * DELETE, AND THE REFUSAL THAT USUALLY COMES BACK.
   *
   * The API only lets an organisation go when nothing at all refers to it: no
   * contacts, no grant history, no events, no attendee records. Anything else is
   * refused, naming what is in the way and how many, because deleting it would
   * have destroyed the grant register and detached the events that record what
   * the organisation hired and when.
   *
   * The refusal is shown here rather than guessed at before asking. The screen
   * knows the contact count and nothing else, so a button hidden on that alone
   * would still be offered for an organisation held by a grant record, and a
   * button that is offered and then refused with no words on the screen is worse
   * than one that explains. The server is the authority and its sentence is what
   * the officer reads, in an alert region beside the fields.
   */
  async function remove() {
    const held = Number(f.contactCount ?? (f.contacts || []).length ?? 0);
    const answer = await ask({
      title: `Delete “${f.name}”?`,
      consequence: held > 0
        ? `This organisation has ${held} contact(s) on file. Deleting is only possible when nothing refers to it at all, so this will almost certainly be refused. Unticking Active is the way to retire an organisation the council no longer deals with.`
        : 'This removes the organisation record. It is only possible while nothing refers to it, and it cannot be undone.',
      confirmLabel: 'Delete organisation',
      danger: true,
    });
    if (answer === null) return;
    setBusy(true); setErr(null);
    try { await api.commDeleteOrganisation(f.id); onSaved(); }
    catch (e: any) { setErr(e.message || String(e)); }
    finally { setBusy(false); }
  }
  return (
    <Drawer title={isNew ? 'New organisation' : f.name} width={560} onClose={onClose}
      footer={canEdit ? <>
        {!isNew && <button className="lg-btn--ghost lg-community-workspace__contact-drawer-btn lg-community-workspace__button-i10" disabled={busy} onClick={remove}>Delete</button>}
        <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button className="lg-btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
      </> : <button className="lg-btn--ghost" onClick={onClose}>Close</button>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <label className="lg-block lg-community-workspace__lbl">Name</label><input className="lg-input" value={f.name || ''} onChange={set('name')} />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-block lg-community-workspace__lbl">Type</label><select className="lg-input" value={f.orgType || ''} onChange={set('orgType')}><option value="">Not set</option>{ORG_TYPES.map((t) => <option key={t} value={t}>{t.replace('_', ' ')}</option>)}</select></div>
        <div className="lg-flex-2"><label className="lg-block lg-community-workspace__lbl">Industry / nature</label><input className="lg-input" value={f.industry || ''} onChange={set('industry')} /></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-block lg-community-workspace__lbl">Email</label><input className="lg-input" value={f.email || ''} onChange={set('email')} /></div>
        <div className="lg-flex-1"><label className="lg-block lg-community-workspace__lbl">Phone</label><input className="lg-input" value={f.phone || ''} onChange={set('phone')} /></div>
      </div>
      <label className="lg-block lg-community-workspace__lbl">Website</label><input className="lg-input" value={f.website || ''} onChange={set('website')} />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-block lg-community-workspace__lbl">Suburb</label><input className="lg-input" value={f.suburb || ''} onChange={set('suburb')} /></div>
        <div className="lg-community-workspace__org-drawer-box"><label className="lg-block lg-community-workspace__lbl">Postcode</label><input className="lg-input" value={f.postcode || ''} onChange={set('postcode')} /></div>
        <label className="lg-fs-md lg-flex lg-gap-1 lg-items-center lg-mt-7"><input type="checkbox" checked={!!f.inLga} onChange={(e) => setF((s: any) => ({ ...s, inLga: e.target.checked }))} /> In LGA</label>
      </div>
      <label className="lg-block lg-community-workspace__lbl">Notes</label><textarea className="lg-input lg-community-workspace__contact-drawer-textarea" value={f.notes || ''} onChange={set('notes')} />
      {/* The retirement switch the register and the reporting totals already read
          and the delete is told to use, which until now the drawer never showed,
          so every save forced it back to Active whatever it had been set to. */}
      <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center lg-mt-3">
        <input type="checkbox" checked={f.isActive !== false} disabled={!canEdit}
          onChange={(e) => setF((s: any) => ({ ...s, isActive: e.target.checked }))} /> Active
      </label>
      <div className="lg-fs-sm lg-text-muted lg-mt-1">
        Untick to retire an organisation the council no longer deals with. It drops out of the working register and off
        the reporting totals, and its contacts, grants and events keep naming it.
      </div>
      {!isNew && (f.contacts || []).length > 0 && <div className="lg-mt-3"><div className="lg-group-head">Contacts</div>{f.contacts.map((c: any) => <div key={c.id} className="lg-fs-md lg-community-workspace__reporting-box">{[c.title, c.firstName, c.surname].filter(Boolean).join(' ')} — {c.position}</div>)}</div>}
      {confirmNode}
    </Drawer>
  );
}

// ============================================================================
//  Segments
// ============================================================================
function Segments({ canEdit }: { canEdit: boolean }) {
  const segForm = useDialogForm();
  const [rows, setRows] = useState<any[]>([]);
  const [brands, setBrands] = useState<{ scoped: boolean; brands: any[] }>({ scoped: false, brands: [] });
  useEffect(() => { svy44Api.brandOptions().then(setBrands).catch(() => setBrands({ scoped: false, brands: [] })); }, []);
  const [edit, setEdit] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const { ask, node: confirmNode } = useConfirm();
  // No catch at all: a failure became an unhandled rejection and the screen drew
  // no segments, which is what a council that has defined none also sees.
  const load = () => api.commSegments().then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e?.message || String(e)); });
  useEffect(() => { load(); }, []);
  const grouped: Record<string, any[]> = {};
  for (const s of rows) (grouped[(s.brand ? `${s.brand}: ` : '') + (s.grouping || 'Other')] ||= []).push(s);
  async function save() {
    setBusy(true); setErr(null);
    try { await api.commSaveSegment(edit); setEdit(null); load(); }
    catch (e: any) { setErr(e.message || String(e)); }
    finally { setBusy(false); }
  }
  /*
   * DELETE A SEGMENT, WHICH IS ALMOST ALWAYS THE WRONG ANSWER.
   *
   * Deleting a segment used to strip the tag from every contact that carried it,
   * without saying so. The API now refuses any segment that contacts are tagged
   * with or that a saved mail-out or reminder audience names, and returns the
   * counts. The delete that remains is for the code somebody mistyped and never
   * used.
   *
   * The question names the number of contacts the screen can already see, so an
   * officer is not asked to confirm something described only as "this segment".
   * A campaign or reminder audience is not on this screen, so the server may
   * still refuse a segment with nobody in it; that refusal is shown here in an
   * alert region rather than lost.
   */
  async function remove(seg: any) {
    const held = Number(seg.contactCount || 0);
    const answer = await ask({
      title: `Delete the “${seg.name}” segment?`,
      consequence: held > 0
        ? `${held} contact(s) are tagged with it, so this will be refused. Untick Active instead: the segment stops being offered on new mail-outs and reminders, and everyone keeps their tag.`
        : 'Nobody is tagged with it on this screen. It can still be refused if a saved mail-out or reminder sends to it. This cannot be undone.',
      confirmLabel: 'Delete segment',
      danger: true,
    });
    if (answer === null) return;
    setBusy(true); setErr(null);
    try { await api.commDeleteSegment(seg.id); setEdit(null); load(); }
    catch (e: any) { setErr(e.message || String(e)); }
    finally { setBusy(false); }
  }
  return (
    <div>
      <div className="lg-flex lg-justify-between lg-mb-3">
        <div className="lg-fs-md lg-text-muted">The lists / tags used to segment contacts — these came across from the spreadsheet's Y/N columns.</div>
        {canEdit && <button className="lg-btn--ghost" onClick={() => setEdit({ sortOrder: 500, isActive: true })}>+ New segment</button>}
      </div>
      {Object.entries(grouped).map(([grp, arr]) => (
        <div key={grp} className="lg-community-workspace__card">
          <div className="lg-group-head">{grp}</div>
          <div className="lg-flex lg-wrap lg-gap-2">
            {/* Editing a segment was `onClick` on a div: mouse-only. A real
                button where it is editable, a plain tile where it is not.

                All thirty-six of these tiles were then named "Edit the segment
                Charities" while reading "Charities" and, under it, "1 contact".
                The count the officer is looking at was not in the name at
                all, so saying the tile out loud matched nothing (WCAG 2.5.3
                Label in Name, Level A). The tile's two lines lead now, in the
                order they are painted, with "Inactive" where the tile shows it,
                and the action comes last. */}
            {arr.map((s) => {
              const Tile: any = canEdit ? 'button' : 'div';
              const tileText = [s.name, `${s.contactCount} contact${s.contactCount === 1 ? '' : 's'}`,
                s.isActive === false ? 'Inactive' : '', 'edit this segment'].filter(Boolean).join(', ');
              return (
              <Tile key={s.id} {...(canEdit ? { type: 'button', onClick: () => setEdit(s), 'aria-label': tileText } : {})}
                className={`lg-community-workspace__segment-tile lg-community-workspace__segment-tile-i${canEdit ? ' lg-community-workspace__segment-tile--edit' : ''}`}>
                <div className="lg-fw-600 lg-fs-md">{s.name}</div>
                <div className="lg-fs-sm lg-text-muted">
                  {s.contactCount} contact{s.contactCount === 1 ? '' : 's'}
                  {/* Unticking Active is what the delete is told to do instead, so
                      the tile has to show when somebody has done it. */}
                  {s.isActive === false && <span className="lg-ml-2 lg-text-muted lg-inline-block lg-community-workspace__organisations-text">Inactive</span>}
                </div>
              </Tile>
              );
            })}
          </div>
        </div>
      ))}
      {err && !edit && <div className="lg-err" role="alert">{err}</div>}
      {edit && <Drawer title={edit.id ? 'Edit segment' : 'New segment'} width={480} onClose={() => { setEdit(null); setErr(null); }}
        footer={<>
          {edit.id && canEdit && <button className="lg-btn--ghost lg-community-workspace__contact-drawer-btn lg-community-workspace__button-i10" disabled={busy} onClick={() => remove(edit)}>Delete</button>}
          <button className="lg-btn--ghost" onClick={() => { setEdit(null); setErr(null); }}>Cancel</button>
          {segForm.whyDisabled}
          <button {...segForm.saveButton(save, { busy })} className="lg-btn">{busy ? 'Working…' : 'Save'}</button>
        </>}>
        {segForm.banner}
        {err && <div className="lg-err" role="alert">{err}</div>}
        <label className="lg-block lg-community-workspace__lbl" htmlFor={segForm.id('name')}>Name<RequiredMark /></label><input {...segForm.require('name', 'Name', edit.name)} className="lg-input" value={edit.name || ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
        <label className="lg-block lg-community-workspace__lbl">Grouping</label><input className="lg-input" value={edit.grouping || ''} onChange={(e) => setEdit({ ...edit, grouping: e.target.value })} placeholder="e.g. Schools & libraries" />
        {(brands.brands.length > 0 || edit.subBrandId) && <>
          <label className="lg-block lg-community-workspace__lbl" htmlFor="seg-brand">Brand</label>
          <select id="seg-brand" className="lg-input" value={edit.subBrandId || ''} onChange={(e) => setEdit({ ...edit, subBrandId: e.target.value || null })}>
            {!brands.scoped && <option value="">The council (a corporate list)</option>}
            {brands.brands.map((b: any) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
          <div className="lg-fs-sm lg-text-muted lg-mt-1">A list that belongs to a sub-brand is seen only by that brand's administrators and by officers who manage every brand.</div>
        </>}
        <label className="lg-block lg-community-workspace__lbl">Description</label><textarea className="lg-input lg-community-workspace__segments-textarea" value={edit.description || ''} onChange={(e) => setEdit({ ...edit, description: e.target.value })} />
        <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center lg-mt-2"><input type="checkbox" checked={edit.isActive !== false} onChange={(e) => setEdit({ ...edit, isActive: e.target.checked })} /> Active</label>
        <div className="lg-fs-sm lg-text-muted lg-mt-1">
          Untick to retire a segment. It stops being offered when choosing an audience, and every contact keeps its tag.
        </div>
      </Drawer>}
      {confirmNode}
    </div>
  );
}

// ============================================================================
//  Campaigns (mail-outs & SMS)
// ============================================================================
function Campaigns({ canEdit, can }: { canEdit: boolean; can: (p: string) => boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [edit, setEdit] = useState<any | null>(null);
  /*
   * ARCHIVED MAIL-OUTS ARE OFF THE LIST, NOT GONE.
   *
   * A mail-out that has been sent can no longer be deleted: its per-recipient log
   * is the only record of who the council wrote to and at what address. What an
   * officer can do is archive it, which is what this tick box reveals again. The
   * archived ones are always fetched and only hidden, so nothing has to be
   * un-archived to be read, and the count is shown so the tick box says what is
   * behind it rather than leaving somebody to guess.
   */
  const [showArchived, setShowArchived] = useState(false);
  const archivedCount = rows.filter((c) => c.isActive === false).length;
  const shown = showArchived ? rows : rows.filter((c) => c.isActive !== false);
  // The council's sending mode, read once and handed to the drawer, so the list
  // and the drawer open on top of it can never say different things about what
  // pressing Send will do.
  const sendMode = useSendingSettings();
  /* No catch at all, so a failed read became an unhandled rejection and the
     table said "No campaigns yet." about a council with mail-outs on file. */
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.commCampaigns().then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e?.message || String(e)); });
  useEffect(() => { load(); }, []);
  return (
    <div>
      <SendModeNotice mode={sendMode} what="mail-out" emailSends />
      {err && <div className="lg-err" role="alert">The mail-outs could not be loaded, so the list below is not this council's. {err}</div>}
      <div className="lg-flex lg-justify-between lg-mb-3 lg-gap-3 lg-items-start">
        <div className="lg-fs-md lg-text-muted">Send a mail-out or SMS to a chosen segment. Every recipient is logged, including the ones skipped for consent or a missing address.</div>
        {canEdit && <button className="lg-btn" onClick={() => setEdit({ channel: 'email', audience: {} })}>+ New mail-out</button>}
      </div>
      {archivedCount > 0 && (
        <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center lg-mb-3">
          <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
          Show archived mail-outs ({archivedCount})
        </label>
      )}
      <div className="lg-community-workspace__campaigns-box">
        <table className="lg-table">
          <thead><tr><th className="lg-th--last">Name</th><th className="lg-th--last">Channel</th><th className="lg-th--last">Brand</th><th className="lg-th--last">Status</th><th className="lg-th--last">Recipients</th><th className="lg-th--last">Sent</th></tr></thead>
          <tbody>
            {shown.length === 0 && !err && <tr><td className="lg-td" colSpan={6}><span className="lg-empty">{rows.length === 0 ? 'No campaigns yet.' : 'No current campaigns. Tick "Show archived mail-outs" to see the ones taken off the list.'}</span></td></tr>}
            {shown.map((c) => (
              /* Opening a mail-out was `onClick` on the row alone, which no
                 keyboard can reach (WCAG 2.1.1). The name is now a real button
                 with the same action, rather than role="button" on the <tr>,
                 which would stop the row being a row and leave its cells without
                 the parent their own roles require. */
              <tr key={c.id} className="lg-pointer" onClick={() => setEdit(c)}>
                <td className="lg-td">
                  <button type="button" onClick={(ev) => { ev.stopPropagation(); setEdit(c); }} aria-label={`Open the mail-out ${c.name}`}
                    className="lg-p-0 lg-pointer lg-text-left lg-community-workspace__campaigns-btn"><b>{c.name}</b></button>
                  <div className="lg-fs-sm lg-text-muted">{c.subject}</div>
                </td>
                <td className="lg-td">{c.channel === 'sms' ? 'SMS' : c.channel === 'post' ? 'Post' : 'Email'}{c.kind === 'newsletter' ? ' newsletter' : ''}</td>
                <td className="lg-td">{c.brand || 'Council'}</td>
                <td className="lg-td">
                  <CampaignStatus status={c.status} />
                  {c.isActive === false && <span className="lg-text-muted lg-inline-block lg-community-workspace__organisations-text">archived</span>}
                </td>
                <td className="lg-td">{c.recipientCount || 0}</td>
                <td className="lg-td">{c.sentCount || 0}{c.sentAt ? ` · ${fmtDate(c.sentAt)}` : ''}{(c.deliveredCount || c.withheldCount) ? <div className="lg-fs-sm lg-text-muted">{c.deliveredCount || 0} delivered, {c.withheldCount || 0} withheld</div> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {edit && <CampaignDrawer campaign={edit} canEdit={canEdit} can={can} sendMode={sendMode} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </div>
  );
}
function CampaignDrawer({ campaign, canEdit, can, sendMode, onClose, onSaved }:
  { campaign: any; canEdit: boolean; can: (p: string) => boolean; sendMode: SendMode; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<any>(campaign.id ? null : { ...campaign, audience: campaign.audience || {} });
  const [segments, setSegments] = useState<any[]>([]);
  const [brands, setBrands] = useState<{ scoped: boolean; brands: any[] }>({ scoped: false, brands: [] });
  const [preview, setPreview] = useState<any>(null);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const { ask, node: confirmNode } = useConfirm();
  /* The segment list IS the audience picker on this drawer, so swallowing its
     failure left a mail-out that could be written and sent with no way to
     choose who it went to, and nothing saying why the chips were missing. */
  useEffect(() => {
    api.commSegments().then(setSegments)
      .catch((e: any) => setErr(`The segments could not be loaded, so no audience can be chosen for this mail-out. ${e?.message || ''}`.trim()));
    /* Build 44: the sub-brands this officer may send as. An empty list is not a
       problem: the mail-out then goes in the council's own letterhead. */
    svy44Api.brandOptions().then(setBrands).catch(() => setBrands({ scoped: false, brands: [] }));
  }, []);
  /* This had no catch at all: a failed load of the mail-out became an unhandled
     rejection and `f` stayed null, so the drawer rendered nothing whatever. */
  useEffect(() => {
    if (!campaign.id) return;
    api.commCampaign(campaign.id).then(setF).catch((e: any) => setErr(`This mail-out could not be loaded. ${e?.message || ''}`.trim()));
  }, [campaign.id]);
  const audience = f?.audience || {};
  const segCodes: string[] = audience.segmentCodes || [];
  useEffect(() => { if (f) doPreview(); /* eslint-disable-next-line */ }, [f?.channel, JSON.stringify(audience)]);
  // An error raised before `f` arrives has to be shown somewhere, or the drawer
  // is a blank panel with nothing in it at all.
  if (!f) return err ? <Drawer title="Mail-out" width={640} onClose={onClose}><div className="lg-err" role="alert">{err}</div></Drawer> : null;
  const sent = f.status === 'sent';
  const setAud = (patch: any) => setF((s: any) => ({ ...s, audience: { ...(s.audience || {}), ...patch } }));
  const toggleSegCode = (code: string) => setAud({ segmentCodes: segCodes.includes(code) ? segCodes.filter((x) => x !== code) : [...segCodes, code] });
  async function doPreview() { try { setPreview(await api.commPreviewAudience(f.audience || {}, f.channel || 'email')); } catch { setPreview(null); } }
  async function save() { setBusy(true); setErr(null); try { const r = await api.commSaveCampaign(f); if (!f.id) setF({ ...f, id: r.id }); setFlash('Saved.'); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } }
  /*
   * SEND, AND WHAT SEND ACTUALLY DOES.
   *
   * The question used to be asked by `window.confirm` and the answer used to be
   * reported as "Sent to 412" whatever happened, which is the defect this panel
   * exists for: a mail-out is written to each contact's communications timeline
   * and no provider is ever called (CommunityService.sendCampaign), so an
   * officer read a success message for a send that reached nobody. Both the
   * question and the result now say so in the council's own current mode, and
   * the question is the product's own dialog so it is announced, focus-managed
   * and escapable like every other consequential question in LGERP.
   */
  async function send() {
    const n = preview?.eligibleCount || 0;
    const answer = await ask({
      title: `Send this ${f.channel === 'sms' ? 'SMS' : f.channel === 'post' ? 'mail-out' : 'email'} to ${n} recipient(s)?`,
      consequence: `${n} recipient(s) match the audience, and the ${preview?.skippedCount || 0} skipped are recorded with a reason.\n\n${deliveryTruth(sendMode, f.channel)}`,
      confirmLabel: `Send to ${n}`,
    });
    if (answer === null) return;
    setBusy(true); setErr(null);
    try { let id = f.id; if (!id) { const r = await api.commSaveCampaign(f); id = r.id; } else { await api.commSaveCampaign(f); }
      const res = await api.commSendCampaign(id);
      setFlash(res.live ? `${res.queued} email(s) queued to send, ${res.skippedCount} skipped. ${deliveryTruth(sendMode, f.channel)}` : `Recorded against ${res.sentCount} contact(s), ${res.skippedCount} skipped. ${deliveryTruth(sendMode, f.channel)}`); onSaved(); }
    catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  /*
   * ARCHIVE, OR DELETE A DRAFT. THE BUTTON SAYS WHICH, BEFORE IT IS PRESSED.
   *
   * `community_campaign_recipient` is the only place the address a message went
   * to is written down, so the API will not delete a mail-out that has gone
   * anywhere: it archives it, keeping every recipient row. A draft that never
   * went out has no such record and is deleted outright.
   *
   * The drawer works out which of the two this is from the same three facts the
   * server uses, so the button, the question and the consequence all name the
   * act that is actually about to happen. If the two ever disagree the server
   * wins and its answer is what the banner reports afterwards.
   */
  const wentOut = f.status === 'sent' || !!f.sentAt || (f.recipients || []).length > 0;
  const archived = f.isActive === false;
  async function removeOrArchive() {
    const logged = f.recipients ? f.recipients.length : (f.recipientCount || 0);
    const answer = await ask(wentOut ? {
      title: `Archive “${f.name}”?`,
      consequence: `It comes off the mail-out list and can be brought back at any time.\n\nThe record of who it was sent to stays exactly as it is: ${logged} recipient(s), the address each message went to and whether it arrived. A sent mail-out is never deleted, because that log is the only place the council can answer "did you write to me, and where did you send it".`,
      confirmLabel: 'Archive mail-out',
    } : {
      title: `Delete the draft “${f.name || 'Untitled'}”?`,
      consequence: 'This draft has never been sent, so there is no record of anyone being contacted to keep. It cannot be undone.',
      confirmLabel: 'Delete draft',
      danger: true,
    });
    if (answer === null) return;
    setBusy(true); setErr(null);
    try {
      const res: any = await api.commDeleteCampaign(f.id);
      if (res?.archived) { setFlash(`Archived. ${res.recipients} recipient record(s) kept.`); onSaved(); }
      else onSaved();
    } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  async function restore() {
    setBusy(true); setErr(null);
    // Restoring is a save of the campaign, so it goes through the campaign's own
    // save route with nothing but its id and the flag.
    try { await api.commSaveCampaign({ id: f.id, restore: true }); onSaved(); }
    catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }

  const grouped: Record<string, any[]> = {};
  const brandOf = f.subBrandId || (brands.scoped ? brands.brands[0]?.id : null) || null;
  for (const s of segments) if ((s.subBrandId || null) === brandOf) (grouped[s.grouping || 'Other'] ||= []).push(s);

  const removeBtn = canEdit && f.id && !archived
    ? <button className="lg-btn--ghost lg-community-workspace__contact-drawer-btn lg-community-workspace__button-i10" disabled={busy} onClick={removeOrArchive}>{wentOut ? 'Archive' : 'Delete draft'}</button>
    : null;
  const restoreBtn = canEdit && f.id && archived
    ? <button className="lg-btn--ghost lg-community-workspace__contact-drawer-btn" disabled={busy} onClick={restore}>Restore to the list</button>
    : null;

  return (
    <Drawer title={sent ? f.name : (f.id ? 'Edit mail-out' : 'New mail-out')} width={640} onClose={onClose}
      footer={sent ? <>{removeBtn}{restoreBtn}<button className="lg-btn--ghost" onClick={onClose}>Close</button></> : canEdit ? <>
        {removeBtn}{restoreBtn}
        <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button className="lg-btn--ghost" disabled={busy} onClick={save}>Save draft</button>
        {/* LEFT DEAD DELIBERATELY: its own label is the reason. With nobody
            eligible it reads "Send to 0", and what it is waiting for is an
            AUDIENCE — the segments picked below, counted by a preview this dialog
            has already read back. There is no field to name, and sending before
            the preview has answered would be sending to a number nobody has
            seen. */}
        <button className="lg-btn" title="Pick segments below until the preview finds somebody eligible to receive this." disabled={busy || !(preview?.eligibleCount)} onClick={send}>{busy ? 'Working…' : `Send to ${preview?.eligibleCount || 0}`}</button>
      </> : <button className="lg-btn--ghost" onClick={onClose}>Close</button>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {flashRegion}
      {archived && <div className="lg-banner" role="status">Archived: this mail-out is off the working list. Its {(f.recipients || []).length} recipient record(s) are unchanged and Restore puts it back.</div>}
      {/* The notice belongs here as well as on the list behind: this drawer is
          where the Send button is, and it can be opened full screen with the
          list nowhere in sight. */}
      {!sent && <SendModeNotice mode={sendMode} what="mail-out" emailSends />}
      {sent && <div className="lg-banner" role="status">Run {fmtDate(f.sentAt)}: {f.sentCount} recorded, {(f.recipientCount || 0) - (f.sentCount || 0)} skipped.</div>}
      <label className="lg-block lg-community-workspace__lbl">Campaign name</label><input className="lg-input" disabled={sent} value={f.name || ''} onChange={(e) => setF({ ...f, name: e.target.value })} />
      <label className="lg-block lg-community-workspace__lbl">Kind</label>
      <div className="lg-flex lg-gap-2 lg-mb-1">
        {[['mailout', 'Mail-out'], ['newsletter', 'Newsletter']].map(([k, l]) => <Chip key={k} on={!sent} pressed={(f.kind || 'mailout') === k} label={l} onClick={() => setF({ ...f, kind: k })} />)}
      </div>
      {(brands.brands.length > 0 || f.subBrandId) && <>
        <label className="lg-block lg-community-workspace__lbl" htmlFor="camp-brand">Brand</label>
        <select id="camp-brand" className="lg-input" disabled={sent} value={f.subBrandId || ''} onChange={(e) => setF({ ...f, subBrandId: e.target.value || null, audience: { ...(f.audience || {}), segmentCodes: [] } })}>
          {!brands.scoped && <option value="">The council (corporate letterhead)</option>}
          {brands.brands.map((b: any) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
        <div className="lg-fs-sm lg-text-muted lg-mt-1">An email goes out with the brand's logo, colours, header, footer and sender. Only lists of the same brand are offered.</div>
      </>}
      <label className="lg-block lg-community-workspace__lbl">Channel</label>
      <div className="lg-flex lg-gap-2 lg-mb-1">
        {['email', 'sms', 'post'].map((ch) => (
          <Chip key={ch} on={!sent} pressed={f.channel === ch} label={ch === 'email' ? 'Email' : ch === 'sms' ? 'SMS' : 'Post'} onClick={() => setF({ ...f, channel: ch })} />
        ))}
      </div>
      {f.channel !== 'sms' && <><label className="lg-block lg-community-workspace__lbl">Subject</label><input className="lg-input" disabled={sent} value={f.subject || ''} onChange={(e) => setF({ ...f, subject: e.target.value })} /></>}
      <label className="lg-block lg-community-workspace__lbl">{f.channel === 'sms' ? 'Message' : 'Body'}</label>
      <textarea className="lg-input lg-community-workspace__campaign-drawer-textarea" disabled={sent} value={f.body || ''} onChange={(e) => setF({ ...f, body: e.target.value })} />

      {!sent && <div className="lg-mt-3 lg-community-workspace__card lg-community-workspace__campaign-drawer-box">
        <div className="lg-group-head">Audience</div>
        <div className="lg-fs-sm lg-text-muted lg-mb-1">Pick the segments to send to (matches any). Consent and unsubscribe are always respected.</div>
        {Object.entries(grouped).map(([grp, arr]) => (
          <div key={grp} className="lg-mb-2">
            <div className="lg-fs-xs lg-text-muted">{grp}</div>
            {arr.map((s) => <button key={s.id} type="button" aria-pressed={segCodes.includes(s.code)} className={`lg-community-workspace__button-i36 ${((segCodes.includes(s.code))) ? 'lg-community-workspace__button-i36--v1a' : 'lg-community-workspace__button-i36--v1b'}`} style={cssVars({ '--lg-community-workspace-i36-border': cssPx(`1px solid ${(segCodes.includes(s.code)) ? PURPLE : 'var(--lg-line)'}`) })} onClick={() => toggleSegCode(s.code)}>{s.name}</button>)}
          </div>
        ))}
        <div className="lg-flex lg-gap-4 lg-mt-2 lg-items-center">
          <label className="lg-fs-md lg-flex lg-gap-1 lg-items-center"><input type="checkbox" checked={audience.inLga === true} onChange={(e) => setAud({ inLga: e.target.checked ? true : undefined })} /> In LGA only</label>
        </div>
      </div>}

      {preview && !sent && (
        <div className="lg-mt-3 lg-community-workspace__card">
          <div className="lg-flex lg-gap-5">
            <div><div className="lg-fw-800 lg-text-brand lg-community-workspace__campaign-drawer-box-2">{preview.eligibleCount}</div><div className="lg-fs-sm lg-text-muted">will receive it</div></div>
            <div><div className="lg-fw-800 lg-text-danger lg-community-workspace__campaign-drawer-box-2">{preview.skippedCount}</div><div className="lg-fs-sm lg-text-muted">skipped</div></div>
          </div>
          {preview.skippedCount > 0 && <div className="lg-fs-sm lg-text-muted lg-mt-2">Skipped reasons: {[...new Set((preview.skipped || []).map((s: any) => s.reason))].join(', ')}</div>}
        </div>
      )}
      {/* Build 45: approval, the newsletter blocks, preview, test, schedule and results. Email only, once saved. */}
      {f.id && f.channel === 'email' && <CampaignWorkflow campaign={f} can={can} onChanged={() => api.commCampaign(f.id).then(setF).catch(() => null)} />}
      {sent && (f.recipients || []).length > 0 && <div className="lg-mt-3">
        <div className="lg-group-head">Recipients ({f.recipients.length})</div>
        {f.recipients.slice(0, 200).map((r: any) => (
          <div key={r.id} className="lg-flex lg-justify-between lg-fs-md lg-community-workspace__campaign-drawer-box-3">
            <span>{[r.firstName, r.surname].filter(Boolean).join(' ')} <span className="lg-text-muted">{r.toAddress}</span></span>
            <span className={`${(r.status === 'sent') ? 'lg-community-workspace__span-i14--v1a' : 'lg-community-workspace__span-i14--v1b'}`}>{r.status}{r.error ? ` (${r.error})` : ''}</span>
          </div>
        ))}
      </div>}
      {confirmNode}
    </Drawer>
  );
}

// ============================================================================
//  Reminders
// ============================================================================
function Reminders({ canEdit }: { canEdit: boolean }) {
  const remForm = useDialogForm();
  const [rows, setRows] = useState<any[]>([]);
  const [edit, setEdit] = useState<any | null>(null);
  const [segments, setSegments] = useState<any[]>([]);
  const { setFlash, flashRegion } = useFlash();
  // "Run now" is a send button, so this screen carries the same notice as the
  // mail-outs screen. CommunityService.runReminder writes to each contact's
  // timeline and calls no provider, so the result says "recorded", not "sent".
  const sendMode = useSendingSettings();
  /* None of these four reported anything. The list load and both writes had no
     catch at all, so a refused "Run now" or Save became an unhandled rejection
     and the screen simply carried on as though it had worked. */
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.commReminders().then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e?.message || String(e)); });
  useEffect(() => {
    load();
    api.commSegments().then(setSegments)
      .catch((e: any) => setErr(`The segments could not be loaded, so no audience can be chosen on a reminder. ${e?.message || ''}`.trim()));
  }, []);
  async function run(id: string) {
    try { const r = await api.commRunReminder(id); setErr(null); setFlash(`Reminder run, ${r.sentCount} message(s) recorded. ${deliveryTruth(sendMode)}`); load(); }
    catch (e: any) { setErr(`That reminder was not run, so nothing was sent or recorded. ${e?.message || ''}`.trim()); }
  }
  async function save() {
    try { await api.commSaveReminder(edit); setErr(null); setEdit(null); load(); }
    catch (e: any) { setErr(`That reminder was not saved. ${e?.message || ''}`.trim()); }
  }
  const KINDS = [['event', 'Event'], ['deadline', 'Deadline'], ['activity', 'Activity'], ['update_details', 'Update details prompt']];
  const audience = edit?.audience || {};
  const segCodes: string[] = audience.segmentCodes || [];
  return (
    <div>
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <SendModeNotice mode={sendMode} what="reminder" />
      <div className="lg-flex lg-justify-between lg-mb-3">
        <div className="lg-fs-md lg-text-muted">Reminders for events & deadlines, plus the periodic "please confirm your details" prompt that keeps the database fresh.</div>
        {canEdit && <button className="lg-btn--ghost" onClick={() => setEdit({ kind: 'event', channel: 'email', leadDays: 7, audience: {}, isActive: true })}>+ New reminder</button>}
      </div>
      <div className="lg-community-workspace__campaigns-box">
        <table className="lg-table">
          <thead><tr><th className="lg-th--last">Title</th><th className="lg-th--last">Type</th><th className="lg-th--last">Due</th><th className="lg-th--last">Channel</th><th className="lg-th--last"></th></tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td className="lg-td" colSpan={5}><span className="lg-empty">No reminders.</span></td></tr>}
            {rows.map((r) => (
              <tr key={r.id}>
                {/* Opening a reminder was `onClick` on the <td>: mouse-only, and a
                    cell cannot carry a button role without losing its own. The
                    title is a real button instead; the cell keeps the click. */}
                <td className="lg-td lg-pointer" onClick={() => canEdit && setEdit(r)}>
                  {canEdit
                    ? <button type="button" onClick={(e) => { e.stopPropagation(); setEdit(r); }} aria-label={`Edit the reminder ${r.title}`}
                        className="lg-p-0 lg-pointer lg-text-left lg-community-workspace__campaigns-btn"><b>{r.title}</b></button>
                    : <b>{r.title}</b>}
                  {r.due && <span className="lg-ml-2 lg-inline-block lg-community-workspace__tag lg-community-workspace__reminders-text">due now</span>}
                </td>
                <td className="lg-td"><span className="lg-capitalize">{String(r.kind).replace('_', ' ')}</span></td>
                <td className="lg-td">{fmtDate(r.dueDate)}</td>
                <td className="lg-td">{r.channel}</td>
                <td className="lg-td">{canEdit && <button className="lg-btn--sm" onClick={() => run(r.id)}>Run now</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {edit && <Drawer title={edit.id ? 'Edit reminder' : 'New reminder'} width={560} onClose={() => setEdit(null)}
        footer={<><button className="lg-btn--ghost" onClick={() => setEdit(null)}>Cancel</button>{remForm.whyDisabled}<button {...remForm.saveButton(save)} className="lg-btn">Save</button></>}>
        {remForm.banner}
        <label className="lg-block lg-community-workspace__lbl" htmlFor={remForm.id('title')}>Title<RequiredMark /></label><input {...remForm.require('title', 'Title', edit.title)} className="lg-input" value={edit.title || ''} onChange={(e) => setEdit({ ...edit, title: e.target.value })} />
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1"><label className="lg-block lg-community-workspace__lbl">Type</label><select className="lg-input" value={edit.kind} onChange={(e) => setEdit({ ...edit, kind: e.target.value })}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
          <div className="lg-community-workspace__reminders-box"><label className="lg-block lg-community-workspace__lbl">Due date</label><DateInput type="date" className="lg-input" value={edit.dueDate ? String(edit.dueDate).slice(0, 10) : ''} onChange={(e) => setEdit({ ...edit, dueDate: e.target.value })} /></div>
          <div className="lg-community-workspace__grant-history-box-2"><label className="lg-block lg-community-workspace__lbl">Lead (days)</label><input type="number" className="lg-input" value={edit.leadDays ?? 7} onChange={(e) => setEdit({ ...edit, leadDays: Number(e.target.value) })} /></div>
        </div>
        <label className="lg-block lg-community-workspace__lbl">Channel</label>
        <div className="lg-flex lg-gap-2">{['email', 'sms'].map((ch) => <button key={ch} type="button" aria-pressed={edit.channel === ch} className={`lg-community-workspace__button-i37 ${((edit.channel === ch)) ? 'lg-community-workspace__button-i37--v1a' : 'lg-community-workspace__button-i37--v1b'}`} style={cssVars({ '--lg-community-workspace-i37-border': cssPx(`1px solid ${(edit.channel === ch) ? PURPLE : 'var(--lg-line)'}`) })} onClick={() => setEdit({ ...edit, channel: ch })}>{ch === 'sms' ? 'SMS' : 'Email'}</button>)}</div>
        {edit.kind !== 'update_details' && <>
          <label className="lg-block lg-community-workspace__lbl">Audience segments <span className="lg-fw-400 lg-text-muted">(leave empty for everyone)</span></label>
          <div>{segments.map((s) => <button key={s.id} type="button" aria-pressed={segCodes.includes(s.code)} className={`lg-community-workspace__button-i38 ${((segCodes.includes(s.code))) ? 'lg-community-workspace__button-i38--v1a' : 'lg-community-workspace__button-i38--v1b'}`} style={cssVars({ '--lg-community-workspace-i38-border': cssPx(`1px solid ${(segCodes.includes(s.code)) ? PURPLE : 'var(--lg-line)'}`) })} onClick={() => setEdit({ ...edit, audience: { ...audience, segmentCodes: segCodes.includes(s.code) ? segCodes.filter((x) => x !== s.code) : [...segCodes, s.code] } })}>{s.name}</button>)}</div>
        </>}
        {edit.kind === 'update_details' && <div className="lg-mt-3 lg-fs-md lg-text-muted lg-community-workspace__card lg-community-workspace__campaign-drawer-box">This prompt goes to every contact and asks them to confirm their details are current, with a personalised update link. Running it resets the "needs update" clock as people respond.</div>}
        <label className="lg-block lg-community-workspace__lbl">Notes / message</label><textarea className="lg-input lg-community-workspace__contact-drawer-textarea" value={edit.notes || ''} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} />
        <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center lg-mt-2"><input type="checkbox" checked={edit.isActive !== false} onChange={(e) => setEdit({ ...edit, isActive: e.target.checked })} /> Active</label>
      </Drawer>}
    </div>
  );
}

// ============================================================================
//  Events Calendar
// ============================================================================
/* The seven categories and their colours used to be hard-coded here, mirroring
 * a CHECK constraint in the database — so adding an "Awards Night" needed a
 * migration AND a front-end release, and a council could never pick its own
 * colour. Both now come from property.community_event_type; `typeStyle` in
 * EventAttendees.tsx resolves an event to its label and colours, and falls back
 * to the stored category code for an event whose type has been switched off. */
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
/** The day a calendar cell stands for, in words, for the accessible names of
 *  the buttons inside it. "14" on its own tells a screen-reader user nothing
 *  about which month or year the grid is showing. */
const dayLabel = (d: Date) => d.toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const fmtTime = (v: any) => v ? new Date(v).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' }) : '';

function EventsCalendar({ canEdit, access, types }: { canEdit: boolean; access: CommunityAccess; types: any[] }) {
  const today = new Date();
  const [cursor, setCursor] = useState(new Date(today.getFullYear(), today.getMonth(), 1));
  const [mode, setMode] = useState<'month' | 'agenda'>('month');
  const [events, setEvents] = useState<any[]>([]);
  const [segments, setSegments] = useState<any[]>([]);
  const [orgs, setOrgs] = useState<any[]>([]);
  const [edit, setEdit] = useState<any | null>(null);
  const [nonce, setNonce] = useState(0);   // bumped on each open so the drawer re-initialises from fresh data
  const { setFlash, flashRegion } = useFlash();
  const flash = (m: string) => { setFlash(m); };

  // Window: the month grid shows the whole 6-week frame, so fetch a generous range.
  const rangeFrom = ymd(new Date(cursor.getFullYear(), cursor.getMonth() - 1, 1));
  const rangeTo = ymd(new Date(cursor.getFullYear(), cursor.getMonth() + 2, 0));
  /* `.catch(() => setEvents([]))` drew an EMPTY MONTH over a failed load, which
     is the most confident wrong answer a calendar can give: a month full of
     events and a month nobody could read looked identical. */
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.commEvents({ from: rangeFrom, to: rangeTo }).then((r) => { setEvents(r); setErr(null); }).catch((e: any) => { setEvents([]); setErr(e?.message || String(e)); });
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [cursor.getFullYear(), cursor.getMonth()]);
  useEffect(() => {
    // Both only fill pickers on the event drawer; the calendar reads without them.
    api.commSegments().then(setSegments).catch((e: any) => setErr(`The segments could not be loaded, so no audience can be chosen on an event. ${e?.message || ''}`.trim()));
    api.commOrganisations().then(setOrgs).catch((e: any) => setErr(`The organisations could not be loaded, so no host can be chosen on an event. ${e?.message || ''}`.trim()));
  }, []);

  const byDay = useMemo(() => {
    const m: Record<string, any[]> = {};
    for (const e of events) { const k = ymd(new Date(e.startAt)); (m[k] ||= []).push(e); }
    return m;
  }, [events]);

  // Build the month grid starting on Monday.
  const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
  const startOffset = (first.getDay() + 6) % 7; // 0 = Monday
  const gridStart = new Date(first); gridStart.setDate(first.getDate() - startOffset);
  const cells: Date[] = Array.from({ length: 42 }, (_, i) => { const d = new Date(gridStart); d.setDate(gridStart.getDate() + i); return d; });
  const monthLabel = cursor.toLocaleDateString('en-AU', { month: 'long', year: 'numeric' });
  const step = (n: number) => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + n, 1));
  // A new event starts on the council's own first active type rather than a
  // category name compiled into this file.
  const defaultType = types.find((t) => t.isActive) || types[0];
  const openNew = (date?: Date) => { if (!canEdit) return; const base = date || new Date(); setEdit({ eventTypeId: defaultType?.id, category: defaultType?.code, status: 'planned', allDay: false, date: ymd(base), time: '18:00', audience: {}, reminders: [] }); setNonce((k) => k + 1); };

  const upcoming = useMemo(() => events.filter((e) => new Date(e.startAt) >= new Date(today.toDateString())).sort((a, b) => +new Date(a.startAt) - +new Date(b.startAt)), [events]);

  return (
    <div>
      {flashRegion}
      {err && <div className="lg-err" role="alert">The events could not be loaded, so this calendar is not showing what is on. {err}</div>}
      <div className="lg-flex lg-items-center lg-justify-between lg-mb-3 lg-wrap lg-gap-2">
        <div className="lg-flex lg-items-center lg-gap-2">
          {/* These two were icon-only: their whole accessible name was the
              character "‹" or "›". */}
          <button className="lg-btn--sm" aria-label="Previous month" title="Previous month" onClick={() => step(-1)}>‹</button>
          <button className="lg-btn--sm" onClick={() => setCursor(new Date(today.getFullYear(), today.getMonth(), 1))}>Today</button>
          <button className="lg-btn--sm" aria-label="Next month" title="Next month" onClick={() => step(1)}>›</button>
          <div className="lg-fs-xl lg-fw-700 lg-text-brand lg-ml-2">{monthLabel}</div>
        </div>
        <div className="lg-flex lg-gap-2 lg-items-center">
          <button type="button" aria-pressed={mode === 'month'} className={`lg-community-workspace__button-i39 ${((mode === 'month')) ? 'lg-community-workspace__button-i39--v1a' : 'lg-community-workspace__button-i39--v1b'}`} style={cssVars({ '--lg-community-workspace-i39-border': cssPx(`1px solid ${(mode === 'month') ? PURPLE : 'var(--lg-line)'}`) })} onClick={() => setMode('month')}>Month</button>
          <button type="button" aria-pressed={mode === 'agenda'} className={`lg-community-workspace__button-i40 ${((mode === 'agenda')) ? 'lg-community-workspace__button-i40--v1a' : 'lg-community-workspace__button-i40--v1b'}`} style={cssVars({ '--lg-community-workspace-i40-border': cssPx(`1px solid ${(mode === 'agenda') ? PURPLE : 'var(--lg-line)'}`) })} onClick={() => setMode('agenda')}>Agenda</button>
          {canEdit && <button className="lg-btn" onClick={() => openNew()}>+ New event</button>}
        </div>
      </div>

        {/* ---- A MONTH IS THE ONE THING 1.4.10 LETS SCROLL SIDEWAYS ----------
            Reflow (WCAG 1.4.10, AA) exempts "parts of the content which require
            two-dimensional layout for usage or meaning", and a month grid is
            exactly that: a week is a row and Tuesday sits above Tuesday.
            Measured at 320 CSS pixels this grid used to put the seventh column,
            Sunday, past the right edge of a box with `overflow: hidden`, so it
            could not be reached at all. That is not the exception, that is
            content loss. The month now keeps its seven columns and scrolls
            INSIDE its own box, the way a wide register does.
            `lg-calendar` carries the minimum width that keeps the columns
            readable and opts this grid out of the narrow-viewport rule that
            stacks ordinary layout grids, because stacking a month turns it into
            42 undated rows underneath seven weekday names. */}
      {mode === 'month' && (
        <div className="lg-calendar-scroll lg-community-workspace__events-calendar-box">
          <div className="lg-calendar lg-grid lg-community-workspace__events-calendar-box-2 lg-community-workspace__div-i15">
            {WEEKDAYS.map((w) => <div key={w} className="lg-fs-sm lg-fw-700 lg-text-muted lg-uppercase lg-community-workspace__events-calendar-box-3">{w}</div>)}
          </div>
          <div className="lg-calendar lg-grid lg-community-workspace__div-i15">
            {cells.map((d, i) => {
              const inMonth = d.getMonth() === cursor.getMonth();
              const isToday = ymd(d) === ymd(today);
              const dayEvents = byDay[ymd(d)] || [];
              return (
                /* THE CALENDAR, FROM A KEYBOARD.
                   The cell was a <div onClick> and each event inside it another
                   one, so neither adding an event on a day nor opening one could
                   be done without a mouse (WCAG 2.1.1). The cell keeps its click
                   for the mouse, and the two things it does are now real buttons
                   inside it: the DAY NUMBER adds an event on that day, and each
                   event pill opens that event. Buttons inside the cell rather
                   than role="button" on the cell, because a cell holding
                   interactive content cannot itself be a button. */
                /* THE CELL NO LONGER FADES WHAT IS INSIDE IT.
                   An out-of-month cell carried `opacity: .96`. Opacity applies
                   to the whole subtree, text included, so every event chip on a
                   leading or trailing day was composited 4 % towards whatever
                   was behind it. Measured in the browser that is what took the
                   seeded event chip from 4.42:1 to 4.24:1, under the 4.5:1
                   WCAG 1.4.3 (AA) needs, purely as a side effect of a shading
                   nobody can see. The cell already says "not this month" with
                   its own background (#fbfcfd against #fff), which is a
                   BACKGROUND difference and so costs the text nothing. */
                <div key={i} onClick={() => openNew(d)} className={`lg-p-2 lg-community-workspace__events-calendar-box-4 ${((i % 7 !== 6)) ? 'lg-community-workspace__div-i17--v1a' : ''} ${(inMonth) ? 'lg-community-workspace__div-i17--v2a' : 'lg-community-workspace__div-i17--v2b'} ${(canEdit) ? 'lg-community-workspace__div-i17--v3a' : 'lg-community-workspace__div-i17--v3b'}`}>
                  {canEdit ? (
                    <button type="button" onClick={(ev) => { ev.stopPropagation(); openNew(d); }}
                      aria-label={`Add an event on ${dayLabel(d)}`}
                      className={`lg-p-0 lg-pointer lg-fs-md lg-flex lg-items-center lg-justify-center lg-mb-1 lg-community-workspace__events-calendar-btn ${(isToday) ? 'lg-community-workspace__button-i18--v1a' : 'lg-community-workspace__button-i18--v1b'}`}>{d.getDate()}</button>
                  ) : (
                    <div className={`lg-fs-md lg-flex lg-items-center lg-justify-center lg-mb-1 lg-community-workspace__events-calendar-box-5 ${(isToday) ? 'lg-community-workspace__div-i19--v1a' : 'lg-community-workspace__div-i19--v1b'}`}>{d.getDate()}</div>
                  )}
                  {/* The chip's colours are the readable PAIR from typeStyle
                      (chipColors in ui.ts), not the type's raw colour on a
                      translucent wash of itself, so it clears 4.5:1 whatever
                      colour the council has configured for that event type. */}
                  {dayEvents.slice(0, 3).map((e) => { const cat = typeStyle(types, e); const cancelled = e.status === 'cancelled'; return (
                    <button key={e.id} type="button" onClick={(ev) => { ev.stopPropagation(); openEvent(e.id); }} title={e.title}
                      /* THE NAME CONTAINS WHAT THE CHIP SAYS, IN THAT ORDER.
                         The chip reads "10:00 am Neighbourhood Consultation
                         Drop-in" and was NAMED "Open Neighbourhood Consultation
                         Drop-in, Monday 21 September 2026". The name added a
                         date the chip does not carry and dropped the time it
                         does, so a voice-control user saying what they can see
                         matched nothing (WCAG 2.5.3 Label in Name, Level A).
                         The time is now taken from the same expression that
                         renders it, so the two cannot drift. Context AFTER the
                         visible text is allowed; dropping visible text is not. */
                      aria-label={`Open ${e.allDay ? '' : fmtTime(e.startAt) + ' '}${e.title}${cancelled ? ', cancelled' : ''}, ${dayLabel(d)}`}
                      className="lg-w-full lg-text-left lg-flex lg-items-center lg-gap-1 lg-mb-1 lg-pointer lg-community-workspace__events-calendar-btn-2 lg-community-workspace__button-i20" style={cssVars({ '--lg-community-workspace-i20-background': cssPx(cat.bg) })}>
                      <span className="lg-community-workspace__events-calendar-text lg-community-workspace__span-i21" style={cssVars({ '--lg-community-workspace-i21-background': cssPx(cat.dot) })} />
                      <span className={`lg-fs-sm lg-fw-600 lg-nowrap lg-community-workspace__events-calendar-text-2 lg-community-workspace__span-i22 ${(cancelled) ? 'lg-community-workspace__span-i22--v1a' : ''}`} style={cssVars({ '--lg-community-workspace-i22-color': cssPx(cat.color) })}
                            title={`${e.allDay ? '' : fmtTime(e.startAt) + ' '}${e.title}`}>{e.allDay ? '' : fmtTime(e.startAt) + ' '}{e.title}</span>
                    </button>
                  ); })}
                  {dayEvents.length > 3 && <div className="lg-fs-xs lg-text-muted lg-pl-1">+{dayEvents.length - 3} more</div>}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {mode === 'agenda' && (
        <div className="lg-community-workspace__campaigns-box">
          {upcoming.length === 0 && <div className="lg-p-5 lg-empty">No upcoming events.</div>}
          {upcoming.map((e) => { const cat = typeStyle(types, e); return (
            /* Opening an event from the agenda was `onClick` on a <div>:
               mouse-only (WCAG 2.1.1). A real button, styled flush. */
            <button key={e.id} type="button" onClick={() => openEvent(e.id)}
              aria-label={`Open ${e.title}, ${new Date(e.startAt).toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric' })}`}
              className="lg-w-full lg-text-left lg-flex lg-items-center lg-gap-3 lg-pointer lg-community-workspace__events-calendar-btn-3">
              <div className="lg-text-center lg-community-workspace__events-calendar-box-6 lg-community-workspace__div-i23">
                <div className="lg-fs-xl lg-fw-800 lg-text-brand lg-community-workspace__events-calendar-box-7">{new Date(e.startAt).getDate()}</div>
                <div className="lg-fs-xs lg-text-muted lg-uppercase">{new Date(e.startAt).toLocaleDateString('en-AU', { month: 'short' })}</div>
              </div>
              <div className="lg-flex-1 lg-community-workspace__div-i24">
                <div className={`lg-fw-600 ${(e.status === 'cancelled') ? 'lg-community-workspace__div-i25--v1a' : ''}`}>{e.title}</div>
                <div className="lg-fs-md lg-text-muted">{e.allDay ? 'All day' : fmtTime(e.startAt)}{e.location ? ` · ${e.location}` : ''}{e.organisationName ? ` · ${e.organisationName}` : ''}</div>
              </div>
              <span className="lg-inline-block lg-community-workspace__tag lg-community-workspace__span-i26" style={cssVars({ '--lg-community-workspace-i26-background': cssPx(cat.bg), '--lg-community-workspace-i26-color': cssPx(cat.color) })}>{cat.label}</span>
              {e.reminderCount > 0 && <span className="lg-text-muted lg-inline-block lg-community-workspace__organisations-text">{e.remindersSent}/{e.reminderCount} reminders sent</span>}
              {e.status === 'cancelled' && <span className="lg-text-danger lg-inline-block lg-community-workspace__reporting-text">cancelled</span>}
            </button>
          ); })}
        </div>
      )}

      {edit && <EventDrawer key={nonce} draft={edit} segments={segments} orgs={orgs} types={types} access={access} canEdit={canEdit}
        onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} onFlash={flash} reopen={openEvent} />}
    </div>
  );

  function openEvent(id: string) { api.commEvent(id).then((ev) => { setEdit(ev); setNonce((k) => k + 1); }); }
}

function EventDrawer({ draft, segments, orgs, types, access, canEdit, onClose, onSaved, onFlash, reopen }:
  { draft: any; segments: any[]; orgs: any[]; types: any[]; access: CommunityAccess; canEdit: boolean; onClose: () => void; onSaved: () => void; onFlash: (m: string) => void; reopen: (id: string) => void }) {
  const evForm = useDialogForm();
  // Normalise a loaded event (startAt/endAt) into the drawer's date+time fields.
  const init = () => {
    if (draft.date) return draft; // already a fresh draft
    const s = draft.startAt ? new Date(draft.startAt) : new Date();
    const e = draft.endAt ? new Date(draft.endAt) : null;
    return { ...draft, date: ymd(s), time: draft.allDay ? '' : `${String(s.getHours()).padStart(2, '0')}:${String(s.getMinutes()).padStart(2, '0')}`,
      endTime: e ? `${String(e.getHours()).padStart(2, '0')}:${String(e.getMinutes()).padStart(2, '0')}` : '', audience: draft.audience || {} };
  };
  const [f, setF] = useState<any>(init());
  const [reach, setReach] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [remOpen, setRemOpen] = useState<any | null>(null);
  /* Every write here used to report its refusal through `onFlash`, the GREEN
     banner on the screen BEHIND this drawer, so a publish, a cancellation or a
     delete the server would not do read as done, in the wrong colour, in a
     place the overlay covers. Publish, Cancel event, Delete and the two
     reminder buttons had no catch at all, so a refusal there said nothing
     whatever. Failure is this drawer's own state, drawn red inside it. */
  const [err, setErr] = useState<string | null>(null);
  const { ask, node: confirmNode } = useConfirm();
  const fail = (e: any) => setErr(e?.message || String(e));
  const audience = f.audience || {};
  const segCodes: string[] = audience.segmentCodes || [];
  const toggleSeg = (code: string) => setF({ ...f, audience: { ...audience, segmentCodes: segCodes.includes(code) ? segCodes.filter((x) => x !== code) : [...segCodes, code] } });
  /* `setReach(null)` renders as "Reaches about … contact(s)": an ellipsis that
     reads as "still loading" and never resolves. -1 is the "could not be
     counted" state, said in words below. */
  useEffect(() => { api.commPreviewAudience(f.audience || {}, 'email').then((p) => setReach(p.eligibleCount)).catch(() => setReach(-1)); /* eslint-disable-next-line */ }, [JSON.stringify(f.audience)]);

  const toIso = (date: string, time: string, allDay: boolean) => date ? new Date(`${date}T${allDay || !time ? '00:00' : time}`).toISOString() : null;
  async function save() {
    setBusy(true); setErr(null);
    try {
      const startAt = toIso(f.date, f.time, f.allDay);
      const endAt = f.endTime && !f.allDay ? toIso(f.date, f.endTime, false) : null;
      const r = await api.commSaveEvent({ id: f.id, title: f.title, eventTypeId: f.eventTypeId || null, category: f.category,
        startAt, endAt, allDay: f.allDay,
        location: f.location, description: f.description, organisationId: f.organisationId || null, audience: f.audience || {}, status: f.status,
        capacity: f.capacity === '' || f.capacity == null ? null : Number(f.capacity),
        rsvpRequired: !!f.rsvpRequired, rsvpDueDate: f.rsvpDueDate || null });
      onFlash(f.id ? 'Event updated.' : 'Event created.');
      if (!f.id) { reopen(r.id); } else onSaved();
    } catch (e: any) { fail(e); } finally { setBusy(false); }
  }
  async function setStatus(status: string) {
    try { await api.commSetEventStatus(f.id, status); setErr(null); onFlash(`Event ${status}.`); reopen(f.id); }
    catch (e: any) { fail(e); }
  }
  async function del() {
    if (await ask({
      title: `Delete “${f.title}”?`,
      consequence: 'The event comes off the calendar and its scheduled reminders are deleted with it, so nothing further goes out about it. RSVPs already recorded against it go too, and none of it can be brought back.',
      confirmLabel: 'Delete the event',
      danger: true,
    }) === null) return;
    try { await api.commDeleteEvent(f.id); onFlash('Event deleted.'); onSaved(); }
    catch (e: any) { fail(e); }
  }
  // "Sent" was the wrong word: a reminder run writes to each contact's timeline
  // and calls no email or SMS provider, whatever the gateway is set to.
  async function runReminder(id: string) {
    try { const r = await api.commRunReminder(id); setErr(null); onFlash(`Reminder run, ${r.sentCount} message(s) recorded on contacts’ timelines. Nothing was emailed or texted.`); reopen(f.id); }
    catch (e: any) { fail(e); }
  }
  async function delReminder(id: string) {
    try { await api.commDeleteReminder(id); setErr(null); reopen(f.id); }
    catch (e: any) { fail(e); }
  }

  const grouped: Record<string, any[]> = {};
  for (const s of segments) (grouped[s.grouping || 'Other'] ||= []).push(s);
  const cat = typeStyle(types, f);

  return (
    <Drawer title={f.id ? 'Event' : 'New event'} width={600} onClose={onClose}
      footer={<>
        <button className="lg-btn--ghost" onClick={onClose}>Close</button>
        {canEdit && f.id && <button className="lg-btn--ghost lg-text-danger" onClick={del}>Delete</button>}
        {canEdit && <>{evForm.whyDisabled}<button {...evForm.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving…' : 'Save'}</button></>}
      </>}>
      {confirmNode}
      {evForm.banner}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {evForm.requiredLegend}
      {f.id && <div className="lg-flex lg-items-center lg-gap-2 lg-mb-3">
        <span className="lg-inline-block lg-community-workspace__tag lg-community-workspace__span-i27" style={cssVars({ '--lg-community-workspace-i27-background': cssPx(cat.bg), '--lg-community-workspace-i27-color': cssPx(cat.color) })}>{cat.label}</span>
        <span className="lg-capitalize lg-inline-block lg-community-workspace__tag lg-community-workspace__span-i28" style={cssVars({ '--lg-community-workspace-i28-background': cssPx(f.status === 'cancelled' ? 'var(--lg-danger-wash)' : f.status === 'published' ? 'var(--lg-grey-50-5)' : 'var(--lg-page)'), '--lg-community-workspace-i28-color': cssPx(f.status === 'cancelled' ? 'var(--lg-danger)' : f.status === 'published' ? 'var(--lg-green-750)' : 'var(--lg-grey-550)') })}>{f.status}</span>
        {canEdit && f.status !== 'published' && f.status !== 'cancelled' && <button className="lg-btn--sm" onClick={() => setStatus('published')}>Publish</button>}
        {canEdit && f.status !== 'cancelled' && <button className="lg-btn--sm" onClick={() => setStatus('cancelled')}>Cancel event</button>}
        {canEdit && f.status === 'cancelled' && <button className="lg-btn--sm" onClick={() => setStatus('planned')}>Reinstate</button>}
      </div>}

      <label className="lg-block lg-community-workspace__lbl" htmlFor={evForm.id('title')}>Title<RequiredMark /></label>
      <input {...evForm.require('title', 'Title', f.title)} className="lg-input" value={f.title || ''} disabled={!canEdit} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="e.g. Grants information evening" />

      <div className="lg-flex lg-gap-3">
        {/* The council's own catalogue. A type that has been switched off is
            still offered on an event that already uses it, so editing that
            event does not silently move it to something else. */}
        <div className="lg-flex-1"><label className="lg-block lg-community-workspace__lbl" htmlFor="ev-type">Event type</label>
          <select id="ev-type" className="lg-input" value={f.eventTypeId || ''} disabled={!canEdit}
            onChange={(e) => { const t = types.find((x) => x.id === e.target.value); setF({ ...f, eventTypeId: e.target.value || null, category: t?.code ?? f.category }); }}>
            {!f.eventTypeId && <option value="">— choose a type —</option>}
            {types.filter((t) => t.isActive || t.id === f.eventTypeId).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </div>
        <div className="lg-flex-1"><label className="lg-block lg-community-workspace__lbl">Host / partner organisation</label>
          <select className="lg-input" value={f.organisationId || ''} disabled={!canEdit} onChange={(e) => setF({ ...f, organisationId: e.target.value || null })}>
            <option value="">— none —</option>
            {orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
        </div>
      </div>

      <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center lg-community-workspace__event-drawer-label">
        <input type="checkbox" checked={!!f.allDay} disabled={!canEdit} onChange={(e) => setF({ ...f, allDay: e.target.checked })} /> All-day event
      </label>
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-community-workspace__event-drawer-box"><label className="lg-block lg-community-workspace__lbl" htmlFor={evForm.id('date')}>Date<RequiredMark /></label><DateInput {...evForm.require('date', 'Date', f.date)} type="date" className="lg-input" value={f.date || ''} disabled={!canEdit} onChange={(e) => setF({ ...f, date: e.target.value })} /></div>
        {!f.allDay && <div className="lg-community-workspace__event-drawer-box-2"><label className="lg-block lg-community-workspace__lbl">Start time</label><input type="time" className="lg-input" value={f.time || ''} disabled={!canEdit} onChange={(e) => setF({ ...f, time: e.target.value })} /></div>}
        {!f.allDay && <div className="lg-community-workspace__event-drawer-box-2"><label className="lg-block lg-community-workspace__lbl">End time</label><input type="time" className="lg-input" value={f.endTime || ''} disabled={!canEdit} onChange={(e) => setF({ ...f, endTime: e.target.value })} /></div>}
      </div>

      <label className="lg-block lg-community-workspace__lbl">Location</label>
      <input className="lg-input" value={f.location || ''} disabled={!canEdit} onChange={(e) => setF({ ...f, location: e.target.value })} placeholder="e.g. Council Chambers, 536 New South Head Rd" />
      <label className="lg-block lg-community-workspace__lbl">Description</label>
      <textarea className="lg-input lg-community-workspace__event-drawer-textarea" value={f.description || ''} disabled={!canEdit} onChange={(e) => setF({ ...f, description: e.target.value })} />

      <div className="lg-flex lg-gap-3 lg-wrap lg-items-end">
        <div className="lg-community-workspace__grant-history-box-3">
          <label className="lg-block lg-community-workspace__lbl" htmlFor="ev-capacity">Places</label>
          <input id="ev-capacity" type="number" min={1} className="lg-input" value={f.capacity ?? ''} disabled={!canEdit}
            onChange={(e) => setF({ ...f, capacity: e.target.value })} placeholder="no limit" />
        </div>
        <div className="lg-community-workspace__event-drawer-box-3">
          <label className="lg-block lg-community-workspace__lbl" htmlFor="ev-rsvpby">RSVP by</label>
          <DateInput id="ev-rsvpby" type="date" className="lg-input" value={(f.rsvpDueDate || '').slice(0, 10)} disabled={!canEdit}
            onChange={(e) => setF({ ...f, rsvpDueDate: e.target.value })} />
        </div>
        <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center lg-community-workspace__event-drawer-label-2">
          <input type="checkbox" checked={!!f.rsvpRequired} disabled={!canEdit}
            onChange={(e) => setF({ ...f, rsvpRequired: e.target.checked })} /> Ask invitees to RSVP
        </label>
      </div>
      {/* Reported, not enforced. The officer taking an RSVP on the phone can see
          the room; the software cannot, and refusing the forty-first acceptance
          for a hall that seats fifty would just mean the response never gets
          recorded anywhere. */}
      <div className="lg-fs-sm lg-text-muted">
        Places are used to show how full the event is. Council staff can still record a response past it.
      </div>

      <div className="lg-mt-4 lg-community-workspace__card lg-community-workspace__event-drawer-box-4">
        <div className="lg-fs-md lg-fw-700 lg-mb-1 lg-community-workspace__event-drawer-box-5">Who this event is for</div>
        <div className="lg-fs-sm lg-text-muted lg-mb-2">Pick the community group(s) / segment(s). Reminders for this event go to this audience by default. Leave empty for all contacts.</div>
        {Object.entries(grouped).map(([g, list]) => (
          <div key={g} className="lg-mb-2">
            {/* The group name is the only thing that says which audience a
                row of chips belongs to, so it carries information and has to be
                readable. At var(--lg-grey-300) on this card it measured 2.048:1 on the
                composited render, in the new-event dialog and again in the
                event-search drawer. MUT is the product's muted-text token and
                measures 5.536:1 on the same surface. */}
            <div className="lg-fs-xs lg-fw-700 lg-text-muted lg-uppercase lg-mb-1 lg-community-workspace__event-drawer-box-6">{g}</div>
            <div>{list.map((s) => <Chip key={s.id} on={canEdit} pressed={segCodes.includes(s.code)} label={s.name} onClick={() => toggleSeg(s.code)} />)}</div>
          </div>
        ))}
        {reach === -1
          ? <div className="lg-fs-md lg-text-danger lg-fw-600 lg-mt-1" role="alert">How many contacts this event reaches could not be counted, so no number is shown.</div>
          : <div className="lg-fs-md lg-text-brand lg-fw-600 lg-mt-1">Reaches about {reach == null ? '…' : reach} contact(s) by email (consent &amp; unsubscribe respected).</div>}
      </div>

      {/* Reminders — only once the event is saved */}
      <div className="lg-mt-4">
        <div className="lg-flex lg-items-center lg-justify-between">
          <div className="lg-fs-base lg-fw-700 lg-text-brand">Reminders</div>
          {canEdit && f.id && <button className="lg-btn--sm" onClick={() => setRemOpen({ leadDays: 7, channel: 'email', audience: {}, isActive: true })}>+ Add reminder</button>}
        </div>
        {!f.id && <div className="lg-fs-md lg-text-muted lg-mt-2">Save the event first, then schedule reminders for it.</div>}
        {f.id && (f.reminders || []).length === 0 && !remOpen && <div className="lg-fs-md lg-text-muted lg-mt-2">No reminders scheduled. Add one to notify this event’s audience ahead of time.</div>}
        {f.id && (f.reminders || []).map((r: any) => (
          <div key={r.id} className="lg-flex lg-items-center lg-gap-3 lg-community-workspace__event-drawer-box-7">
            <div className="lg-flex-1">
              <div className="lg-fs-md lg-fw-600">{r.leadDays} day(s) before · {r.channel === 'sms' ? 'SMS' : 'Email'}</div>
              <div className="lg-fs-sm lg-text-muted">Sends on {fmtDate(r.sendOn)}{r.lastRunAt ? ` · last sent ${fmtDate(r.lastRunAt)}` : ' · not sent yet'}{(r.audience?.segmentCodes?.length) ? ' · custom audience' : ' · event audience'}</div>
            </div>
            {canEdit && <button className="lg-btn--sm" onClick={() => runReminder(r.id)}>Send now</button>}
            {canEdit && <button className="lg-btn--sm lg-text-danger" aria-label={`Remove the reminder ${r.leadDays} day(s) before`} onClick={() => delReminder(r.id)}><span aria-hidden="true">✕</span></button>}
          </div>
        ))}
        {remOpen && <ReminderForm draft={remOpen} segments={segments} onClose={() => setRemOpen(null)}
          onSave={async (dto: any) => {
            /* Uncaught: a refused reminder closed the form and said "Reminder
               scheduled." over a reminder that was never written. */
            try { await api.commSaveEventReminder(f.id, dto); setErr(null); setRemOpen(null); onFlash('Reminder scheduled.'); reopen(f.id); }
            catch (e: any) { fail(e); }
          }} />}
      </div>

      {/* Attendees, invitations and RSVPs. Only once the event exists — there is
          nothing for an invitation to point at until it has been saved. */}
      {f.id
        ? <AttendeePanel eventId={f.id} access={access} onFlash={onFlash} />
        : <div className="lg-mt-4 lg-fs-md lg-text-muted">
            Save the event first, then build its attendee list and send invitations.
          </div>}
    </Drawer>
  );
}

function ReminderForm({ draft, segments, onClose, onSave }: { draft: any; segments: any[]; onClose: () => void; onSave: (dto: any) => void }) {
  const [r, setR] = useState<any>(draft);
  const aud = r.audience || {};
  const segCodes: string[] = aud.segmentCodes || [];
  const toggle = (code: string) => setR({ ...r, audience: { ...aud, segmentCodes: segCodes.includes(code) ? segCodes.filter((x) => x !== code) : [...segCodes, code] } });
  return (
    <div className="lg-mt-3 lg-community-workspace__card lg-community-workspace__campaign-drawer-box">
      <div className="lg-flex lg-gap-3 lg-wrap lg-items-end">
        <div className="lg-community-workspace__event-drawer-box-2"><label className="lg-block lg-community-workspace__lbl">Days before</label><input type="number" min={0} className="lg-input" value={r.leadDays ?? 7} onChange={(e) => setR({ ...r, leadDays: Number(e.target.value) })} /></div>
        <div className="lg-community-workspace__grant-history-box-3"><label className="lg-block lg-community-workspace__lbl">Channel</label>
          <select className="lg-input" value={r.channel} onChange={(e) => setR({ ...r, channel: e.target.value })}><option value="email">Email</option><option value="sms">SMS</option></select>
        </div>
      </div>
      <label className="lg-block lg-community-workspace__lbl">Override audience <span className="lg-fw-400 lg-text-muted">(optional — defaults to the event’s audience)</span></label>
      <div>{segments.map((s) => <button key={s.id} type="button" aria-pressed={segCodes.includes(s.code)} className={`lg-community-workspace__button-i41 ${((segCodes.includes(s.code))) ? 'lg-community-workspace__button-i41--v1a' : 'lg-community-workspace__button-i41--v1b'}`} style={cssVars({ '--lg-community-workspace-i41-border': cssPx(`1px solid ${(segCodes.includes(s.code)) ? PURPLE : 'var(--lg-line)'}`) })} onClick={() => toggle(s.code)}>{s.name}</button>)}</div>
      <label className="lg-block lg-community-workspace__lbl">Message note <span className="lg-fw-400 lg-text-muted">(added under the event details)</span></label>
      <textarea className="lg-input lg-community-workspace__reminder-form-textarea" value={r.notes || ''} onChange={(e) => setR({ ...r, notes: e.target.value })} />
      <div className="lg-flex lg-gap-2 lg-mt-2">
        <button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button className="lg-btn" onClick={() => onSave(r)}>Schedule reminder</button>
      </div>
    </div>
  );
}

// ============================================================================
//  Consultations (Online Community Engagement Hub)
// ============================================================================
/* A consultation's status. `unpublished` is the one word statusTone cannot be
 * asked about — taken down again is not the same as never published — so it is
 * named; the other three are its own. The four colour pairs that were here were
 * a fourth blue-grey, a third green, a sixth amber and the brand tint. */
const STATUS_TONE: Record<string, StatusTone> = { unpublished: 'warning' };
function statusBadge(s: string, closed?: boolean) {
  return <StatusChip status={s} tone={STATUS_TONE[s]} label={`${s}${closed && s === 'published' ? ' · closed' : ''}`} />;
}
function downloadCsv(filename: string, rows: string[][]) {
  const csv = rows.map((r) => r.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
  const a = document.createElement('a'); a.href = url; a.download = filename; a.click(); URL.revokeObjectURL(url);
}

function Consultations({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [edit, setEdit] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  /* The list had no catch at all (an unhandled rejection and a register that
     stayed empty), and neither write had one, so a refused publish or delete
     left the row exactly as it was with nothing said. */
  const [err, setErr] = useState<string | null>(null);
  const { ask, node: confirmNode } = useConfirm();
  const load = () => { setBusy(true); api.engProjects().then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(`The consultations could not be loaded, so none are listed. ${e?.message || String(e)}`.trim()); }).finally(() => setBusy(false)); };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, []);
  async function setStatus(p: any, status: string) {
    try { await api.engSetProjectStatus(p.id, status); setErr(null); load(); }
    catch (e: any) { setErr(`“${p.title}” is still ${p.status}, the change was refused. ${e?.message || String(e)}`.trim()); }
  }
  async function del(p: any) {
    if (await ask({
      title: `Delete consultation “${p.title}”?`,
      consequence: 'The consultation goes from the resident app and from this register, and its surveys, every response residents gave and every comment they left are deleted with it. None of that can be recovered, so take the report off first if you still need the results.',
      confirmLabel: 'Delete the consultation',
      danger: true,
    }) === null) return;
    try { await api.engDeleteProject(p.id); setErr(null); load(); }
    catch (e: any) { setErr(`“${p.title}” was not deleted. ${e?.message || String(e)}`.trim()); }
  }

  const columns: GridCol[] = [
    { key: 'title', label: 'Consultation', value: (r) => r.title, render: (r) => <div><b>{r.title}</b>{r.summary && <div title={r.summary} className="lg-fs-sm lg-text-muted lg-nowrap lg-community-workspace__consultations-box">{r.summary}</div>}</div> },
    { key: 'category', label: 'Category' },
    { key: 'status', label: 'Status', value: (r) => r.status, render: (r) => statusBadge(r.status, r.closed) },
    { key: 'stage', label: 'Stage' },
    { key: 'closesAt', label: 'Closes', value: (r) => r.closesAt || '', render: (r) => fmtDate(r.closesAt) },
    { key: 'participantCount', label: 'Participants', align: 'right' },
    { key: 'pageViews', label: 'Views', align: 'right' },
    { key: 'pendingComments', label: 'To moderate', align: 'right', render: (r) => r.pendingComments ? <span className="lg-text-danger lg-inline-block lg-community-workspace__reporting-text">{r.pendingComments}</span> : '—' },
  ];
  const actions: GridAction[] = [
    { label: 'Open / edit', onClick: (r) => setEdit(r) },
    { label: 'View report', onClick: (r) => setEdit({ ...r, _tab: 'report' }) },
    { label: 'Publish', onClick: (r) => setStatus(r, 'published'), hide: (r) => !canEdit || r.status === 'published' },
    { label: 'Unpublish', onClick: (r) => setStatus(r, 'unpublished'), hide: (r) => !canEdit || r.status !== 'published' },
    { label: 'Archive', onClick: (r) => setStatus(r, 'archived'), hide: (r) => !canEdit || r.status === 'archived' || r.status === 'draft' },
    { label: 'Delete', onClick: del, hide: () => !canEdit },
  ];
  return (
    <div>
      {confirmNode}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <DataGrid gridId="community:consultations" columns={columns} rows={rows} actions={actions} error={err}
        onRowClick={(r) => setEdit(r)} createLabel={canEdit ? 'New consultation' : undefined} onCreate={canEdit ? () => setEdit({}) : undefined}
        empty={emptyState('No consultations yet.', 'A consultation asks residents what they think about a proposal and collects their answers in one place. Start one here and it appears in the resident app.')} />
      {edit && <ProjectEditor project={edit} canEdit={canEdit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </div>
  );
}

function ProjectEditor({ project, canEdit, onClose, onSaved }: { project: any; canEdit: boolean; onClose: () => void; onSaved: () => void }) {
  const isNew = !project.id;
  const [f, setF] = useState<any>(project.id ? null : { collectDemographics: { suburb: true }, stage: 'In preparation' });
  const [tabv, setTabv] = useState(project._tab || 'overview');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  /* Neither read had a catch, so a consultation that could not be loaded left
     this drawer blank for ever, and Publish / Unpublish / Archive had no catch
     either: a refused status change simply left the badge where it was. */
  const reload = () => { if (project.id || f?.id) api.engProject((f?.id) || project.id).then((r) => { setF(r); setErr(null); }).catch((e: any) => setErr(`This consultation could not be re-read, so what is shown may not be what is on file. ${e?.message || String(e)}`.trim())); };
  useEffect(() => { if (project.id) api.engProject(project.id).then(setF).catch((e: any) => setErr(`This consultation could not be loaded. ${e?.message || String(e)}`.trim())); }, [project.id]);
  if (!f) return err ? <Drawer title="Consultation" width={initialWide()} onClose={onClose}><div className="lg-err" role="alert">{err}</div></Drawer> : null;
  const set = (k: string) => (e: any) => setF((s: any) => ({ ...s, [k]: e.target.value }));
  async function save() { setBusy(true); setErr(null); try { const r = await api.engSaveProject(f); if (!f.id) { const full = await api.engProject(r.id); setF(full); } setFlash('Saved.'); onSavedQuiet(); } catch (e: any) { setFlash(null); setErr(e.message || String(e)); } finally { setBusy(false); } }
  function onSavedQuiet() { /* keep drawer open; parent list refreshes on close */ }
  async function setStatus(status: string) {
    try { await api.engSetProjectStatus(f.id, status); setErr(null); reload(); }
    catch (e: any) { setFlash(null); setErr(`This consultation is still ${f.status}, the change was refused. ${e?.message || String(e)}`.trim()); }
  }

  const TABS = isNew ? [['overview', 'Overview']] : [['overview', 'Overview'], ['content', 'Content & dates'], ['library', 'Library'], ['surveys', 'Surveys'], ['report', 'Report'], ['settings', 'Settings']];
  return (
    <Drawer title={isNew ? 'New consultation' : f.title} width={initialWide()} onClose={() => { onSaved(); }}
      footer={canEdit ? <>
        {!isNew && <span className="lg-flex lg-gap-2 lg-community-workspace__contact-drawer-btn">
          {f.status !== 'published' && <button className="lg-btn--ghost" onClick={() => setStatus('published')}>Publish</button>}
          {f.status === 'published' && <button className="lg-btn--ghost" onClick={() => setStatus('unpublished')}>Unpublish</button>}
          {f.status !== 'archived' && f.status !== 'draft' && <button className="lg-btn--ghost" onClick={() => setStatus('archived')}>Archive</button>}
        </span>}
        <button className="lg-btn--ghost" onClick={() => onSaved()}>Close</button>
        <button className="lg-btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
      </> : <button className="lg-btn--ghost" onClick={() => onSaved()}>Close</button>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {flashRegion}
      {!isNew && <div className="lg-mb-3">{statusBadge(f.status, f.closesAt && new Date(f.closesAt) < new Date())} <span className="lg-fs-sm lg-text-muted">{f.stage}</span></div>}
      <div className="lg-flex lg-gap-1 lg-mb-4 lg-wrap lg-community-workspace__contact-drawer-box">
        {TABS.map(([k, l]) => <button key={k} onClick={() => setTabv(k)} className={`lg-pointer lg-fs-md lg-community-workspace__project-editor-btn ${(tabv === k) ? 'lg-community-workspace__button-i29--v1a' : 'lg-community-workspace__button-i29--v1b'}`}>{l}</button>)}
      </div>

      {tabv === 'overview' && <div>
        <label className="lg-block lg-community-workspace__lbl">Title</label><input className="lg-input" value={f.title || ''} onChange={set('title')} />
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1"><label className="lg-block lg-community-workspace__lbl">Category</label><input className="lg-input" value={f.category || ''} onChange={set('category')} placeholder="e.g. Planning, Transport, Parks" /></div>
          <div className="lg-flex-1"><label className="lg-block lg-community-workspace__lbl">Stage label</label><input className="lg-input" value={f.stage || ''} onChange={set('stage')} placeholder="e.g. Open for feedback" /></div>
        </div>
        <label className="lg-block lg-community-workspace__lbl">Summary <span className="lg-fw-400 lg-text-muted">— teaser shown on the hub</span></label>
        <textarea className="lg-input lg-community-workspace__project-editor-textarea" value={f.summary || ''} onChange={set('summary')} />
        <label className="lg-block lg-community-workspace__lbl">Description <span className="lg-fw-400 lg-text-muted">— rich content for the project page (HTML allowed)</span></label>
        <textarea className="lg-input lg-community-workspace__project-editor-textarea-2" value={f.body || ''} onChange={set('body')} />
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1"><label className="lg-block lg-community-workspace__lbl">Opens</label><DateInput type="date" className="lg-input" value={f.opensAt ? String(f.opensAt).slice(0, 10) : ''} onChange={set('opensAt')} /></div>
          <div className="lg-flex-1"><label className="lg-block lg-community-workspace__lbl">Closes</label><DateInput type="date" className="lg-input" value={f.closesAt ? String(f.closesAt).slice(0, 10) : ''} onChange={set('closesAt')} /></div>
        </div>
        <label className="lg-block lg-community-workspace__lbl">Project Manager email <span className="lg-fw-400 lg-text-muted">— where submissions/feedback are directed</span></label>
        <input className="lg-input" value={f.projectManagerEmail || ''} onChange={set('projectManagerEmail')} placeholder="changes per engagement" />
        {!isNew && f.previewToken && <div className="lg-mt-3 lg-fs-md lg-community-workspace__card lg-community-workspace__campaign-drawer-box">
          <b>Preview before go-live.</b> While in draft/unpublished this consultation is hidden from the public hub. Share this private preview reference to review it first:
          <div className="lg-fs-sm lg-mt-1 lg-text-brand lg-community-workspace__project-editor-box">/engage/preview/{f.slug}?token={f.previewToken}</div>
        </div>}
      </div>}

      {tabv === 'content' && <KeyDates project={f} canEdit={canEdit} onChange={reload} />}
      {tabv === 'library' && <LibraryTab project={f} canEdit={canEdit} onChange={reload} />}
      {tabv === 'surveys' && <SurveysTab project={f} canEdit={canEdit} onChange={reload} />}
      {tabv === 'report' && <ReportTab project={f} />}
      {tabv === 'settings' && <SettingsTab project={f} setF={setF} canEdit={canEdit} onDeleted={onSaved} />}
    </Drawer>
  );
}
function initialWide() { return 720; }

function KeyDates({ project, canEdit, onChange }: { project: any; canEdit: boolean; onChange: () => void }) {
  const form = useDialogForm();
  const [adding, setAdding] = useState<any | null>(null);
  const dates = project.keyDates || [];
  /* Both uncaught: a refused save closed the form over a key date that was
     never written, and a refused delete left the date on the consultation. */
  const [err, setErr] = useState<string | null>(null);
  const { ask, node: confirmNode } = useConfirm();
  async function save() {
    try { await api.engSaveKeyDate({ ...adding, projectId: project.id }); setErr(null); setAdding(null); onChange(); }
    catch (e: any) { setErr(`That key date was not saved. ${e?.message || String(e)}`.trim()); }
  }
  async function del(id: string) {
    if (await ask({
      title: 'Remove this key date?',
      consequence: 'The date comes off the consultation timeline, so residents no longer see it on the project page. It is not kept anywhere, so it would have to be added again by hand.',
      confirmLabel: 'Remove the key date',
      danger: true,
    }) === null) return;
    try { await api.engDeleteKeyDate(id); setErr(null); onChange(); }
    catch (e: any) { setErr(`That key date was not removed. ${e?.message || String(e)}`.trim()); }
  }
  return (
    <div>
      {confirmNode}
      <div className="lg-group-head">Key dates</div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {dates.length === 0 && !adding && <div className="lg-text-muted lg-fs-md lg-mb-2">No key dates yet.</div>}
      {dates.map((d: any) => (
        <div key={d.id} className="lg-flex lg-justify-between lg-community-workspace__grant-history-box">
          <div><b>{d.label}</b> <span className="lg-text-muted lg-fs-md">{fmtDate(d.date)}</span>{d.description && <div className="lg-fs-sm lg-text-muted">{d.description}</div>}</div>
          {canEdit && <button className="lg-btn--sm" aria-label={`Remove the key date ${d.label}`} onClick={() => del(d.id)}><span aria-hidden="true">✕</span></button>}
        </div>
      ))}
      {canEdit && !adding && <button className="lg-btn--ghost lg-mt-3" onClick={() => setAdding({})}>+ Add key date</button>}
      {adding && <div className="lg-mt-3 lg-community-workspace__card">
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1"><label className="lg-block lg-community-workspace__lbl" htmlFor={form.id('label')}>Label<RequiredMark /></label><input {...form.require('label', 'Label', adding.label)} className="lg-input" value={adding.label || ''} onChange={(e) => setAdding({ ...adding, label: e.target.value })} /></div>
          <div className="lg-community-workspace__event-drawer-box"><label className="lg-block lg-community-workspace__lbl">Date</label><DateInput type="date" className="lg-input" value={adding.date || ''} onChange={(e) => setAdding({ ...adding, date: e.target.value })} /></div>
        </div>
        <label className="lg-block lg-community-workspace__lbl">Description</label><input className="lg-input" value={adding.description || ''} onChange={(e) => setAdding({ ...adding, description: e.target.value })} />
        {form.banner}
        <div className="lg-flex lg-gap-2 lg-mt-2 lg-items-center"><button {...form.saveButton(save)} className="lg-btn">Save</button><button className="lg-btn--ghost" onClick={() => setAdding(null)}>Cancel</button>{form.whyDisabled}</div>
      </div>}
    </div>
  );
}

function LibraryTab({ project, canEdit, onChange }: { project: any; canEdit: boolean; onChange: () => void }) {
  const form = useDialogForm();
  const [adding, setAdding] = useState<any | null>(null);
  const items = project.library || [];
  const KINDS = [['document', 'Document'], ['image', 'Image'], ['link', 'External link'], ['embed', 'Embedded content'], ['rss', 'RSS feed']];
  /* Both uncaught, same shape as the key dates above. */
  const [err, setErr] = useState<string | null>(null);
  const { ask, node: confirmNode } = useConfirm();
  async function save() {
    try { await api.engSaveLibraryItem({ ...adding, projectId: project.id }); setErr(null); setAdding(null); onChange(); }
    catch (e: any) { setErr(`That library item was not saved. ${e?.message || String(e)}`.trim()); }
  }
  async function del(id: string) {
    if (await ask({
      title: 'Remove this item?',
      consequence: 'The item comes out of the consultation library, so residents can no longer open it from the project page. The file or link itself is untouched, but the entry here is gone and would have to be added again.',
      confirmLabel: 'Remove the item',
      danger: true,
    }) === null) return;
    try { await api.engDeleteLibraryItem(id); setErr(null); onChange(); }
    catch (e: any) { setErr(`That library item was not removed. ${e?.message || String(e)}`.trim()); }
  }
  const icon = (k: string) => k === 'image' ? 'image' : k === 'link' ? 'link' : k === 'rss' ? 'rss' : k === 'embed' ? 'video' : 'doc';
  return (
    <div>
      {confirmNode}
      <div className="lg-group-head">Document &amp; image library, links, embeds &amp; RSS</div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {items.length === 0 && !adding && <div className="lg-text-muted lg-fs-md lg-mb-2">No library items yet.</div>}
      {items.map((i: any) => (
        <div key={i.id} className="lg-flex lg-justify-between lg-community-workspace__grant-history-box">
          <div><b className="lg-inline-flex lg-items-center lg-gap-2"><span className="lg-text-muted lg-inline-flex"><DIcon k={icon(i.kind)} size={15} /></span>{i.title}</b>{i.url && <div className="lg-fs-sm lg-nowrap lg-community-workspace__library-tab-box" title={i.url}>{i.url}</div>}{i.description && <div className="lg-fs-sm lg-text-muted">{i.description}</div>}</div>
          {canEdit && <button className="lg-btn--sm" aria-label={`Remove the library item ${i.title}`} onClick={() => del(i.id)}><span aria-hidden="true">✕</span></button>}
        </div>
      ))}
      {canEdit && !adding && <button className="lg-btn--ghost lg-mt-3" onClick={() => setAdding({ kind: 'document' })}>+ Add library item</button>}
      {adding && <div className="lg-mt-3 lg-community-workspace__card">
        <div className="lg-flex lg-gap-3">
          <div className="lg-community-workspace__event-drawer-box-3"><label className="lg-block lg-community-workspace__lbl">Type</label><select className="lg-input" value={adding.kind} onChange={(e) => setAdding({ ...adding, kind: e.target.value })}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
          <div className="lg-flex-1"><label className="lg-block lg-community-workspace__lbl" htmlFor={form.id('title')}>Title<RequiredMark /></label><input {...form.require('title', 'Title', adding.title)} className="lg-input" value={adding.title || ''} onChange={(e) => setAdding({ ...adding, title: e.target.value })} /></div>
        </div>
        <label className="lg-block lg-community-workspace__lbl">URL / link</label><input className="lg-input" value={adding.url || ''} onChange={(e) => setAdding({ ...adding, url: e.target.value })} placeholder="https://…" />
        <label className="lg-block lg-community-workspace__lbl">Description</label><input className="lg-input" value={adding.description || ''} onChange={(e) => setAdding({ ...adding, description: e.target.value })} />
        {form.banner}
        <div className="lg-flex lg-gap-2 lg-mt-2 lg-items-center"><button {...form.saveButton(save)} className="lg-btn">Save</button><button className="lg-btn--ghost" onClick={() => setAdding(null)}>Cancel</button>{form.whyDisabled}</div>
      </div>}
    </div>
  );
}

function SurveysTab({ project, canEdit, onChange }: { project: any; canEdit: boolean; onChange: () => void }) {
  const form = useDialogForm();
  const [edit, setEdit] = useState<any | null>(null);
  const surveys = project.surveys || [];
  const QTYPES = [['single', 'Single choice'], ['multi', 'Multiple choice'], ['rating', 'Rating (1–5)'], ['text', 'Short text'], ['textarea', 'Long text'], ['number', 'Number'], ['email', 'Email'], ['boolean', 'Yes / No']];
  /* Both uncaught. The survey one mattered most: a refused save closed the
     whole question builder, so every question just written was gone and the
     screen showed the survey list as though it had been kept. */
  const [err, setErr] = useState<string | null>(null);
  const { ask, node: confirmNode } = useConfirm();
  async function saveSurvey() {
    const dto = { ...edit, projectId: project.id, questions: (edit.questions || []).map((q: any, i: number) => ({ ...q, sortOrder: (i + 1) * 10, options: Array.isArray(q.options) ? q.options : (typeof q.options === 'string' ? q.options.split(',').map((x: string) => x.trim()).filter(Boolean) : []) })) };
    try { await api.engSaveSurvey(dto); setErr(null); setEdit(null); onChange(); }
    catch (e: any) { setErr(`This survey was not saved, so nothing typed below has been kept yet. ${e?.message || String(e)}`.trim()); }
  }
  async function delSurvey(id: string) {
    if (await ask({
      title: 'Delete this survey and its responses?',
      consequence: 'The survey and every question in it are deleted, along with all the answers residents have already submitted. The response counts and the consultation report lose those results for good, so take a copy of the report first if you need it.',
      confirmLabel: 'Delete the survey',
      danger: true,
    }) === null) return;
    try { await api.engDeleteSurvey(id); setErr(null); onChange(); }
    catch (e: any) { setErr(`That survey was not deleted. ${e?.message || String(e)}`.trim()); }
  }
  const setQ = (i: number, patch: any) => setEdit((s: any) => ({ ...s, questions: s.questions.map((q: any, j: number) => j === i ? { ...q, ...patch } : q) }));
  return (
    <div>
      {confirmNode}
      <div className="lg-flex lg-justify-between lg-items-center">
        <div className="lg-group-head">Surveys (feedback tools)</div>
        {canEdit && !edit && <button className="lg-btn--ghost" onClick={() => setEdit({ questions: [], isActive: true })}>+ New survey</button>}
      </div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {!edit && surveys.map((s: any) => (
        <div key={s.id} className="lg-mb-3 lg-community-workspace__contacts-box">
          <div className="lg-flex lg-justify-between">
            <div><b>{s.name}</b> <span className={`lg-inline-block lg-community-workspace__tag ${(s.isActive) ? 'lg-community-workspace__span-i30--v1a' : 'lg-community-workspace__span-i30--v1b'}`}>{s.isActive ? 'active' : 'inactive'}</span>
              <div className="lg-fs-sm lg-text-muted">{(s.questions || []).length} question(s) · {s.responseCount} response(s)</div></div>
            {canEdit && <div className="lg-flex lg-gap-2"><button className="lg-btn--sm" onClick={() => setEdit({ ...s, questions: (s.questions || []).map((q: any) => ({ ...q, options: Array.isArray(q.options) ? q.options.join(', ') : '' })) })}>Edit</button><button className="lg-btn--sm lg-text-danger" onClick={() => delSurvey(s.id)}>Delete</button></div>}
          </div>
        </div>
      ))}
      {!edit && surveys.length === 0 && <div className="lg-text-muted lg-fs-md">No surveys yet.</div>}
      {edit && <div className="lg-community-workspace__card">
        <label className="lg-block lg-community-workspace__lbl" htmlFor={form.id('name')}>Survey name<RequiredMark /></label><input {...form.require('name', 'Survey name', edit.name)} className="lg-input" value={edit.name || ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1"><label className="lg-block lg-community-workspace__lbl">Introduction message</label><textarea className="lg-input lg-community-workspace__surveys-tab-textarea" value={edit.introMessage || ''} onChange={(e) => setEdit({ ...edit, introMessage: e.target.value })} /></div>
          <div className="lg-flex-1"><label className="lg-block lg-community-workspace__lbl">Thank-you message</label><textarea className="lg-input lg-community-workspace__surveys-tab-textarea" value={edit.thanksMessage || ''} onChange={(e) => setEdit({ ...edit, thanksMessage: e.target.value })} /></div>
        </div>
        <div className="lg-group-head lg-mt-3">Questions</div>
        {(edit.questions || []).map((q: any, i: number) => (
          <div key={i} className="lg-p-3 lg-mb-2 lg-community-workspace__surveys-tab-box">
            <div className="lg-flex lg-gap-2">
              <input className="lg-input lg-mb-0 lg-flex-1 lg-fw-600" value={q.prompt || ''} onChange={(e) => setQ(i, { prompt: e.target.value })} placeholder="Question text" />
              <button className="lg-btn--sm lg-text-danger" aria-label={`Remove question ${i + 1}`} onClick={() => setEdit({ ...edit, questions: edit.questions.filter((_: any, j: number) => j !== i) })}><span aria-hidden="true">✕</span></button>
            </div>
            <div className="lg-flex lg-gap-3 lg-mt-2 lg-items-center lg-wrap">
              <select aria-label={`What kind of answer question ${i + 1} takes`} className="lg-input lg-mb-0 lg-community-workspace__contacts-select-4" value={q.qtype || 'text'} onChange={(e) => setQ(i, { qtype: e.target.value })}>{QTYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
              {['single', 'multi'].includes(q.qtype) && <ChoiceList label={q.prompt || `question ${i + 1}`} noCommas value={choicesFromCsv(q.options)} onChange={(xs) => setQ(i, { options: choicesToCsv(xs) })} />}
              <label className="lg-fs-md lg-flex lg-gap-1 lg-items-center"><input type="checkbox" checked={!!q.isRequired} onChange={(e) => setQ(i, { isRequired: e.target.checked })} /> Compulsory</label>
            </div>
          </div>
        ))}
        <button className="lg-btn--ghost" onClick={() => setEdit({ ...edit, questions: [...(edit.questions || []), { prompt: '', qtype: 'text', isRequired: false }] })}>+ Add question</button>
        {form.banner}
        <div className="lg-flex lg-gap-2 lg-mt-3 lg-items-center"><button {...form.saveButton(saveSurvey)} className="lg-btn">Save survey</button><button className="lg-btn--ghost" onClick={() => setEdit(null)}>Cancel</button>{form.whyDisabled}</div>
      </div>}
    </div>
  );
}

function ReportTab({ project }: { project: any }) {
  const [rep, setRep] = useState<any>(null);
  const [from, setFrom] = useState(''); const [to, setTo] = useState('');
  /* No catch at all: "Loading…" for ever, plus an unhandled rejection. */
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.engReport(project.id, from || undefined, to || undefined).then((r) => { setRep(r); setErr(null); }).catch((e: any) => { setRep(null); setErr(e?.message || String(e)); });
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [from, to]);
  if (err) return <div className="lg-err" role="alert">The report for this consultation could not be produced. {err}</div>;
  if (!rep) return <div className="lg-text-muted">Loading…</div>;
  const q = rep.quantitative;
  function exportCsv() {
    const rows: any[][] = [['Consultation', rep.project.title], ['Status', rep.project.status], [''],
      ['Metric', 'Value'], ['Page views', q.pageViews], ['Responses', q.responses], ['Participants', q.participants],
      ['Comments (approved)', q.comments.approved], ['Comments (pending)', q.comments.pending], ['']];
    const addBreak = (title: string, arr: any[]) => { rows.push([title, 'Count']); arr.forEach((x) => rows.push([x.label, x.count])); rows.push(['']); };
    addBreak('By suburb', rep.demographics.bySuburb); addBreak('By age', rep.demographics.byAge); addBreak('By gender', rep.demographics.byGender);
    rep.questionStats.forEach((qs: any) => {
      if (qs.breakdown) { rows.push([qs.prompt, '']); qs.breakdown.forEach((b: any) => rows.push([b.label, b.count])); rows.push(['']); }
      else if (qs.average != null) rows.push([qs.prompt, `avg ${qs.average} (${qs.count} responses)`]);
    });
    downloadCsv(`consultation-report-${rep.project.slug}.csv`, rows.map((r) => r.map(String)));
  }
  function Bars({ data }: { data: any[] }) {
    const max = Math.max(1, ...data.map((d) => d.count));
    return (
      <div>
        {data.map((d: any, i: number) => (
          <div key={d.label + i} className="lg-flex lg-items-center lg-gap-2 lg-community-workspace__reporting-box">
            <div className="lg-fs-sm lg-nowrap lg-community-workspace__report-tab-box" title={d.label}>{d.label}</div>
            <div className="lg-flex-1 lg-community-workspace__report-tab-box-2"><div className={`lg-community-workspace__reporting-box-4 lg-community-workspace__div-i32 ${(d.count) ? 'lg-community-workspace__div-i32--v1a' : 'lg-community-workspace__div-i32--v1b'}`} style={cssVars({ '--lg-community-workspace-i32-width': cssPx(`${Math.round((d.count / max) * 100)}%`), '--lg-community-workspace-i32-background': cssPx(DONUT_COLORS[i % DONUT_COLORS.length]) })} /></div>
            <b className="lg-text-right lg-fs-md lg-community-workspace__reporting-strong">{d.count}</b>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div>
      <div className="lg-flex lg-gap-3 lg-items-center lg-mb-3">
        <label className="lg-fs-md lg-text-muted">From <DateInput type="date" className="lg-input lg-community-workspace__dateinput-i16" wrapClassName="lg-date-input--fill lg-date-input--inline lg-community-workspace__dateinput-wrap-i42" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="lg-fs-md lg-text-muted">To <DateInput type="date" className="lg-input lg-community-workspace__dateinput-i16" wrapClassName="lg-date-input--fill lg-date-input--inline lg-community-workspace__dateinput-wrap-i43" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        {(from || to) && <button className="lg-btn--sm" onClick={() => { setFrom(''); setTo(''); }}>Clear</button>}
        <button className="lg-btn--ghost lg-ml-auto" onClick={exportCsv}>Export (CSV / Excel)</button>
      </div>
      <KpiRow items={[
        { label: 'Page views', value: q.pageViews },
        { label: 'Responses', value: q.responses, tone: PURPLE },
        { label: 'Participants', value: q.participants, tone: 'var(--lg-info)' },
        { label: 'Comments', value: q.comments.total, tone: 'var(--lg-success)' },
      ]} />
      <div className="lg-grid lg-gap-3 lg-community-workspace__div-i33">
        <div className="lg-community-workspace__card"><div className="lg-group-head">By suburb</div><Bars data={rep.demographics.bySuburb} /></div>
        <div className="lg-community-workspace__card"><div className="lg-group-head">By age</div><Bars data={rep.demographics.byAge} /></div>
        <div className="lg-community-workspace__card"><div className="lg-group-head">By gender</div><Bars data={rep.demographics.byGender} /></div>
      </div>
      <div className="lg-group-head">Survey results</div>
      {rep.questionStats.length === 0 && <div className="lg-text-muted lg-fs-md">No survey questions.</div>}
      {rep.questionStats.map((qs: any) => (
        <div key={qs.questionId} className="lg-community-workspace__card">
          <div className="lg-fw-600 lg-fs-base">{qs.prompt}</div>
          <div className="lg-fs-sm lg-text-muted lg-mb-2">{qs.survey} · {qs.qtype}</div>
          {qs.breakdown && <Bars data={qs.breakdown} />}
          {qs.average != null && <div className="lg-fs-base">Average: <b className="lg-text-brand">{qs.average}</b> <span className="lg-text-muted lg-fs-sm">({qs.count} responses)</span></div>}
          {qs.comments && <div>{qs.comments.length === 0 ? <span className="lg-text-muted lg-fs-md">No responses.</span> : qs.comments.slice(0, 8).map((t: string, i: number) => <div key={i} title={t} className="lg-fs-md lg-pl-2 lg-community-workspace__report-tab-box-3">{t}</div>)}{qs.comments.length > 8 && <div className="lg-fs-sm lg-text-muted">+{qs.comments.length - 8} more (in export)</div>}</div>}
        </div>
      ))}
    </div>
  );
}

function SettingsTab({ project, setF, canEdit, onDeleted }: { project: any; setF: (fn: any) => void; canEdit: boolean; onDeleted: () => void }) {
  const updForm = useDialogForm();
  const demo = project.collectDemographics || {};
  const [upd, setUpd] = useState<any | null>(null);
  const { setFlash, flashRegion } = useFlash();
  /* Neither write had a catch. The update email was the worse one: a refusal
     closed the compose box and left "Update sent to n subscriber(s)." unwritten
     over a message nobody received. */
  const [err, setErr] = useState<string | null>(null);
  const { ask, node: confirmNode } = useConfirm();
  const toggleDemo = (k: string, v: boolean) => setF((s: any) => ({ ...s, collectDemographics: { ...(s.collectDemographics || {}), [k]: v } }));
  async function sendUpdate() {
    try { const r = await api.engSendUpdate(project.id, upd.subject, upd.body); setErr(null); setFlash(`Update sent to ${r.sentCount} subscriber(s).`); setUpd(null); }
    catch (e: any) { setFlash(null); setErr(`Nothing was sent, so the message is still here to try again. ${e?.message || String(e)}`.trim()); }
  }
  async function del() {
    if (await ask({
      title: `Delete consultation “${project.title}”?`,
      consequence: 'The consultation goes from the resident app and from the register, and its key dates, library items, surveys, resident responses and comments are deleted with it. None of it can be brought back.',
      confirmLabel: 'Delete the consultation',
      danger: true,
    }) === null) return;
    try { await api.engDeleteProject(project.id); onDeleted(); }
    catch (e: any) { setFlash(null); setErr(`This consultation was not deleted. ${e?.message || String(e)}`.trim()); }
  }
  const DEMS = [['name', 'Name'], ['gender', 'Gender'], ['age', 'Age'], ['suburb', 'Suburb'], ['interests', 'Areas of interest']];
  return (
    <div>
      {confirmNode}
      <div className="lg-group-head">Demographics to collect</div>
      <div className="lg-fs-md lg-text-muted lg-mb-2">Choose which demographic details participants are asked for on this consultation. These drive the demographic report.</div>
      {DEMS.map(([k, l]) => <label key={k} className="lg-inline-flex lg-gap-2 lg-items-center lg-fs-md lg-mr-4 lg-mb-2"><input type="checkbox" checked={!!demo[k]} onChange={(e) => toggleDemo(k, e.target.checked)} /> {l}</label>)}
      <div className="lg-group-head lg-mt-4">Messages</div>
      <label className="lg-block lg-community-workspace__lbl">Introduction message</label><textarea className="lg-input lg-community-workspace__surveys-tab-textarea" value={project.introMessage || ''} onChange={(e) => setF((s: any) => ({ ...s, introMessage: e.target.value }))} />
      <label className="lg-block lg-community-workspace__lbl">Thank-you message</label><textarea className="lg-input lg-community-workspace__surveys-tab-textarea" value={project.thanksMessage || ''} onChange={(e) => setF((s: any) => ({ ...s, thanksMessage: e.target.value }))} />
      <div className="lg-fs-sm lg-text-muted lg-mt-1">Remember to Save to apply these settings.</div>

      <div className="lg-group-head lg-mt-4">Notify subscribers</div>
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {!upd ? <button className="lg-btn--ghost" onClick={() => setUpd({ subject: '', body: '' })}>Send an update email to subscribers</button>
        : <div className="lg-community-workspace__card">
          <label className="lg-block lg-community-workspace__lbl" htmlFor={updForm.id('subject')}>Subject<RequiredMark /></label><input {...updForm.require('subject', 'Subject', upd.subject)} className="lg-input" value={upd.subject} onChange={(e) => setUpd({ ...upd, subject: e.target.value })} />
          <label className="lg-block lg-community-workspace__lbl">Message</label><textarea className="lg-input lg-community-workspace__settings-tab-textarea" value={upd.body} onChange={(e) => setUpd({ ...upd, body: e.target.value })} />
          {updForm.banner}
          <div className="lg-flex lg-gap-2 lg-items-center"><button {...updForm.saveButton(sendUpdate)} className="lg-btn">Send to subscribers</button><button className="lg-btn--ghost" onClick={() => setUpd(null)}>Cancel</button>{updForm.whyDisabled}</div>
        </div>}

      {canEdit && <div className="lg-mt-5 lg-pt-3 lg-community-workspace__settings-tab-box">
        <button className="lg-btn--ghost lg-text-danger lg-community-workspace__button-i5" onClick={del}>Delete consultation</button>
      </div>}
    </div>
  );
}

// ============================================================================
//  Participants (the public user database)
// ============================================================================
/**
 * ONE SEARCH AFFORDANCE, AND WHY THIS SCREEN LOST ITS SEARCH BOX
 * -----------------------------------------------------------------------------
 * This screen used to open with a card holding "Search username, email, suburb…"
 * and a Search button, sitting directly on top of the grid's own per-column
 * Filter row — which already filters username, email, suburb, age, gender,
 * interests and subscribed. Two boxes stacked on each other, disagreeing about
 * what they searched: the top one hit four columns and needed Enter, the row
 * below hit seven and filtered as you typed.
 *
 * The column filter row is the house pattern — it is on every register in the
 * product, so it is the searching behaviour staff already know — so it is the
 * one that stays, and the box above it is gone.
 *
 * The whole (active) register loads in one call, so filtering in the browser is
 * filtering the real list, not a page of it. The ONE thing the server search
 * could do that the columns could not was match `full_name` — a participant's
 * real name, deliberately not on display because publicly these people are
 * usernames. Deleting the box without replacing that would have quietly removed
 * the only way to find "the account belonging to John Smith", so Full name is
 * now a COLUMN, hidden by default: the capability is reachable through the same
 * one search affordance as everything else, and it is switched on deliberately
 * via ▦ Columns rather than searched invisibly.
 */
function Participants({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [edit, setEdit] = useState<any | null>(null);
  /* None of these three had a catch. A refused delete or opt-out became an
     unhandled rejection and the row reappeared unchanged, which reads as the
     action having been ignored rather than refused. */
  const [err, setErr] = useState<string | null>(null);
  /* The member drawer is an overlay, so its own refusal is shown inside it
     rather than on the register behind. */
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const { ask, node: confirmNode } = useConfirm();
  const load = () => api.engParticipants().then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e?.message || String(e)); });
  /* THE REGISTER'S OWN SIZE, FROM THE SERVER RATHER THAN INFERRED.
     This screen already admitted the cap — and did it from `rows.length >= 2000`,
     which is an inference, not a fact: a register holding exactly two thousand
     members apologised for nothing, and the sentence could never name the real
     number. It was also a second phrasing of an admission the rest of the product
     now makes in one place and one wording. `countUnavailable()` in the catch, not
     null: null reads as "not asked yet" and takes the notice off the screen, which
     is the defect restored. See CappedRegisterNotice.tsx. */
  const [count, setCount] = useState<CountState>(null);
  const loadCount = () => api.engParticipantsCount().then(setCount).catch(() => setCount(countUnavailable()));
  useEffect(() => { load(); loadCount(); /* eslint-disable-next-line */ }, []);
  async function optOut(p: any) {
    try { await api.engSetParticipantSub(p.id, !p.subscribed); setErr(null); load(); }
    catch (e: any) { setErr(`${p.username}'s subscription was not changed. ${e?.message || ''}`.trim()); }
  }
  async function del(p: any) {
    if (await ask({
      title: `Remove ${p.username}'s account?`,
      consequence: `The account is removed from the community user database, so ${p.username} can no longer sign in to the resident app and their details come off this register. Their account cannot be restored, and they would have to register again from scratch.`,
      confirmLabel: 'Remove the account',
      danger: true,
    }) === null) return;
    try { await api.engDeleteParticipant(p.id); setErr(null); load(); }
    catch (e: any) { setErr(`${p.username}'s account was not removed. ${e?.message || ''}`.trim()); }
  }
  async function exportCsv() {
    /* Uncaught: a refused export downloaded nothing and said nothing, which
       reads as a browser that swallowed the file. */
    try {
      const e = await api.engExportParticipants();
      const rows2 = [e.columns as string[], ...e.rows.map((r: any) => e.columns.map((c: string) => r[c]))];
      downloadCsv('community-user-database.csv', rows2.map((r: any[]) => r.map(String)));
      setErr(null);
    } catch (e: any) { setErr(`Nothing was exported. ${e?.message || String(e)}`.trim()); }
  }
  const columns: GridCol[] = [
    { key: 'username', label: 'Username', render: (r) => <b>{r.username}</b> },
    { key: 'email', label: 'Email' },
    // Off by default: publicly these people are a username, and a register that
    // shows everyone's real name by default is a different screen from the one
    // this was. Switch it on from ▦ Columns to find somebody by their own name —
    // that is the capability the removed free-text box used to hide.
    { key: 'fullName', label: 'Full name', defaultHidden: true },
    { key: 'suburb', label: 'Suburb' },
    { key: 'ageBand', label: 'Age' },
    { key: 'gender', label: 'Gender' },
    { key: 'areasOfInterest', label: 'Interests' },
    { key: 'subscribed', label: 'Subscribed', value: (r) => (r.subscribed ? 'Yes' : 'No'), render: (r) => r.subscribed ? <span className="lg-inline-block lg-community-workspace__tag lg-community-workspace__participants-text">subscribed</span> : <span className="lg-text-muted lg-inline-block lg-community-workspace__participants-text-2">opted out</span> },
  ];
  const actions: GridAction[] = [
    { label: 'Edit', onClick: (r) => setEdit(r), hide: () => !canEdit },
    { label: 'Toggle subscription (opt in/out)', onClick: optOut, hide: () => !canEdit },
    { label: 'Remove account', onClick: del, hide: () => !canEdit },
  ];
  return (
    <div>
      {confirmNode}
      <div className="lg-fs-md lg-text-muted lg-mb-3">Registered community members. Publicly they are shown by username only; names and contact details are kept confidential. Members can opt out of subscriptions or be removed at any time.</div>
      {/* The same admission the rest of the product makes, in the one wording, and
          able to name the real number. */}
      <CappedRegisterNotice shown={rows.length} count={count} noun="members"
        advice={<>The whole register is in the export beside the Columns button below, which reads it a page at a time on the server rather than from this screen — take that when you need to find somebody who is not listed here.</>} />
      <DataGrid gridId="community:participants" columns={columns} rows={rows} error={err} actions={actions}
        onRowClick={(r) => canEdit && setEdit(r)} empty={emptyState('Nobody has registered yet.', 'A participant is a resident who has taken part in this consultation through the app. They appear as soon as the first response is submitted.')}
        toolbarExtra={<>
          <RegisterCountLine shown={rows.length} count={count} noun="members" />
          <button className="lg-btn--ghost" onClick={exportCsv}>Export user database (CSV / Excel)</button>
        </>} />
      {edit && <Drawer title={edit.username || 'Participant'} width={520} onClose={() => { setSaveErr(null); setEdit(null); }}
        footer={<><button className="lg-btn--ghost" onClick={() => { setSaveErr(null); setEdit(null); }}>Cancel</button><button className="lg-btn" onClick={async () => {
          /* Uncaught: a refused save closed this drawer over a member record
             that had not changed, and the edits were gone with it. */
          try { await api.engSaveParticipant(edit); setSaveErr(null); setEdit(null); load(); }
          catch (e: any) { setSaveErr(`This member was not saved. ${e?.message || String(e)}`.trim()); }
        }}>Save</button></>}>
        {saveErr && <div className="lg-err" role="alert">{saveErr}</div>}
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1"><label className="lg-block lg-community-workspace__lbl">Username</label><input className="lg-input" value={edit.username || ''} onChange={(e) => setEdit({ ...edit, username: e.target.value })} /></div>
          <div className="lg-flex-1"><label className="lg-block lg-community-workspace__lbl">Email</label><input className="lg-input" value={edit.email || ''} disabled /></div>
        </div>
        <label className="lg-block lg-community-workspace__lbl">Full name <span className="lg-fw-400 lg-text-muted">(confidential)</span></label><input className="lg-input" value={edit.fullName || ''} onChange={(e) => setEdit({ ...edit, fullName: e.target.value })} />
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1"><label className="lg-block lg-community-workspace__lbl">Suburb</label><input className="lg-input" value={edit.suburb || ''} onChange={(e) => setEdit({ ...edit, suburb: e.target.value })} /></div>
          <div className="lg-community-workspace__grant-history-box-2"><label className="lg-block lg-community-workspace__lbl">Postcode</label><input className="lg-input" value={edit.postcode || ''} onChange={(e) => setEdit({ ...edit, postcode: e.target.value })} /></div>
        </div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1"><label className="lg-block lg-community-workspace__lbl">Gender</label><input className="lg-input" value={edit.gender || ''} onChange={(e) => setEdit({ ...edit, gender: e.target.value })} /></div>
          <div className="lg-flex-1"><label className="lg-block lg-community-workspace__lbl">Age band</label><input className="lg-input" value={edit.ageBand || ''} onChange={(e) => setEdit({ ...edit, ageBand: e.target.value })} /></div>
        </div>
        <label className="lg-block lg-community-workspace__lbl">Areas of interest</label><input className="lg-input" value={edit.areasOfInterest || ''} onChange={(e) => setEdit({ ...edit, areasOfInterest: e.target.value })} />
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mt-2"><input type="checkbox" checked={edit.subscribed !== false} onChange={(e) => setEdit({ ...edit, subscribed: e.target.checked })} /> Subscribed to updates</label>
      </Drawer>}
    </div>
  );
}

// ============================================================================
//  Moderation (comment queue across all consultations)
// ============================================================================
function Moderation({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [status, setStatus] = useState('pending');
  /* Neither had a catch. "Nothing here." over a failed load told a moderator
     the queue was clear, and a refused approve or reject became an unhandled
     rejection with the comment left sitting there looking un-actioned. */
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.engComments(undefined, status || undefined).then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e?.message || String(e)); });
  /* HOW BIG THE QUEUE REALLY IS.
     The read returns 500 comments, pending first and then newest — which is the
     right order, and the reason nobody noticed the cap: at 500 rows the queue is
     still showing every comment awaiting moderation and then as many decided ones
     as fit. A single contentious consultation (a development, a rate rise, a pool
     closing) passes five hundred comments on its own, and past that point the
     decided ones simply stop being reachable from this screen — so a moderator
     asked about the comment a resident says was rejected unfairly could not find
     it. `pending` rides on the count so the chip row can say how much work is
     genuinely waiting rather than how much of it fitted.
     `countUnavailable()` in the catch: null would read as "not asked yet" and take
     the notice off the screen. See CappedRegisterNotice.tsx. */
  const [count, setCount] = useState<CountState<{ pending: number }>>(null);
  const loadCount = () => api.engCommentsCount(undefined, status || undefined).then(setCount).catch(() => setCount(countUnavailable()));
  useEffect(() => { load(); loadCount(); /* eslint-disable-next-line */ }, [status]);
  async function moderate(id: string, s: string) {
    try { await api.engModerate(id, s); setErr(null); load(); }
    catch (e: any) { setErr(`That comment was not ${s}. ${e?.message || ''}`.trim()); }
  }
  return (
    <div>
      <div className="lg-flex lg-gap-2 lg-mb-3 lg-items-center">
        {[['pending', 'Awaiting moderation'], ['approved', 'Approved'], ['rejected', 'Rejected'], ['', 'All']].map(([k, l]) => (
          <button key={k} type="button" aria-pressed={status === k} className={`lg-community-workspace__button-i44 ${((status === k)) ? 'lg-community-workspace__button-i44--v1a' : 'lg-community-workspace__button-i44--v1b'}`} style={cssVars({ '--lg-community-workspace-i44-border': cssPx(`1px solid ${(status === k) ? PURPLE : 'var(--lg-line)'}`) })} onClick={() => setStatus(k)}>{l}</button>
        ))}
        {/* The size of what is being looked at, and — when the queue is capped —
            how much of it is on the screen. */}
        <RegisterCountLine shown={rows.length} count={count} noun="comments" />
      </div>
      {err && <div className="lg-err" role="alert">The moderation queue could not be loaded, so nothing below is what is waiting. {err}</div>}
      {/* `filters="none"`: this queue is drawn as cards with the status chips above
          as its only filter, so the grid wording about the column filters below
          would be advice about a control that is not on the screen. The numbers and
          the way out are the same sentence as everywhere else. */}
      <CappedRegisterNotice shown={rows.length} count={count} noun="comments" filters="none"
        advice={<>Use the chips above to look at one state at a time: those run on the server across every comment the council holds, so "Awaiting moderation" is always the whole backlog even when the combined list will not fit.</>} />
      {rows.length === 0 && !err && <div className="lg-text-muted lg-fs-md">Nothing here.</div>}
      {rows.map((c) => (
        <div key={c.id} className="lg-community-workspace__card">
          <div className="lg-flex lg-justify-between lg-gap-3">
            <div className="lg-flex-1">
              <div className="lg-fs-sm lg-text-muted lg-mb-1">{c.participant || 'anonymous'} · {c.project} · {fmtDate(c.createdAt)} · {statusBadge2(c.status)}</div>
              <div className="lg-fs-base">{c.body}</div>
            </div>
            {canEdit && <div className="lg-flex lg-gap-2 lg-shrink-0">
              {c.status !== 'approved' && <button className="lg-btn--sm lg-community-workspace__moderation-btn" onClick={() => moderate(c.id, 'approved')}>Approve</button>}
              {c.status !== 'rejected' && <button className="lg-btn--sm lg-text-danger lg-community-workspace__moderation-btn-2" onClick={() => moderate(c.id, 'rejected')}>Reject</button>}
            </div>}
          </div>
        </div>
      ))}
    </div>
  );
}
/* A submission's moderation state. Approved and rejected are statusTone's own;
 * anything else a submission can be is still waiting on a moderator. */
function statusBadge2(s: string) {
  return <StatusChip status={s} tone={s === 'approved' || s === 'rejected' ? undefined : 'waiting'} />;
}

// ============================================================================
//  Sending mode, and the council-wide messaging settings behind it
// ============================================================================
/* ---------------------------------------------------------------------------
 * WHY THIS SCREEN EXISTS.
 *
 * `GET /api/community/settings` and `POST /api/community/settings` have been in
 * the API since 0145 and nothing in the product called either of them. The
 * consequences were the kind you only find by asking the database: every
 * council was still on `gateway_mode = 'simulator'` and still sending as
 * `community@council.example`, because neither value could be changed from a
 * screen, and a council has no shell and no toolchain.
 *
 * The worse half is what the officer saw. A communications officer could build
 * a mail-out, choose an audience of four hundred, press Send and read "Sent to
 * 412" while nothing had reached a single resident. So the sending mode is
 * shown at every point in this workspace where something is sent, not only
 * here, and the words are the same in both places.
 * ------------------------------------------------------------------------- */

/** The five columns of `property.community_settings`, exactly as getSettings
 *  names them. `api.commSettings()` is typed `Promise<any>`, so this is where
 *  the shape is stated and the rest of the file works in real types. */
export type GatewayMode = 'simulator' | 'live';
export interface CommunitySettings {
  emailFromName: string;
  emailFromAddress: string;
  smsSenderId: string;
  gatewayMode: GatewayMode;
  updatePromptMonths: number;
}

/* ONE FETCH, SHARED. The mail-outs list, the mail-out drawer over it and the
 * reminders list all have to say the same thing about what Send does, and three
 * independent fetches are three chances to disagree after a save. The settings
 * screen primes this cache with what the server returned, so the notices change
 * as soon as the mode does rather than at the next full page load. */
let settingsCache: Promise<CommunitySettings | null> | null = null;
function loadSendingSettings(): Promise<CommunitySettings | null> {
  if (!settingsCache) {
    settingsCache = api.commSettings()
      .then((r: any) => (r ? (r as CommunitySettings) : null))
      // A failure must not be remembered. Caching it would leave every send
      // screen permanently without its notice because of one bad request, which
      // is the silence this whole panel is here to end.
      .catch(() => { settingsCache = null; return null; });
  }
  return settingsCache;
}
function primeSendingSettings(s: CommunitySettings) { settingsCache = Promise.resolve(s); }

/** The settings, plus whether the answer has come back yet. The two are kept
 *  apart because "still loading" and "could not be read" must not look the
 *  same on a screen with a Send button on it: the first shows nothing for a
 *  moment, the second has to say so. */
export interface SendMode { settings: CommunitySettings | null; loaded: boolean }

function useSendingSettings(): SendMode {
  const [s, setS] = useState<SendMode>({ settings: null, loaded: false });
  useEffect(() => {
    let alive = true;
    loadSendingSettings().then((v) => { if (alive) setS({ settings: v, loaded: true }); });
    return () => { alive = false; };
  }, []);
  return s;
}

/**
 * What actually happens to a mail-out or a reminder, in this council, right
 * now, in one sentence fit to put after "Recorded against 412 contact(s)".
 *
 * It is deliberately NOT "simulator, so nothing was sent" and nothing otherwise.
 * `sendCampaign` and `runReminder` write to each contact's communications
 * timeline and never call a provider, whichever way the gateway is set, so a
 * council that has switched to live would otherwise be told the opposite of the
 * truth on exactly the screen where it matters.
 */
function deliveryTruth(mode: SendMode, channel?: string): string {
  const settings = mode.settings;
  if (!settings) return 'Each recipient is written to their own communications timeline. The council\'s sending mode could not be read, so this screen cannot tell you whether anything was delivered.';
  /* Build 44: a live EMAIL mail-out is sent, one queued email per recipient,
     through the council's email account and the outbound gate. */
  if (settings.gatewayMode === 'live' && channel === 'email') return 'Each email is queued and sent through the council\'s email account, in the brand\'s livery when the mail-out belongs to a sub-brand. The recipient list shows each one as sent, withheld or failed once it has gone.';
  return settings.gatewayMode === 'live'
    ? 'Nothing reached a resident: SMS and post mail-outs and reminders are only written to each contact\'s communications timeline, even with live sending on.'
    : 'Nothing reached a resident: this council is in simulator mode, so every message is only written to the contact\'s own communications timeline.';
}

/**
 * The notice that had to exist, shown wherever this workspace sends.
 *
 * It is text first and amber second: "Simulator mode" is written out, so the
 * warning survives a greyscale screen, a colour-blind reader and a screen
 * reader, and `role="status"` means it is announced when it arrives rather than
 * sitting there being a colour (WCAG 1.4.1 and 4.1.3).
 */
function SendModeNotice({ mode, what, emailSends }: { mode: SendMode; what: string; emailSends?: boolean }) {
  const settings = mode.settings;
  if (!settings) {
    // Not loaded yet: say nothing for the moment. Loaded and empty: the screen
    // does not know what Send will do, and silence is what this notice exists
    // to end, so it says that instead of guessing "simulator".
    if (!mode.loaded) return null;
    return (
      <div role="status" className="lg-mb-3 lg-fs-md lg-community-workspace__send-mode-notice-box">
        <b>This council's sending mode could not be read.</b> Until it can, this screen cannot tell you whether pressing Send reaches a resident or only writes to a contact's timeline. The Settings tab will say which.
      </div>
    );
  }
  const simulator = settings.gatewayMode !== 'live';
  const placeholder = isPlaceholderFromAddress(settings.emailFromAddress);
  return (
    <div role="status" className="lg-mb-3 lg-fs-md lg-community-workspace__send-mode-notice-box">
      <b>{simulator ? 'Simulator mode. Nothing you send from here reaches a resident.' : emailSends ? 'Live sending is on.' : 'Live sending is on, but not for this screen.'}</b>{' '}
      {simulator
        ? `Every ${what} is written to the contact's own communications timeline so the run can be checked, and that is as far as it goes. The Settings tab is where a council switches to live sending.`
        : emailSends
          ? `An email ${what} is sent for real, one email per recipient, through the council's email account. An SMS or post ${what} is still only written to the contact's own communications timeline.`
          : `Event invitations are emailed for real, but a ${what} is still only written to the contact's own communications timeline, so it reaches nobody.`}
      {placeholder && <span> The from address is still the delivered placeholder, <b>{settings.emailFromAddress}</b>, which is what a resident would see an email come from. Put the council's own address in on the Settings tab.</span>}
    </div>
  );
}

/* The seeded address is `community@council.example`, and `.example` is the
 * reserved placeholder domain (RFC 2606), so the test is the domain rather than
 * that one string: a council that typed `info@ourcouncil.example` while trying
 * things out has the same problem. */
function isPlaceholderFromAddress(address: string): boolean {
  const a = String(address || '').trim().toLowerCase();
  return !!a && (/\.example$/.test(a) || /@(.+\.)?example\.(com|org|net)$/.test(a));
}
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** How often contacts are asked to confirm their details, in the words a
 *  communications officer uses. The stored value is a number of months, which
 *  is what `update_prompt_months` means and what the server clamps to 1 to 60. */
const CONFIRM_EVERY: { months: number; label: string }[] = [
  { months: 6, label: 'Every 6 months' },
  { months: 12, label: 'Once a year' },
  { months: 18, label: 'Every 18 months' },
  { months: 24, label: 'Every 2 years' },
  { months: 36, label: 'Every 3 years' },
  { months: 60, label: 'Every 5 years' },
];

/**
 * What a council must have in place before it can go live.
 *
 * Live sending is the one act on this screen that reaches residents, and the
 * two ways it goes wrong are both preventable here: emailing four hundred
 * people from a placeholder address nobody can reply to, and a text message
 * with no sender id on it. So the choice is refused with the reasons rather
 * than accepted and regretted.
 */
function liveBlockers(f: CommunitySettings): string[] {
  const out: string[] = [];
  const address = (f.emailFromAddress || '').trim();
  if (!(f.emailFromName || '').trim()) out.push('Give the from name residents will see, usually the council\'s name.');
  if (!EMAIL_SHAPE.test(address)) out.push('Give a from address in the form name@council.nsw.gov.au.');
  else if (isPlaceholderFromAddress(address)) out.push(`The from address is still a placeholder (${address}). Put the council's own address in first.`);
  if (!(f.smsSenderId || '').trim()) out.push('Give an SMS sender id, which is the name a text message appears to come from.');
  return out;
}

function SendingSettings({ canEdit }: { canEdit: boolean }) {
  const [saved, setSaved] = useState<CommunitySettings | null>(null);
  const [f, setF] = useState<CommunitySettings | null>(null);
  const [missing, setMissing] = useState(false);
  const [blocked, setBlocked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const { ask, node: confirmNode } = useConfirm();
  // Real ids, because the workspace's `lbl` style is a styled <label> with no
  // `htmlFor` on it: it looks like a label and names nothing (WCAG 1.3.1, 4.1.2).
  const idName = useId(); const idAddress = useId(); const idSender = useId(); const idMonths = useId();

  useEffect(() => {
    loadSendingSettings().then((s) => {
      if (s) { setSaved(s); setF({ ...s }); } else setMissing(true);
    });
  }, []);

  if (missing) return <div className="lg-err" role="alert">These settings could not be read, so nothing here can be changed yet. Community Engagement keeps one settings row per council: either it has not been created or the request failed.</div>;
  if (!f || !saved) return <div className="lg-text-muted">Loading…</div>;

  const live = f.gatewayMode === 'live';
  const dirty = JSON.stringify(f) !== JSON.stringify(saved);
  const monthsKnown = CONFIRM_EVERY.some((c) => c.months === Number(f.updatePromptMonths));
  const set = (patch: Partial<CommunitySettings>) => { setF({ ...f, ...patch }); setFlash(null); };

  function chooseMode(m: GatewayMode) {
    setFlash(null);
    if (m === 'simulator') { setBlocked([]); set({ gatewayMode: 'simulator' }); return; }
    const stops = liveBlockers(f!);
    setBlocked(stops);
    // The radio does not move while anything is missing. A council that went
    // live carrying the placeholder address would email residents as
    // community@council.example, and there is no un-send.
    if (stops.length) return;
    set({ gatewayMode: 'live' });
  }

  /* The message is announced by the alert region at the top of the screen, but
   * the Save button is at the bottom, so a sighted keyboard user would be told
   * about a problem they cannot see. Sending the caret to the field that has it
   * is what actually shows them where to go (WCAG 3.3.1). */
  const refuse = (message: string, fieldId: string) => {
    setErr(message);
    const el = document.getElementById(fieldId);
    if (el instanceof HTMLElement) el.focus();
  };

  async function save() {
    const form = f!;
    const address = (form.emailFromAddress || '').trim();
    // Checked in both modes, not just for going live: these three columns are
    // NOT NULL with sensible defaults, and a blank saved over one of them is
    // stored as an empty string, which shows up later as an email from nobody.
    if (!(form.emailFromName || '').trim()) { refuse('Give the from name residents will see.', idName); return; }
    if (!EMAIL_SHAPE.test(address)) { refuse('Give a from address in the form name@council.nsw.gov.au.', idAddress); return; }
    if (!(form.smsSenderId || '').trim()) { refuse('Give an SMS sender id.', idSender); return; }
    if (form.gatewayMode === 'live' && saved!.gatewayMode !== 'live') {
      const answer = await ask({
        title: 'Start sending real email to residents?',
        consequence: `From the moment this is saved, an invitation or an attendee notification sent from an event is emailed to the real address on the record, from ${form.emailFromName.trim()} <${address}>. There is no un-send, and an event's audience can run to four figures.\n\n`
          + 'Mail-outs, SMS and reminders do not change: they are written to each contact\'s communications timeline and no provider is called, whichever mode this is in.\n\n'
          + 'An SMS invitation will fail rather than pretend to send, because no SMS provider is configured. That is deliberate, and the failure is written on the invitation.',
        confirmLabel: 'Switch to live sending',
        cancelLabel: 'Stay in simulator',
        danger: true,
      });
      if (answer === null) return;
    }
    setBusy(true); setErr(null);
    try {
      // Every field is sent, so nothing is dropped by editing one of them.
      // saveSettings COALESCEs each column, meaning an omitted field keeps its
      // stored value, but a form that quietly relies on that is a form that
      // cannot clear anything and cannot be reasoned about.
      const next = await api.commSaveSettings({
        emailFromName: form.emailFromName.trim(),
        emailFromAddress: address,
        smsSenderId: form.smsSenderId.trim(),
        gatewayMode: form.gatewayMode,
        updatePromptMonths: form.updatePromptMonths,
      }) as CommunitySettings;
      setSaved({ ...next }); setF({ ...next }); setBlocked([]);
      primeSendingSettings(next);
      setFlash(next.gatewayMode === 'live'
        ? 'Saved. Live sending is on: event invitations now go to real inboxes. Mail-outs and reminders are still recorded on contacts\' timelines only.'
        : 'Saved. This council is in simulator mode, so nothing sent from Community Engagement reaches a resident.');
    } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }

  const radio = (m: GatewayMode, title: string, body: string) => (
    <label key={m} className={`lg-flex lg-gap-2 lg-items-start lg-fs-md lg-community-workspace__sending-settings-label ${(canEdit) ? 'lg-community-workspace__label-i35--v1a' : 'lg-community-workspace__label-i35--v1b'}`}>
      <input type="radio" name="lg-community-gateway" value={m} checked={f.gatewayMode === m} disabled={!canEdit}
        onChange={() => chooseMode(m)} className="lg-mt-1"/>
      <span>
        <span className="lg-block lg-fw-700">{title}</span>
        <span className="lg-block lg-text-muted lg-mt-1 lg-community-workspace__sending-settings-text">{body}</span>
      </span>
    </label>
  );

  return (
    <div>
      <div className="lg-fs-md lg-text-muted lg-mb-3">
        Who Community Engagement email and SMS come from, whether they are actually sent, and how often contacts are asked to confirm their details. These settings are council-wide.
      </div>
      {/* Always in the DOM so the result of a save is announced rather than
          appearing silently under a button somebody has already looked away from. */}
      {flashRegion}
      {/* The error carries the role itself rather than sitting inside a
          permanently mounted wrapper like the confirmation above it. role="alert"
          is the live region that is announced when the element bearing it
          appears, so the wrapper bought nothing here, and every other error
          banner in this file and across the staff app is written this way. One
          shape for a failure, everywhere. */}
      {err && <div className="lg-err" role="alert">{err}</div>}

      <div className="lg-community-workspace__card">
        <fieldset className="lg-m-0 lg-p-0 lg-community-workspace__sending-settings-fieldset">
          <legend className="lg-group-head lg-community-workspace__sending-settings-legend">Sending mode</legend>
          {radio('simulator', 'Simulator (how the system is delivered)',
            'Nothing leaves the council. Every message is written to the contact\'s own communications timeline, so a run can be checked in full, and no email or SMS provider is called.')}
          {radio('live', 'Live sending',
            'Event invitations and attendee notifications are emailed to the real address on the record. Mail-outs, SMS and reminders stay in the simulator whatever this is set to, and an SMS invitation fails rather than pretending, because no SMS provider is configured.')}
        </fieldset>
        {blocked.length > 0 && (
          <div role="alert" className="lg-mt-2 lg-fs-md lg-text-danger lg-community-workspace__sending-settings-box">
            <b>Not ready for live sending.</b> Put this right first, then choose live again:
            <ul className="lg-pl-5 lg-community-workspace__sending-settings-list">{blocked.map((b) => <li key={b}>{b}</li>)}</ul>
          </div>
        )}
        {live && saved.gatewayMode !== 'live' && (
          <div role="status" className="lg-fs-md lg-mt-2 lg-community-workspace__sending-settings-box-2">
            Live sending is not on yet. Save to confirm it, and you will be asked once more first.
          </div>
        )}
      </div>

      <div className="lg-community-workspace__card">
        <div className="lg-group-head">How email and SMS appear</div>
        <label className="lg-label" htmlFor={idName}>From name</label>
        <input id={idName} className="lg-input" value={f.emailFromName || ''} disabled={!canEdit}
          aria-describedby={`${idName}-h`} onChange={(e) => set({ emailFromName: e.target.value })} />
        <div id={`${idName}-h`} className="lg-hint">The name on the email, usually the council's.</div>

        <label className="lg-label lg-mt-3" htmlFor={idAddress}>From address</label>
        <input id={idAddress} type="email" className="lg-input" value={f.emailFromAddress || ''} disabled={!canEdit}
          aria-describedby={`${idAddress}-h`} onChange={(e) => set({ emailFromAddress: e.target.value })} />
        <div id={`${idAddress}-h`} className="lg-hint">Use an address the council actually reads: a reply to a community email goes here.</div>
        {isPlaceholderFromAddress(f.emailFromAddress) && (
          <div role="status" className="lg-mt-2 lg-fs-md lg-community-workspace__sending-settings-box-3">
            <b>This is the placeholder address the system was delivered with.</b> The sender is the first thing a resident sees, and nothing sent to <b>{f.emailFromAddress}</b> can be answered. Live sending is refused until it is changed.
          </div>
        )}

        <label className="lg-label lg-mt-3" htmlFor={idSender}>SMS sender id</label>
        <input id={idSender} className="lg-input" value={f.smsSenderId || ''} disabled={!canEdit} maxLength={11}
          aria-describedby={`${idSender}-h`} onChange={(e) => set({ smsSenderId: e.target.value })} />
        <div id={`${idSender}-h`} className="lg-hint">The name a text message appears to come from. Carriers allow up to 11 letters and numbers, and a recipient cannot reply to one.</div>
      </div>

      <div className="lg-community-workspace__card">
        <div className="lg-group-head">Keeping contact details current</div>
        <label className="lg-label" htmlFor={idMonths}>Ask contacts to confirm their details</label>
        <select id={idMonths} className="lg-input lg-community-workspace__sending-settings-select" value={String(f.updatePromptMonths ?? 12)} disabled={!canEdit}
          aria-describedby={`${idMonths}-h`} onChange={(e) => set({ updatePromptMonths: Number(e.target.value) })}>
          {CONFIRM_EVERY.map((c) => <option key={c.months} value={c.months}>{c.label}</option>)}
          {/* A council may already hold a value nobody would pick from a list,
              set before this screen existed. Dropping it silently on the next
              save would change a rule nobody asked to change. */}
          {!monthsKnown && <option value={f.updatePromptMonths}>{`Every ${f.updatePromptMonths} months (currently set)`}</option>}
        </select>
        <div id={`${idMonths}-h`} className="lg-hint">
          A contact or organisation that has not confirmed anything within this time is flagged as needing an update. They are who the "please confirm your details" prompt goes to, and their record carries the amber "details last confirmed" line until somebody confirms it.
        </div>
      </div>

      <div className="lg-flex lg-gap-2 lg-items-center">
        {/* LEFT DEAD DELIBERATELY: `!dirty` is "nothing has been changed", not a
            required field. There is nothing to name and nowhere to put a cursor —
            the whole settings panel is the thing, and saving it unchanged would
            be a write with no content. */}
        <button className="lg-btn" title="Nothing has been changed yet." disabled={!canEdit || busy || !dirty} onClick={save}>{busy ? 'Saving…' : 'Save settings'}</button>
        {dirty && <span className="lg-fs-md lg-text-muted">Unsaved changes.</span>}
        {!canEdit && <span className="lg-fs-md lg-text-muted">You can read these settings but not change them.</span>}
      </div>
      {confirmNode}
    </div>
  );
}

// Home landing reuses this module dashboard as a tab.
export { Dashboard as CommunityDashboard };
