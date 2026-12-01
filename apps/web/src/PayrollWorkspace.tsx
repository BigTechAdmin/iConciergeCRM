import { useEffect, useState } from 'react';
import { PayGroupsPanel, PayRunFilesPanel, PayrollReportsPanel, ElectedMembersPanel, SuperAndFinalPayPanel, ExternalPayrollPanel, AdjustmentsPanel, PayCloseWorkspace, AwardEnginePanel, WorkforcePanel, FlexiPanel } from './PayrollExtras';
import { api } from './api';
import { fmtDate, fmtMoney, StatusChip } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { ScreenTabs, PanelHead, Explainer, Lead } from './ScreenTabs';
import { TimesheetPaperPanel } from './Build46';
import { useConfirm } from './Dialog';
import { downloadText } from './csv';
import { DateInput } from './DateInput';
import './styles/screens/batch4.css';

export const PAYROLL_TABS = [{ key: 'runs', label: 'Payroll' }];

/* Was `toLocaleString(undefined, …)`, which takes the WORKSTATION's locale for
   the grouping and the decimal mark: the same net pay read $1,234.56 on one desk
   and $1.234,56 on the next, and a negative deduction put its minus wherever the
   region felt like. One format for the whole product now — see fmtMoney in ui.ts. */
const money = fmtMoney;
/* HOURS, not money, and deliberately left alone: 7.60h is a quantity of time. */
const hrs = (n: any) => n == null || Number(n) === 0 ? '—' : Number(n).toFixed(2) + 'h';
function initials(name?: string) { return (name || '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '·'; }
/* A pay run is draft, then approved. Everything else it can say is a stage of
 * the run being worked through, which is the progress tone. */
function statusChip(s: string) {
  /* PAID is its own state and the only one that means the staff have the
     money. It was in the check constraint from the day the module was written
     with nothing ever setting it, so every run read "approved" for ever. */
  if (s === 'paid') return <StatusChip label="Paid" tone="good" />;
  if (s === 'approved') return <StatusChip label="Approved" tone="good" />;
  if (s === 'draft') return <StatusChip label="Draft" tone="neutral" />;
  return <StatusChip label={s} tone="progress" />;
}

/**
 * `canApprove` is separate from `canEdit` on purpose. Approving a pay run is the
 * moment money is committed to staff, so the API gates it on its own
 * `payroll.approve` permission (PayrollController) while ordinary pay-run
 * editing only needs `people.edit`. The screen used to gate the Approve button
 * on `people.edit` too, so an HR officer with "Read & add/edit" was shown
 * "Approve & finalise pay run" and got a 403 every time they pressed it.
 */
export function PayrollWorkspace({ tab = 'runs', canEdit = true, canApprove = true }: { tab?: string; canEdit?: boolean; canApprove?: boolean }) {
  const label = PAYROLL_TABS.find((x) => x.key === tab)?.label || 'Payroll';
  /* WF-A1: with pay calculated in an external payroll, the screens for
     calculating and paying it here are hidden; the API refuses them anyway. */
  const [external, setExternal] = useState(false);
  useEffect(() => { api.paySettings().then((s: any) => setExternal(!!s?.externalPayroll)).catch(() => undefined); }, []);
  const HIDE_WHEN_EXTERNAL = new Set(['runs', 'deductions', 'files', 'adjust']);
  return (
    <div className="lg-screen lg-app">
      <ScreenTitleBar {...moduleHeader('Payroll', label)} />
      {/* Two jobs, not one screen. A pay run is worked through in a sitting;
          standing deductions are set up once and changed when somebody's
          circumstances change, often nowhere near a pay day. Putting the second
          under the first was how the run screen would have grown a second
          register nobody scrolled to. */}
      <div className="lg-p-5">
        <ScreenTabs remember="payroll" tabs={([
          { key: 'runs', label: 'Pay runs', render: () => <Runs canEdit={canEdit} canApprove={canApprove} /> },
          {
            key: 'deductions', label: 'Standing deductions',
            lead: 'What comes off somebody\'s pay besides PAYG, held against the person rather than entered each run.',
            render: () => <Deductions canApprove={canApprove} />,
          },
          { key: 'groups', label: 'Pay groups and employee details', render: () => <PayGroupsPanel canEdit={canEdit} /> },
          { key: 'super', label: 'Super, history and final pay', render: () => <SuperAndFinalPayPanel canEdit={canEdit} canApprove={canApprove} /> },
          { key: 'adjust', label: 'Back pay, corrections and accruals', render: () => <AdjustmentsPanel canApprove={canApprove} /> },
          { key: 'files', label: 'Bank files and payslips', render: () => <PayRunFilesPanel canApprove={canApprove} /> },
          { key: 'reports', label: 'Payroll reports', render: () => <PayrollReportsPanel /> },
          { key: 'members', label: 'Elected members', render: () => <ElectedMembersPanel canEdit={canEdit} /> },
          { key: 'workforce', label: 'Crews, recalculation and dashboard', render: () => <WorkforcePanel canApprove={canApprove} /> },
          { key: 'flexi', label: 'Flexi-time', render: () => <FlexiPanel canApprove={canApprove} /> },
          { key: 'engine', label: 'Award engine', render: () => <AwardEnginePanel canApprove={canApprove} /> },
          { key: 'close', label: 'Pay period close', render: () => <PayCloseWorkspace canApprove={canApprove} /> },
          { key: 'paper', label: 'Timesheets: fortnights, verification, paper and scans', render: () => <TimesheetPaperPanel canEdit={canApprove} /> },
          { key: 'external', label: 'External payroll', render: () => <ExternalPayrollPanel canApprove={canApprove} /> },
        ] as any[]).filter((t) => !(external && HIDE_WHEN_EXTERNAL.has(t.key)))} />
      </div>
    </div>
  );
}

// ============================================================ PAY RUNS
function Runs({ canEdit, canApprove }: { canEdit: boolean; canApprove: boolean }) {
  const [runs, setRuns] = useState<any[]>([]);
  const [selId, setSelId] = useState<string | null>(null);
  const [detail, setDetail] = useState<any>(null);
  const [openEmp, setOpenEmp] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  /* A refused approval or delete used to be written into `msg`, the GREEN
     banner, so a pay run the server would not approve read as approved and
     finalised. It cannot share `err` either, because `err` replaces the whole
     screen and a refusal here leaves the run sitting there to try again. */
  const [actionErr, setActionErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showRules, setShowRules] = useState(false);
  const [creating, setCreating] = useState(false);
  const [runsLoaded, setRunsLoaded] = useState(false);
  const confirm = useConfirm();

  const loadRuns = (keep?: string) => api.payRuns().then((rs) => {
    setRuns(rs); setRunsLoaded(true);
    setSelId((cur) => keep || (cur && rs.some((r) => r.id === cur) ? cur : (rs[0]?.id || null)));
  }).catch((e) => { setErr(String(e.message || e)); setRunsLoaded(true); });
  useEffect(() => { loadRuns(); }, []);
  const loadRun = () => { if (selId) { setDetail(null); setOpenEmp(null); api.payRun(selId).then(setDetail).catch((e) => setErr(String(e.message || e))); } else setDetail(null); };
  useEffect(() => { loadRun(); }, [selId]);

  async function approve() {
    if (!selId) return;
    setBusy(true);
    try { await api.payApprove(selId); setActionErr(null); setMsg('Pay run approved — payslips finalised.'); loadRun(); loadRuns(selId); }
    catch (e: any) { setMsg(null); setActionErr(e.message || String(e)); }
    finally { setBusy(false); }
  }
  /* ---- THE TWO ACTS AFTER APPROVAL ---------------------------------------
     A pay run used to end at "approved", which is where the arithmetic ends
     and not where the money does. The bank file is what moves it; marking the
     run paid is what clears net wages payable to cash at bank, and it is the
     line a council reconciles against a statement. Two buttons on two days,
     deliberately, rather than one that quietly did both. */
  async function bankFile() {
    if (!selId) return;
    setBusy(true); setActionErr(null); setMsg(null);
    try {
      const f = await api.payAbaFile(selId);
      downloadText(f.fileName, f.text, 'text/plain;charset=utf-8');
      setMsg(`Bank file ${f.fileName} downloaded. Nothing has moved yet — the file still has to be given to the bank, and the run is not paid until it is marked paid below.`);
      loadRun(); loadRuns(selId);
    } catch (e: any) { setActionErr(e.message || String(e)); }
    finally { setBusy(false); }
  }
  async function markPaid() {
    if (!selId || !detail) return;
    const when = await confirm.ask({
      title: 'Mark this pay run paid?',
      consequence: 'This is the act that clears net wages payable to cash at bank, and it is the line the council '
        + 'reconciles against its bank statement. It raises a second journal — approving the run raised the first.\n\n'
        + 'It cannot be done twice, because that would clear the bank a second time.',
      confirmLabel: 'Mark it paid',
      reason: {
        label: 'Date the bank paid it',
        hint: 'Today if the file has just gone. The journal carries this date, so a payment made on the Thursday is not reported on the Friday.',
        initial: new Date().toISOString().slice(0, 10),
        validate: (v) => /^\d{4}-\d{2}-\d{2}$/.test(v.trim()) ? null : 'Write the date as YYYY-MM-DD, for example 2026-11-19.',
        requiredMessage: 'The journal needs the date the money actually left, not the date this button was pressed.',
      },
    });
    if (when === null) return;
    setBusy(true); setActionErr(null); setMsg(null);
    try {
      const r = await api.payMarkPaid(selId, { paymentDate: when || undefined });
      setMsg(`${fmtMoney(r.paid)} across ${r.payslips} payslip${r.payslips === 1 ? '' : 's'} marked paid on ${fmtDate(r.paymentDate)}`
        + `${r.journalNumber ? `, journal ${r.journalNumber} clearing net wages payable to cash at bank` : ''}.`);
      loadRun(); loadRuns(selId);
    } catch (e: any) { setActionErr(e.message || String(e)); }
    finally { setBusy(false); }
  }

  async function removeRun() {
    if (!selId || !detail) return;
    const go = await confirm.ask({
      title: `Delete draft pay run ${detail.run.reference}?`,
      consequence: 'Nothing has been committed by a draft, so no payslip and no journal is lost. The run itself goes, '
        + 'and the period can be created again. This cannot be undone.',
      confirmLabel: 'Delete the draft',
      danger: true,
    });
    if (go === null) return;
    setBusy(true);
    try { await api.payDeleteRun(selId); setActionErr(null); setMsg('Draft pay run deleted.'); setSelId(null); loadRuns(); }
    catch (e: any) { setMsg(null); setActionErr(e.message || String(e)); }
    finally { setBusy(false); }
  }

  if (err) return <div className="lg-err" role="alert">{err}</div>;
  if (runsLoaded && runs.length === 0) return (
    <div>
      {msg && <div className="lg-banner lg-mb-3" role="status">{msg}</div>}
      {actionErr && <div className="lg-err lg-mb-3" role="alert">{actionErr}</div>}
      <div className="lg-p-8 lg-text-center lg-payroll-workspace__runs-card">
        <div className="lg-fs-lg lg-fw-700 lg-mb-2">No pay runs yet</div>
        <div className="lg-fs-md lg-text-muted lg-mb-4">Create a pay run for a period — it gathers every submitted timesheet in that period and interprets the award automatically.</div>
        {canEdit && <button className="lg-btn" onClick={() => setCreating(true)}>Create a pay run</button>}
      </div>
      {creating && <NewRunModal onClose={() => setCreating(false)} onSaved={(id: string) => { setCreating(false); loadRuns(id); }} />}
      {confirm.node}
    </div>
  );
  if (!detail) return <div className="lg-text-muted">Loading…</div>;

  const run = detail.run;
  const slips: any[] = detail.payslips || [];
  const totals = detail.totals || {};
  const readiness = detail.readiness || {};
  const noBank: any[] = readiness.noBankDetails || [];
  const open = slips.find((p) => p.employeeId === openEmp) || null;

  return (
    <div>
      {msg && <div className="lg-banner lg-mb-3" role="status">{msg}</div>}
      {actionErr && <div className="lg-err lg-mb-3" role="alert">{actionErr}</div>}

      {/* header row: run reference + selector + approve */}
      <div className="lg-flex lg-items-end lg-gap-4 lg-mb-4 lg-wrap">
        <div className="lg-flex-1 lg-payroll-workspace__div-i1">
          <div className="lg-fs-xs lg-fw-700 lg-text-muted lg-uppercase lg-payroll-workspace__runs-text">Pay run</div>
          <div className="lg-fs-2xl lg-fw-800 lg-mt-1 lg-payroll-workspace__runs-text-2">
            {run.reference} <span className="lg-ml-2 lg-payroll-workspace__runs-text-3">{statusChip(run.status)}</span>
          </div>
          <div className="lg-fs-md lg-text-muted lg-mt-1">
            {/* The pay period was printed straight out of the API as 2026-09-26.
                It is the dd/mm/yyyy the rest of the product uses now; the stored
                value is untouched. */}
            {run.award || 'Local Government (State) Award'} · Period {fmtDate(run.periodStart)} → {fmtDate(run.periodEnd)} · {totals.count} employee{totals.count === 1 ? '' : 's'}
          </div>
        </div>
        {runs.length > 1 && (
          <select value={selId || ''} onChange={(e) => setSelId(e.target.value)} className="lg-input lg-mb-0 lg-payroll-workspace__runs-select">
            {runs.map((r) => <option key={r.id} value={r.id}>{r.reference} — {fmtDate(r.periodEnd)}</option>)}
          </select>
        )}
        <button className="lg-btn--ghost" onClick={() => setShowRules(true)}>Award rules</button>
        {canEdit && <button className="lg-btn--ghost" onClick={() => setCreating(true)}>+ New pay run</button>}
        {canEdit && run.status === 'draft' && <button className="lg-btn--ghost lg-payroll-workspace__runs-button" disabled={busy} onClick={removeRun}>Delete</button>}
        {canApprove && run.status === 'draft' && <button className="lg-btn" disabled={busy} onClick={approve}>{busy ? 'Approving…' : 'Approve & finalise pay run'}</button>}
        {!canApprove && run.status === 'draft' && <span className="lg-fs-md lg-payroll-workspace__runs-card-2">Approving a pay run needs the <b>payroll.approve</b> permission.</span>}
        {canApprove && run.status !== 'draft' && <button className="lg-btn--ghost" disabled={busy} onClick={bankFile}>{run.abaGeneratedAt ? 'Bank file again (.aba)' : 'Bank file (.aba)'}</button>}
        {canApprove && run.status === 'approved' && <button className="lg-btn" disabled={busy} onClick={markPaid}>{busy ? 'Working…' : 'Mark paid'}</button>}
      </div>

      {/* ---- Where this run has got to, in a sentence ---------------------
          `paid` was in the status constraint from the day the module was
          written with nothing ever setting it, so every run in the system was
          approved for ever and no screen could tell a council whether its
          staff had actually been paid. */}
      <div className="lg-fs-md lg-text-muted lg-mb-4 lg-payroll-workspace__runs-text-4">
        {run.status === 'draft' && 'Nothing is committed. The figures are recalculated from the timesheets and the salaries every time this screen is opened, so a corrected timesheet shows up here immediately.'}
        {run.status === 'approved' && <>Approved {run.approvedAt ? fmtDate(run.approvedAt) : ''}{run.journalId ? ', and posted to the general ledger' : ''}. {run.abaGeneratedAt ? `A bank file was produced ${fmtDate(run.abaGeneratedAt)}. ` : 'No bank file has been produced yet. '}Not yet paid.</>}
        {run.status === 'paid' && <>Paid {run.paymentDate ? fmtDate(run.paymentDate) : fmtDate(run.paidAt)}. Net wages payable has been cleared to cash at bank, so this run is off the balance sheet and on the bank statement.</>}
      </div>

      {/* WHO COULD NOT BE PAID, said while the run is still a draft rather
          than at the moment the file is refused on a Thursday afternoon. */}
      {noBank.length > 0 && (
        <div className="lg-err lg-mb-4" role="alert">
          <div className="lg-fw-700 lg-mb-1">{readiness.note}</div>
          {noBank.slice(0, 10).map((p: any) => <div key={p.id} className="lg-fs-md">{p.name || p.employeeNumber} · {p.employeeNumber}</div>)}
          {noBank.length > 10 && <div className="lg-fs-md">and {noBank.length - 10} more</div>}
          <div className="lg-fs-md lg-mt-2">Add an account on each employee record, under People → Employees.</div>
        </div>
      )}

      {showRules && <AwardRulesPanel canEdit={canEdit} onClose={() => setShowRules(false)} />}
      {creating && <NewRunModal onClose={() => setCreating(false)} onSaved={(id: string) => { setCreating(false); loadRuns(id); }} />}

      {/* totals tiles */}
      <div className="lg-flex lg-gap-4 lg-mb-4 lg-wrap">
        {kpi('Gross pay', money(totals.gross), 'earnings this run')}
        {kpi('PAYG + deductions', money((totals.gross || 0) - (totals.net || 0)), 'withheld')}
        {kpi('Net pay', money(totals.net), 'paid to staff')}
        {kpi('Superannuation', money(totals.superAmount), '12% employer')}
      </div>

      <div className={`lg-grid lg-gap-4 lg-items-start ${(open) ? 'lg-payroll-workspace__div-i2--v1a' : 'lg-payroll-workspace__div-i2--v1b'}`}>
        {/* payslip list */}
        <div className="lg-payroll-workspace__runs-card-3">
          <div className="lg-fw-700 lg-fs-base lg-payroll-workspace__runs-box">Payslips · Award interpreted from timesheets</div>
          <table className="lg-table">
            <thead>
              <tr>
                <th className="lg-th--last">Employee</th>
                <th className="lg-th--last lg-text-right" >Ord.</th>
                <th className="lg-th--last lg-text-right" >O/T</th>
                <th className="lg-th--last lg-text-right" >Pen.</th>
                <th className="lg-th--last lg-text-right" >Gross</th>
                <th className="lg-th--last lg-text-right" >Net</th>
                <th className="lg-th--last lg-text-right" >Super</th>
                <th className="lg-th--last"></th>
              </tr>
            </thead>
            <tbody>
              {slips.map((p) => {
                const pen = (Number(p.hours?.saturday) || 0) + (Number(p.hours?.sunday) || 0) + (Number(p.hours?.publicHoliday) || 0);
                const isOpen = p.employeeId === openEmp;
                return (
                  <tr key={p.employeeId} className={`${((isOpen)) ? 'lg-payroll-workspace__tr-i3--v1a' : ''}`}>
                    <td className="lg-td">
                      <div className="lg-flex lg-items-center lg-gap-3">
                        <div className="lg-payroll-workspace__div-i8">{initials(p.name)}</div>
                        <div className="lg-payroll-workspace__div-i1">
                          <div className="lg-fw-600 lg-fs-md">{p.name}</div>
                          <div className="lg-fs-sm lg-text-muted">{p.position || ''}{p.grade ? ` · ${p.grade}${p.step != null ? '.' + p.step : ''}` : ''}</div>
                        </div>
                      </div>
                    </td>
                    <td className="lg-td lg-text-right lg-tabular lg-payroll-workspace__runs-cell">{hrs(p.hours?.ordinary)}</td>
                    <td className={`lg-td lg-text-right lg-tabular lg-payroll-workspace__runs-cell ${(Number(p.hours?.overtime) > 0) ? 'lg-payroll-workspace__td-i4--v1a' : ''}`}>{hrs(p.hours?.overtime)}</td>
                    <td className={`lg-td lg-text-right lg-tabular lg-payroll-workspace__runs-cell ${(pen > 0) ? 'lg-payroll-workspace__td-i5--v1a' : ''}`}>{pen > 0 ? pen.toFixed(2) + 'h' : '—'}</td>
                    <td className="lg-td lg-text-right lg-fw-700 lg-tabular lg-payroll-workspace__runs-cell">{money(p.gross)}</td>
                    <td className="lg-td lg-text-right lg-tabular lg-payroll-workspace__runs-cell">{money(p.net)}</td>
                    <td className="lg-td lg-text-right lg-text-muted lg-tabular lg-payroll-workspace__runs-cell">{money(p.superAmount)}</td>
                    <td className="lg-td lg-text-right" >
                      <button className="lg-pointer lg-fs-sm lg-fw-700 lg-text-brand lg-payroll-workspace__runs-button-2" onClick={() => setOpenEmp(isOpen ? null : p.employeeId)}>{isOpen ? 'Close' : 'Payslip'}</button>
                    </td>
                  </tr>
                );
              })}
              {slips.length === 0 && <tr><td className="lg-td lg-text-muted" colSpan={8}>No timesheets in this pay period.</td></tr>}
            </tbody>
          </table>
        </div>

        {/* payslip detail — award-clause traceability */}
        {open && <PayslipPanel slip={open} run={run} onClose={() => setOpenEmp(null)} />}
      </div>
      {confirm.node}
    </div>
  );
}

/* ======================================================= STANDING DEDUCTIONS
 *
 * Everything that comes off a person's pay besides PAYG, and the reason it is
 * held against the PERSON rather than keyed into each run: a union fee that has
 * to be entered twenty-six times a year is a union fee that is forgotten once
 * and double-entered once, and neither is noticed until somebody checks a
 * payslip.
 *
 * THE ORDER IS THE WHOLE POINT. A pre-tax deduction reduces the earnings PAYG
 * is calculated on, which is the only reason anybody sacrifices into
 * superannuation at all; taking it after tax overwithholds every affected
 * person in every pay and they find out at the end of the financial year. So
 * the screen states which side of the tax each kind falls on rather than
 * leaving it to be discovered.
 * ======================================================================== */
const KIND_WORDS: Record<string, string> = {
  pre_tax: 'Before tax — reduces the earnings PAYG is worked out on',
  post_tax: 'After tax — comes off the net and changes no tax',
  extra_tax: 'Extra tax — added to the PAYG and goes to the ATO with it',
};

function Deductions({ canApprove }: { canApprove: boolean }) {
  const [people, setPeople] = useState<any[]>([]);
  const [types, setTypes] = useState<any[]>([]);
  const [employeeId, setEmployeeId] = useState('');
  const [rows, setRows] = useState<any[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const confirm = useConfirm();

  useEffect(() => {
    api.orgPeople().then((p) => { setPeople(p); if (p[0]) setEmployeeId(p[0].id); }).catch((e) => setErr(String(e.message || e)));
    api.payDeductionTypes().then(setTypes).catch(() => {});
  }, []);
  const load = () => { if (employeeId) api.payEmployeeDeductions(employeeId).then(setRows).catch((e) => setErr(String(e.message || e))); };
  useEffect(() => { load(); }, [employeeId]);

  async function end(r: any) {
    const go = await confirm.ask({
      title: `Stop ${r.name} from today?`,
      consequence: r.isStatutory
        ? 'This is a deduction the council was DIRECTED to make, and the employee cannot end it — only the authority '
          + 'that issued the notice can. Stop it only if that notice has been withdrawn.\n\n'
          + 'The row stays on the list with the date it stopped, so an old payslip can still be explained.'
        : 'It comes off nothing from the next pay run. The row stays on the list with the date it stopped, so an old '
          + 'payslip that shows it can still be explained.',
      confirmLabel: 'Stop it',
      danger: true,
    });
    if (go === null) return;
    setBusy(r.id); setErr(null); setMsg(null);
    try { const out = await api.payEndDeduction(r.id); setMsg(out?.note || `${r.name} has been stopped.`); load(); }
    catch (e: any) { setErr(e.message || String(e)); }
    finally { setBusy(null); }
  }

  const person = people.find((p) => p.id === employeeId);
  const live = rows.filter((r) => !r.endDate || r.endDate >= new Date().toISOString().slice(0, 10));

  return (
    <div>
      {msg && <div className="lg-banner lg-mb-3" role="status">{msg}</div>}
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}

      <div className="lg-flex lg-gap-3 lg-items-end lg-wrap lg-mb-4">
        <label className="lg-fs-sm lg-fw-700 lg-payroll-workspace__deductions-label">Employee
          <select value={employeeId} onChange={(e) => setEmployeeId(e.target.value)} className="lg-input lg-mb-0 lg-block lg-mt-1 lg-payroll-workspace__runs-select">
            {people.map((p) => <option key={p.id} value={p.id}>{p.name} — {p.employeeNumber}</option>)}
          </select>
        </label>
        {canApprove && employeeId && <button className="lg-btn lg-ml-auto" onClick={() => setAdding(true)}>+ Add a deduction</button>}
      </div>

      {!canApprove && (
        <p className="lg-fs-md lg-mb-4 lg-payroll-workspace__deductions-para">
          Changing what comes off somebody's pay needs the <b>payroll.approve</b> authority rather than the HR one:
          it is money leaving an employee's net pay, so the bar is the payroll bar.
        </p>
      )}

      <div className="lg-mb-4 lg-payroll-workspace__runs-card-3">
        <div className="lg-fw-700 lg-fs-base lg-payroll-workspace__runs-box">
          {person ? `On ${person.name}'s pay` : 'Deductions'}
          <span className="lg-fw-400 lg-text-muted lg-fs-md lg-ml-2">{live.length} running of {rows.length} on file</span>
        </div>
        <table className="lg-table">
          <thead>
            <tr>
              <th className="lg-th--last">Deduction</th>
              <th className="lg-th--last">When it comes off</th>
              <th className="lg-th--last lg-text-right" >Amount</th>
              <th className="lg-th--last">Reference</th>
              <th className="lg-th--last">Dates</th>
              <th className="lg-th--last"></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const stopped = !!r.endDate && r.endDate < new Date().toISOString().slice(0, 10);
              return (
                <tr key={r.id} className={`${((stopped)) ? 'lg-payroll-workspace__tr-i11--v1a' : ''}`}>
                  <td className="lg-td">
                    <div className="lg-fw-600 lg-fs-md">{r.name}</div>
                    {r.isStatutory && <div className="lg-fs-sm lg-text-warning lg-fw-700">Required by notice — the employee cannot stop it</div>}
                    {r.note && <div className="lg-fs-sm lg-text-muted">{r.note}</div>}
                  </td>
                  <td className="lg-td lg-fs-sm" >{KIND_WORDS[r.kind] || r.kind}</td>
                  <td className="lg-td lg-text-right lg-fw-700 lg-tabular lg-payroll-workspace__runs-cell">
                    {r.amountPerPay != null ? money(r.amountPerPay) : `${Number(r.percentOfGross)}% of gross`}
                  </td>
                  <td className="lg-td lg-fs-md" >{r.reference || '—'}</td>
                  <td className="lg-td lg-fs-md lg-nowrap" >
                    {fmtDate(r.startDate)}{r.endDate ? ` → ${fmtDate(r.endDate)}` : ''}
                    {stopped && <div className="lg-fs-sm">stopped</div>}
                  </td>
                  <td className="lg-td lg-text-right" >
                    {canApprove && !r.endDate && <button className="lg-pointer lg-fs-sm lg-fw-700 lg-text-brand lg-payroll-workspace__runs-button-2" disabled={busy === r.id} onClick={() => end(r)}>Stop</button>}
                  </td>
                </tr>
              );
            })}
            {!rows.length && <tr><td className="lg-td lg-text-muted" colSpan={6}>Nothing but PAYG comes off this person's pay.</td></tr>}
          </tbody>
        </table>
      </div>

      <Explainer summary="Why an ended deduction stays on the list">
        Because the question a payroll officer is asked is never "what comes off her pay now", it is "why did
        this come off her pay in March". A deduction that disappeared the moment it stopped would leave an old
        payslip with a line nobody could account for. Ending one is a date, not a deletion.
      </Explainer>

      <div className="lg-mt-5">
        <PanelHead title="The kinds a council can hold"
          lead="Maintained as data rather than written into the engine, so a council can hold what it actually deducts. Each one names the side of the tax it falls on, because getting that wrong is invisible until the end of the year." />
        <div className="lg-payroll-workspace__runs-card-3">
          <table className="lg-table">
            <thead><tr>
              <th className="lg-th--last">Kind</th>
              <th className="lg-th--last">When it comes off</th>
              <th className="lg-th--last">Owed to</th>
            </tr></thead>
            <tbody>
              {types.map((t) => (
                <tr key={t.id}>
                  <td className="lg-td">
                    <b className="lg-fs-md">{t.name}</b>
                    {t.isStatutory && <div className="lg-fs-sm lg-text-warning lg-fw-700">The council is directed to withhold this</div>}
                  </td>
                  <td className="lg-td lg-fs-sm" >{KIND_WORDS[t.kind] || t.kind}</td>
                  <td className="lg-td lg-fs-md lg-text-muted" >{t.glAccountCode ? `General ledger ${t.glAccountCode}` : '—'}</td>
                </tr>
              ))}
              {!types.length && <tr><td className="lg-td lg-text-muted" colSpan={3}>No deduction kinds are set up.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {adding && (
        <DeductionModal types={types} employeeId={employeeId} personName={person?.name || ''}
          onClose={() => setAdding(false)}
          onSaved={(m) => { setAdding(false); setMsg(m); load(); }} />
      )}
      {confirm.node}
    </div>
  );
}

function DeductionModal({ types, employeeId, personName, onClose, onSaved }:
  { types: any[]; employeeId: string; personName: string; onClose: () => void; onSaved: (m: string) => void }) {
  const [f, setF] = useState<any>({ deductionTypeId: '', basis: 'amount', amountPerPay: '', percentOfGross: '', startDate: new Date().toISOString().slice(0, 10), reference: '', note: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  const type = types.find((t) => t.id === f.deductionTypeId);

  async function save() {
    setErr(null);
    if (!f.deductionTypeId) { setErr('Choose which deduction this is.'); return; }
    const dto: any = { employeeId, deductionTypeId: f.deductionTypeId, startDate: f.startDate, reference: f.reference.trim() || undefined, note: f.note.trim() || undefined };
    if (f.basis === 'amount') dto.amountPerPay = f.amountPerPay;
    else dto.percentOfGross = f.percentOfGross;
    setBusy(true);
    try {
      await api.paySaveDeduction(dto);
      onSaved(`${type?.name || 'The deduction'} now comes off ${personName}'s pay from the next run.`);
    } catch (e: any) { setErr(e.message || String(e)); setBusy(false); }
  }

  return (
    <div className="lg-flex lg-justify-center lg-items-start lg-payroll-workspace__deduction-modal-layer" onClick={onClose}>
      <div className="lg-payroll-workspace__deduction-modal-scroll" onClick={(e) => e.stopPropagation()}>
        <div className="lg-text-white lg-fs-lg lg-fw-800 lg-payroll-workspace__deduction-modal-panel">Add a deduction{personName ? ` — ${personName}` : ''}</div>
        <div className="lg-p-5">
          {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
          <label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-payroll-workspace__deductions-label">Which deduction
            <select className="lg-input" value={f.deductionTypeId} onChange={(e) => set('deductionTypeId', e.target.value)}>
              <option value="">Choose…</option>
              {types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
          {type && <p className="lg-fs-md lg-payroll-workspace__deduction-modal-para">{KIND_WORDS[type.kind] || ''}{type.isStatutory ? ' This one the council is directed to withhold, and the employee cannot end it — only the authority that issued the notice can.' : ''}</p>}

          <fieldset className="lg-p-0 lg-payroll-workspace__deduction-modal-fieldset">
            <legend className="lg-mb-2 lg-fs-sm lg-fw-700 lg-block lg-payroll-workspace__deduction-modal-legend">A fixed amount, or a share of gross</legend>
            <label className="lg-inline-flex lg-gap-2 lg-items-center lg-fs-md lg-mr-4">
              <input type="radio" name="ded-basis" checked={f.basis === 'amount'} onChange={() => set('basis', 'amount')} /> An amount each pay
            </label>
            <label className="lg-inline-flex lg-gap-2 lg-items-center lg-fs-md">
              <input type="radio" name="ded-basis" checked={f.basis === 'percent'} onChange={() => set('basis', 'percent')} /> A percentage of gross
            </label>
          </fieldset>
          <p className="lg-fs-sm lg-text-muted lg-payroll-workspace__deduction-modal-para-2">
            One or the other, never both — a deduction that is somehow both is a figure nobody can reproduce
            when the employee asks how it was worked out.
          </p>
          {f.basis === 'amount'
            ? <label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-payroll-workspace__deductions-label">Amount each pay<input className="lg-input" inputMode="decimal" value={f.amountPerPay} onChange={(e) => set('amountPerPay', e.target.value)} placeholder="e.g. 24.50" /></label>
            : <label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-payroll-workspace__deductions-label">Percentage of gross<input className="lg-input" inputMode="decimal" value={f.percentOfGross} onChange={(e) => set('percentOfGross', e.target.value)} placeholder="e.g. 5" /></label>}
          <div className="lg-flex lg-gap-3">
            <label className="lg-flex-1 lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-payroll-workspace__deductions-label">Starting<DateInput type="date" className="lg-input" value={f.startDate} onChange={(e) => set('startDate', e.target.value)} /></label>
            <label className="lg-flex-1 lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-payroll-workspace__deductions-label">Reference<input className="lg-input" value={f.reference} onChange={(e) => set('reference', e.target.value)} placeholder="membership or notice number" /></label>
          </div>
          <label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-payroll-workspace__deductions-label">Note<input className="lg-input" value={f.note} onChange={(e) => set('note', e.target.value)} /></label>
          <button className="lg-btn lg-w-full" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Add it'}</button>
        </div>
      </div>
    </div>
  );
}

function PayslipPanel({ slip, run, onClose }: { slip: any; run: any; onClose: () => void }) {
  const lines: any[] = slip.lines || [];
  const earnings = lines.filter((l) => l.category === 'earning');
  const other = lines.filter((l) => l.category !== 'earning');
  return (
    <div className="lg-payroll-workspace__payslip-panel-sticky">
      <div className="lg-text-white lg-payroll-workspace__deduction-modal-panel">
        <div className="lg-flex lg-justify-between lg-items-start">
          <div>
            <div className="lg-fs-lg lg-fw-800">{slip.name}</div>
            <div className="lg-fs-sm lg-mt-1 lg-payroll-workspace__payslip-panel-box">{slip.position || ''}{slip.unit ? ` · ${slip.unit}` : ''}</div>
          </div>
          <button onClick={onClose} className="lg-text-white lg-pointer lg-fs-sm lg-fw-700 lg-payroll-workspace__payslip-panel-button">Close</button>
        </div>
        <div className="lg-fs-sm lg-mt-2 lg-payroll-workspace__payslip-panel-box-2">
          {run.reference} · {fmtDate(run.periodStart)} → {fmtDate(run.periodEnd)} · base {money(slip.baseRate)}/h
        </div>
      </div>

      <div className="lg-payroll-workspace__payslip-panel-box-3">
        <div className="lg-fs-xs lg-fw-700 lg-text-muted lg-uppercase lg-payroll-workspace__payslip-panel-text">Earnings — traced to award</div>
        <table className="lg-w-full lg-collapse lg-fs-md">
          <tbody>
            {earnings.map((l, i) => (
              <tr key={i} className="lg-payroll-workspace__payslip-panel-row">
                <td className="lg-payroll-workspace__payslip-panel-cell">
                  <div className="lg-fw-600">{l.description}</div>
                  <div className="lg-fs-xs lg-text-muted">{l.detail}{l.hours ? ` · ${Number(l.hours).toFixed(2)}h @ ${money(l.rate)}` : ''}</div>
                  {l.awardClause && <div className="lg-fs-xs lg-text-brand lg-fw-700 lg-mt-1">{l.awardClause}</div>}
                </td>
                <td className="lg-text-right lg-fw-700 lg-nowrap lg-tabular lg-payroll-workspace__payslip-panel-cell-2">{money(l.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="lg-payroll-workspace__payslip-panel-box-4" />
        <table className="lg-w-full lg-collapse lg-fs-md">
          <tbody>
            <tr>
              <td className="lg-fw-700 lg-payroll-workspace__payslip-panel-cell-3">Gross pay</td>
              <td className="lg-text-right lg-fw-700 lg-tabular lg-payroll-workspace__payslip-panel-cell-4">{money(slip.gross)}</td>
            </tr>
            {other.map((l, i) => (
              <tr key={i}>
                <td className="lg-text-muted lg-payroll-workspace__payslip-panel-cell-3">{l.description}<span className="lg-fs-xs lg-ml-2">{l.detail}</span></td>
                <td className={`lg-text-right lg-tabular lg-payroll-workspace__payslip-panel-cell-4 ${(l.category === 'deduction') ? 'lg-payroll-workspace__td-i6--v1a' : 'lg-payroll-workspace__td-i6--v1b'}`}>{money(l.amount)}</td>
              </tr>
            ))}
            <tr className="lg-payroll-workspace__payslip-panel-row-2">
              <td className="lg-fw-800 lg-payroll-workspace__payslip-panel-cell-5">Net pay</td>
              <td className="lg-text-right lg-fw-800 lg-fs-lg lg-text-brand lg-tabular lg-payroll-workspace__payslip-panel-cell-6">{money(slip.net)}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}

function NewRunModal({ onClose, onSaved }: { onClose: () => void; onSaved: (id: string) => void }) {
  const [periodStart, setStart] = useState('');
  const [periodEnd, setEnd] = useState('');
  const [reference, setRef] = useState('');
  const [payGroupId, setGroup] = useState('');
  const [groups, setGroups] = useState<any[]>([]);
  useEffect(() => { api.payGroups().then(setGroups).catch(() => undefined); }, []);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    if (!periodStart || !periodEnd) { setErr('Enter the pay period start and end.'); return; }
    setBusy(true); setErr(null);
    try { const r = await api.payCreateRun({ periodStart, periodEnd, reference: reference.trim() || undefined, payGroupId: payGroupId || undefined }); onSaved(r.id); }
    catch (e: any) { setErr(e.message || String(e)); setBusy(false); }
  }
  return (
    <div className="lg-flex lg-justify-center lg-items-start lg-payroll-workspace__new-run-modal-layer" onClick={onClose}>
      <div className="lg-payroll-workspace__new-run-modal-scroll" onClick={(e) => e.stopPropagation()}>
        <div className="lg-text-white lg-fs-lg lg-fw-800 lg-payroll-workspace__deduction-modal-panel">New pay run</div>
        <div className="lg-p-5">
          {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
          <label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-payroll-workspace__deductions-label">Pay period start<DateInput type="date" value={periodStart} onChange={(e) => setStart(e.target.value)} className="lg-input" /></label>
          <label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-payroll-workspace__deductions-label">Pay period end<DateInput type="date" value={periodEnd} onChange={(e) => setEnd(e.target.value)} className="lg-input" /></label>
          <label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-payroll-workspace__deductions-label">Pay group<select value={payGroupId} onChange={(e) => setGroup(e.target.value)} className="lg-input"><option value="">Everyone</option>{groups.filter((g) => g.isActive).map((g) => <option key={g.id} value={g.id}>{g.name} ({g.frequency})</option>)}</select></label>
          <label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-payroll-workspace__deductions-label">Reference (optional)<input value={reference} onChange={(e) => setRef(e.target.value)} placeholder="auto — e.g. PR-2026-15" className="lg-input" /></label>
          <div className="lg-fs-sm lg-text-muted lg-mb-4">The run gathers every submitted or approved timesheet whose week ends within the period.</div>
          <button className="lg-btn lg-w-full" disabled={busy} onClick={save}>{busy ? 'Creating…' : 'Create pay run'}</button>
        </div>
      </div>
    </div>
  );
}

// core interpretation codes the engine relies on — value editable, not deletable
const CORE_AWARD_CODES = new Set(['ordinary_weekly_hours', 'ot_tier1_hours', 'weekday_ot_1', 'weekday_ot_2', 'sat_ot_1', 'sat_ot_2', 'sun_ot', 'sat_penalty', 'sun_penalty', 'public_holiday', 'first_aid_allowance', 'meal_allowance', 'meal_ot_threshold', 'super_guarantee']);
const KIND_UNIT: Record<string, string> = { rate: '%', allowance: '$', multiplier: '×', threshold: '' };
const toInput = (kind: string, value: number) => kind === 'rate' ? +(value * 100).toFixed(4) : value;
const fromInput = (kind: string, input: number) => kind === 'rate' ? input / 100 : input;

function AwardRulesPanel({ onClose, canEdit }: { onClose: () => void; canEdit?: boolean }) {
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [editing, setEditing] = useState<any | null>(null);   // rule dto (or {} for new)
  const { ask, node: confirmNode } = useConfirm();
  const load = () => api.payAwardRules().then(setData).catch((e) => setErr(String(e.message || e)));
  useEffect(() => { load(); }, []);

  async function remove(r: any) {
    if (await ask({
      title: `Remove the award rule “${r.label}”?`,
      consequence: `The ${r.label} rate (${r.clause}) is deleted, so the payroll engine stops applying it from the next pay run. Pay runs already calculated keep the figures they were built with. Bringing the rule back means adding it again with its clause and rate.`,
      confirmLabel: 'Remove the rule',
      danger: true,
    }) === null) return;
    setErr(null); setMsg(null);
    try { await api.payDeleteAwardRule(r.id); setMsg('Rule removed.'); load(); }
    catch (e: any) { setErr(e.message || String(e)); }
  }

  return (
    <div className="lg-flex lg-justify-end lg-payroll-workspace__award-rules-panel-layer" onClick={onClose}>
      <div className="lg-payroll-workspace__award-rules-panel-scroll" onClick={(e) => e.stopPropagation()}>
        {confirmNode}
        <div className="lg-text-white lg-flex lg-justify-between lg-items-center lg-payroll-workspace__award-rules-panel-sticky">
          <div>
            <div className="lg-fs-lg lg-fw-800">Award interpretation rules</div>
            <div className="lg-fs-sm lg-mt-1 lg-payroll-workspace__payslip-panel-box-2">{data?.award || 'Local Government (State) Award'}{data?.effectiveFrom ? ` · effective ${fmtDate(data.effectiveFrom)}` : ''}</div>
          </div>
          <button onClick={onClose} className="lg-text-white lg-pointer lg-fw-700 lg-fs-sm lg-payroll-workspace__award-rules-panel-button">Close</button>
        </div>
        <div className="lg-p-6">
          <Lead>
            These are the exact rates the payroll engine applies, each tied to its award clause. They are stored as maintainable data — a coordinator can update a rate for a new financial year without a code change.
          </Lead>
          {data && !data.editable && <div className="lg-banner lg-mb-3" role="status">These rules are {data.status === 'submitted' ? 'waiting for approval' : 'in force'}, so they are not changed here. To change a rate, start a new set under Award Engine; it is tested, approved by a second officer and applies from its own date.</div>}
          {canEdit && data?.editable && (
            <button className="lg-btn lg-mb-4" onClick={() => setEditing({ kind: 'allowance', value: 0 })}>+ Add a rule</button>
          )}
          {msg && <div className="lg-banner lg-mb-3" role="status">{msg}</div>}
          {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
          {!data && !err && <div className="lg-text-muted">Loading…</div>}
          {(data?.groups || []).map((g: any) => (
            <div key={g.title} className="lg-mb-5">
              <div className="lg-mb-2 lg-fs-xs lg-fw-700 lg-text-muted lg-uppercase lg-payroll-workspace__runs-text">{g.title}</div>
              <div className="lg-payroll-workspace__award-rules-panel-card">
                {g.rows.map((r: any, i: number) => (
                  <div key={r.code} className={`lg-flex lg-items-center lg-gap-3 lg-payroll-workspace__award-rules-panel-box ${(i) ? 'lg-payroll-workspace__div-i7--v1a' : 'lg-payroll-workspace__div-i7--v1b'}`}>
                    <div className="lg-flex-1 lg-payroll-workspace__div-i1">
                      <div className="lg-fs-md lg-fw-600">{r.label}</div>
                      <div className="lg-fs-xs lg-text-muted">{r.clause}{r.note ? ` · ${r.note}` : ''}</div>
                    </div>
                    <div className={`lg-fw-800 lg-fs-lg lg-nowrap lg-tabular lg-payroll-workspace__runs-cell ${(/TABLE 2/.test(r.note || '')) ? 'lg-payroll-workspace__div-i9--v1a' : 'lg-payroll-workspace__div-i9--v1b'}`}>{r.display}</div>
                    {canEdit && data?.editable && (
                      <div className="lg-flex lg-gap-2">
                        <button title="Edit" className="lg-pointer lg-fs-sm lg-fw-700 lg-text-brand lg-nowrap lg-payroll-workspace__award-rules-panel-button-2" onClick={() => setEditing({ ...r })}>Edit</button>
                        {!CORE_AWARD_CODES.has(r.code) && <button title="Remove" aria-label={`Remove the ${r.label} rate`} className="lg-pointer lg-fs-sm lg-fw-700 lg-nowrap lg-payroll-workspace__award-rules-panel-button-3" onClick={() => remove(r)}><span aria-hidden="true">✕</span></button>}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ))}
          <div className="lg-fs-sm lg-payroll-workspace__award-rules-panel-card-2">
            Figures shown in amber are Part B / Table 2 monetary rates that re-index each State Wage Case — confirm them against the current award variation before the first live pay run.
          </div>
        </div>
      </div>
      {editing && <AwardRuleEditor rule={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); setMsg('Award rule saved.'); load(); }} />}
    </div>
  );
}


function AwardRuleEditor({ rule, onClose, onSaved }: { rule: any; onClose: () => void; onSaved: () => void }) {
  const isNew = !rule.id;
  const [f, setF] = useState<any>({
    id: rule.id, code: rule.code || '', label: rule.label || '', kind: rule.kind || 'allowance',
    value: String(toInput(rule.kind || 'allowance', Number(rule.value) || 0)),
    clause: rule.clause || '', note: rule.note || '',
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  const isCore = !isNew && CORE_AWARD_CODES.has(rule.code);
  const unit = KIND_UNIT[f.kind] || '';

  async function save() {
    setErr(null);
    const raw = Number(f.value);
    if (!Number.isFinite(raw)) { setErr('Enter a number for the value.'); return; }
    if (isNew && !f.code.trim()) { setErr('Enter a short code (e.g. "site_allowance").'); return; }
    if (!f.label.trim()) { setErr('Enter a label.'); return; }
    setBusy(true);
    try {
      await api.paySaveAwardRule({ id: f.id, code: isNew ? f.code.trim() : undefined, label: f.label.trim(), kind: f.kind, value: fromInput(f.kind, raw), clause: f.clause.trim() || undefined, note: f.note.trim() || undefined });
      onSaved();
    } catch (e: any) { setErr(e.message || String(e)); setBusy(false); }
  }
  return (
    <div className="lg-flex lg-justify-center lg-items-start lg-payroll-workspace__award-rule-editor-layer" onClick={onClose}>
      <div className="lg-payroll-workspace__award-rule-editor-scroll" onClick={(e) => e.stopPropagation()}>
        <div className="lg-text-white lg-fs-lg lg-fw-800 lg-payroll-workspace__deduction-modal-panel">{isNew ? 'Add an award rule' : 'Edit award rule'}</div>
        <div className="lg-p-5">
          {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
          {isCore && <div className="lg-banner lg-mb-3 lg-payroll-workspace__award-rule-editor-panel" role="status">This is a core interpretation rule the engine uses. You can change its value and references; the code is fixed.</div>}
          <label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-payroll-workspace__deductions-label">Label<span className="lg-text-danger"> *</span><input className="lg-input" value={f.label} onChange={(e) => set('label', e.target.value)} /></label>
          {isNew && <label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-payroll-workspace__deductions-label">Code<span className="lg-text-danger"> *</span><input className="lg-input" placeholder="e.g. site_allowance" value={f.code} onChange={(e) => set('code', e.target.value)} /></label>}
          <div className="lg-flex lg-gap-3">
            <label className="lg-flex-1 lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-payroll-workspace__deductions-label">Type
              <select className="lg-input" value={f.kind} onChange={(e) => set('kind', e.target.value)} disabled={isCore}>
                <option value="allowance">Allowance ($)</option>
                <option value="rate">Rate (%)</option>
                <option value="multiplier">Multiplier (×)</option>
                <option value="threshold">Threshold / hours</option>
              </select>
            </label>
            <label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-payroll-workspace__award-rule-editor-label">Value{unit ? ` (${unit})` : ''}<span className="lg-text-danger"> *</span><input className="lg-input" value={f.value} onChange={(e) => set('value', e.target.value)} /></label>
          </div>
          <label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-payroll-workspace__deductions-label">Award clause<input className="lg-input" placeholder="e.g. cl.20B(i)" value={f.clause} onChange={(e) => set('clause', e.target.value)} /></label>
          <label className="lg-fs-sm lg-fw-700 lg-mb-1 lg-block lg-payroll-workspace__deductions-label">Note<input className="lg-input" value={f.note} onChange={(e) => set('note', e.target.value)} /></label>
          <button className="lg-btn lg-w-full lg-mt-2" disabled={busy} onClick={save}>{busy ? 'Saving…' : (isNew ? 'Add rule' : 'Save changes')}</button>
        </div>
      </div>
    </div>
  );
}

function kpi(label: string, value: any, sub: string) {
  return <div className="lg-flex-1 lg-payroll-workspace__card lg-payroll-workspace__div-i10"><div className="lg-fs-xs lg-fw-700 lg-text-muted lg-uppercase lg-payroll-workspace__runs-text">{label}</div><div className="lg-fw-800 lg-mt-1 lg-tabular lg-payroll-workspace__text">{value}</div><div className="lg-fs-sm lg-text-muted">{sub}</div></div>;
}
