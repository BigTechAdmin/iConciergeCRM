import { useCallback, useEffect, useState } from 'react';
import { Lead } from './ScreenTabs';
import { gov, govPublic, GovAccess } from './api';
import { BRAND_CHIP, INK, MUT, useFlash } from './ui';
import { useConfirm, useDialogForm, RequiredMark } from './Dialog';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { IntegratedPlanning } from './IntegratedPlanning';
import { DataGrid, EmptyStateLink, GridAction, GridCol, emptyState } from './DataGrid';
import { Drawer } from './Drawer';
import { CustomerTypeahead, type CustomerPick } from './CustomerTypeahead';
import { ReportEditor, NewReportDrawer } from './GovernanceReport';
import { AgendaCompiler, RunningSheet } from './GovernanceMeeting';
import { MinutesScreen } from './GovernanceMinutes';
import { ElectionsPanel } from './Elections';
import {
  Chip, ConfidentialChip, DANGER, DANGER_BG, ErrorLine, Fact, NEUTRAL_BG, OK, OK_BG, Panel,
  StatusChip, WARN, WARN_BG, ageOf, committeeFit, errText, fmtDate, fmtDateTime, money,
} from './GovernanceChrome';
import { CappedRegisterNotice, countRead, countUnavailable, isCapped, COUNT_UNREAD, type CountState } from './CappedRegisterNotice';
import { DateInput } from './DateInput';
import './styles/screens/batch6.css';
import { PublicSpeakers } from './ResidentDealings';

/* ===========================================================================
 * COUNCIL MEETING MANAGEMENT — the module's registers, and the way in.
 *
 * Seven registers, and the LAST of them is a different kind of thing from the
 * other six. Reports, Meetings, Actions, Interests, Elected members and
 * Committees are staff registers reading /api/governance behind a permission.
 * "Public record"
 * reads the anonymous portal endpoints and nothing else — the same responses a
 * ratepayer gets, built from the public SQL views — so a governance officer can
 * see exactly what the council has published without having to take anybody's
 * word for what the split did. That is why it calls `govPublic` and never
 * `gov`: a screen that could reach a staff route is a screen one prop away from
 * showing a closed-session item as though it were public.
 *
 * Every register is a DataGrid, so the column-filter row is the search on all
 * seven, as it is everywhere else in the product. The two registers whose data
 * the server caps (reports at 500 rows, decisions at 200) are `serverFiltered`
 * and wire those cells to the query, because filtering a capped page in the
 * browser reports "nothing matches" about records that do.
 * ========================================================================= */

export const GOVERNANCE_TABS = [
  { key: 'reports', label: 'Reports to Council' },
  { key: 'meetings', label: 'Meetings & Agendas' },
  { key: 'actions', label: 'Actions Arising' },
  { key: 'interests', label: 'Interest Register' },
  { key: 'councillors', label: 'Elected Members' },
  /* Beside Elected Members on purpose: a committee's membership is a fact about
     the elected body, and it is the ONE register in this product that decides who
     may read a closed session. See CommitteeRegister below. */
  { key: 'committees', label: 'Committees' },
  { key: 'public', label: 'Public Record' },
  /* The owners and occupiers roll, eligibility claims and nominations (M06 WP01.31). */
  { key: 'elections', label: 'Elections' },
  /* Registrations to address a public meeting, from the resident app (21c). */
  { key: 'speakers', label: 'Public Speakers' },
  /* The CSP, Delivery Program and Operational Plan with their measures and
     six-monthly progress (13c, ML-26). It has its own title bar. */
  { key: 'ipr', label: 'Integrated Planning & Reporting' },
];

const NO_ACCESS: GovAccess = {
  view: false, edit: false, delete: false, review: false, authorise: false,
  lateItem: false, meeting: false, publish: false, confidential: false,
};

export function GovernanceWorkspace({ tab = 'reports', canConfig = false }: { tab?: string; canConfig?: boolean }) {
  const [view, setView] = useState(tab);
  // What this officer may do, ASKED OF THE SERVER — never derived from a copy
  // of the permission rules over here. Until the answer arrives nothing extra
  // is offered, so a slow reply hides buttons rather than showing ones that
  // would be refused.
  const [access, setAccess] = useState<GovAccess>(NO_ACCESS);
  const [openReport, setOpenReport] = useState<string | null>(null);
  const [openAgenda, setOpenAgenda] = useState<string | null>(null);
  const [running, setRunning] = useState<string | null>(null);
  const [openMinutes, setOpenMinutes] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  /* Was a private state on a SEVEN second setTimeout, the longest of the six
     durations this product held for the same kind of sentence, drawn through a
     `<Banner>` that returned null until it had something to say — so a screen
     reader was given a region and its text in one commit and announced neither.
     One duration, one region mounted before there is a message, cleared on
     unmount. See useFlash in ui.ts. */
  const { setFlash, flashRegion } = useFlash();
  const flash = (t: string) => setFlash(t);

  /* DELIBERATE fallback: a failed permissions read falls to NO_ACCESS, which
     hides actions rather than offering ones the server would refuse. It is the
     safe direction, and nothing here is written from it. */
  useEffect(() => { gov.myAccess().then(setAccess).catch(() => setAccess(NO_ACCESS)); }, []);
  useEffect(() => { setView(tab); }, [tab]);

  const label = (GOVERNANCE_TABS.find((t) => t.key === view) || GOVERNANCE_TABS[0]).label;
  const bump = () => setReloadKey((k) => k + 1);

  if (view === 'ipr') return <IntegratedPlanning canEdit={!!access.plan} />;
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Council Meetings', label)} />
      <div className="lg-p-5 lg-governance-workspace__panel">
        {flashRegion}
        {view === 'reports' && <ReportsRegister key={reloadKey} access={access} onOpen={setOpenReport} onCreate={() => setCreating(true)} />}
        {view === 'meetings' && <MeetingsRegister key={reloadKey} access={access} onAgenda={setOpenAgenda} onRun={setRunning} onMinutes={setOpenMinutes} />}
        {view === 'actions' && <ActionsRegister key={reloadKey} access={access} onFlash={flash} />}
        {view === 'interests' && <InterestRegister key={reloadKey} />}
        {view === 'councillors' && <CouncillorRegister key={reloadKey} access={access} onFlash={flash} />}
        {view === 'committees' && <CommitteeRegister key={reloadKey} access={access} onFlash={flash} />}
        {view === 'public' && <PublicRecord key={reloadKey} />}
        {view === 'elections' && <ElectionsPanel key={reloadKey} canEdit={access.edit} />}
        {view === 'speakers' && <PublicSpeakers key={reloadKey} canEdit={!!access.meeting} canConfig={canConfig} />}
      </div>

      {creating && <NewReportDrawer onClose={() => setCreating(false)}
        onCreated={(id) => { setCreating(false); bump(); setOpenReport(id); flash('Report created from the template. Its sections are yours to fill in.'); }} />}
      {openReport && <ReportEditor id={openReport} access={access} onClose={() => { setOpenReport(null); bump(); }}
        onChanged={bump} onOpenMeeting={(mid) => { setOpenReport(null); setOpenAgenda(mid); }} />}
      {openAgenda && <AgendaCompiler meetingId={openAgenda} access={access} onClose={() => { setOpenAgenda(null); bump(); }}
        onOpenReport={(rid) => { setOpenAgenda(null); setOpenReport(rid); }}
        onRunMeeting={(mid) => { setOpenAgenda(null); setRunning(mid); }}
        onOpenMinutes={(mid) => { setOpenAgenda(null); setOpenMinutes(mid); }} />}
      {running && <RunningSheet meetingId={running} access={access} onClose={() => { setRunning(null); bump(); }}
        onOpenMinutes={(mid) => { setRunning(null); setOpenMinutes(mid); }} />}
      {openMinutes && <MinutesScreen meetingId={openMinutes} access={access} onClose={() => { setOpenMinutes(null); bump(); }} />}
    </div>
  );
}


// ===========================================================================
//  Reports to Council — the register an author lives in
// ===========================================================================
function ReportsRegister({ access, onOpen, onCreate }: { access: GovAccess; onOpen: (id: string) => void; onCreate: () => void }) {
  const [rows, setRows] = useState<any[]>([]);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [meetingId, setMeetingId] = useState('');
  const [mine, setMine] = useState(false);
  const [meetings, setMeetings] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  /* TWO FETCHES, TWO FAILURES. The banner above the grid was showing whichever
     of these went wrong last, and the grid itself was showing neither. They are
     not interchangeable: "the meeting filter is empty" is a narrowed search, and
     "the reports could not be read" is an empty register. The grid is told only
     about the fetch that fills it, so it never puts the filter's failure where
     its own rows should be. */
  const [rowsErr, setRowsErr] = useState<string | null>(null);

  // Swallowed: the meetings fill the "for which meeting" filter. An empty list
  // reads as a council with no meetings rather than a filter that cannot load.
  useEffect(() => { gov.meetings().then(setMeetings).catch((e) => setErr(`The meetings could not be loaded, so the meeting filter is empty. ${errText(e)}`)); }, []);
  // Every cell applies as you change it — the 300ms debounce is what makes the
  // free-text one affordable, and it is the same shape Event Search uses.
  useEffect(() => {
    setBusy(true);
    const h = setTimeout(() => {
      gov.reports({ q: q.trim() || undefined, status: status || undefined, meetingId: meetingId || undefined, mine: mine ? 1 : undefined })
        .then((r) => { setRows(r); setRowsErr(null); })
        .catch((e) => { setRows([]); setRowsErr(errText(e)); })
        .finally(() => setBusy(false));
    }, 300);
    return () => clearTimeout(h);
  }, [q, status, meetingId, mine]);
  /* THIS GRID IS ALREADY `serverFiltered`, so the four cells above search the
     database and not the page. What was still silent is the 500 the server itself
     returns: a search that matches 900 reports came back as 500 with nothing
     saying so, and the ORDER is `updated_at DESC`, so the 400 that fell off were
     the SETTLED ones - the report nobody has touched since it went to a meeting
     two years ago, which is exactly the report somebody is asking about when they
     want to know what the council resolved and why.
     The count is issued with the same four filters and debounced with them, so the
     heading and the rows always describe the same search. It is a bare count over
     one table (see report.service.ts), which is why it is affordable on a filter
     change rather than only on open. */
  const [count, setCount] = useState<CountState>(null);
  useEffect(() => {
    const h = setTimeout(() => {
      gov.reportsCount({ q: q.trim() || undefined, status: status || undefined, meetingId: meetingId || undefined, mine: mine ? 1 : undefined })
        .then(setCount).catch(() => setCount(countUnavailable()));
    }, 300);
    return () => clearTimeout(h);
  }, [q, status, meetingId, mine]);

  const columns: GridCol[] = [
    {
      key: 'title', label: 'Report', value: (r) => `${r.reference} ${r.title}`,
      render: (r) => (
        <div>
          <b>{r.title}</b>
          <div className="lg-fs-sm lg-text-muted">{r.reference} · {r.authorName}{r.authorPosition ? `, ${r.authorPosition}` : ''}{r.directorate ? ` · ${r.directorate}` : ''}</div>
        </div>
      ),
      filterCell: (
        <input aria-label="Search reports by title or reference" placeholder="Title or reference…" className="lg-filter-input lg-fs-md lg-governance-workspace__reports-register-input"
          value={q} onChange={(e) => setQ(e.target.value)} />
      ),
    },
    {
      key: 'status', label: 'Where it is', width: 240, value: (r) => r.status,
      // §3.4, in the register: the status AND who it is sitting with, so the
      // author's question is answered without opening anything.
      render: (r) => (
        <div>
          <StatusChip status={r.status} />
          {r.waitingOn && <div className="lg-fs-sm lg-text-muted lg-mt-1">with {r.waitingOn.name.toLowerCase()}{r.updatedAt ? ` · ${ageOf(r.updatedAt)}` : ''}</div>}
        </div>
      ),
      filterCell: (
        <select aria-label="Filter by workflow status" className="lg-filter-input lg-cell-ctl lg-cell-ctl--w230" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Any status</option>
          {['draft', 'in_review', 'awaiting_authorisation', 'changes_requested', 'authorised', 'ready_for_agenda', 'on_agenda', 'resolved', 'withdrawn']
            .map((s) => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}
        </select>
      ),
    },
    {
      key: 'meetingTitle', label: 'Meeting', width: 240, value: (r) => r.meetingTitle || '',
      render: (r) => r.meetingTitle
        ? <div><div className="lg-fs-md">{r.meetingTitle}</div><div className="lg-fs-sm lg-text-muted">{fmtDate(r.meetingDate)}</div></div>
        : <span className="lg-empty">Not tagged</span>,
      filterCell: (
        <select aria-label="Filter by meeting" className="lg-filter-input lg-cell-ctl lg-cell-ctl--w230" value={meetingId} onChange={(e) => setMeetingId(e.target.value)}>
          <option value="">Any meeting</option>
          {meetings.map((m) => <option key={m.id} value={m.id}>{m.title}</option>)}
        </select>
      ),
    },
    {
      key: 'cutoffAt', label: 'Business paper closes', width: 190, value: (r) => r.cutoffAt || '',
      render: (r) => {
        if (!r.cutoffAt) return <span className="lg-empty">—</span>;
        const passed = Date.now() > new Date(r.cutoffAt).getTime();
        const placed = r.status === 'on_agenda' || r.status === 'resolved';
        return (
          <div className="lg-fs-md">
            {fmtDateTime(r.cutoffAt)}
            {r.hasLateException
              ? <div><Chip text="Late-item exception" fg={WARN} bg={WARN_BG} /></div>
              : passed && !placed ? <div><Chip text="Closed — needs an exception" fg={DANGER} bg={DANGER_BG} /></div> : null}
          </div>
        );
      },
    },
    {
      key: 'isConfidential', label: 'Confidential', width: 130, value: (r) => (r.isConfidential ? 'Confidential' : ''),
      render: (r) => r.isConfidential
        ? (r.mayOpenConfidential ? <ConfidentialChip small /> : <Chip text="Confidential — not yours to open" fg={DANGER} bg={DANGER_BG} />)
        : <span className="lg-empty">Public</span>,
    },
    { key: 'financialImpact', label: 'Financial impact', width: 140, align: 'right', defaultHidden: true, value: (r) => r.financialImpact || '', render: (r) => money(r.financialImpact) },
    { key: 'currentVersion', label: 'Version', width: 90, align: 'right', defaultHidden: true, value: (r) => String(r.currentVersion) },
    { key: 'updatedAt', label: 'Last moved', width: 150, defaultHidden: true, value: (r) => r.updatedAt, render: (r) => fmtDateTime(r.updatedAt) },
  ];

  const actions: GridAction[] = [{ label: 'Open the report', onClick: (r) => onOpen(r.id) }];

  return (
    <>
      <ErrorLine error={err} onDismiss={() => setErr(null)} />
      {/* The filter row here DOES search the database, so the advice is the one
          place where this notice can say "use the cells above" and mean it. */}
      <CappedRegisterNotice shown={rows.length} count={count} noun="reports"
        advice={<>Unlike most registers, the filters on the row below run in the database, so narrowing by <b>status</b>, by <b>meeting</b>, or by typing a title or reference does search every report. These rows are the most recently changed, so a settled report from an earlier year is the one most likely to be missing until you narrow.</>} />
      <DataGrid gridId="gov:reports" columns={columns} rows={rows} error={rowsErr} actions={actions} serverFiltered
        onRowClick={(r) => onOpen(r.id)} empty={emptyState('No reports yet.', 'A report is the paper an officer writes for the council to decide on. Officers start them here; once approved, a report becomes an item on a meeting agenda.')}
        createLabel={access.edit ? 'New report' : undefined} onCreate={access.edit ? onCreate : undefined}
        toolbarExtra={<>
          <label className="lg-inline-flex lg-items-center lg-gap-2 lg-fs-md lg-text-muted lg-fw-600 lg-pointer lg-nowrap">
            <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> Only mine
          </label>
          <span role="status" className="lg-fs-md lg-text-muted">{busy ? 'Searching…' : `${rows.length} report${rows.length === 1 ? '' : 's'}`}</span>
        </>} />
    </>
  );
}


// ===========================================================================
//  Meetings & agendas
// ===========================================================================
function MeetingsRegister({ access, onAgenda, onRun, onMinutes }: {
  access: GovAccess; onAgenda: (id: string) => void; onRun: (id: string) => void; onMinutes: (id: string) => void;
}) {
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const load = useCallback(() => { gov.meetings().then((r) => { setRows(r); setErr(null); }).catch((e) => { setRows([]); setErr(errText(e)); }); }, []);
  /* The register returns 300 meetings ordered by date DESC and the grid filters
     THOSE in the browser. At thirty or forty meetings a year that is seven or eight
     years, which is two council terms: unreachable in a pilot, unavoidable in a
     long-lived deployment, and by the time it is reached this register IS the
     council's meeting history rather than its calendar. */
  const [count, setCount] = useState<CountState>(null);
  useEffect(() => { load(); gov.meetingsCount().then(setCount).catch(() => setCount(countUnavailable())); }, [load]);

  const columns: GridCol[] = [
    {
      key: 'title', label: 'Meeting', value: (r) => `${r.reference} ${r.title}`,
      render: (r) => <div><b>{r.title}</b><div className="lg-fs-sm lg-text-muted">{r.reference} · {r.meetingTypeName} · {r.location || 'venue not set'}</div></div>,
    },
    /* WHICH BODY IS MEETING. Until committees existed the product could not say
       it, and it is the first thing an officer needs to know about a meeting,
       because it is what decides who may read the closed session: a committee's
       members, plus the Mayor where she is ex officio — or, for a meeting of the
       whole council, every serving councillor. */
    {
      key: 'committeeName', label: 'Body meeting', width: 200, value: (r) => r.committeeName || 'Whole council',
      render: (r) => r.committeeName
        ? <div className="lg-fs-md">{r.committeeName}<div className="lg-text-muted">its members read the closed session</div></div>
        : <div className="lg-fs-md lg-text-muted">The whole council</div>,
    },
    { key: 'meetingDate', label: 'Date', width: 140, value: (r) => r.meetingDate, render: (r) => <div>{fmtDate(r.meetingDate)}<div className="lg-fs-sm lg-text-muted">{r.startTime}</div></div> },
    {
      key: 'status', label: 'Stage', width: 170, value: (r) => r.status,
      render: (r) => <Chip text={String(r.status).replace(/_/g, ' ')} fg={INK} bg={BRAND_CHIP} />,
    },
    {
      key: 'itemCount', label: 'Agenda', width: 190, align: 'left', value: (r) => String(r.itemCount),
      render: (r) => (
        <div className="lg-fs-md">
          {r.itemCount} item{r.itemCount === 1 ? '' : 's'}
          {r.confidentialItemCount ? <> · <span className="lg-governance-workspace__meetings-register-text">{r.confidentialItemCount} confidential</span></> : null}
          <div className="lg-text-muted">{r.reportCount} report{r.reportCount === 1 ? '' : 's'} tagged</div>
        </div>
      ),
    },
    {
      key: 'businessPaperCutoffAt', label: 'Paper closes', width: 170, value: (r) => r.businessPaperCutoffAt || '',
      render: (r) => {
        if (!r.businessPaperCutoffAt) return <span className="lg-empty">—</span>;
        const passed = Date.now() > new Date(r.businessPaperCutoffAt).getTime();
        return <span className={`lg-fs-md ${(passed) ? 'lg-governance-workspace__span-i1--v1a' : 'lg-governance-workspace__span-i1--v1b'}`}>{fmtDateTime(r.businessPaperCutoffAt)}{passed ? ' — closed' : ''}</span>;
      },
    },
    {
      key: 'published', label: 'Published', width: 190, value: (r) => `${r.agendaPublishedAt ? 'agenda' : ''} ${r.minutesPublishedAt ? 'minutes' : ''}`,
      render: (r) => (
        <div className="lg-fs-md">
          {r.agendaPublishedAt ? <div>Agenda {fmtDate(r.agendaPublishedAt)}</div> : <div className="lg-text-muted">Agenda not published</div>}
          {r.minutesPublishedAt ? <div>Minutes {fmtDate(r.minutesPublishedAt)}</div> : null}
          {r.minutesConfirmedAt ? <div className="lg-governance-workspace__meetings-register-block">Confirmed {fmtDate(r.minutesConfirmedAt)}</div> : null}
        </div>
      ),
    },
    { key: 'quorumRequired', label: 'Quorum', width: 90, align: 'right', defaultHidden: true, value: (r) => String(r.quorumRequired ?? '') },
    { key: 'noticeGivenAt', label: 'Notice given', width: 140, defaultHidden: true, value: (r) => r.noticeGivenAt || '', render: (r) => r.noticeGivenAt ? fmtDate(r.noticeGivenAt) : 'not given' },
  ];

  const actions: GridAction[] = [
    { label: 'Agenda and business paper', onClick: (r) => onAgenda(r.id) },
    { label: 'Running sheet (live meeting)', onClick: (r) => onRun(r.id), hide: () => !access.meeting },
    { label: 'Minutes and actions', onClick: (r) => onMinutes(r.id), hide: () => !access.meeting },
  ];

  return (
    <>
      <ErrorLine error={err} onDismiss={() => setErr(null)} />
      <CappedRegisterNotice shown={rows.length} count={count} noun="meetings"
        advice={<>These are the most recent, so the meetings that are missing are the oldest. What was resolved at an older meeting is still reachable through <b>Public record</b>, which searches the published decisions in the database, and through the report itself in the <b>Reports</b> register.</>} />
      <DataGrid gridId="gov:meetings" columns={columns} rows={rows} error={err} actions={actions} onRowClick={(r) => onAgenda(r.id)}
        empty={emptyState('No meetings in the calendar.', 'A meeting is an ordinary or extraordinary council meeting with its agenda, its business paper and its minutes. Schedule one and reports can then be put on it.')}
        createLabel={access.edit ? 'New meeting' : undefined} onCreate={access.edit ? () => setCreating(true) : undefined} />
      {creating && <NewMeetingDrawer onClose={() => setCreating(false)} onCreated={() => { setCreating(false); load(); }} />}
    </>
  );
}

function NewMeetingDrawer({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [types, setTypes] = useState<any[]>([]);
  const [councillors, setCouncillors] = useState<any[]>([]);
  const [committees, setCommittees] = useState<any[]>([]);
  const [form, setForm] = useState<any>({ title: '', meetingDate: '', startTime: '18:00', location: '', meetingTypeId: '', chairCouncillorId: '', committeeId: '' });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const meetingForm = useDialogForm();
  useEffect(() => {
    /* All three swallowed on the form that CREATES a meeting. With no types the
       meeting type is left empty, with no councillors no chair can be named, and
       with no committees a committee meeting cannot be told which body it
       belongs to — and all three read as a council that has set nothing up. */
    gov.meetingTypes().then((t) => { setTypes(t); setForm((f: any) => ({ ...f, meetingTypeId: t[0]?.id || '' })); }).catch((e) => setErr(`The meeting types could not be loaded, so no type can be chosen. ${errText(e)}`));
    gov.councillors().then(setCouncillors).catch((e) => setErr(`The councillors could not be loaded, so no chair can be chosen. ${errText(e)}`));
    /* Active committees only: the server refuses a meeting of a committee the
       council has wound up, so offering one would be offering a refusal. */
    gov.committees().then(setCommittees).catch((e) => setErr(`The committees could not be loaded, so a committee meeting cannot be told which committee it is a meeting of. ${errText(e)}`));
  }, []);
  const set = (k: string, v: any) => setForm((f: any) => ({ ...f, [k]: v }));
  const category = types.find((t) => t.id === form.meetingTypeId)?.category;
  const fit = committeeFit(category);
  /* The type decides whether the question applies, so changing the type clears
     an answer that no longer does. Otherwise picking Committee Meeting, choosing
     a committee, then changing to Ordinary posts a committee the server refuses,
     with the picker no longer on screen to explain it. */
  const setType = (id: string) => {
    const next = committeeFit(types.find((t) => t.id === id)?.category);
    setForm((f: any) => ({ ...f, meetingTypeId: id, committeeId: next === 'never' ? '' : f.committeeId }));
  };
  return (
    <Drawer title="New meeting" onClose={onClose} width={580}
      footer={<>
        <button type="button" className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        {meetingForm.whyDisabled}
        <button {...meetingForm.saveButton(async () => {
          setBusy(true); setErr(null);
          try {
            await gov.createMeeting({ ...form, committeeId: fit === 'never' ? undefined : (form.committeeId || undefined) });
            onCreated();
          } catch (e: any) { setErr(errText(e)); }
          finally { setBusy(false); }
        }, { busy })} className="lg-btn">Create the meeting</button>
      </>}>
      <ErrorLine error={err} onDismiss={() => setErr(null)} />
      {meetingForm.banner}
      {meetingForm.requiredLegend}
      <div className="lg-field">
        <label className="lg-label" htmlFor="nm-type">Kind of meeting</label>
        <select id="nm-type" value={form.meetingTypeId} onChange={(e) => setType(e.target.value)} className="lg-input">
          {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        {fit === 'never' && category && (
          <div className="lg-hint">
            A meeting of this kind is a meeting of the <b>whole council</b>, so it does not belong to a committee and
            every serving councillor may read its closed session. Choose a committee meeting to hold one for a committee.
          </div>
        )}
      </div>
      {fit === 'required' && (
        <div className="lg-field">
          <label className="lg-label" htmlFor={meetingForm.id('committeeId')}>Which committee<RequiredMark /></label>
          <select {...meetingForm.require('committeeId', 'Which committee', form.committeeId)} value={form.committeeId}
            onChange={(e) => set('committeeId', e.target.value)} className="lg-input">
            <option value="">Choose the committee…</option>
            {committees.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <div className="lg-hint">
            A committee meeting has to say which committee it is a meeting of: that is what decides who may read its
            confidential papers. Only the members of that committee are entitled to its closed session, plus the Mayor
            where she is an ex officio member. Without a committee, every serving councillor would be entitled to it.
          </div>
        </div>
      )}
      {fit === 'optional' && (
        <div className="lg-field">
          <label className="lg-label" htmlFor="nm-cttee">Which committee, if this is a meeting of one</label>
          <select id="nm-cttee" value={form.committeeId} onChange={(e) => set('committeeId', e.target.value)} className="lg-input">
            <option value="">The whole council</option>
            {committees.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <div className="lg-hint">
            An extraordinary meeting can be either, which is why this is a choice rather than a requirement. Left as{' '}
            <b>the whole council</b>, every serving councillor may read its closed session; named as a committee's, only
            that committee's members may, plus the Mayor where she is an ex officio member.
          </div>
        </div>
      )}
      <div className="lg-field">
        <label className="lg-label" htmlFor={meetingForm.id('title')}>Title<RequiredMark /></label>
        <input {...meetingForm.require('title', 'Title', form.title)} value={form.title} onChange={(e) => set('title', e.target.value)} className="lg-input" />
      </div>
      <div className="lg-field">
        <label className="lg-label" htmlFor={meetingForm.id('meetingDate')}>Date<RequiredMark /></label>
        <DateInput {...meetingForm.require('meetingDate', 'Date', form.meetingDate)} type="date" value={form.meetingDate} onChange={(e) => set('meetingDate', e.target.value)} className="lg-input" />
        <div className="lg-hint">Every statutory deadline — notice, business-paper cut-off, agenda publication and the minutes — is computed from this date in business days against your council's own holiday register, and stamped on the meeting.</div>
      </div>
      <div className="lg-field">
        <label className="lg-label" htmlFor="nm-time">Start time</label>
        <input id="nm-time" type="time" value={form.startTime} onChange={(e) => set('startTime', e.target.value)} className="lg-input" />
      </div>
      <div className="lg-field">
        <label className="lg-label" htmlFor="nm-loc">Where</label>
        <input id="nm-loc" value={form.location} onChange={(e) => set('location', e.target.value)} className="lg-input" />
      </div>
      <div className="lg-field">
        <label className="lg-label" htmlFor="nm-chair">Chair</label>
        <select id="nm-chair" value={form.chairCouncillorId} onChange={(e) => set('chairCouncillorId', e.target.value)} className="lg-input">
          <option value="">Not set</option>
          {councillors.map((c) => <option key={c.id} value={c.id}>{c.fullName}{c.isMayor ? ' (Mayor)' : ''}</option>)}
        </select>
      </div>
    </Drawer>
  );
}

// ===========================================================================
//  Actions arising (§9)
// ===========================================================================
function ActionsRegister({ access, onFlash }: { access: GovAccess; onFlash: (m: string) => void }) {
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [onlyMine, setOnlyMine] = useState(false);
  /* The register returns 500 actions with open work sorted first, so what fell off
     the end was the completed history rather than the live work. That is the better
     half to lose, but it still means the register silently stopped being able to
     answer "what did we resolve to do, and did we do it", which is what the council
     asks it once a quarter.
     The overdue figure comes back counted over the whole set. It is the number that
     goes into that report, and an overdue count taken from the visible 500 can only
     understate it: the council would be told its follow-up is in better shape than
     it is.
     The count follows the "Only mine" tick through the MATCHING endpoint, not
     through a parameter: "only mine" resolves the officer's employee id from the
     signed-in user on the server, so asking the general count endpoint would put a
     number for every officer's actions above a list of one officer's.
     The count is inside `load`, not beside it, because `load` is what every "mark
     in progress" and "mark completed" calls: an overdue figure that survived those
     unchanged would be a stale number in the one place staleness matters. */
  const [count, setCount] = useState<CountState<{ overdue: number }>>(null);
  const load = useCallback(() => {
    (onlyMine ? gov.myActions() : gov.actions()).then((r) => { setRows(r); setErr(null); }).catch((e) => { setRows([]); setErr(errText(e)); });
    (onlyMine ? gov.myActionsCount() : gov.actionsCount()).then(setCount).catch(() => setCount(countUnavailable()));
  }, [onlyMine]);
  useEffect(() => { load(); }, [load]);
  const read = countRead(count);

  const columns: GridCol[] = [
    {
      key: 'title', label: 'Action', value: (r) => `${r.reference} ${r.title}`,
      render: (r) => <div><b>{r.title}</b><div className="lg-fs-sm lg-text-muted">{r.reference} · resolution {r.resolutionNo} · item {r.itemNo}</div></div>,
    },
    { key: 'assignedTo', label: 'Responsible officer', width: 200, value: (r) => r.assignedTo, render: (r) => <div>{r.assignedTo}<div className="lg-fs-sm lg-text-muted">{r.assignedPosition}</div></div> },
    { key: 'meetingTitle', label: 'From', width: 220, value: (r) => r.meetingTitle, render: (r) => <div className="lg-fs-md">{r.meetingTitle}<div className="lg-text-muted">{fmtDate(r.meetingDate)}</div></div> },
    {
      key: 'dueDate', label: 'Due', width: 130, value: (r) => r.dueDate || '',
      render: (r) => r.dueDate ? <span className={`${(r.isOverdue) ? 'lg-governance-workspace__span-i2--v1a' : 'lg-governance-workspace__span-i2--v1b'}`}>{fmtDate(r.dueDate)}</span> : <span className="lg-empty">—</span>,
    },
    {
      key: 'status', label: 'Status', width: 150, value: (r) => r.status,
      render: (r) => <Chip text={String(r.status).replace(/_/g, ' ')}
        fg={r.status === 'completed' ? OK : r.isOverdue ? DANGER : INK}
        bg={r.status === 'completed' ? OK_BG : r.isOverdue ? DANGER_BG : BRAND_CHIP} />,
    },
    {
      key: 'links', label: 'Linked to', width: 170, value: (r) => (r.links || []).map((l: any) => l.entityCode).join(' '),
      render: (r) => r.links?.length
        ? <span className="lg-fs-sm">{r.links.map((l: any) => String(l.entityCode).replace(/_/g, ' ')).join(', ')}</span>
        : <span className="lg-empty">—</span>,
    },
  ];
  const actions: GridAction[] = access.meeting ? [
    { label: 'Mark in progress', onClick: (r) => gov.updateAction(r.id, { status: 'in_progress' }).then(() => { load(); onFlash(`${r.reference} marked in progress.`); }) },
    { label: 'Mark completed', onClick: (r) => gov.updateAction(r.id, { status: 'completed' }).then(() => { load(); onFlash(`${r.reference} completed.`); }) },
  ] : [];

  return (
    <>
      <ErrorLine error={err} onDismiss={() => setErr(null)} />
      <div className="lg-p-4 lg-mb-4 lg-governance-workspace__actions-register-card">
        Every carried resolution raises an action against a real staff profile, so it appears in that officer's workload beside their cases and service requests — a decision nobody is delivering cannot quietly happen.
        {/* Added because the absence of a create button is the first thing
            somebody notices, and "it is raised by the minutes" is the answer.
            An action typed in here would be one with no resolution behind it,
            which is the one thing this register exists to make impossible. */}
        {' '}They are raised <b>by the minutes</b>, when a resolution is carried, and cannot be added here: an action with
        no resolution behind it is the thing this register exists to rule out. Mark one in progress or completed from the
        cog at the end of its row.
      </div>
      {isCapped(count, rows.length) && (
        <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3 lg-fs-md lg-text-ink">
          {/* Both ride on the count. An overdue figure of nothing, printed
              because the count endpoint failed, is the number that goes into a
              report to the council — so it says it could not be read instead. */}
          <span>Actions raised: <b>{read ? read.total.toLocaleString('en-AU') : COUNT_UNREAD}</b></span>
          <span>Overdue: <b className={`${(read && read.overdue > 0) ? 'lg-governance-workspace__b-i3--v1a' : ''}`}>{read ? read.overdue.toLocaleString('en-AU') : COUNT_UNREAD}</b></span>
        </div>
      )}
      <CappedRegisterNotice shown={rows.length} count={count} noun="actions"
        advice={<>{read ? 'The overdue figure above is counted across every action, so it is the right number for a report to the council. ' : 'Do not take an overdue figure off this page for a report to the council until the count reads. '}Open work is sorted first, so what is missing from this page is completed history rather than live work. <b>Only mine</b> below refetches from the database, and an action on an older resolution is reachable from that meeting's minutes.</>} />
      <DataGrid gridId="gov:actions" columns={columns} rows={rows} error={err} actions={actions} empty={emptyState('No actions arising.',
          'An action is raised by the minutes when a resolution is carried, and is assigned to a named officer so a decision nobody is delivering cannot quietly happen. They appear here as meetings are minuted.')}
        toolbarExtra={<label className="lg-inline-flex lg-items-center lg-gap-2 lg-fs-md lg-text-muted lg-fw-600 lg-pointer lg-nowrap"><input type="checkbox" checked={onlyMine} onChange={(e) => setOnlyMine(e.target.checked)} /> Only mine</label>} />
    </>
  );
}

// ===========================================================================
//  The interest register (§11)
// ===========================================================================
function InterestRegister() {
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  /* The register returns 1,000 declarations ordered by meeting date DESC, so the
     ones dropped are the OLDEST - and the question asked of an interest register is
     almost always historical: whether a councillor declared an interest in a matter
     that has come back years later. Ten councillors declaring on two or three items
     a meeting is several hundred a year, so one council term reaches 1,000 and every
     term before it goes dark. Answering "there is no declaration" out of a register
     that stops at the thousandth most recent is how a council tells an investigator
     something untrue in good faith. */
  const [count, setCount] = useState<CountState>(null);
  useEffect(() => {
    gov.interestRegister().then((r) => { setRows(r); setErr(null); }).catch((e) => { setRows([]); setErr(errText(e)); });
    gov.interestRegisterCount().then(setCount).catch(() => setCount(countUnavailable()));
  }, []);
  const columns: GridCol[] = [
    { key: 'councillorName', label: 'Councillor', value: (r) => r.councillorName, render: (r) => <div><b>{r.councillorName}</b><div className="lg-fs-sm lg-text-muted">{r.ward}</div></div> },
    { key: 'meetingTitle', label: 'Meeting', width: 230, value: (r) => r.meetingTitle, render: (r) => <div className="lg-fs-md">{r.meetingTitle}<div className="lg-text-muted">{fmtDate(r.meetingDate)}</div></div> },
    { key: 'itemTitle', label: 'Item', width: 240, value: (r) => `${r.itemNo || ''} ${r.itemTitle || ''}`, render: (r) => r.itemTitle ? <span className="lg-fs-md">{r.itemNo} — {r.itemTitle}</span> : <span className="lg-empty">the meeting generally</span> },
    { key: 'interestKind', label: 'Kind', width: 190, value: (r) => r.interestKind, render: (r) => <Chip text={String(r.interestKind).replace(/_/g, ' ')} fg={INK} bg={BRAND_CHIP} /> },
    { key: 'nature', label: 'Nature of the interest', value: (r) => r.nature },
    {
      key: 'actionTaken', label: 'What they did', width: 190, value: (r) => r.actionTaken,
      render: (r) => <span className="lg-fs-md">{r.actionTaken === 'left_chamber' ? 'Left the chamber' : r.actionTaken === 'did_not_vote' ? 'Took no part in the vote' : 'Remained'}</span>,
    },
    { key: 'declaredAt', label: 'Declared', width: 160, defaultHidden: true, value: (r) => r.declaredAt, render: (r) => fmtDateTime(r.declaredAt) },
  ];
  return (
    <>
      <ErrorLine error={err} onDismiss={() => setErr(null)} />
      {/* WHERE THESE RECORDS COME FROM.
          A register with no create button and no row that opens reads as an
          unfinished screen. This one is finished: a declaration is made in the
          chamber, at the item it concerns, and it is recorded on the running
          sheet of the meeting as it happens. Typing one in here afterwards
          would be a declaration with no meeting behind it. That reasoning was
          nowhere on the screen, so the screen said it. */}
      <div className="lg-p-4 lg-mb-4 lg-governance-workspace__actions-register-card">
        Declarations are recorded <b>during the meeting</b>, on its running sheet, against the item they concern — which
        is where the councillor actually makes them. This register is the view across all of them, for the annual return
        and for anybody asking what was declared and what the councillor then did. To add one, open the meeting.
      </div>
      <CappedRegisterNotice shown={rows.length} count={count} noun="declarations"
        advice={<>These are the most recent, so an older declaration is the one missing, which is the opposite of what this register is usually asked for. To answer a question about one councillor, open them in <b>Elected members</b>: their record lists every interest they have ever declared. Do not answer "nothing was declared" from this page.</>} />
      <DataGrid gridId="gov:interests" columns={columns} rows={rows} error={err} empty="No interests have been declared. They are recorded on a meeting's running sheet as councillors declare them." />
    </>
  );
}

// ===========================================================================
//  Elected members (§3.9, §5) — and what a councillor's own record holds
// ===========================================================================
/* ===========================================================================
 *  A SEAT IN THE ELECTED MEMBERS REGISTER, AND THE DIRECTION RULE ON IT
 *
 *  ---- WHAT WAS WRONG -----------------------------------------------------
 *  POST /api/governance/councillors and PATCH /api/governance/councillors/:id
 *  both existed, with the whole of MeetingService.saveCouncillor's direction rule
 *  behind them, and NOTHING in the product called either. So a council could not
 *  record an election result, could not end a term, and could not link a seat to
 *  the customer record that makes the councillor's own pack reachable. Built and
 *  unreachable, the same defect as the report attachments.
 *
 *  ---- THE RULE, AND WHY IT IS A RULE ABOUT DIRECTION ----------------------
 *  property.gov_serving_councillor_id has four conditions — the seat is active,
 *  the term has started, the term has not ended, and there is a customer record
 *  behind it — and a serving councillor reads the confidential papers of every
 *  published meeting of the whole council. So a change that WIDENS any of those
 *  four is a grant of access to closed-session business and needs
 *  governance.confidential as well as governance.edit. A change that NARROWS one
 *  needs neither, and that asymmetry is the point: taking a councillor's access
 *  away must never be harder than granting it.
 *
 *  ---- HOW THAT IS EXPRESSED HERE, CONTROL BY CONTROL ----------------------
 *  Flattening it to "you may not edit these fields" would break the rule, so each
 *  field is treated by whether its DIRECTION is knowable before the officer
 *  types:
 *
 *    THE SEAT (isActive). Direction is knowable from the current value: on a
 *      serving councillor the only move is to end the seat, which is free, so the
 *      control is offered to anybody with governance.edit. On a FORMER councillor
 *      the only move is to re-activate, which is a grant, so that is where
 *      WhyNotYours goes.
 *
 *    THE CUSTOMER LINK. Linking always widens and unlinking always narrows, so
 *      the direction is the control: unlink is offered to everybody, and the
 *      picker that links is replaced by WhyNotYours.
 *
 *    MAYOR. Gated in BOTH directions by the server, because who is Mayor decides
 *      who is ex officio on every committee constituted with her — so this one
 *      genuinely is "not yours to change", and it says so.
 *
 *    THE TWO TERM DATES. Direction depends on the value TYPED, not on the field,
 *      so hiding them would take away the officer's ability to shorten a term,
 *      which is the free direction. They stay editable for everybody, with the
 *      direction rule stated beside them, and a widening value is refused by the
 *      server in its own words — which name the field and say that narrowing
 *      needs no permission. Recomputing that comparison in the browser would be a
 *      second copy of an entitlement rule, and the thing it would drift about is
 *      whether somebody is still a councillor.
 *
 *    DEPUTY MAYOR is deliberately NOT gated, by the server or here: ruling 1 of
 *      migration 0269 gives the Deputy nothing, there is no is_deputy_mayor branch
 *      in gov_may_read_pack, and the flag is a title.
 * ========================================================================= */
function CouncillorRegister({ access, onFlash }: { access: GovAccess; onFlash: (m: string) => void }) {
  const [rows, setRows] = useState<any[]>([]);
  const [open, setOpen] = useState<any | null>(null);
  const [editing, setEditing] = useState<any | null | 'new'>(null);
  const [err, setErr] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  useEffect(() => { gov.councillors(true).then((r) => { setRows(r); setErr(null); }).catch((e) => { setRows([]); setErr(errText(e)); }); }, [reload]);
  const columns: GridCol[] = [
    { key: 'fullName', label: 'Councillor', value: (r) => r.fullName, render: (r) => <div><b>{r.fullName}</b>{r.isMayor ? <span className="lg-fs-sm lg-text-muted"> · Mayor</span> : r.isDeputyMayor ? <span className="lg-fs-sm lg-text-muted"> · Deputy Mayor</span> : null}</div> },
    { key: 'ward', label: 'Ward', width: 150, value: (r) => r.ward || '' },
    { key: 'termStart', label: 'Term', width: 200, value: (r) => r.termStart || '', render: (r) => <span className="lg-fs-md">{fmtDate(r.termStart)}{r.termEnd ? ` – ${fmtDate(r.termEnd)}` : ' – current'}</span> },
    { key: 'isActive', label: 'Serving', width: 120, value: (r) => (r.isActive ? 'Serving' : 'Former'), render: (r) => <Chip text={r.isActive ? 'Serving' : 'Former'} fg={r.isActive ? OK : MUT} bg={r.isActive ? OK_BG : NEUTRAL_BG} /> },
    /* CAN THIS MEMBER ACTUALLY READ THEIR PAPERS.
       The column exists because the resident app cannot be the thing that tells
       anybody. An account not flagged as a councillor is never told the
       governance section is there — on purpose, because telling them would be
       the hint this product refuses to give — so a seat saved without a customer
       link is INERT AND SILENT while every other column on this row looks
       perfectly normal. The officer's own register is the only place it can be
       said.
       `portalState` and `portalNote` come from the server (migration 0288
       decides the state, seat-portal-state.ts words it) rather than being
       re-derived here from isActive and the term dates, which would be a second
       copy of an entitlement rule living in a browser — and the thing it would
       drift about is whether somebody can read confidential papers.
       A working seat gets a quiet tick, because a badge on every row is a badge
       nobody reads. */
    {
      key: 'portalState', label: 'Own papers', width: 210,
      value: (r) => (r.portalState === 'ok' ? 'Reachable' : (r.portalNote || r.portalState || '')),
      render: (r) => (r.portalState === 'ok'
        ? <span className="lg-fs-md lg-text-muted" title="This member reads their own meeting pack on their own sign-in.">Reachable</span>
        : <span className="lg-fs-md lg-fw-600 lg-text-warning" title={r.portalNote || ''}>
            {r.portalState === 'no_customer' ? 'Not linked to a sign-in'
              : r.portalState === 'term_not_started' ? 'Term not started'
              : r.portalState === 'term_ended' ? 'Term ended'
              : r.portalState === 'not_flagged' ? 'Customer link broken'
              : r.portalState === 'not_serving' ? 'Not serving'
              : '—'}
          </span>),
    },
    { key: 'email', label: 'Email', defaultHidden: true, value: (r) => r.email || '' },
  ];
  /* Worth saying out loud above the grid rather than only in a column: a
     SERVING member who cannot reach their own papers. That is somebody sitting
     in meetings without their business paper, and the officer who created the
     seat has no other way to find out. A former member who cannot reach theirs
     is just a former member, and the Term and Serving columns already say so. */
  const unreachable = rows.filter((r) => r.isActive && r.portalState && r.portalState !== 'ok');
  return (
    <>
      <ErrorLine error={err} onDismiss={() => setErr(null)} />
      <div className="lg-p-4 lg-mb-4 lg-governance-workspace__actions-register-card">
        An elected member is the same person the Councillor Requests module knows — a customer record flagged as a councillor — rather than a second account. Their own meeting pack, including the confidential items they are entitled to, is served to them through the resident portal on their own sign-in; what a governance officer sees here is the register, their declared interests and how they voted.
      </div>
      {unreachable.length > 0 && (
        <div className="lg-p-4 lg-mb-4 lg-governance-workspace__councillor-register-card">
          <b>{unreachable.length === 1
            ? `${unreachable[0].fullName} cannot read their own papers in the resident app.`
            : `${unreachable.length} serving members cannot read their own papers in the resident app.`}</b>
          {' '}
          {unreachable.length === 1
            ? unreachable[0].portalNote
            : 'The Own papers column says which, and why, for each of them.'}
          {' '}The resident app shows them nothing and tells them nothing, so this screen is the only place it appears.
        </div>
      )}
      <DataGrid gridId="gov:councillors" columns={columns} rows={rows} error={err} onRowClick={setOpen}
        createLabel={access.edit ? 'Record an elected member' : undefined}
        onCreate={access.edit ? () => setEditing('new') : undefined}
        actions={[
          { label: 'Voting record and interests', onClick: setOpen },
          { label: 'Edit this seat', onClick: setEditing, hide: () => !access.edit },
        ]}
        empty={emptyState('No elected members are on the register.',
          <>An elected member is a customer record flagged as a councillor, so the register is what makes a councillor's own
            meeting pack reachable at all: without a seat here, and a customer record behind it, nobody is entitled to a
            confidential pack and no committee can be given a member. Record the chamber after an election
            {access.edit ? <> with <EmptyStateLink onGo={() => setEditing('new')}>Record an elected member</EmptyStateLink></> : ' — which needs the governance.edit permission'}.</>)} />
      {open && <CouncillorRecord councillor={open} onClose={() => setOpen(null)} />}
      {editing && (
        <CouncillorSeatDrawer councillor={editing === 'new' ? null : editing} access={access}
          onClose={() => setEditing(null)}
          onSaved={(msg) => { setEditing(null); setReload((k) => k + 1); onFlash(msg); }} />
      )}
    </>
  );
}

/**
 * RECORDING A SEAT. See the long note above CouncillorRegister for the direction
 * rule this form exists to express, and for why each control is treated the way
 * it is rather than all of them being hidden together.
 *
 * ONE THING TO NOTICE ABOUT THE DATES: they are offered to every officer with
 * governance.edit, on purpose. Shortening a term is free, and an officer who has
 * just been told a councillor resigned must be able to put the end date in
 * without waiting for somebody with governance.confidential. The widening move
 * through the same box is refused by the server, whose sentence names the field
 * and says in as many words that ending a term needs no permission. That is the
 * one place in this form where a refusal is preferred to a hidden control, and it
 * is preferred because hiding the box would remove a power this officer HAS.
 */
function CouncillorSeatDrawer({ councillor, access, onClose, onSaved }: {
  councillor: any | null; access: GovAccess; onClose: () => void; onSaved: (msg: string) => void;
}) {
  const form = useDialogForm();
  const isNew = !councillor;
  const [fullName, setFullName] = useState(councillor?.fullName || '');
  const [ward, setWard] = useState(councillor?.ward || '');
  const [party, setParty] = useState(councillor?.party || '');
  const [email, setEmail] = useState(councillor?.email || '');
  const [phone, setPhone] = useState(councillor?.phone || '');
  const [termStart, setTermStart] = useState(dateValue(councillor?.termStart));
  const [termEnd, setTermEnd] = useState(dateValue(councillor?.termEnd));
  const [isMayor, setIsMayor] = useState(!!councillor?.isMayor);
  const [isDeputy, setIsDeputy] = useState(!!councillor?.isDeputyMayor);
  const [isActive, setIsActive] = useState(councillor ? !!councillor.isActive : true);
  const [customer, setCustomer] = useState<CustomerPick | null>(
    councillor?.customerId ? { customerId: councillor.customerId, label: councillor.customerName || councillor.fullName } : null);
  const [unlink, setUnlink] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const mayGrant = !!access.confidential;
  const wasActive = councillor ? !!councillor.isActive : false;
  const hadCustomer = !!councillor?.customerId;

  const save = async () => {
    setBusy(true); setErr(null);
    try {
      /* Only what this officer is ALLOWED to have changed is sent, and only where
         they can actually have changed it. Sending `isMayor` unchanged would not
         be refused (saveCouncillor compares it with the row first), but sending a
         field whose control was never drawn is how a form comes to post a value
         somebody never saw. */
      const dto: any = {
        fullName: fullName.trim(), ward: ward.trim() || null, party: party.trim() || null,
        email: email.trim() || null, phone: phone.trim() || null,
        isDeputyMayor: isDeputy,
        termStart: termStart || null, termEnd: termEnd || null,
      };
      if (mayGrant) dto.isMayor = isMayor;
      /* The seat: free to end, a grant to re-open. On a new row the server creates
         it active, so there is nothing to send. */
      if (!isNew && (wasActive || mayGrant)) dto.isActive = isActive;
      /* The link: free to break, a grant to make. `unlink` is a separate control
         from the picker so that clearing it is unmistakably a different act from
         choosing somebody, and so an officer who cannot link cannot unlink by
         accident while trying to. */
      if (!isNew && hadCustomer && unlink) dto.customerId = null;
      else if (mayGrant && customer?.customerId && customer.customerId !== (councillor?.customerId || null)) dto.customerId = customer.customerId;

      await gov.saveCouncillor(dto, councillor?.id);
      onSaved(isNew
        ? `${fullName.trim()} is on the elected members register.${dto.customerId ? ' The seat is linked to their customer record, so their own meeting pack is reachable from their sign-in.' : ' Nobody is entitled to a confidential pack until the seat is linked to a customer record.'}`
        : `${fullName.trim()} updated.${dto.isActive === false ? ' The seat is no longer serving, so the confidential packs stop on the next read.' : ''}${dto.customerId === null ? ' The customer link is gone, so their own pack is no longer reachable.' : ''}`);
    } catch (e: any) { setErr(errText(e)); }
    finally { setBusy(false); }
  };

  return (
    <Drawer title={isNew ? 'Record an elected member' : councillor.fullName} onClose={onClose} width={640}
      footer={<>
        <button type="button" className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        {form.whyDisabled}
        <button {...form.saveButton(save, { busy })} className="lg-btn">{isNew ? 'Add to the register' : 'Save this seat'}</button>
      </>}>
      <ErrorLine error={err} onDismiss={() => setErr(null)} />
      {form.banner}
      {form.requiredLegend}
      <Lead tone="plain" className="lg-gov-soft-card lg-gov-soft-card--lead">
        A serving councillor reads the confidential papers of every published meeting of the whole council, and of every
        committee they are a member of. Four things on this form decide whether they are serving: the seat, the two term
        dates and the customer record behind it. <b>Widening any of them grants access to closed session business and
        needs governance.confidential; narrowing one needs nothing extra</b>, because taking access away must never be
        harder than giving it.
      </Lead>

      <div className="lg-field">
        <label className="lg-label" htmlFor={form.id('fullName')}>Full name<RequiredMark /></label>
        <input {...form.require('fullName', 'Full name', fullName)} value={fullName}
          onChange={(e) => setFullName(e.target.value)} className="lg-input" />
      </div>
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-field lg-governance-workspace__div-i4">
          <label className="lg-label" htmlFor="cr-ward">Ward</label>
          <input id="cr-ward" value={ward} onChange={(e) => setWard(e.target.value)} className="lg-input" />
        </div>
        <div className="lg-field lg-governance-workspace__div-i4">
          <label className="lg-label" htmlFor="cr-party">Party or group</label>
          <input id="cr-party" value={party} onChange={(e) => setParty(e.target.value)} className="lg-input" />
        </div>
      </div>
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-field lg-governance-workspace__div-i4">
          <label className="lg-label" htmlFor="cr-email">Email</label>
          <input id="cr-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} className="lg-input" />
        </div>
        <div className="lg-field lg-governance-workspace__div-i4">
          <label className="lg-label" htmlFor="cr-phone">Phone</label>
          <input id="cr-phone" value={phone} onChange={(e) => setPhone(e.target.value)} className="lg-input" />
        </div>
      </div>

      {/* ---- The term: both directions through one box, which is why it stays -- */}
      <Panel title="Term of office">
        <div className="lg-flex lg-gap-3 lg-wrap">
          <div className="lg-field lg-governance-workspace__div-i8">
            <label className="lg-label" htmlFor="cr-start">Term started</label>
            <DateInput id="cr-start" type="date" value={termStart} onChange={(e) => setTermStart(e.target.value)} className="lg-input" />
          </div>
          <div className="lg-field lg-governance-workspace__div-i8">
            <label className="lg-label" htmlFor="cr-end">Term ends</label>
            <DateInput id="cr-end" type="date" value={termEnd} onChange={(e) => setTermEnd(e.target.value)} className="lg-input" />
          </div>
        </div>
        <div className="lg-hint">
          An empty date is the WIDEST value at either end: no start means the term began before any date anybody can ask
          about, and no end means it has not finished. {mayGrant
            ? 'You hold governance.confidential, so you can move either date in either direction.'
            : 'Bringing the start forward, pushing the end back, or clearing either one widens the entitlement and needs governance.confidential — the server will say so and change nothing. Shortening a term or ending one today needs no extra permission, and you can do it here.'}
        </div>
      </Panel>

      {/* ---- The seat, the offices, and the link -------------------------- */}
      <Panel title="Serving, offices and the customer record">
        {!isNew && (wasActive || mayGrant) ? (
          <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center lg-mb-1">
            <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />
            This seat is currently serving
          </label>
        ) : !isNew ? (
          <>
            <Fact label="Serving">Former</Fact>
            <WhyNotYours what="Putting a former councillor back into a serving seat"
              why="makes them entitled to the confidential papers of every published meeting of the whole council again" />
          </>
        ) : (
          <div className="lg-fs-md lg-text-muted lg-governance-workspace__councillor-seat-drawer-text">
            A new seat is created serving. It entitles nobody to anything until it is linked to a customer record.
          </div>
        )}

        <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center lg-mt-3">
          <input type="checkbox" checked={isDeputy} onChange={(e) => setIsDeputy(e.target.checked)} />
          Deputy Mayor
        </label>
        <div className="lg-hint">
          A title, and nothing more: the Deputy Mayor is not an ex officio member of anything, and reads only the
          committees he has actually been appointed to. That is why this one needs no special permission.
        </div>

        {mayGrant ? (
          <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center lg-mt-3">
            <input type="checkbox" checked={isMayor} onChange={(e) => setIsMayor(e.target.checked)} />
            Mayor
          </label>
        ) : (
          <>
            <div className="lg-mt-3"><Fact label="Office">{councillor?.isMayor ? 'Mayor' : 'Councillor'}</Fact></div>
            <WhyNotYours what="Who is Mayor"
              why="makes that person an ex officio member of every committee constituted with her, so it decides who may read those committees' confidential papers" />
          </>
        )}

        <div className="lg-mt-4 lg-pt-3 lg-governance-workspace__councillor-seat-drawer-box">
          {hadCustomer && !unlink ? (
            <>
              <Fact label="Customer record">{councillor.customerName || 'Linked'}</Fact>
              <div className="lg-hint lg-mt-1" >
                The link is what makes this councillor's own meeting pack reachable from their resident sign-in, and what
                makes them reachable by a notification at all.
              </div>
              <button type="button" className="lg-btn--sm lg-mt-2" onClick={() => setUnlink(true)}>
                Unlink the customer record
              </button>
              <div className="lg-hint">
                Unlinking takes the packs away, so it needs no extra permission. It does not delete anything.
              </div>
            </>
          ) : hadCustomer && unlink ? (
            <>
              <div className="lg-fs-md lg-fw-600 lg-governance-workspace__meetings-register-text">The customer link will be removed when you save.</div>
              <div className="lg-hint">Their pack stops being reachable on the next read, and no notification can reach them.</div>
              <button type="button" className="lg-btn--sm lg-mt-2" onClick={() => setUnlink(false)}>Keep the link</button>
            </>
          ) : mayGrant ? (
            <>
              <label className="lg-label" htmlFor="cr-cust">The customer record behind this seat</label>
              <CustomerTypeahead value={customer} onChange={setCustomer}
                placeholder="Search the customer register by name…" />
              <div className="lg-hint">
                Linking a seat to a customer record is what makes the councillor serving in the entitlement's eyes, so it is
                a grant of access to closed session business.
              </div>
            </>
          ) : (
            <WhyNotYours what="Linking this seat to a customer record"
              why="is what makes the councillor serving, and a serving councillor reads the confidential papers of every published meeting of the whole council" />
          )}
        </div>
      </Panel>
    </Drawer>
  );
}

function CouncillorRecord({ councillor, onClose }: { councillor: any; onClose: () => void }) {
  const [interests, setInterests] = useState<any[]>([]);
  const [votes, setVotes] = useState<any[] | null>(null);
  /* Every read on this record was swallowed into an empty answer. "No declared
     interests" and "no voting record" are statements about a councillor, and a
     failed read must not make either of them. */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    gov.interestRegister({ councillorId: councillor.id }).then((r) => { setInterests(r); setErr(null); }).catch((e) => { setInterests([]); setErr(`This councillor's declared interests could not be read, so none are listed. ${errText(e)}`); });
    // A councillor's voting record is assembled from the resolutions of the
    // meetings they sat in. The portal serves a councillor their OWN history in
    // one call; a governance officer reading somebody else's goes through the
    // meeting resolutions, which is the same data with the meeting-level
    // confidentiality rules already applied by the server.
    (async () => {
      let partial = false;
      const meetings = await gov.meetings().catch(() => { partial = true; return []; });
      const out: any[] = [];
      for (const m of meetings.slice(0, 12)) {
        const res = await gov.resolutions(m.id).catch(() => { partial = true; return []; });
        for (const r of res) {
          const v = (r.votes || []).find((x: any) => x.councillorId === councillor.id);
          if (v) out.push({ ...r, meeting: m, myVote: v });
        }
      }
      if (partial) setErr('Part of this councillor\u2019s voting record could not be read, so what is listed below is not all of it.');
      setVotes(out);
    })();
  }, [councillor.id]);

  return (
    <Drawer title={councillor.fullName} subtitle={<span className="lg-fs-md lg-governance-workspace__councillor-record-text"> · {councillor.ward}</span>} onClose={onClose} width={700}>
      <ErrorLine error={err} onDismiss={() => setErr(null)} />
      <div className="lg-flex lg-gap-6 lg-wrap lg-mb-4">
        <Fact label="Ward">{councillor.ward || '—'}</Fact>
        <Fact label="Office">{councillor.isMayor ? 'Mayor' : councillor.isDeputyMayor ? 'Deputy Mayor' : 'Councillor'}</Fact>
        <Fact label="Term">{fmtDate(councillor.termStart)}{councillor.termEnd ? ` – ${fmtDate(councillor.termEnd)}` : ' – current'}</Fact>
      </div>
      <Panel title={`Voting record${votes ? ` (${votes.length})` : ''}`}>
        {!votes && <div className="lg-text-muted lg-fs-md">Reading the resolutions…</div>}
        {votes && !votes.length && <div className="lg-text-muted lg-fs-md">No recorded votes. A vote is recorded per councillor when a division is called; on a show of hands only the tallies are kept.</div>}
        {votes?.map((v) => (
          <div key={v.id} className="lg-governance-workspace__councillor-record-box">
            <div className="lg-flex lg-gap-2 lg-items-baseline lg-wrap">
              <Chip text={String(v.myVote.vote).replace(/_/g, ' ')}
                fg={v.myVote.vote === 'for' ? OK : v.myVote.vote === 'against' ? DANGER : MUT}
                bg={v.myVote.vote === 'for' ? OK_BG : v.myVote.vote === 'against' ? DANGER_BG : NEUTRAL_BG} />
              <strong className="lg-fs-base">{v.resolutionNo}</strong>
              <span className="lg-fs-md lg-text-muted">{v.meeting.title} · item {v.itemNo}</span>
              {v.isConfidential && <ConfidentialChip small />}
            </div>
            <div className="lg-fs-md lg-mt-1">{v.itemTitle}</div>
            {v.myVote.note && <div className="lg-fs-sm lg-text-muted">{v.myVote.note}</div>}
          </div>
        ))}
      </Panel>
      <Panel title={`Declared interests (${interests.length})`}>
        {!interests.length && <div className="lg-text-muted lg-fs-md">Nothing declared.</div>}
        {interests.map((d) => (
          <div key={d.id} className="lg-governance-workspace__councillor-record-box">
            <div className="lg-fs-base"><strong>{String(d.interestKind).replace(/_/g, ' ')}</strong> — {d.nature}</div>
            <div className="lg-fs-sm lg-text-muted">{d.meetingTitle}, {fmtDate(d.meetingDate)}{d.itemNo ? ` · item ${d.itemNo}` : ''} · {d.actionTaken === 'left_chamber' ? 'left the chamber' : d.actionTaken === 'did_not_vote' ? 'took no part in the vote' : 'remained'}</div>
          </div>
        ))}
      </Panel>
    </Drawer>
  );
}

// ===========================================================================
//  COMMITTEES, AND WHO SITS ON THEM (§5, migration 0269)
//
//  ---- THE TWO RULINGS THIS SCREEN EXISTS TO EXPRESS -----------------------
//
//  Until this register existed there was no committee membership anywhere in the
//  data model, so EVERY serving councillor could read the confidential
//  closed-session pack of EVERY published meeting, including committees they do
//  not sit on. The product owner's two rulings are:
//
//    RULING 1. A serving councillor may read any published meeting's
//      confidential pack for the committees they are allowed access to, which is
//      to say the committees they are a MEMBER of. A councillor who is not a
//      member is NOT refused the meeting: they are shown it with the public
//      agenda and a sentence saying they are not a member of that committee.
//
//    RULING 2. The MAYOR is an ex officio member of every committee whose ex
//      officio setting is on, and she does NOT appear in its member list. The
//      DEPUTY MAYOR is not ex officio: the Deputy reads only the committees he
//      has actually been appointed to, like anybody else.
//
//  ---- WHY THE SCREEN LOOKS THE WAY IT DOES --------------------------------
//
//  An entitlement nobody can see or change is not an entitlement, it is a
//  hazard. So three things have to be unmistakable, and each of them is said in
//  words rather than left to be inferred:
//
//    * WHO IS ENTITLED TODAY. Taken from `isEntitledNow` on each member row,
//      which the server composes out of the two functions the councillor's pack
//      route is itself composed of. Working it out over here from the start and
//      end dates would be a second copy of the rule, free to drift from the one
//      that actually decides what a councillor can open.
//
//    * THAT THE MAYOR IS ENTITLED EX OFFICIO WITHOUT BEING IN THE LIST. Ruling 2
//      is the most confusing thing about this model (an entitlement with no row
//      behind it) so the sitting Mayor is NAMED at the head of the membership,
//      marked ex officio, with the Deputy named beside her as the office this
//      does not extend to. An officer counting heads should never have to infer
//      an entitlement from an absence.
//
//      AND THE SCREEN DOES NOT DECIDE WHETHER THERE IS ONE. It used to. Every
//      "+ the Mayor" here was drawn from `mayorExOfficio`, which is a SETTING ON
//      THE COMMITTEE and not the answer to "is anybody entitled by it", and the
//      name beside it was found by searching the elected members register for
//      is_mayor in the browser. So this screen promised an ex officio member in
//      two situations where there is not one: where NO councillor is flagged
//      Mayor, which is the ordinary state of the register between an election and
//      the mayoral election and of any council that has not filled it in yet, and
//      where the councillor who is flagged has stopped serving, by deactivation or
//      by the end of her term. property.gov_may_read_pack refuses her in both
//      cases, and db/governancetest.js asserts the first of them explicitly. The
//      server answers it now: `mayorExOfficioEntitled` is the setting AND somebody
//      it currently entitles, and `exOfficioMayorName` is who that is, resolved
//      through the same function the pack route resolves its caller through.
//      Nothing on this screen infers an entitlement from a boolean and a
//      client-side lookup any more, and nothing should.
//
//    * THAT AN ENDED APPOINTMENT IS HISTORY RATHER THAN A MISTAKE. There is no
//      delete anywhere in this surface, deliberately: the question a council is
//      asked afterwards, by a GIPA applicant or by the councillor themselves, is
//      who was entitled to read this ON THE NIGHT, and a deleted row cannot
//      answer it. Ended appointments therefore have a section of their own, under
//      a sentence saying why they are still there.
//
//  Every membership change and the ex officio switch need governance.confidential
//  as well as governance.edit, and the screen says why: you should not be able to
//  hand out access to papers you are not allowed to read yourself. An officer
//  without it sees the whole register and no controls, rather than controls that
//  would refuse them.
//
//  NO TRUNCATION MACHINERY HERE, and that is checked rather than assumed:
//  CommitteeService.list has no LIMIT, and a council has single figures of
//  committees. There is nothing for CappedRegisterNotice to be honest about.
// ===========================================================================

/** What each `kind` is called. The three are a fixed enum on the server, not
 *  something a council configures, so naming them here is not a copy of anybody
 *  else's data — unlike the agenda's section headings, which are the council's
 *  own and are read from the running order. */
const COMMITTEE_KIND: Record<string, string> = {
  committee: 'Committee of Council',
  s355: 'Section 355 committee',
  advisory: 'Advisory committee',
};
const kindName = (k: string) => COMMITTEE_KIND[String(k)] || String(k || '').replace(/_/g, ' ');

/* ---------------------------------------------------------------------------
 * THE COMPOSITION, WHICH IS A RECORDS FACT AND NOT A GOVERNANCE ONE.
 *
 * Migration 0277. FA450-07.01 "Council and sub committees of Council" is required
 * as State archives and its own note sets the limit — "A sub-committee of Council
 * is comprised of Council members only" — so whether every member of a body is a
 * councillor decides the retention class of every report to it. Where it is not,
 * GA28-01 COMMITTEES governs, and its sub-classes differ by what KIND of body it
 * is, with dispositions running from required as State archives down to destroy 5
 * years after the completed date.
 *
 * Fixed enums on the server (CHECK constraints on property.committee), which is
 * why they are named here the way COMMITTEE_KIND above is. The BODY CLASSES the
 * two combine into are NOT listed here: they arrive from the server on
 * `retention.bodyClassLabel`, because they are rows in property.gov_body_class
 * that the SQL joins to, and a second copy in the browser is a second copy that
 * drifts from the one deciding what is actually sentenced.
 * ------------------------------------------------------------------------- */
const COMPOSITION: Record<string, string> = {
  unrecorded: 'Not recorded yet',
  councillors_only: 'Councillors only',
  includes_non_councillors: 'Not councillors only',
};
const BODY_CHARACTER: Record<string, string> = {
  unrecorded: 'Not recorded yet',
  advisory_consultative: 'Advisory or consultative, with community or stakeholder members',
  inter_agency_secretariat: 'Inter-agency, the council provides the secretariat, and it is strategic',
  inter_agency_other: 'Inter-agency, someone else’s secretariat or operational matters',
  internal_strategic: 'Internal, significant issues on core functions',
  internal_conditions: 'Internal, staff working conditions',
  internal_operational: 'Internal, operational or administrative matters',
};
/** The published class each character points at, in short, beside the choice. A
 *  citation an officer can check against the instrument, never a mapping: what the
 *  council has actually decided is read from the server. */
const CHARACTER_AUTHORITY: Record<string, string> = {
  advisory_consultative: 'GA28-01.00.08 · required as State archives',
  inter_agency_secretariat: 'GA28-01.00.03 · required as State archives',
  inter_agency_other: 'GA28-01.00.04 · destroy 5 years after the completed date',
  internal_strategic: 'GA28-01.00.05 · required as State archives',
  internal_conditions: 'GA28-01.00.06 · destroy 10 years after the completed date',
  internal_operational: 'GA28-01.00.07 · destroy 5 years after the completed date',
};
/** What `kind` SUGGESTS, and nothing more. `kind` is the instrument that
 *  constitutes the body, which is a different axis from who sits on it: a section
 *  355 committee usually has community members and a council can still constitute
 *  one of councillors only, and an advisory committee of councillors only IS a sub
 *  committee of Council by FA450-07.01's own note. So this is a prompt printed
 *  beside the question and never a default written into the field, because a guess
 *  recorded as a fact here is what decides whether a council's business papers are
 *  destroyed or transferred to the State archives. */
const KIND_HINT: Record<string, string> = {
  committee: 'A committee of Council constituted by resolution is genuinely either. The resolution is what says.',
  s355: 'A section 355 committee usually has community members on it, which puts it under GA28-01 — but a council can constitute one of councillors only, and that is FA450-07.01.',
  advisory: 'An advisory committee usually has external stakeholders on it, which is GA28-01.00.08 — but one comprised of councillors only is a sub committee of Council, and that is FA450-07.01.',
};

/** What each role is called on a member's row. Also a fixed enum. */
const MEMBER_ROLE: Record<string, string> = { chair: 'Chair', deputy_chair: 'Deputy chair', member: 'Member' };
const roleName = (r: string) => MEMBER_ROLE[String(r)] || String(r || '').replace(/_/g, ' ');

/** Today, as a date input wants it. Only ever a DEFAULT for a field the officer
 *  can change; no entitlement is decided here. See `isEntitledNow`. */
function todayIso() { return new Date().toISOString().slice(0, 10); }
/** A server date (ISO timestamp or bare date) as a date input wants it. */
const dateValue = (v: any) => (v ? String(v).slice(0, 10) : '');

/** The sentence an officer without governance.confidential is owed, in the place
 *  the controls would have been. Written once because it is the same reason on
 *  the membership, on an appointment, on the ex officio switch — and, with `why`
 *  saying which papers, on a seat in the elected members register, where what is
 *  handed out is the closed session of every meeting of the whole council rather
 *  than one committee's. */
function WhyNotYours({ what, why }: { what: string; why?: string }) {
  return (
    <div className="lg-fs-md lg-text-muted lg-mt-2 lg-governance-workspace__councillor-seat-drawer-text">
      You can see this and cannot change it. {what} {why || 'decides who may read this committee’s confidential meeting papers'},
      so it needs the <b>governance.confidential</b> permission as well as governance.edit:
      you should not be able to hand out access to papers you are not allowed to read yourself.
    </div>
  );
}

function CommitteeRegister({ access, onFlash }: { access: GovAccess; onFlash: (m: string) => void }) {
  const [rows, setRows] = useState<any[]>([]);
  const [councillors, setCouncillors] = useState<any[]>([]);
  const [open, setOpen] = useState<any | null>(null);
  const [creating, setCreating] = useState(false);
  /* TWO FETCHES, TWO FAILURES, the same split the reports register makes. The
     councillors are read only so that an appointment can be MADE from this screen
     (the drawer needs somebody to appoint) and so that the Deputy Mayor can be
     named as the office the ex officio ruling does not extend to. The ex officio
     Mayor herself is no longer worked out here: she arrives on each committee row
     as exOfficioMayorName, already tested for serving. So a failure here is not a
     reason for this grid to be empty, and it is not a reason for an ex officio
     entitlement to appear without a name against it either. */
  const [rowsErr, setRowsErr] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  /* all=1: a committee a council has wound up still has to be openable, because
     "who was entitled to read this on the night" is asked about meetings held
     years ago, by which time the committee may no longer exist. */
  const load = useCallback(() => {
    gov.committees(true)
      .then((r) => { setRows(r); setRowsErr(null); })
      .catch((e) => { setRows([]); setRowsErr(errText(e)); });
  }, []);
  useEffect(() => {
    load();
    gov.councillors().then(setCouncillors).catch((e) => { setCouncillors([]); setErr(`The elected members could not be read, so nobody can be appointed to a committee from this screen and the Deputy Mayor is not named beside the ex officio ruling. Who is entitled today is unaffected: it is read from each committee. ${errText(e)}`); });
  }, [load]);

  const columns: GridCol[] = [
    {
      key: 'name', label: 'Committee', value: (r) => `${r.code} ${r.name}`,
      render: (r) => <div><b>{r.name}</b><div className="lg-fs-sm lg-text-muted">{r.code} · {kindName(r.kind)}</div></div>,
    },
    { key: 'kind', label: 'Kind', width: 190, defaultHidden: true, value: (r) => kindName(r.kind) },
    {
      key: 'currentMembers', label: 'Entitled today', width: 210, value: (r) => String(r.currentMembers),
      /* The count the server gives is of APPOINTED members entitled today. The
         Mayor is not one of them and is entitled anyway when the switch is on AND
         somebody holds the office, so the cell says both numbers rather than one
         that is quietly wrong — and says the second one only when the server says
         there is somebody to say it about. */
      render: (r) => (
        <div className="lg-fs-md">
          {r.currentMembers} appointed member{r.currentMembers === 1 ? '' : 's'}
          {r.mayorExOfficioEntitled
            ? <div className="lg-text-muted">and {r.exOfficioMayorName}, ex officio</div>
            : r.mayorExOfficio
              ? <div className="lg-text-muted">the Mayor would be ex officio, but no serving councillor holds the office</div>
              : <div className="lg-text-muted">the Mayor only if appointed</div>}
        </div>
      ),
    },
    {
      key: 'mayorExOfficio', label: 'Mayor', width: 160,
      value: (r) => (r.mayorExOfficioEntitled ? 'Ex officio' : r.mayorExOfficio ? 'Ex officio, nobody in office' : 'Only if appointed'),
      /* Three states, not two. "The setting is on" and "somebody is entitled by
         it" are different facts, and a register that showed only the first one
         promised an ex officio member who did not exist. */
      render: (r) => r.mayorExOfficioEntitled
        ? <Chip text="Ex officio member" fg={INK} bg={BRAND_CHIP} title={`${r.exOfficioMayorName} reads this committee's confidential pack because she holds the office.`} />
        : r.mayorExOfficio
          ? <Chip text="Nobody in office" fg={MUT} bg={NEUTRAL_BG} title="This committee has the ex officio membership on, but no serving councillor is recorded as Mayor, so nobody is entitled by it. Whoever is elected Mayor becomes entitled on the next read." />
          : <Chip text="Only if appointed" fg={MUT} bg={NEUTRAL_BG} title="The Mayor reads this committee's confidential pack only if she is appointed to it like anybody else." />,
    },
    {
      /* WHAT HAPPENS TO THIS BODY'S REPORTS, on the register that holds the fact it
         depends on. Three states, and they are not interchangeable:

           no body class      nobody has recorded whether every member is a
                              councillor, so nothing sentences this body's reports
                              at all. Said in WARN, because it is work outstanding
                              and because a records officer asked to prove what
                              happens to a report needs to find it here.
           body class, no      the fact is recorded and the council has not yet
           mapping            decided which authority class that kind of body files
                              at. Governance work done, records work to do.
           both               the class number, which is the answer.

         `bodyClass` and `retentionClassNo` are both the SERVER's, resolved through
         property.gov_body_class_of and disposal.class_for_type — the same two
         functions the sentencing pass resolves a report's documents through, so
         this column cannot say one thing while the pass does another. */
      key: 'retention', label: 'Reports kept', width: 240,
      value: (r) => (!r.bodyClass ? 'Composition not recorded'
        : r.retentionClassNo ? String(r.retentionClassNo) : 'Not mapped yet'),
      render: (r) => (!r.bodyClass ? (
        <div className="lg-fs-md">
          <Chip text="Composition not recorded" fg={WARN} bg={WARN_BG}
            title="Until this says whether every member of the body is a councillor, its reports are not sentenced: counted as unmapped, never destroyed, and never claimed as State archives." />
          <div className="lg-text-muted lg-mt-1">its reports are not sentenced</div>
        </div>
      ) : r.retentionClassNo ? (
        <div className="lg-fs-md">
          <b>{r.retentionClassNo}</b>
          <div className="lg-text-muted">{COMPOSITION[String(r.composition)] || r.composition}</div>
        </div>
      ) : (
        <div className="lg-fs-md">
          <span className="lg-text-muted">Recorded, not mapped</span>
          <div className="lg-text-muted">Records Mapping decides the class</div>
        </div>
      )),
    },
    { key: 'composition', label: 'Composition', width: 190, defaultHidden: true,
      value: (r) => COMPOSITION[String(r.composition)] || String(r.composition || '') },
    {
      key: 'meetings', label: 'Meetings', width: 110, align: 'right', value: (r) => String(r.meetings),
      render: (r) => (r.meetings ? String(r.meetings) : <span className="lg-empty">none yet</span>),
    },
    {
      key: 'isActive', label: 'Standing', width: 130, value: (r) => (r.isActive ? 'Current' : 'Wound up'),
      render: (r) => <Chip text={r.isActive ? 'Current' : 'Wound up'} fg={r.isActive ? OK : MUT} bg={r.isActive ? OK_BG : NEUTRAL_BG} />,
    },
    { key: 'termsOfReference', label: 'Terms of reference', defaultHidden: true, value: (r) => r.termsOfReference || '' },
  ];

  return (
    <>
      <ErrorLine error={err} onDismiss={() => setErr(null)} />
      <div className="lg-p-4 lg-mb-4 lg-governance-workspace__actions-register-card">
        <strong>A committee's membership is what entitles a councillor to read its closed session.</strong> A serving
        councillor may open the confidential pack of a published meeting of a committee they are a member of, and a
        councillor who is not a member is shown the meeting with its public agenda and a sentence saying so, rather than
        a refusal. The <b>Mayor is an ex officio member</b> of every committee marked so below — she reads that
        committee's pack without being appointed to it and without appearing in its membership. The <b>Deputy Mayor is
        not</b>: he reads only the committees he has actually been appointed to. Open a committee to see who is entitled
        today, and who used to be.
      </div>
      <DataGrid gridId="gov:committees" columns={columns} rows={rows} error={rowsErr} onRowClick={setOpen}
        actions={[{ label: 'Membership and terms of reference', onClick: setOpen }]}
        empty={emptyState('No committees yet.',
          'A committee is a committee of Council, a section 355 committee or an advisory committee. Its membership is what entitles a councillor to read its confidential papers, and a committee meeting cannot be scheduled until the committee it is a meeting of exists.')}
        createLabel={access.edit ? 'New committee' : undefined} onCreate={access.edit ? () => setCreating(true) : undefined} />
      {open && <CommitteeRecord row={open} access={access} councillors={councillors}
        onClose={() => setOpen(null)} onChanged={load} onFlash={onFlash} />}
      {creating && <NewCommitteeDrawer access={access} onClose={() => setCreating(false)}
        onCreated={(name) => { setCreating(false); load(); onFlash(`${name} created. Appoint its members to entitle them to its closed session.`); }} />}
    </>
  );
}

/**
 * One committee: its details, the ex officio ruling, and its membership
 * INCLUDING the appointments that have ended.
 */
function CommitteeRecord({ row, access, councillors, onClose, onChanged, onFlash }: {
  row: any; access: GovAccess; councillors: any[];
  onClose: () => void; onChanged: () => void; onFlash: (m: string) => void;
}) {
  const [k, setK] = useState<any>(null);
  const [members, setMembers] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [appointing, setAppointing] = useState(false);
  const [amending, setAmending] = useState<any | null>(null);
  const [editing, setEditing] = useState(false);
  const [recording, setRecording] = useState(false);
  const { ask, node: confirmNode } = useConfirm();

  /* all=1 on the membership, always. The ended appointments ARE the register as
     far as a GIPA application is concerned; a screen that showed only the current
     ones would answer "who was entitled on the night" with today's answer. */
  const load = useCallback(async () => {
    const one = await gov.committee(row.id);
    setK(one);
    gov.committeeMembers(row.id, true)
      .then((m) => { setMembers(m); setErr(null); })
      .catch((e) => { setMembers([]); setErr(`The membership of this committee could not be read, so NOBODY is listed below — do not read that as a committee with no members. ${errText(e)}`); });
  }, [row.id]);
  useEffect(() => { load().catch((e) => setErr(errText(e))); }, [load]);

  /* Maintaining membership, and the ex officio switch, are the two writes that
     hand out access to a closed session. Both need governance.confidential ON TOP
     of governance.edit — see committee.service.ts — so the screen asks for both
     rather than offering a control the server will refuse. */
  const mayMaintain = access.edit && access.confidential;
  /* THE SERVING MAYOR COMES FROM THE COMMITTEE, NOT FROM A SEARCH OVER HERE.
     `exOfficioMayorName` is the councillor flagged Mayor who is still serving, or
     null, resolved on the server through property.gov_serving_councillor_id, the
     same function property.gov_may_read_pack resolves its caller through. The old
     `councillors.find((c) => c.isMayor)` answered a different question (who is
     flagged) and answered it from a list that is not the entitlement's list, so it
     named a Mayor whose term had ended and named nobody at all as "the Mayor" when
     the office was vacant, in both cases beside a sentence claiming she was
     entitled. `mayorExOfficioEntitled` is the fact to print: this committee has
     the setting AND somebody is entitled by it.
     The Deputy Mayor is still read from the register, and that is sound: he is
     named here only to say the ruling does NOT extend to him, so nothing is
     claimed about his entitlement and a stale name costs nothing. */
  const exOfficioMayor: string | null = k?.exOfficioMayorName || null;
  const exOfficioEntitled = !!k?.mayorExOfficioEntitled;
  const deputy = councillors.find((c) => c.isDeputyMayor) || null;

  const run = async (fn: () => Promise<any>, ok: string) => {
    setBusy(true); setErr(null);
    try { await fn(); await load(); onChanged(); onFlash(ok); }
    catch (e: any) { setErr(errText(e)); }
    finally { setBusy(false); }
  };
  /* A drawer below has already written; all that is left is to re-read. The
     confirmation has to survive a reload that does NOT succeed, because the
     appointment is made either way and an officer told nothing would make it
     twice. */
  const refresh = async (msg: string) => {
    onChanged(); onFlash(msg);
    try { await load(); }
    catch (e: any) { setErr(`The change was saved, but this committee could not be re-read, so what is shown is from before it. ${errText(e)}`); }
  };

  /* Grouped on the SERVER's answer, never on the dates. `isEntitledNow` is
     computed by the same test the councillor's pack route applies, so what this
     screen calls entitled is what a councillor can actually open. */
  const entitled = (members || []).filter((m) => m.isEntitledNow);
  const past = (members || []).filter((m) => !m.isEntitledNow);
  /* The Mayor CAN also be appointed to a committee she is already ex officio on,
     which is legitimate and changes what the sentences below may truthfully say:
     "she does not appear in the membership" and "she is not appointed to it" are
     both false in that case, and turning the switch off then takes nothing away
     from her. Read off the same server answer as everything else here. */
  const mayorAppointed = (members || []).some((m) => m.isMayor && m.isEntitledNow);

  const exOfficio = async () => {
    const on = !!k?.mayorExOfficio;
    const answer = await ask(on ? {
      title: `Stop the Mayor being an ex officio member of the ${k.name}?`,
      consequence: `With the ex officio membership off, ${exOfficioMayor || 'whoever holds the office of Mayor'} reads this committee's confidential pack only if she is appointed to it like anybody else.\n\n`
        + (mayorAppointed
          ? 'She IS separately appointed to this committee, and that appointment is current, so she keeps the entitlement through it. Ending that appointment as well would take it away.'
          : exOfficioMayor
            ? 'She is not appointed to this committee, so from the next read she will not be able to open the closed-session paper of any meeting of it, and she will not be notified when one is published.'
            : 'No serving councillor is recorded as Mayor at the moment, so turning this off takes nothing away from anybody today. It decides what happens when the office is next filled.')
        + '\n\nIt takes effect on the next read, so it applies to meetings whose agenda is already published.',
      confirmLabel: 'Turn the ex officio membership off', danger: true,
    } : {
      title: `Make the Mayor an ex officio member of the ${k.name}?`,
      consequence: (exOfficioMayor
        ? `${exOfficioMayor} will read this committee's confidential pack for every meeting of it, because she holds the office, without being appointed to it and without appearing in the membership below.\n\n`
        : `Whoever holds the office of Mayor will read this committee's confidential pack for every meeting of it, without being appointed to it and without appearing in the membership below. No serving councillor is recorded as Mayor at the moment, so this entitles nobody today and takes effect when the office is filled.\n\n`)
        + `The Deputy Mayor is not included: ${deputy ? deputy.fullName : 'the Deputy'} reads this committee's papers only if appointed to it.`,
      confirmLabel: 'Make the Mayor an ex officio member',
    });
    if (answer === null) return;
    run(() => gov.updateCommittee(k.id, { mayorExOfficio: !on }),
      on ? `The Mayor is no longer an ex officio member of the ${k.name}.` : `The Mayor is now an ex officio member of the ${k.name}.`);
  };

  return (
    <Drawer title={k ? k.name : row.name} subtitle={<span className="lg-fs-md lg-governance-workspace__councillor-record-text"> · {row.code}</span>}
      onClose={onClose} width={760}
      headerActions={access.edit && k ? <button type="button" className="lg-btn--sm" onClick={() => setEditing(true)}>Edit the committee</button> : undefined}>
      <ErrorLine error={err} onDismiss={() => setErr(null)} />
      {confirmNode}
      {/* A read that FAILED must not leave "Loading…" on the screen for ever. The
          failure itself is in the ErrorLine above, so this says which state the
          screen is in rather than repeating it. */}
      {!k ? <div className="lg-text-muted">{err ? 'Nothing could be read about this committee — the failure is above.' : 'Loading…'}</div> : (
        <>
          <div className="lg-flex lg-gap-6 lg-wrap lg-mb-4">
            <Fact label="Code">{k.code}</Fact>
            <Fact label="Kind">{kindName(k.kind)}</Fact>
            <Fact label="Standing">{k.isActive ? 'Current' : 'Wound up'}</Fact>
            {/* A count of nought before the membership has arrived is a claim
                about who is entitled, on the screen that decides it. And "+ the
                Mayor" is added on mayorExOfficioEntitled, never on the setting
                alone: the setting with nobody in office adds nobody. */}
            <Fact label="Entitled today">{members ? `${entitled.length} appointed${exOfficioEntitled ? ' + the Mayor' : ''}` : 'not read yet'}</Fact>
            <Fact label="Meetings">{row.meetings || 0}</Fact>
          </div>

          {k.termsOfReference
            ? <div className="lg-pre-wrap lg-fs-base lg-p-4 lg-mb-4 lg-governance-workspace__committee-record-card">{k.termsOfReference}</div>
            : <div className="lg-fs-md lg-p-4 lg-mb-4 lg-governance-workspace__actions-register-card">No terms of reference have been recorded for this committee.</div>}

          {/* ---- WHAT A REPORT TO THIS BODY IS KEPT FOR -------------------- */}
          <RetentionPanel committee={k} onRecord={() => setRecording(true)} />

          {/* ---- RULING 2, in words, on the committee it applies to -------- */}
          <Panel title="The Mayor, ex officio" tone="soft">
            <div className="lg-fs-base lg-governance-workspace__committee-record-text">
              {exOfficioEntitled ? (
                <>
                  <strong>{exOfficioMayor} is an ex officio member of this committee.</strong>{' '}
                  She reads its confidential pack because she holds the office.{' '}
                  {mayorAppointed
                    ? 'She is also separately appointed to it and appears in the membership below, but the entitlement does not depend on that appointment.'
                    : 'She has not been appointed to the committee and she does not appear in the membership below, so do not read her absence from it as her being shut out.'}{' '}
                  The <b>Deputy Mayor is not</b> an ex officio member of anything:{' '}
                  {deputy ? deputy.fullName : 'the Deputy Mayor'} reads this committee's papers only if appointed to it,
                  like any other councillor.
                </>
              ) : k.mayorExOfficio ? (
                /* THE SETTING IS ON AND IT ENTITLES NOBODY. Said out loud, because
                   an officer who reads "the Mayor is an ex officio member" here and
                   counts her into a quorum has been misled by the screen. */
                <>
                  <strong>The ex officio membership is on, and no serving councillor holds the office of Mayor.</strong>{' '}
                  So nobody is entitled to this committee's closed session ex officio today. Whoever is elected Mayor
                  becomes entitled on their next read, without anybody touching this committee. If that is wrong, the
                  elected members register is where the office is recorded, not here. The <b>Deputy Mayor is not</b> an
                  ex officio member of anything, whoever is in office.
                </>
              ) : (
                <>
                  <strong>The Mayor is not an ex officio member of this committee.</strong>{' '}
                  {exOfficioMayor || 'Whoever holds the office'} reads this committee's confidential pack only if she is
                  appointed to it like anybody else, and she will appear in the membership below if she is. The Deputy
                  Mayor is on the same footing.
                </>
              )}
            </div>
            {mayMaintain ? (
              <div className="lg-mt-3">
                <button type="button" className="lg-btn--sm" disabled={busy} onClick={exOfficio}
                  aria-label={k.mayorExOfficio
                    ? `Turn off the Mayor's ex officio membership of the ${k.name}`
                    : `Make the Mayor an ex officio member of the ${k.name}`}>
                  {k.mayorExOfficio ? 'Turn the ex officio membership off' : 'Make the Mayor an ex officio member'}
                </button>
                <div className="lg-hint lg-mt-2" >
                  {k.mayorExOfficio
                    ? `With it off, the Mayor reads this committee's confidential pack only if she is appointed to it like anybody else.`
                    : `With it on, the Mayor reads this committee's confidential pack for every meeting of it, without being appointed and without appearing in the membership.`}
                </div>
              </div>
            ) : <WhyNotYours what="Whether the Mayor is an ex officio member" />}
          </Panel>

          {/* ---- Who is entitled TODAY ------------------------------------- */}
          <Panel title={members ? `Entitled today (${entitled.length}${exOfficioEntitled ? ' + the Mayor' : ''})` : 'Entitled today'}
            right={mayMaintain ? <button type="button" className="lg-btn--sm" onClick={() => setAppointing(true)}>Appoint a councillor</button> : undefined}>
            {/* RULING 2 WHERE AN OFFICER COUNTS HEADS. The Mayor's entitlement has
                no row behind it, so it is stated here, named, rather than left to
                be inferred from her absence from the list, and it is stated ONLY
                when the server says somebody actually holds it. A head count is
                the one place on this screen where a promised member who does not
                exist turns into a meeting held without a quorum. */}
            {exOfficioEntitled && (
              <div className="lg-mb-3 lg-fs-md lg-p-4 lg-governance-workspace__committee-record-card-2">
                <b>{exOfficioMayor}</b> — <b>entitled ex officio</b>, as Mayor.
                {mayorAppointed
                  ? ' She is also appointed to this committee and appears below; the entitlement does not depend on that.'
                  : ' There is no appointment behind this and there is no row for it in the list below.'}
              </div>
            )}
            {!exOfficioEntitled && k.mayorExOfficio && (
              <div className="lg-mb-3 lg-fs-md lg-p-4 lg-governance-workspace__committee-record-card-2">
                <b>Nobody is entitled ex officio.</b> This committee has the ex officio membership on, and no serving
                councillor is recorded as Mayor, so do not count a Mayor into the numbers below.
              </div>
            )}
            {!members && <div className="lg-text-muted lg-fs-md">Reading the membership…</div>}
            {members && !entitled.length && (
              <div className="lg-fs-md lg-text-muted">
                No appointed councillor is entitled to this committee's closed session today.
                {exOfficioEntitled ? ' Only the Mayor, ex officio, can open its confidential papers.' : ' Nobody can open its confidential papers.'}
              </div>
            )}
            {entitled.map((m) => (
              <MemberRow key={m.id} member={m} mayMaintain={mayMaintain} busy={busy} onAmend={() => setAmending(m)} />
            ))}
            {!mayMaintain && !!(members || []).length && <WhyNotYours what="Appointing a councillor to a committee, or ending an appointment," />}
          </Panel>

          {/* ---- The history, which is not a list of mistakes -------------- */}
          {!!past.length && (
            <Panel title={`No longer entitled (${past.length})`}>
              <Lead>
                These appointments are <b>history, not mistakes</b>. An appointment is never deleted here, because the
                question a council is asked afterwards — by a GIPA applicant, or by the councillor — is who was entitled
                to read a paper <b>on the night</b>, and a deleted row cannot answer it. An appointment that has not
                started yet is listed here too: it is not an entitlement until its start date.
              </Lead>
              {past.map((m) => (
                <MemberRow key={m.id} member={m} mayMaintain={mayMaintain} busy={busy} onAmend={() => setAmending(m)} />
              ))}
            </Panel>
          )}
        </>
      )}

      {appointing && k && (
        <AppointmentDrawer committee={k} member={null} councillors={councillors} members={members || []}
          onClose={() => setAppointing(false)}
          onSaved={(msg) => { setAppointing(false); refresh(msg); }} />
      )}
      {amending && k && (
        <AppointmentDrawer committee={k} member={amending} councillors={councillors} members={members || []}
          onClose={() => setAmending(null)}
          onSaved={(msg) => { setAmending(null); refresh(msg); }} />
      )}
      {editing && k && (
        <EditCommitteeDrawer committee={k} onClose={() => setEditing(false)}
          onSaved={(msg) => { setEditing(false); refresh(msg); }} />
      )}
      {recording && k && (
        <CompositionDrawer committee={k} onClose={() => setRecording(false)}
          onSaved={(msg) => { setRecording(false); refresh(msg); }} />
      )}
    </Drawer>
  );
}

/**
 * WHAT A REPORT TO THIS BODY IS KEPT FOR, on the record that holds the fact it
 * depends on.
 *
 * ---- WHY IT IS HERE AND NOT ONLY ON THE RECORDS MAPPING SCREEN -------------
 *
 * Because the two halves of the answer live in different places and neither is
 * any use alone. The mapping screen knows that a councillor-only sub committee
 * files at FA450-07.01; it does not know, and has no business knowing, which of
 * this council's committees those are. This register knows that. A records
 * officer asked to prove what happens to a report had to hold both screens in
 * their head, and the most common failure of a records system is not a wrong rule,
 * it is a right rule nobody can find.
 *
 * ---- THE THREE STATES, EACH SAID IN WORDS ----------------------------------
 *
 * NOTHING RECORDED. The panel does not show a default dressed up as a decision.
 * It says that nothing sentences this body's reports, names which of the two
 * questions is outstanding (`retention.outstanding`, computed on the server from
 * the same function that resolves the class), and says what that means for the
 * documents: not destroyed, not claimed as State archives, counted as unmapped.
 *
 * RECORDED, NOT MAPPED. The governance half is done and the records half is not.
 * Said separately from the first, because they are finished by different people
 * on different screens and conflating them is how each waits for the other.
 *
 * RECORDED AND MAPPED. The class, its number, the authority, and the one sentence
 * a records officer checks against the instrument — all composed on the SERVER by
 * the same `retentionPhrase` the mapping screen and the disposal register use, so
 * the three of them cannot describe one class three ways.
 *
 * The authority's own words are printed under whichever state applies, because the
 * person reading this is going to be asked to defend the mapping and the quotation
 * is what they will defend it with. It is a RECOMMENDATION with a citation and is
 * labelled as one: nothing in LGERP sentences anything on the strength of it.
 */
function RetentionPanel({ committee, onRecord }: { committee: any; onRecord: () => void }) {
  const r = committee?.retention;
  if (!r) return null;
  const may = !!committee.mayRecordComposition;
  const mapped = r.mapped;
  return (
    <Panel title="What a report to this body is kept for" tone="soft"
      right={may ? (
        <button type="button" className="lg-btn--sm" onClick={onRecord}
          aria-label={`Record the composition of the ${committee.name}`}>
          {r.bodyClass ? 'Change what is recorded' : 'Record the composition'}
        </button>
      ) : undefined}>
      {!r.bodyClass ? (
        <>
          <div className="lg-fs-base lg-governance-workspace__committee-record-text">
            <Chip text="Composition not recorded" fg={WARN} bg={WARN_BG} />{' '}
            <b>Nothing sentences this body's reports.</b>{' '}
            {r.outstanding === 'character' ? (
              <>It is recorded that this body is <b>not comprised of councillors only</b>, so FA450-07.01 does not
              reach it and GA28-01 COMMITTEES does. What is still outstanding is <b>which kind of body it is</b>,
              because GA28-01's classes run from required as State archives down to destroy 5 years after the
              completed date, and the composition alone cannot pick between them. Its terms of reference are what
              say.</>
            ) : (
              <>What is outstanding is <b>whether every member of this body is a councillor</b>. FA450-07.01
              "Council and sub committees of Council" is required as State archives and its own note limits it to a
              body "comprised of Council members only"; a body with community members, staff or another agency's
              representatives on it falls to GA28-01 COMMITTEES instead. The resolution that constituted the body is
              what says.</>
            )}
          </div>
          <div className="lg-fs-md lg-text-muted lg-mt-2 lg-governance-workspace__councillor-seat-drawer-text">
            Until it is recorded, the {r.documents} document{r.documents === 1 ? '' : 's'} on this body's
            {' '}{r.reports} report{r.reports === 1 ? '' : 's'} are <b>not sentenced</b>: counted as unmapped, never
            destroyed, and never claimed as State archives. That is deliberate. A default here would either transfer
            to the State archives a corpus they never asked for, or destroy a business paper that had to be kept, and
            the second cannot be undone.
          </div>
          {KIND_HINT[String(committee.kind)] && (
            <div className="lg-fs-md lg-text-muted lg-mt-2 lg-governance-workspace__councillor-seat-drawer-text">
              This is recorded as a <b>{kindName(committee.kind).toLowerCase()}</b>. {KIND_HINT[String(committee.kind)]}
            </div>
          )}
        </>
      ) : (
        <>
          <div className="lg-fs-base lg-governance-workspace__committee-record-text">
            <b>{r.bodyClassLabel}</b>
            {r.bodyClassDescription && <div className="lg-text-muted lg-mt-1">{r.bodyClassDescription}</div>}
          </div>
          <div className="lg-mt-3 lg-fs-base lg-governance-workspace__committee-record-text">
            {mapped ? (
              <>
                So its reports are filed at{' '}
                <b>{[mapped.classificationNumber, mapped.classificationName].filter(Boolean).join(' ')
                  || `${mapped.authority} ${mapped.classNo}`}</b>
                {' '}({mapped.authority} {mapped.classNo}), and {String(mapped.phrase || '').toLowerCase()}.
                {mapped.authorityStatus && mapped.authorityStatus !== 'in_force' && (
                  <div className="lg-mt-1 lg-text-warning">
                    That class is on an authority that is no longer in force. The Disposal Authorities screen is where
                    a replacement is loaded.
                  </div>
                )}
              </>
            ) : (
              <>
                <Chip text="Not mapped yet" fg={MUT} bg={NEUTRAL_BG} />{' '}
                The composition is recorded, so this body's class is known. <b>Nobody has yet decided which authority
                class it files at</b>, so its reports are still counted as unmapped and are not sentenced. That is the
                records manager's decision, on Administration &rarr; Records Mapping, under &ldquo;Bodies a report is
                made to&rdquo;.
              </>
            )}
          </div>
          <div className="lg-fs-md lg-text-muted lg-mt-2 lg-governance-workspace__councillor-seat-drawer-text">
            {r.documentsSentenced} of {r.documents} document{r.documents === 1 ? '' : 's'} on this body's
            {' '}{r.reports} report{r.reports === 1 ? '' : 's'} carry a sentence.
            {committee.composition && <> Composition recorded as <b>{COMPOSITION[String(committee.composition)]}</b>
              {committee.compositionRecordedBy ? <> by {committee.compositionRecordedBy}</> : null}
              {committee.compositionRecordedAt ? <> on {fmtDate(committee.compositionRecordedAt)}</> : null}.</>}
          </div>
          {committee.compositionBasis && (
            <div className="lg-fs-md lg-mt-2 lg-p-4 lg-mb-4 lg-governance-workspace__retention-panel-card">
              <b>How the council satisfied itself:</b> {committee.compositionBasis}
            </div>
          )}
          {!committee.compositionBasis && (
            <div className="lg-fs-md lg-mt-2 lg-text-warning lg-governance-workspace__councillor-seat-drawer-text">
              Nothing is recorded about how the council satisfied itself of this. An auditor will ask, and the
              resolution or the terms of reference clause is the answer.
            </div>
          )}
        </>
      )}
      {r.authorityNote && (
        <div className="lg-fs-md lg-text-muted lg-mt-3 lg-pt-2 lg-governance-workspace__retention-panel-box">
          <b>What the authority says</b>, quoted, as a recommendation to check rather than a decision iConciergeCRM has
          made: {r.authorityNote}
        </div>
      )}
      {!may && (
        <Lead tone="plain" className="lg-governance-workspace__lead-i10">
          You can see this and cannot change it. Recording a body's composition decides the retention class of every
          report to it, so it needs <b>governance.edit</b> or the records manager's <b>admin.config</b>. It grants
          nobody access to any papers, which is why it does not need governance.confidential.
        </Lead>
      )}
    </Panel>
  );
}

/**
 * RECORDING THE COMPOSITION.
 *
 * Two questions, and the second is asked only when the first makes it relevant:
 * a body comprised of councillors only is FA450-07.01 whatever else is true of
 * it, so pressing an officer for its GA28-01 character would be asking them to
 * answer a question that does not apply and then storing the answer.
 *
 * NOTHING IS PRESELECTED THAT THE COUNCIL HAS NOT SAID. The form opens on what is
 * stored, which is 'unrecorded' until somebody records it, and "Not recorded yet"
 * is an option that stays available so a composition entered by mistake can be
 * taken back to not-answered rather than being left as a wrong fact. `kind` is
 * printed as a PROMPT beside the question and never used as a default: a section
 * 355 committee usually has community members on it and a council can still
 * constitute one of councillors only, and the cost of guessing wrong in one
 * direction is a destruction that cannot be undone.
 */
function CompositionDrawer({ committee, onClose, onSaved }: {
  committee: any; onClose: () => void; onSaved: (msg: string) => void;
}) {
  const form = useDialogForm();
  const [composition, setComposition] = useState(String(committee.composition || 'unrecorded'));
  const [character, setCharacter] = useState(String(committee.bodyCharacter || 'unrecorded'));
  const [basis, setBasis] = useState(committee.compositionBasis || '');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const needsCharacter = composition === 'includes_non_councillors';

  return (
    <Drawer title={`What is the ${committee.name} comprised of?`} onClose={onClose} width={680}
      footer={<>
        <button type="button" className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        {form.whyDisabled}
        <button {...form.saveButton(async () => {
          setBusy(true); setErr(null);
          try {
            /* The character is sent as recorded only where it applies. A body that
               is councillors only is FA450-07.01 and its GA28-01 shape is
               irrelevant, so a value left over from an earlier answer is cleared
               rather than stored as a fact nobody asserted.

               THE NARROWER ROUTE, not the committee PATCH. Recording what a body is
               comprised of is a RECORDS act: it decides how long every report to
               that body is kept, and the person who answers it is a records manager
               rather than whoever maintains the committee. A records manager holding
               admin.config and no governance.edit can answer this and nothing else
               about the committee, which is the whole reason the server offers a
               separate route for it. Sending it through `updateCommittee` worked for
               a governance officer and quietly refused the very people the question
               is for. */
            await gov.recordCommitteeComposition(committee.id, {
              composition,
              bodyCharacter: needsCharacter ? character : 'unrecorded',
              compositionBasis: basis.trim() || null,
            });
            onSaved(`What the ${committee.name} is comprised of has been recorded.`);
          } catch (e: any) { setErr(errText(e)); }
          finally { setBusy(false); }
        }, { busy })} className="lg-btn">Record it</button>
      </>}>
      <ErrorLine error={err} onDismiss={() => setErr(null)} />
      {form.banner}
      <Lead tone="plain" className="lg-gov-soft-card lg-gov-soft-card--lead lg-gov-soft-card--lh16">
        <b>This decides how long every report to this body is kept.</b> FA450-07.01 &ldquo;Council and sub committees
        of Council&rdquo; is <b>required as State archives</b>, and its own note limits it to a body
        &ldquo;comprised of Council members only&rdquo;. A body with community members, council staff or another
        agency&rsquo;s representatives on it is not a sub committee of Council by that note, and falls to GA28-01
        COMMITTEES instead, where the class depends on what kind of body it is and runs from required as State
        archives down to destroy 5 years after the completed date. Until this is recorded, nothing sentences this
        body&rsquo;s reports at all.
      </Lead>
      <div className="lg-field">
        <label className="lg-label" htmlFor="cc-composition">Is every member of this body a councillor?</label>
        <select id="cc-composition" value={composition} onChange={(e) => setComposition(e.target.value)} className="lg-input">
          <option value="unrecorded">Not recorded yet</option>
          <option value="councillors_only">Yes, councillors only — a sub committee of Council</option>
          <option value="includes_non_councillors">No — community members, council staff or another agency</option>
        </select>
        <div className="lg-hint">
          {KIND_HINT[String(committee.kind)] || 'The resolution that constituted the body is what says.'}
          {' '}Leaving it unrecorded is a real answer: this body&rsquo;s reports stay unsentenced, which is safe in
          both directions, rather than being filed on a guess.
        </div>
      </div>
      {needsCharacter && (
        <div className="lg-field">
          <label className="lg-label" htmlFor="cc-character">What kind of body is it?</label>
          <select id="cc-character" value={character} onChange={(e) => setCharacter(e.target.value)} className="lg-input">
            <option value="unrecorded">Not recorded yet</option>
            {Object.keys(CHARACTER_AUTHORITY).map((code) => (
              <option key={code} value={code}>{BODY_CHARACTER[code]}</option>
            ))}
          </select>
          <div className="lg-hint">
            GA28-01&rsquo;s classes differ by what kind of body this is rather than by who sits on it, so the
            composition alone cannot pick one.
            {CHARACTER_AUTHORITY[character]
              ? <> This one points at <b>{CHARACTER_AUTHORITY[character]}</b>, which is the authority&rsquo;s
                recommendation and not a mapping: what the council files it at is decided on Administration &rarr;
                Records Mapping.</>
              : <> Until this is answered, this body&rsquo;s reports are still not sentenced.</>}
          </div>
        </div>
      )}
      <div className="lg-field">
        <label className="lg-label" htmlFor="cc-basis">How did the council satisfy itself of this?</label>
        <textarea id="cc-basis" value={basis} onChange={(e) => setBasis(e.target.value)} rows={3}
          className="lg-input lg-governance-workspace__composition-drawer-textarea"
          placeholder="e.g. Terms of reference clause 4 provides for two community representatives appointed by the General Manager." />
        <div className="lg-hint">
          A retention class follows from this, so an auditor will ask what it rests on. The resolution that
          constituted the body, or the clause of its terms of reference, is the answer. It is not compulsory: a
          composition recorded with the citation to follow is better than eleven committees with nothing recorded at
          all.
        </div>
      </div>
    </Drawer>
  );
}

/** One appointment. The entitlement chip is the SERVER's `isEntitledNow` and
 *  nothing else; the dates are printed beside it as the reason, not as the
 *  calculation. */
function MemberRow({ member, mayMaintain, busy, onAmend }: {
  member: any; mayMaintain: boolean; busy: boolean; onAmend: () => void;
}) {
  const m = member;
  /* Named `standing`, not `chip`: the shared kit owns the word (see the private-chip
     ratchet in db/staffnavtest.js) and this is the wording and the meaning, drawn
     by GovernanceChrome's Chip like every other one in the module. */
  const standing = m.isEntitledNow
    ? { text: 'Entitled today', fg: OK, bg: OK_BG }
    : m.isCurrent
      ? { text: 'Not entitled today', fg: WARN, bg: WARN_BG }
      : { text: 'Appointment closed', fg: MUT, bg: NEUTRAL_BG };
  return (
    <div className="lg-flex lg-gap-3 lg-items-start lg-wrap lg-governance-workspace__councillor-record-box">
      <div className="lg-flex-1 lg-governance-workspace__div-i11">
        <div className="lg-fs-base lg-fw-600">
          {m.councillorName}
          {m.isMayor ? <span className="lg-fs-sm lg-text-muted lg-fw-400"> · Mayor</span>
            : m.isDeputyMayor ? <span className="lg-fs-sm lg-text-muted lg-fw-400"> · Deputy Mayor</span> : null}
        </div>
        <div className="lg-fs-sm lg-text-muted lg-mt-1">
          {roleName(m.role)} · appointed from {fmtDate(m.startDate)}
          {m.endDate ? ` until ${fmtDate(m.endDate)}` : ''}
          {!m.isCurrent ? ' · closed' : ''}
        </div>
        {/* WHICH HALF REFUSED IT. An appointment can be perfectly current and
            entitle nobody, because the councillor holding it has stopped serving:
            deactivated on the elected members register, or past the end of their
            term. That used to be invisible here, because the column this row is
            drawn from tested the appointment and not the councillor, so the row
            said "Entitled today" about somebody who could not open the papers.
            The server reports the two halves separately now, and the row says
            which one it is, because they are corrected in different registers. */}
        {m.councillorNoLongerServing && (
          <div className="lg-fs-md lg-mt-1 lg-text-warning">
            This councillor is no longer serving, so this appointment entitles them to nothing whatever its dates say.
            The elected members register is where that is corrected.
          </div>
        )}
        {m.note && <div className="lg-fs-md lg-mt-1">{m.note}</div>}
      </div>
      <Chip text={standing.text} fg={standing.fg} bg={standing.bg} />
      {mayMaintain && (
        <button type="button" className="lg-btn--sm" disabled={busy}
          aria-label={`Amend or end ${m.councillorName}'s appointment`} onClick={onAmend}>
          Amend or end it
        </button>
      )}
    </div>
  );
}

/**
 * Appointing a councillor, and ending an appointment — the same fields either
 * way, because ending one IS amending it.
 *
 * Two ways to end, and they are not interchangeable, which is why both are here
 * with a sentence each: an END DATE is the last day the appointment applies to
 * and the entitlement lapses the day after; CLOSING IT AT ONCE clears
 * `isCurrent` and is the way to end an appointment that started today or has not
 * started yet, where an end date in the past would be refused.
 */
function AppointmentDrawer({ committee, member, councillors, members, onClose, onSaved }: {
  committee: any; member: any | null; councillors: any[]; members: any[];
  onClose: () => void; onSaved: (msg: string) => void;
}) {
  const form = useDialogForm();
  const { ask, node: confirmNode } = useConfirm();
  const [councillorId, setCouncillorId] = useState(member?.councillorId || '');
  const [role, setRole] = useState(member?.role || 'member');
  const [startDate, setStartDate] = useState(member ? dateValue(member.startDate) : todayIso());
  const [endDate, setEndDate] = useState(member ? dateValue(member.endDate) : '');
  const [note, setNote] = useState(member?.note || '');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /* Somebody already holding a current appointment is not offered: the server
     refuses a second one with a sentence telling the officer to amend the first,
     and offering the name anyway only puts that refusal one click away. */
  const taken = new Set(members.filter((m) => m.isCurrent).map((m) => m.councillorId));
  const choices = councillors.filter((c) => !taken.has(c.id));
  const who = member ? member.councillorName : (councillors.find((c) => c.id === councillorId)?.fullName || 'The councillor');

  const save = async () => {
    setBusy(true); setErr(null);
    try {
      if (member) {
        await gov.updateCommitteeMember(member.id, {
          role, startDate: startDate || null, endDate: endDate || null, note: note.trim() || null,
        });
        onSaved(endDate
          ? `${who}'s appointment to the ${committee.name} now ends on ${fmtDate(endDate)}. The entitlement lapses the day after, on the next read.`
          : `${who}'s appointment to the ${committee.name} was amended.`);
      } else {
        await gov.addCommitteeMember(committee.id, {
          councillorId, role, startDate: startDate || undefined,
          endDate: endDate || undefined, note: note.trim() || undefined,
        });
        onSaved(`${who} was appointed to the ${committee.name} as ${roleName(role).toLowerCase()}, and may read its confidential papers from ${fmtDate(startDate || todayIso())}.`);
      }
    } catch (e: any) { setErr(errText(e)); }
    finally { setBusy(false); }
  };

  const closeNow = async () => {
    if (!member) return;
    const answer = await ask({
      title: `Close ${member.councillorName}'s appointment at once?`,
      consequence: `The appointment stops applying immediately, so ${member.councillorName} can no longer open the confidential pack of any meeting of the ${committee.name}, from the very next read.\n\n`
        + 'The row is kept, with its dates, because the question afterwards is who was entitled on the night. This is the way to end an appointment that started today or has not started yet: an end date before the start date is refused.',
      confirmLabel: 'Close the appointment now', danger: true,
    });
    if (answer === null) return;
    setBusy(true); setErr(null);
    try {
      await gov.updateCommitteeMember(member.id, { isCurrent: false, note: note.trim() || null });
      onSaved(`${member.councillorName}'s appointment to the ${committee.name} is closed. The entitlement is gone from the next read; the record of it is kept.`);
    } catch (e: any) { setErr(errText(e)); }
    finally { setBusy(false); }
  };

  return (
    <Drawer title={member ? `Amend or end an appointment — ${member.councillorName}` : `Appoint a councillor — ${committee.name}`}
      onClose={onClose} width={620}
      footer={<>
        <button type="button" className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        {member && <button type="button" className="lg-btn--ghost lg-governance-workspace__appointment-drawer-btn" disabled={busy}
          aria-label={`Close ${member.councillorName}'s appointment at once`} onClick={closeNow}>Close it at once</button>}
        {form.whyDisabled}
        <button {...form.saveButton(save, { busy })} className="lg-btn">
          {member ? 'Save the change' : 'Appoint them'}
        </button>
      </>}>
      <ErrorLine error={err} onDismiss={() => setErr(null)} />
      {confirmNode}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-fs-md lg-p-4 lg-mb-4 lg-governance-workspace__retention-panel-card">
        An appointment to the <b>{committee.name}</b> is what entitles a councillor to read its confidential
        closed-session papers. It takes effect on the next read, with nothing cached anywhere, and it is never deleted:
        it is ended by its date, or closed at once.
      </div>
      {member ? (
        <div className="lg-field">
          <label className="lg-label" htmlFor="cm-who-fixed">Councillor</label>
          <input id="cm-who-fixed" value={member.councillorName} readOnly className="lg-input lg-governance-workspace__appointment-drawer-input" />
          <div className="lg-hint">
            An appointment belongs to one councillor. To move a seat to somebody else, end this one and appoint them.
            {!member.isCurrent
              ? ' This appointment is closed. Its dates and its note can still be corrected, which is what the record is for, but it cannot be re-opened: appointing them again is a new appointment, with its own dates.'
              : ''}
          </div>
        </div>
      ) : (
        <div className="lg-field">
          <label className="lg-label" htmlFor={form.id('councillorId')}>Councillor<RequiredMark /></label>
          <select {...form.require('councillorId', 'Councillor', councillorId)} value={councillorId}
            onChange={(e) => setCouncillorId(e.target.value)} className="lg-input">
            <option value="">Choose a councillor…</option>
            {choices.map((c) => (
              <option key={c.id} value={c.id}>
                {c.fullName}{c.isMayor ? ' (Mayor)' : c.isDeputyMayor ? ' (Deputy Mayor)' : ''}
              </option>
            ))}
          </select>
          <div className="lg-hint">
            A councillor who already holds a current appointment to this committee is not listed; amend that appointment
            instead of adding a second one.
            {committee.mayorExOfficio ? ' The Mayor is already entitled ex officio, so appointing her changes nothing about what she can read.' : ''}
          </div>
        </div>
      )}
      <div className="lg-field">
        <label className="lg-label" htmlFor="cm-role">Role on the committee</label>
        <select id="cm-role" value={role} onChange={(e) => setRole(e.target.value)} className="lg-input">
          <option value="chair">Chair</option>
          <option value="deputy_chair">Deputy chair</option>
          <option value="member">Member</option>
        </select>
        <div className="lg-hint">The role is what the minutes and the terms of reference call them. All three read the same papers.</div>
      </div>
      <div className="lg-field">
        <label className="lg-label" htmlFor={form.id('startDate')}>Appointed from<RequiredMark /></label>
        <DateInput {...form.require('startDate', 'Appointed from', startDate)} type="date" value={startDate}
          onChange={(e) => setStartDate(e.target.value)} className="lg-input" />
        <div className="lg-hint">Usually the date of the resolution that made the appointment. Before this date the councillor is not entitled to the committee's confidential papers.</div>
      </div>
      <div className="lg-field">
        <label className="lg-label" htmlFor="cm-end">Until (leave empty while the appointment continues)</label>
        <DateInput id="cm-end" type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} className="lg-input" />
        <div className="lg-hint">
          The last day the appointment applies to. The entitlement lapses the day after, on the next read. To end an
          appointment that started today or has not started yet, use <b>Close it at once</b> instead: an end date before
          the start date is refused.
        </div>
      </div>
      <div className="lg-field">
        <label className="lg-label" htmlFor="cm-note">Note (kept with the appointment)</label>
        <input id="cm-note" value={note} onChange={(e) => setNote(e.target.value)} className="lg-input"
          placeholder="e.g. Replaced on the committee by resolution of Council." />
        <div className="lg-hint">This is what the record says about the change years later, so write it for somebody who was not there.</div>
      </div>
    </Drawer>
  );
}

/** A new committee. Nothing here grants anybody anything except the ex officio
 *  tick, which is why that tick is the one control gated on
 *  governance.confidential. */
function NewCommitteeDrawer({ access, onClose, onCreated }: {
  access: GovAccess; onClose: () => void; onCreated: (name: string) => void;
}) {
  const form = useDialogForm();
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [kind, setKind] = useState('committee');
  const [tor, setTor] = useState('');
  const [exOfficio, setExOfficio] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mayMaintain = access.edit && access.confidential;

  return (
    <Drawer title="New committee" onClose={onClose} width={620}
      footer={<>
        <button type="button" className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        {form.whyDisabled}
        <button {...form.saveButton(async () => {
          setBusy(true); setErr(null);
          try {
            /* `mayorExOfficio` is sent ONLY when this officer holds
               governance.confidential: supplying it at all is what makes the
               server require that permission, and the default is on, so an
               officer without it creates the committee the ordinary way rather
               than being refused for agreeing with the default. */
            await gov.createCommittee({
              code: code.trim(), name: name.trim(), kind,
              termsOfReference: tor.trim() || undefined,
              ...(mayMaintain ? { mayorExOfficio: exOfficio } : {}),
            });
            onCreated(name.trim());
          } catch (e: any) { setErr(errText(e)); }
          finally { setBusy(false); }
        }, { busy })} className="lg-btn">Create the committee</button>
      </>}>
      <ErrorLine error={err} onDismiss={() => setErr(null)} />
      {form.banner}
      {form.requiredLegend}
      <div className="lg-field">
        <label className="lg-label" htmlFor={form.id('code')}>Short code<RequiredMark /></label>
        <input {...form.require('code', 'Short code', code)} value={code} onChange={(e) => setCode(e.target.value)} className="lg-input" placeholder="WORKS" />
        <div className="lg-hint">How the committee is referred to on a meeting reference. Stored in upper case.</div>
      </div>
      <div className="lg-field">
        <label className="lg-label" htmlFor={form.id('name')}>Name<RequiredMark /></label>
        <input {...form.require('name', 'Name', name)} value={name} onChange={(e) => setName(e.target.value)} className="lg-input" placeholder="Works and Infrastructure Committee" />
      </div>
      <div className="lg-field">
        <label className="lg-label" htmlFor="nc-kind">Kind</label>
        <select id="nc-kind" value={kind} onChange={(e) => setKind(e.target.value)} className="lg-input">
          <option value="committee">Committee of Council</option>
          <option value="s355">Section 355 committee</option>
          <option value="advisory">Advisory committee</option>
        </select>
      </div>
      <div className="lg-field">
        <label className="lg-label" htmlFor="nc-tor">Terms of reference</label>
        <textarea id="nc-tor" value={tor} onChange={(e) => setTor(e.target.value)} rows={4} className="lg-input lg-governance-workspace__composition-drawer-textarea" />
      </div>
      {mayMaintain ? (
        <div className="lg-field">
          <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center">
            <input type="checkbox" checked={exOfficio} onChange={(e) => setExOfficio(e.target.checked)} />
            The Mayor is an ex officio member of this committee
          </label>
          <div className="lg-hint">
            Ticked, the Mayor reads this committee's confidential pack for every meeting of it without being appointed
            and without appearing in its membership. Unticked, she reads it only if she is appointed to it like anybody
            else. The Deputy Mayor is never ex officio.
          </div>
        </div>
      ) : (
        <Lead tone="plain" className="lg-gov-soft-card lg-gov-soft-card--lead">
          The committee will be created with the <b>Mayor an ex officio member</b>, which is the default: she will read
          its confidential pack for every meeting of it without being appointed to it. Changing that, and appointing
          anybody to the committee, needs the <b>governance.confidential</b> permission as well as governance.edit,
          because both decide who may read a closed session.
        </Lead>
      )}
    </Drawer>
  );
}

/** The committee's own details. A name, a kind, terms of reference and whether
 *  the committee is still on foot grant nobody anything, so this is
 *  governance.edit alone — the ex officio switch is elsewhere, on purpose. */
function EditCommitteeDrawer({ committee, onClose, onSaved }: {
  committee: any; onClose: () => void; onSaved: (msg: string) => void;
}) {
  const form = useDialogForm();
  const [code, setCode] = useState(committee.code || '');
  const [name, setName] = useState(committee.name || '');
  const [kind, setKind] = useState(committee.kind || 'committee');
  const [tor, setTor] = useState(committee.termsOfReference || '');
  const [isActive, setIsActive] = useState(!!committee.isActive);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  return (
    <Drawer title={`Edit the ${committee.name}`} onClose={onClose} width={620}
      footer={<>
        <button type="button" className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        {form.whyDisabled}
        <button {...form.saveButton(async () => {
          setBusy(true); setErr(null);
          try {
            await gov.updateCommittee(committee.id, {
              code: code.trim(), name: name.trim(), kind,
              termsOfReference: tor.trim() || null, isActive,
            });
            onSaved(`${name.trim()} was updated.`);
          } catch (e: any) { setErr(errText(e)); }
          finally { setBusy(false); }
        }, { busy })} className="lg-btn">Save the committee</button>
      </>}>
      <ErrorLine error={err} onDismiss={() => setErr(null)} />
      {form.banner}
      {form.requiredLegend}
      <div className="lg-field">
        <label className="lg-label" htmlFor={form.id('code')}>Short code<RequiredMark /></label>
        <input {...form.require('code', 'Short code', code)} value={code} onChange={(e) => setCode(e.target.value)} className="lg-input" />
      </div>
      <div className="lg-field">
        <label className="lg-label" htmlFor={form.id('name')}>Name<RequiredMark /></label>
        <input {...form.require('name', 'Name', name)} value={name} onChange={(e) => setName(e.target.value)} className="lg-input" />
      </div>
      <div className="lg-field">
        <label className="lg-label" htmlFor="ec-kind">Kind</label>
        <select id="ec-kind" value={kind} onChange={(e) => setKind(e.target.value)} className="lg-input">
          <option value="committee">Committee of Council</option>
          <option value="s355">Section 355 committee</option>
          <option value="advisory">Advisory committee</option>
        </select>
      </div>
      <div className="lg-field">
        <label className="lg-label" htmlFor="ec-tor">Terms of reference</label>
        <textarea id="ec-tor" value={tor} onChange={(e) => setTor(e.target.value)} rows={5} className="lg-input lg-governance-workspace__composition-drawer-textarea" />
      </div>
      <div className="lg-field">
        <label className="lg-fs-md lg-flex lg-gap-2 lg-items-center">
          <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />
          This committee is still on foot
        </label>
        <div className="lg-hint">
          Untick it when the council winds the committee up. It stays in this register, with its membership and its
          meetings, because the record of who was entitled to read a closed session has to survive the committee. A
          committee that is not on foot cannot be given a new meeting.
        </div>
      </div>
    </Drawer>
  );
}

// ===========================================================================
//  THE PUBLIC RECORD (§3.9, §9)
//
//  Everything below reads `govPublic` — the anonymous portal endpoints, which
//  read the public SQL views. There is no staff call anywhere in this section
//  and there must not be one: this screen exists so a governance officer can
//  see the published record as the public sees it, and a single staff-scoped
//  read would make it something else while still looking the same.
// ===========================================================================
function PublicRecord() {
  const [decisions, setDecisions] = useState<any[]>([]);
  const [meetings, setMeetings] = useState<any[]>([]);
  const [q, setQ] = useState('');
  const [outcome, setOutcome] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<any | null>(null);
  const [openMeeting, setOpenMeeting] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  /* Kept apart from `err` for the same reason as the reports register above: a
     failed meeting filter and a failed decision search are different pieces of
     news, and only the second one is a reason for this grid to be empty. This
     register is the public record, so a search that silently returned nothing
     would read as "the council never resolved that". */
  const [decisionsErr, setDecisionsErr] = useState<string | null>(null);

  // Swallowed: the meetings fill this register's meeting filter.
  useEffect(() => { govPublic.meetings().then(setMeetings).catch((e) => { setMeetings([]); setErr(`The meetings could not be loaded, so the meeting filter is empty. ${errText(e)}`); }); }, []);
  useEffect(() => {
    setBusy(true);
    const h = setTimeout(() => {
      govPublic.decisions({ q: q.trim() || undefined, outcome: outcome || undefined, from: from || undefined, to: to || undefined, limit: 200 })
        .then((r) => { setDecisions(r); setDecisionsErr(null); })
        .catch((e) => { setDecisions([]); setDecisionsErr(errText(e)); })
        .finally(() => setBusy(false));
    }, 300);
    return () => clearTimeout(h);
  }, [q, outcome, from, to]);

  const columns: GridCol[] = [
    {
      key: 'body', label: 'Decision', value: (r) => `${r.resolutionNo} ${r.itemTitle} ${r.body}`,
      render: (r) => <div><b>{r.itemTitle}</b><div className="lg-fs-md lg-mt-1">{String(r.body).slice(0, 180)}{String(r.body).length > 180 ? '…' : ''}</div></div>,
      filterCell: (
        <input aria-label="Search the decision register by wording, item, resolution number or meeting" placeholder="Wording, item, resolution no., meeting…"
          className="lg-filter-input lg-fs-md lg-governance-workspace__reports-register-input" value={q} onChange={(e) => setQ(e.target.value)} />
      ),
    },
    { key: 'resolutionNo', label: 'Resolution', width: 130, value: (r) => r.resolutionNo, render: (r) => <b>{r.resolutionNo}</b> },
    {
      key: 'meetingTitle', label: 'Meeting', width: 250, value: (r) => r.meetingTitle,
      render: (r) => <div className="lg-fs-md">{r.meetingTitle}<div className="lg-text-muted">{fmtDate(r.meetingDate)} · item {r.itemNo}</div></div>,
      filterCell: (
        <div className="lg-flex lg-items-center lg-gap-1">
          <DateInput type="date" aria-label="Decisions on or after this date" className="lg-filter-input lg-cell-ctl" wrapClassName="lg-date-input--fill lg-governance-workspace__dateinput-wrap-i5" value={from} onChange={(e) => setFrom(e.target.value)} />
          <span aria-hidden="true" className="lg-text-muted">–</span>
          <DateInput type="date" aria-label="Decisions on or before this date" className="lg-filter-input lg-cell-ctl" wrapClassName="lg-date-input--fill lg-governance-workspace__dateinput-wrap-i6" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
      ),
    },
    {
      key: 'outcome', label: 'Outcome', width: 190, value: (r) => r.outcome,
      render: (r) => (
        <div>
          <Chip text={String(r.outcome).replace(/_/g, ' ')} fg={String(r.outcome).startsWith('carried') ? OK : DANGER} bg={String(r.outcome).startsWith('carried') ? OK_BG : DANGER_BG} />
          <div className="lg-fs-sm lg-text-muted lg-mt-1">{r.votesFor} for, {r.votesAgainst} against{r.divisionCalled ? ', on a division' : ''}</div>
        </div>
      ),
      filterCell: (
        <select aria-label="Filter by outcome" className="lg-filter-input lg-cell-ctl lg-cell-ctl--w180" value={outcome} onChange={(e) => setOutcome(e.target.value)}>
          <option value="">Any outcome</option>
          {['carried', 'carried_unanimously', 'lost', 'tied_chair_casting', 'deferred', 'withdrawn'].map((o) => <option key={o} value={o}>{o.replace(/_/g, ' ')}</option>)}
        </select>
      ),
    },
  ];

  return (
    <>
      <ErrorLine error={err} onDismiss={() => setErr(null)} />
      <div className="lg-p-4 lg-mb-4 lg-governance-workspace__actions-register-card">
        <strong>This is the public record, read through the public endpoints.</strong> Everything here comes from the same anonymous
        routes a resident's browser calls, which read the published views — so a confidential item is not filtered out of this page,
        it is not in the source this page is built from. Published agendas and minutes appear here the moment they are published,
        and every non-confidential resolution enters the register with the minutes.
      </div>

      <Panel title={`Published meetings (${meetings.length})`}>
        {!meetings.length && <div className="lg-fs-md lg-text-muted">Nothing has been published yet.</div>}
        {meetings.map((m) => (
          <div key={m.id} className="lg-flex lg-gap-3 lg-items-baseline lg-wrap lg-governance-workspace__councillor-record-box">
            <button type="button" className="lg-p-0 lg-text-brand lg-pointer lg-governance-workspace__public-record-btn"
              onClick={() => setOpenMeeting(m.id)}>{m.title}</button>
            <span className="lg-fs-md lg-text-muted">{fmtDate(m.meetingDate)} · {m.meetingTypeName}</span>
            <span className="lg-flex-1" />
            {m.agendaPublishedAt && <Chip text={`Agenda · ${m.agendaItems} items`} fg={INK} bg={BRAND_CHIP} />}
            {m.minutesPublishedAt && <Chip text={`Minutes · ${m.minuteItems} items`} fg={INK} bg={BRAND_CHIP} />}
            {m.minutesConfirmedAt ? <Chip text="Confirmed" fg={OK} bg={OK_BG} /> : m.minutesPublishedAt ? <Chip text="Draft minutes" fg={WARN} bg={WARN_BG} /> : null}
          </div>
        ))}
      </Panel>

      <h2 className="lg-fs-md lg-fw-700 lg-uppercase lg-text-muted lg-governance-workspace__public-record-heading">
        Decision register
      </h2>
      <DataGrid gridId="gov:decisions" columns={columns} rows={decisions} error={decisionsErr} serverFiltered onRowClick={setOpen}
        actions={[{ label: 'Open the decision', onClick: setOpen }]}
        empty={emptyState('No decisions recorded yet.', 'A decision is a resolution the council has carried, taken straight from the minutes. They appear here as meetings are minuted, and are what the public record is built from.')}
        toolbarExtra={<span role="status" className="lg-fs-md lg-text-muted">{busy ? 'Searching…' : `${decisions.length} published decision${decisions.length === 1 ? '' : 's'}`}</span>} />

      {open && <PublicDecision id={open.id} onClose={() => setOpen(null)} />}
      {openMeeting && <PublicMeeting id={openMeeting} onClose={() => setOpenMeeting(null)} />}
    </>
  );
}

function PublicDecision({ id, onClose }: { id: string; onClose: () => void }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { govPublic.decision(id).then(setD).catch((e) => setErr(errText(e))); }, [id]);
  return (
    <Drawer title={d ? `Resolution ${d.resolutionNo}` : 'Decision'} onClose={onClose} width={640} dismissOnBackdrop>
      <ErrorLine error={err} />
      {!d ? <div className="lg-text-muted">Loading…</div> : (
        <>
          <div className="lg-flex lg-gap-6 lg-wrap lg-mb-4">
            <Fact label="Meeting">{d.meetingTitle}</Fact>
            <Fact label="Date">{fmtDate(d.meetingDate)}</Fact>
            <Fact label="Item">{d.itemNo} — {d.itemTitle}</Fact>
            <Fact label="Outcome">{String(d.outcome).replace(/_/g, ' ')}</Fact>
          </div>
          <div className="lg-pre-wrap lg-fs-base lg-p-4 lg-mb-4 lg-governance-workspace__committee-record-card">{d.body}</div>
          <Panel title="The vote">
            <div className="lg-fs-base">{d.votesFor} for, {d.votesAgainst} against{d.votesAbstain ? `, ${d.votesAbstain} abstained` : ''}{d.divisionCalled ? ', on a division' : ' (on the voices)'}.</div>
            {d.divisionCalled && d.votes && (
              <div className="lg-mt-2">
                {d.votes.map((v: any, i: number) => (
                  <div key={i} className="lg-flex lg-gap-2 lg-items-baseline lg-fs-md lg-governance-workspace__public-decision-block">
                    <Chip text={v.vote} fg={v.vote === 'for' ? OK : v.vote === 'against' ? DANGER : MUT} bg={v.vote === 'for' ? OK_BG : v.vote === 'against' ? DANGER_BG : NEUTRAL_BG} />
                    <span>{v.name}</span><span className="lg-text-muted">{v.ward}</span>
                  </div>
                ))}
                <div className="lg-hint">A division is a public record of how each councillor voted — that is what calling one is for.</div>
              </div>
            )}
          </Panel>
          {d.recordingUrl && (
            <a href={d.recordingOffsetSeconds ? `${d.recordingUrl}#t=${d.recordingOffsetSeconds}` : d.recordingUrl}
              target="_blank" rel="noopener noreferrer" className="lg-fs-base lg-text-brand">
              Watch this item in the meeting recording ↗
            </a>
          )}
        </>
      )}
    </Drawer>
  );
}

function PublicMeeting({ id, onClose }: { id: string; onClose: () => void }) {
  const [m, setM] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { govPublic.meeting(id).then(setM).catch((e) => setErr(errText(e))); }, [id]);
  return (
    <Drawer title={m ? m.title : 'Meeting'} onClose={onClose} width={760} dismissOnBackdrop>
      <ErrorLine error={err} />
      {!m ? <div className="lg-text-muted">Loading…</div> : (
        <>
          <div className="lg-flex lg-gap-6 lg-wrap lg-mb-4">
            <Fact label="Date">{fmtDate(m.meetingDate)}, {m.startTime}</Fact>
            <Fact label="Where">{m.location}</Fact>
            <Fact label="Agenda published">{m.agendaPublishedAt ? fmtDate(m.agendaPublishedAt) : 'not published'}</Fact>
            <Fact label="Minutes">{m.minutesConfirmedAt ? `confirmed ${fmtDate(m.minutesConfirmedAt)}` : m.minutesPublishedAt ? `draft, published ${fmtDate(m.minutesPublishedAt)}` : 'not published'}</Fact>
          </div>
          <Panel title={`Agenda (${(m.agenda || []).length} items)`}>
            {(m.agenda || []).map((a: any) => (
              <div key={a.id} className="lg-fs-base lg-governance-workspace__councillor-record-box">
                <strong>{a.itemNo}</strong> — {a.title}
                {a.summary && <div className="lg-fs-md lg-text-muted">{a.summary}</div>}
              </div>
            ))}
          </Panel>
          <Panel title={`Minutes (${(m.minutes || []).length} items)`}>
            {!m.minutes?.length && <div className="lg-fs-md lg-text-muted">The minutes of this meeting have not been published.</div>}
            {(m.minutes || []).map((mi: any) => (
              <div key={mi.id} className="lg-governance-workspace__councillor-record-box">
                <div className="lg-fs-base lg-fw-700">{mi.itemNo} — {mi.title}</div>
                <div className="lg-pre-wrap lg-fs-md lg-mt-1">{mi.body}</div>
                <div className="lg-fs-sm lg-text-muted lg-mt-1">
                  {mi.minutesStatus === 'confirmed' ? 'Confirmed minutes.' : 'Draft minutes, to be confirmed at the next meeting.'}
                </div>
              </div>
            ))}
          </Panel>
        </>
      )}
    </Drawer>
  );
}
