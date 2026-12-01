import { useEffect, useId, useState } from 'react';
import { Drawer } from './Drawer';
import { api } from './api';
import { useDialog, useDialogForm, useConfirm, RequiredMark } from './Dialog';
import { MUT, fmtDate, fmtDateTime, fmtMoney, useFlash, StatusChip, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { Panel } from './RatesFunctions';
import { Explainer } from './ScreenTabs';
import { DataGrid, emptyState, type GridCol } from './DataGrid';
import { KpiTiles, DashCard } from './DashKit';
import { CappedRegisterNotice, countRead, countUnavailable, isCapped, COUNT_UNREAD, type CountState } from './CappedRegisterNotice';
import { DateInput } from './DateInput';
import './styles/screens/batch1.css';

/* =============================================================================
 * CONTRACT MANAGEMENT — the staff screens.
 *
 * The register was already here: a council must publish its contracts at or
 * above the GIPA threshold, and Procurement → Contracts Register answers that
 * one obligation. This is everything else, and there is ONE contract record
 * behind both screens, because publishing a register and managing a contract are
 * two different jobs over the same agreement.
 *
 * FIVE THINGS ARE DELIBERATE AND WORTH SAYING ONCE.
 *
 * 1. THE AWARDED VALUE IS NEVER EDITED. It is the number every variation is
 *    measured from. A change after award is a VARIATION, and the current value
 *    is the original plus approved variations, computed rather than typed. So
 *    "what did it start at, what is it now, who approved the difference" are
 *    three answerable questions instead of one field that lost two of them.
 *
 * 2. A VARIATION GOES THROUGH THE ORDINARY APPROVAL INBOX, routed up the
 *    reporting line on the CONTRACT'S NEW TOTAL rather than on the variation's
 *    own value, because the delegation question is about the size of the thing
 *    the council ends up committed to.
 *
 * 3. AN EXPIRED COMPLIANCE DOCUMENT IS A REFUSAL, OR A NAMED WARNING. Which one
 *    is the council's own setting. What is NOT optional is that a certificate
 *    nobody ever supplied counts as missing, which is only computable because
 *    the council keeps a list of what every contractor must hold.
 *
 * 4. CLOSURE REFUSES WITH EVERY REASON AT ONCE. A retention still held, a
 *    milestone still pending, a performance score never recorded: all of them
 *    named together, because a closure that fails six times with one reason each
 *    is six trips to find out what the product already knew.
 *
 * 5. A PERFORMANCE COMMENT IS NOT SENT TO A SCREEN THAT MAY NOT SHOW IT. The
 *    service strips it, so it is not in the response and not in the browser's
 *    network log either.
 * ===========================================================================*/

export const CONTRACT_TABS = [
  { key: 'dashboard', label: 'Dashboard' },
  { key: 'register', label: 'Register' },
  { key: 'variations', label: 'Variations' },
  { key: 'milestones', label: 'Milestones and Reviews' },
  { key: 'securities', label: 'Retentions and Guarantees' },
  { key: 'compliance', label: 'Contractor Compliance' },
  { key: 'performance', label: 'Contractor Performance' },
  { key: 'lessons', label: 'Lessons Learned' },
  { key: 'types', label: 'Contract Types and Checklists' },
  { key: 'settings', label: 'Contract Management Settings' },
];


const STAGE: Record<string, { c: string; l: string }> = {
  draft: { c: MUT, l: 'Draft' },
  planning: { c: MUT, l: 'Being planned' },
  out_to_market: { c: 'var(--lg-warning)', l: 'Out to market' },
  evaluating: { c: 'var(--lg-warning)', l: 'Being evaluated' },
  awarded: { c: 'var(--lg-success)', l: 'Awarded' },
  executed: { c: 'var(--lg-success)', l: 'Executed' },
  in_delivery: { c: 'var(--lg-success)', l: 'In delivery' },
  practical_completion: { c: 'var(--lg-success)', l: 'Practical completion' },
  closed: { c: MUT, l: 'Closed' },
  abandoned: { c: 'var(--lg-red-550)', l: 'Abandoned' },
};
const VAR_STATE: Record<string, { c: string; l: string }> = {
  draft: { c: MUT, l: 'Draft' },
  submitted: { c: 'var(--lg-warning)', l: 'Waiting on a decision' },
  approved: { c: 'var(--lg-success)', l: 'Approved' },
  declined: { c: 'var(--lg-red-550)', l: 'Declined' },
  withdrawn: { c: MUT, l: 'Withdrawn' },
};
const MILESTONE_STATE: Record<string, { c: string; l: string }> = {
  pending: { c: 'var(--lg-warning)', l: 'Pending' }, met: { c: 'var(--lg-success)', l: 'Met' },
  missed: { c: 'var(--lg-red-550)', l: 'Missed' }, waived: { c: MUT, l: 'Waived' },
  cancelled: { c: MUT, l: 'Cancelled' },
};
const MILESTONE_KINDS: Array<[string, string]> = [
  ['milestone', 'Milestone'], ['payment', 'Payment milestone'], ['review', 'Review'],
  ['deliverable', 'Deliverable'], ['notification', 'Date the council must write by'],
];
const VARIATION_KINDS: Array<[string, string]> = [
  ['scope', 'Scope'], ['cost', 'Cost'], ['time', 'Time'], ['milestone', 'Milestone'],
  ['omission', 'Omission'], ['other', 'Other'],
];
const SECURITY_KINDS: Array<[string, string]> = [
  ['retention', 'Retention withheld'], ['bank_guarantee', 'Bank guarantee'],
  ['security_deposit', 'Security deposit'], ['insurance_bond', 'Insurance bond'], ['cash_bond', 'Cash bond'],
];
const COMM_KINDS: Array<[string, string]> = [
  ['call', 'Phone call'], ['email', 'Email'], ['meeting', 'Meeting'], ['site', 'Site discussion'],
  ['letter', 'Letter'], ['notice', 'Non-compliance notice'], ['note', 'Note'],
];
const LESSON_CATEGORIES: Array<[string, string]> = [
  ['procurement', 'Procurement'], ['scope', 'Scope'], ['delivery', 'Delivery'], ['cost', 'Cost'],
  ['time', 'Time'], ['safety', 'Safety'], ['contractor', 'The contractor'], ['records', 'Records'],
  ['other', 'Other'],
];
const STAGES: Array<[string, string]> = Object.entries(STAGE).map(([k, v]) => [k, v.l]);

function chip(map: Record<string, { c: string; l: string }>, v: string) {
  const s = map[v] || { c: MUT, l: String(v || '').replace(/_/g, ' ') };
  return <StatusChip label={s.l} color={s.c} />;
}
const label = (pairs: Array<[string, string]>, v: string) =>
  (pairs.find((p) => p[0] === v) || [v, String(v || '').replace(/_/g, ' ')])[1];
const today = () => new Date().toISOString().slice(0, 10);
const signed = (v: any) => `${Number(v) > 0 ? '+' : ''}${fmtMoney(v)}`;

export function ContractsWorkspace({ tab = 'dashboard', canEdit = true, canVary = true, canPerformance = true, canConfig = true, onNavTab }:
{ tab?: string; canEdit?: boolean; canVary?: boolean; canPerformance?: boolean; canConfig?: boolean; onNavTab?: (k: string) => void }) {
  const [t, setT] = useState(tab);
  useEffect(() => setT(tab), [tab]);
  const go = (k: string) => { setT(k); onNavTab?.(k); };
  const heading = CONTRACT_TABS.find((x) => x.key === t)?.label || 'Contract Management';
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Contract Management', heading)} />
      <div className="lg-p-5">
        {t === 'dashboard' && <Dashboard go={go} />}
        {t === 'register' && <Register canEdit={canEdit} canVary={canVary} canPerformance={canPerformance} />}
        {t === 'variations' && <Variations canEdit={canEdit} canVary={canVary} />}
        {t === 'milestones' && <Milestones canEdit={canEdit} />}
        {t === 'securities' && <Securities canVary={canVary} />}
        {t === 'compliance' && <Compliance canEdit={canEdit} />}
        {t === 'performance' && <Performance canPerformance={canPerformance} />}
        {t === 'lessons' && <Lessons canEdit={canEdit} />}
        {t === 'types' && <Types canConfig={canConfig} />}
        {t === 'settings' && <Settings canConfig={canConfig} />}
      </div>
    </div>
  );
}

/* ---- Shared chrome ------------------------------------------------------- */
function Section({ title, children }: { title: string; children: any }) {
  return (
    <div className="lg-mb-5">
      <div className="lg-fw-700 lg-text-brand lg-fs-md lg-contracts-workspace__box-spaced">{title}</div>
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

/* ---- Dashboard ----------------------------------------------------------- */
function Dashboard({ go }: { go: (t: string) => void }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.conDashboard().then((r) => { setD(r); setErr(null); }).catch((e: any) => { setD(null); setErr(e?.message || String(e)); }); }, []);
  return (
    <Panel title="Contract Management" blurb="What the council is committed to, what it is holding, and what falls due next. The contracts here are the same records the statutory register publishes: this screen is about managing them, where the register is about disclosing them.">
      {err && <div className="lg-err" role="alert">The contracts summary could not be loaded, so no figures are shown. {err}</div>}
      {!d ? (err ? null : <div className="lg-empty">Loading…</div>) : (
        <div className="lg-flex lg-col lg-gap-4">
          {/* THE ONE THAT RENEWS A CONTRACT BY ITSELF, FIRST. */}
          {d.milestonesOverdue > 0 && (
            <div className="lg-err" role="alert">
              <strong>{d.milestonesOverdue} contract milestone or notice date has passed without being dealt with.</strong>{' '}
              A date by which the council had to write to a contractor is the expensive kind: a term requiring notice
              either way renews itself when nobody writes, and the council then cannot go to market.{' '}
              <button className="lg-btn--sm lg-ml-2" onClick={() => go('milestones')}>Open the milestones</button>
            </div>
          )}
          {d.contractorsNotCompliant > 0 && (
            <div className="lg-err" role="alert">
              <strong>{d.contractorsNotCompliant} engaged contractor is not compliant.</strong>{' '}
              An expired certificate of currency means a contractor who may not be on site, and a certificate never
              supplied at all looks like nothing is wrong until somebody checks.{' '}
              <button className="lg-btn--sm lg-ml-2" onClick={() => go('compliance')}>Open the compliance register</button>
            </div>
          )}
          {d.securitiesOverdue > 0 && (
            <div className="lg-err lg-contracts-workspace__box-bg-amber-50-orange-750" role="alert">
              {d.securitiesOverdue} retention or guarantee is past the date the council had to release it. Nothing goes
              wrong when this is missed except to the contractor whose money or bank facility the council is still
              holding.{' '}
              <button className="lg-btn--sm lg-ml-2" onClick={() => go('securities')}>Open what is held</button>
            </div>
          )}
          <KpiTiles items={[
            { label: 'Contracts being managed', value: d.open, context: fmtMoney(d.openValue), onClick: () => go('register') },
            { label: 'Mine', value: d.mine, context: 'where the contract names me as its owner', onClick: () => go('register') },
            { label: 'Ending inside the notice period', value: d.expiring, severity: d.expiring > 0 ? 'warn' : 'good', context: `${d.noticeDays} days`, onClick: () => go('register') },
            { label: 'Variations waiting on a decision', value: d.variationsPending, context: signed(d.variationsPendingValue), severity: d.variationsPending > 0 ? 'warn' : 'good', onClick: () => go('variations') },
            { label: 'Milestones due or overdue', value: d.milestonesDue, severity: d.milestonesOverdue > 0 ? 'crit' : (d.milestonesDue > 0 ? 'warn' : 'good'), onClick: () => go('milestones') },
            { label: 'Held in retentions and guarantees', value: fmtMoney(d.securityHeldValue), context: `${d.securitiesHeld} due for release soon`, severity: d.securitiesOverdue > 0 ? 'crit' : 'info', onClick: () => go('securities') },
            { label: 'Contractors not compliant', value: d.contractorsNotCompliant, context: `${d.contractorsExpiringSoon} expiring soon`, severity: d.contractorsNotCompliant > 0 ? 'crit' : 'good', onClick: () => go('compliance') },
            { label: 'Non-compliance notices open', value: d.openNotices, context: d.noticesOverdue ? `${d.noticesOverdue} past the response date` : 'none overdue', severity: d.noticesOverdue > 0 ? 'crit' : (d.openNotices > 0 ? 'warn' : 'good'), onClick: () => go('register') },
          ]} />
          {(d.noOwner > 0 || d.noType > 0) && (
            <div className="lg-hint">
              {d.noOwner > 0 && <>{d.noOwner} open contract{d.noOwner === 1 ? '' : 's'} name{d.noOwner === 1 ? 's' : ''} no owner, so every notification about {d.noOwner === 1 ? 'it' : 'them'} has nowhere to go. </>}
              {d.noType > 0 && <>{d.noType} open contract{d.noType === 1 ? '' : 's'} {d.noType === 1 ? 'has' : 'have'} no type, so nothing says what had to be true before execution and nothing stops {d.noType === 1 ? 'it' : 'them'} being closed with a retention still held.</>}
            </div>
          )}
          <DashCard title="My contracts" sub="where the record names me as the contract owner">
            <table className="lg-w-full lg-collapse">
              <thead><tr>
                <th className="lg-th--last">Reference</th><th className="lg-th--last">Contract</th><th className="lg-th--last">Contractor</th>
                <th className="lg-text-right lg-th--last lg-contracts-workspace__head-align-left">Value</th><th className="lg-th--last">Ends</th><th className="lg-th--last">Stage</th>
              </tr></thead>
              <tbody>
                {(d.mineList || []).map((r: any) => (
                  <tr key={r.id}>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{r.contractNumber}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{r.title}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{r.contractor || ''}</td>
                    <td className="lg-fs-base lg-text-right lg-tabular lg-contracts-workspace__cell-rule-bottom-padded">{fmtMoney(r.currentValue)}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{r.endDate ? fmtDate(r.endDate) : <span className="lg-empty">no end date</span>}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{chip(STAGE, r.procurementStatus)}</td>
                  </tr>
                ))}
                {!(d.mineList || []).length && <tr><td colSpan={6} className="lg-empty">No contract names you as its owner. A contract owner is one officer accountable for it, set on the contract record, and it is who every notification in this module goes to.</td></tr>}
              </tbody>
            </table>
          </DashCard>
          <DashCard title="Next sixty days" sub="milestones, reviews and dates the council has to write by">
            <table className="lg-w-full lg-collapse">
              <thead><tr>
                <th className="lg-th--last">Due</th><th className="lg-th--last">Kind</th><th className="lg-th--last">What</th>
                <th className="lg-th--last">Contract</th><th className="lg-th--last">Owner</th><th className="lg-text-right lg-th--last lg-contracts-workspace__head-align-left">Value</th>
              </tr></thead>
              <tbody>
                {(d.milestoneList || []).map((m: any) => (
                  <tr key={m.id} className={`${((Number(m.daysToDue) < 0)) ? 'lg-contracts-workspace__tr-i7--v1a' : ''}`}>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{fmtDate(m.dueDate)}{Number(m.daysToDue) < 0 ? ` (${Math.abs(Number(m.daysToDue))} days ago)` : ''}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{label(MILESTONE_KINDS, m.kind)}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{m.name}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{m.contractNumber} {m.contractTitle}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{m.ownerName || <span className="lg-empty">nobody</span>}</td>
                    <td className="lg-fs-base lg-text-right lg-tabular lg-contracts-workspace__cell-rule-bottom-padded">{m.value == null ? '' : fmtMoney(m.value)}</td>
                  </tr>
                ))}
                {!(d.milestoneList || []).length && <tr><td colSpan={6} className="lg-empty">Nothing falls due in the next sixty days. A milestone appears here once it has a due date on it, which is set on the contract.</td></tr>}
              </tbody>
            </table>
          </DashCard>
        </div>
      )}
    </Panel>
  );
}

/* ---- The register -------------------------------------------------------- */
function Register({ canEdit, canVary, canPerformance }: { canEdit: boolean; canVary: boolean; canPerformance: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [types, setTypes] = useState<any[]>([]);
  const [q, setQ] = useState('');
  const [typeId, setTypeId] = useState('');
  const [stage, setStage] = useState('');
  const [mine, setMine] = useState(false);
  const [expiring, setExpiring] = useState(false);
  const [includeClosed, setIncludeClosed] = useState(false);
  const [open, setOpen] = useState<any | null>(null);
  const [edit, setEdit] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [count, setCount] = useState<CountState<{ totalValue: number; active: number; closed: number }>>(null);
  const load = () => {
    api.conList({ q, typeId, procurementStatus: stage, mine, includeClosed, expiringDays: expiring ? 120 : undefined })
      .then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e.message); });
    api.conCount({ typeId, includeClosed }).then(setCount).catch(() => setCount(countUnavailable()));
  };
  useEffect(() => { load(); }, [q, typeId, stage, mine, expiring, includeClosed]);
  useEffect(() => { api.conTypes().then(setTypes).catch(() => setTypes([])); }, []);
  const read = countRead(count);
  const openDrawer = (id: string) => api.conGet(id).then(setOpen).catch((e: any) => setErr(e.message));
  const cols: GridCol[] = [
    { key: 'contractNumber', label: 'Reference' },
    { key: 'title', label: 'Contract' },
    { key: 'typeName', label: 'Type', render: (r) => (r.typeName || <span className="lg-empty">not classified</span>) },
    { key: 'contractor', label: 'Contractor' },
    { key: 'value', label: 'Awarded', align: 'right', render: (r) => fmtMoney(r.value) },
    { key: 'currentValue', label: 'Current value', align: 'right',
      render: (r) => (<>{fmtMoney(r.currentValue)}{r.variationCount ? <span className="lg-hint lg-block" >{r.variationCount} variation{r.variationCount === 1 ? '' : 's'}</span> : null}</>) },
    { key: 'startDate', label: 'Starts', defaultHidden: true, render: (r) => (r.startDate ? fmtDate(r.startDate) : '') },
    { key: 'endDate', label: 'Ends', render: (r) => (r.endDate
      ? <>{fmtDate(r.endDate)}{r.daysToEnd != null && Number(r.daysToEnd) >= 0 && Number(r.daysToEnd) <= 120
          ? <span className="lg-hint lg-block" >{Number(r.daysToEnd)} days</span> : null}</>
      : <span className="lg-empty">no end date</span>) },
    { key: 'ownerName', label: 'Owner', render: (r) => (r.ownerDisplayName || r.ownerName || <span className="lg-empty">nobody</span>) },
    { key: 'jobNumber', label: 'Job', defaultHidden: true },
    { key: 'grantReference', label: 'Grant', defaultHidden: true },
    { key: 'securityHeldValue', label: 'Held', align: 'right', render: (r) => (Number(r.securitiesHeld) ? fmtMoney(r.securityHeldValue) : '') },
    { key: 'flags', label: 'Attention', render: (r) => (
      <>
        {Number(r.variationsPending) > 0 && <StatusChip label={`${r.variationsPending} variation waiting`} color="var(--lg-warning)" />}
        {Number(r.milestonesOverdue) > 0 && <StatusChip label={`${r.milestonesOverdue} milestone overdue`} color="var(--lg-red-550)" />}
        {Number(r.noticesOpen) > 0 && <StatusChip label={`${r.noticesOpen} notice open`} color="var(--lg-red-550)" />}
      </>) },
    { key: 'procurementStatus', label: 'Stage', render: (r) => chip(STAGE, r.procurementStatus) },
  ];
  return (
    <Panel title="The contracts register" blurb="Every contract the council is managing. These are the same records the statutory contracts register publishes under GIPA: one contract, two screens, because disclosing a contract once a year and managing it every week are different jobs. The awarded value never changes; the current value is it plus every approved variation.">
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-3 lg-mb-3 lg-items-end lg-wrap">
        <div className="lg-flex-1 lg-contracts-workspace__div-i2"><label className="lg-label">Search</label><input className="lg-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Contract number, title, contractor or project code" /></div>
        <div><label className="lg-label">Type</label><select className="lg-input" value={typeId} onChange={(e) => setTypeId(e.target.value)}><option value="">Every type</option>{types.map((t) => <option key={t.id} value={t.id}>{t.code} {t.name}</option>)}</select></div>
        <div><label className="lg-label">Stage</label><select className="lg-input" value={stage} onChange={(e) => setStage(e.target.value)}><option value="">Any stage</option>{STAGES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
        <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-pb-2" >
          <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> Mine only
        </label>
        <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-pb-2" >
          <input type="checkbox" checked={expiring} onChange={(e) => setExpiring(e.target.checked)} /> Ending within 120 days
        </label>
        <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-pb-2" >
          <input type="checkbox" checked={includeClosed} onChange={(e) => setIncludeClosed(e.target.checked)} /> Include closed
        </label>
        <a className="lg-btn--ghost lg-contracts-workspace__link-plain" href={api.conRegisterCsvUrl(includeClosed)}>Download the register</a>
      </div>
      {isCapped(count, rows.length) && (
        <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3 lg-fs-md lg-contracts-workspace__box-blue-750">
          <span>Matching: <b>{read ? read.total.toLocaleString('en-AU') : COUNT_UNREAD}</b></span>
          <span>Total value: <b>{read ? fmtMoney(read.totalValue) : COUNT_UNREAD}</b></span>
          <span>Closed: <b>{read ? read.closed : COUNT_UNREAD}</b></span>
        </div>
      )}
      <CappedRegisterNotice shown={rows.length} count={count} noun="contracts"
        advice={<>To find one contract, search by its number or the contractor's name — the search runs over the whole register rather than over the rows below.</>} />
      <DataGrid gridId="contracts-register" rows={rows} error={err} columns={cols}
        onRowClick={(r) => openDrawer(r.id)}
        onCreate={canEdit ? () => setEdit({ procurementStatus: 'draft', status: 'active' }) : undefined}
        createLabel="New contract"
        actions={[{ label: 'Open', onClick: (r) => openDrawer(r.id) }]}
        empty={emptyState('No contracts.', 'A contract needs a title, a contractor and a type. The type is what brings the planning checklist onto it, and the checklist is what says what has to be true before the contract is executed. Contracts a council is already part way through go in at the value they were AWARDED at, with their variations recorded as approved.')} />
      {open && <ContractDrawer contract={open} canEdit={canEdit} canVary={canVary} canPerformance={canPerformance}
        onClose={() => setOpen(null)}
        onChanged={() => { api.conGet(open.id).then(setOpen).catch(() => setOpen(null)); load(); }}
        onDone={(msg) => { setOpen(null); load(); setErr(null); window.setTimeout(() => undefined, 0); void msg; }}
        onEdit={() => setEdit(open)} />}
      {edit && <ContractEditor contract={edit} types={types} onClose={() => setEdit(null)}
        onSaved={(id) => { setEdit(null); load(); openDrawer(id); }} />}
    </Panel>
  );
}

function ContractDrawer({ contract, canEdit, canVary, canPerformance, onClose, onChanged, onDone, onEdit }:
{ contract: any; canEdit: boolean; canVary: boolean; canPerformance: boolean;
  onClose: () => void; onChanged: () => void; onDone: (msg: string) => void; onEdit: () => void }) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const { setFlash, flashRegion } = useFlash();
  const confirm = useConfirm();
  const [err, setErr] = useState<string | null>(null);
  const [variation, setVariation] = useState<any | null>(null);
  const [milestone, setMilestone] = useState<any | null>(null);
  const [security, setSecurity] = useState<any | null>(null);
  const [release, setRelease] = useState<any | null>(null);
  const [comm, setComm] = useState<any | null>(null);
  const [score, setScore] = useState<any | null>(null);
  const [lesson, setLesson] = useState<any | null>(null);
  const [doc, setDoc] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  const c = contract;
  const f = c.financials || {};
  const closed = !!c.closedAt;

  const tick = async (item: any) => {
    try { await api.conSaveChecklistItem({ id: item.id, isDone: !item.isDone }); onChanged(); }
    catch (e: any) { setErr(e.message); }
  };
  const submitVariation = async (v: any) => {
    const r = await confirm.ask({
      title: `Submit variation ${v.variationNumber} for approval?`,
      consequence: `It goes into the approvals inbox, routed up the reporting line to the first position whose delegation covers the contract's NEW total of ${fmtMoney(Number(f.currentValue || 0) + Number(v.valueChange || 0))}, not the variation's own ${fmtMoney(v.valueChange)}. The contract's value does not change until the decision comes back approved.`,
      confirmLabel: 'Submit it',
    });
    if (r === null) return;
    try {
      const me = await api.conMe();
      const res = await api.conSubmitVariation(v.id, { requesterEmployeeId: me?.employeeId || undefined });
      setFlash(`${v.variationNumber} submitted as ${res.approvalReference}, routed on ${fmtMoney(res.routedOn)}.`);
      onChanged();
    } catch (e: any) { setErr(e.message); }
  };
  const withdrawVariation = async (v: any) => {
    const r = await confirm.ask({
      title: `Withdraw variation ${v.variationNumber}?`,
      consequence: 'The approval is withdrawn from the Director\'s inbox and the variation is marked withdrawn with the reason on it. Nothing about the contract\'s value changes, because an unapproved variation never changed it.',
      confirmLabel: 'Withdraw it', danger: true, reason: { label: 'Why', required: true },
    });
    if (r === null) return;
    try { await api.conWithdrawVariation(v.id, { reason: r }); setFlash('Withdrawn.'); onChanged(); }
    catch (e: any) { setErr(e.message); }
  };
  const decideMilestone = async (m: any, state: string) => {
    const needsReason = state === 'waived' || state === 'cancelled';
    const r = await confirm.ask({
      title: `Mark "${m.name}" ${state}?`,
      consequence: state === 'met'
        ? (m.grantReference
          ? `Recorded as met today. This milestone is funded by ${m.grantReference}, so the council can now claim ${fmtMoney(m.value)} from the funding body, which is a separate act on this screen.`
          : 'Recorded as met today.')
        : state === 'missed'
          ? 'Recorded as MISSED, which is a fact about the contractor that the performance score and the next tender evaluation both read. Recording it as met-but-late would lose that.'
          : `Recorded as ${state}, with the reason on the record.`,
      confirmLabel: `Mark it ${state}`,
      danger: state === 'missed',
      ...(needsReason ? { reason: { label: 'Why', required: true } } : {}),
    });
    if (r === null) return;
    try {
      const res = await api.conDecideMilestone(m.id, { state, note: needsReason ? r : undefined });
      setFlash(res.claimable ? 'Met. It can now be claimed from the funding body.' : `Marked ${state}.`);
      onChanged();
    } catch (e: any) { setErr(e.message); }
  };
  const claim = async (m: any) => {
    const r = await confirm.ask({
      title: `Record a claim to the funding body for "${m.name}"?`,
      consequence: `Records that the council has claimed ${fmtMoney(m.value)} against ${m.grantReference}. This is the council's own claim OUT, not the contractor's claim in.`,
      confirmLabel: 'Record the claim',
    });
    if (r === null) return;
    try { const res = await api.conClaimMilestone(m.id, {}); setFlash(`Claim of ${fmtMoney(res.claimedAmount)} recorded.`); onChanged(); }
    catch (e: any) { setErr(e.message); }
  };
  const resolveNotice = async (m: any) => {
    const r = await confirm.ask({
      title: `Close out the notice "${m.subject}"?`,
      consequence: 'The notice stays on the record for ever; this records what the contractor did about it. The two are read together at the next tender.',
      confirmLabel: 'Close it out', reason: { label: 'What they did about it', required: true },
    });
    if (r === null) return;
    try { await api.conResolveCommunication(m.id, { note: r }); setFlash('Closed out.'); onChanged(); }
    catch (e: any) { setErr(e.message); }
  };
  const close = async (force: boolean) => {
    const r = await confirm.ask({
      title: force ? `Close ${c.contractNumber} over the outstanding items?` : `Close ${c.contractNumber}?`,
      consequence: force
        ? `There are ${c.closureBlockers.length} outstanding item(s). Closing over the top of them needs a reason on the record, because the record is what somebody reads when they find the retention still held.`
        : 'The contract is closed, every pending milestone is cancelled with a note, and the records officer is told the file can be archived. A closed contract is the record of what happened and is not edited afterwards.',
      confirmLabel: force ? 'Close it anyway' : 'Close the contract',
      danger: force,
      ...(force ? { reason: { label: 'Why it is being closed with items outstanding', required: true } } : {}),
    });
    if (r === null) return;
    setBusy(true);
    try {
      const res = await api.conClose(c.id, force ? { force: true, note: r } : {});
      onDone('closed');
      setFlash(`${c.contractNumber} closed. ${res.recordsNotice || ''}`);
      onChanged();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const renotify = async () => {
    try { const res = await api.conNotifyRecords(c.id); setFlash(res.message); onChanged(); }
    catch (e: any) { setErr(e.message); }
  };

  return (
    <div className="lg-overlay" onClick={onClose}>
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="lg-drawer lg-contracts-workspace__box-w1060-no-outline" onClick={(e) => e.stopPropagation()}>
        <div className="lg-drawer-head">
          <div>
            <div id={titleId}>{c.contractNumber} {c.title}</div>
            <div className="lg-fs-sm lg-fw-400 lg-contracts-workspace__box-faded">
              {c.creditorName || c.contractorName || 'contractor not recorded'}
              {c.typeName ? ` · ${c.typeName}` : ' · not classified'}
              {c.startDate ? ` · ${fmtDate(c.startDate)} to ${c.endDate ? fmtDate(c.endDate) : 'no end date'}` : ''}
              {closed ? ' · CLOSED' : ''}
            </div>
          </div>
          <button className="lg-close-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="lg-drawer-body">
          {flashRegion}
          {err && <div className="lg-err" role="alert">{err}</div>}
          {!!(c.compliance?.reasons || []).length && (
            <div className="lg-err" role="alert">
              <strong>{c.creditorName || 'This contractor'} is not compliant.</strong>{' '}
              {c.compliance.reasons.join('; ')}.{' '}
              {c.compliance.blocksOrders
                ? 'This council has set procurement to refuse an order against a contractor whose mandatory documents are not current.'
                : 'An order can still be raised, and the certificate should be chased before anybody is on site.'}
            </div>
          )}
          {!closed && c.planningOutstanding > 0 && (
            <div className="lg-err lg-contracts-workspace__box-bg-amber-50-orange-750" role="alert">
              {c.planningOutstanding} required planning item{c.planningOutstanding === 1 ? ' is' : 's are'} still
              outstanding on this contract.
            </div>
          )}
          <div className="lg-flex lg-gap-5 lg-wrap lg-mb-4 lg-items-baseline">
            <div>{chip(STAGE, c.procurementStatus)}</div>
            <div><div className="lg-hint">Awarded at</div><div className="lg-fs-xl lg-fw-700">{fmtMoney(f.originalValue)}</div></div>
            <div><div className="lg-hint">Approved variations</div><div className="lg-fs-xl lg-fw-700">{signed(f.approvedVariations)}</div></div>
            <div><div className="lg-hint">Current value</div><div className="lg-fs-xl lg-fw-700 lg-text-brand">{fmtMoney(f.currentValue)}</div></div>
            <div><div className="lg-hint">Invoiced</div><div className="lg-fs-xl lg-fw-700">{fmtMoney(f.invoiced)}</div></div>
            <div><div className="lg-hint">Remaining</div><div className={`lg-fs-xl lg-fw-700 ${(Number(f.remaining) < 0) ? 'lg-contracts-workspace__div-i3--v1a' : ''}`}>{fmtMoney(f.remaining)}</div></div>
            {c.ownerDisplayName || c.ownerName ? <div><div className="lg-hint">Owner</div><div>{c.ownerDisplayName || c.ownerName}</div></div> : null}
          </div>
          <div className="lg-flex lg-gap-2 lg-wrap lg-mb-4">
            {canEdit && !closed && <button className="lg-btn" onClick={onEdit}>Edit the contract</button>}
            {canEdit && !closed && <button className="lg-btn--ghost" onClick={() => setVariation({ contractId: c.id, kind: 'scope' })}>Draft a variation</button>}
            {canEdit && !closed && <button className="lg-btn--ghost" onClick={() => setMilestone({ contractId: c.id, kind: 'milestone' })}>Add a milestone</button>}
            {canEdit && !closed && <button className="lg-btn--ghost" onClick={() => setSecurity({ contractId: c.id, kind: 'retention' })}>Record a security held</button>}
            {canEdit && !closed && <button className="lg-btn--ghost" onClick={() => setComm({ contractId: c.id, kind: 'note', direction: 'out' })}>Log a communication</button>}
            {canEdit && !closed && c.creditorId && <button className="lg-btn--ghost" onClick={() => setDoc({ creditorId: c.creditorId, contractId: c.id })}>Log a certificate</button>}
            {canPerformance && <button className="lg-btn--ghost" onClick={() => setScore({ creditorId: c.creditorId, contractId: c.id, periodEnd: today() })}>Score the contractor</button>}
            {canEdit && <button className="lg-btn--ghost" onClick={() => setLesson({ contractId: c.id, contractTypeId: c.contractTypeId, category: 'delivery' })}>Record a lesson</button>}
            {canEdit && !closed && c.contractTypeId && <button className="lg-btn--ghost" onClick={async () => {
              try { const r = await api.conApplyChecklist(c.id); setFlash(r.added ? `${r.added} checklist item(s) brought onto the contract.` : 'The checklist is already on this contract.'); onChanged(); }
              catch (e: any) { setErr(e.message); }
            }}>Present the checklist</button>}
            <a className="lg-btn--ghost lg-contracts-workspace__link-plain" href={api.conSummaryUrl(c.id)}>Contract summary</a>
            {canEdit && !closed && c.canClose && <button className="lg-btn" disabled={busy} onClick={() => close(false)}>Close the contract</button>}
            {closed && !c.recordsNotifiedAt && <button className="lg-btn--ghost" onClick={renotify}>Tell the records officer</button>}
          </div>
          {!closed && !c.canClose && (c.closureBlockers || []).length > 0 && (
            <div className="lg-hint lg-mb-4" >
              <strong>This contract cannot be closed yet.</strong>
              <ul className="lg-contracts-workspace__list-spaced">{c.closureBlockers.map((b: string, i: number) => <li key={i}>{b}</li>)}</ul>
              {canEdit && <button className="lg-btn--sm" onClick={() => close(true)}>Close it anyway, with a reason</button>}
            </div>
          )}
          {closed && (
            <div className="lg-hint lg-mb-4" >
              Closed {fmtDateTime(c.closedAt)}{c.closedByName ? ` by ${c.closedByName}` : ''}.
              {c.closureNote ? ` ${c.closureNote}` : ''}
              {c.recordsNotifiedAt
                ? ` The records officer was told on ${fmtDate(c.recordsNotifiedAt)}.`
                : ' The records officer has NOT been told, so nobody is archiving the file.'}
            </div>
          )}

          <Section title="Financial position">
            <table className="lg-w-full lg-collapse">
              <tbody>
                {[
                  ['Awarded value', fmtMoney(f.originalValue), null],
                  ['Approved variations', `${signed(f.approvedVariations)} across ${f.approvedVariationCount} variation(s)`, null],
                  ['Current contract value', fmtMoney(f.currentValue), 'original plus approved variations, computed rather than typed'],
                  ...(f.pendingVariationCount ? [['Waiting on a decision', `${signed(f.pendingVariations)} across ${f.pendingVariationCount}, which would make it ${fmtMoney(f.valueIfPendingApproved)}`, 'the council is not committed to this yet']] : []),
                  ['Purchase orders raised', `${fmtMoney(f.ordersRaised)} across ${f.orderCount} order(s)`, Number(f.overCommitted) > 0 ? `${fmtMoney(f.overCommitted)} MORE than the contract is worth` : null],
                  ['Invoiced by the contractor', `${fmtMoney(f.invoiced)} across ${f.invoiceCount} invoice(s)`, null],
                  ['Paid', fmtMoney(f.paid), `${fmtMoney(f.outstanding)} still to pay`],
                  ['Remaining against the contract', fmtMoney(f.remaining), f.spentPercent == null ? null : `${Number(f.spentPercent).toFixed(0)}% of the contract invoiced`],
                  ...(f.jobCost == null ? [] : [['Total cost on the job', fmtMoney(f.jobCost), 'includes the council\'s own labour and plant on the same work']]),
                  ...(f.claimsMade ? [['Claimed from funding bodies', `${fmtMoney(f.claimedFromFunders)} across ${f.claimsMade} claim(s)`, null]] : []),
                  ...(Number(f.claimableNow) > 0 ? [['Met and not yet claimed', fmtMoney(f.claimableNow), 'money the council can ask the funding body for now']] : []),
                ].map(([k, v, note], i) => (
                  <tr key={i}>
                    <td className="lg-text-muted lg-fs-base lg-contracts-workspace__cell-w260-rule-bottom">{k as string}</td>
                    <td className="lg-fw-600 lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{v as string}</td>
                    <td className="lg-text-muted lg-fs-sm lg-contracts-workspace__cell-rule-bottom-fs-base">{(note as string) || ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Section>

          <Section title="Variations">
            <table className="lg-w-full lg-collapse">
              <thead><tr>
                <th className="lg-th--last">Number</th><th className="lg-th--last">Kind</th><th className="lg-th--last">What</th>
                <th className="lg-text-right lg-th--last lg-contracts-workspace__head-align-left">Value</th><th className="lg-text-right lg-th--last lg-contracts-workspace__head-align-left">Days</th>
                <th className="lg-th--last">State</th><th className="lg-th--last">Approval</th><th className="lg-text-right lg-th--last lg-contracts-workspace__head-align-left">&nbsp;</th>
              </tr></thead>
              <tbody>
                {(c.variations || []).map((v: any) => (
                  <tr key={v.id}>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{v.variationNumber}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{label(VARIATION_KINDS, v.kind)}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{v.title}</td>
                    <td className="lg-fs-base lg-text-right lg-tabular lg-contracts-workspace__cell-rule-bottom-padded">{signed(v.valueChange)}</td>
                    <td className="lg-fs-base lg-text-right lg-tabular lg-contracts-workspace__cell-rule-bottom-padded">{v.timeChangeDays || ''}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{chip(VAR_STATE, v.state)}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{v.approvalReference || ''}{v.decidedByName ? <span className="lg-hint lg-block" >{v.decidedByName}</span> : null}</td>
                    <td className="lg-text-right lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">
                      {canEdit && v.state === 'draft' && <button className="lg-btn--sm" onClick={() => setVariation({ ...v, contractId: c.id })}>Edit</button>}
                      {canVary && v.state === 'draft' && <button className="lg-btn--sm lg-ml-2" onClick={() => submitVariation(v)}>Submit</button>}
                      {canVary && ['draft', 'submitted'].includes(v.state) && <button className="lg-btn--sm lg-ml-2" onClick={() => withdrawVariation(v)}>Withdraw</button>}
                    </td>
                  </tr>
                ))}
                {!(c.variations || []).length && <tr><td colSpan={8} className="lg-empty">No variations. A change to the contract after award is a variation, which is what keeps the awarded value readable.</td></tr>}
              </tbody>
            </table>
          </Section>

          <Section title="Milestones, reviews and deliverables">
            <table className="lg-w-full lg-collapse">
              <thead><tr>
                <th className="lg-th--last">Kind</th><th className="lg-th--last">What</th><th className="lg-th--last">Due</th>
                <th className="lg-text-right lg-th--last lg-contracts-workspace__head-align-left">Value</th><th className="lg-th--last">Grant</th>
                <th className="lg-th--last">State</th><th className="lg-text-right lg-th--last lg-contracts-workspace__head-align-left">&nbsp;</th>
              </tr></thead>
              <tbody>
                {(c.milestones || []).map((m: any) => (
                  <tr key={m.id} className={`${((m.state === 'pending' && m.daysToDue != null && Number(m.daysToDue) < 0)) ? 'lg-contracts-workspace__tr-i8--v1a' : ''}`}>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{label(MILESTONE_KINDS, m.kind)}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{m.name}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{m.dueDate ? fmtDate(m.dueDate) : ''}{m.state === 'pending' && m.daysToDue != null && Number(m.daysToDue) < 0 ? <span className="lg-hint lg-block lg-contracts-workspace__text-red-550">{Math.abs(Number(m.daysToDue))} days ago</span> : null}</td>
                    <td className="lg-fs-base lg-text-right lg-tabular lg-contracts-workspace__cell-rule-bottom-padded">{m.value == null ? '' : fmtMoney(m.value)}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{m.grantReference || ''}{m.claimedAt ? <span className="lg-hint lg-block" >claimed {fmtDate(m.claimedAt)}</span> : null}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{chip(MILESTONE_STATE, m.state)}</td>
                    <td className="lg-text-right lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">
                      {canEdit && !closed && m.state === 'pending' && <>
                        <button className="lg-btn--sm" onClick={() => decideMilestone(m, 'met')}>Met</button>
                        <button className="lg-btn--sm lg-ml-2" onClick={() => decideMilestone(m, 'missed')}>Missed</button>
                        <button className="lg-btn--sm lg-ml-2" onClick={() => decideMilestone(m, 'waived')}>Waive</button>
                      </>}
                      {canEdit && !closed && m.state === 'met' && m.grantAwardId && !m.claimedAt
                        && <button className="lg-btn--sm" onClick={() => claim(m)}>Claim it</button>}
                      {canEdit && !closed && <button className="lg-btn--sm lg-ml-2" onClick={() => setMilestone({ ...m, contractId: c.id })}>Edit</button>}
                    </td>
                  </tr>
                ))}
                {!(c.milestones || []).length && <tr><td colSpan={7} className="lg-empty">No milestones. The one most worth entering is the date the council has to WRITE by, because a term requiring notice either way renews itself when nobody does.</td></tr>}
              </tbody>
            </table>
          </Section>

          <Section title="Securities held">
            <table className="lg-w-full lg-collapse">
              <thead><tr>
                <th className="lg-th--last">Kind</th><th className="lg-th--last">Reference</th><th className="lg-th--last">Institution</th>
                <th className="lg-text-right lg-th--last lg-contracts-workspace__head-align-left">Amount</th><th className="lg-th--last">Release due</th>
                <th className="lg-th--last">Expires</th><th className="lg-th--last">State</th><th className="lg-text-right lg-th--last lg-contracts-workspace__head-align-left">&nbsp;</th>
              </tr></thead>
              <tbody>
                {(c.securities || []).map((s: any) => (
                  <tr key={s.id} className={`${((!s.releasedAt && s.daysToRelease != null && Number(s.daysToRelease) < 0)) ? 'lg-contracts-workspace__tr-i9--v1a' : ''}`}>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{label(SECURITY_KINDS, s.kind)}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{s.reference || ''}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{s.institution || ''}</td>
                    <td className="lg-fs-base lg-text-right lg-tabular lg-contracts-workspace__cell-rule-bottom-padded">{fmtMoney(s.amount)}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{s.releaseDue ? fmtDate(s.releaseDue) : <span className="lg-empty">not set</span>}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{s.expiryDate ? fmtDate(s.expiryDate) : ''}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{s.releasedAt
                      ? <StatusChip label={`Released ${fmtDate(s.releasedAt)}`} color="var(--lg-success)" />
                      : <StatusChip label="Still held" color={s.daysToRelease != null && Number(s.daysToRelease) < 0 ? 'var(--lg-red-550)' : 'var(--lg-warning)'} />}</td>
                    <td className="lg-text-right lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">
                      {canEdit && !s.releasedAt && <button className="lg-btn--sm" onClick={() => setSecurity({ ...s, contractId: c.id })}>Edit</button>}
                      {canVary && !s.releasedAt && <button className="lg-btn--sm lg-ml-2" onClick={() => setRelease(s)}>Release</button>}
                    </td>
                  </tr>
                ))}
                {!(c.securities || []).length && <tr><td colSpan={8} className="lg-empty">Nothing held. A retention withheld from progress payments and a bank guarantee lodged at award both belong here, with the date the council has to give them back.</td></tr>}
              </tbody>
            </table>
          </Section>

          <Section title="Communication log">
            <table className="lg-w-full lg-collapse">
              <thead><tr>
                <th className="lg-th--last">When</th><th className="lg-th--last">Kind</th><th className="lg-th--last">With</th>
                <th className="lg-th--last">Subject</th><th className="lg-th--last">Officer</th><th className="lg-text-right lg-th--last lg-contracts-workspace__head-align-left">&nbsp;</th>
              </tr></thead>
              <tbody>
                {(c.communications || []).map((m: any) => (
                  <tr key={m.id} className={`${((m.isNonCompliance && !m.resolvedAt)) ? 'lg-contracts-workspace__tr-i10--v1a' : ''}`}>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{fmtDateTime(m.happenedAt)}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{label(COMM_KINDS, m.kind)}{m.direction === 'in' ? ' in' : m.direction === 'internal' ? ' internal' : ''}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{m.withWhom || ''}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">
                      {m.subject}
                      {m.isNonCompliance && <StatusChip label={m.resolvedAt ? 'Notice, closed out' : 'NOTICE, open'} color={m.resolvedAt ? 'var(--lg-success)' : 'var(--lg-red-550)'} />}
                      {m.detail && <div className="lg-hint lg-mt-1" >{m.detail}</div>}
                      {m.resolvedNote && <div className="lg-hint lg-mt-1" >Closed out: {m.resolvedNote}</div>}
                      {m.isNonCompliance && !m.resolvedAt && m.responseDue && <div className="lg-hint lg-mt-1" >Response due {fmtDate(m.responseDue)}</div>}
                    </td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{m.officer || m.enteredBy || ''}</td>
                    <td className="lg-text-right lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">
                      {canEdit && m.isNonCompliance && !m.resolvedAt && <button className="lg-btn--sm" onClick={() => resolveNotice(m)}>Close it out</button>}
                      {canEdit && !closed && <button className="lg-btn--sm lg-ml-2" onClick={() => setComm({ ...m, contractId: c.id })}>Edit</button>}
                    </td>
                  </tr>
                ))}
                {!(c.communications || []).length && <tr><td colSpan={6} className="lg-empty">Nothing logged. Phone calls, site discussions and non-compliance notices all go here: the question "has this contractor ever been put on notice" is asked at the next tender.</td></tr>}
              </tbody>
            </table>
          </Section>

          <Section title="Planning checklist">
            <ChecklistTable items={c.checklist || []} canEdit={canEdit && !closed} onTick={tick} />
          </Section>
          <Section title="Closure checklist">
            <ChecklistTable items={c.closureChecklist || []} canEdit={canEdit && !closed} onTick={tick} />
          </Section>

          <Section title="Contractor compliance">
            <table className="lg-w-full lg-collapse">
              <thead><tr>
                <th className="lg-th--last">Document</th><th className="lg-th--last">Reference</th><th className="lg-th--last">Issuer</th>
                <th className="lg-th--last">Expires</th><th className="lg-text-right lg-th--last lg-contracts-workspace__head-align-left">Cover</th><th className="lg-th--last">State</th>
              </tr></thead>
              <tbody>
                {((c.compliance?.documents) || []).map((dd: any) => (
                  <tr key={dd.id} className={`${((dd.hasExpired)) ? 'lg-contracts-workspace__tr-i11--v1a' : ''}`}>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{dd.requirementName || dd.name}{dd.contractNumber ? <span className="lg-hint lg-block" >for {dd.contractNumber}</span> : null}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{dd.reference || ''}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{dd.issuer || ''}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{dd.expiryDate ? fmtDate(dd.expiryDate) : <span className="lg-empty">not recorded</span>}</td>
                    <td className="lg-fs-base lg-text-right lg-tabular lg-contracts-workspace__cell-rule-bottom-padded">{dd.coverAmount == null ? '' : fmtMoney(dd.coverAmount)}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{dd.hasExpired
                      ? <StatusChip label="Expired" color="var(--lg-red-550)" />
                      : (dd.daysToExpiry != null && Number(dd.daysToExpiry) <= Number(c.compliance?.noticeDays || 30)
                        ? <StatusChip label={`${Number(dd.daysToExpiry)} days left`} color="var(--lg-warning)" />
                        : <StatusChip label="Current" color="var(--lg-success)" />)}</td>
                  </tr>
                ))}
                {((c.compliance?.missing) || []).map((r: any) => (
                  <tr key={r.id} className="lg-contracts-workspace__row-bg-grey-25-2">
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{r.name}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded" colSpan={4}><span className="lg-empty">never supplied</span> {r.description}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded"><StatusChip label={r.isMandatory ? 'Missing, mandatory' : 'Missing'} color={r.isMandatory ? 'var(--lg-red-550)' : 'var(--lg-warning)'} /></td>
                  </tr>
                ))}
                {!((c.compliance?.documents) || []).length && !((c.compliance?.missing) || []).length
                  && <tr><td colSpan={6} className="lg-empty">Nothing to show. Either this contract names no contractor, or the council keeps no compliance list for it.</td></tr>}
              </tbody>
            </table>
          </Section>

          <Section title="Contractor performance">
            <PerformanceTable rows={c.performance || []} />
          </Section>

          {!!(c.lessons || []).length && (
            <Section title="Lessons learned">
              <table className="lg-w-full lg-collapse">
                <thead><tr><th className="lg-th--last">Category</th><th className="lg-th--last">Lesson</th><th className="lg-th--last">What to change</th><th className="lg-th--last">Recorded</th></tr></thead>
                <tbody>
                  {c.lessons.map((l: any) => (
                    <tr key={l.id}>
                      <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{label(LESSON_CATEGORIES, l.category)}</td>
                      <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{l.title}{l.changesTemplate ? <StatusChip label="Changes the template" color="var(--lg-warning)" /> : null}</td>
                      <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{l.whatToChange || ''}</td>
                      <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{fmtDate(l.createdAt)}{l.recordedByName ? ` · ${l.recordedByName}` : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Section>
          )}
        </div>
      </div>
      {variation && <VariationEditor variation={variation} currentValue={f.currentValue} endDate={c.endDate}
        onClose={() => setVariation(null)} onSaved={() => { setVariation(null); setFlash('Saved as a draft. Submit it when it is ready for a decision.'); onChanged(); }} />}
      {milestone && <MilestoneEditor milestone={milestone} onClose={() => setMilestone(null)}
        onSaved={() => { setMilestone(null); setFlash('Saved.'); onChanged(); }} />}
      {security && <SecurityEditor security={security} onClose={() => setSecurity(null)}
        onSaved={() => { setSecurity(null); setFlash('Saved.'); onChanged(); }} />}
      {release && <ReleaseDialog security={release} onClose={() => setRelease(null)}
        onSaved={(msg) => { setRelease(null); setFlash(msg); onChanged(); }} />}
      {comm && <CommunicationEditor comm={comm} onClose={() => setComm(null)}
        onSaved={() => { setComm(null); setFlash('Logged.'); onChanged(); }} />}
      {score && <PerformanceEditor score={score} onClose={() => setScore(null)}
        onSaved={() => { setScore(null); setFlash('Scored.'); onChanged(); }} />}
      {lesson && <LessonEditor lesson={lesson} onClose={() => setLesson(null)}
        onSaved={() => { setLesson(null); setFlash('Recorded.'); onChanged(); }} />}
      {doc && <ComplianceDocEditor doc={doc} onClose={() => setDoc(null)}
        onSaved={() => { setDoc(null); setFlash('Logged.'); onChanged(); }} />}
      {confirm.node}
    </div>
  );
}

function ChecklistTable({ items, canEdit, onTick }: { items: any[]; canEdit: boolean; onTick: (i: any) => void }) {
  return (
    <table className="lg-w-full lg-collapse">
      <thead><tr>
        <th className="lg-th--last">Item</th><th className="lg-th--last">Required</th><th className="lg-th--last">Done</th><th className="lg-text-right lg-th--last lg-contracts-workspace__head-align-left">&nbsp;</th>
      </tr></thead>
      <tbody>
        {items.map((i) => (
          <tr key={i.id} className={`${((i.isRequired && !i.isDone)) ? 'lg-contracts-workspace__tr-i12--v1a' : ''}`}>
            <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{i.label}{i.detail && <div className="lg-hint lg-mt-1" >{i.detail}</div>}</td>
            <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{i.isRequired ? 'Yes' : <span className="lg-empty">optional</span>}</td>
            <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{i.isDone
              ? <StatusChip label={`${i.doneAt ? fmtDate(i.doneAt) : 'done'}${i.doneByName ? ` · ${i.doneByName}` : ''}`} color="var(--lg-success)" />
              : <StatusChip label="Not yet" color={i.isRequired ? 'var(--lg-warning)' : MUT} />}</td>
            <td className="lg-text-right lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">
              {canEdit && <button className="lg-btn--sm" onClick={() => onTick(i)}>{i.isDone ? 'Undo' : 'Mark done'}</button>}
            </td>
          </tr>
        ))}
        {!items.length && <tr><td colSpan={4} className="lg-empty">No items. The checklist comes from the contract's type: classify the contract and press "Present the checklist".</td></tr>}
      </tbody>
    </table>
  );
}

function PerformanceTable({ rows }: { rows: any[] }) {
  return (
    <table className="lg-w-full lg-collapse">
      <thead><tr>
        <th className="lg-th--last">Period</th><th className="lg-text-right lg-th--last lg-contracts-workspace__head-align-left">Quality</th>
        <th className="lg-text-right lg-th--last lg-contracts-workspace__head-align-left">Timeliness</th><th className="lg-text-right lg-th--last lg-contracts-workspace__head-align-left">Safety</th>
        <th className="lg-text-right lg-th--last lg-contracts-workspace__head-align-left">Cost</th><th className="lg-text-right lg-th--last lg-contracts-workspace__head-align-left">Communication</th>
        <th className="lg-text-right lg-th--last lg-contracts-workspace__head-align-left">Overall</th><th className="lg-th--last">Again?</th><th className="lg-th--last">Comment</th>
      </tr></thead>
      <tbody>
        {rows.map((p) => (
          <tr key={p.id}>
            <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{fmtDate(p.periodEnd)}{p.scoredByName ? <span className="lg-hint lg-block" >{p.scoredByName}</span> : null}</td>
            <td className="lg-fs-base lg-text-right lg-tabular lg-contracts-workspace__cell-rule-bottom-padded">{p.quality ?? ''}</td><td className="lg-fs-base lg-text-right lg-tabular lg-contracts-workspace__cell-rule-bottom-padded">{p.timeliness ?? ''}</td>
            <td className="lg-fs-base lg-text-right lg-tabular lg-contracts-workspace__cell-rule-bottom-padded">{p.safety ?? ''}</td><td className="lg-fs-base lg-text-right lg-tabular lg-contracts-workspace__cell-rule-bottom-padded">{p.costControl ?? ''}</td>
            <td className="lg-fs-base lg-text-right lg-tabular lg-contracts-workspace__cell-rule-bottom-padded">{p.communication ?? ''}</td>
            <td className="lg-fw-700 lg-fs-base lg-text-right lg-tabular lg-contracts-workspace__cell-rule-bottom-padded">{p.overall ?? ''}</td>
            <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{p.wouldEngageAgain == null ? '' : (p.wouldEngageAgain ? 'Yes' : 'No')}</td>
            <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{p.comment
              ? p.comment
              : (p.commentWithheld
                ? <span className="lg-hint">A comment was recorded and is not shown: it is readable on the contractor performance permission only.</span>
                : '')}</td>
          </tr>
        ))}
        {!rows.length && <tr><td colSpan={9} className="lg-empty">Not scored. The score is what the next tender evaluation reads, and it is recorded at closure because by the next procurement nobody remembers.</td></tr>}
      </tbody>
    </table>
  );
}

/* ---- The editors --------------------------------------------------------- */
function ContractEditor({ contract, types, onClose, onSaved }:
{ contract: any; types: any[]; onClose: () => void; onSaved: (id: string) => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...contract });
  const [creditors, setCreditors] = useState<any[]>([]);
  const [jobs, setJobs] = useState<any[]>([]);
  const [grants, setGrants] = useState<any[]>([]);
  const [tenders, setTenders] = useState<any[]>([]);
  const [owners, setOwners] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.conCreditors().then(setCreditors).catch(() => setCreditors([]));
    api.conJobs().then(setJobs).catch(() => setJobs([]));
    api.conGrants().then(setGrants).catch(() => setGrants([]));
    api.conTenders().then(setTenders).catch(() => setTenders([]));
    api.conOwners().then(setOwners).catch(() => setOwners([]));
  }, []);
  const type = types.find((t) => t.id === f.contractTypeId);
  const awarded = !['draft', 'planning', 'out_to_market', 'evaluating'].includes(f.procurementStatus || 'draft');
  async function save() {
    try { const r = await api.conSave(f); onSaved(r.id || contract.id); }
    catch (e: any) { setErr(e.message); }
  }
  return (
    <Modal title={contract.id ? `${contract.contractNumber} ${contract.title}` : 'New contract'} width={760} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      {!contract.id && (
        <div className="lg-hint lg-mb-3" >
          Choosing a TYPE brings that kind of contract's planning checklist onto the record, which is what says what has
          to be true before it is executed. A contract the council is already part way through goes in at the value it
          was AWARDED at, with its variations recorded as approved: the awarded value is what every future variation is
          measured from.
        </div>
      )}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-2">
          <label className="lg-label" htmlFor={form.id('title')}>Title<RequiredMark /></label>
          <input {...form.require('title', 'The title', f.title)} className="lg-input" value={f.title || ''} onChange={(e) => setF({ ...f, title: e.target.value })}
            placeholder="Bellevue Road rehabilitation, stage 2" />
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Contract number</label>
          <input className="lg-input" value={f.contractNumber || ''} onChange={(e) => setF({ ...f, contractNumber: e.target.value })}
            disabled={!!contract.id} placeholder="issued automatically" />
          <div className="lg-hint">Left empty, the register issues one. A contract converted from another system keeps the number on the deed.</div>
        </div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Type</label>
          <select className="lg-input" value={f.contractTypeId || ''}
            onChange={(e) => {
              const t = types.find((x) => x.id === e.target.value);
              setF({ ...f, contractTypeId: e.target.value, category: f.category || t?.category || '' });
            }}>
            <option value="">Not classified</option>
            {types.filter((t) => t.isActive !== false).map((t) => <option key={t.id} value={t.id}>{t.code} {t.name}</option>)}
          </select>
          {type && <div className="lg-hint">{type.planningItems} planning item(s) and {type.closureItems} closure item(s) will be presented. Owner told {type.noticeDays} days before the end date{type.defectsMonths ? `, ${type.defectsMonths} month defects liability` : ''}.</div>}
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Category</label>
          <input className="lg-input" value={f.category || ''} onChange={(e) => setF({ ...f, category: e.target.value })} />
          <div className="lg-hint">What the register groups by, and what decides which compliance documents apply.</div>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Stage</label>
          <select className="lg-input" value={f.procurementStatus || 'draft'} onChange={(e) => setF({ ...f, procurementStatus: e.target.value })}>
            {STAGES.filter(([k]) => k !== 'closed').map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          <div className="lg-hint">How far through establishment it is. Closing a contract is a separate act with its own checks.</div>
        </div>
      </div>
      <label className="lg-label">What the contract is for</label>
      <textarea className="lg-input lg-contracts-workspace__textarea-min-h56" value={f.description || ''} onChange={(e) => setF({ ...f, description: e.target.value })} />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-2">
          <label className="lg-label">Contractor</label>
          <select className="lg-input" value={f.creditorId || ''} onChange={(e) => setF({ ...f, creditorId: e.target.value })}>
            <option value="">Not a registered creditor</option>
            {creditors.map((cr) => <option key={cr.id} value={cr.id}>{cr.name}</option>)}
          </select>
          <div className="lg-hint">Choosing the creditor is what links the contract to the contractor's insurance certificates and to its purchase orders and bills.</div>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Or their name</label>
          <input className="lg-input" value={f.contractorName || ''} onChange={(e) => setF({ ...f, contractorName: e.target.value })} />
        </div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Awarded value</label>
          <input type="number" step="0.01" className="lg-input" value={f.value ?? ''} onChange={(e) => setF({ ...f, value: e.target.value })}
            disabled={!!contract.id && awarded} />
          {!!contract.id && awarded
            ? <div className="lg-hint">Locked once awarded. Every variation is measured from this figure, so a change to it would restate the contract's whole history: raise a variation instead.</div>
            : <div className="lg-hint">What the contract was awarded at. Never edited after award.</div>}
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Estimated value</label>
          <input type="number" step="0.01" className="lg-input" value={f.estimatedValue ?? ''} onChange={(e) => setF({ ...f, estimatedValue: e.target.value })} />
          <div className="lg-hint">What it was expected to cost before the market answered. This is the figure the tendering threshold is tested against.</div>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Tender it came from</label>
          <select className="lg-input" value={f.tenderId || ''} onChange={(e) => setF({ ...f, tenderId: e.target.value })} disabled={!!contract.id}>
            <option value="">None</option>
            {tenders.map((t) => <option key={t.id} value={t.id}>{t.tenderNumber} {t.title}</option>)}
          </select>
        </div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Awarded</label><DateInput type="date" className="lg-input" value={(f.awardedDate || '').slice(0, 10)} onChange={(e) => setF({ ...f, awardedDate: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Starts</label><DateInput type="date" className="lg-input" value={(f.startDate || '').slice(0, 10)} onChange={(e) => setF({ ...f, startDate: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Ends</label><DateInput type="date" className="lg-input" value={(f.endDate || '').slice(0, 10)} onChange={(e) => setF({ ...f, endDate: e.target.value })} /></div>
        <div className="lg-flex-1">
          <label className="lg-label">Notice days</label>
          <input type="number" className="lg-input" value={f.noticeDays ?? ''} onChange={(e) => setF({ ...f, noticeDays: e.target.value })} placeholder={type ? String(type.noticeDays) : ''} />
          <div className="lg-hint">How long before the end date the owner is told. Left empty, the type's own figure is used.</div>
        </div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Contract owner</label>
          <select className="lg-input" value={f.ownerUserId || ''} onChange={(e) => {
            const u = owners.find((x) => x.id === e.target.value);
            setF({ ...f, ownerUserId: e.target.value, ownerName: u?.displayName || f.ownerName, ownerEmail: u?.email || f.ownerEmail });
          }}>
            <option value="">Not a system user</option>
            {owners.map((u) => <option key={u.id} value={u.id}>{u.displayName}</option>)}
          </select>
        </div>
        <div className="lg-flex-1"><label className="lg-label">Or their name</label><input className="lg-input" value={f.ownerName || ''} onChange={(e) => setF({ ...f, ownerName: e.target.value })} /></div>
        <div className="lg-flex-1">
          <label className="lg-label">Where notices go</label>
          <input className="lg-input" value={f.ownerEmail || ''} onChange={(e) => setF({ ...f, ownerEmail: e.target.value })} placeholder="works@council.nsw.gov.au" />
          <div className="lg-hint">A team address outlasts a person leaving.</div>
        </div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Coded to job</label>
          <select className="lg-input" value={f.jobId || ''} onChange={(e) => setF({ ...f, jobId: e.target.value })}>
            <option value="">No job</option>
            {jobs.map((j) => <option key={j.id} value={j.id}>{j.jobNumber} {j.name}</option>)}
          </select>
          <div className="lg-hint">Linking the job is what lets the contract's position be read beside the whole cost of the work, including the council's own labour and plant.</div>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Grant funding it</label>
          <select className="lg-input" value={f.grantAwardId || ''} onChange={(e) => setF({ ...f, grantAwardId: e.target.value })}>
            <option value="">None</option>
            {grants.map((g) => <option key={g.id} value={g.id}>{g.reference} {g.title}</option>)}
          </select>
        </div>
        <div className="lg-flex-1"><label className="lg-label">Project code</label><input className="lg-input" value={f.projectCode || ''} onChange={(e) => setF({ ...f, projectCode: e.target.value })} /></div>
      </div>
      <label className="lg-label">Reporting obligations</label>
      <textarea className="lg-input lg-contracts-workspace__textarea-min-h48" value={f.reportingObligations || ''} onChange={(e) => setF({ ...f, reportingObligations: e.target.value })}
        placeholder="Quarterly service level report to the Director, annual report to Council" />
      <div className="lg-hint">What the council has to report about this contract, and to whom. On a grant-funded contract this is the funding deed's own words, not the contractor's dates.</div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Practical completion</label><DateInput type="date" className="lg-input" value={(f.practicalCompletionDate || '').slice(0, 10)} onChange={(e) => setF({ ...f, practicalCompletionDate: e.target.value })} /></div>
        <div className="lg-flex-1">
          <label className="lg-label">Defects liability until</label>
          <DateInput type="date" className="lg-input" value={(f.defectsUntil || '').slice(0, 10)} onChange={(e) => setF({ ...f, defectsUntil: e.target.value })} />
          <div className="lg-hint">{type?.defectsMonths ? `Computed from practical completion plus ${type.defectsMonths} months if left empty.` : 'The last retention cannot be released before this date.'}</div>
        </div>
        <div className="lg-flex-1"><label className="lg-label">Final completion</label><DateInput type="date" className="lg-input" value={(f.finalCompletionDate || '').slice(0, 10)} onChange={(e) => setF({ ...f, finalCompletionDate: e.target.value })} /></div>
      </div>
      <label className="lg-label">Notes</label>
      <textarea className="lg-input lg-contracts-workspace__textarea-min-h48" value={f.notes || ''} onChange={(e) => setF({ ...f, notes: e.target.value })} />
    </Modal>
  );
}

function VariationEditor({ variation, currentValue, endDate, onClose, onSaved }:
{ variation: any; currentValue: any; endDate: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...variation });
  const [err, setErr] = useState<string | null>(null);
  async function save() { try { await api.conSaveVariation(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  const after = Number(currentValue || 0) + Number(f.valueChange || 0);
  return (
    <Modal title={variation.id ? `Variation ${variation.variationNumber}` : 'Draft a variation'} width={660} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save the draft</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-hint lg-mb-3" >
        A draft changes nothing. Submitting it routes it to the approver whose delegation covers the contract's NEW
        total, and the contract is worth more only when the decision comes back approved.
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-2">
          <label className="lg-label" htmlFor={form.id('title')}>What is changing<RequiredMark /></label>
          <input {...form.require('title', 'The title', f.title)} className="lg-input" value={f.title || ''} onChange={(e) => setF({ ...f, title: e.target.value })}
            placeholder="Additional subsoil drainage, chainage 400 to 760" />
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Kind</label>
          <select className="lg-input" value={f.kind || 'scope'} onChange={(e) => setF({ ...f, kind: e.target.value })}>
            {VARIATION_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </div>
      </div>
      <label className="lg-label" htmlFor={form.id('description')}>The change, described<RequiredMark /></label>
      <textarea {...form.require('description', 'The description', f.description)} className="lg-input lg-contracts-workspace__textarea-min-h72"
        value={f.description || ''} onChange={(e) => setF({ ...f, description: e.target.value })}
        placeholder="Install 360 m of subsoil drainage and two pits where the subgrade was found saturated." />
      <div className="lg-hint">A Director cannot approve "additional works". This is the paragraph they read.</div>
      <label className="lg-label">Why</label>
      <textarea className="lg-input lg-contracts-workspace__textarea-min-h48" value={f.reason || ''} onChange={(e) => setF({ ...f, reason: e.target.value })}
        placeholder="Unforeseen ground conditions" />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Change in value</label>
          <input type="number" step="0.01" className="lg-input" value={f.valueChange ?? ''} onChange={(e) => setF({ ...f, valueChange: e.target.value })} />
          <div className="lg-hint">Signed. An omission is a negative variation. The contract is {fmtMoney(currentValue)} now and would be {fmtMoney(after)}.</div>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Change in time, days</label>
          <input type="number" className="lg-input" value={f.timeChangeDays ?? ''} onChange={(e) => setF({ ...f, timeChangeDays: e.target.value })} />
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Revised end date</label>
          <DateInput type="date" className="lg-input" value={(f.revisedEndDate || '').slice(0, 10)} onChange={(e) => setF({ ...f, revisedEndDate: e.target.value })} />
          <div className="lg-hint">Currently {endDate ? fmtDate(endDate) : 'no end date'}.</div>
        </div>
      </div>
    </Modal>
  );
}

function MilestoneEditor({ milestone, onClose, onSaved }: { milestone: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...milestone });
  const [grants, setGrants] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.conGrants().then(setGrants).catch(() => setGrants([])); }, []);
  async function save() { try { await api.conSaveMilestone(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title={milestone.id ? milestone.name : 'Add a milestone'} width={620} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-2">
          <label className="lg-label" htmlFor={form.id('name')}>What has to happen<RequiredMark /></label>
          <input {...form.require('name', 'The name', f.name)} className="lg-input" value={f.name || ''} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Kind</label>
          <select className="lg-input" value={f.kind || 'milestone'} onChange={(e) => setF({ ...f, kind: e.target.value })}>
            {MILESTONE_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </div>
      </div>
      {f.kind === 'notification' && (
        <div className="lg-hint">
          The expensive kind. A term that requires written notice either way renews itself when nobody writes, and the
          council then cannot go to market. Set the reminder well before the date.
        </div>
      )}
      <label className="lg-label">Detail</label>
      <textarea className="lg-input lg-contracts-workspace__textarea-min-h48" value={f.detail || ''} onChange={(e) => setF({ ...f, detail: e.target.value })} />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Due</label><DateInput type="date" className="lg-input" value={(f.dueDate || '').slice(0, 10)} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></div>
        <div className="lg-flex-1">
          <label className="lg-label">Worth</label>
          <input type="number" step="0.01" className="lg-input" value={f.value ?? ''} onChange={(e) => setF({ ...f, value: e.target.value })} />
          <div className="lg-hint">What the payment or the claim is worth, where it is worth anything.</div>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Reminder, days before</label>
          <input type="number" className="lg-input" value={f.noticeDays ?? ''} onChange={(e) => setF({ ...f, noticeDays: e.target.value })} />
        </div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Claimed from</label>
          <select className="lg-input" value={f.grantAwardId || ''} onChange={(e) => setF({ ...f, grantAwardId: e.target.value })}>
            <option value="">Not grant funded</option>
            {grants.map((g) => <option key={g.id} value={g.id}>{g.reference} {g.title}</option>)}
          </select>
          <div className="lg-hint">Where the council claims this milestone from a funding body once it is met.</div>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Claim due to the funder by</label>
          <DateInput type="date" className="lg-input" value={(f.claimDueDate || '').slice(0, 10)} onChange={(e) => setF({ ...f, claimDueDate: e.target.value })} />
        </div>
      </div>
      <label className="lg-label">Note</label>
      <input className="lg-input" value={f.note || ''} onChange={(e) => setF({ ...f, note: e.target.value })} />
    </Modal>
  );
}

function SecurityEditor({ security, onClose, onSaved }: { security: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...security });
  const [err, setErr] = useState<string | null>(null);
  async function save() { try { await api.conSaveSecurity(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title={security.id ? `${label(SECURITY_KINDS, security.kind)} ${security.reference || ''}` : 'Record a security held'} width={600} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-hint lg-mb-3" >
        Money or an instrument the COUNCIL IS HOLDING, and the date it has to be given back. This is the obligation most
        often missed, because nothing goes wrong when it is missed except to the contractor whose money or bank facility
        is tied up.
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Kind</label>
          <select className="lg-input" value={f.kind || 'retention'} onChange={(e) => setF({ ...f, kind: e.target.value })}>
            {SECURITY_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('amount')}>Amount<RequiredMark /></label>
          <input {...form.require('amount', 'The amount', f.amount)} type="number" step="0.01" className="lg-input"
            value={f.amount ?? ''} onChange={(e) => setF({ ...f, amount: e.target.value })} />
        </div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Reference</label><input className="lg-input" value={f.reference || ''} onChange={(e) => setF({ ...f, reference: e.target.value })} placeholder="BG-441027" /></div>
        <div className="lg-flex-1"><label className="lg-label">Institution</label><input className="lg-input" value={f.institution || ''} onChange={(e) => setF({ ...f, institution: e.target.value })} /></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Held from</label><DateInput type="date" className="lg-input" value={(f.heldFrom || '').slice(0, 10)} onChange={(e) => setF({ ...f, heldFrom: e.target.value })} /></div>
        <div className="lg-flex-1">
          <label className="lg-label">Release due</label>
          <DateInput type="date" className="lg-input" value={(f.releaseDue || '').slice(0, 10)} onChange={(e) => setF({ ...f, releaseDue: e.target.value })} />
          <div className="lg-hint">The date the council has to give it back. The reminder works off this.</div>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Expires</label>
          <DateInput type="date" className="lg-input" value={(f.expiryDate || '').slice(0, 10)} onChange={(e) => setF({ ...f, expiryDate: e.target.value })} />
          <div className="lg-hint">A guarantee that expires on its own terms before the council releases it is the one case where doing nothing costs the COUNCIL.</div>
        </div>
      </div>
      <label className="lg-label">Note</label>
      <textarea className="lg-input lg-contracts-workspace__textarea-min-h48" value={f.note || ''} onChange={(e) => setF({ ...f, note: e.target.value })}
        placeholder="The original is in the safe at the administration building" />
    </Modal>
  );
}

function ReleaseDialog({ security, onClose, onSaved }: { security: any; onClose: () => void; onSaved: (msg: string) => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ amount: security.amount, note: '', remainderDue: '' });
  const [err, setErr] = useState<string | null>(null);
  const partial = Number(f.amount || 0) < Number(security.amount || 0) - 0.005;
  async function save() {
    try {
      const r = await api.conReleaseSecurity(security.id, f);
      onSaved((r.partial
        ? `${fmtMoney(r.released)} released, ${fmtMoney(r.stillHeld)} still held.`
        : `${fmtMoney(r.released)} released in full.`) + (r.billNumber ? ` Paid back on AP bill ${r.billNumber}.` : ''));
    } catch (e: any) { setErr(e.message); }
  }
  return (
    <Modal title={`Release ${label(SECURITY_KINDS, security.kind)} ${security.reference || ''}`} width={560} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Release it</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-hint lg-mb-3" >
        The council is holding {fmtMoney(security.amount)}{security.releaseDue ? `, due for release on ${fmtDate(security.releaseDue)}` : ''}.
        A PART release is the ordinary case on a construction contract: half the retention at practical completion and
        half at the end of the defects liability period.
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('amount')}>Releasing<RequiredMark /></label>
          <input {...form.require('amount', 'The amount', f.amount)} type="number" step="0.01" className="lg-input"
            value={f.amount ?? ''} onChange={(e) => setF({ ...f, amount: e.target.value })} />
        </div>
        {partial && (
          <div className="lg-flex-1">
            <label className="lg-label">The rest is due back on</label>
            <DateInput type="date" className="lg-input" value={f.remainderDue || ''} onChange={(e) => setF({ ...f, remainderDue: e.target.value })} />
            <div className="lg-hint">{fmtMoney(Number(security.amount) - Number(f.amount || 0))} stays held.</div>
          </div>
        )}
      </div>
      {['retention', 'security_deposit', 'cash_bond'].includes(security.kind) && (
        <label className="lg-flex lg-gap-2 lg-items-center lg-fs-md lg-contracts-workspace__label-spaced">
          <input type="checkbox" checked={!!f.payThroughAp} onChange={(e) => setF({ ...f, payThroughAp: e.target.checked })} />
          Pay it back to the contractor through accounts payable
        </label>
      )}
      <label className="lg-label">Note</label>
      <textarea className="lg-input lg-contracts-workspace__textarea-min-h48" value={f.note || ''} onChange={(e) => setF({ ...f, note: e.target.value })}
        placeholder="Returned to the contractor at practical completion" />
    </Modal>
  );
}

function CommunicationEditor({ comm, onClose, onSaved }: { comm: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...comm });
  const [err, setErr] = useState<string | null>(null);
  const notice = f.kind === 'notice' || f.isNonCompliance === true;
  async function save() {
    try { await api.conSaveCommunication({ ...f, isNonCompliance: notice }); onSaved(); }
    catch (e: any) { setErr(e.message); }
  }
  return (
    <Modal title={comm.id ? comm.subject : 'Log a communication'} width={620} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Kind</label>
          <select className="lg-input" value={f.kind || 'note'} onChange={(e) => setF({ ...f, kind: e.target.value, isNonCompliance: e.target.value === 'notice' })}>
            {COMM_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Direction</label>
          <select className="lg-input" value={f.direction || 'out'} onChange={(e) => setF({ ...f, direction: e.target.value })}>
            <option value="out">Council to the contractor</option>
            <option value="in">Contractor to the council</option>
            <option value="internal">Internal</option>
          </select>
        </div>
        <div className="lg-flex-1"><label className="lg-label">When</label><DateInput type="date" className="lg-input" value={String(f.happenedAt || today()).slice(0, 10)} onChange={(e) => setF({ ...f, happenedAt: e.target.value })} /></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-2">
          <label className="lg-label" htmlFor={form.id('subject')}>Subject<RequiredMark /></label>
          <input {...form.require('subject', 'The subject', f.subject)} className="lg-input" value={f.subject || ''} onChange={(e) => setF({ ...f, subject: e.target.value })} />
        </div>
        <div className="lg-flex-1"><label className="lg-label">With</label><input className="lg-input" value={f.withWhom || ''} onChange={(e) => setF({ ...f, withWhom: e.target.value })} /></div>
      </div>
      <label className="lg-label" htmlFor={form.id('detail')}>What was said{notice ? <RequiredMark /> : null}</label>
      {notice
        ? <textarea {...form.require('detail', 'The detail', f.detail)} className="lg-input lg-contracts-workspace__textarea-min-h80" value={f.detail || ''} onChange={(e) => setF({ ...f, detail: e.target.value })} />
        : <textarea className="lg-input lg-contracts-workspace__textarea-min-h72" value={f.detail || ''} onChange={(e) => setF({ ...f, detail: e.target.value })} />}
      <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-contracts-workspace__label-spaced-2">
        <input type="checkbox" checked={notice} onChange={(e) => setF({ ...f, isNonCompliance: e.target.checked, kind: e.target.checked ? 'notice' : f.kind })} />
        This is a NON-COMPLIANCE NOTICE
      </label>
      {notice && (
        <>
          <div className="lg-hint">
            Marked as its own thing rather than left as a category, because "has this contractor ever been put on
            notice" is a question asked at the next tender and reading it out of free text is not an answer. The detail
            is the entry read out at a dispute, so it needs what was not complied with and what the council is asking
            for.
          </div>
          <label className="lg-label">Response due by</label>
          <DateInput type="date" className="lg-input" value={(f.responseDue || '').slice(0, 10)} onChange={(e) => setF({ ...f, responseDue: e.target.value })} />
        </>
      )}
      <label className="lg-label">Officer</label>
      <input className="lg-input" value={f.officer || ''} onChange={(e) => setF({ ...f, officer: e.target.value })} />
    </Modal>
  );
}

function PerformanceEditor({ score, onClose, onSaved }: { score: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...score });
  const [creditors, setCreditors] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { if (!score.creditorId) api.conCreditors().then(setCreditors).catch(() => setCreditors([])); }, [score.creditorId]);
  async function save() { try { await api.conSavePerformance(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  const criteria: Array<[string, string, string]> = [
    ['quality', 'Quality of work', 'Did the work meet the specification without being chased?'],
    ['timeliness', 'Timeliness', 'Programme kept, and were delays notified rather than discovered?'],
    ['safety', 'Safety', 'Site set up safely, traffic control as approved, incidents reported.'],
    ['costControl', 'Cost control', 'Variations genuinely unforeseen, or priced opportunism?'],
    ['communication', 'Communication', 'Reachable, straight answers, bad news early.'],
  ];
  return (
    <Modal title="Score the contractor" width={620} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save the score</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-hint lg-mb-3" >
        This is what the next tender evaluation reads. It is recorded at closure because by the next procurement nobody
        remembers, and the comment below is restricted: it is only ever sent to somebody holding the contractor
        performance permission.
      </div>
      {!score.creditorId && (
        <>
          <label className="lg-label" htmlFor={form.id('creditorId')}>Contractor<RequiredMark /></label>
          <select {...form.require('creditorId', 'The contractor', f.creditorId)} className="lg-input" value={f.creditorId || ''} onChange={(e) => setF({ ...f, creditorId: e.target.value })}>
            <option value="">Choose a contractor</option>
            {creditors.map((cr) => <option key={cr.id} value={cr.id}>{cr.name}</option>)}
          </select>
        </>
      )}
      <label className="lg-label">Period ending</label>
      <DateInput type="date" className="lg-input" value={String(f.periodEnd || today()).slice(0, 10)} onChange={(e) => setF({ ...f, periodEnd: e.target.value })} />
      {criteria.map(([k, l, hint]) => (
        <div key={k} className="lg-mt-2">
          <label className="lg-label">{l}</label>
          <select className="lg-input" value={f[k] ?? ''} onChange={(e) => setF({ ...f, [k]: e.target.value === '' ? null : Number(e.target.value) })}>
            <option value="">Not scored</option>
            <option value="5">5, excellent</option>
            <option value="4">4, good</option>
            <option value="3">3, acceptable</option>
            <option value="2">2, below standard</option>
            <option value="1">1, unacceptable</option>
          </select>
          <div className="lg-hint">{hint}</div>
        </div>
      ))}
      <label className="lg-label">Would the council engage them again?</label>
      <select className="lg-input" value={f.wouldEngageAgain == null ? '' : String(f.wouldEngageAgain)}
        onChange={(e) => setF({ ...f, wouldEngageAgain: e.target.value === '' ? null : e.target.value === 'true' })}>
        <option value="">Not answered</option><option value="true">Yes</option><option value="false">No</option>
      </select>
      <label className="lg-label">Comment</label>
      <textarea className="lg-input lg-contracts-workspace__textarea-min-h72" value={f.comment || ''} onChange={(e) => setF({ ...f, comment: e.target.value })} />
      <div className="lg-hint">
        Restricted. It is stripped from every response that does not hold the contractor performance permission, so a
        screen that may not show it never receives it.
      </div>
    </Modal>
  );
}

function LessonEditor({ lesson, onClose, onSaved }: { lesson: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...lesson });
  const [types, setTypes] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.conTypes().then(setTypes).catch(() => setTypes([])); }, []);
  async function save() { try { await api.conSaveLesson(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title={lesson.id ? lesson.title : 'Record a lesson'} width={620} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-hint lg-mb-3" >
        One paragraph, written while it is fresh, read by whoever writes the next contract of this kind. That is why it
        is filed against the TYPE as well as the contract.
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-2">
          <label className="lg-label" htmlFor={form.id('title')}>The lesson, in one line<RequiredMark /></label>
          <input {...form.require('title', 'The title', f.title)} className="lg-input" value={f.title || ''} onChange={(e) => setF({ ...f, title: e.target.value })} />
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Category</label>
          <select className="lg-input" value={f.category || 'delivery'} onChange={(e) => setF({ ...f, category: e.target.value })}>
            {LESSON_CATEGORIES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </div>
      </div>
      <label className="lg-label">Applies to contracts of this kind</label>
      <select className="lg-input" value={f.contractTypeId || ''} onChange={(e) => setF({ ...f, contractTypeId: e.target.value })}>
        <option value="">Any kind</option>
        {types.map((t) => <option key={t.id} value={t.id}>{t.code} {t.name}</option>)}
      </select>
      <label className="lg-label">What happened</label>
      <textarea className="lg-input lg-contracts-workspace__textarea-min-h72" value={f.whatHappened || ''} onChange={(e) => setF({ ...f, whatHappened: e.target.value })} />
      <label className="lg-label" htmlFor={form.id('whatToChange')}>What to do differently<RequiredMark /></label>
      <textarea {...form.require('whatToChange', 'What to change', f.whatToChange)} className="lg-input lg-contracts-workspace__textarea-min-h72"
        value={f.whatToChange || ''} onChange={(e) => setF({ ...f, whatToChange: e.target.value })} />
      <div className="lg-hint">An account of what went wrong with no change attached is a complaint, and nobody writing the next contract can act on it.</div>
      <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-contracts-workspace__label-spaced-2">
        <input type="checkbox" checked={f.changesTemplate === true} onChange={(e) => setF({ ...f, changesTemplate: e.target.checked })} />
        This should change the council's wording for this kind of contract
      </label>
      <div className="lg-hint">A flag somebody has to act on, because the product cannot rewrite a council's contract wording by itself.</div>
    </Modal>
  );
}

function ComplianceDocEditor({ doc, onClose, onSaved }: { doc: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...doc });
  const [reqs, setReqs] = useState<any[]>([]);
  const [creditors, setCreditors] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.conRequirements().then(setReqs).catch(() => setReqs([]));
    if (!doc.creditorId) api.conCreditors().then(setCreditors).catch(() => setCreditors([]));
  }, [doc.creditorId]);
  const req = reqs.find((r) => r.id === f.requirementId);
  async function save() {
    try { await api.conSaveComplianceDoc({ ...f, name: f.name || req?.name }); onSaved(); }
    catch (e: any) { setErr(e.message); }
  }
  return (
    <Modal title={doc.id ? doc.name : 'Log a certificate or licence'} width={600} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-hint lg-mb-3" >
        Held against the CONTRACTOR rather than against one contract, because a public liability certificate is one
        certificate covering every contract they hold. The exception is a policy taken out for one project, which is
        what the contract box below is for.
      </div>
      {!doc.creditorId && (
        <>
          <label className="lg-label" htmlFor={form.id('creditorId')}>Contractor<RequiredMark /></label>
          <select {...form.require('creditorId', 'The contractor', f.creditorId)} className="lg-input" value={f.creditorId || ''} onChange={(e) => setF({ ...f, creditorId: e.target.value })}>
            <option value="">Choose a contractor</option>
            {creditors.map((cr) => <option key={cr.id} value={cr.id}>{cr.name}</option>)}
          </select>
        </>
      )}
      <label className="lg-label">What it is</label>
      <select className="lg-input" value={f.requirementId || ''} onChange={(e) => setF({ ...f, requirementId: e.target.value })}>
        <option value="">Not one of the council's requirements</option>
        {reqs.filter((r) => r.isActive !== false).map((r) => <option key={r.id} value={r.id}>{r.code} {r.name}{r.isMandatory ? ' (mandatory)' : ''}</option>)}
      </select>
      {req && <div className="lg-hint">{req.description}</div>}
      <label className="lg-label" htmlFor={form.id('name')}>Name on the document<RequiredMark /></label>
      <input {...form.require('name', 'The name', f.name || req?.name)} className="lg-input" value={f.name || req?.name || ''} onChange={(e) => setF({ ...f, name: e.target.value })} />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Reference</label><input className="lg-input" value={f.reference || ''} onChange={(e) => setF({ ...f, reference: e.target.value })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Issued by</label><input className="lg-input" value={f.issuer || ''} onChange={(e) => setF({ ...f, issuer: e.target.value })} /></div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Issued</label><DateInput type="date" className="lg-input" value={(f.issuedDate || '').slice(0, 10)} onChange={(e) => setF({ ...f, issuedDate: e.target.value })} /></div>
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('expiryDate')}>Expires<RequiredMark /></label>
          <DateInput {...form.require('expiryDate', 'The expiry date', f.expiryDate)} type="date" className="lg-input"
            value={(f.expiryDate || '').slice(0, 10)} onChange={(e) => setF({ ...f, expiryDate: e.target.value })} />
          <div className="lg-hint">Required. Without it the product cannot tell a council the cover has lapsed, which is the only reason to hold the record.</div>
        </div>
        <div className="lg-flex-1"><label className="lg-label">Sum insured</label><input type="number" step="0.01" className="lg-input" value={f.coverAmount ?? ''} onChange={(e) => setF({ ...f, coverAmount: e.target.value })} /></div>
      </div>
      <label className="lg-label">Note</label>
      <input className="lg-input" value={f.note || ''} onChange={(e) => setF({ ...f, note: e.target.value })} />
      <div className="lg-hint">
        A renewal SUPERSEDES the certificate it replaces rather than overwriting it, because "were they covered in
        March" is a question asked after an incident.
      </div>
    </Modal>
  );
}

/* ---- Variations across every contract ------------------------------------ */
function Variations({ canEdit, canVary }: { canEdit: boolean; canVary: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [state, setState] = useState('submitted');
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const confirm = useConfirm();
  /* Read off the register rather than from a route of its own: a variation only
     exists on a contract, and one list that could disagree with the contract's
     own is one list too many. */
  const load = () => api.conList({ includeClosed: true })
    .then(async (cs) => {
      const all: any[] = [];
      for (const c of cs.filter((x: any) => Number(x.variationCount) > 0 || Number(x.variationsPending) > 0)) {
        try {
          const full = await api.conGet(c.id);
          for (const v of full.variations || []) all.push({ ...v, contract: c, contractId: c.id });
        } catch { /* a contract that cannot be read is reported by the register itself */ }
      }
      setRows(all); setErr(null);
    })
    .catch((e: any) => { setRows([]); setErr(e.message); });
  useEffect(() => { load(); }, []);
  const shown = state ? rows.filter((r) => r.state === state) : rows;
  const submit = async (v: any) => {
    const r = await confirm.ask({
      title: `Submit ${v.variationNumber} for approval?`,
      consequence: `It is routed up the reporting line to the first position whose delegation covers the contract's new total of ${fmtMoney(Number(v.contract.currentValue) + Number(v.valueChange))}. The contract's value does not change until the decision comes back approved.`,
      confirmLabel: 'Submit it',
    });
    if (r === null) return;
    try {
      const me = await api.conMe();
      const res = await api.conSubmitVariation(v.id, { requesterEmployeeId: me?.employeeId || undefined });
      setFlash(`${v.variationNumber} submitted as ${res.approvalReference}.`); load();
    } catch (e: any) { setErr(e.message); }
  };
  const cols: GridCol[] = [
    { key: 'variationNumber', label: 'Reference' },
    { key: 'contract', label: 'Contract', render: (r) => `${r.contract.contractNumber} ${r.contract.title}` },
    { key: 'contractor', label: 'Contractor', render: (r) => r.contract.contractor || '' },
    { key: 'kind', label: 'Kind', render: (r) => label(VARIATION_KINDS, r.kind) },
    { key: 'title', label: 'What is changing' },
    { key: 'valueChange', label: 'Value', align: 'right', render: (r) => signed(r.valueChange) },
    { key: 'timeChangeDays', label: 'Days', align: 'right', render: (r) => r.timeChangeDays || '' },
    { key: 'requestedAt', label: 'Requested', render: (r) => (r.requestedAt ? fmtDate(r.requestedAt) : '') },
    { key: 'approvalReference', label: 'Approval' },
    { key: 'decidedByName', label: 'Decided by' },
    { key: 'state', label: 'State', render: (r) => chip(VAR_STATE, r.state) },
  ];
  return (
    <Panel title="Variations" blurb="Every variation across every contract. A variation changes the contract only once it has been approved, and it is approved through the same inbox a leave request and a purchase go through, routed on the contract's new total rather than on the variation's own value.">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-3 lg-mb-3 lg-items-end lg-wrap">
        <div>
          <label className="lg-label">State</label>
          <select className="lg-input" value={state} onChange={(e) => setState(e.target.value)}>
            <option value="">Everything</option>
            {Object.entries(VAR_STATE).map(([k, v]) => <option key={k} value={k}>{v.l}</option>)}
          </select>
        </div>
        <div className="lg-hint lg-pb-2" >
          Approved: {signed(rows.filter((r) => r.state === 'approved').reduce((t, r) => t + Number(r.valueChange || 0), 0))} ·
          Waiting: {signed(rows.filter((r) => r.state === 'submitted').reduce((t, r) => t + Number(r.valueChange || 0), 0))}
        </div>
      </div>
      <DataGrid gridId="contracts-variations" rows={shown} error={err} columns={cols}
        actions={canVary ? [{ label: 'Submit', onClick: submit, hide: (r) => r.state !== 'draft' }] : []}
        empty={emptyState('No variations in that state.', 'A variation is drafted on the contract itself, where the contract\'s current value and end date are in front of you.')} />
      {confirm.node}
      {!canEdit && <div className="lg-hint">You are reading this register. Drafting a variation needs contract edit, and submitting one needs the variation permission.</div>}
    </Panel>
  );
}

/* ---- Milestones across every contract ------------------------------------ */
function Milestones({ canEdit }: { canEdit: boolean }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const confirm = useConfirm();
  const load = () => api.conDashboard().then((r) => { setD(r); setErr(null); }).catch((e: any) => { setD(null); setErr(e.message); });
  useEffect(() => { load(); }, []);
  const decide = async (m: any, state: string) => {
    const r = await confirm.ask({
      title: `Mark "${m.name}" ${state}?`,
      consequence: state === 'met'
        ? 'Recorded as met today.'
        : 'Recorded as MISSED, which is a fact about the contractor that the performance score and the next tender evaluation both read.',
      confirmLabel: `Mark it ${state}`, danger: state === 'missed',
    });
    if (r === null) return;
    try { await api.conDecideMilestone(m.id, { state }); setFlash(`Marked ${state}.`); load(); }
    catch (e: any) { setErr(e.message); }
  };
  const cols: GridCol[] = [
    { key: 'dueDate', label: 'Due', render: (r) => (<>{fmtDate(r.dueDate)}{Number(r.daysToDue) < 0
      ? <span className="lg-hint lg-block lg-contracts-workspace__text-red-550">{Math.abs(Number(r.daysToDue))} days ago</span>
      : <span className="lg-hint lg-block" >{Number(r.daysToDue)} days</span>}</>) },
    { key: 'kind', label: 'Kind', render: (r) => label(MILESTONE_KINDS, r.kind) },
    { key: 'name', label: 'What has to happen' },
    { key: 'contractNumber', label: 'Contract', render: (r) => `${r.contractNumber} ${r.contractTitle}` },
    { key: 'ownerName', label: 'Owner', render: (r) => (r.ownerName || <span className="lg-empty">nobody</span>) },
    { key: 'value', label: 'Worth', align: 'right', render: (r) => (r.value == null ? '' : fmtMoney(r.value)) },
  ];
  return (
    <Panel title="Milestones and reviews" blurb="What falls due across every contract in the next sixty days, and anything already past. The kind most worth watching is a date the council has to WRITE by: a term requiring notice either way renews itself when nobody does, and the council then cannot go to market.">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {!d ? (err ? null : <div className="lg-empty">Loading…</div>) : (
        <>
          <div className="lg-flex lg-gap-6 lg-wrap lg-mb-3 lg-fs-md lg-contracts-workspace__box-blue-750">
            <span>Due in sixty days: <b>{d.milestonesDue}</b></span>
            <span>Already past: <b className={`${(d.milestonesOverdue) ? 'lg-contracts-workspace__b-i4--v1a' : ''}`}>{d.milestonesOverdue}</b></span>
          </div>
          <DataGrid gridId="contracts-milestones" rows={d.milestoneList || []} error={err} columns={cols}
            actions={canEdit ? [
              { label: 'Met', onClick: (r) => decide(r, 'met') },
              { label: 'Missed', danger: true, onClick: (r) => decide(r, 'missed') },
            ] : []}
            empty={emptyState('Nothing falls due in the next sixty days.', 'A milestone appears here once it has a due date, which is set on the contract. Waiving or cancelling one is done there too, because both need a reason.')} />
        </>
      )}
      {confirm.node}
    </Panel>
  );
}

/* ---- Retentions and guarantees ------------------------------------------- */
function Securities({ canVary }: { canVary: boolean }) {
  const [d, setD] = useState<any>(null);
  const [within, setWithin] = useState('');
  const [release, setRelease] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const load = () => api.conSecurities(within === '' ? undefined : Number(within))
    .then((r) => { setD(r); setErr(null); }).catch((e: any) => { setD(null); setErr(e.message); });
  useEffect(() => { load(); }, [within]);
  const cols: GridCol[] = [
    { key: 'releaseDue', label: 'Release due', render: (r) => (r.releaseDue
      ? <>{fmtDate(r.releaseDue)}{Number(r.daysToRelease) < 0
        ? <span className="lg-hint lg-block lg-contracts-workspace__text-red-550">{Math.abs(Number(r.daysToRelease))} days ago</span> : null}</>
      : <span className="lg-empty">not set</span>) },
    { key: 'kind', label: 'Kind', render: (r) => label(SECURITY_KINDS, r.kind) },
    { key: 'reference', label: 'Reference' },
    { key: 'institution', label: 'Institution' },
    { key: 'amount', label: 'Amount', align: 'right', render: (r) => fmtMoney(r.amount) },
    { key: 'contractNumber', label: 'Contract', render: (r) => `${r.contractNumber} ${r.contractTitle}` },
    { key: 'contractor', label: 'Contractor' },
    { key: 'expiryDate', label: 'Expires', render: (r) => (r.expiryDate ? fmtDate(r.expiryDate) : '') },
    { key: 'ownerName', label: 'Owner' },
  ];
  return (
    <Panel title="Retentions and guarantees held" blurb="Money and bank guarantees the council is holding, and the date each one has to be given back. This is the obligation most often missed, because nothing goes wrong when it is missed except to the contractor whose money or bank facility is tied up.">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {!d ? (err ? null : <div className="lg-empty">Loading…</div>) : (
        <>
          {!!(d.expiringBeforeRelease || []).length && (
            <div className="lg-err" role="alert">
              <strong>{d.expiringBeforeRelease.length} guarantee expires on its own terms BEFORE the council is due to release it.</strong>{' '}
              This is the one case where doing nothing costs the council rather than the contractor: the security is
              gone and the obligation it secured is not. Ask for an extension, or call on it.
            </div>
          )}
          <div className="lg-flex lg-gap-3 lg-mb-3 lg-items-end lg-wrap">
            <div>
              <label className="lg-label">Due within</label>
              <select className="lg-input" value={within} onChange={(e) => setWithin(e.target.value)}>
                <option value="">Everything held</option>
                <option value="30">30 days</option><option value="60">60 days</option><option value="90">90 days</option>
              </select>
            </div>
            <div className="lg-hint lg-pb-2" >
              Total held: <b>{fmtMoney(d.totalHeld)}</b> across {d.held.length} item(s)
              {d.overdue.length ? `, ${d.overdue.length} past its release date` : ''}
            </div>
          </div>
          <DataGrid gridId="contracts-securities" rows={d.held} error={err} columns={cols}
            actions={canVary ? [{ label: 'Release', onClick: (r) => setRelease(r) }] : []}
            empty={emptyState('Nothing is held.', 'A retention withheld from progress payments and a bank guarantee lodged at award both belong here, recorded on the contract with the date the council has to give them back.')} />
        </>
      )}
      {release && <ReleaseDialog security={release} onClose={() => setRelease(null)}
        onSaved={(msg) => { setRelease(null); setFlash(msg); load(); }} />}
    </Panel>
  );
}

/* ---- Contractor compliance ----------------------------------------------- */
function Compliance({ canEdit }: { canEdit: boolean }) {
  const [d, setD] = useState<any>(null);
  const [problemsOnly, setProblemsOnly] = useState(true);
  const [open, setOpen] = useState<any | null>(null);
  const [doc, setDoc] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const load = () => api.conCompliance(problemsOnly).then((r) => { setD(r); setErr(null); }).catch((e: any) => { setD(null); setErr(e.message); });
  useEffect(() => { load(); }, [problemsOnly]);
  const cols: GridCol[] = [
    { key: 'name', label: 'Contractor' },
    { key: 'creditorNumber', label: 'Creditor', defaultHidden: true },
    { key: 'categories', label: 'Working on', render: (r) => (r.categories || <span className="lg-empty">no open contract</span>) },
    { key: 'openContracts', label: 'Contracts', align: 'right' },
    { key: 'documents', label: 'Documents held', align: 'right' },
    { key: 'missingMandatory', label: 'Missing', align: 'right', render: (r) => (Number(r.missingMandatory) ? <b className="lg-contracts-workspace__text-red-550">{r.missingMandatory}</b> : 0) },
    { key: 'expired', label: 'Expired', align: 'right', render: (r) => (Number(r.expired) ? <b className="lg-contracts-workspace__text-red-550">{r.expired}</b> : 0) },
    { key: 'expiring', label: 'Expiring', align: 'right', render: (r) => (Number(r.expiring) ? <b className="lg-text-warning">{r.expiring}</b> : 0) },
    { key: 'nextExpiry', label: 'Next expiry', render: (r) => (r.nextExpiry ? fmtDate(r.nextExpiry) : '') },
    { key: 'compliant', label: 'State', render: (r) => (r.compliant
      ? <StatusChip label="Compliant" color="var(--lg-success)" /> : <StatusChip label="Not compliant" color="var(--lg-red-550)" />) },
  ];
  return (
    <Panel title="Contractor compliance" blurb="Insurance certificates, workers compensation, SafeWork licences and the council's own inductions, for every contractor the council has engaged. A certificate that has EXPIRED and one that was never supplied are both failures, and the second only shows up because the council keeps a list of what every contractor must hold.">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {!d ? (err ? null : <div className="lg-empty">Loading…</div>) : (
        <>
          <div className="lg-flex lg-gap-3 lg-mb-3 lg-items-end lg-wrap">
            <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-pb-2" >
              <input type="checkbox" checked={problemsOnly} onChange={(e) => setProblemsOnly(e.target.checked)} /> Only the ones with a problem
            </label>
            <div className="lg-hint lg-pb-2" >
              {d.total} engaged contractor(s) · <b className={`${(d.notCompliant) ? 'lg-contracts-workspace__b-i5--v1a' : ''}`}>{d.notCompliant} not compliant</b> ·
              {' '}{d.expiringSoon} with something expiring inside {d.noticeDays} days
            </div>
            {canEdit && <button className="lg-btn--ghost" onClick={() => setDoc({})}>Log a certificate</button>}
          </div>
          <DataGrid gridId="contracts-compliance" rows={d.contractors} error={err} columns={cols}
            onRowClick={(r) => api.conComplianceFor(r.creditorId).then((x) => setOpen({ ...x, name: r.name })).catch((e: any) => setErr(e.message))}
            actions={[{ label: 'Open', onClick: (r) => api.conComplianceFor(r.creditorId).then((x) => setOpen({ ...x, name: r.name })).catch((e: any) => setErr(e.message)) }]}
            empty={emptyState(problemsOnly ? 'Every engaged contractor is compliant.' : 'No contractor has been engaged yet.',
              problemsOnly
                ? 'Nothing has expired and no mandatory document is missing. Untick the filter above to see every contractor.'
                : 'A contractor appears here once a contract names them. What they must hold is set up under Contract Types and Checklists.')} />
        </>
      )}
      {open && <ComplianceDrawer data={open} canEdit={canEdit} onClose={() => setOpen(null)}
        onLog={() => setDoc({ creditorId: open.creditorId })} />}
      {doc && <ComplianceDocEditor doc={doc} onClose={() => setDoc(null)}
        onSaved={() => { setDoc(null); setFlash('Logged.'); load(); if (open) api.conComplianceFor(open.creditorId).then((x) => setOpen({ ...x, name: open.name })).catch(() => undefined); }} />}
    </Panel>
  );
}

function ComplianceDrawer({ data, canEdit, onClose, onLog }:
{ data: any; canEdit: boolean; onClose: () => void; onLog: () => void }) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  return (
    <div className="lg-overlay" onClick={onClose}>
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="lg-drawer lg-contracts-workspace__box-w860-no-outline" onClick={(e) => e.stopPropagation()}>
        <div className="lg-drawer-head">
          <div>
            <div id={titleId}>{data.name}</div>
            <div className="lg-fs-sm lg-fw-400 lg-contracts-workspace__box-faded">
              {data.compliant ? 'Compliant' : 'NOT COMPLIANT'} · {(data.documents || []).length} document(s) held
            </div>
          </div>
          <button className="lg-close-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="lg-drawer-body">
          {!data.compliant && (
            <div className="lg-err" role="alert">
              {data.reasons.join('; ')}.{' '}
              {data.blocksOrders
                ? 'This council has set procurement to refuse an order against a contractor whose mandatory documents are not current.'
                : 'An order can still be raised, and the certificate should be chased before anybody is on site.'}
            </div>
          )}
          {canEdit && <div className="lg-mb-3"><button className="lg-btn" onClick={onLog}>Log a certificate</button></div>}
          <Section title="Held">
            <table className="lg-w-full lg-collapse">
              <thead><tr>
                <th className="lg-th--last">Document</th><th className="lg-th--last">Reference</th><th className="lg-th--last">Issuer</th>
                <th className="lg-th--last">Issued</th><th className="lg-th--last">Expires</th>
                <th className="lg-text-right lg-th--last lg-contracts-workspace__head-align-left">Cover</th><th className="lg-th--last">State</th>
              </tr></thead>
              <tbody>
                {(data.documents || []).map((dd: any) => (
                  <tr key={dd.id} className={`${((dd.hasExpired)) ? 'lg-contracts-workspace__tr-i13--v1a' : ''}`}>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{dd.requirementName || dd.name}{dd.contractNumber ? <span className="lg-hint lg-block" >for {dd.contractNumber}</span> : null}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{dd.reference || ''}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{dd.issuer || ''}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{dd.issuedDate ? fmtDate(dd.issuedDate) : ''}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{dd.expiryDate ? fmtDate(dd.expiryDate) : <span className="lg-empty">not recorded</span>}</td>
                    <td className="lg-fs-base lg-text-right lg-tabular lg-contracts-workspace__cell-rule-bottom-padded">{dd.coverAmount == null ? '' : fmtMoney(dd.coverAmount)}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{dd.hasExpired
                      ? <StatusChip label={`Expired ${Math.abs(Number(dd.daysToExpiry))} days ago`} color="var(--lg-red-550)" />
                      : (Number(dd.daysToExpiry) <= Number(data.noticeDays)
                        ? <StatusChip label={`${Number(dd.daysToExpiry)} days left`} color="var(--lg-warning)" />
                        : <StatusChip label="Current" color="var(--lg-success)" />)}</td>
                  </tr>
                ))}
                {!(data.documents || []).length && <tr><td colSpan={7} className="lg-empty">Nothing held at all.</td></tr>}
              </tbody>
            </table>
          </Section>
          <Section title="Never supplied">
            <table className="lg-w-full lg-collapse">
              <thead><tr><th className="lg-th--last">Document</th><th className="lg-th--last">Why the council asks for it</th><th className="lg-th--last">State</th></tr></thead>
              <tbody>
                {(data.missing || []).map((r: any) => (
                  <tr key={r.id} className={`${((r.isMandatory)) ? 'lg-contracts-workspace__tr-i14--v1a' : ''}`}>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{r.name}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{r.description}</td>
                    <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded"><StatusChip label={r.isMandatory ? 'Missing, mandatory' : 'Missing'} color={r.isMandatory ? 'var(--lg-red-550)' : 'var(--lg-warning)'} /></td>
                  </tr>
                ))}
                {!(data.missing || []).length && <tr><td colSpan={3} className="lg-empty">Every document the council requires of this contractor is held and current.</td></tr>}
              </tbody>
            </table>
          </Section>
        </div>
      </div>
    </div>
  );
}

/* ---- Contractor performance ---------------------------------------------- */
function Performance({ canPerformance }: { canPerformance: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [detail, setDetail] = useState<any[]>([]);
  const [score, setScore] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const load = () => {
    if (!canPerformance) return;
    api.conPerformanceSummary().then(setRows).catch((e: any) => setErr(e.message));
    api.conPerformance().then(setDetail).catch(() => setDetail([]));
  };
  useEffect(() => { load(); }, [canPerformance]);
  if (!canPerformance) {
    return (
      <Panel title="Contractor performance" blurb="Scores against quality, timeliness, safety, cost control and communication, for every contractor the council has engaged.">
        <div className="lg-err" role="alert">
          This screen needs the contractor performance permission. It is separate from the rest of contract management
          on purpose: a performance comment is a frank note about a named company and sometimes a named person, and the
          server does not send it to a screen that may not show it.
        </div>
      </Panel>
    );
  }
  const cols: GridCol[] = [
    { key: 'name', label: 'Contractor' },
    { key: 'scoreCount', label: 'Scores', align: 'right' },
    { key: 'averageOverall', label: 'Overall', align: 'right', render: (r) => (r.averageOverall == null ? '' : Number(r.averageOverall).toFixed(2)) },
    { key: 'averageQuality', label: 'Quality', align: 'right', render: (r) => (r.averageQuality == null ? '' : Number(r.averageQuality).toFixed(2)) },
    { key: 'averageTimeliness', label: 'Timeliness', align: 'right', render: (r) => (r.averageTimeliness == null ? '' : Number(r.averageTimeliness).toFixed(2)) },
    { key: 'averageSafety', label: 'Safety', align: 'right', render: (r) => (r.averageSafety == null ? '' : Number(r.averageSafety).toFixed(2)) },
    { key: 'latestPeriod', label: 'Latest', render: (r) => (r.latestPeriod ? fmtDate(r.latestPeriod) : '') },
    { key: 'wouldNotEngageAgain', label: 'Would not engage again', align: 'right',
      render: (r) => (Number(r.wouldNotEngageAgain) ? <b className="lg-contracts-workspace__text-red-550">{r.wouldNotEngageAgain}</b> : 0) },
    { key: 'noticesEver', label: 'Notices ever', align: 'right',
      render: (r) => (Number(r.noticesEver) ? <b className="lg-text-warning">{r.noticesEver}</b> : 0) },
  ];
  return (
    <Panel title="Contractor performance" blurb="What the next tender evaluation reads. Scored per contract per period against quality, timeliness, safety, cost control and communication, with the number of non-compliance notices a contractor has ever been sent beside it.">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-mb-3"><button className="lg-btn" onClick={() => setScore({ periodEnd: today() })}>Score a contractor</button></div>
      <DataGrid gridId="contracts-performance" rows={rows} error={err} columns={cols}
        empty={emptyState('Nobody has been scored.', 'A score is recorded on a contract, usually at closure, because by the next procurement nobody remembers. The closure checklist asks for one before a contract can be closed.')} />
      <Section title="Every score">
        <PerformanceTable rows={detail} />
      </Section>
      {score && <PerformanceEditor score={score} onClose={() => setScore(null)}
        onSaved={() => { setScore(null); setFlash('Scored.'); load(); }} />}
    </Panel>
  );
}

/* ---- Lessons learned ----------------------------------------------------- */
function Lessons({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [types, setTypes] = useState<any[]>([]);
  const [typeId, setTypeId] = useState('');
  const [category, setCategory] = useState('');
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const load = () => api.conLessons({ contractTypeId: typeId, category, q })
    .then((r) => { setRows(r); setErr(null); }).catch((e: any) => { setRows([]); setErr(e.message); });
  useEffect(() => { load(); }, [typeId, category, q]);
  useEffect(() => { api.conTypes().then(setTypes).catch(() => setTypes([])); }, []);
  const cols: GridCol[] = [
    { key: 'title', label: 'Lesson' },
    { key: 'category', label: 'Category', render: (r) => label(LESSON_CATEGORIES, r.category) },
    { key: 'typeName', label: 'Kind of contract', render: (r) => (r.typeName || <span className="lg-empty">any kind</span>) },
    { key: 'whatToChange', label: 'What to do differently' },
    { key: 'contractNumber', label: 'From', render: (r) => (r.contractNumber ? `${r.contractNumber} ${r.contractTitle}` : '') },
    { key: 'changesTemplate', label: 'Changes the wording', render: (r) => (r.changesTemplate
      ? <StatusChip label={r.templateChangedAt ? `Done ${fmtDate(r.templateChangedAt)}` : 'Not yet done'} color={r.templateChangedAt ? 'var(--lg-success)' : 'var(--lg-warning)'} />
      : '') },
    { key: 'createdAt', label: 'Recorded', render: (r) => `${fmtDate(r.createdAt)}${r.recordedByName ? ` · ${r.recordedByName}` : ''}` },
  ];
  return (
    <Panel title="Lessons learned" blurb="One paragraph per lesson, written while it was fresh, read by whoever writes the next contract of the same kind. That is why a lesson is filed against the TYPE as well as against the contract it came from.">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-3 lg-mb-3 lg-items-end lg-wrap">
        <div className="lg-flex-1 lg-contracts-workspace__div-i6"><label className="lg-label">Search</label><input className="lg-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Anything in the lesson" /></div>
        <div><label className="lg-label">Kind of contract</label><select className="lg-input" value={typeId} onChange={(e) => setTypeId(e.target.value)}><option value="">Every kind</option>{types.map((t) => <option key={t.id} value={t.id}>{t.code} {t.name}</option>)}</select></div>
        <div><label className="lg-label">Category</label><select className="lg-input" value={category} onChange={(e) => setCategory(e.target.value)}><option value="">Everything</option>{LESSON_CATEGORIES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
      </div>
      <DataGrid gridId="contracts-lessons" rows={rows} error={err} columns={cols}
        onCreate={canEdit ? () => setEdit({ category: 'delivery' }) : undefined}
        createLabel="Record a lesson"
        actions={canEdit ? [{ label: 'Edit', onClick: (r) => setEdit(r) }] : []}
        empty={emptyState('No lessons recorded.', 'The closure checklist asks for one on every contract. A lesson with no change attached is a complaint, so each one says what to do differently next time.')} />
      {edit && <LessonEditor lesson={edit} onClose={() => setEdit(null)}
        onSaved={() => { setEdit(null); setFlash('Recorded.'); load(); }} />}
    </Panel>
  );
}

/* ---- Contract types, their checklists and the compliance list ------------ */
function Types({ canConfig }: { canConfig: boolean }) {
  const [types, setTypes] = useState<any[]>([]);
  const [reqs, setReqs] = useState<any[]>([]);
  const [open, setOpen] = useState<any | null>(null);
  const [edit, setEdit] = useState<any | null>(null);
  const [req, setReq] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const load = () => {
    api.conTypes().then(setTypes).catch((e: any) => setErr(e.message));
    api.conRequirements().then(setReqs).catch((e: any) => setErr(e.message));
  };
  useEffect(() => { load(); }, []);
  return (
    <Panel title="Contract types and checklists" blurb="The kinds of contract a council enters, and what has to be true before each kind is executed and before it can be closed.">
      <Explainer summary="Why the checklists arrive filled in, and what you may change">
        The checklists that ship are statutory and insurance prerequisites rather than preferences,
        which is why this is the one place in the product where a council&rsquo;s procedure arrives
        filled in. Every item is editable and says why it is there.
      </Explainer>
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <Section title="Types">
        <table className="lg-w-full lg-collapse">
          <thead><tr>
            <th className="lg-th--last">Code</th><th className="lg-th--last">Name</th><th className="lg-th--last">Category</th>
            <th className="lg-text-right lg-th--last lg-contracts-workspace__head-align-left">Notice days</th>
            <th className="lg-text-right lg-th--last lg-contracts-workspace__head-align-left">Defects months</th>
            <th className="lg-text-right lg-th--last lg-contracts-workspace__head-align-left">Planning items</th>
            <th className="lg-text-right lg-th--last lg-contracts-workspace__head-align-left">Closure items</th>
            <th className="lg-text-right lg-th--last lg-contracts-workspace__head-align-left">Contracts</th>
            <th className="lg-th--last">Offered</th><th className="lg-text-right lg-th--last lg-contracts-workspace__head-align-left">&nbsp;</th>
          </tr></thead>
          <tbody>
            {types.map((t) => (
              <tr key={t.id}>
                <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{t.code}</td>
                <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{t.name}{t.expectsTender ? <StatusChip label="Normally tendered" color="var(--lg-warning)" /> : null}</td>
                <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{t.category || ''}</td>
                <td className="lg-fs-base lg-text-right lg-tabular lg-contracts-workspace__cell-rule-bottom-padded">{t.noticeDays}</td>
                <td className="lg-fs-base lg-text-right lg-tabular lg-contracts-workspace__cell-rule-bottom-padded">{t.defectsMonths ?? ''}</td>
                <td className="lg-fs-base lg-text-right lg-tabular lg-contracts-workspace__cell-rule-bottom-padded">{t.planningItems}</td>
                <td className="lg-fs-base lg-text-right lg-tabular lg-contracts-workspace__cell-rule-bottom-padded">{t.closureItems}</td>
                <td className="lg-fs-base lg-text-right lg-tabular lg-contracts-workspace__cell-rule-bottom-padded">{t.contracts}</td>
                <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{t.isActive ? <StatusChip label="Offered" color="var(--lg-success)" /> : <StatusChip label="Retired" color={MUT} />}</td>
                <td className="lg-text-right lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">
                  <button className="lg-btn--sm" onClick={() => api.conType(t.id).then(setOpen).catch((e: any) => setErr(e.message))}>Checklists</button>
                  {canConfig && <button className="lg-btn--sm lg-ml-2" onClick={() => setEdit(t)}>Edit</button>}
                </td>
              </tr>
            ))}
            {!types.length && <tr><td colSpan={10} className="lg-empty">No contract types. A contract cannot be classified until there is something to classify it as, and until then it has no checklist.</td></tr>}
          </tbody>
        </table>
        {canConfig && <button className="lg-btn--ghost lg-mt-2" onClick={() => setEdit({ noticeDays: 90, isActive: true, sortOrder: 100 })}>Add a type</button>}
      </Section>

      <Section title="What every contractor must hold">
        <div className="lg-hint lg-mb-2" >
          This list is what makes MISSING computable. Without it the product could only report on documents it holds,
          and a contractor who has never supplied a public liability certificate would look perfectly in order because
          nothing of theirs had expired.
        </div>
        <table className="lg-w-full lg-collapse">
          <thead><tr>
            <th className="lg-th--last">Code</th><th className="lg-th--last">Document</th><th className="lg-th--last">Applies to</th>
            <th className="lg-th--last">Mandatory</th><th className="lg-text-right lg-th--last lg-contracts-workspace__head-align-left">Notice days</th>
            <th className="lg-text-right lg-th--last lg-contracts-workspace__head-align-left">Held</th><th className="lg-th--last">Offered</th>
            <th className="lg-text-right lg-th--last lg-contracts-workspace__head-align-left">&nbsp;</th>
          </tr></thead>
          <tbody>
            {reqs.map((r) => (
              <tr key={r.id}>
                <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{r.code}</td>
                <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{r.name}{r.description && <div className="lg-hint lg-mt-1" >{r.description}</div>}</td>
                <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{r.appliesToCategory || <span className="lg-empty">every contract</span>}</td>
                <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{r.isMandatory ? 'Yes' : <span className="lg-empty">optional</span>}</td>
                <td className="lg-fs-base lg-text-right lg-tabular lg-contracts-workspace__cell-rule-bottom-padded">{r.noticeDays}</td>
                <td className="lg-fs-base lg-text-right lg-tabular lg-contracts-workspace__cell-rule-bottom-padded">{r.documents}</td>
                <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{r.isActive ? <StatusChip label="Offered" color="var(--lg-success)" /> : <StatusChip label="Retired" color={MUT} />}</td>
                <td className="lg-text-right lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{canConfig && <button className="lg-btn--sm" onClick={() => setReq(r)}>Edit</button>}</td>
              </tr>
            ))}
            {!reqs.length && <tr><td colSpan={8} className="lg-empty">Nothing required. With this list empty, the product can only report on certificates it has been given.</td></tr>}
          </tbody>
        </table>
        {canConfig && <button className="lg-btn--ghost lg-mt-2" onClick={() => setReq({ isMandatory: true, noticeDays: 30, isActive: true, sortOrder: 100 })}>Add a requirement</button>}
      </Section>

      {open && <TypeDrawer type={open} canConfig={canConfig} onClose={() => setOpen(null)}
        onChanged={() => { api.conType(open.id).then(setOpen).catch(() => setOpen(null)); load(); }} />}
      {edit && <TypeEditor type={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); setFlash('Saved.'); load(); }} />}
      {req && <RequirementEditor req={req} onClose={() => setReq(null)} onSaved={() => { setReq(null); setFlash('Saved.'); load(); }} />}
    </Panel>
  );
}

function TypeDrawer({ type, canConfig, onClose, onChanged }:
{ type: any; canConfig: boolean; onClose: () => void; onChanged: () => void }) {
  const dialog = useDialog(onClose);
  const titleId = useId();
  const confirm = useConfirm();
  const { setFlash, flashRegion } = useFlash();
  const [item, setItem] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const remove = async (i: any) => {
    const r = await confirm.ask({
      title: `Remove "${i.label}" from ${type.code}?`,
      consequence: 'It stops being presented on NEW contracts of this kind. Nothing already on a contract changes: a tick is the evidence that the item was done while it was required, and removing the procedure should not remove the evidence.',
      confirmLabel: 'Remove it', danger: true,
    });
    if (r === null) return;
    try { const res = await api.conDeleteTypeChecklistItem(i.id); setFlash(res.note || 'Removed.'); onChanged(); }
    catch (e: any) { setErr(e.message); }
  };
  const table = (phase: string) => (
    <table className="lg-w-full lg-collapse">
      <thead><tr><th className="lg-th--last">Item</th><th className="lg-th--last">Required</th><th className="lg-text-right lg-th--last lg-contracts-workspace__head-align-left">Order</th><th className="lg-text-right lg-th--last lg-contracts-workspace__head-align-left">&nbsp;</th></tr></thead>
      <tbody>
        {(type.checklist || []).filter((i: any) => i.phase === phase).map((i: any) => (
          <tr key={i.id}>
            <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{i.label}{i.detail && <div className="lg-hint lg-mt-1" >{i.detail}</div>}</td>
            <td className="lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">{i.isRequired ? 'Yes' : <span className="lg-empty">optional</span>}</td>
            <td className="lg-fs-base lg-text-right lg-tabular lg-contracts-workspace__cell-rule-bottom-padded">{i.sortOrder}</td>
            <td className="lg-text-right lg-fs-base lg-contracts-workspace__cell-rule-bottom-padded">
              {canConfig && <button className="lg-btn--sm" onClick={() => setItem({ ...i, contractTypeId: type.id })}>Edit</button>}
              {canConfig && <button className="lg-btn--sm lg-ml-2" onClick={() => remove(i)}>Remove</button>}
            </td>
          </tr>
        ))}
        {!(type.checklist || []).filter((i: any) => i.phase === phase).length
          && <tr><td colSpan={4} className="lg-empty">Nothing in this checklist.</td></tr>}
      </tbody>
    </table>
  );
  return (
    <div className="lg-overlay" onClick={onClose}>
      <div ref={dialog.ref} onKeyDown={dialog.onKeyDown} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
        className="lg-drawer lg-contracts-workspace__box-w880-no-outline" onClick={(e) => e.stopPropagation()}>
        <div className="lg-drawer-head">
          <div>
            <div id={titleId}>{type.code} {type.name}</div>
            <div className="lg-fs-sm lg-fw-400 lg-contracts-workspace__box-faded">
              {type.category || 'no category'} · owner told {type.noticeDays} days before the end date
              {type.defectsMonths ? ` · ${type.defectsMonths} month defects liability` : ''}
            </div>
          </div>
          <button className="lg-close-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="lg-drawer-body">
          {flashRegion}
          {err && <div className="lg-err" role="alert">{err}</div>}
          {type.description && <div className="lg-hint lg-mb-3" >{type.description}</div>}
          {canConfig && (
            <div className="lg-flex lg-gap-2 lg-mb-3 lg-wrap">
              <button className="lg-btn--ghost" onClick={() => setItem({ contractTypeId: type.id, phase: 'planning', isRequired: true, sortOrder: 500 })}>Add a planning item</button>
              <button className="lg-btn--ghost" onClick={() => setItem({ contractTypeId: type.id, phase: 'closure', isRequired: true, sortOrder: 500 })}>Add a closure item</button>
            </div>
          )}
          <Section title="Planning: what has to be true before the contract is executed">{table('planning')}</Section>
          <Section title="Closure: what has to be resolved before the contract can be closed">{table('closure')}</Section>
          {type.templateText && <Section title="The council's wording for this kind of contract"><div className="lg-pre-wrap lg-fs-md">{type.templateText}</div></Section>}
        </div>
      </div>
      {item && <TypeChecklistEditor item={item} onClose={() => setItem(null)}
        onSaved={() => { setItem(null); setFlash('Saved.'); onChanged(); }} />}
      {confirm.node}
    </div>
  );
}

function TypeEditor({ type, onClose, onSaved }: { type: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...type });
  const [err, setErr] = useState<string | null>(null);
  async function save() { try { await api.conSaveType(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title={type.id ? `${type.code} ${type.name}` : 'Add a contract type'} width={640} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('code')}>Code<RequiredMark /></label>
          <input {...form.require('code', 'The code', f.code)} className="lg-input" value={f.code || ''} onChange={(e) => setF({ ...f, code: e.target.value })} />
        </div>
        <div className="lg-flex-2">
          <label className="lg-label" htmlFor={form.id('name')}>Name<RequiredMark /></label>
          <input {...form.require('name', 'The name', f.name)} className="lg-input" value={f.name || ''} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </div>
      </div>
      <label className="lg-label">Description</label>
      <textarea className="lg-input lg-contracts-workspace__textarea-min-h48" value={f.description || ''} onChange={(e) => setF({ ...f, description: e.target.value })} />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Category</label><input className="lg-input" value={f.category || ''} onChange={(e) => setF({ ...f, category: e.target.value })} /></div>
        <div className="lg-flex-1">
          <label className="lg-label">Notice days</label>
          <input type="number" className="lg-input" value={f.noticeDays ?? 90} onChange={(e) => setF({ ...f, noticeDays: e.target.value })} />
          <div className="lg-hint">How long before the end date the owner is told. Zero means never.</div>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Defects liability, months</label>
          <input type="number" className="lg-input" value={f.defectsMonths ?? ''} onChange={(e) => setF({ ...f, defectsMonths: e.target.value })} />
          <div className="lg-hint">Used to compute the defects date from practical completion. The last retention cannot be released before it.</div>
        </div>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Retention, per cent</label>
          <input type="number" step="0.1" className="lg-input" value={f.retentionPercent ?? ''} onChange={(e) => setF({ ...f, retentionPercent: e.target.value })} />
          <div className="lg-hint">Advisory. What is actually withheld is a commercial term of the particular contract.</div>
        </div>
        <div className="lg-flex-1"><label className="lg-label">Order in the list</label><input type="number" className="lg-input" value={f.sortOrder ?? 100} onChange={(e) => setF({ ...f, sortOrder: e.target.value })} /></div>
      </div>
      <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-contracts-workspace__label-spaced-2">
        <input type="checkbox" checked={f.expectsTender === true} onChange={(e) => setF({ ...f, expectsTender: e.target.checked })} />
        This kind of contract normally goes to tender
      </label>
      <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-contracts-workspace__label-spaced-2">
        <input type="checkbox" checked={f.isActive !== false} onChange={(e) => setF({ ...f, isActive: e.target.checked })} />
        Offered when a contract is classified
      </label>
      <label className="lg-label">The council's wording for this kind of contract</label>
      <textarea className="lg-input lg-contracts-workspace__textarea-min-h72" value={f.templateText || ''} onChange={(e) => setF({ ...f, templateText: e.target.value })} />
      <div className="lg-hint">Nothing is shipped here, because a council's contract wording comes from its lawyers.</div>
    </Modal>
  );
}

function TypeChecklistEditor({ item, onClose, onSaved }: { item: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...item });
  const [err, setErr] = useState<string | null>(null);
  async function save() { try { await api.conSaveTypeChecklistItem(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title={item.id ? 'Edit the checklist item' : `Add a ${f.phase === 'closure' ? 'closure' : 'planning'} item`} width={600} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <label className="lg-label" htmlFor={form.id('label')}>What has to be done<RequiredMark /></label>
      <input {...form.require('label', 'The item', f.label)} className="lg-input" value={f.label || ''} onChange={(e) => setF({ ...f, label: e.target.value })} />
      <label className="lg-label">Why it is on the list</label>
      <textarea className="lg-input lg-contracts-workspace__textarea-min-h60" value={f.detail || ''} onChange={(e) => setF({ ...f, detail: e.target.value })} />
      <div className="lg-hint">A checklist item an officer cannot see the point of is an item that gets ticked without being done.</div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Phase</label>
          <select className="lg-input" value={f.phase || 'planning'} onChange={(e) => setF({ ...f, phase: e.target.value })}>
            <option value="planning">Planning, before execution</option>
            <option value="closure">Closure, before the contract can close</option>
          </select>
        </div>
        <div className="lg-flex-1"><label className="lg-label">Order</label><input type="number" className="lg-input" value={f.sortOrder ?? 500} onChange={(e) => setF({ ...f, sortOrder: e.target.value })} /></div>
      </div>
      <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-contracts-workspace__label-spaced-2">
        <input type="checkbox" checked={f.isRequired !== false} onChange={(e) => setF({ ...f, isRequired: e.target.checked })} />
        Required
      </label>
      <div className="lg-hint">A required CLOSURE item stops the contract being closed until it is ticked, which is what the closure workflow is.</div>
    </Modal>
  );
}

function RequirementEditor({ req, onClose, onSaved }: { req: any; onClose: () => void; onSaved: () => void }) {
  const form = useDialogForm();
  const [f, setF] = useState<any>({ ...req });
  const [err, setErr] = useState<string | null>(null);
  async function save() { try { await api.conSaveRequirement(f); onSaved(); } catch (e: any) { setErr(e.message); } }
  return (
    <Modal title={req.id ? `${req.code} ${req.name}` : 'Add a compliance requirement'} width={600} onClose={onClose}
      foot={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(save)} className="lg-btn">Save</button></>}>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {form.banner}
      {form.requiredLegend}
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label" htmlFor={form.id('code')}>Code<RequiredMark /></label>
          <input {...form.require('code', 'The code', f.code)} className="lg-input" value={f.code || ''} onChange={(e) => setF({ ...f, code: e.target.value })} />
        </div>
        <div className="lg-flex-2">
          <label className="lg-label" htmlFor={form.id('name')}>Document<RequiredMark /></label>
          <input {...form.require('name', 'The name', f.name)} className="lg-input" value={f.name || ''} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </div>
      </div>
      <label className="lg-label">Why the council asks for it</label>
      <textarea className="lg-input lg-contracts-workspace__textarea-min-h60" value={f.description || ''} onChange={(e) => setF({ ...f, description: e.target.value })} />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1">
          <label className="lg-label">Applies to contracts in this category</label>
          <input className="lg-input" value={f.appliesToCategory || ''} onChange={(e) => setF({ ...f, appliesToCategory: e.target.value })} placeholder="Construction" />
          <div className="lg-hint">Left empty it applies to every contract. Professional indemnity is not a civil contractor's problem.</div>
        </div>
        <div className="lg-flex-1">
          <label className="lg-label">Notice days</label>
          <input type="number" className="lg-input" value={f.noticeDays ?? 30} onChange={(e) => setF({ ...f, noticeDays: e.target.value })} />
        </div>
      </div>
      <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-contracts-workspace__label-spaced-2">
        <input type="checkbox" checked={f.isMandatory !== false} onChange={(e) => setF({ ...f, isMandatory: e.target.checked })} />
        Mandatory
      </label>
      <div className="lg-hint">A mandatory document that is missing or expired is what makes a contractor not compliant, and what a council can set to refuse a purchase order.</div>
      <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-contracts-workspace__label-spaced-2">
        <input type="checkbox" checked={f.isActive !== false} onChange={(e) => setF({ ...f, isActive: e.target.checked })} />
        Still asked for
      </label>
    </Modal>
  );
}

/* ---- Settings ------------------------------------------------------------ */
function Settings({ canConfig }: { canConfig: boolean }) {
  const [s, setS] = useState<any>(null);
  const [f, setF] = useState<any>({});
  const [err, setErr] = useState<string | null>(null);
  const { setFlash, flashRegion } = useFlash();
  const load = () => api.conSettings().then((r) => { setS(r); setF(r); setErr(null); }).catch((e: any) => setErr(e.message));
  useEffect(() => { load(); }, []);
  async function save() {
    try { const r = await api.conSaveSettings(f); setS(r); setF(r); setFlash('Saved.'); }
    catch (e: any) { setErr(e.message); }
  }
  return (
    <Panel title="Contract management settings" blurb="How long before a date the owner is told, how far a purchase order may go past a contract before the purchasing officer is warned, whether an expired certificate refuses an order or only warns, and where a closed contract is reported for archiving.">
      {flashRegion}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {!s ? (err ? null : <div className="lg-empty">Loading…</div>) : (
        <div className="lg-contracts-workspace__box-max-w660">
          <div className="lg-flex lg-gap-3">
            <div className="lg-flex-1">
              <label className="lg-label">Contract expiry notice, days</label>
              <input type="number" min={0} className="lg-input" value={f.defaultNoticeDays ?? ''} disabled={!canConfig}
                onChange={(e) => setF({ ...f, defaultNoticeDays: e.target.value })} />
              <div className="lg-hint">Used where neither the contract nor its type says otherwise.</div>
            </div>
            <div className="lg-flex-1">
              <label className="lg-label">Security release notice, days</label>
              <input type="number" min={0} className="lg-input" value={f.securityNoticeDays ?? ''} disabled={!canConfig}
                onChange={(e) => setF({ ...f, securityNoticeDays: e.target.value })} />
              <div className="lg-hint">Before a retention or guarantee falls due to be given back.</div>
            </div>
            <div className="lg-flex-1">
              <label className="lg-label">Compliance notice, days</label>
              <input type="number" min={0} className="lg-input" value={f.complianceNoticeDays ?? ''} disabled={!canConfig}
                onChange={(e) => setF({ ...f, complianceNoticeDays: e.target.value })} />
              <div className="lg-hint">Before a certificate or licence expires.</div>
            </div>
          </div>
          <label className="lg-label">Purchase order tolerance, per cent</label>
          <input type="number" min={0} step="0.5" className="lg-input lg-contracts-workspace__input-max-w200" value={f.poTolerancePercent ?? ''} disabled={!canConfig}
            onChange={(e) => setF({ ...f, poTolerancePercent: e.target.value })} />
          <div className="lg-hint">
            How far over the current contract value the orders raised against it may go before the purchasing officer is
            warned. A percentage rather than a dollar figure, because a tolerance on a forty thousand dollar contract
            and on a four million dollar one are not the same question. Zero warns at the first dollar over.
          </div>
          <label className="lg-label">Where a closed contract is reported for archiving</label>
          <input className="lg-input" value={f.recordsNotifyEmail || ''} disabled={!canConfig}
            onChange={(e) => setF({ ...f, recordsNotifyEmail: e.target.value })} placeholder="records@council.nsw.gov.au" />
          <div className="lg-hint">
            The records officer is told automatically when a contract closes, which is what the requirement asks for.
            With no address set nobody is told, and the contract record says so rather than hiding it.
          </div>
          <label className="lg-hint lg-flex lg-items-center lg-gap-2 lg-contracts-workspace__label-spaced-2">
            <input type="checkbox" checked={f.complianceBlocksOrders === true} disabled={!canConfig}
              onChange={(e) => setF({ ...f, complianceBlocksOrders: e.target.checked })} />
            REFUSE a purchase order against a contractor whose mandatory documents are not current
          </label>
          <Explainer summary="Why this is a setting, and why it ships off">
            Councils genuinely differ on this, which is why it is a setting rather than a decision the product made.
            Left off, an order can still be raised and the officer is told what is wrong, which is the safer default: a
            product that stops a works crew at eight in the morning gets worked around by raising the order against no
            contract at all, and that is worse than the thing it was preventing.
          </Explainer>
          {s.updatedAt && <div className="lg-hint lg-mt-3" >Last changed {fmtDateTime(s.updatedAt)}.</div>}
          {canConfig && <div className="lg-mt-4"><button className="lg-btn" onClick={save}>Save the settings</button></div>}
        </div>
      )}
    </Panel>
  );
}
