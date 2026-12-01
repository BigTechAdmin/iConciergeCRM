import { useEffect, useId, useState } from 'react';
import { Drawer } from './Drawer';
import { Lead } from './ScreenTabs';
import { api } from './api';
import { PURPLE, BRAND, fmtDate, fmtMoney, fmtMoneyRounded, useFlash, StatusChip, cssVars, cssPx } from './ui';
import { useDialog, useConfirm, useDialogForm, RequiredMark } from './Dialog';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { DataGrid, GridCol, GridAction, emptyState } from './DataGrid';
import { ReportViewer } from './ReportViewer';
import { CappedRegisterNotice, countRead, countUnavailable, isCapped, COUNT_UNREAD, type CountState } from './CappedRegisterNotice';
import { KpiTiles, DashCard, DashTwoCol, SplitMeter, Worklist, SERIES, type KpiTile, type WorkItem } from './DashKit';

/* Developer contributions — the NSW s7.11 / s7.12 register. Contribution plans
 * hold a rate schedule; contributions are levied against determined development
 * applications, receipted (posting income to the GL), and drawn down by
 * expenditure on the works they fund. Each plan reports its restricted balance. */

/* The private pair that used to live here both had a defect. The money one
   asked for zero fraction digits, so a levy of $12,345.67 was shown as
   $12,346 on the register an auditor reads, and it passed `undefined` as the
   locale, so the grouping followed the workstation. Cents are kept everywhere
   the figure is a ledger amount; the dashboard tiles below are the one place
   they are noise, and those use fmtMoneyRounded. */
const today = () => new Date().toISOString().slice(0, 10);

/* `WorksSchedule` is already the name of the per-plan works PANEL in this file,
   which is a different screen: it is the works of ONE plan, drawn inside the
   plan editor. The new screen is the schedule across every plan and by year, so
   it is imported under a name that says which is which rather than one of them
   being renamed and every reference to it chased. */
import {
  WorksSchedule as WorksScheduleScreen, WorksInKind, ContributionsSettings,
} from './WorksSchedulePanels';
import { DateInput } from './DateInput';
import {
  ContributionsInsight, PlanningAgreements, Securities, InfrastructureProjects, OutstandingContributions, ContributionsForecast,
  FundingGap, TechnologyOne, Reconciliation, ComplianceWorklist, ContributionsReports, DemoDataCard, HistoryPanel,
} from './ContributionsMore';
import './styles/screens/batch4.css';

export const CONTRIB_TABS: Array<{ key: string; label: string }> = [
  { key: 'dashboard', label: 'Contributions Dashboard' }, { key: 'plans', label: 'Contribution Plans' }, { key: 'register', label: 'Contributions Register' },
  /* THE SCHEDULE IS ITS OWN SCREEN, across the plans and by year, because that
     is the question a council asks: not "what is in the open space plan" but
     "what are we building in 2027/28 and can we afford it". */
  { key: 'schedule', label: 'Works Schedule' },
  { key: 'wik', label: 'Works in Kind' },
  { key: 'statement', label: 'Annual Statement' },
  /* BTC-SPEC-DC-01: agreements, securities, projects, what is owed, the
     forecast, the funding gap, TechnologyOne, reconciliation, the worklist and
     the reports. */
  { key: 'agreements', label: 'Planning Agreements' },
  { key: 'securities', label: 'Securities' },
  { key: 'projects', label: 'Infrastructure Projects' },
  { key: 'outstanding', label: 'Outstanding and Ageing' },
  { key: 'forecast', label: 'Income Forecast' },
  { key: 'funding', label: 'Funding Gap' },
  /* TechnologyOne is not on this menu (9 November): it is an outside system,
     so it sits under Administration, Integrations with the others and opens
     the same panel from there (nav 'technologyone' in App.tsx). */
  { key: 'reconciliation', label: 'Reconciliation' },
  { key: 'worklist', label: 'Compliance Worklist' },
  { key: 'reports', label: 'Contributions Reports' },
  { key: 'settings', label: 'Contributions Settings' },
];
const TITLES: Record<string, string> = {
  dashboard: 'Dashboard', plans: 'Contribution Plans', register: 'Register',
  schedule: 'Works Schedule', wik: 'Works in Kind', statement: 'Annual Statement', settings: 'Settings',
  agreements: 'Planning Agreements', securities: 'Securities', projects: 'Infrastructure Projects', outstanding: 'Outstanding and Ageing',
  forecast: 'Income Forecast', funding: 'Funding Gap', technologyone: 'TechnologyOne', reconciliation: 'Reconciliation',
  worklist: 'Compliance Worklist', reports: 'Reports',
};

const BASIS_LABEL: Record<string, string> = { per_dwelling: 'per dwelling', per_lot: 'per lot', per_m2: 'per m²', percent_cost: '% of cost', fixed: 'fixed' };

/* `Badge` and its two colour tables — LEVY_COLOR (#945f06 / #117937 / #636976)
 * and WORK_STATUS_COLOR below — were this screen's private chip, and the three
 * levy colours were an amber, a green and a grey chosen here for meanings the
 * whole product already had words for. They are StatusChip from ui.ts now:
 * 'outstanding' is the shared amber, 'paid' the shared green (which was already
 * exactly #117937) and 'waived' the muted token, and the shape was already
 * character for character the kit's. `statusTone` gained 'waived' and 'planned'
 * rather than this screen passing a colour, so the next register that shows
 * either word gets them free.
 *
 * The one chip still given a colour is the PLAN TYPE, which is not a status at
 * all — s7.11, s7.12 or a planning agreement — and #06738e is what it has always
 * been. It goes through chipColors() inside StatusChip exactly as it did here,
 * which is the readability guarantee: a translucent `c + '22'` fill is only a
 * pale tint while what is behind it is white, and two chips in this product
 * measured 4.495:1 and 4.496:1 against their own wash. chipColors composites the
 * tint over white for an OPAQUE fill and darkens the text until it clears 4.5:1. */
const PLAN_TYPE_COLOUR = 'var(--lg-teal-700)';

export function ContributionsWorkspace({ tab = 'dashboard', canEdit = true, canWik = false, canConfig = false }: {
  tab?: string; canEdit?: boolean; canWik?: boolean; canConfig?: boolean;
}) {
  const [t, setT] = useState(tab);
  const [regStatus, setRegStatus] = useState('');
  const goRegister = (status: string) => { setRegStatus(status); setT('register'); };
  return (
    <div className="lg-app">
      <ScreenTitleBar {...(t === 'technologyone' ? moduleHeader('Administration', 'TechnologyOne') : moduleHeader('Developer Contributions', TITLES[t] || 'Register'))} />
      <div className="lg-p-5">
        {t === 'dashboard' && <><Dashboard onRegister={goRegister} onPlans={() => setT('plans')} /><ContributionsInsight onGo={setT} /></>}
        {t === 'agreements' && <PlanningAgreements canEdit={canEdit} canDecide={canWik} />}
        {t === 'securities' && <Securities canEdit={canEdit} canDecide={canWik} />}
        {t === 'projects' && <InfrastructureProjects canEdit={canEdit} />}
        {t === 'outstanding' && <OutstandingContributions canEdit={canEdit} />}
        {t === 'forecast' && <ContributionsForecast canEdit={canEdit} />}
        {t === 'funding' && <FundingGap />}
        {t === 'technologyone' && <TechnologyOne canEdit={canEdit} canConfig={canConfig} />}
        {t === 'reconciliation' && <Reconciliation canEdit={canEdit} />}
        {t === 'worklist' && <ComplianceWorklist canConfig={canConfig} onGo={setT} />}
        {t === 'reports' && <ContributionsReports />}
        {t === 'plans' && <Plans canEdit={canEdit} />}
        {t === 'register' && <Register key={regStatus} canEdit={canEdit} initialStatus={regStatus} />}
        {t === 'schedule' && <WorksScheduleScreen canEdit={canEdit} />}
        {t === 'wik' && <WorksInKind canEdit={canEdit} canDecide={canWik} />}
        {t === 'statement' && <AnnualStatement />}
        {t === 'settings' && <><ContributionsSettings canConfig={canConfig} /><DemoDataCard canConfig={canConfig} /></>}
      </div>
    </div>
  );
}

function Dashboard({ onRegister, onPlans }: { onRegister: (status: string) => void; onPlans: () => void }) {
  const [d, setD] = useState<any>(null);
  /* Swallowed, this left "Loading…" on the screen for ever, so the outstanding
     and restricted-balance figures never arrived and nothing said why. */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.contribDashboard().then((r) => { setD(r); setErr(null); }).catch((e: any) => { setD(null); setErr(e?.message || String(e)); }); }, []);
  if (err) return <div className="lg-err" role="alert">The contributions dashboard could not be loaded, so none of its figures are shown. {err}</div>;
  if (!d) return <div className="lg-text-muted">Loading…</div>;
  const maxR = Math.max(1, ...(d.plans || []).map((p: any) => Math.max(Number(p.received), Number(p.spent))));

  // Severity KPI tiles — outstanding money is a warning when present; a negative
  // restricted balance (overspend) is bad, a positive one is healthy.
  const tiles: KpiTile[] = [
    { label: 'Received (receipted)', value: fmtMoneyRounded(d.totalReceived), onClick: () => onRegister('paid'), severity: 'good' },
    { label: 'Outstanding (levied)', value: fmtMoneyRounded(d.totalOutstanding), onClick: () => onRegister('outstanding'), severity: Number(d.totalOutstanding) > 0 ? 'warn' : undefined },
    { label: 'Spent (drawdown)', value: fmtMoneyRounded(d.totalSpent), onClick: onPlans },
    { label: 'Restricted balance held', value: fmtMoneyRounded(d.totalBalance), onClick: onPlans, severity: Number(d.totalBalance) < 0 ? 'crit' : 'good' },
  ];

  // Plans still carrying an outstanding (levied but not receipted) balance.
  const outstanding: WorkItem[] = (d.plans || [])
    .filter((p: any) => Number(p.outstanding) > 0)
    .sort((a: any, b: any) => Number(b.outstanding) - Number(a.outstanding))
    .map((p: any) => ({ id: p.id, title: `${p.code} · ${p.name}`, meta: `received ${fmtMoneyRounded(p.received)}`,
      tag: fmtMoneyRounded(p.outstanding), tagKind: 'warn' as const, onClick: () => onRegister('outstanding') }));

  // Restricted funds position — received money is either spent or still held.
  const held = Math.max(0, Number(d.totalBalance));

  return (
    <div>
      <KpiTiles items={tiles} />
      <DashTwoCol
        main={
          <DashCard title="Plans — received vs spent">
            {(d.plans || []).length === 0 && <div className="lg-text-muted lg-fs-md">No contribution plans yet.</div>}
            {(d.plans || []).map((p: any) => (
              <div key={p.id} className="lg-mb-4">
                {/* ---- THE PLAN'S NAME WRAPS RATHER THAN BEING CUT ---------
                    Measured by db/shot-sweep.mjs: "CP2019 · Armidale Regional
                    s7.11 Contributions Plan" lost 29 pixels of itself on this
                    row. A flex row with `space-between` and no wrap gives the
                    balance on the right its full width and takes the remainder
                    off the name, and a contribution plan's name is the one
                    thing on the row that identifies which plan the two bars
                    underneath are about. `flexWrap` lets the balance drop to
                    its own line on a narrow card instead, and `minWidth: 0`
                    lets the name itself wrap rather than insisting on its
                    content width and overflowing the card. */}
                <div className="lg-flex lg-wrap lg-gap-2 lg-justify-between lg-fs-md lg-mb-1">
                  <span className="lg-contributions-workspace__span-i1"><b>{p.code}</b> {p.name}</span>
                  <span className={`lg-fw-700 ${(Number(p.balance) < 0) ? 'lg-contributions-workspace__span-i2--v1a' : 'lg-contributions-workspace__span-i2--v1b'}`}>balance {fmtMoneyRounded(p.balance)}</span>
                </div>
                <div className="lg-flex lg-gap-2 lg-items-center lg-fs-sm lg-text-muted">
                  <span className="lg-contributions-workspace__w70">received</span>
                  <div className="lg-flex-1 lg-contributions-workspace__dashboard-scroll"><div className="lg-contributions-workspace__dashboard-box lg-contributions-workspace__div-i3" style={cssVars({ '--lg-contributions-workspace-i3-width': cssPx(`${(Number(p.received) / maxR) * 100}%`) })} /></div>
                  <span className="lg-text-right lg-contributions-workspace__w90">{fmtMoneyRounded(p.received)}</span>
                </div>
                <div className="lg-flex lg-gap-2 lg-items-center lg-fs-sm lg-text-muted lg-mt-1">
                  <span className="lg-contributions-workspace__w70">spent</span>
                  <div className="lg-flex-1 lg-contributions-workspace__dashboard-scroll"><div className="lg-contributions-workspace__dashboard-box lg-contributions-workspace__div-i4" style={cssVars({ '--lg-contributions-workspace-i4-width': cssPx(`${(Number(p.spent) / maxR) * 100}%`) })} /></div>
                  <span className="lg-text-right lg-contributions-workspace__w90">{fmtMoneyRounded(p.spent)}</span>
                </div>
              </div>
            ))}
          </DashCard>
        }
        rail={<>
          <DashCard title="Outstanding by plan" sub={outstanding.length ? `${outstanding.length} plan${outstanding.length === 1 ? '' : 's'}` : undefined} pad={false}>
            <Worklist items={outstanding} empty="Nothing outstanding. Every levy has been receipted." />
          </DashCard>
          <DashCard title="Restricted funds position" sub="of money received">
            {Number(d.totalReceived) > 0
              ? <SplitMeter parts={[
                  { label: 'Spent', value: Number(d.totalSpent), color: SERIES.blue, onClick: onPlans },
                  { label: 'Held', value: held, color: SERIES.aqua, onClick: onPlans },
                ]} />
              : <div className="lg-text-muted lg-fs-md">Nothing receipted yet.</div>}
          </DashCard>
        </>}
      />
    </div>
  );
}

function Plans({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [edit, setEdit] = useState<any | 'new' | null>(null);
  const [key, setKey] = useState(0);
  /* `.catch(() => setRows([]))` drew "No contribution plans yet." over a failed
     load, telling an officer the council has adopted none. */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.contribPlans().then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e?.message || String(e)); }); }, [key]);
  const cols: GridCol[] = [
    { key: 'code', label: 'Code', width: 90, render: (r) => <b className="lg-text-brand">{r.code}</b> },
    { key: 'name', label: 'Plan' },
    { key: 'planType', label: 'Type', render: (r) => <StatusChip color={PLAN_TYPE_COLOUR} label={r.planType} /> },
    { key: 'received', label: 'Received', align: 'right', render: (r) => fmtMoney(r.received), value: (r) => Number(r.received) },
    { key: 'outstanding', label: 'Outstanding', align: 'right', render: (r) => fmtMoney(r.outstanding), value: (r) => Number(r.outstanding) },
    { key: 'spent', label: 'Spent', align: 'right', render: (r) => fmtMoney(r.spent), value: (r) => Number(r.spent) },
    { key: 'balance', label: 'Balance', align: 'right', render: (r) => <b className={`${(Number(r.received) - Number(r.spent) < 0) ? 'lg-contributions-workspace__b-i5--v1a' : 'lg-contributions-workspace__b-i5--v1b'}`}>{fmtMoney(Number(r.received) - Number(r.spent))}</b>, value: (r) => Number(r.received) - Number(r.spent) },
  ];
  return (
    <div>
      <DataGrid gridId="contrib:plans" columns={cols} rows={rows} error={err} actions={[{ label: 'Open', onClick: (r) => setEdit(r) }]}
        createLabel={canEdit ? 'New plan' : undefined} onCreate={canEdit ? () => setEdit('new') : undefined} onRowClick={(r) => setEdit(r)} empty={emptyState('No contributions plans yet.', 'A plan is the adopted s7.11 or s7.12 instrument that sets what a development contributes and what the money may be spent on. Add the plan before any levy can be raised against it.')} />
      {edit && <PlanEditor id={edit === 'new' ? null : edit.id} canEdit={canEdit} onClose={() => setEdit(null)} onSaved={() => { setKey((k) => k + 1); }} />}
    </div>
  );
}
function PlanEditor({ id, canEdit, onClose, onSaved }: { id: string | null; canEdit: boolean; onClose: () => void; onSaved: () => void }) {
  const [p, setP] = useState<any>(id ? null : { planType: 's7.11', incomeAccountCode: '4500', isActive: true });
  const [err, setErr] = useState<string | null>(null);
  const [rate, setRate] = useState<any | null>(null);
  const [exp, setExp] = useState<any>({});
  const [showExp, setShowExp] = useState(false);
  /* THREE FORMS, THREE CONTRACTS. This one component holds the plan itself, the
     inline rate-schedule row and the inline expenditure row, and all three can
     be on screen at once — so they get a `useDialogForm` each. One shared hook
     would have made pressing "Save plan" complain about a half-typed rate
     description, which is worse than the dead button it replaces. */
  const planForm = useDialogForm();
  const rateForm = useDialogForm();
  const expForm = useDialogForm();
  /* Swallowed, a failed load left "Loading…" in the modal for ever. */
  const load = () => id && api.contribPlan(id).then((r) => { setP(r); setErr(null); }).catch((e: any) => setErr(e?.message || String(e)));
  useEffect(() => { load(); }, [id]);
  async function savePlan() { setErr(null); try { const r = await api.contribSavePlan(p); if (!id) { onSaved(); onClose(); } else { await load(); onSaved(); } return r; } catch (e: any) { setErr(e.message || String(e)); } }
  async function saveRate() { if (!id) return; setErr(null); try { await api.contribSaveRate(id, rate); setRate(null); await load(); onSaved(); } catch (e: any) { setErr(e.message || String(e)); } }
  async function addExp() { if (!id) return; setErr(null); try { await api.contribAddExpenditure(id, { ...exp, amount: Number(exp.amount || 0) }); setExp({}); setShowExp(false); await load(); onSaved(); } catch (e: any) { setErr(e.message || String(e)); } }
  if (!p) return <Modal title="Contribution plan" onClose={onClose}>{err
    ? <div className="lg-err" role="alert">This contribution plan could not be loaded. {err}</div>
    : <div className="lg-text-muted">Loading…</div>}</Modal>;
  return (
    <Modal title={id ? `${p.code} — ${p.name}` : 'New contribution plan'} onClose={onClose} wide
      footer={canEdit && <>{planForm.whyDisabled}<button className="lg-btn--ghost" onClick={onClose}>Close</button><button {...planForm.saveButton(savePlan)} className="lg-btn">Save plan</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {planForm.banner}
      <fieldset disabled={!canEdit} className="lg-p-0 lg-m-0 lg-contributions-workspace__plan-editor-fieldset">
        {planForm.requiredLegend}
        <div className="lg-flex lg-gap-3">
          <div className="lg-contributions-workspace__w130"><label className="lg-block lg-fs-md lg-fw-600 lg-contributions-workspace__plan-editor-label" htmlFor={planForm.id('code')}>Code<RequiredMark /></label><input {...planForm.require('code', 'Code', p.code)} className="lg-input" value={p.code || ''} disabled={!!id} onChange={(e) => setP((s: any) => ({ ...s, code: e.target.value.toUpperCase() }))} /></div>
          <div className="lg-flex-1"><label className="lg-block lg-fs-md lg-fw-600 lg-contributions-workspace__plan-editor-label" htmlFor={planForm.id('name')}>Name<RequiredMark /></label><input {...planForm.require('name', 'Name', p.name)} className="lg-input" value={p.name || ''} onChange={(e) => setP((s: any) => ({ ...s, name: e.target.value }))} /></div>
        </div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-contributions-workspace__w160"><label className="lg-block lg-fs-md lg-fw-600 lg-contributions-workspace__plan-editor-label">Type</label><select className="lg-input" value={p.planType} onChange={(e) => setP((s: any) => ({ ...s, planType: e.target.value }))}><option value="s7.11">s7.11</option><option value="s7.12">s7.12</option><option value="planning_agreement">Planning agreement</option></select></div>
          <div className="lg-contributions-workspace__w150"><label className="lg-block lg-fs-md lg-fw-600 lg-contributions-workspace__plan-editor-label">Adopted</label><DateInput type="date" className="lg-input" value={p.adoptedDate ? String(p.adoptedDate).slice(0, 10) : ''} onChange={(e) => setP((s: any) => ({ ...s, adoptedDate: e.target.value }))} /></div>
          <div className="lg-contributions-workspace__w130"><label className="lg-block lg-fs-md lg-fw-600 lg-contributions-workspace__plan-editor-label">Income account</label><input className="lg-input" value={p.incomeAccountCode || ''} onChange={(e) => setP((s: any) => ({ ...s, incomeAccountCode: e.target.value }))} /></div>
        </div>
        <div className="lg-flex lg-gap-3 lg-wrap">
          <div className="lg-contributions-workspace__w160"><label className="lg-block lg-fs-md lg-fw-600 lg-contributions-workspace__plan-editor-label" htmlFor="plan-catchment">Catchment</label><input id="plan-catchment" className="lg-input" value={p.catchment || ''} onChange={(e) => setP((s: any) => ({ ...s, catchment: e.target.value }))} /></div>
          <div className="lg-contributions-workspace__w200"><label className="lg-block lg-fs-md lg-fw-600 lg-contributions-workspace__plan-editor-label" htmlFor="plan-reserve">TechnologyOne reserve account</label><input id="plan-reserve" className="lg-input" value={p.reserveAccountCode || ''} onChange={(e) => setP((s: any) => ({ ...s, reserveAccountCode: e.target.value }))} /></div>
          <div className="lg-contributions-workspace__w180"><label className="lg-block lg-fs-md lg-fw-600 lg-contributions-workspace__plan-editor-label" htmlFor="plan-expacct">Expenditure account</label><input id="plan-expacct" className="lg-input" value={p.expenditureAccountCode || ''} onChange={(e) => setP((s: any) => ({ ...s, expenditureAccountCode: e.target.value }))} /></div>
          <div className="lg-contributions-workspace__w180"><label className="lg-block lg-fs-md lg-fw-600 lg-contributions-workspace__plan-editor-label" htmlFor="plan-spendyears">Expected spend period (years)</label><input id="plan-spendyears" type="number" className="lg-input" value={p.expectedSpendYears ?? ''} onChange={(e) => setP((s: any) => ({ ...s, expectedSpendYears: e.target.value }))} /></div>
        </div>
        <label className="lg-block lg-fs-md lg-fw-600 lg-contributions-workspace__plan-editor-label">Description</label>
        <textarea className="lg-input lg-contributions-workspace__plan-editor-textarea" value={p.description || ''} onChange={(e) => setP((s: any) => ({ ...s, description: e.target.value }))} />
      </fieldset>

      {id && (
        <>
          <div className="lg-flex lg-gap-5 lg-wrap lg-contributions-workspace__plan-editor-box">
            <Stat label="Received" v={fmtMoney(p.received)} color="var(--lg-success)" />
            <Stat label="Outstanding" v={fmtMoney(p.outstanding)} />
            <Stat label="Spent" v={fmtMoney(p.spent)} color={BRAND} />
            <Stat label="Restricted balance" v={fmtMoney(p.balance)} color={Number(p.balance) < 0 ? 'var(--lg-red-550)' : 'var(--lg-success)'} />
          </div>

          <div className="lg-fw-700 lg-text-brand lg-contributions-workspace__plan-editor-box-2">Rate schedule</div>
          {(p.rates || []).map((rt: any) => (
            <div key={rt.id} className="lg-flex lg-items-center lg-gap-3 lg-fs-md lg-contributions-workspace__plan-editor-box-3">
              <span className="lg-text-muted lg-contributions-workspace__w60">{rt.code}</span>
              <span className="lg-flex-1">{rt.description}</span>
              <StatusChip tone="neutral" label={BASIS_LABEL[rt.basis] || rt.basis} />
              <span className="lg-text-right lg-fw-700 lg-contributions-workspace__w90">{rt.basis === 'percent_cost' ? `${rt.amount}%` : fmtMoney(rt.amount)}</span>
              {canEdit && <button className="lg-pointer lg-fs-sm lg-text-brand lg-contributions-workspace__plan-editor-button" onClick={() => setRate({ ...rt })}>edit</button>}
              {/* Uncaught: a refused removal skipped the reload, so the rate sat
                  there as though the ✕ had simply not registered. */}
              {canEdit && <button className="lg-pointer lg-fs-md lg-contributions-workspace__plan-editor-button-2" aria-label={`Remove rate ${rt.code}`} onClick={async () => { try { await api.contribRemoveRate(rt.id); setErr(null); await load(); onSaved(); } catch (e: any) { setErr(`That rate was not removed. ${e?.message || String(e)}`.trim()); } }}>✕</button>}
            </div>
          ))}
          {canEdit && !rate && <button className="lg-btn--ghost lg-mt-2 lg-fs-sm lg-contributions-workspace__plan-editor-button-3" onClick={() => setRate({ basis: 'per_dwelling', amount: 0 })}>+ Add rate</button>}
          {rate && (
            <div className="lg-mt-2 lg-p-3 lg-contributions-workspace__plan-editor-panel">
              {rateForm.banner}
              <div className="lg-flex lg-gap-2 lg-wrap lg-items-center">
                <input className="lg-fs-md lg-contributions-workspace__plan-editor-input" placeholder="Code" value={rate.code || ''} onChange={(e) => setRate((s: any) => ({ ...s, code: e.target.value }))} />
                <input {...rateForm.require('description', 'Description', rate.description)} className="lg-flex-1 lg-fs-md lg-contributions-workspace__plan-editor-input-2 lg-contributions-workspace__input-i6" placeholder="Description" value={rate.description || ''} onChange={(e) => setRate((s: any) => ({ ...s, description: e.target.value }))} />
                <select aria-label="What the contribution rate is charged per" className="lg-fs-md lg-contributions-workspace__plan-editor-select" value={rate.basis} onChange={(e) => setRate((s: any) => ({ ...s, basis: e.target.value }))}>{Object.entries(BASIS_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
                <input className="lg-fs-md lg-contributions-workspace__plan-editor-input-3" type="number" placeholder="Amount" value={rate.amount ?? ''} onChange={(e) => setRate((s: any) => ({ ...s, amount: e.target.value }))} />
                <button {...rateForm.saveButton(saveRate)} className="lg-btn">Save</button>
                <button className="lg-btn--ghost" onClick={() => setRate(null)}>Cancel</button>
                {rateForm.whyDisabled}
              </div>
            </div>
          )}

          <div className="lg-fw-700 lg-text-brand lg-contributions-workspace__plan-editor-box-4">Expenditure (drawdown)</div>
          {(p.expenditure || []).map((e: any) => (
            <div key={e.id} className="lg-flex lg-items-center lg-gap-3 lg-fs-md lg-contributions-workspace__plan-editor-box-3">
              <span className="lg-text-muted lg-contributions-workspace__w90">{fmtDate(e.spentDate)}</span>
              <span className="lg-flex-1">{e.description}{e.reference ? ` · ${e.reference}` : ''}</span>
              <span className="lg-text-right lg-fw-700 lg-text-brand lg-contributions-workspace__w90">{fmtMoney(e.amount)}</span>
              {/* Uncaught, same shape as the rate removal above. */}
              {canEdit && <button className="lg-pointer lg-fs-md lg-contributions-workspace__plan-editor-button-2" aria-label={`Remove expenditure ${e.description}`} onClick={async () => { try { await api.contribRemoveExpenditure(e.id); setErr(null); await load(); onSaved(); } catch (ex: any) { setErr(`That drawdown was not removed. ${ex?.message || String(ex)}`.trim()); } }}>✕</button>}
            </div>
          ))}
          {canEdit && (showExp ? (
            <div className="lg-mt-2">
              {expForm.banner}
              <div className="lg-flex lg-gap-2 lg-wrap lg-items-center">
                <DateInput type="date" aria-label="The date the money was spent" className="lg-contributions-workspace__dateinput-i7" wrapClassName="lg-date-input--fill lg-contributions-workspace__dateinput-wrap-i7" value={exp.spentDate || ''} onChange={(e) => setExp((s: any) => ({ ...s, spentDate: e.target.value }))} />
                <input {...expForm.require('description', 'Description', exp.description)} className="lg-flex-1 lg-fs-md lg-contributions-workspace__plan-editor-input-2 lg-contributions-workspace__input-i6" placeholder="Description" value={exp.description || ''} onChange={(e) => setExp((s: any) => ({ ...s, description: e.target.value }))} />
                <input className="lg-fs-md lg-contributions-workspace__plan-editor-input-4" placeholder="Reference" value={exp.reference || ''} onChange={(e) => setExp((s: any) => ({ ...s, reference: e.target.value }))} />
                <input className="lg-fs-md lg-contributions-workspace__plan-editor-input-3" type="number" placeholder="Amount" value={exp.amount ?? ''} onChange={(e) => setExp((s: any) => ({ ...s, amount: e.target.value }))} />
                <button {...expForm.saveButton(addExp)} className="lg-btn">Add</button>
                <button className="lg-btn--ghost" onClick={() => setShowExp(false)}>Cancel</button>
                {expForm.whyDisabled}
              </div>
            </div>
          ) : <button className="lg-btn--ghost lg-mt-2 lg-fs-sm lg-contributions-workspace__plan-editor-button-3" onClick={() => setShowExp(true)}>+ Add expenditure</button>)}

          <WorksSchedule planId={id} canEdit={canEdit} onChanged={() => { load(); onSaved(); }} />
          {/* DC-15: who changed the plan, its rates, its interest and its spending. */}
          <details className="lg-mt-4"><summary className="lg-fw-700 lg-text-brand lg-pointer">Audit history</summary><div className="lg-mt-2"><HistoryPanel kind="plan" id={id} /></div></details>
        </>
      )}
    </Modal>
  );
}

const WORK_CATEGORY: Record<string, string> = { open_space: 'Open space', roads: 'Roads', drainage: 'Drainage', community_facilities: 'Community facilities', traffic: 'Traffic', other: 'Other' };
/* The works programme's own statuses. The list is kept because it is what the
   picker below offers; the colours are the kit's now — 'planned' neutral,
   'in_progress' the shared blue, 'completed' the shared green (already
   #117937 here) and 'deferred' the shared amber. */
const WORK_STATUSES = ['planned', 'in_progress', 'completed', 'deferred'];
function WorksSchedule({ planId, canEdit, onChanged }: { planId: string; canEdit: boolean; onChanged: () => void }) {
  const [works, setWorks] = useState<any[]>([]);
  const [edit, setEdit] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const form = useDialogForm();
  /* Swallowed, the works schedule simply did not render, so a plan with a
     works program looked like one with none, on the table that says what the
     contributions were collected to build. */
  const load = () => api.contribWorks(planId).then((r) => { setWorks(r); setErr(null); }).catch((e: any) => { setWorks([]); setErr(e?.message || String(e)); });
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [planId]);
  async function save() { setErr(null); try { await api.contribSaveWork(planId, { ...edit, estimatedCost: Number(edit.estimatedCost || 0), contributionFunded: Number(edit.contributionFunded || 0), otherFunding: Number(edit.otherFunding || 0), actualCost: Number(edit.actualCost || 0) }); setEdit(null); load(); onChanged(); } catch (e: any) { setErr(e.message || String(e)); } }
  return (
    <div className="lg-mt-5">
      <div className="lg-fw-700 lg-text-brand lg-contributions-workspace__plan-editor-box-2">Works schedule (works program)</div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {works.length > 0 && (
        <table className="lg-w-full lg-collapse lg-fs-md">
          <thead><tr>{['Ref', 'Work', 'Category', 'Year', 'Status', 'Contribution-funded', 'Spent', ''].map((h, i) => <th key={h} className={`lg-text-muted lg-fw-600 lg-contributions-workspace__works-schedule-head-cell lg-contributions-workspace__th-i8 ${(i >= 5 && i <= 6) ? 'lg-contributions-workspace__th-i8--v1a' : 'lg-contributions-workspace__th-i8--v1b'}`}>{h}</th>)}</tr></thead>
          <tbody>
            {works.map((w) => (
              <tr key={w.id}>
                <td className="lg-contributions-workspace__works-schedule-cell">{w.workRef || '—'}</td><td className="lg-contributions-workspace__works-schedule-cell">{w.description}</td><td className="lg-contributions-workspace__works-schedule-cell">{WORK_CATEGORY[w.category] || '—'}</td>
                <td className="lg-contributions-workspace__works-schedule-cell">{w.expectedYear || '—'}</td><td className="lg-contributions-workspace__works-schedule-cell"><StatusChip status={w.status} label={String(w.status).replace('_', ' ')} /></td>
                <td className="lg-text-right lg-fw-700 lg-contributions-workspace__works-schedule-cell">{fmtMoney(w.contributionFunded)}</td>
                <td className="lg-text-right lg-text-brand lg-contributions-workspace__works-schedule-cell">{fmtMoney(w.spentToDate)}</td>
                {/* Uncaught: a refused removal left the work on the schedule
                    with nothing said. */}
                <td className="lg-text-right lg-contributions-workspace__works-schedule-cell">{canEdit && <><button className="lg-pointer lg-fs-sm lg-text-brand lg-contributions-workspace__plan-editor-button" onClick={() => setEdit({ ...w })}>edit</button><button className="lg-pointer lg-fs-md lg-contributions-workspace__plan-editor-button-2" aria-label={`Remove ${w.description}`} onClick={async () => { try { await api.contribRemoveWork(w.id); setErr(null); load(); onChanged(); } catch (e: any) { setErr(`That work was not removed from the schedule. ${e?.message || String(e)}`.trim()); } }}>✕</button></>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {canEdit && !edit && <button className="lg-btn--ghost lg-mt-2 lg-fs-sm lg-contributions-workspace__plan-editor-button-3" onClick={() => setEdit({ status: 'planned' })}>+ Add work</button>}
      {edit && (
        <div className="lg-p-3 lg-mt-2 lg-contributions-workspace__plan-editor-panel">
          {form.banner}
          <div className="lg-flex lg-gap-2 lg-wrap lg-items-center">
          <input className="lg-fs-md lg-contributions-workspace__plan-editor-input" placeholder="Ref" value={edit.workRef || ''} onChange={(e) => setEdit((s: any) => ({ ...s, workRef: e.target.value }))} />
          <input {...form.require('description', 'Description', edit.description)} className="lg-flex-1 lg-fs-md lg-contributions-workspace__plan-editor-input-2 lg-contributions-workspace__input-i6" placeholder="Description *" value={edit.description || ''} onChange={(e) => setEdit((s: any) => ({ ...s, description: e.target.value }))} />
          <select aria-label="The category of work" className="lg-fs-md lg-contributions-workspace__works-schedule-select" value={edit.category || ''} onChange={(e) => setEdit((s: any) => ({ ...s, category: e.target.value }))}><option value="">Category…</option>{Object.entries(WORK_CATEGORY).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          <input className="lg-fs-md lg-contributions-workspace__works-schedule-input" placeholder="Year" value={edit.expectedYear || ''} onChange={(e) => setEdit((s: any) => ({ ...s, expectedYear: e.target.value }))} />
          <select aria-label="The status of the work" className="lg-fs-md lg-contributions-workspace__works-schedule-select-2" value={edit.status} onChange={(e) => setEdit((s: any) => ({ ...s, status: e.target.value }))}>{WORK_STATUSES.map((k) => <option key={k} value={k}>{k.replace('_', ' ')}</option>)}</select>
          <input className="lg-fs-md lg-contributions-workspace__works-schedule-select-2" type="number" placeholder="Contribution $" value={edit.contributionFunded ?? ''} onChange={(e) => setEdit((s: any) => ({ ...s, contributionFunded: e.target.value }))} />
          <button {...form.saveButton(save)} className="lg-btn">Save</button>
          <button className="lg-btn--ghost" onClick={() => setEdit(null)}>Cancel</button>
          {form.whyDisabled}
          </div>
        </div>
      )}
    </div>
  );
}

function defaultFy(): string {
  const d = new Date(); const y = d.getUTCFullYear(); const sy = d.getUTCMonth() >= 6 ? y : y - 1;
  return `${sy}/${String((sy + 1) % 100).padStart(2, '0')}`;
}
function AnnualStatement() {
  const [year, setYear] = useState(defaultFy());
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [report, setReport] = useState(false);
  const [intFor, setIntFor] = useState<any | null>(null);
  const load = () => { setErr(null); api.contribAnnualStatement(year).then(setD).catch((e) => setErr(e.message)); };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [year]);
  async function saveInterest() { try { await api.contribRecordInterest(intFor.planId, { financialYear: year, amount: Number(intFor.amount || 0) }); setIntFor(null); load(); } catch (e: any) { setErr(e.message || String(e)); } }
  const years = (() => { const cur = Number(defaultFy().slice(0, 4)); const out = []; for (let y = cur; y >= cur - 5; y--) out.push(`${y}/${String((y + 1) % 100).padStart(2, '0')}`); return out; })();
  return (
    <div>
      <div className="lg-flex lg-gap-3 lg-items-end lg-mb-4 lg-wrap">
        <div><label className="lg-block lg-fs-md lg-fw-600 lg-contributions-workspace__plan-editor-label">Financial year</label><select className="lg-input lg-contributions-workspace__w140" value={year} onChange={(e) => setYear(e.target.value)}>{years.map((y) => <option key={y} value={y}>{y}</option>)}</select></div>
        <button className="lg-btn" onClick={() => setReport(true)}>Open statement (print / PDF)</button>
        <a href={api.contribAnnualStatementUrl(year)} target="_blank" rel="noreferrer" className="lg-btn--ghost lg-contributions-workspace__annual-statement-link">↗ New tab</a>
      </div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-fs-md lg-text-muted lg-mb-3">Statutory annual statement of s7.11 / s7.12 contributions (EP&amp;A Regulation): opening + received + interest − expended = closing held balance, per plan.</div>
      {d && <table className="lg-w-full lg-collapse">
        <thead><tr><th className="lg-text-left lg-text-right lg-text-muted lg-fw-600 lg-fs-sm lg-contributions-workspace__annual-statement-head-cell lg-contributions-workspace__th-i10">Plan</th><th className="lg-text-right lg-text-muted lg-fw-600 lg-fs-sm lg-contributions-workspace__annual-statement-head-cell lg-contributions-workspace__th-i10">Opening</th><th className="lg-text-right lg-text-muted lg-fw-600 lg-fs-sm lg-contributions-workspace__annual-statement-head-cell lg-contributions-workspace__th-i10">Received</th><th className="lg-text-right lg-text-muted lg-fw-600 lg-fs-sm lg-contributions-workspace__annual-statement-head-cell lg-contributions-workspace__th-i10">Interest</th><th className="lg-text-right lg-text-muted lg-fw-600 lg-fs-sm lg-contributions-workspace__annual-statement-head-cell lg-contributions-workspace__th-i10">Expended</th><th className="lg-text-right lg-text-muted lg-fw-600 lg-fs-sm lg-contributions-workspace__annual-statement-head-cell lg-contributions-workspace__th-i10">Closing (held)</th><th className="lg-text-right lg-text-muted lg-fw-600 lg-fs-sm lg-contributions-workspace__annual-statement-head-cell lg-contributions-workspace__th-i10"></th></tr></thead>
        <tbody>
          {d.plans.map((p: any) => (
            <tr key={p.planId}>
              <td className="lg-text-left lg-text-right lg-tabular lg-contributions-workspace__annual-statement-cell">{p.code} <span className="lg-text-muted">{p.name}</span></td>
              <td className="lg-text-right lg-tabular lg-contributions-workspace__annual-statement-cell">{fmtMoney(p.opening)}</td><td className="lg-text-right lg-tabular lg-contributions-workspace__annual-statement-cell">{fmtMoney(p.received)}</td>
              <td className="lg-text-right lg-tabular lg-contributions-workspace__annual-statement-cell">{fmtMoney(p.interest)}</td><td className="lg-text-right lg-tabular lg-contributions-workspace__annual-statement-cell">{fmtMoney(p.spent)}</td>
              <td className="lg-fw-700 lg-text-success lg-text-right lg-tabular lg-contributions-workspace__annual-statement-cell">{fmtMoney(p.closing)}</td>
              <td className="lg-text-right lg-tabular lg-contributions-workspace__annual-statement-cell"><button className="lg-pointer lg-fs-sm lg-text-brand lg-contributions-workspace__plan-editor-button" onClick={() => setIntFor({ planId: p.planId, code: p.code, amount: p.interest })}>interest</button></td>
            </tr>
          ))}
          {!d.plans.length && <tr><td colSpan={7} className="lg-empty">No contribution plans yet.</td></tr>}
        </tbody>
        {d.plans.length > 0 && <tfoot><tr className="lg-fw-800 lg-contributions-workspace__annual-statement-row">
          <td className="lg-text-left lg-text-right lg-tabular lg-contributions-workspace__annual-statement-cell">Total (all plans)</td><td className="lg-text-right lg-tabular lg-contributions-workspace__annual-statement-cell">{fmtMoney(d.totals.opening)}</td><td className="lg-text-right lg-tabular lg-contributions-workspace__annual-statement-cell">{fmtMoney(d.totals.received)}</td>
          <td className="lg-text-right lg-tabular lg-contributions-workspace__annual-statement-cell">{fmtMoney(d.totals.interest)}</td><td className="lg-text-right lg-tabular lg-contributions-workspace__annual-statement-cell">{fmtMoney(d.totals.spent)}</td><td className="lg-text-right lg-tabular lg-contributions-workspace__annual-statement-cell">{fmtMoney(d.totals.closing)}</td><td className="lg-text-right lg-tabular lg-contributions-workspace__annual-statement-cell"></td>
        </tr></tfoot>}
      </table>}
      {intFor && (
        <InterestDialog value={intFor} year={year} onChange={setIntFor} onClose={() => setIntFor(null)} onSave={saveInterest} />
      )}
      {report && <ReportViewer title={`Annual Contributions Statement — ${year}`} htmlUrl={api.contribAnnualStatementUrl(year)} onClose={() => setReport(false)} />}
    </div>
  );
}
/* Lifted out of the annual statement so it can hold `useDialog`: the hook has
 * to mount and unmount with the dialog, and a hook called from the screen would
 * have run for the whole life of the statement. As a plain overlay this
 * announced nothing, left focus on the row behind it, let Tab walk out into the
 * covered statement and ignored Escape. */
function InterestDialog({ value, year, onChange, onClose, onSave }: { value: any; year: string; onChange: (v: any) => void; onClose: () => void; onSave: () => void }) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const fieldId = useId();
  return (
    <Drawer title={<>Interest earned — {value.code} · {year}</>} onClose={onClose}>
        <label className="lg-block lg-fs-md lg-fw-600 lg-contributions-workspace__plan-editor-label" htmlFor={fieldId}>Interest amount for the year</label>
        <input id={fieldId} type="number" className="lg-input" value={value.amount ?? ''} onChange={(e) => onChange({ ...value, amount: e.target.value })} />
        <div className="lg-flex lg-justify-end lg-gap-3 lg-mt-4"><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" onClick={onSave}>Save</button></div>
      </Drawer>
  );
}

function Stat({ label, v, color }: { label: string; v: any; color?: string }) {
  return <div><div className="lg-fs-xl lg-fw-800 lg-contributions-workspace__div-i17" style={cssVars({ '--lg-contributions-workspace-i17-color': cssPx(color || PURPLE) })}>{v}</div><div className="lg-fs-sm lg-text-muted">{label}</div></div>;
}

function Register({ canEdit, initialStatus = '' }: { canEdit: boolean; initialStatus?: string }) {
  const confirm = useConfirm();
  const [rows, setRows] = useState<any[]>([]);
  const [status, setStatus] = useState(initialStatus);
  const [key, setKey] = useState(0);
  /* Was a private `banner` cleared by its own four-second setTimeout. One
     duration for the whole product, one live region mounted before it has
     anything to say, and cleared on unmount — useFlash in ui.ts. The reload is
     keyed on `key`, which it always was, so clearing the message has never been
     what makes this register re-read. */
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  /* `.catch(() => setRows([]))` drew "No contributions levied yet." over a
     failed load, on a register of money owed to the council. */
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    const t = setTimeout(() => api.contribLevies({ status: status || undefined })
      .then((r) => { setRows(r); setErr(null); })
      .catch((e: any) => { setRows([]); setErr(e?.message || String(e)); }), 150);
    return () => clearTimeout(t);
  }, [status, key]);
  /* The register returns 500 levies and the grid filters THOSE in the browser. A
     council determining a couple of thousand applications a year raises more than
     one levy on many of them, so a few years of trading puts this register past
     500 for good. Two things then went wrong and the second is worse.
     An officer checking whether an application's contribution had been receipted
     typed the application number into the column filter and was told it had never
     been levied. That is a developer proceeding without paying, and it is not
     recoverable once the certificate issues.
     And this is RESTRICTED money. A contributions plan has to account for what was
     levied, what was collected and what is still owing, and those figures go in the
     annual statements. Both totals therefore come back summed in the database over
     the whole filtered set: summing the visible 500 of 2,000 levies is not an
     estimate, it is a misstatement about restricted funds. */
  const [count, setCount] = useState<CountState<{ totalLevied: number; totalOutstanding: number }>>(null);
  useEffect(() => {
    api.contribLeviesCount({ status: status || undefined }).then(setCount).catch(() => setCount(countUnavailable()));
  }, [status, key]);
  const reload = (m?: string) => { setKey((k) => k + 1); if (m) setFlash(m); };
  const read = countRead(count);
  const cols: GridCol[] = [
    { key: 'applicationNumber', label: 'Application', width: 120, render: (r) => <b className="lg-text-brand">{r.applicationNumber || '—'}</b> },
    { key: 'planCode', label: 'Plan', render: (r) => `${r.planCode} · ${r.planName}` },
    { key: 'description', label: 'Contribution' },
    { key: 'leviedDate', label: 'Levied', render: (r) => fmtDate(r.leviedDate), value: (r) => r.leviedDate },
    { key: 'amount', label: 'Amount', align: 'right', render: (r) => fmtMoney(r.amount), value: (r) => Number(r.amount) },
    { key: 'status', label: 'Status', render: (r) => <StatusChip status={r.status} />, value: (r) => r.status },
  ];
  const [historyOf, setHistoryOf] = useState<any>(null);
  const actions: GridAction[] = [
    /* `alert(e.message)` was the error channel on both of these: a browser box,
       outside the page, that a screen reader never sees and that looks like the
       browser has failed rather than the save. The screen already has an error
       line; it now uses it. */
    { label: 'Receipt', onClick: async (r) => { try { await api.contribPayLevy(r.id); reload('Contribution receipted and posted to the GL.'); } catch (e: any) { setErr(e?.message || String(e)); } }, hide: (r) => !canEdit || r.status !== 'outstanding' },
    /* The receipt document, with the TechnologyOne receipt number where the
       money was taken there (DC-09), and a refund through the same ledger. */
    { label: 'Print receipt', onClick: (r) => { window.open(api.dcUrl(`levies/${r.id}/receipt`), '_blank', 'noopener'); }, hide: (r) => r.status !== 'paid' },
    {
      label: 'Refund', danger: true, hide: (r) => !canEdit || r.status !== 'paid',
      onClick: async (r) => {
        const amt = await confirm.ask({ title: `Refund money paid on ${r.levyNumber || 'this levy'}?`, consequence: 'The refund is posted to the general ledger (debit the income account, credit cash) and taken off the plan\'s received and held figures.', confirmLabel: 'Next', danger: true, reason: { label: 'Amount', type: 'number', initial: String(r.paidAmount ?? r.amount) } });
        if (!amt) return;
        const why = await confirm.ask({ title: 'Why is it being refunded?', consequence: 'Recorded on the refund and in the levy\'s history.', confirmLabel: 'Refund', danger: true, reason: { label: 'Reason' } });
        if (!why) return;
        try { await api.dcPost('refunds', { levyId: r.id, amount: Number(amt), reason: why }); reload('Refunded and posted to the GL.'); } catch (e: any) { setErr(e?.message || String(e)); }
      },
    },
    { label: 'History', onClick: (r) => setHistoryOf(r) },
    {
      label: 'Waive',
      onClick: async (r) => {
        const reason = await confirm.ask({
          title: `Waive the contribution on ${r.applicationNumber || 'this application'}?`,
          /* Waiving is forgiving money the council was owed under an adopted
             plan, which is why the reason is not optional and why the amount is
             named: it is the number an auditor asks about. */
          consequence: `${fmtMoney(r.amount)} stops being payable and leaves the outstanding total. The reason is kept on the levy, because a waived contribution with nothing beside it is the first thing an auditor asks about.`,
          confirmLabel: 'Waive it', danger: true,
          reason: {
            label: 'Why is it being waived?',
            requiredMessage: 'A reason is required. This is money owed under an adopted contributions plan, and the reason is what the council answers for.',
          },
        });
        if (reason === null) return;
        try { await api.contribWaiveLevy(r.id, { reason }); reload('Contribution waived.'); } catch (e: any) { setErr(e?.message || String(e)); }
      },
      hide: (r) => !canEdit || r.status !== 'outstanding',
    },
  ];
  return (
    <div>
      {flashRegion}
      <div className="lg-flex lg-gap-2 lg-mb-3 lg-items-center lg-wrap">
        <select aria-label="Filter by contribution status" className="lg-input lg-mb-0 lg-contributions-workspace__w160" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All statuses</option>{['outstanding', 'paid', 'waived'].map((s) => <option key={s} value={s}>{s}</option>)}</select>
      </div>
      {/* WHERE A LEVY COMES FROM.
          A s7.11 contribution is levied against a development application, on
          the consent, under a contributions plan — so it is raised in Building
          & Planning, on the application. That is right, and it was invisible:
          this register showed levies, offered Receipt and Waive, and gave no
          hint that the levying happens in another module. Somebody looking for
          "add" concluded the feature was half-built. */}
      <Lead>
        A contribution is levied <b>on a development application</b>, under a contributions plan, at the time of consent —
        so it is raised in <b>Building &amp; Planning</b> on the application itself, not typed in here. This register is
        the view across all of them: what has been levied, what has been received, and what is still owing. Receipt and
        waive are on the cog at the end of each row.
      </Lead>
      {confirm.node}
      {isCapped(count, rows.length) && (
        <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3 lg-fs-md lg-contributions-workspace__register-box">
          {/* All three ride on the count. These are restricted-fund figures that
              go into the annual statements, so they say they could not be read
              rather than disappearing or reading as nothing owing. */}
          <span>Levies raised: <b>{read ? read.total.toLocaleString('en-AU') : COUNT_UNREAD}</b></span>
          <span>Total levied: <b>{read ? fmtMoney(read.totalLevied) : COUNT_UNREAD}</b></span>
          <span>Still outstanding: <b>{read ? fmtMoney(read.totalOutstanding) : COUNT_UNREAD}</b></span>
        </div>
      )}
      <CappedRegisterNotice shown={rows.length} count={count} noun="levies"
        advice={<>{read ? 'The three figures above are for every levy matching the status above, so they are the right numbers for a plan’s statements even though the list is not complete. ' : 'Do not take a figure off this page into a plan’s statements until the totals above read. '}The status selector above fetches from the database and does narrow the whole register. To check one application, open it in <b>Building &amp; Planning</b>: its contributions are listed on the application itself, with no cap.</>} />
      {historyOf && <Modal title={`History of ${historyOf.levyNumber || 'the levy'}`} onClose={() => setHistoryOf(null)} wide><HistoryPanel kind="levy" id={historyOf.id} /></Modal>}
      <DataGrid gridId="contrib:register" columns={cols} rows={rows} error={err} actions={actions}
        empty="No contributions levied yet. They are raised on a development application in Building & Planning." />
    </div>
  );
}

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
export { Dashboard as ContributionsDashboard };
