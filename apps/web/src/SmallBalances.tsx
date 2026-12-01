import { useEffect, useState } from 'react';
import { api } from './api';
import { fmtDate, fmtMoney } from './ui';
import './styles/screens/batch5.css';

/* =============================================================================
 * SMALL BALANCE WRITE-OFFS AND PREPAID RATES (M06 WP01.29)
 *
 * Propose a batch of small balances; somebody else with the write-off
 * permission approves it. And post the credit balances held for ratepayers to
 * the rates received in advance liability.
 * ========================================================================== */
export function SmallBalancesPanel({ canWriteoff, canGl }: { canWriteoff: boolean; canGl: boolean }) {
  const [batches, setBatches] = useState<any[]>([]);
  const [lines, setLines] = useState<{ id: string; rows: any[] } | null>(null);
  const [threshold, setThreshold] = useState('5');
  const [reason, setReason] = useState('');
  const [why, setWhy] = useState('');
  const [pre, setPre] = useState<any>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async () => { try { setBatches(await api.smallBalanceBatches()); setPre(await api.prepaidRates()); } catch (e: any) { setErr(e.message || String(e)); } };
  useEffect(() => { load(); }, []);
  const act = async (fn: () => Promise<any>, ok: (r: any) => string) => { setBusy(true); setErr(null); setMsg(null); try { const r = await fn(); setMsg(ok(r)); setLines(null); await load(); } catch (e: any) { setErr(e.message || String(e)); } finally { setBusy(false); } };
  return (
    <div className="lg-p-4 lg-mt-5 lg-small-balances__small-balances-panel-box">
      <h3 className="lg-fs-lg lg-text-brand lg-small-balances__small-balances-panel-heading">Small balance write-offs</h3>
      <div className="lg-hint lg-mb-3">Propose a batch of every assessment owing no more than a threshold. Somebody else with the write-off permission approves it; approval writes off each balance that is still what it was when proposed and leaves out any that has moved.</div>
      {msg && <div role="status" className="lg-mb-2 lg-fs-md">{msg}</div>}
      {err && <div className="lg-err" role="alert">{err}</div>}
      {canWriteoff && (
        <div className="lg-flex lg-gap-3 lg-wrap lg-items-end lg-mb-3">
          <label className="lg-label">Threshold ($, up to 100)<input className="lg-input" inputMode="decimal" value={threshold} onChange={(e) => setThreshold(e.target.value)} /></label>
          <label className="lg-label">Reason<input className="lg-input" value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.proposeSmallBalances({ threshold: Number(threshold), reason }), (r) => `${r.batchNumber} proposed: ${r.assessments} assessments, ${fmtMoney(r.total)}. It now waits for approval by somebody else.`)}>Propose a batch</button>
        </div>
      )}
      <table className="lg-table">
        <thead><tr><th className="lg-th--last">Batch</th><th className="lg-th--last lg-text-right">Threshold</th><th className="lg-th--last lg-text-right">Assessments</th><th className="lg-th--last lg-text-right">Total</th><th className="lg-th--last">Status</th><th className="lg-th--last"></th></tr></thead>
        <tbody>
          {batches.map((b) => <tr key={b.id}><td className="lg-td">{b.batchNumber}<div className="lg-hint">{fmtDate(b.proposedAt)} by {b.proposedBy || 'unknown'}</div></td><td className="lg-td lg-text-right">{fmtMoney(b.threshold)}</td><td className="lg-td lg-text-right">{b.assessments}</td><td className="lg-td lg-text-right">{fmtMoney(b.total)}</td>
            <td className="lg-td">{b.status === 'approved' ? `Approved by ${b.approvedBy}: ${b.writtenOff} written off, ${fmtMoney(b.writtenTotal)}` : b.status === 'declined' ? `Declined: ${b.declineReason}` : 'Waiting for approval'}</td>
            <td className="lg-td lg-nowrap"><button type="button" className="lg-btn--ghost" aria-label={`Show the assessments in ${b.batchNumber}`} onClick={async () => { try { setLines({ id: b.id, rows: await api.smallBalanceLines(b.id) }); } catch (e: any) { setErr(e.message || String(e)); } }}>Assessments</button>
              {canWriteoff && b.status === 'proposed' && <> <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.approveSmallBalances(b.id), (r) => `${r.writtenOff} written off, ${fmtMoney(r.writtenTotal)}${r.skipped ? `; ${r.skipped} left because the balance moved` : ''}.`)}>Approve</button> <input className="lg-input lg-small-balances__small-balances-panel-input" aria-label={`Reason for declining ${b.batchNumber}`} placeholder="Reason" value={why} onChange={(e) => setWhy(e.target.value)} /> <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.declineSmallBalances(b.id, { reason: why }), () => 'Declined.')}>Decline</button></>}</td></tr>)}
          {batches.length === 0 && <tr><td className="lg-td" colSpan={6}>No small balance batches yet.</td></tr>}
        </tbody>
      </table>
      {lines && (
        <table className="lg-table lg-mt-2">
          <thead><tr><th className="lg-th--last">Assessment</th><th className="lg-th--last">Address</th><th className="lg-th--last lg-text-right">Balance</th><th className="lg-th--last">Outcome</th></tr></thead>
          <tbody>{lines.rows.map((l) => <tr key={l.assessmentId}><td className="lg-td">{l.assessmentNumber}</td><td className="lg-td">{l.address}</td><td className="lg-td lg-text-right">{fmtMoney(l.balance)}</td><td className="lg-td">{l.writtenOff ? 'Written off' : l.skippedReason || 'Waiting'}</td></tr>)}</tbody>
        </table>
      )}
      {pre && (
        <div className="lg-mt-5">
          <div className="lg-fs-md lg-fw-600">Prepaid rates</div>
          <div className="lg-hint lg-small-balances__small-balances-panel-box-2">{pre.assessments} assessments hold {fmtMoney(pre.creditBalances)} in credit. Posting moves that total out of the rates debtors control into {pre.rule?.cr || 'the prepaid liability (set the prepaid posting rule first)'}, reversing the last posting, so the ledger shows money held for ratepayers as a liability.</div>
          {canGl && <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.postPrepaidRates(), (r) => `Prepaid rates of ${fmtMoney(r.amount)} posted as at ${r.asAt}${r.journalNumber ? ` (journal ${r.journalNumber})` : ''}${r.reversedJournal ? `; the previous posting was reversed by ${r.reversedJournal}` : ''}.`)}>Post prepaid rates</button>}
          {pre.history.length > 0 && <div className="lg-hint lg-mt-2">Last posted {fmtDate(pre.history[0].asAt)}: {fmtMoney(pre.history[0].amount)}{pre.history[0].postedBy ? ` by ${pre.history[0].postedBy}` : ''}.</div>}
        </div>
      )}
    </div>
  );
}
