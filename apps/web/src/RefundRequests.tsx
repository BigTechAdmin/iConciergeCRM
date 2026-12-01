import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtDate, fmtMoney } from './ui';
import './styles/screens/batch3.css';

/* =============================================================================
 * RATES REFUND REQUESTS (M06 WP01.12)
 *
 * Each refund raised from a credit, and where it is: waiting for the bank
 * details to be verified, waiting for approval, approved with its AP bill,
 * paid, or declined. The person who verifies is not the person who raised it;
 * the person who approves is neither of them and also holds the Financials
 * edit permission. The server enforces all of that; the buttons only follow.
 * ========================================================================== */
const STATUS: Record<string, string> = { requested: 'Waiting for verification', verified: 'Waiting for approval', approved: 'Approved, on an AP bill', paid: 'Paid', declined: 'Declined' };
const METHOD: Record<string, string> = { call_back: 'Call back on a number already held', document: 'Bank document sighted', in_person: 'Confirmed in person' };

export function RefundRequestsPanel({ canRun, canApprove }: { canRun: boolean; canApprove: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [filter, setFilter] = useState('');
  const [open, setOpen] = useState<any>(null);
  const [method, setMethod] = useState('call_back');
  const [note, setNote] = useState('');
  const [why, setWhy] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async () => { try { setRows(await api.refundRequests(filter || undefined)); } catch (e: any) { setErr(e.message || String(e)); } };
  useEffect(() => { if (canRun) load(); }, [filter, canRun]);
  const act = async (fn: () => Promise<any>, ok: (r: any) => string) => { setBusy(true); setErr(null); setMsg(null); try { const r = await fn(); setMsg(ok(r)); setOpen(null); setNote(''); setWhy(''); await load(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } };
  const show = async (id: string) => { try { setErr(null); setOpen(await api.refundRequest(id)); } catch (e: any) { setErr(e.message || String(e)); } };
  if (!canRun) return null;
  return (
    <div className="lg-p-4 lg-mt-5 lg-refund-requests__panel-box">
      <h3 className="lg-fs-lg lg-text-brand lg-refund-requests__panel-heading">Refund requests</h3>
      <div className="lg-hint lg-mb-3" >A refund is paid through accounts payable once somebody other than the person who raised it has verified the bank details, and a third person with the Financials edit permission has approved it. Approval raises the AP bill and posts the refund to the rates ledger with the bill number.</div>
      {msg && <div role="status" className="lg-mb-2 lg-fs-md">{msg}</div>}
      {err && <div className="lg-err" role="alert">{err}</div>}
      <label className="lg-label lg-refund-requests__panel-max-w-240">Show<select className="lg-input" value={filter} onChange={(e) => setFilter(e.target.value)}><option value="">Every request</option>{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      <table className="lg-table">
        <thead><tr><th className="lg-th--last">Request</th><th className="lg-th--last">Assessment</th><th className="lg-th--last">Payee</th><th className="lg-th--last lg-text-right" >Amount</th><th className="lg-th--last">Account</th><th className="lg-th--last">Status</th><th className="lg-th--last">AP bill</th><th className="lg-th--last"></th></tr></thead>
        <tbody>
          {rows.map((r) => <tr key={r.id}><td className="lg-td">{r.requestNumber}<div className="lg-hint">{fmtDate(r.requestedAt)} by {r.requestedBy || 'unknown'}</div></td><td className="lg-td">{r.assessmentNumber}</td><td className="lg-td">{r.payeeName}</td><td className="lg-td lg-text-right" >{fmtMoney(r.amount)}</td><td className="lg-td">{r.bankBsb} {r.bankAccount}</td><td className="lg-td">{STATUS[r.status] || r.status}</td><td className="lg-td">{r.billNumber || ''}</td>
            <td className="lg-td"><button type="button" className="lg-btn--ghost" aria-label={`Open refund request ${r.requestNumber}`} onClick={() => show(r.id)}>Open</button></td></tr>)}
          {rows.length === 0 && <tr><td className="lg-td" colSpan={8}>No refund requests{filter ? ' with that status' : ''}.</td></tr>}
        </tbody>
      </table>
      {open && (
        <div className="lg-mt-3 lg-pt-3 lg-refund-requests__panel-box-2">
          <div className="lg-fs-base lg-fw-600 lg-mb-2">{open.requestNumber}: {fmtMoney(open.amount)} to {open.payeeName} from assessment {open.assessmentNumber}</div>
          <div className="lg-fs-md lg-refund-requests__panel-box-3">
            <div>BSB {open.bankBsb}, account {open.bankAccount}, in the name of {open.bankAccountName}</div>
            {open.reason && <div>Reason: {open.reason}</div>}
            <div>Raised {fmtDate(open.requestedAt)} by {open.requestedBy || 'unknown'}</div>
            {open.verifiedAt && <div>Verified {fmtDate(open.verifiedAt)} by {open.verifiedBy}: {METHOD[open.verificationMethod] || open.verificationMethod}{open.verificationNote ? `, ${open.verificationNote}` : ''}</div>}
            {open.approvedAt && <div>Approved {fmtDate(open.approvedAt)} by {open.approvedBy}; AP bill {open.billNumber}</div>}
            {open.declinedAt && <div>Declined {fmtDate(open.declinedAt)} by {open.declinedBy}: {open.declineReason}</div>}
          </div>
          {open.status === 'requested' && (
            <div className="lg-flex lg-gap-3 lg-wrap lg-items-end lg-mt-3">
              <label className="lg-label">How the bank details were confirmed<select className="lg-input" value={method} onChange={(e) => setMethod(e.target.value)}>{Object.entries(METHOD).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
              <label className="lg-label">Note<input className="lg-input" value={note} onChange={(e) => setNote(e.target.value)} /></label>
              <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.verifyRefundRequest(open.id, { method, note }), () => `${open.requestNumber} verified. It now waits for approval.`)}>Mark verified</button>
            </div>
          )}
          {open.status === 'verified' && canApprove && (
            <div className="lg-mt-3"><button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.approveRefundRequest(open.id), (r) => `${open.requestNumber} approved. AP bill ${r.billNumber} raised and the refund posted to the rates ledger.`)}>Approve and raise the AP bill</button></div>
          )}
          {open.status === 'verified' && !canApprove && <div className="lg-hint lg-mt-3" >Approving needs the Financials edit permission as well as rates refunds.</div>}
          {['requested', 'verified'].includes(open.status) && (
            <div className="lg-flex lg-gap-3 lg-wrap lg-items-end lg-mt-3">
              <label className="lg-label">Reason for declining<input className="lg-input" value={why} onChange={(e) => setWhy(e.target.value)} /></label>
              <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.declineRefundRequest(open.id, { reason: why }), () => `${open.requestNumber} declined.`)}>Decline</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
