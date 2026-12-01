import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtDate, fmtMoney } from './ui';
import { DateInput } from './DateInput';
import './styles/screens/batch4.css';

/* =============================================================================
 * LOANS, LEASES AND INVESTMENTS: WHAT THE REGISTERS DID NOT SHOW (M07 WP02.11,
 * WP02.12, WP02.21, WP02.22, WP02.23)
 *
 * The period report for loans and leases; repayments raised as AP bills; the
 * AASB 16 lease liability register; the debt service model with proposed
 * loans; interest by business unit; and investments due for redemption.
 * ========================================================================== */
const fyStart = () => { const d = new Date(); return `${d.getUTCMonth() >= 6 ? d.getUTCFullYear() : d.getUTCFullYear() - 1}-07-01`; };
const today = () => new Date().toISOString().slice(0, 10);

export function LoansAndLeasesPanel({ canEdit }: { canEdit: boolean }) {
  const [from, setFrom] = useState(fyStart());
  const [to, setTo] = useState(today());
  const [rep, setRep] = useState<any>(null);
  const [alloc, setAlloc] = useState<any>(null);
  const [model, setModel] = useState<any[]>([]);
  const [leases, setLeases] = useState<any[]>([]);
  const [open, setOpen] = useState<any>(null);
  const [lease, setLease] = useState<any>(null);
  const [maturing, setMaturing] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async () => { try { setLeases(await api.leaseLiabilities()); setModel(await api.debtServiceModel(10)); setMaturing(await api.investmentsMaturing(30)); } catch (e: any) { setErr(e.message || String(e)); } };
  useEffect(() => { load(); }, []);
  const act = async (fn: () => Promise<any>, ok: (r: any) => string) => { setBusy(true); setErr(null); setMsg(null); try { const r = await fn(); setMsg(ok(r)); await load(); return r; } catch (e: any) { setErr(e.message || String(e)); return null; } finally { setBusy(false); } };
  const runReport = async () => { try { setRep(await api.borrowingsPeriodReport(from, to)); setAlloc(await api.borrowingsInterestAllocation(from, to)); } catch (e: any) { setErr(e.message || String(e)); } };
  const tbl = (rows: any[], tot: any) => (
    <table className="lg-table">
      <thead><tr><th className="lg-th--last">Reference</th><th className="lg-th--last">With</th>{['Opening', 'Drawn or recognised', 'Principal paid', 'Interest paid', 'Closing'].map((h) => <th key={h} className="lg-th--last lg-text-right" >{h}</th>)}</tr></thead>
      <tbody>{rows.map((x) => <tr key={x.reference}><td className="lg-td">{x.reference}</td><td className="lg-td">{x.party}</td>{[x.opening, x.drawn, x.principalPaid, x.interestPaid, x.closing].map((v, i) => <td key={i} className="lg-td lg-text-right" >{fmtMoney(v)}</td>)}</tr>)}
        <tr><td className="lg-td lg-fw-700" >Total</td><td className="lg-td" />{[tot.opening, tot.drawn, tot.principalPaid, tot.interestPaid, tot.closing].map((v: number, i: number) => <td key={i} className="lg-td lg-text-right lg-fw-700" >{fmtMoney(v)}</td>)}</tr></tbody>
    </table>
  );
  return (
    <div className="lg-p-4 lg-mt-5 lg-treasury-extras__loans-and-leases-panel-card">
      {msg && <div role="status" className="lg-mb-2 lg-fs-md">{msg}</div>}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {maturing && (maturing.due.length > 0 || maturing.overdue.length > 0) && (
        <div className="lg-p-3 lg-mb-3 lg-fs-md lg-treasury-extras__loans-and-leases-panel-card-2">
          <b>Investments due for redemption in the next 30 days:</b> {[...maturing.overdue, ...maturing.due].map((x: any) => `${x.reference || x.institution} ${fmtMoney(x.principal)} on ${fmtDate(x.maturityDate)}`).join('; ')}.
        </div>
      )}
      <h3 className="lg-fs-lg lg-text-brand lg-treasury-extras__loans-and-leases-panel-heading">Loans and leases over a period</h3>
      <div className="lg-flex lg-gap-3 lg-wrap lg-items-end">
        <label className="lg-label">From<DateInput type="date" className="lg-input" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="lg-label">To<DateInput type="date" className="lg-input" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <button type="button" className="lg-btn" onClick={runReport}>Run</button>
        {canEdit && <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.raiseRepaymentBills(to), (r) => `${r.loanBills} loan repayments and ${r.leaseBills} lease payments raised as AP bills.`)}>Raise AP bills for repayments due by {fmtDate(to)}</button>}
      </div>
      {rep && <><div className="lg-fs-md lg-fw-600 lg-treasury-extras__loans-and-leases-panel-box">Loans</div>{tbl(rep.loans, rep.loanTotals)}<div className="lg-fs-md lg-fw-600 lg-treasury-extras__loans-and-leases-panel-box">Lease liabilities (AASB 16)</div>{tbl(rep.leases, rep.leaseTotals)}</>}
      {alloc && alloc.byUnit.length > 0 && <div className="lg-hint lg-mt-2" >Loan interest by business unit: {alloc.byUnit.map((u: any) => `${u.businessUnit} ${fmtMoney(u.interest)}`).join('; ')}.</div>}

      <h3 className="lg-fs-lg lg-text-brand lg-treasury-extras__loans-and-leases-panel-heading-2">Debt service by year, existing and proposed loans</h3>
      <table className="lg-table">
        <thead><tr><th className="lg-th--last">Year</th>{['Existing principal', 'Existing interest', 'Proposed principal', 'Proposed interest'].map((h) => <th key={h} className="lg-th--last lg-text-right" >{h}</th>)}</tr></thead>
        <tbody>{model.map((y) => <tr key={y.year}><td className="lg-td">{y.year}</td>{[y.existingPrincipal, y.existingInterest, y.proposedPrincipal, y.proposedInterest].map((v: number, i: number) => <td key={i} className="lg-td lg-text-right" >{fmtMoney(v)}</td>)}</tr>)}</tbody>
      </table>

      <h3 className="lg-fs-lg lg-text-brand lg-treasury-extras__loans-and-leases-panel-heading-2">Lease liabilities (AASB 16)</h3>
      <table className="lg-table">
        <thead><tr><th className="lg-th--last">Lease</th><th className="lg-th--last">Lessor</th><th className="lg-th--last">From</th><th className="lg-th--last lg-text-right" >Payment</th><th className="lg-th--last lg-text-right" >Liability at start</th><th className="lg-th--last lg-text-right" >Outstanding</th><th className="lg-th--last" /></tr></thead>
        <tbody>{leases.map((l) => <tr key={l.id}><td className="lg-td">{l.reference}<div className="lg-hint">{l.description}</div></td><td className="lg-td">{l.lessor}</td><td className="lg-td">{fmtDate(l.commencementDate)}, {l.termMonths} months</td><td className="lg-td lg-text-right" >{fmtMoney(l.paymentAmount)} {l.paymentFrequency}</td><td className="lg-td lg-text-right" >{fmtMoney(l.initialLiability)}</td><td className="lg-td lg-text-right" >{fmtMoney(l.outstanding)}</td>
          <td className="lg-td"><button type="button" className="lg-btn--ghost" aria-label={`Open the schedule for ${l.reference}`} onClick={async () => { try { setLease(await api.leaseLiability(l.id)); } catch (e: any) { setErr(e.message || String(e)); } }}>Schedule</button></td></tr>)}
          {leases.length === 0 && <tr><td className="lg-td" colSpan={7}>No leases recorded.</td></tr>}</tbody>
      </table>
      {lease && <table className="lg-table lg-mt-2" >
        <thead><tr><th className="lg-th--last">#</th><th className="lg-th--last">Due</th>{['Opening', 'Principal', 'Interest', 'Closing'].map((h) => <th key={h} className="lg-th--last lg-text-right" >{h}</th>)}<th className="lg-th--last">Paid</th></tr></thead>
        <tbody>{lease.schedule.slice(0, 60).map((p: any) => <tr key={p.id}><td className="lg-td">{p.seq}</td><td className="lg-td">{fmtDate(p.dueDate)}</td>{[p.openingBalance, p.principal, p.interest, p.closingBalance].map((v: any, i: number) => <td key={i} className="lg-td lg-text-right" >{fmtMoney(v)}</td>)}
          <td className="lg-td">{p.isPaid ? fmtDate(p.paidDate) : p.billNumber ? `On bill ${p.billNumber}` : canEdit ? <button type="button" className="lg-btn--ghost" disabled={busy} onClick={async () => { const r = await act(() => api.payLeasePayment(p.id), () => `Payment ${p.seq} recorded.`); if (r) setLease(await api.leaseLiability(lease.id)); }}>Record paid</button> : ''}</td></tr>)}</tbody>
      </table>}
      {canEdit && !open && <button type="button" className="lg-btn--ghost lg-mt-2" onClick={() => setOpen({ lessor: '', description: '', commencementDate: today(), termMonths: 36, paymentAmount: '', paymentFrequency: 'monthly', discountRate: '' })}>Recognise a lease</button>}
      {open && <div className="lg-flex lg-gap-3 lg-wrap lg-items-end lg-mt-2">
        <label className="lg-label">Lessor<input className="lg-input" value={open.lessor} onChange={(e) => setOpen({ ...open, lessor: e.target.value })} /></label>
        <label className="lg-label">What is leased<input className="lg-input" value={open.description} onChange={(e) => setOpen({ ...open, description: e.target.value })} /></label>
        <label className="lg-label">Commences<DateInput type="date" className="lg-input" value={open.commencementDate} onChange={(e) => setOpen({ ...open, commencementDate: e.target.value })} /></label>
        <label className="lg-label">Term (months)<input className="lg-input" inputMode="numeric" value={open.termMonths} onChange={(e) => setOpen({ ...open, termMonths: e.target.value })} /></label>
        <label className="lg-label">Payment ($)<input className="lg-input" inputMode="decimal" value={open.paymentAmount} onChange={(e) => setOpen({ ...open, paymentAmount: e.target.value })} /></label>
        <label className="lg-label">Paid<select className="lg-input" value={open.paymentFrequency} onChange={(e) => setOpen({ ...open, paymentFrequency: e.target.value })}><option value="monthly">Monthly</option><option value="quarterly">Quarterly</option><option value="annual">Annually</option></select></label>
        <label className="lg-label">Discount rate (%)<input className="lg-input" inputMode="decimal" value={open.discountRate} onChange={(e) => setOpen({ ...open, discountRate: e.target.value })} /></label>
        <button type="button" className="lg-btn" disabled={busy} onClick={async () => { const r = await act(() => api.saveLeaseLiability({ ...open, termMonths: Number(open.termMonths), paymentAmount: Number(open.paymentAmount), discountRate: Number(open.discountRate) }), (x) => `Lease ${x.reference} recognised: liability ${fmtMoney(x.initialLiability)}.`); if (r) setOpen(null); }}>Recognise</button>
        <button type="button" className="lg-btn--ghost" onClick={() => setOpen(null)}>Cancel</button>
      </div>}
    </div>
  );
}
