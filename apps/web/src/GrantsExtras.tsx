import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtMoney } from './ui';
import { DateInput } from './DateInput';
import './styles/screens/batch1.css';

/* =============================================================================
 * GRANTS: FUNDERS, THE LIFECYCLE, CLAIMS AND PAYMENTS, AND THE REPORTS
 * (M07 WP02.01, .02, .03, .08, .13, .19, .20)
 * ========================================================================== */
const NEXT: Record<string, string[]> = { application: ['submitted', 'cancelled'], submitted: ['approved', 'declined', 'cancelled'], approved: ['active', 'cancelled'], active: ['completed', 'cancelled'], completed: ['acquitted', 'active'] };
const FORMATS: Array<[string, string]> = [['standard', 'Standard'], ['r2r', 'Roads to Recovery'], ['lrci', 'LRCI'], ['mrwa', 'Main Roads WA'], ['dlgsci', 'DLGSCI'], ['environment', 'Environment'], ['grants_commission', 'Grants Commission']];

export function GrantsExtrasPanel({ canEdit }: { canEdit: boolean }) {
  const [funders, setFunders] = useState<any[]>([]);
  const [debtors, setDebtors] = useState<any[]>([]);
  const [grants, setGrants] = useState<any[]>([]);
  const [sel, setSel] = useState('');
  const [acq, setAcq] = useState<any>(null);
  const [amt, setAmt] = useState('');
  const [newF, setNewF] = useState<any>({ name: '', receiptMethod: 'direct', arDebtorId: '', reportFormat: 'standard' });
  const [kind, setKind] = useState('r2r');
  const [asAt, setAsAt] = useState(new Date().toISOString().slice(0, 10));
  const [rep, setRep] = useState<any>(null);
  const [by, setBy] = useState('funder');
  const [reg, setReg] = useState<any>(null);
  const [commit, setCommit] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async () => { try { setFunders(await api.grantFunders()); setGrants(await api.grants()); setCommit(await api.grantBudgetCommitments()); setDebtors(await api.arDebtors()); } catch (e: any) { setErr(e.message || String(e)); } };
  useEffect(() => { load(); }, []);
  const act = async (fn: () => Promise<any>, ok: (r: any) => string) => { setBusy(true); setErr(null); setMsg(null); try { const r = await fn(); setMsg(ok(r)); await load(); return r; } catch (e: any) { setErr(e.message || String(e)); return null; } finally { setBusy(false); } };
  const g = grants.find((x) => x.id === sel);
  const runRep = async () => { try { setRep(kind === 'road' ? { road: await api.grantRoadExpenditure(asAt) } : kind === 'commission' ? { commission: await api.grantsCommission(asAt) } : { program: await api.grantProgramReport(kind, asAt) }); } catch (e: any) { setErr(e.message || String(e)); } };
  return (
    <div className="lg-p-4 lg-mt-5 lg-grants-extras__box-bordered-rounded">
      {msg && <div role="status" className="lg-mb-2 lg-fs-md">{msg}</div>}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <h3 className="lg-fs-lg lg-text-brand lg-grants-extras__heading-spaced">Funders</h3>
      <div className="lg-hint lg-mb-2" >Each funder either pays directly against the grant, or is invoiced for each claim through accounts receivable, and the grant records the money as received when the invoice is paid.</div>
      <table className="lg-table"><thead><tr><th className="lg-th--last">Funder</th><th className="lg-th--last">How it pays</th><th className="lg-th--last">Report format</th><th className="lg-th--last lg-text-right" >Grants</th></tr></thead>
        <tbody>{funders.map((f) => <tr key={f.id}><td className="lg-td">{f.name}</td><td className="lg-td">{f.receiptMethod === 'invoice' ? `Invoiced to ${f.debtorName || 'its debtor record'}` : 'Received directly'}</td><td className="lg-td">{FORMATS.find(([k]) => k === f.reportFormat)?.[1]}</td><td className="lg-td lg-text-right" >{f.grants}</td></tr>)}</tbody></table>
      {canEdit && <div className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mt-2">
        <label className="lg-label">Funder<input className="lg-input" value={newF.name} onChange={(e) => setNewF({ ...newF, name: e.target.value })} /></label>
        <label className="lg-label">How it pays<select className="lg-input" value={newF.receiptMethod} onChange={(e) => setNewF({ ...newF, receiptMethod: e.target.value })}><option value="direct">Received directly</option><option value="invoice">Invoiced</option></select></label>
        {newF.receiptMethod === 'invoice' && <label className="lg-label">Its debtor record<select className="lg-input" value={newF.arDebtorId} onChange={(e) => setNewF({ ...newF, arDebtorId: e.target.value })}><option value="">Choose…</option>{debtors.map((d: any) => <option key={d.id} value={d.id}>{d.debtorNumber || d.debtor_number || ''} {d.name}</option>)}</select></label>}
        <label className="lg-label">Report format<select className="lg-input" value={newF.reportFormat} onChange={(e) => setNewF({ ...newF, reportFormat: e.target.value })}>{FORMATS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <button type="button" className="lg-btn--ghost" disabled={busy} onClick={async () => { const r = await act(() => api.saveGrantFunder(newF), () => `${newF.name} saved.`); if (r) setNewF({ name: '', receiptMethod: 'direct', arDebtorId: '', reportFormat: 'standard' }); }}>Add funder</button>
      </div>}

      <h3 className="lg-fs-lg lg-text-brand lg-grants-extras__heading-spaced-2">A grant's lifecycle, claims and acquittal</h3>
      <label className="lg-label lg-grants-extras__label-max-w420">Grant<select className="lg-input" value={sel} onChange={(e) => { setSel(e.target.value); setAcq(null); }}><option value="">Choose…</option>{grants.map((x) => <option key={x.id} value={x.id}>{x.reference} {x.title} ({x.status}{x.direction === 'provided' ? ', provided' : ''})</option>)}</select></label>
      {g && <div className="lg-fs-md lg-mt-2">
        <div>{fmtMoney(g.amount)} awarded, {fmtMoney(g.received)} received, {fmtMoney(g.spent)} spent, {fmtMoney(g.unspent)} unspent.</div>
        {canEdit && <div className="lg-flex lg-gap-2 lg-wrap lg-mt-2">
          {(NEXT[g.status] || []).map((st) => <button key={st} type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.grantStatus(g.id, st), () => `Now ${st}.`)}>Mark {st}</button>)}
          <input className="lg-input lg-grants-extras__input-w130" aria-label="Amount" placeholder="Amount" inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value)} />
          {g.direction === 'provided'
            ? <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.grantPay(g.id, { amount: Number(amt) }), (r) => `Paid on AP bill ${r.billNumber}.`)}>Pay the recipient</button>
            : <><button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.grantClaim(g.id, { amount: Number(amt) }), (r) => `Claim invoiced on ${r.invoiceNumber}.`)}>Invoice a claim</button>
              <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.grantReceive(g.id, { amount: Number(amt) }), () => 'Received.')}>Record money received</button></>}
          <button type="button" className="lg-btn--ghost" onClick={async () => { try { setAcq(await api.grantAcquittal(g.id)); } catch (e: any) { setErr(e.message || String(e)); } }}>Acquittal</button>
        </div>}
        {acq && <div className="lg-mt-2">
          <table className="lg-table"><thead><tr><th className="lg-th--last">Project</th><th className="lg-th--last">Job</th><th className="lg-th--last">Asset</th><th className="lg-th--last lg-text-right" >Spent in period</th><th className="lg-th--last lg-text-right" >Spent to date</th></tr></thead>
            <tbody>{acq.projects.map((p: any) => <tr key={p.job}><td className="lg-td">{p.projectCode}</td><td className="lg-td">{p.job} {p.name}</td><td className="lg-td">{p.asset}</td><td className="lg-td lg-text-right" >{fmtMoney(p.spentInPeriod)}</td><td className="lg-td lg-text-right" >{fmtMoney(p.spentToDate)}</td></tr>)}
              {acq.projects.length === 0 && <tr><td className="lg-td" colSpan={5}>No jobs are linked to this grant.</td></tr>}</tbody></table>
          <div className="lg-hint">Received {fmtMoney(acq.received)}; project expenditure {fmtMoney(acq.projectExpenditure)}; unspent {fmtMoney(acq.unspent)}.</div>
        </div>}
      </div>}

      <h3 className="lg-fs-lg lg-text-brand lg-grants-extras__heading-spaced-2">Funder and statutory reports</h3>
      <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
        <label className="lg-label">Report<select className="lg-input" value={kind} onChange={(e) => { setKind(e.target.value); setRep(null); }}><option value="r2r">Roads to Recovery</option><option value="lrci">LRCI</option><option value="dlgsci">DLGSCI</option><option value="environment">Environment grants</option><option value="mrwa">Main Roads WA grants</option><option value="road">Road expenditure (Main Roads)</option><option value="commission">Grants Commission return</option></select></label>
        <label className="lg-label">Year including<DateInput type="date" className="lg-input" value={asAt} onChange={(e) => setAsAt(e.target.value)} /></label>
        <button type="button" className="lg-btn" onClick={runRep}>Run</button>
        <button type="button" className="lg-btn--ghost" onClick={() => window.open(api.grantReportXlsxUrl(kind, asAt), '_blank')}>Excel</button>
      </div>
      {rep?.program && <table className="lg-table lg-mt-2" ><thead><tr>{['Grant', 'Project', 'Job', 'Asset', 'Allocation', 'Received this year', 'Spent this year', 'Spent to date'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{rep.program.rows.map((x: any, i: number) => <tr key={i}><td className="lg-td">{x.grant} {x.title}</td><td className="lg-td">{x.projectCode}</td><td className="lg-td">{x.job}</td><td className="lg-td">{x.asset}</td><td className="lg-td">{x.allocation ? fmtMoney(x.allocation) : ''}</td><td className="lg-td">{fmtMoney(x.receivedYear)}</td><td className="lg-td">{fmtMoney(x.spentYear)}</td><td className="lg-td">{fmtMoney(x.spentToDate)}</td></tr>)}</tbody></table>}
      {rep?.road && <div className="lg-fs-md lg-mt-2">{rep.road.year}: {fmtMoney(rep.road.total)} on roads. {rep.road.byFunding.map((f: any) => `${f.funding} ${fmtMoney(f.spent)}`).join('; ')}.</div>}
      {rep?.commission && <table className="lg-table lg-mt-2" ><thead><tr>{['Function', 'Operating revenue', 'Operating expenditure', 'Net cost'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{rep.commission.functions.map((x: any) => <tr key={x.code}><td className="lg-td">{x.function}</td><td className="lg-td">{fmtMoney(x.revenue)}</td><td className="lg-td">{fmtMoney(x.expenditure)}</td><td className="lg-td">{fmtMoney(x.net)}</td></tr>)}</tbody></table>}

      <h3 className="lg-fs-lg lg-text-brand lg-grants-extras__heading-spaced-2">The register by grouping, and budget commitments</h3>
      <div className="lg-flex lg-gap-2 lg-items-end">
        <label className="lg-label">Group by<select className="lg-input" value={by} onChange={(e) => setBy(e.target.value)}><option value="funder">Funder</option><option value="program">Program</option><option value="year">Financial year</option><option value="project">Project</option><option value="officer">Responsible officer</option><option value="type">Funding type</option></select></label>
        <button type="button" className="lg-btn--ghost" onClick={async () => { try { setReg(await api.grantRegisterReport(by)); } catch (e: any) { setErr(e.message || String(e)); } }}>Show</button>
      </div>
      {reg && <table className="lg-table lg-mt-2" ><thead><tr>{['Group', 'Grants', 'Awarded', 'Council contribution', 'Received', 'Spent', 'Unspent'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{reg.rows.map((x: any) => <tr key={x.group}><td className="lg-td">{x.group}</td><td className="lg-td">{x.grants}</td><td className="lg-td">{fmtMoney(x.awarded)}</td><td className="lg-td">{fmtMoney(x.contribution)}</td><td className="lg-td">{fmtMoney(x.received)}</td><td className="lg-td">{fmtMoney(x.spent)}</td><td className="lg-td">{fmtMoney(x.unspent)}</td></tr>)}</tbody></table>}
      {commit && <div className="lg-hint lg-mt-2" >For budget preparation: {fmtMoney(commit.totals.incomeToCome)} grant income still to come on approved and active grants, {fmtMoney(commit.totals.councilContribution)} of council contributions, {fmtMoney(commit.totals.unspentToSpend)} received and still to spend, and {fmtMoney(commit.totals.pendingApplications)} applied for and not yet decided.</div>}
    </div>
  );
}
