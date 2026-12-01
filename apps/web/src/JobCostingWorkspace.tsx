import { JobFieldScreen, JobCostByPanel } from './JobField';
import { Drawer } from './Drawer';
import { useEffect, useId, useState } from 'react';
import { api, fetchLabourPlantCsv } from './api';
import { useDialog, useDialogForm, useConfirm, RequiredMark } from './Dialog';
import { MUT, fmtDate, fmtDateTime, fmtMoney, useFlash, StatusChip, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { Panel } from './RatesFunctions';
import { Explainer } from './ScreenTabs';
import { DataGrid, emptyState, type GridCol } from './DataGrid';
import { KpiTiles, DashCard } from './DashKit';
import { CappedRegisterNotice, countRead, countUnavailable, isCapped, COUNT_UNREAD, type CountState } from './CappedRegisterNotice';
import { DateInput } from './DateInput';
import './styles/screens/batch5.css';
import { WorksScheduling, MyJobs } from './WorksScheduling';
import { NatureStripHelp } from './CouncilForms';

/* =============================================================================
 * JOB COSTING — the staff screens.
 *
 * A job is the one cost object in this product that a works officer, a finance
 * officer and a state agency all read differently, and the tabs are ordered by
 * whose question is being answered: build the works programme, watch what it is
 * costing, recover what somebody else is paying for, claim what an agency owes.
 *
 * FOUR THINGS ARE DELIBERATE AND WORTH SAYING ONCE HERE.
 *
 * 1. THE ACTUAL IS THE GENERAL LEDGER, so every cost on these screens is a sum
 *    over `gl_entry.job_id` and reconciles to the financial statements by
 *    construction. There is nothing on this screen a council can get from here
 *    and not from its own trial balance, which is the point.
 *
 * 2. "NO BUDGET" IS NOT GREEN. A job nobody has budgeted has not been measured
 *    against anything, and painting it green would be the product asserting
 *    something nobody said. It is drawn grey and counted separately.
 *
 * 3. EVERY FIGURE ROLLS UP THE SUBTREE. A job's position includes its work
 *    orders and their activities, so the number on the parent is the number a
 *    manager is actually accountable for rather than whatever happened to be
 *    coded at the top level.
 *
 * 4. MONEY CLAIMED FROM SOMEBODY ELSE IS SHOWN BEFORE IT IS RAISED. The private
 *    works recovery and the agency claim both compute in full and write nothing
 *    until a person has looked at them, and both name what is stopping them
 *    instead of refusing at the press.
 * ===========================================================================*/

/* The field side of works, drawn under its own Field Work heading (25). */
export const FIELD_TAB_KEYS = ['myjobs', 'scheduling', 'field', 'recurring', 'naturestrip'];

export const JOB_TABS = [
  { key: 'dashboard', label: 'Dashboard' },
  { key: 'register', label: 'Jobs & Work Orders' },
  { key: 'positions', label: 'Budget Position' },
  { key: 'private', label: 'Private Works' },
  { key: 'schedules', label: 'Agency Schedules' },
  { key: 'claims', label: 'Agency Claims' },
  { key: 'catalogue', label: 'Codes & Job Types' },
  { key: 'cleanse', label: 'Archive & Cleanse' },
  { key: 'settings', label: 'Job Costing Settings' },
  { key: 'field', label: 'Field Records' },
  { key: 'costby', label: 'Cost by Request and Officer' },
  { key: 'labourplant', label: 'Labour and Plant Costs' },
  { key: 'recurring', label: 'Recurring Work' },
  { key: 'scheduling', label: 'Works Scheduling' },
  { key: 'myjobs', label: 'My Jobs' },
  { key: 'naturestrip', label: 'Nature Strip Help' },
  { key: 'codingrules', label: 'Coding Rules' },
];


const LEVELS: Array<[string, string]> = [['job', 'Job'], ['work_order', 'Work order'], ['activity', 'Activity']];
const STATUSES: Array<[string, string]> = [
  ['planning', 'Planning'], ['open', 'Open'], ['on_hold', 'On hold'], ['complete', 'Complete'], ['cancelled', 'Cancelled'],
];
const FLAGS: Record<string, { c: string; l: string }> = {
  green: { c: 'var(--lg-success)', l: 'Within budget' },
  amber: { c: 'var(--lg-warning)', l: 'Near budget' },
  red: { c: 'var(--lg-red-550)', l: 'Over budget' },
  none: { c: MUT, l: 'No budget' },
};
const CLAIM_STATE: Record<string, { c: string; l: string }> = {
  draft: { c: MUT, l: 'Draft' }, submitted: { c: 'var(--lg-info)', l: 'Submitted' }, cancelled: { c: 'var(--lg-red-550)', l: 'Cancelled' },
};
const SCHEDULE_STATE: Record<string, { c: string; l: string }> = {
  draft: { c: MUT, l: 'Draft' }, approved: { c: 'var(--lg-success)', l: 'Approved' }, closed: { c: 'var(--lg-info)', l: 'Closed' },
};
const RECOVERY_STATE: Record<string, { c: string; l: string }> = {
  draft: { c: MUT, l: 'Draft' }, invoiced: { c: 'var(--lg-success)', l: 'Invoiced' }, cancelled: { c: 'var(--lg-red-550)', l: 'Cancelled' },
};
const pct = (v: any) => (v == null ? '' : `${Number(v).toFixed(1)}%`);
function chip(map: Record<string, { c: string; l: string }>, v: string) {
  const s = map[v] || { c: MUT, l: String(v || '').replace(/_/g, ' ') };
  return <StatusChip label={s.l} color={s.c} />;
}

export function JobCostingWorkspace({ tab = 'dashboard', canEdit = true, canConfig = true, canSchedule = true, canClaim = true, onNavTab }:
{ tab?: string; canEdit?: boolean; canConfig?: boolean; canSchedule?: boolean; canClaim?: boolean; onNavTab?: (k: string) => void }) {
  const [t, setT] = useState(tab);
  useEffect(() => setT(tab), [tab]);
  const go = (k: string) => { setT(k); onNavTab?.(k); };
  const label = JOB_TABS.find((x) => x.key === t)?.label || 'Job Costing';
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader(FIELD_TAB_KEYS.includes(t) ? 'Field Work' : 'Job Costing', label)} />
      <div className="lg-p-5">
        {t === 'dashboard' && <Dashboard go={go} />}
        {t === 'register' && <Register canEdit={canEdit} canClaim={canClaim} />}
        {t === 'positions' && <Positions />}
        {t === 'private' && <PrivateWorks canClaim={canClaim} />}
        {t === 'schedules' && <Schedules canSchedule={canSchedule} />}
        {t === 'claims' && <Claims canClaim={canClaim} />}
        {t === 'catalogue' && <Catalogue canConfig={canConfig} />}
        {t === 'cleanse' && <Cleanse canEdit={canEdit} />}
        {t === 'settings' && <Settings canConfig={canConfig} />}
        {t === 'field' && <JobFieldScreen canEdit={canEdit} />}
        {t === 'costby' && <JobCostByPanel />}
        {t === 'labourplant' && <LabourPlant />}
        {t === 'recurring' && <RecurringWork canEdit={canEdit} />}
        {t === 'scheduling' && <WorksScheduling canEdit={canEdit} canConfig={canConfig} />}
        {t === 'myjobs' && <MyJobs />}
        {t === 'naturestrip' && <NatureStripHelp canEdit={canEdit} canConfig={canConfig} />}
        {t === 'codingrules' && <CodingRules canConfig={canConfig} />}
      </div>
    </div>
  );
}

/* ---- Dashboard ----------------------------------------------------------- */
function Dashboard({ go }: { go: (t: string) => void }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.jobDashboard().then((r) => { setD(r); setErr(null); }).catch((e: any) => { setD(null); setErr(e?.message || String(e)); }); }, []);
  return (
    <Panel title="Job Costing" blurb="The council's works programme: jobs, the work orders and activities under them, what each has been budgeted and what the general ledger says it has actually cost, the private works recovered from a customer and the work claimed from a state agency.">
      {err && <div className="lg-err" role="alert">The job costing summary could not be loaded, so no figures are shown. {err}</div>}
      {!d ? (err ? null : <div className="lg-empty">Loading…</div>) : (
        <div className="lg-flex lg-col lg-gap-4">
          {/* THE EXCEPTIONS FIRST, because a job over its budget is the one thing
              on this screen that somebody has to do something about today. */}
          {!!(d.exceptions || []).length && (
            <div className="lg-err lg-job-costing-workspace__dashboard-box" role="alert">
              <strong>{d.exceptions.length} job{d.exceptions.length === 1 ? ' is' : 's are'} at or over budget.</strong>{' '}
              Committed money counts: the figure is actual spend plus open purchase commitments, which is what is really gone.{' '}
              <button className="lg-btn--sm lg-ml-2" onClick={() => go('positions')}>Open the budget position</button>
            </div>
          )}
          <KpiTiles items={[
            { label: 'Jobs', value: d.jobs, context: `${d.workOrders} work order${d.workOrders === 1 ? '' : 's'}, ${d.activities} activit${d.activities === 1 ? 'y' : 'ies'}`, onClick: () => go('register') },
            { label: 'Open', value: d.open, context: `${d.archived} archived`, onClick: () => go('register') },
            { label: `Spent ${d.yearCode || 'this year'}`, value: fmtMoney(d.yearToDate), context: 'from the general ledger', onClick: () => go('positions'), drill: { measure: 'jobs.cost', params: { year: 'current' } } },
            { label: 'Committed and not yet spent', value: fmtMoney(d.committed), severity: Number(d.committed) > 0 ? 'info' : 'good', onClick: () => go('positions'), drill: { measure: 'jobs.committed' } },
            { label: 'At or over budget', value: (d.exceptions || []).length, severity: (d.exceptions || []).length > 0 ? 'crit' : 'good', onClick: () => go('positions') },
            { label: 'Private works jobs', value: d.privateWorks, context: `${(d.privateWorksOutstanding || []).length} with cost not recovered`, onClick: () => go('private') },
            { label: 'Approved agency schedules', value: d.schedules, context: `${d.draftClaims} draft claim${d.draftClaims === 1 ? '' : 's'}`, onClick: () => go('schedules') },
          ]} />
          <DashCard title="Jobs at or over budget" sub={`budget, spend and commitments for ${d.yearCode || 'the current year'}`}>
            <table className="lg-w-full lg-collapse">
              <thead><tr>
                <th className="lg-th--last">Job</th><th className="lg-th--last">Type</th>
                <th className="lg-text-right lg-th--last">Budget</th><th className="lg-text-right lg-th--last">Actual</th>
                <th className="lg-text-right lg-th--last">Committed</th><th className="lg-text-right lg-th--last">Used</th><th className="lg-th--last">Flag</th>
              </tr></thead>
              <tbody>
                {(d.exceptions || []).map((r: any) => (
                  <tr key={r.id}>
                    <td className="lg-job-costing-workspace__td">{r.jobNumber} {r.name}</td>
                    <td className="lg-job-costing-workspace__td">{r.typeName || <span className="lg-empty">no type</span>}</td>
                    <td className="lg-job-costing-workspace__td-r">{fmtMoney(r.budget)}</td><td className="lg-job-costing-workspace__td-r">{fmtMoney(r.actual)}</td>
                    <td className="lg-job-costing-workspace__td-r">{fmtMoney(r.committed)}</td><td className="lg-job-costing-workspace__td-r">{pct(r.percent)}</td>
                    <td className="lg-job-costing-workspace__td">{chip(FLAGS, r.flag)}</td>
                  </tr>
                ))}
                {!(d.exceptions || []).length && <tr><td colSpan={7} className="lg-empty">No job is near its budget. A job with no budget at all is not counted here, because it has not been measured against anything.</td></tr>}
              </tbody>
            </table>
          </DashCard>
          <DashCard title="Private works not yet recovered" sub="cost on the job against what has been invoiced">
            <table className="lg-w-full lg-collapse">
              <thead><tr><th className="lg-th--last">Job</th><th className="lg-text-right lg-th--last">Cost</th><th className="lg-text-right lg-th--last">Recovered</th><th className="lg-text-right lg-th--last">Outstanding</th></tr></thead>
              <tbody>
                {(d.privateWorksOutstanding || []).map((r: any) => (
                  <tr key={r.id}>
                    <td className="lg-job-costing-workspace__td">{r.jobNumber} {r.name}</td>
                    <td className="lg-job-costing-workspace__td-r">{fmtMoney(r.cost)}</td><td className="lg-job-costing-workspace__td-r">{fmtMoney(r.recovered)}</td>
                    <td className="lg-job-costing-workspace__td-r">{fmtMoney(Number(r.cost) - Number(r.recovered))}</td>
                  </tr>
                ))}
                {!(d.privateWorksOutstanding || []).length && <tr><td colSpan={4} className="lg-empty">Nothing outstanding. Every private works job has had its costs recovered, or has had none posted to it yet.</td></tr>}
              </tbody>
            </table>
          </DashCard>
        </div>
      )}
    </Panel>
  );
}

/* ---- The register -------------------------------------------------------- */
function Register({ canEdit, canClaim }: { canEdit: boolean; canClaim: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [types, setTypes] = useState<any[]>([]);
  const [q, setQ] = useState('');
  const [level, setLevel] = useState('');
  const [status, setStatus] = useState('');
  const [typeId, setTypeId] = useState('');
  const [includeArchived, setIncludeArchived] = useState(false);
  const [open, setOpen] = useState<any | null>(null);
  const [edit, setEdit] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [count, setCount] = useState<CountState<{ jobs: number; workOrders: number; activities: number }>>(null);
  const load = () => {
    api.jobList({ q, level, status, typeId, includeArchived })
      .then((r) => { setRows(r); setError(null); }).catch((e: any) => { setRows([]); setError(e.message); });
    /* Counted over the WHOLE register. The list is capped and ordered by job
       number, so "how many jobs are open" taken from it is a count of whichever
       jobs sort first, which is not a figure about anything. */
    api.jobCount({ level, status, typeId, includeArchived }).then(setCount).catch(() => setCount(countUnavailable()));
  };
  useEffect(() => { load(); }, [q, level, status, typeId, includeArchived]);
  useEffect(() => { api.jobTypes().then(setTypes).catch(() => setTypes([])); }, []);
  const read = countRead(count);
  const cols: GridCol[] = [
    { key: 'jobNumber', label: 'Reference' },
    { key: 'name', label: 'Name' },
    { key: 'level', label: 'Level', render: (r) => (LEVELS.find(([k]) => k === r.level)?.[1] || r.level) },
    { key: 'parentNumber', label: 'Under', render: (r) => (r.parentNumber ? `${r.parentNumber} ${r.parentName}` : <span className="lg-empty">top level</span>) },
    { key: 'typeName', label: 'Type' },
    { key: 'activityCode', label: 'Activity' },
    { key: 'accountCode', label: 'Account' },
    { key: 'customerName', label: 'Customer', defaultHidden: true },
    { key: 'startDate', label: 'Started', render: (r) => (r.startDate ? fmtDate(r.startDate) : '') },
    { key: 'targetDate', label: 'Target', render: (r) => (r.targetDate ? fmtDate(r.targetDate) : '') },
    { key: 'status', label: 'Status', render: (r) => (r.archivedAt ? <StatusChip label="Archived" color={MUT} /> : <span className="lg-capitalize">{String(r.status).replace('_', ' ')}</span>) },
  ];
  return (
    <Panel title="Jobs, work orders and activities" blurb="Three levels, and every cost rolls up through them: a job is a piece of the works programme, a work order is a crew's piece of that job, and an activity is what was done. A cost coded to any of them is a line in the general ledger with the job on it, which is why a job's actual cost reconciles to the financial statements.">
      {error && <div className="lg-err" role="alert">{error}</div>}
      <div className="lg-flex lg-gap-3 lg-mb-3 lg-items-end lg-wrap">
        <div className="lg-flex-1 lg-job-costing-workspace__div-i1"><label className="lg-label">Search</label><input className="lg-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Job number, name, code or description" /></div>
        <div><label className="lg-label">Level</label><select className="lg-input" value={level} onChange={(e) => setLevel(e.target.value)}><option value="">Every level</option>{LEVELS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
        <div><label className="lg-label">Status</label><select className="lg-input" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Any status</option>{STATUSES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
        <div><label className="lg-label">Type</label><select className="lg-input" value={typeId} onChange={(e) => setTypeId(e.target.value)}><option value="">Every type</option>{types.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
        <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-pb-2">
          <input type="checkbox" checked={includeArchived} onChange={(e) => setIncludeArchived(e.target.checked)} />
          Include archived
        </label>
      </div>
      {isCapped(count, rows.length) && (
        <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3 lg-fs-md lg-job-costing-workspace__register-box">
          <span>Matching: <b>{read ? read.total.toLocaleString('en-AU') : COUNT_UNREAD}</b></span>
          <span>Jobs: <b>{read ? read.jobs : COUNT_UNREAD}</b></span>
          <span>Work orders: <b>{read ? read.workOrders : COUNT_UNREAD}</b></span>
          <span>Activities: <b>{read ? read.activities : COUNT_UNREAD}</b></span>
        </div>
      )}
      <CappedRegisterNotice shown={rows.length} count={count} noun="jobs"
        advice={<>To find one job, search by its number, its name or its own code — the search runs over the whole register rather than over the rows below.</>} />
      <DataGrid gridId="jobs-register" rows={rows} error={error} columns={cols}
        onRowClick={(r) => api.jobGet(r.id).then(setOpen).catch((e: any) => setError(e.message))}
        onCreate={canEdit ? () => setEdit({ level: 'job', status: 'open' }) : undefined}
        createLabel="New job"
        actions={[{ label: 'Open', onClick: (r) => api.jobGet(r.id).then(setOpen).catch((e: any) => setError(e.message)) }]}
        empty={emptyState('No jobs yet.', 'A job is the thing costs are coded to, so nothing can be costed until there is one. Set the job types up first under Codes & Job Types: a type carries the default coding and decides which activity codes a job may use.')} />
      {open && <JobDrawer job={open} canEdit={canEdit} canClaim={canClaim}
        onClose={() => setOpen(null)}
        onChanged={() => { api.jobGet(open.id).then(setOpen).catch(() => setOpen(null)); load(); }}
        onEdit={() => { setEdit(open); setOpen(null); }}
        onOpenJob={(id) => api.jobGet(id).then(setOpen).catch((e: any) => setError(e.message))} />}
      {edit && <JobEditor job={edit} types={types} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </Panel>
  );
}

function JobDrawer({ job, canEdit, canClaim, onClose, onChanged, onEdit, onOpenJob }:
{ job: any; canEdit: boolean; canClaim: boolean; onClose: () => void; onChanged: () => void; onEdit: () => void; onOpenJob: (id: string) => void }) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const { setFlash, flashRegion } = useFlash();
  const confirm = useConfirm();
  const [err, setErr] = useState<string | null>(null);
  const [budget, setBudget] = useState<any | null>(null);
  const [recovery, setRecovery] = useState(false);
  const [txns, setTxns] = useState<any[] | null>(null);
  const [copy, setCopy] = useState(false);
  const [move, setMove] = useState(false);
  const p = job.position || {};
  const c = job.costs || {};
  const archive = async () => {
    const r = await confirm.ask({
      title: job.archivedAt ? `Bring ${job.jobNumber} back out of the archive?` : `Archive ${job.jobNumber}?`,
      consequence: job.archivedAt
        ? 'The job returns to the register and can be coded to again. Nothing about its costs changes: they were never removed.'
        : 'Nothing is deleted. The job leaves the register, stops being offered when a cost is coded, and stays searchable under "Include archived". Every cost already posted to it stays in the general ledger, where it was always the same expense.',
      confirmLabel: job.archivedAt ? 'Restore' : 'Archive',
    });
    if (r === null) return;
    try { await api.jobArchive(job.id, { restore: !!job.archivedAt }); setFlash(job.archivedAt ? 'Restored.' : 'Archived.'); onChanged(); }
    catch (e: any) { setErr(e.message); }
  };
  return (
    <div className="lg-overlay" onClick={onClose}>
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="lg-drawer lg-job-costing-workspace__job-drawer-box" onClick={(e) => e.stopPropagation()}>
        <div className="lg-drawer-head">
          <div>
            <div id={titleId}>{job.jobNumber} {job.name}</div>
            <div className="lg-fs-sm lg-fw-400 lg-job-costing-workspace__job-drawer-box-2">
              {LEVELS.find(([k]) => k === job.level)?.[1]}
              {job.parentNumber ? ` under ${job.parentNumber} ${job.parentName}` : ''}
              {job.typeName ? ` · ${job.typeName}` : ''}
              {job.archivedAt ? ' · archived' : ''}
            </div>
          </div>
          <button className="lg-close-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="lg-drawer-body">
          {flashRegion}
          {err && <div className="lg-err" role="alert">{err}</div>}
          {job.description && <div className="lg-mb-4">{job.description}</div>}

          <Section title={`Position, ${p.yearCode || 'current year'}`}>
            <div className="lg-flex lg-gap-5 lg-wrap lg-items-baseline">
              <div><div className="lg-hint">Budget</div><div className="lg-fs-xl lg-fw-700">{fmtMoney(p.budget)}</div></div>
              <div><div className="lg-hint">Actual</div><div className="lg-fs-xl lg-fw-700">{fmtMoney(p.actual)}</div></div>
              <div><div className="lg-hint">Committed</div><div className="lg-fs-xl lg-fw-700">{fmtMoney(p.committed)}</div></div>
              <div><div className="lg-hint">Remaining</div><div className={`lg-fs-xl lg-fw-700 ${(Number(p.remaining) < 0) ? 'lg-job-costing-workspace__div-i2--v1a' : 'lg-job-costing-workspace__div-i2--v1b'}`}>{fmtMoney(p.remaining)}</div></div>
              <div><div className="lg-hint">Used</div><div className="lg-fs-xl lg-fw-700">{p.percent == null ? '' : pct(p.percent)}</div></div>
              <div className="lg-pb-1">{chip(FLAGS, p.flag || 'none')}</div>
            </div>
            <div className="lg-hint lg-mt-2">
              Over this job and the {Math.max(0, Number(p.jobsInTree || 1) - 1)} record{Number(p.jobsInTree || 1) === 2 ? '' : 's'} under it.
              {p.flag === 'none' ? ' There is no budget for this year, so nothing is being measured against anything: the flag is grey rather than green on purpose.' : ''}
              {p.flag !== 'none' ? ` Amber at ${p.amberAtPercent}%, red at ${p.redAtPercent}%, set in Job Costing Settings.` : ''}
            </div>
          </Section>

          <Section title="What it has cost, by element">
            <table className="lg-w-full lg-collapse">
              <thead><tr><th className="lg-th--last">Element</th><th className="lg-text-right lg-th--last">Amount</th><th className="lg-th--last">Where it comes from</th></tr></thead>
              <tbody>
                <tr><td className="lg-job-costing-workspace__td">Labour</td><td className="lg-job-costing-workspace__td-r">{fmtMoney(c.labour)}</td><td className="lg-hint lg-job-costing-workspace__job-drawer-cell">Payroll and timesheet recoveries</td></tr>
                <tr><td className="lg-job-costing-workspace__td">Plant</td><td className="lg-job-costing-workspace__td-r">{fmtMoney(c.plant)}</td><td className="lg-hint lg-job-costing-workspace__job-drawer-cell">Plant charge-outs</td></tr>
                <tr><td className="lg-job-costing-workspace__td">Materials and contractors</td><td className="lg-job-costing-workspace__td-r">{fmtMoney(c.material)}</td><td className="lg-hint lg-job-costing-workspace__job-drawer-cell">Supplier bills, purchase orders, stores issues</td></tr>
                <tr><td className="lg-job-costing-workspace__td">Other</td><td className="lg-job-costing-workspace__td-r">{fmtMoney(c.other)}</td><td className="lg-hint lg-job-costing-workspace__job-drawer-cell">Journals from anywhere else</td></tr>
                <tr><td className="lg-fw-700 lg-job-costing-workspace__td">Total</td><td className="lg-fw-700 lg-job-costing-workspace__td-r">{fmtMoney(c.total)}</td><td className="lg-hint lg-job-costing-workspace__job-drawer-cell">{c.lines || 0} ledger line{c.lines === 1 ? '' : 's'}</td></tr>
              </tbody>
            </table>
            <div className="lg-mt-2">
              <button className="lg-btn--sm" onClick={() => api.jobTransactions(job.id).then(setTxns).catch((e: any) => setErr(e.message))}>
                Show every ledger line
              </button>
            </div>
            {txns && (
              <table className="lg-w-full lg-collapse lg-mt-3">
                <thead><tr><th className="lg-th--last">Date</th><th className="lg-th--last">Journal</th><th className="lg-th--last">Element</th><th className="lg-th--last">Account</th><th className="lg-th--last">On</th><th className="lg-th--last">Supplier</th><th className="lg-th--last">Narration</th><th className="lg-text-right lg-th--last">Amount</th></tr></thead>
                <tbody>
                  {txns.map((x) => (
                    <tr key={x.id}>
                      <td className="lg-job-costing-workspace__td">{fmtDate(x.date)}</td><td className="lg-job-costing-workspace__td">{x.journalNumber}</td>
                      <td className="lg-capitalize lg-job-costing-workspace__td">{x.costType}</td>
                      <td className="lg-job-costing-workspace__td">{x.accountCode}</td>
                      <td className="lg-job-costing-workspace__td">{x.jobNumber}</td>
                      <td className="lg-job-costing-workspace__td">{x.supplier || ''}</td>
                      <td className="lg-job-costing-workspace__td">{x.narration || ''}</td>
                      <td className="lg-job-costing-workspace__td-r">{fmtMoney(x.amount)}</td>
                    </tr>
                  ))}
                  {!txns.length && <tr><td colSpan={8} className="lg-empty">Nothing has been posted to this job or anything under it.</td></tr>}
                </tbody>
              </table>
            )}
          </Section>

          <Section title="Budgets">
            <table className="lg-w-full lg-collapse">
              <thead><tr><th className="lg-th--last">Year</th><th className="lg-text-right lg-th--last">Budget</th><th className="lg-text-right lg-th--last">Original</th><th className="lg-th--last">Note</th></tr></thead>
              <tbody>
                {(job.budgets || []).map((b: any) => (
                  <tr key={b.id}>
                    <td className="lg-job-costing-workspace__td">{b.yearCode}{b.isCurrent ? ' (current)' : ''}</td>
                    <td className="lg-job-costing-workspace__td-r">{fmtMoney(b.amount)}</td><td className="lg-job-costing-workspace__td-r">{fmtMoney(b.originalAmount)}</td>
                    <td className="lg-job-costing-workspace__td">{b.notes || ''}</td>
                  </tr>
                ))}
                {!(job.budgets || []).length && <tr><td colSpan={4} className="lg-empty">No budget on this job. It will show as "no budget" rather than as within budget, because nothing has been measured against anything.</td></tr>}
              </tbody>
            </table>
            {canEdit && <div className="lg-mt-2"><button className="lg-btn--sm" onClick={() => setBudget({ jobId: job.id })}>Set a budget</button></div>}
          </Section>

          {!!(job.children || []).length && (
            <Section title="What is under it">
              <table className="lg-w-full lg-collapse">
                <thead><tr><th className="lg-th--last">Reference</th><th className="lg-th--last">Name</th><th className="lg-th--last">Level</th><th className="lg-th--last">Status</th><th className="lg-text-right lg-th--last">Under it</th><th className="lg-th--last"/></tr></thead>
                <tbody>
                  {job.children.map((k: any) => (
                    <tr key={k.id}>
                      <td className="lg-job-costing-workspace__td">{k.jobNumber}</td><td className="lg-job-costing-workspace__td">{k.name}</td>
                      <td className="lg-job-costing-workspace__td">{LEVELS.find(([x]) => x === k.level)?.[1]}</td>
                      <td className="lg-capitalize lg-job-costing-workspace__td">{String(k.status).replace('_', ' ')}</td>
                      <td className="lg-job-costing-workspace__td-r">{k.children}</td>
                      <td className="lg-text-right lg-job-costing-workspace__td"><button className="lg-btn--sm" onClick={() => onOpenJob(k.id)}>Open</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Section>
          )}

          {job.isPrivateWorks && (
            <Section title="Private works recovery">
              <div className="lg-hint lg-mb-2">
                {job.customerName ? `Recovered from ${job.customerName}` : 'No customer on the job, so there is nobody to invoice.'}
                {` · margin ${job.marginPercent}%`}
                {job.recoveryAccountCode ? ` · credited to ${job.recoveryAccountCode}` : ' · no income account set'}
              </div>
              <table className="lg-w-full lg-collapse">
                <thead><tr><th className="lg-th--last">Raised</th><th className="lg-th--last">State</th><th className="lg-text-right lg-th--last">Cost</th><th className="lg-text-right lg-th--last">Margin</th><th className="lg-text-right lg-th--last">Recovered</th><th className="lg-th--last">Invoice</th></tr></thead>
                <tbody>
                  {(job.recoveries || []).map((r: any) => (
                    <tr key={r.id}>
                      <td className="lg-job-costing-workspace__td">{fmtDateTime(r.createdAt)}</td>
                      <td className="lg-job-costing-workspace__td">{chip(RECOVERY_STATE, r.state)}</td>
                      <td className="lg-job-costing-workspace__td-r">{fmtMoney(r.costTotal)}</td>
                      <td className="lg-job-costing-workspace__td-r">{fmtMoney(r.markupAmount)}</td>
                      <td className="lg-job-costing-workspace__td-r">{fmtMoney(r.recoveryTotal)}</td>
                      <td className="lg-job-costing-workspace__td">{r.invoiceNumber || <span className="lg-empty">not invoiced</span>}</td>
                    </tr>
                  ))}
                  {!(job.recoveries || []).length && <tr><td colSpan={6} className="lg-empty">Nothing recovered yet.</td></tr>}
                </tbody>
              </table>
              {canClaim && <div className="lg-mt-2"><button className="lg-btn--sm" onClick={() => setRecovery(true)}>Work out a recovery</button></div>}
            </Section>
          )}

          <Section title="Coding and links">
            <div className="lg-grid lg-gap-3 lg-job-costing-workspace__div-i3">
              <div><div className="lg-hint">Expense account</div><div>{job.accountCode ? `${job.accountCode} ${job.accountName}` : <span className="lg-empty">none, so a plant or labour recovery to this job will be refused</span>}</div></div>
              <div><div className="lg-hint">Cost centre</div><div>{job.costCentreCode || <span className="lg-empty">none</span>}</div></div>
              <div><div className="lg-hint">Activity</div><div>{job.activityCode ? `${job.activityCode} ${job.activityName}` : <span className="lg-empty">none</span>}</div></div>
              <div><div className="lg-hint">Element</div><div>{job.elementCode ? `${job.elementCode} ${job.elementName}` : <span className="lg-empty">none</span>}</div></div>
              <div><div className="lg-hint">Asset</div><div>{job.assetNumber ? `${job.assetNumber} ${job.assetName}` : <span className="lg-empty">none</span>}</div></div>
              <div><div className="lg-hint">Grant</div><div>{job.grantReference ? `${job.grantReference} ${job.grantTitle}` : <span className="lg-empty">none</span>}</div></div>
              <div><div className="lg-hint">Property</div><div>{job.propertyAddress || <span className="lg-empty">none</span>}</div></div>
              <div><div className="lg-hint">Dates</div><div>{job.startDate ? fmtDate(job.startDate) : 'not started'}{job.targetDate ? ` to ${fmtDate(job.targetDate)}` : ''}{job.completedDate ? ` · completed ${fmtDate(job.completedDate)}` : ''}</div></div>
            </div>
            {job.notes && <div className="lg-mt-3"><div className="lg-hint">Notes</div><div>{job.notes}</div></div>}
          </Section>

          {canEdit && (
            <div className="lg-flex lg-gap-2 lg-wrap">
              <button className="lg-btn" onClick={onEdit}>Edit</button>
              <button className="lg-btn--ghost" onClick={() => setCopy(true)}>Copy</button>
              {job.level !== 'job' && <button className="lg-btn--ghost" onClick={() => setMove(true)}>Move</button>}
              <button className="lg-btn--ghost" onClick={archive}>{job.archivedAt ? 'Restore from the archive' : 'Archive'}</button>
            </div>
          )}
        </div>
      </div>
      {budget && <BudgetEditor budget={budget} onClose={() => setBudget(null)} onSaved={() => { setBudget(null); onChanged(); }} />}
      {recovery && <RecoveryDialog job={job} onClose={() => setRecovery(false)} onRaised={() => { setRecovery(false); onChanged(); }} />}
      {copy && <CopyDialog job={job} onClose={() => setCopy(false)} onCopied={() => { setCopy(false); onChanged(); }} />}
      {move && <MoveDialog job={job} onClose={() => setMove(false)} onMoved={() => { setMove(false); onChanged(); }} />}
      {confirm.node}
    </div>
  );
}

function Section({ title, children }: { title: string; children: any }) {
  return (
    <div className="lg-mb-5">
      <div className="lg-fw-700 lg-text-brand lg-fs-md lg-job-costing-workspace__section-box">{title}</div>
      {children}
    </div>
  );
}

/* Build 38 (Changes for Claude version 8): one form position across the product. This module's
   forms opened as a centred box; they now open as every other form does, through the shared
   Drawer: a new record as a page where Create Customer opens, an existing one beside the screen. */
function Modal({ title, width = 560, onClose, children, foot, guided }: { title: string; width?: number; onClose: () => void; children: any; foot: any; guided?: boolean }) {
  return <Drawer title={title} width={Math.max(width, 560)} onClose={onClose} footer={foot} guided={guided}>{children}</Drawer>;
}

function JobEditor({ job, types, onClose, onSaved }: { job: any; types: any[]; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...job });
  const [codes, setCodes] = useState<any[]>([]);
  const [accounts, setAccounts] = useState<any[]>([]);
  const [centres, setCentres] = useState<any[]>([]);
  const [parents, setParents] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.jobAccounts().then(setAccounts).catch(() => setAccounts([]));
    api.jobCostCentres().then(setCentres).catch(() => setCentres([]));
  }, []);
  /* The codes offered are the ones this TYPE allows (F200). The service refuses
     a code outside the list on save as well, because an officer with an old tab
     is exactly the person who files a cost against the wrong activity. */
  useEffect(() => {
    if (f.jobTypeId) api.jobTypeCodes(f.jobTypeId).then(setCodes).catch(() => setCodes([]));
    else api.jobCodes().then(setCodes).catch(() => setCodes([]));
  }, [f.jobTypeId]);
  /* The parent has to be one level up, which is what the picker offers rather
     than leaving an officer to find out on save. */
  useEffect(() => {
    if (job.id || f.level === 'job') { setParents([]); return; }
    api.jobList({ level: f.level === 'work_order' ? 'job' : 'work_order' }).then(setParents).catch(() => setParents([]));
  }, [f.level, job.id]);
  const type = types.find((t) => t.id === f.jobTypeId);
  const isPrivate = f.isPrivateWorks != null ? f.isPrivateWorks === true : type?.isPrivateWorks === true;
  async function save() {
    try { await api.jobSave({ ...f, isPrivateWorks: isPrivate }); onSaved(); } catch (e: any) { setErr(e.message); }
  }
  return (
    <Modal title={job.id ? `${job.jobNumber} ${job.name}` : 'New job'} width={680} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      {!job.id && (
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1">
            <label className="lg-label">Level</label>
            <select className="lg-input" value={f.level || 'job'} onChange={(e) => setF({ ...f, level: e.target.value, parentId: '' })}>
              {LEVELS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </div>
          {f.level !== 'job' && (
            <div className="lg-flex-2">
              <label className="lg-label" htmlFor={form.id('parentId')}>{f.level === 'work_order' ? 'Part of which job' : 'Part of which work order'}<RequiredMark /></label>
              <select {...form.require('parentId', f.level === 'work_order' ? 'Part of which job' : 'Part of which work order', f.parentId)}
                className="lg-input" value={f.parentId || ''} onChange={(e) => setF({ ...f, parentId: e.target.value })}>
                <option value="">Choose one</option>
                {parents.map((x) => <option key={x.id} value={x.id}>{x.jobNumber} {x.name}</option>)}
              </select>
            </div>
          )}
        </div>
      )}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-2">
          <label className="lg-label" htmlFor={form.id('name')}>Name<RequiredMark /></label>
          <input {...form.require('name', 'Name', f.name)} className="lg-input" value={f.name || ''} onChange={(e) => setF({ ...f, name: e.target.value })}
            placeholder="What the work is, in the words a works officer would look for" />
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">The council's own code</label>
          <input className="lg-input" value={f.code || ''} onChange={(e) => setF({ ...f, code: e.target.value })} placeholder="MR7601" />
        </div>
      </div>
      <label className="lg-label">Description</label>
      <textarea className="lg-input lg-job-costing-workspace__job-editor-textarea" value={f.description || ''} onChange={(e) => setF({ ...f, description: e.target.value })} />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Job type</label>
          <select className="lg-input" value={f.jobTypeId || ''} onChange={(e) => setF({ ...f, jobTypeId: e.target.value, activityCodeId: '', elementCodeId: '' })}>
            <option value="">No type</option>
            {types.filter((t) => t.isActive !== false).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          <div className="lg-hint">A new job takes its coding and its margin from the type. Changing the type later does not re-apply them, so an officer's own change is not undone.</div>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Status</label>
          <select className="lg-input" value={f.status || 'open'} onChange={(e) => setF({ ...f, status: e.target.value })}>
            {STATUSES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Expense account</label>
          <select className="lg-input" value={f.accountId || ''} onChange={(e) => setF({ ...f, accountId: e.target.value })}>
            <option value="">None</option>
            {accounts.filter((a) => a.accountType === 'expense').map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
          </select>
          <div className="lg-hint">Where a plant or labour recovery to this job debits. Without one, the recovery names this job and leaves the line unposted.</div>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Cost centre</label>
          <select className="lg-input" value={f.costCentreId || ''} onChange={(e) => setF({ ...f, costCentreId: e.target.value })}>
            <option value="">None</option>
            {centres.map((x) => <option key={x.id} value={x.id}>{x.code} {x.name}</option>)}
          </select>
        </div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Activity code</label>
          <select className="lg-input" value={f.activityCodeId || ''} onChange={(e) => setF({ ...f, activityCodeId: e.target.value })}>
            <option value="">None</option>
            {codes.filter((x) => x.kind === 'activity').map((x) => <option key={x.id} value={x.id}>{x.code} {x.name}{x.unit ? ` (${x.unit})` : ''}</option>)}
          </select>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Element code</label>
          <select className="lg-input" value={f.elementCodeId || ''} onChange={(e) => setF({ ...f, elementCodeId: e.target.value })}>
            <option value="">None</option>
            {codes.filter((x) => x.kind === 'element').map((x) => <option key={x.id} value={x.id}>{x.code} {x.name}</option>)}
          </select>
        </div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Started</label><DateInput type="date" className="lg-input" value={(f.startDate || '').slice(0, 10)} onChange={(e) => setF({ ...f, startDate: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Target</label><DateInput type="date" className="lg-input" value={(f.targetDate || '').slice(0, 10)} onChange={(e) => setF({ ...f, targetDate: e.target.value })} /></div>
      </div>
      <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-job-costing-workspace__job-editor-label">
        <input type="checkbox" checked={isPrivate} onChange={(e) => setF({ ...f, isPrivateWorks: e.target.checked })} />
        This is private works, recovered from a customer with a margin on the cost
      </label>
      {isPrivate && (
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1">
            <label className="lg-label">Margin</label>
            <input type="number" step="0.01" className="lg-input" value={f.marginPercent ?? ''} onChange={(e) => setF({ ...f, marginPercent: e.target.value })} />
            <div className="lg-hint">Per cent on the cost.</div>
          </div>
          <div className="lg-flex-2">
            <label className="lg-label" htmlFor={form.id('recoveryAccountId')}>Income account the recovery credits<RequiredMark /></label>
            <select {...form.require('recoveryAccountId', 'Income account the recovery credits', f.recoveryAccountId)}
              className="lg-input" value={f.recoveryAccountId || ''} onChange={(e) => setF({ ...f, recoveryAccountId: e.target.value })}>
              <option value="">Choose one</option>
              {accounts.filter((a) => a.accountType === 'income').map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
            </select>
          </div>
        </div>
      )}
      <label className="lg-label">Notes</label>
      <textarea className="lg-input lg-job-costing-workspace__job-editor-textarea-2" value={f.notes || ''} onChange={(e) => setF({ ...f, notes: e.target.value })} />
    </Modal>
  );
}

function BudgetEditor({ budget, onClose, onSaved }: { budget: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...budget });
  const [years, setYears] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.jobYears().then((r) => { setYears(r); if (!f.financialYearId) setF((x: any) => ({ ...x, financialYearId: (r.find((y: any) => y.isCurrent) || r[0])?.id })); })
      .catch(() => setYears([]));
  }, []);
  async function save() { try { await api.jobSaveBudget(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title="Budget for this job" onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <label className="lg-label" htmlFor={form.id('financialYearId')}>Financial year<RequiredMark /></label>
      <select {...form.require('financialYearId', 'Financial year', f.financialYearId)} className="lg-input"
        value={f.financialYearId || ''} onChange={(e) => setF({ ...f, financialYearId: e.target.value })}>
        <option value="">Choose one</option>
        {years.map((y) => <option key={y.id} value={y.id}>{y.code}{y.isCurrent ? ' (current)' : ''}</option>)}
      </select>
      <label className="lg-label" htmlFor={form.id('amount')}>Budget<RequiredMark /></label>
      <input {...form.require('amount', 'Budget', f.amount)} type="number" step="0.01" className="lg-input"
        value={f.amount ?? ''} onChange={(e) => setF({ ...f, amount: e.target.value })} />
      <div className="lg-hint">The first budget saved for a year is kept as the ORIGINAL as well, so a revision can always be compared with what was first adopted.</div>
      <label className="lg-label">Note</label>
      <input className="lg-input" value={f.notes || ''} onChange={(e) => setF({ ...f, notes: e.target.value })} />
    </Modal>
  );
}

function CopyDialog({ job, onClose, onCopied }: { job: any; onClose: () => void; onCopied: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ name: `${job.name} (copy)`, withChildren: true, withBudget: false });
  const [years, setYears] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.jobYears().then(setYears).catch(() => setYears([])); }, []);
  async function save() { try { await api.jobCopy(job.id, f); onCopied(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title={`Copy ${job.jobNumber}`} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Copy</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-hint lg-mb-3">
        The copy takes the coding and the structure and takes NO costs, no recoveries and no completion date, and it arrives
        in planning rather than open. The council's own code is not copied either, because it is unique to the job that has it.
      </div>
      <label className="lg-label" htmlFor={form.id('name')}>Name for the copy<RequiredMark /></label>
      <input {...form.require('name', 'Name for the copy', f.name)} className="lg-input" value={f.name || ''} onChange={(e) => setF({ ...f, name: e.target.value })} />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Start</label><DateInput type="date" className="lg-input" value={f.startDate || ''} onChange={(e) => setF({ ...f, startDate: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Target</label><DateInput type="date" className="lg-input" value={f.targetDate || ''} onChange={(e) => setF({ ...f, targetDate: e.target.value })} /></div>
      </div>
      <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-mt-3">
        <input type="checkbox" checked={f.withChildren !== false} onChange={(e) => setF({ ...f, withChildren: e.target.checked })} />
        Copy everything under it as well
      </label>
      <label className="lg-hint lg-flex lg-items-center lg-gap-2">
        <input type="checkbox" checked={f.withBudget === true} onChange={(e) => setF({ ...f, withBudget: e.target.checked })} />
        Copy the budget too, into the year chosen below
      </label>
      {f.withBudget && (
        <>
          <label className="lg-label">Which year's budget</label>
          <select className="lg-input" value={f.financialYearId || ''} onChange={(e) => setF({ ...f, financialYearId: e.target.value })}>
            <option value="">Choose one</option>
            {years.map((y) => <option key={y.id} value={y.id}>{y.code}{y.isCurrent ? ' (current)' : ''}</option>)}
          </select>
        </>
      )}
    </Modal>
  );
}

function MoveDialog({ job, onClose, onMoved }: { job: any; onClose: () => void; onMoved: () => void }) {
  const form = useDialogForm();
  const [parentId, setParentId] = useState('');
  const [parents, setParents] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const want = job.level === 'work_order' ? 'job' : 'work_order';
  useEffect(() => { api.jobList({ level: want }).then(setParents).catch(() => setParents([])); }, [want]);
  async function save() { try { await api.jobReparent(job.id, { parentId }); onMoved(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title={`Move ${job.jobNumber}`} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Move</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      <div className="lg-hint lg-mb-3">
        Moving this {String(job.level).replace('_', ' ')} moves every cost already posted under it to a different place in the
        council's reports, which is why it is its own act rather than a field on the form. The costs themselves do not change.
      </div>
      <label className="lg-label" htmlFor={form.id('parentId')}>Move it under<RequiredMark /></label>
      <select {...form.require('parentId', 'Move it under', parentId)} className="lg-input" value={parentId} onChange={(e) => setParentId(e.target.value)}>
        <option value="">Choose one</option>
        {parents.filter((p) => p.id !== job.id).map((p) => <option key={p.id} value={p.id}>{p.jobNumber} {p.name}</option>)}
      </select>
    </Modal>
  );
}

/* ---- The budget position ------------------------------------------------- */
function Positions() {
  const [d, setD] = useState<any>(null);
  const [years, setYears] = useState<any[]>([]);
  const [yearId, setYearId] = useState('');
  const [level, setLevel] = useState('job');
  const [flag, setFlag] = useState('');
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.jobYears().then(setYears).catch(() => setYears([])); }, []);
  useEffect(() => {
    api.jobPositions({ level, financialYearId: yearId, flag })
      .then((r) => { setD(r); setErr(null); }).catch((e: any) => { setD(null); setErr(e.message); });
  }, [level, yearId, flag]);
  const rows = (d?.rows || []) as any[];
  const tot = rows.reduce((t, r) => ({
    budget: t.budget + Number(r.budget || 0), actual: t.actual + Number(r.actual || 0), committed: t.committed + Number(r.committed || 0),
  }), { budget: 0, actual: 0, committed: 0 });
  return (
    <Panel title="Budget position" blurb="Budget against actual against committed, for every job, rolled up over everything under it. The available figure is budget less actual less open purchase commitments, which is the same arithmetic the purchase order warning uses: a works manager's screen and the approver's warning cannot disagree about whether there is money left.">
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-3 lg-mb-3 lg-items-end lg-wrap">
        <div><label className="lg-label">Year</label><select className="lg-input" value={yearId} onChange={(e) => setYearId(e.target.value)}><option value="">Current year</option>{years.map((y) => <option key={y.id} value={y.id}>{y.code}</option>)}</select></div>
        <div><label className="lg-label">Level</label><select className="lg-input" value={level} onChange={(e) => setLevel(e.target.value)}><option value="">Every level</option>{LEVELS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
        <div><label className="lg-label">Flag</label><select className="lg-input" value={flag} onChange={(e) => setFlag(e.target.value)}><option value="">Every job</option><option value="red">Over budget</option><option value="amber">Near budget</option><option value="green">Within budget</option><option value="none">No budget</option></select></div>
      </div>
      <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3 lg-fs-md lg-job-costing-workspace__register-box">
        <span>Rows: <b>{rows.length}</b></span>
        <span>Budget: <b>{fmtMoney(tot.budget)}</b></span>
        <span>Actual: <b>{fmtMoney(tot.actual)}</b></span>
        <span>Committed: <b>{fmtMoney(tot.committed)}</b></span>
        <span>Available: <b>{fmtMoney(tot.budget - tot.actual - tot.committed)}</b></span>
      </div>
      <table className="lg-w-full lg-collapse">
        <thead><tr>
          <th className="lg-th--last">Job</th><th className="lg-th--last">Type</th><th className="lg-th--last">Account</th>
          <th className="lg-text-right lg-th--last">Budget</th><th className="lg-text-right lg-th--last">Actual</th>
          <th className="lg-text-right lg-th--last">Committed</th><th className="lg-text-right lg-th--last">Remaining</th>
          <th className="lg-text-right lg-th--last">Used</th><th className="lg-th--last">Flag</th>
        </tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td className="lg-job-costing-workspace__td">{r.jobNumber} {r.name}</td>
              <td className="lg-job-costing-workspace__td">{r.typeName || ''}</td>
              <td className="lg-job-costing-workspace__td">{r.accountCode || ''}</td>
              <td className="lg-job-costing-workspace__td-r">{fmtMoney(r.budget)}</td>
              <td className="lg-job-costing-workspace__td-r">{fmtMoney(r.actual)}</td>
              <td className="lg-job-costing-workspace__td-r">{fmtMoney(r.committed)}</td>
              <td className={`lg-job-costing-workspace__td-r ${(Number(r.remaining) < 0) ? 'lg-job-costing-workspace__td-i5--v1a' : ''}`}>{fmtMoney(r.remaining)}</td>
              <td className="lg-job-costing-workspace__td-r">{pct(r.percent)}</td>
              <td className="lg-job-costing-workspace__td">{chip(FLAGS, r.flag)}</td>
            </tr>
          ))}
          {!rows.length && (
            <tr><td colSpan={9} className="lg-empty">
              {err ? 'The position could not be read, so nothing is shown.' : 'Nothing matches. A job with no budget for the chosen year shows under "No budget" rather than as within budget.'}
            </td></tr>
          )}
        </tbody>
      </table>
    </Panel>
  );
}

/* ---- Private works ------------------------------------------------------- */
function PrivateWorks({ canClaim }: { canClaim: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [recovery, setRecovery] = useState<any | null>(null);
  const load = () => api.jobList({ privateWorksOnly: true }).then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e.message); });
  useEffect(() => { load(); }, []);
  const cols: GridCol[] = [
    { key: 'jobNumber', label: 'Job' },
    { key: 'name', label: 'Name' },
    { key: 'customerName', label: 'Customer', render: (r) => (r.customerName || <span className="lg-empty">nobody named</span>) },
    { key: 'marginPercent', label: 'Margin', align: 'right', render: (r) => `${Number(r.marginPercent || 0)}%` },
    { key: 'status', label: 'Status', render: (r) => <span className="lg-capitalize">{String(r.status).replace('_', ' ')}</span> },
  ];
  return (
    <Panel title="Private works" blurb="Work the council does for somebody else and recovers from them with a margin. The recovery is computed from what the general ledger says the job cost, split into labour, plant, materials and other, and it is shown in full before anything is invoiced.">
      {err && <div className="lg-err" role="alert">{err}</div>}
      <DataGrid gridId="jobs-private" rows={rows} error={err} columns={cols}
        actions={canClaim ? [{ label: 'Work out a recovery', onClick: (r) => api.jobGet(r.id).then(setRecovery).catch((e: any) => setErr(e.message)) }] : []}
        empty={emptyState('No private works jobs.', 'A job is private works when it is marked so on the job, or when its job type is. The type seeded as "Private works" carries a margin and an income account, so a job of that type arrives ready to recover.')} />
      {recovery && <RecoveryDialog job={recovery} onClose={() => setRecovery(null)} onRaised={() => { setRecovery(null); load(); }} />}
    </Panel>
  );
}

function RecoveryDialog({ job, onClose, onRaised }: { job: any; onClose: () => void; onRaised: () => void }) {
  const [pre, setPre] = useState<any>(null);
  const [margin, setMargin] = useState<string>(String(job.marginPercent ?? ''));
  const [to, setTo] = useState(new Date().toISOString().slice(0, 10));
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [raised, setRaised] = useState<any>(null);
  const work = () => {
    setErr(null);
    api.jobRecoveryPreview(job.id, { marginPercent: margin === '' ? undefined : Number(margin), to })
      .then(setPre).catch((e: any) => { setPre(null); setErr(e.message); });
  };
  useEffect(() => { work(); }, []);
  const raise = async () => {
    setBusy(true);
    try {
      const r = await api.jobRaiseRecovery(job.id, { marginPercent: margin === '' ? undefined : Number(margin), to });
      setRaised(r);
      onRaised();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const blocked = !!(pre?.blockers || []).length;
  return (
    <Modal title={`Private works recovery, ${job.jobNumber}`} width={720} onClose={onClose}
      foot={<>
        <button className="lg-btn--ghost" onClick={onClose}>Close</button>
        <button className="lg-btn--ghost" onClick={work}>Work it out again</button>
        {/* ENABLED even where there are blockers, and the press explains. A grey
            button with no way to interrogate it is the thing this product does
            not do; the refusal names every blocker at once. */}
        <button className="lg-btn" disabled={busy} onClick={() => { if (blocked) { setErr(`This recovery cannot be raised yet. ${(pre.blockers || []).join(' ')}`); return; } raise(); }}>
          Raise the invoice
        </button>
      </>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {raised && <div className="lg-err lg-job-costing-workspace__recovery-dialog-box" role="status">Invoice {raised.invoiceNumber} raised for {fmtMoney(raised.total)}.</div>}
      <div className="lg-flex lg-gap-3 lg-items-end lg-mb-3">
        <div><label className="lg-label">Margin</label><input type="number" step="0.01" className="lg-input" value={margin} onChange={(e) => setMargin(e.target.value)} /></div>
        <div><label className="lg-label">Costs up to</label><DateInput type="date" className="lg-input" value={to} onChange={(e) => setTo(e.target.value)} /></div>
      </div>
      {!pre ? <div className="lg-empty">Working it out…</div> : (
        <>
          {blocked && (
            <div className="lg-err lg-job-costing-workspace__dashboard-box" role="alert">
              <strong>This cannot be raised yet.</strong>
              <ul className="lg-job-costing-workspace__recovery-dialog-list">{pre.blockers.map((b: string, i: number) => <li key={i}>{b}</li>)}</ul>
            </div>
          )}
          <div className="lg-hint lg-mb-2">
            {pre.customerName ? `${pre.customerName}${pre.debtorNumber ? `, debtor ${pre.debtorNumber}` : ''}` : 'No customer on the job'}
            {pre.costsFrom ? ` · costs from ${fmtDate(pre.costsFrom)} (everything up to the last recovery is already billed)` : ' · every cost on the job, nothing recovered before'}
          </div>
          <table className="lg-w-full lg-collapse">
            <tbody>
              <tr><td className="lg-job-costing-workspace__td">Labour</td><td className="lg-job-costing-workspace__td-r">{fmtMoney(pre.costs.labour)}</td></tr>
              <tr><td className="lg-job-costing-workspace__td">Plant and vehicles</td><td className="lg-job-costing-workspace__td-r">{fmtMoney(pre.costs.plant)}</td></tr>
              <tr><td className="lg-job-costing-workspace__td">Materials and contractors</td><td className="lg-job-costing-workspace__td-r">{fmtMoney(pre.costs.material)}</td></tr>
              <tr><td className="lg-job-costing-workspace__td">Other</td><td className="lg-job-costing-workspace__td-r">{fmtMoney(pre.costs.other)}</td></tr>
              <tr><td className="lg-fw-700 lg-job-costing-workspace__td">Cost</td><td className="lg-fw-700 lg-job-costing-workspace__td-r">{fmtMoney(pre.costs.total)}</td></tr>
              <tr><td className="lg-job-costing-workspace__td">Margin at {pre.marginPercent}%</td><td className="lg-job-costing-workspace__td-r">{fmtMoney(pre.markupAmount)}</td></tr>
              <tr><td className="lg-fw-700 lg-job-costing-workspace__td">To be invoiced</td><td className="lg-fw-700 lg-fs-lg lg-job-costing-workspace__recovery-dialog-cell">{fmtMoney(pre.recoveryTotal)}</td></tr>
            </tbody>
          </table>
          <div className="lg-hint lg-mt-2">
            The invoice carries one line per element plus the margin, rather than one line for the lot: a customer charged for
            private works asks what the money was for, and "works" is not an answer anybody accepts.
          </div>
        </>
      )}
    </Modal>
  );
}

/* ---- Agency schedules ---------------------------------------------------- */
function Schedules({ canSchedule }: { canSchedule: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState<any | null>(null);
  const [edit, setEdit] = useState<any | null>(null);
  const load = () => api.jobSchedules().then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e.message); });
  useEffect(() => { load(); }, []);
  const cols: GridCol[] = [
    { key: 'scheduleNumber', label: 'Schedule' },
    { key: 'name', label: 'Name' },
    { key: 'agency', label: 'Agency' },
    { key: 'agreementRef', label: 'Agreement' },
    { key: 'yearCode', label: 'Year' },
    { key: 'state', label: 'State', render: (r) => chip(SCHEDULE_STATE, r.state) },
    { key: 'activities', label: 'Lines', align: 'right' },
    { key: 'totalBudget', label: 'Approved', align: 'right', render: (r) => fmtMoney(r.totalBudget) },
    { key: 'activityBudget', label: 'On the lines', align: 'right', render: (r) => fmtMoney(r.activityBudget) },
    { key: 'claimed', label: 'Claimed', align: 'right', render: (r) => fmtMoney(r.claimed) },
  ];
  return (
    <Panel title="Agency contract schedules" blurb="An approved schedule of roads, chainages, activities and unit rates, which is what work claimed from a state agency is claimed against. Budget moves between the lines as the year goes, and a reallocation that would raise the total the agency approved is refused.">
      {err && <div className="lg-err" role="alert">{err}</div>}
      <DataGrid gridId="jobs-schedules" rows={rows} error={err} columns={cols}
        onRowClick={(r) => api.jobSchedule(r.id).then(setOpen).catch((e: any) => setErr(e.message))}
        onCreate={canSchedule ? () => setEdit({ state: 'draft' }) : undefined}
        createLabel="New schedule"
        actions={[{ label: 'Open', onClick: (r) => api.jobSchedule(r.id).then(setOpen).catch((e: any) => setErr(e.message)) }]}
        empty={emptyState('No agency schedules.', 'A schedule is the agreement with a state agency: the roads, the activities, the unit rates and the budget per line. Nothing can be claimed until there is one, and it has to be approved before a claim can be made against it.')} />
      {open && <ScheduleDrawer schedule={open} canSchedule={canSchedule} onClose={() => setOpen(null)}
        onChanged={() => { api.jobSchedule(open.id).then(setOpen).catch(() => setOpen(null)); load(); }}
        onEdit={() => { setEdit(open); setOpen(null); }} />}
      {edit && <ScheduleEditor schedule={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </Panel>
  );
}

function ScheduleDrawer({ schedule, canSchedule, onClose, onChanged, onEdit }:
{ schedule: any; canSchedule: boolean; onClose: () => void; onChanged: () => void; onEdit: () => void }) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const { setFlash, flashRegion } = useFlash();
  const [err, setErr] = useState<string | null>(null);
  const [activity, setActivity] = useState<any | null>(null);
  const [realloc, setRealloc] = useState(false);
  const [claim, setClaim] = useState(false);
  const t = schedule.totals || {};
  return (
    <div className="lg-overlay" onClick={onClose}>
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="lg-drawer lg-job-costing-workspace__schedule-drawer-box" onClick={(e) => e.stopPropagation()}>
        <div className="lg-drawer-head">
          <div>
            <div id={titleId}>{schedule.scheduleNumber} {schedule.name}</div>
            <div className="lg-fs-sm lg-fw-400 lg-job-costing-workspace__job-drawer-box-2">
              {schedule.agency || 'no agency named'} · {schedule.yearCode} · {schedule.state}
              {schedule.agreementRef ? ` · ${schedule.agreementRef}` : ''}
            </div>
          </div>
          <button className="lg-close-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="lg-drawer-body">
          {flashRegion}
          {err && <div className="lg-err" role="alert">{err}</div>}
          <div className="lg-flex lg-gap-5 lg-wrap lg-mb-4">
            <div><div className="lg-hint">Approved total</div><div className="lg-fs-xl lg-fw-700">{fmtMoney(schedule.totalBudget)}</div></div>
            <div><div className="lg-hint">On the lines</div><div className="lg-fs-xl lg-fw-700">{fmtMoney(t.budget)}</div></div>
            <div><div className="lg-hint">Spent on the jobs</div><div className="lg-fs-xl lg-fw-700">{fmtMoney(t.actual)}</div></div>
            <div><div className="lg-hint">Claimed</div><div className="lg-fs-xl lg-fw-700">{fmtMoney(t.claimed)}</div></div>
            <div><div className="lg-hint">Debtor</div><div>{schedule.debtorNumber ? `${schedule.debtorNumber} ${schedule.debtorName}` : <span className="lg-empty">none, so a claim has nobody to invoice</span>}</div></div>
          </div>

          <Section title="The schedule">
            <table className="lg-w-full lg-collapse">
              <thead><tr>
                <th className="lg-th--last">#</th><th className="lg-th--last">Road</th><th className="lg-th--last">Chainage</th><th className="lg-th--last">Activity</th>
                <th className="lg-th--last">Description</th><th className="lg-th--last">Basis</th><th className="lg-text-right lg-th--last">Rate</th>
                <th className="lg-text-right lg-th--last">Budget</th><th className="lg-text-right lg-th--last">Spent</th>
                <th className="lg-text-right lg-th--last">Claimed</th><th className="lg-text-right lg-th--last">Claimable</th><th className="lg-th--last">Job</th><th className="lg-th--last"/>
              </tr></thead>
              <tbody>
                {(schedule.activities || []).map((a: any) => (
                  <tr key={a.id}>
                    <td className="lg-job-costing-workspace__td">{a.seq}</td>
                    <td className="lg-job-costing-workspace__td">{a.roadName || ''}{a.roadNumber ? <div className="lg-hint">{a.roadNumber}</div> : null}</td>
                    <td className="lg-job-costing-workspace__td">{a.chainageFrom != null ? `${a.chainageFrom} to ${a.chainageTo}` : ''}</td>
                    <td className="lg-job-costing-workspace__td">{a.activityCode || ''}</td>
                    <td className="lg-job-costing-workspace__td">{a.description}</td>
                    <td className="lg-job-costing-workspace__td">{a.claimBasis === 'lump_sum' ? 'Lump sum' : `Per ${a.unit || 'unit'}`}</td>
                    <td className="lg-job-costing-workspace__td-r">{a.unitRate == null ? '' : fmtMoney(a.unitRate)}</td>
                    <td className="lg-job-costing-workspace__td-r">{fmtMoney(a.budgetAmount)}</td>
                    <td className="lg-job-costing-workspace__td-r">{fmtMoney(a.actualCost)}</td>
                    <td className="lg-job-costing-workspace__td-r">{fmtMoney(a.claimedToDate)}</td>
                    <td className="lg-job-costing-workspace__td-r">{fmtMoney(a.claimable)}</td>
                    <td className="lg-job-costing-workspace__td">{a.jobNumber || <span className="lg-empty">no job, so nothing can be claimed on this line</span>}</td>
                    <td className="lg-text-right lg-job-costing-workspace__td">{canSchedule && schedule.state !== 'closed' && <button className="lg-btn--sm" onClick={() => setActivity(a)}>Edit</button>}</td>
                  </tr>
                ))}
                {!(schedule.activities || []).length && <tr><td colSpan={13} className="lg-empty">No lines on this schedule yet.</td></tr>}
              </tbody>
            </table>
            {canSchedule && schedule.state !== 'closed' && (
              <div className="lg-mt-2 lg-flex lg-gap-2">
                <button className="lg-btn--sm" onClick={() => setActivity({ scheduleId: schedule.id, claimBasis: 'unit_rate' })}>Add a line</button>
                {schedule.state === 'approved' && <button className="lg-btn--sm" onClick={() => setRealloc(true)}>Move budget between lines</button>}
              </div>
            )}
          </Section>

          <Section title="Claims against it">
            <table className="lg-w-full lg-collapse">
              <thead><tr><th className="lg-th--last">Claim</th><th className="lg-th--last">Period</th><th className="lg-th--last">State</th><th className="lg-text-right lg-th--last">Claimed</th><th className="lg-th--last">Invoice</th></tr></thead>
              <tbody>
                {(schedule.claims || []).map((c: any) => (
                  <tr key={c.id}>
                    <td className="lg-job-costing-workspace__td">{c.claimNumber}</td>
                    <td className="lg-job-costing-workspace__td">{fmtDate(c.periodFrom)} to {fmtDate(c.periodTo)}</td>
                    <td className="lg-job-costing-workspace__td">{chip(CLAIM_STATE, c.state)}</td>
                    <td className="lg-job-costing-workspace__td-r">{fmtMoney(c.totalClaimed)}</td>
                    <td className="lg-job-costing-workspace__td">{c.invoiceNumber || <span className="lg-empty">not invoiced</span>}</td>
                  </tr>
                ))}
                {!(schedule.claims || []).length && <tr><td colSpan={5} className="lg-empty">Nothing claimed yet.</td></tr>}
              </tbody>
            </table>
            {schedule.state === 'approved' && <div className="lg-mt-2"><button className="lg-btn--sm" onClick={() => setClaim(true)}>Work out a claim</button></div>}
          </Section>

          {!!(schedule.reallocations || []).length && (
            <Section title="Budget moved between lines">
              <table className="lg-w-full lg-collapse">
                <thead><tr><th className="lg-th--last">When</th><th className="lg-th--last">From</th><th className="lg-th--last">To</th><th className="lg-text-right lg-th--last">Amount</th><th className="lg-th--last">Why</th><th className="lg-th--last">Who</th></tr></thead>
                <tbody>
                  {schedule.reallocations.map((r: any) => (
                    <tr key={r.id}>
                      <td className="lg-job-costing-workspace__td">{fmtDateTime(r.movedAt)}</td>
                      <td className="lg-job-costing-workspace__td">{r.fromSeq} {r.fromDescription}</td>
                      <td className="lg-job-costing-workspace__td">{r.toSeq} {r.toDescription}</td>
                      <td className="lg-job-costing-workspace__td-r">{fmtMoney(r.amount)}</td>
                      <td className="lg-job-costing-workspace__td">{r.reason}</td>
                      <td className="lg-job-costing-workspace__td">{r.movedBy || ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Section>
          )}

          {canSchedule && <div><button className="lg-btn" onClick={onEdit}>Edit the schedule</button></div>}
        </div>
      </div>
      {activity && <ActivityEditor activity={activity} scheduleId={schedule.id} onClose={() => setActivity(null)} onSaved={() => { setActivity(null); setFlash('Saved.'); onChanged(); }} />}
      {realloc && <ReallocDialog schedule={schedule} onClose={() => setRealloc(false)} onMoved={() => { setRealloc(false); setFlash('Budget moved.'); onChanged(); }} />}
      {claim && <ClaimDialog schedule={schedule} onClose={() => setClaim(false)} onSaved={() => { setClaim(false); onChanged(); }} />}
    </div>
  );
}

function ScheduleEditor({ schedule, onClose, onSaved }: { schedule: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...schedule });
  const [years, setYears] = useState<any[]>([]);
  const [accounts, setAccounts] = useState<any[]>([]);
  const [debtors, setDebtors] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.jobYears().then((r) => { setYears(r); if (!f.financialYearId) setF((x: any) => ({ ...x, financialYearId: (r.find((y: any) => y.isCurrent) || r[0])?.id })); }).catch(() => setYears([]));
    api.jobAccounts().then(setAccounts).catch(() => setAccounts([]));
    api.jobDebtors().then(setDebtors).catch(() => setDebtors([]));
  }, []);
  async function save() { try { await api.jobSaveSchedule(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title={schedule.id ? `${schedule.scheduleNumber} ${schedule.name}` : 'New agency schedule'} width={640} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <label className="lg-label" htmlFor={form.id('name')}>Name<RequiredMark /></label>
      <input {...form.require('name', 'Name', f.name)} className="lg-input" value={f.name || ''} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Road Maintenance Council Contract" />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Agency</label><input className="lg-input" value={f.agency || ''} onChange={(e) => setF({ ...f, agency: e.target.value })} placeholder="Transport for NSW" /></div>
        <div className="lg-flex-1"><label className="lg-label">Agreement reference</label><input className="lg-input" value={f.agreementRef || ''} onChange={(e) => setF({ ...f, agreementRef: e.target.value })} /></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('financialYearId')}>Financial year<RequiredMark /></label>
          <select {...form.require('financialYearId', 'Financial year', f.financialYearId)} className="lg-input" value={f.financialYearId || ''} onChange={(e) => setF({ ...f, financialYearId: e.target.value })}>
            <option value="">Choose one</option>
            {years.map((y) => <option key={y.id} value={y.id}>{y.code}{y.isCurrent ? ' (current)' : ''}</option>)}
          </select>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">State</label>
          <select className="lg-input" value={f.state || 'draft'} onChange={(e) => setF({ ...f, state: e.target.value })}>
            <option value="draft">Draft</option><option value="approved">Approved</option><option value="closed">Closed</option>
          </select>
          <div className="lg-hint">A claim is made against an APPROVED schedule, because the rates and the budgets are what the agency agreed to.</div>
        </div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Approved total</label><input type="number" step="0.01" className="lg-input" value={f.totalBudget ?? ''} onChange={(e) => setF({ ...f, totalBudget: e.target.value })} /></div>
        <div className="lg-flex-1">
          <label className="lg-label">Income account</label>
          <select className="lg-input" value={f.incomeAccountId || ''} onChange={(e) => setF({ ...f, incomeAccountId: e.target.value })}>
            <option value="">None</option>
            {accounts.filter((a) => a.accountType === 'income').map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
          </select>
        </div>
      </div>
      <label className="lg-label">The agency's debtor account</label>
      <select className="lg-input" value={f.debtorId || ''} onChange={(e) => setF({ ...f, debtorId: e.target.value })}>
        <option value="">None</option>
        {debtors.map((d) => <option key={d.id} value={d.id}>{d.debtorNumber} {d.name}</option>)}
      </select>
      <div className="lg-hint">A claim becomes a debtor invoice, so without this the claim has nobody to invoice. It is said here rather than at the press.</div>
      <label className="lg-label">Notes</label>
      <textarea className="lg-input lg-job-costing-workspace__job-editor-textarea-2" value={f.notes || ''} onChange={(e) => setF({ ...f, notes: e.target.value })} />
    </Modal>
  );
}

function ActivityEditor({ activity, scheduleId, onClose, onSaved }: { activity: any; scheduleId: string; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...activity, scheduleId });
  const [codes, setCodes] = useState<any[]>([]);
  const [jobs, setJobs] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.jobCodes('activity').then(setCodes).catch(() => setCodes([]));
    api.jobList({}).then(setJobs).catch(() => setJobs([]));
  }, []);
  async function save() { try { await api.jobSaveActivity(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title={activity.id ? `Line ${activity.seq}` : 'New schedule line'} width={640} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-2"><label className="lg-label">Road</label><input className="lg-input" value={f.roadName || ''} onChange={(e) => setF({ ...f, roadName: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Road number</label><input className="lg-input" value={f.roadNumber || ''} onChange={(e) => setF({ ...f, roadNumber: e.target.value })} placeholder="MR7601" /></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Chainage from</label><input type="number" step="0.001" className="lg-input" value={f.chainageFrom ?? ''} onChange={(e) => setF({ ...f, chainageFrom: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Chainage to</label><input type="number" step="0.001" className="lg-input" value={f.chainageTo ?? ''} onChange={(e) => setF({ ...f, chainageTo: e.target.value })} /></div>
      </div>
      <label className="lg-label" htmlFor={form.id('description')}>Description<RequiredMark /></label>
      <input {...form.require('description', 'Description', f.description)} className="lg-input" value={f.description || ''} onChange={(e) => setF({ ...f, description: e.target.value })} />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Activity code</label>
          <select className="lg-input" value={f.activityCodeId || ''} onChange={(e) => setF({ ...f, activityCodeId: e.target.value })}>
            <option value="">None</option>
            {codes.map((x) => <option key={x.id} value={x.id}>{x.code} {x.name}</option>)}
          </select>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">How it is claimed</label>
          <select className="lg-input" value={f.claimBasis || 'unit_rate'} onChange={(e) => setF({ ...f, claimBasis: e.target.value })}>
            <option value="unit_rate">At a unit rate</option><option value="lump_sum">As a lump sum</option>
          </select>
        </div>
      </div>
      {f.claimBasis !== 'lump_sum' && (
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1"><label className="lg-label">Unit</label><input className="lg-input" value={f.unit || ''} onChange={(e) => setF({ ...f, unit: e.target.value })} placeholder="m2, m, km, each" /></div>
          <div className="lg-flex-1">
            <label className="lg-label" htmlFor={form.id('unitRate')}>Rate per unit<RequiredMark /></label>
            <input {...form.require('unitRate', 'Rate per unit', f.unitRate)} type="number" step="0.001" className="lg-input" value={f.unitRate ?? ''} onChange={(e) => setF({ ...f, unitRate: e.target.value })} />
            <div className="lg-hint">Without it the claim would divide the cost by nothing, and the line would look like work nobody had started.</div>
          </div>
        </div>
      )}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Budget for this line</label><input type="number" step="0.01" className="lg-input" value={f.budgetAmount ?? ''} onChange={(e) => setF({ ...f, budgetAmount: e.target.value })} /></div>
        <div className="lg-flex-2">
          <label className="lg-label">The job the work is costed to</label>
          <select className="lg-input" value={f.jobId || ''} onChange={(e) => setF({ ...f, jobId: e.target.value })}>
            <option value="">None</option>
            {jobs.map((j) => <option key={j.id} value={j.id}>{j.jobNumber} {j.name}</option>)}
          </select>
          <div className="lg-hint">The claim is computed from what the ledger says that job cost in the period, so a line with no job claims nothing.</div>
        </div>
      </div>
      <label className="lg-label">Notes</label>
      <input className="lg-input" value={f.notes || ''} onChange={(e) => setF({ ...f, notes: e.target.value })} />
    </Modal>
  );
}

function ReallocDialog({ schedule, onClose, onMoved }: { schedule: any; onClose: () => void; onMoved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({});
  const [err, setErr] = useState<string | null>(null);
  const acts = (schedule.activities || []) as any[];
  async function save() { try { await api.jobReallocate(f); onMoved(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title="Move budget between lines" width={600} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Move it</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-hint lg-mb-3">
        A reallocation moves budget between activities; it does not create any. Moving more than the schedule's approved total
        would be the council quietly increasing the agency's commitment, and is refused. So is leaving a line budgeted below
        what has already been spent on it.
      </div>
      <label className="lg-label" htmlFor={form.id('fromActivityId')}>From<RequiredMark /></label>
      <select {...form.require('fromActivityId', 'From', f.fromActivityId)} className="lg-input" value={f.fromActivityId || ''} onChange={(e) => setF({ ...f, fromActivityId: e.target.value })}>
        <option value="">Choose a line</option>
        {acts.map((a) => <option key={a.id} value={a.id}>{a.seq} {a.description} — {fmtMoney(a.budgetAmount)} budgeted, {fmtMoney(a.actualCost)} spent</option>)}
      </select>
      <label className="lg-label" htmlFor={form.id('toActivityId')}>To<RequiredMark /></label>
      <select {...form.require('toActivityId', 'To', f.toActivityId)} className="lg-input" value={f.toActivityId || ''} onChange={(e) => setF({ ...f, toActivityId: e.target.value })}>
        <option value="">Choose a line</option>
        {acts.map((a) => <option key={a.id} value={a.id}>{a.seq} {a.description} — {fmtMoney(a.budgetAmount)} budgeted</option>)}
      </select>
      <label className="lg-label" htmlFor={form.id('amount')}>How much<RequiredMark /></label>
      <input {...form.require('amount', 'How much', f.amount)} type="number" step="0.01" className="lg-input" value={f.amount ?? ''} onChange={(e) => setF({ ...f, amount: e.target.value })} />
      <label className="lg-label" htmlFor={form.id('reason')}>Why<RequiredMark /></label>
      <input {...form.require('reason', 'Why', f.reason)} className="lg-input" value={f.reason || ''} onChange={(e) => setF({ ...f, reason: e.target.value })} />
      <div className="lg-hint">"Who moved the money and why" is what an agency asks at the end of the year.</div>
    </Modal>
  );
}

function ClaimDialog({ schedule, onClose, onSaved }: { schedule: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState(new Date().toISOString().slice(0, 10));
  const [pre, setPre] = useState<any>(null);
  const [adj, setAdj] = useState<Record<string, { adjustment: string; reason: string }>>({});
  const [err, setErr] = useState<string | null>(null);
  const work = () => {
    setErr(null);
    api.jobClaimPreview(schedule.id, { from: from || undefined, to })
      .then(setPre).catch((e: any) => { setPre(null); setErr(e.message); });
  };
  useEffect(() => { work(); }, []);
  async function save() {
    const adjustments = Object.entries(adj)
      .filter(([, v]) => v.adjustment !== '' && Number(v.adjustment) !== 0)
      .map(([activityId, v]) => ({ activityId, adjustment: Number(v.adjustment), reason: v.reason }));
    try { await api.jobSaveClaim({ scheduleId: schedule.id, periodFrom: from, periodTo: to, adjustments }); onSaved(); }
    catch (e: any) { setErr(e.message); }
  }
  const lines = (pre?.lines || []) as any[];
  return (
    <Modal title={`Claim against ${schedule.scheduleNumber}`} width={960} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn--ghost" onClick={work}>Work it out</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save as a draft claim</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-flex lg-gap-3 lg-items-end lg-mb-3">
        <div>
          <label className="lg-label" htmlFor={form.id('periodFrom')}>Period from<RequiredMark /></label>
          <DateInput {...form.require('periodFrom', 'Period from', from)} type="date" className="lg-input" value={from} onChange={(e) => setFrom(e.target.value)} />
        </div>
        <div>
          <label className="lg-label" htmlFor={form.id('periodTo')}>Period to<RequiredMark /></label>
          <DateInput {...form.require('periodTo', 'Period to', to)} type="date" className="lg-input" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
        <div className="lg-hint lg-pb-2">One claim per period per schedule. Two claims over one month is how an agency gets billed twice.</div>
      </div>
      {!pre ? <div className="lg-empty">Press "Work it out" to compute the claim for the period above.</div> : (
        <>
          <table className="lg-w-full lg-collapse">
            <thead><tr>
              <th className="lg-th--last">#</th><th className="lg-th--last">Road</th><th className="lg-th--last">Description</th><th className="lg-th--last">Basis</th>
              <th className="lg-text-right lg-th--last">Cost in period</th><th className="lg-text-right lg-th--last">Headroom</th>
              <th className="lg-text-right lg-th--last">Quantity</th><th className="lg-text-right lg-th--last">Claim</th>
              <th className="lg-th--last">Adjustment</th><th className="lg-th--last">Why</th>
            </tr></thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.activityId}>
                  <td className="lg-job-costing-workspace__td">{l.seq}</td>
                  <td className="lg-job-costing-workspace__td">{l.roadName || ''}{l.roadNumber ? <div className="lg-hint">{l.roadNumber}</div> : null}</td>
                  <td className="lg-job-costing-workspace__td">{l.description}{l.cappedByBudget ? <div className="lg-hint lg-text-warning">Capped: the cost is above what is left of this line's budget.</div> : null}</td>
                  <td className="lg-job-costing-workspace__td">{l.claimBasis === 'lump_sum' ? 'Lump sum' : `Per ${l.unit || 'unit'}`}</td>
                  <td className="lg-job-costing-workspace__td-r">{fmtMoney(l.periodCost)}</td>
                  <td className="lg-job-costing-workspace__td-r">{fmtMoney(l.headroom)}</td>
                  <td className="lg-job-costing-workspace__td-r">{l.quantity == null ? '' : l.quantity}</td>
                  <td className="lg-job-costing-workspace__td-r">{fmtMoney(l.amount)}</td>
                  <td className="lg-job-costing-workspace__td">
                    <input type="number" step="0.01" className="lg-input lg-job-costing-workspace__claim-dialog-input" value={adj[l.activityId]?.adjustment ?? ''}
                      onChange={(e) => setAdj({ ...adj, [l.activityId]: { adjustment: e.target.value, reason: adj[l.activityId]?.reason || '' } })} />
                  </td>
                  <td className="lg-job-costing-workspace__td">
                    <input className="lg-input lg-job-costing-workspace__claim-dialog-input-2" value={adj[l.activityId]?.reason ?? ''}
                      onChange={(e) => setAdj({ ...adj, [l.activityId]: { adjustment: adj[l.activityId]?.adjustment || '', reason: e.target.value } })} />
                  </td>
                </tr>
              ))}
              {!lines.length && <tr><td colSpan={10} className="lg-empty">Nothing on this schedule has cost anything in that period.</td></tr>}
            </tbody>
          </table>
          <div className="lg-flex lg-gap-6 lg-mt-3 lg-fs-md">
            <span>Cost in the period: <b>{fmtMoney(pre.cost)}</b></span>
            <span>Claimable: <b>{fmtMoney(pre.total)}</b></span>
          </div>
          <div className="lg-hint lg-mt-2">
            An adjusted line needs a reason. A payroll run or a plant recovery that lands after the period closed is the
            ordinary case, and the adjustment is only defensible with the reason on it.
          </div>
        </>
      )}
    </Modal>
  );
}

/* ---- Claims -------------------------------------------------------------- */
function Claims({ canClaim }: { canClaim: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [state, setState] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState<any | null>(null);
  const load = () => api.jobClaims(state || undefined).then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e.message); });
  useEffect(() => { load(); }, [state]);
  const cols: GridCol[] = [
    { key: 'claimNumber', label: 'Claim' },
    { key: 'scheduleName', label: 'Schedule' },
    { key: 'agency', label: 'Agency' },
    { key: 'periodFrom', label: 'Period', render: (r) => `${fmtDate(r.periodFrom)} to ${fmtDate(r.periodTo)}` },
    { key: 'state', label: 'State', render: (r) => chip(CLAIM_STATE, r.state) },
    { key: 'totalClaimed', label: 'Claimed', align: 'right', render: (r) => fmtMoney(r.totalClaimed) },
    { key: 'submittedAt', label: 'Submitted', render: (r) => (r.submittedAt ? fmtDateTime(r.submittedAt) : '') },
    { key: 'invoiceNumber', label: 'Invoice' },
  ];
  return (
    <Panel title="Agency claims" blurb="What has been claimed from a state agency, and what it was computed from. A claim is a draft until somebody submits it; submitting it raises the debtor invoice and makes the claim the record of what went to the agency, which is why it stops being editable.">
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-mb-3">
        <label className="lg-label">State</label>
        <select className="lg-input" value={state} onChange={(e) => setState(e.target.value)}>
          <option value="">Every claim</option><option value="draft">Draft</option><option value="submitted">Submitted</option><option value="cancelled">Cancelled</option>
        </select>
      </div>
      <DataGrid gridId="jobs-claims" rows={rows} error={err} columns={cols}
        onRowClick={(r) => api.jobClaim(r.id).then(setOpen).catch((e: any) => setErr(e.message))}
        actions={[{ label: 'Open', onClick: (r) => api.jobClaim(r.id).then(setOpen).catch((e: any) => setErr(e.message)) }]}
        empty={emptyState('No claims yet.', 'A claim is worked out against an approved schedule, from what the general ledger says the schedule\'s jobs cost in the period. Open a schedule under Agency Schedules and press "Work out a claim".')} />
      {open && <ClaimDrawer claim={open} canClaim={canClaim} onClose={() => setOpen(null)}
        onChanged={() => { api.jobClaim(open.id).then(setOpen).catch(() => setOpen(null)); load(); }} />}
    </Panel>
  );
}

function ClaimDrawer({ claim, canClaim, onClose, onChanged }: { claim: any; canClaim: boolean; onClose: () => void; onChanged: () => void }) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const confirm = useConfirm();
  const { setFlash, flashRegion } = useFlash();
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    const r = await confirm.ask({
      title: `Submit ${claim.claimNumber} to ${claim.agency || 'the agency'}?`,
      consequence: `This raises a debtor invoice for ${fmtMoney(claim.totalClaimed)} and makes the claim the record of what went to the agency, so it stops being editable. Cancelling it afterwards is done through the invoice in Receivables, because that is where the money is.`,
      confirmLabel: 'Submit and invoice',
    });
    if (r === null) return;
    setBusy(true);
    try { const res = await api.jobSubmitClaim(claim.id, {}); setFlash(`Invoice ${res.invoiceNumber} raised.`); onChanged(); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const cancel = async () => {
    const r = await confirm.ask({
      title: `Cancel ${claim.claimNumber}?`,
      consequence: 'The claim is marked cancelled with the reason on it. Nothing is deleted.',
      confirmLabel: 'Cancel the claim',
      reason: { label: 'Why', required: true },
    });
    if (r === null) return;
    try { await api.jobCancelClaim(claim.id, { reason: r }); setFlash('Cancelled.'); onChanged(); }
    catch (e: any) { setErr(e.message); }
  };
  return (
    <div className="lg-overlay" onClick={onClose}>
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="lg-drawer lg-job-costing-workspace__claim-drawer-box" onClick={(e) => e.stopPropagation()}>
        <div className="lg-drawer-head">
          <div>
            <div id={titleId}>{claim.claimNumber}</div>
            <div className="lg-fs-sm lg-fw-400 lg-job-costing-workspace__job-drawer-box-2">
              {claim.scheduleNumber} {claim.scheduleName} · {fmtDate(claim.periodFrom)} to {fmtDate(claim.periodTo)} · {claim.state}
            </div>
          </div>
          <button className="lg-close-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="lg-drawer-body">
          {flashRegion}
          {err && <div className="lg-err" role="alert">{err}</div>}
          <div className="lg-flex lg-gap-5 lg-wrap lg-mb-4">
            <div><div className="lg-hint">Claimed</div><div className="lg-fs-2xl lg-fw-800 lg-text-brand">{fmtMoney(claim.totalClaimed)}</div></div>
            <div><div className="lg-hint">Invoice</div><div>{claim.invoiceNumber || <span className="lg-empty">not invoiced</span>}</div></div>
            <div><div className="lg-hint">Submitted</div><div>{claim.submittedAt ? `${fmtDateTime(claim.submittedAt)}${claim.submittedBy ? ` by ${claim.submittedBy}` : ''}` : <span className="lg-empty">not submitted</span>}</div></div>
          </div>
          <table className="lg-w-full lg-collapse">
            <thead><tr>
              <th className="lg-th--last">#</th><th className="lg-th--last">Road</th><th className="lg-th--last">Chainage</th><th className="lg-th--last">Activity</th><th className="lg-th--last">Description</th>
              <th className="lg-text-right lg-th--last">Cost</th><th className="lg-text-right lg-th--last">Adjustment</th>
              <th className="lg-th--last">Why</th><th className="lg-text-right lg-th--last">Rate</th><th className="lg-text-right lg-th--last">Quantity</th>
              <th className="lg-text-right lg-th--last">Claimed</th>
            </tr></thead>
            <tbody>
              {(claim.lines || []).map((l: any) => (
                <tr key={l.id}>
                  <td className="lg-job-costing-workspace__td">{l.seq}</td>
                  <td className="lg-job-costing-workspace__td">{l.roadName || ''}</td>
                  <td className="lg-job-costing-workspace__td">{l.chainageFrom != null ? `${l.chainageFrom} to ${l.chainageTo}` : ''}</td>
                  <td className="lg-job-costing-workspace__td">{l.activityCode || ''}</td>
                  <td className="lg-job-costing-workspace__td">{l.description}</td>
                  <td className="lg-job-costing-workspace__td-r">{fmtMoney(l.actualCost)}</td>
                  <td className="lg-job-costing-workspace__td-r">{fmtMoney(l.adjustment)}</td>
                  <td className="lg-job-costing-workspace__td">{l.adjustmentReason || ''}</td>
                  <td className="lg-job-costing-workspace__td-r">{l.unitRate == null ? '' : fmtMoney(l.unitRate)}</td>
                  <td className="lg-job-costing-workspace__td-r">{l.quantity == null ? '' : `${l.quantity}${l.unit ? ` ${l.unit}` : ''}`}</td>
                  <td className="lg-job-costing-workspace__td-r">{fmtMoney(l.amount)}</td>
                </tr>
              ))}
              {!(claim.lines || []).length && <tr><td colSpan={11} className="lg-empty">Nothing on this claim.</td></tr>}
            </tbody>
          </table>
          <div className="lg-flex lg-gap-2 lg-mt-4 lg-wrap">
            <a className="lg-btn--ghost lg-job-costing-workspace__claim-drawer-link" href={api.jobClaimCsvUrl(claim.id)} download>Download the file for the agency</a>
            {canClaim && claim.state === 'draft' && <button className="lg-btn" disabled={busy} onClick={submit}>Submit and raise the invoice</button>}
            {canClaim && claim.state === 'draft' && <button className="lg-btn--ghost" onClick={cancel}>Cancel the claim</button>}
          </div>
        </div>
      </div>
      {confirm.node}
    </div>
  );
}

/* ---- Codes and job types ------------------------------------------------- */
function Catalogue({ canConfig }: { canConfig: boolean }) {
  const [codes, setCodes] = useState<any[]>([]);
  const [types, setTypes] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [code, setCode] = useState<any | null>(null);
  const [type, setType] = useState<any | null>(null);
  const load = () => {
    api.jobCodes().then((r) => { setCodes(r); setErr(null); }).catch((e: any) => { setCodes([]); setErr(e.message); });
    api.jobTypes().then(setTypes).catch(() => setTypes([]));
  };
  useEffect(() => { load(); }, []);
  const codeCols: GridCol[] = [
    { key: 'code', label: 'Code' },
    { key: 'name', label: 'Name' },
    { key: 'kind', label: 'Kind', render: (r) => (r.kind === 'element' ? 'Cost element' : 'Activity') },
    { key: 'unit', label: 'Unit' },
    { key: 'description', label: 'Description' },
    { key: 'jobs', label: 'Jobs', align: 'right' },
    { key: 'isActive', label: 'Active', render: (r) => (r.isActive ? 'Yes' : 'No') },
  ];
  const typeCols: GridCol[] = [
    { key: 'code', label: 'Code' },
    { key: 'name', label: 'Name' },
    { key: 'isPrivateWorks', label: 'Private works', render: (r) => (r.isPrivateWorks ? 'Yes' : '') },
    { key: 'isContractClaim', label: 'Agency claim', render: (r) => (r.isContractClaim ? 'Yes' : '') },
    { key: 'isCapital', label: 'Capital', render: (r) => (r.isCapital ? 'Yes' : '') },
    { key: 'defaultAccountCode', label: 'Default account' },
    { key: 'recoveryAccountCode', label: 'Income account' },
    { key: 'defaultMarginPercent', label: 'Margin', align: 'right', render: (r) => `${Number(r.defaultMarginPercent || 0)}%` },
    { key: 'codes', label: 'Codes it allows', align: 'right', render: (r) => ((r.codes || []).length ? (r.codes || []).length : 'every code') },
    { key: 'jobs', label: 'Jobs', align: 'right' },
  ];
  return (
    <Panel title="Codes and job types" blurb="An ACTIVITY code says what was done, a cost ELEMENT says what it cost, and a job type decides which of them a job may use.">
      <Explainer summary="Why the restriction is enforced on save and not only in the picker">
        An officer with an old browser tab is exactly the person who files a cost against the wrong
        activity, so the rule is applied when the cost is written rather than only hidden from the
        list they are choosing from.
      </Explainer>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-fw-700 lg-text-brand lg-fs-base lg-job-costing-workspace__catalogue-box">Job types</div>
      <DataGrid gridId="jobs-types" rows={types} error={err} columns={typeCols}
        onRowClick={canConfig ? (r) => setType(r) : undefined}
        onCreate={canConfig ? () => setType({ isActive: true, sortOrder: 100 }) : undefined}
        createLabel="New job type"
        actions={canConfig ? [{ label: 'Edit', onClick: (r) => setType(r) }] : []}
        empty={emptyState('No job types.', 'A type carries the default coding a new job arrives with and decides which activity codes it may use. A council usually has a handful: roadworks, drainage, parks, private works, an agency contract.')} />
      <div className="lg-fw-700 lg-text-brand lg-fs-base lg-job-costing-workspace__catalogue-box-2">Activity and element codes</div>
      <DataGrid gridId="jobs-codes" rows={codes} error={err} columns={codeCols}
        onRowClick={canConfig ? (r) => setCode(r) : undefined}
        onCreate={canConfig ? () => setCode({ kind: 'activity', isActive: true, sortOrder: 100 }) : undefined}
        createLabel="New code"
        actions={canConfig ? [{ label: 'Edit', onClick: (r) => setCode(r) }] : []}
        empty={emptyState('No codes.', 'The activities a council costs work to are the council\'s own list, and they are what an agency schedule is written in terms of.')} />
      {code && <CodeEditor code={code} onClose={() => setCode(null)} onSaved={() => { setCode(null); load(); }} />}
      {type && <TypeEditor type={type} codes={codes} onClose={() => setType(null)} onSaved={() => { setType(null); load(); }} />}
    </Panel>
  );
}

function CodeEditor({ code, onClose, onSaved }: { code: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...code });
  const [err, setErr] = useState<string | null>(null);
  async function save() { try { await api.jobSaveCode(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title={code.id ? `${code.code} ${code.name}` : 'New code'} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('code')}>Code<RequiredMark /></label>
          <input {...form.require('code', 'Code', f.code)} className="lg-input" value={f.code || ''} onChange={(e) => setF({ ...f, code: e.target.value })} />
        </div>
        <div className="lg-flex-2">
          <label className="lg-label" htmlFor={form.id('name')}>Name<RequiredMark /></label>
          <input {...form.require('name', 'Name', f.name)} className="lg-input" value={f.name || ''} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Kind</label>
          <select className="lg-input" value={f.kind || 'activity'} onChange={(e) => setF({ ...f, kind: e.target.value })}>
            <option value="activity">Activity, which says what was done</option>
            <option value="element">Cost element, which says what it cost</option>
          </select>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Unit</label>
          <input className="lg-input" value={f.unit || ''} onChange={(e) => setF({ ...f, unit: e.target.value })} placeholder="m2, km, each" />
          <div className="lg-hint">What an agency schedule claims this activity in.</div>
        </div>
      </div>
      <label className="lg-label">Description</label>
      <textarea className="lg-input lg-job-costing-workspace__job-editor-textarea-2" value={f.description || ''} onChange={(e) => setF({ ...f, description: e.target.value })} />
      <div className="lg-flex lg-gap-3 lg-items-end">
        <div className="lg-flex-1"><label className="lg-label">Order</label><input type="number" className="lg-input" value={f.sortOrder ?? 100} onChange={(e) => setF({ ...f, sortOrder: e.target.value })} /></div>
        <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-pb-2">
          <input type="checkbox" checked={f.isActive !== false} onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> Active
        </label>
      </div>
    </Modal>
  );
}

function TypeEditor({ type, codes, onClose, onSaved }: { type: any; codes: any[]; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...type, codeIds: (type.codes || []).map((c: any) => c.id) });
  const [accounts, setAccounts] = useState<any[]>([]);
  const [centres, setCentres] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.jobAccounts().then(setAccounts).catch(() => setAccounts([]));
    api.jobCostCentres().then(setCentres).catch(() => setCentres([]));
  }, []);
  const toggle = (id: string) => setF({
    ...f, codeIds: (f.codeIds || []).includes(id) ? (f.codeIds || []).filter((x: string) => x !== id) : [...(f.codeIds || []), id],
  });
  async function save() { try { await api.jobSaveType(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title={type.id ? `${type.code} ${type.name}` : 'New job type'} width={700} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('code')}>Code<RequiredMark /></label>
          <input {...form.require('code', 'Code', f.code)} className="lg-input" value={f.code || ''} onChange={(e) => setF({ ...f, code: e.target.value })} />
        </div>
        <div className="lg-flex-2">
          <label className="lg-label" htmlFor={form.id('name')}>Name<RequiredMark /></label>
          <input {...form.require('name', 'Name', f.name)} className="lg-input" value={f.name || ''} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </div>
      </div>
      <label className="lg-label">Description</label>
      <textarea className="lg-input lg-job-costing-workspace__job-editor-textarea-2" value={f.description || ''} onChange={(e) => setF({ ...f, description: e.target.value })} />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Default expense account</label>
          <select className="lg-input" value={f.defaultAccountId || ''} onChange={(e) => setF({ ...f, defaultAccountId: e.target.value })}>
            <option value="">None</option>
            {accounts.filter((a) => a.accountType === 'expense').map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
          </select>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Default cost centre</label>
          <select className="lg-input" value={f.defaultCostCentreId || ''} onChange={(e) => setF({ ...f, defaultCostCentreId: e.target.value })}>
            <option value="">None</option>
            {centres.map((x) => <option key={x.id} value={x.id}>{x.code} {x.name}</option>)}
          </select>
        </div>
      </div>
      <div className="lg-flex lg-gap-4 lg-wrap lg-job-costing-workspace__job-editor-label">
        <label className="lg-hint lg-flex lg-items-center lg-gap-2">
          <input type="checkbox" checked={f.isPrivateWorks === true} onChange={(e) => setF({ ...f, isPrivateWorks: e.target.checked })} /> Private works
        </label>
        <label className="lg-hint lg-flex lg-items-center lg-gap-2">
          <input type="checkbox" checked={f.isContractClaim === true} onChange={(e) => setF({ ...f, isContractClaim: e.target.checked })} /> Claimed from an agency
        </label>
        <label className="lg-hint lg-flex lg-items-center lg-gap-2">
          <input type="checkbox" checked={f.isCapital === true} onChange={(e) => setF({ ...f, isCapital: e.target.checked })} /> Capital works
        </label>
        <label className="lg-hint lg-flex lg-items-center lg-gap-2">
          <input type="checkbox" checked={f.isActive !== false} onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> Active
        </label>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Default margin</label>
          <input type="number" step="0.01" className="lg-input" value={f.defaultMarginPercent ?? 0} onChange={(e) => setF({ ...f, defaultMarginPercent: e.target.value })} />
        </div>
        <div className="lg-flex-2">
          {f.isPrivateWorks === true ? (
            <>
              <label className="lg-label" htmlFor={form.id('recoveryAccountId')}>Income account a recovery credits<RequiredMark /></label>
              <select {...form.require('recoveryAccountId', 'Income account a recovery credits', f.recoveryAccountId)}
                className="lg-input" value={f.recoveryAccountId || ''} onChange={(e) => setF({ ...f, recoveryAccountId: e.target.value })}>
                <option value="">Choose one</option>
                {accounts.filter((a) => a.accountType === 'income').map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
              </select>
              <div className="lg-hint">Without one the invoice has nowhere to credit, which is found out at the moment somebody tries to raise it.</div>
            </>
          ) : (
            <>
              <label className="lg-label">Income account a recovery credits</label>
              <select className="lg-input" value={f.recoveryAccountId || ''} onChange={(e) => setF({ ...f, recoveryAccountId: e.target.value })}>
                <option value="">None</option>
                {accounts.filter((a) => a.accountType === 'income').map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
              </select>
            </>
          )}
        </div>
      </div>
      <div className="lg-mt-3">
        <div className="lg-label">Which codes a job of this type may use</div>
        <div className="lg-hint">Tick none to allow every active code, which is the right answer for a crew that costs work to a wide spread of activities: a restriction that refuses real work is worse than none.</div>
        <div className="lg-p-2 lg-mt-2 lg-job-costing-workspace__type-editor-box">
          {codes.filter((c) => c.isActive !== false).map((c) => (
            <label key={c.id} className="lg-flex lg-items-center lg-gap-2 lg-fs-md lg-job-costing-workspace__type-editor-label">
              <input type="checkbox" checked={(f.codeIds || []).includes(c.id)} onChange={() => toggle(c.id)} />
              <span className="lg-text-muted lg-job-costing-workspace__type-editor-text">{c.kind === 'element' ? 'element' : 'activity'}</span>
              <span>{c.code} {c.name}</span>
            </label>
          ))}
        </div>
      </div>
    </Modal>
  );
}

/* ---- Archive and cleanse ------------------------------------------------- */
function Cleanse({ canEdit }: { canEdit: boolean }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const confirm = useConfirm();
  const { setFlash, flashRegion } = useFlash();
  const load = () => api.jobArchiveCandidates().then((r) => { setD(r); setErr(null); }).catch((e: any) => { setD(null); setErr(e.message); });
  useEffect(() => { load(); }, []);
  const archive = async (row: any) => {
    const r = await confirm.ask({
      title: `Archive ${row.jobNumber}?`,
      consequence: 'Nothing is deleted. The job leaves the register and stops being offered when a cost is coded, and it stays searchable under "Include archived". Every cost already posted to it stays in the general ledger.',
      confirmLabel: 'Archive',
    });
    if (r === null) return;
    try { await api.jobArchive(row.id, {}); setFlash(`${row.jobNumber} archived.`); load(); }
    catch (e: any) { setErr(e.message); }
  };
  const rows = (d?.candidates || []) as any[];
  return (
    <Panel title="Archive and cleanse" blurb="Jobs that are complete or cancelled and have had nothing posted to them for a long time. Nothing here deletes anything: a job that has had a cent posted to it is part of the ledger's own history, so the cleanse is an archive with a date and a name on it.">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {d && <div className="lg-hint lg-mb-3">Offering jobs with nothing posted for {d.afterMonths} month{d.afterMonths === 1 ? '' : 's'}, which is set in Job Costing Settings.</div>}
      <table className="lg-w-full lg-collapse">
        <thead><tr>
          <th className="lg-th--last">Job</th><th className="lg-th--last">Level</th><th className="lg-th--last">Status</th><th className="lg-th--last">Last posted</th>
          <th className="lg-text-right lg-th--last">Lifetime cost</th><th className="lg-text-right lg-th--last">Open commitments</th><th className="lg-th--last"/>
        </tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td className="lg-job-costing-workspace__td">{r.jobNumber} {r.name}</td>
              <td className="lg-job-costing-workspace__td">{LEVELS.find(([k]) => k === r.level)?.[1]}</td>
              <td className="lg-capitalize lg-job-costing-workspace__td">{r.status}</td>
              <td className="lg-job-costing-workspace__td">{r.lastPosted ? fmtDate(r.lastPosted) : <span className="lg-empty">nothing ever posted</span>}</td>
              <td className="lg-job-costing-workspace__td-r">{fmtMoney(r.lifetimeCost)}</td>
              <td className="lg-job-costing-workspace__td-r">{r.openCommitments}</td>
              <td className="lg-text-right lg-job-costing-workspace__td">{canEdit && <button className="lg-btn--sm" onClick={() => archive(r)}>Archive</button>}</td>
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={7} className="lg-empty">{err ? 'The candidates could not be read.' : 'Nothing to archive. A job is only offered here once it is complete or cancelled and has had nothing posted to it for the period in settings.'}</td></tr>}
        </tbody>
      </table>
      {confirm.node}
    </Panel>
  );
}

/* ---- Settings ------------------------------------------------------------ */
function Settings({ canConfig }: { canConfig: boolean }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({});
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  useEffect(() => { api.jobSettings().then(setF).catch((e: any) => setErr(e.message)); }, []);
  async function save() {
    try { const saved = await api.jobSaveSettings(f); setF(saved); setFlash('Saved.'); } catch (e: any) { setErr(e.message); }
  }
  return (
    <Panel title="Job costing settings" blurb="The thresholds that decide which jobs show amber and red, what a purchase order does when it would take a job over its budget, and how long a job has to be untouched before the cleanse offers to archive it.">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      <div className="lg-flex lg-col lg-gap-3 lg-job-costing-workspace__settings-box">
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1">
            <label className="lg-label">Amber at</label>
            <input type="number" step="0.1" className="lg-input" value={f.amberAtPercent ?? ''} onChange={(e) => setF({ ...f, amberAtPercent: e.target.value })} />
            <div className="lg-hint">Per cent of the budget used, counting committed money.</div>
          </div>
          <div className="lg-flex-1">
            <label className="lg-label">Red at</label>
            <input type="number" step="0.1" className="lg-input" value={f.redAtPercent ?? ''} onChange={(e) => setF({ ...f, redAtPercent: e.target.value })} />
            <div className="lg-hint">Red cannot come before amber: a job cannot be over budget before it is nearly over budget.</div>
          </div>
        </div>
        <label className="lg-hint lg-flex lg-items-center lg-gap-2">
          <input type="checkbox" checked={f.warnOverJobBudget !== false} onChange={(e) => setF({ ...f, warnOverJobBudget: e.target.checked })} />
          Warn an approver when a purchase order would take a job over its budget
        </label>
        <label className="lg-hint lg-flex lg-items-center lg-gap-2">
          <input type="checkbox" checked={f.blockOverJobBudget === true} onChange={(e) => setF({ ...f, blockOverJobBudget: e.target.checked })} />
          And refuse the approval rather than warning
        </label>
        {/* WP03.01: job costing kept for capital works only. */}
        <label className="lg-hint lg-flex lg-items-center lg-gap-2">
          <input type="checkbox" checked={f.capitalOnly === true} onChange={(e) => setF({ ...f, capitalOnly: e.target.checked })} />
          Keep job costing for capital works only: new jobs must be of a capital job type, and operating costs are coded to the ledger and cost centre
        </label>
        <div className="lg-hint">
          A warning by default, because a works manager committing the last of a budget on purpose is the ordinary end of a
          financial year. A job with no budget is never warned about: it cannot be exceeded, and warning about it would teach
          approvers to dismiss this.
        </div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-flex-1">
            <label className="lg-label">Default margin on private works</label>
            <input type="number" step="0.01" className="lg-input" value={f.defaultMarginPercent ?? ''} onChange={(e) => setF({ ...f, defaultMarginPercent: e.target.value })} />
          </div>
          <div className="lg-flex-1">
            <label className="lg-label">Offer to archive after</label>
            <input type="number" className="lg-input" value={f.archiveAfterMonths ?? ''} onChange={(e) => setF({ ...f, archiveAfterMonths: e.target.value })} />
            <div className="lg-hint">Months with nothing posted.</div>
          </div>
        </div>
        {f.updatedAt && <div className="lg-hint">Last changed {fmtDateTime(f.updatedAt)}.</div>}
        {canConfig && <div>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save settings</button></div>}
      </div>
    </Panel>
  );
}

/* WF-G5: labour and plant costs posted to jobs in a period, by job, work order,
   project, cost centre or grant, with the file for finance. */
function LabourPlant() {
  const [by, setBy] = useState('job'); const [from, setFrom] = useState(''); const [to, setTo] = useState('');
  const [r, setR] = useState<any>(null); const [err, setErr] = useState<string | null>(null);
  const q = () => ({ by, ...(from ? { from } : {}), ...(to ? { to } : {}) });
  useEffect(() => { setErr(null); api.jobLabourPlant(q()).then(setR).catch((e: any) => setErr(e.message)); }, [by, from, to]);
  const download = async () => { try { const b = await fetchLabourPlantCsv(q()); const u = URL.createObjectURL(b); const a = document.createElement('a'); a.href = u; a.download = 'labour-and-plant-costs.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(u), 30000); } catch (e: any) { setErr(e.message); } };
  const LBL: Record<string, string> = { job: 'Job', work_order: 'Work order', project: 'Project', cost_centre: 'Cost centre', grant: 'Grant' };
  return (
    <div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-2 lg-items-end lg-wrap lg-mb-3">
        <label className="lg-label">Group by<select className="lg-input" value={by} onChange={(e) => setBy(e.target.value)}>{Object.entries(LBL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <label className="lg-label">From<DateInput type="date" className="lg-input" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="lg-label">To<DateInput type="date" className="lg-input" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <button type="button" className="lg-btn--ghost" onClick={download}>File for finance</button>
      </div>
      {r && <table className="lg-table"><thead><tr>{[LBL[r.by], 'Jobs', 'Labour hours', 'Labour cost', 'Plant units', 'Plant cost', 'Total'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{r.rows.map((x: any) => <tr key={x.key || x.label}><td className="lg-job-costing-workspace__td">{x.label}</td><td className="lg-job-costing-workspace__td">{x.jobs}</td><td className="lg-job-costing-workspace__td">{x.labourHours}</td><td className="lg-job-costing-workspace__td">{fmtMoney(x.labour)}</td><td className="lg-job-costing-workspace__td">{x.plantUnits}</td><td className="lg-job-costing-workspace__td">{fmtMoney(x.plant)}</td><td className="lg-job-costing-workspace__td">{fmtMoney(x.total)}</td></tr>)}
          {!r.rows.length && <tr><td className="lg-job-costing-workspace__td" colSpan={7}>No labour or plant has been posted to jobs in this period.</td></tr>}
          {r.rows.length > 0 && <tr><td className="lg-fw-700 lg-job-costing-workspace__td">Total</td><td className="lg-job-costing-workspace__td"></td><td className="lg-fw-700 lg-job-costing-workspace__td">{r.totals.labourHours}</td><td className="lg-fw-700 lg-job-costing-workspace__td">{fmtMoney(r.totals.labour)}</td><td className="lg-fw-700 lg-job-costing-workspace__td">{r.totals.plantUnits}</td><td className="lg-fw-700 lg-job-costing-workspace__td">{fmtMoney(r.totals.plant)}</td><td className="lg-fw-700 lg-job-costing-workspace__td">{fmtMoney(r.totals.total)}</td></tr>}</tbody></table>}
    </div>
  );
}

/* WP12.11, WP12.12: routine work raised on a schedule, each occurrence once. */
function RecurringWork({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null); const [ok, setOk] = useState<string | null>(null);
  const [f, setF] = useState<any>(null); const [occ, setOcc] = useState<{ id: string; rows: any[] } | null>(null);
  const load = () => api.jobRecurring().then(setRows).catch((e: any) => setErr(e.message));
  useEffect(() => { load(); }, []);
  const act = async (fn: () => Promise<any>, msg: (r: any) => string) => { setErr(null); setOk(null); try { const r = await fn(); setOk(msg(r)); load(); return r; } catch (e: any) { setErr(e.message); return null; } };
  const FREQ: Record<string, string> = { weekly: 'Weekly', fortnightly: 'Fortnightly', monthly: 'Monthly', quarterly: 'Quarterly', half_yearly: 'Half yearly', annually: 'Annually', days: 'Every so many days' };
  return (
    <div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {ok && <div className="lg-banner lg-mb-2" role="status">{ok}</div>}
      <p className="lg-text-muted lg-fs-md lg-mt-0">Routine work such as mowing, annual services and scheduled inspections. Each occurrence is raised as its own job (or a work order under a standing job) the set number of days before it falls due, once, on the nightly pass or when you raise them now.</p>
      <div className="lg-flex lg-gap-2 lg-mb-2">
        {canEdit && <button type="button" className="lg-btn--ghost" onClick={() => setF({ frequency: 'fortnightly', leadDays: 7, durationDays: 0, nextDue: '' })}>New schedule</button>}
        {canEdit && <button type="button" className="lg-btn--ghost" onClick={() => act(() => api.jobGenerateRecurring({}), (r) => `${r.raised.length} occurrence(s) raised.`)}>Raise what is due now</button>}
      </div>
      {f && <div className="lg-flex lg-gap-2 lg-items-end lg-wrap lg-mb-3">
        <label className="lg-label">Name<input className="lg-input lg-job-costing-workspace__input-i6" value={f.name || ''} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        <label className="lg-label">How often<select className="lg-input" value={f.frequency} onChange={(e) => setF({ ...f, frequency: e.target.value })}>{Object.entries(FREQ).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        {f.frequency === 'days' && <label className="lg-label">Every (days)<input type="number" className="lg-input lg-job-costing-workspace__recurring-work-input" value={f.intervalDays || ''} onChange={(e) => setF({ ...f, intervalDays: e.target.value })} /></label>}
        <label className="lg-label">Next due<DateInput type="date" className="lg-input" value={f.nextDue || ''} onChange={(e) => setF({ ...f, nextDue: e.target.value })} /></label>
        <label className="lg-label">Raise days ahead<input type="number" className="lg-input lg-job-costing-workspace__recurring-work-input" value={f.leadDays} onChange={(e) => setF({ ...f, leadDays: e.target.value })} /></label>
        <label className="lg-label">Days to complete<input type="number" className="lg-input lg-job-costing-workspace__recurring-work-input" value={f.durationDays} onChange={(e) => setF({ ...f, durationDays: e.target.value })} /></label>
        <label className="lg-label">Crew or officer<input className="lg-input" value={f.assignedTo || ''} onChange={(e) => setF({ ...f, assignedTo: e.target.value })} /></label>
        <label className="lg-label">Ends on<DateInput type="date" className="lg-input" value={f.endsOn || ''} onChange={(e) => setF({ ...f, endsOn: e.target.value })} /></label>
        <label className="lg-label">What is done<input className="lg-input lg-job-costing-workspace__input-i6" value={f.description || ''} onChange={(e) => setF({ ...f, description: e.target.value })} /></label>
        <button type="button" className="lg-btn" onClick={async () => { if (await act(() => api.jobSaveRecurring(f), () => 'Schedule saved.')) setF(null); }}>Save</button>
        <button type="button" className="lg-btn--ghost" onClick={() => setF(null)}>Cancel</button>
      </div>}
      <table className="lg-table"><thead><tr>{['Routine work', 'How often', 'Next due', 'Ahead', 'Crew', 'Under', 'Raised', 'Status', ''].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id}><td className="lg-job-costing-workspace__td">{r.name}</td><td className="lg-job-costing-workspace__td">{r.frequency === 'days' ? `Every ${r.intervalDays} days` : FREQ[r.frequency]}</td><td className="lg-job-costing-workspace__td">{fmtDate(r.nextDue)}</td><td className="lg-job-costing-workspace__td">{r.leadDays} days</td><td className="lg-job-costing-workspace__td">{r.assignedTo || ''}</td><td className="lg-job-costing-workspace__td">{r.parentJobNumber || ''}</td>
          <td className="lg-job-costing-workspace__td"><button type="button" className="lg-text-brand lg-pointer lg-p-0 lg-job-costing-workspace__recurring-work-btn" onClick={async () => setOcc({ id: r.id, rows: await api.jobRecurringOccurrences(r.id) })}>{r.raised}</button></td>
          <td className="lg-job-costing-workspace__td">{r.isActive ? 'Active' : 'Paused'}</td>
          <td className="lg-job-costing-workspace__td">{canEdit && <><button type="button" className="lg-btn--ghost" onClick={() => setF({ ...r })}>Edit</button>{' '}<button type="button" className="lg-btn--ghost" onClick={() => act(() => api.jobRecurringActive(r.id, !r.isActive), () => r.isActive ? 'Paused.' : 'Resumed.')}>{r.isActive ? 'Pause' : 'Resume'}</button></>}</td></tr>)}
          {!rows.length && <tr><td className="lg-job-costing-workspace__td" colSpan={9}>No recurring work yet.</td></tr>}</tbody></table>
      {occ && <table className="lg-table lg-mt-3"><thead><tr>{['Due', 'Job', 'Status', 'Raised'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{occ.rows.map((o: any) => <tr key={o.dueDate}><td className="lg-job-costing-workspace__td">{fmtDate(o.dueDate)}</td><td className="lg-job-costing-workspace__td">{o.jobNumber} {o.name}</td><td className="lg-job-costing-workspace__td">{o.status}</td><td className="lg-job-costing-workspace__td">{fmtDateTime(o.raisedAt)}</td></tr>)}</tbody></table>}
    </div>
  );
}

/* WP12.10: the coding a job raised from a request gets, from the request's
   type, the asset's class or the locality. */
function CodingRules({ canConfig }: { canConfig: boolean }) {
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null); const [ok, setOk] = useState<string | null>(null);
  const [types, setTypes] = useState<any[]>([]); const [classes, setClasses] = useState<any[]>([]); const [jts, setJts] = useState<any[]>([]); const [ccs, setCcs] = useState<any[]>([]);
  const [f, setF] = useState<any>(null);
  const load = () => api.jobCodingRules().then(setRows).catch((e: any) => setErr(e.message));
  useEffect(() => { load(); api.srTypes().then(setTypes).catch(() => undefined); api.astClasses().then(setClasses).catch(() => undefined); api.jobTypes().then(setJts).catch(() => undefined); api.jobCostCentres().then(setCcs).catch(() => undefined); }, []);
  const save = async () => { setErr(null); setOk(null); try { await api.jobSaveCodingRule(f); setOk('Rule saved.'); setF(null); load(); } catch (e: any) { setErr(e.message); } };
  return (
    <div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {ok && <div className="lg-banner lg-mb-2" role="status">{ok}</div>}
      <p className="lg-text-muted lg-fs-md lg-mt-0">When a job is raised from a request, or by the CAR system, without coding of its own, the most specific rule that matches is used: the more conditions a rule names, the more specific it is, then the lower priority number.</p>
      {canConfig && !f && <button type="button" className="lg-btn--ghost lg-mb-2" onClick={() => setF({ priority: 100 })}>New rule</button>}
      {f && <div className="lg-flex lg-gap-2 lg-items-end lg-wrap lg-mb-3">
        <label className="lg-label">Name<input className="lg-input" value={f.name || ''} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        <label className="lg-label">Request type<select className="lg-input" value={f.requestTypeId || ''} onChange={(e) => setF({ ...f, requestTypeId: e.target.value || null })}><option value="">Any</option>{types.map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
        <label className="lg-label">Asset class<select className="lg-input" value={f.assetClassId || ''} onChange={(e) => setF({ ...f, assetClassId: e.target.value || null })}><option value="">Any</option>{classes.map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
        <label className="lg-label">Locality<input className="lg-input" value={f.locality || ''} onChange={(e) => setF({ ...f, locality: e.target.value })} /></label>
        <label className="lg-label">Job type<select className="lg-input" value={f.jobTypeId || ''} onChange={(e) => setF({ ...f, jobTypeId: e.target.value || null })}><option value="">None</option>{jts.map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
        <label className="lg-label">Cost centre<select className="lg-input" value={f.costCentreId || ''} onChange={(e) => setF({ ...f, costCentreId: e.target.value || null })}><option value="">None</option>{ccs.map((t: any) => <option key={t.id} value={t.id}>{t.code} {t.name}</option>)}</select></label>
        <label className="lg-label">Priority<input type="number" className="lg-input lg-job-costing-workspace__recurring-work-input" value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })} /></label>
        <button type="button" className="lg-btn" onClick={save}>Save</button><button type="button" className="lg-btn--ghost" onClick={() => setF(null)}>Cancel</button>
      </div>}
      <table className="lg-table"><thead><tr>{['Rule', 'Request type', 'Asset class', 'Locality', 'Job type', 'Cost centre', 'Under', 'Priority', ''].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id}><td className="lg-job-costing-workspace__td">{r.name}{r.isActive ? '' : ' (off)'}</td><td className="lg-job-costing-workspace__td">{r.requestType || ''}</td><td className="lg-job-costing-workspace__td">{r.assetClass || ''}</td><td className="lg-job-costing-workspace__td">{r.locality || ''}</td><td className="lg-job-costing-workspace__td">{r.jobType || ''}</td><td className="lg-job-costing-workspace__td">{r.costCentre || ''}</td><td className="lg-job-costing-workspace__td">{r.parentJobNumber || ''}</td><td className="lg-job-costing-workspace__td">{r.priority}</td>
          <td className="lg-job-costing-workspace__td">{canConfig && <button type="button" className="lg-btn--ghost" onClick={() => setF({ ...r })}>Edit</button>}</td></tr>)}
          {!rows.length && <tr><td className="lg-job-costing-workspace__td" colSpan={9}>No coding rules yet.</td></tr>}</tbody></table>
    </div>
  );
}
