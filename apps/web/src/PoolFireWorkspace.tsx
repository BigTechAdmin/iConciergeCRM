import { ResidentApplicationsPanel } from './ResidentApplicationsPanel';
import { useEffect, useState } from 'react';
import { Lead } from './ScreenTabs';
import { api } from './api';
import { PURPLE, fmtDate, fmtDateTime, fmtMoney, useFlash, StatusChip, cssVars, cssPx } from './ui';
import { useDialogForm, RequiredMark } from './Dialog';
import { Drawer } from './Drawer';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, GridCol, GridAction, emptyState } from './DataGrid';
import { FileDocuments } from './FileDocuments';
import { KpiTiles, DashCard, DashTwoCol, Worklist, type KpiTile, type WorkItem } from './DashKit';
import { DateInput } from './DateInput';
import './styles/screens/batch6.css';
import { FireTimeRequests } from './CouncilForms';

/* =============================================================================
 * POOL BARRIERS AND ANNUAL FIRE SAFETY STATEMENTS — the staff side.
 *
 * Two registers on one screen, and the reason they belong together is the thing
 * to understand before changing anything here:
 *
 *   THE COUNCIL DID NOT WRITE EITHER DOCUMENT. A certificate of compliance for
 *   a pool barrier may have been issued by a private certifier the council has
 *   never met. An annual fire safety statement is issued by the OWNER, on an
 *   assessment carried out by an accredited practitioner the owner engaged. So
 *   neither half of this screen is a form the council fills in and signs: both
 *   are built around a clock the council keeps and a signature the council
 *   reads, and the name and accreditation of whoever signed are shown as the
 *   SNAPSHOT they are, never refreshed from anywhere.
 *
 *   NO FIGURE ON THIS SCREEN COMES FROM THIS PRODUCT. Every interval, period
 *   and window is a council setting, and the screen says so where it shows one.
 *   Five published council pool programmes and a law firm's commentary were read
 *   while this was built and they disagree with each other about the thresholds,
 *   the categories, the start of the pre-sale period and the exemptions; none of
 *   them states the fee cap, the deadline to rectify or a penalty. A product
 *   that had picked one of those readings and printed it would be putting a
 *   statutory assertion in a council's mouth on the one record a coroner reads.
 *
 *   THE ONE THING A COUNCIL CONFIRMS IS WHICH CLASSES THE ACT REQUIRES, and it
 *   is on the Pool Classes screen on its own permission. It gates one thing: the
 *   figures in the statutory annual report. Nothing else in the module behaves
 *   differently for a confirmed class, which is deliberate: the confirmation is
 *   a record that a person read the council's adopted programme, not a switch.
 *
 *   A STATEMENT IS LOGGED BEFORE IT IS JUDGED. Receiving one accepts whatever
 *   arrived, however defective, and returns a list of sentences about what is
 *   wrong with it. Accepting it is a separate act on a separate permission, and
 *   RETURNING ONE DOES NOT MOVE THE DUE DATE. A council that refused to log a
 *   defective statement would have no record that the owner lodged anything.
 *
 *   NOTHING HERE IS LODGED ANYWHERE. The annual report figures are prepared for
 *   whoever writes the report; LGERP transmits nothing to the Office of Local
 *   Government, to the NSW Swimming Pool Register or to Fire and Rescue NSW, and
 *   says so on the screen rather than leaving somebody to assume it did.
 * ===========================================================================*/

export const POOLFIRE_TABS: Array<{ key: string; label: string; perm?: string }> = [
  { key: 'dashboard', label: 'Pool & Fire Dashboard' },
  { key: 'pools', label: 'Swimming Pools' },
  { key: 'firesafety', label: 'Fire Safety Register' },
  { key: 'poolapps', label: 'Pool Applications from the App' },
  { key: 'fireapps', label: 'Fire Safety Applications from the App' },
  /* More time for a statement, or a penalty notice stayed (24). */
  { key: 'firetime', label: 'Fire Safety Time Requests' },
  { key: 'worklist', label: 'Needs Attention' },
  { key: 'returns', label: 'Annual Report Figures' },
  { key: 'classes', label: 'Pool Classes', perm: 'poolfire.config' },
  { key: 'settings', label: 'Pool & Fire Settings', perm: 'poolfire.config' },
];
const TITLES: Record<string, string> = {
  dashboard: 'Dashboard', pools: 'Swimming Pools', firesafety: 'Fire Safety Register',
  poolapps: 'Pool Applications from the App', fireapps: 'Fire Safety Applications from the App', firetime: 'Fire Safety Time Requests',
  worklist: 'Needs Attention', returns: 'Annual Report Figures',
  classes: 'Pool Classes', settings: 'Settings',
};

const POOL_KINDS: Array<[string, string]> = [
  ['in_ground', 'In ground'],
  ['above_ground', 'Above ground'],
  ['indoor', 'Indoor'],
  ['spa_pool', 'Spa pool'],
  ['swim_spa', 'Swim spa'],
  ['portable', 'Portable'],
  ['other', 'Something else'],
];
const poolKindLabel = (k?: string | null) => (POOL_KINDS.find((x) => x[0] === k) || [, k || '—'])[1];

const POOL_STATUSES: Array<[string, string]> = [
  ['active', 'On the register'],
  ['filled_in', 'Filled in'],
  ['removed', 'Removed'],
  ['not_a_pool', 'Not a pool after all'],
  ['demolished', 'Demolished with the building'],
];
const poolStatusLabel = (s?: string | null) => (POOL_STATUSES.find((x) => x[0] === s) || [, s || '—'])[1];

const REASONS: Array<[string, string]> = [
  ['program', 'The council’s inspection programme'],
  ['pre_sale', 'The property is being sold'],
  ['pre_lease', 'The property is being leased'],
  ['complaint', 'Somebody complained'],
  ['re_inspection', 'Re-inspection after a notice'],
  ['request', 'The owner asked for it'],
  ['follow_up', 'Follow-up visit'],
];
const reasonLabel = (r?: string | null) => (REASONS.find((x) => x[0] === r) || [, r || '—'])[1];

const OUTCOMES: Array<[string, string]> = [
  ['complied', 'The barrier complied'],
  ['not_complied', 'The barrier did not comply'],
  ['could_not_inspect', 'The inspection could not be carried out'],
];
const outcomeLabel = (o?: string | null) => (OUTCOMES.find((x) => x[0] === o) || [, o || '—'])[1];
const outcomeTone = (o?: string | null) =>
  (o === 'complied' ? 'good' : o === 'not_complied' ? 'bad' : 'neutral') as any;

const SOURCES: Array<[string, string]> = [
  ['development_consent', 'Development consent'],
  ['cdc', 'Complying development certificate'],
  ['construction_certificate', 'Construction certificate'],
  ['fire_safety_order', 'Fire safety order'],
  ['undertaking', 'An undertaking the council accepted'],
  ['legacy', 'A schedule the council holds from before its records were systematic'],
];
const sourceLabel = (s?: string | null) => (SOURCES.find((x) => x[0] === s) || [, s || '—'])[1];

const BUILDING_STATUSES: Array<[string, string]> = [
  ['active', 'On the register'],
  ['demolished', 'Demolished'],
  ['no_schedule', 'No longer has a schedule'],
  ['closed', 'Closed'],
];
const buildingStatusLabel = (s?: string | null) =>
  (BUILDING_STATUSES.find((x) => x[0] === s) || [, s || '—'])[1];

const STMT_KINDS: Array<[string, string]> = [
  ['annual', 'Annual fire safety statement'],
  ['supplementary', 'Supplementary statement'],
];
const stmtKindLabel = (k?: string | null) => (STMT_KINDS.find((x) => x[0] === k) || [, k || '—'])[1];

const HOW: Array<[string, string]> = [
  ['email', 'By email'],
  ['post', 'By post'],
  ['counter', 'Over the counter'],
  ['portal', 'Through the resident app'],
  ['nsw_planning_portal', 'Through the NSW Planning Portal'],
];
const howLabel = (h?: string | null) => (HOW.find((x) => x[0] === h) || [, h || '—'])[1];

const CAPACITIES: Array<[string, string]> = [
  ['owner', 'The owner'],
  ['agent', 'An agent for the owner'],
  ['director', 'A director of the owner company'],
  ['strata_committee', 'The strata committee'],
  ['other', 'Somebody else'],
];
const capacityLabel = (c?: string | null) => (CAPACITIES.find((x) => x[0] === c) || [, c || '—'])[1];

const today = () => new Date().toISOString().slice(0, 10);
const overdueOn = (d?: string | null) => !!d && String(d).slice(0, 10) < today();

export function PoolFireWorkspace({ tab = 'dashboard', canEdit = true, canCertify = false,
  canExempt = false, canConfig = false }: {
  tab?: string; canEdit?: boolean; canCertify?: boolean; canExempt?: boolean; canConfig?: boolean;
}) {
  const [t, setT] = useState(tab);
  const [poolFilter, setPoolFilter] = useState<{ due?: boolean; unregistered?: boolean }>({});
  const [fireFilter, setFireFilter] = useState<{ overdue?: boolean; noSchedule?: boolean }>({});
  const [openPool, setOpenPool] = useState<string | null>(null);
  const [openInsp, setOpenInsp] = useState<string | null>(null);
  const [openBuilding, setOpenBuilding] = useState<string | null>(null);
  const [openStmt, setOpenStmt] = useState<string | null>(null);
  const goPools = (f: { due?: boolean; unregistered?: boolean } = {}) => { setPoolFilter(f); setT('pools'); };
  const goFire = (f: { overdue?: boolean; noSchedule?: boolean } = {}) => { setFireFilter(f); setT('firesafety'); };
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Pool & Fire Safety', TITLES[t] || 'Swimming Pools')} />
      <div className="lg-p-5">
        {t === 'dashboard' && <Dashboard onPools={goPools} onFire={goFire}
          onWorklist={() => setT('worklist')} onClasses={() => setT('classes')} />}
        {t === 'pools' && <PoolRegister key={JSON.stringify(poolFilter)} canEdit={canEdit}
          initial={poolFilter} onOpen={setOpenPool} />}
        {t === 'firesafety' && <FireRegister key={JSON.stringify(fireFilter)} canEdit={canEdit}
          initial={fireFilter} onOpen={setOpenBuilding} />}
        {t === 'worklist' && <WorklistTab onOpenPool={setOpenPool} onOpenInspection={setOpenInsp}
          onOpenBuilding={setOpenBuilding} onOpenStatement={setOpenStmt} />}
        {t === 'returns' && <Returns onClasses={() => setT('classes')} />}
        {t === 'classes' && <PoolClasses canConfig={canConfig} />}
        {t === 'poolapps' && <ResidentApplicationsPanel queue="pools" canEdit={canEdit} />}
        {t === 'fireapps' && <ResidentApplicationsPanel queue="fire" canEdit={canEdit} />}
        {t === 'firetime' && <FireTimeRequests canEdit={canEdit} canConfig={canConfig} />}
        {t === 'settings' && <Settings canConfig={canConfig} />}
      </div>
      {openPool && <PoolDrawer id={openPool} canEdit={canEdit} canExempt={canExempt}
        onOpenInspection={setOpenInsp} onClose={() => setOpenPool(null)} />}
      {openInsp && <InspectionDrawer id={openInsp} canEdit={canEdit} canCertify={canCertify}
        onClose={() => setOpenInsp(null)} />}
      {openBuilding && <BuildingDrawer id={openBuilding} canEdit={canEdit}
        onOpenStatement={setOpenStmt} onClose={() => setOpenBuilding(null)} />}
      {openStmt && <StatementDrawer id={openStmt} canEdit={canEdit} canCertify={canCertify}
        onClose={() => setOpenStmt(null)} />}
    </div>
  );
}

// ===========================================================================
// DASHBOARD
// ===========================================================================
function Dashboard({ onPools, onFire, onWorklist, onClasses }: {
  onPools: (f?: { due?: boolean; unregistered?: boolean }) => void;
  onFire: (f?: { overdue?: boolean; noSchedule?: boolean }) => void;
  onWorklist: () => void; onClasses: () => void;
}) {
  const [p, setP] = useState<any>(null);
  const [b, setB] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    Promise.all([api.poolSummary(), api.fireSummary()])
      .then(([a, c]) => { setP(a); setB(c); setErr(null); })
      .catch((e: any) => { setP(null); setB(null); setErr(e?.message || String(e)); });
  }, []);
  if (err) return <div className="lg-err" role="alert">The pool and fire safety dashboard could not be loaded, so none of its figures are shown. {err}</div>;
  if (!p || !b) return <div className="lg-text-muted">Loading…</div>;

  const tiles: KpiTile[] = [
    { label: 'Pools on the register', value: p.active, onClick: () => onPools(), context: `${p.certified || 0} with a current certificate` },
    { label: 'Pools overdue', value: p.overdue, onClick: () => onPools({ due: true }), severity: Number(p.overdue) > 0 ? 'warn' : undefined },
    { label: 'Buildings with a schedule', value: b.active, onClick: () => onFire(), context: `${b.measures || 0} measures on them` },
    { label: 'Statements overdue', value: b.overdue, onClick: () => onFire({ overdue: true }), severity: Number(b.overdue) > 0 ? 'warn' : undefined },
  ];

  const waiting: WorkItem[] = [
    { title: 'Statements waiting to be checked', meta: 'logged, not yet accepted or returned', tag: String(b.awaitingCheck || 0), tagKind: Number(b.awaitingCheck) > 0 ? 'warn' : 'info', onClick: onWorklist },
    { title: 'Buildings with no schedule keyed', meta: 'nothing for a statement to be assessed against', tag: String(b.noSchedule || 0), tagKind: Number(b.noSchedule) > 0 ? 'warn' : 'info', onClick: () => onFire({ noSchedule: true }) },
    { title: 'Pools with no state registration reference', meta: 'and a certificate cannot be issued until there is one', tag: String(p.unregistered || 0), tagKind: Number(p.unregistered) > 0 ? 'warn' : 'info', onClick: () => onPools({ unregistered: true }) },
    { title: 'Pools that never become due', meta: 'in a class with no cycle, or in none', tag: String(p.noFrequency || 0), tagKind: Number(p.noFrequency) > 0 ? 'warn' : 'info', onClick: onWorklist },
    { title: 'Pool classes not confirmed', meta: 'the annual report figures are counted off confirmed classes alone', tag: String(p.unconfirmed || 0), tagKind: Number(p.unconfirmed) > 0 ? 'warn' : 'info', onClick: onClasses },
    { title: 'Exempt pools', meta: 'each one carries a review date', tag: String(p.exempt || 0), tagKind: 'info', onClick: () => onPools() },
  ];

  const outcomes: Array<[string, any, string]> = [
    ['Complied', p.complied, 'var(--lg-success)'],
    ['Did not comply', p.notComplied, 'var(--lg-danger)'],
    ['Could not inspect', p.couldNotInspect, 'var(--lg-warning)'],
  ];
  const inspected = Math.max(1, outcomes.reduce((n, r) => n + Number(r[1] || 0), 0));
  const areas = (p.byArea || []).slice(0, 6);
  const areaMax = Math.max(1, ...areas.map((a: any) => Number(a.n || 0)));

  return (
    <div>
      <KpiTiles items={tiles} />
      <DashTwoCol
        main={<>
          <DashCard title="This year’s pool inspections"
            sub={`${p.inspections || 0} inspections, ${p.byCertifier || 0} of them carried out by a private certifier`}>
            {outcomes.map(([label, n, colour]) => (
              <div key={label} className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-mb-2">
                <span className="lg-pool-fire-workspace__dashboard-text lg-pool-fire-workspace__span-i1">{label}</span>
                <div className="lg-flex-1 lg-pool-fire-workspace__dashboard-panel">
                  <div className="lg-pool-fire-workspace__dashboard-spacer lg-pool-fire-workspace__div-i2" style={cssVars({ '--lg-pool-fire-workspace-i2-width': cssPx(`${(Number(n || 0) / inspected) * 100}%`), '--lg-pool-fire-workspace-i2-background': cssPx(colour) })} />
                </div>
                <span className="lg-text-right lg-fw-700 lg-pool-fire-workspace__dashboard-text-2">{Number(n || 0)}</span>
              </div>
            ))}
            <div className="lg-fs-md lg-text-muted lg-mt-2">
              An inspection that <b>could not be carried out</b> is not a failure. An officer who could not get into
              the back yard found nothing, and recording it as non-compliance would put a finding on a file that
              nobody made.
            </div>
            {Number(p.significantRisks) > 0 && (
              <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card">
                <b>{p.significantRisks}</b> inspection{Number(p.significantRisks) === 1 ? '' : 's'} this year
                identified a <b>significant risk</b>. That is the finding that takes away a purchaser’s grace period
                altogether, so the barrier has to be put right before the property changes hands.
              </div>
            )}
          </DashCard>

          <DashCard title="What does not comply, by part of the barrier"
            sub="counted off this year’s notices, so a council can see where its own problem is">
            {areas.length === 0 && <div className="lg-text-muted lg-fs-md">Nothing recorded this year.</div>}
            {areas.map((a: any) => (
              <div key={a.area} className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-mb-2">
                <span className="lg-nowrap lg-pool-fire-workspace__dashboard-text-3 lg-pool-fire-workspace__span-i1" title={a.area}>{a.area}</span>
                <div className="lg-flex-1 lg-pool-fire-workspace__dashboard-panel">
                  <div className={`lg-pool-fire-workspace__dashboard-spacer lg-pool-fire-workspace__div-i4 ${(Number(a.significant) > 0) ? 'lg-pool-fire-workspace__div-i4--v1a' : 'lg-pool-fire-workspace__div-i4--v1b'}`} style={cssVars({ '--lg-pool-fire-workspace-i4-width': cssPx(`${(Number(a.n || 0) / areaMax) * 100}%`) })} />
                </div>
                <span className="lg-text-right lg-fs-sm lg-pool-fire-workspace__dashboard-text-4">
                  {a.n}{Number(a.stillOpen) > 0 ? <span className="lg-text-danger"> · {a.stillOpen} open</span> : null}
                </span>
              </div>
            ))}
          </DashCard>

          <DashCard title="This year’s fire safety statements"
            sub={`${b.statements || 0} received, ${b.accepted || 0} accepted, ${b.returnedStatements || 0} sent back`}>
            <div className="lg-flex lg-gap-7 lg-wrap lg-mb-2">
              <Stat label="Annual" v={b.annual || 0} />
              <Stat label="Supplementary" v={b.supplementaryStatements || 0} />
              <Stat label="Fire and Rescue copy confirmed" v={b.frnswConfirmed || 0} />
              <Stat label="Display confirmed" v={b.displayConfirmed || 0} />
            </div>
            <div className="lg-fs-md lg-text-muted">
              A statement goes to <b>Fire and Rescue NSW</b> as well as to the council, and a copy is displayed in the
              building. Both are the owner’s duty and neither is something this product can do, so both are recorded
              as <b>confirmed or not confirmed</b> rather than as done. The sources read while this was built disagree
              about which body receives the statement, which is the reason the council’s record is of what it was told.
            </div>
            {Number(b.buildingsOwingSupplementary) > 0 && (
              <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card-2">
                <b>{b.buildingsOwingSupplementary}</b> building{Number(b.buildingsOwingSupplementary) === 1 ? '' : 's'}
                {' '}carr{Number(b.buildingsOwingSupplementary) === 1 ? 'ies' : 'y'} a critical measure assessed more
                often than once a year, so {Number(b.buildingsOwingSupplementary) === 1 ? 'it owes' : 'they owe'}
                {' '}supplementary statements as well as the annual one.
              </div>
            )}
          </DashCard>
        </>}
        rail={<>
          <DashCard title="Needs somebody" sub="each row opens the work">
            <Worklist items={waiting} />
          </DashCard>
          <DashCard title="Where the schedules come from" sub="the document that created each one is its authority">
            {(b.bySource || []).length === 0 && <div className="lg-text-muted lg-fs-md">No buildings on the register.</div>}
            {(b.bySource || []).map((r: any) => (
              <div key={r.scheduleSource} className="lg-flex lg-justify-between lg-fs-md lg-pool-fire-workspace__dashboard-box">
                <span>{sourceLabel(r.scheduleSource)}</span>
                <b>{r.n}</b>
              </div>
            ))}
            <div className="lg-fs-md lg-text-muted lg-mt-2">
              If the register disagrees with the consent, <b>the consent is right</b> and this is what needs
              correcting.
            </div>
          </DashCard>
          <DashCard title="Nothing here is lodged anywhere" sub="prepared for the council, and that is all">
            <div className="lg-fs-md">
              iConciergeCRM transmits nothing to the Office of Local Government, to the NSW Swimming Pool Register or to Fire
              and Rescue NSW. The annual report figures are counted off this council’s own records so that whoever
              writes the report is not retyping them, and they should be checked before they go anywhere.
            </div>
          </DashCard>
        </>} />
    </div>
  );
}

// ===========================================================================
// THE POOL REGISTER
// ===========================================================================
function PoolRegister({ canEdit, initial, onOpen }: {
  canEdit: boolean; initial: { due?: boolean; unregistered?: boolean }; onOpen: (id: string) => void;
}) {
  const [rows, setRows] = useState<any[]>([]);
  const [kind, setKind] = useState('');
  const [status, setStatus] = useState('');
  const [due, setDue] = useState(!!initial.due);
  const [unregistered, setUnregistered] = useState(!!initial.unregistered);
  const [search, setSearch] = useState('');
  const [key, setKey] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  useEffect(() => {
    const h = setTimeout(() => api.poolList({
      poolKind: kind || undefined, status: status || undefined,
      due: due ? 'true' : undefined, unregistered: unregistered ? 'true' : undefined,
      search: search.trim() || undefined,
    }).then((r) => { setRows(r); setErr(null); })
      .catch((e: any) => { setRows([]); setErr(e?.message || String(e)); }), 180);
    return () => clearTimeout(h);
  }, [kind, status, due, unregistered, search, key]);

  const cols: GridCol[] = [
    { key: 'poolNumber', label: 'Reference', width: 105, render: (r) => <b className="lg-text-brand">{r.poolNumber}</b> },
    { key: 'address', label: 'Where', render: (r) => r.propertyAddress || r.addressText || '—', value: (r) => r.propertyAddress || r.addressText || '' },
    { key: 'ownerName', label: 'Owner', width: 170, render: (r) => r.ownerName || <span className="lg-text-warning">nobody named</span>, value: (r) => r.ownerName || '' },
    { key: 'poolKind', label: 'Kind', width: 120, render: (r) => poolKindLabel(r.poolKind), value: (r) => r.poolKind },
    {
      key: 'stateRegisterRef', label: 'State register', width: 140,
      render: (r) => (r.stateRegisterRef
        ? r.stateRegisterRef
        : <StatusChip label="not registered" tone="warning" />),
      value: (r) => r.stateRegisterRef || '',
    },
    {
      key: 'certificate', label: 'Certificate', width: 190,
      render: (r) => {
        if (r.certificateNumber && r.certificateCurrent) {
          return <span><b>{r.certificateNumber}</b><span className="lg-text-muted"> to {fmtDate(r.certificateExpiresOn)}</span></span>;
        }
        if (r.certificateNumber) {
          return <span><StatusChip label="expired" tone="bad" /><span className="lg-text-muted"> {fmtDate(r.certificateExpiresOn)}</span></span>;
        }
        if (r.legacyCertificateExpiresOn) {
          return <span title="The system this register was loaded from recorded this date. The council does not hold the document.">
            <StatusChip label="date only" tone="neutral" />
            <span className="lg-text-muted"> to {fmtDate(r.legacyCertificateExpiresOn)}</span>
          </span>;
        }
        return <span className="lg-text-muted">none</span>;
      },
      value: (r) => r.certificateExpiresOn || r.legacyCertificateExpiresOn || '',
    },
    {
      key: 'nextDueOn', label: 'Next due', width: 120,
      render: (r) => {
        if (r.exemptAt) return <StatusChip label="exempt" tone="neutral" />;
        if (!r.nextDueOn) return <span className="lg-text-muted" title="Nothing says how often to inspect this pool, so it never becomes due.">not on a cycle</span>;
        return <span className={`lg-fw-600 ${(overdueOn(r.nextDueOn)) ? 'lg-pool-fire-workspace__span-i5--v1a' : ''}`}>{fmtDate(r.nextDueOn)}</span>;
      },
      value: (r) => r.nextDueOn || '',
    },
    {
      key: 'openDefects', label: 'Open matters', align: 'right', width: 110,
      render: (r) => (Number(r.openDefects) > 0
        ? <span className="lg-text-danger lg-fw-700">{r.openDefects}</span>
        : <span className="lg-text-muted">—</span>),
      value: (r) => Number(r.openDefects || 0),
    },
  ];
  const actions: GridAction[] = [{ label: 'Open', onClick: (r) => onOpen(r.id) }];

  return (
    <div>
      {flashRegion}
      <Lead>
        Every pool the council knows about, and when each one next falls due. A pool with a <b>current certificate of
        compliance</b> falls due when that certificate runs out, whoever issued it; a pool without one falls due a set
        number of months after it was last inspected. <b>Registration on the state register is the owner’s duty</b>, it
        is separate from the certificate, and a certificate cannot be issued until it is done.
      </Lead>
      <div className="lg-flex lg-gap-2 lg-mb-3 lg-items-center lg-wrap">
        <select aria-label="Filter by kind of pool" className="lg-input lg-mb-0 lg-pool-fire-workspace__pool-register-select" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">Every kind</option>
          {POOL_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <select aria-label="Filter by status" className="lg-input lg-mb-0 lg-pool-fire-workspace__pool-register-select-2" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">On the register</option>
          {POOL_STATUSES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <input aria-label="Find a pool by its reference, address, owner or state register number"
          placeholder="Reference, address, owner or state number"
          className="lg-input lg-mb-0 lg-pool-fire-workspace__pool-register-input" value={search} onChange={(e) => setSearch(e.target.value)} />
        <label className="lg-fs-md lg-flex lg-items-center lg-gap-2">
          <input type="checkbox" checked={due} onChange={(e) => setDue(e.target.checked)} />
          Past its inspection date
        </label>
        <label className="lg-fs-md lg-flex lg-items-center lg-gap-2">
          <input type="checkbox" checked={unregistered} onChange={(e) => setUnregistered(e.target.checked)} />
          Not on the state register
        </label>
      </div>
      <DataGrid gridId="poolfire:pools" columns={cols} rows={rows} error={err} actions={actions}
        createLabel={canEdit ? 'Add a pool' : undefined} onCreate={canEdit ? () => setCreating(true) : undefined}
        onRowClick={(r) => onOpen(r.id)}
        empty={emptyState('No pools on the register yet.',
          'Load the pool register in Set Up Your Council rather than keying it. The file takes a certificate expiry date or a last inspection date per row, and without one of those every pool falls due on the day you go live. Those dates come across as dates and nothing more: the council does not hold the certificates behind them.')} />
      {creating && <NewPool onClose={() => setCreating(false)}
        onSaved={(m) => { setCreating(false); setKey((k) => k + 1); setFlash(m); }} />}
    </div>
  );
}

// ---- Adding a pool --------------------------------------------------------
function NewPool({ onClose, onSaved }: { onClose: () => void; onSaved: (m: string) => void }) {
  const [classes, setClasses] = useState<any[]>([]);
  const [f, setF] = useState<any>({ poolKind: 'in_ground' });
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  useEffect(() => { api.poolClasses().then(setClasses).catch((e: any) => setErr(e?.message || String(e))); }, []);
  const cls = classes.find((x) => x.id === f.poolClassId);

  async function save() {
    setErr(null);
    try {
      const r = await api.poolCreate(f);
      onSaved(`${r.poolNumber} added to the register.`
        + (r.registered ? '' : ' No state registration reference was recorded, so a certificate cannot be issued yet.'));
    } catch (e: any) { setErr(e?.message || String(e)); }
  }

  return (
    <Drawer title="Add a pool" subtitle="Where it is, who owns it, and how often the council sees it" width={660} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Add it</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}

      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label" htmlFor={form.id('addressText')}>Address<RequiredMark /></label>
      <input {...form.require('addressText', 'Address', f.addressText)} className="lg-input" value={f.addressText || ''}
        placeholder="Where the pool is"
        onChange={(e) => setF((s: any) => ({ ...s, addressText: e.target.value }))} />
      <div className="lg-fs-md lg-text-muted lg-mb-2 lg-pool-fire-workspace__new-pool-block">
        A pool on a caravan park site, or on land the council has not rated, is still a pool, which is why this can be
        typed rather than chosen from the property register. A pool nobody can find is a pool nobody inspects.
      </div>

      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-pool-fire-workspace__new-pool-col"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Kind of pool</label>
          <select className="lg-input" value={f.poolKind} onChange={(e) => setF((s: any) => ({ ...s, poolKind: e.target.value }))}>
            {POOL_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></div>
        <div className="lg-pool-fire-workspace__new-pool-col-2"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Owner</label>
          <input className="lg-input" value={f.ownerName || ''} placeholder="Who answers for the barrier"
            onChange={(e) => setF((s: any) => ({ ...s, ownerName: e.target.value }))} /></div>
      </div>
      <div className="lg-fs-md lg-text-muted lg-mt-1 lg-mb-2">
        Linking the owner to the customer register as well is what lets an inspection fee be charged and lets them see
        the pool in the resident app. The name is also <b>copied onto every inspection</b> as it stood on the day, so a
        certificate never carries a later owner’s name on an earlier officer’s visit.
      </div>

      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-pool-fire-workspace__new-pool-col-3"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">State register reference</label>
          <input className="lg-input" value={f.stateRegisterRef || ''} placeholder="the number the owner gave"
            onChange={(e) => setF((s: any) => ({ ...s, stateRegisterRef: e.target.value }))} /></div>
        <div className="lg-pool-fire-workspace__pool-register-select"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Registered on</label>
          <DateInput type="date" className="lg-input" value={f.registeredOn || ''}
            onChange={(e) => setF((s: any) => ({ ...s, registeredOn: e.target.value }))} /></div>
      </div>
      <div className="lg-fs-md lg-text-muted lg-mt-1 lg-mb-2">
        Registering a pool is the <b>owner’s</b> duty and not something this product does. A pool with no reference here
        may mean the owner has not registered, or may simply mean nobody has told the council the number, and the
        difference matters: <b>a certificate of compliance cannot be issued until the pool is registered</b>.
      </div>

      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-pool-fire-workspace__new-pool-col-4"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Class</label>
          <select className="lg-input" value={f.poolClassId || ''} onChange={(e) => setF((s: any) => ({ ...s, poolClassId: e.target.value }))}>
            <option value="">Not classified yet</option>
            {classes.map((x) => <option key={x.id} value={x.id}>{x.name}{x.inspectionMonths ? ` · every ${x.inspectionMonths} months` : ' · no cycle'}</option>)}
          </select></div>
        <div className="lg-pool-fire-workspace__new-pool-col-5"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Its own frequency (months)</label>
          <input type="number" min={1} className="lg-input" value={f.inspectionMonthsOverride || ''} placeholder="uses the class"
            onChange={(e) => setF((s: any) => ({ ...s, inspectionMonthsOverride: e.target.value }))} /></div>
      </div>
      {cls && !cls.inspectionMonths && !f.inspectionMonthsOverride && (
        <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card">
          <b>{cls.name} has no inspection cycle</b>, so this pool will never become due and will never show as overdue.
          That is right for a class the council inspects on complaint or on request. If it is not what you meant, give
          this pool a frequency of its own, or set the months on the class.
        </div>
      )}

      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">The barrier, as it is</label>
      <textarea className="lg-input lg-pool-fire-workspace__new-pool-textarea" value={f.barrierDetail || ''}
        placeholder="1.2m metal fence to the north and east, house wall forms the south boundary, self-closing gate to the lane"
        onChange={(e) => setF((s: any) => ({ ...s, barrierDetail: e.target.value }))} />
      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">File note</label>
      <textarea className="lg-input lg-pool-fire-workspace__new-pool-textarea" value={f.notes || ''}
        onChange={(e) => setF((s: any) => ({ ...s, notes: e.target.value }))} />
      <div className="lg-fs-md lg-text-muted lg-pool-fire-workspace__new-pool-block">
        Internal. Access notes belong here: "gate to the pool is through the garage", "dog on site".
      </div>
    </Drawer>
  );
}

// ===========================================================================
// ONE POOL
// ===========================================================================
function PoolDrawer({ id, canEdit, canExempt, onOpenInspection, onClose }: {
  id: string; canEdit: boolean; canExempt: boolean;
  onOpenInspection: (inspId: string) => void; onClose: () => void;
}) {
  const [p, setP] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [act, setAct] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-flash--mb10');
  const load = () => api.poolGet(id).then((r) => { setP(r); setErr(null); }).catch((e: any) => setErr(e?.message || String(e)));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [id]);
  const done = (m: string) => { setAct(null); setFlash(m); load(); };

  if (!p) {
    return <Drawer title="Pool" width={900} onClose={onClose}>
      {err ? <div className="lg-err" role="alert">That pool could not be loaded. {err}</div> : <div className="lg-text-muted">Loading…</div>}
    </Drawer>;
  }
  const gone = p.status !== 'active';
  const overdue = !gone && !p.exemptAt && overdueOn(p.nextDueOn);

  return (
    <Drawer title={`${p.poolNumber} · ${p.propertyAddress || p.addressText || 'pool'}`} width={900} onClose={onClose}
      subtitle={<span className="lg-ml-3 lg-fs-md">{poolKindLabel(p.poolKind)} · {poolStatusLabel(p.status)}</span>}
      headerActions={<>
        {canEdit && !gone && <button className="lg-text-white lg-fs-md lg-pointer lg-fw-600 lg-pool-fire-workspace__pool-drawer-btn" onClick={() => setAct('inspect')}>Record an inspection</button>}
        <button className="lg-text-white lg-fs-md lg-pointer lg-fw-600 lg-pool-fire-workspace__pool-drawer-btn" onClick={() => setAct('sale')}>Can it be sold or leased?</button>
        {canEdit && <button className="lg-text-white lg-fs-md lg-pointer lg-fw-600 lg-pool-fire-workspace__pool-drawer-btn" onClick={() => setAct('edit')}>Amend</button>}
        {canExempt && !gone && !p.exemptAt && <button className="lg-text-white lg-fs-md lg-pointer lg-fw-600 lg-pool-fire-workspace__pool-drawer-btn" onClick={() => setAct('exempt')}>Grant an exemption</button>}
        {canExempt && p.exemptAt && <button className="lg-text-white lg-fs-md lg-pointer lg-fw-600 lg-pool-fire-workspace__pool-drawer-btn" onClick={() => setAct('unexempt')}>Take the exemption away</button>}
      </>}>
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}

      {gone && (
        <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card-2">
          This pool is recorded as <b>{poolStatusLabel(p.status).toLowerCase()}</b>
          {p.ceasedOn ? <> on <b>{fmtDate(p.ceasedOn)}</b></> : null}. It is off the inspection programme and any
          certificate on it has been voided. The file is kept: the day a pool stops being a pool is the only date on
          this register that means finished.
        </div>
      )}
      {!gone && p.exemptAt && (
        <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card-2">
          <b>Exempt from the barrier requirements</b>, granted by {p.exemptBy || 'somebody not named'} on {fmtDate(p.exemptAt)}.
          Grounds: {p.exemptionGrounds}. To be reviewed {p.exemptionReviewOn ? <b>{fmtDate(p.exemptionReviewOn)}</b> : 'on a date nobody set'}.
          An exempt pool stays on the register with a review date rather than dropping off it, because the
          circumstances that made a barrier unreasonable change and the pool does not.
        </div>
      )}
      {!gone && !p.exemptAt && !p.nextDueOn && (
        <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card">
          Nothing says how often to inspect this pool, so it will <b>never become due</b>. Give it a class with a cycle,
          or a frequency of its own.
        </div>
      )}
      {overdue && <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card">This pool was due to be inspected by <b>{fmtDate(p.nextDueOn)}</b>.</div>}
      {!gone && !p.stateRegisterRef && (
        <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card">
          <b>No state registration reference is recorded.</b> Registration is the owner’s duty, and a certificate of
          compliance cannot be issued for an unregistered pool, so this is the first thing to chase.
        </div>
      )}

      <div className="lg-flex lg-gap-7 lg-wrap lg-mb-3 lg-mt-3">
        <Stat label="Next due" v={p.exemptAt ? 'under exemption' : p.nextDueOn ? fmtDate(p.nextDueOn) : 'not on a cycle'}
          color={overdue ? 'var(--lg-danger)' : undefined} />
        <Stat label="Frequency" v={p.inspectionMonthsOverride ? `every ${p.inspectionMonthsOverride} months`
          : p.classMonths ? `every ${p.classMonths} months` : 'none'} />
        <Stat label="Inspections" v={(p.inspections || []).length} />
        <Stat label="Certificate" v={p.certificate ? (p.certificate.current ? 'current' : 'expired') : 'none'}
          color={p.certificate ? (p.certificate.current ? 'var(--lg-success)' : 'var(--lg-danger)') : undefined} />
      </div>

      <Field label="Where">{p.propertyAddress || p.addressText || '—'}</Field>
      <Field label="Owner">{p.ownerName || <span className="lg-text-warning">nobody named</span>}</Field>
      <Field label="On the customer register">
        {p.customerName || <span className="lg-text-warning">
          not linked, so no fee can be charged and the owner cannot see this pool in the app
        </span>}
      </Field>
      <Field label="State register">
        {p.stateRegisterRef
          ? <>{p.stateRegisterRef}{p.registeredOn ? <span className="lg-text-muted"> · registered {fmtDate(p.registeredOn)}</span> : null}</>
          : <span className="lg-text-warning">no reference recorded</span>}
      </Field>
      <Field label="Class">
        {p.className || 'not classified'}
        {p.classMandatory ? <span className="lg-text-muted"> · the council has confirmed this class against its adopted programme</span> : null}
        {p.classBasis ? <span className="lg-text-muted"> · {p.classBasis}</span> : null}
      </Field>
      {p.barrierDetail && <Field label="The barrier">{p.barrierDetail}</Field>}
      {p.certificate && (
        <Field label="Current certificate">
          <b>{p.certificate.number}</b> · issued {fmtDate(p.certificate.issuedAt)} · {p.certificate.current ? 'current' : 'EXPIRED'} to {fmtDate(p.certificate.expiresOn)}
          <span className="lg-text-muted"> · {p.certificate.issuedBy === 'certifier' ? `issued by ${p.certificate.certifierName || 'a private certifier'}` : 'issued by the council'}</span>
        </Field>
      )}
      {(p.legacyCertificateExpiresOn || p.legacyLastInspectedOn) && (
        <div className="lg-mt-3 lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card-2">
          <b>What the previous system said.</b>
          {p.legacyCertificateExpiresOn ? <> It recorded a certificate expiring on <b>{fmtDate(p.legacyCertificateExpiresOn)}</b>.</> : null}
          {p.legacyLastInspectedOn ? <> It recorded a last inspection on <b>{fmtDate(p.legacyLastInspectedOn)}</b>.</> : null}
          {' '}These came across as dates and nothing else, and this council <b>does not hold the document</b> here.
          They are enough to keep the pool off the programme until then; they are not enough to answer a purchaser.
          Minting a certificate out of a spreadsheet cell would have this register asserting that an officer stood at
          that gate.
        </div>
      )}
      {p.notes && <Field label="File note">{p.notes}</Field>}

      <Block title="Inspections">
        {(p.inspections || []).length === 0 && (
          <div className="lg-text-muted lg-fs-md">
            Nothing recorded. An inspection says somebody stood at a barrier on a day and tried the gate, so the
            history before go-live is deliberately not loadable: what loads is the date, not the visit.
          </div>
        )}
        {(p.inspections || []).map((i: any) => (
          <div key={i.id} className="lg-mb-2 lg-pool-fire-workspace__pool-drawer-card">
            <div className="lg-flex lg-gap-3 lg-items-baseline lg-wrap">
              <button className="lg-pointer lg-fs-md lg-text-brand lg-p-0 lg-pool-fire-workspace__pool-drawer-btn-2" onClick={() => onOpenInspection(i.id)}><b>{i.inspectionNumber}</b></button>
              <span className="lg-fs-md">{reasonLabel(i.reason)}</span>
              <span className="lg-fs-md lg-text-muted">{fmtDate(i.inspectedOn)}</span>
              <StatusChip label={outcomeLabel(i.outcome)} tone={outcomeTone(i.outcome)} />
              {i.significantRisk && <StatusChip label="significant risk" tone="bad" />}
              {i.issuedBy === 'certifier' && <StatusChip label="private certifier" tone="neutral" />}
            </div>
            <div className="lg-fs-md lg-text-muted lg-mt-1">
              {i.issuedBy === 'certifier'
                ? <>Carried out by {i.certifierName}{i.certifierAccreditation ? ` (${i.certifierAccreditation})` : ''}. </>
                : <>Officer {i.officerName || 'not named'}. </>}
              {i.ownerName ? <>Owner on the day: {i.ownerName}. </> : null}
              {Number(i.defectCount) > 0 && <>{i.defectCount} matter{Number(i.defectCount) === 1 ? '' : 's'}{Number(i.openDefects) > 0 ? `, ${i.openDefects} still open` : ', all reported as fixed'}. </>}
              {i.rectifyBy && <>To be put right by {fmtDate(i.rectifyBy)}. </>}
            </div>
            {(i.certificateNumber || i.orderNumber || i.noticeNumber || i.chargeNumber) && (
              <div className="lg-fs-md lg-text-muted lg-mt-1">
                {i.certificateNumber && <>Certificate {i.certificateNumber} to {fmtDate(i.certificateExpiresOn)}
                  {i.certificateSupersededAt ? ` · ${i.certificateVoidReason ? 'voided' : 'superseded'} ${fmtDate(i.certificateSupersededAt)}` : ''}. </>}
                {i.orderNumber && <>Order {i.orderNumber} ({i.orderStage}). </>}
                {i.noticeNumber && <>Penalty notice {i.noticeNumber}. </>}
                {i.chargeNumber && <>Charge {i.chargeNumber}{Number(i.chargeBalance) > 0 ? ` · ${fmtMoney(i.chargeBalance)} outstanding` : ' · paid'}. </>}
              </div>
            )}
          </div>
        ))}
      </Block>

      <FileDocuments register="pool" recordId={p.id} title="Documents on this pool" />

      <Block title="History">
        {(p.events || []).length === 0 && <div className="lg-text-muted lg-fs-md">Nothing yet.</div>}
        {(p.events || []).map((e: any, n: number) => (
          <div key={n} className="lg-flex lg-gap-3 lg-fs-md lg-pool-fire-workspace__dashboard-box">
            <span className="lg-text-muted lg-shrink-0 lg-pool-fire-workspace__dashboard-text">{fmtDateTime(e.at)}</span>
            <span className="lg-flex-1">{e.detail || e.kind}{e.officerName ? <span className="lg-text-muted"> · {e.officerName}</span> : null}</span>
          </div>
        ))}
      </Block>

      {act === 'inspect' && <RecordPoolInspection p={p} onClose={() => setAct(null)} onSaved={done} />}
      {act === 'edit' && <AmendPool p={p} onClose={() => setAct(null)} onSaved={() => done('Saved.')} />}
      {act === 'exempt' && <GrantExemption p={p} onClose={() => setAct(null)} onSaved={done} />}
      {act === 'unexempt' && <RevokeExemption p={p} onClose={() => setAct(null)} onSaved={done} />}
      {act === 'sale' && <SaleCheck p={p} onClose={() => setAct(null)} />}
    </Drawer>
  );
}

// ---- Recording a pool inspection ------------------------------------------
function RecordPoolInspection({ p, onClose, onSaved }: {
  p: any; onClose: () => void; onSaved: (m: string) => void;
}) {
  const [f, setF] = useState<any>({ reason: 'program', issuedBy: 'council', inspectedOn: today() });
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  const byCertifier = f.issuedBy === 'certifier';

  async function save() {
    setErr(null);
    try {
      const r: any = await api.poolInspect(p.id, f);
      onSaved(`${r.inspectionNumber} recorded. ${r.note || ''}`.trim());
    } catch (e: any) { setErr(e?.message || String(e)); }
  }

  return (
    <Drawer title="Record an inspection" subtitle={p.poolNumber} width={660} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Record it</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}

      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-pool-fire-workspace__pool-register-input"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Why the visit happened</label>
          <select className="lg-input" value={f.reason} onChange={(e) => setF((s: any) => ({ ...s, reason: e.target.value }))}>
            {REASONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></div>
        <div className="lg-pool-fire-workspace__pool-register-select"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Inspected on</label>
          <DateInput type="date" className="lg-input" value={f.inspectedOn || ''}
            onChange={(e) => setF((s: any) => ({ ...s, inspectedOn: e.target.value }))} /></div>
      </div>

      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Who carried it out</label>
      <select className="lg-input lg-pool-fire-workspace__new-pool-col-4" value={f.issuedBy}
        onChange={(e) => setF((s: any) => ({ ...s, issuedBy: e.target.value }))}>
        <option value="council">The council</option>
        <option value="certifier">A private certifier</option>
      </select>
      <div className="lg-fs-md lg-text-muted lg-mb-2 lg-pool-fire-workspace__new-pool-block">
        A certificate of compliance can come from a certifier the council has never met, and the council records it
        because it is what keeps the pool off the programme. <b>Who said this pool was safe</b> is the first question
        asked after a drowning, so a certifier’s inspection names the certifier rather than an officer who was never
        there.
      </div>
      {byCertifier && (
        <div className="lg-flex lg-gap-3 lg-wrap">
          <div className="lg-pool-fire-workspace__pool-register-input"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label" htmlFor={form.id('certifierName')}>Certifier<RequiredMark /></label>
            <input {...form.require('certifierName', 'Certifier', f.certifierName)} className="lg-input" value={f.certifierName || ''}
              onChange={(e) => setF((s: any) => ({ ...s, certifierName: e.target.value }))} /></div>
          <div className="lg-pool-fire-workspace__pool-register-select-2"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Accreditation</label>
            <input className="lg-input" value={f.certifierAccreditation || ''} placeholder="as it appears on the certificate"
              onChange={(e) => setF((s: any) => ({ ...s, certifierAccreditation: e.target.value }))} /></div>
        </div>
      )}
      {!byCertifier && (
        <>
          <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Officer</label>
          <input className="lg-input lg-pool-fire-workspace__new-pool-col-4" value={f.officerName || ''} placeholder="your own name if left blank"
            onChange={(e) => setF((s: any) => ({ ...s, officerName: e.target.value }))} />
        </>
      )}

      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label" htmlFor={form.id('outcome')}>What was found<RequiredMark /></label>
      <select {...form.require('outcome', 'What was found', f.outcome)} className="lg-input" value={f.outcome || ''}
        onChange={(e) => setF((s: any) => ({ ...s, outcome: e.target.value, significantRisk: e.target.value === 'not_complied' ? f.significantRisk : false }))}>
        <option value="">Choose one</option>
        {OUTCOMES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </select>
      <div className="lg-fs-md lg-text-muted lg-mb-2 lg-pool-fire-workspace__new-pool-block">
        <b>Could not be carried out</b> is not a failure. An officer who could not get into the back yard found
        nothing, and recording that as non-compliance would put a finding on the file that nobody made.
      </div>

      {f.outcome === 'not_complied' && (
        <>
          <label className="lg-fs-md lg-flex lg-items-center lg-gap-2 lg-mt-2">
            <input type="checkbox" checked={!!f.significantRisk}
              onChange={(e) => setF((s: any) => ({ ...s, significantRisk: e.target.checked }))} />
            It identifies a significant risk
          </label>
          <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card">
            A significant risk is the heaviest finding in this register. It takes away a purchaser’s grace period
            altogether: the barrier has to be put right before the property changes hands, not afterwards. Tick it
            where a child could get into the pool now.
          </div>
        </>
      )}

      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-pool-fire-workspace__record-pool-inspection-col"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Who was there</label>
          <input className="lg-input" value={f.presentName || ''} placeholder="the owner, a tenant, the agent"
            onChange={(e) => setF((s: any) => ({ ...s, presentName: e.target.value }))} /></div>
        <div className="lg-pool-fire-workspace__new-pool-col"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Notice to the council on</label>
          <DateInput type="date" className="lg-input" value={f.noticeToCouncilAt || ''}
            onChange={(e) => setF((s: any) => ({ ...s, noticeToCouncilAt: e.target.value }))} /></div>
      </div>
      <div className="lg-fs-md lg-text-muted lg-mt-1 lg-mb-2">
        The second date is for a certifier’s inspection: it is the day the certifier’s paperwork reached the council,
        which is a different day from the inspection and is the one the council can account for.
      </div>

      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">What the officer wrote</label>
      <textarea className="lg-input lg-pool-fire-workspace__record-pool-inspection-textarea" value={f.detail || ''}
        onChange={(e) => setF((s: any) => ({ ...s, detail: e.target.value }))} />
      <div className="lg-fs-md lg-text-muted lg-pool-fire-workspace__new-pool-block">
        If the barrier did not comply, the individual matters are added afterwards, each with <b>what does not comply
        and what has to be done about it</b>. An owner given "the fence is non-compliant" and nothing else cannot act
        on it.
      </div>
    </Drawer>
  );
}

// ---- Amending a pool ------------------------------------------------------
function AmendPool({ p, onClose, onSaved }: { p: any; onClose: () => void; onSaved: () => void }) {
  const [classes, setClasses] = useState<any[]>([]);
  const [f, setF] = useState<any>({
    propertyId: p.propertyId || '', addressText: p.addressText || '', ownerName: p.ownerName || '',
    stateRegisterRef: p.stateRegisterRef || '', registeredOn: (p.registeredOn || '').slice(0, 10),
    poolKind: p.poolKind, barrierDetail: p.barrierDetail || '', poolClassId: p.poolClassId || '',
    inspectionMonthsOverride: p.inspectionMonthsOverride ?? '', status: p.status,
    ceasedOn: (p.ceasedOn || '').slice(0, 10), notes: p.notes || '',
    legacyCertificateExpiresOn: (p.legacyCertificateExpiresOn || '').slice(0, 10),
    legacyLastInspectedOn: (p.legacyLastInspectedOn || '').slice(0, 10),
  });
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  useEffect(() => { api.poolClasses().then(setClasses).catch(() => undefined); }, []);
  const ceasing = f.status !== 'active';

  async function save() {
    setErr(null);
    try { await api.poolUpdate(p.id, f); onSaved(); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }

  return (
    <Drawer title="Amend the pool" subtitle={p.poolNumber} width={660} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}

      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Address</label>
      <input className="lg-input" value={f.addressText}
        onChange={(e) => setF((s: any) => ({ ...s, addressText: e.target.value }))} />
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-pool-fire-workspace__new-pool-col-2"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Owner</label>
          <input className="lg-input" value={f.ownerName}
            onChange={(e) => setF((s: any) => ({ ...s, ownerName: e.target.value }))} /></div>
        <div className="lg-pool-fire-workspace__new-pool-col"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Kind of pool</label>
          <select className="lg-input" value={f.poolKind} onChange={(e) => setF((s: any) => ({ ...s, poolKind: e.target.value }))}>
            {POOL_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></div>
      </div>
      <div className="lg-fs-md lg-text-muted lg-mt-1 lg-mb-2">
        Changing the owner does not change the name on an inspection that has already happened. Each inspection keeps
        the owner as they stood on the day, which is what stops a certificate carrying the wrong person’s name.
      </div>

      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-pool-fire-workspace__new-pool-col-3"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">State register reference</label>
          <input className="lg-input" value={f.stateRegisterRef}
            onChange={(e) => setF((s: any) => ({ ...s, stateRegisterRef: e.target.value }))} /></div>
        <div className="lg-pool-fire-workspace__pool-register-select"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Registered on</label>
          <DateInput type="date" className="lg-input" value={f.registeredOn}
            onChange={(e) => setF((s: any) => ({ ...s, registeredOn: e.target.value }))} /></div>
      </div>

      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-pool-fire-workspace__new-pool-col-4"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Class</label>
          <select className="lg-input" value={f.poolClassId} onChange={(e) => setF((s: any) => ({ ...s, poolClassId: e.target.value }))}>
            <option value="">Not classified</option>
            {classes.map((x) => <option key={x.id} value={x.id}>{x.name}{x.inspectionMonths ? ` · every ${x.inspectionMonths} months` : ' · no cycle'}</option>)}
          </select></div>
        <div className="lg-pool-fire-workspace__new-pool-col-5"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Its own frequency (months)</label>
          <input type="number" min={1} className="lg-input" value={f.inspectionMonthsOverride}
            onChange={(e) => setF((s: any) => ({ ...s, inspectionMonthsOverride: e.target.value }))} /></div>
      </div>

      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">The barrier, as it is</label>
      <textarea className="lg-input lg-pool-fire-workspace__new-pool-textarea" value={f.barrierDetail}
        onChange={(e) => setF((s: any) => ({ ...s, barrierDetail: e.target.value }))} />

      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-pool-fire-workspace__amend-pool-col"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Status</label>
          <select className="lg-input" value={f.status} onChange={(e) => setF((s: any) => ({ ...s, status: e.target.value }))}>
            {POOL_STATUSES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></div>
        {ceasing && (
          <div className="lg-pool-fire-workspace__pool-register-select"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label" htmlFor={form.id('ceasedOn')}>On what date<RequiredMark /></label>
            <DateInput {...form.require('ceasedOn', 'On what date', f.ceasedOn)} type="date" className="lg-input" value={f.ceasedOn}
              onChange={(e) => setF((s: any) => ({ ...s, ceasedOn: e.target.value }))} /></div>
        )}
      </div>
      {ceasing && (
        <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card">
          Taking a pool off the register <b>voids any current certificate</b> on it, because a certificate about a pool
          that is no longer there is a document somebody could still be shown. The file is kept and disposed of from
          this date, which is the day the pool stopped being a pool.
        </div>
      )}

      <div className="lg-mt-4 lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card-2">
        <b>These two dates are what the previous system said</b>, and they are kept apart from everything else on
        purpose. They are hearsay the council carried across at go-live. They keep a pool off the programme until the
        certificate would have run out; they are not a certificate, they cannot answer a purchaser, and nothing in
        this product treats them as one.
      </div>
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-pool-fire-workspace__record-pool-inspection-col"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Certificate the old system recorded expires</label>
          <DateInput type="date" className="lg-input" value={f.legacyCertificateExpiresOn}
            onChange={(e) => setF((s: any) => ({ ...s, legacyCertificateExpiresOn: e.target.value }))} /></div>
        <div className="lg-pool-fire-workspace__record-pool-inspection-col"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Last inspected, as the old system had it</label>
          <DateInput type="date" className="lg-input" value={f.legacyLastInspectedOn}
            onChange={(e) => setF((s: any) => ({ ...s, legacyLastInspectedOn: e.target.value }))} /></div>
      </div>

      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">File note</label>
      <textarea className="lg-input lg-pool-fire-workspace__new-pool-textarea" value={f.notes}
        onChange={(e) => setF((s: any) => ({ ...s, notes: e.target.value }))} />
    </Drawer>
  );
}

// ---- The exemption --------------------------------------------------------
function GrantExemption({ p, onClose, onSaved }: { p: any; onClose: () => void; onSaved: (m: string) => void }) {
  const [f, setF] = useState<any>({});
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  async function save() {
    setErr(null);
    try { const r: any = await api.poolGrantExemption(p.id, f); onSaved(r.note || 'Exemption recorded.'); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }
  return (
    <Drawer title="Grant an exemption" subtitle={p.poolNumber} width={600} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Record the exemption</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card">
        An exemption says a pool <b>may lawfully stay as it is</b>. It is the decision a coroner reads, which is why it
        is a permission of its own rather than part of a day’s inspecting, and why the grounds and the person granting
        it are both required. Nothing in this product decides whether an exemption is available: that is the council’s
        decision on its own reading, taken however the council takes it.
      </div>
      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label" htmlFor={form.id('grounds')}>The grounds<RequiredMark /></label>
      <textarea {...form.require('grounds', 'The grounds', f.grounds)} className="lg-input lg-pool-fire-workspace__grant-exemption-textarea" value={f.grounds || ''}
        placeholder="In the council’s own words, why a complying barrier is not reasonably practicable here, and what the council took into account"
        onChange={(e) => setF((s: any) => ({ ...s, grounds: e.target.value }))} />
      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label" htmlFor={form.id('reviewOn')}>To be reviewed on<RequiredMark /></label>
      <DateInput {...form.require('reviewOn', 'To be reviewed on', f.reviewOn)} type="date" className="lg-input" wrapClassName="lg-date-input--fill lg-pool-fire-workspace__dateinput-wrap-i3" value={f.reviewOn || ''}
        onChange={(e) => setF((s: any) => ({ ...s, reviewOn: e.target.value }))} />
      <div className="lg-fs-md lg-text-muted lg-pool-fire-workspace__new-pool-block">
        An exempt pool stays on the register with a review date rather than dropping off it. The circumstances that
        made a barrier unreasonable change and the pool does not, so the worklist brings it back.
      </div>
    </Drawer>
  );
}

function RevokeExemption({ p, onClose, onSaved }: { p: any; onClose: () => void; onSaved: (m: string) => void }) {
  const [f, setF] = useState<any>({});
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  async function save() {
    setErr(null);
    try { const r: any = await api.poolRevokeExemption(p.id, f); onSaved(r.note || 'Exemption removed.'); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }
  return (
    <Drawer title="Take the exemption away" subtitle={p.poolNumber} width={560} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Remove it</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card-2">
        The pool goes back on the inspection programme from today. The exemption that was granted stays in the
        history, with the grounds and the name of whoever granted it: it is the other half of the record somebody
        reads after an incident.
      </div>
      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label" htmlFor={form.id('reason')}>Why it no longer applies<RequiredMark /></label>
      <textarea {...form.require('reason', 'Why it no longer applies', f.reason)} className="lg-input lg-pool-fire-workspace__revoke-exemption-textarea" value={f.reason || ''}
        onChange={(e) => setF((s: any) => ({ ...s, reason: e.target.value }))} />
    </Drawer>
  );
}

// ---- Can it be sold or leased? -------------------------------------------
function SaleCheck({ p, onClose }: { p: any; onClose: () => void }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.poolSaleCheck(p.id).then((r) => { setD(r); setErr(null); }).catch((e: any) => setErr(e?.message || String(e))); }, [p.id]);
  return (
    <Drawer title="Can the property be sold or leased?" subtitle={p.poolNumber} width={720} onClose={onClose}
      footer={<button className="lg-btn" onClick={onClose}>Close</button>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {!d && !err && <div className="lg-text-muted">Loading…</div>}
      {d && (
        <>
          <div className="lg-mb-3 lg-pool-fire-workspace__sale-check-card">
            <div className="lg-fs-md">
              On what this register holds: <b>{d.canSellOnThisRegister ? 'yes, there is a current certificate' : 'this register alone does not show a basis'}</b>.
            </div>
          </div>
          <Lead>
            This is not the question "is there a certificate". There is more than one basis on which a property with a
            pool may lawfully change hands, and <b>one of them is not held in this register at all</b>. Each is
            answered separately below, and where the answer is unknown it says unknown rather than no.
          </Lead>
          {(d.bases || []).map((b: any, n: number) => (
            <div key={n} className="lg-mb-2 lg-pool-fire-workspace__sale-check-panel lg-pool-fire-workspace__div-i6" style={cssVars({ '--lg-pool-fire-workspace-i6-border-left': cssPx(`3px solid ${b.held === true ? 'var(--lg-success)' : b.held === false ? 'var(--lg-danger)' : 'var(--lg-warning)'}`) })}>
              <div className="lg-flex lg-gap-2 lg-items-baseline lg-wrap">
                <b className="lg-fs-md">{b.basis}</b>
                <StatusChip label={b.held === true ? 'held' : b.held === false ? 'not held' : 'this register cannot say'}
                  tone={b.held === true ? 'good' : b.held === false ? 'bad' : 'warning'} />
              </div>
              <div className="lg-fs-md lg-mt-1">{b.detail}</div>
            </div>
          ))}
          <div className="lg-mt-3 lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card">{d.note}</div>
          {d.exempt && (
            <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card-2">
              This pool is <b>exempt</b> from the barrier requirements. An exemption is about the barrier; it is not a
              certificate and is not one of the bases above.
            </div>
          )}
        </>
      )}
    </Drawer>
  );
}

// ===========================================================================
// ONE POOL INSPECTION
// ===========================================================================
function InspectionDrawer({ id, canEdit, canCertify, onClose }: {
  id: string; canEdit: boolean; canCertify: boolean; onClose: () => void;
}) {
  const [i, setI] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [act, setAct] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-flash--mb10');
  const load = () => api.poolInspection(id).then((r) => { setI(r); setErr(null); }).catch((e: any) => setErr(e?.message || String(e)));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [id]);
  const done = (m: string) => { setAct(null); setFlash(m); load(); };

  if (!i) {
    return <Drawer title="Inspection" width={820} onClose={onClose}>
      {err ? <div className="lg-err" role="alert">That inspection could not be loaded. {err}</div> : <div className="lg-text-muted">Loading…</div>}
    </Drawer>;
  }
  const live = i.certificateIssuedAt && !i.certificateSupersededAt;
  const canIssue = canCertify && !i.certificateIssuedAt && i.outcome === 'complied';

  return (
    <Drawer title={`${i.inspectionNumber} · ${i.poolNumber}`} width={820} onClose={onClose}
      subtitle={<span className="lg-ml-3 lg-fs-md">{reasonLabel(i.reason)} · {fmtDate(i.inspectedOn)}</span>}
      headerActions={<>
        {canEdit && i.outcome === 'not_complied' && !i.certificateIssuedAt && <button className="lg-text-white lg-fs-md lg-pointer lg-fw-600 lg-pool-fire-workspace__pool-drawer-btn" onClick={() => setAct('defect')}>Add a matter</button>}
        {canIssue && <button className="lg-text-white lg-fs-md lg-pointer lg-fw-600 lg-pool-fire-workspace__pool-drawer-btn" onClick={() => setAct('certify')}>Issue a certificate</button>}
        {canCertify && live && <button className="lg-text-white lg-fs-md lg-pointer lg-fw-600 lg-pool-fire-workspace__pool-drawer-btn" onClick={() => setAct('void')}>Void the certificate</button>}
        {canEdit && !i.orderId && <button className="lg-text-white lg-fs-md lg-pointer lg-fw-600 lg-pool-fire-workspace__pool-drawer-btn" onClick={() => setAct('order')}>Link an order</button>}
        {canEdit && !i.infringementId && <button className="lg-text-white lg-fs-md lg-pointer lg-fw-600 lg-pool-fire-workspace__pool-drawer-btn" onClick={() => setAct('notice')}>Link a penalty notice</button>}
        {canEdit && !i.feeChargeId && <button className="lg-text-white lg-fs-md lg-pointer lg-fw-600 lg-pool-fire-workspace__pool-drawer-btn" onClick={() => setAct('charge')}>Charge the inspection</button>}
      </>}>
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}

      <div className="lg-flex lg-gap-7 lg-wrap lg-mb-3">
        <Stat label="Outcome" v={outcomeLabel(i.outcome)}
          color={i.outcome === 'complied' ? 'var(--lg-success)' : i.outcome === 'not_complied' ? 'var(--lg-danger)' : 'var(--lg-warning)'} />
        <Stat label="Matters found" v={(i.defects || []).length} />
        <Stat label="Still open" v={(i.defects || []).filter((d: any) => !d.rectifiedOn).length}
          color={(i.defects || []).some((d: any) => !d.rectifiedOn) ? 'var(--lg-danger)' : undefined} />
        {i.rectifyBy && <Stat label="To be put right by" v={fmtDate(i.rectifyBy)} color={overdueOn(i.rectifyBy) ? 'var(--lg-danger)' : undefined} />}
      </div>

      {i.significantRisk && (
        <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card">
          This inspection identifies a <b>significant risk</b>. A purchaser gets no grace period at all: the barrier
          has to be put right before the property changes hands.
        </div>
      )}
      {i.ownerChanged && (
        <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card-2">
          The pool has changed hands since this inspection. It was inspected while <b>{i.ownerName}</b> owned it and
          the register now shows <b>{i.currentOwnerName}</b>. The inspection keeps the owner as they stood on the day,
          which is why a certificate from it never carries the later owner’s name.
        </div>
      )}

      <Field label="Carried out by">
        {i.issuedBy === 'certifier'
          ? <>{i.certifierName}{i.certifierAccreditation ? <span className="lg-text-muted"> · {i.certifierAccreditation}</span> : null}
            <span className="lg-text-muted"> · a private certifier, not the council</span></>
          : <>{i.officerName || 'not named'}<span className="lg-text-muted"> · the council</span></>}
      </Field>
      <Field label="Where">{i.address || '—'}</Field>
      <Field label="Owner on the day">{i.ownerName || '—'}</Field>
      {i.presentName && <Field label="Who was there">{i.presentName}</Field>}
      {i.noticeGivenAt && <Field label="Notice given to the owner">{fmtDateTime(i.noticeGivenAt)}</Field>}
      {i.noticeToCouncilAt && <Field label="Reached the council">{fmtDate(i.noticeToCouncilAt)}</Field>}
      {i.detail && <Field label="What the officer wrote">{i.detail}</Field>}
      {i.certificateNumber && (
        <Field label="Certificate">
          <b>{i.certificateNumber}</b> · issued {fmtDate(i.certificateIssuedAt)} · runs to {fmtDate(i.certificateExpiresOn)}
          {i.certificateSupersededAt
            ? <span className="lg-text-danger"> · {i.certificateVoidReason ? 'VOIDED' : 'superseded'} {fmtDate(i.certificateSupersededAt)}
              {i.certificateVoidReason ? `: ${i.certificateVoidReason}` : ''}</span>
            : null}
        </Field>
      )}
      {i.orderNumber && <Field label="Order">{i.orderNumber} · {i.orderStage}</Field>}
      {i.noticeNumber && <Field label="Penalty notice">{i.noticeNumber}</Field>}
      {i.chargeNumber && <Field label="Charge">{i.chargeNumber} · {Number(i.chargeBalance) > 0 ? `${fmtMoney(i.chargeBalance)} outstanding` : 'paid'}</Field>}

      {!i.certificateIssuedAt && i.outcome === 'complied' && !canCertify && (
        <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card-2">
          The barrier complied. <b>Issuing the certificate is a separate permission</b> from inspecting, because a
          certificate saying a child cannot get into a pool is the most consequential record in this module. Somebody
          who holds it has to issue this one.
        </div>
      )}
      {i.poolExempt && !i.certificateIssuedAt && (
        <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card">
          This pool is recorded as <b>exempt</b> from the barrier requirements, so no certificate of compliance can be
          issued from this inspection. An exemption and a certificate are different instruments and a pool cannot hold
          both.
        </div>
      )}

      <Block title="What does not comply">
        {(i.defects || []).length === 0 && (
          <div className="lg-text-muted lg-fs-md">
            {i.outcome === 'not_complied'
              ? 'The barrier is recorded as not complying but nothing has been written up yet. A notice has to state the faults and the steps required.'
              : 'Nothing, which is what a compliant inspection means.'}
          </div>
        )}
        {(i.defects || []).map((d: any) => (
          <div key={d.id} className={`lg-mb-2 lg-pool-fire-workspace__sale-check-panel lg-pool-fire-workspace__div-i7 ${(d.isSignificant) ? 'lg-pool-fire-workspace__div-i7--v1a' : ''}`}>
            <div className="lg-flex lg-gap-2 lg-items-baseline lg-wrap">
              <b className="lg-fs-md">{d.area}</b>
              {d.isSignificant && <StatusChip label="significant" tone="bad" />}
              {d.rectifiedOn
                ? <StatusChip label={`reported fixed ${fmtDate(d.rectifiedOn)}`} tone="progress" />
                : <StatusChip label="open" tone="waiting" />}
              {d.rectifyBy && !d.rectifiedOn && <span className={`lg-fs-sm ${(overdueOn(d.rectifyBy)) ? 'lg-pool-fire-workspace__span-i8--v1a' : 'lg-pool-fire-workspace__span-i8--v1b'}`}>by {fmtDate(d.rectifyBy)}</span>}
            </div>
            <div className="lg-fs-md lg-mt-1"><b>Does not comply:</b> {d.whatDoesNotComply}</div>
            <div className="lg-fs-md lg-mt-1"><b>What has to be done:</b> {d.stepsRequired}</div>
            {canEdit && !d.rectifiedOn && !i.certificateIssuedAt && (
              <div className="lg-mt-2 lg-flex lg-gap-2">
                <button className="lg-pointer lg-fs-md lg-text-brand lg-p-0 lg-pool-fire-workspace__pool-drawer-btn-2" onClick={async () => {
                  try { const r: any = await api.poolRectifyDefect(d.id, {}); done(r.note || 'Recorded as fixed.'); }
                  catch (e: any) { setErr(e?.message || String(e)); }
                }}>The owner says it is fixed</button>
                <button className="lg-pointer lg-fs-md lg-text-brand lg-p-0 lg-pool-fire-workspace__pool-drawer-btn-2" onClick={async () => {
                  try { await api.poolRemoveDefect(d.id); done('Removed.'); }
                  catch (e: any) { setErr(e?.message || String(e)); }
                }}>Remove</button>
              </div>
            )}
          </div>
        ))}
        {(i.defects || []).some((d: any) => d.rectifiedOn) && (
          <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card-2">
            <b>The owner saying a matter is fixed does not make the pool compliant.</b> Only an inspection does that,
            because the point of a barrier is that somebody stood at it and tried the gate. The pool stays on the
            programme and the certificate cannot be issued from this visit.
          </div>
        )}
      </Block>

      {act === 'defect' && <AddDefect i={i} onClose={() => setAct(null)} onSaved={done} />}
      {act === 'certify' && <IssueCertificate i={i} onClose={() => setAct(null)} onSaved={done} />}
      {act === 'void' && <VoidCertificate i={i} onClose={() => setAct(null)} onSaved={done} />}
      {act === 'order' && <LinkRef i={i} what="order" onClose={() => setAct(null)} onSaved={done} />}
      {act === 'notice' && <LinkRef i={i} what="notice" onClose={() => setAct(null)} onSaved={done} />}
      {act === 'charge' && <ChargeVisit i={i} onClose={() => setAct(null)} onSaved={done} />}
    </Drawer>
  );
}

function AddDefect({ i, onClose, onSaved }: { i: any; onClose: () => void; onSaved: (m: string) => void }) {
  const [f, setF] = useState<any>({});
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  async function save() {
    setErr(null);
    try { const r: any = await api.poolAddDefect(i.id, f); onSaved(r.note || 'Added.'); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }
  return (
    <Drawer title="Add a matter that does not comply" subtitle={i.inspectionNumber} width={620} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Add it</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card-2">
        Both halves are required. A notice has to state <b>what does not comply</b> and <b>what has to be done about
        it</b>: an owner handed "the fence is non-compliant" cannot act on it, and a council that wrote only the fault
        has given a direction nobody can comply with.
      </div>
      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label" htmlFor={form.id('area')}>Which part of the barrier<RequiredMark /></label>
      <input {...form.require('area', 'Which part of the barrier', f.area)} className="lg-input" value={f.area || ''}
        placeholder="The gate, the latch, the fence, something climbable beside it"
        onChange={(e) => setF((s: any) => ({ ...s, area: e.target.value }))} />
      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label" htmlFor={form.id('whatDoesNotComply')}>What does not comply<RequiredMark /></label>
      <textarea {...form.require('whatDoesNotComply', 'What does not comply', f.whatDoesNotComply)} className="lg-input lg-pool-fire-workspace__record-pool-inspection-textarea" value={f.whatDoesNotComply || ''}
        placeholder="Specifically enough that somebody else could go and check it"
        onChange={(e) => setF((s: any) => ({ ...s, whatDoesNotComply: e.target.value }))} />
      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label" htmlFor={form.id('stepsRequired')}>What has to be done<RequiredMark /></label>
      <textarea {...form.require('stepsRequired', 'What has to be done', f.stepsRequired)} className="lg-input lg-pool-fire-workspace__record-pool-inspection-textarea" value={f.stepsRequired || ''}
        onChange={(e) => setF((s: any) => ({ ...s, stepsRequired: e.target.value }))} />
      <label className="lg-fs-md lg-flex lg-items-center lg-gap-2 lg-mt-2">
        <input type="checkbox" checked={!!f.isSignificant}
          onChange={(e) => setF((s: any) => ({ ...s, isSignificant: e.target.checked }))} />
        This one is a significant matter
      </label>
      <div className="lg-fs-md lg-text-muted lg-mt-1">
        A significant matter marks the whole inspection as identifying a significant risk, which is what takes a
        purchaser’s grace period away.
      </div>
      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">To be put right by</label>
      <DateInput type="date" className="lg-input" wrapClassName="lg-date-input--fill lg-pool-fire-workspace__dateinput-wrap-i11" value={f.rectifyBy || ''}
        onChange={(e) => setF((s: any) => ({ ...s, rectifyBy: e.target.value }))} />
      <div className="lg-fs-md lg-text-muted lg-pool-fire-workspace__new-pool-block">
        The inspection’s own date is used if this is left blank. That date is the council’s period from the day of the
        visit, set in Pool &amp; Fire Settings: no source read while this was built states a statutory one.
      </div>
    </Drawer>
  );
}

function IssueCertificate({ i, onClose, onSaved }: { i: any; onClose: () => void; onSaved: (m: string) => void }) {
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  const s = i.settings || {};
  async function save() {
    setErr(null);
    try { const r: any = await api.poolIssueCertificate(i.id); onSaved(`${r.certificateNumber} issued. ${r.note || ''}`.trim()); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }
  return (
    <Drawer title="Issue a certificate of compliance" subtitle={i.inspectionNumber} width={620} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Issue it</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      <div className="lg-fs-md">
        The certificate runs from the date of the <b>inspection</b> ({fmtDate(i.inspectedOn)}) and not from today, for
        {' '}<b>{s.certificateMonths ?? 36} months</b>, which is this council’s setting. The pool comes back onto the
        programme the day it expires, and that is how this register finds a pool nobody has looked at for three years.
      </div>
      <div className="lg-mt-3 lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card-2">
        A pool holds <b>one</b> live certificate. If there is an earlier one it is superseded as this is issued, so
        there is never a moment when two certificates about one pool are both current.
      </div>
      {!i.stateRegisterRef && (
        <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card">
          <b>This pool has no state registration reference</b>, and a certificate of compliance cannot be issued for
          an unregistered pool. Record the owner’s registration number on the pool first. The save will refuse until
          you do.
        </div>
      )}
      {!s.certificateWording && (
        <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card">
          Your council has not entered the <b>wording it puts on a certificate</b> in Pool &amp; Fire Settings. It
          ships blank on purpose: the words a council puts on a certificate are the council’s statement, and wording
          this product invented would be worse than none because it would be printed and relied on.
        </div>
      )}
    </Drawer>
  );
}

function VoidCertificate({ i, onClose, onSaved }: { i: any; onClose: () => void; onSaved: (m: string) => void }) {
  const [f, setF] = useState<any>({});
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  async function save() {
    setErr(null);
    try { const r: any = await api.poolVoidCertificate(i.id, f); onSaved(r.note || 'Voided.'); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }
  return (
    <Drawer title="Void the certificate" subtitle={i.certificateNumber} width={580} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Void it</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card">
        Voiding is not an expiry. A certificate that stopped being current for no recorded reason is one a purchaser
        was shown and the council cannot explain, so the reason is required and is kept in the council’s own words.
        The pool goes straight back onto the programme.
      </div>
      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label" htmlFor={form.id('reason')}>Why it is no longer current<RequiredMark /></label>
      <textarea {...form.require('reason', 'Why it is no longer current', f.reason)} className="lg-input lg-pool-fire-workspace__grant-exemption-textarea" value={f.reason || ''}
        placeholder="A direction was given under the Act; the barrier was altered; it was issued on a mistaken inspection"
        onChange={(e) => setF((s: any) => ({ ...s, reason: e.target.value }))} />
    </Drawer>
  );
}

function LinkRef({ i, what, onClose, onSaved }: {
  i: any; what: 'order' | 'notice'; onClose: () => void; onSaved: (m: string) => void;
}) {
  const [f, setF] = useState<any>({});
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  const isOrder = what === 'order';
  async function save() {
    setErr(null);
    try {
      const r: any = isOrder ? await api.poolLinkOrder(i.id, f) : await api.poolLinkNotice(i.id, f);
      onSaved(r.note || 'Linked.');
    } catch (e: any) { setErr(e?.message || String(e)); }
  }
  return (
    <Drawer title={isOrder ? 'Link the order' : 'Link the penalty notice'} subtitle={i.inspectionNumber} width={560} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Link it</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card-2">
        {isOrder
          ? 'A direction to the owner of a swimming pool is a regulatory order, and it is given in Orders & Notices, where the provision is a catalogue row the council has confirmed against the Act and the notice of intention and the period for compliance are part of the process. It is not written from here: this records which order came out of this inspection.'
          : 'A penalty notice is issued in Infringements & Penalty Notices, where the offence code, the amount and the time to pay or elect to go to court all live. This records which notice came out of this inspection.'}
      </div>
      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label" htmlFor={form.id('ref')}>{isOrder ? 'Order number' : 'Penalty notice number'}<RequiredMark /></label>
      <input {...form.require('ref', isOrder ? 'Order number' : 'Penalty notice number', isOrder ? f.orderNumber : f.noticeNumber)}
        className="lg-input lg-pool-fire-workspace__new-pool-col-2" value={(isOrder ? f.orderNumber : f.noticeNumber) || ''}
        onChange={(e) => setF((s: any) => (isOrder ? { ...s, orderNumber: e.target.value } : { ...s, noticeNumber: e.target.value }))} />
    </Drawer>
  );
}

function ChargeVisit({ i, onClose, onSaved }: { i: any; onClose: () => void; onSaved: (m: string) => void }) {
  const [f, setF] = useState<any>({ feeCode: i.reason === 're_inspection' ? 'POOL_REINSPECTION' : 'POOL_INSPECTION' });
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  async function save() {
    setErr(null);
    try { const r: any = await api.poolChargeInspection(i.id, f); onSaved(r.note || `Charged as ${r.chargeNumber}.`); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }
  return (
    <Drawer title="Charge the inspection" subtitle={i.inspectionNumber} width={560} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Raise the charge</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Which fee</label>
      <select className="lg-input lg-pool-fire-workspace__new-pool-col-4" value={f.feeCode}
        onChange={(e) => setF((s: any) => ({ ...s, feeCode: e.target.value }))}>
        <option value="POOL_INSPECTION">Pool barrier inspection</option>
        <option value="POOL_REINSPECTION">Pool barrier re-inspection</option>
      </select>
      <div className="lg-mt-3 lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card-2">
        Both fees ship with <b>no amount</b>. The inspection fee is capped by the Regulation and the cap is not a
        figure this product knows: not one of the published council programmes read while this was built states it,
        and a wrong cap is a council overcharging by statute. Set both in Fees and Charges for the current year before
        charging anything.
      </div>
      <div className="lg-fs-md lg-text-muted">
        The charge goes to the customer record linked to the pool, so a pool with no customer behind it cannot be
        charged. The save says so rather than failing quietly.
      </div>
    </Drawer>
  );
}

// ===========================================================================
// THE FIRE SAFETY REGISTER
// ===========================================================================
function FireRegister({ canEdit, initial, onOpen }: {
  canEdit: boolean; initial: { overdue?: boolean; noSchedule?: boolean }; onOpen: (id: string) => void;
}) {
  const [rows, setRows] = useState<any[]>([]);
  const [source, setSource] = useState('');
  const [status, setStatus] = useState('');
  const [overdue, setOverdue] = useState(!!initial.overdue);
  const [noSchedule, setNoSchedule] = useState(!!initial.noSchedule);
  const [search, setSearch] = useState('');
  const [key, setKey] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  useEffect(() => {
    const h = setTimeout(() => api.fireList({
      source: source || undefined, status: status || undefined,
      overdue: overdue ? 'true' : undefined, noSchedule: noSchedule ? 'true' : undefined,
      search: search.trim() || undefined,
    }).then((r) => { setRows(r); setErr(null); })
      .catch((e: any) => { setRows([]); setErr(e?.message || String(e)); }), 180);
    return () => clearTimeout(h);
  }, [source, status, overdue, noSchedule, search, key]);

  const cols: GridCol[] = [
    { key: 'buildingNumber', label: 'Reference', width: 105, render: (r) => <b className="lg-text-brand">{r.buildingNumber}</b> },
    { key: 'name', label: 'Building' },
    { key: 'address', label: 'Where', render: (r) => r.propertyAddress || r.addressText || '—', value: (r) => r.propertyAddress || r.addressText || '' },
    { key: 'ownerName', label: 'Owner or agent', width: 180, render: (r) => r.ownerName || r.managingAgent || <span className="lg-text-warning">nobody named</span>, value: (r) => r.ownerName || r.managingAgent || '' },
    {
      key: 'measures', label: 'Measures', align: 'right', width: 110,
      render: (r) => (Number(r.measures) > 0
        ? <span>{r.measures}{Number(r.supplementaryMeasures) > 0 ? <span className="lg-text-muted"> · {r.supplementaryMeasures} short</span> : null}</span>
        : <StatusChip label="no schedule keyed" tone="warning" />),
      value: (r) => Number(r.measures || 0),
    },
    { key: 'lastAcceptedOn', label: 'Last accepted', width: 125, render: (r) => (r.lastAcceptedOn ? fmtDate(r.lastAcceptedOn) : <span className="lg-text-danger">never</span>), value: (r) => r.lastAcceptedOn || '' },
    {
      key: 'statementDueOn', label: 'Next due', width: 120,
      render: (r) => (r.statementDueOn
        ? <span className={`lg-fw-600 ${(overdueOn(r.statementDueOn)) ? 'lg-pool-fire-workspace__span-i9--v1a' : ''}`}>{fmtDate(r.statementDueOn)}</span>
        : <span className="lg-text-muted">not on the register</span>),
      value: (r) => r.statementDueOn || '',
    },
    {
      key: 'awaitingCheck', label: 'Waiting', align: 'right', width: 90,
      render: (r) => (Number(r.awaitingCheck) > 0 ? <StatusChip label={String(r.awaitingCheck)} tone="waiting" /> : <span className="lg-text-muted">—</span>),
      value: (r) => Number(r.awaitingCheck || 0),
    },
  ];
  const actions: GridAction[] = [{ label: 'Open', onClick: (r) => onOpen(r.id) }];

  return (
    <div>
      {flashRegion}
      <Lead>
        Every building the council holds a <b>fire safety schedule</b> for, and when its next statement is owed. The
        schedule lists each measure and the standard it has to perform to, and the statement is the owner’s yearly
        certification, on an accredited practitioner’s assessment, that each one still can. A building with
        <b> no schedule keyed</b> has nothing for a statement to be assessed against, which is why that is the first
        figure on the screen.
      </Lead>
      <div className="lg-flex lg-gap-2 lg-mb-3 lg-items-center lg-wrap">
        <select aria-label="Filter by where the schedule came from" className="lg-input lg-mb-0 lg-pool-fire-workspace__record-pool-inspection-col" value={source} onChange={(e) => setSource(e.target.value)}>
          <option value="">From anywhere</option>
          {SOURCES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <select aria-label="Filter by status" className="lg-input lg-mb-0 lg-pool-fire-workspace__new-pool-col" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">On the register</option>
          {BUILDING_STATUSES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <input aria-label="Find a building by its reference, name, address, owner, agent or schedule reference"
          placeholder="Reference, name, address, owner or agent"
          className="lg-input lg-mb-0 lg-pool-fire-workspace__pool-register-input" value={search} onChange={(e) => setSearch(e.target.value)} />
        <label className="lg-fs-md lg-flex lg-items-center lg-gap-2">
          <input type="checkbox" checked={overdue} onChange={(e) => setOverdue(e.target.checked)} />
          Statement overdue
        </label>
        <label className="lg-fs-md lg-flex lg-items-center lg-gap-2">
          <input type="checkbox" checked={noSchedule} onChange={(e) => setNoSchedule(e.target.checked)} />
          No schedule keyed
        </label>
      </div>
      <DataGrid gridId="poolfire:firesafety" columns={cols} rows={rows} error={err} actions={actions}
        createLabel={canEdit ? 'Add a building' : undefined} onCreate={canEdit ? () => setCreating(true) : undefined}
        onRowClick={(r) => onOpen(r.id)}
        empty={emptyState('No buildings on the fire safety register yet.',
          'Load the buildings and their schedules in Set Up Your Council. The date of each schedule comes with it, because that is what decides whether a building is already overdue: a schedule issued in 2021 and never followed by a statement is three years overdue, not newly due, and a register loaded without those dates would show every building as compliant on day one.')} />
      {creating && <NewBuilding onClose={() => setCreating(false)}
        onSaved={(m) => { setCreating(false); setKey((k) => k + 1); setFlash(m); }} />}
    </div>
  );
}

function NewBuilding({ onClose, onSaved }: { onClose: () => void; onSaved: (m: string) => void }) {
  const [f, setF] = useState<any>({ scheduleSource: 'development_consent' });
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  async function save() {
    setErr(null);
    try {
      const r: any = await api.fireCreate(f);
      onSaved(`${r.buildingNumber} added. Its first statement is due ${r.statementDueOn ? fmtDate(r.statementDueOn) : 'on a date the schedule decides'}. Key the measures next.`);
    } catch (e: any) { setErr(e?.message || String(e)); }
  }
  return (
    <Drawer title="Add a building" subtitle="The schedule, where it came from, and the date it carries" width={660} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Add it</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}

      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label" htmlFor={form.id('name')}>Name of the building<RequiredMark /></label>
      <input {...form.require('name', 'Name of the building', f.name)} className="lg-input" value={f.name || ''}
        placeholder="The Beardy Street Arcade, Block C, the old fire station"
        onChange={(e) => setF((s: any) => ({ ...s, name: e.target.value }))} />
      <div className="lg-fs-md lg-text-muted lg-mb-2 lg-pool-fire-workspace__new-pool-block">
        An officer, a strata manager and a practitioner all find a building by its name, and an address alone does not
        tell three buildings on one site apart.
      </div>

      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label" htmlFor={form.id('addressText')}>Address<RequiredMark /></label>
      <input {...form.require('addressText', 'Address', f.addressText)} className="lg-input" value={f.addressText || ''}
        onChange={(e) => setF((s: any) => ({ ...s, addressText: e.target.value }))} />

      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-pool-fire-workspace__record-pool-inspection-col"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Owner</label>
          <input className="lg-input" value={f.ownerName || ''}
            onChange={(e) => setF((s: any) => ({ ...s, ownerName: e.target.value }))} /></div>
        <div className="lg-pool-fire-workspace__new-pool-col"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Building class</label>
          <input className="lg-input" value={f.buildingClass || ''} placeholder="free text: 2, 5, 6, 9b"
            onChange={(e) => setF((s: any) => ({ ...s, buildingClass: e.target.value }))} /></div>
      </div>
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-pool-fire-workspace__record-pool-inspection-col"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Managing agent</label>
          <input className="lg-input" value={f.managingAgent || ''} placeholder="who the reminder actually reaches"
            onChange={(e) => setF((s: any) => ({ ...s, managingAgent: e.target.value }))} /></div>
        <div className="lg-pool-fire-workspace__record-pool-inspection-col"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Email for the agent</label>
          <input className="lg-input" value={f.agentEmail || ''}
            onChange={(e) => setF((s: any) => ({ ...s, agentEmail: e.target.value }))} /></div>
      </div>
      <div className="lg-fs-md lg-text-muted lg-mt-1 lg-mb-2">
        Most statements come from a strata or building manager rather than from the owner on the title, and a register
        that only held the owner is a register whose reminders go to the wrong person.
      </div>

      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Where the schedule came from</label>
      <select className="lg-input" value={f.scheduleSource}
        onChange={(e) => setF((s: any) => ({ ...s, scheduleSource: e.target.value }))}>
        {SOURCES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </select>
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-pool-fire-workspace__record-pool-inspection-col"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Its reference</label>
          <input className="lg-input" value={f.scheduleReference || ''} placeholder="DA2019/0421, CC19/118"
            onChange={(e) => setF((s: any) => ({ ...s, scheduleReference: e.target.value }))} /></div>
        <div className="lg-pool-fire-workspace__new-pool-col"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Dated</label>
          <DateInput type="date" className="lg-input" value={f.scheduleDated || ''}
            onChange={(e) => setF((s: any) => ({ ...s, scheduleDated: e.target.value }))} /></div>
      </div>
      <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card">
        <b>Enter the date of the schedule.</b> The first statement is due twelve months from it, not from today, so a
        schedule dated four years ago and never followed by a statement shows as three years overdue rather than as
        newly due. A register loaded without these dates would show every building as compliant on its first day.
      </div>

      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">File note</label>
      <textarea className="lg-input lg-pool-fire-workspace__new-pool-textarea" value={f.notes || ''}
        onChange={(e) => setF((s: any) => ({ ...s, notes: e.target.value }))} />
    </Drawer>
  );
}

// ===========================================================================
// ONE BUILDING
// ===========================================================================
function BuildingDrawer({ id, canEdit, onOpenStatement, onClose }: {
  id: string; canEdit: boolean; onOpenStatement: (stmtId: string) => void; onClose: () => void;
}) {
  const [b, setB] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [act, setAct] = useState<string | null>(null);
  const [editMeasure, setEditMeasure] = useState<any>(null);
  const { setFlash, flashRegion } = useFlash('lg-flash--mb10');
  const load = () => api.fireGet(id).then((r) => { setB(r); setErr(null); }).catch((e: any) => setErr(e?.message || String(e)));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [id]);
  const done = (m: string) => { setAct(null); setEditMeasure(null); setFlash(m); load(); };

  if (!b) {
    return <Drawer title="Building" width={900} onClose={onClose}>
      {err ? <div className="lg-err" role="alert">That building could not be loaded. {err}</div> : <div className="lg-text-muted">Loading…</div>}
    </Drawer>;
  }
  const gone = b.status !== 'active';
  const overdue = !gone && overdueOn(b.statementDueOn);
  const noMeasures = (b.measures || []).length === 0;

  return (
    <Drawer title={`${b.buildingNumber} · ${b.name}`} width={900} onClose={onClose}
      subtitle={<span className="lg-ml-3 lg-fs-md">{sourceLabel(b.scheduleSource)} · {buildingStatusLabel(b.status)}</span>}
      headerActions={<>
        {canEdit && !gone && <button className="lg-text-white lg-fs-md lg-pointer lg-fw-600 lg-pool-fire-workspace__pool-drawer-btn" onClick={() => setAct('receive')}>Record a statement</button>}
        {canEdit && <button className="lg-text-white lg-fs-md lg-pointer lg-fw-600 lg-pool-fire-workspace__pool-drawer-btn" onClick={() => setEditMeasure({})}>Add a measure</button>}
        <button className="lg-text-white lg-fs-md lg-pointer lg-fw-600 lg-pool-fire-workspace__pool-drawer-btn" onClick={() => setAct('schedule')}>The schedule</button>
        {canEdit && <button className="lg-text-white lg-fs-md lg-pointer lg-fw-600 lg-pool-fire-workspace__pool-drawer-btn" onClick={() => setAct('edit')}>Amend</button>}
      </>}>
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}

      {gone && (
        <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card-2">
          This building is recorded as <b>{buildingStatusLabel(b.status).toLowerCase()}</b>
          {b.ceasedOn ? <> on <b>{fmtDate(b.ceasedOn)}</b></> : null}. No statement is owed. The file is kept, because
          the chain of statements is the evidence that the measures were maintained while they were required.
        </div>
      )}
      {noMeasures && (
        <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card">
          <b>No measures are keyed on this building’s schedule</b>, so the council cannot say what a statement should
          certify, and a statement lodged against it cannot be accepted. Key the schedule from the document that
          created it.
        </div>
      )}
      {overdue && (
        <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card">
          The annual fire safety statement was due by <b>{fmtDate(b.statementDueOn)}</b>
          {b.lastAcceptedOn
            ? <> and the last one accepted was dated {fmtDate(b.lastAcceptedOn)}.</>
            : <> and <b>no statement has ever been accepted for this building</b>.</>}
        </div>
      )}

      <div className="lg-flex lg-gap-7 lg-wrap lg-mb-3 lg-mt-3">
        <Stat label="Next statement due" v={b.statementDueOn ? fmtDate(b.statementDueOn) : '—'} color={overdue ? 'var(--lg-danger)' : undefined} />
        <Stat label="Measures" v={(b.measures || []).length} />
        <Stat label="On short intervals" v={(b.measures || []).filter((m: any) => m.supplementaryMonths).length} />
        <Stat label="Statements" v={(b.statements || []).length} />
      </div>

      <Field label="Where">{b.propertyAddress || b.addressText || '—'}</Field>
      <Field label="Owner">{b.ownerName || <span className="lg-text-warning">nobody named</span>}</Field>
      <Field label="Managing agent">
        {b.managingAgent || <span className="lg-text-muted">none recorded, so reminders go to the owner</span>}
        {b.agentEmail ? <span className="lg-text-muted"> · {b.agentEmail}</span> : null}
      </Field>
      <Field label="On the customer register">
        {b.customerName || <span className="lg-text-warning">not linked, so no fee can be charged and the owner cannot see this building in the app</span>}
      </Field>
      <Field label="Building class">{b.buildingClass || '—'}</Field>
      <Field label="Schedule">
        {sourceLabel(b.scheduleSource)}
        {b.scheduleReference ? <> · {b.scheduleReference}</> : null}
        {b.scheduleDated ? <span className="lg-text-muted"> · dated {fmtDate(b.scheduleDated)}</span> : <span className="lg-text-warning"> · no date recorded, so the clock was counted from the day it was added</span>}
        {b.daReference ? <span className="lg-text-muted"> · application {b.daReference}</span> : null}
      </Field>
      {b.notes && <Field label="File note">{b.notes}</Field>}

      <Block title="The schedule of measures">
        {noMeasures && <div className="lg-text-muted lg-fs-md">Nothing keyed.</div>}
        {(b.measures || []).map((m: any) => (
          <div key={m.id} className={`lg-mb-2 lg-pool-fire-workspace__sale-check-panel lg-pool-fire-workspace__div-i7 ${(m.isCritical) ? 'lg-pool-fire-workspace__div-i10--v1a' : ''}`}>
            <div className="lg-flex lg-gap-2 lg-items-baseline lg-wrap">
              <b className="lg-fs-md">{m.measure}</b>
              {m.isCritical && <StatusChip label="critical" tone="warning" />}
              {m.supplementaryMonths && <StatusChip label={`assessed every ${m.supplementaryMonths} months`} tone="progress" />}
            </div>
            <div className="lg-fs-md lg-mt-1"><b>Standard of performance:</b> {m.standardOfPerformance}</div>
            {canEdit && (
              <div className="lg-mt-2 lg-flex lg-gap-2">
                <button className="lg-pointer lg-fs-md lg-text-brand lg-p-0 lg-pool-fire-workspace__pool-drawer-btn-2" onClick={() => setEditMeasure(m)}>Edit</button>
                <button className="lg-pointer lg-fs-md lg-text-brand lg-p-0 lg-pool-fire-workspace__pool-drawer-btn-2" onClick={async () => {
                  try { await api.fireRemoveMeasure(m.id); done('Removed from the schedule.'); }
                  catch (e: any) { setErr(e?.message || String(e)); }
                }}>Remove</button>
              </div>
            )}
          </div>
        ))}
        {(b.measures || []).some((m: any) => m.supplementaryMonths) && (
          <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card-2">
            A <b>critical measure</b> assessed more often than once a year means this building owes
            {' '}<b>supplementary statements</b> as well as the annual one, each naming the measures it covers. The
            worklist tracks them separately, because an annual statement does not discharge them.
          </div>
        )}
      </Block>

      <Block title="Statements">
        {(b.statements || []).length === 0 && (
          <div className="lg-text-muted lg-fs-md">
            Nothing recorded. A statement is what the owner lodges; the council’s record of it is a record of what
            arrived and when, not a document the council wrote.
          </div>
        )}
        {(b.statements || []).map((s: any) => (
          <div key={s.id} className="lg-mb-2 lg-pool-fire-workspace__pool-drawer-card">
            <div className="lg-flex lg-gap-3 lg-items-baseline lg-wrap">
              <button className="lg-pointer lg-fs-md lg-text-brand lg-p-0 lg-pool-fire-workspace__pool-drawer-btn-2" onClick={() => onOpenStatement(s.id)}><b>{s.statementNumber}</b></button>
              <span className="lg-fs-md">{stmtKindLabel(s.kind)}</span>
              <span className="lg-fs-md lg-text-muted">dated {fmtDate(s.statementDate)}</span>
              {s.acceptedAt
                ? <StatusChip label="accepted" tone="good" />
                : s.returnedAt
                  ? <StatusChip label="returned" tone="bad" />
                  : <StatusChip label="waiting to be checked" tone="waiting" />}
            </div>
            <div className="lg-fs-md lg-text-muted lg-mt-1">
              Received {fmtDate(s.receivedAt)} {howLabel(s.receivedHow).toLowerCase()}
              {s.receivedByName ? ` by ${s.receivedByName}` : ''}.
              {s.practitionerName ? ` Assessed by ${s.practitionerName}${s.practitionerAccreditation ? ` (${s.practitionerAccreditation})` : ''}.` : ' NO PRACTITIONER NAMED.'}
              {s.signedByName ? ` Signed by ${s.signedByName}${s.signedCapacity ? ` as ${capacityLabel(s.signedCapacity).toLowerCase()}` : ''}.` : ' NOBODY SIGNED IT.'}
              {s.coversTo ? ` Covers to ${fmtDate(s.coversTo)}.` : ''}
              {s.returnedReason ? ` Returned: ${s.returnedReason}` : ''}
            </div>
            {(s.orderNumber || s.noticeNumber || s.chargeNumber) && (
              <div className="lg-fs-md lg-text-muted lg-mt-1">
                {s.orderNumber && <>Order {s.orderNumber}. </>}
                {s.noticeNumber && <>Penalty notice {s.noticeNumber}. </>}
                {s.chargeNumber && <>Charge {s.chargeNumber}. </>}
              </div>
            )}
          </div>
        ))}
      </Block>

      <FileDocuments register="fire_safety_building" recordId={b.id} title="Documents on this building" />

      <Block title="History">
        {(b.events || []).length === 0 && <div className="lg-text-muted lg-fs-md">Nothing yet.</div>}
        {(b.events || []).map((e: any, n: number) => (
          <div key={n} className="lg-flex lg-gap-3 lg-fs-md lg-pool-fire-workspace__dashboard-box">
            <span className="lg-text-muted lg-shrink-0 lg-pool-fire-workspace__dashboard-text">{fmtDateTime(e.at)}</span>
            <span className="lg-flex-1">{e.detail || e.kind}{e.officerName ? <span className="lg-text-muted"> · {e.officerName}</span> : null}</span>
          </div>
        ))}
      </Block>

      {editMeasure && <MeasureForm b={b} m={editMeasure} onClose={() => setEditMeasure(null)} onSaved={done} />}
      {act === 'receive' && <ReceiveStatement b={b} onClose={() => setAct(null)} onSaved={done} />}
      {act === 'schedule' && <ScheduleView b={b} onClose={() => setAct(null)} />}
      {act === 'edit' && <AmendBuilding b={b} onClose={() => setAct(null)} onSaved={() => done('Saved.')} />}
    </Drawer>
  );
}

function MeasureForm({ b, m, onClose, onSaved }: {
  b: any; m: any; onClose: () => void; onSaved: (msg: string) => void;
}) {
  const [f, setF] = useState<any>({
    id: m.id, measure: m.measure || '', standardOfPerformance: m.standardOfPerformance || '',
    isCritical: !!m.isCritical, supplementaryMonths: m.supplementaryMonths ?? '',
  });
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  async function save() {
    setErr(null);
    try { await api.fireSaveMeasure(b.id, f); onSaved(m.id ? 'Saved.' : 'Added to the schedule.'); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }
  return (
    <Drawer title={m.id ? 'Edit the measure' : 'Add a measure to the schedule'} subtitle={b.buildingNumber} width={620} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card-2">
        Key this from the <b>document that created the schedule</b>, in its words. If this register disagrees with the
        consent, the consent is right and this is what needs correcting.
      </div>
      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label" htmlFor={form.id('measure')}>The measure<RequiredMark /></label>
      <input {...form.require('measure', 'The measure', f.measure)} className="lg-input" value={f.measure}
        placeholder="Automatic fire detection and alarm system"
        onChange={(e) => setF((s: any) => ({ ...s, measure: e.target.value }))} />
      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label" htmlFor={form.id('standardOfPerformance')}>Standard of performance<RequiredMark /></label>
      <textarea {...form.require('standardOfPerformance', 'Standard of performance', f.standardOfPerformance)} className="lg-input lg-pool-fire-workspace__record-pool-inspection-textarea" value={f.standardOfPerformance}
        onChange={(e) => setF((s: any) => ({ ...s, standardOfPerformance: e.target.value }))} />
      <div className="lg-fs-md lg-text-muted lg-mb-2 lg-pool-fire-workspace__new-pool-block">
        A statement certifies that each measure can perform to a standard <b>no less than</b> the one the schedule
        specifies. A measure with no standard beside it is half a schedule, and a statement assessed against it is a
        statement assessed against nothing.
      </div>
      <label className="lg-fs-md lg-flex lg-items-center lg-gap-2 lg-mt-2">
        <input type="checkbox" checked={!!f.isCritical}
          onChange={(e) => setF((s: any) => ({ ...s, isCritical: e.target.checked, supplementaryMonths: e.target.checked ? f.supplementaryMonths : '' }))} />
        The council treats this as a critical measure
      </label>
      {f.isCritical && (
        <>
          <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Assessed every (months)</label>
          <input type="number" min={1} max={11} className="lg-input lg-pool-fire-workspace__pool-register-select" value={f.supplementaryMonths}
            placeholder="blank: yearly is enough"
            onChange={(e) => setF((s: any) => ({ ...s, supplementaryMonths: e.target.value }))} />
          <div className="lg-fs-md lg-text-muted lg-pool-fire-workspace__new-pool-block">
            Between 1 and 11 months, because a measure assessed once a year is already covered by the annual
            statement. Setting it here is what makes this building owe <b>supplementary statements</b>, so it is not
            put on a measure nobody has to certify more often.
          </div>
        </>
      )}
    </Drawer>
  );
}

function ScheduleView({ b, onClose }: { b: any; onClose: () => void }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.fireSchedule(b.id).then((r) => { setD(r); setErr(null); }).catch((e: any) => setErr(e?.message || String(e))); }, [b.id]);
  return (
    <Drawer title="The current schedule" subtitle={b.buildingNumber} width={700} onClose={onClose}
      footer={<button className="lg-btn" onClick={onClose}>Close</button>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {!d && !err && <div className="lg-text-muted">Loading…</div>}
      {d && (
        <>
          <Lead>
            This is the request this register receives most often: from a purchaser, a strata manager, or a
            practitioner about to carry out an assessment. It is what the <b>council</b> holds.
          </Lead>
          <Field label="Building">{d.name}</Field>
          <Field label="Where">{d.address || '—'}</Field>
          <Field label="Class">{d.buildingClass || '—'}</Field>
          <Field label="Schedule">
            {sourceLabel(d.scheduleSource)}{d.scheduleReference ? ` · ${d.scheduleReference}` : ''}
            {d.scheduleDated ? ` · dated ${fmtDate(d.scheduleDated)}` : ''}
          </Field>
          <Block title={`${d.count} measure${d.count === 1 ? '' : 's'}`}>
            {(d.measures || []).map((m: any, n: number) => (
              <div key={n} className="lg-mb-2 lg-pool-fire-workspace__pool-drawer-card">
                <div className="lg-flex lg-gap-2 lg-items-baseline lg-wrap">
                  <b className="lg-fs-md">{m.measure}</b>
                  {m.isCritical && <StatusChip label="critical" tone="warning" />}
                  {m.supplementaryMonths && <StatusChip label={`every ${m.supplementaryMonths} months`} tone="progress" />}
                </div>
                <div className="lg-fs-md lg-mt-1">{m.standardOfPerformance}</div>
              </div>
            ))}
          </Block>
          <div className="lg-mt-3 lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card-2">{d.note}</div>
        </>
      )}
    </Drawer>
  );
}

function AmendBuilding({ b, onClose, onSaved }: { b: any; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<any>({
    name: b.name || '', addressText: b.addressText || '', ownerName: b.ownerName || '',
    managingAgent: b.managingAgent || '', agentEmail: b.agentEmail || '',
    buildingClass: b.buildingClass || '', scheduleSource: b.scheduleSource,
    scheduleReference: b.scheduleReference || '', scheduleDated: (b.scheduleDated || '').slice(0, 10),
    status: b.status, ceasedOn: (b.ceasedOn || '').slice(0, 10), notes: b.notes || '',
  });
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  const ceasing = f.status !== 'active';
  async function save() {
    setErr(null);
    try { await api.fireUpdate(b.id, f); onSaved(); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }
  return (
    <Drawer title="Amend the building" subtitle={b.buildingNumber} width={660} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Name of the building</label>
      <input className="lg-input" value={f.name} onChange={(e) => setF((s: any) => ({ ...s, name: e.target.value }))} />
      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Address</label>
      <input className="lg-input" value={f.addressText} onChange={(e) => setF((s: any) => ({ ...s, addressText: e.target.value }))} />
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-pool-fire-workspace__record-pool-inspection-col"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Owner</label>
          <input className="lg-input" value={f.ownerName} onChange={(e) => setF((s: any) => ({ ...s, ownerName: e.target.value }))} /></div>
        <div className="lg-pool-fire-workspace__new-pool-col"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Building class</label>
          <input className="lg-input" value={f.buildingClass} onChange={(e) => setF((s: any) => ({ ...s, buildingClass: e.target.value }))} /></div>
      </div>
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-pool-fire-workspace__record-pool-inspection-col"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Managing agent</label>
          <input className="lg-input" value={f.managingAgent} onChange={(e) => setF((s: any) => ({ ...s, managingAgent: e.target.value }))} /></div>
        <div className="lg-pool-fire-workspace__record-pool-inspection-col"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Email for the agent</label>
          <input className="lg-input" value={f.agentEmail} onChange={(e) => setF((s: any) => ({ ...s, agentEmail: e.target.value }))} /></div>
      </div>
      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Where the schedule came from</label>
      <select className="lg-input" value={f.scheduleSource} onChange={(e) => setF((s: any) => ({ ...s, scheduleSource: e.target.value }))}>
        {SOURCES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </select>
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-pool-fire-workspace__record-pool-inspection-col"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Its reference</label>
          <input className="lg-input" value={f.scheduleReference} onChange={(e) => setF((s: any) => ({ ...s, scheduleReference: e.target.value }))} /></div>
        <div className="lg-pool-fire-workspace__new-pool-col"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Dated</label>
          <DateInput type="date" className="lg-input" value={f.scheduleDated} onChange={(e) => setF((s: any) => ({ ...s, scheduleDated: e.target.value }))} /></div>
      </div>
      <div className="lg-fs-md lg-text-muted lg-mt-1 lg-mb-2">
        Changing the date of the schedule <b>reschedules the building</b>, because the first statement is counted from
        it. The save says what the new due date is.
      </div>
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-pool-fire-workspace__record-pool-inspection-col"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Status</label>
          <select className="lg-input" value={f.status} onChange={(e) => setF((s: any) => ({ ...s, status: e.target.value }))}>
            {BUILDING_STATUSES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></div>
        {ceasing && (
          <div className="lg-pool-fire-workspace__pool-register-select"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label" htmlFor={form.id('ceasedOn')}>On what date<RequiredMark /></label>
            <DateInput {...form.require('ceasedOn', 'On what date', f.ceasedOn)} type="date" className="lg-input" value={f.ceasedOn}
              onChange={(e) => setF((s: any) => ({ ...s, ceasedOn: e.target.value }))} /></div>
        )}
      </div>
      {ceasing && (
        <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card-2">
          No statement will be owed from this date. The statements already on the file are kept: the chain of them is
          the evidence that the measures were maintained while they were required, which is why the file is disposed
          of from the day the building ceased to have a schedule rather than from the last statement.
        </div>
      )}
      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">File note</label>
      <textarea className="lg-input lg-pool-fire-workspace__new-pool-textarea" value={f.notes} onChange={(e) => setF((s: any) => ({ ...s, notes: e.target.value }))} />
    </Drawer>
  );
}

// ---- Logging a statement that arrived -------------------------------------
function ReceiveStatement({ b, onClose, onSaved }: {
  b: any; onClose: () => void; onSaved: (m: string) => void;
}) {
  const [f, setF] = useState<any>({ kind: 'annual', receivedHow: 'email', statementDate: today(), measureIds: [] });
  const [err, setErr] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[] | null>(null);
  const form = useDialogForm();
  const supplementary = f.kind === 'supplementary';
  const critical = (b.measures || []).filter((m: any) => m.isCritical);

  async function save() {
    setErr(null);
    try {
      const r: any = await api.fireReceive(b.id, f);
      if ((r.warnings || []).length) { setWarnings(r.warnings); return; }
      onSaved(`${r.statementNumber} logged. ${r.note || ''}`.trim());
    } catch (e: any) { setErr(e?.message || String(e)); }
  }

  if (warnings) {
    return (
      <Drawer title="Logged, with things to check" subtitle={b.buildingNumber} width={640} onClose={() => onSaved('Statement logged.')}
        footer={<button className="lg-btn" onClick={() => onSaved('Statement logged.')}>Close</button>}>
        <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card">
          The statement <b>has been logged</b>, because it arrived and the council’s record of having received it is
          the fact the owner will rely on. It is <b>not accepted</b>, and the due date has not moved. These are the
          things to put to the owner:
        </div>
        {warnings.map((w, n) => (
          <div key={n} className="lg-fs-md lg-mb-2 lg-pool-fire-workspace__pool-drawer-card">{w}</div>
        ))}
      </Drawer>
    );
  }

  return (
    <Drawer title="Record a statement that arrived" subtitle={b.buildingNumber} width={660} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Log it</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card-2">
        Log whatever arrived, <b>however defective</b>. Accepting it is a separate act on a separate permission, and
        a council that refused to log a bad statement would have no record that the owner lodged anything and no date
        to argue from. Key what the document says, not what it should have said: the checks that follow are about the
        gap between the two.
      </div>

      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-pool-fire-workspace__pool-register-input"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Which kind</label>
          <select className="lg-input" value={f.kind} onChange={(e) => setF((s: any) => ({ ...s, kind: e.target.value }))}>
            {STMT_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></div>
        <div className="lg-pool-fire-workspace__pool-register-select"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Dated</label>
          <DateInput type="date" className="lg-input" value={f.statementDate || ''}
            onChange={(e) => setF((s: any) => ({ ...s, statementDate: e.target.value }))} /></div>
        <div className="lg-pool-fire-workspace__new-pool-col"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">How it arrived</label>
          <select className="lg-input" value={f.receivedHow} onChange={(e) => setF((s: any) => ({ ...s, receivedHow: e.target.value }))}>
            {HOW.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></div>
      </div>

      {supplementary && (
        <>
          <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Which critical measures it covers<RequiredMark /></label>
          {critical.length === 0 && (
            <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card">
              No measure on this building’s schedule is marked critical, so there is nothing a supplementary statement
              could satisfy. Either this is the annual statement, or the schedule needs correcting.
            </div>
          )}
          {critical.map((m: any) => (
            <label key={m.id} className="lg-fs-md lg-flex lg-items-center lg-gap-2 lg-mt-1">
              <input type="checkbox" checked={(f.measureIds || []).includes(m.id)}
                onChange={(e) => setF((s: any) => ({
                  ...s,
                  measureIds: e.target.checked
                    ? [...(s.measureIds || []), m.id]
                    : (s.measureIds || []).filter((x: string) => x !== m.id),
                }))} />
              {m.measure}{m.supplementaryMonths ? ` · every ${m.supplementaryMonths} months` : ''}
            </label>
          ))}
          <div className="lg-fs-md lg-text-muted lg-mt-2 lg-mb-2">
            A supplementary statement that named no measure would be a statement about nothing, and the council would
            have no way to tell which interval it satisfied.
          </div>
        </>
      )}

      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-pool-fire-workspace__new-pool-col"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Assessed from</label>
          <DateInput type="date" className="lg-input" value={f.assessedFrom || ''}
            onChange={(e) => setF((s: any) => ({ ...s, assessedFrom: e.target.value }))} /></div>
        <div className="lg-pool-fire-workspace__new-pool-col"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Assessed to</label>
          <DateInput type="date" className="lg-input" value={f.assessedTo || ''}
            onChange={(e) => setF((s: any) => ({ ...s, assessedTo: e.target.value }))} /></div>
      </div>
      <div className="lg-fs-md lg-text-muted lg-mt-1 lg-mb-2">
        The assessment has to have been carried out within the council’s window before the statement is dated, which
        is set in Pool &amp; Fire Settings. An assessment from eight months ago certified today is one of the things
        the checks report.
      </div>

      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">The accredited practitioner who assessed it</label>
      <input className="lg-input" value={f.practitionerName || ''}
        onChange={(e) => setF((s: any) => ({ ...s, practitionerName: e.target.value }))} />
      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-pool-fire-workspace__new-pool-col-3"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Accreditation number</label>
          <input className="lg-input" value={f.practitionerAccreditation || ''}
            onChange={(e) => setF((s: any) => ({ ...s, practitionerAccreditation: e.target.value }))} /></div>
        <div className="lg-pool-fire-workspace__new-pool-col-3"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Under which scheme</label>
          <input className="lg-input" value={f.practitionerScheme || ''} placeholder="as the statement names it"
            onChange={(e) => setF((s: any) => ({ ...s, practitionerScheme: e.target.value }))} /></div>
      </div>
      <div className="lg-fs-md lg-text-muted lg-mt-1 lg-mb-2">
        Recorded as a <b>snapshot of what the statement said</b> and never refreshed from anywhere. This product does
        not and cannot check an accreditation register, so it does not pretend the name has been verified.
      </div>

      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-pool-fire-workspace__record-pool-inspection-col"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Signed by</label>
          <input className="lg-input" value={f.signedByName || ''}
            onChange={(e) => setF((s: any) => ({ ...s, signedByName: e.target.value }))} /></div>
        <div className="lg-pool-fire-workspace__record-pool-inspection-col"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">In what capacity</label>
          <select className="lg-input" value={f.signedCapacity || ''}
            onChange={(e) => setF((s: any) => ({ ...s, signedCapacity: e.target.value }))}>
            <option value="">Not stated</option>
            {CAPACITIES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></div>
      </div>
      <div className="lg-fs-md lg-text-muted lg-mt-1 lg-mb-2">
        The <b>owner</b> issues the statement and an <b>accredited practitioner</b> carries out the assessment, and
        they are two people. Where the same name appears in both the checks say so, and the council can set whether
        that alone stops it being accepted.
      </div>

      <label className="lg-fs-md lg-flex lg-items-center lg-gap-2 lg-mt-2">
        <input type="checkbox" checked={!!f.frnswCopyConfirmed}
          onChange={(e) => setF((s: any) => ({ ...s, frnswCopyConfirmed: e.target.checked }))} />
        A copy went to Fire and Rescue NSW
      </label>
      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Their reference, if it was given</label>
      <input className="lg-input lg-pool-fire-workspace__new-pool-col-2" value={f.frnswReference || ''}
        onChange={(e) => setF((s: any) => ({ ...s, frnswReference: e.target.value }))} />
      <label className="lg-fs-md lg-flex lg-items-center lg-gap-2 lg-mt-2">
        <input type="checkbox" checked={!!f.displayedConfirmed}
          onChange={(e) => setF((s: any) => ({ ...s, displayedConfirmed: e.target.checked }))} />
        A copy is displayed in the building
      </label>
      <div className="lg-fs-md lg-text-muted lg-mt-1 lg-mb-2">
        Both are the <b>owner’s</b> duty and neither is something this product can do, so both are recorded as
        confirmed or not confirmed rather than as done. The sources read while this was built disagree about which
        body receives the statement, which is exactly why the council’s record is of what it was told.
      </div>

      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Who received it</label>
      <input className="lg-input lg-pool-fire-workspace__amend-pool-col" value={f.receivedByName || ''} placeholder="your own name if left blank"
        onChange={(e) => setF((s: any) => ({ ...s, receivedByName: e.target.value }))} />
      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Note</label>
      <textarea className="lg-input lg-pool-fire-workspace__new-pool-textarea" value={f.detail || ''}
        onChange={(e) => setF((s: any) => ({ ...s, detail: e.target.value }))} />
    </Drawer>
  );
}

// ===========================================================================
// ONE STATEMENT
// ===========================================================================
function StatementDrawer({ id, canEdit, canCertify, onClose }: {
  id: string; canEdit: boolean; canCertify: boolean; onClose: () => void;
}) {
  const [st, setSt] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [act, setAct] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-flash--mb10');
  const load = () => api.fireStatement(id).then((r) => { setSt(r); setErr(null); }).catch((e: any) => setErr(e?.message || String(e)));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [id]);
  const done = (m: string) => { setAct(null); setFlash(m); load(); };

  if (!st) {
    return <Drawer title="Statement" width={820} onClose={onClose}>
      {err ? <div className="lg-err" role="alert">That statement could not be loaded. {err}</div> : <div className="lg-text-muted">Loading…</div>}
    </Drawer>;
  }
  const decided = !!st.acceptedAt || !!st.returnedAt;

  return (
    <Drawer title={`${st.statementNumber} · ${st.buildingName}`} width={820} onClose={onClose}
      subtitle={<span className="lg-ml-3 lg-fs-md">{stmtKindLabel(st.kind)} · dated {fmtDate(st.statementDate)}</span>}
      headerActions={<>
        {canCertify && !decided && <button className="lg-text-white lg-fs-md lg-pointer lg-fw-600 lg-pool-fire-workspace__pool-drawer-btn" onClick={() => setAct('accept')}>Accept it</button>}
        {canEdit && !decided && <button className="lg-text-white lg-fs-md lg-pointer lg-fw-600 lg-pool-fire-workspace__pool-drawer-btn" onClick={() => setAct('return')}>Send it back</button>}
        {canEdit && !st.orderId && <button className="lg-text-white lg-fs-md lg-pointer lg-fw-600 lg-pool-fire-workspace__pool-drawer-btn" onClick={() => setAct('order')}>Link an order</button>}
        {canEdit && !st.infringementId && <button className="lg-text-white lg-fs-md lg-pointer lg-fw-600 lg-pool-fire-workspace__pool-drawer-btn" onClick={() => setAct('notice')}>Link a penalty notice</button>}
        {canEdit && !st.feeChargeId && <button className="lg-text-white lg-fs-md lg-pointer lg-fw-600 lg-pool-fire-workspace__pool-drawer-btn" onClick={() => setAct('charge')}>Charge the lodgement</button>}
      </>}>
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}

      {st.acceptedAt && (
        <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card-2">
          <b>Accepted</b> {fmtDate(st.acceptedAt)} by {st.acceptedByName || 'somebody not named'}.
          {st.coversTo
            ? <> It covers the building to <b>{fmtDate(st.coversTo)}</b>, counted from the date on this statement
              rather than from a calendar date, so a building that lodged late does not stay behind for ever.</>
            : <> A supplementary statement satisfies the interval on the measures it names and does not move the
              annual due date.</>}
        </div>
      )}
      {st.returnedAt && (
        <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card">
          <b>Returned to the owner</b> {fmtDate(st.returnedAt)}: {st.returnedReason}
          <div className="lg-mt-1">The due date did <b>not</b> move. A statement the council did not accept has
          not discharged anything, and moving the date would reward lodging a defective one.</div>
        </div>
      )}
      {!decided && (st.warnings || []).length > 0 && (
        <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card">
          <b>{(st.warnings || []).length} thing{(st.warnings || []).length === 1 ? '' : 's'} to check</b> before this
          is accepted. The same code runs here and on the way in, so this list cannot differ from the one shown when
          it arrived.
        </div>
      )}
      {!decided && (st.warnings || []).map((w: string, n: number) => (
        <div key={n} className="lg-fs-md lg-mb-2 lg-pool-fire-workspace__pool-drawer-card">{w}</div>
      ))}
      {!decided && (st.warnings || []).length === 0 && (
        <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card-2">
          Nothing on the face of this statement is wrong. It still has to be <b>accepted</b>, which is a separate act:
          logging what arrived and deciding it discharges the owner’s duty are two different things.
        </div>
      )}

      <Field label="Building">{st.buildingNumber} · {st.buildingName}{st.buildingClass ? <span className="lg-text-muted"> · class {st.buildingClass}</span> : null}</Field>
      <Field label="Where">{st.address || '—'}</Field>
      <Field label="Schedule">{st.scheduleReference || '—'}{st.scheduleDated ? <span className="lg-text-muted"> · dated {fmtDate(st.scheduleDated)}</span> : null}</Field>
      <Field label="Statement dated">{fmtDate(st.statementDate)}</Field>
      <Field label="Assessment covered">
        {st.assessedFrom || st.assessedTo
          ? <>{st.assessedFrom ? fmtDate(st.assessedFrom) : '—'} to {st.assessedTo ? fmtDate(st.assessedTo) : '—'}</>
          : <span className="lg-text-warning">no assessment dates given</span>}
      </Field>
      <Field label="Assessed by">
        {st.practitionerName
          ? <>{st.practitionerName}
            {st.practitionerAccreditation ? <span className="lg-text-muted"> · {st.practitionerAccreditation}</span> : <span className="lg-text-warning"> · no accreditation number given</span>}
            {st.practitionerScheme ? <span className="lg-text-muted"> · {st.practitionerScheme}</span> : null}</>
          : <span className="lg-text-danger">nobody named</span>}
      </Field>
      <Field label="Signed by">
        {st.signedByName
          ? <>{st.signedByName}{st.signedCapacity ? <span className="lg-text-muted"> · {capacityLabel(st.signedCapacity).toLowerCase()}</span> : null}</>
          : <span className="lg-text-danger">nobody signed it</span>}
      </Field>
      <Field label="Received">{fmtDate(st.receivedAt)} · {howLabel(st.receivedHow).toLowerCase()}{st.receivedByName ? ` · by ${st.receivedByName}` : ''}</Field>
      <Field label="Fire and Rescue NSW">
        {st.frnswCopyConfirmed
          ? <>confirmed as sent{st.frnswReference ? <span className="lg-text-muted"> · {st.frnswReference}</span> : null}</>
          : <span className="lg-text-warning">not confirmed</span>}
      </Field>
      <Field label="Displayed in the building">
        {st.displayedConfirmed ? 'confirmed' : <span className="lg-text-warning">not confirmed</span>}
      </Field>
      {st.detail && <Field label="Note">{st.detail}</Field>}
      {st.orderNumber && <Field label="Order">{st.orderNumber}{st.orderStage ? ` · ${st.orderStage}` : ''}</Field>}
      {st.noticeNumber && <Field label="Penalty notice">{st.noticeNumber}</Field>}
      {st.chargeNumber && <Field label="Charge">{st.chargeNumber}{Number(st.chargeBalance) > 0 ? ` · ${fmtMoney(st.chargeBalance)} outstanding` : ' · paid'}</Field>}

      {st.kind === 'supplementary' && (
        <Block title="The measures it names">
          {(st.namedMeasures || []).length === 0 && <div className="lg-text-muted lg-fs-md">None, which is why it cannot be accepted.</div>}
          {(st.namedMeasures || []).map((m: any, n: number) => (
            <div key={n} className="lg-fs-md lg-mb-2 lg-pool-fire-workspace__pool-drawer-card">
              <b>{m.measure}</b>{m.supplementaryMonths ? <span className="lg-text-muted"> · every {m.supplementaryMonths} months</span> : null}
              <div className="lg-mt-1">{m.standardOfPerformance}</div>
            </div>
          ))}
        </Block>
      )}

      {act === 'accept' && <AcceptStatement st={st} onClose={() => setAct(null)} onSaved={done} />}
      {act === 'return' && <ReturnStatement st={st} onClose={() => setAct(null)} onSaved={done} />}
      {act === 'order' && <LinkFireRef st={st} what="order" onClose={() => setAct(null)} onSaved={done} />}
      {act === 'notice' && <LinkFireRef st={st} what="notice" onClose={() => setAct(null)} onSaved={done} />}
      {act === 'charge' && <ChargeLodgement st={st} onClose={() => setAct(null)} onSaved={done} />}
    </Drawer>
  );
}

function AcceptStatement({ st, onClose, onSaved }: { st: any; onClose: () => void; onSaved: (m: string) => void }) {
  const [f, setF] = useState<any>({});
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  const selfSigned = !!st.practitionerName && !!st.signedByName
    && String(st.practitionerName).trim().toLowerCase() === String(st.signedByName).trim().toLowerCase();
  async function save() {
    setErr(null);
    try { const r: any = await api.fireAccept(st.id, f); onSaved(r.note || 'Accepted.'); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }
  return (
    <Drawer title="Accept the statement" subtitle={st.statementNumber} width={600} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Accept it</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      <div className="lg-fs-md">
        Accepting is the act that <b>moves the clock</b>. For an annual statement the next one is due
        {' '}{st.settings?.statementMonths ?? 12} months from the date on <b>this</b> statement, not from a calendar
        date, so a building that lodged late does not stay behind for ever. A supplementary statement satisfies the
        interval on the measures it names and nothing else.
      </div>
      {(st.warnings || []).length > 0 && (
        <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card">
          There {(st.warnings || []).length === 1 ? 'is' : 'are'} <b>{(st.warnings || []).length}</b> thing
          {(st.warnings || []).length === 1 ? '' : 's'} to check on this statement. Accepting it anyway is the
          council’s decision and is recorded as such; it is not refused here unless the council has set it to be.
        </div>
      )}
      {selfSigned && st.settings?.refuseSelfSigned && (
        <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card">
          The <b>same name</b> appears as the practitioner who assessed the measures and as the person who signed the
          statement. Your council has set that it will not accept a statement in that state, so the save will refuse
          it. The owner issues the statement and the practitioner assesses it, and they are two people.
        </div>
      )}
      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Note on the acceptance</label>
      <textarea className="lg-input lg-pool-fire-workspace__record-pool-inspection-textarea" value={f.detail || ''}
        onChange={(e) => setF((s: any) => ({ ...s, detail: e.target.value }))} />
    </Drawer>
  );
}

function ReturnStatement({ st, onClose, onSaved }: { st: any; onClose: () => void; onSaved: (m: string) => void }) {
  const [f, setF] = useState<any>({ reason: (st.warnings || []).join(' ') || '' });
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  async function save() {
    setErr(null);
    try { const r: any = await api.fireReturn(st.id, f); onSaved(r.note || 'Returned to the owner.'); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }
  return (
    <Drawer title="Send the statement back" subtitle={st.statementNumber} width={620} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Send it back</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card">
        <b>The due date does not move.</b> A statement the council did not accept has not discharged anything, and a
        product that moved the date on a returned statement would reward lodging a defective one. The building stays
        where it was and the worklist keeps it.
      </div>
      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label" htmlFor={form.id('reason')}>What the owner is being told<RequiredMark /></label>
      <textarea {...form.require('reason', 'What the owner is being told', f.reason)} className="lg-input lg-pool-fire-workspace__return-statement-textarea" value={f.reason}
        onChange={(e) => setF((s: any) => ({ ...s, reason: e.target.value }))} />
      <div className="lg-fs-md lg-text-muted lg-pool-fire-workspace__new-pool-block">
        The checks the council ran are put here to start with, because they are already in the words the owner has to
        act on. Edit them into what is actually being sent: a statement returned for no recorded reason is a council
        stopping somebody’s clock without telling them why.
      </div>
    </Drawer>
  );
}

function LinkFireRef({ st, what, onClose, onSaved }: {
  st: any; what: 'order' | 'notice'; onClose: () => void; onSaved: (m: string) => void;
}) {
  const [f, setF] = useState<any>({});
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  const isOrder = what === 'order';
  async function save() {
    setErr(null);
    try {
      const r: any = isOrder ? await api.fireLinkOrder(st.id, f) : await api.fireLinkNotice(st.id, f);
      onSaved(r.note || 'Linked.');
    } catch (e: any) { setErr(e?.message || String(e)); }
  }
  return (
    <Drawer title={isOrder ? 'Link the order' : 'Link the penalty notice'} subtitle={st.statementNumber} width={560} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Link it</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card-2">
        {isOrder
          ? 'A fire safety order is given in Orders & Notices, where the provision is a catalogue row the council has confirmed against the Act and the notice of intention and the period for compliance are part of the process. It is not written from here.'
          : 'A penalty notice is issued in Infringements & Penalty Notices. The published figures for a late or missing statement differ by two orders of magnitude between the sources read while this was built, which is exactly why no amount is set here: it is a row in the offence catalogue the council confirms.'}
      </div>
      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label" htmlFor={form.id('ref')}>{isOrder ? 'Order number' : 'Penalty notice number'}<RequiredMark /></label>
      <input {...form.require('ref', isOrder ? 'Order number' : 'Penalty notice number', isOrder ? f.orderNumber : f.noticeNumber)}
        className="lg-input lg-pool-fire-workspace__new-pool-col-2" value={(isOrder ? f.orderNumber : f.noticeNumber) || ''}
        onChange={(e) => setF((s: any) => (isOrder ? { ...s, orderNumber: e.target.value } : { ...s, noticeNumber: e.target.value }))} />
    </Drawer>
  );
}

function ChargeLodgement({ st, onClose, onSaved }: { st: any; onClose: () => void; onSaved: (m: string) => void }) {
  const [f, setF] = useState<any>({ feeCode: 'FIRE_STATEMENT_LODGEMENT' });
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  async function save() {
    setErr(null);
    try { const r: any = await api.fireChargeStatement(st.id, f); onSaved(r.note || `Charged as ${r.chargeNumber}.`); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }
  return (
    <Drawer title="Charge the lodgement" subtitle={st.statementNumber} width={560} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Raise the charge</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Which fee</label>
      <select className="lg-input lg-pool-fire-workspace__charge-lodgement-select" value={f.feeCode}
        onChange={(e) => setF((s: any) => ({ ...s, feeCode: e.target.value }))}>
        <option value="FIRE_STATEMENT_LODGEMENT">Lodging a fire safety statement</option>
        <option value="FIRE_SCHEDULE_SEARCH">A search of the fire safety schedule</option>
      </select>
      <div className="lg-mt-3 lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card-2">
        Both ship with <b>no amount</b>. Many councils charge nothing to lodge a statement and some charge a
        processing fee; it is a council’s own decision under its adopted fees and charges, so the product does not
        suggest a figure. Set it in Fees and Charges for the current year before charging anything.
      </div>
    </Drawer>
  );
}

// ===========================================================================
// NEEDS ATTENTION
// ===========================================================================
function WorklistTab({ onOpenPool, onOpenInspection, onOpenBuilding, onOpenStatement }: {
  onOpenPool: (id: string) => void; onOpenInspection: (id: string) => void;
  onOpenBuilding: (id: string) => void; onOpenStatement: (id: string) => void;
}) {
  const [p, setP] = useState<any>(null);
  const [b, setB] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    Promise.all([api.poolWorklist(), api.fireWorklist()])
      .then(([a, c]) => { setP(a); setB(c); setErr(null); })
      .catch((e: any) => setErr(e?.message || String(e)));
  }, []);
  if (err) return <div className="lg-err" role="alert">The worklist could not be loaded. {err}</div>;
  if (!p || !b) return <div className="lg-text-muted">Loading…</div>;

  const poolRow = (r: any) => `${r.poolNumber} · ${r.propertyAddress || r.addressText || 'no address'}`;
  const bldRow = (r: any) => `${r.buildingNumber} · ${r.name}`;

  return (
    <div>
      <Lead>
        Everything either register is waiting on, grouped by what somebody would actually do about it. A pool that
        <b> never becomes due</b> and a building with <b>no schedule keyed</b> are reported here rather than hidden,
        because those are the two ways a record quietly falls out of a programme altogether.
      </Lead>

      <Group title="Pools past their inspection date" n={(p.overdue || []).length}>
        {(p.overdue || []).map((r: any) => (
          <Row key={r.id} onClick={() => onOpenPool(r.id)} left={poolRow(r)}
            right={`${r.daysOverdue} days over · due ${fmtDate(r.nextDueOn)}`} tone="bad" />
        ))}
      </Group>
      <Group title={`Pools due in the next ${p.leadDays} days`} n={(p.dueSoon || []).length}>
        {(p.dueSoon || []).map((r: any) => (
          <Row key={r.id} onClick={() => onOpenPool(r.id)} left={poolRow(r)} right={fmtDate(r.nextDueOn)} tone="waiting" />
        ))}
      </Group>
      <Group title="Certificates about to run out" n={(p.expiring || []).length}
        note="the same population as due soon, seen from the owner’s side, and what a reminder letter is built from">
        {(p.expiring || []).map((r: any, n: number) => (
          <Row key={`${r.id}:${n}`} onClick={() => onOpenPool(r.id)} left={`${poolRow(r)} · ${r.certificateNumber}`}
            right={`expires ${fmtDate(r.expiresOn)}`} tone="waiting" />
        ))}
      </Group>
      <Group title="Notices with matters still open" n={(p.openNotices || []).length}>
        {(p.openNotices || []).map((r: any) => (
          <Row key={r.inspectionId} onClick={() => onOpenInspection(r.inspectionId)}
            left={`${r.inspectionNumber} · ${r.poolNumber} · ${r.ownerName || 'owner not named'}`}
            right={`${r.openDefects} open${r.significantRisk ? ' · SIGNIFICANT RISK' : ''}${r.rectifyBy ? ` · by ${fmtDate(r.rectifyBy)}` : ''}`}
            tone={r.significantRisk ? 'bad' : 'warning'} />
        ))}
      </Group>
      <Group title="Pools never inspected" n={(p.neverInspected || []).length}>
        {(p.neverInspected || []).map((r: any) => (
          <Row key={r.id} onClick={() => onOpenPool(r.id)} left={poolRow(r)} right={r.className || 'not classified'} tone="warning" />
        ))}
      </Group>
      <Group title="Pools with no state registration reference" n={(p.unregistered || []).length}
        note="registration is the owner’s duty, and a certificate cannot be issued without it">
        {(p.unregistered || []).map((r: any) => (
          <Row key={r.id} onClick={() => onOpenPool(r.id)} left={poolRow(r)} right={r.ownerName || 'owner not named'} tone="warning" />
        ))}
      </Group>
      <Group title="Pools that never become due" n={(p.noFrequency || []).length}
        note="in a class with no cycle, or in no class at all">
        {(p.noFrequency || []).map((r: any) => (
          <Row key={r.id} onClick={() => onOpenPool(r.id)} left={poolRow(r)} right={r.className || 'not classified'} tone="neutral" />
        ))}
      </Group>
      <Group title="Exemptions to review" n={(p.exemptReview || []).length}>
        {(p.exemptReview || []).map((r: any) => (
          <Row key={r.id} onClick={() => onOpenPool(r.id)} left={poolRow(r)}
            right={r.reviewOn ? `review ${fmtDate(r.reviewOn)}` : 'no review date was set'} tone="warning" />
        ))}
      </Group>

      <Group title="Statements overdue" n={(b.overdue || []).length}>
        {(b.overdue || []).map((r: any) => (
          <Row key={r.id} onClick={() => onOpenBuilding(r.id)} left={bldRow(r)}
            right={`${r.daysOverdue} days over · due ${fmtDate(r.statementDueOn)}`} tone="bad" />
        ))}
      </Group>
      <Group title={`Overdue by more than ${b.escalateDays} days`} n={(b.escalateNow || []).length}
        note="the council’s own threshold for stopping the reminders and starting the order">
        {(b.escalateNow || []).map((r: any) => (
          <Row key={r.id} onClick={() => onOpenBuilding(r.id)} left={bldRow(r)}
            right={`${r.daysOverdue} days over${r.agentEmail ? ` · ${r.agentEmail}` : ''}`} tone="bad" />
        ))}
      </Group>
      <Group title="Buildings that have never lodged one" n={(b.neverLodged || []).length}
        note="a schedule with no statement behind it, which is the heaviest thing in this register">
        {(b.neverLodged || []).map((r: any) => (
          <Row key={r.id} onClick={() => onOpenBuilding(r.id)} left={bldRow(r)}
            right={r.scheduleDated ? `schedule dated ${fmtDate(r.scheduleDated)}` : 'no schedule date recorded'} tone="bad" />
        ))}
      </Group>
      <Group title={`Statements due in the next ${b.leadDays} days`} n={(b.dueSoon || []).length}>
        {(b.dueSoon || []).map((r: any) => (
          <Row key={r.id} onClick={() => onOpenBuilding(r.id)} left={bldRow(r)} right={fmtDate(r.statementDueOn)} tone="waiting" />
        ))}
      </Group>
      <Group title="Statements waiting to be checked" n={(b.awaitingCheck || []).length}>
        {(b.awaitingCheck || []).map((r: any) => (
          <Row key={r.statementId} onClick={() => onOpenStatement(r.statementId)}
            left={`${r.statementNumber} · ${r.name}`}
            right={`${stmtKindLabel(r.kind)} · received ${fmtDate(r.receivedAt)}`} tone="waiting" />
        ))}
      </Group>
      <Group title="Statements sent back and not replaced" n={(b.returned || []).length}>
        {(b.returned || []).map((r: any) => (
          <Row key={r.statementId} onClick={() => onOpenStatement(r.statementId)}
            left={`${r.statementNumber} · ${r.name}`} right={`returned ${fmtDate(r.returnedAt)}`} tone="warning" />
        ))}
      </Group>
      <Group title="Buildings with no schedule keyed" n={(b.noSchedule || []).length}
        note="nothing for a statement to be assessed against, so one cannot be accepted">
        {(b.noSchedule || []).map((r: any) => (
          <Row key={r.id} onClick={() => onOpenBuilding(r.id)} left={bldRow(r)} right={sourceLabel(r.scheduleSource)} tone="warning" />
        ))}
      </Group>
      <Group title="Buildings owing supplementary statements" n={(b.supplementary || []).length}
        note="a critical measure assessed more often than once a year; the annual statement does not discharge it">
        {(b.supplementary || []).map((r: any) => (
          <Row key={r.id} onClick={() => onOpenBuilding(r.id)} left={bldRow(r)}
            right={`shortest interval ${r.shortestMonths} months`} tone="progress" />
        ))}
      </Group>
    </div>
  );
}

// ===========================================================================
// THE ANNUAL REPORT FIGURES
// ===========================================================================
function Returns({ onClasses }: { onClasses: () => void }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.poolAnnualReturn().then((r) => { setD(r); setErr(null); }).catch((e: any) => setErr(e?.message || String(e))); }, []);
  if (err) return <div className="lg-err" role="alert">The annual report figures could not be counted. {err}</div>;
  if (!d) return <div className="lg-text-muted">Loading…</div>;
  return (
    <div className="lg-pool-fire-workspace__returns-col">
      <Lead>
        The pool inspection figures a council’s annual report carries, counted off this council’s own records for
        {' '}<b>{d.year}</b>. They are <b>prepared and not lodged</b>: iConciergeCRM transmits nothing to the Office of Local
        Government, to the NSW Swimming Pool Register or to anybody else, and these should be checked before they go
        anywhere.
      </Lead>
      <div className="lg-flex lg-gap-7 lg-wrap lg-mb-4">
        <Stat label="Inspections" v={d.inspections} />
        <Stat label="Pools inspected" v={d.poolsInspected} />
        <Stat label="Certificates of compliance" v={d.certificatesOfCompliance} />
        <Stat label="Non-compliance found" v={d.certificatesOfNonCompliance} />
        <Stat label="Significant risks" v={d.significantRisks} color={Number(d.significantRisks) > 0 ? 'var(--lg-danger)' : undefined} />
        <Stat label="By a private certifier" v={d.byPrivateCertifier} />
      </div>
      <div className="lg-flex lg-gap-7 lg-wrap lg-mb-4">
        <Stat label="On the register" v={d.onRegister} />
        <Stat label="Exempt" v={d.exempt} />
        <Stat label="Added this year" v={d.addedThisYear} />
        <Stat label="Came off this year" v={d.ceasedThisYear} />
      </div>

      <Block title="The classes the Act requires">
        {(d.mandatory || []).length === 0 && <div className="lg-text-muted lg-fs-md">None confirmed.</div>}
        {(d.mandatory || []).map((m: any) => (
          <div key={m.id} className="lg-mb-2 lg-pool-fire-workspace__pool-drawer-card">
            <div className="lg-flex lg-gap-2 lg-items-baseline lg-wrap">
              <b className="lg-fs-md">{m.name}</b>
              <StatusChip label={`${m.inspections} inspections`} tone="neutral" />
            </div>
            <div className="lg-fs-md lg-text-muted lg-mt-1">
              {m.statutoryBasis ? `${m.statutoryBasis}. ` : ''}
              Confirmed by {m.confirmedBy} on {fmtDate(m.confirmedAt)}.
            </div>
          </div>
        ))}
        <div className={`${((d.mandatory && d.mandatory.length)) ? 'lg-pool-fire-workspace__div-i13--v1a' : 'lg-pool-fire-workspace__div-i13--v1b'}`}>{d.mandatoryNote}</div>
        {Number(d.unconfirmedClasses) > 0 && (
          <div className="lg-fs-md">
            <button className="lg-pointer lg-fs-md lg-text-brand lg-p-0 lg-pool-fire-workspace__pool-drawer-btn-2" onClick={onClasses}>
              {d.unconfirmedClasses} class{Number(d.unconfirmedClasses) === 1 ? '' : 'es'} still to confirm
            </button>
          </div>
        )}
      </Block>

      <div className="lg-mt-4 lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card">{d.lodgement}</div>
    </div>
  );
}

// ===========================================================================
// POOL CLASSES
// ===========================================================================
function PoolClasses({ canConfig }: { canConfig: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [edit, setEdit] = useState<any>(null);
  const [key, setKey] = useState(0);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  useEffect(() => {
    api.poolClasses({ active: 'all' }).then((r) => { setRows(r); setErr(null); })
      .catch((e: any) => { setRows([]); setErr(e?.message || String(e)); });
  }, [key]);

  const cols: GridCol[] = [
    { key: 'code', label: 'Code', width: 150 },
    { key: 'name', label: 'Name' },
    {
      key: 'inspectionMonths', label: 'Inspected every', width: 180,
      render: (r) => (r.inspectionMonths
        ? `${r.inspectionMonths} months`
        : <span className="lg-text-warning">no cycle, never becomes due</span>),
      value: (r) => Number(r.inspectionMonths || 9999),
    },
    { key: 'poolCount', label: 'Pools', align: 'right', width: 80 },
    {
      key: 'confirmedAt', label: 'Confirmed', width: 210,
      render: (r) => (r.confirmedAt
        ? <span><StatusChip label="confirmed" tone="good" /><span className="lg-text-muted"> {r.confirmedBy}</span></span>
        : <StatusChip label="not confirmed" tone="warning" />),
      value: (r) => (r.confirmedAt ? 1 : 0),
    },
    { key: 'isActive', label: 'In use', width: 80, render: (r) => (r.isActive ? 'Yes' : 'No'), value: (r) => (r.isActive ? 1 : 0) },
  ];
  const actions: GridAction[] = canConfig
    ? [
      { label: 'Edit', onClick: (r) => setEdit(r) },
      {
        label: 'Confirm',
        onClick: async (r) => {
          try { const x: any = await api.poolConfirmClass(r.id); setKey((k) => k + 1); setFlash(x.note || 'Confirmed.'); }
          catch (e: any) { setErr(e?.message || String(e)); }
        },
      },
    ]
    : [];

  return (
    <div>
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <Lead>
        How often each kind of pool is inspected, and which of them this council’s <b>adopted programme</b> treats as
        ones the Act requires. The months are the council’s. <b>Confirming a class</b> records that a person here read
        the programme and said this row matches it, and it gates exactly one thing: the figures in the statutory
        annual report. Nothing else in the module behaves differently for a confirmed class.
      </Lead>
      <div className="lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card">
        Every class ships <b>unconfirmed</b>, and that is not an oversight. Five published council pool programmes and
        a law firm’s commentary were read while this was built and they disagree with each other about the
        multi-dwelling threshold, caravan parks, family day care and the exemptions. A product that had picked one
        reading and ticked these boxes for you would be putting a statutory assertion in your council’s mouth. The
        guidance on each class says what the sources actually said.
      </div>
      <DataGrid gridId="poolfire:classes" columns={cols} rows={rows} error={err} actions={actions}
        createLabel={canConfig ? 'New class' : undefined} onCreate={canConfig ? () => setEdit({}) : undefined}
        empty={emptyState('No pool classes.', 'Six ship with the product. If this list is empty, no pool can be put on a cycle at all.')} />
      {edit && <PoolClassForm c={edit} onClose={() => setEdit(null)}
        onSaved={(note) => { setEdit(null); setKey((k) => k + 1); setFlash(note); }} />}
    </div>
  );
}

function PoolClassForm({ c, onClose, onSaved }: { c: any; onClose: () => void; onSaved: (note: string) => void }) {
  const [f, setF] = useState<any>({
    id: c.id, code: c.code || '', name: c.name || '',
    inspectionMonths: c.inspectionMonths ?? '', statutoryBasis: c.statutoryBasis || '',
    guidance: c.guidance || '', isActive: c.isActive !== false,
  });
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  async function save() {
    setErr(null);
    try { const r: any = await api.poolSaveClass(f); onSaved(r.note || 'Saved.'); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }
  return (
    <Drawer title={c.id ? 'Edit the class' : 'New class'} width={600} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label" htmlFor={form.id('name')}>Name<RequiredMark /></label>
      <input {...form.require('name', 'Name', f.name)} className="lg-input" value={f.name}
        onChange={(e) => setF((s: any) => ({ ...s, name: e.target.value }))} />
      {!c.id && <>
        <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Code</label>
        <input className="lg-input" value={f.code} placeholder="made from the name if left blank"
          onChange={(e) => setF((s: any) => ({ ...s, code: e.target.value }))} />
      </>}
      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Inspected every (months)</label>
      <input type="number" min={1} max={240} className="lg-input lg-pool-fire-workspace__pool-register-select" value={f.inspectionMonths}
        placeholder="blank for no cycle"
        onChange={(e) => setF((s: any) => ({ ...s, inspectionMonths: e.target.value }))} />
      <div className="lg-fs-md lg-text-muted lg-mt-1 lg-mb-2">
        Leave it blank only where the council means it: a pool in a class with no months <b>never becomes due and
        never appears as overdue</b>. Changing this reschedules every pool in the class that has no frequency of its
        own, and the save says how many.
      </div>
      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">The provision the council’s programme relies on</label>
      <input className="lg-input" value={f.statutoryBasis} placeholder="in your council’s own words"
        onChange={(e) => setF((s: any) => ({ ...s, statutoryBasis: e.target.value }))} />
      <div className="lg-fs-md lg-text-muted lg-mb-2 lg-pool-fire-workspace__new-pool-block">
        Required before the class can be <b>confirmed</b>, and changing it <b>clears an existing confirmation</b>,
        because a confirmation is a record about a particular provision and not a permanent tick. Nothing in this
        product checks the provision: it is the council’s reading, recorded in the council’s words.
      </div>
      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Guidance for officers</label>
      <textarea className="lg-input lg-pool-fire-workspace__pool-class-form-textarea" value={f.guidance}
        onChange={(e) => setF((s: any) => ({ ...s, guidance: e.target.value }))} />
      <label className="lg-fs-md lg-flex lg-items-center lg-gap-2 lg-mt-2">
        <input type="checkbox" checked={f.isActive !== false}
          onChange={(e) => setF((s: any) => ({ ...s, isActive: e.target.checked }))} />
        In use
      </label>
    </Drawer>
  );
}

// ===========================================================================
// SETTINGS
// ===========================================================================
function Settings({ canConfig }: { canConfig: boolean }) {
  const [f, setF] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const form = useDialogForm();
  useEffect(() => { api.poolSettings().then(setF).catch((e: any) => setErr(e?.message || String(e))); }, []);
  if (err && !f) return <div className="lg-err" role="alert">The settings could not be loaded. {err}</div>;
  if (!f) return <div className="lg-text-muted">Loading…</div>;

  async function save() {
    setErr(null);
    try { const r: any = await api.poolSaveSettings(f); setF((s: any) => ({ ...s, ...r })); setFlash(r.note || 'Saved.'); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }
  const set = (k: string) => (e: any) => setF((s: any) => ({ ...s, [k]: e.target.value }));

  return (
    <div className="lg-pool-fire-workspace__settings-col">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <Lead>
        <b>Every figure on this screen is your council’s, and none of it came from this product.</b> The sources read
        while this module was built disagree with each other about the intervals and the periods, and not one of them
        states the fee cap, the deadline to rectify or a penalty. So the product ships the figures a council is most
        likely to adopt, calls them settings, and never prints them as law.
      </Lead>

      <Block title="Pools">
        <div className="lg-flex lg-gap-3 lg-wrap">
          <div className="lg-pool-fire-workspace__pool-register-select-2"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">A certificate runs for (months)</label>
            <input type="number" min={1} className="lg-input" disabled={!canConfig} value={f.certificateMonths ?? ''} onChange={set('certificateMonths')} /></div>
          <div className="lg-pool-fire-workspace__new-pool-col-3"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Inspected every (months), by default</label>
            <input type="number" min={1} className="lg-input" disabled={!canConfig} value={f.defaultInspectionMonths ?? ''} onChange={set('defaultInspectionMonths')} /></div>
          <div className="lg-pool-fire-workspace__pool-register-select-2"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Days to put a barrier right</label>
            <input type="number" min={1} className="lg-input" disabled={!canConfig} value={f.rectifyDays ?? ''} onChange={set('rectifyDays')} /></div>
          <div className="lg-pool-fire-workspace__new-pool-col-2"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">A purchaser’s grace period (days)</label>
            <input type="number" min={1} className="lg-input" disabled={!canConfig} value={f.newOwnerDays ?? ''} onChange={set('newOwnerDays')} /></div>
          <div className="lg-pool-fire-workspace__amend-pool-col"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">An occupation certificate counts for (months)</label>
            <input type="number" min={1} className="lg-input" disabled={!canConfig} value={f.occupationCertificateMonths ?? ''} onChange={set('occupationCertificateMonths')} /></div>
          <div className="lg-pool-fire-workspace__new-pool-col-2"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Business days to inspect before a sale</label>
            <input type="number" min={1} className="lg-input" disabled={!canConfig} value={f.preSaleBusinessDays ?? ''} onChange={set('preSaleBusinessDays')} /></div>
          <div className="lg-pool-fire-workspace__new-pool-col-2"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Days to attend a complaint</label>
            <input type="number" min={1} className="lg-input" disabled={!canConfig} value={f.complaintDays ?? ''} onChange={set('complaintDays')} /></div>
        </div>
        <div className="lg-fs-md lg-text-muted lg-mt-2">
          The grace period is the one worth reading twice. It is the time a purchaser has after completion to put a
          barrier right where they bought on a certificate of non-compliance, and it does <b>not</b> apply where the
          inspection identified a significant risk: there the barrier has to be fixed before the property changes
          hands. The product enforces that distinction; it does not assert the number of days.
        </div>
      </Block>

      <Block title="Fire safety statements">
        <div className="lg-flex lg-gap-3 lg-wrap">
          <div className="lg-pool-fire-workspace__pool-register-select-2"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">A statement covers (months)</label>
            <input type="number" min={1} className="lg-input" disabled={!canConfig} value={f.statementMonths ?? ''} onChange={set('statementMonths')} /></div>
          <div className="lg-pool-fire-workspace__record-pool-inspection-col"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Assessment window before it (days)</label>
            <input type="number" min={1} className="lg-input" disabled={!canConfig} value={f.annualWindowDays ?? ''} onChange={set('annualWindowDays')} /></div>
          <div className="lg-pool-fire-workspace__settings-col-2"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Window for a supplementary statement (days)</label>
            <input type="number" min={1} className="lg-input" disabled={!canConfig} value={f.supplementaryWindowDays ?? ''} onChange={set('supplementaryWindowDays')} /></div>
        </div>
        <div className="lg-fs-md lg-text-muted lg-mt-2">
          The window has to be <b>shorter than the cycle</b> or every statement would be in time whenever it was
          assessed, and the save refuses that in a sentence rather than leaving a constraint to answer.
        </div>
        <label className="lg-fs-md lg-flex lg-items-center lg-gap-2 lg-mt-3">
          <input type="checkbox" disabled={!canConfig} checked={f.refuseSelfSigned !== false}
            onChange={(e) => setF((s: any) => ({ ...s, refuseSelfSigned: e.target.checked }))} />
          Refuse a statement whose signer is also its assessor
        </label>
        <div className="lg-fs-md lg-text-muted lg-mt-1">
          On by default. The owner issues the statement and an accredited practitioner carries out the assessment,
          and they are two people. A council that wants to decide case by case switches this off: the check still
          runs and still reports it, and accepting it then becomes a recorded decision rather than a refusal.
        </div>
      </Block>

      <Block title="Chasing it">
        <div className="lg-flex lg-gap-3 lg-wrap">
          <div className="lg-pool-fire-workspace__new-pool-col-2"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Days of warning on the worklist</label>
            <input type="number" min={0} className="lg-input" disabled={!canConfig} value={f.reminderLeadDays ?? ''} onChange={set('reminderLeadDays')} /></div>
          <div className="lg-pool-fire-workspace__amend-pool-col"><label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Overdue by this many days is escalated</label>
            <input type="number" min={1} className="lg-input" disabled={!canConfig} value={f.overdueEscalateDays ?? ''} onChange={set('overdueEscalateDays')} /></div>
        </div>
        <div className="lg-fs-md lg-text-muted lg-mt-2">
          Escalation here means the worklist separates them out. It does not send anything and it does not give an
          order: an order is given in Orders &amp; Notices, on a provision the council has confirmed.
        </div>
      </Block>

      <Block title="What the resident app shows">
        <label className="lg-fs-md lg-flex lg-items-center lg-gap-2">
          <input type="checkbox" disabled={!canConfig} checked={f.portalPools !== false}
            onChange={(e) => setF((s: any) => ({ ...s, portalPools: e.target.checked }))} />
          Let an owner see their own pool
        </label>
        <label className="lg-fs-md lg-flex lg-items-center lg-gap-2 lg-mt-2">
          <input type="checkbox" disabled={!canConfig} checked={f.portalFireSafety !== false}
            onChange={(e) => setF((s: any) => ({ ...s, portalFireSafety: e.target.checked }))} />
          Let an owner see their own building’s schedule and statements
        </label>
        <label className="lg-fs-md lg-flex lg-items-center lg-gap-2 lg-mt-2">
          <input type="checkbox" disabled={!canConfig} checked={!!f.portalLodgement}
            onChange={(e) => setF((s: any) => ({ ...s, portalLodgement: e.target.checked }))} />
          Let an owner lodge a statement through the app
        </label>
        <div className="lg-fs-md lg-text-muted lg-mt-1">
          Lodgement is <b>off</b> by default, deliberately. A statement is a signed instrument with a practitioner’s
          accreditation on it, and a council that takes one through a web form without the document behind it has a
          record of a form rather than a statement. An owner can always see what is owed and when, which is the part
          that saves the council the phone call.
        </div>
      </Block>

      <div className="lg-mt-4 lg-fs-md lg-mb-3 lg-pool-fire-workspace__dashboard-card-2">
        <b>The wording is not ours to write.</b> What a council puts on a certificate of compliance, and what it says
        to an owner whose statement is overdue, are statements the council makes to a resident. Both ship blank:
        wording this product invented would be worse than none, because it would be printed and relied on.
      </div>
      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Wording on a certificate of compliance</label>
      <textarea className="lg-input lg-pool-fire-workspace__revoke-exemption-textarea" disabled={!canConfig} value={f.certificateWording || ''}
        onChange={set('certificateWording')} />
      <label className="lg-block lg-fs-md lg-fw-600 lg-pool-fire-workspace__new-pool-label">Wording when a statement is overdue</label>
      <textarea className="lg-input lg-pool-fire-workspace__revoke-exemption-textarea" disabled={!canConfig} value={f.overdueWording || ''}
        onChange={set('overdueWording')} />

      {canConfig && <div className="lg-mt-4">{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save settings</button></div>}
    </div>
  );
}

// ===========================================================================
function Group({ title, n, note, children }: { title: string; n: number; note?: string; children: any }) {
  if (!n) return null;
  return (
    <div className="lg-mb-4">
      <div className="lg-fw-700 lg-text-brand lg-pool-fire-workspace__group-block">{title} · {n}</div>
      {note && <div className="lg-fs-md lg-text-muted lg-mb-1">{note}</div>}
      {children}
    </div>
  );
}
function Row({ left, right, tone, onClick }: {
  left: string; right: string; tone: 'bad' | 'warning' | 'waiting' | 'progress' | 'neutral'; onClick: () => void;
}) {
  return (
    <button onClick={onClick} className="lg-flex lg-w-full lg-text-left lg-gap-3 lg-items-center lg-pointer lg-fs-md lg-pool-fire-workspace__row-btn">
      <span title={left} className="lg-flex-1 lg-nowrap lg-pool-fire-workspace__row-text lg-pool-fire-workspace__span-i1">{left}</span>
      <StatusChip label={right} tone={tone} />
    </button>
  );
}
function Stat({ label, v, color }: { label: string; v: any; color?: string }) {
  return <div><div className="lg-fs-xl lg-fw-800 lg-pool-fire-workspace__div-i12" style={cssVars({ '--lg-pool-fire-workspace-i12-color': cssPx(color || PURPLE) })}>{v}</div><div className="lg-fs-sm lg-text-muted">{label}</div></div>;
}
function Field({ label, children }: { label: string; children: any }) {
  return (
    <div className="lg-flex lg-gap-3 lg-fs-md lg-pool-fire-workspace__field-box">
      <span className="lg-text-muted lg-shrink-0 lg-pool-fire-workspace__new-pool-col-5">{label}</span>
      <span className="lg-flex-1 lg-pool-fire-workspace__span-i1">{children}</span>
    </div>
  );
}
function Block({ title, children }: { title: string; children: any }) {
  return <div className="lg-mt-4">
    <div className="lg-fw-700 lg-text-brand lg-pool-fire-workspace__group-block">{title}</div>
    {children}
  </div>;
}

// Home landing reuses this module dashboard as a tab.
export { Dashboard as PoolFireDashboard };
