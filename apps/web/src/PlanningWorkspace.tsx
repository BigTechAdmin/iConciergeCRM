import { IntegrationPointer } from './IntegrationPointer';
import { Drawer } from './Drawer';
import { AgencyMessagesPanel } from './AgencyConnections';
import { useEffect, useId, useMemo, useState } from 'react';
import { FloatList } from './FloatList';
import { Lead } from './ScreenTabs';
import { DIcon, KpiTiles, DashCard, DashTwoCol, Worklist, type KpiTile, type WorkItem } from './DashKit';
import { CardFields, cardPayDto, cardReady, cardExpired } from './CardFields';
import { api, auth } from './api';
import { MUT, PURPLE, BRAND, BRAND_EDGE, fmtDate, fmtDateTime, fmtMoney, fmtMoneyRounded, useFlash, StatusChip, cssVars, cssPx } from './ui';
import { useDialog, useConfirm, useDialogForm, RequiredMark } from './Dialog';
import { CustomerForm } from './CustomerForm';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { TypeMappingPanel } from './RecordsMapping';
import { RecordSentencePanel } from './RecordSentence';
import { FileDocuments } from './FileDocuments';
import { CappedRegisterNotice, RegisterCountLine, countUnavailable, type CountState } from './CappedRegisterNotice';
import { DataGrid, GridCol, GridAction, emptyState, EmptyStateLink } from './DataGrid';
import { PasswordInput } from './PasswordInput';
import { DateInput } from './DateInput';
import './styles/screens/batch3.css';

/* Building & Planning / Development Assessment.
 *
 * A unified application register where the TYPE (DA / CDC / CC / OC / Subdivision
 * Certificate / s68 / s4.55 modification) drives the workflow, the NSW statutory
 * assessment clock, notification and fees. The standout is the statutory clock —
 * net assessment days that STOP while further information is awaited — surfaced
 * prominently on every application and on a dashboard watchlist. Built to receive
 * applications from the NSW Planning Portal (the PAN + source are stored). */

/* `fmtMoney` and `fmtDate` were this file's own pair, and the money one called
   `toLocaleString(undefined, ...)` — the `undefined` locale is the WORKSTATION's,
   so a development application fee read $1,320 on one desk and $1.320 on the
   next, and the whole-dollar rounding quietly dropped the cents off a fee that
   has them. Both now come from ui.ts with every other screen's.
   `today` stays: it seeds date INPUTS and values sent to the API, which must be
   ISO yyyy-mm-dd, and is not a display format. */
const today = () => new Date().toISOString().slice(0, 10);

function Badge({ color, label }: { color?: string; label: string }) {
  /* The colour of a DA status is CONFIGURED BY THE COUNCIL, in the product's own
     admin screens, so it is passed as `color` and keeps going through
     chipColors() exactly as it did — the shared chip's own tones are for the
     statuses nobody configured. This is the case the kit deliberately left
     alone; only the shape is now shared. */
  return <StatusChip label={label} color={color} />;
}

const DET_COLOR: Record<string, string> = { approved: 'var(--lg-success)', deferred: 'var(--lg-olive-750)', refused: 'var(--lg-red-550)', withdrawn: 'var(--lg-grey-550)' };

// Per-category search screens (surfaced as separate left-hand menu items).
export const PLAN_SEARCHES: Array<{ key: string; label: string; category?: string }> = [
  { key: 'applications', label: 'All Applications' },
  { key: 'applications:development', label: 'Development Applications', category: 'development' },
  { key: 'applications:modification', label: 'Modifications (s4.55)', category: 'modification' },
  { key: 'applications:complying', label: 'Complying Development', category: 'complying' },
  { key: 'applications:construction', label: 'Construction Certificates', category: 'construction' },
  { key: 'applications:occupation', label: 'Occupation Certificates', category: 'occupation' },
  { key: 'applications:subdivision', label: 'Subdivisions', category: 'subdivision' },
  { key: 'applications:approval', label: 's68 Approvals', category: 'approval' },
];
// The full ordered set of left-hand menu items for the module.
export const PLAN_TABS: Array<{ key: string; label: string }> = [
  { key: 'dashboard', label: 'Dashboard' },
  ...PLAN_SEARCHES,
  { key: 'register', label: 'Register' }, { key: 'statistics', label: 'Statistics' },
  { key: 'types', label: 'Application Types' }, { key: 'conditions', label: 'Conditions Library' }, { key: 'portal', label: 'Portal' },
];
const TITLES: Record<string, string> = { dashboard: 'Dashboard', register: 'Determination Register', statistics: 'Statistics', types: 'Application Types', conditions: 'Conditions Library', portal: 'NSW Planning Portal' };

type PlanNav = { onOpenProperty?: (id: string) => void; onOpenCustomer?: (id: string) => void };

export function PlanningWorkspace({ tab: initialTab = 'dashboard', action, canEdit = true, canConfig = true, canDetermine = true, onOpenProperty, onOpenCustomer }: { tab?: string; action?: { kind: string; id?: string; nonce: number } | null; canEdit?: boolean; canConfig?: boolean; canDetermine?: boolean } & PlanNav) {
  const [tab, setTab] = useState(initialTab);
  const [openApp, setOpenApp] = useState<string | null>(null);
  const [appFilter, setAppFilter] = useState<any>(null);
  // Cross-module deep link: open a specific application by id (e.g. from a customer).
  useEffect(() => { if (action?.kind === 'open' && action.id) { setTab('applications'); setOpenApp(action.id); } }, [action?.nonce]);
  const navLinks: PlanNav = { onOpenProperty, onOpenCustomer };
  const openApplication = (id: string) => { setOpenApp(id); };
  const goApplications = (filter: any) => { setAppFilter(filter); setTab('applications'); };
  const [base, category] = tab.split(':');
  const search = PLAN_SEARCHES.find((s) => s.key === tab);
  const title = base === 'applications' ? (search?.label || 'Applications') : (TITLES[base] || 'Building & Planning');
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Building & Planning', title)} />
      <div className="lg-p-5">
        {base === 'dashboard' && <Dashboard onOpen={openApplication} onNav={goApplications} onRegister={() => setTab('register')} />}
        {base === 'applications' && <Applications key={tab} category={category} title={search?.label} initialFilter={appFilter} canEdit={canEdit} canDetermine={canDetermine} openId={openApp} onOpenHandled={() => setOpenApp(null)} nav={navLinks} />}
        {base === 'register' && <Register onOpen={openApplication} onGoApplications={() => setTab('applications')} />}
        {base === 'statistics' && <Statistics />}
        {/* The application-type catalogue is council-wide configuration (admin.config
            on the server), not an assessor's casework — see planning.controller. */}
        {base === 'types' && <ApplicationTypes canEdit={canConfig} />}
        {base === 'conditions' && <ConditionsLibrary canEdit={canEdit} />}
        {base === 'portal' && <IntegrationPointer integration="planningportal" name="The NSW Planning Portal connection" note="Applications it brings in appear in the registers here." />}
      </div>
      {openApp && base !== 'applications' && <AppDetail id={openApp} canEdit={canEdit} canDetermine={canDetermine} onClose={() => setOpenApp(null)} onChanged={() => {}} nav={navLinks} />}
    </div>
  );
}

/* The line the clock meter prints under its bar, as a function the row that
 * CONTAINS a meter can call too. The watchlist row reads "DA-2026/0001 ·
 * 158 Beardy St, Armidale · 18 days left" and was named "Open DA-2026/0001,
 * 158 Beardy St, Armidale": the name dropped the last thing the officer can
 * read on the row, so someone driving the screen by voice and saying what is
 * in front of them matched nothing (WCAG 2.5.3 Label in Name, Level A). One
 * function, so the words in the name and the words on the screen cannot drift. */
function clockText(app: any): string {
  const statutory = Number(app.statutoryDays || 40);
  const elapsed = Number(app.clockElapsed || 0);
  const remaining = Number(app.clockRemaining ?? (statutory - elapsed));
  if (app.determinationDate) return `${elapsed} days (determined)`;
  return app.isOverdue ? `${Math.abs(remaining)} days over` : `${remaining} days left`;
}

// ---- The statutory clock meter ---------------------------------------------
function ClockMeter({ app, size = 'lg' }: { app: any; size?: 'lg' | 'sm' }) {
  const statutory = Number(app.statutoryDays || 40);
  const elapsed = Number(app.clockElapsed || 0);
  const remaining = Number(app.clockRemaining ?? (statutory - elapsed));
  const determined = !!app.determinationDate;
  const overdue = !!app.isOverdue;
  const pct = Math.min(100, Math.max(0, (elapsed / Math.max(1, statutory)) * 100));
  const barColor = determined ? 'var(--lg-success)' : overdue ? 'var(--lg-red-550)' : remaining <= 7 ? 'var(--lg-warning)' : PURPLE;
  // The panel's border was `${barColor}33`. The three status branches are real
  // hexes and can take an alpha suffix; the healthy branch is the brand, which is
  // now a var() reference, and "var(…)33" is not a colour — the panel would lose
  // its edge on exactly the case that is not an exception.
  const barEdge = determined ? 'color-mix(in srgb, var(--lg-success) 20%, transparent)' : overdue ? 'color-mix(in srgb, var(--lg-red-550) 20%, transparent)' : remaining <= 7 ? 'color-mix(in srgb, var(--lg-warning) 20%, transparent)' : BRAND_EDGE;
  const stopped = !!app.clockStoppedSince;
  if (size === 'sm') {
    return (
      <div className="lg-planning-workspace__div-i1">
        <div className="lg-planning-workspace__clock-meter-box">
          <div className="lg-planning-workspace__clock-meter-box-2 lg-planning-workspace__div-i2" style={cssVars({ '--lg-planning-workspace-i2-width': cssPx(`${pct}%`), '--lg-planning-workspace-i2-background': cssPx(barColor) })} />
        </div>
        <div className={`lg-fs-xs lg-mt-1 ${(overdue) ? 'lg-planning-workspace__div-i3--v1a' : 'lg-planning-workspace__div-i3--v1b'}`}>
          {clockText(app)}
        </div>
      </div>
    );
  }
  return (
    <div className="lg-p-5 lg-planning-workspace__clock-meter-box-3 lg-planning-workspace__div-i4" style={cssVars({ '--lg-planning-workspace-i4-border': cssPx(`1px solid ${barEdge}`) })}>
      <div className="lg-flex lg-justify-between lg-items-baseline lg-mb-3">
        <div className="lg-fw-700 lg-text-brand">Statutory clock</div>
        {stopped && <Badge label="Clock stopped" />}
        {overdue && !determined && <Badge color="var(--lg-red-550)" label="Overdue" />}
        {determined && <Badge color="var(--lg-success)" label="Determined" />}
      </div>
      <div className="lg-flex lg-gap-5 lg-items-end lg-mb-3">
        <div><div className="lg-fw-800 lg-planning-workspace__clock-meter-box-4 lg-planning-workspace__div-i5" style={cssVars({ '--lg-planning-workspace-i5-color': cssPx(barColor) })}>{elapsed}</div><div className="lg-fs-sm lg-text-muted">net days elapsed</div></div>
        <div className="lg-fs-2xl lg-text-muted lg-pb-1">/</div>
        <div><div className="lg-fs-2xl lg-fw-700 lg-text-muted lg-planning-workspace__clock-meter-box-5">{statutory}</div><div className="lg-fs-sm lg-text-muted">day period</div></div>
        <div className="lg-flex-1" />
        {!determined && <div className="lg-text-right"><div className="lg-fw-800 lg-planning-workspace__clock-meter-box-6 lg-planning-workspace__div-i6" style={cssVars({ '--lg-planning-workspace-i6-color': cssPx(barColor) })}>{overdue ? `+${Math.abs(remaining)}` : remaining}</div><div className="lg-fs-sm lg-text-muted">{overdue ? 'days over' : 'days remaining'}</div></div>}
      </div>
      <div className="lg-planning-workspace__clock-meter-box-7">
        <div className="lg-planning-workspace__clock-meter-box-8 lg-planning-workspace__div-i7" style={cssVars({ '--lg-planning-workspace-i7-width': cssPx(`${pct}%`), '--lg-planning-workspace-i7-background': cssPx(barColor) })} />
      </div>
      {Number(app.clockStoppedDays) > 0 && <div className="lg-fs-sm lg-text-muted lg-mt-2">{app.clockStoppedDays} day{Number(app.clockStoppedDays) === 1 ? '' : 's'} excluded (stop-the-clock while awaiting information).</div>}
    </div>
  );
}

// ---- Dashboard --------------------------------------------------------------
/* A tile with an `onClick` is a control, and as a <div> it could be neither
 * reached nor operated from a keyboard (WCAG 2.1.1). A real button when it does
 * something, a plain tile when it is only a figure, so nothing that does
 * nothing sits in the tab order. */
function Tile({ label, value, color, onClick }: { label: string; value: any; color?: string; onClick?: () => void }) {
  const El: any = onClick ? 'button' : 'div';
  return <El {...(onClick ? { type: 'button', onClick, 'aria-label': `${label}: ${value}. View these applications.` } : {})}
    title={onClick ? 'View these applications' : undefined}
    className={`lg-planning-workspace__tile${onClick ? ' lg-planning-workspace__tile--open' : ''}`}>
    <div className="lg-fw-800 lg-planning-workspace__tile-box lg-planning-workspace__div-i8" style={cssVars({ '--lg-planning-workspace-i8-color': cssPx(color || PURPLE) })}>{value}</div>
    <div className="lg-fs-md lg-text-muted lg-mt-1 lg-flex lg-items-center lg-gap-1">{label}{onClick && <span className="lg-text-muted lg-fs-sm">›</span>}</div>
  </El>;
}
function Dashboard({ onOpen, onNav, onRegister }: { onOpen: (id: string) => void; onNav: (filter: any) => void; onRegister: () => void }) {
  const [d, setD] = useState<any>(null);
  /* Swallowed, this left "Loading…" on the screen for ever: the overdue tile,
     the one that says which applications have run past their statutory clock,
     simply never arrived and nothing said so. */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.planDashboard().then((r) => { setD(r); setErr(null); }).catch((e: any) => { setD(null); setErr(e?.message || String(e)); }); }, []);
  if (err) return <div className="lg-err" role="alert">The planning dashboard could not be loaded, so none of its figures, including the overdue count, are shown. {err}</div>;
  if (!d) return <div className="lg-text-muted">Loading…</div>;

  // Severity KPI tiles — overdue (past statutory clock) is bad-when-present, and
  // awaiting-information reads as a warning; determined-this-month is a good sign.
  const tiles: KpiTile[] = [
    { label: 'Open applications', value: d.openApplications, onClick: () => onNav({ open: 'true' }) },
    { label: 'Overdue (statutory)', value: d.overdue, onClick: () => onNav({ overdue: 'true' }), severity: d.overdue > 0 ? 'crit' : 'good',
      context: d.openApplications > 0 && d.overdue > 0 ? `${Math.round((d.overdue / d.openApplications) * 100)}% of open work` : undefined },
    { label: 'On notification', value: d.onNotification, onClick: () => onNav({ status: 'on_notification' }) },
    { label: 'Awaiting information', value: d.awaitingInfo, onClick: () => onNav({ status: 'awaiting_info' }), severity: d.awaitingInfo > 0 ? 'warn' : undefined },
    { label: 'Determined this month', value: d.determinedThisMonth, onClick: onRegister, severity: 'good' },
  ];

  // Overdue referrals → needs-attention worklist.
  const referrals: WorkItem[] = (d.overdueReferrals || []).map((r: any) => ({
    id: r.id, title: r.bodyName, meta: r.applicationNumber,
    tag: `due ${fmtDate(r.dueDate)}`, tagKind: 'crit' as const, onClick: () => onOpen(r.applicationId),
  }));
  const byType = (d.byType || []).filter((t: any) => Number(t.open) > 0);

  return (
    <div>
      <KpiTiles items={tiles} />
      <DashTwoCol
        main={
          <DashCard title="Clock watchlist" sub="closest to the statutory deadline" pad={false}>
            {(d.watchlist || []).length === 0
              ? <div className="lg-text-muted lg-fs-md lg-planning-workspace__dashboard-box">No open applications.</div>
              : (d.watchlist || []).map((w: any, i: number) => (
                /* Opening an application from the clock watchlist was `onClick`
                   on a div: mouse-only (WCAG 2.1.1). A real button, styled
                   flush so the row looks exactly as it did. */
                <button key={w.id} type="button" onClick={() => onOpen(w.id)}
                  aria-label={`${w.applicationNumber}, ${w.propertyAddress || w.typeName}, ${clockText(w)}, open this application`}
                  className={`lg-w-full lg-text-left lg-flex lg-items-center lg-gap-3 lg-pointer lg-planning-workspace__dashboard-btn lg-planning-workspace__watch--hover ${(i < d.watchlist.length - 1) ? 'lg-planning-workspace__button-i9--v1a' : 'lg-planning-workspace__button-i9--v1b'}`}>
                  <span className="lg-fw-700 lg-text-brand lg-planning-workspace__dashboard-w-96">{w.applicationNumber}</span>
                  <span className="lg-flex-1 lg-fs-md lg-nowrap lg-planning-workspace__dashboard-text lg-planning-workspace__span-i10" title={w.propertyAddress || w.typeName}>{w.propertyAddress || w.typeName}</span>
                  <ClockMeter app={w} size="sm" />
                </button>
              ))}
          </DashCard>
        }
        rail={<>
          <DashCard title="Overdue referrals" sub={referrals.length ? `${referrals.length} pending` : undefined} pad={false}>
            <Worklist items={referrals} empty="None overdue." />
          </DashCard>
          <DashCard title="Open by type">
            {byType.length === 0
              ? <div className="lg-text-muted lg-fs-md">No open applications.</div>
              : byType.map((t: any) => (
                <div key={t.typeName} className="lg-flex lg-justify-between lg-fs-md lg-planning-workspace__dashboard-box-2"><span>{t.typeName}</span><b className="lg-text-ink">{t.open}</b></div>
              ))}
          </DashCard>
        </>}
      />
    </div>
  );
}

// ---- Applications register --------------------------------------------------
function Applications({ category, title, initialFilter, canEdit, canDetermine, openId, onOpenHandled, nav }: { category?: string; title?: string; initialFilter?: any; canEdit: boolean; canDetermine: boolean; openId: string | null; onOpenHandled: () => void; nav: PlanNav }) {
  const [rows, setRows] = useState<any[]>([]);
  const [lodge, setLodge] = useState(false);
  const [view, setView] = useState<string | null>(null);
  /* One confirmation, one duration, cleared on unmount — useFlash in ui.ts.
     This screen ran its own 4-second timer over its own banner state, one of the
     nine different lengths of time the product showed the same kind of sentence
     for. */
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const [key, setKey] = useState(0);
  const [filter, setFilter] = useState<{ open?: string; overdue?: string; status?: string }>(initialFilter || { open: 'true' });
  /* `.catch(() => setRows([]))` drew an empty register over a refused or broken
     read, so "you may not see these" and "there are none" looked the same on a
     list that drives the statutory clock. */
  const [listErr, setListErr] = useState<string | null>(null);
  useEffect(() => {
    const t = setTimeout(() => api.planApplications({ ...filter, category })
      .then((r) => { setRows(r); setListErr(null); })
      .catch((e: any) => { setRows([]); setListErr(e?.message || String(e)); }), 150);
    return () => clearTimeout(t);
  }, [key, filter, category]);
  useEffect(() => { if (openId) { setView(openId); onOpenHandled(); } }, [openId]);
  const reload = (m?: string) => { setKey((k) => k + 1); if (m) setFlash(m); };
  const cols: GridCol[] = [
    { key: 'applicationNumber', label: 'Application', width: 110, render: (r) => <b className="lg-text-brand">{r.applicationNumber}</b> },
    { key: 'typeName', label: 'Type', render: (r) => <span>{r.typeName}{r.source === 'portal' && <span title="Lodged via NSW Planning Portal" className="lg-ml-1 lg-fs-xs lg-fw-700 lg-planning-workspace__applications-callout">PORTAL</span>}</span> },
    { key: 'propertyAddress', label: 'Property', render: (r) => r.propertyAddress || '—' },
    { key: 'description', label: 'Proposal', render: (r) => <span className="lg-text-muted">{(r.description || '').slice(0, 60)}{(r.description || '').length > 60 ? '…' : ''}</span> },
    { key: 'statusName', label: 'Status', render: (r) => <Badge color={r.statusColor} label={r.statusName} />, value: (r) => r.statusName },
    { key: 'clock', label: 'Statutory clock', width: 150, render: (r) => r.determination ? <Badge color={DET_COLOR[r.determination]} label={r.determination} /> : <ClockMeter app={r} size="sm" />, value: (r) => Number(r.clockRemaining) },
  ];
  async function cloneRow(r: any) {
    try { const res = await api.planAppAction(r.id, 'clone'); reload(`Cloned ${r.applicationNumber} → ${res.applicationNumber}.`); setView(res.id); }
    catch (e: any) { reload(e.message || 'Could not clone application.'); }
  }
  const actions: GridAction[] = [
    { label: 'Open', onClick: (r) => setView(r.id) },
    ...(canEdit ? [{ label: 'Clone (new lodgement)', onClick: (r: any) => cloneRow(r) }] : []),
    { label: 'Open property', onClick: (r) => nav.onOpenProperty?.(r.propertyId), hide: (r) => !r.propertyId || !nav.onOpenProperty },
    { label: 'Open owner', onClick: (r) => nav.onOpenCustomer?.(r.ownerCustomerId || r.applicantCustomerId), hide: (r) => !(r.ownerCustomerId || r.applicantCustomerId) || !nav.onOpenCustomer },
  ];
  return (
    <div>
      {flashRegion}
      <div className="lg-flex lg-gap-2 lg-mb-3 lg-items-center lg-wrap">
        <button onClick={() => setFilter({ open: 'true' })} className={`lg-planning-workspace__button-i14 ${((filter.open === 'true' && !filter.overdue && !filter.status)) ? 'lg-planning-workspace__button-i14--v1a' : 'lg-planning-workspace__button-i14--v1b'}`}>Open</button>
        <button onClick={() => setFilter({ overdue: 'true' })} className={`lg-planning-workspace__button-i14 ${((!!filter.overdue)) ? 'lg-planning-workspace__button-i19--v1a' : 'lg-planning-workspace__button-i19--v1b'}`}>Overdue</button>
        <button onClick={() => setFilter({})} className={`lg-planning-workspace__button-i14 ${((!filter.open && !filter.overdue && !filter.status)) ? 'lg-planning-workspace__button-i26--v1a' : 'lg-planning-workspace__button-i26--v1b'}`}>All</button>
        {/* The × was a <span onClick>: the only way to clear the status filter,
            and unreachable from a keyboard. */}
        {filter.status && <span className="lg-inline-flex lg-items-center lg-gap-2 lg-planning-workspace__span-i40">{filter.status.replace('_', ' ')}<button type="button" aria-label={`Clear the ${filter.status.replace('_', ' ')} filter`} onClick={() => setFilter({ open: 'true' })} className="lg-p-0 lg-pointer lg-planning-workspace__applications-btn">×</button></span>}
      </div>
      <DataGrid gridId={`plan:apps${category ? ':' + category : ''}`} columns={cols} rows={rows} error={listErr} actions={actions}
        createLabel={canEdit ? 'Lodge application' : undefined} onCreate={canEdit ? () => setLodge(true) : undefined}
        onRowClick={(r) => setView(r.id)} empty="No applications match this view." />
      {lodge && <LodgeForm defaultCategory={category} onClose={() => setLodge(false)} onSaved={(id) => { setLodge(false); reload('Application lodged.'); setView(id); }} />}
      {view && <AppDetail id={view} canEdit={canEdit} canDetermine={canDetermine} onClose={() => setView(null)} onChanged={() => reload()} />}
    </div>
  );
}

// ---- Property / customer typeahead -----------------------------------------
/* `field` and `required` are how a typeahead takes part in the required-field
   rule in Dialog.tsx. The spread carries the id require() minted, aria-required
   and aria-invalid onto the SEARCH BOX, which is the thing with somewhere to put
   a cursor, so a refused press can name this field and focus it. Nothing is
   spread onto the chosen-value row, because by the time that row is drawn the
   field is filled and there is nothing to send anybody back to. */
function Typeahead({ label, value, display, onPick, search, placeholder, onCreate, createLabel, field, required }: { label: string; value: string; display?: string; onPick: (id: string, label: string) => void; search: (q: string) => Promise<any[]>; placeholder?: string; onCreate?: (typed: string) => void; createLabel?: string; field?: Record<string, unknown>; required?: boolean }) {
  const [q, setQ] = useState('');
  const [opts, setOpts] = useState<any[]>([]);
  const [open, setOpen] = useState(false);
  /* Swallowed, a failed search looked exactly like a search that matched
     nothing, so an officer retyped the address rather than finding out the
     register could not be read. */
  const [err, setErr] = useState<string | null>(null);
  /* Which suggestion the arrow keys are on. The list was a stack of
     <div onMouseDown>: a keyboard user could type a property or a customer,
     watch the matches appear, and have no way at all to take one (WCAG 2.1.1).
     Down and Up move, Enter takes, Escape dismisses. */
  const [active, setActive] = useState(-1);
  const listId = useId();
  useEffect(() => {
    if (q.length < 2) { setOpts([]); setErr(null); return; }
    let live = true;
    search(q).then((r) => { if (live) { setOpts(r); setActive(-1); setErr(null); } })
      .catch((e: any) => { if (live) { setOpts([]); setErr(`That search failed, so nothing is offered below. ${e?.message || ''}`.trim()); } });
    return () => { live = false; };
  }, [q]);
  const take = (o: any) => { onPick(o.id, o.label); setOpen(false); setQ(''); setActive(-1); };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!open || !opts.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => (i + 1) % opts.length); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => (i <= 0 ? opts.length - 1 : i - 1)); }
    else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); take(opts[active]); }
    else if (e.key === 'Escape') { e.preventDefault(); setOpen(false); setActive(-1); }
  };
  return (
    <div className="lg-planning-workspace__typeahead-box">
      <label className="lg-block lg-planning-workspace__typeahead-lbl-label" htmlFor={field?.id as string | undefined}>{label}{required ? <RequiredMark /> : null}</label>
      {value && display ? (
        <div className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-planning-workspace__typeahead-panel">
          <span className="lg-flex-1">{display}</span>
          <button className="lg-planning-workspace__typeahead-mini-x" aria-label={`Clear ${label}`} title={`Clear ${label}`} onClick={() => { onPick('', ''); setQ(''); }}>✕</button>
        </div>
      ) : (
        <>
          <div className="lg-flex lg-gap-2">
            <input {...(field || {})} className="lg-input lg-flex-1" value={q} placeholder={placeholder || 'Type to search…'} role="combobox" aria-expanded={open && opts.length > 0} aria-controls={listId} aria-autocomplete="list" aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined} onKeyDown={onKeyDown} onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 160)} />
            {/* A `title` IS NOT A NAME. Chromium computes a title into the
                accessible DESCRIPTION, so this button's name was the bare glyph
                U+FF0B and a screen reader said "full-width plus sign" on nine
                nodes across eight planning screens. A voice-control user could
                not say it at all, which is WCAG 2.5.3 on top of 1.1.1 and 4.1.2.
                The real words go in aria-label, the glyph is marked decorative,
                and the title stays so a mouse user still gets the tooltip. */}
            {onCreate && <button title={createLabel || 'Create new'} aria-label={createLabel || 'Create new'} className="lg-btn--ghost lg-fs-xl lg-planning-workspace__typeahead-btn" onMouseDown={() => onCreate(q.trim())}><span aria-hidden="true">＋</span></button>}
          </div>
          {err && <div className="lg-hint lg-text-danger" role="alert">{err}</div>}
          {open && (opts.length > 0 || (onCreate && q.trim().length >= 2)) && (
            <FloatList className="lg-planning-workspace__floatlist-i41" maxHeight={220}>
              {opts.length > 0 && (
                <div id={listId} role="listbox" aria-label={label}>
                  {opts.map((o, i) => (
                    <div key={o.id} id={`${listId}-${i}`} role="option" aria-selected={i === active}
                      onMouseDown={() => take(o)} onMouseEnter={() => setActive(i)}
                      ref={(el) => { if (el && i === active) el.scrollIntoView({ block: 'nearest' }); }}
                      className={`lg-pointer lg-fs-md lg-planning-workspace__typeahead-ruled ${(i === active) ? 'lg-planning-workspace__div-i11--v1a' : ''}`}>{o.label}</div>
                  ))}
                </div>
              )}
              {/* Creating a record is an ACTION, not one of the suggestions. It
                  was a <div onMouseDown> inside the listbox, which made it a
                  mouse-only control and gave the listbox a child that is not an
                  option. It is a button below the list now, and the mousedown
                  only stops the input's blur closing the list underneath it. */}
              {onCreate && q.trim().length >= 2 && <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => onCreate(q.trim())}
                className="lg-block lg-w-full lg-text-left lg-pointer lg-fs-md lg-text-brand lg-fw-600 lg-planning-workspace__typeahead-btn-2"><span aria-hidden="true">＋ </span>{createLabel || 'Create new'}: “{q.trim()}”</button>}
            </FloatList>
          )}
        </>
      )}
    </div>
  );
}

// ---- Lodge form -------------------------------------------------------------
function LodgeForm({ defaultCategory, onClose, onSaved }: { defaultCategory?: string; onClose: () => void; onSaved: (id: string) => void }) {
  const [types, setTypes] = useState<any[]>([]);
  const [users, setUsers] = useState<any[]>([]);
  const [f, setF] = useState<any>({ source: 'counter', ownerConsent: true, lodgedDate: today() });
  const [prop, setProp] = useState<{ id: string; label: string }>({ id: '', label: '' });
  const [applicant, setApplicant] = useState<{ id: string; label: string }>({ id: '', label: '' });
  const [creatingCust, setCreatingCust] = useState<string | null>(null);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  /* The type load had no catch at all (an unhandled rejection, and an empty
     type picker that makes lodgement impossible), and the user load swallowed
     its own, leaving the assessing-officer picker empty with no reason. */
  useEffect(() => {
    api.planTypes().then((t) => { const active = t.filter((x: any) => x.isActive); setTypes(active); if (defaultCategory) { const match = active.find((x: any) => x.category === defaultCategory); if (match) setF((s: any) => ({ ...s, typeId: match.id })); } })
      .catch((e: any) => setErr(`The application types could not be loaded, so nothing can be lodged. ${e?.message || ''}`.trim()));
    auth.users().then(setUsers)
      .catch((e: any) => setErr(`The staff list could not be loaded, so no assessing officer can be chosen. ${e?.message || ''}`.trim()));
  }, []);
  const type = types.find((t) => t.id === f.typeId);
  // Linked entities flow through: picking the property fills the applicant from
  // its owner; picking the applicant fills the property from theirs (blanks only).
  async function pickProperty(id: string, label: string) {
    setProp({ id, label });
    if (!id || applicant.id) return;
    try { const lk = await api.resolveLinks({ propertyId: id }); if (lk.customer) setApplicant({ id: lk.customer.id, label: lk.customer.name }); } catch { /* best-effort */ }
  }
  async function pickApplicant(id: string, label: string) {
    setApplicant({ id, label });
    if (!id || prop.id) return;
    try { const lk = await api.resolveLinks({ customerId: id }); if (lk.property) setProp({ id: lk.property.id, label: `${lk.property.propertyNumber} · ${lk.property.address}` }); } catch { /* best-effort */ }
  }
  async function save() {
    setBusy(true); setErr(null);
    try {
      const r = await api.planLodge({ ...f, propertyId: prop.id || null, applicantCustomerId: applicant.id || null, applicantName: f.applicantName || applicant.label || null });
      onSaved(r.id);
    } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  return (
    <Modal title="Lodge a development application" onClose={onClose} wide
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Lodging…' : 'Lodge application'}</button></>}>
      {form.banner}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-block lg-planning-workspace__typeahead-lbl-label" htmlFor={form.id('typeId')}>Application type<RequiredMark /></label>
          <select {...form.require('typeId', 'Application type', f.typeId)} className="lg-input" value={f.typeId || ''} onChange={(e) => setF((s: any) => ({ ...s, typeId: e.target.value }))}>
            <option value="">— choose type —</option>{types.map((t) => <option key={t.id} value={t.id}>{t.code} · {t.name}</option>)}
          </select>
        </div>
        <div className="lg-planning-workspace__lodge-form-w-150"><label className="lg-block lg-planning-workspace__typeahead-lbl-label">Lodgement source</label>
          <select className="lg-input" value={f.source} onChange={(e) => setF((s: any) => ({ ...s, source: e.target.value }))}>
            <option value="counter">Counter</option><option value="mail">Mail</option><option value="agent">Agent</option><option value="portal">NSW Planning Portal</option>
          </select>
        </div>
        <div className="lg-planning-workspace__lodge-form-w-140"><label className="lg-block lg-planning-workspace__typeahead-lbl-label">Lodged date</label><DateInput type="date" className="lg-input" value={f.lodgedDate} onChange={(e) => setF((s: any) => ({ ...s, lodgedDate: e.target.value }))} /></div>
      </div>
      {type && <div className="lg-fs-md lg-text-muted lg-planning-workspace__lodge-form-box">{type.statutoryDays}-day statutory period{type.notificationRequired ? ` · notification required (${type.notificationDays} days)` : ''}{type.requiresOwnerConsent ? ' · owner consent required' : ''}{Number(type.defaultFee) > 0 ? ` · default fee ${fmtMoney(type.defaultFee)}` : ''}</div>}
      {f.source === 'portal' && <div className="lg-mb-2"><label className="lg-block lg-planning-workspace__typeahead-lbl-label">Portal reference (PAN)</label><input className="lg-input" value={f.portalReference || ''} onChange={(e) => setF((s: any) => ({ ...s, portalReference: e.target.value }))} placeholder="PAN-123456" /></div>}
      <Typeahead label="Property" value={prop.id} display={prop.label} placeholder="Search address or property number…"
        onPick={pickProperty}
        search={(q) => api.searchPropertiesTool(q).then((r) => r.map((x) => ({ id: x.id, label: `${x.propertyNumber} · ${x.address}` })))} />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <Typeahead label="Applicant (customer)" value={applicant.id} display={applicant.label} placeholder="Search customers…"
            onPick={pickApplicant}
            search={(q) => api.searchCustomers(q).then((r) => r.map((x) => ({ id: x.id, label: x.name })))}
            onCreate={(typed) => setCreatingCust(typed)} createLabel="Create new customer" />
        </div>
        <div className="lg-flex-1"><label className="lg-block lg-planning-workspace__typeahead-lbl-label">Applicant name (if not a customer)</label><input className="lg-input" value={f.applicantName || ''} onChange={(e) => setF((s: any) => ({ ...s, applicantName: e.target.value }))} /></div>
      </div>
      <label className="lg-block lg-planning-workspace__typeahead-lbl-label">Proposal / description</label>
      <textarea className="lg-input lg-planning-workspace__lodge-form-textarea" value={f.description || ''} onChange={(e) => setF((s: any) => ({ ...s, description: e.target.value }))} placeholder="Describe the development…" />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-block lg-planning-workspace__typeahead-lbl-label">Estimated cost of works</label><input type="number" className="lg-input" value={f.estimatedCost ?? ''} onChange={(e) => setF((s: any) => ({ ...s, estimatedCost: e.target.value }))} /></div>
        <div className="lg-planning-workspace__lodge-form-w-110"><label className="lg-block lg-planning-workspace__typeahead-lbl-label">Dwellings</label><input type="number" className="lg-input" value={f.numberOfDwellings ?? ''} onChange={(e) => setF((s: any) => ({ ...s, numberOfDwellings: e.target.value }))} /></div>
        <div className="lg-planning-workspace__lodge-form-w-90"><label className="lg-block lg-planning-workspace__typeahead-lbl-label">Lots</label><input type="number" className="lg-input" value={f.numberOfLots ?? ''} onChange={(e) => setF((s: any) => ({ ...s, numberOfLots: e.target.value }))} /></div>
        <div className="lg-planning-workspace__lodge-form-w-90"><label className="lg-block lg-planning-workspace__typeahead-lbl-label">Storeys</label><input type="number" className="lg-input" value={f.numberOfStoreys ?? ''} onChange={(e) => setF((s: any) => ({ ...s, numberOfStoreys: e.target.value }))} /></div>
      </div>
      <div className="lg-flex lg-gap-3 lg-items-center lg-mt-1">
        <div className="lg-flex-1"><label className="lg-block lg-planning-workspace__typeahead-lbl-label">Assessing officer</label><select className="lg-input" value={f.assessingOfficerId || ''} onChange={(e) => setF((s: any) => ({ ...s, assessingOfficerId: e.target.value }))}><option value="">— unassigned —</option>{users.map((u) => <option key={u.id} value={u.id}>{u.displayName || u.username}</option>)}</select></div>
        <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-mt-5"><input type="checkbox" checked={f.ownerConsent !== false} onChange={(e) => setF((s: any) => ({ ...s, ownerConsent: e.target.checked }))} /> Owner's consent held</label>
      </div>
      {creatingCust !== null && (
        <CustomerForm customerId={null} initialName={creatingCust}
          onClose={() => setCreatingCust(null)} onSaved={() => setCreatingCust(null)}
          onCreated={(id: string, name: string) => { setApplicant({ id, label: name }); setCreatingCust(null); }} />
      )}
    </Modal>
  );
}

// ---- Application detail ------------------------------------------------------
type SubTab = 'assessment' | 'parties' | 'properties' | 'referrals' | 'conditions' | 'inspections' | 'submissions' | 'compliance' | 'checklist' | 'fees' | 'contributions' | 'related' | 'documents' | 'records' | 'history';
// The application-detail tabs, grouped into a tidy vertical rail.
const SUB_TAB_GROUPS: { heading: string; tabs: [SubTab, string][] }[] = [
  { heading: '', tabs: [['assessment', 'Overview']] },
  { heading: 'People & site', tabs: [['parties', 'People'], ['properties', 'Properties']] },
  { heading: 'Assessment', tabs: [['referrals', 'Referrals'], ['conditions', 'Conditions'], ['inspections', 'Inspections'], ['submissions', 'Submissions']] },
  { heading: 'Requirements', tabs: [['checklist', 'Lodgement Requirements']] },
  { heading: 'Money', tabs: [['fees', 'Fees'], ['contributions', 'Contributions']] },
  // 'Records' sits beside History because it is the same kind of question — what
  // has happened to this application and what happens to it next. A records
  // officer opening DA-2026/0001 previously had NOTHING on the record telling
  // them what it is filed as or how long it is kept; the only screen that said so
  // was Planning → Application Types, which is where the decision is made and not
  // where it is needed.
  // 'Documents' sits immediately before 'Records' because they are two halves of
  // one question: what is ON this file, and what happens to it. Until this tab
  // existed a development application — the most document-heavy record a council
  // keeps — could not hold a single document, and the Records tab beside it
  // reported, correctly and uselessly, what it WOULD be sentenced as against
  // nothing at all.
  { heading: 'Outcome & links', tabs: [['compliance', 'Compliance'], ['related', 'Related'], ['documents', 'Documents'], ['records', 'Records'], ['history', 'History']] },
];
const SUB_COUNTS = (a: any): Partial<Record<SubTab, number>> => ({
  parties: (a.parties || []).length, properties: (a.properties || []).length,
  referrals: (a.referrals || []).length, conditions: (a.conditions || []).length,
  inspections: (a.inspections || []).length, submissions: (a.submissions || []).length,
  compliance: (a.appeals || []).length + (a.breaches || []).length, fees: (a.fees || []).length,
  contributions: (a.contributions || []).length,
});
function AppDetail({ id, canEdit, canDetermine, onClose, onChanged, nav }: { id: string; canEdit: boolean; canDetermine: boolean; onClose: () => void; onChanged: () => void; nav?: PlanNav }) {
  const confirm = useConfirm();
  const [a, setA] = useState<any>(null);
  const [statuses, setStatuses] = useState<any[]>([]);
  const [bodies, setBodies] = useState<any[]>([]);
  const [lib, setLib] = useState<any[]>([]);
  const [types, setTypes] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [sub, setSub] = useState<SubTab>('assessment');
  const [determine, setDetermine] = useState(false);
  const [notify, setNotify] = useState(false);
  /* The application load swallowed its error and left "Loading…" in the modal
     for ever; the four side-loads below had no catch at all, so each was an
     unhandled rejection that quietly emptied a picker. */
  const load = () => api.planApplication(id).then((r) => { setA(r); setErr(null); }).catch((e: any) => setErr(e?.message || String(e)));
  useEffect(() => {
    load();
    api.planStatuses().then(setStatuses).catch((e: any) => setErr(`The statuses could not be loaded, so the status picker will be empty. ${e?.message || ''}`.trim()));
    api.planReferralBodies().then(setBodies).catch((e: any) => setErr(`The referral bodies could not be loaded, so no referral can be raised. ${e?.message || ''}`.trim()));
    api.planConditionLibrary().then(setLib).catch((e: any) => setErr(`The standard conditions could not be loaded, so none can be attached at determination. ${e?.message || ''}`.trim()));
    api.planTypes().then(setTypes).catch((e: any) => setErr(`The application types could not be loaded. ${e?.message || ''}`.trim()));
  }, [id]);
  if (!a) return <Modal title="Application" onClose={onClose}>{err
    ? <div className="lg-err" role="alert">This application could not be loaded. {err}</div>
    : <div className="lg-text-muted">Loading…</div>}</Modal>;
  const act = async (action: string, body?: any) => { setErr(null); try { await api.planAppAction(id, action, body); await load(); onChanged(); } catch (e: any) { setErr(e.message || String(e)); } };
  const determined = !!a.determinationDate;
  const openStatuses = statuses.filter((s) => s.isOpen && !s.stopsClock && s.code !== 'lodged');

  return (
    <Modal title={`${a.applicationNumber} · ${a.typeName}`} onClose={onClose} wide
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Close</button>
        {canDetermine && !determined && <button className={`lg-btn ${(a.checklistComplete === false) ? 'lg-planning-workspace__button-i12--v1a' : 'lg-planning-workspace__button-i12--v1b'}`} onClick={() => a.checklistComplete === false ? setSub('checklist') : setDetermine(true)}>Determine…</button>}</>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {!determined && a.checklistComplete === false && <div className="lg-fs-md lg-mb-3 lg-planning-workspace__app-detail-callout">This application is not yet assessment-ready — mandatory lodgement requirements are outstanding and must be provided before it can be determined. See the <b>Lodgement Requirements</b> tab.</div>}

      {/* header summary + clock */}
      <div className="lg-flex lg-gap-4 lg-wrap lg-mb-4">
        <div className="lg-planning-workspace__div-i13">
          <div className="lg-flex lg-gap-2 lg-items-center lg-mb-2 lg-wrap">
            <Badge color={a.statusColor} label={a.statusName} />
            {a.determination && <Badge color={DET_COLOR[a.determination]} label={`Determined: ${a.determination}`} />}
            {a.source === 'portal' && <Badge color="var(--lg-info)" label={`Portal · ${a.portalReference || ''}`} />}
          </div>
          <div className="lg-fs-base lg-mb-2">{a.description || <span className="lg-text-muted">No description.</span>}</div>
          <Field k="Property" v={a.propertyAddress} onOpen={a.propertyId && nav?.onOpenProperty ? () => nav.onOpenProperty!(a.propertyId) : undefined} />
          <Field k="Applicant" v={a.applicantFullName || a.applicantName} onOpen={a.applicantCustomerId && nav?.onOpenCustomer ? () => nav.onOpenCustomer!(a.applicantCustomerId) : undefined} />
          <Field k="Estimated cost" v={fmtMoney(a.estimatedCost)} />
          <Field k="Lodged" v={fmtDate(a.lodgedDate)} />
          {a.acceptedDate && <Field k="Accepted" v={fmtDate(a.acceptedDate)} />}
          {a.notificationStart && <Field k="Notification" v={`${fmtDate(a.notificationStart)} – ${fmtDate(a.notificationEnd)}`} />}
          {a.officerName && <Field k="Officer" v={a.officerName} />}
          {determined && <><Field k="Determined" v={`${fmtDate(a.determinationDate)} (day ${a.clockElapsed})`} />{a.consentDate && <Field k="Consent" v={fmtDate(a.consentDate)} />}{a.lapseDate && <Field k="Lapses" v={fmtDate(a.lapseDate)} />}{a.refusalReason && <Field k="Refusal reason" v={a.refusalReason} />}</>}
        </div>
        <div className="lg-planning-workspace__div-i13"><ClockMeter app={a} /></div>
      </div>

      {/* lifecycle actions */}
      {canEdit && (
        <div className="lg-flex lg-gap-2 lg-wrap lg-mb-4 lg-p-3 lg-planning-workspace__app-detail-box">
          {!determined && a.statusCode === 'lodged' && <button className="lg-planning-workspace__app-detail-act-btn" onClick={() => act('accept')}>Accept into assessment</button>}
          {!determined && a.statusCode !== 'lodged' && !a.statusStopsClock && a.notificationRequired && a.statusCode !== 'on_notification' && <button className="lg-planning-workspace__app-detail-act-btn" onClick={async () => {
            const days = await confirm.ask({
              title: 'Place this application on notification',
              /* The number matters: notification stops the assessment clock for
                 exactly this many days, which is what the statutory timeframe
                 is then measured against. A prompt that silently fell back to
                 14 when somebody typed nonsense was deciding a statutory period
                 on their behalf. */
              consequence: 'Neighbours are notified and the assessment clock stops for this many days. The statutory timeframe is measured from when it resumes, so this number goes on the record.',
              confirmLabel: 'Place on notification',
              reason: {
                label: 'Notification period, in days', type: 'number', initial: '14',
                requiredMessage: 'Enter the number of days. This sets a statutory period, so it is not something to leave blank.',
                validate: (x) => (Number(x) >= 1 && Number(x) <= 90 ? null : 'Enter a period between 1 and 90 days.'),
              },
            });
            if (days === null) return;
            act('notify', { days: Number(days) });
          }}>Place on notification</button>}
          {!determined && !a.statusStopsClock && <button className="lg-planning-workspace__app-detail-act-btn-2" onClick={async () => {
            const note = await confirm.ask({
              title: 'Request further information',
              consequence: 'The assessment clock STOPS from today and does not resume until the information is received, so what you ask for here is what the applicant has to supply to restart it. Be specific.',
              confirmLabel: 'Request it and stop the clock',
              reason: {
                label: 'What are you requesting?',
                placeholder: 'A shadow diagram for 21 June, and the stormwater connection detail',
                requiredMessage: 'Say what is being requested. This stops the statutory clock, and the applicant is entitled to know exactly what will restart it.',
              },
            });
            if (note === null) return;
            act('request-info', { note });
          }}>Request info (stop clock)</button>}
          {!determined && a.statusStopsClock && <button className="lg-planning-workspace__app-detail-act-btn-3" onClick={() => act('info-received')}>Information received (resume clock)</button>}
          {/* This chooser sits in a row of buttons with no label of its own, and
              a select's options are not a label, so it had no accessible name at
              all: on the determination path of every planning application a
              screen reader announced "combo box" and nothing else. Named for
              what it changes, in the words of its own first option. */}
          {!determined && <select aria-label="Change status" className="lg-pointer lg-planning-workspace__app-detail-act-btn" value="" onChange={(e) => { if (e.target.value) act('status', { status: e.target.value }); }}>
            <option value="">Change status…</option>
            {openStatuses.map((s) => <option key={s.code} value={s.code}>{s.name}</option>)}
          </select>}
          <button className="lg-planning-workspace__app-detail-act-btn-4" onClick={() => setNotify(true)}>Notify parties…</button>
          {!determined && <button className="lg-text-danger lg-planning-workspace__app-detail-act-btn-5" onClick={async () => {
            /* Another `window.confirm` the hook shadowed into view. Withdrawing
               is the applicant's decision, not the council's, so the dialog
               says whose it is. */
            if (await confirm.ask({
              title: 'Withdraw this application?',
              consequence: 'Withdrawal is the applicant\u2019s decision, so record it only when they have asked for it. The application stops being assessed and the clock stops; it stays on the register as withdrawn.',
              confirmLabel: 'Withdraw it', cancelLabel: 'Keep assessing', danger: true,
            }) === null) return;
            act('withdraw', {});
          }}>Withdraw</button>}
        </div>
      )}

      {/* detail — grouped vertical tab rail + content pane */}
      <div className="lg-flex lg-gap-5 lg-items-start lg-pt-4 lg-planning-workspace__app-detail-box-2">
        <div className="lg-shrink-0 lg-planning-workspace__app-detail-w-194">
          {SUB_TAB_GROUPS.map((g, gi) => (
            <div key={gi} className="lg-mb-2">
              {g.heading && <div className="lg-fs-xs lg-fw-700 lg-text-muted lg-uppercase lg-planning-workspace__app-detail-box-3">{g.heading}</div>}
              {g.tabs.map(([k, l]) => {
                const active = sub === k;
                const warn = k === 'checklist' && a.checklistComplete === false;
                const cnt = SUB_COUNTS(a)[k];
                return (
                  <button key={k} onClick={() => setSub(k)} className={`lg-flex lg-items-center lg-gap-2 lg-w-full lg-text-left lg-fs-md lg-fw-600 lg-pointer lg-planning-workspace__app-detail-btn lg-planning-workspace__button-i15 ${(active) ? 'lg-planning-workspace__button-i15--v1a' : 'lg-planning-workspace__button-i15--v1b'}`} style={cssVars({ '--lg-planning-workspace-i15-color': cssPx(active ? PURPLE : (warn ? 'var(--lg-orange-650)' : 'var(--lg-ink)')) })}>
                    <span className="lg-flex-1 lg-nowrap lg-planning-workspace__dashboard-text" title={l}>{l}</span>
                    {warn && <span title="Mandatory items outstanding" className="lg-inline-flex lg-planning-workspace__app-detail-tone"><DIcon k="warning" size={14} /></span>}
                    {cnt != null && cnt > 0 && <span className={`lg-fs-xs lg-fw-700 lg-text-center lg-planning-workspace__app-detail-text lg-planning-workspace__span-i16 ${(active) ? 'lg-planning-workspace__span-i16--v1a' : 'lg-planning-workspace__span-i16--v1b'}`}>{cnt}</span>}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
        <div className="lg-flex-1 lg-planning-workspace__div-i17">
          {sub === 'assessment' && <AssessmentTab a={a} canEdit={canEdit} onReload={load} />}
          {sub === 'parties' && <PartiesTab a={a} canEdit={canEdit} nav={nav} onAdd={(b: any) => act('parties', b)} onRemove={async (pid: string) => { try { await api.planRemoveParty(pid); await load(); } catch (e: any) { setErr(e.message || String(e)); } }} />}
          {sub === 'properties' && <PropertiesTab a={a} canEdit={canEdit} nav={nav} onAdd={(b: any) => act('properties', b)} onRemove={async (linkId: string) => { try { await api.planRemoveProperty(linkId); await load(); } catch (e: any) { setErr(e.message || String(e)); } }} />}
          {sub === 'referrals' && <ReferralsTab a={a} bodies={bodies} canEdit={canEdit && !determined} onAdd={(b: any) => act('referrals', b)} onRespond={async (refId: string, b: any) => { try { await api.planRespondReferral(refId, b); await load(); } catch (e: any) { setErr(e.message || String(e)); } }} />}
          {sub === 'conditions' && <ConditionsTab a={a} lib={lib} canEdit={canEdit} onAdd={(b: any) => act('conditions', b)} onRemove={async (cid: string) => { try { await api.planRemoveCondition(cid); await load(); } catch (e: any) { setErr(e.message || String(e)); } }} />}
          {sub === 'inspections' && <InspectionsTab a={a} canEdit={canEdit} onAdd={(b: any) => act('inspections', b)} onRecord={async (iid: string, b: any) => { try { await api.planRecordInspection(iid, b); await load(); } catch (e: any) { setErr(e.message || String(e)); } }} onRemove={async (iid: string) => { try { await api.planRemoveInspection(iid); await load(); } catch (e: any) { setErr(e.message || String(e)); } }} />}
          {sub === 'submissions' && <SubmissionsTab a={a} canEdit={canEdit && !determined} onAdd={(b: any) => act('submissions', b)} />}
          {sub === 'checklist' && <ChecklistTab a={a} canEdit={canEdit} onToggle={async (itemId: string, satisfied: boolean) => { try { await api.planSetChecklistItem(itemId, { satisfied }); await load(); } catch (e: any) { setErr(e.message || String(e)); } }} onAdd={async (b: any) => { try { await api.planAddChecklistItem(id, b); await load(); } catch (e: any) { setErr(e.message || String(e)); } }} />}
          {sub === 'compliance' && <ComplianceTab a={a} canEdit={canEdit} onReload={load} onError={setErr} onAddAppeal={(b: any) => act('appeals', b)} onUpdateAppeal={async (aid: string, b: any) => { try { await api.planUpdateAppeal(aid, b); await load(); } catch (e: any) { setErr(e.message || String(e)); } }} onAddBreach={(b: any) => act('breaches', b)} onUpdateBreach={async (bid: string, b: any) => { try { await api.planUpdateBreach(bid, b); await load(); } catch (e: any) { setErr(e.message || String(e)); } }} />}
          {sub === 'fees' && <FeesTab a={a} canEdit={canEdit} onAdd={(b: any) => act('fees', b)} onPay={async (feeId: string) => { try { await api.planPayFee(feeId); await load(); onChanged(); } catch (e: any) { setErr(e.message || String(e)); } }} onReload={load} />}
          {sub === 'contributions' && <ContributionsTab a={a} canEdit={canEdit} onReload={load} />}
          {sub === 'related' && <RelatedTab id={id} a={a} types={types} canEdit={canEdit} nav={nav} onCreate={async (b: any) => { try { const r = await api.planCreateCertificate(id, b); await load(); onChanged(); return r; } catch (e: any) { setErr(e.message || String(e)); } }} />}
          {sub === 'documents' && <FileDocuments register="planning_application" recordId={id} canEdit={canEdit} title="Documents on this application" />}
          {a.source === 'portal' && <AgencyMessagesPanel subjectType="da_application" subjectId={id} title="Sent back to the NSW Planning Portal" />}
          {sub === 'records' && <RecordSentencePanel register="planning_application" recordId={id} canEdit={canEdit} />}
          {sub === 'history' && <HistoryTab a={a} />}
        </div>
      </div>

      {determine && <DetermineModal a={a} lib={lib} onClose={() => setDetermine(false)} onDone={async (b: any) => { setDetermine(false); await act('determine', b); }} />}
      {notify && <NotifyPartiesModal a={a} onClose={() => setNotify(false)} onSent={async (msg: string) => { setNotify(false); await load(); }} />}
      {confirm.node}
    </Modal>
  );
}
function Field({ k, v, onOpen }: { k: string; v: any; onOpen?: () => void }) { return <div className="lg-flex lg-fs-md lg-planning-workspace__field-box"><span className="lg-text-muted lg-planning-workspace__field-w-120">{k}</span>{onOpen && v ? <button type="button" onClick={onOpen} aria-label={`Open ${k}: ${v}`} className="lg-flex-1 lg-planning-workspace__field-link-like">{v} ↗</button> : <span className="lg-flex-1">{v || '—'}</span>}</div>; }

function AssessmentTab({ a, canEdit, onReload }: { a: any; canEdit?: boolean; onReload?: () => void }) {
  return (
    <div>
      <div className="lg-flex lg-gap-5 lg-wrap lg-fs-md">
        <div className="lg-planning-workspace__div-i18">
          <Field k="Type" v={`${a.typeCode} · ${a.typeName}`} />
          <Field k="Category" v={a.typeCategory} />
          <Field k="Dwellings" v={a.numberOfDwellings} />
          <Field k="Lots" v={a.numberOfLots} />
          <Field k="Storeys" v={a.numberOfStoreys} />
        </div>
        <div className="lg-planning-workspace__div-i18">
          <Field k="Owner consent" v={a.ownerConsent ? 'Yes' : 'No'} />
          <Field k="Fee total" v={fmtMoney(a.feeTotal)} />
          <Field k="Fees paid" v={`${(a.fees || []).filter((f: any) => f.isPaid).length} / ${(a.fees || []).length}`} />
          {(a.properties || []).length > 0 && <Field k="Additional lots" v={(a.properties || []).map((p: any) => p.address).join('; ')} />}
        </div>
      </div>
      <CustomFieldsSection a={a} canEdit={!!canEdit} onReload={onReload} />
    </div>
  );
}
function CustomFieldsSection({ a, canEdit, onReload }: { a: any; canEdit: boolean; onReload?: () => void }) {
  const [fields, setFields] = useState<any[]>([]);
  const [lookups, setLookups] = useState<Record<string, any[]>>({});
  const [edit, setEdit] = useState(false);
  const [vals, setVals] = useState<Record<string, any>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const cd = a.custom_data || a.customData || {};
  useEffect(() => {
    api.fields('da_application').then(async ({ fields }) => {
      const custom = fields.filter((f) => f.isCustom && f.visible !== false);
      setFields(custom);
      const sets = Array.from(new Set(custom.filter((f) => f.lookupSetCode).map((f) => f.lookupSetCode!)));
      const entries = await Promise.all(sets.map(async (s) => [s, await api.lookup(s)] as const));
      setLookups(Object.fromEntries(entries));
      setErr(null);
    }).catch((e: any) => setErr(e?.message || String(e)));
  }, [a.id]);
  /* Swallowed, the whole section vanished, so an application whose own council
     fields hold the detail looked like one with none recorded. */
  if (err) return <div className="lg-err" role="alert">This council's own fields on an application could not be loaded, so anything held in them is not shown. {err}</div>;
  if (!fields.length) return null;
  const display = (f: any) => {
    const raw = cd[f.code];
    if (raw == null || raw === '') return '—';
    if (f.dataType === 'boolean') return raw ? 'Yes' : 'No';
    if (f.lookupSetCode) return (lookups[f.lookupSetCode] || []).find((o) => o.code === raw)?.label || String(raw);
    if (f.dataType === 'money') return fmtMoney(raw);
    return String(raw);
  };
  const startEdit = () => { const v: Record<string, any> = {}; fields.forEach((f) => { v[f.code] = cd[f.code] ?? (f.dataType === 'boolean' ? false : ''); }); setVals(v); setEdit(true); };
  const save = async () => { setBusy(true); try { await api.planSaveCustomFields(a.id, vals); setEdit(false); onReload && onReload(); } catch (e: any) { setErr(e?.message || String(e)); } finally { setBusy(false); } };
  return (
    <div className="lg-mt-4 lg-pt-3 lg-planning-workspace__custom-fields-section-box">
      <div className="lg-flex lg-items-center lg-justify-between lg-mb-2">
        <div className="lg-fw-700 lg-text-brand lg-fs-md">Additional information</div>
        {canEdit && !edit && <button className="lg-planning-workspace__custom-fields-section-mini-link" onClick={startEdit}>edit</button>}
      </div>
      {!edit ? (
        <div className="lg-flex lg-gap-5 lg-wrap lg-fs-md">
          <div className="lg-planning-workspace__custom-fields-section-max-w-520 lg-planning-workspace__div-i20">{fields.map((f) => <Field key={f.code} k={f.formLabel} v={display(f)} />)}</div>
        </div>
      ) : (
        <div className="lg-planning-workspace__custom-fields-section-max-w-520">
          {fields.map((f) => (
            <div key={f.code} className="lg-flex lg-items-center lg-gap-3 lg-mb-2">
              <label className="lg-fs-md lg-planning-workspace__custom-fields-section-label">{f.formLabel}</label>
              {f.dataType === 'boolean'
                ? <input type="checkbox" checked={!!vals[f.code]} onChange={(e) => setVals((s) => ({ ...s, [f.code]: e.target.checked }))} />
                : f.lookupSetCode
                  ? <select className="lg-flex-1 lg-planning-workspace__custom-fields-section-inp-select" value={vals[f.code] ?? ''} onChange={(e) => setVals((s) => ({ ...s, [f.code]: e.target.value }))}><option value="">Not set</option>{(lookups[f.lookupSetCode] || []).map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}</select>
                  : <input className="lg-flex-1 lg-planning-workspace__custom-fields-section-inp-select" type={['money', 'decimal', 'integer'].includes(f.dataType) ? 'number' : f.dataType === 'date' ? 'date' : 'text'} value={vals[f.code] ?? ''} onChange={(e) => setVals((s) => ({ ...s, [f.code]: e.target.value }))} />}
            </div>
          ))}
          <div className="lg-flex lg-gap-2 lg-mt-2">
            <button className="lg-btn" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
            <button className="lg-btn--ghost" onClick={() => setEdit(false)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}
function ReferralsTab({ a, bodies, canEdit, onAdd, onRespond }: any) {
  const [add, setAdd] = useState(false);
  const [bodyId, setBodyId] = useState('');
  const form = useDialogForm();
  return (
    <div>
      {(a.referrals || []).length === 0 && <div className="lg-text-muted lg-fs-md lg-mb-2">No referrals raised.</div>}
      {(a.referrals || []).map((r: any) => (
        <div key={r.id} className="lg-flex lg-items-center lg-gap-3 lg-fs-md lg-planning-workspace__referrals-tab-ruled">
          <span className="lg-flex-1 lg-fw-600">{r.bodyName} {r.isConcurrence && <span className="lg-fs-xs lg-text-brand">concurrence</span>}</span>
          <span className="lg-text-muted lg-planning-workspace__referrals-tab-w-130">due {fmtDate(r.dueDate)}{r.isOverdue && <span className="lg-fw-700 lg-planning-workspace__referrals-tab-tone"> · overdue</span>}</span>
          {r.response === 'pending'
            ? (canEdit ? <select className="lg-planning-workspace__referrals-tab-inp-select" value="" onChange={(e) => e.target.value && onRespond(r.id, { response: e.target.value })}><option value="">Record response…</option>{['no_objection', 'support', 'conditions', 'object', 'refuse'].map((x) => <option key={x} value={x}>{x.replace('_', ' ')}</option>)}</select> : <Badge label="pending" />)
            : <Badge color={['object', 'refuse'].includes(r.response) ? 'var(--lg-red-550)' : 'var(--lg-success)'} label={r.response.replace('_', ' ')} />}
        </div>
      ))}
      {canEdit && (add ? (
        <div>
          {form.banner}
          <div className="lg-flex lg-gap-2 lg-mt-3 lg-items-center">
            <select {...form.require('bodyId', 'Referral body', bodyId)} className="lg-flex-1 lg-planning-workspace__custom-fields-section-inp-select" aria-label="Referral body" value={bodyId} onChange={(e) => setBodyId(e.target.value)}><option value="">— referral body * —</option>{bodies.map((b: any) => <option key={b.id} value={b.id}>{b.name}{b.isConcurrence ? ' (concurrence)' : ''}</option>)}</select>
            <button {...form.saveButton(() => { onAdd({ referralBodyId: bodyId }); setAdd(false); setBodyId(''); })} className="lg-btn">Add</button>
            <button className="lg-btn--ghost" onClick={() => setAdd(false)}>Cancel</button>
            {form.whyDisabled}
          </div>
        </div>
      ) : <button className="lg-btn--ghost lg-mt-3 lg-fs-sm lg-planning-workspace__referrals-tab-btn" onClick={() => setAdd(true)}>+ Raise referral</button>)}
    </div>
  );
}
function ConditionsTab({ a, lib, canEdit, onAdd, onRemove }: any) {
  const [add, setAdd] = useState(false);
  const [libId, setLibId] = useState('');
  const [text, setText] = useState('');
  const form = useDialogForm();
  return (
    <div>
      {(a.conditions || []).length === 0 && <div className="lg-text-muted lg-fs-md lg-mb-2">No conditions of consent.</div>}
      {(a.conditions || []).map((c: any) => (
        <div key={c.id} className="lg-flex lg-gap-3 lg-fs-md lg-planning-workspace__referrals-tab-ruled">
          <span className="lg-fw-700 lg-text-brand lg-planning-workspace__conditions-tab-w-26">{c.seq}</span>
          <div className="lg-flex-1">{c.title && <div className="lg-fw-600">{c.title}</div>}<div className="lg-planning-workspace__conditions-tab-tone">{c.text}</div><div className="lg-fs-xs lg-text-muted lg-mt-1">{c.category}</div></div>
          {canEdit && <button className="lg-planning-workspace__typeahead-mini-x" aria-label={`Remove condition ${c.seq}${c.title ? `, ${c.title}` : ''}`} title="Remove this condition" onClick={() => onRemove(c.id)}><span aria-hidden="true">✕</span></button>}
        </div>
      ))}
      {canEdit && (add ? (
        <div className="lg-mt-3">
          <select className="lg-w-full lg-mb-2 lg-planning-workspace__custom-fields-section-inp-select" value={libId} onChange={(e) => { setLibId(e.target.value); const l = lib.find((x: any) => x.id === e.target.value); setText(l?.text || ''); }}>
            <option value="">— from library —</option>{lib.map((l: any) => <option key={l.id} value={l.id}>{l.code} · {l.title}</option>)}
          </select>
          {/* These add-rows are labelled by placeholder rather than by a
              `<label>`, so the required marker goes in the placeholder, which is
              the precedent the contributions rate and expense rows set. The
              accessible requirement is on the control itself, from require(). */}
          <textarea {...form.require('text', 'Condition text', text)} className="lg-w-full lg-planning-workspace__conditions-tab-inp-textarea" value={text} onChange={(e) => setText(e.target.value)} placeholder="Condition text… *" />
          {form.banner}
          <div className="lg-flex lg-gap-2 lg-mt-2 lg-items-center">
            <button {...form.saveButton(() => { onAdd({ libraryId: libId || undefined, text }); setAdd(false); setLibId(''); setText(''); })} className="lg-btn">Add condition</button>
            <button className="lg-btn--ghost" onClick={() => setAdd(false)}>Cancel</button>
            {form.whyDisabled}
          </div>
        </div>
      ) : <button className="lg-btn--ghost lg-mt-3 lg-fs-sm lg-planning-workspace__referrals-tab-btn" onClick={() => setAdd(true)}>+ Add condition</button>)}
    </div>
  );
}
function SubmissionsTab({ a, canEdit, onAdd }: any) {
  const [add, setAdd] = useState(false);
  const [f, setF] = useState<any>({ kind: 'objection' });
  return (
    <div>
      {(a.submissions || []).length === 0 && <div className="lg-text-muted lg-fs-md lg-mb-2">No public submissions.</div>}
      {(a.submissions || []).map((s: any) => (
        <div key={s.id} className="lg-flex lg-gap-3 lg-fs-md lg-planning-workspace__referrals-tab-ruled">
          <Badge color={s.kind === 'support' ? 'var(--lg-success)' : s.kind === 'objection' ? 'var(--lg-red-550)' : MUT} label={s.kind} />
          <div className="lg-flex-1"><span className="lg-fw-600">{s.submitterName || 'Anonymous'}</span>{s.isPetition && <span className="lg-fs-xs lg-text-brand"> · petition ({s.petitionCount})</span>}<div className="lg-planning-workspace__conditions-tab-tone">{s.summary}</div></div>
          <span className="lg-text-muted">{fmtDate(s.receivedDate)}</span>
        </div>
      ))}
      {canEdit && (add ? (
        <div className="lg-mt-3">
          <div className="lg-flex lg-gap-2">
            <select className="lg-planning-workspace__submissions-tab-inp-select" value={f.kind} onChange={(e) => setF((s: any) => ({ ...s, kind: e.target.value }))}>{['objection', 'support', 'comment'].map((x) => <option key={x} value={x}>{x}</option>)}</select>
            <input className="lg-flex-1 lg-planning-workspace__custom-fields-section-inp-select" placeholder="Submitter name" value={f.submitterName || ''} onChange={(e) => setF((s: any) => ({ ...s, submitterName: e.target.value }))} />
          </div>
          <textarea className="lg-w-full lg-mt-2 lg-planning-workspace__submissions-tab-inp-textarea" placeholder="Summary of the submission…" value={f.summary || ''} onChange={(e) => setF((s: any) => ({ ...s, summary: e.target.value }))} />
          <div className="lg-flex lg-gap-2 lg-mt-2">
            <button className="lg-btn" onClick={() => { onAdd(f); setAdd(false); setF({ kind: 'objection' }); }}>Record submission</button>
            <button className="lg-btn--ghost" onClick={() => setAdd(false)}>Cancel</button>
          </div>
        </div>
      ) : <button className="lg-btn--ghost lg-mt-3 lg-fs-sm lg-planning-workspace__referrals-tab-btn" onClick={() => setAdd(true)}>+ Record submission</button>)}
    </div>
  );
}
function FeesTab({ a, canEdit, onAdd, onPay, onReload }: any) {
  const [add, setAdd] = useState(false);
  const [f, setF] = useState<any>({ quantity: '1' });
  const feeForm = useDialogForm();
  const [feeList, setFeeList] = useState<any[]>([]);
  const [quotes, setQuotes] = useState<any[]>([]);
  const [calc, setCalc] = useState<any>(null);
  const [cost, setCost] = useState<string>(String(a.estimatedCost || ''));
  /* Every one of these was swallowed. A failed quote list reads as "no fees
     quoted", an empty fee catalogue makes the add form unusable, and a failed
     fee calculation leaves the previous figure on screen beside a new cost,
     which is a wrong number rather than a missing one. */
  const [err, setErr] = useState<string | null>(null);
  const loadQuotes = () => api.planQuotes(a.id).then((r) => { setQuotes(r); setErr(null); }).catch((e: any) => { setQuotes([]); setErr(e?.message || String(e)); });
  useEffect(() => {
    loadQuotes();
    if (a.estimatedCost) api.planCalculateFee(Number(a.estimatedCost), a.category).then(setCalc)
      .catch((e: any) => { setCalc(null); setErr(`The fee for this application could not be calculated. ${e?.message || ''}`.trim()); });
  }, [a.id]);
  useEffect(() => { api.fees({ activeOnly: '1' }).then(setFeeList).catch((e: any) => setErr(`The fee catalogue could not be loaded, so no fee can be chosen. ${e?.message || ''}`.trim())); }, []);
  const chosenFee = feeList.find((x) => x.id === f.feeId);
  const preview = async (v: string) => {
    setCost(v); const n = Number(v); if (!(n > 0)) return;
    try { setCalc(await api.planCalculateFee(n, a.category)); setErr(null); }
    catch (e: any) { setCalc(null); setErr(`The fee for ${v} could not be calculated, so no figure is shown. ${e?.message || ''}`.trim()); }
  };
  return (
    <div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {/* statutory fee scale + quote */}
      <div className="lg-p-3 lg-mb-4 lg-planning-workspace__fees-tab-panel">
        <div className="lg-fw-700 lg-text-brand lg-mb-2 lg-fs-md">Statutory fee (from the fee scale)</div>
        <div className="lg-flex lg-gap-3 lg-items-center lg-wrap">
          <span className="lg-fs-md lg-text-muted">Estimated cost</span>
          <input className="lg-planning-workspace__fees-tab-inp-input" type="number" value={cost} onChange={(e) => preview(e.target.value)} />
          {calc && <span className="lg-fs-md">→ calculated fee <b className="lg-text-brand">{fmtMoney(calc.fee)}</b>{calc.band ? <span className="lg-text-muted lg-fs-sm"> (base {fmtMoney(calc.band.baseFee)} + {fmtMoney(calc.band.ratePer1000)}/$1k × {calc.band.increments})</span> : ''}</span>}
          {canEdit && <button className="lg-planning-workspace__app-detail-act-btn" onClick={async () => { try { await api.planQuoteFee(a.id, { cost: Number(cost) }); await loadQuotes(); } catch (e: any) { setErr(e?.message || String(e)); } }}>Save quote</button>}
        </div>
        {quotes.length > 0 && <div className="lg-mt-3">
          {quotes.map((qt) => (
            <div key={qt.id} className="lg-flex lg-items-center lg-gap-3 lg-fs-md lg-planning-workspace__fees-tab-box">
              <span className="lg-fw-700 lg-text-brand lg-planning-workspace__fees-tab-w-80">{qt.quoteNumber}</span>
              <span className="lg-flex-1">{qt.description} · cost {fmtMoney(qt.estimatedCost)}</span>
              <span className="lg-fw-700 lg-text-right lg-planning-workspace__fees-tab-w-80">{fmtMoney(qt.computedFee)}</span>
              {qt.status === 'applied' ? <Badge color="var(--lg-success)" label="Applied" /> : (canEdit ? <button className="lg-planning-workspace__fees-tab-act-btn" onClick={async () => { try { await api.planApplyQuote(qt.id); await loadQuotes(); onReload && onReload(); } catch (e: any) { setErr(e?.message || String(e)); } }}>Apply as fee</button> : <Badge label="Draft" />)}
            </div>
          ))}
        </div>}
      </div>

      {(a.fees || []).length === 0 && <div className="lg-text-muted lg-fs-md lg-mb-2">No fees recorded.</div>}
      {(a.fees || []).map((fee: any) => (
        <div key={fee.id} className="lg-flex lg-items-center lg-gap-3 lg-fs-md lg-planning-workspace__referrals-tab-ruled">
          <span className="lg-flex-1">{fee.description}</span>
          <span className="lg-fw-700 lg-text-right lg-tabular lg-planning-workspace__lodge-form-w-90">{fmtMoney(fee.amount)}</span>
          {fee.isPaid ? <Badge color="var(--lg-success)" label={`Receipted ${fmtDate(fee.paidDate)}`} /> : (canEdit ? <button className="lg-planning-workspace__fees-tab-act-btn" onClick={() => onPay(fee.id)}>Receipt</button> : <Badge color="var(--lg-warning)" label="Unpaid" />)}
        </div>
      ))}
      {canEdit && (add ? (
        <div className="lg-mt-3">
          <div className="lg-flex lg-gap-2 lg-items-center">
            <select {...feeForm.require('feeId', 'Fee from the schedule', f.feeId)} className="lg-flex-1 lg-planning-workspace__custom-fields-section-inp-select" aria-label="Fee from the schedule" value={f.feeId || ''} onChange={(e) => setF((s: any) => ({ ...s, feeId: e.target.value }))}>
              <option value="">Choose a fee from the schedule… *</option>
              {Array.from(new Set(feeList.map((x) => x.moduleCode))).map((m) => <optgroup key={m || 'general'} label={m || 'general'}>{feeList.filter((x) => x.moduleCode === m).map((x) => <option key={x.id} value={x.id}>{x.name}{x.amount != null ? ` — ${fmtMoney(x.amount)}` : ''}</option>)}</optgroup>)}
            </select>
            <input className="lg-planning-workspace__fees-tab-inp-input-2" type="number" min="1" title="Quantity" value={f.quantity ?? '1'} onChange={(e) => setF((s: any) => ({ ...s, quantity: e.target.value }))} />
            <button {...feeForm.saveButton(() => { onAdd({ feeId: f.feeId, quantity: Number(f.quantity) || 1 }); setAdd(false); setF({ quantity: '1' }); })} className="lg-btn">Add {chosenFee ? fmtMoney(Number(chosenFee.amount || 0) * (Number(f.quantity) || 1)) : ''}</button>
            <button className="lg-btn--ghost" onClick={() => setAdd(false)}>Cancel</button>
            {feeForm.whyDisabled}
          </div>
          {feeForm.banner}
          <div className="lg-fs-sm lg-text-muted lg-mt-1">Fees come from the adopted Fees &amp; Charges schedule (amount + revenue account). Manage them under Fees &amp; Charges.</div>
        </div>
      ) : <button className="lg-btn--ghost lg-mt-3 lg-fs-sm lg-planning-workspace__referrals-tab-btn" onClick={() => setAdd(true)}>+ Add fee</button>)}
      <div className="lg-fs-sm lg-text-muted lg-mt-2">Receipting a fee posts the income to the general ledger (User Charges &amp; Fees).</div>
      <ApplicationMoney a={a} canEdit={canEdit} onChanged={onReload} />
    </div>
  );
}

/* =============================================================================
 * TAKING A CARD FOR AN APPLICATION, AND GIVING IT BACK.
 *
 * Planning had neither. The only way to receipt an application fee was
 * "Receipt" above, which records that somebody paid at the counter — no card, no
 * gateway, and no way to return the money afterwards. That was survivable while
 * an officer was the only person who could see an application. It stops being
 * survivable the moment an applicant can watch their own application in the app:
 * they can now pay it themselves, and the counter has to be able to do the same
 * thing and to undo it.
 *
 * The figures come from the SAME method the resident's Pay screen reads, so an
 * officer on the telephone and the applicant looking at their phone cannot be
 * quoting each other different numbers.
 * ===========================================================================*/
function ApplicationMoney({ a, canEdit, onChanged }: { a: any; canEdit: boolean; onChanged: () => void }) {
  const [fin, setFin] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [cardOpen, setCardOpen] = useState(false);
  const [pay, setPay] = useState<any>({});
  const [payErr, setPayErr] = useState<string | null>(null);
  const [payBusy, setPayBusy] = useState(false);
  const [receipt, setReceipt] = useState<any>(null);
  const [refundOpen, setRefundOpen] = useState(false);
  const [refundAmt, setRefundAmt] = useState('');
  const [refundReason, setRefundReason] = useState('');
  const [refundBusy, setRefundBusy] = useState(false);
  const [refundErr, setRefundErr] = useState<string | null>(null);
  const [refunded, setRefunded] = useState<string | null>(null);

  const load = () => api.planFinance(a.id).then((r: any) => { setFin(r); setErr(null); })
    .catch((e: any) => { setFin(null); setErr(`What is owing on this application could not be read. ${e?.message || ''}`.trim()); });
  useEffect(() => { load(); }, [a.id, JSON.stringify((a.fees || []).map((f: any) => [f.id, f.isPaid]))]);

  async function takeCard() {
    setPayErr(null);
    if (!cardReady(pay)) { setPayErr('Enter the card number, expiry and CVN.'); return; }
    // Checked here so the officer is told before the card is touched, rather
    // than after the bank has declined it with the applicant on the telephone.
    if (cardExpired(pay.expMonth, pay.expYear)) { setPayErr('That expiry date has passed. Check the month and year, or ask for another card.'); return; }
    setPayBusy(true);
    try {
      const r = await api.planTakeCard(a.id, { amount: fin?.outstanding, ...cardPayDto(pay) });
      setPay({}); setCardOpen(false); setReceipt(r);
      await load(); onChanged();
    } catch (e: any) { setPayErr(e.message || String(e)); }
    finally { setPayBusy(false); }
  }
  async function doRefund() {
    setRefundErr(null); setRefundBusy(true);
    try {
      const r = await api.planRefund(a.id, {
        amount: refundAmt === '' ? undefined : Number(refundAmt),
        reason: refundReason.trim() || undefined,
      });
      setRefundOpen(false); setRefundAmt(''); setRefundReason(''); setReceipt(null);
      await load(); onChanged();
      /* Said out loud rather than left to be inferred from the fee list
         changing, because the consequence differs: a whole refund puts the fees
         back as outstanding and a part refund does not. */
      setRefunded(`${fmtMoney(r?.refunded)} refunded${r?.whole ? ' — the fees are outstanding again, so the application can be paid again' : ' — part of the payment, so the fees stay receipted'}.`);
    } catch (e: any) { setRefundErr(e.message || String(e)); }
    finally { setRefundBusy(false); }
  }

  return (
    <div className="lg-mt-4 lg-pt-3 lg-planning-workspace__custom-fields-section-box">
      {err && <div className="lg-err" role="alert">{err}</div>}
      {!!receipt && (
        <div className="lg-fs-md lg-planning-workspace__application-money-callout" role="status">
          Receipt {receipt.councilReceipt} — {fmtMoney(receipt.amount)} paid
          {Number(receipt.surcharge) > 0 ? <> plus {fmtMoney(receipt.surcharge)} surcharge, {fmtMoney(receipt.charged)} charged</> : null}
          {receipt.cardLast4 ? <> · {receipt.cardType || 'Card'} ····{receipt.cardLast4}</> : null}.
        </div>
      )}
      {canEdit && fin?.canPay && !cardOpen && (
        <button className="lg-btn" onClick={() => { setReceipt(null); setCardOpen(true); }}>
          Take a card for {fmtMoney(fin.outstanding)}
          {Number(fin.surcharge) > 0 ? ` (${fmtMoney(fin.totalToCharge)} with surcharge)` : ''}
        </button>
      )}
      {canEdit && fin?.canPay && cardOpen && (
        <div className="lg-mt-3 lg-p-3 lg-planning-workspace__application-money-box">
          <div className="lg-fs-md lg-fw-700 lg-mb-2">Take a card for this application</div>
          <div className="lg-fs-md lg-text-muted lg-mb-2">
            Outstanding <b>{fmtMoney(fin.outstanding)}</b>
            {Number(fin.surcharge) > 0
              ? <> · card surcharge {Number(fin.cardSurchargePct)}% {fmtMoney(fin.surcharge)} · <b>{fmtMoney(fin.totalToCharge)}</b> will be charged</>
              : <> · no card surcharge at this council</>}
          </div>
          {payErr && <div className="lg-err" role="alert">{payErr}</div>}
          <CardFields v={pay} set={(patch: any) => setPay((v: any) => ({ ...v, ...patch }))} holderDefault={a.applicantName || ''} />
          <div className="lg-flex lg-gap-2 lg-mt-3">
            <button className="lg-btn" disabled={payBusy} onClick={takeCard}>{payBusy ? 'Processing…' : `Charge ${fmtMoney(fin.totalToCharge)}`}</button>
            <button className="lg-btn--ghost" disabled={payBusy} onClick={() => { setCardOpen(false); setPay({}); setPayErr(null); }}>Cancel</button>
          </div>
        </div>
      )}
      {!!refunded && (
        <div className="lg-fs-md lg-mt-2 lg-planning-workspace__application-money-callout" role="status">{refunded}</div>
      )}
      {canEdit && fin?.canRefund && (
        <div className="lg-mt-3">
          {!refundOpen
            ? <button className="lg-btn--ghost" onClick={() => { setRefunded(null); setRefundOpen(true); }}>Refund {fmtMoney(fin.refundable)}</button>
            : (
              <div className="lg-p-3 lg-planning-workspace__application-money-panel">
                <div className="lg-fs-md lg-mb-2 lg-planning-workspace__application-money-tone">
                  <b>{fmtMoney(fin.refundable)}</b> can still be returned. Refunding the whole of a payment puts its fees
                  back as outstanding; refunding part of one does not, because a planning fee is paid in full.
                </div>
                {refundErr && <div className="lg-err" role="alert">{refundErr}</div>}
                <div className="lg-flex lg-gap-2 lg-items-center lg-wrap">
                  <input className="lg-planning-workspace__fees-tab-inp-input" type="number" step="0.01" placeholder={String(fin.refundable)}
                    aria-label="Amount to refund" value={refundAmt} onChange={(e) => setRefundAmt(e.target.value)} />
                  <input className="lg-flex-1 lg-planning-workspace__custom-fields-section-inp-select lg-planning-workspace__input-i21" placeholder="Reason (written onto the receipt)"
                    aria-label="Reason for the refund" value={refundReason} onChange={(e) => setRefundReason(e.target.value)} />
                  <button className="lg-btn" disabled={refundBusy} onClick={doRefund}>{refundBusy ? 'Refunding…' : 'Refund'}</button>
                  <button className="lg-btn--ghost" disabled={refundBusy} onClick={() => { setRefundOpen(false); setRefundErr(null); }}>Cancel</button>
                </div>
                <div className="lg-fs-sm lg-text-muted lg-mt-2">Leave the amount blank to return the whole of the most recent payment.</div>
              </div>
            )}
        </div>
      )}
    </div>
  );
}
function HistoryTab({ a }: { a: any }) {
  return (
    <div>
      {(a.history || []).map((h: any) => (
        <div key={h.id} className="lg-flex lg-gap-3 lg-fs-md lg-planning-workspace__referrals-tab-ruled">
          {/* A stored timestamp, shown as a date alone: two status changes on
              the same day were indistinguishable on the register that drives
              the statutory assessment clock. */}
          <span className="lg-text-muted lg-planning-workspace__referrals-tab-w-130">{fmtDateTime(h.changedAt)}</span>
          <span className="lg-flex-1">{h.fromStatus ? <>{h.fromStatus} → <b>{h.toStatus}</b></> : <b>{h.toStatus}</b>}{h.note && <span className="lg-text-muted"> · {h.note}</span>}</span>
          {h.clockDay != null && <span className="lg-text-muted">day {h.clockDay}</span>}
        </div>
      ))}
    </div>
  );
}
const ROLE_LABEL: Record<string, string> = { applicant: 'Applicant', owner: 'Owner', builder: 'Builder', certifier: 'Certifier / PCA', surveyor: 'Surveyor', engineer: 'Engineer', architect: 'Architect', objector: 'Objector', other: 'Other' };
function PartiesTab({ a, canEdit, nav, onAdd, onRemove }: any) {
  const [add, setAdd] = useState(false);
  const [f, setF] = useState<any>({ role: 'builder', notifyPreference: 'email' });
  const [cust, setCust] = useState<{ id: string; label: string }>({ id: '', label: '' });
  const form = useDialogForm();
  return (
    <div>
      {(a.parties || []).length === 0 && <div className="lg-text-muted lg-fs-md lg-mb-2">No parties recorded.</div>}
      {(a.parties || []).map((p: any) => (
        <div key={p.id} className="lg-flex lg-items-center lg-gap-3 lg-fs-md lg-planning-workspace__referrals-tab-ruled">
          <span className="lg-planning-workspace__field-w-120"><Badge color="var(--lg-teal-700)" label={ROLE_LABEL[p.role] || p.role} /></span>
          <div className="lg-flex-1">
            {p.customerId && nav?.onOpenCustomer ? <button type="button" onClick={() => nav.onOpenCustomer(p.customerId)} aria-label={`Open the customer record for ${p.name}`} className="lg-fw-600 lg-planning-workspace__field-link-like">{p.name} ↗</button> : <span className="lg-fw-600">{p.name}</span>}
            {p.licenceNumber && <span className="lg-text-muted"> · lic {p.licenceNumber}</span>}
            {(p.email || p.phone) && <div className="lg-text-muted lg-fs-sm">{[p.email, p.phone].filter(Boolean).join(' · ')}</div>}
            {/* WHO PUT THEM THERE. A resident can now connect an application
                lodged on the Planning Portal to their own account, on the
                strength of the council's own property register rather than on
                knowing a reference. That is a different kind of evidence from an
                officer typing a name in, so it is said rather than left to look
                identical — and it is the row to take off with the ✕ beside it if
                the council disagrees with the claim. */}
            {p.addedVia === 'resident_app' && (
              <div className="lg-fs-sm lg-mt-1 lg-planning-workspace__parties-tab-tone">
                Added by this person in the resident app, because the application is on a property they own.
                They can read it and cannot pay it.
              </div>
            )}
          </div>
          <span className="lg-text-muted lg-fs-sm">notify: {p.notifyPreference}</span>
          {canEdit && <button className="lg-planning-workspace__typeahead-mini-x" aria-label={`Remove ${p.name} from this application`} title="Remove this person" onClick={() => onRemove(p.id)}><span aria-hidden="true">✕</span></button>}
        </div>
      ))}
      {canEdit && (add ? (
        <div className="lg-mt-3 lg-p-3 lg-planning-workspace__parties-tab-box">
          <div className="lg-flex lg-gap-2">
            <select className="lg-planning-workspace__referrals-tab-inp-select" value={f.role} onChange={(e) => setF((s: any) => ({ ...s, role: e.target.value }))}>{Object.entries(ROLE_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            <select className="lg-planning-workspace__fees-tab-inp-input" value={f.notifyPreference} onChange={(e) => setF((s: any) => ({ ...s, notifyPreference: e.target.value }))}>{['none', 'email', 'sms', 'post'].map((x) => <option key={x} value={x}>notify: {x}</option>)}</select>
          </div>
          <div className="lg-mt-2"><Typeahead label="Link a customer (optional)" value={cust.id} display={cust.label} placeholder="Search customers…" onPick={(id, label) => setCust({ id, label })} search={(q) => api.searchCustomers(q).then((r) => r.map((x) => ({ id: x.id, label: x.name })))} /></div>
          <div className="lg-flex lg-gap-2 lg-mt-2">
            {/* ONE REQUIREMENT ACROSS TWO CONTROLS. A party is either a customer
                on the register or a name typed here, so the requirement is
                satisfied by either, and it is DECLARED on the name box because
                that is the one with somewhere to put a cursor: a refused press
                sends the officer to the box they can always answer in, and the
                typeahead above it is right there if the person is on file. */}
            <input {...form.require('name', 'A linked customer or a name', cust.id || f.name)} className="lg-flex-1 lg-planning-workspace__custom-fields-section-inp-select" placeholder="Name (if not a customer) *" value={f.name || ''} onChange={(e) => setF((s: any) => ({ ...s, name: e.target.value }))} />
            <input className="lg-planning-workspace__referrals-tab-inp-select" placeholder="Licence / accreditation" value={f.licenceNumber || ''} onChange={(e) => setF((s: any) => ({ ...s, licenceNumber: e.target.value }))} />
          </div>
          <div className="lg-flex lg-gap-2 lg-mt-2">
            <button {...form.saveButton(() => { onAdd({ ...f, customerId: cust.id || undefined, name: f.name || cust.label }); setAdd(false); setF({ role: 'builder', notifyPreference: 'email' }); setCust({ id: '', label: '' }); })} className="lg-btn">Add party</button>
            <button className="lg-btn--ghost" onClick={() => setAdd(false)}>Cancel</button>
            {form.whyDisabled}
          </div>
          {form.banner}
        </div>
      ) : <button className="lg-btn--ghost lg-mt-3 lg-fs-sm lg-planning-workspace__referrals-tab-btn" onClick={() => setAdd(true)}>+ Add party</button>)}
    </div>
  );
}
function PropertiesTab({ a, canEdit, nav, onAdd, onRemove }: any) {
  const [add, setAdd] = useState(false);
  const [prop, setProp] = useState<{ id: string; label: string }>({ id: '', label: '' });
  const [role, setRole] = useState('subject');
  const form = useDialogForm();
  return (
    <div>
      {(a.properties || []).length === 0 && <div className="lg-text-muted lg-fs-md lg-mb-2">No properties linked.</div>}
      {(a.properties || []).map((p: any) => (
        <div key={p.id || p.propertyId} className="lg-flex lg-items-center lg-gap-3 lg-fs-md lg-planning-workspace__referrals-tab-ruled">
          <span className="lg-planning-workspace__lodge-form-w-90"><Badge color={p.role === 'neighbour' ? MUT : 'var(--lg-success)'} label={p.role === 'neighbour' ? 'Neighbour' : 'Subject'} /></span>
          <span className="lg-text-muted lg-planning-workspace__lodge-form-w-90">{p.propertyNumber}</span>
          {nav?.onOpenProperty ? <button type="button" onClick={() => nav.onOpenProperty(p.propertyId)} aria-label={`Open the property record for ${p.address}`} className="lg-flex-1 lg-planning-workspace__field-link-like">{p.address} ↗</button> : <span className="lg-flex-1">{p.address}</span>}
          {canEdit && p.id && <button className="lg-planning-workspace__typeahead-mini-x" aria-label={`Unlink the property at ${p.address}`} title="Unlink this property" onClick={() => onRemove(p.id)}><span aria-hidden="true">✕</span></button>}
        </div>
      ))}
      {canEdit && (add ? (
        <div>
          <div className="lg-flex lg-gap-2 lg-mt-3 lg-items-end">
            <div className="lg-flex-1"><Typeahead label="Add property" required field={form.require('propertyId', 'Property', prop.id)} value={prop.id} display={prop.label} placeholder="Search address or property number…" onPick={(id, label) => setProp({ id, label })} search={(q) => api.searchPropertiesTool(q).then((r) => r.map((x) => ({ id: x.id, label: `${x.propertyNumber} · ${x.address}` })))} /></div>
            <select className="lg-planning-workspace__fees-tab-inp-input" aria-label="How the property relates to the application" value={role} onChange={(e) => setRole(e.target.value)}><option value="subject">Subject</option><option value="neighbour">Neighbour</option></select>
            <button {...form.saveButton(() => { onAdd({ propertyId: prop.id, role }); setAdd(false); setProp({ id: '', label: '' }); setRole('subject'); })} className="lg-btn">Add</button>
            <button className="lg-btn--ghost" onClick={() => setAdd(false)}>Cancel</button>
            {form.whyDisabled}
          </div>
          {form.banner}
        </div>
      ) : <button className="lg-btn--ghost lg-mt-3 lg-fs-sm lg-planning-workspace__referrals-tab-btn" onClick={() => setAdd(true)}>+ Add property</button>)}
    </div>
  );
}
const INSP_OUTCOME: Record<string, string> = { pass: 'var(--lg-success)', fail: 'var(--lg-red-550)', na: MUT };
function InspectionsTab({ a, canEdit, onAdd, onRecord, onRemove }: any) {
  const [add, setAdd] = useState(false);
  const [f, setF] = useState<any>({ inspectionType: 'site' });
  return (
    <div>
      {(a.inspections || []).length === 0 && <div className="lg-text-muted lg-fs-md lg-mb-2">No inspections booked.</div>}
      {(a.inspections || []).map((i: any) => (
        <div key={i.id} className="lg-flex lg-items-center lg-gap-3 lg-fs-md lg-planning-workspace__referrals-tab-ruled">
          <span className="lg-fw-600 lg-capitalize lg-planning-workspace__lodge-form-w-110">{String(i.inspectionType).replace('_', ' ')}</span>
          <span className="lg-flex-1 lg-text-muted">{i.officerName || '—'}{i.notes ? ` · ${i.notes}` : ''}</span>
          <span className="lg-text-muted lg-planning-workspace__lodge-form-w-150">{i.completedDate ? `done ${fmtDate(i.completedDate)}` : i.scheduledDate ? `booked ${fmtDate(i.scheduledDate)}` : ''}</span>
          {i.outcome ? <Badge color={INSP_OUTCOME[i.outcome]} label={i.outcome} />
            : (canEdit ? <select className="lg-planning-workspace__inspections-tab-inp-select" value="" onChange={(e) => e.target.value && onRecord(i.id, { outcome: e.target.value })}><option value="">Record…</option>{['pass', 'fail', 'na'].map((x) => <option key={x} value={x}>{x}</option>)}</select> : <Badge label="pending" />)}
          {canEdit && <button className="lg-planning-workspace__typeahead-mini-x" aria-label={`Remove the ${String(i.inspectionType).replace('_', ' ')} inspection`} title="Remove this inspection" onClick={() => onRemove(i.id)}><span aria-hidden="true">✕</span></button>}
        </div>
      ))}
      {canEdit && (add ? (
        <div className="lg-flex lg-gap-2 lg-mt-3 lg-items-center">
          <select className="lg-planning-workspace__submissions-tab-inp-select" value={f.inspectionType} onChange={(e) => setF((s: any) => ({ ...s, inspectionType: e.target.value }))}>{['site', 'footing', 'frame', 'final', 'fire_safety', 'compliance', 'other'].map((x) => <option key={x} value={x}>{x.replace('_', ' ')}</option>)}</select>
          <DateInput type="date" className="lg-planning-workspace__dateinput-i42" wrapClassName="lg-date-input--fill lg-planning-workspace__dateinput-wrap-i42" value={f.scheduledDate || ''} onChange={(e) => setF((s: any) => ({ ...s, scheduledDate: e.target.value }))} />
          <input className="lg-flex-1 lg-planning-workspace__custom-fields-section-inp-select" placeholder="Notes" value={f.notes || ''} onChange={(e) => setF((s: any) => ({ ...s, notes: e.target.value }))} />
          <button className="lg-btn" onClick={() => { onAdd(f); setAdd(false); setF({ inspectionType: 'site' }); }}>Book</button>
          <button className="lg-btn--ghost" onClick={() => setAdd(false)}>Cancel</button>
        </div>
      ) : <button className="lg-btn--ghost lg-mt-3 lg-fs-sm lg-planning-workspace__referrals-tab-btn" onClick={() => setAdd(true)}>+ Book inspection</button>)}
    </div>
  );
}
function ChecklistTab({ a, canEdit, onToggle, onAdd }: any) {
  const [add, setAdd] = useState(false);
  const [label, setLabel] = useState('');
  const form = useDialogForm();
  const items = a.checklist || [];
  const done = items.filter((i: any) => i.isSatisfied).length;
  return (
    <div>
      <div className="lg-fs-md lg-text-muted lg-mb-3">The statutory items an application must include to be <b>assessment-ready</b> (EP&amp;A Regulation / the approved Planning Portal form). Required items must be satisfied before the application can be determined; councils extend this list per their DCP.</div>
      <div className="lg-flex lg-items-center lg-gap-3 lg-mb-3">
        <div className="lg-flex-1 lg-planning-workspace__checklist-tab-box"><div className={`lg-planning-workspace__checklist-tab-h-8 lg-planning-workspace__div-i22 ${(a.checklistComplete) ? 'lg-planning-workspace__div-i22--v1a' : 'lg-planning-workspace__div-i22--v1b'}`} style={cssVars({ '--lg-planning-workspace-i22-width': cssPx(`${items.length ? (done / items.length) * 100 : 0}%`) })} /></div>
        <span className="lg-fs-md lg-text-muted">{done}/{items.length} provided</span>
        {a.checklistComplete ? <Badge color="var(--lg-success)" label="Assessment-ready" /> : <Badge color="var(--lg-warning)" label="Mandatory items outstanding" />}
      </div>
      {items.map((i: any) => (
        <label key={i.id} className={`lg-flex lg-items-center lg-gap-3 lg-fs-md lg-planning-workspace__referrals-tab-ruled ${(canEdit) ? 'lg-planning-workspace__label-i23--v1a' : 'lg-planning-workspace__label-i23--v1b'}`}>
          <input type="checkbox" disabled={!canEdit} checked={i.isSatisfied} onChange={(e) => onToggle(i.id, e.target.checked)} />
          <span className={`lg-flex-1 ${(i.isSatisfied) ? 'lg-planning-workspace__span-i24--v1a' : 'lg-planning-workspace__span-i24--v1b'}`}>{i.label}</span>
          {i.isRequired ? <Badge color="var(--lg-red-550)" label="Mandatory" /> : <Badge label="If applicable" />}
        </label>
      ))}
      {canEdit && (add ? (
        <div>
          {form.banner}
          <div className="lg-flex lg-gap-2 lg-mt-3 lg-items-center">
            <input {...form.require('label', 'The requirement', label)} className="lg-flex-1 lg-planning-workspace__custom-fields-section-inp-select" placeholder="Add a lodgement requirement (e.g. Heritage impact statement) *" value={label} onChange={(e) => setLabel(e.target.value)} />
            <button {...form.saveButton(() => { onAdd({ label, isRequired: true }); setAdd(false); setLabel(''); })} className="lg-btn">Add</button>
            <button className="lg-btn--ghost" onClick={() => setAdd(false)}>Cancel</button>
            {form.whyDisabled}
          </div>
        </div>
      ) : <button className="lg-btn--ghost lg-mt-3 lg-fs-sm lg-planning-workspace__referrals-tab-btn" onClick={() => setAdd(true)}>+ Add requirement</button>)}
    </div>
  );
}
function ComplianceTab({ a, canEdit, onReload, onError, onAddAppeal, onUpdateAppeal, onAddBreach, onUpdateBreach }: any) {
  const breachForm = useDialogForm();
  const [addAppeal, setAddAppeal] = useState(false);
  const [af, setAf] = useState<any>({ appealType: 'review' });
  const [addBreach, setAddBreach] = useState(false);
  const [bf, setBf] = useState<any>({ breachType: 'condition' });
  return (
    <div className="lg-flex lg-gap-5 lg-wrap">
      <div className="lg-planning-workspace__div-i25">
        <div className="lg-fw-700 lg-text-brand lg-mb-2">Appeals / reviews</div>
        {(a.appeals || []).length === 0 && <div className="lg-text-muted lg-fs-md">No appeals.</div>}
        {(a.appeals || []).map((ap: any) => (
          <div key={ap.id} className="lg-fs-md lg-planning-workspace__referrals-tab-ruled">
            <div className="lg-flex lg-gap-2 lg-items-center">
              <Badge color="var(--lg-teal-700)" label={ap.appealType} />
              <span className="lg-flex-1">{ap.courtReference || 'Review'}{ap.hearingDate ? ` · hearing ${fmtDate(ap.hearingDate)}` : ''}</span>
              {ap.outcome ? <Badge color="var(--lg-grey-550)" label={ap.outcome} /> : (canEdit && <select className="lg-planning-workspace__inspections-tab-inp-select" value="" onChange={(e) => e.target.value && onUpdateAppeal(ap.id, { outcome: e.target.value })}><option value="">Outcome…</option>{['upheld', 'dismissed', 'varied', 'withdrawn'].map((x) => <option key={x} value={x}>{x}</option>)}</select>)}
            </div>
            {ap.grounds && <div className="lg-text-muted lg-fs-sm">{ap.grounds}</div>}
          </div>
        ))}
        {canEdit && (addAppeal ? (
          <div className="lg-mt-2">
            <div className="lg-flex lg-gap-2">
              <select className="lg-planning-workspace__compliance-tab-inp-select" value={af.appealType} onChange={(e) => setAf((s: any) => ({ ...s, appealType: e.target.value }))}><option value="review">Review</option><option value="court">Court (LEC)</option><option value="other">Other</option></select>
              <input className="lg-flex-1 lg-planning-workspace__custom-fields-section-inp-select" placeholder="Court reference" value={af.courtReference || ''} onChange={(e) => setAf((s: any) => ({ ...s, courtReference: e.target.value }))} />
            </div>
            <input className="lg-w-full lg-mt-2 lg-planning-workspace__custom-fields-section-inp-select" placeholder="Grounds" value={af.grounds || ''} onChange={(e) => setAf((s: any) => ({ ...s, grounds: e.target.value }))} />
            <div className="lg-flex lg-gap-2 lg-mt-2"><button className="lg-btn" onClick={() => { onAddAppeal(af); setAddAppeal(false); setAf({ appealType: 'review' }); }}>Add appeal</button><button className="lg-btn--ghost" onClick={() => setAddAppeal(false)}>Cancel</button></div>
          </div>
        ) : <button className="lg-btn--ghost lg-mt-2 lg-fs-sm lg-planning-workspace__referrals-tab-btn" onClick={() => setAddAppeal(true)}>+ Appeal</button>)}
      </div>
      <div className="lg-planning-workspace__div-i25">
        <div className="lg-fw-700 lg-text-brand lg-mb-2">Breaches / enforcement</div>
        {(a.breaches || []).length === 0 && <div className="lg-text-muted lg-fs-md">No breaches.</div>}
        {(a.breaches || []).map((b: any) => (
          <div key={b.id} className="lg-fs-md lg-planning-workspace__referrals-tab-ruled">
            <div className="lg-flex lg-gap-2 lg-items-center">
              <Badge color={b.isResolved ? 'var(--lg-success)' : 'var(--lg-red-550)'} label={b.isResolved ? 'Resolved' : b.breachType} />
              <span className="lg-flex-1">{b.description}</span>
              {!b.isResolved && canEdit && <button className="lg-planning-workspace__fees-tab-act-btn" onClick={() => onUpdateBreach(b.id, { isResolved: true, rectifiedDate: new Date().toISOString().slice(0, 10), outcome: 'Rectified' })}>Resolve</button>}
            </div>
            {b.conditionNumber && <div className="lg-text-muted lg-fs-sm">Condition {b.conditionNumber}{b.rectifiedDate ? ` · rectified ${fmtDate(b.rectifiedDate)}` : ''}</div>}
            <BreachNotices b={b} parties={a.parties || []} propertyAddress={a.propertyAddress || a.address || ''}
              canEdit={canEdit} onReload={onReload} onError={onError} />
          </div>
        ))}
        {canEdit && (addBreach ? (
          <div className="lg-mt-2">
            <div className="lg-flex lg-gap-2">
              <select className="lg-planning-workspace__fees-tab-inp-input" value={bf.breachType} onChange={(e) => setBf((s: any) => ({ ...s, breachType: e.target.value }))}>{['condition', 'unauthorised_work', 'use', 'other'].map((x) => <option key={x} value={x}>{x.replace('_', ' ')}</option>)}</select>
              <input className="lg-flex-1 lg-planning-workspace__custom-fields-section-inp-select" placeholder="Officer" value={bf.officerName || ''} onChange={(e) => setBf((s: any) => ({ ...s, officerName: e.target.value }))} />
            </div>
            <input {...breachForm.require('description', 'Description', bf.description)} className="lg-w-full lg-mt-2 lg-planning-workspace__custom-fields-section-inp-select" placeholder="Description *" value={bf.description || ''} onChange={(e) => setBf((s: any) => ({ ...s, description: e.target.value }))} />
            {breachForm.banner}
            <div className="lg-flex lg-gap-2 lg-mt-2 lg-items-center"><button {...breachForm.saveButton(() => { onAddBreach(bf); setAddBreach(false); setBf({ breachType: 'condition' }); })} className="lg-btn">Add breach</button><button className="lg-btn--ghost" onClick={() => setAddBreach(false)}>Cancel</button>{breachForm.whyDisabled}</div>
          </div>
        ) : <button className="lg-btn--ghost lg-mt-2 lg-fs-sm lg-planning-workspace__referrals-tab-btn" onClick={() => setAddBreach(true)}>+ Breach</button>)}
      </div>
    </div>
  );
}

/* ===========================================================================
 * NOTICES SERVED ABOUT A BREACH.
 *
 * ---- What this screen is for ----------------------------------------------
 * A breach used to record one bare "notice served" DATE and nothing else — not
 * who it was served on, not where, not when in the day, not how, not by whom. So
 * no document could be generated for it, and that was the right call: a
 * served-notice document that cannot name who it was served on prints on a
 * council letterhead, goes on the file, looks like evidence and proves nothing.
 *
 * ---- Why service is a LIST and not a field --------------------------------
 * An order about unauthorised work is normally served on the owner AND the
 * occupier, and they are different people at different addresses with different
 * interests. One "served on" box would have made the officer pick one and lose
 * the other, which is a lie the screen told rather than the officer.
 *
 * ---- Why the shortfall is shown BEFORE the button -------------------------
 * The generator refuses to produce a document it cannot evidence. An officer
 * finding that out from an error message after pressing a button concludes the
 * product is broken; the same officer reading "no address, no time" beside the
 * party's name fixes it in ten seconds. So each row says what is missing, and the
 * button says how many documents it will actually produce.
 * ========================================================================= */
const NOTICE_KINDS: Array<[string, string]> = [
  ['intention', 'Notice of intention'], ['order', 'Order'], ['penalty', 'Penalty notice'],
  ['stop_work', 'Stop work order'], ['notice', 'Notice'],
];
const SERVICE_METHODS: Array<[string, string]> = [
  ['personal', 'Personal service'], ['post', 'Post'], ['affixed', 'Affixed to the land'],
  ['email', 'Email'], ['agent', 'Service on an agent'],
];
const SERVED_ROLES = ['owner', 'occupier', 'builder', 'certifier', 'agent', 'other'];

function BreachNotices({ b, parties, propertyAddress, canEdit, onReload, onError }: any) {
  const [addNotice, setAddNotice] = useState(false);
  const [nf, setNf] = useState<any>({ noticeType: 'order' });
  const [serveOn, setServeOn] = useState<string | null>(null);
  const [sf, setSf] = useState<any>({ servedOnKind: 'person', method: 'personal' });
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ noticeId: string; text: string; refusals: string[] } | null>(null);
  const serveForm = useDialogForm();
  const notices = b.notices || [];

  const fail = (e: any) => (onError ? onError(e?.message || String(e)) : undefined);

  async function addTheNotice() {
    setBusy(true);
    try { await api.planAddBreachNotice(b.id, nf); setAddNotice(false); setNf({ noticeType: 'order' }); await onReload?.(); }
    catch (e) { fail(e); } finally { setBusy(false); }
  }
  async function recordService(noticeId: string) {
    setBusy(true);
    try {
      await api.planRecordBreachService(noticeId, sf);
      setServeOn(null); setSf({ servedOnKind: 'person', method: 'personal' });
      await onReload?.();
    } catch (e) { fail(e); } finally { setBusy(false); }
  }
  async function issue(noticeId: string) {
    setBusy(true); setResult(null);
    try {
      const r = await api.planIssueBreachNotice(noticeId);
      /* BOTH HALVES, ALWAYS. "2 documents" on its own hides the party who got
       * none, and that party is the one somebody will ask about. */
      setResult({
        noticeId,
        text: r.documents
          ? `${r.documents} served-notice document${r.documents === 1 ? '' : 's'} filed on this application.`
          : 'No document was produced.',
        refusals: (r.refusals || []).map((x) => x.reason),
      });
      await onReload?.();
    } catch (e) { fail(e); } finally { setBusy(false); }
  }

  if (!canEdit && !notices.length) return null;

  return (
    <div className="lg-mt-2 lg-pl-3 lg-planning-workspace__breach-notices-box">
      {notices.length === 0 && canEdit && !addNotice && (
        <div className="lg-text-muted lg-fs-sm">No notice has been served about this breach.</div>
      )}
      {notices.map((n: any) => {
        const canIssue = (n.service || []).filter((s: any) => !s.missing.length).length;
        return (
          <div key={n.id} className="lg-mb-3">
            <div className="lg-flex lg-gap-2 lg-items-center lg-fs-md">
              <span className="lg-fw-700 lg-text-brand">{n.typeLabel}{n.reference ? ` ${n.reference}` : ''}</span>
              <span className="lg-text-muted">issued {fmtDate(n.issuedDate)}{n.complyBy ? ` · comply by ${fmtDate(n.complyBy)}` : ''}</span>
            </div>
            {n.requirement && <div className="lg-fs-sm lg-text-muted lg-mt-1">{n.requirement}</div>}

            {(n.service || []).length === 0
              ? <div className="lg-fs-sm lg-mt-1 lg-planning-workspace__breach-notices-tone">Nobody is recorded as served with this notice, so no document can be produced.</div>
              : (n.service || []).map((s: any) => (
                <div key={s.id} className="lg-fs-md lg-mt-1 lg-flex lg-gap-2 lg-items-start">
                  <span className="lg-flex-1">
                    <b>{s.servedOnName}</b>{s.servedOnRole ? ` — ${s.servedOnRole}` : ''}
                    <div className="lg-text-muted">
                      {s.serviceAddress || 'no address recorded'}
                      {s.servedDate ? ` · ${fmtDate(s.servedDate)}${s.servedTime ? ` at ${String(s.servedTime).slice(0, 5)}` : ''}` : ''}
                      {s.methodLabel ? ` · ${s.methodLabel}` : ''}
                      {s.servedByName ? ` · by ${s.servedByName}` : ''}
                    </div>
                    {/* The refusal, in advance and in words. */}
                    {s.missing.length > 0 && (
                      <div className="lg-planning-workspace__breach-notices-tone">No document can be produced — the service record does not say {s.missing.join(', ')}.</div>
                    )}
                  </span>
                  {s.attachmentId
                    ? <Badge color="var(--lg-success)" label="Document filed" />
                    : <Badge color={s.missing.length ? 'var(--lg-amber-750-3)' : 'var(--lg-grey-550)'} label={s.missing.length ? 'Incomplete' : 'Not issued'} />}
                  {canEdit && !s.attachmentId && (
                    <button className="lg-fs-sm lg-planning-workspace__breach-notices-act-btn"
                      onClick={() => { setServeOn(n.id); setSf({ ...s, servedTime: s.servedTime ? String(s.servedTime).slice(0, 5) : '' }); }}>Amend</button>
                  )}
                </div>
              ))}

            {canEdit && (
              <div className="lg-flex lg-gap-2 lg-mt-2 lg-wrap">
                <button className="lg-fs-sm lg-planning-workspace__fees-tab-act-btn"
                  onClick={() => { setServeOn(n.id); setSf({ servedOnKind: 'person', method: 'personal', serviceAddress: propertyAddress || '' }); }}>+ Served on…</button>
                {/* LEFT DEAD DELIBERATELY: its own label states the reason. When
                    nothing has been served the button reads "Nothing can be
                    issued yet" rather than naming a count, which is the same
                    shape as the payment run's "Pay 0 creditors". There is no
                    field to name here either: what is missing is a SERVICE
                    RECORD, added by the "+ Served on…" button beside it, and the
                    title says so for a mouse user. */}
                <button className="lg-fs-sm lg-planning-workspace__fees-tab-act-btn" disabled={busy || !canIssue}
                  title={canIssue ? '' : 'Every service record is incomplete, so there is nothing that can be evidenced.'}
                  onClick={() => issue(n.id)}>
                  {canIssue ? `Issue ${canIssue} served notice${canIssue === 1 ? '' : 's'}` : 'Nothing can be issued yet'}
                </button>
              </div>
            )}

            {result && result.noticeId === n.id && (
              <div className={`lg-mt-2 lg-fs-sm ${(result.refusals.length) ? 'lg-planning-workspace__div-i27--v1a' : 'lg-planning-workspace__div-i27--v1b'}`}>
                {result.text}
                {result.refusals.map((r: string, i: number) => <div key={i}>{r}</div>)}
              </div>
            )}

            {serveOn === n.id && (
              <div className="lg-mt-2 lg-p-3 lg-planning-workspace__parties-tab-box">
                <div className="lg-flex lg-gap-2 lg-wrap">
                  <select className="lg-planning-workspace__breach-notices-inp-select" aria-label="A party on this application" value={sf.partyId || ''}
                    onChange={(e) => {
                      const p = parties.find((x: any) => x.id === e.target.value);
                      setSf((s: any) => ({ ...s, partyId: e.target.value || null, servedOnName: p ? p.name : s.servedOnName, servedOnRole: p ? p.role : s.servedOnRole }));
                    }}>
                    <option value="">Somebody not on the application</option>
                    {parties.map((p: any) => <option key={p.id} value={p.id}>{p.name} ({p.role})</option>)}
                  </select>
                  <input {...serveForm.require('servedOnName', 'Served on (name)', sf.servedOnName)} className="lg-flex-1 lg-planning-workspace__custom-fields-section-inp-select lg-planning-workspace__input-i28" aria-label="Who the notice was served on"
                    placeholder="Served on (name) *" value={sf.servedOnName || ''}
                    onChange={(e) => setSf((s: any) => ({ ...s, servedOnName: e.target.value }))} />
                  <select className="lg-planning-workspace__fees-tab-inp-input" aria-label="In what capacity" value={sf.servedOnRole || ''}
                    onChange={(e) => setSf((s: any) => ({ ...s, servedOnRole: e.target.value }))}>
                    <option value="">Capacity…</option>
                    {SERVED_ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
                  </select>
                  <select className="lg-planning-workspace__fees-tab-inp-input" aria-label="A person or an organisation" value={sf.servedOnKind || 'person'}
                    onChange={(e) => setSf((s: any) => ({ ...s, servedOnKind: e.target.value }))}>
                    <option value="person">A person</option><option value="organisation">An organisation</option>
                  </select>
                </div>
                <input className="lg-w-full lg-mt-2 lg-planning-workspace__custom-fields-section-inp-select" aria-label="The address it was served at"
                  placeholder="Address it was served at" value={sf.serviceAddress || ''}
                  onChange={(e) => setSf((s: any) => ({ ...s, serviceAddress: e.target.value }))} />
                <div className="lg-flex lg-gap-2 lg-mt-2 lg-wrap">
                  <DateInput type="date" className="lg-planning-workspace__dateinput-i42" wrapClassName="lg-date-input--fill lg-planning-workspace__dateinput-wrap-i43" aria-label="The date it was served"
                    value={sf.servedDate ? String(sf.servedDate).slice(0, 10) : ''}
                    onChange={(e) => setSf((s: any) => ({ ...s, servedDate: e.target.value }))} />
                  {/* The TIME is not decoration. An order's compliance period runs
                      from service, so "sometime on the 4th" is the argument rather
                      than the answer. */}
                  <input type="time" className="lg-planning-workspace__inspections-tab-inp-select" aria-label="The time it was served"
                    value={sf.servedTime || ''} onChange={(e) => setSf((s: any) => ({ ...s, servedTime: e.target.value }))} />
                  <select className="lg-planning-workspace__breach-notices-inp-select-2" aria-label="How it was served" value={sf.method || ''}
                    onChange={(e) => setSf((s: any) => ({ ...s, method: e.target.value }))}>
                    <option value="">How it was served…</option>
                    {SERVICE_METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                  <input className="lg-flex-1 lg-planning-workspace__custom-fields-section-inp-select lg-planning-workspace__input-i29" aria-label="Who served it"
                    placeholder="Served by" value={sf.servedByName || ''}
                    onChange={(e) => setSf((s: any) => ({ ...s, servedByName: e.target.value }))} />
                </div>
                {serveForm.banner}
                <div className="lg-flex lg-gap-2 lg-mt-2 lg-items-center">
                  <button {...serveForm.saveButton(() => recordService(n.id), { busy })} className="lg-btn">Record service</button>
                  {serveForm.whyDisabled}
                  <button className="lg-btn--ghost" onClick={() => { setServeOn(null); setSf({ servedOnKind: 'person', method: 'personal' }); }}>Cancel</button>
                  {sf.id && <button className="lg-btn--ghost lg-text-danger" disabled={busy} onClick={async () => { setBusy(true); try { await api.planRemoveBreachService(sf.id); setServeOn(null); await onReload?.(); } catch (e) { fail(e); } finally { setBusy(false); } }}>Remove</button>}
                </div>
              </div>
            )}
          </div>
        );
      })}

      {canEdit && (addNotice ? (
        <div className="lg-mt-2">
          <div className="lg-flex lg-gap-2 lg-wrap">
            <select className="lg-planning-workspace__breach-notices-inp-select-3" aria-label="What kind of notice" value={nf.noticeType}
              onChange={(e) => setNf((s: any) => ({ ...s, noticeType: e.target.value }))}>
              {NOTICE_KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            <input className="lg-planning-workspace__referrals-tab-inp-select" aria-label="Council's notice number" placeholder="Notice number"
              value={nf.reference || ''} onChange={(e) => setNf((s: any) => ({ ...s, reference: e.target.value }))} />
            <DateInput type="date" className="lg-planning-workspace__dateinput-i42" wrapClassName="lg-date-input--fill lg-planning-workspace__dateinput-wrap-i44" aria-label="The date the notice was issued"
              value={nf.issuedDate || ''} onChange={(e) => setNf((s: any) => ({ ...s, issuedDate: e.target.value }))} />
            <DateInput type="date" className="lg-planning-workspace__dateinput-i42" wrapClassName="lg-date-input--fill lg-planning-workspace__dateinput-wrap-i45" aria-label="The date compliance is required by"
              value={nf.complyBy || ''} onChange={(e) => setNf((s: any) => ({ ...s, complyBy: e.target.value }))} />
          </div>
          <input className="lg-w-full lg-mt-2 lg-planning-workspace__custom-fields-section-inp-select" aria-label="What the notice requires"
            placeholder="What the notice requires" value={nf.requirement || ''}
            onChange={(e) => setNf((s: any) => ({ ...s, requirement: e.target.value }))} />
          <div className="lg-flex lg-gap-2 lg-mt-2">
            <button className="lg-btn" disabled={busy} onClick={addTheNotice}>Add notice</button>
            <button className="lg-btn--ghost" onClick={() => setAddNotice(false)}>Cancel</button>
          </div>
        </div>
      ) : <button className="lg-btn--ghost lg-mt-2 lg-fs-sm lg-planning-workspace__referrals-tab-btn" onClick={() => setAddNotice(true)}>+ Notice</button>)}
    </div>
  );
}

function RelatedTab({ a, types, canEdit, nav, onCreate }: any) {
  const [related, setRelated] = useState<any[]>([]);
  const [key, setKey] = useState(0);
  const [make, setMake] = useState(false);
  const [typeId, setTypeId] = useState('');
  const [busy, setBusy] = useState(false);
  const form = useDialogForm();
  /* Swallowed, a failed load said this application has nothing linked to it,
     which on a consent with certificates hanging off it is the wrong answer. */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.planRelated(a.id).then((r) => { setRelated(r); setErr(null); }).catch((e: any) => { setRelated([]); setErr(e?.message || String(e)); }); }, [a.id, key]);
  const certTypes = (types || []).filter((t: any) => ['CC', 'OC', 'SC', 'CDC'].includes(t.code) && t.isActive);
  const canCreate = canEdit && a.determination === 'approved';
  return (
    <div>
      <div className="lg-fs-md lg-text-muted lg-mb-3">Applications linked to this one (parent, siblings and post-consent certificates).</div>
      {err && <div className="lg-err" role="alert">The linked applications could not be loaded, so none are listed below. {err}</div>}
      {related.length === 0 && !err && <div className="lg-text-muted lg-fs-md">No related applications.</div>}
      {related.map((r) => (
        <div key={r.id} className={`lg-flex lg-items-center lg-gap-3 lg-fs-md lg-planning-workspace__referrals-tab-ruled ${(r.isSelf) ? 'lg-planning-workspace__div-i30--v1a' : 'lg-planning-workspace__div-i30--v1b'}`}>
          <span className="lg-fw-700 lg-text-brand lg-planning-workspace__field-w-120">{r.applicationNumber}</span>
          <span className="lg-flex-1">{r.typeName}{r.isSelf ? ' (this application)' : ''}{!r.parentApplicationId ? '' : ' · child'}</span>
          {r.determination ? <Badge color={DET_COLOR[r.determination]} label={r.determination} /> : <Badge color={r.statusColor} label={r.statusName} />}
        </div>
      ))}
      {canCreate && (make ? (
        <div className="lg-flex lg-gap-2 lg-mt-3 lg-items-center lg-wrap">
          <select {...form.require('typeId', 'Certificate type', typeId)} className="lg-flex-1 lg-planning-workspace__custom-fields-section-inp-select" aria-label="Certificate type" value={typeId} onChange={(e) => setTypeId(e.target.value)}><option value="">— certificate type * —</option>{certTypes.map((t: any) => <option key={t.id} value={t.id}>{t.code} · {t.name}</option>)}</select>
          {/* The picker used to close whatever happened. `onCreate` answers with
              the new certificate, or with nothing when the server refused it
              (the refusal is shown on the application above), so the picker now
              stays open with the chosen type still in it on a refusal. */}
          <button {...form.saveButton(async () => { setBusy(true); const r = await onCreate({ typeId }); setBusy(false); if (!r) return; setMake(false); setTypeId(''); setKey((k) => k + 1); }, { busy })} className="lg-btn">{busy ? 'Creating…' : 'Create'}</button>
          <button className="lg-btn--ghost" onClick={() => setMake(false)}>Cancel</button>
          {form.whyDisabled}
          {form.banner}
        </div>
      ) : canCreate && <button className="lg-btn--ghost lg-mt-3 lg-fs-sm lg-planning-workspace__referrals-tab-btn" onClick={() => setMake(true)}>+ Create certificate from this consent</button>)}
      {canEdit && a.determination !== 'approved' && <div className="lg-fs-sm lg-text-muted lg-mt-3">Certificates can be created once the application is approved.</div>}
    </div>
  );
}
function ContributionsTab({ a, canEdit, onReload }: any) {
  const confirm = useConfirm();
  const [levies, setLevies] = useState<any[]>([]);
  const [plans, setPlans] = useState<any[]>([]);
  const [add, setAdd] = useState(false);
  const [planId, setPlanId] = useState('');
  const [rateId, setRateId] = useState('');
  const [qty, setQty] = useState('1');
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  /* All three swallowed. A failed levy list reads as "no contributions levied"
     on an application that may owe them. */
  const load = () => api.contribByApplication(a.id).then((r) => { setLevies(r); setErr(null); }).catch((e: any) => { setLevies([]); setErr(e?.message || String(e)); });
  useEffect(() => {
    load();
    api.contribPlans().then(setPlans).catch((e: any) => { setPlans([]); setErr(`The contributions plans could not be loaded, so no levy can be added. ${e?.message || ''}`.trim()); });
  }, [a.id]);
  const plan = plans.find((p) => p.id === planId);
  const [rates, setRates] = useState<any[]>([]);
  useEffect(() => {
    if (!planId) { setRates([]); return; }
    api.contribPlan(planId).then((p) => { setRates(p.rates || []); setErr(null); })
      .catch((e: any) => { setRates([]); setErr(`The rates in that plan could not be loaded, so no rate can be chosen. ${e?.message || ''}`.trim()); });
  }, [planId]);
  /* Not council-configured, unlike a DA status: three words statusTone already
     knows, at the tones this screen had picked. 'waived' is the one it does not,
     and it is neutral — a waived levy is neither owed nor paid. */
  async function levy() { setErr(null); try { await api.contribLevy(a.id, { rateId: rateId || undefined, planId: planId || undefined, quantity: Number(qty) }); setAdd(false); setPlanId(''); setRateId(''); setQty('1'); await load(); onReload && onReload(); } catch (e: any) { setErr(e.message || String(e)); } }
  return (
    <div>
      <div className="lg-fs-md lg-text-muted lg-mb-3">Developer contributions (s7.11 / s7.12) levied against this application. Receipting a contribution posts the income to the general ledger.</div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {levies.length === 0 && <div className="lg-text-muted lg-fs-md lg-mb-2">No contributions levied.</div>}
      {levies.map((l) => (
        <div key={l.id} className="lg-flex lg-items-center lg-gap-3 lg-fs-md lg-planning-workspace__referrals-tab-ruled">
          <span className="lg-text-muted lg-planning-workspace__contributions-tab-w-70">{l.planCode}</span>
          <span className="lg-flex-1">{l.description}</span>
          <span className="lg-text-right lg-fw-700 lg-planning-workspace__lodge-form-w-90">{fmtMoney(l.amount)}</span>
          {l.status === 'outstanding' && canEdit
            ? <><button className="lg-planning-workspace__fees-tab-act-btn" onClick={async () => { try { await api.contribPayLevy(l.id); await load(); } catch (e: any) { setErr(e.message || String(e)); } }}>Receipt</button>
                <button className="lg-planning-workspace__typeahead-mini-x" onClick={async () => {
                  const reason = await confirm.ask({
                    title: 'Waive this contribution?',
                    consequence: 'It stops being payable and leaves the outstanding total. The reason is kept on the levy, because money forgiven under an adopted contributions plan is the first thing an auditor asks about.',
                    confirmLabel: 'Waive it', danger: true,
                    reason: { label: 'Why is it being waived?', requiredMessage: 'A reason is required. This is money owed under an adopted plan.' },
                  });
                  if (reason === null) return;
                  try { await api.contribWaiveLevy(l.id, { reason }); await load(); } catch (e: any) { setErr(e.message || String(e)); }
                }}>waive</button></>
            /* Was `background: c + '22', color: c` — the amber "outstanding"
               levy chip measured 4.495:1. chipColors is already imported in
               this file and is where every chip in the product belongs. */
            : <StatusChip status={l.status} label={`${l.status}${l.paidDate ? ` ${fmtDate(l.paidDate)}` : ''}`} />}
        </div>
      ))}
      {canEdit && (add ? (
        <div className="lg-flex lg-gap-2 lg-mt-3 lg-wrap lg-items-center lg-p-3 lg-planning-workspace__parties-tab-box">
          {/* ONE REQUIREMENT ACROSS TWO SELECTS, and the levy endpoint is what
              decides that: it takes a rate OR a plan, so choosing either is an
              answer. It is declared on the PLAN, because the rate list is filled
              from the plan and is disabled until one is chosen — sending an
              officer to a disabled control would be the same dead end in a new
              place. */}
          <select {...form.require('planId', 'Contribution plan (or a rate)', planId || rateId)} className="lg-planning-workspace__breach-notices-inp-select" aria-label="Contribution plan" value={planId} onChange={(e) => { setPlanId(e.target.value); setRateId(''); }}><option value="">— contribution plan * —</option>{plans.filter((p) => p.isActive !== false).map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</select>
          <select className="lg-planning-workspace__contributions-tab-inp-select" value={rateId} onChange={(e) => setRateId(e.target.value)} disabled={!planId}><option value="">— rate —</option>{rates.map((rt) => <option key={rt.id} value={rt.id}>{rt.description} ({rt.basis === 'percent_cost' ? `${rt.amount}%` : fmtMoney(rt.amount)})</option>)}</select>
          <input className="lg-planning-workspace__contributions-tab-inp-input" type="number" value={qty} onChange={(e) => setQty(e.target.value)} title="Quantity (dwellings / lots)" />
          <button {...form.saveButton(levy)} className="lg-btn">Levy</button>
          <button className="lg-btn--ghost" onClick={() => setAdd(false)}>Cancel</button>
          {form.whyDisabled}
          {form.banner}
        </div>
      ) : <button className="lg-btn--ghost lg-mt-3 lg-fs-sm lg-planning-workspace__referrals-tab-btn" onClick={() => setAdd(true)}>+ Levy contribution</button>)}
      {confirm.node}
    </div>
  );
}
/* Label, message, and WHICH KIND OF CORRESPONDENCE this is.
 *
 * The third value chooses the council's own letter template and the filing
 * category the generated document is stored under (see
 * db/migrations/0228_correspondence_documents.sql). It is SENT rather than
 * inferred: nothing should be reading a subject line to work out whether a
 * council issued a determination notice. */
const NOTIFY_PRESETS: [string, string, string][] = [
  ['Update to your application', 'We are writing to update you on the progress of application {app}.', 'notification'],
  ['Application placed on notification', 'Application {app} has been placed on public notification.', 'notification'],
  ['Further information requested', 'Further information is required to continue assessing application {app}. Please contact the assessing officer.', 'info_request'],
  ['Determination notice', 'Application {app} has been determined. The determination and any conditions of consent are available from Council.', 'determination'],
];
function NotifyPartiesModal({ a, onClose, onSent }: { a: any; onClose: () => void; onSent: (msg: string) => void }) {
  const [recips, setRecips] = useState<any[]>([]);
  const [sel, setSel] = useState<Record<string, boolean>>({});
  const [channel, setChannel] = useState('');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [event, setEvent] = useState('notification');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.planNotifyRecipients(a.id).then((r) => {
      setRecips(r);
      const s: Record<string, boolean> = {}; r.forEach((p: any) => { s[p.partyId] = p.defaultSelected !== false; }); setSel(s);
    }).catch((e: any) => { setRecips([]); setErr(`The people to notify could not be worked out, so nobody is listed below and nothing can be sent. ${e?.message || ''}`.trim()); });
  }, [a.id]);
  const applyPreset = (p: [string, string, string]) => { setSubject(`${a.applicationNumber} — ${p[0]}`); setMessage(p[1].replace('{app}', a.applicationNumber)); setEvent(p[2]); };
  const chosen = recips.filter((p) => sel[p.partyId]);
  async function send() {
    setBusy(true); setErr(null);
    try {
      const r = await api.planNotifyParties(a.id, { partyIds: chosen.map((p) => p.partyId), subject, message, channel: channel || undefined, event });
      /* The letter count is reported, not just the recipient count. A council
       * that has been told "6 parties notified" and finds five letters on the
       * file two years later has no way to know which is missing — so the
       * shortfall is said HERE, at the moment it happens, while the officer can
       * still fix the template and send again. */
      const kept = `${r.documents ?? 0} letter${(r.documents ?? 0) === 1 ? '' : 's'} filed`;
      onSent(`Notified ${r.notified} part${r.notified === 1 ? 'y' : 'ies'} — ${kept}.`
        + (r.documentsFailed ? ` ${r.documentsFailed} could not be generated: ${r.documentWarning || ''}` : ''));
    }
    catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); }
  }
  return (
    <Modal title={`Notify parties — ${a.applicationNumber}`} onClose={onClose} wide
      /* LEFT DEAD DELIBERATELY: the button's own label is the reason, exactly as
         the payment run's is. With nobody ticked it reads "Notify 0 parties", and
         the ticks it is waiting for are the list of parties filling the body of
         this dialog. There is no field to name and nowhere to put a cursor. */
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn lg-planning-workspace__notify-parties-modal-btn" title="Tick at least one party to notify." disabled={busy || !chosen.length} onClick={send}>{busy ? 'Sending…' : `Notify ${chosen.length} part${chosen.length === 1 ? 'y' : 'ies'}`}</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-fs-md lg-text-muted lg-mb-3">All associated parties are selected by default — untick anyone who should not be notified. Each recipient is contacted by their preferred channel (or the override below) and the notice is logged on the application and the customer’s record.</div>
      <div className="lg-p-2 lg-mb-3 lg-planning-workspace__notify-parties-modal-box">
        {recips.length === 0 && <div className="lg-text-muted lg-fs-md lg-p-2">No parties are attached to this application.</div>}
        {recips.map((p) => (
          <label key={p.partyId} className={`lg-flex lg-items-center lg-gap-3 lg-fs-md lg-pointer lg-planning-workspace__notify-parties-modal-label ${(p.notifyPreference === 'none') ? 'lg-planning-workspace__label-i31--v1a' : 'lg-planning-workspace__label-i31--v1b'}`}>
            <input type="checkbox" checked={!!sel[p.partyId]} onChange={(e) => setSel((s) => ({ ...s, [p.partyId]: e.target.checked }))} />
            <span className="lg-planning-workspace__lodge-form-w-110"><Badge color="var(--lg-teal-700)" label={ROLE_LABEL[p.role] || p.role} /></span>
            <span className="lg-flex-1 lg-fw-600">{p.name || '—'}</span>
            <span className="lg-text-muted lg-fs-sm">{p.notifyPreference === 'none' ? 'no preference set' : `prefers ${p.notifyPreference}`}{p.email ? ` · ${p.email}` : ''}</span>
          </label>
        ))}
      </div>
      <div className="lg-flex lg-gap-2 lg-mb-2 lg-wrap">
        {NOTIFY_PRESETS.map((p) => <button key={p[0]} className="lg-fs-sm lg-planning-workspace__breach-notices-act-btn" onClick={() => applyPreset(p)}>{p[0]}</button>)}
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-block lg-planning-workspace__typeahead-lbl-label">Subject</label><input className="lg-input" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder={`${a.applicationNumber} — update`} /></div>
        <div className="lg-planning-workspace__lodge-form-w-150"><label className="lg-block lg-planning-workspace__typeahead-lbl-label">Channel</label><select className="lg-input" value={channel} onChange={(e) => setChannel(e.target.value)}><option value="">Each party’s preference</option><option value="email">Email</option><option value="sms">SMS</option><option value="letter">Letter</option><option value="notice">Notice</option></select></div>
      </div>
      <label className="lg-block lg-planning-workspace__typeahead-lbl-label">Message</label>
      <textarea className="lg-input lg-planning-workspace__notify-parties-modal-textarea" value={message} onChange={(e) => setMessage(e.target.value)} placeholder="The message sent to the selected parties…" />
    </Modal>
  );
}
function DetermineModal({ a, lib, onClose, onDone }: any) {
  const [f, setF] = useState<any>({ determination: 'approved', consentDate: today(), lapseYears: 5 });
  const [picked, setPicked] = useState<string[]>([]);
  /* A CONDITIONALLY required field, and require() takes it without any special
     case: it is called from inside the `refused` branch of the JSX, so on an
     approval the form declares no required field at all and the legend, the
     "Still needed" line and the refused press all follow from that by
     themselves. */
  const form = useDialogForm();
  const toggle = (id: string) => setPicked((p) => p.includes(id) ? p.filter((x) => x !== id) : [...p, id]);
  return (
    <Modal title={`Determine ${a.applicationNumber}`} onClose={onClose} wide
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(() => onDone({ determination: f.determination, consentDate: f.consentDate, lapseYears: Number(f.lapseYears || 5), refusalReason: f.refusalReason, conditionLibraryIds: picked }))} className={`lg-btn ${(f.determination === 'refused') ? 'lg-planning-workspace__button-i32--v1a' : 'lg-planning-workspace__button-i32--v1b'}`}>Confirm determination</button></>}>
      {form.banner}
      <div className="lg-flex lg-gap-2 lg-mb-3">
        {['approved', 'refused', 'deferred'].map((d) => (
          <button key={d} onClick={() => setF((s: any) => ({ ...s, determination: d }))} className="lg-flex-1 lg-fw-700 lg-pointer lg-capitalize lg-planning-workspace__determine-modal-btn lg-planning-workspace__button-i33" style={cssVars({ '--lg-planning-workspace-i33-border': cssPx(f.determination === d ? `2px solid ${DET_COLOR[d]}` : '1px solid var(--lg-grey-150)'), '--lg-planning-workspace-i33-background': cssPx(f.determination === d ? DET_COLOR[d] + '15' : 'var(--lg-white)'), '--lg-planning-workspace-i33-color': cssPx(DET_COLOR[d]) })}>{d}</button>
        ))}
      </div>
      {(f.determination === 'approved' || f.determination === 'deferred') && (
        <>
          <div className="lg-flex lg-gap-3">
            <div className="lg-flex-1"><label className="lg-block lg-planning-workspace__typeahead-lbl-label">Consent date</label><DateInput type="date" className="lg-input" value={f.consentDate} onChange={(e) => setF((s: any) => ({ ...s, consentDate: e.target.value }))} /></div>
            <div className="lg-planning-workspace__referrals-tab-w-130"><label className="lg-block lg-planning-workspace__typeahead-lbl-label">Lapse (years)</label><input type="number" className="lg-input" value={f.lapseYears} onChange={(e) => setF((s: any) => ({ ...s, lapseYears: e.target.value }))} /></div>
          </div>
          <label className="lg-block lg-planning-workspace__typeahead-lbl-label">Attach standard conditions of consent</label>
          <div className="lg-p-2 lg-planning-workspace__determine-modal-box">
            {lib.map((l: any) => (
              <label key={l.id} className="lg-flex lg-gap-2 lg-items-start lg-fs-md lg-pointer lg-planning-workspace__dashboard-box-2">
                <input type="checkbox" checked={picked.includes(l.id)} onChange={() => toggle(l.id)} className="lg-mt-1" />
                <span><b>{l.code}</b> — {l.title}</span>
              </label>
            ))}
          </div>
        </>
      )}
      {f.determination === 'refused' && (
        <><label className="lg-block lg-planning-workspace__typeahead-lbl-label" htmlFor={form.id('refusalReason')}>Reason for refusal<RequiredMark /></label><textarea {...form.require('refusalReason', 'Reason for refusal', f.refusalReason)} className="lg-input lg-planning-workspace__notify-parties-modal-textarea" value={f.refusalReason || ''} onChange={(e) => setF((s: any) => ({ ...s, refusalReason: e.target.value }))} placeholder="State the grounds for refusal…" /></>
      )}
    </Modal>
  );
}

// ---- Register ---------------------------------------------------------------
/* `onGoApplications` is this workspace's own tab setter. The determinations
   register's empty state names All Applications, a tab of this same screen, so
   the officer reading it is already inside Building & Planning and holds
   whatever the module asked for: there is no second permission to check. */
function Register({ onOpen, onGoApplications }: { onOpen: (id: string) => void; onGoApplications: () => void }) {
  const [rows, setRows] = useState<any[]>([]);
  const [q, setQ] = useState('');
  const [determination, setDetermination] = useState('');
  const [year, setYear] = useState('');
  /* Swallowed, the public determinations register drew empty, which reads as a
     council that has determined nothing. */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.planRegister({ q, determination, year }).then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e?.message || String(e)); }); }, [q, determination, year]);
  /* THE REGISTER SAYS WHEN IT IS NOT SHOWING EVERYTHING.
     This screen calls itself the public register of determined applications,
     which is a statutory disclosure rather than a convenience list. It returned
     the most recent 500 - a couple of years on a council of any size - and the
     column filters below then searched only those. A neighbour ringing about a
     2019 consent, or a councillor checking an approval they had been asked
     about, was told the register held nothing of the kind. It was not empty; the
     search had never reached that far back.
     Counted on its own endpoint so the register read is unchanged, and it
     follows the filters because the server-side search is precisely what this
     notice tells the officer to use: the count has to describe the search they
     just ran, not the unfiltered register. A failed count is still not shown as
     an error, since the rows themselves loaded — but it used to be DROPPED into
     `null`, which took the completeness notice away with it and handed the
     register back to presenting 500 determined applications as all of them.
     `countUnavailable()` keeps the notice and leaves out only the total. See
     CappedRegisterNotice.tsx. */
  const [count, setCount] = useState<CountState>(null);
  useEffect(() => { setCount(null); api.planRegisterCount({ q, determination, year }).then(setCount).catch(() => setCount(countUnavailable())); }, [q, determination, year]);
  /* Debounced, because the text drives two server reads and a determination
     register is the one screen where somebody types a whole application number
     in one go. 300 ms is the same delay the permits register already uses. The
     two <select>s are not debounced: a choice is one event, not a stream. */
  const [qInput, setQInput] = useState('');
  useEffect(() => { const t = setTimeout(() => setQ(qInput.trim()), 300); return () => clearTimeout(t); }, [qInput]);
  /* The years offered. Built from what is on the page plus the last ten, so an
     officer can reach back past the cap even on the first load, when every row
     on screen is from this year and a list built only from the rows would offer
     only this year - which is exactly the trap the cap sets. */
  const years = useMemo(() => {
    const here = new Set<string>();
    for (const r of rows) { const y = String(r.determinationDate || '').slice(0, 4); if (/^\d{4}$/.test(y)) here.add(y); }
    const now = new Date().getFullYear();
    for (let i = 0; i < 10; i++) here.add(String(now - i));
    return [...here].sort().reverse();
  }, [rows]);
  /* ===========================================================================
   * WHY THE SEARCH IS IN THE HEADER ROW AND NOT IN A BAND ABOVE IT
   *
   * The first version of this fix put a free-text box above the grid. That gave
   * the screen TWO search fields stacked on each other which disagreed about
   * what they searched: the box asked the server about every determination the
   * council has ever made, and the column-filter row immediately below it asked
   * the browser about the five hundred rows on the page. Both look like a search
   * box. Neither says which one it is. An officer who types into the wrong one
   * gets "no matches" and believes it.
   *
   * So the query goes INTO the header row as the column's own filter cell, and
   * the grid is told `serverFiltered` so it stops filtering in the browser.
   * There is then exactly one search affordance on the screen, it is the row
   * every register in this product puts it in, and everything typed into it
   * reaches the whole register. This is the shape Event Search already uses.
   *
   * Property and Proposal deliberately get NO filter cell. One `q` on the server
   * already searches the application number, the proposal text and the address
   * together, so a second and third box would be three different names for the
   * same parameter, each appearing to narrow its own column and in fact
   * widening the search to all three. The one cell's placeholder names all three
   * instead, because that is the only place on screen that could say so.
   * ======================================================================== */
  const cols: GridCol[] = [
    {
      key: 'applicationNumber', label: 'Reference', width: 150, render: (r) => <b className="lg-text-brand">{r.applicationNumber}</b>,
      filterCell: (
        <input aria-label="Search every determination the council has made, by application number, proposal or address"
          placeholder="Number, proposal, address…" className="lg-filter-input lg-planning-workspace__register-reg-cell-ctl" value={qInput}
          onChange={(e) => setQInput(e.target.value)} />
      ),
    },
    { key: 'typeName', label: 'Type' },
    { key: 'propertyAddress', label: 'Property', render: (r) => r.propertyAddress || '—' },
    { key: 'description', label: 'Proposal', render: (r) => <span className="lg-text-muted">{(r.description || '').slice(0, 50)}</span> },
    {
      key: 'determination', label: 'Outcome', width: 150, render: (r) => <Badge color={DET_COLOR[r.determination]} label={r.determination} />, value: (r) => r.determination,
      filterCell: (
        <select aria-label="Filter by determination outcome" className="lg-filter-input lg-planning-workspace__register-reg-cell-ctl-2" value={determination} onChange={(e) => setDetermination(e.target.value)}>
          <option value="">Any outcome</option>
          {['approved', 'refused', 'deferred', 'withdrawn'].map((d) => <option key={d} value={d}>{d[0].toUpperCase() + d.slice(1)}</option>)}
        </select>
      ),
    },
    {
      key: 'determinationDate', label: 'Determined', width: 140, render: (r) => fmtDate(r.determinationDate), value: (r) => r.determinationDate,
      filterCell: (
        <select aria-label="Show only determinations made in this year" className="lg-filter-input lg-planning-workspace__register-reg-cell-ctl-3" value={year} onChange={(e) => setYear(e.target.value)}>
          <option value="">Any year</option>
          {years.map((y) => <option key={y} value={y}>{y}</option>)}
        </select>
      ),
    },
    { key: 'lapseDate', label: 'Lapses', render: (r) => fmtDate(r.lapseDate), value: (r) => r.lapseDate },
  ];
  const searching = !!(q || determination || year);
  return (
    <div>
      <div className="lg-fs-md lg-text-muted lg-mb-3">The public register of determined applications. The header row below searches the whole register on the server, not just the rows on this page.</div>
      <CappedRegisterNotice shown={rows.length} count={count} noun="determined applications"
        advice={<>Narrow it in the header row below. Those three cells run on the server across every determination the council has made, including the older ones that are not listed here.</>} />
      <DataGrid gridId="plan:register" columns={cols} rows={rows} error={err} serverFiltered
        actions={[{ label: 'Open', onClick: (r) => onOpen(r.id) }]} onRowClick={(r) => onOpen(r.id)}
        toolbarExtra={<>
          <RegisterCountLine shown={rows.length} count={count} noun="determined applications" />
          {searching && <button className="lg-btn--ghost lg-fs-md lg-planning-workspace__referrals-tab-btn" onClick={() => { setQInput(''); setQ(''); setDetermination(''); setYear(''); }}>Clear the search</button>}
        </>}
        empty={searching
          ? emptyState('No determination matches this search.', <>This looked at every determined application the council holds, not just the ones on the page, so nothing here matches what you typed. Clear the search to see the register again.</>)
          : emptyState('No determined applications yet.', <>An application appears here once it has been determined, approved or refused. Applications still being assessed are under <EmptyStateLink onGo={onGoApplications} label="Open the All Applications register">All Applications</EmptyStateLink> and the searches beside it.</>)} />
    </div>
  );
}

// ---- Statistics -------------------------------------------------------------
function Statistics() {
  const [s, setS] = useState<any>(null);
  /* Swallowed, this left "Loading…" on the screen for ever. */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.planStatistics().then((r) => { setS(r); setErr(null); }).catch((e: any) => { setS(null); setErr(e?.message || String(e)); }); }, []);
  if (err) return <div className="lg-err" role="alert">The planning statistics could not be produced. {err}</div>;
  if (!s) return <div className="lg-text-muted">Loading…</div>;
  const maxM = Math.max(1, ...(s.byMonth || []).map((m: any) => Number(m.approved) + Number(m.refused)));
  return (
    <div>
      <div className="lg-flex lg-gap-4 lg-wrap lg-mb-5">
        <Tile label="Determined (approved/refused)" value={s.determinedCount} />
        <Tile label="Approval rate" value={`${s.approvalRate}%`} color="var(--lg-success)" />
        <Tile label="Mean assessment days" value={s.meanAssessmentDays} />
        <Tile label="Median assessment days" value={s.medianAssessmentDays} />
        <Tile label="Approved works value" value={fmtMoneyRounded(s.approvedValue)} color={BRAND} />
      </div>
      <div className="lg-p-5 lg-planning-workspace__statistics-panel">
        <div className="lg-fw-700 lg-text-brand lg-mb-3">Determinations — last 12 months</div>
        {(s.byMonth || []).length === 0 && <div className="lg-text-muted lg-fs-md">No determinations yet.</div>}
        {(s.byMonth || []).map((m: any) => (
          <div key={m.month} className="lg-flex lg-items-center lg-gap-3 lg-mb-2 lg-fs-md">
            <span className="lg-text-muted lg-planning-workspace__contributions-tab-w-70">{m.month}</span>
            <div className="lg-flex-1 lg-flex lg-planning-workspace__statistics-box">
              <div className="lg-planning-workspace__statistics-box-2 lg-planning-workspace__div-i34" style={cssVars({ '--lg-planning-workspace-i34-width': cssPx(`${(Number(m.approved) / maxM) * 100}%`) })} />
              <div className="lg-planning-workspace__statistics-box-3 lg-planning-workspace__div-i35" style={cssVars({ '--lg-planning-workspace-i35-width': cssPx(`${(Number(m.refused) / maxM) * 100}%`) })} />
            </div>
            <span className="lg-text-right lg-text-muted lg-planning-workspace__lodge-form-w-90">{m.approved} approved · {m.refused} refused</span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ---- Application types config -----------------------------------------------
function ApplicationTypes({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [edit, setEdit] = useState<any | 'new' | null>(null);
  const [key, setKey] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.planTypes().then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e?.message || String(e)); }); }, [key]);
  const cols: GridCol[] = [
    { key: 'code', label: 'Code', width: 70 },
    { key: 'name', label: 'Name' },
    { key: 'category', label: 'Category' },
    { key: 'statutoryDays', label: 'Statutory days', align: 'right', value: (r) => Number(r.statutoryDays) },
    { key: 'notificationRequired', label: 'Notify', render: (r) => r.notificationRequired ? `${r.notificationDays}d` : '—' },
    { key: 'defaultFee', label: 'Default fee', align: 'right', render: (r) => fmtMoney(r.defaultFee), value: (r) => Number(r.defaultFee) },
    { key: 'applicationCount', label: 'Apps', align: 'right', value: (r) => Number(r.applicationCount) },
    { key: 'isActive', label: 'Active', render: (r) => r.isActive ? <Badge color="var(--lg-success)" label="Active" /> : <Badge label="Inactive" />, value: (r) => r.isActive ? 1 : 0 },
  ];
  return (
    <div>
      <DataGrid gridId="plan:types" columns={cols} rows={rows} error={err} actions={[{ label: 'Edit', onClick: (r) => setEdit(r), hide: () => !canEdit }]}
        createLabel={canEdit ? 'New type' : undefined} onCreate={canEdit ? () => setEdit('new') : undefined} onRowClick={(r) => canEdit && setEdit(r)} empty={emptyState('No application types yet.', 'A type decides what an application asks for, what it costs and how long the council has to decide it. Add the types before residents can lodge anything.')} />
      {edit && <TypeForm t={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); setKey((k) => k + 1); }} />}
    </div>
  );
}
function TypeForm({ t, onClose, onSaved }: { t: any | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<any>(t || { category: 'development', statutoryDays: 40, notificationDays: 14, requiresOwnerConsent: true, defaultFee: 0, isActive: true, prefix: 'DA', sortOrder: 100 });
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  async function save() { setBusy(true); setErr(null); try { await api.planSaveType({ ...f, statutoryDays: Number(f.statutoryDays), notificationDays: Number(f.notificationDays), defaultFee: Number(f.defaultFee), sortOrder: Number(f.sortOrder) }); onSaved(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } }
  return (
    <Modal title={t ? `Edit ${t.name}` : 'New application type'} onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving…' : 'Save type'}</button></>}>
      {form.banner}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.requiredLegend}
      <div className="lg-flex lg-gap-3">
        <div className="lg-planning-workspace__type-form-w-100"><label className="lg-block lg-planning-workspace__typeahead-lbl-label" htmlFor={form.id('code')}>Code<RequiredMark /></label><input {...form.require('code', 'Code', f.code)} className="lg-input" value={f.code || ''} disabled={!!t} onChange={(e) => setF((s: any) => ({ ...s, code: e.target.value.toUpperCase() }))} /></div>
        <div className="lg-planning-workspace__type-form-w-100"><label className="lg-block lg-planning-workspace__typeahead-lbl-label">Prefix</label><input className="lg-input" value={f.prefix || ''} onChange={(e) => setF((s: any) => ({ ...s, prefix: e.target.value }))} /></div>
        <div className="lg-flex-1"><label className="lg-block lg-planning-workspace__typeahead-lbl-label" htmlFor={form.id('name')}>Name<RequiredMark /></label><input {...form.require('name', 'Name', f.name)} className="lg-input" value={f.name || ''} onChange={(e) => setF((s: any) => ({ ...s, name: e.target.value }))} /></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-block lg-planning-workspace__typeahead-lbl-label">Category</label>
          <select className="lg-input" value={f.category} onChange={(e) => setF((s: any) => ({ ...s, category: e.target.value }))}>{['development', 'complying', 'construction', 'occupation', 'subdivision', 'approval', 'modification', 'other'].map((c) => <option key={c} value={c}>{c}</option>)}</select>
        </div>
        <div className="lg-planning-workspace__field-w-120"><label className="lg-block lg-planning-workspace__typeahead-lbl-label">Statutory days</label><input type="number" className="lg-input" value={f.statutoryDays} onChange={(e) => setF((s: any) => ({ ...s, statutoryDays: e.target.value }))} /></div>
        <div className="lg-planning-workspace__field-w-120"><label className="lg-block lg-planning-workspace__typeahead-lbl-label">Default fee</label><input type="number" className="lg-input" value={f.defaultFee} onChange={(e) => setF((s: any) => ({ ...s, defaultFee: e.target.value }))} /></div>
      </div>
      <div className="lg-flex lg-gap-4 lg-mt-2 lg-wrap">
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={!!f.notificationRequired} onChange={(e) => setF((s: any) => ({ ...s, notificationRequired: e.target.checked }))} /> Notification required</label>
        {f.notificationRequired && <div className="lg-planning-workspace__field-w-120"><input type="number" className="lg-planning-workspace__custom-fields-section-inp-select" value={f.notificationDays} onChange={(e) => setF((s: any) => ({ ...s, notificationDays: e.target.value }))} placeholder="Notify days" /></div>}
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={f.requiresOwnerConsent !== false} onChange={(e) => setF((s: any) => ({ ...s, requiresOwnerConsent: e.target.checked }))} /> Owner consent required</label>
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md"><input type="checkbox" checked={f.isActive !== false} onChange={(e) => setF((s: any) => ({ ...s, isActive: e.target.checked }))} /> Active</label>
      </div>
      {/* How the clock counts (WP14.12). A WA building permit is decided in
          business days from the day after lodgement; a WA development approval
          in 60 days, or 90 once it is advertised. */}
      <div className="lg-flex lg-gap-3 lg-mt-2 lg-wrap">
        <div className="lg-planning-workspace__type-form-w-170"><label className="lg-block lg-planning-workspace__typeahead-lbl-label" htmlFor="ptype-basis">The clock counts</label>
          <select id="ptype-basis" className="lg-input" value={f.daysBasis || 'calendar'} onChange={(e) => setF((s: any) => ({ ...s, daysBasis: e.target.value }))}>
            <option value="calendar">Calendar days</option><option value="business">Business days</option>
          </select></div>
        <div className="lg-planning-workspace__type-form-w-170"><label className="lg-block lg-planning-workspace__typeahead-lbl-label" htmlFor="ptype-adv">Days once advertised</label><input id="ptype-adv" type="number" className="lg-input" value={f.advertisedDays ?? ''} onChange={(e) => setF((s: any) => ({ ...s, advertisedDays: e.target.value }))} placeholder="Same as statutory" /></div>
        <div className="lg-planning-workspace__lodge-form-w-140"><label className="lg-block lg-planning-workspace__typeahead-lbl-label" htmlFor="ptype-juris">State</label>
          <select id="ptype-juris" className="lg-input" value={f.jurisdiction || ''} onChange={(e) => setF((s: any) => ({ ...s, jurisdiction: e.target.value }))}>
            <option value="">Every state</option><option value="NSW">NSW</option><option value="WA">WA</option>
          </select></div>
        <div className="lg-flex-1 lg-planning-workspace__div-i36"><label className="lg-block lg-planning-workspace__typeahead-lbl-label" htmlFor="ptype-leg">Legislation</label><input id="ptype-leg" className="lg-input" value={f.legislation || ''} onChange={(e) => setF((s: any) => ({ ...s, legislation: e.target.value }))} /></div>
      </div>
      <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mt-2"><input type="checkbox" checked={!!f.deemedRefusal} onChange={(e) => setF((s: any) => ({ ...s, deemedRefusal: e.target.checked }))} /> Not deciding in time may be treated as a refusal</label>
      <label className="lg-block lg-planning-workspace__typeahead-lbl-label">Description</label>
      <textarea className="lg-input lg-planning-workspace__type-form-textarea" value={f.description || ''} onChange={(e) => setF((s: any) => ({ ...s, description: e.target.value }))} />

      {/* WHERE A DA FILES, AND HOW LONG IT IS KEPT — decided once, here, on the
          screen where the type is already configured, and inherited by every
          document filed against every application of this type. It is the same
          field a council with Content Manager fills in to say which record type
          to capture into. `t?.code` rather than the form's own: a mapping is
          keyed on a type that exists. See apps/web/src/RecordsMapping.tsx. */}
      <div className="lg-mt-5 lg-pt-4 lg-planning-workspace__type-form-box">
        <div className="lg-group-head lg-mt-0" >Records classification &amp; retention</div>
        <TypeMappingPanel entityCode="application_type" typeKey={t?.code || null} typeLabel={f.name || 'application'} />
      </div>
    </Modal>
  );
}

// ---- Conditions library -----------------------------------------------------
const COND_CATEGORIES: [string, string][] = [
  ['general', 'General'], ['prior_to_cc', 'Prior to Construction Certificate'], ['prior_to_oc', 'Prior to Occupation Certificate'],
  ['during_works', 'During works'], ['ongoing', 'Ongoing'], ['prescribed', 'Prescribed'],
];
const condCatLabel = (c: string) => COND_CATEGORIES.find(([k]) => k === c)?.[1] || (String(c).charAt(0).toUpperCase() + String(c).slice(1).replace(/_/g, ' '));
function ConditionsLibrary({ canEdit = true }: { canEdit?: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [edit, setEdit] = useState<any | 'new' | null>(null);
  const [key, setKey] = useState(0);
  /* Swallowed, the standard conditions drew empty, which reads as a council
     that has written none rather than a library nobody could read. */
  const [err, setErr] = useState<string | null>(null);
  /* Retiring a condition had no catch at all, and it cannot share `err`: that
     one is worded as a failed load. */
  const [writeErr, setWriteErr] = useState<string | null>(null);
  const { ask, node: confirmNode } = useConfirm();
  useEffect(() => { api.planConditionLibrary(undefined, canEdit).then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e?.message || String(e)); }); }, [key, canEdit]);
  const cats = COND_CATEGORIES.map(([k]) => k).filter((k) => rows.some((r) => r.category === k));
  return (
    <div>
      {confirmNode}
      {err && <div className="lg-err" role="alert">The standard conditions could not be loaded, so none are listed below. {err}</div>}
      {writeErr && <div className="lg-err" role="alert">{writeErr}</div>}
      <div className="lg-flex lg-justify-between lg-items-center lg-mb-3">
        <div className="lg-fs-md lg-text-muted">Standard conditions of consent, grouped by stage. These can be attached to an application at determination.</div>
        {canEdit && <button className="lg-btn" onClick={() => setEdit('new')}>+ New condition</button>}
      </div>
      {cats.map((cat) => (
        <div key={cat} className="lg-mb-4">
          <div className="lg-fw-700 lg-text-brand lg-mb-2">{condCatLabel(cat)}</div>
          {rows.filter((r) => r.category === cat).map((c) => (
            <div key={c.id} className={`lg-mb-2 lg-fs-md lg-planning-workspace__conditions-library-panel ${(c.isActive === false) ? 'lg-planning-workspace__div-i37--v1a' : 'lg-planning-workspace__div-i37--v1b'}`}>
              <div className="lg-flex lg-items-center lg-gap-2">
                <div className="lg-fw-600 lg-flex-1"><span className="lg-text-brand">{c.code}</span> — {c.title}{c.isActive === false && <span className="lg-ml-2 lg-fs-xs lg-text-muted">(retired)</span>}</div>
                {/* Uncaught: a refused retire skipped the refresh, so a condition
                    still offered at determination sat there looking untouched. */}
                {canEdit && <><button className="lg-planning-workspace__custom-fields-section-mini-link" onClick={() => setEdit(c)}>edit</button>{c.isActive !== false && <button className="lg-planning-workspace__typeahead-mini-x" onClick={async () => { if (await ask({ title: 'Retire this condition?', consequence: `“${c.code}” stops being offered when an application is determined, and it is shown as retired in this library. Consents already granted keep it word for word. You can bring it back by editing it and making it active again.`, confirmLabel: 'Retire the condition', danger: true }) === null) return; try { await api.planRemoveCondition2(c.id); setWriteErr(null); setKey((k) => k + 1); } catch (e: any) { setWriteErr(`“${c.code}” was not retired, so it is still offered at determination. ${e?.message || String(e)}`.trim()); } }}>retire</button>}</>}
              </div>
              <div className="lg-text-muted lg-mt-1">{c.text}</div>
            </div>
          ))}
        </div>
      ))}
      {edit && <ConditionEditor cond={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); setKey((k) => k + 1); }} />}
    </div>
  );
}
function ConditionEditor({ cond, onClose, onSaved }: { cond: any | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<any>(cond || { category: 'general', isActive: true });
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  async function save() { setBusy(true); setErr(null); try { await api.planSaveCondition(f); onSaved(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } }
  return (
    <Modal title={cond ? `Edit condition ${cond.code}` : 'New standard condition'} onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save, { busy })} className="lg-btn">{busy ? 'Saving…' : 'Save condition'}</button></>}>
      {form.banner}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.requiredLegend}
      <div className="lg-flex lg-gap-3">
        <div className="lg-planning-workspace__lodge-form-w-110"><label className="lg-block lg-planning-workspace__typeahead-lbl-label">Code</label><input className="lg-input" value={f.code || ''} onChange={(e) => setF((s: any) => ({ ...s, code: e.target.value.toUpperCase() }))} placeholder="auto" /></div>
        <div className="lg-flex-1"><label className="lg-block lg-planning-workspace__typeahead-lbl-label">Category</label><select className="lg-input" value={f.category} onChange={(e) => setF((s: any) => ({ ...s, category: e.target.value }))}>{COND_CATEGORIES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
      </div>
      <label className="lg-block lg-planning-workspace__typeahead-lbl-label" htmlFor={form.id('title')}>Title<RequiredMark /></label>
      <input {...form.require('title', 'Title', f.title)} className="lg-input" value={f.title || ''} onChange={(e) => setF((s: any) => ({ ...s, title: e.target.value }))} placeholder="Short heading (e.g. Hours of work)" />
      <label className="lg-block lg-planning-workspace__typeahead-lbl-label" htmlFor={form.id('text')}>Condition text<RequiredMark /></label>
      <textarea {...form.require('text', 'Condition text', f.text)} className="lg-input lg-planning-workspace__condition-editor-textarea" value={f.text || ''} onChange={(e) => setF((s: any) => ({ ...s, text: e.target.value }))} placeholder="The full condition wording that will print on the consent…" />
      <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-mt-3"><input type="checkbox" checked={f.isActive !== false} onChange={(e) => setF((s: any) => ({ ...s, isActive: e.target.checked }))} /> Active (offered on new determinations)</label>
    </Modal>
  );
}

// ---- Portal settings --------------------------------------------------------
export function PortalSettings({ canEdit }: { canEdit: boolean }) {
  const [cfg, setCfg] = useState<any>(null);
  const [f, setF] = useState<any>({});
  const { setFlash: setPortalFlash, flashRegion: portalFlash } = useFlash('lg-mb-3');
  const [err, setErr] = useState<string | null>(null);
  /* Swallowed, this left "Loading…" for ever on the screen that says whether
     the council is connected to the NSW Planning Portal at all. */
  useEffect(() => {
    api.planPortalConfig().then((c) => { setCfg(c); setF({ enabled: c.enabled, apiBase: c.apiBase || '', councilRef: c.councilRef || '', autoIngest: c.autoIngest }); setErr(null); })
      .catch((e: any) => { setCfg(null); setErr(e?.message || String(e)); });
  }, []);
  if (err && !cfg) return <div className="lg-err" role="alert">The portal settings could not be loaded, so nothing here says whether the council is connected. {err}</div>;
  if (!cfg) return <div className="lg-text-muted">Loading…</div>;
  async function save() { setErr(null); setPortalFlash(null); try { const c = await api.planSavePortalConfig(f); setCfg(c); setPortalFlash('Portal settings saved.'); } catch (e: any) { setErr(e.message || String(e)); } }
  return (
    <div className="lg-planning-workspace__portal-settings-max-w-640">
      {/*
        WHAT THIS PANEL IS CAREFUL TO SAY.

        Inbound and outbound are two connections with two switches. The
        outbound one (ML-02, 13b) lives under Administration, Integrations,
        and is off until set up. A council that believed determinations were
        flowing back to the Portal while that switch was off would stop
        sending them by hand, so the panel says which half is which.
      */}
      <Lead>
        <b>Inbound: applications posted by the NSW Planning Portal.</b><br />
        When the Portal posts an application to this council, iConciergeCRM creates it with its PAN reference and
        records the source as Portal. That is the half you switch on below.<br />
        <b>Outbound: determinations, requests for further information and status updates sent back.</b><br />
        This is a separate connection, under Administration, Integrations, Planning Portal (sending back). It is off until the
        council enters the address and credential the Portal gave it. While it is off, nothing is sent back, so keep doing those on
        the Portal itself. Each application shows what was sent and whether the Portal accepted it.
      </Lead>
      {portalFlash}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-p-5 lg-planning-workspace__statistics-panel">
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-base lg-fw-600 lg-mb-3">
          <input type="checkbox" disabled={!canEdit} checked={!!f.enabled} onChange={(e) => setF((s: any) => ({ ...s, enabled: e.target.checked }))} /> Accept applications posted here by the NSW Planning Portal
        </label>
        <label className="lg-block lg-planning-workspace__typeahead-lbl-label">ePlanning API base URL</label>
        <input className="lg-input" disabled={!canEdit} value={f.apiBase} onChange={(e) => setF((s: any) => ({ ...s, apiBase: e.target.value }))} placeholder="https://api.apps1.nsw.gov.au/eplanning/…" />
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1"><label className="lg-block lg-planning-workspace__typeahead-lbl-label">Council reference</label><input className="lg-input" disabled={!canEdit} value={f.councilRef} onChange={(e) => setF((s: any) => ({ ...s, councilRef: e.target.value }))} /></div>
          <div className="lg-flex-1"><label className="lg-block lg-planning-workspace__typeahead-lbl-label">API key</label><PasswordInput className="lg-input" disabled={!canEdit} type="password" value={f.apiKey || ''} onChange={(e) => setF((s: any) => ({ ...s, apiKey: e.target.value }))} placeholder={cfg.hasApiKey ? '•••••• (stored)' : 'Paste key to set'} /></div>
        </div>
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-mt-3">
          <input type="checkbox" disabled={!canEdit} checked={!!f.autoIngest} onChange={(e) => setF((s: any) => ({ ...s, autoIngest: e.target.checked }))} /> Automatically ingest new portal applications
        </label>
        {/* "Last sync" / "Never synced" described a two-way exchange that does
            not happen. The column records one thing only: when the Portal last
            posted an application here, so that is what the line says. */}
        <div className="lg-fs-sm lg-text-muted lg-mt-2">
          {cfg.lastSync
            ? `An application was last received from the Portal on ${fmtDate(cfg.lastSync)}.`
            : 'No application has been received from the Portal yet.'}
        </div>
        {canEdit && <div className="lg-mt-4"><button className="lg-btn" onClick={save}>Save portal settings</button></div>}
      </div>
    </div>
  );
}

// ---- Local Modal + style helpers -------------------------------------------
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
export { Dashboard as PlanningDashboard };
