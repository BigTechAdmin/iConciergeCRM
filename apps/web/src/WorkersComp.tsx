import { useEffect, useState } from 'react';
import { api } from './api';
import { DataGrid, type GridCol } from './DataGrid';
import { Drawer } from './Drawer';
import { DateInput } from './DateInput';
import { RequiredMark, useDialogForm } from './Dialog';
import { CustomerTypeahead, type CustomerPick } from './CustomerTypeahead';
import { fmtDate, fmtMoney, useFlash, StatusChip } from './ui';

/* =============================================================================
 * WORKERS COMPENSATION, STAFF SCREENS (build 19b).
 *
 *   Workers Comp Employers   employers in the scheme, their policy years, the
 *                            deposit premium and the wage declaration
 *   Workers Comp Claims      claims: lodge, accept or decline, payments, close
 *   Wage Declarations Due    policy years ended with the wages not declared
 *   Workers Comp Rates       (Setup and Maintenance) industry rates for each
 *                            policy year, and the council's other figures
 * ===========================================================================*/
const CSTATUS: Record<string, [string, string]> = { lodged: ['Waiting for a decision', 'var(--lg-warning)'], accepted: ['Accepted', 'var(--lg-success)'], declined: ['Declined', 'var(--lg-red-550)'], closed: ['Closed', 'var(--lg-grey-550)'] };
const ESTATUS: Record<string, [string, string]> = { registered: ['Registered', 'var(--lg-success)'], ceased: ['Ceased', 'var(--lg-grey-550)'], cancelled: ['Cancelled', 'var(--lg-red-550)'] };
const KINDS: Array<[string, string]> = [['weekly', 'Weekly payment'], ['medical', 'Medical and treatment'], ['lump_sum', 'Lump sum'], ['other', 'Other cost']];
const thisYear = () => { const d = new Date(); const s = d.getMonth() >= 6 ? d.getFullYear() : d.getFullYear() - 1; return `${s}-${String((s + 1) % 100).padStart(2, '0')}`; };
const yearsAround = () => { const y = +thisYear().slice(0, 4); return [y - 2, y - 1, y, y + 1].map((s) => `${s}-${String((s + 1) % 100).padStart(2, '0')}`); };

export function WcEmployers({ canEdit, canRegister }: { canEdit: boolean; canRegister: boolean }) {
  const form = useDialogForm();
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null); const [open, setOpen] = useState<string | null>(null);
  const [inds, setInds] = useState<any[]>([]); const [adding, setAdding] = useState(false); const [f, setF] = useState<Record<string, string>>({ industryCode: '' }); const [cust, setCust] = useState<CustomerPick | null>(null); const [busy, setBusy] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.wcEmployers().then((r: any[]) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e?.message || e)); setRows([]); });
  useEffect(() => { load(); api.wcIndustries().then(setInds).catch(() => setInds([])); }, []);
  const set = (k: string, v: string) => setF((p) => ({ ...p, [k]: v }));
  async function add() { setBusy(true); try { const r: any = await api.wcRegister({ ...f, customerId: cust?.customerId || null, employerName: f.employerName || cust?.customerName }); setFlash(`${r.employerName} registered as ${r.employerNumber}.`); setAdding(false); setF({ industryCode: '' }); setCust(null); load(); } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); } }
  const cols: GridCol[] = [
    { key: 'employerNumber', label: 'Reference' }, { key: 'employerName', label: 'Employer' }, { key: 'industry', label: 'Industry' }, { key: 'abn', label: 'ABN' },
    { key: 'openClaims', label: 'Open claims', align: 'right' },
    { key: 'status', label: 'Status', render: (r) => <StatusChip label={(ESTATUS[r.status] || [r.status])[0]} color={(ESTATUS[r.status] || ['', 'var(--lg-grey-550)'])[1]} />, value: (r) => r.status },
  ];
  return (<>
    {flashRegion}
    <DataGrid gridId="wc-employers" columns={cols} rows={rows} error={err} actions={[{ label: 'Open', onClick: (r) => setOpen(r.id) }]} onRowClick={(r) => setOpen(r.id)}
      createLabel={canEdit ? 'Register an employer' : undefined} onCreate={canEdit ? () => setAdding(true) : undefined} empty={<div className="lg-text-muted">No employers are registered in the scheme yet.</div>} />
    {adding && <Drawer title="Register an employer" width={680} onClose={() => setAdding(false)} footer={<><button className="lg-btn--ghost" onClick={() => setAdding(false)}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(add, { busy })} className="lg-btn">Register</button></>}>
      {form.banner}
      <label className="lg-label">Employer (customer record)</label><CustomerTypeahead value={cust} onChange={setCust} placeholder="Search customers…" />
      <label className="lg-label lg-mt-2" htmlFor={form.id('n')}>Or the employer’s name</label><input id={form.id('n')} className="lg-input" value={f.employerName || ''} onChange={(e) => set('employerName', e.target.value)} placeholder={cust?.customerName || ''} />
      <span hidden {...form.require('who', 'The employer', cust?.customerId || f.employerName || '')} />
      <div className="lg-flex lg-gap-3"><div className="lg-flex-2"><label className="lg-label" htmlFor={form.id('i')}>Industry<RequiredMark /></label><select {...form.require('i', 'Industry', f.industryCode)} className="lg-input" value={f.industryCode} onChange={(e) => set('industryCode', e.target.value)}><option value="">Choose…</option>{inds.map((i) => <option key={i.code} value={i.code}>{i.label}</option>)}</select></div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('abn')}>ABN</label><input id={form.id('abn')} className="lg-input" value={f.abn || ''} onChange={(e) => set('abn', e.target.value)} /></div></div>
      <label className="lg-label" htmlFor={form.id('a')}>Address</label><input id={form.id('a')} className="lg-input" value={f.address || ''} onChange={(e) => set('address', e.target.value)} />
    </Drawer>}
    {open && <EmployerDrawer id={open} canEdit={canEdit} canRegister={canRegister} onClose={() => { setOpen(null); load(); }} />}
  </>);
}

function EmployerDrawer({ id, canEdit, canRegister, onClose }: { id: string; canEdit: boolean; canRegister: boolean; onClose: () => void }) {
  const form = useDialogForm();
  const [e, setE] = useState<any>(null); const [err, setErr] = useState<string | null>(null); const [act, setAct] = useState(''); const [f, setF] = useState<Record<string, string>>({}); const [busy, setBusy] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.wcEmployer(id).then(setE).catch((x: any) => setErr(String(x?.message || x)));
  useEffect(() => { load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k: string, v: string) => setF((p) => ({ ...p, [k]: v }));
  const run = async (fn: () => Promise<any>, msg: (r: any) => string) => { setBusy(true); try { const r = await fn(); setFlash(msg(r)); setAct(''); setF({}); await load(); } catch (x: any) { form.fail(String(x?.message || x)); } finally { setBusy(false); } };
  const doIt: Record<string, () => Promise<void>> = {
    policy: () => run(() => api.wcOpenPolicy(id, { policyYear: f.policyYear || thisYear(), estimatedWages: f.estimatedWages, estimatedWorkers: f.estimatedWorkers }), (r) => `Policy ${r.policyYear} opened. Deposit premium ${fmtMoney(r.depositPremium)} invoiced.`),
    declare: () => run(() => api.wcDeclare(f.policyId, { declaredWages: f.declaredWages, declaredWorkers: f.declaredWorkers }), (r) => r.adjustment > 0 ? `Declared. ${fmtMoney(r.adjustment)} more to pay has been invoiced.` : r.adjustment < 0 ? `Declared. ${fmtMoney(-r.adjustment)} has been credited to the employer.` : 'Declared. No adjustment.'),
    status: () => run(() => api.wcEmployerStatus(id, { status: f.status, note: f.note }), () => 'Status changed.'),
  };
  const label: Record<string, string> = { policy: 'Open the policy year', declare: 'Declare the wages', status: 'Change status' };
  const footer = !act ? <>
    <button className="lg-btn--ghost" onClick={onClose}>Close</button>
    {canRegister && e && <button className="lg-btn--ghost" onClick={() => setAct('status')}>Cease or cancel</button>}
    {canEdit && e?.status === 'registered' && <button className="lg-btn" onClick={() => setAct('policy')}>Open a policy year</button>}
  </> : <><button className="lg-btn--ghost" onClick={() => setAct('')}>Back</button>{form.whyDisabled}<button {...form.saveButton(doIt[act], { busy })} className="lg-btn">{label[act]}</button></>;
  return (
    <Drawer title={e ? `${e.employerName} · ${e.employerNumber}` : 'Employer'} width={820} onClose={onClose} footer={footer}>
      {flashRegion}{err && <div className="lg-err" role="alert">{err}</div>}{form.banner}
      {e && !act && (<>
        <table className="lg-table lg-table--plain lg-mb-3"><tbody>
          <tr><th>Industry</th><td>{e.industry}</td></tr><tr><th>Status</th><td>{(ESTATUS[e.status] || [e.status])[0]}{e.statusNote ? `: ${e.statusNote}` : ''}</td></tr>
          {e.abn && <tr><th>ABN</th><td>{e.abn}</td></tr>}<tr><th>Registered</th><td>{fmtDate(e.registeredOn)}</td></tr>
        </tbody></table>
        <h3>Policy years</h3>{e.policies.length === 0 ? <p className="lg-text-muted">No policy years yet.</p> :
          <table className="lg-table lg-table--plain lg-mb-3"><thead><tr><th>Year</th><th>Rate</th><th>Estimated wages</th><th>Deposit</th><th>Declared wages</th><th>Final premium</th><th>Adjustment</th><th></th></tr></thead>
            <tbody>{e.policies.map((p: any) => <tr key={p.id}><td>{p.policyYear}</td><td>{p.ratePct}%</td><td>{fmtMoney(p.estimatedWages)}</td><td>{fmtMoney(p.depositPremium)}</td>
              <td>{p.declaredWages == null ? (p.declarationOverdue ? <strong>Overdue (by {fmtDate(p.declareBy)})</strong> : p.canDeclare ? 'Due' : `After ${fmtDate(p.yearEnds)}`) : fmtMoney(p.declaredWages)}</td>
              <td>{p.finalPremium == null ? '' : fmtMoney(p.finalPremium)}</td><td>{p.adjustment == null ? '' : `${fmtMoney(p.adjustment)}${p.adjustmentRef ? ` (${p.adjustmentRef})` : ''}`}</td>
              <td>{canEdit && p.canDeclare && <button type="button" className="lg-linklike" onClick={() => { setF({ policyId: p.id, year: p.policyYear }); setAct('declare'); }}>Declare wages</button>}</td></tr>)}</tbody></table>}
        <h3>Claims</h3>{e.claims.length === 0 ? <p className="lg-text-muted">None.</p> : <table className="lg-table lg-table--plain"><tbody>{e.claims.map((c: any) => <tr key={c.id}><td>{c.claimNumber}</td><td>{c.workerName}</td><td>{fmtDate(c.injuryDate)}</td><td>{(CSTATUS[c.status] || [c.status])[0]}</td></tr>)}</tbody></table>}
      </>)}
      {act === 'policy' && <><div className="lg-flex lg-gap-3"><div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('y')}>Policy year</label><select id={form.id('y')} className="lg-input" value={f.policyYear || thisYear()} onChange={(x) => set('policyYear', x.target.value)}>{yearsAround().map((y) => <option key={y} value={y}>{y}</option>)}</select></div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('w')}>Estimated wages for the year<RequiredMark /></label><input {...form.require('w', 'Estimated wages', f.estimatedWages || '')} type="number" min={0} className="lg-input" value={f.estimatedWages || ''} onChange={(x) => set('estimatedWages', x.target.value)} /></div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('n')}>Workers</label><input id={form.id('n')} type="number" min={0} className="lg-input" value={f.estimatedWorkers || ''} onChange={(x) => set('estimatedWorkers', x.target.value)} /></div></div>
        <p className="lg-text-muted">The deposit premium is the estimated wages times the industry’s confirmed rate for the year, but never less than the minimum premium.</p></>}
      {act === 'declare' && <><p>Actual wages paid in {f.year}.</p><div className="lg-flex lg-gap-3"><div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('dw')}>Actual wages<RequiredMark /></label><input {...form.require('dw', 'Actual wages', f.declaredWages || '')} type="number" min={0} className="lg-input" value={f.declaredWages || ''} onChange={(x) => set('declaredWages', x.target.value)} /></div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('dn')}>Workers</label><input id={form.id('dn')} type="number" min={0} className="lg-input" value={f.declaredWorkers || ''} onChange={(x) => set('declaredWorkers', x.target.value)} /></div></div></>}
      {act === 'status' && <><label className="lg-label" htmlFor={form.id('s')}>Status<RequiredMark /></label><select {...form.require('s', 'Status', f.status || '')} className="lg-input" value={f.status || ''} onChange={(x) => set('status', x.target.value)}><option value="">Choose…</option><option value="ceased">Ceased (no longer employs)</option><option value="cancelled">Cancelled</option><option value="registered">Registered again</option></select>
        <label className="lg-label" htmlFor={form.id('nt')}>Reason</label><textarea id={form.id('nt')} className="lg-input" value={f.note || ''} onChange={(x) => set('note', x.target.value)} /></>}
    </Drawer>
  );
}

export function WcClaims({ canEdit, canRegister }: { canEdit: boolean; canRegister: boolean }) {
  const form = useDialogForm();
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null); const [open, setOpen] = useState<string | null>(null);
  const [emps, setEmps] = useState<any[]>([]); const [adding, setAdding] = useState(false); const [f, setF] = useState<Record<string, string>>({ employerId: '' }); const [worker, setWorker] = useState<CustomerPick | null>(null); const [busy, setBusy] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.wcClaims().then((r: any[]) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e?.message || e)); setRows([]); });
  useEffect(() => { load(); }, []);
  const set = (k: string, v: string) => setF((p) => ({ ...p, [k]: v }));
  const start = () => { api.wcEmployers().then((r: any[]) => setEmps(r.filter((x) => x.status === 'registered'))).catch(() => setEmps([])); setAdding(true); };
  async function add() { setBusy(true); try { const r: any = await api.wcLodge({ ...f, workerCustomerId: worker?.customerId || null, workerName: f.workerName || worker?.customerName }); setFlash(`Claim ${r.claimNumber} lodged.`); setAdding(false); setF({ employerId: '' }); setWorker(null); load(); } catch (e: any) { form.fail(String(e?.message || e)); } finally { setBusy(false); } }
  const cols: GridCol[] = [
    { key: 'claimNumber', label: 'Reference' }, { key: 'workerName', label: 'Worker' }, { key: 'employerName', label: 'Employer' },
    { key: 'injuryDate', label: 'Injured', render: (r) => fmtDate(r.injuryDate) }, { key: 'paid', label: 'Paid', align: 'right', render: (r) => fmtMoney(r.paid) },
    { key: 'status', label: 'Status', render: (r) => <StatusChip label={(CSTATUS[r.status] || [r.status])[0]} color={(CSTATUS[r.status] || ['', 'var(--lg-grey-550)'])[1]} />, value: (r) => r.status },
  ];
  return (<>
    {flashRegion}
    <DataGrid gridId="wc-claims" columns={cols} rows={rows} error={err} actions={[{ label: 'Open', onClick: (r) => setOpen(r.id) }]} onRowClick={(r) => setOpen(r.id)}
      createLabel={canEdit ? 'Lodge a claim' : undefined} onCreate={canEdit ? start : undefined} empty={<div className="lg-text-muted">No claims yet.</div>} />
    {adding && <Drawer title="Lodge a claim" width={680} onClose={() => setAdding(false)} footer={<><button className="lg-btn--ghost" onClick={() => setAdding(false)}>Cancel</button>{form.whyDisabled}<button {...form.saveButton(add, { busy })} className="lg-btn">Lodge</button></>}>
      {form.banner}
      <label className="lg-label" htmlFor={form.id('e')}>Employer<RequiredMark /></label><select {...form.require('e', 'Employer', f.employerId)} className="lg-input" value={f.employerId} onChange={(x) => set('employerId', x.target.value)}><option value="">Choose…</option>{emps.map((x) => <option key={x.id} value={x.id}>{x.employerName} ({x.employerNumber})</option>)}</select>
      <label className="lg-label">Injured worker (customer record)</label><CustomerTypeahead value={worker} onChange={setWorker} placeholder="Search customers…" />
      <label className="lg-label lg-mt-2" htmlFor={form.id('wn')}>Or the worker’s name</label><input id={form.id('wn')} className="lg-input" value={f.workerName || ''} onChange={(x) => set('workerName', x.target.value)} />
      <span hidden {...form.require('w', 'The worker', worker?.customerId || f.workerName || '')} />
      <label className="lg-label" htmlFor={form.id('d')}>Date of injury<RequiredMark /></label><DateInput {...form.require('d', 'Date of injury', f.injuryDate || '')} type="date" className="lg-input" value={f.injuryDate || ''} onChange={(x) => set('injuryDate', x.target.value)} />
      <label className="lg-label" htmlFor={form.id('i')}>What happened and the injury<RequiredMark /></label><textarea {...form.require('i', 'What happened', f.injury || '')} className="lg-input" value={f.injury || ''} onChange={(x) => set('injury', x.target.value)} />
      <label className="lg-label" htmlFor={form.id('l')}>If lodged late, why</label><textarea id={form.id('l')} className="lg-input" value={f.lateReason || ''} onChange={(x) => set('lateReason', x.target.value)} />
    </Drawer>}
    {open && <ClaimDrawer id={open} canEdit={canEdit} canRegister={canRegister} onClose={() => { setOpen(null); load(); }} />}
  </>);
}

function ClaimDrawer({ id, canEdit, canRegister, onClose }: { id: string; canEdit: boolean; canRegister: boolean; onClose: () => void }) {
  const form = useDialogForm();
  const [c, setC] = useState<any>(null); const [err, setErr] = useState<string | null>(null); const [act, setAct] = useState(''); const [f, setF] = useState<Record<string, string>>({}); const [busy, setBusy] = useState(false);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => api.wcClaim(id).then(setC).catch((x: any) => setErr(String(x?.message || x)));
  useEffect(() => { load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k: string, v: string) => setF((p) => ({ ...p, [k]: v }));
  const run = async (fn: () => Promise<any>, msg: string) => { setBusy(true); try { await fn(); setFlash(msg); setAct(''); setF({}); await load(); } catch (x: any) { form.fail(String(x?.message || x)); } finally { setBusy(false); } };
  const doIt: Record<string, () => Promise<void>> = {
    accept: () => run(() => api.wcDecide(id, { decision: 'accept', note: f.note }), 'Accepted.'),
    decline: () => run(() => api.wcDecide(id, { decision: 'decline', note: f.note }), 'Declined. The worker is told why.'),
    pay: () => run(() => api.wcPay(id, { kind: f.kind, amount: f.amount, periodFrom: f.periodFrom, periodTo: f.periodTo, payee: f.payee, reference: f.reference, paidOn: f.paidOn }), 'Payment recorded.'),
    close: () => run(() => api.wcClose(id, { note: f.note }), 'Closed.'),
  };
  const label: Record<string, string> = { accept: 'Accept', decline: 'Decline', pay: 'Record payment', close: 'Close the claim' };
  const footer = !act ? <>
    <button className="lg-btn--ghost" onClick={onClose}>Close</button>
    {canRegister && c?.status === 'lodged' && <><button className="lg-btn--ghost" onClick={() => setAct('decline')}>Decline…</button><button className="lg-btn" onClick={() => setAct('accept')}>Accept…</button></>}
    {canRegister && c?.status === 'accepted' && <button className="lg-btn--ghost" onClick={() => setAct('close')}>Close the claim</button>}
    {canEdit && c?.status === 'accepted' && <button className="lg-btn" onClick={() => setAct('pay')}>Record a payment</button>}
  </> : <><button className="lg-btn--ghost" onClick={() => setAct('')}>Back</button>{form.whyDisabled}<button {...form.saveButton(doIt[act], { busy })} className="lg-btn">{label[act]}</button></>;
  return (
    <Drawer title={c ? `Claim ${c.claimNumber} · ${c.workerName}` : 'Claim'} width={780} onClose={onClose} footer={footer}>
      {flashRegion}{err && <div className="lg-err" role="alert">{err}</div>}{form.banner}
      {c && !act && (<>
        <table className="lg-table lg-table--plain lg-mb-3"><tbody>
          <tr><th>Employer</th><td>{c.employerName} (policy {c.policyYear})</td></tr><tr><th>Injured</th><td>{fmtDate(c.injuryDate)}</td></tr>
          <tr><th>What happened</th><td>{c.injury}</td></tr>{c.lateReason && <tr><th>Why lodged late</th><td>{c.lateReason}</td></tr>}
          <tr><th>Status</th><td>{(CSTATUS[c.status] || [c.status])[0]}{c.lodgedInApp ? ' (lodged in the resident app)' : ''}</td></tr>{c.decisionNote && <tr><th>Notes</th><td>{c.decisionNote}</td></tr>}
          <tr><th>Paid so far</th><td>{fmtMoney(c.paid)}</td></tr>
        </tbody></table>
        <h3>Payments</h3>{c.payments.length === 0 ? <p className="lg-text-muted">None.</p> : <table className="lg-table lg-table--plain"><thead><tr><th>Paid</th><th>Kind</th><th>Period</th><th>Payee</th><th>Amount</th></tr></thead><tbody>{c.payments.map((p: any) => <tr key={p.id}><td>{fmtDate(p.paidOn)}</td><td>{p.kindLabel}</td><td>{p.periodFrom ? `${fmtDate(p.periodFrom)} to ${fmtDate(p.periodTo)}` : ''}</td><td>{p.payee}</td><td>{fmtMoney(p.amount)}</td></tr>)}</tbody></table>}
      </>)}
      {(act === 'accept' || act === 'decline' || act === 'close') && <><label className="lg-label" htmlFor={form.id('n')}>{act === 'accept' ? 'Note' : 'Why'}{act !== 'accept' && <RequiredMark />}</label>{act === 'accept' ? <textarea id={form.id('n')} className="lg-input" value={f.note || ''} onChange={(x) => set('note', x.target.value)} /> : <textarea {...form.require('n', 'Why', f.note || '')} className="lg-input" value={f.note || ''} onChange={(x) => set('note', x.target.value)} />}</>}
      {act === 'pay' && <><div className="lg-flex lg-gap-3"><div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('k')}>Kind<RequiredMark /></label><select {...form.require('k', 'Kind', f.kind || '')} className="lg-input" value={f.kind || ''} onChange={(x) => set('kind', x.target.value)}><option value="">Choose…</option>{KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('a')}>Amount<RequiredMark /></label><input {...form.require('a', 'Amount', f.amount || '')} type="number" min={0} className="lg-input" value={f.amount || ''} onChange={(x) => set('amount', x.target.value)} /></div>
        <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('po')}>Paid on</label><DateInput id={form.id('po')} type="date" className="lg-input" value={f.paidOn || ''} onChange={(x) => set('paidOn', x.target.value)} /></div></div>
        {f.kind === 'weekly' && <div className="lg-flex lg-gap-3"><div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('pf')}>Period from<RequiredMark /></label><DateInput {...form.require('pf', 'Period from', f.periodFrom || '')} type="date" className="lg-input" value={f.periodFrom || ''} onChange={(x) => set('periodFrom', x.target.value)} /></div>
          <div className="lg-flex-1"><label className="lg-label" htmlFor={form.id('pt')}>Period to<RequiredMark /></label><DateInput {...form.require('pt', 'Period to', f.periodTo || '')} type="date" className="lg-input" value={f.periodTo || ''} onChange={(x) => set('periodTo', x.target.value)} /></div></div>}
        <label className="lg-label" htmlFor={form.id('py')}>Payee (the worker if left blank)</label><input id={form.id('py')} className="lg-input" value={f.payee || ''} onChange={(x) => set('payee', x.target.value)} />
        <label className="lg-label" htmlFor={form.id('rf')}>Payment reference</label><input id={form.id('rf')} className="lg-input" value={f.reference || ''} onChange={(x) => set('reference', x.target.value)} /></>}
    </Drawer>
  );
}

export function WcDue() {
  const [rows, setRows] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api.wcDue().then((r: any[]) => { setErr(null); setRows(r); }).catch((e: any) => { setErr(String(e?.message || e)); setRows([]); }); }, []);
  const cols: GridCol[] = [
    { key: 'employerNumber', label: 'Reference' }, { key: 'employerName', label: 'Employer' }, { key: 'policyYear', label: 'Policy year' },
    { key: 'declareBy', label: 'Declare by', render: (r) => (r.declareBy ? fmtDate(r.declareBy) : 'Not set') },
    { key: 'overdue', label: 'Overdue', render: (r) => (r.overdue ? 'Yes' : ''), value: (r) => (r.overdue ? 1 : 0) },
  ];
  return <DataGrid gridId="wc-due" columns={cols} rows={rows} error={err} empty={<div className="lg-text-muted">No wage declarations are due.</div>} />;
}

export function WcRates({ canConfig }: { canConfig: boolean }) {
  const [year, setYear] = useState(thisYear()); const [rates, setRates] = useState<any[]>([]); const [sets, setSets] = useState<any[]>([]); const [err, setErr] = useState<string | null>(null); const [draft, setDraft] = useState<Record<string, string>>({});
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => { api.wcRates(year).then(setRates).catch((e: any) => setErr(String(e?.message || e))); api.wcSettings().then(setSets).catch((e: any) => setErr(String(e?.message || e))); };
  useEffect(() => { setDraft({}); load(); }, [year]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = async (fn: () => Promise<any>, msg: string, key: string) => { try { await fn(); setFlash(msg); setDraft((d) => { const n = { ...d }; delete n[key]; return n; }); load(); } catch (e: any) { setErr(String(e?.message || e)); } };
  return (<>
    {flashRegion}{err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
    <p className="lg-fs-md lg-mt-0">The premium rate for each industry, as a percentage of wages, for each policy year (1 July to 30 June), and the council’s other figures. Each is the council’s to set and confirm.</p>
    <label className="lg-label" htmlFor="wc-year">Policy year</label><select id="wc-year" className="lg-input" value={year} onChange={(e) => setYear(e.target.value)}>{yearsAround().map((y) => <option key={y} value={y}>{y}</option>)}</select>
    <table className="lg-table lg-table--plain lg-mt-3"><thead><tr><th>Industry</th><th>Rate (% of wages)</th><th>Confirmed</th><th></th></tr></thead>
      <tbody>{rates.map((r) => { const k = `r:${r.industryCode}`; return (<tr key={k}><td>{r.label}</td>
        <td>{canConfig ? <input type="number" min={0} step="0.01" className="lg-input lg-m-0" aria-label={`${r.label} rate`} value={draft[k] ?? (r.ratePct ?? '')} onChange={(e) => setDraft((d) => ({ ...d, [k]: e.target.value }))} /> : (r.ratePct == null ? 'Not set' : `${r.ratePct}%`)}</td>
        <td>{r.confirmed ? 'Yes' : 'No'}</td>
        <td>{canConfig && <span className="lg-flex lg-gap-2">{draft[k] != null && <button className="lg-btn--ghost lg-btn--sm" onClick={() => act(() => api.wcSaveRate(year, r.industryCode, { ratePct: draft[k] }), `${r.label} saved. Confirm it before it is used.`, k)}>Save</button>}{!r.confirmed && r.ratePct != null && draft[k] == null && <button className="lg-btn lg-btn--sm" onClick={() => act(() => api.wcConfirmRate(year, r.industryCode), `${r.label} confirmed.`, k)}>Confirm</button>}</span>}</td></tr>); })}</tbody></table>
    <h3 className="lg-mt-4">Other figures</h3>
    <table className="lg-table lg-table--plain"><thead><tr><th>Figure</th><th>Amount</th><th>Confirmed</th><th></th></tr></thead>
      <tbody>{sets.map((s) => { const k = `s:${s.code}`; return (<tr key={k}><td>{s.label}</td>
        <td>{canConfig ? <input type="number" min={0} className="lg-input lg-m-0" aria-label={s.label} value={draft[k] ?? (s.amount ?? '')} onChange={(e) => setDraft((d) => ({ ...d, [k]: e.target.value }))} /> : (s.amount == null ? 'Not set' : s.amount)}</td>
        <td>{s.confirmed ? 'Yes' : 'No'}</td>
        <td>{canConfig && <span className="lg-flex lg-gap-2">{draft[k] != null && <button className="lg-btn--ghost lg-btn--sm" onClick={() => act(() => api.wcSaveSetting(s.code, { amount: draft[k] }), `${s.label} saved. Confirm it before it is used.`, k)}>Save</button>}{!s.confirmed && s.amount != null && draft[k] == null && <button className="lg-btn lg-btn--sm" onClick={() => act(() => api.wcConfirmSetting(s.code), `${s.label} confirmed.`, k)}>Confirm</button>}</span>}</td></tr>); })}</tbody></table>
  </>);
}
