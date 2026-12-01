import { ResidentApplicationsPanel } from './ResidentApplicationsPanel';
import { useEffect, useState } from 'react';
import { Lead } from './ScreenTabs';
import { api } from './api';
import { PURPLE, fmtDate, fmtDateTime, fmtMoney, useFlash, StatusChip, cssVars, cssPx } from './ui';
import { useConfirm, useDialogForm, RequiredMark } from './Dialog';
import { Drawer } from './Drawer';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, GridCol, GridAction, emptyState } from './DataGrid';
import { FileDocuments } from './FileDocuments';
import { KpiTiles, DashCard, DashTwoCol, Worklist, type KpiTile, type WorkItem } from './DashKit';
import { DateInput } from './DateInput';
import './styles/screens/batch5.css';

/* =============================================================================
 * FOOD AND HEALTH INSPECTIONS — the staff side.
 *
 * Five things about this screen are not cosmetic, and each one is here because a
 * rating goes in a shop window and a member of the public reads it:
 *
 *   THERE IS NO FIELD ON THIS SCREEN THAT TAKES A STAR RATING. An officer
 *   records what they found, each finding with its own points, and the score and
 *   the band fall out of the council's thresholds. A screen with a rating
 *   dropdown on it would be a screen where the certificate in the window and the
 *   report behind it can say different things, and the review of a score would
 *   have nothing to review.
 *
 *   AN INSPECTION STARTS CLEAN. Recording a visit creates it with no findings
 *   and therefore a perfect score, and the officer adds what they found. That
 *   order is deliberate: a clean premises is the commonest outcome and should
 *   take one action, and a form that made somebody tick forty compliant boxes is
 *   a form filled in afterwards from memory in the car.
 *
 *   A CRITICAL FAILURE IS SHOWN AS A FLOOR, NOT AS ARITHMETIC. The screen says
 *   so beside the score, because "ten points and three stars" is what a
 *   points-only product would have printed and "ten points, one critical
 *   failure, no grade" is the right answer. The demo data carries that exact
 *   case so it can be seen rather than argued about.
 *
 *   THE REVIEW BUTTON IS HIDDEN ON `canReview` AND THE SERVER STILL REFUSES BY
 *   NAME. A separate permission stops the wrong role; it does not stop the right
 *   role being held by the one person who did the inspection, which at a small
 *   council is the likeliest case of all. The screen does not try to work that
 *   out: it asks, and shows the sentence.
 *
 *   NOTHING ON THIS SCREEN PUBLISHES ANYTHING. The ratings list is PREPARED for
 *   the council to publish through whatever runs its website, and the annual
 *   return is counted off the records for somebody to enter where it is asked
 *   for. Both say so on the screen in those words.
 * ===========================================================================*/

export const HEALTH_TABS: Array<{ key: string; label: string; perm?: string }> = [
  { key: 'dashboard', label: 'Health Dashboard' },
  { key: 'register', label: 'Regulated Premises' },
  { key: 'apps', label: 'Business Registrations from the App' },
  { key: 'worklist', label: 'Needs Attention' },
  { key: 'returns', label: 'Scheme & Returns' },
  { key: 'riskclasses', label: 'Risk Classes', perm: 'health.config' },
  { key: 'settings', label: 'Rating Settings', perm: 'health.config' },
];
const TITLES: Record<string, string> = {
  dashboard: 'Dashboard', register: 'Premises', apps: 'Business Registrations from the App', worklist: 'Needs Attention',
  returns: 'Scheme & Returns', riskclasses: 'Risk Classes', settings: 'Settings',
};

const KINDS: Array<[string, string]> = [
  ['food_retail', 'Food shop'],
  ['food_temporary', 'Temporary food stall'],
  ['mobile_food', 'Mobile food vehicle'],
  ['food_home', 'Home-based food business'],
  ['skin_penetration', 'Skin penetration'],
  ['hairdresser_beauty', 'Hairdresser or beauty'],
  ['public_pool', 'Public pool or spa'],
  ['cooling_tower', 'Cooling tower'],
  ['mortuary', 'Mortuary'],
  ['caravan_park', 'Caravan park'],
  ['boarding_house', 'Boarding house'],
  ['other', 'Something else'],
];
const kindLabel = (k?: string | null) => (KINDS.find((x) => x[0] === k) || [, k || '—'])[1];

const STATUSES: Array<[string, string]> = [
  ['active', 'Trading'],
  ['seasonal', 'Seasonal'],
  ['not_trading', 'Not trading at the moment'],
  ['closed', 'Closed'],
];
const statusLabel = (s?: string | null) => (STATUSES.find((x) => x[0] === s) || [, s || '—'])[1];

const VISIT_KINDS: Array<[string, string]> = [
  ['routine', 'Routine inspection'],
  ['initial', 'First inspection of a new premises'],
  ['re_inspection', 'Re-inspection'],
  ['rating_review', 'Rating review inspection (the business paid for it)'],
  ['complaint', 'Complaint visit'],
  ['follow_up', 'Follow-up visit'],
];
const visitLabel = (k?: string | null) => (VISIT_KINDS.find((x) => x[0] === k) || [, k || '—'])[1];
/** The three that produce a rating. Said on the screen, not inferred from it. */
const RATING_VISITS = ['routine', 'initial', 'rating_review'];

const GROUNDS: Array<[string, string]> = [
  ['code_interpretation', 'How the Code or the Act was interpreted'],
  ['breach_score', 'The points given to one breach'],
  ['total_score', 'The total score'],
  ['breach_category', 'The category a breach was put in'],
];
const groundLabel = (g?: string | null) => (GROUNDS.find((x) => x[0] === g) || [, g || '—'])[1];

const today = () => new Date().toISOString().slice(0, 10);

/** The rating, as a thing you can look at. Zero stars is not nought out of five:
 *  it is NO GRADE, which is a different statement, so it is never drawn as empty
 *  stars. */
function Rating({ stars, band, points, critical }: {
  stars?: number | null; band?: string | null; points?: number | null; critical?: boolean;
}) {
  if (stars === null || stars === undefined) {
    return <span className="lg-text-muted lg-fs-md">no rating from this visit</span>;
  }
  const n = Number(stars);
  if (n === 0) {
    return <span className="lg-fw-700 lg-text-danger">
      {band || 'No grade'}
      {critical ? <span className="lg-ml-2"><StatusChip label="critical failure" tone="bad" /></span> : null}
      {points !== null && points !== undefined ? <span className="lg-text-muted lg-fw-400"> · {points} points</span> : null}
    </span>;
  }
  return <span className="lg-fw-700 lg-text-success">
    <span aria-hidden className="lg-health-workspace__rating-text">{'★'.repeat(n)}</span>
    <span className="lg-ml-2">{n} stars{band ? ` · ${band}` : ''}</span>
    {points !== null && points !== undefined ? <span className="lg-text-muted lg-fw-400"> · {points} points</span> : null}
  </span>;
}

export function HealthWorkspace({ tab = 'dashboard', canEdit = true, canReview = false, canConfig = false }: {
  tab?: string; canEdit?: boolean; canReview?: boolean; canConfig?: boolean;
}) {
  const [t, setT] = useState(tab);
  const [regDue, setRegDue] = useState(false);
  const [regKind, setRegKind] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [openInsp, setOpenInsp] = useState<string | null>(null);
  const goRegister = (kind = '', due = false) => { setRegKind(kind); setRegDue(due); setT('register'); };
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Food & Health Inspections', TITLES[t] || 'Premises')} />
      <div className="lg-p-5">
        {t === 'dashboard' && <Dashboard onRegister={goRegister} onWorklist={() => setT('worklist')}
          onRiskClasses={() => setT('riskclasses')} />}
        {t === 'register' && <Register key={`${regKind}|${regDue}`} canEdit={canEdit}
          initialKind={regKind} initialDue={regDue} onOpen={setOpen} />}
        {t === 'worklist' && <WorklistTab onOpen={setOpen} onOpenInspection={setOpenInsp} canReview={canReview} />}
        {t === 'returns' && <Returns />}
        {t === 'riskclasses' && <RiskClasses canConfig={canConfig} />}
        {t === 'apps' && <ResidentApplicationsPanel queue="premises" canEdit={canEdit} />}
        {t === 'settings' && <Settings canConfig={canConfig} />}
      </div>
      {open && <PremisesDrawer id={open} canEdit={canEdit} canConfig={canConfig}
        onOpenInspection={setOpenInsp} onClose={() => setOpen(null)} />}
      {openInsp && <InspectionDrawer id={openInsp} canEdit={canEdit} canReview={canReview}
        onClose={() => setOpenInsp(null)} />}
    </div>
  );
}

// ===========================================================================
// DASHBOARD
// ===========================================================================
function Dashboard({ onRegister, onWorklist, onRiskClasses }: {
  onRegister: (kind?: string, due?: boolean) => void; onWorklist: () => void; onRiskClasses: () => void;
}) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.healthSummary().then((r) => { setD(r); setErr(null); }).catch((e: any) => { setD(null); setErr(e?.message || String(e)); }); }, []);
  if (err) return <div className="lg-err" role="alert">The health dashboard could not be loaded, so none of its figures are shown. {err}</div>;
  if (!d) return <div className="lg-text-muted">Loading…</div>;

  const tiles: KpiTile[] = [
    { label: 'On the register', value: d.active, onClick: () => onRegister(), context: 'premises still trading' },
    { label: 'Overdue', value: d.overdue, onClick: () => onRegister('', true), severity: Number(d.overdue) > 0 ? 'warn' : undefined },
    { label: 'Inspections this year', value: d.inspections, onClick: onWorklist, context: `${d.routine || 0} routine` },
    { label: 'Critical failures', value: d.criticalFailures, severity: Number(d.criticalFailures) > 0 ? 'warn' : undefined, context: 'this financial year' },
  ];

  const waiting: WorkItem[] = [
    { title: 'Reviews of a score to decide', meta: 'and not by the officer who gave it', tag: String(d.openReviews || 0), tagKind: Number(d.openReviews) > 0 ? 'warn' : 'info', onClick: onWorklist },
    { title: 'Premises that never become due', meta: 'no frequency behind them', tag: String(d.noFrequency || 0), tagKind: Number(d.noFrequency) > 0 ? 'warn' : 'info', onClick: onWorklist },
    { title: 'In the rating scheme', meta: 'scored, and given a certificate', tag: String(d.inScheme || 0), tagKind: 'info', onClick: () => onRegister() },
    { title: 'Agreed to publication', meta: 'the council may put these on its website', tag: String(d.published || 0), tagKind: 'info', onClick: () => onRegister() },
  ];

  const ratings: Array<[string, any, string]> = [
    ['Five stars', d.five, 'var(--lg-success)'],
    ['Four stars', d.four, 'var(--lg-green-600-2)'],
    ['Three stars', d.three, 'var(--lg-warning)'],
    ['No grade', d.noGrade, 'var(--lg-danger)'],
  ];
  const rated = Math.max(1, ratings.reduce((n, r) => n + Number(r[1] || 0), 0));
  const worstAreas = (d.byArea || []).slice(0, 6);
  const areaMax = Math.max(1, ...worstAreas.map((a: any) => Number(a.points || 0)));

  return (
    <div>
      <KpiTiles items={tiles} />
      <DashTwoCol
        main={<>
          <DashCard title="The current ratings" sub="one per premises, and each one stands until the next inspection">
            {ratings.map(([label, n, colour]) => (
              <div key={label} className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-mb-2">
                <span className="lg-health-workspace__dashboard-text lg-health-workspace__span-i1">{label}</span>
                <div className="lg-flex-1 lg-health-workspace__dashboard-box">
                  <div className="lg-health-workspace__dashboard-box-2 lg-health-workspace__div-i2" style={cssVars({ '--lg-health-workspace-i2-width': cssPx(`${(Number(n || 0) / rated) * 100}%`), '--lg-health-workspace-i2-background': cssPx(colour) })} />
                </div>
                <span className="lg-text-right lg-fw-700 lg-health-workspace__dashboard-text-2">{Number(n || 0)}</span>
              </div>
            ))}
            <div className="lg-fs-md lg-text-muted lg-mt-2">
              "No grade" is the band a premises gets for going over the points or for <b>any single critical
              failure</b>, whatever the total comes to. A premises on no grade gets no certificate at all rather than one
              saying it did badly, which is the scheme's own rule and the reason the rule exists.
              {Number(d.certificates) > 0 && <> {d.certificates} certificate{Number(d.certificates) === 1 ? ' is' : 's are'} issued and current.</>}
            </div>
          </DashCard>
          {worstAreas.length > 0 && (
            <DashCard title="Where the points are being lost" sub="this financial year, by assessment heading">
              {worstAreas.map((a: any) => (
                <div key={a.areaCode} className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-mb-2">
                  <span className="lg-health-workspace__dashboard-text-3 lg-health-workspace__span-i1">{a.label}</span>
                  <div className="lg-flex-1 lg-health-workspace__dashboard-box">
                    <div className={`lg-health-workspace__dashboard-box-2 lg-health-workspace__div-i4 ${(a.critical > 0) ? 'lg-health-workspace__div-i4--v1a' : 'lg-health-workspace__div-i4--v1b'}`} style={cssVars({ '--lg-health-workspace-i4-width': cssPx(`${(Number(a.points || 0) / areaMax) * 100}%`) })} />
                  </div>
                  <span className="lg-text-right lg-fw-700 lg-fs-sm lg-health-workspace__dashboard-text-4">
                    {a.points} pts{a.critical > 0 ? <span className="lg-text-danger"> · {a.critical} crit</span> : null}
                  </span>
                </div>
              ))}
              <div className="lg-fs-md lg-text-muted lg-mt-2">
                The heading an area loses most points on is the one worth a letter to every business in the area, which
                is the only thing a council can do once rather than four hundred times.
              </div>
            </DashCard>
          )}
        </>}
        rail={<>
          <DashCard title="Waiting on the council" pad={false}>
            <Worklist items={waiting} />
          </DashCard>
          {Number(d.noFrequency) > 0 && (
            <DashCard title="Premises on no cycle">
              <div className="lg-fw-800 lg-text-warning lg-health-workspace__dashboard-box-3">{d.noFrequency}</div>
              <div className="lg-fs-md lg-text-muted lg-mt-1">
                These will never come up on the worklist and will never be overdue, because nothing says how often to
                see them. One risk class ships without a frequency on purpose, for the premises a council looks at on
                request, so some of these may be right. <button className="lg-health-workspace__link-btn" onClick={onRiskClasses}>Check the risk classes</button>
              </div>
            </DashCard>
          )}
          <DashCard title="What a review did to a score">
            <div className="lg-flex lg-gap-5 lg-wrap">
              <Stat label="Raised" v={d.reviewsUp || 0} color="var(--lg-success)" />
              <Stat label="Unchanged" v={d.reviewsUnchanged || 0} />
              <Stat label="Lowered" v={d.reviewsDown || 0} color="var(--lg-danger)" />
            </div>
            <div className="lg-fs-md lg-text-muted lg-mt-2">
              A review that could only help would not be a review. "Lowered" being above nought is the number that
              shows the council told businesses the truth before they asked.
            </div>
          </DashCard>
          <DashCard title="What the inspections led to">
            <div className="lg-flex lg-gap-5 lg-wrap">
              <Stat label="Re-inspections" v={d.reInspections || 0} />
              <Stat label="Complaint visits" v={d.complaintVisits || 0} />
              <Stat label="Orders" v={d.orders || 0} />
              <Stat label="Penalty notices" v={d.penaltyNotices || 0} />
            </div>
            <div className="lg-fs-md lg-text-muted lg-mt-2">
              The orders are improvement notices and prohibition orders, given in Orders & Notices and linked back to
              the inspection. They are not written from here, so the provision on them is one the council confirmed
              against the Act.
            </div>
          </DashCard>
        </>}
      />
    </div>
  );
}

// ===========================================================================
// THE REGISTER
// ===========================================================================
function Register({ canEdit, initialKind = '', initialDue = false, onOpen }: {
  canEdit: boolean; initialKind?: string; initialDue?: boolean; onOpen: (id: string) => void;
}) {
  const [rows, setRows] = useState<any[]>([]);
  const [kind, setKind] = useState(initialKind);
  const [status, setStatus] = useState('');
  const [due, setDue] = useState(initialDue);
  const [search, setSearch] = useState('');
  const [key, setKey] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  useEffect(() => {
    const h = setTimeout(() => api.healthList({
      kind: kind || undefined, status: status || undefined,
      due: due ? 'true' : undefined, search: search.trim() || undefined,
    }).then((r) => { setRows(r); setErr(null); })
      .catch((e: any) => { setRows([]); setErr(e?.message || String(e)); }), 180);
    return () => clearTimeout(h);
  }, [kind, status, due, search, key]);
  const reload = (m?: string) => { setKey((k) => k + 1); if (m) setFlash(m); };

  const cols: GridCol[] = [
    { key: 'premisesNumber', label: 'Reference', width: 105, render: (r) => <b className="lg-text-brand">{r.premisesNumber}</b> },
    { key: 'tradingName', label: 'Trading as' },
    { key: 'premisesKind', label: 'Kind', width: 150, render: (r) => kindLabel(r.premisesKind), value: (r) => r.premisesKind },
    { key: 'address', label: 'Where', render: (r) => r.propertyAddress || r.addressText || '—', value: (r) => r.propertyAddress || r.addressText || '' },
    { key: 'proprietorName', label: 'Proprietor', render: (r) => r.proprietorName || <span className="lg-text-warning">nobody named</span>, value: (r) => r.proprietorName || '' },
    {
      key: 'nextDueOn', label: 'Next due', width: 120,
      render: (r) => (r.nextDueOn
        ? <span className={`lg-fw-600 ${(String(r.nextDueOn).slice(0, 10) < today()) ? 'lg-health-workspace__span-i5--v1a' : ''}`}>{fmtDate(r.nextDueOn)}</span>
        : <span className="lg-text-muted" title="Nothing says how often to see this premises, so it never becomes due.">not on a cycle</span>),
      value: (r) => r.nextDueOn || '',
    },
    {
      key: 'stars', label: 'Rating', width: 190,
      render: (r) => (r.inRatingScheme
        ? <Rating stars={r.stars} band={r.ratingBand} points={r.points} />
        : <span className="lg-text-muted lg-fs-md">outside the scheme</span>),
      value: (r) => (r.stars === null || r.stars === undefined ? -1 : Number(r.stars)),
    },
    { key: 'status', label: 'Status', width: 120, render: (r) => statusLabel(r.status), value: (r) => r.status },
  ];

  const actions: GridAction[] = [{ label: 'Open', onClick: (r) => onOpen(r.id) }];

  return (
    <div>
      {flashRegion}
      <Lead>
        Every premises this council has to go and look at, and how often. A premises becomes due a set number of months
        after it was last seen, from its <b>risk class</b> or from a frequency of its own, and a premises with neither
        never becomes due at all. The <b>rating</b> is worked out from what an officer found, never typed: the points
        come from the findings and the band from the council's own thresholds.
      </Lead>
      <div className="lg-flex lg-gap-2 lg-mb-3 lg-items-center lg-wrap">
        <select aria-label="Filter by kind of premises" className="lg-input lg-mb-0 lg-health-workspace__register-select" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">Every kind</option>
          {KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <select aria-label="Filter by status" className="lg-input lg-mb-0 lg-health-workspace__register-select-2" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Still on the register</option>
          {STATUSES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <input aria-label="Find a premises by its reference, trading name, address or proprietor"
          placeholder="Reference, name, address or proprietor"
          className="lg-input lg-mb-0 lg-health-workspace__register-input" value={search} onChange={(e) => setSearch(e.target.value)} />
        <label className="lg-fs-md lg-flex lg-items-center lg-gap-2">
          <input type="checkbox" checked={due} onChange={(e) => setDue(e.target.checked)} />
          Past its inspection date
        </label>
      </div>
      <DataGrid gridId="health:register" columns={cols} rows={rows} error={err} actions={actions}
        createLabel={canEdit ? 'Add a premises' : undefined} onCreate={canEdit ? () => setCreating(true) : undefined}
        onRowClick={(r) => onOpen(r.id)}
        empty={emptyState('No regulated premises on the register yet.',
          'A council of any size holds between two hundred and a thousand of these, and the register exists as a spreadsheet in most environmental health teams. Load it in Set Up Your Council rather than keying it: the file takes a last inspection date per row, and without that every premises falls due on the day you go live.')} />
      {creating && <NewPremises onClose={() => setCreating(false)} onSaved={(n) => { setCreating(false); reload(`${n} added to the register.`); }} />}
    </div>
  );
}

// ===========================================================================
// ADDING A PREMISES
// ===========================================================================
function NewPremises({ onClose, onSaved }: { onClose: () => void; onSaved: (ref: string) => void }) {
  const [classes, setClasses] = useState<any[]>([]);
  const [f, setF] = useState<any>({ premisesKind: 'food_retail', status: 'active', inRatingScheme: true });
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  useEffect(() => { api.healthRiskClasses().then(setClasses).catch((e: any) => setErr(e?.message || String(e))); }, []);
  const rc = classes.find((x) => x.id === f.riskClassId);

  async function save() {
    setErr(null);
    try { const r = await api.healthCreate(f); onSaved(r.premisesNumber); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }

  return (
    <Drawer title="Add a premises" subtitle="Its first routine inspection falls due from the day it opened" width={640} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Add it</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}

      <label className="lg-block lg-health-workspace__lbl" htmlFor={form.id('tradingName')}>Trading as<RequiredMark /></label>
      <input {...form.require('tradingName', 'Trading as', f.tradingName)} className="lg-input" value={f.tradingName || ''}
        placeholder="The name over the door"
        onChange={(e) => setF((s: any) => ({ ...s, tradingName: e.target.value }))} />

      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-health-workspace__dashboard-text-3"><label className="lg-block lg-health-workspace__lbl">Kind of premises</label>
          <select className="lg-input" value={f.premisesKind} onChange={(e) => setF((s: any) => ({ ...s, premisesKind: e.target.value }))}>
            {KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></div>
        <div className="lg-health-workspace__register-select-2"><label className="lg-block lg-health-workspace__lbl">Status</label>
          <select className="lg-input" value={f.status} onChange={(e) => setF((s: any) => ({ ...s, status: e.target.value }))}>
            {STATUSES.filter((x) => x[0] !== 'closed').map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></div>
      </div>

      <label className="lg-block lg-health-workspace__lbl">Address</label>
      <input className="lg-input" value={f.addressText || ''} placeholder="Where it is"
        onChange={(e) => setF((s: any) => ({ ...s, addressText: e.target.value }))} />
      <div className="lg-fs-md lg-text-muted lg-mb-2 lg-health-workspace__new-premises-box">
        A mobile food vehicle or a temporary stall has no property, which is why this can be typed. A premises with
        neither a property nor an address is one nobody can be sent to inspect, so one of the two is required.
      </div>

      <label className="lg-block lg-health-workspace__lbl">Proprietor</label>
      <input className="lg-input" value={f.proprietorName || ''} placeholder="Who answers for the premises"
        onChange={(e) => setF((s: any) => ({ ...s, proprietorName: e.target.value }))} />
      <div className="lg-fs-md lg-text-muted lg-mb-2 lg-health-workspace__new-premises-box">
        This is who an improvement notice is given to. Linking them to the customer register as well is what lets a
        re-inspection fee be charged and lets them see the premises in the resident app.
      </div>
      <label className="lg-block lg-health-workspace__lbl">ABN</label>
      <input className="lg-input" value={f.abn || ''} onChange={(e) => setF((s: any) => ({ ...s, abn: e.target.value }))} />

      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-health-workspace__new-premises-box-2"><label className="lg-block lg-health-workspace__lbl">Risk class</label>
          <select className="lg-input" value={f.riskClassId || ''} onChange={(e) => setF((s: any) => ({ ...s, riskClassId: e.target.value }))}>
            <option value="">Not classified yet</option>
            {classes.map((x) => <option key={x.id} value={x.id}>{x.name}{x.inspectionMonths ? ` · every ${x.inspectionMonths} months` : ' · no cycle'}</option>)}
          </select></div>
        <div className="lg-health-workspace__new-premises-box-3"><label className="lg-block lg-health-workspace__lbl">Its own frequency (months)</label>
          <input type="number" min={1} className="lg-input" value={f.inspectionMonthsOverride || ''} placeholder="uses the class"
            onChange={(e) => setF((s: any) => ({ ...s, inspectionMonthsOverride: e.target.value }))} /></div>
      </div>
      {rc && !rc.inspectionMonths && !f.inspectionMonthsOverride && (
        <div className="lg-health-workspace__warn-box">
          <b>{rc.name} has no frequency set</b>, so this premises will never become due and will never be overdue. That
          is right for a class a council deliberately keeps off the cycle and looks at on request. If it is not what you
          meant, give this premises a frequency of its own or set the months on the class.
        </div>
      )}
      <label className="lg-block lg-health-workspace__lbl">Trading since</label>
      <DateInput type="date" className="lg-input" wrapClassName="lg-date-input--fill lg-health-workspace__dateinput-wrap-i3" value={f.openedOn || ''}
        onChange={(e) => setF((s: any) => ({ ...s, openedOn: e.target.value }))} />
      <div className="lg-fs-md lg-text-muted lg-mb-2 lg-health-workspace__new-premises-box">
        The first routine inspection is due from this date rather than a cycle later: a new food business is the one a
        council most wants to see early.
      </div>

      <label className="lg-fs-md lg-flex lg-items-center lg-gap-2 lg-mt-3">
        <input type="checkbox" checked={f.inRatingScheme !== false}
          onChange={(e) => setF((s: any) => ({ ...s, inRatingScheme: e.target.checked }))} />
        In the rating scheme
      </label>
      <div className="lg-fs-md lg-text-muted lg-mt-1">
        A premises in the scheme is scored and gets a certificate for the window. A temporary stall, a mobile vehicle
        and a premises licensed and audited by the Food Authority are usually outside it, and a premises outside the
        scheme is still inspected and still scored: what it does not get is a certificate.
      </div>

      <label className="lg-fs-md lg-flex lg-items-center lg-gap-2 lg-mt-3">
        <input type="checkbox" checked={!!f.publishConsent}
          onChange={(e) => setF((s: any) => ({ ...s, publishConsent: e.target.checked }))} />
        The proprietor has agreed the council may publish the rating
      </label>
      <div className="lg-fs-md lg-text-muted lg-mt-1">
        Off unless somebody has actually agreed. iConciergeCRM publishes nothing itself; this is what decides whether a premises
        appears in the list the council takes away and puts on its own website.
      </div>

      <label className="lg-block lg-health-workspace__lbl">File note</label>
      <textarea className="lg-input lg-health-workspace__new-premises-textarea" value={f.notes || ''}
        onChange={(e) => setF((s: any) => ({ ...s, notes: e.target.value }))} />
      <div className="lg-fs-md lg-text-muted lg-health-workspace__new-premises-box">
        Internal, and not part of any report left on the premises. Access notes belong here: "through the rear lane",
        "dog on site".
      </div>
    </Drawer>
  );
}

// ===========================================================================
// ONE PREMISES
// ===========================================================================
function PremisesDrawer({ id, canEdit, canConfig, onOpenInspection, onClose }: {
  id: string; canEdit: boolean; canConfig: boolean;
  onOpenInspection: (inspId: string) => void; onClose: () => void;
}) {
  const [p, setP] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [act, setAct] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-flash--mb10');
  const load = () => api.healthGet(id).then((r) => { setP(r); setErr(null); }).catch((e: any) => setErr(e?.message || String(e)));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [id]);
  const done = (m: string) => { setAct(null); setFlash(m); load(); };

  if (!p) {
    return <Drawer title="Premises" width={880} onClose={onClose}>
      {err ? <div className="lg-err" role="alert">That premises could not be loaded. {err}</div> : <div className="lg-text-muted">Loading…</div>}
    </Drawer>;
  }
  const closed = p.status === 'closed';
  const overdue = !closed && p.nextDueOn && String(p.nextDueOn).slice(0, 10) < today();

  return (
    <Drawer title={`${p.premisesNumber} · ${p.tradingName}`} width={880} onClose={onClose}
      subtitle={<span className="lg-ml-3 lg-fs-md">{kindLabel(p.premisesKind)} · {statusLabel(p.status)}</span>}
      headerActions={<>
        {canEdit && !closed && <button className="lg-health-workspace__hdr-btn" onClick={() => setAct('inspect')}>Record an inspection</button>}
        {canEdit && <button className="lg-health-workspace__hdr-btn" onClick={() => setAct('edit')}>Amend</button>}
        {canEdit && p.inRatingScheme && !closed && <button className="lg-health-workspace__hdr-btn" onClick={() => setAct('reviewcharge')}>Charge a rating review</button>}
        {canEdit && !closed && <button className="lg-health-workspace__hdr-btn" onClick={() => setAct('close')}>Premises has closed</button>}
      </>}>
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}

      {closed && (
        <div className="lg-health-workspace__info-box">
          This premises closed on <b>{fmtDate(p.closedOn)}</b>. It is off the inspection program and its rating is no
          longer current. The file is kept: everything on it is disposed of seven years after the closing date, which is
          the only date on an inspection program that means "finished".
        </div>
      )}
      {!closed && !p.nextDueOn && (
        <div className="lg-health-workspace__warn-box">
          Nothing says how often to inspect this premises, so it will <b>never become due</b> and will never be
          overdue. Give it a risk class with a frequency, or a frequency of its own.
        </div>
      )}
      {overdue && (
        <div className="lg-health-workspace__warn-box">
          This premises was due to be inspected by <b>{fmtDate(p.nextDueOn)}</b>.
        </div>
      )}

      <div className="lg-flex lg-gap-7 lg-wrap lg-mb-3 lg-mt-3">
        <Stat label="Next due" v={p.nextDueOn ? fmtDate(p.nextDueOn) : 'not on a cycle'} color={overdue ? 'var(--lg-danger)' : undefined} />
        <Stat label="Frequency" v={p.effectiveMonths ? `every ${p.effectiveMonths} months` : 'none'} />
        <Stat label="Inspections" v={(p.inspections || []).length} />
        {p.inRatingScheme && <Stat label="Current rating" v={p.liveRating ? (Number(p.liveRating.stars) === 0 ? p.liveRating.band : `${p.liveRating.stars} stars`) : 'none yet'}
          color={p.liveRating && Number(p.liveRating.stars) === 0 ? 'var(--lg-danger)' : p.liveRating ? 'var(--lg-success)' : undefined} />}
      </div>

      <Field label="Where">{p.propertyAddress || p.addressText || '—'}</Field>
      <Field label="Proprietor">
        {p.proprietorName || <span className="lg-text-warning">nobody named</span>}
        {p.abn ? <span className="lg-text-muted"> · ABN {p.abn}</span> : null}
      </Field>
      <Field label="On the customer register">
        {p.customerName || <span className="lg-text-warning">
          not linked, so no fee can be charged and the proprietor cannot see this premises in the app
        </span>}
      </Field>
      {p.permitNumber && <Field label="Registration">{p.permitNumber} · {p.permitStatus}{p.permitExpiry ? ` · expires ${fmtDate(p.permitExpiry)}` : ''}</Field>}
      <Field label="Risk class">
        {p.riskClassName || 'not classified'}
        {p.classPriority ? <span className="lg-text-muted"> · {p.classPriority}</span> : null}
        {p.inspectionMonthsOverride ? <span className="lg-text-muted"> · overridden to {p.inspectionMonthsOverride} months for this premises</span> : null}
      </Field>
      <Field label="In the rating scheme">
        {p.inRatingScheme ? 'Yes, so it is scored and gets a certificate' : 'No, so it is inspected and scored but gets no certificate'}
      </Field>
      <Field label="Publication">
        {p.publishConsent
          ? 'The proprietor has agreed the council may publish the rating. iConciergeCRM publishes nothing itself: the list is prepared for the council to publish through whatever runs its website.'
          : 'The proprietor has not agreed to publication, so this premises is not in the list the council takes away.'}
      </Field>
      <Field label="Trading since">{p.openedOn ? fmtDate(p.openedOn) : '—'}</Field>
      {p.notes && <Field label="File note">{p.notes}</Field>}

      {/* ---- THE INSPECTIONS ------------------------------------------------ */}
      <Block title="Inspections">
        {(p.inspections || []).length === 0 && (
          <div className="lg-text-muted lg-fs-md">
            Nothing recorded. The history before go-live is deliberately not loadable: an inspection says an officer
            stood in a kitchen on a day and found a specific list of things, and the score follows from that list.
          </div>
        )}
        {(p.inspections || []).map((i: any) => (
          <div key={i.id} className="lg-health-workspace__panel">
            <div className="lg-flex lg-gap-3 lg-items-baseline lg-wrap">
              <button className="lg-health-workspace__link-btn" onClick={() => onOpenInspection(i.id)}><b>{i.inspectionNumber}</b></button>
              <span className="lg-fs-md">{visitLabel(i.kind)}</span>
              <span className="lg-fs-md lg-text-muted">{fmtDate(i.inspectedOn)}{i.announced ? ' · announced' : ' · unannounced'}</span>
              {i.ratingSupersededAt && <span className="lg-fs-sm lg-text-muted">superseded</span>}
              {i.openReviews > 0 && <StatusChip label="review open" tone="waiting" />}
            </div>
            <div className="lg-mt-1">
              <Rating stars={i.stars} band={i.ratingBand} points={i.points} critical={i.criticalFailure} />
              <span className="lg-fs-md lg-text-muted lg-ml-2">
                {i.itemCount} finding{i.itemCount === 1 ? '' : 's'}
              </span>
            </div>
            {(i.certificateIssuedAt || i.orderNumber || i.noticeNumber || i.chargeNumber) && (
              <div className="lg-fs-md lg-text-muted lg-mt-1">
                {i.certificateIssuedAt && <>Certificate issued {fmtDate(i.certificateIssuedAt)}{i.certificateReturnedAt ? ` · returned ${fmtDate(i.certificateReturnedAt)}` : ''}. </>}
                {i.orderNumber && <>Order {i.orderNumber} ({i.orderStage}). </>}
                {i.noticeNumber && <>Penalty notice {i.noticeNumber}. </>}
                {i.chargeNumber && <>Charge {i.chargeNumber}{Number(i.chargeBalance) > 0 ? ` · ${fmtMoney(i.chargeBalance)} outstanding` : ' · paid'}. </>}
              </div>
            )}
          </div>
        ))}
      </Block>

      <FileDocuments register="premises" recordId={p.id} title="Documents on this premises" />

      {/* ---- HISTORY -------------------------------------------------------- */}
      <Block title="History">
        {(p.events || []).length === 0 && <div className="lg-text-muted lg-fs-md">Nothing yet.</div>}
        {(p.events || []).map((e: any, n: number) => (
          <div key={n} className="lg-flex lg-gap-3 lg-fs-md lg-health-workspace__premises-drawer-box">
            <span className="lg-text-muted lg-shrink-0 lg-health-workspace__premises-drawer-text">{fmtDateTime(e.at)}</span>
            <span className="lg-flex-1">{e.detail || e.kind}{e.officerName ? <span className="lg-text-muted"> · {e.officerName}</span> : null}</span>
          </div>
        ))}
      </Block>

      {act === 'inspect' && <RecordInspection p={p} onClose={() => setAct(null)}
        onSaved={(n, note) => { done(`${n} recorded. ${note}`); }} />}
      {act === 'edit' && <AmendPremises p={p} canConfig={canConfig} onClose={() => setAct(null)} onSaved={() => done('Saved.')} />}
      {act === 'close' && <ClosePremises p={p} onClose={() => setAct(null)} onSaved={() => done('Recorded as closed.')} />}
      {act === 'reviewcharge' && <RatingReviewCharge p={p} onClose={() => setAct(null)} onSaved={(m) => done(m)} />}
    </Drawer>
  );
}

// ---- Recording a visit ----------------------------------------------------
function RecordInspection({ p, onClose, onSaved }: {
  p: any; onClose: () => void; onSaved: (ref: string, note: string) => void;
}) {
  const [f, setF] = useState<any>({ kind: 'routine', inspectedOn: today() });
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  const rates = RATING_VISITS.includes(f.kind);

  async function save() {
    setErr(null);
    try { const r = await api.healthInspect(p.id, f); onSaved(r.inspectionNumber, r.note || ''); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }

  return (
    <Drawer title="Record an inspection" subtitle={p.tradingName} width={600} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Record the visit</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}

      <div className="lg-health-workspace__info-box">
        The visit is recorded <b>with a clean score</b> and you add what you found afterwards. That is on purpose: a
        premises where nothing was wrong is the commonest outcome and should take one action, and the points and the
        rating are worked out from the findings rather than typed.
      </div>

      <label className="lg-block lg-health-workspace__lbl">Kind of visit</label>
      <select className="lg-input" value={f.kind} onChange={(e) => setF((s: any) => ({ ...s, kind: e.target.value }))}>
        {VISIT_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </select>
      <div className="lg-fs-md lg-text-muted lg-mb-2 lg-health-workspace__new-premises-box">
        {rates
          ? 'This kind of visit produces a rating, which replaces the current one. The certificate in the window stops being current the moment it is recorded.'
          : 'This kind of visit does NOT produce a rating. A council that re-rated a premises every time somebody rang up about it would be rating the complaint rather than the premises.'}
      </div>
      {f.kind === 'rating_review' && (
        <>
          <div className="lg-health-workspace__warn-box">
            A rating review inspection is <b>paid for before it happens</b>, because the business asked for it. Raise
            the fee from the premises first and put the charge reference here. Tell the business the rating may go
            <b> down</b>: a review that could only help would not be a review.
          </div>
          <label className="lg-block lg-health-workspace__lbl">Charge the business has paid</label>
          <input className="lg-input" value={f.feeChargeId || ''} placeholder="The charge id from Fees & Charges"
            onChange={(e) => setF((s: any) => ({ ...s, feeChargeId: e.target.value }))} />
        </>
      )}

      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-health-workspace__register-select-2"><label className="lg-block lg-health-workspace__lbl">Date of the visit</label>
          <DateInput type="date" className="lg-input" value={f.inspectedOn || ''}
            onChange={(e) => setF((s: any) => ({ ...s, inspectedOn: e.target.value }))} /></div>
        <div className="lg-health-workspace__record-inspection-box"><label className="lg-block lg-health-workspace__lbl">Officer</label>
          <input className="lg-input" value={f.officerName || ''} placeholder="you, unless somebody else went"
            onChange={(e) => setF((s: any) => ({ ...s, officerName: e.target.value }))} /></div>
      </div>

      <label className="lg-fs-md lg-flex lg-items-center lg-gap-2 lg-mt-2">
        <input type="checkbox" checked={!!f.announced}
          onChange={(e) => setF((s: any) => ({ ...s, announced: e.target.checked }))} />
        The premises was told in advance
      </label>
      <div className="lg-fs-md lg-text-muted lg-mt-1">
        Recorded because it matters to what the score means. An unannounced inspection is the one the scheme is built
        on; an announced one is a kitchen that had notice to tidy up.
      </div>

      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-health-workspace__record-inspection-box"><label className="lg-block lg-health-workspace__lbl">Who the report was given to</label>
          <input className="lg-input" value={f.presentName || ''} placeholder="Whoever was on"
            onChange={(e) => setF((s: any) => ({ ...s, presentName: e.target.value }))} /></div>
        <div className="lg-health-workspace__register-select-2"><label className="lg-block lg-health-workspace__lbl">In what capacity</label>
          <input className="lg-input" value={f.presentRole || ''} placeholder="chef, manager, owner"
            onChange={(e) => setF((s: any) => ({ ...s, presentRole: e.target.value }))} /></div>
      </div>
      <div className="lg-fs-md lg-text-muted lg-mb-2 lg-health-workspace__new-premises-box">
        This is the whole of the proof the business was told, which is what an improvement notice and any prosecution
        rest on.
      </div>

      <label className="lg-block lg-health-workspace__lbl">What the visit was about</label>
      <textarea className="lg-input lg-health-workspace__record-inspection-textarea" value={f.detail || ''}
        placeholder="Goes on the report left with the business"
        onChange={(e) => setF((s: any) => ({ ...s, detail: e.target.value }))} />
      <label className="lg-block lg-health-workspace__lbl">File note</label>
      <textarea className="lg-input lg-health-workspace__new-premises-textarea" value={f.notes || ''}
        onChange={(e) => setF((s: any) => ({ ...s, notes: e.target.value }))} />
      <div className="lg-fs-md lg-text-muted lg-health-workspace__new-premises-box">
        Internal, and not part of the report.
      </div>
    </Drawer>
  );
}

// ---- Amending the premises ------------------------------------------------
function AmendPremises({ p, canConfig, onClose, onSaved }: {
  p: any; canConfig: boolean; onClose: () => void; onSaved: () => void;
}) {
  const [classes, setClasses] = useState<any[]>([]);
  const [f, setF] = useState<any>({
    tradingName: p.tradingName, premisesKind: p.premisesKind, status: p.status,
    addressText: p.addressText || '', proprietorName: p.proprietorName || '', abn: p.abn || '',
    riskClassId: p.riskClassId || '', inspectionMonthsOverride: p.inspectionMonthsOverride ?? '',
    inRatingScheme: p.inRatingScheme, publishConsent: p.publishConsent, notes: p.notes || '',
  });
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  useEffect(() => { api.healthRiskClasses().then(setClasses).catch(() => setClasses([])); }, []);

  async function save() {
    setErr(null);
    try { await api.healthUpdate(p.id, f); onSaved(); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }

  return (
    <Drawer title="Amend the premises" subtitle={p.premisesNumber} width={600} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}

      <label className="lg-block lg-health-workspace__lbl">Trading as</label>
      <input className="lg-input" value={f.tradingName} onChange={(e) => setF((s: any) => ({ ...s, tradingName: e.target.value }))} />
      <div className="lg-fs-md lg-text-muted lg-mb-2 lg-health-workspace__new-premises-box">
        Changing this does not rewrite the past. Every inspection keeps the trading name as it stood on the day, so a
        report about 2019 names the business that was there in 2019.
      </div>

      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-health-workspace__dashboard-text-3"><label className="lg-block lg-health-workspace__lbl">Kind of premises</label>
          <select className="lg-input" value={f.premisesKind} onChange={(e) => setF((s: any) => ({ ...s, premisesKind: e.target.value }))}>
            {KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></div>
        <div className="lg-health-workspace__register-select-2"><label className="lg-block lg-health-workspace__lbl">Status</label>
          <select className="lg-input" value={f.status} onChange={(e) => setF((s: any) => ({ ...s, status: e.target.value }))}>
            {STATUSES.filter((x) => x[0] !== 'closed' || p.status === 'closed').map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></div>
      </div>
      <div className="lg-fs-md lg-text-muted lg-mb-2">
        "Not trading at the moment" is not the same as closed: a cafe shut for six weeks is not a cafe that has gone,
        and treating the two the same is how a council stops inspecting a premises that reopened. Recording a closure
        has its own button, because it sets the date the whole file's retention runs from.
      </div>

      <label className="lg-block lg-health-workspace__lbl">Address</label>
      <input className="lg-input" value={f.addressText} onChange={(e) => setF((s: any) => ({ ...s, addressText: e.target.value }))} />
      <label className="lg-block lg-health-workspace__lbl">Proprietor</label>
      <input className="lg-input" value={f.proprietorName} onChange={(e) => setF((s: any) => ({ ...s, proprietorName: e.target.value }))} />
      <label className="lg-block lg-health-workspace__lbl">ABN</label>
      <input className="lg-input" value={f.abn} onChange={(e) => setF((s: any) => ({ ...s, abn: e.target.value }))} />

      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-health-workspace__new-premises-box-2"><label className="lg-block lg-health-workspace__lbl">Risk class</label>
          <select className="lg-input" value={f.riskClassId} onChange={(e) => setF((s: any) => ({ ...s, riskClassId: e.target.value }))}>
            <option value="">Not classified</option>
            {classes.map((x) => <option key={x.id} value={x.id}>{x.name}{x.inspectionMonths ? ` · every ${x.inspectionMonths} months` : ' · no cycle'}</option>)}
          </select></div>
        <div className="lg-health-workspace__new-premises-box-3"><label className="lg-block lg-health-workspace__lbl">Its own frequency (months)</label>
          <input type="number" min={1} className="lg-input" value={f.inspectionMonthsOverride} placeholder="uses the class"
            onChange={(e) => setF((s: any) => ({ ...s, inspectionMonthsOverride: e.target.value }))} /></div>
      </div>
      <div className="lg-fs-md lg-text-muted lg-mb-2">
        Changing either one reschedules when this premises is next due, counted from its last routine inspection.
      </div>

      <label className="lg-fs-md lg-flex lg-items-center lg-gap-2 lg-mt-2">
        <input type="checkbox" checked={f.inRatingScheme !== false}
          onChange={(e) => setF((s: any) => ({ ...s, inRatingScheme: e.target.checked }))} />
        In the rating scheme
      </label>
      <label className="lg-fs-md lg-flex lg-items-center lg-gap-2 lg-mt-2">
        <input type="checkbox" checked={!!f.publishConsent}
          onChange={(e) => setF((s: any) => ({ ...s, publishConsent: e.target.checked }))} />
        The proprietor has agreed the council may publish the rating
      </label>
      <div className="lg-fs-md lg-text-muted lg-mt-1">
        {canConfig
          ? 'Recorded here because the agreement is given to the council and an officer writes it down. There is deliberately no switch for it in the resident app: that would be an opt-out exercised in the week a premises scored badly.'
          : 'Recorded here because the agreement is given to the council and an officer writes it down.'}
      </div>

      <label className="lg-block lg-health-workspace__lbl">File note</label>
      <textarea className="lg-input lg-health-workspace__new-premises-textarea" value={f.notes}
        onChange={(e) => setF((s: any) => ({ ...s, notes: e.target.value }))} />
    </Drawer>
  );
}

// ---- The closure ----------------------------------------------------------
function ClosePremises({ p, onClose, onSaved }: { p: any; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<any>({ closedOn: today() });
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  async function save() {
    setErr(null);
    try { await api.healthUpdate(p.id, { status: 'closed', closedOn: f.closedOn }); onSaved(); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }
  return (
    <Drawer title="The premises has closed" subtitle={p.tradingName} width={520} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Record the closure</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      <div className="lg-health-workspace__info-box">
        Three things happen when this is recorded. The premises <b>comes off the inspection program</b>. Its rating
        <b> stops being current</b>, because a certificate in the window of an empty shop is the council vouching for a
        business that is not there. And the consent to publish is cleared.
        <br /><br />
        The date matters more here than almost anywhere else in this product: it is what the retention of the whole
        file runs from. An inspection program is a cycle rather than a matter, so the day the premises closes is the
        only event on it that means "finished", and the file is kept for seven years from this date.
      </div>
      <label className="lg-block lg-health-workspace__lbl" htmlFor={form.id('closedOn')}>Date it closed<RequiredMark /></label>
      <DateInput type="date" {...form.require('closedOn', 'Date it closed', f.closedOn)} className="lg-input" wrapClassName="lg-date-input--fill lg-health-workspace__dateinput-wrap-i7"
        value={f.closedOn || ''} onChange={(e) => setF((s: any) => ({ ...s, closedOn: e.target.value }))} />
      <div className="lg-fs-md lg-text-muted lg-mt-1">
        If the business has only stopped for a season, close this and set its status to "Not trading at the moment"
        instead. A premises recorded as closed and then reopened is a premises nobody inspects.
      </div>
    </Drawer>
  );
}

// ---- The fee for a review inspection the business asked for ---------------
function RatingReviewCharge({ p, onClose, onSaved }: { p: any; onClose: () => void; onSaved: (m: string) => void }) {
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function go() {
    setErr(null); setBusy(true);
    try { const r = await api.healthChargeRatingReview(p.id); onSaved(`${r.chargeNumber} raised for ${fmtMoney(r.amount)}. ${r.note}`); }
    catch (e: any) { setErr(e?.message || String(e)); } finally { setBusy(false); }
  }
  return (
    <Drawer title="Charge a rating review inspection" subtitle={p.tradingName} width={560} onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button className="lg-btn" disabled={busy} onClick={go}>Raise the fee</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-health-workspace__warn-box">
        <b>Tell the business the rating may go down.</b> A review inspection buys a fresh look, not a better score, and
        a business that was not told will say it was not told. The visit is unannounced, happens once the fee is paid,
        and has to be within the period in the settings.
      </div>
      <div className="lg-health-workspace__info-box">
        This is a different thing from a <b>review of the score</b>, which is free, is asked for in writing within the
        window, is decided on paper by somebody other than the inspecting officer, and is reached from the inspection
        rather than from here. A council is allowed a limited number of paid review inspections per business per
        financial year, and the fee is refused once that is used up.
      </div>
      <div className="lg-fs-md">
        The fee comes from Fees & Charges for the current financial year and is raised against the proprietor on the
        customer register, which is why a premises with nobody linked is refused.
      </div>
    </Drawer>
  );
}

// ===========================================================================
// ONE INSPECTION
// ===========================================================================
function InspectionDrawer({ id, canEdit, canReview, onClose }: {
  id: string; canEdit: boolean; canReview: boolean; onClose: () => void;
}) {
  const [i, setI] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [act, setAct] = useState<string | null>(null);
  const [decide, setDecide] = useState<any>(null);
  const { setFlash, flashRegion } = useFlash('lg-flash--mb10');
  const confirm = useConfirm();
  const load = () => api.healthInspection(id).then((r) => { setI(r); setErr(null); }).catch((e: any) => setErr(e?.message || String(e)));
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [id]);
  const done = (m: string) => { setAct(null); setDecide(null); setFlash(m); load(); };

  if (!i) {
    return <Drawer title="Inspection" width={860} onClose={onClose}>
      {err ? <div className="lg-err" role="alert">That inspection could not be loaded. {err}</div> : <div className="lg-text-muted">Loading…</div>}
    </Drawer>;
  }
  const rates = i.stars !== null && i.stars !== undefined;
  const superseded = !!i.ratingSupersededAt;
  const openReview = (i.reviews || []).find((r: any) => !r.decidedAt) || null;
  const byArea = (i.areas || []).map((a: any) => ({
    ...a, items: (i.items || []).filter((x: any) => x.areaCode === a.code),
  }));

  async function remove(itemId: string, detail: string) {
    const ok = await confirm.ask({
      title: 'Take this finding off the inspection?',
      consequence: `"${detail}" would be removed and the score recalculated without it. Do this only where the finding was recorded in error: a finding taken off because the business put it right would change what the inspection says was found on the day.`,
      confirmLabel: 'Remove it', danger: true,
    });
    if (!ok) return;
    try { await api.healthRemoveItem(itemId); done('Removed, and the score recalculated.'); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }

  async function rectify(itemId: string) {
    try { const r = await api.healthRectifyItem(itemId, { rectifiedOn: today() }); done(r.note || 'Recorded.'); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }

  return (
    <Drawer title={i.inspectionNumber} width={860} onClose={onClose}
      subtitle={<span className="lg-ml-3 lg-fs-md">{i.currentTradingName} · {visitLabel(i.kind)} · {fmtDate(i.inspectedOn)}</span>}
      headerActions={<>
        {canEdit && !superseded && !openReview && <button className="lg-health-workspace__hdr-btn" onClick={() => setAct('item')}>Add a finding</button>}
        {canEdit && rates && Number(i.stars) > 0 && !i.certificateIssuedAt && !superseded && i.inRatingScheme
          && <button className="lg-health-workspace__hdr-btn" onClick={() => setAct('certificate')}>Issue the certificate</button>}
        {canEdit && i.certificateIssuedAt && !i.certificateReturnedAt && <button className="lg-health-workspace__hdr-btn" onClick={() => setAct('return')}>Certificate returned</button>}
        {canEdit && !i.orderNumber && <button className="lg-health-workspace__hdr-btn" onClick={() => setAct('order')}>Order given</button>}
        {canEdit && !i.noticeNumber && <button className="lg-health-workspace__hdr-btn" onClick={() => setAct('notice')}>Penalty notice issued</button>}
        {canEdit && !i.chargeNumber && <button className="lg-health-workspace__hdr-btn" onClick={() => setAct('charge')}>Charge the visit</button>}
        {canEdit && rates && i.reviewOpen && !openReview && <button className="lg-health-workspace__hdr-btn" onClick={() => setAct('review')}>Review asked for</button>}
      </>}>
      {flashRegion}
      {confirm.node}
      {err && <div className="lg-err" role="alert">{err}</div>}

      {superseded && (
        <div className="lg-health-workspace__info-box">
          A later inspection has produced a rating, so this one's score is <b>history and is not edited</b>. Changing
          the findings under it would move a score the council published and the business displayed, retrospectively,
          with nothing on the record to say it had happened.
        </div>
      )}
      {openReview && (
        <div className="lg-health-workspace__warn-box">
          <b>A review of this score is open</b>, asked for on {fmtDate(openReview.requestedAt)} by {openReview.requestedByName} on
          the ground of {groundLabel(openReview.ground).toLowerCase()}. The findings cannot be changed while the
          business is waiting: the decision on the review is what moves the score, and it has to be recorded as a
          decision with reasons.
          {canReview
            ? <> <button className="lg-health-workspace__link-btn" onClick={() => setDecide(openReview)}>Decide it</button></>
            : <> Deciding a review is a separate permission, and the officer who awarded the score cannot decide the review of it whatever they hold.</>}
        </div>
      )}
      {i.nameChanged && (
        <div className="lg-health-workspace__info-box">
          This inspection was of <b>{i.tradingName}</b>, which is the name the business traded under on the day. It is
          now {i.currentTradingName}. The snapshot is kept so a report about this visit does not put the current
          proprietor's business in a story about somebody else's.
        </div>
      )}

      <div className="lg-flex lg-gap-7 lg-wrap lg-mb-3 lg-mt-3">
        <Stat label="Points" v={i.points} color={i.criticalFailure ? 'var(--lg-danger)' : undefined} />
        <Stat label="Rating" v={rates ? (Number(i.stars) === 0 ? i.ratingBand : `${i.stars} stars`) : 'none'}
          color={rates ? (Number(i.stars) === 0 ? 'var(--lg-danger)' : 'var(--lg-success)') : undefined} />
        <Stat label="Findings" v={(i.items || []).length} />
        {i.nextDueOn && <Stat label="Next due" v={fmtDate(i.nextDueOn)} />}
      </div>

      {i.criticalFailure && (
        <div className="lg-health-workspace__warn-box">
          <b>There is a critical failure on this inspection, so the rating is no grade whatever the points add up
          to.</b> {i.points} point{i.points === 1 ? '' : 's'} would otherwise have been
          {' '}{Number(i.points) <= Number(i.settings?.fiveStarMax ?? 3) ? 'five stars'
            : Number(i.points) <= Number(i.settings?.fourStarMax ?? 8) ? 'four stars'
            : Number(i.points) <= Number(i.settings?.threeStarMax ?? 15) ? 'three stars' : 'no grade anyway'}.
          A single failure at or above {i.settings?.criticalPoints ?? 8} points is critical whether or not anybody
          ticked the box, which is what stops a dangerous kitchen being averaged into a pass.
        </div>
      )}

      <Field label="Premises">{i.premisesNumber} · {i.currentTradingName}</Field>
      <Field label="Where">{i.address || '—'}</Field>
      <Field label="Kind of visit">{visitLabel(i.kind)} · {i.announced ? 'announced in advance' : 'unannounced'}</Field>
      <Field label="Officer">{i.officerName || '—'}</Field>
      <Field label="Report given to">{i.presentName ? `${i.presentName}${i.presentRole ? ` (${i.presentRole})` : ''}` : '—'}</Field>
      {i.detail && <Field label="What the visit was about">{i.detail}</Field>}
      {i.certificateIssuedAt && (
        <Field label="Certificate">
          issued {fmtDateTime(i.certificateIssuedAt)}
          {i.certificateReturnedAt ? ` · returned ${fmtDate(i.certificateReturnedAt)}` : ''}
          <br /><span className="lg-text-muted lg-fs-md">
            There is no expiry date on it. It stands until the next inspection that produces a rating, which is why
            this is a supersession rather than an expiry.
          </span>
        </Field>
      )}
      {i.orderNumber && <Field label="Order given">{i.orderNumber} ({i.orderStage}) · given in Orders & Notices, not from here</Field>}
      {i.noticeNumber && <Field label="Penalty notice">{i.noticeNumber} · issued in Penalty Notices</Field>}
      {i.chargeNumber && <Field label="Charged">{i.chargeNumber}{Number(i.chargeBalance) > 0 ? ` · ${fmtMoney(i.chargeBalance)} outstanding` : ' · paid'}</Field>}

      {/* ---- THE FINDINGS, GROUPED BY HEADING ------------------------------ */}
      <Block title="What was found">
        {(i.items || []).length === 0 && (
          <div className="lg-text-success lg-health-workspace__panel">
            <b>Nothing was found against this premises.</b> A compliant inspection has no findings on it at all rather
            than forty ticks, which is why the score is nought and the rating is the top band.
          </div>
        )}
        {(i.items || []).length > 0 && byArea.filter((a: any) => a.items.length).map((a: any) => (
          <div key={a.code} className="lg-mb-3">
            <div className="lg-fs-md lg-fw-700 lg-health-workspace__inspection-drawer-box">{a.label}</div>
            {a.items.map((x: any) => (
              <div key={x.id} className="lg-items-start lg-flex lg-health-workspace__inspection-drawer-box-2">
                <span className={`lg-shrink-0 lg-fw-700 lg-health-workspace__inspection-drawer-text ${(x.isCritical) ? 'lg-health-workspace__span-i6--v1a' : ''}`}>
                  {x.points}
                </span>
                <span className="lg-flex-1 lg-health-workspace__span-i1">
                  {x.detail}
                  {x.isCritical ? <span className="lg-ml-2"><StatusChip label="critical" tone="bad" /></span> : null}
                  {x.rectifyBy && !x.rectifiedOn && <span className="lg-text-muted lg-fs-sm"> · to be put right by {fmtDate(x.rectifyBy)}</span>}
                  {x.rectifiedOn && <span className="lg-text-success lg-fs-sm"> · put right {fmtDate(x.rectifiedOn)}</span>}
                </span>
                {canEdit && !x.rectifiedOn && <button className="lg-health-workspace__link-btn" onClick={() => rectify(x.id)}>Put right</button>}
                {canEdit && !superseded && !openReview && <button className="lg-health-workspace__link-btn" onClick={() => remove(x.id, x.detail)}>Remove</button>}
              </div>
            ))}
          </div>
        ))}
        {(i.items || []).length > 0 && (
          <div className="lg-fs-md lg-text-muted lg-mt-2">
            Marking a finding as put right does <b>not</b> change the score, and that is deliberate. The rating records
            what was found on the day; a business that fixes something afterwards has not changed what was found, and
            the way to a better rating is the next inspection. A product that moved the score as items were ticked off
            would let a business talk its way to five stars over the telephone.
          </div>
        )}
      </Block>

      {/* ---- REVIEWS -------------------------------------------------------- */}
      {rates && (
        <Block title="Reviews of this score">
          {(i.reviews || []).length === 0 && (
            <div className="lg-text-muted lg-fs-md">
              None asked for.{' '}
              {i.reviewOpen
                ? <>The business may ask until <b>{fmtDate(i.reviewClosesOn)}</b>, which is {i.settings?.reviewWindowDays ?? 7} days after the inspection. It is free, it is asked for on one of four grounds, and the rating may go down as a result.</>
                : <>The window closed on {fmtDate(i.reviewClosesOn)}. What the business can still do is pay for a rating review inspection, or wait for the next routine one.</>}
            </div>
          )}
          {(i.reviews || []).map((r: any) => (
            <div key={r.id} className="lg-health-workspace__panel">
              <div className="lg-fs-md">
                <b>{groundLabel(r.ground)}</b> · asked by {r.requestedByName} on {fmtDate(r.requestedAt)}
              </div>
              <div className="lg-fs-md lg-mt-1">{r.submission}</div>
              {r.decidedAt ? (
                <div className="lg-fs-md lg-mt-2">
                  <b>{r.outcome === 'no_change' ? 'Rating unchanged' : r.outcome === 'increased' ? `Raised to ${r.newStars === 0 ? 'no grade' : `${r.newStars} stars`}` : `Lowered to ${r.newStars === 0 ? 'no grade' : `${r.newStars} stars`}`}</b>
                  {' '}· decided {fmtDate(r.decidedAt)} by {r.decidedByName}
                  <div className="lg-mt-1">{r.reasons}</div>
                </div>
              ) : (
                <div className="lg-fs-md lg-mt-2 lg-text-warning">
                  Not decided. The council aims to answer within {i.settings?.reviewTargetDays ?? 10} working days.
                  {canReview && <> <button className="lg-health-workspace__link-btn" onClick={() => setDecide(r)}>Decide it</button></>}
                </div>
              )}
            </div>
          ))}
        </Block>
      )}

      {act === 'item' && <AddFinding i={i} onClose={() => setAct(null)} onSaved={(m) => done(m)} />}
      {act === 'certificate' && <IssueCertificate i={i} onClose={() => setAct(null)} onSaved={(m) => done(m)} />}
      {act === 'return' && <ReturnCertificate i={i} onClose={() => setAct(null)} onSaved={() => done('Recorded as returned.')} />}
      {act === 'order' && <LinkRef i={i} what="order" onClose={() => setAct(null)} onSaved={(m) => done(m)} />}
      {act === 'notice' && <LinkRef i={i} what="notice" onClose={() => setAct(null)} onSaved={(m) => done(m)} />}
      {act === 'charge' && <ChargeVisit i={i} onClose={() => setAct(null)} onSaved={(m) => done(m)} />}
      {act === 'review' && <RequestReview i={i} onClose={() => setAct(null)} onSaved={(m) => done(m)} />}
      {decide && <DecideReview r={decide} i={i} onClose={() => setDecide(null)} onSaved={(m) => done(m)} />}
    </Drawer>
  );
}

// ---- Adding a finding -----------------------------------------------------
function AddFinding({ i, onClose, onSaved }: { i: any; onClose: () => void; onSaved: (m: string) => void }) {
  const [f, setF] = useState<any>({ areaCode: (i.areas || [])[0]?.code, points: '' });
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  const area = (i.areas || []).find((a: any) => a.code === f.areaCode);
  const crit = Number(i.settings?.criticalPoints ?? 8);
  const willBeCritical = f.isCritical || (Number(f.points) >= crit && Number.isFinite(Number(f.points)));

  async function save() {
    setErr(null);
    try { const r = await api.healthAddItem(i.id, f); onSaved(r.note || 'Recorded.'); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }

  return (
    <Drawer title="Add a finding" subtitle={i.inspectionNumber} width={580} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Record it</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}

      <label className="lg-block lg-health-workspace__lbl">Heading</label>
      <select className="lg-input" value={f.areaCode || ''} onChange={(e) => setF((s: any) => ({ ...s, areaCode: e.target.value }))}>
        {(i.areas || []).map((a: any) => <option key={a.code} value={a.code}>{a.label}</option>)}
      </select>
      {area?.hint && <div className="lg-fs-md lg-text-muted lg-mb-2 lg-health-workspace__new-premises-box">{area.hint}</div>}

      <label className="lg-block lg-health-workspace__lbl" htmlFor={form.id('detail')}>What was found<RequiredMark /></label>
      <textarea {...form.require('detail', 'What was found', f.detail)} className="lg-input lg-health-workspace__add-finding-textarea"
        value={f.detail || ''} placeholder="Specific enough that somebody else could check it"
        onChange={(e) => setF((s: any) => ({ ...s, detail: e.target.value }))} />
      <div className="lg-fs-md lg-text-muted lg-mb-2 lg-health-workspace__new-premises-box">
        A point scored against a business with nothing written about it is a point nobody can defend on a review, and
        the review is of the score.
      </div>

      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-health-workspace__add-finding-box"><label className="lg-block lg-health-workspace__lbl" htmlFor={form.id('points')}>Points<RequiredMark /></label>
          <input type="number" min={0} {...form.require('points', 'Points', f.points)} className="lg-input"
            value={f.points} onChange={(e) => setF((s: any) => ({ ...s, points: e.target.value }))} /></div>
        <div className="lg-health-workspace__register-select-2"><label className="lg-block lg-health-workspace__lbl">To be put right by</label>
          <DateInput type="date" className="lg-input" value={f.rectifyBy || ''}
            onChange={(e) => setF((s: any) => ({ ...s, rectifyBy: e.target.value }))} /></div>
      </div>

      <label className="lg-fs-md lg-flex lg-items-center lg-gap-2 lg-mt-2">
        <input type="checkbox" checked={!!f.isCritical}
          onChange={(e) => setF((s: any) => ({ ...s, isCritical: e.target.checked }))} />
        This is a critical failure
      </label>
      <div className="lg-fs-md lg-text-muted lg-mt-1">
        A finding at or above <b>{crit} points</b> is treated as critical whether or not this is ticked, so the box is
        for a failure the council calls critical below that figure rather than for the arithmetic.
      </div>
      {willBeCritical && (
        <div className="lg-health-workspace__warn-box">
          Recording this will make the rating <b>no grade</b>, whatever the total comes to, and no certificate can be
          issued from this inspection. That is the point of a critical failure: a dangerous kitchen must not be
          averaged into a pass.
        </div>
      )}
    </Drawer>
  );
}

// ---- The certificate ------------------------------------------------------
function IssueCertificate({ i, onClose, onSaved }: { i: any; onClose: () => void; onSaved: (m: string) => void }) {
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function go() {
    setErr(null); setBusy(true);
    try { const r = await api.healthIssueCertificate(i.id); onSaved(r.note || 'Issued.'); }
    catch (e: any) { setErr(e?.message || String(e)); } finally { setBusy(false); }
  }
  return (
    <Drawer title="Issue the certificate" subtitle={i.inspectionNumber} width={540} onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button className="lg-btn" disabled={busy} onClick={go}>Issue it</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-mb-3"><Rating stars={i.stars} band={i.ratingBand} points={i.points} /></div>
      <div className="lg-health-workspace__info-box">
        <b>It has no expiry date.</b> The certificate is displayed until the next inspection that produces a rating,
        which is why nothing here computes one: printing a date would make a valid certificate look lapsed and a
        lapsed one look valid.
      </div>
      <div className="lg-fs-md">
        A premises on <b>no grade</b> gets no certificate at all rather than one saying it did badly, and the server
        refuses to issue one. The same goes for a premises outside the rating scheme, and for a rating a later
        inspection has already replaced.
      </div>
    </Drawer>
  );
}

function ReturnCertificate({ i, onClose, onSaved }: { i: any; onClose: () => void; onSaved: () => void }) {
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function go() {
    setErr(null); setBusy(true);
    try { await api.healthReturnCertificate(i.id); onSaved(); }
    catch (e: any) { setErr(e?.message || String(e)); } finally { setBusy(false); }
  }
  return (
    <Drawer title="The certificate has been returned" subtitle={i.inspectionNumber} width={520} onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button className="lg-btn" disabled={busy} onClick={go}>Record it</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-fs-md">
        Recorded, not deleted. A certificate comes back when a later inspection took the rating away or a review
        lowered it to no grade, and the council's record has to show that the original is no longer displayed rather
        than that it never existed.
        {i.settings?.returnWording ? <><br /><br />{i.settings.returnWording}</> : null}
      </div>
    </Drawer>
  );
}

// ---- Linking the order or the penalty notice ------------------------------
function LinkRef({ i, what, onClose, onSaved }: {
  i: any; what: 'order' | 'notice'; onClose: () => void; onSaved: (m: string) => void;
}) {
  const [ref, setRef] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  async function save() {
    setErr(null);
    try {
      if (what === 'order') { const r = await api.healthLinkOrder(i.id, { orderNumber: ref }); onSaved(`Order ${r.orderNumber} linked.`); }
      else { const r = await api.healthLinkNotice(i.id, { noticeNumber: ref }); onSaved(`Penalty notice ${r.noticeNumber} linked.`); }
    } catch (e: any) { setErr(e?.message || String(e)); }
  }
  return (
    <Drawer title={what === 'order' ? 'An order was given' : 'A penalty notice was issued'} subtitle={i.inspectionNumber}
      width={560} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Link it</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-health-workspace__info-box">
        {what === 'order'
          ? <>An improvement notice and a prohibition order are <b>regulatory orders</b> and are given in Orders &
            Notices, where the provision is a catalogue row somebody at the council has confirmed against the Act, the
            notice of intention and the period for compliance are part of the process, and the appeal is recorded. They
            are not written from here. What this does is record which order followed this inspection.</>
          : <>A penalty notice is issued in <b>Penalty Notices</b>, where the offence catalogue and the amount for the
            financial year of the offence live. What this does is record which notice followed this inspection.</>}
      </div>
      <label className="lg-block lg-health-workspace__lbl" htmlFor={form.id('ref')}>{what === 'order' ? 'Order number' : 'Penalty notice number'}<RequiredMark /></label>
      <input {...form.require('ref', what === 'order' ? 'Order number' : 'Penalty notice number', ref)} className="lg-input"
        value={ref} onChange={(e) => setRef(e.target.value)} />
    </Drawer>
  );
}

// ---- Charging the visit ---------------------------------------------------
function ChargeVisit({ i, onClose, onSaved }: { i: any; onClose: () => void; onSaved: (m: string) => void }) {
  const [feeCode, setFeeCode] = useState('HEALTH_REINSPECTION');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function go() {
    setErr(null); setBusy(true);
    try { const r = await api.healthChargeInspection(i.id, { feeCode }); onSaved(`${r.chargeNumber} raised for ${fmtMoney(r.amount)}.`); }
    catch (e: any) { setErr(e?.message || String(e)); } finally { setBusy(false); }
  }
  return (
    <Drawer title="Charge this visit" subtitle={i.inspectionNumber} width={560} onClose={onClose}
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button className="lg-btn" disabled={busy} onClick={go}>Raise the charge</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-health-workspace__info-box">
        A routine inspection is usually not charged for: it is the program the council runs. A <b>re-inspection</b>
        {' '}is, because the business made it necessary, and so is a registration inspection. The charge goes into the
        one fee ledger, so it is visible at the counter, payable by the proprietor in the app, and chased by the
        debtors run like every other debt.
      </div>
      <label className="lg-block lg-health-workspace__lbl">Fee</label>
      <select className="lg-input" value={feeCode} onChange={(e) => setFeeCode(e.target.value)}>
        <option value="HEALTH_REINSPECTION">Re-inspection</option>
        <option value="HEALTH_REGISTRATION">Registration inspection</option>
      </select>
      <div className="lg-fs-md lg-text-muted lg-mt-1">
        The amount comes from Fees & Charges for the current financial year, and the charge is raised against the
        proprietor on the customer register. A premises with nobody linked is refused: a charge with nobody on it
        cannot be sent or defended.
      </div>
    </Drawer>
  );
}

// ---- A review asked for at the counter ------------------------------------
function RequestReview({ i, onClose, onSaved }: { i: any; onClose: () => void; onSaved: (m: string) => void }) {
  const [f, setF] = useState<any>({ ground: 'total_score' });
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  async function save() {
    setErr(null);
    try { const r = await api.healthRequestReview(i.id, f); onSaved(r.note || 'Recorded.'); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }
  return (
    <Drawer title="A review of the score was asked for" subtitle={i.inspectionNumber} width={600} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Record the request</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-health-workspace__info-box">
        The window closes on <b>{fmtDate(i.reviewClosesOn)}</b>, {i.settings?.reviewWindowDays ?? 7} days after the
        inspection, and the council aims to answer within {i.settings?.reviewTargetDays ?? 10} working days. Recording
        a request is an ordinary edit; <b>deciding</b> it is a separate permission and cannot be done by the officer who
        awarded the score. A business can also ask in the resident app.
      </div>
      <label className="lg-block lg-health-workspace__lbl" htmlFor={form.id('requestedByName')}>Who is asking<RequiredMark /></label>
      <input {...form.require('requestedByName', 'Who is asking', f.requestedByName)} className="lg-input"
        value={f.requestedByName || ''} onChange={(e) => setF((s: any) => ({ ...s, requestedByName: e.target.value }))} />
      <label className="lg-block lg-health-workspace__lbl">On what ground</label>
      <select className="lg-input" value={f.ground} onChange={(e) => setF((s: any) => ({ ...s, ground: e.target.value }))}>
        {GROUNDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </select>
      <div className="lg-fs-md lg-text-muted lg-mb-2 lg-health-workspace__new-premises-box">
        Four grounds and no fifth. A product that took free text would be inviting a review it then had to refuse, and
        there is no third-party right to ask for a review of somebody else's score.
      </div>
      <label className="lg-block lg-health-workspace__lbl" htmlFor={form.id('submission')}>What the business says<RequiredMark /></label>
      <textarea {...form.require('submission', 'What the business says', f.submission)} className="lg-input lg-health-workspace__request-review-textarea"
        value={f.submission || ''} onChange={(e) => setF((s: any) => ({ ...s, submission: e.target.value }))} />
      <div className="lg-fs-md lg-text-muted lg-health-workspace__new-premises-box">
        It is what the council's reasons will have to answer, so write what they actually said rather than a summary.
      </div>
      <div className="lg-health-workspace__warn-box">
        <b>The rating may go down.</b> Say so when the request is taken: a review that could only help would not be a
        review, and a business that was not told will say it was not told.
      </div>
    </Drawer>
  );
}

// ---- Deciding a review ----------------------------------------------------
function DecideReview({ r, i, onClose, onSaved }: {
  r: any; i: any; onClose: () => void; onSaved: (m: string) => void;
}) {
  const [f, setF] = useState<any>({ outcome: 'no_change' });
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  async function save() {
    setErr(null);
    try { const out = await api.healthDecideReview(r.id, f); onSaved(out.note || 'Decided.'); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }
  return (
    <Drawer title="Decide the review" subtitle={`${i.inspectionNumber} · ${groundLabel(r.ground)}`} width={620} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Record the decision</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}

      <div className="lg-health-workspace__info-box">
        <b>You cannot decide this if you carried out the inspection.</b> The officer who awarded the score is refused
        here by name as well as by permission, because a review decided by its own author is not a review and the
        business would be right to say so. If that is you, hand it to somebody else at the council.
        {i.officerName ? <> This inspection was carried out by <b>{i.officerName}</b>.</> : null}
      </div>

      <div className="lg-mb-3 lg-health-workspace__decide-review-box">
        <div className="lg-fs-md lg-text-muted">{r.requestedByName} asked on {fmtDate(r.requestedAt)}</div>
        <div className="lg-fs-md lg-mt-1">{r.submission}</div>
      </div>
      <div className="lg-mb-3">Current rating: <Rating stars={i.stars} band={i.ratingBand} points={i.points} critical={i.criticalFailure} /></div>

      <label className="lg-block lg-health-workspace__lbl">What the council has decided</label>
      <select className="lg-input" value={f.outcome} onChange={(e) => setF((s: any) => ({ ...s, outcome: e.target.value }))}>
        <option value="no_change">The rating is unchanged</option>
        <option value="increased">The rating goes up</option>
        <option value="decreased">The rating goes down</option>
      </select>
      {f.outcome !== 'no_change' && (
        <div className="lg-flex lg-gap-3 lg-wrap">
          <div className="lg-health-workspace__register-select-2"><label className="lg-block lg-health-workspace__lbl">The rating becomes</label>
            <select className="lg-input" value={f.newStars ?? ''} onChange={(e) => setF((s: any) => ({ ...s, newStars: e.target.value }))}>
              <option value="">Choose…</option>
              <option value="5">Five stars</option>
              <option value="4">Four stars</option>
              <option value="3">Three stars</option>
              <option value="0">No grade</option>
            </select></div>
          <div className="lg-health-workspace__new-premises-box-3"><label className="lg-block lg-health-workspace__lbl">And the points become</label>
            <input type="number" min={0} className="lg-input" value={f.newPoints ?? ''} placeholder="unchanged"
              onChange={(e) => setF((s: any) => ({ ...s, newPoints: e.target.value }))} /></div>
        </div>
      )}
      {f.outcome === 'decreased' && String(f.newStars) === '0' && (
        <div className="lg-health-workspace__warn-box">
          The rating would fall to no grade, which takes the certificate with it: the one in the window is no longer
          valid and should be returned.
        </div>
      )}

      <label className="lg-block lg-health-workspace__lbl" htmlFor={form.id('reasons')}>Reasons<RequiredMark /></label>
      <textarea {...form.require('reasons', 'Reasons', f.reasons)} className="lg-input lg-health-workspace__decide-review-textarea"
        value={f.reasons || ''} onChange={(e) => setF((s: any) => ({ ...s, reasons: e.target.value }))} />
      <div className="lg-fs-md lg-text-muted lg-health-workspace__new-premises-box">
        These are sent to the business and are the whole of the council's answer to the ground it asked on. The
        findings themselves are not edited: they are what was found, and the record has to show that the council
        overturned its own score and why rather than that the inspection always said this.
      </div>
    </Drawer>
  );
}

// ===========================================================================
// NEEDS ATTENTION
// ===========================================================================
function WorklistTab({ onOpen, onOpenInspection, canReview }: {
  onOpen: (id: string) => void; onOpenInspection: (id: string) => void; canReview: boolean;
}) {
  const [w, setW] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.healthWorklist().then((r) => { setW(r); setErr(null); }).catch((e: any) => setErr(e?.message || String(e))); }, []);
  if (err) return <div className="lg-err" role="alert">The worklist could not be loaded. {err}</div>;
  if (!w) return <div className="lg-text-muted">Loading…</div>;

  const group = (title: string, note: string, rows: any[], render: (r: any) => any) => (
    <DashCard title={`${title} (${rows.length})`} sub={note}>
      {rows.length === 0 && <div className="lg-text-muted lg-fs-md">Nothing here.</div>}
      {rows.slice(0, 40).map((r, n) => <div key={r.id || r.reviewId || n} className="lg-flex lg-health-workspace__row">{render(r)}</div>)}
      {rows.length > 40 && <div className="lg-fs-md lg-text-muted lg-mt-2">and {rows.length - 40} more.</div>}
    </DashCard>
  );
  const where = (r: any) => r.propertyAddress || r.addressText || '';

  return (
    <div>
      <Lead>
        What the inspection program is asking for, in the order a council loses premises. The last group is the one
        worth reading twice: premises that will <b>never become due</b>, because nothing says how often to see them.
        They never appear as overdue, which makes them the only kind of backlog a dashboard cannot show.
      </Lead>
      {group('Overdue', 'past the date the program said', w.overdue || [], (r) => <>
        <button className="lg-health-workspace__link-btn" onClick={() => onOpen(r.id)}><b>{r.tradingName}</b></button>
        <span className="lg-flex-1 lg-text-muted lg-fs-md">{where(r)}</span>
        <span className="lg-text-danger lg-fw-700 lg-fs-md">{r.daysOverdue} days</span>
      </>)}
      {group('Due soon', `inside the next ${w.leadDays} days`, w.dueSoon || [], (r) => <>
        <button className="lg-health-workspace__link-btn" onClick={() => onOpen(r.id)}><b>{r.tradingName}</b></button>
        <span className="lg-flex-1 lg-text-muted lg-fs-md">{where(r)}</span>
        <span className="lg-fs-md">{fmtDate(r.nextDueOn)}</span>
      </>)}
      {group('Reviews of a score to decide', `the council aims to answer within ${w.reviewTargetDays} working days, and not by the officer who gave the score`,
        w.openReviews || [], (r) => <>
          <button className="lg-health-workspace__link-btn" onClick={() => onOpenInspection(r.inspectionId)}><b>{r.tradingName}</b></button>
          <span className="lg-flex-1 lg-fs-md lg-text-muted">
            {r.inspectionNumber} · {groundLabel(r.ground).toLowerCase()} · asked {fmtDate(r.requestedAt)} by {r.requestedByName}
          </span>
          <span className="lg-fs-sm">
            {r.stars === 0 ? 'no grade' : `${r.stars} stars`}
            {canReview ? null : <span className="lg-text-muted"> · you do not hold the permission to decide one</span>}
          </span>
        </>)}
      {group('Never inspected', 'on the register and nobody has been yet', w.neverInspected || [], (r) => <>
        <button className="lg-health-workspace__link-btn" onClick={() => onOpen(r.id)}><b>{r.tradingName}</b></button>
        <span className="lg-flex-1 lg-text-muted lg-fs-md">{where(r)}</span>
        <span className="lg-fs-md lg-text-muted">{r.riskClassName || 'no class'}</span>
      </>)}
      {group('Rated, with no certificate issued', 'in the scheme, scored above no grade, and nothing in the window', w.uncertificated || [], (r) => <>
        <button className="lg-health-workspace__link-btn" onClick={() => onOpenInspection(r.inspectionId)}><b>{r.tradingName}</b></button>
        <span className="lg-flex-1 lg-fs-md lg-text-muted">{r.inspectionNumber} · {fmtDate(r.inspectedOn)}</span>
        <span className="lg-fs-md">{r.stars} stars · {r.ratingBand}</span>
      </>)}
      {group('In the scheme with no current rating', 'scored at the next inspection that produces one', w.unratedInScheme || [], (r) => <>
        <button className="lg-health-workspace__link-btn" onClick={() => onOpen(r.id)}><b>{r.tradingName}</b></button>
        <span className="lg-flex-1 lg-text-muted lg-fs-md">{where(r)}</span>
      </>)}
      {group('Never become due', 'no frequency behind them, so they are never overdue either', w.noFrequency || [], (r) => <>
        <button className="lg-health-workspace__link-btn" onClick={() => onOpen(r.id)}><b>{r.tradingName}</b></button>
        <span className="lg-flex-1 lg-text-muted lg-fs-md">{where(r)}</span>
        <span className="lg-fs-md lg-text-warning">{r.riskClassName || 'no class'}</span>
      </>)}
    </div>
  );
}

// ===========================================================================
// SCHEME AND RETURNS
// ===========================================================================
function Returns() {
  const [a, setA] = useState<any>(null);
  const [p, setP] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    Promise.all([api.healthAnnualReturn(), api.healthPublished()])
      .then(([x, y]) => { setA(x); setP(y); setErr(null); })
      .catch((e: any) => setErr(e?.message || String(e)));
  }, []);
  if (err) return <div className="lg-err" role="alert">These figures could not be loaded. {err}</div>;
  if (!a || !p) return <div className="lg-text-muted">Loading…</div>;

  return (
    <div>
      <Lead>
        Two things a council has to produce from this register, and <b>iConciergeCRM sends neither of them anywhere</b>. The
        figures are counted off the council's own records so nobody is retyping them out of a spreadsheet, and the
        ratings list is prepared for the council to publish through whatever runs its website. This product has no
        public face: it does not host anything and it does not expose anything online.
      </Lead>
      <DashTwoCol
        main={
          <DashCard title={`Inspection program, ${a.year}`} sub="prepared, not lodged">
            <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3">
              <Stat label="On the register" v={a.onRegister} />
              <Stat label="Food premises" v={a.foodPremises} />
              <Stat label="Premises inspected" v={a.premisesInspected} />
              <Stat label="Inspections" v={a.inspections} />
            </div>
            <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3">
              <Stat label="Routine" v={a.routine} />
              <Stat label="First inspections" v={a.initial} />
              <Stat label="Re-inspections" v={a.reInspections} />
              <Stat label="Complaint visits" v={a.complaintVisits} />
              <Stat label="Rating reviews" v={a.ratingReviews} />
            </div>
            <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3">
              <Stat label="Critical failures" v={a.criticalFailures} color={Number(a.criticalFailures) > 0 ? 'var(--lg-danger)' : undefined} />
              <Stat label="Orders given" v={a.ordersGiven} />
              <Stat label="Penalty notices" v={a.penaltyNotices} />
              <Stat label="New this year" v={a.newThisYear} />
              <Stat label="Closed this year" v={a.closedThisYear} />
            </div>
            <table className="lg-collapse lg-fs-md lg-mt-2">
              <tbody>
                {(a.byKind || []).map((k: any) => (
                  <tr key={k.premisesKind}>
                    <td className="lg-health-workspace__rtd lg-health-workspace__dashboard-text-3">{kindLabel(k.premisesKind)}</td>
                    <td className="lg-fw-700 lg-text-right lg-health-workspace__rtd lg-health-workspace__returns-cell">{k.n}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="lg-mt-4 lg-health-workspace__info-box">{a.lodgement}</div>
            {a.returnWording && <div className="lg-fs-md lg-text-muted lg-mt-2">{a.returnWording}</div>}
          </DashCard>
        }
        rail={
          <DashCard title={`Ratings the council may publish (${p.count})`} sub={p.schemeName || 'prepared, not published'}>
            <div className="lg-health-workspace__warn-box">{p.notice}</div>
            {p.count === 0 && (
              <div className="lg-text-muted lg-fs-md">
                Nothing to publish yet. A premises is in this list only where it is in the rating scheme, its
                proprietor has agreed to publication, it scored above no grade, and the certificate has been issued.
              </div>
            )}
            {(p.rows || []).map((r: any) => (
              <div key={r.premisesNumber} className="lg-flex lg-health-workspace__row">
                <span className="lg-flex-1 lg-health-workspace__span-i1">
                  <b>{r.tradingName}</b>
                  <div className="lg-fs-sm lg-text-muted">{r.address}</div>
                </span>
                <span className="lg-fs-md lg-fw-700">{r.stars} · {r.ratingBand}</span>
              </div>
            ))}
            {p.publishWording && <div className="lg-fs-md lg-text-muted lg-mt-3">{p.publishWording}</div>}
          </DashCard>
        }
      />
    </div>
  );
}

// ===========================================================================
// RISK CLASSES
// ===========================================================================
function RiskClasses({ canConfig }: { canConfig: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [edit, setEdit] = useState<any>(null);
  const [key, setKey] = useState(0);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  useEffect(() => {
    api.healthRiskClasses({ active: 'all' }).then((r) => { setRows(r); setErr(null); })
      .catch((e: any) => { setRows([]); setErr(e?.message || String(e)); });
  }, [key]);

  const cols: GridCol[] = [
    { key: 'code', label: 'Code', width: 140 },
    { key: 'name', label: 'Name' },
    { key: 'priorityCode', label: 'Council’s own label', width: 160, render: (r) => r.priorityCode || '—' },
    {
      key: 'inspectionMonths', label: 'Inspected every', width: 170,
      render: (r) => (r.inspectionMonths
        ? `${r.inspectionMonths} months`
        : <span className="lg-text-warning">no cycle, never becomes due</span>),
      value: (r) => Number(r.inspectionMonths || 9999),
    },
    { key: 'premisesCount', label: 'Premises', align: 'right', width: 90 },
    { key: 'isActive', label: 'In use', width: 80, render: (r) => (r.isActive ? 'Yes' : 'No'), value: (r) => (r.isActive ? 1 : 0) },
  ];
  const actions: GridAction[] = canConfig ? [{ label: 'Edit', onClick: (r) => setEdit(r) }] : [];

  return (
    <div>
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <Lead>
        How often each kind of premises is seen. The months are the <b>council's</b>: a frequency built into a product
        is one nobody chose, and a council working to a priority classification, a risk rating or its own scheme should
        be able to say so in its own words. A class with <b>no months</b> is deliberate for the premises a council
        looks at on request rather than on a cycle, and a premises in such a class never becomes due. Changing the
        months reschedules every premises in the class that has no frequency of its own.
      </Lead>
      <DataGrid gridId="health:riskclasses" columns={cols} rows={rows} error={err} actions={actions}
        createLabel={canConfig ? 'New risk class' : undefined} onCreate={canConfig ? () => setEdit({}) : undefined}
        empty={emptyState('No risk classes.', 'Four ship with the product. If this list is empty, no premises can be put on a cycle at all.')} />
      {edit && <RiskClassForm rc={edit} onClose={() => setEdit(null)}
        onSaved={(note) => { setEdit(null); setKey((k) => k + 1); setFlash(note); }} />}
    </div>
  );
}

function RiskClassForm({ rc, onClose, onSaved }: { rc: any; onClose: () => void; onSaved: (note: string) => void }) {
  const [f, setF] = useState<any>({
    id: rc.id, code: rc.code || '', name: rc.name || '', priorityCode: rc.priorityCode || '',
    inspectionMonths: rc.inspectionMonths ?? '', guidance: rc.guidance || '',
    isActive: rc.isActive !== false,
  });
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  async function save() {
    setErr(null);
    try { const r = await api.healthSaveRiskClass(f); onSaved(r.note || 'Saved.'); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }
  return (
    <Drawer title={rc.id ? 'Edit the risk class' : 'New risk class'} width={560} onClose={onClose}
      footer={<>{form.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Cancel</button>
        <button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <label className="lg-block lg-health-workspace__lbl" htmlFor={form.id('name')}>Name<RequiredMark /></label>
      <input {...form.require('name', 'Name', f.name)} className="lg-input" value={f.name}
        onChange={(e) => setF((s: any) => ({ ...s, name: e.target.value }))} />
      {!rc.id && <>
        <label className="lg-block lg-health-workspace__lbl">Code</label>
        <input className="lg-input" value={f.code} placeholder="made from the name if left blank"
          onChange={(e) => setF((s: any) => ({ ...s, code: e.target.value }))} />
      </>}
      <label className="lg-block lg-health-workspace__lbl">The council’s own label for it</label>
      <input className="lg-input" value={f.priorityCode} placeholder="P1, high, Category A — whatever your scheme calls it"
        onChange={(e) => setF((s: any) => ({ ...s, priorityCode: e.target.value }))} />
      <div className="lg-fs-md lg-text-muted lg-mb-2 lg-health-workspace__new-premises-box">
        Free text on purpose. A council working to a priority classification writes P1; one working to a risk rating
        writes high. This product does not tell a council which framework it is in.
      </div>
      <label className="lg-block lg-health-workspace__lbl">Inspected every (months)</label>
      <input type="number" min={1} className="lg-input lg-health-workspace__new-premises-box-3" value={f.inspectionMonths}
        placeholder="blank for no cycle"
        onChange={(e) => setF((s: any) => ({ ...s, inspectionMonths: e.target.value }))} />
      <div className="lg-fs-md lg-text-muted lg-mt-1 lg-mb-2">
        Leave it blank only where the council means it: a premises in a class with no months <b>never becomes due and
        never appears as overdue</b>. Changing this reschedules every premises in the class that has no frequency of
        its own, and the save says how many.
      </div>
      <label className="lg-block lg-health-workspace__lbl">Guidance for officers</label>
      <textarea className="lg-input lg-health-workspace__record-inspection-textarea" value={f.guidance}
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
// THE BANDS AND THE SETTINGS
// ===========================================================================
function Settings({ canConfig }: { canConfig: boolean }) {
  const [f, setF] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const form = useDialogForm();
  useEffect(() => { api.healthSettings().then(setF).catch((e: any) => setErr(e?.message || String(e))); }, []);
  if (err && !f) return <div className="lg-err" role="alert">The rating settings could not be loaded. {err}</div>;
  if (!f) return <div className="lg-text-muted">Loading…</div>;

  async function save() {
    setErr(null);
    try { const r = await api.healthSaveSettings(f); setF((s: any) => ({ ...s, ...r })); setFlash('Saved.'); }
    catch (e: any) { setErr(e?.message || String(e)); }
  }
  const set = (k: string) => (e: any) => setF((s: any) => ({ ...s, [k]: e.target.value }));

  return (
    <div className="lg-health-workspace__settings-box">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <Lead>
        These thresholds decide what every rating in this area means, which is why they are a separate permission from
        a day's inspecting. The bands have to <b>ascend</b>: a crossover would give two answers to one score and the
        wrong one of the two would be printed on a certificate, so the save refuses it in a sentence rather than
        letting the database answer with a constraint name.
      </Lead>

      <div className="lg-mb-4 lg-health-workspace__settings-box-2">
        <div className="lg-fs-md">
          A score of <b>{f.fiveStarMax ?? 3}</b> points or fewer is {f.fiveStarLabel || 'Excellent'} (five stars).
          Up to <b>{f.fourStarMax ?? 8}</b> is {f.fourStarLabel || 'Very Good'} (four stars).
          Up to <b>{f.threeStarMax ?? 15}</b> is {f.threeStarLabel || 'Good'} (three stars).
          Anything above that, <b>or any single failure worth {f.criticalPoints ?? 8} points or more</b>, is
          {' '}{f.noGradeLabel || 'No grade'} and gets no certificate at all.
        </div>
      </div>

      <div className="lg-flex lg-gap-3 lg-wrap">
        <div className="lg-health-workspace__register-select-2"><label className="lg-block lg-health-workspace__lbl">Five stars up to (points)</label>
          <input type="number" min={0} className="lg-input" disabled={!canConfig} value={f.fiveStarMax ?? ''} onChange={set('fiveStarMax')} /></div>
        <div className="lg-health-workspace__register-select-2"><label className="lg-block lg-health-workspace__lbl">Four stars up to</label>
          <input type="number" min={0} className="lg-input" disabled={!canConfig} value={f.fourStarMax ?? ''} onChange={set('fourStarMax')} /></div>
        <div className="lg-health-workspace__register-select-2"><label className="lg-block lg-health-workspace__lbl">Three stars up to</label>
          <input type="number" min={0} className="lg-input" disabled={!canConfig} value={f.threeStarMax ?? ''} onChange={set('threeStarMax')} /></div>
        <div className="lg-health-workspace__register-select-2"><label className="lg-block lg-health-workspace__lbl">A failure is critical at</label>
          <input type="number" min={1} className="lg-input" disabled={!canConfig} value={f.criticalPoints ?? ''} onChange={set('criticalPoints')} /></div>
      </div>
      <div className="lg-fs-md lg-text-muted lg-mt-1">
        The critical figure is a <b>floor and not a total</b>. One failure at or above it sends the rating to no grade
        whatever the arithmetic says, which is what stops a dangerous kitchen being averaged into a pass.
      </div>

      <div className="lg-flex lg-gap-3 lg-wrap lg-mt-3">
        <div className="lg-health-workspace__register-select-2"><label className="lg-block lg-health-workspace__lbl">Five star band is called</label>
          <input className="lg-input" disabled={!canConfig} value={f.fiveStarLabel || ''} onChange={set('fiveStarLabel')} /></div>
        <div className="lg-health-workspace__register-select-2"><label className="lg-block lg-health-workspace__lbl">Four star band</label>
          <input className="lg-input" disabled={!canConfig} value={f.fourStarLabel || ''} onChange={set('fourStarLabel')} /></div>
        <div className="lg-health-workspace__register-select-2"><label className="lg-block lg-health-workspace__lbl">Three star band</label>
          <input className="lg-input" disabled={!canConfig} value={f.threeStarLabel || ''} onChange={set('threeStarLabel')} /></div>
        <div className="lg-health-workspace__register-select-2"><label className="lg-block lg-health-workspace__lbl">And the band below</label>
          <input className="lg-input" disabled={!canConfig} value={f.noGradeLabel || ''} onChange={set('noGradeLabel')} /></div>
      </div>

      <label className="lg-block lg-health-workspace__lbl">What this council calls its scheme</label>
      <input className="lg-input" disabled={!canConfig} value={f.schemeName || ''} placeholder="ships blank"
        onChange={set('schemeName')} />
      <div className="lg-fs-md lg-text-muted lg-health-workspace__new-premises-box">
        Blank on purpose. The name of a scheme and the wording on a certificate are the council's, and a product that
        shipped somebody else's name on them would be putting words in a council's mouth on a document in a shop
        window.
      </div>

      <div className="lg-flex lg-gap-3 lg-wrap lg-mt-4">
        <div className="lg-health-workspace__register-select-2"><label className="lg-block lg-health-workspace__lbl">Days to ask for a review</label>
          <input type="number" min={1} className="lg-input" disabled={!canConfig} value={f.reviewWindowDays ?? ''} onChange={set('reviewWindowDays')} /></div>
        <div className="lg-health-workspace__register-select-2"><label className="lg-block lg-health-workspace__lbl">Working days to answer in</label>
          <input type="number" min={1} className="lg-input" disabled={!canConfig} value={f.reviewTargetDays ?? ''} onChange={set('reviewTargetDays')} /></div>
        <div className="lg-health-workspace__settings-box-3"><label className="lg-block lg-health-workspace__lbl">Paid review inspections a year</label>
          <input type="number" min={0} className="lg-input" disabled={!canConfig} value={f.reviewInspectionsPerYear ?? ''} onChange={set('reviewInspectionsPerYear')} /></div>
        <div className="lg-health-workspace__settings-box-3"><label className="lg-block lg-health-workspace__lbl">And one has to happen within (months)</label>
          <input type="number" min={1} className="lg-input" disabled={!canConfig} value={f.reviewInspectionMonths ?? ''} onChange={set('reviewInspectionMonths')} /></div>
      </div>
      <div className="lg-fs-md lg-text-muted lg-mt-1">
        Two different things. A <b>review of the score</b> is free, is asked for in writing inside the window, and is
        decided on paper by somebody other than the inspecting officer. A <b>rating review inspection</b> is a fresh
        visit the business pays for, unannounced, limited per year, and the rating may go down.
      </div>

      <div className="lg-flex lg-gap-3 lg-wrap lg-mt-4">
        <div className="lg-health-workspace__dashboard-text-3"><label className="lg-block lg-health-workspace__lbl">Default months between inspections</label>
          <input type="number" min={1} className="lg-input" disabled={!canConfig} value={f.defaultInspectionMonths ?? ''} onChange={set('defaultInspectionMonths')} /></div>
        <div className="lg-health-workspace__dashboard-text-3"><label className="lg-block lg-health-workspace__lbl">Days of warning on the worklist</label>
          <input type="number" min={0} className="lg-input" disabled={!canConfig} value={f.followupLeadDays ?? ''} onChange={set('followupLeadDays')} /></div>
      </div>
      <div className="lg-fs-md lg-text-muted lg-mt-1">
        The default is a fallback for a premises whose class has no months of its own, and it is never used in place of
        a class that does.
      </div>

      <label className="lg-fs-md lg-flex lg-items-center lg-gap-2 lg-mt-4">
        <input type="checkbox" disabled={!canConfig} checked={f.ratingSchemeOn !== false}
          onChange={(e) => setF((s: any) => ({ ...s, ratingSchemeOn: e.target.checked }))} />
        Run a rating scheme at all
      </label>
      <div className="lg-fs-md lg-text-muted lg-mt-1">
        A council that inspects and scores but puts nothing in a window switches this off. The inspections, the
        findings and the points carry on exactly as they are: what stops is the certificate.
      </div>

      <label className="lg-fs-md lg-flex lg-items-center lg-gap-2 lg-mt-3">
        <input type="checkbox" disabled={!canConfig} checked={f.portalReviews !== false}
          onChange={(e) => setF((s: any) => ({ ...s, portalReviews: e.target.checked }))} />
        Let a business ask for a review in the resident app
      </label>
      <div className="lg-fs-md lg-text-muted lg-mt-1">
        On by default. The window is days rather than weeks, and a business that spends two of them finding the right
        form has lost two. What they write lands on the register as the submission the council's reasons answer.
      </div>

      <div className="lg-mt-4 lg-health-workspace__info-box">
        <b>The wording is not ours to write.</b> What a council says when it publishes a rating, and what it says when
        a certificate has to come back, are statements the council makes to a business and to the public. Both ship
        blank: wording this product invented would be worse than none, because it would be printed and relied on.
      </div>
      <label className="lg-block lg-health-workspace__lbl">Wording used when the ratings are published</label>
      <textarea className="lg-input lg-health-workspace__add-finding-textarea" disabled={!canConfig} value={f.publishWording || ''}
        onChange={set('publishWording')} />
      <label className="lg-block lg-health-workspace__lbl">Wording about returning a certificate</label>
      <textarea className="lg-input lg-health-workspace__add-finding-textarea" disabled={!canConfig} value={f.returnWording || ''}
        onChange={set('returnWording')} />

      {canConfig && <div className="lg-mt-4">{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save settings</button></div>}
    </div>
  );
}

// ===========================================================================
function Stat({ label, v, color }: { label: string; v: any; color?: string }) {
  return <div><div className="lg-fs-xl lg-fw-800 lg-health-workspace__div-i9" style={cssVars({ '--lg-health-workspace-i9-color': cssPx(color || PURPLE) })}>{v}</div><div className="lg-fs-sm lg-text-muted">{label}</div></div>;
}
function Field({ label, children }: { label: string; children: any }) {
  return (
    <div className="lg-flex lg-gap-3 lg-fs-md lg-health-workspace__field-box">
      <span className="lg-text-muted lg-shrink-0 lg-health-workspace__new-premises-box-3">{label}</span>
      <span className="lg-flex-1 lg-health-workspace__span-i1">{children}</span>
    </div>
  );
}
function Block({ title, children }: { title: string; children: any }) {
  return <div className="lg-mt-4">
    <div className="lg-fw-700 lg-text-brand lg-health-workspace__block-box">{title}</div>
    {children}
  </div>;
}

// Home landing reuses this module dashboard as a tab.
export { Dashboard as HealthDashboard };
