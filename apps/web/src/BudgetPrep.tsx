import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtMoney, cssVars, cssPx } from './ui';
import { DateInput } from './DateInput';
import './styles/screens/batch3.css';
import { AccountCode4 } from './AccountCode4';
import { BudgetVariations, BudgetResponsibility, CouncilBudgetReport } from './BudgetReviews';
import { BudgetStart, BudgetWorksheet, BudgetReviewRounds, BudgetSettingsPanel, BudgetActualView } from './BudgetWorkbench';

/* =============================================================================
 * BUDGET PREPARATION, MY BUDGET AND THE LONG TERM FINANCIAL PLAN (M18)
 *
 * The server decides what each officer may see and change: an officer who
 * answers for some cost centres is given only theirs, and every refusal comes
 * back with its reason, which is shown.
 * ========================================================================== */
/* Build 51 (Changes v14): the twelve columns are the year's own General Ledger
   periods, named as the ledger names them; these are only the fallback. */
const MONTHS = ['Period 1', 'Period 2', 'Period 3', 'Period 4', 'Period 5', 'Period 6', 'Period 7', 'Period 8', 'Period 9', 'Period 10', 'Period 11', 'Period 12'];
const KIND: Record<string, string> = { draft: 'Draft', adopted: 'Adopted', mid_year: 'Mid-year review', revised: 'Revised', forecast: 'Forecast' };
const SUB: Record<string, string> = { draft: 'Being prepared', submitted: 'Submitted', approved: 'Approved', returned: 'Returned' };

function useMsg() {
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const go = async (fn: () => Promise<any>, done?: (r: any) => void) => { setErr(null); setMsg(null); try { const r = await fn(); done?.(r); return r; } catch (e: any) { setErr(e.message); return null; } };
  const show = <>{err && <div className="lg-err" role="alert">{err}</div>}{msg && <div className="lg-budget-prep__ok-box" role="status">{msg}</div>}</>;
  return { go, setMsg, setErr, show };
}

export function BudgetPrepPanel({ canEdit, canApprove }: { canEdit: boolean; canApprove: boolean }) {
  const { go, setMsg, show } = useMsg();
  const [years, setYears] = useState<any[]>([]);
  const [fy, setFy] = useState('');
  const [versions, setVersions] = useState<any[]>([]);
  const [vid, setVid] = useState('');
  const [v, setV] = useState<any>(null);
  const [accounts, setAccounts] = useState<any[]>([]);
  const [ccs, setCcs] = useState<any[]>([]);
  const [profiles, setProfiles] = useState<any[]>([]);
  const [line, setLine] = useState<any>(null);
  const [nv, setNv] = useState<any>(null);
  const [panel, setPanel] = useState('worksheet');
  const [extra, setExtra] = useState<any>(null);
  useEffect(() => {
    go(async () => {
      const y = await api.budYears(); setYears(y);
      const cur = y.find((x: any) => x.isCurrent) || y[0]; if (cur) setFy(cur.id);
      setAccounts((await api.finAccounts()).filter((a: any) => ['income', 'expense', 'asset'].includes(a.accountType || a.account_type)));
      setCcs(await api.budHierarchy()); setProfiles(await api.budPhasing());
    });
  }, []);
  const loadVersions = () => fy && go(async () => { const l = await api.budVersions(fy); setVersions(l); if (!l.some((x: any) => x.id === vid)) setVid(l[0]?.id || ''); });
  useEffect(() => { loadVersions(); }, [fy]);
  const loadV = () => vid ? go(async () => setV(await api.budVersion(vid))) : setV(null);
  useEffect(() => { loadV(); setExtra(null); setPanel('worksheet'); }, [vid]);
  const editLine = async (l: any | null) => {
    if (!l) { setLine({ accountString: '', description: '', basis: 'incremental', amount: 0, phasingProfileId: '', details: [], byMonth: false, months: Array(12).fill('') }); return; }
    const details = l.details ? await go(() => api.budLineDetail(l.id)) : [];
    setLine({ ...l, details: details || [], byMonth: !!l.monthsEntered, months: l.monthsEntered ? l.months : Array(12).fill('') });
  };
  /* Build 50 (Changes v13): a line is coded with the four-part account number,
     and its twelve months may be entered one by one instead of phased. */
  const saveLine = () => go(() => api.budSaveLine(vid, { id: line.id, accountString: line.accountString, description: line.description, basis: line.basis, amount: line.amount,
    phasingProfileId: line.phasingProfileId || null, details: line.basis === 'zero_based' ? line.details : undefined, months: line.byMonth ? line.months : null, jobId: line.jobId || null }), () => { setLine(null); setMsg('Line saved.'); loadV(); });
  const monthTotal = (line?.months || []).reduce((t: number, m: any) => t + (Number(m) || 0), 0);
  const zbTotal = (line?.details || []).reduce((t: number, d: any) => t + (Number(d.quantity) || 0) * (Number(d.unitRate) || 0), 0);
  const PL: string[] = v?.periodLabels?.length === 12 ? v.periodLabels : MONTHS;
  const myCcs = v ? [...new Set(v.lines.map((l: any) => l.costCentreId).filter(Boolean))] as string[] : [];
  const openPanel = (p: string) => { setPanel(p); setExtra(null);
    if (p === 'salary') go(async () => setExtra({ model: await api.budSalaryModel(vid), settings: await api.budSalarySettings() }));
    if (p === 'sensitivity') go(async () => setExtra(await api.budSensitivity(vid)));
    if (p === 'history') go(async () => setExtra(await api.budHistory(vid)));
    if (p === 'allocate') go(async () => setExtra(await api.budAllocate(vid, true)));
  };
  return (
    <div>
      {show}
      <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
        <label className="lg-label">Financial year<select className="lg-input" value={fy} onChange={(e) => setFy(e.target.value)}>{years.map((y) => <option key={y.id} value={y.id}>{y.code}</option>)}</select></label>
        <label className="lg-label">Version<select className="lg-input" value={vid} onChange={(e) => setVid(e.target.value)}>{!versions.length && <option value="">No versions for this year yet</option>}{versions.map((x) => <option key={x.id} value={x.id}>{x.code} {x.name} ({KIND[x.kind]}{x.status === 'locked' ? ', locked' : ''})</option>)}</select></label>
        {canEdit && <button type="button" className="lg-btn--ghost" onClick={() => setNv({ code: '', name: '', kind: 'draft', copyFromVersionId: '', inflatePercent: 0 })}>New version</button>}
      </div>
      {nv && <section className="lg-budget-prep__panel-box-section"><h3 className="lg-budget-prep__panel-h3">New version</h3>
        <div className="lg-flex lg-gap-2 lg-wrap">
          <label className="lg-label">Code<input className="lg-input" value={nv.code} onChange={(e) => setNv({ ...nv, code: e.target.value })} /></label>
          <label className="lg-label">Name<input className="lg-input" value={nv.name} onChange={(e) => setNv({ ...nv, name: e.target.value })} /></label>
          <label className="lg-label">Kind<select className="lg-input" value={nv.kind} onChange={(e) => setNv({ ...nv, kind: e.target.value })}>{Object.entries(KIND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          <label className="lg-label">Clone from<select className="lg-input" value={nv.copyFromVersionId} onChange={(e) => setNv({ ...nv, copyFromVersionId: e.target.value })}><option value="">Nothing (an empty budget)</option>{versions.map((x) => <option key={x.id} value={x.id}>{x.code} {x.name}</option>)}</select></label>
          <label className="lg-label">Uplift by %<input type="number" className="lg-input" value={nv.inflatePercent} onChange={(e) => setNv({ ...nv, inflatePercent: e.target.value })} /></label>
        </div>
        <div className="lg-flex lg-gap-2 lg-mt-2">
          <button type="button" className="lg-btn" onClick={() => go(() => api.budCreateVersion({ ...nv, financialYearId: fy, copyFromVersionId: nv.copyFromVersionId || null }), (r) => { setNv(null); setMsg(`Version created${r.copied ? ` with ${r.copied} lines` : ''}.`); loadVersions(); setVid(r.id); })}>Create</button>
          <button type="button" className="lg-btn--ghost" onClick={() => setNv(null)}>Cancel</button></div></section>}
      {fy && !versions.length && !nv && <BudgetStart year={years.find((y) => y.id === fy)} years={years} canEdit={canEdit} onCreated={(id) => { setMsg('The original budget is created. Open a quarterly review on it from Quarterly reviews.'); loadVersions(); setVid(id); }} />}
      {v && <>
        <div className="lg-flex lg-gap-4 lg-mt-4 lg-wrap">
          <div><div className="lg-text-muted lg-fs-sm">Income</div><b>{fmtMoney(v.totals.income)}</b></div>
          <div><div className="lg-text-muted lg-fs-sm">Expense</div><b>{fmtMoney(v.totals.expense)}</b></div>
          <div><div className="lg-text-muted lg-fs-sm">Operating result</div><b>{fmtMoney(v.totals.operatingResult)}</b></div>
          <div><div className="lg-text-muted lg-fs-sm">Capital</div><b>{fmtMoney(v.totals.capital)}</b></div>
          {v.scope === 'mine' && <div className="lg-text-muted lg-fs-sm lg-budget-prep__panel-box">Showing the cost centres you are responsible for.</div>}
        </div>
        <div className="lg-flex lg-gap-2 lg-mt-3 lg-wrap">
          {['worksheet', 'lines', 'reviews', 'variations', 'report', 'sensitivity', ...(canEdit ? ['salary', 'allocate'] : []), ...(canApprove ? ['responsibility', 'settings'] : []), 'history'].map((p) => <button key={p} type="button" className={panel === p ? 'lg-btn' : 'lg-btn--ghost'} aria-pressed={panel === p} onClick={() => openPanel(p)}>{({ worksheet: 'Worksheet', lines: 'Lines', reviews: 'Quarterly reviews', variations: 'Other variations', report: 'Budget report', sensitivity: 'Sensitivity', salary: 'Salary model', allocate: 'Allocations', responsibility: 'Responsibility', settings: 'Budget settings', history: 'History' } as any)[p]}</button>)}
          {canApprove && <button type="button" className="lg-btn--ghost" onClick={() => go(() => api.budLock(vid, v.status !== 'locked'), () => { loadV(); loadVersions(); })}>{v.status === 'locked' ? 'Unlock' : 'Lock'}</button>}
          {canApprove && v.round === 'budget' && <button type="button" className="lg-btn--ghost" onClick={() => go(() => api.budPush(vid), (r) => { setMsg(`Written into the ledger budget: ${r.accounts} accounts, ${r.jobs} job budgets.`); loadVersions(); })}>Push into the ledger</button>}
        </div>
        {panel === 'lines' && <section className="lg-budget-prep__panel-box-section">
          <table className="lg-table"><thead><tr><th className="lg-th">Account</th><th className="lg-th">Project</th><th className="lg-th">Job</th><th className="lg-th">Description</th><th className="lg-th">Basis</th><th className="lg-th">Amount</th><th className="lg-th">Phasing</th><th className="lg-th"></th></tr></thead>
            <tbody>{v.lines.map((l: any) => <tr key={l.id}><td className="lg-td"><span className="lg-bud50__mono">{l.accountString}</span> <span className="lg-text-muted">{l.accountName}</span></td><td className="lg-td">{l.projectName ? `${l.projectName}${l.subProjectName ? `, ${l.subProjectName}` : ''}` : ''}</td><td className="lg-td">{l.jobNumber}</td><td className="lg-td">{l.description}{l.source !== 'manual' && <span className="lg-text-muted lg-fs-sm"> ({l.source.replace(/_/g, ' ')})</span>}</td>
              <td className="lg-td">{l.basis === 'zero_based' ? `Zero-based (${l.details})` : 'Incremental'}</td><td className="lg-td">{fmtMoney(l.amount)}</td><td className="lg-td lg-fs-xs lg-text-muted" title={l.months.map((m: number, i: number) => `${PL[i]} ${m}`).join(', ')}>{l.monthsEntered ? 'by month' : l.phasing || 'even'}</td>
              <td className="lg-td">{v.status === 'open' && <><button type="button" className="lg-btn--ghost" onClick={() => editLine(l)}>Edit</button> <button type="button" className="lg-btn--ghost" onClick={() => go(() => api.budRemoveLine(l.id), loadV)}>Remove</button></>}</td></tr>)}
              {!v.lines.length && <tr><td className="lg-td lg-text-muted" colSpan={8}>No lines yet.</td></tr>}</tbody></table>
          {v.status === 'open' && <button type="button" className="lg-btn--ghost lg-mt-2" onClick={() => editLine(null)}>Add a line</button>}
          {line && <div className="lg-budget-prep__panel-box-box">
            <div className="lg-flex lg-gap-2 lg-wrap">
              <div className="lg-label">Account number<AccountCode4 label="Budget line" value={line.accountString || ''} onChange={(x) => setLine({ ...line, accountString: x })} /></div>
              <label className="lg-label">Description<input className="lg-input" value={line.description || ''} onChange={(e) => setLine({ ...line, description: e.target.value })} /></label>
              <label className="lg-label">Basis<select className="lg-input" value={line.basis} onChange={(e) => setLine({ ...line, basis: e.target.value })}><option value="incremental">Incremental (an amount)</option><option value="zero_based">Zero-based (from workings)</option></select></label>
              {line.basis === 'incremental' && !line.byMonth && <label className="lg-label">Amount for the year<input type="number" className="lg-input" value={line.amount} onChange={(e) => setLine({ ...line, amount: e.target.value })} /></label>}
              <label className="lg-label lg-flex lg-items-center lg-gap-2"><input type="checkbox" checked={!!line.byMonth} onChange={(e) => setLine({ ...line, byMonth: e.target.checked })} /> Enter each month</label>
              {!line.byMonth && <label className="lg-label">Phasing<select className="lg-input" value={line.phasingProfileId || ''} onChange={(e) => setLine({ ...line, phasingProfileId: e.target.value })}><option value="">Even</option>{profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
            </div>
            {line.byMonth && <div className="lg-bud50__months">
              {PL.map((m, i) => <label key={m}>{m}<input type="number" className="lg-input" value={line.months[i] ?? ''} onChange={(e) => { const x = [...line.months]; x[i] = e.target.value; setLine({ ...line, months: x }); }} /></label>)}
              <div className="lg-fs-md lg-fw-700">Year {fmtMoney(line.basis === 'zero_based' ? zbTotal : monthTotal)}</div>
            </div>}
            {line.basis === 'zero_based' && <div className="lg-mt-2">
              <table className="lg-table"><thead><tr><th className="lg-th">Working</th><th className="lg-th">Quantity</th><th className="lg-th">Rate</th><th className="lg-th">Amount</th><th className="lg-th"></th></tr></thead>
                <tbody>{line.details.map((d: any, i: number) => <tr key={i}>
                  <td className="lg-td"><input className="lg-input" value={d.description} onChange={(e) => { const x = [...line.details]; x[i] = { ...d, description: e.target.value }; setLine({ ...line, details: x }); }} /></td>
                  <td className="lg-td"><input type="number" className="lg-input" value={d.quantity} onChange={(e) => { const x = [...line.details]; x[i] = { ...d, quantity: e.target.value }; setLine({ ...line, details: x }); }} /></td>
                  <td className="lg-td"><input type="number" className="lg-input" value={d.unitRate} onChange={(e) => { const x = [...line.details]; x[i] = { ...d, unitRate: e.target.value }; setLine({ ...line, details: x }); }} /></td>
                  <td className="lg-td">{fmtMoney((Number(d.quantity) || 0) * (Number(d.unitRate) || 0))}</td>
                  <td className="lg-td"><button type="button" className="lg-btn--ghost" onClick={() => setLine({ ...line, details: line.details.filter((_: any, j: number) => j !== i) })}>Remove</button></td></tr>)}
                  <tr><td className="lg-td lg-fw-700" colSpan={3}>Line total</td><td className="lg-td lg-fw-700" >{fmtMoney(zbTotal)}</td><td className="lg-td"></td></tr></tbody></table>
              <button type="button" className="lg-btn--ghost lg-mt-2" onClick={() => setLine({ ...line, details: [...line.details, { description: '', quantity: 1, unitRate: 0 }] })}>Add a working</button></div>}
            <div className="lg-flex lg-gap-2 lg-mt-2"><button type="button" className="lg-btn" onClick={saveLine}>Save line</button><button type="button" className="lg-btn--ghost" onClick={() => setLine(null)}>Cancel</button></div>
          </div>}
          <h3 className="lg-mt-4 lg-budget-prep__panel-h3">Submissions</h3>
          <table className="lg-table"><thead><tr><th className="lg-th">Cost centre</th><th className="lg-th">Status</th><th className="lg-th">Comment</th><th className="lg-th"></th></tr></thead>
            <tbody>{myCcs.map((id) => { const s = v.submissions.find((x: any) => x.costCentreId === id); const c = ccs.find((x) => x.id === id); return <tr key={id}><td className="lg-td">{c?.code} {c?.name}</td><td className="lg-td">{SUB[s?.status || 'draft']}</td><td className="lg-td">{s?.comment}</td>
              <td className="lg-td">{(!s || ['draft', 'returned'].includes(s.status)) && v.status === 'open' && <button type="button" className="lg-btn--ghost" onClick={() => go(() => api.budSubmit(vid, id), loadV)}>Submit</button>}
                {canApprove && s?.status === 'submitted' && <><button type="button" className="lg-btn--ghost" onClick={() => go(() => api.budDecide(vid, id, { decision: 'approve' }), loadV)}>Approve</button> <ReturnButton onReturn={(comment) => go(() => api.budDecide(vid, id, { decision: 'return', comment }), loadV)} /></>}</td></tr>; })}</tbody></table>
        </section>}
        {panel === 'sensitivity' && extra && <section className="lg-budget-prep__panel-box-section"><h3 className="lg-budget-prep__panel-h3">Operating result if income and costs move</h3>
          <table className="lg-table"><thead><tr><th className="lg-th">Income \ Costs</th>{extra.grid[0].results.map((r: any) => <th key={r.expensePercent} className="lg-th">{r.expensePercent > 0 ? '+' : ''}{r.expensePercent}%</th>)}</tr></thead>
            <tbody>{extra.grid.map((g: any) => <tr key={g.incomePercent}><td className="lg-td lg-fw-700" >{g.incomePercent > 0 ? '+' : ''}{g.incomePercent}%</td>{g.results.map((r: any) => <td key={r.expensePercent} className={`lg-td ${(r.operatingResult < 0) ? 'lg-budget-prep__td-i1--v1a' : ''}`}>{fmtMoney(r.operatingResult)}</td>)}</tr>)}</tbody></table></section>}
        {panel === 'salary' && extra && <SalaryPanel vid={vid} labels={PL} data={extra} accounts={accounts} ccs={ccs} go={go} reload={() => openPanel('salary')} after={(t: string) => { setMsg(t); loadV(); }} />}
        {panel === 'allocate' && extra && <section className="lg-budget-prep__panel-box-section"><h3 className="lg-budget-prep__panel-h3">Overheads and plant allocated in the budget</h3>
          <div className="lg-text-muted lg-fs-md">The council's allocation groups applied to this version's figures. Applying replaces any allocation lines already in the version.</div>
          <table className="lg-table"><thead><tr><th className="lg-th">Group</th><th className="lg-th">Pool</th><th className="lg-th">Allocated</th></tr></thead>
            <tbody>{extra.groups.map((g: any) => <tr key={g.group}><td className="lg-td">{g.group} {g.name}</td><td className="lg-td">{fmtMoney(g.pool)}</td><td className="lg-td">{fmtMoney(g.allocated || 0)}</td></tr>)}</tbody></table>
          {v.status === 'open' && <button type="button" className="lg-btn lg-mt-2" onClick={() => go(() => api.budAllocate(vid, false), (r) => { setMsg(`${r.lines} allocation lines written.`); loadV(); })}>Apply the allocations</button>}</section>}
        {panel === 'worksheet' && <BudgetWorksheet versionId={vid} onChanged={loadV} />}
        {panel === 'reviews' && <BudgetReviewRounds version={v} canApprove={canApprove} canEdit onChanged={loadV} />}  {/* a manager prepares their own cost centres; the server holds the scope */}
        {panel === 'settings' && canApprove && <BudgetSettingsPanel />}
        {panel === 'variations' && <BudgetVariations version={v} canApprove={canApprove} onChanged={loadV} />}
        {panel === 'report' && <CouncilBudgetReport versionId={vid} />}
        {panel === 'responsibility' && canApprove && <BudgetResponsibility onChanged={async () => setCcs(await api.budHierarchy())} />}
        {panel === 'history' && extra && <section className="lg-budget-prep__panel-box-section"><h3 className="lg-budget-prep__panel-h3">Who changed what</h3>
          <table className="lg-table"><thead><tr><th className="lg-th">When</th><th className="lg-th">Who</th><th className="lg-th">What</th><th className="lg-th">Change</th><th className="lg-th">Amount</th></tr></thead>
            <tbody>{extra.map((h: any, i: number) => <tr key={i}><td className="lg-td">{new Date(h.changedAt).toLocaleString('en-AU')}</td><td className="lg-td">{h.changedBy}</td><td className="lg-td">{h.table.replace(/_/g, ' ')}{h.description ? `: ${h.description}` : ''}</td><td className="lg-td">{h.action}</td><td className="lg-td">{h.oldAmount && h.action === 'update' ? `${h.oldAmount} to ${h.amount}` : h.amount}</td></tr>)}</tbody></table></section>}
      </>}
    </div>
  );
}

function ReturnButton({ onReturn }: { onReturn: (comment: string) => void }) {
  const [open, setOpen] = useState(false);
  const [c, setC] = useState('');
  if (!open) return <button type="button" className="lg-btn--ghost" onClick={() => setOpen(true)}>Return</button>;
  return <span className="lg-inline-flex lg-gap-2"><input className="lg-input" placeholder="Why it is being returned" value={c} onChange={(e) => setC(e.target.value)} /><button type="button" className="lg-btn--ghost" onClick={() => { onReturn(c); setOpen(false); }}>Return it</button></span>;
}

function SalaryPanel({ vid, data, ccs, go, reload, after, labels }: any) {
  const MONTHS: string[] = labels || ['Period 1', 'Period 2', 'Period 3', 'Period 4', 'Period 5', 'Period 6', 'Period 7', 'Period 8', 'Period 9', 'Period 10', 'Period 11', 'Period 12'];
  const [s, setS] = useState<any>(data.settings);
  const [ch, setCh] = useState<any>(null);
  const m = data.model;
  return (
    <section className="lg-budget-prep__panel-box-section">
      <h3 className="lg-budget-prep__panel-h3">Salary model</h3>
      <div className="lg-text-muted lg-fs-md">Each position in the establishment, month by month: the salary or the award rate for its grade and step, the step increment on the person's anniversary, the general increase from its month, allowances and on-costs, with this version's structure changes. The rates are placeholders to confirm.</div>
      <div className="lg-flex lg-gap-2 lg-wrap lg-mt-2">
        {[['hoursPerWeek', 'Hours a week'], ['superPercent', 'Super %'], ['leaveLoadingPercent', 'Leave loading %'], ['workersCompPercent', 'Workers comp %'], ['payrollTaxPercent', 'Payroll tax %'], ['wageIncreasePercent', 'General increase %'], ['increaseMonth', 'From period (1 = the first)']].map(([k, l]) =>
          <label key={k} className="lg-label">{l}<input type="number" className="lg-input lg-budget-prep__salary-panel-w-110" value={s[k] ?? ''} onChange={(e) => setS({ ...s, [k]: e.target.value })} /></label>)}
        <button type="button" className="lg-btn--ghost lg-budget-prep__salary-panel-btn" onClick={() => go(() => api.budSaveSalarySettings(s), reload)}>Save the rates</button>
      </div>
      <table className="lg-table lg-mt-3" ><thead><tr><th className="lg-th">Position</th><th className="lg-th">Status</th>{MONTHS.map((x) => <th key={x} className="lg-th">{x}</th>)}<th className="lg-th">Salary</th><th className="lg-th">On-costs</th></tr></thead>
        <tbody>{m.rows.map((r: any, i: number) => <tr key={i}><td className="lg-td">{r.position} {r.title}</td><td className="lg-td">{r.kind}</td>{r.months.map((x: number, j: number) => <td key={j} className="lg-td lg-fs-xs" >{Math.round(x).toLocaleString('en-AU')}</td>)}<td className="lg-td">{fmtMoney(r.salary)}</td><td className="lg-td">{fmtMoney(r.oncost)}</td></tr>)}
          <tr className="lg-fw-700"><td className="lg-td" colSpan={14}>Total ({m.totals.positions} positions)</td><td className="lg-td">{fmtMoney(m.totals.salary)}</td><td className="lg-td">{fmtMoney(m.totals.oncost)}</td></tr></tbody></table>
      <div className="lg-flex lg-gap-2 lg-mt-3">
        <button type="button" className="lg-btn--ghost" onClick={() => setCh({ kind: 'add', title: '', grade: '', step: 1, fte: 1, allowances: 0, fromMonth: 1, costCentreId: '' })}>Add a structure change</button>
        <button type="button" className="lg-btn" onClick={() => go(() => api.budApplySalaryModel(vid), (r: any) => after(`Salary model written into the version: ${fmtMoney(r.totals.total)}.`))}>Write it into the version</button>
      </div>
      {ch && <div className="lg-budget-prep__panel-box-box"><div className="lg-flex lg-gap-2 lg-wrap">
        <label className="lg-label">Change<select className="lg-input" value={ch.kind} onChange={(e) => setCh({ ...ch, kind: e.target.value })}><option value="add">Add a position</option><option value="change">Change a position</option><option value="remove">Remove a position</option></select></label>
        {ch.kind === 'add' ? <label className="lg-label">Title<input className="lg-input" value={ch.title} onChange={(e) => setCh({ ...ch, title: e.target.value })} /></label>
          : <label className="lg-label">Position<select className="lg-input" value={ch.positionId || ''} onChange={(e) => setCh({ ...ch, positionId: e.target.value })}><option value="">Choose</option>{m.rows.filter((r: any) => r.positionId).map((r: any) => <option key={r.positionId} value={r.positionId}>{r.position} {r.title}</option>)}</select></label>}
        {ch.kind !== 'remove' && <><label className="lg-label">Grade<input className="lg-input" value={ch.grade || ''} onChange={(e) => setCh({ ...ch, grade: e.target.value })} /></label>
          <label className="lg-label">Step<input type="number" className="lg-input" value={ch.step ?? ''} onChange={(e) => setCh({ ...ch, step: e.target.value })} /></label>
          <label className="lg-label">FTE<input type="number" step="0.1" className="lg-input" value={ch.fte} onChange={(e) => setCh({ ...ch, fte: e.target.value })} /></label>
          <label className="lg-label">Allowances a year<input type="number" className="lg-input" value={ch.allowances} onChange={(e) => setCh({ ...ch, allowances: e.target.value })} /></label>
          <label className="lg-label">Cost centre<select className="lg-input" value={ch.costCentreId || ''} onChange={(e) => setCh({ ...ch, costCentreId: e.target.value })}><option value="">Unchanged</option>{ccs.map((c: any) => <option key={c.id} value={c.id}>{c.code}</option>)}</select></label></>}
        <label className="lg-label">From period (1 = the first)<input type="number" className="lg-input" value={ch.fromMonth} onChange={(e) => setCh({ ...ch, fromMonth: e.target.value })} /></label>
      </div>
        <div className="lg-flex lg-gap-2 lg-mt-2"><button type="button" className="lg-btn" onClick={() => go(() => api.budSalaryChange(vid, { ...ch, costCentreId: ch.costCentreId || null }), () => { setCh(null); reload(); })}>Save the change</button><button type="button" className="lg-btn--ghost" onClick={() => setCh(null)}>Cancel</button></div></div>}
    </section>
  );
}

export function MyBudgetPanel() {
  /* Build 52 (Changes v15): My Budgets is Budget vs Actual on the Budget
     Preparation model (the version, its periods, the parts of the account
     number, the subtotals) for the cost centres the officer is responsible for,
     with their jobs below. A line opens the transactions behind it. */
  const { go, show } = useMsg();
  const [d, setD] = useState<any>(null);
  const [drill, setDrill] = useState<any>(null);
  useEffect(() => { go(async () => setD(await api.budMine())); }, []);
  const open = (r: any, financialYearId: string) => go(async () => setDrill({ row: r, items: await api.budTransactions({ accountId: r.accountId, ...(r.costCentreId ? { costCentreId: r.costCentreId } : {}), financialYearId }) }));
  return (
    <div>
      {show}
      <BudgetActualView mine onOpenLine={open} />
      {drill && <section className="lg-budget-prep__panel-box-section"><h3 className="lg-budget-prep__panel-h3">{drill.row.parts.map((p: any) => p.code).join('-')} {drill.row.parts[drill.row.parts.length - 1]?.name}</h3>
        <table className="lg-table"><thead><tr><th className="lg-th">Date</th><th className="lg-th">Journal</th><th className="lg-th">Description</th><th className="lg-th">Job</th><th className="lg-th">Debit</th><th className="lg-th">Credit</th></tr></thead>
          <tbody>{drill.items.map((t: any, i: number) => <tr key={i}><td className="lg-td">{t.date}</td><td className="lg-td">{t.journalNumber}</td><td className="lg-td">{t.description || t.journal}</td><td className="lg-td">{t.jobNumber}</td><td className="lg-td">{Number(t.debit) ? fmtMoney(t.debit) : ''}</td><td className="lg-td">{Number(t.credit) ? fmtMoney(t.credit) : ''}</td></tr>)}
            {!drill.items.length && <tr><td className="lg-td lg-text-muted" colSpan={6}>No transactions.</td></tr>}</tbody></table>
        <button type="button" className="lg-btn--ghost lg-mt-2" onClick={() => setDrill(null)}>Close</button></section>}
      {d?.jobs?.length > 0 && <section className="lg-budget-prep__panel-box-section"><h3 className="lg-budget-prep__panel-h3">Jobs</h3>
        <table className="lg-table"><thead><tr><th className="lg-th">Job</th><th className="lg-th">Cost centre</th><th className="lg-th">Officer</th><th className="lg-th">Budget</th><th className="lg-th">Actual</th><th className="lg-th">Committed</th><th className="lg-th">Left</th></tr></thead>
          <tbody>{d.jobs.map((j: any) => <tr key={j.jobId}><td className="lg-td">{j.jobNumber} {j.name}</td><td className="lg-td">{j.costCentre || ''}</td><td className="lg-td">{j.officer || ''}</td><td className="lg-td">{fmtMoney(j.budget)}</td><td className="lg-td">{fmtMoney(j.actual)}</td><td className="lg-td">{fmtMoney(j.committed)}</td><td className={`lg-td ${(j.available < 0) ? 'lg-budget-prep__td-i4--v1a' : ''}`}>{fmtMoney(j.available)}</td></tr>)}</tbody></table></section>}
    </div>
  );
}

const DRIVER: Record<string, string> = { cpi: 'CPI', rate_increase: 'Rate increase', wages: 'Wages', growth: 'Growth', other: 'Other' };
function OverrideForm({ accounts, years, onSave }: { accounts: any[]; years: any[]; onSave: (o: any) => void }) {
  const [o, setO] = useState<any>({ accountId: '', yearNo: 2, amount: '' });
  return (
    <div className="lg-flex lg-gap-2 lg-items-end lg-wrap lg-mt-3">
      <label className="lg-label">Your own figure for<select className="lg-input" value={o.accountId} onChange={(e) => setO({ ...o, accountId: e.target.value })}><option value="">Choose an account</option>{accounts.filter((a: any) => ['income', 'expense', 'asset'].includes(a.accountType || a.account_type || a.type)).map((a: any) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</select></label>
      <label className="lg-label">Year<select className="lg-input" value={o.yearNo} onChange={(e) => setO({ ...o, yearNo: Number(e.target.value) })}>{years.map((y: any) => <option key={y.yearNo} value={y.yearNo}>{y.label}</option>)}</select></label>
      <label className="lg-label">Amount (empty to clear)<input type="number" className="lg-input lg-budget-prep__override-form-w-140" value={o.amount} onChange={(e) => setO({ ...o, amount: e.target.value })} /></label>
      <button type="button" className="lg-btn--ghost" onClick={() => onSave({ ...o, amount: o.amount === '' ? '' : Number(o.amount) })}>Save figure</button>
    </div>
  );
}

export function LtfpPanel({ canEdit, canApprove }: { canEdit: boolean; canApprove: boolean }) {
  const { go, setMsg, show } = useMsg();
  const [models, setModels] = useState<any[]>([]);
  const [mid, setMid] = useState('');
  const [m, setM] = useState<any>(null);
  const [sid, setSid] = useState('');
  const [proj, setProj] = useState<any>(null);
  const [view, setView] = useState('projection');
  const [extra, setExtra] = useState<any>(null);
  const [nm, setNm] = useState<any>(null);
  const [versions, setVersions] = useState<any[]>([]);
  const [asm, setAsm] = useState<any[] | null>(null);
  const [accounts, setAccounts] = useState<any[]>([]);
  const [acc, setAcc] = useState<any>(null);
  const loadModels = () => go(async () => { const l = await api.ltfpModels(); setModels(l); if (!mid && l[0]) setMid(l[0].id); });
  useEffect(() => { loadModels(); go(async () => { setVersions(await api.budVersions()); setAccounts(await api.finAccounts()); }); }, []);
  const loadM = () => mid && go(async () => { const x = await api.ltfpModel(mid); setM(x); const s = sid && x.scenarios.some((y: any) => y.id === sid) ? sid : x.scenarios[0]?.id; setSid(s); setProj(await api.ltfpProjection(mid, s)); });
  useEffect(() => { loadM(); setView('projection'); }, [mid]);
  useEffect(() => { if (mid && sid) go(async () => setProj(await api.ltfpProjection(mid, sid))); setAsm(null); }, [sid]);
  const scen = m?.scenarios.find((s: any) => s.id === sid);
  const openView = (x: string) => { setView(x); setExtra(null);
    if (x === 'compare') go(async () => setExtra(await api.ltfpCompare(mid)));
    if (x === 'reconcile') go(async () => setExtra(await api.ltfpReconcile(mid)));
    if (x === 'history') go(async () => setExtra(await api.ltfpHistory(mid)));
    if (x === 'registers') go(async () => setExtra(await api.ltfpFeeds(mid)));
  };
  return (
    <div>
      {show}
      <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
        <label className="lg-label">Plan<select className="lg-input" value={mid} onChange={(e) => setMid(e.target.value)}>{models.map((x) => <option key={x.id} value={x.id}>{x.name} ({x.years} years{x.status === 'accepted' ? ', accepted' : ''})</option>)}</select></label>
        {m && <label className="lg-label">Scenario<select className="lg-input" value={sid} onChange={(e) => setSid(e.target.value)}>{m.scenarios.map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>}
        {canEdit && <button type="button" className="lg-btn--ghost" onClick={() => setNm({ name: '', baseVersionId: versions[0]?.id || '', years: 10 })}>New plan</button>}
      </div>
      {nm && <section className="lg-budget-prep__panel-box-section"><div className="lg-flex lg-gap-2 lg-wrap">
        <label className="lg-label">Name<input className="lg-input" value={nm.name} onChange={(e) => setNm({ ...nm, name: e.target.value })} /></label>
        <label className="lg-label">Starting from the budget<select className="lg-input" value={nm.baseVersionId} onChange={(e) => setNm({ ...nm, baseVersionId: e.target.value })}>{versions.map((x) => <option key={x.id} value={x.id}>{x.financialYear} {x.code} {x.name}</option>)}</select></label>
        <label className="lg-label">Years (4 to 10)<input type="number" className="lg-input" value={nm.years} onChange={(e) => setNm({ ...nm, years: e.target.value })} /></label></div>
        <div className="lg-flex lg-gap-2 lg-mt-2"><button type="button" className="lg-btn" onClick={() => go(() => api.ltfpCreate(nm), (r) => { setNm(null); loadModels(); setMid(r.id); })}>Create</button><button type="button" className="lg-btn--ghost" onClick={() => setNm(null)}>Cancel</button></div></section>}
      {m && <>
        <div className="lg-flex lg-gap-2 lg-mt-3 lg-wrap">
          {['projection', 'registers', 'compare', 'reconcile', 'history'].map((x) => <button key={x} type="button" className={view === x ? 'lg-btn' : 'lg-btn--ghost'} onClick={() => openView(x)}>{({ projection: 'Projection', registers: 'From the registers', compare: 'Compare scenarios', reconcile: 'Reconcile to the budget', history: 'History' } as any)[x]}</button>)}
          {canEdit && m.status === 'draft' && <button type="button" className="lg-btn--ghost" onClick={() => setAsm(scen?.assumptions.map((a: any) => ({ ...a })) || [])}>Edit assumptions</button>}
          {canEdit && m.status === 'draft' && <button type="button" className="lg-btn--ghost" onClick={() => go(() => api.ltfpSaveScenario(mid, { code: `s${m.scenarios.length + 1}`, name: `Scenario ${m.scenarios.length + 1}`, copyFromScenarioId: sid }), (r) => { loadM(); setSid(r.id); })}>Copy this scenario</button>}
          {canEdit && <button type="button" className="lg-btn--ghost" onClick={() => go(() => api.ltfpCopy(mid, { name: `${m.name} (rebuilt)` }), (r) => { setMsg('Plan copied.'); loadModels(); setMid(r.id); })}>Copy the plan</button>}
          {canApprove && m.status === 'draft' && <button type="button" className="lg-btn--ghost" onClick={() => setAcc({ resolution: '', date: new Date().toISOString().slice(0, 10) })}>Record the council's acceptance</button>}
        </div>
        {m.status === 'accepted' && <div className="lg-mt-3 lg-budget-prep__ok-box">Accepted by the council on {m.acceptedAt}, resolution {m.resolution}.</div>}
        {acc && <section className="lg-budget-prep__panel-box-section"><div className="lg-flex lg-gap-2 lg-wrap">
          <label className="lg-label">Resolution<input className="lg-input" value={acc.resolution} onChange={(e) => setAcc({ ...acc, resolution: e.target.value })} /></label>
          <label className="lg-label">Date<DateInput type="date" className="lg-input" value={acc.date} onChange={(e) => setAcc({ ...acc, date: e.target.value })} /></label></div>
          <div className="lg-flex lg-gap-2 lg-mt-2"><button type="button" className="lg-btn" onClick={() => go(() => api.ltfpAccept(mid, acc), () => { setAcc(null); loadM(); loadModels(); })}>Record it</button><button type="button" className="lg-btn--ghost" onClick={() => setAcc(null)}>Cancel</button></div></section>}
        {asm && <section className="lg-budget-prep__panel-box-section"><h3 className="lg-budget-prep__panel-h3">Assumptions: {scen?.name}</h3>
          <table className="lg-table"><thead><tr><th className="lg-th">Applies to</th><th className="lg-th">Driver</th><th className="lg-th">Type or account</th><th className="lg-th">Year (blank = every year)</th><th className="lg-th">% a year</th><th className="lg-th"></th></tr></thead>
            <tbody>{asm.map((a, i) => { const set = (k: string, val: any) => { const x = [...asm]; x[i] = { ...a, [k]: val }; setAsm(x); }; return <tr key={i}>
              <td className="lg-td"><select className="lg-input" value={a.scope} onChange={(e) => set('scope', e.target.value)}><option value="global">Everything</option><option value="account_type">An account type</option><option value="account">One account</option></select></td>
              <td className="lg-td"><select className="lg-input" value={a.driver} onChange={(e) => set('driver', e.target.value)}>{Object.entries(DRIVER).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></td>
              <td className="lg-td">{a.scope === 'account_type' ? <select className="lg-input" value={a.accountType || ''} onChange={(e) => set('accountType', e.target.value)}><option value="">Choose</option><option value="income">Income</option><option value="expense">Expense</option><option value="asset">Capital</option></select>
                : a.scope === 'account' ? <select className="lg-input" value={a.accountId || ''} onChange={(e) => set('accountId', e.target.value)}><option value="">Choose</option>{accounts.map((x) => <option key={x.id} value={x.id}>{x.code} {x.name}</option>)}</select> : ''}</td>
              <td className="lg-td"><input type="number" className="lg-input lg-budget-prep__ltfp-panel-w-70" value={a.yearNo ?? ''} onChange={(e) => set('yearNo', e.target.value)} /></td>
              <td className="lg-td"><input type="number" step="0.1" className="lg-input lg-budget-prep__ltfp-panel-w-80" value={a.percent} onChange={(e) => set('percent', e.target.value)} /></td>
              <td className="lg-td"><button type="button" className="lg-btn--ghost" onClick={() => setAsm(asm.filter((_, j) => j !== i))}>Remove</button></td></tr>; })}</tbody></table>
          <div className="lg-flex lg-gap-2 lg-mt-2"><button type="button" className="lg-btn--ghost" onClick={() => setAsm([...asm, { scope: 'global', driver: 'cpi', percent: 2.5 }])}>Add an assumption</button>
            <button type="button" className="lg-btn" onClick={() => go(() => api.ltfpSaveAssumptions(sid, asm), () => { setAsm(null); loadM(); })}>Save</button><button type="button" className="lg-btn--ghost" onClick={() => setAsm(null)}>Cancel</button></div></section>}
        {view === 'projection' && proj && <section className="lg-budget-prep__panel-box-section"><h3 className="lg-budget-prep__panel-h3">{proj.scenario}</h3>
          <table className="lg-table"><thead><tr><th className="lg-th"></th>{proj.labels.map((l: string) => <th key={l} className="lg-th">{l}</th>)}</tr></thead>
            <tbody>{[['income', 'Income'], ['expense', 'Expense'], ['operatingResult', 'Operating result'], ['capital', 'Capital']].map(([k, l]) => <tr key={k} className={`${((k === 'operatingResult')) ? 'lg-budget-prep__tr-i8--v1a' : ''}`}><td className="lg-td">{l}</td>{proj.summary.map((y: any) => <td key={y.year} className={`lg-td ${(k === 'operatingResult' && y[k] < 0) ? 'lg-budget-prep__td-i5--v1a' : ''}`}>{fmtMoney(y[k])}</td>)}</tr>)}
              {proj.accounts.map((a: any) => <tr key={a.accountId}><td className="lg-td lg-fs-sm lg-text-muted" >{a.code} {a.name}</td>{a.years.map((x: number, i: number) => <td key={i} className="lg-td lg-fs-sm" title={i ? `${a.rates[i]}%` : 'Budget'}>{fmtMoney(x)}</td>)}</tr>)}</tbody></table></section>}
        {view === 'registers' && extra && <section className="lg-budget-prep__panel-box-section"><h3 className="lg-budget-prep__panel-h3">What the registers say for each year</h3>
          <div className="lg-text-muted lg-fs-md">Depreciation from the asset register, capital works from the works program, loan interest from the repayment schedules, lease income and grant income. Putting them into the scenario replaces the inflated figure for those accounts and years; a figure an officer has typed is never overwritten.</div>
          <table className="lg-table"><thead><tr><th className="lg-th">From</th><th className="lg-th">Account</th>{extra.years.map((y: any) => <th key={y.yearNo} className="lg-th">{y.label}</th>)}</tr></thead>
            <tbody>{extra.lines.map((l: any, i: number) => <tr key={i} title={l.note}><td className="lg-td">{l.label}</td><td className="lg-td">{l.accountCode ? `${l.accountCode} ${l.accountName}` : 'Not an account'}</td>{l.values.map((v: number, j: number) => <td key={j} className="lg-td">{fmtMoney(v)}</td>)}</tr>)}
              {!extra.lines.length && <tr><td className="lg-td lg-text-muted" colSpan={2 + extra.years.length}>The registers hold nothing for these years.</td></tr>}</tbody></table>
          {canEdit && m.status === 'draft' && extra.lines.length > 0 && <button type="button" className="lg-btn lg-mt-2" onClick={() => go(() => api.ltfpApplyFeeds(sid, {}), (r) => { setMsg(`${r.figures} figure(s) put into the scenario${r.keptManual ? `; ${r.keptManual} officer figure(s) kept` : ''}.`); go(async () => setProj(await api.ltfpProjection(mid, sid))); })}>Put them into this scenario</button>}
          {canEdit && m.status === 'draft' && <OverrideForm accounts={accounts} years={extra.years} onSave={(o: any) => go(() => api.ltfpOverride(sid, o), () => { setMsg(o.amount === '' ? 'Figure cleared.' : 'Figure saved; the registers will not overwrite it.'); go(async () => setProj(await api.ltfpProjection(mid, sid))); })} />}
        </section>}
        {view === 'compare' && extra && <section className="lg-budget-prep__panel-box-section"><h3 className="lg-budget-prep__panel-h3">Operating result by scenario</h3>
          <table className="lg-table"><thead><tr><th className="lg-th">Scenario</th>{extra.labels.map((l: string) => <th key={l} className="lg-th">{l}</th>)}</tr></thead>
            <tbody>{extra.scenarios.map((s: any) => <tr key={s.scenarioId}><td className="lg-td">{s.scenario}</td>{s.summary.map((y: any) => <td key={y.year} className={`lg-td ${(y.operatingResult < 0) ? 'lg-budget-prep__td-i6--v1a' : ''}`}>{fmtMoney(y.operatingResult)}</td>)}</tr>)}</tbody></table></section>}
        {view === 'reconcile' && extra && <section className="lg-budget-prep__panel-box-section"><h3 className="lg-budget-prep__panel-h3">Year one against the ledger budget</h3>
          <div className="lg-text-muted lg-fs-md">{extra.reconciled ? 'Year one reconciles to the ledger budget.' : `${extra.differences} account${extra.differences === 1 ? ' differs' : 's differ'}.`}</div>
          <table className="lg-table"><thead><tr><th className="lg-th">Account</th><th className="lg-th">Plan year one</th><th className="lg-th">Ledger budget</th><th className="lg-th">Difference</th></tr></thead>
            <tbody>{extra.rows.map((r: any) => <tr key={r.accountId}><td className="lg-td">{r.code} {r.name}</td><td className="lg-td">{fmtMoney(r.plan)}</td><td className="lg-td">{fmtMoney(r.ledgerBudget)}</td><td className={`lg-td ${(Math.abs(r.difference) >= 0.01) ? 'lg-budget-prep__td-i7--v1a' : ''}`}>{fmtMoney(r.difference)}</td></tr>)}</tbody></table></section>}
        {view === 'history' && extra && <section className="lg-budget-prep__panel-box-section"><h3 className="lg-budget-prep__panel-h3">Who changed what</h3>
          <table className="lg-table"><thead><tr><th className="lg-th">When</th><th className="lg-th">Who</th><th className="lg-th">What</th><th className="lg-th">Change</th><th className="lg-th">Detail</th></tr></thead>
            <tbody>{extra.map((h: any, i: number) => <tr key={i}><td className="lg-td">{new Date(h.changedAt).toLocaleString('en-AU')}</td><td className="lg-td">{h.changedBy}</td><td className="lg-td">{h.table.replace(/_/g, ' ')}</td><td className="lg-td">{h.action}</td><td className="lg-td">{h.driver ? `${DRIVER[h.driver] || h.driver} ${h.oldPercent && h.action === 'update' ? `${h.oldPercent}% to ` : ''}${h.percent}%` : h.status || ''}</td></tr>)}</tbody></table></section>}
      </>}
    </div>
  );
}
