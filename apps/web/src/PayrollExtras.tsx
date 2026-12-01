import { AccountCode4 } from './AccountCode4';
import { TrackingFields } from './GlSetup';
import { useEffect, useState } from 'react';
import { readCsvFile } from './csv-encoding.mjs';
import { api, fetchScenarioReport, fetchAuditPack } from './api';
import { fmtMoney } from './ui';
import { AwardCurrencyBox } from './AwardCurrency';
import { DateInput } from './DateInput';
import './styles/screens/batch6.css';

/* =============================================================================
 * PAYROLL: PAY GROUPS, EMPLOYEE DETAILS, FILES, REPORTS, ELECTED MEMBERS (M11)
 * ========================================================================== */
const fyStart = () => { const n = new Date(); return `${n.getMonth() >= 6 ? n.getFullYear() : n.getFullYear() - 1}-07-01`; };
const today = () => new Date().toISOString().slice(0, 10);

function useAct(load: () => Promise<void>) {
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const act = async (fn: () => Promise<any>, ok: (r: any) => string) => {
    setBusy(true); setErr(null); setMsg(null);
    try { const r = await fn(); setMsg(ok(r)); await load(); return r; } catch (e: any) { setErr(e.message || String(e)); return null; } finally { setBusy(false); }
  };
  const banner = <>{msg && <div role="status" className="lg-mb-2 lg-fs-md">{msg}</div>}{err && <div className="lg-err" role="alert">{err}</div>}</>;
  return { act, busy, banner };
}

export function PayGroupsPanel({ canEdit }: { canEdit: boolean }) {
  const [groups, setGroups] = useState<any[]>([]);
  const [emps, setEmps] = useState<any[]>([]);
  const [inc, setInc] = useState<any[]>([]);
  const [g, setG] = useState<any>({ code: '', name: '', frequency: 'fortnightly' });
  const [empId, setEmpId] = useState('');
  const [d, setD] = useState<any>({});
  const load = async () => { setGroups(await api.payGroups()); setInc(await api.payIncomplete()); setEmps((await api.payReport('employees', { from: today(), to: today() })).rows || []); };
  const { act, busy, banner } = useAct(load);
  useEffect(() => { load().catch(() => undefined); }, []);
  return (
    <div>
      {banner}
      <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Pay groups</h3>
        <table className="lg-table"><thead><tr>{['Code', 'Group', 'Paid', 'Employees'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{groups.map((x) => <tr key={x.id}><td className="lg-td">{x.code}</td><td className="lg-td">{x.name}</td><td className="lg-td">{x.frequency}</td><td className="lg-td">{x.employees}</td></tr>)}</tbody></table>
        {canEdit && <div className="lg-flex lg-gap-2 lg-items-end lg-mt-2 lg-wrap">
          <label className="lg-label">Code<input className="lg-input lg-payroll-extras__pay-groups-panel-input" value={g.code} onChange={(e) => setG({ ...g, code: e.target.value })} /></label>
          <label className="lg-label">Name<input className="lg-input" value={g.name} onChange={(e) => setG({ ...g, name: e.target.value })} /></label>
          <label className="lg-label">Paid<select className="lg-input" value={g.frequency} onChange={(e) => setG({ ...g, frequency: e.target.value })}><option value="weekly">Weekly</option><option value="fortnightly">Fortnightly</option><option value="monthly">Monthly</option></select></label>
          <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.paySaveGroup(g), () => `${g.name} saved.`)}>Add group</button>
        </div>}
      </div>
      <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Employee payroll details</h3>
        <label className="lg-label lg-payroll-extras__pay-groups-panel-label">Employee<select className="lg-input" value={empId} onChange={(e) => { setEmpId(e.target.value); setD({}); }}><option value="">Choose…</option>{emps.map((x) => <option key={x.id} value={x.id}>{x.employeeNumber} {x.name}</option>)}</select></label>
        {empId && <div className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mt-2">
          <label className="lg-label">Pay group<select className="lg-input" value={d.payGroupId || ''} onChange={(e) => setD({ ...d, payGroupId: e.target.value })}><option value="">None</option>{groups.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
          <label className="lg-label">Gender<select className="lg-input" value={d.gender || ''} onChange={(e) => setD({ ...d, gender: e.target.value || null })}><option value="">Not set</option><option value="female">Female</option><option value="male">Male</option><option value="non_binary">Non-binary</option><option value="not_stated">Prefer not to say</option></select></label>
          <label className="lg-label">Date of birth<DateInput type="date" className="lg-input" value={d.dateOfBirth || ''} onChange={(e) => setD({ ...d, dateOfBirth: e.target.value })} /></label>
          <label className="lg-label">Started in local government<DateInput type="date" className="lg-input" value={d.lgCommencementDate || ''} onChange={(e) => setD({ ...d, lgCommencementDate: e.target.value })} /></label>
          <label className="lg-label">Employment type<select className="lg-input" value={d.employmentType || ''} onChange={(e) => setD({ ...d, employmentType: e.target.value || null })}><option value="">Not set</option><option value="full_time">Full time</option><option value="part_time">Part time</option><option value="casual">Casual</option><option value="fixed_term">Fixed term</option><option value="trainee">Trainee</option></select></label>
          <label className="lg-label">Work location<input className="lg-input" value={d.workLocation || ''} onChange={(e) => setD({ ...d, workLocation: e.target.value })} /></label>
          <label className="lg-label">Home address<input className="lg-input" value={d.homeAddressLine1 || ''} onChange={(e) => setD({ ...d, homeAddressLine1: e.target.value })} /></label>
          <label className="lg-label">Address line 2<input className="lg-input" value={d.homeAddressLine2 || ''} onChange={(e) => setD({ ...d, homeAddressLine2: e.target.value })} /></label>
          <label className="lg-label">Suburb<input className="lg-input" value={d.homeSuburb || ''} onChange={(e) => setD({ ...d, homeSuburb: e.target.value })} /></label>
          <label className="lg-label">State<select className="lg-input" value={d.homeState || ''} onChange={(e) => setD({ ...d, homeState: e.target.value || null })}><option value="">Not set</option>{['NSW', 'VIC', 'QLD', 'SA', 'WA', 'TAS', 'NT', 'ACT'].map((x) => <option key={x} value={x}>{x}</option>)}</select></label>
          <label className="lg-label">Postcode<input className="lg-input lg-payroll-extras__pay-groups-panel-input" inputMode="numeric" value={d.homePostcode || ''} onChange={(e) => setD({ ...d, homePostcode: e.target.value })} /></label>
          <label className="lg-fs-md"><input type="checkbox" checked={!!d.isKmp} onChange={(e) => setD({ ...d, isKmp: e.target.checked })} /> Key management personnel</label>
          {canEdit && <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.paySaveEmployeeDetails(empId, d), () => 'Saved.')}>Save</button>}
        </div>}
      </div>
      {empId && <PayrollCosting employeeId={empId} canEdit={canEdit} />}
      <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Payroll records not complete</h3>
        <table className="lg-table"><thead><tr>{['Employee', 'Missing'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{inc.map((x) => <tr key={x.id}><td className="lg-td">{x.employeeNumber} {x.name}</td><td className="lg-td">{x.missing.join(', ')}</td></tr>)}</tbody></table>
      </div>
    </div>
  );
}

export function PayRunFilesPanel({ canApprove }: { canApprove: boolean }) {
  const [runs, setRuns] = useState<any[]>([]);
  const load = async () => setRuns((await api.payRuns()).filter((r: any) => ['approved', 'paid'].includes(r.status)));
  const { act, busy, banner } = useAct(load);
  useEffect(() => { load().catch(() => undefined); }, []);
  return (
    <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
      {banner}
      <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Bank files and payslips</h3>
      <table className="lg-table"><thead><tr>{['Run', 'Period end', 'Status', 'Files', ''].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{runs.map((r) => <tr key={r.id}><td className="lg-td">{r.reference}</td><td className="lg-td">{String(r.periodEnd).slice(0, 10)}</td><td className="lg-td">{r.status}</td>
          <td className="lg-td"><a href={api.payBankFileUrl(r.id)} download={`${r.reference}.csv`}>CSV bank file</a>{' · '}<a href={api.paySuperStreamUrl(r.id)} download={`${r.reference}-superstream.csv`}>SuperStream file</a>{['UNION', 'CHILD_SUPPORT', 'SOCIAL_CLUB'].map((c) => <span key={c}>{' · '}<a href={api.payRemittanceUrl(r.id, c)} download={`${r.reference}-${c.toLowerCase()}.csv`}>{c === 'UNION' ? 'Union' : c === 'CHILD_SUPPORT' ? 'Child support' : 'Social club'} remittance</a></span>)}</td>
          <td className="lg-td">{canApprove && <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.payEmailPayslips(r.id), (x) => `${x.sent} payslips emailed.${x.noEmail.length ? ` No email address for ${x.noEmail.join(', ')}.` : ''}`)}>Email payslips</button>}</td></tr>)}</tbody></table>
    </div>
  );
}

const REPORTS: Array<[string, string]> = [['employee-trial-balance', 'Employee trial balance'], ['wages-breakdown', 'Wages for the LGIS declaration'], ['gl-reconciliation', 'Payroll to ledger reconciliation'], ['deductions', 'Deductions'], ['allowances', 'Allowances'], ['novated-leases', 'Novated leases'],
  ['workforce-profile', 'Workforce profile (gender, FTE, age)'], ['employees', 'Employees new, existing and terminated'], ['leave-taken', 'Annual and long service leave taken'], ['kmp', 'Key management personnel'], ['overtime-by-unit', 'Overtime by unit'], ['costing-by-classification', 'Costing by award and classification'], ['bank-details', 'Employee bank details (restricted)']];

export function PayrollReportsPanel() {
  const [kind, setKind] = useState('employee-trial-balance');
  const [from, setFrom] = useState(fyStart());
  const [to, setTo] = useState(today());
  const [rep, setRep] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [drill, setDrill] = useState<any>(null);
  const run = async () => { try { setErr(null); setDrill(null); setRep(await api.payReport(kind, kind === 'workforce-profile' ? { asAt: to } : { from, to })); } catch (e: any) { setErr(e.message); setRep(null); } };
  /* WP08.38: a row opens to the payslip lines behind it. */
  const drillOf = (r: any): Record<string, string> | null => {
    if (kind === 'wages-breakdown' && r.item) return { bucket: r.item };
    if (!r.employeeNumber) return null;
    if ((kind === 'deductions' || kind === 'novated-leases') && r.deduction) return { employeeNumber: r.employeeNumber, description: r.deduction };
    if (kind === 'allowances' && r.allowance) return { employeeNumber: r.employeeNumber, description: r.allowance };
    return { employeeNumber: r.employeeNumber };
  };
  const openDrill = async (r: any) => { const q = drillOf(r); if (!q) return; try { setErr(null); setDrill(await api.payReport('drilldown', { from, to, ...q })); } catch (e: any) { setErr(e.message); } };
  const rows: any[] = Array.isArray(rep) ? rep : rep?.rows || rep?.runs || rep?.items || [];
  const cols = rows.length ? Object.keys(rows[0]).filter((k) => k !== 'id' && typeof rows[0][k] !== 'object') : [];
  const label = (k: string) => k.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
  return (
    <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
        <label className="lg-label">Report<select className="lg-input" value={kind} onChange={(e) => { setKind(e.target.value); setRep(null); }}>{REPORTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        {kind !== 'workforce-profile' && <label className="lg-label">From<DateInput type="date" className="lg-input" value={from} onChange={(e) => setFrom(e.target.value)} /></label>}
        <label className="lg-label">{kind === 'workforce-profile' ? 'As at' : 'To'}<DateInput type="date" className="lg-input" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <button type="button" className="lg-btn" onClick={run}>Run</button>
        <button type="button" className="lg-btn--ghost" title="Paper eliminated, re-keying removed, validation and reconciliation for the period, to print for internal audit" onClick={() => fetchAuditPack(from, to).then((h) => { const u = URL.createObjectURL(new Blob([h], { type: 'text/html' })); window.open(u, '_blank'); setTimeout(() => URL.revokeObjectURL(u), 60000); }).catch((e: any) => setErr(e.message))}>Audit closure evidence pack</button>
      </div>
      {kind === 'workforce-profile' && rep && <div className="lg-fs-md lg-mt-3">
        <div>Headcount {rep.headcount}. FTE by gender: {Object.entries(rep.fteByGender).map(([g, v]) => `${g} ${v}`).join(', ')}.</div>
        <div>Part time and casual by gender: {Object.entries(rep.partTimeAndCasualByGender).map(([g, v]: any) => `${g} ${v.partTime} part time, ${v.casual} casual`).join('; ')}.</div>
        <div>Age by employment type: {Object.entries(rep.ageRangeByType).map(([t, v]: any) => `${t}: ${Object.entries(v).map(([b, n]) => `${b} ${n}`).join(', ')}`).join('; ')}.</div>
      </div>}
      {rows.length > 0 && <table className="lg-table lg-mt-3" ><thead><tr>{cols.map((c) => <th key={c} className="lg-th--last">{label(c)}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i} className={`${((drillOf(r))) ? 'lg-payroll-extras__tr-i1--v1a' : ''}`} title={drillOf(r) ? 'Open the payslip lines behind this row' : undefined} onClick={() => openDrill(r)}>{cols.map((c) => <td key={c} className="lg-td">{typeof r[c] === 'number' && !/runs|requests|employees|hours/i.test(c) ? fmtMoney(r[c]) : typeof r[c] === 'boolean' ? (r[c] ? 'Yes' : 'No') : String(r[c] ?? '').slice(0, 10) === String(r[c] ?? '') ? String(r[c] ?? '') : String(r[c] ?? '').slice(0, 40)}</td>)}</tr>)}</tbody></table>}
      {rep?.totals && <div className="lg-fs-md lg-mt-2">Totals: {Object.entries(rep.totals).map(([k, v]) => `${label(k)} ${fmtMoney(v)}`).join(', ')}.</div>}
      {rows.length > 0 && rows.some((r) => drillOf(r)) && !drill && <div className="lg-fs-md lg-text-muted lg-mt-1">Select a row to see the payslip lines behind it.</div>}
      {drill && <div className="lg-mt-4">
        <div className="lg-flex lg-justify-between lg-items-center">
          <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">{[drill.filter.employeeNumber, drill.filter.description, drill.filter.bucket].filter(Boolean).join(', ')}: {drill.rows.length} line(s) on {drill.payslips} payslip(s), {fmtMoney(drill.total)}</h3>
          <button type="button" className="lg-btn--ghost" onClick={() => setDrill(null)}>Close</button>
        </div>
        <table className="lg-table"><thead><tr>{['Pay run', 'Period ending', 'Employee', 'Line', 'Hours', 'Amount'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{drill.rows.map((l: any, i: number) => <tr key={i}><td className="lg-td">{l.payRun}</td><td className="lg-td">{l.periodEnd}</td><td className="lg-td">{l.employeeNumber} {l.name}</td><td className="lg-td">{l.description}</td><td className="lg-td">{l.hours ?? ''}</td><td className="lg-td">{fmtMoney(l.amount)}</td></tr>)}
            {!drill.rows.length && <tr><td colSpan={6} className="lg-empty">No payslip lines in this period match.</td></tr>}</tbody></table>
      </div>}
      {kind === 'gl-reconciliation' && rep && <div className="lg-fs-md lg-mt-2">{rep.allAgree ? 'Every pay run agrees with its journal.' : 'At least one pay run does not agree with its journal.'}</div>}
    </div>
  );
}

export function ElectedMembersPanel({ canEdit }: { canEdit: boolean }) {
  const [p, setP] = useState<any>({ memberName: '', memberRole: 'councillor', paymentType: 'meeting_fee', paidOn: today(), amount: '' });
  const [rep, setRep] = useState<any>(null);
  const load = async () => setRep(await api.payReport('elected-members', { from: fyStart(), to: today() }));
  const { act, busy, banner } = useAct(load);
  useEffect(() => { load().catch(() => undefined); }, []);
  return (
    <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
      {banner}
      <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Elected member fees and allowances</h3>
      {canEdit && <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
        <label className="lg-label">Member<input className="lg-input" value={p.memberName} onChange={(e) => setP({ ...p, memberName: e.target.value })} /></label>
        <label className="lg-label">Role<select className="lg-input" value={p.memberRole} onChange={(e) => setP({ ...p, memberRole: e.target.value })}><option value="mayor">Mayor</option><option value="deputy_mayor">Deputy mayor</option><option value="councillor">Councillor</option></select></label>
        <label className="lg-label">Payment<select className="lg-input" value={p.paymentType} onChange={(e) => setP({ ...p, paymentType: e.target.value })}><option value="meeting_fee">Meeting fee</option><option value="annual_allowance">Annual allowance</option><option value="ict_allowance">ICT allowance</option><option value="travel">Travel</option><option value="childcare">Childcare</option><option value="other_reimbursement">Other reimbursement</option><option value="superannuation">Superannuation</option></select></label>
        <label className="lg-label">Paid on<DateInput type="date" className="lg-input" value={p.paidOn} onChange={(e) => setP({ ...p, paidOn: e.target.value })} /></label>
        <label className="lg-label">Amount<input className="lg-input lg-payroll-extras__elected-members-panel-input" inputMode="decimal" value={p.amount} onChange={(e) => setP({ ...p, amount: e.target.value })} /></label>
        <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.payMemberPayment({ ...p, amount: Number(p.amount) }), () => 'Recorded.')}>Record</button>
      </div>}
      {rep && <table className="lg-table lg-mt-3" ><thead><tr>{['Member', 'Role', 'Payments', 'Total'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{rep.members.map((m: any) => <tr key={m.member}><td className="lg-td">{m.member}</td><td className="lg-td">{m.role.replace('_', ' ')}</td><td className="lg-td">{Object.entries(m.byType).map(([k, v]) => `${k.replace(/_/g, ' ')} ${fmtMoney(v)}`).join(', ')}</td><td className="lg-td">{fmtMoney(m.total)}</td></tr>)}</tbody></table>}
    </div>
  );
}

/* ---- Super, employment history and final pay (M11, second part) ---------------- */
const REASONS: Array<[string, string]> = [['resignation', 'Resignation'], ['retirement', 'Retirement'], ['dismissal', 'Dismissal'], ['redundancy', 'Redundancy'], ['end_of_contract', 'End of contract'], ['death', 'Death'], ['invalidity', 'Invalidity']];
export function SuperAndFinalPayPanel({ canEdit, canApprove }: { canEdit: boolean; canApprove: boolean }) {
  const [emps, setEmps] = useState<any[]>([]);
  const [set, setSet] = useState<any>(null);
  const [empId, setEmpId] = useState('');
  const [sup, setSup] = useState<any>({});
  const [hist, setHist] = useState<any[]>([]);
  const [fp, setFp] = useState<any>({ reason: 'resignation', terminationDate: today() });
  const [calc, setCalc] = useState<any>(null);
  const load = async () => { setSet(await api.paySettings()); setEmps((await api.payReport('employees', { from: today(), to: today() })).rows || []); };
  const { act, busy, banner } = useAct(load);
  useEffect(() => { load().catch(() => undefined); }, []);
  useEffect(() => { setHist([]); setCalc(null); setSup({}); if (empId) api.payHistory(empId).then(setHist).catch(() => undefined); }, [empId]);
  return (
    <div>
      {banner}
      {set && <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Superannuation settings</h3>
        <p className="lg-fs-md lg-payroll-extras__super-and-final-pay-panel-para">The guarantee is not payable on earnings above the quarterly maximum contribution base. Update it each July.</p>
        <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
          <label className="lg-label">Maximum base a quarter<input type="number" className="lg-input lg-payroll-extras__super-and-final-pay-panel-input" value={set.superMaxBaseQuarter} onChange={(e) => setSet({ ...set, superMaxBaseQuarter: e.target.value })} /></label>
          <label className="lg-label">Financial year<input className="lg-input lg-payroll-extras__pay-groups-panel-input-2" value={set.superMaxBaseYear || ''} onChange={(e) => setSet({ ...set, superMaxBaseYear: e.target.value })} /></label>
          <label className="lg-fs-md"><input type="checkbox" checked={!!set.blockIncompleteRecords} onChange={(e) => setSet({ ...set, blockIncompleteRecords: e.target.checked })} /> Do not approve a run with an incomplete payroll record</label>
          <label className="lg-fs-md"><input type="checkbox" checked={!!set.electedMemberSuper} onChange={(e) => setSet({ ...set, electedMemberSuper: e.target.checked })} /> Super paid to elected members</label>
          <label className="lg-fs-md"><input type="checkbox" checked={!!set.externalPayroll} onChange={(e) => setSet({ ...set, externalPayroll: e.target.checked })} /> Pay is calculated by an external payroll</label>
          {set.externalPayroll && <label className="lg-label">External system<input className="lg-input" value={set.externalSystem || ''} onChange={(e) => setSet({ ...set, externalSystem: e.target.value })} /></label>}
          {set.externalPayroll && <label className="lg-label">Payslip portal (https)<input className="lg-input lg-payroll-extras__super-and-final-pay-panel-input-2" value={set.externalPayslipUrl || ''} onChange={(e) => setSet({ ...set, externalPayslipUrl: e.target.value })} /></label>}
          {canApprove && <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.paySaveSettings(set), () => 'Payroll settings saved.')}>Save settings</button>}
        </div>
      </div>}
      <TaxTablesBox canApprove={canApprove} />
      <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Employee</h3>
        <label className="lg-label lg-payroll-extras__pay-groups-panel-label">Employee<select className="lg-input" value={empId} onChange={(e) => setEmpId(e.target.value)}><option value="">Choose…</option>{emps.map((x) => <option key={x.id} value={x.id}>{x.employeeNumber} {x.name}</option>)}</select></label>
        {empId && <>
          <h3 className="lg-mt-3 lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Super fund</h3>
          <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
            <label className="lg-label">Fund name<input className="lg-input" value={sup.superFundName || ''} onChange={(e) => setSup({ ...sup, superFundName: e.target.value })} /></label>
            <label className="lg-label">Fund ABN<input className="lg-input lg-payroll-extras__super-and-final-pay-panel-input-3" value={sup.superFundAbn || ''} onChange={(e) => setSup({ ...sup, superFundAbn: e.target.value })} /></label>
            <label className="lg-label">Fund USI<input className="lg-input lg-payroll-extras__super-and-final-pay-panel-input" value={sup.superFundUsi || ''} onChange={(e) => setSup({ ...sup, superFundUsi: e.target.value })} /></label>
            <label className="lg-label">Member number<input className="lg-input lg-payroll-extras__super-and-final-pay-panel-input" value={sup.superMemberNumber || ''} onChange={(e) => setSup({ ...sup, superMemberNumber: e.target.value })} /></label>
            <label className="lg-label">Extra employer %<input type="number" className="lg-input lg-payroll-extras__pay-groups-panel-input" value={sup.employerSuperExtraPct ?? ''} onChange={(e) => setSup({ ...sup, employerSuperExtraPct: e.target.value })} /></label>
            {canEdit && <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.paySaveSuper(empId, sup), () => 'Super fund details saved.')}>Save</button>}
          </div>
          <h3 className="lg-mt-3 lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Employment history</h3>
          {hist.length === 0 ? <p className="lg-fs-md">No changes recorded yet.</p> :
            <table className="lg-table"><thead><tr>{['When', 'What', 'From', 'To', 'By'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
              <tbody>{hist.map((h, i) => <tr key={i}><td className="lg-td">{String(h.changedAt).slice(0, 10)}</td><td className="lg-td">{String(h.field).replace(/_/g, ' ')}</td><td className="lg-td">{h.fromValue ?? ''}</td><td className="lg-td">{h.toValue ?? ''}</td><td className="lg-td">{h.changedBy || ''}</td></tr>)}</tbody></table>}
          {canApprove && <>
            <h3 className="lg-mt-3 lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Final pay</h3>
            <p className="lg-fs-md lg-payroll-extras__super-and-final-pay-panel-para">The 17.5 per cent loading, the long service leave rule and the redundancy scale are the National Employment Standards defaults, to confirm against the award and agreement.</p>
            <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
              <label className="lg-label">Reason<select className="lg-input" value={fp.reason} onChange={(e) => setFp({ ...fp, reason: e.target.value })}>{REASONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
              <label className="lg-label">Last day<DateInput type="date" className="lg-input" value={fp.terminationDate} onChange={(e) => setFp({ ...fp, terminationDate: e.target.value })} /></label>
              <label className="lg-label">Hours in final period<input type="number" className="lg-input lg-payroll-extras__pay-groups-panel-input" value={fp.finalPeriodHours ?? ''} onChange={(e) => setFp({ ...fp, finalPeriodHours: e.target.value })} /></label>
              <label className="lg-label">Notice in lieu (weeks)<input type="number" className="lg-input lg-payroll-extras__pay-groups-panel-input" value={fp.noticeInLieuWeeks ?? ''} onChange={(e) => setFp({ ...fp, noticeInLieuWeeks: e.target.value })} /></label>
              <label className="lg-label">Hourly rate (blank to use salary)<input type="number" className="lg-input lg-payroll-extras__elected-members-panel-input" value={fp.hourlyRate ?? ''} onChange={(e) => setFp({ ...fp, hourlyRate: e.target.value || undefined })} /></label>
              <button type="button" className="lg-btn" disabled={busy} onClick={async () => { const r = await act(() => api.payFinalPay(empId, fp), () => 'Final pay calculated and kept.'); if (r) setCalc(r); }}>Calculate</button>
            </div>
            {calc && <div className="lg-mt-3">
              <div className="lg-fs-md">{calc.yearsOfService} years of service at {fmtMoney(calc.hourlyRate)} an hour. Long service leave {calc.lslEligible ? 'is' : 'is not'} payable.{calc.redundancyWeeks ? ` ${calc.redundancyWeeks} weeks redundancy.` : ''}</div>
              <table className="lg-table lg-mt-2" ><thead><tr>{['Item', 'Hours', 'Amount', 'Tax treatment'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
                <tbody>{calc.items.map((i: any) => <tr key={i.item}><td className="lg-td">{i.item}</td><td className="lg-td">{i.hours ?? ''}</td><td className="lg-td">{fmtMoney(i.amount)}</td><td className="lg-td">{i.tax}</td></tr>)}</tbody></table>
              <div className="lg-fs-md lg-mt-2">Gross {fmtMoney(calc.gross)}, of which employment termination payment {fmtMoney(calc.etp)}.</div>
            </div>}
          </>}
        </>}
      </div>
    </div>
  );
}

/* ---- External payroll interface (M11 WF-A) ------------------------------------------ */
/* readCsvFile, not readAsText: a payroll system's export is rarely UTF-8,
   and the decoder decides the character set. */
const readFile = async (f: File) => (await readCsvFile(f)).text;
export function ExternalPayrollPanel({ canApprove }: { canApprove: boolean }) {
  const [groups, setGroups] = useState<any[]>([]);
  const [codes, setCodes] = useState<any[]>([]);
  const [exports, setExports] = useState<any[]>([]);
  const [imports, setImports] = useState<any[]>([]);
  const [types, setTypes] = useState<any[]>([]);
  const [p, setP] = useState<any>({ payGroupId: '', from: '', to: '' });
  const [prev, setPrev] = useState<any>(null);
  const [reason, setReason] = useState('');
  const [nc, setNc] = useState<any>({ bucket: '', payCode: '', effectiveFrom: today() });
  const [rec, setRec] = useState<any>(null);
  const [asAt, setAsAt] = useState(today());
  const [lastImport, setLastImport] = useState<any>(null);
  const [pickup, setPickup] = useState<any>(null);
  useEffect(() => { api.xpPickupStatus().then(setPickup).catch(() => undefined); }, [lastImport]);
  const load = async () => { setGroups(await api.payGroups()); setCodes(await api.xpPayCodes()); setExports(await api.xpExports()); setImports(await api.xpImports()); setTypes(await api.xpLeaveTypes()); };
  const { act, busy, banner } = useAct(load);
  useEffect(() => { load().catch(() => undefined); }, []);
  const ready = !!(p.payGroupId && p.from && p.to);
  return (
    <div>
      {banner}
      <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Send a period</h3>
        <p className="lg-fs-md lg-payroll-extras__super-and-final-pay-panel-para">Approved timesheets and approved leave, interpreted against the award and mapped to the external payroll's pay codes. Switch the external payroll on under Super, history and final pay. The file layout is a proposal to confirm with the receiving system.</p>
        <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
          <label className="lg-label">Pay group<select className="lg-input" value={p.payGroupId} onChange={(e) => { setP({ ...p, payGroupId: e.target.value }); setPrev(null); }}><option value="">Choose…</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></label>
          <label className="lg-label">From<DateInput type="date" className="lg-input" value={p.from} onChange={(e) => { setP({ ...p, from: e.target.value }); setPrev(null); }} /></label>
          <label className="lg-label">To<DateInput type="date" className="lg-input" value={p.to} onChange={(e) => { setP({ ...p, to: e.target.value }); setPrev(null); }} /></label>
          <button type="button" className="lg-btn--ghost" title={ready ? undefined : 'Choose the pay group and period first'} disabled={busy} onClick={async () => { if (!ready) return; const r = await act(() => api.xpPreview(p), (x) => `${x.lines.length} lines for ${x.employees} employees, ${x.totalHours} hours.`); if (r) setPrev(r); }}>Preview</button>
          {canApprove && <label className="lg-label">Reason, if sending again<input className="lg-input" value={reason} onChange={(e) => setReason(e.target.value)} /></label>}
          {canApprove && <button type="button" className="lg-btn" title={ready ? undefined : 'Choose the pay group and period first'} disabled={busy} onClick={() => ready && act(() => api.xpExport({ ...p, rerunReason: reason || undefined }), (x) => `${x.reference} sent, ${x.lines} lines.`)}>Send</button>}
        </div>
        {prev?.unmapped?.length > 0 && <div className="lg-err" role="alert">No pay code for: {prev.unmapped.join(', ')}.</div>}
        {prev && <table className="lg-table lg-mt-2" ><thead><tr>{['Employee', 'Bucket', 'Pay code', 'Date', 'Hours'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{prev.lines.slice(0, 200).map((l: any, i: number) => <tr key={i}><td className="lg-td">{l.employeeNumber}</td><td className="lg-td">{l.bucket}</td><td className="lg-td">{l.payCode || 'None'}</td><td className="lg-td">{l.workDate}</td><td className="lg-td">{l.hours}</td></tr>)}</tbody></table>}
      </div>
      <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Export log</h3>
        <table className="lg-table"><thead><tr>{['Export', 'Pay group', 'Period', 'Kind', 'Status', 'Lines', 'Hours', 'By', 'File', ''].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{exports.map((x) => <tr key={x.id}><td className="lg-td">{x.reference}</td><td className="lg-td">{x.payGroup || 'All'}</td><td className="lg-td">{x.periodStart} to {x.periodEnd}</td><td className="lg-td">{x.kind}{x.rerunReason ? `: ${x.rerunReason}` : ''}</td><td className="lg-td">{String(x.status).replace('_', ' ')}</td>
            <td className="lg-td">{x.lineCount}{x.acceptedLines != null ? ` (${x.acceptedLines} accepted)` : ''}</td><td className="lg-td">{x.totalHours}</td><td className="lg-td">{x.exportedBy || ''}</td>
            <td className="lg-td">{canApprove ? <a href={api.xpFileUrl(x.id)} download={`${x.reference}.csv`} title={`SHA-256 ${x.sha256}`}>CSV</a> : ''}</td>
            <td className="lg-td"><button type="button" className="lg-btn--ghost" onClick={async () => setRec({ id: x.id, ...(await api.xpReconciliation(x.id)) })}>Reconcile</button></td></tr>)}</tbody></table>
        {rec && <div className="lg-mt-3 lg-fs-md">
          <div>{rec.reference}: sent {rec.sent.lines} lines ({rec.sent.hours} h), accepted {rec.accepted.lines}, rejected {rec.rejected.lines}, resent {rec.resent.lines}, awaiting a result {rec.awaiting.lines}.</div>
          {rec.rejectedLines.length > 0 && <table className="lg-table lg-mt-2" ><thead><tr>{['Line', 'Employee', 'Pay code', 'Date', 'Hours', 'Reason', 'Status'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
            <tbody>{rec.rejectedLines.map((l: any) => <tr key={l.lineNo}><td className="lg-td">{l.lineNo}</td><td className="lg-td">{l.employeeNumber}</td><td className="lg-td">{l.payCode}</td><td className="lg-td">{l.date}</td><td className="lg-td">{l.hours}</td><td className="lg-td">{l.reason}</td><td className="lg-td">{l.status}</td></tr>)}</tbody></table>}
          {canApprove && <div className="lg-flex lg-gap-2 lg-items-end lg-wrap lg-mt-2">
            <label className="lg-label">Result file from the external payroll (Line, Reason; blank means all accepted)<input type="file" accept=".csv,text/csv" className="lg-input" onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; const csv = await readFile(f); await act(() => api.xpResult(rec.id, { csv }), (x) => `${x.accepted} accepted, ${x.rejected} rejected.`); setRec({ id: rec.id, ...(await api.xpReconciliation(rec.id)) }); }} /></label>
            <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.xpResult(rec.id, { rejections: [] }), () => 'Every line marked accepted.')}>All accepted</button>
            <button type="button" className="lg-btn--ghost" title={rec.rejected.lines === 0 ? 'Nothing is waiting to be resent' : undefined} disabled={busy || rec.rejected.lines === 0} onClick={() => act(() => api.xpResend(rec.id), (x) => `${x.reference} resent ${x.lines} corrected lines.`)}>Resend rejected lines</button>
          </div>}
        </div>}
      </div>
      <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Pay code map</h3>
        <table className="lg-table"><thead><tr>{['Bucket', 'Pay code', 'From', 'Set by'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{codes.map((x) => <tr key={x.id}><td className="lg-td">{x.bucket}</td><td className="lg-td">{x.payCode}</td><td className="lg-td">{x.effectiveFrom}</td><td className="lg-td">{x.createdBy || 'Starting map'}</td></tr>)}</tbody></table>
        {canApprove && <div className="lg-flex lg-gap-2 lg-items-end lg-wrap lg-mt-2">
          <label className="lg-label">Bucket<input className="lg-input lg-payroll-extras__super-and-final-pay-panel-input" value={nc.bucket} onChange={(e) => setNc({ ...nc, bucket: e.target.value })} /></label>
          <label className="lg-label">Pay code<input className="lg-input lg-payroll-extras__pay-groups-panel-input-2" value={nc.payCode} onChange={(e) => setNc({ ...nc, payCode: e.target.value })} /></label>
          <label className="lg-label">From<DateInput type="date" className="lg-input" value={nc.effectiveFrom} onChange={(e) => setNc({ ...nc, effectiveFrom: e.target.value })} /></label>
          <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.xpSavePayCode(nc), (x) => `${x.bucket} maps to ${x.payCode} from ${x.effectiveFrom}.`)}>Save mapping</button>
        </div>}
      </div>
      <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">From the payroll</h3>
        <p className="lg-fs-md lg-payroll-extras__super-and-final-pay-panel-para">Employees: a CSV with Employee number, Pay group, Ordinary weekly hours and Base rate. Leave balances: Employee number, Leave type and Balance hours, for the types the external payroll keeps.</p>
        {canApprove && <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
          <label className="lg-label">Employee file<input type="file" accept=".csv,text/csv" className="lg-input" onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; const csv = await readFile(f); const r = await act(() => api.xpImportEmployees(csv), (x) => `${x.applied} of ${x.read} employees updated.`); if (r) setLastImport(r); }} /></label>
          <label className="lg-label">Balances as at<DateInput type="date" className="lg-input" value={asAt} onChange={(e) => setAsAt(e.target.value)} /></label>
          <label className="lg-label">Leave balance file<input type="file" accept=".csv,text/csv" className="lg-input" onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; const csv = await readFile(f); const r = await act(() => api.xpImportLeave(asAt, csv), (x) => `${x.applied} of ${x.read} balances loaded.`); if (r) setLastImport(r); }} /></label>
        </div>}
        {pickup && <div className="lg-fs-md lg-mt-2">
          {pickup.configured
            ? <>The employee file is also picked up from the server's pick-up folder every 15 minutes. {pickup.waiting} file(s) waiting.{pickup.lastPicked ? ` Last picked up: ${pickup.lastPicked.sourceFile}, ${new Date(pickup.lastPicked.importedAt).toLocaleString('en-AU')}, ${pickup.lastPicked.rowsApplied} of ${pickup.lastPicked.rowsRead} applied.` : ''}{' '}
                {canApprove && <button type="button" className="lg-btn--ghost" disabled={busy} onClick={async () => { const r = await act(() => api.xpPickUp(), (x) => `${x.files.length} file(s) picked up.`); if (r) setLastImport({ exceptions: [] }); }}>Pick up now</button>}</>
            : <>No pick-up folder is set on this server, so the employee file is loaded by hand here. The administrator can set PAYROLL_PICKUP_DIR to have it picked up on a schedule.</>}
        </div>}
        {lastImport?.exceptions?.length > 0 && <table className="lg-table lg-mt-2" ><thead><tr>{['Employee', 'Exception'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{lastImport.exceptions.map((x: any, i: number) => <tr key={i}><td className="lg-td">{x.employeeNumber}</td><td className="lg-td">{x.problem}</td></tr>)}</tbody></table>}
        <h3 className="lg-mt-3 lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Where each leave balance is kept</h3>
        <table className="lg-table"><thead><tr>{['Leave type', 'Kept in'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{types.map((t) => <tr key={t.code}><td className="lg-td">{t.name}</td><td className="lg-td">{canApprove ? <select className="lg-input" value={t.balanceMaster} onChange={(e) => act(() => api.xpSaveLeaveMaster(t.code, e.target.value), () => `${t.name} balances are now kept in ${e.target.value === 'external' ? 'the external payroll' : 'iConciergeCRM'}.`)}><option value="lgerp">iConciergeCRM</option><option value="external">External payroll</option></select> : t.balanceMaster === 'external' ? 'External payroll' : 'iConciergeCRM'}</td></tr>)}</tbody></table>
        <h3 className="lg-mt-3 lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Import log</h3>
        <table className="lg-table"><thead><tr>{['When', 'File', 'As at', 'Read', 'Applied', 'Exceptions', 'By'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{imports.map((x) => <tr key={x.id}><td className="lg-td">{String(x.importedAt).slice(0, 10)}</td><td className="lg-td">{x.kind === 'employees' ? 'Employees' : 'Leave balances'}</td><td className="lg-td">{x.asAt || ''}</td><td className="lg-td">{x.rowsRead}</td><td className="lg-td">{x.rowsApplied}</td><td className="lg-td">{x.exceptionCount}</td><td className="lg-td">{x.importedBy || ''}</td></tr>)}</tbody></table>
      </div>
    </div>
  );
}

/* ---- Back pay, costing corrections and the wages accrual (M11) ---------------------- */
export function AdjustmentsPanel({ canApprove }: { canApprove: boolean }) {
  const [emps, setEmps] = useState<any[]>([]);
  const [adj, setAdj] = useState<any[]>([]);
  const [jn, setJn] = useState<any[]>([]);
  const [bp, setBp] = useState<any>({ employeeId: '', effectiveFrom: '', increasePct: '' });
  const [bpRes, setBpRes] = useState<any>(null);
  const [cr, setCr] = useState<any>({ employeeId: '', from: '', to: '', costCentreCode: '', reason: '' });
  const [crRes, setCrRes] = useState<any>(null);
  const [me, setMe] = useState('');
  const [acRes, setAcRes] = useState<any>(null);
  const load = async () => { setEmps((await api.payReport('employees', { from: today(), to: today() })).rows || []); setAdj(await api.payAdjustments()); setJn(await api.payJournals()); };
  const { act, busy, banner } = useAct(load);
  useEffect(() => { load().catch(() => undefined); }, []);
  const bpBody = () => ({ employeeIds: bp.employeeId ? [bp.employeeId] : [], effectiveFrom: bp.effectiveFrom, increasePct: Number(bp.increasePct) });
  const empSel = (v: string, on: (x: string) => void) => <select className="lg-input" value={v} onChange={(e) => on(e.target.value)}><option value="">Choose…</option>{emps.map((x) => <option key={x.id} value={x.id}>{x.employeeNumber} {x.name}</option>)}</select>;
  return (
    <div>
      {banner}
      <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Back pay</h3>
        <p className="lg-fs-md lg-payroll-extras__super-and-final-pay-panel-para">A backdated increase applied to ordinary earnings (not allowances) on every approved payslip since the date. Held back pay is paid in the employee's next pay run. It is taxed with that pay; the ATO back payment method is a proposal to confirm.</p>
        <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
          <label className="lg-label">Employee{empSel(bp.employeeId, (x) => setBp({ ...bp, employeeId: x }))}</label>
          <label className="lg-label">Effective from<DateInput type="date" className="lg-input" value={bp.effectiveFrom} onChange={(e) => setBp({ ...bp, effectiveFrom: e.target.value })} /></label>
          <label className="lg-label">Increase %<input type="number" className="lg-input lg-payroll-extras__pay-groups-panel-input" value={bp.increasePct} onChange={(e) => setBp({ ...bp, increasePct: e.target.value })} /></label>
          <button type="button" className="lg-btn--ghost" disabled={busy} onClick={async () => { const r = await act(() => api.payBackPay(bpBody()), (x) => `Back pay ${fmtMoney(x.total)}.`); if (r) setBpRes(r); }}>Work it out</button>
          {canApprove && <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.payBackPay(bpBody(), true), (x) => `Back pay of ${fmtMoney(x.total)} held for the next pay run.`)}>Hold for next run</button>}
        </div>
        {bpRes && <table className="lg-table lg-mt-2" ><thead><tr>{['Employee', 'Run', 'Period end', 'Paid', 'Back pay'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{bpRes.employees.flatMap((e: any) => e.runs.map((r: any) => <tr key={e.employeeId + r.reference}><td className="lg-td">{e.name}</td><td className="lg-td">{r.reference}</td><td className="lg-td">{r.periodEnd}</td><td className="lg-td">{fmtMoney(r.paid)}</td><td className="lg-td">{fmtMoney(r.backPay)}</td></tr>))}</tbody></table>}
        <h3 className="lg-mt-3 lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Held and paid</h3>
        <table className="lg-table"><thead><tr>{['Employee', 'What', 'Amount', 'Status', 'Paid in', ''].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{adj.map((a) => <tr key={a.id}><td className="lg-td">{a.name}</td><td className="lg-td">{a.description}</td><td className="lg-td">{fmtMoney(a.amount)}</td><td className="lg-td">{a.status}</td><td className="lg-td">{a.paidIn || ''}</td>
            <td className="lg-td">{canApprove && a.status === 'pending' && <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.payCancelAdjustment(a.id), () => 'Back pay cancelled.')}>Cancel</button>}</td></tr>)}</tbody></table>
      </div>
      <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Move wages to the right account number</h3>
        <p className="lg-fs-md lg-payroll-extras__super-and-final-pay-panel-para">A correcting journal worked out from the approved pay runs in the span, for the payslips not already costed there.</p>
        <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
          <label className="lg-label">Employee{empSel(cr.employeeId, (x) => setCr({ ...cr, employeeId: x }))}</label>
          <label className="lg-label">From<DateInput type="date" className="lg-input" value={cr.from} onChange={(e) => setCr({ ...cr, from: e.target.value })} /></label>
          <label className="lg-label">To<DateInput type="date" className="lg-input" value={cr.to} onChange={(e) => setCr({ ...cr, to: e.target.value })} /></label>
          <div className="lg-label">Move to (account number, project optional)<AccountCode4 compact label="Move wages to" required={false} value={cr.accountString || ''} onChange={(v) => setCr({ ...cr, accountString: v })} /></div>
          <button type="button" className="lg-btn--ghost" disabled={busy} onClick={async () => { const r = await act(() => api.payCorrection(cr), (x) => `${x.runs.length} runs, gross ${fmtMoney(x.gross)} and super ${fmtMoney(x.super)} to move.`); if (r) setCrRes(r); }}>Work it out</button>
          {canApprove && <label className="lg-label">Reason<input className="lg-input" value={cr.reason} onChange={(e) => setCr({ ...cr, reason: e.target.value })} /></label>}
          {canApprove && <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.payCorrection(cr, true), (x) => `Journal ${x.journalNumber} posted.`)}>Post the journal</button>}
        </div>
        {crRes && <table className="lg-table lg-mt-2" ><thead><tr>{['Run', 'Period end', 'Gross', 'Super', 'Was costed to'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{crRes.runs.map((r: any) => <tr key={r.reference}><td className="lg-td">{r.reference}</td><td className="lg-td">{r.periodEnd}</td><td className="lg-td">{fmtMoney(r.gross)}</td><td className="lg-td">{fmtMoney(r.super)}</td><td className="lg-td">{r.fromCostCentre || 'No cost centre'}</td></tr>)}</tbody></table>}
      </div>
      <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Month-end wages accrual</h3>
        <p className="lg-fs-md lg-payroll-extras__super-and-final-pay-panel-para">Wages earned after each pay group's last approved run, at that run's daily rate, accrued to 2530 Accrued Wages and reversed on the first of the next month.</p>
        <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
          <label className="lg-label">Month end<DateInput type="date" className="lg-input" value={me} onChange={(e) => setMe(e.target.value)} /></label>
          <button type="button" className="lg-btn--ghost" disabled={busy} onClick={async () => { const r = await act(() => api.payAccrual({ monthEnd: me }), (x) => `${fmtMoney(x.total)} to accrue.`); if (r) setAcRes(r); }}>Work it out</button>
          {canApprove && <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.payAccrual({ monthEnd: me }, true), (x) => `Journal ${x.journalNumber} posted, reversed by ${x.reversalNumber} on ${x.reversesOn}.`)}>Post the accrual</button>}
        </div>
        {acRes && <table className="lg-table lg-mt-2" ><thead><tr>{['Pay group', 'Last run', 'Unpaid days', 'Gross', 'Super'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{acRes.groups.map((g: any) => <tr key={g.payGroup}><td className="lg-td">{g.payGroup}</td><td className="lg-td">{g.lastRun}</td><td className="lg-td">{g.unpaidDays}</td><td className="lg-td">{fmtMoney(g.gross)}</td><td className="lg-td">{fmtMoney(g.super)}</td></tr>)}</tbody></table>}
        <h3 className="lg-mt-3 lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Payroll journals</h3>
        <table className="lg-table"><thead><tr>{['When', 'Kind', 'Employee', 'Amount', 'Journal', 'Reason', 'By'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{jn.map((j) => <tr key={j.id}><td className="lg-td">{String(j.postedAt).slice(0, 10)}</td><td className="lg-td">{String(j.kind).replace('_', ' ')}</td><td className="lg-td">{j.employee || ''}</td><td className="lg-td">{fmtMoney(j.amount)}</td><td className="lg-td">{j.journalNumber || ''}</td><td className="lg-td">{j.reason || ''}</td><td className="lg-td">{j.postedBy || ''}</td></tr>)}</tbody></table>
      </div>
    </div>
  );
}

/* WP08.09: the yearly ATO update, loaded from a file rather than a migration. */
function TaxTablesBox({ canApprove }: { canApprove: boolean }) {
  const [sets, setSets] = useState<any[]>([]);
  const [f, setF] = useState<any>({ effectiveFrom: '', superGuarantee: '', replace: false });
  const load = async () => setSets(await api.payTaxTables());
  const { act, busy, banner } = useAct(load);
  useEffect(() => { load().catch(() => undefined); }, []);
  return (
    <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
      {banner}
      <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">ATO tax tables</h3>
      <p className="lg-fs-md lg-payroll-extras__super-and-final-pay-panel-para">Load each year's Schedule 1 coefficients as a CSV with the columns Scale, Bracket, Earnings less than, A and B. A new super guarantee rate, given as a fraction, applies from the same date.</p>
      <table className="lg-table"><thead><tr>{['Applies from', 'Scales', 'Brackets'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{sets.map((x) => <tr key={x.effectiveFrom}><td className="lg-td">{x.effectiveFrom}</td><td className="lg-td">{x.scales}</td><td className="lg-td">{x.brackets}</td></tr>)}</tbody></table>
      {canApprove && <div className="lg-flex lg-gap-2 lg-items-end lg-wrap lg-mt-2">
        <label className="lg-label">Applies from<DateInput type="date" className="lg-input" value={f.effectiveFrom} onChange={(e) => setF({ ...f, effectiveFrom: e.target.value })} /></label>
        <label className="lg-label">Super guarantee<input className="lg-input lg-payroll-extras__pay-groups-panel-input" value={f.superGuarantee} onChange={(e) => setF({ ...f, superGuarantee: e.target.value })} /></label>
        <label className="lg-fs-md"><input type="checkbox" checked={f.replace} onChange={(e) => setF({ ...f, replace: e.target.checked })} /> Replace tables already loaded for that date</label>
        <label className="lg-label">Coefficient file<input type="file" accept=".csv,text/csv" className="lg-input" disabled={busy} onChange={async (e) => { const file = e.target.files?.[0]; if (!file) return; const csv = await readFile(file); await act(() => api.payLoadTaxTables({ ...f, csv }), (x) => `${x.brackets} brackets in ${x.scales} scales loaded from ${x.effectiveFrom}.`); }} /></label>
      </div>}
    </div>
  );
}

/* ---- Closing a pay period (M12 WF-C1, WF-C8, WF-F1 to WF-F5, WF-G3) ---------------- */
const KIND_LABEL: Record<string, string> = { high_overtime: 'High overtime', negative_balance: 'Negative leave balance', timesheet_not_submitted: 'Timesheet not submitted', timesheet_not_approved: 'Timesheet not approved',
  leave_not_approved: 'Leave not approved', invalid_entry: 'Entry not valid', overlapping_entries: 'Entries overlap', correction_not_decided: 'Correction not decided' };
const mins = (m: any) => m == null ? '' : `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
export function PayCloseWorkspace({ canApprove }: { canApprove: boolean }) {
  const [groups, setGroups] = useState<any[]>([]);
  const [cal, setCal] = useState<any[]>([]);
  const [p, setP] = useState<any>({ payGroupId: '', from: '', to: '' });
  const [view, setView] = useState<string>('status');
  const [data, setData] = useState<any>(null);
  const [gen, setGen] = useState<any>({ firstStart: '', periods: '' });
  const [tol, setTol] = useState('0.1');
  const [unlockReason, setUnlockReason] = useState('');
  const [corr, setCorr] = useState<any[]>([]);
  const [outcome, setOutcome] = useState<any>(null);
  const load = async () => { setGroups(await api.payGroups()); setCal(await api.pcCalendar(p.payGroupId || undefined)); setCorr(await api.pcCorrections()); setOutcome(await api.pcOutcome()); };
  const { act, busy, banner } = useAct(load);
  useEffect(() => { load().catch(() => undefined); }, [p.payGroupId]);
  const ready = !!(p.payGroupId && p.from && p.to);
  const show = (v: string) => act(async () => { setView(v); const r = v === 'status' ? await api.pcStatus(p) : v === 'exceptions' ? await api.pcExceptions(p) : await api.pcTotals(p); setData(r); return r; }, () => 'Up to date.');
  return (
    <div>
      {banner}
      <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Pay period</h3>
        <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
          <label className="lg-label">Pay group<select className="lg-input" value={p.payGroupId} onChange={(e) => { setP({ ...p, payGroupId: e.target.value }); setData(null); }}><option value="">Choose…</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></label>
          <label className="lg-label">Period<select className="lg-input" value={p.from} onChange={(e) => { const c = cal.find((x) => x.periodStart === e.target.value); setP({ ...p, from: c?.periodStart || '', to: c?.periodEnd || '' }); setData(null); }}><option value="">Choose…</option>{cal.filter((c) => !p.payGroupId || c.payGroupId === p.payGroupId).map((c) => <option key={c.id} value={c.periodStart}>{c.periodStart} to {c.periodEnd}{c.status === 'locked' ? ' (locked)' : ''}</option>)}</select></label>
          {(['status', 'exceptions', 'totals'] as const).map((v) => <button key={v} type="button" className={view === v && data ? 'lg-btn' : 'lg-btn--ghost'} title={ready ? undefined : 'Choose the pay group and period first'} disabled={busy} onClick={() => ready && show(v)}>{v === 'status' ? 'Timesheets and leave' : v === 'exceptions' ? 'Exceptions' : 'Totals against last period'}</button>)}
        </div>
        {canApprove && p.payGroupId && <div className="lg-flex lg-gap-2 lg-items-end lg-wrap lg-mt-2">
          <label className="lg-label">Calendar from<DateInput type="date" className="lg-input" value={gen.firstStart} onChange={(e) => setGen({ ...gen, firstStart: e.target.value })} /></label>
          <label className="lg-label">Periods<input type="number" className="lg-input lg-payroll-extras__pay-close-workspace-input" value={gen.periods} onChange={(e) => setGen({ ...gen, periods: e.target.value })} /></label>
          <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.pcGenerate({ payGroupId: p.payGroupId, firstStart: gen.firstStart, periods: Number(gen.periods) || undefined }), (x) => `${x.created} periods added to the calendar.`)}>Add periods</button>
          <button type="button" className="lg-btn--ghost" title={ready ? undefined : 'Choose the period first'} disabled={busy} onClick={() => ready && act(() => api.pcLock(p), () => 'Period locked.')}>Lock period</button>
          {cal.filter((c) => c.status === 'locked' && c.periodStart === p.from && c.payGroupId === p.payGroupId).map((c) => <button key={c.id} type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.pcUnlock(c.id, unlockReason), () => 'Period opened again.')}>Open again</button>)}
          <label className="lg-label">Reason for opening again<input className="lg-input" value={unlockReason} onChange={(e) => setUnlockReason(e.target.value)} /></label>
        </div>}
      </div>
      {data && view === 'status' && <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Timesheets and leave{data.locked ? ' (locked)' : ''}</h3>
        <div className="lg-fs-md">Approved {data.counts.approved}, submitted {data.counts.submitted}, draft {data.counts.draft}, returned {data.counts.returned}, missing {data.counts.missing}. Leave waiting {data.counts.leaveSubmitted}, approved {data.counts.leaveApproved}.</div>
        <table className="lg-table lg-mt-2" ><thead><tr>{['Employee', 'Approver', 'Approved', 'Submitted', 'Draft', 'Returned', 'Missing weeks', 'Leave waiting'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{data.employees.map((e: any) => <tr key={e.id}><td className="lg-td">{e.employeeNumber} {e.name}</td><td className="lg-td">{e.approver}</td><td className="lg-td">{e.approved}</td><td className="lg-td">{e.submitted}</td><td className="lg-td">{e.draft}</td><td className="lg-td">{e.returned}</td><td className="lg-td">{e.missingWeeks.join(', ')}</td><td className="lg-td">{e.leaveSubmitted}</td></tr>)}</tbody></table>
        <h3 className="lg-mt-3 lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Waiting with each approver</h3>
        <table className="lg-table"><thead><tr>{['Approver', 'Employees', 'Timesheets waiting', 'Leave waiting'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{data.byApprover.map((a: any) => <tr key={a.approver}><td className="lg-td">{a.approver}</td><td className="lg-td">{a.employees}</td><td className="lg-td">{a.submitted}</td><td className="lg-td">{a.leaveSubmitted}</td></tr>)}</tbody></table>
      </div>}
      {data && view === 'exceptions' && <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Exceptions to resolve before sending</h3>
        {data.total === 0 ? <p className="lg-fs-md">Nothing to resolve.</p> :
          <table className="lg-table"><thead><tr>{['Kind', 'Employee', 'Date', 'Detail'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
            <tbody>{data.items.map((x: any, i: number) => <tr key={i}><td className="lg-td">{KIND_LABEL[x.kind] || x.kind}</td><td className="lg-td">{x.employeeNumber || ''}</td><td className="lg-td">{x.date || ''}</td><td className="lg-td">{x.detail}</td></tr>)}</tbody></table>}
      </div>}
      {data && view === 'totals' && <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Hours and value by pay code and cost centre</h3>
        <p className="lg-fs-md lg-payroll-extras__super-and-final-pay-panel-para">Compared with {data.previous.from} to {data.previous.to}. {data.note}</p>
        <table className="lg-table"><thead><tr>{['Pay code', 'Cost centre', 'Hours', 'Value', 'Last period hours', 'Last period value', 'Change in hours', 'Change in value'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{data.rows.map((r: any, i: number) => <tr key={i}><td className="lg-td">{r.payCode} ({r.bucket})</td><td className="lg-td">{r.costCentre || ''}</td><td className="lg-td">{r.hours}</td><td className="lg-td">{fmtMoney(r.value)}</td><td className="lg-td">{r.previousHours}</td><td className="lg-td">{fmtMoney(r.previousValue)}</td><td className="lg-td">{r.hoursChange}</td><td className="lg-td">{fmtMoney(r.valueChange)}</td></tr>)}</tbody></table>
      </div>}
      {canApprove && <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Parallel run</h3>
        <p className="lg-fs-md lg-payroll-extras__super-and-final-pay-panel-para">Load the payroll system's results for the period (Employee number, Pay code, Hours) to compare with iConciergeCRM's interpretation line by line.</p>
        <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
          <label className="lg-label">Tolerance (hours)<input className="lg-input lg-payroll-extras__pay-close-workspace-input" value={tol} onChange={(e) => setTol(e.target.value)} /></label>
          <label className="lg-label">Payroll results file<input type="file" accept=".csv,text/csv" className="lg-input" disabled={busy} onChange={async (e) => { const f = e.target.files?.[0]; if (!f || !ready) return; const csv = await readFile(f); const r = await act(() => api.pcParallel({ ...p, csv, toleranceHours: Number(tol) }), (x) => `${x.matched} of ${x.compared} lines match.`); if (r) { setView('parallel'); setData(r); } }} /></label>
        </div>
        {data && view === 'parallel' && <table className="lg-table lg-mt-2" ><thead><tr>{['Employee', 'Pay code', 'iConciergeCRM hours', 'Payroll hours', 'Difference', 'Outcome'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{data.rows.map((r: any, i: number) => <tr key={i}><td className="lg-td">{r.employeeNumber}</td><td className="lg-td">{r.payCode}</td><td className="lg-td">{r.lgerpHours ?? ''}</td><td className="lg-td">{r.payrollHours ?? ''}</td><td className="lg-td">{r.difference}</td><td className="lg-td">{String(r.outcome).replace(/_/g, ' ')}</td></tr>)}</tbody></table>}
      </div>}
      <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Timesheet corrections</h3>
        <p className="lg-fs-md lg-payroll-extras__super-and-final-pay-panel-para">An approved timesheet is corrected here, not edited. The original entries are kept. A correction approved after its period was sent goes in the next export as adjustment lines.</p>
        <table className="lg-table"><thead><tr>{['Employee', 'Week ending', 'Reason', 'Was', 'Now', 'Status', 'Next export', ''].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{corr.map((c) => <tr key={c.id}><td className="lg-td">{c.employeeNumber} {c.name}</td><td className="lg-td">{c.weekEnding}</td><td className="lg-td">{c.reason}</td>
            <td className="lg-td">{c.original.map((e: any) => `${e.workDate.slice(5)} ${mins(e.startMin)}-${mins(e.endMin)}`).join('; ')}</td><td className="lg-td">{c.corrected.map((e: any) => `${e.workDate.slice(5)} ${mins(e.startMin)}-${mins(e.endMin)}`).join('; ')}</td>
            <td className="lg-td">{c.status}</td><td className="lg-td">{c.exportedIn || (c.forNextExport ? 'Waiting' : '')}</td>
            <td className="lg-td">{canApprove && c.status === 'submitted' && <><button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.pcDecideCorrection(c.id, { approve: true }), (x) => x.forNextExport ? 'Approved; it goes in the next export.' : 'Approved.')}>Approve</button>{' '}<button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.pcDecideCorrection(c.id, { approve: false, note: 'Declined by payroll' }), () => 'Declined.')}>Decline</button></>}</td></tr>)}</tbody></table>
      </div>
      {outcome && <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Integration outcome</h3>
        <div className="lg-fs-md">{outcome.totals.exports} exports, {outcome.totals.lines} lines: {outcome.totals.accepted} accepted, {outcome.totals.rejected} rejected, {outcome.totals.awaiting} awaiting a result.</div>
        {outcome.rejectionReasons.length > 0 && <table className="lg-table lg-mt-2" ><thead><tr>{['Rejection reason', 'Lines'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{outcome.rejectionReasons.map((r: any) => <tr key={r.reason}><td className="lg-td">{r.reason}</td><td className="lg-td">{r.lines}</td></tr>)}</tbody></table>}
      </div>}
    </div>
  );
}

/* ---- The award engine: rule sets, allowances, higher duties, banks (M12) ----------- */
export function AwardEnginePanel({ canApprove }: { canApprove: boolean }) {
  const [sets, setSets] = useState<any[]>([]);
  const [open, setOpen] = useState('');
  const [rules, setRules] = useState<any[]>([]);
  const [ns, setNs] = useState<any>({ effectiveFrom: '', title: '' });
  const [evidence, setEvidence] = useState('');
  const [als, setAls] = useState<any[]>([]);
  const [na, setNa] = useState<any>({ code: '', name: '', unit: 'per_day', rate: '', evidenceRequired: false });
  const [hd, setHd] = useState<any[]>([]);
  const [emps, setEmps] = useState<any[]>([]);
  const [nh, setNh] = useState<any>({ employeeId: '', fromDate: '', toDate: '', grade: '', step: '', hourlyRate: '', reason: '' });
  const [wp, setWp] = useState<any>({ employeeId: '', rdoPattern: '', overtimeEligible: true, excessTimeTreatment: 'toil', shiftWorker: false });
  const [sa, setSa] = useState<any>({ employeeId: '', allowanceTypeId: '', startDate: today() });
  const [po, setPo] = useState<any>({ employeeId: '', leaveCode: 'TOIL', hours: '' });
  const [asAt, setAsAt] = useState(today());
  const [instNames, setInstNames] = useState<any[]>([]); const [instEmp, setInstEmp] = useState(''); const [instList, setInstList] = useState<any[]>([]);
  const [ni, setNi] = useState<any>({ instrument: '', roleTitle: '', isPrimary: false, fromDate: today(), hourlyRate: '' });
  const [tchk, setTchk] = useState<any[]>([]);
  const [scs, setScs] = useState<any[]>([]); const [scRun, setScRun] = useState<any>(null);
  const [nsc, setNsc] = useState<any>({ name: '', asAt: today(), baseRate: '', lines: '', expected: '', total: '' });
  const [cr, setCr] = useState<any[]>([]); const [ncr, setNcr] = useState<any>({ code: '', name: '', outcome: 'per_hour', amount: '', clause: '', effectiveFrom: today(), c: { days: '', kind: '', startBefore: '', endAfter: '', workType: '', locationContains: '', minHours: '', publicHoliday: '' } });
  const [rs, setRs] = useState<any[]>([]); const [rsOpen, setRsOpen] = useState(''); const [rsRates, setRsRates] = useState<any[]>([]); const [nrs, setNrs] = useState<any>({ effectiveFrom: '', title: '', percent: '' });
  useEffect(() => { setRsRates([]); if (rsOpen) api.aeScheduleRates(rsOpen).then(setRsRates).catch(() => undefined); }, [rsOpen]);
  useEffect(() => { setInstList([]); if (instEmp) api.aeEmployeeInstruments(instEmp).then(setInstList).catch(() => undefined); }, [instEmp]);
  const load = async () => { setScs(await api.aeScenarios().catch(() => [])); setTchk(await api.timeChecksConfig().catch(() => [])); setCr(await api.aeCustomRules().catch(() => [])); setRs(await api.aeRateSchedules().catch(() => [])); setInstNames(await api.aeInstruments().catch(() => [])); if (instEmp) setInstList(await api.aeEmployeeInstruments(instEmp)); setSets(await api.aeSets()); setAls(await api.aeAllowances()); setHd(await api.aeHigherDuties()); setEmps((await api.payReport('employees', { from: today(), to: today() })).rows || []); if (open) setRules(await api.aeSetRules(open)); };
  const { act, busy, banner } = useAct(load);
  useEffect(() => { load().catch(() => undefined); }, [open]);
  const cur = sets.find((x) => x.effectiveFrom === open);
  const empSel = (v: string, on: (x: string) => void) => <select className="lg-input" value={v} onChange={(e) => on(e.target.value)}><option value="">Choose…</option>{emps.map((x) => <option key={x.id} value={x.id}>{x.employeeNumber} {x.name}</option>)}</select>;
  return (
    <div>
      {banner}
      <AwardCurrencyBox canApprove={canApprove} />
      <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Award rule sets</h3>
        <p className="lg-fs-md lg-payroll-extras__super-and-final-pay-panel-para">The rules are kept as dated sets. A new set starts as a draft copied from the set in force, is submitted with the testing done, and applies only once a second officer approves it. Earlier sets stay for back pay and audit.</p>
        <table className="lg-table"><thead><tr>{['From', 'Title', 'Status', 'Rules', 'Approved by', ''].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{sets.map((x) => <tr key={x.effectiveFrom}><td className="lg-td">{x.effectiveFrom}</td><td className="lg-td">{x.title || ''}</td><td className="lg-td">{x.status}</td><td className="lg-td">{x.rules}</td><td className="lg-td">{x.approvedBy || ''}</td>
            <td className="lg-td"><button type="button" className="lg-btn--ghost" onClick={() => setOpen(x.effectiveFrom)}>Open</button></td></tr>)}</tbody></table>
        {canApprove && <div className="lg-flex lg-gap-2 lg-items-end lg-wrap lg-mt-2">
          <label className="lg-label">New set from<DateInput type="date" className="lg-input" value={ns.effectiveFrom} onChange={(e) => setNs({ ...ns, effectiveFrom: e.target.value })} /></label>
          <label className="lg-label">Title<input className="lg-input lg-payroll-extras__award-engine-panel-input" value={ns.title} onChange={(e) => setNs({ ...ns, title: e.target.value })} /></label>
          <label className="lg-label">For the instrument (leave empty for the award in force)<input className="lg-input lg-payroll-extras__award-engine-panel-input-2" value={ns.award || ''} onChange={(e) => setNs({ ...ns, award: e.target.value })} /></label>
          <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.aeCreateSet({ ...ns, award: ns.award || undefined }), (x) => `Draft set from ${x.effectiveFrom}, copied from ${x.copiedFrom}.`)}>Start a new set</button>
        </div>}
        {cur && <div className="lg-mt-3">
          <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Rules from {cur.effectiveFrom} ({cur.status})</h3>
          <table className="lg-table"><thead><tr>{['Code', 'Rule', 'Kind', 'Value', 'Clause'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
            <tbody>{rules.map((r) => <tr key={r.id}><td className="lg-td">{r.code}</td><td className="lg-td">{r.label}</td><td className="lg-td">{r.kind}</td>
              <td className="lg-td">{canApprove && cur.status === 'draft' ? <input className="lg-input lg-payroll-extras__pay-groups-panel-input" defaultValue={r.value} onBlur={(e) => { if (Number(e.target.value) !== Number(r.value)) act(() => api.aeEditRule(cur.effectiveFrom, { code: r.code, value: Number(e.target.value) }), () => `${r.code} changed.`); }} /> : r.value}</td><td className="lg-td">{r.clause || ''}</td></tr>)}</tbody></table>
          {canApprove && cur.status === 'draft' && <div className="lg-flex lg-gap-2 lg-items-end lg-mt-2">
            <label className="lg-label">Testing done<input className="lg-input lg-payroll-extras__award-engine-panel-input-3" value={evidence} onChange={(e) => setEvidence(e.target.value)} /></label>
            <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.aeSubmitSet(cur.effectiveFrom, evidence), () => 'Submitted for approval.')}>Submit</button></div>}
          {canApprove && cur.status === 'submitted' && <div className="lg-flex lg-gap-2 lg-mt-2"><span className="lg-fs-md">Testing: {cur.testEvidence}</span>
            <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.aeDecideSet(cur.effectiveFrom, { approve: true }), () => 'Approved; it applies from its date.')}>Approve</button>
            <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.aeDecideSet(cur.effectiveFrom, { approve: false, note: 'Returned for changes' }), () => 'Returned to draft.')}>Return</button></div>}
        </div>}
      </div>
      <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Allowances</h3>
        <table className="lg-table"><thead><tr>{['Code', 'Allowance', 'Unit', 'Rate', 'Evidence'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{als.map((a) => <tr key={a.id}><td className="lg-td">{a.code}</td><td className="lg-td">{a.name}</td><td className="lg-td">{String(a.unit).replace('_', ' ')}</td><td className="lg-td">{fmtMoney(a.rate)}</td><td className="lg-td">{a.evidenceRequired ? 'Required' : ''}</td></tr>)}</tbody></table>
        {canApprove && <div className="lg-flex lg-gap-2 lg-items-end lg-wrap lg-mt-2">
          <label className="lg-label">Code<input className="lg-input lg-payroll-extras__pay-groups-panel-input-2" value={na.code} onChange={(e) => setNa({ ...na, code: e.target.value })} /></label>
          <label className="lg-label">Name<input className="lg-input" value={na.name} onChange={(e) => setNa({ ...na, name: e.target.value })} /></label>
          <label className="lg-label">Unit<select className="lg-input" value={na.unit} onChange={(e) => setNa({ ...na, unit: e.target.value })}>{['per_day', 'per_hour', 'per_km', 'per_week', 'each'].map((u) => <option key={u} value={u}>{u.replace('_', ' ')}</option>)}</select></label>
          <label className="lg-label">Rate<input type="number" className="lg-input lg-payroll-extras__pay-groups-panel-input" value={na.rate} onChange={(e) => setNa({ ...na, rate: e.target.value })} /></label>
          <label className="lg-fs-md"><input type="checkbox" checked={na.evidenceRequired} onChange={(e) => setNa({ ...na, evidenceRequired: e.target.checked })} /> Needs evidence</label>
          <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.aeSaveAllowance({ ...na, rate: Number(na.rate) }), (x) => `${x.code} saved.`)}>Save allowance</button>
        </div>}
        {canApprove && <div className="lg-flex lg-gap-2 lg-items-end lg-wrap lg-mt-2">
          <label className="lg-label">Standing allowance for{empSel(sa.employeeId, (x) => setSa({ ...sa, employeeId: x }))}</label>
          <label className="lg-label">Allowance<select className="lg-input" value={sa.allowanceTypeId} onChange={(e) => setSa({ ...sa, allowanceTypeId: e.target.value })}><option value="">Choose…</option>{als.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
          <label className="lg-label">From<DateInput type="date" className="lg-input" value={sa.startDate} onChange={(e) => setSa({ ...sa, startDate: e.target.value })} /></label>
          <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.aeAddEmployeeAllowance(sa), () => 'Standing allowance added.')}>Add</button>
        </div>}
      </div>
      <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Higher duties</h3>
        <table className="lg-table"><thead><tr>{['Employee', 'From', 'To', 'Classification or rate', 'Reason', 'Status', ''].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{hd.map((h) => <tr key={h.id}><td className="lg-td">{h.employeeNumber} {h.name}</td><td className="lg-td">{h.fromDate}</td><td className="lg-td">{h.toDate}</td><td className="lg-td">{h.grade ? `Grade ${h.grade} step ${h.step}` : ''} {h.hourlyRate ? fmtMoney(h.hourlyRate) + ' an hour' : ''}</td><td className="lg-td">{h.reason}</td><td className="lg-td">{h.status}</td>
            <td className="lg-td">{canApprove && h.status === 'submitted' && <><button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.aeDecideHd(h.id, { approve: true }), () => 'Approved.')}>Approve</button>{' '}<button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.aeDecideHd(h.id, { approve: false, note: 'Declined' }), () => 'Declined.')}>Decline</button></>}</td></tr>)}</tbody></table>
        <div className="lg-flex lg-gap-2 lg-items-end lg-wrap lg-mt-2">
          <label className="lg-label">Employee{empSel(nh.employeeId, (x) => setNh({ ...nh, employeeId: x }))}</label>
          <label className="lg-label">From<DateInput type="date" className="lg-input" value={nh.fromDate} onChange={(e) => setNh({ ...nh, fromDate: e.target.value })} /></label>
          <label className="lg-label">To<DateInput type="date" className="lg-input" value={nh.toDate} onChange={(e) => setNh({ ...nh, toDate: e.target.value })} /></label>
          <label className="lg-label">Grade<input className="lg-input lg-payroll-extras__award-engine-panel-input-4" value={nh.grade} onChange={(e) => setNh({ ...nh, grade: e.target.value })} /></label>
          <label className="lg-label">Step<input className="lg-input lg-payroll-extras__award-engine-panel-input-5" value={nh.step} onChange={(e) => setNh({ ...nh, step: e.target.value })} /></label>
          <label className="lg-label">or hourly rate<input type="number" className="lg-input lg-payroll-extras__pay-groups-panel-input" value={nh.hourlyRate} onChange={(e) => setNh({ ...nh, hourlyRate: e.target.value })} /></label>
          <label className="lg-label">Reason (position or machine)<input className="lg-input" value={nh.reason} onChange={(e) => setNh({ ...nh, reason: e.target.value })} /></label>
          <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.aeRequestHd(nh), () => 'Higher duties sent for approval.')}>Request</button>
        </div>
      </div>
      <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Scenario library</h3>
        <p className="lg-fs-md lg-payroll-extras__super-and-final-pay-panel-para">Weeks of timesheet lines with what the engine should pay for them. Run them on demand, through the same engine a pay run uses, before approving a new rule set, and print the results for sign-off.</p>
        <table className="lg-table"><thead><tr>{['Scenario', 'Rule', 'Rules as at', 'Rate', 'Last run', 'Result', ''].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{scs.map((x) => <tr key={x.id}><td className="lg-td">{x.name}</td><td className="lg-td">{x.ruleCode || ''}</td><td className="lg-td">{x.asAt}</td><td className="lg-td">{fmtMoney(x.baseRate)}</td><td className="lg-td">{x.lastRunAt ? new Date(x.lastRunAt).toLocaleString('en-AU') : ''}</td><td className="lg-td">{x.lastPassed == null ? '' : x.lastPassed ? 'Passed' : 'Failed'}</td>
            <td className="lg-td"><button type="button" className="lg-btn--ghost" disabled={busy} onClick={async () => { const r = await act(() => api.aeRunScenario(x.id), (y) => y.passed ? `${y.name} passed.` : `${y.name} failed.`); if (r) setScRun(r); }}>Run</button></td></tr>)}
            {!scs.length && <tr><td className="lg-td" colSpan={7}>No scenarios yet.</td></tr>}</tbody></table>
        <div className="lg-flex lg-gap-2 lg-mt-2">
          <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.aeRunAllScenarios(), (y) => `${y.ran} run: ${y.passed} passed, ${y.failed} failed.`)}>Run them all</button>
          <button type="button" className="lg-btn--ghost" onClick={() => fetchScenarioReport().then((h) => { const u = URL.createObjectURL(new Blob([h], { type: 'text/html' })); window.open(u, '_blank'); setTimeout(() => URL.revokeObjectURL(u), 60000); }).catch(() => undefined)}>Print the results for sign-off</button>
        </div>
        {scRun && <table className="lg-table lg-mt-2" ><thead><tr>{['Check', 'Expected', 'Actual', ''].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{scRun.checks.map((k: any, i: number) => <tr key={i}><td className="lg-td">{k.check}</td><td className="lg-td">{Number(k.expected).toFixed(2)}</td><td className="lg-td">{Number(k.actual).toFixed(2)}</td><td className="lg-td">{k.ok ? 'Pass' : 'Fail'}</td></tr>)}</tbody></table>}
        {canApprove && <div className="lg-flex lg-gap-2 lg-items-end lg-wrap lg-mt-2">
          <label className="lg-label">Name<input className="lg-input" value={nsc.name} onChange={(e) => setNsc({ ...nsc, name: e.target.value })} /></label>
          <label className="lg-label">Rules as at<DateInput type="date" className="lg-input" value={nsc.asAt} onChange={(e) => setNsc({ ...nsc, asAt: e.target.value })} /></label>
          <label className="lg-label">Base rate<input type="number" className="lg-input lg-payroll-extras__pay-groups-panel-input" value={nsc.baseRate} onChange={(e) => setNsc({ ...nsc, baseRate: e.target.value })} /></label>
          <label className="lg-label">Lines, one a row: date start finish break-minutes [kind]<textarea className="lg-input lg-payroll-extras__award-engine-panel-textarea" value={nsc.lines} placeholder="2026-10-19 07:00 18:30 30" onChange={(e) => setNsc({ ...nsc, lines: e.target.value })} /></label>
          <label className="lg-label">Expected payslip lines: description = amount<textarea className="lg-input lg-payroll-extras__award-engine-panel-textarea-2" value={nsc.expected} placeholder={'Ordinary hours = 400\nOvertime = 60'} onChange={(e) => setNsc({ ...nsc, expected: e.target.value })} /></label>
          <label className="lg-label">Expected total<input type="number" className="lg-input lg-payroll-extras__pay-groups-panel-input-2" value={nsc.total} onChange={(e) => setNsc({ ...nsc, total: e.target.value })} /></label>
          <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => { const tm = (v: string) => { const [h, m] = String(v || '').split(':').map(Number); return h * 60 + (m || 0); };
            const lines = String(nsc.lines).split('\n').map((r) => r.trim()).filter(Boolean).map((r) => { const [d, a, b, br, k] = r.split(/\s+/); return { workDate: d, startMin: tm(a), endMin: tm(b), breakMin: Number(br || 0), kind: k || 'work' }; });
            const exp = String(nsc.expected).split('\n').map((r) => r.split('=')).filter((p) => p.length === 2).map(([d, a]) => ({ description: d.trim(), amount: Number(a) }));
            return act(() => api.aeSaveScenario({ name: nsc.name, asAt: nsc.asAt, baseRate: Number(nsc.baseRate), lines, expected: { lines: exp, total: nsc.total === '' ? undefined : Number(nsc.total) } }), () => 'Scenario saved.'); }}>Save the scenario</button>
        </div>}
      </div>
      <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Timesheet checks</h3>
        <p className="lg-fs-md lg-payroll-extras__super-and-final-pay-panel-para">What a timesheet is checked for before it is submitted. A check that stops the timesheet has to be fixed first; a warning is shown and the timesheet can still go.</p>
        <table className="lg-table"><thead><tr>{['Check', 'Figure', 'On', 'Stops or warns'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{tchk.map((k) => <tr key={k.code}><td className="lg-td">{k.label}</td>
            <td className="lg-td">{k.value == null ? '' : canApprove ? <input type="number" aria-label={`Figure for ${k.label}`} className="lg-input lg-payroll-extras__pay-close-workspace-input" defaultValue={k.value} onBlur={(e) => { if (Number(e.target.value) !== Number(k.value)) act(() => api.timeSaveCheck(k.code, { value: Number(e.target.value) }), () => 'Check updated.'); }} /> : k.value}</td>
            <td className="lg-td"><input type="checkbox" aria-label={`${k.label} on`} checked={k.isActive} onChange={(e) => { if (canApprove) act(() => api.timeSaveCheck(k.code, { isActive: e.target.checked }), () => 'Check updated.'); }} /></td>
            <td className="lg-td"><select aria-label={`Whether ${k.label} stops or warns`} className="lg-input" value={k.severity} onChange={(e) => { if (canApprove) act(() => api.timeSaveCheck(k.code, { severity: e.target.value }), () => 'Check updated.'); }}><option value="warn">Warns</option><option value="block">Stops</option></select></td></tr>)}</tbody></table>
      </div>
      <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Rules the council writes</h3>
        <p className="lg-fs-md lg-payroll-extras__super-and-final-pay-panel-para">A payment the standard rules do not cover: the conditions a timesheet line has to meet, and what it pays (an amount per hour, an amount per line, or a loading on the base rate). A rule is a draft until a second officer approves it. An approved rule is not changed in place; retire it and write a new one from the date of the change.</p>
        <table className="lg-table"><thead><tr>{['Code', 'Name', 'When', 'Pays', 'From', 'To', 'Status', ''].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{cr.map((r) => { const c = r.conditions || {}; const when = [c.days?.length ? `days ${c.days.join(',')}` : '', c.publicHoliday === true ? 'public holidays' : c.publicHoliday === false ? 'not public holidays' : '', c.kind || '', c.startBefore != null ? `starts before ${Math.floor(c.startBefore / 60)}:${String(c.startBefore % 60).padStart(2, '0')}` : '', c.endAfter != null ? `ends after ${Math.floor(c.endAfter / 60)}:${String(c.endAfter % 60).padStart(2, '0')}` : '', c.workType ? `work type ${c.workType}` : '', c.locationContains ? `at "${c.locationContains}"` : '', c.minHours ? `${c.minHours}h or more` : '', r.instrument ? `under ${r.instrument}` : ''].filter(Boolean).join('; ');
            return <tr key={r.id}><td className="lg-td">{r.code}</td><td className="lg-td">{r.name}</td><td className="lg-td">{when}</td><td className="lg-td">{r.outcome === 'per_hour' ? `${fmtMoney(r.amount)} an hour` : r.outcome === 'per_line' ? `${fmtMoney(r.amount)} a line` : `${Number(r.amount)}% loading`}</td><td className="lg-td">{r.effectiveFrom}</td><td className="lg-td">{r.effectiveTo || ''}</td><td className="lg-td">{r.status}</td>
              <td className="lg-td">{canApprove && r.status === 'draft' && <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.aeDecideCustomRule(r.id, 'approve'), () => 'Approved.')}>Approve</button>}{' '}{canApprove && r.status === 'approved' && <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.aeDecideCustomRule(r.id, 'retire'), () => 'Retired.')}>Retire</button>}</td></tr>; })}
            {!cr.length && <tr><td className="lg-td" colSpan={8}>No council rules yet.</td></tr>}</tbody></table>
        {canApprove && <div className="lg-flex lg-gap-2 lg-items-end lg-wrap lg-mt-2">
          <label className="lg-label">Code<input className="lg-input lg-payroll-extras__elected-members-panel-input" value={ncr.code} onChange={(e) => setNcr({ ...ncr, code: e.target.value })} /></label>
          <label className="lg-label">Name on the payslip<input className="lg-input" value={ncr.name} onChange={(e) => setNcr({ ...ncr, name: e.target.value })} /></label>
          <label className="lg-label">Pays<select className="lg-input" value={ncr.outcome} onChange={(e) => setNcr({ ...ncr, outcome: e.target.value })}><option value="per_hour">An amount per hour</option><option value="per_line">An amount per line</option><option value="loading">A loading (%)</option></select></label>
          <label className="lg-label">Amount<input type="number" className="lg-input lg-payroll-extras__pay-groups-panel-input" value={ncr.amount} onChange={(e) => setNcr({ ...ncr, amount: e.target.value })} /></label>
          <label className="lg-label">Days (0 Sun to 6 Sat)<input className="lg-input lg-payroll-extras__elected-members-panel-input" value={ncr.c.days} placeholder="1,2,3,4,5" onChange={(e) => setNcr({ ...ncr, c: { ...ncr.c, days: e.target.value } })} /></label>
          <label className="lg-label">Line kind<select className="lg-input" value={ncr.c.kind} onChange={(e) => setNcr({ ...ncr, c: { ...ncr.c, kind: e.target.value } })}><option value="">Any</option><option value="work">Work</option><option value="callout">Call-out</option><option value="standby">Standby</option></select></label>
          <label className="lg-label">Starts before (hh:mm)<input type="time" className="lg-input" value={ncr.c.startBefore} onChange={(e) => setNcr({ ...ncr, c: { ...ncr.c, startBefore: e.target.value } })} /></label>
          <label className="lg-label">Ends after (hh:mm)<input type="time" className="lg-input" value={ncr.c.endAfter} onChange={(e) => setNcr({ ...ncr, c: { ...ncr.c, endAfter: e.target.value } })} /></label>
          <label className="lg-label">Work type<input className="lg-input lg-payroll-extras__super-and-final-pay-panel-input" value={ncr.c.workType} onChange={(e) => setNcr({ ...ncr, c: { ...ncr.c, workType: e.target.value } })} /></label>
          <label className="lg-label">Location contains<input className="lg-input lg-payroll-extras__super-and-final-pay-panel-input" value={ncr.c.locationContains} onChange={(e) => setNcr({ ...ncr, c: { ...ncr.c, locationContains: e.target.value } })} /></label>
          <label className="lg-label">At least (hours)<input type="number" className="lg-input lg-payroll-extras__pay-close-workspace-input" value={ncr.c.minHours} onChange={(e) => setNcr({ ...ncr, c: { ...ncr.c, minHours: e.target.value } })} /></label>
          <label className="lg-label">Public holidays<select className="lg-input" value={ncr.c.publicHoliday} onChange={(e) => setNcr({ ...ncr, c: { ...ncr.c, publicHoliday: e.target.value } })}><option value="">Either</option><option value="yes">Only</option><option value="no">Not</option></select></label>
          <label className="lg-label">From<DateInput type="date" className="lg-input" value={ncr.effectiveFrom} onChange={(e) => setNcr({ ...ncr, effectiveFrom: e.target.value })} /></label>
          <label className="lg-label">Clause<input className="lg-input lg-payroll-extras__super-and-final-pay-panel-input-3" value={ncr.clause} onChange={(e) => setNcr({ ...ncr, clause: e.target.value })} /></label>
          <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => { const t = (v: string) => { if (!v) return null; const [h, m] = v.split(':').map(Number); return h * 60 + (m || 0); }; const c = ncr.c;
            return act(() => api.aeSaveCustomRule({ code: ncr.code, name: ncr.name, outcome: ncr.outcome, amount: Number(ncr.amount), clause: ncr.clause, effectiveFrom: ncr.effectiveFrom,
              conditions: { days: c.days ? String(c.days).split(',').map((d: string) => Number(d.trim())).filter((d: number) => !Number.isNaN(d)) : undefined, kind: c.kind || undefined, startBefore: t(c.startBefore), endAfter: t(c.endAfter), workType: c.workType || undefined, locationContains: c.locationContains || undefined, minHours: c.minHours || undefined, publicHoliday: c.publicHoliday === 'yes' ? true : c.publicHoliday === 'no' ? false : undefined } }), (x) => `${x.code} saved as a draft. A second officer approves it.`); }}>Save the rule</button>
        </div>}
      </div>
      <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Pay rates by date</h3>
        <p className="lg-fs-md lg-payroll-extras__super-and-final-pay-panel-para">A new schedule of grade and step rates is loaded ahead of time with the date it applies from, as a percentage on the rates in force or as the figures, and approved by a second officer. Each pay period is paid at the rates in force at its end, so a period before the date is still paid at the old rates.</p>
        <table className="lg-table"><thead><tr>{['From', 'Title', 'Basis', 'Status', 'Rates', 'Approved by', ''].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{rs.map((x) => <tr key={x.effectiveFrom}><td className="lg-td">{x.effectiveFrom}</td><td className="lg-td">{x.title || ''}</td><td className="lg-td">{x.basis === 'percent' ? `${x.percent}% increase` : 'Figures'}</td><td className="lg-td">{x.status}</td><td className="lg-td">{x.rates}</td><td className="lg-td">{x.approvedBy || ''}</td>
            <td className="lg-td"><button type="button" className="lg-btn--ghost" onClick={() => setRsOpen(x.effectiveFrom)}>Open</button>{' '}{canApprove && x.status === 'draft' && <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.aeApproveRateSchedule(x.effectiveFrom), (r) => r.status === 'applied' ? 'Approved and now in force.' : 'Approved; it applies from its date.')}>Approve</button>}</td></tr>)}
            {!rs.length && <tr><td className="lg-td" colSpan={7}>No dated schedules yet: the rates in force apply to every period.</td></tr>}</tbody></table>
        {rsOpen && <table className="lg-table lg-mt-2" ><thead><tr>{['Grade', 'Step', 'From ' + rsOpen, 'In force today'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{rsRates.map((r) => <tr key={r.grade + '|' + r.step}><td className="lg-td">{r.grade}</td><td className="lg-td">{r.step}</td><td className="lg-td">{fmtMoney(r.hourlyRate)}</td><td className="lg-td">{r.currentRate == null ? '' : fmtMoney(r.currentRate)}</td></tr>)}</tbody></table>}
        {canApprove && <div className="lg-flex lg-gap-2 lg-items-end lg-wrap lg-mt-2">
          <label className="lg-label">New rates from<DateInput type="date" className="lg-input" value={nrs.effectiveFrom} onChange={(e) => setNrs({ ...nrs, effectiveFrom: e.target.value })} /></label>
          <label className="lg-label">Title<input className="lg-input lg-payroll-extras__award-engine-panel-input-2" value={nrs.title} onChange={(e) => setNrs({ ...nrs, title: e.target.value })} /></label>
          <label className="lg-label">Increase (%)<input type="number" className="lg-input lg-payroll-extras__pay-groups-panel-input" value={nrs.percent} onChange={(e) => setNrs({ ...nrs, percent: e.target.value })} /></label>
          <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.aeCreateRateSchedule(nrs), (x) => `Draft schedule from ${x.effectiveFrom} with ${x.rates} rates. A second officer approves it.`)}>Load the new rates</button>
        </div>}
      </div>
      <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Instruments covering an employee</h3>
        <p className="lg-fs-md lg-payroll-extras__super-and-final-pay-panel-para">An employee can be covered by more than one award or enterprise agreement at once. Hours on a timesheet line that names a second instrument are paid under that instrument's rule set and rate, as their own payslip lines; every other line is under the primary instrument.</p>
        <label className="lg-label">Employee{empSel(instEmp, setInstEmp)}</label>
        {instEmp && <table className="lg-table lg-mt-2" ><thead><tr>{['Instrument', 'Role', 'Primary', 'From', 'To', 'Rate', 'Rule set', ''].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{instList.map((i) => <tr key={i.id}><td className="lg-td">{i.instrument}</td><td className="lg-td">{i.roleTitle || ''}</td><td className="lg-td">{i.isPrimary ? 'Primary' : ''}</td><td className="lg-td">{i.fromDate}</td><td className="lg-td">{i.toDate || ''}</td>
            <td className="lg-td">{i.hourlyRate ? fmtMoney(i.hourlyRate) : i.grade ? `Grade ${i.grade} step ${i.step || 1}` : 'Position rate'}</td><td className="lg-td">{i.hasRules ? 'Own rule set' : 'Award in force'}</td>
            <td className="lg-td">{canApprove && <>{!i.isPrimary && <button type="button" className="lg-btn--ghost" onClick={() => act(() => api.aeSaveEmployeeInstrument({ id: i.id, isPrimary: true }), () => 'Made primary.')}>Make primary</button>}{' '}
              {!i.toDate && <button type="button" className="lg-btn--ghost" onClick={() => act(() => api.aeSaveEmployeeInstrument({ id: i.id, toDate: today() }), () => 'Ended today.')}>End</button>}</>}</td></tr>)}
            {!instList.length && <tr><td className="lg-td" colSpan={8}>No instruments recorded: the award in force applies.</td></tr>}</tbody></table>}
        {canApprove && instEmp && <div className="lg-flex lg-gap-2 lg-items-end lg-wrap lg-mt-2">
          <label className="lg-label">Instrument<input list="lg-instruments" className="lg-input lg-payroll-extras__award-engine-panel-input-2" value={ni.instrument} onChange={(e) => setNi({ ...ni, instrument: e.target.value })} />
            <datalist id="lg-instruments">{instNames.map((n) => <option key={n.name} value={n.name} />)}</datalist></label>
          <label className="lg-label">Role<input className="lg-input" value={ni.roleTitle} onChange={(e) => setNi({ ...ni, roleTitle: e.target.value })} /></label>
          <label className="lg-label">From<DateInput type="date" className="lg-input" value={ni.fromDate} onChange={(e) => setNi({ ...ni, fromDate: e.target.value })} /></label>
          <label className="lg-label">Hourly rate (if not the position's)<input type="number" className="lg-input lg-payroll-extras__pay-groups-panel-input-2" value={ni.hourlyRate} onChange={(e) => setNi({ ...ni, hourlyRate: e.target.value })} /></label>
          <label className="lg-fs-md"><input type="checkbox" checked={ni.isPrimary} onChange={(e) => setNi({ ...ni, isPrimary: e.target.checked })} /> Primary</label>
          <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.aeSaveEmployeeInstrument({ ...ni, employeeId: instEmp, hourlyRate: ni.hourlyRate || null }), (x) => x.warning || 'Instrument added.')}>Add</button>
        </div>}
      </div>
      {canApprove && <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Work patterns and banks</h3>
        <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
          <label className="lg-label">Employee{empSel(wp.employeeId, (x) => setWp({ ...wp, employeeId: x }))}</label>
          <label className="lg-label">RDO pattern<select className="lg-input" value={wp.rdoPattern} onChange={(e) => setWp({ ...wp, rdoPattern: e.target.value })}><option value="">None</option><option value="19_day_month">19 day month</option><option value="9_day_fortnight">9 day fortnight</option></select></label>
          <label className="lg-fs-md"><input type="checkbox" checked={wp.overtimeEligible} onChange={(e) => setWp({ ...wp, overtimeEligible: e.target.checked })} /> Paid overtime</label>
          <label className="lg-fs-md"><input type="checkbox" checked={wp.shiftWorker} onChange={(e) => setWp({ ...wp, shiftWorker: e.target.checked })} /> Rostered shift worker</label>
          <label className="lg-label">Excess time is<select className="lg-input" value={wp.excessTimeTreatment} onChange={(e) => setWp({ ...wp, excessTimeTreatment: e.target.value })}><option value="toil">Banked as time in lieu</option><option value="pay">Paid at the ordinary rate</option><option value="record">Recorded only</option></select></label>
          <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.aeWorkPattern(wp.employeeId, wp), () => 'Work pattern saved.')}>Save</button>
        </div>
        <div className="lg-flex lg-gap-2 lg-items-end lg-wrap lg-mt-2">
          <label className="lg-label">Pay out for{empSel(po.employeeId, (x) => setPo({ ...po, employeeId: x }))}</label>
          <label className="lg-label">Bank<select className="lg-input" value={po.leaveCode} onChange={(e) => setPo({ ...po, leaveCode: e.target.value })}><option value="TOIL">Time in lieu</option><option value="RDO">RDO</option></select></label>
          <label className="lg-label">Hours<input type="number" className="lg-input lg-payroll-extras__pay-close-workspace-input" value={po.hours} onChange={(e) => setPo({ ...po, hours: e.target.value })} /></label>
          <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.aePayout({ ...po, hours: Number(po.hours) }), (x) => `${x.hours} hours paid out, ${fmtMoney(x.amount)} in the next pay run.`)}>Pay out</button>
          <label className="lg-label">Expire banks as at<DateInput type="date" className="lg-input" value={asAt} onChange={(e) => setAsAt(e.target.value)} /></label>
          <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.aeExpire(asAt), (x) => `${x.forfeited.length} balance(s) had hours past their expiry forfeited.`)}>Expire</button>
        </div>
      </div>}
    </div>
  );
}

/* ---- Crew entry, recalculation and the workforce dashboard (M12) ------------------- */
export function WorkforcePanel({ canApprove }: { canApprove: boolean }) {
  const [emps, setEmps] = useState<any[]>([]);
  const [crew, setCrew] = useState<string[]>([]);
  const [ce, setCe] = useState<any>({ workDate: today(), start: '07:00', finish: '15:30', breakMin: '30', workType: '', location: '' });
  const [entries, setEntries] = useState<any[]>([]);
  const [rc, setRc] = useState<any>({ from: fyStart(), to: today() });
  const [rcRes, setRcRes] = useState<any>(null);
  const [db, setDb] = useState<any>(null);
  const load = async () => { setEmps((await api.payReport('employees', { from: today(), to: today() })).rows || []); setEntries(await api.crewEntries()); };
  const { act, busy, banner } = useAct(load);
  useEffect(() => { load().catch(() => undefined); }, []);
  const toMin = (t: string) => { const [h, m] = String(t || '0:0').split(':').map(Number); return h * 60 + (m || 0); };
  return (
    <div>
      {banner}
      <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Crew entry</h3>
        <p className="lg-fs-md lg-payroll-extras__super-and-final-pay-panel-para">One set of hours for a crew, written to each worker's own timesheet. Each worker confirms or disputes it in My Workspace; a disputed line holds their timesheet back until it is settled.</p>
        <fieldset className="lg-p-0 lg-fs-md lg-payroll-extras__workforce-panel-fieldset"><legend>Crew</legend>{emps.map((e) => <label key={e.id} className="lg-inline-block lg-mr-3"><input type="checkbox" checked={crew.includes(e.id)} onChange={(x) => setCrew(x.target.checked ? [...crew, e.id] : crew.filter((y) => y !== e.id))} /> {e.name}</label>)}</fieldset>
        <div className="lg-flex lg-gap-2 lg-items-end lg-wrap lg-mt-2">
          <label className="lg-label">Date<DateInput type="date" className="lg-input" value={ce.workDate} onChange={(e) => setCe({ ...ce, workDate: e.target.value })} /></label>
          <label className="lg-label">Start<input type="time" className="lg-input" value={ce.start} onChange={(e) => setCe({ ...ce, start: e.target.value })} /></label>
          <label className="lg-label">Finish<input type="time" className="lg-input" value={ce.finish} onChange={(e) => setCe({ ...ce, finish: e.target.value })} /></label>
          <label className="lg-label">Break (minutes)<input type="number" className="lg-input lg-payroll-extras__pay-close-workspace-input" value={ce.breakMin} onChange={(e) => setCe({ ...ce, breakMin: e.target.value })} /></label>
          <label className="lg-label">Work<input className="lg-input" value={ce.workType} onChange={(e) => setCe({ ...ce, workType: e.target.value })} /></label>
          <label className="lg-label">Location<input className="lg-input" value={ce.location} onChange={(e) => setCe({ ...ce, location: e.target.value })} /></label>
          <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.crewEntry({ employeeIds: crew, workDate: ce.workDate, startMin: toMin(ce.start), endMin: toMin(ce.finish), breakMin: Number(ce.breakMin || 0), workType: ce.workType, location: ce.location }), (x) => `Entered for ${x.entered.length}.${x.skipped.length ? ` Skipped ${x.skipped.length}: ${x.skipped.map((k: any) => k.reason).join('; ')}.` : ''}`)}>Enter for the crew</button>
        </div>
        {entries.length > 0 && <table className="lg-table lg-mt-2" ><thead><tr>{['Date', 'Hours', 'Work', 'Entered by', 'Crew'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{entries.map((x) => <tr key={x.id}><td className="lg-td">{x.workDate}</td><td className="lg-td">{mins(x.startMin)} to {mins(x.endMin)}</td><td className="lg-td">{x.workType || ''} {x.location || ''}</td><td className="lg-td">{x.enteredBy || ''}</td>
            <td className="lg-td">{x.crew.map((w: any) => `${w.name}: ${w.response || 'waiting'}${w.note ? ` (${w.note})` : ''}`).join('; ')}</td></tr>)}</tbody></table>}
      </div>
      <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Recalculate paid periods</h3>
        <p className="lg-fs-md lg-payroll-extras__super-and-final-pay-panel-para">After a rule or rate change, the approved pay runs in the span are worked out again under the rules for their dates and the timesheets as they stand. What anyone is owed is held for their next run; overpayments are listed, not deducted.</p>
        <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
          <label className="lg-label">From<DateInput type="date" className="lg-input" value={rc.from} onChange={(e) => setRc({ ...rc, from: e.target.value })} /></label>
          <label className="lg-label">To<DateInput type="date" className="lg-input" value={rc.to} onChange={(e) => setRc({ ...rc, to: e.target.value })} /></label>
          <button type="button" className="lg-btn--ghost" disabled={busy} onClick={async () => { const r = await act(() => api.payRecalculate(rc), (x) => `${x.runs} runs checked; ${x.employees.length} employees differ by ${fmtMoney(x.total)} in all.`); if (r) setRcRes(r); }}>Recalculate</button>
          {canApprove && <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.payRecalculate(rc, true), (x) => `Held for the next run.${x.overpaid?.length ? ` Overpaid: ${x.overpaid.map((o: any) => `${o.name} ${fmtMoney(-o.amount)}`).join(', ')}.` : ''}`)}>Hold what is owed</button>}
        </div>
        {rcRes && rcRes.employees.length > 0 && <table className="lg-table lg-mt-2" ><thead><tr>{['Employee', 'Run', 'Paid', 'Now', 'Difference'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{rcRes.employees.flatMap((e: any) => e.runs.map((r: any) => <tr key={e.employeeId + r.reference}><td className="lg-td">{e.name}</td><td className="lg-td">{r.reference}</td><td className="lg-td">{fmtMoney(r.paid)}</td><td className="lg-td">{fmtMoney(r.now)}</td><td className="lg-td">{fmtMoney(r.difference)}</td></tr>))}</tbody></table>}
      </div>
      <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Workforce dashboard</h3>
        <div className="lg-flex lg-gap-2 lg-items-end">
          <button type="button" className="lg-btn--ghost" disabled={busy} onClick={async () => { const r = await act(() => api.payWorkforceDashboard(rc), () => 'Up to date.'); if (r) setDb(r); }}>Show for the same span</button>
        </div>
        {db && <table className="lg-table lg-mt-2" ><thead><tr>{['Part of the organisation', 'Overtime hours', 'Overtime paid', 'Allowances', 'Leave hours', 'Timesheets', 'Submitted on time', 'Approval (hours)'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{db.rows.map((r: any) => <tr key={r.unit}><td className="lg-td">{r.unit}</td><td className="lg-td">{r.overtimeHours}</td><td className="lg-td">{fmtMoney(r.overtimeValue)}</td><td className="lg-td">{fmtMoney(r.allowances)}</td><td className="lg-td">{r.leaveHours}</td><td className="lg-td">{r.timesheets}</td><td className="lg-td">{r.submittedOnTimePct == null ? '' : `${r.submittedOnTimePct}%`}</td><td className="lg-td">{r.approvalHours ?? ''}</td></tr>)}</tbody></table>}
      </div>
    </div>
  );
}

/* ---- Flexi-time (M12 WF-B6) -------------------------------------------------------- */
export function FlexiPanel({ canApprove }: { canApprove: boolean }) {
  const [schemes, setSchemes] = useState<any[]>([]);
  const [emps, setEmps] = useState<any[]>([]);
  const [f, setF] = useState<any>({ name: '', bandwidthStart: '07:00', bandwidthEnd: '19:00', coreStart: '10:00', coreEnd: '15:00', standardDailyHours: '7.6', settlementWeeks: '4', anchorDate: '', carryOverMax: '10', debitMax: '10', flexiDaysPerPeriod: '1' });
  const [emp, setEmp] = useState('');
  const [bal, setBal] = useState<any>(null);
  const [st, setSt] = useState<any>({ schemeId: '', periodEnd: '' });
  const [res, setRes] = useState<any>(null);
  const load = async () => { setSchemes(await api.fxSchemes()); setEmps((await api.payReport('employees', { from: today(), to: today() })).rows || []); };
  const { act, busy, banner } = useAct(load);
  useEffect(() => { load().catch(() => undefined); }, []);
  const toMin = (t: string) => { const [h, m] = String(t || '0:0').split(':').map(Number); return h * 60 + (m || 0); };
  return (
    <div>
      {banner}
      <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Flexi schemes</h3>
        <table className="lg-table"><thead><tr>{['Scheme', 'Bandwidth', 'Core hours', 'Standard day', 'Settlement', 'Carry over', 'Debit', 'Flexi days', 'Staff'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{schemes.map((x) => <tr key={x.id}><td className="lg-td">{x.name}</td><td className="lg-td">{mins(x.bandwidthStart)} to {mins(x.bandwidthEnd)}</td><td className="lg-td">{mins(x.coreStart)} to {mins(x.coreEnd)}</td><td className="lg-td">{x.standardDailyHours} h</td>
            <td className="lg-td">{x.settlementWeeks} weeks from {x.anchorDate}</td><td className="lg-td">{x.carryOverMax} h</td><td className="lg-td">{x.debitMax} h</td><td className="lg-td">{x.flexiDaysPerPeriod}</td><td className="lg-td">{x.employees}</td></tr>)}</tbody></table>
        {canApprove && <div className="lg-flex lg-gap-2 lg-items-end lg-wrap lg-mt-2">
          <label className="lg-label">Name<input className="lg-input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
          {([['bandwidthStart', 'Bandwidth from'], ['bandwidthEnd', 'to'], ['coreStart', 'Core from'], ['coreEnd', 'to']] as const).map(([k, l]) => <label key={k} className="lg-label">{l}<input type="time" className="lg-input" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>)}
          {([['standardDailyHours', 'Standard day (h)'], ['settlementWeeks', 'Weeks'], ['carryOverMax', 'Carry over (h)'], ['debitMax', 'Debit (h)'], ['flexiDaysPerPeriod', 'Flexi days']] as const).map(([k, l]) => <label key={k} className="lg-label">{l}<input type="number" className="lg-input lg-payroll-extras__pay-close-workspace-input" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>)}
          <label className="lg-label">First Monday<DateInput type="date" className="lg-input" value={f.anchorDate} onChange={(e) => setF({ ...f, anchorDate: e.target.value })} /></label>
          <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.fxSaveScheme({ ...f, bandwidthStart: toMin(f.bandwidthStart), bandwidthEnd: toMin(f.bandwidthEnd), coreStart: toMin(f.coreStart), coreEnd: toMin(f.coreEnd), anchorDate: f.anchorDate || undefined }), () => 'Scheme saved.')}>Save scheme</button>
        </div>}
      </div>
      <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">An employee's flexi</h3>
        <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
          <label className="lg-label">Employee<select className="lg-input" value={emp} onChange={(e) => { setEmp(e.target.value); setBal(null); }}><option value="">Choose…</option>{emps.map((x) => <option key={x.id} value={x.id}>{x.employeeNumber} {x.name}</option>)}</select></label>
          {canApprove && emp && <label className="lg-label">Scheme<select className="lg-input" defaultValue="" onChange={(e) => act(() => api.fxAssign(emp, e.target.value || null), () => 'Scheme set.')}><option value="">Not on flexi</option>{schemes.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>}
          <button type="button" className="lg-btn--ghost" disabled={busy} onClick={async () => { if (!emp) return; const r = await act(() => api.fxBalance(emp), (x) => `Balance ${x.balance} hours.`); if (r) setBal(r); }}>Balance</button>
        </div>
        {bal && <div className="lg-fs-md lg-mt-2">{bal.scheme}, period {bal.period.start} to {bal.period.end}: opening {bal.opening} h, worked {bal.worked} h, expected {bal.expected} h, balance {bal.balance} h. Bandwidth {bal.bandwidth}; {bal.outsideBandwidthHours} h outside it did not count. Core hours {bal.coreHours}{bal.coreMissed.length ? `, missed on ${bal.coreMissed.join(', ')}` : ''}. Flexi days {bal.flexiDaysTaken} of {bal.flexiDaysAllowed}.</div>}
      </div>
      {canApprove && <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Settle a period</h3>
        <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
          <label className="lg-label">Scheme<select className="lg-input" value={st.schemeId} onChange={(e) => setSt({ ...st, schemeId: e.target.value })}><option value="">Choose…</option>{schemes.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
          <label className="lg-label">Last day of the period<DateInput type="date" className="lg-input" value={st.periodEnd} onChange={(e) => setSt({ ...st, periodEnd: e.target.value })} /></label>
          <button type="button" className="lg-btn" disabled={busy} onClick={async () => { const r = await act(() => api.fxSettle(st), (x) => `${x.settled.length} settled.`); if (r) setRes(r); }}>Settle</button>
        </div>
        {res && <table className="lg-table lg-mt-2" ><thead><tr>{['Employee', 'Opening', 'Worked', 'Expected', 'Closing', 'Carried', 'Forfeited', 'Over the debit limit'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{res.settled.map((x: any) => <tr key={x.employeeId}><td className="lg-td">{x.name}</td><td className="lg-td">{x.opening}</td><td className="lg-td">{x.worked}</td><td className="lg-td">{x.expected}</td><td className="lg-td">{x.closing}</td><td className="lg-td">{x.carried}</td><td className="lg-td">{x.forfeited}</td><td className="lg-td">{x.overDebit}</td></tr>)}</tbody></table>}
      </div>}
    </div>
  );
}

/* ---- Build 52 (Changes v15): wage costing by the four-part account number ---------------
   An employee's wages go to a cost centre and natural account (blank uses 5300
   Employee Costs), and optionally a project and sub project, the same way a
   requisition line is coded; or are split by percentage. Tracking tags on the
   costing travel to the pay run's ledger lines. */
export function PayrollCosting({ employeeId, canEdit }: { employeeId: string; canEdit: boolean }) {
  const [c, setC] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => { setC(null); api.payCosting(employeeId).then(setC).catch((e: any) => setErr(e?.message || String(e))); }, [employeeId]);
  if (!c) return err ? <div className="lg-err" role="alert">{err}</div> : null;
  const total = (c.splits || []).reduce((t: number, x: any) => t + (Number(x.percent) || 0), 0);
  const save = async () => { setErr(null); setMsg(null); try { setC(await api.paySaveCosting(employeeId, { accountString: c.accountString || '', tracking: c.tracking || {}, splits: c.splits || [] })); setMsg('Wage costing saved. The next pay run is costed this way.'); } catch (e: any) { setErr(e?.message || String(e)); } };
  const setSplit = (i: number, p: any) => setC({ ...c, splits: c.splits.map((x: any, j: number) => (j === i ? { ...x, ...p } : x)) });
  return (
    <div className="lg-p-4 lg-mt-4 lg-payroll-extras__pay-groups-panel-box">
      <h3 className="lg-fs-lg lg-text-brand lg-payroll-extras__pay-groups-panel-heading">Wage costing</h3>
      <p className="lg-fs-md">Where this employee's gross wages and employer superannuation are costed. The account number's first part is required; leave the second blank for 5300 Employee Costs; the project and sub project are optional, as on a requisition. Split the wages across several account numbers by percentage when the employee works on more than one.</p>
      {err && <div className="lg-err" role="alert">{err}</div>}
      {msg && <div className="lg-banner" role="status">{msg}</div>}
      <div className="lg-flex lg-gap-3 lg-wrap lg-items-end">
        <div className="lg-label">Wage costing account<AccountCode4 label="Wage costing" required={false} value={c.accountString || ''} onChange={(v) => setC({ ...c, accountString: v })} /></div>
        {c.accountString && <TrackingFields accountString={c.accountString} value={c.tracking} onChange={(t) => setC({ ...c, tracking: t })} />}
      </div>
      <h4 className="lg-mt-3 lg-mb-1">Split across account numbers (optional)</h4>
      {(c.splits || []).map((x: any, i: number) => <div key={i} className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mb-2">
        <div className="lg-label">Account number<AccountCode4 compact label={`Split ${i + 1}`} value={x.accountString || ''} onChange={(v) => setSplit(i, { accountString: v })} /></div>
        <label className="lg-label">Per cent<input type="number" className="lg-input lg-payroll-extras__pay-groups-panel-input" value={x.percent ?? ''} onChange={(e) => setSplit(i, { percent: e.target.value })} /></label>
        {x.accountString && <TrackingFields compact accountString={x.accountString} value={x.tracking} onChange={(t) => setSplit(i, { tracking: t })} />}
        {canEdit && <button type="button" className="lg-btn--ghost" onClick={() => setC({ ...c, splits: c.splits.filter((_: any, j: number) => j !== i) })}>Remove</button>}
      </div>)}
      {(c.splits || []).length > 0 && <div className={`lg-fs-md ${Math.abs(total - 100) < 0.001 ? '' : 'lg-text-danger'}`}>The split adds up to {total}%{Math.abs(total - 100) < 0.001 ? '.' : ': it has to add up to 100%.'}</div>}
      {canEdit && <div className="lg-flex lg-gap-2 lg-mt-2">
        <button type="button" className="lg-btn--ghost" onClick={() => setC({ ...c, splits: [...(c.splits || []), { accountString: '', percent: '', tracking: {} }] })}>Add a split</button>
        <button type="button" className="lg-btn" onClick={save}>Save wage costing</button>
      </div>}
    </div>
  );
}
