import { printSessionReport } from './CounterReceipting';
import { IntegrationPointer } from './IntegrationPointer';
import { useEffect, useState } from 'react';
import { api, auth } from './api';
import { chargeOnPinPad, useEftpos } from './Eftpos';
import { fmtMoney } from './ui';
import { DateInput } from './DateInput';
import './styles/screens/batch3.css';

/* =============================================================================
 * RECEIVABLES, CASHIERING AND DIRECT DEBIT SCREENS (M08)
 *
 *   CashierPanel           one-step cashier: my session, close-off by tender,
 *                          split receipts, end of day, counters (WP07.06 to .08)
 *   ReceiptApplyPanel      apply an unallocated receipt later; take an
 *                          allocation back with a reason (WP07.03)
 *   DebtorReportsPanel     debtor trial balance, balances by type with
 *                          infringements, write-offs (WP07.09, WP07.10)
 *   InvoiceTemplatesPanel  groups with their wording and terms; templates of
 *                          fee lines (WP07.11)
 *   DirectDebitPanel       calculated plans, runs and the ABA file (WP07.14)
 *   ArSettingsPanel        the invoicing threshold (WP07.01)
 * ========================================================================== */
const today = () => new Date().toISOString().slice(0, 10);
const TENDERS: Array<[string, string]> = [['cash', 'Cash'], ['cheque', 'Cheque'], ['eftpos', 'EFTPOS'], ['card', 'Card'], ['money_order', 'Money order'], ['other', 'Other']];

function useAct(load: () => Promise<void>) {
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const act = async (fn: () => Promise<any>, ok: (r: any) => string) => {
    setBusy(true); setErr(null); setMsg(null);
    try { const r = await fn(); setMsg(ok(r)); await load(); return r; } catch (e: any) { setErr(e.message || String(e)); return null; } finally { setBusy(false); }
  };
  const banner = <>{msg && <div role="status" className="lg-mb-2 lg-fs-md">{msg}</div>}{err && <div className="lg-err" role="alert">{err}</div>}</>;
  return { act, busy, banner, setErr };
}

/* ---- The cashier ------------------------------------------------------------ */
export function CashierPanel({ canEdit, canConfig }: { canEdit: boolean; canConfig: boolean }) {
  const [sess, setSess] = useState<any>(null);
  const [counted, setCounted] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const [closed, setClosed] = useState<any>(null);
  const [date, setDate] = useState(today());
  const [eod, setEod] = useState<any>(null);
  const [sessions, setSessions] = useState<any[]>([]);
  const [locs, setLocs] = useState<any[]>([]);
  const [users, setUsers] = useState<any[]>([]);
  const [newLoc, setNewLoc] = useState({ code: '', name: '' });
  const [assign, setAssign] = useState({ userId: '', locationId: '' });
  const [debtors, setDebtors] = useState<any[]>([]);
  const [split, setSplit] = useState<any>({ tenderType: 'cash', tendered: '', lines: [{ kind: 'rates', ref: '', amount: '' }, { kind: 'ar', debtorId: '', amount: '' }] });
  const eft = useEftpos();
  const [pinPad, setPinPad] = useState('');
  const [pinMsg, setPinMsg] = useState<string | null>(null);
  const load = async () => {
    setSess(await api.cashierSession().catch(() => null));
    setEod(await api.cashierEndOfDay(date).catch(() => null));
    setSessions(await api.cashierSessions(date).catch(() => []));
    setLocs(await api.cashierLocations().catch(() => []));
  };
  const { act, busy, banner, setErr } = useAct(load);
  useEffect(() => { load(); api.arDebtors().then(setDebtors).catch(() => undefined); if (canConfig) auth.users().then(setUsers).catch(() => undefined); }, [date]);
  const tenders = sess?.open ? Object.keys(sess.byTender || {}) : [];
  const doSplit = async () => {
    const lines: any[] = [];
    for (const l of split.lines) {
      if (!Number(l.amount)) continue;
      if (l.kind === 'rates') {
        const found = await api.assessments({ assessment_number: l.ref.trim() }).catch(() => null);
        const row = (found?.rows || []).find((r: any) => String(r.assessment_number ?? r.assessmentNumber) === l.ref.trim());
        if (!row) { setErr(`Assessment ${l.ref} is not on the register.`); return; }
        lines.push({ kind: 'rates', assessmentId: row.id, amount: Number(l.amount) });
      } else lines.push({ kind: 'ar', debtorId: l.debtorId, invoiceId: l.invoiceId || undefined, amount: Number(l.amount) });
    }
    if (split.tenderType === 'eftpos' && pinPad) {
      const total = Math.round(lines.reduce((a, l) => a + l.amount, 0) * 100) / 100;
      try {
        const t = await chargeOnPinPad(pinPad, total, setPinMsg);
        if (t.status !== 'approved') { setPinMsg(null); setErr(t.status === 'declined' ? `The bank declined the card: ${t.responseText || 'declined'}. Nothing was receipted.` : t.status === 'unknown' ? (t.lastError || 'The outcome is not known. Check the PIN pad before charging again.') : `${t.lastError || t.responseText || t.status}. Nothing was receipted.`); return; }
        setPinMsg(`Approved: ${[t.cardType, t.panMasked].filter(Boolean).join(' ')}, auth ${t.authCode || ''}. Writing the receipt…`);
        const r2 = await act(() => api.cashierSplit({ tenderType: 'eftpos', eftposTransactionId: t.id, lines }), (x) => `Approved on the PIN pad and receipted ${x.receipts.map((y: any) => y.receiptNumber).join(' and ')} for ${fmtMoney(x.total)}.`);
        setPinMsg(null);
        if (r2) setSplit({ tenderType: split.tenderType, tendered: '', lines: [{ kind: 'rates', ref: '', amount: '' }, { kind: 'ar', debtorId: '', amount: '' }] });
      } catch (e: any) { setPinMsg(null); setErr(e.message); }
      return;
    }
    const r = await act(() => api.cashierSplit({ tenderType: split.tenderType, tendered: split.tendered === '' ? undefined : Number(split.tendered), lines }),
      (x) => `Receipted ${x.receipts.map((y: any) => y.receiptNumber).join(' and ')} for ${fmtMoney(x.total)}${x.change ? `; change ${fmtMoney(x.change)}` : ''}.`);
    if (r) setSplit({ tenderType: split.tenderType, tendered: '', lines: [{ kind: 'rates', ref: '', amount: '' }, { kind: 'ar', debtorId: '', amount: '' }] });
  };
  return (
    <div>
      {banner}
      <div className="lg-receivables-extras__cashier-panel-box-box">
        <h3 className="lg-receivables-extras__cashier-panel-h3">My session</h3>
        <div className="lg-hint lg-mb-2" >There is no start of day. Your first counter receipt opens your session at your counter, and every counter receipt you take in rates, receivables or payments is counted in it. Close off once, with what you counted.</div>
        {!sess?.open ? <div className="lg-fs-md">No session is open. Take a counter receipt to start one.</div> : <>
          <div className="lg-fs-md lg-mb-2">Open at {sess.location} since {new Date(sess.openedAt).toLocaleTimeString('en-AU')}: {sess.receipts} receipts, {fmtMoney(sess.total)}.</div>
          <table className="lg-table"><thead><tr><th className="lg-th--last">Tender</th><th className="lg-th--last lg-text-right" >Receipts say</th><th className="lg-th--last lg-text-right" >Counted</th></tr></thead>
            <tbody>{(tenders.length ? tenders : ['cash']).map((t) => <tr key={t}><td className="lg-td">{TENDERS.find(([k]) => k === t)?.[1] || t}</td><td className="lg-td lg-text-right" >{fmtMoney(sess.byTender?.[t] || 0)}</td>
              <td className="lg-td lg-text-right" ><input aria-label={`${t} counted`} className="lg-input lg-text-right lg-receivables-extras__cashier-panel-w-120" inputMode="decimal" value={counted[t] ?? ''} onChange={(e) => setCounted({ ...counted, [t]: e.target.value })} /></td></tr>)}</tbody></table>
          <div className="lg-hint lg-mt-1" >By type: {Object.entries(sess.byType || {}).map(([k, v]) => `${k} ${fmtMoney(v)}`).join(', ') || 'none yet'}.</div>
          {canEdit && <div className="lg-flex lg-gap-2 lg-items-end lg-mt-2 lg-wrap">
            <label className="lg-label lg-flex-1 lg-receivables-extras__label-i1">If the count differs, why<input className="lg-input" value={note} onChange={(e) => setNote(e.target.value)} /></label>
            <button type="button" className="lg-btn" disabled={busy} onClick={async () => { const r = await act(() => api.cashierClose({ counted, note }), (x) => `Closed off. ${x.variance ? `${x.variance > 0 ? 'Over' : 'Short'} by ${fmtMoney(Math.abs(x.variance))}.` : 'The count agrees.'}`); if (r) { setClosed(r); setCounted({}); setNote(''); } }}>Close off</button>
          </div>}
        </>}
        {closed && <div className="lg-fs-md lg-mt-2">Last close-off: {closed.lines.map((l: any) => `${l.tender} expected ${fmtMoney(l.expected)}, counted ${fmtMoney(l.counted)}`).join('; ')}. <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => printSessionReport(closed.id).catch((e: any) => setErr(String(e?.message || e)))}>Print the close-off report</button></div>}
      </div>

      {canEdit && <div className="lg-receivables-extras__cashier-panel-box-box">
        <h3 className="lg-receivables-extras__cashier-panel-h3">One payment, several receipts</h3>
        <div className="lg-hint lg-mb-2" >A customer paying rates and an invoice in one tender gets a receipt in each, tied together. Everything is checked before anything is receipted.</div>
        <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
          <label className="lg-label">Paid by<select className="lg-input" value={split.tenderType} onChange={(e) => setSplit({ ...split, tenderType: e.target.value })}>{TENDERS.filter(([k]) => ['cash', 'cheque', 'eftpos', 'money_order'].includes(k)).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          <label className="lg-label">Tendered<input className="lg-input lg-receivables-extras__cashier-panel-w-110" inputMode="decimal" value={split.tendered} onChange={(e) => setSplit({ ...split, tendered: e.target.value })} /></label>
          {split.tenderType === 'eftpos' && eft.enabled && eft.terminals.length > 0 && <label className="lg-label">PIN pad<select className="lg-input" value={pinPad} onChange={(e) => setPinPad(e.target.value)}><option value="">Keyed on a separate terminal</option>{eft.terminals.map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>}
        </div>
        {split.tenderType === 'eftpos' && pinPad && <div className="lg-hint lg-mt-1" >The total is sent to the PIN pad; the receipts are written only when the bank approves, and one thing paid is enough.</div>}
        {pinMsg && <div role="status" className="lg-fs-md lg-mt-2 lg-fw-600">{pinMsg}</div>}
        {split.lines.map((l: any, i: number) => {
          const set = (patch: any) => setSplit({ ...split, lines: split.lines.map((x: any, j: number) => j === i ? { ...x, ...patch } : x) });
          return <div key={i} className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mt-2">
            <label className="lg-label">Paying<select className="lg-input" value={l.kind} onChange={(e) => set({ kind: e.target.value })}><option value="rates">Rates</option><option value="ar">A debtor's account</option></select></label>
            {l.kind === 'rates'
              ? <label className="lg-label">Assessment number<input className="lg-input" value={l.ref || ''} onChange={(e) => set({ ref: e.target.value })} /></label>
              : <label className="lg-label">Debtor<select className="lg-input" value={l.debtorId || ''} onChange={(e) => set({ debtorId: e.target.value })}><option value="">Choose…</option>{debtors.map((d) => <option key={d.id} value={d.id}>{d.debtorNumber} {d.name}</option>)}</select></label>}
            <label className="lg-label">Amount<input className="lg-input lg-receivables-extras__cashier-panel-w-110" inputMode="decimal" value={l.amount} onChange={(e) => set({ amount: e.target.value })} /></label>
          </div>;
        })}
        <div className="lg-flex lg-gap-2 lg-mt-2">
          <button type="button" className="lg-btn--ghost" onClick={() => setSplit({ ...split, lines: [...split.lines, { kind: 'ar', debtorId: '', amount: '' }] })}>Add a line</button>
          <button type="button" className="lg-btn" disabled={busy} onClick={doSplit}>Receipt</button>
        </div>
      </div>}

      <div className="lg-receivables-extras__cashier-panel-box-box">
        <h3 className="lg-receivables-extras__cashier-panel-h3">End of day</h3>
        <label className="lg-label">Day<DateInput type="date" className="lg-input" value={date} onChange={(e) => setDate(e.target.value)} /></label>
        {eod && <table className="lg-table lg-mt-2" ><thead><tr><th className="lg-th--last">Location</th><th className="lg-th--last">Type</th><th className="lg-th--last">Tender</th><th className="lg-th--last lg-text-right" >Receipts</th><th className="lg-th--last lg-text-right" >Amount</th></tr></thead>
          <tbody>{eod.rows.map((r: any, i: number) => <tr key={i}><td className="lg-td">{r.location}</td><td className="lg-td">{r.type}</td><td className="lg-td">{r.tender}</td><td className="lg-td lg-text-right" >{r.receipts}</td><td className="lg-td lg-text-right" >{fmtMoney(r.amount)}</td></tr>)}
            <tr><td className="lg-td lg-fw-700" colSpan={4}>Total</td><td className="lg-td lg-text-right lg-fw-700" >{fmtMoney(eod.total)}</td></tr></tbody></table>}
        <div className="lg-fs-md lg-mt-3 lg-fw-600">Sessions</div>
        <table className="lg-table"><thead><tr><th className="lg-th--last">Cashier</th><th className="lg-th--last">Counter</th><th className="lg-th--last">Status</th><th className="lg-th--last lg-text-right" >Difference</th><th className="lg-th--last">Note</th><th className="lg-th--last"><span className="lg-sr-only">Report</span></th></tr></thead>
          <tbody>{sessions.map((x) => <tr key={x.id}><td className="lg-td">{x.cashier}</td><td className="lg-td">{x.location}</td><td className="lg-td">{x.status}</td><td className="lg-td lg-text-right" >{x.variance == null ? '' : fmtMoney(x.variance)}</td><td className="lg-td">{x.closeNote || ''}</td>
            {/* Build 58 (Changes v18): the close-off report for each session, printed. */}
            <td className="lg-td"><button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => printSessionReport(x.id).catch((e: any) => setErr(String(e?.message || e)))}>Close-off report</button></td></tr>)}</tbody></table>
      </div>

      {canConfig && <IntegrationPointer integration="eftpos" name="The EFTPOS terminals (Linkly)" />}
      {canConfig && <div className="lg-receivables-extras__cashier-panel-box-box">
        <h3 className="lg-receivables-extras__cashier-panel-h3">Counters</h3>
        <div className="lg-fs-md">{locs.map((l) => `${l.code} ${l.name}`).join(', ')}</div>
        <div className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mt-2">
          <label className="lg-label">Code<input className="lg-input lg-receivables-extras__cashier-panel-w-90" value={newLoc.code} onChange={(e) => setNewLoc({ ...newLoc, code: e.target.value })} /></label>
          <label className="lg-label">Name<input className="lg-input" value={newLoc.name} onChange={(e) => setNewLoc({ ...newLoc, name: e.target.value })} /></label>
          <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.saveCashierLocation(newLoc), () => `${newLoc.name} added.`)}>Add counter</button>
          <label className="lg-label">Officer<select className="lg-input" value={assign.userId} onChange={(e) => setAssign({ ...assign, userId: e.target.value })}><option value="">Choose…</option>{users.map((u) => <option key={u.id} value={u.id}>{u.displayName || u.username}</option>)}</select></label>
          <label className="lg-label">Counter<select className="lg-input" value={assign.locationId} onChange={(e) => setAssign({ ...assign, locationId: e.target.value })}><option value="">Choose…</option>{locs.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
          <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.cashierAssign(assign), () => 'Assigned.')}>Assign</button>
        </div>
      </div>}
    </div>
  );
}

/* ---- Apply and reallocate receipts -------------------------------------------- */
export function ReceiptApplyPanel({ canEdit }: { canEdit: boolean }) {
  const [debtors, setDebtors] = useState<any[]>([]);
  const [debtorId, setDebtorId] = useState('');
  const [debtor, setDebtor] = useState<any>(null);
  const [rcpt, setRcpt] = useState<any>(null);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [back, setBack] = useState<{ id: string; why: string } | null>(null);
  const load = async () => { if (debtorId) setDebtor(await api.arDebtor(debtorId)); if (rcpt) setRcpt(await api.arReceiptAllocations(rcpt.id)); };
  const { act, busy, banner } = useAct(load);
  useEffect(() => { api.arDebtors().then(setDebtors).catch(() => undefined); }, []);
  useEffect(() => { setRcpt(null); setDebtor(null); if (debtorId) api.arDebtor(debtorId).then(setDebtor).catch(() => undefined); }, [debtorId]);
  const receipts = (debtor?.transactions || []).filter((t: any) => t.txnType === 'receipt');
  return (
    <div className="lg-receivables-extras__cashier-panel-box-box">
      {banner}
      <h3 className="lg-receivables-extras__cashier-panel-h3">Apply a receipt later, or take an allocation back</h3>
      <label className="lg-label lg-receivables-extras__receipt-apply-panel-max-w-420">Debtor<select className="lg-input" value={debtorId} onChange={(e) => setDebtorId(e.target.value)}><option value="">Choose…</option>{debtors.map((d) => <option key={d.id} value={d.id}>{d.debtorNumber} {d.name}</option>)}</select></label>
      {debtor && <table className="lg-table lg-mt-2" ><thead><tr><th className="lg-th--last">Date</th><th className="lg-th--last">Reference</th><th className="lg-th--last lg-text-right" >Amount</th><th className="lg-th--last lg-text-right" >Unallocated</th><th className="lg-th--last"></th></tr></thead>
        <tbody>{receipts.map((t: any) => <tr key={t.id}><td className="lg-td">{String(t.txnDate).slice(0, 10)}</td><td className="lg-td">{t.reference}</td><td className="lg-td lg-text-right" >{fmtMoney(-t.amount)}</td><td className="lg-td lg-text-right" >{fmtMoney(t.unallocated || 0)}</td>
          <td className="lg-td"><button type="button" className="lg-btn--ghost" onClick={async () => setRcpt(await api.arReceiptAllocations(t.id))}>Open</button></td></tr>)}</tbody></table>}
      {rcpt && <div className="lg-mt-3 lg-fs-md">
        <div>{fmtMoney(rcpt.amount)} received; {fmtMoney(rcpt.unallocated)} not yet applied.</div>
        <div className="lg-fw-600 lg-mt-2">Applied to</div>
        {rcpt.allocations.map((a: any) => <div key={a.id} className="lg-flex lg-gap-2 lg-items-center lg-mt-1">
          <span>{a.invoiceNumber}: {fmtMoney(a.amount)}{a.reversedAt ? ` (taken back: ${a.reversalReason})` : ''}</span>
          {canEdit && !a.reversedAt && back?.id !== a.id && <button type="button" className="lg-btn--ghost" onClick={() => setBack({ id: a.id, why: '' })}>Take back</button>}
          {canEdit && back?.id === a.id && <>
            <input aria-label="Why the allocation is being taken back" placeholder="Why" className="lg-input lg-receivables-extras__receipt-apply-panel-w-240" value={back?.why || ""} onChange={(e) => setBack({ id: a.id, why: e.target.value })} />
            <button type="button" className="lg-btn--ghost" disabled={busy} onClick={async () => { const r = await act(() => api.arReverseAllocation(a.id, back?.why || ""), () => 'Taken back; the money is unallocated on the receipt.'); if (r) setBack(null); }}>Confirm</button>
          </>}
        </div>)}
        {canEdit && Number(rcpt.unallocated) > 0 && <>
          <div className="lg-fw-600 lg-mt-2">Apply to open invoices</div>
          {rcpt.openInvoices.map((i: any) => <div key={i.id} className="lg-flex lg-gap-2 lg-items-center lg-mt-1">
            <span className="lg-receivables-extras__span-i2">{i.invoiceNumber} owing {fmtMoney(i.balance)}</span>
            <input aria-label={`Apply to ${i.invoiceNumber}`} className="lg-input lg-receivables-extras__cashier-panel-w-110" inputMode="decimal" value={amounts[i.id] || ''} onChange={(e) => setAmounts({ ...amounts, [i.id]: e.target.value })} />
          </div>)}
          <button type="button" className="lg-btn lg-mt-2" disabled={busy} onClick={async () => { const r = await act(() => api.arApplyReceipt(rcpt.id, Object.entries(amounts).filter(([, v]) => Number(v) > 0).map(([invoiceId, v]) => ({ invoiceId, amount: Number(v) }))), (x) => `Applied ${fmtMoney(x.applied)}.`); if (r) setAmounts({}); }}>Apply</button>
        </>}
      </div>}
    </div>
  );
}

/* ---- Debtor reports ---------------------------------------------------------- */
export function DebtorReportsPanel() {
  const fy = (() => { const n = new Date(); const y = n.getMonth() >= 6 ? n.getFullYear() : n.getFullYear() - 1; return `${y}-07-01`; })();
  const [from, setFrom] = useState(fy);
  const [to, setTo] = useState(today());
  const [tb, setTb] = useState<any>(null);
  const [bt, setBt] = useState<any>(null);
  const [wo, setWo] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const run = async () => { try { setErr(null); setTb(await api.arTrialBalance(from, to)); setBt(await api.arBalancesByType(to)); setWo(await api.arWriteOffsReport(from, to)); } catch (e: any) { setErr(e.message || String(e)); } };
  useEffect(() => { run(); }, []);
  const num = (v: any) => <td className="lg-td lg-text-right" >{fmtMoney(v || 0)}</td>;
  return (
    <div className="lg-receivables-extras__cashier-panel-box-box">
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
        <label className="lg-label">From<DateInput type="date" className="lg-input" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="lg-label">To<DateInput type="date" className="lg-input" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <button type="button" className="lg-btn" onClick={run}>Run</button>
      </div>
      {tb && <><h3 className="lg-mt-4 lg-receivables-extras__cashier-panel-h3">Debtors trial balance</h3>
        <table className="lg-table"><thead><tr>{['Debtor', 'Opening', 'Invoiced', 'Received', 'Credited', 'Written off', 'Other', 'Closing'].map((h, i) => <th key={h} className={`lg-th--last ${(i) ? 'lg-receivables-extras__th-i3--v1a' : 'lg-receivables-extras__th-i3--v1b'}`}>{h}</th>)}</tr></thead>
          <tbody>{(tb.rows || []).map((r: any) => <tr key={r.debtorNumber}><td className="lg-td">{r.debtorNumber} {r.name}</td>{num(r.opening)}{num(r.invoiced)}{num(r.received)}{num(r.credited)}{num(r.writtenOff)}{num(r.other)}{num(r.closing)}</tr>)}
            {tb.totals && <tr><td className="lg-td lg-fw-700" >Total</td>{num(tb.totals.opening)}{num(tb.totals.invoiced)}{num(tb.totals.received)}{num(tb.totals.credited)}{num(tb.totals.writtenOff)}{num(tb.totals.other)}{num(tb.totals.closing)}</tr>}</tbody></table>
        {tb.control != null && <div className="lg-hint lg-mt-1" >Debtors control account at {to}: {fmtMoney(tb.control)}.</div>}</>}
      {bt && <><h3 className="lg-mt-4 lg-receivables-extras__cashier-panel-h3">Balances by type and age at {bt.asAt}</h3>
        <table className="lg-table"><thead><tr>{['Type', 'Debtors', 'Current', '1 to 30', '31 to 60', '61 to 90', 'Over 90', 'Total'].map((h, i) => <th key={h} className={`lg-th--last ${(i) ? 'lg-receivables-extras__th-i4--v1a' : 'lg-receivables-extras__th-i4--v1b'}`}>{h}</th>)}</tr></thead>
          <tbody>{bt.rows.map((r: any) => <tr key={r.type}><td className="lg-td">{r.type}</td><td className="lg-td lg-text-right" >{r.debtors}</td>{num(r.current)}{num(r.d30)}{num(r.d60)}{num(r.d90)}{num(r.d90plus)}{num(r.total)}</tr>)}</tbody></table></>}
      {wo && <><h3 className="lg-mt-4 lg-receivables-extras__cashier-panel-h3">Write-offs</h3>
        <table className="lg-table"><thead><tr>{['Source', 'Date', 'Reference', 'Debtor', 'Amount', 'Reason'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{wo.rows.map((r: any, i: number) => <tr key={i}><td className="lg-td">{r.source}</td><td className="lg-td">{String(r.date).slice(0, 10)}</td><td className="lg-td">{r.reference}</td><td className="lg-td">{r.name}</td>{num(r.amount)}<td className="lg-td">{r.reason || ''}</td></tr>)}</tbody></table>
        <div className="lg-hint lg-mt-1" >General debtors {fmtMoney(wo.totals.generalDebtors)}; infringements withdrawn {fmtMoney(wo.totals.infringements)}.</div></>}
    </div>
  );
}

/* ---- Groups and templates ---------------------------------------------------- */
export function InvoiceTemplatesPanel({ canEdit }: { canEdit: boolean }) {
  const [groups, setGroups] = useState<any[]>([]);
  const [tpls, setTpls] = useState<any[]>([]);
  const [fees, setFees] = useState<any[]>([]);
  const [g, setG] = useState<any>({ code: '', name: '', headerText: '', footerText: '', termsDays: '' });
  const [t, setT] = useState<any>({ name: '', groupId: '', description: '', lines: [{ feeId: '', description: '', quantity: '1', unitPrice: '' }] });
  const load = async () => { setGroups(await api.arInvoiceGroups()); setTpls(await api.arInvoiceTemplates()); };
  const { act, busy, banner } = useAct(load);
  useEffect(() => { load().catch(() => undefined); api.fees({ activeOnly: 'true' }).then(setFees).catch(() => undefined); }, []);
  return (
    <div className="lg-receivables-extras__cashier-panel-box-box">
      {banner}
      <h3 className="lg-receivables-extras__cashier-panel-h3">Groups</h3>
      <div className="lg-hint lg-mb-2" >Each group's wording is printed above and below the lines of its invoices, and its payment terms set the due date.</div>
      <table className="lg-table"><thead><tr><th className="lg-th--last">Code</th><th className="lg-th--last">Group</th><th className="lg-th--last lg-text-right" >Terms</th><th className="lg-th--last lg-text-right" >Templates</th></tr></thead>
        <tbody>{groups.map((x) => <tr key={x.id}><td className="lg-td">{x.code}</td><td className="lg-td">{x.name}</td><td className="lg-td lg-text-right" >{x.termsDays == null ? 'Debtor\'s' : `${x.termsDays} days`}</td><td className="lg-td lg-text-right" >{x.templates}</td></tr>)}</tbody></table>
      {canEdit && <div className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mt-2">
        <label className="lg-label">Code<input className="lg-input lg-receivables-extras__cashier-panel-w-90" value={g.code} onChange={(e) => setG({ ...g, code: e.target.value })} /></label>
        <label className="lg-label">Name<input className="lg-input" value={g.name} onChange={(e) => setG({ ...g, name: e.target.value })} /></label>
        <label className="lg-label">Terms (days)<input className="lg-input lg-receivables-extras__invoice-templates-panel-w-80" inputMode="numeric" value={g.termsDays} onChange={(e) => setG({ ...g, termsDays: e.target.value })} /></label>
        <label className="lg-label lg-flex-1 lg-receivables-extras__label-i5">Wording above the lines<input className="lg-input" value={g.headerText} onChange={(e) => setG({ ...g, headerText: e.target.value })} /></label>
        <label className="lg-label lg-flex-1 lg-receivables-extras__label-i5">Wording below<input className="lg-input" value={g.footerText} onChange={(e) => setG({ ...g, footerText: e.target.value })} /></label>
        <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.saveArInvoiceGroup(g), () => `${g.name} saved.`)}>Add group</button>
      </div>}
      <h3 className="lg-mt-4 lg-receivables-extras__cashier-panel-h3">Templates</h3>
      <table className="lg-table"><thead><tr><th className="lg-th--last">Template</th><th className="lg-th--last">Group</th><th className="lg-th--last lg-text-right" >Lines</th></tr></thead>
        <tbody>{tpls.map((x) => <tr key={x.id}><td className="lg-td">{x.name}</td><td className="lg-td">{x.group || ''}</td><td className="lg-td lg-text-right" >{(x.lines || []).length}</td></tr>)}</tbody></table>
      {canEdit && <div className="lg-mt-2">
        <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
          <label className="lg-label">Name<input className="lg-input" value={t.name} onChange={(e) => setT({ ...t, name: e.target.value })} /></label>
          <label className="lg-label">Group<select className="lg-input" value={t.groupId} onChange={(e) => setT({ ...t, groupId: e.target.value })}><option value="">None</option>{groups.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
          <label className="lg-label lg-flex-1 lg-receivables-extras__label-i5">Invoice description<input className="lg-input" value={t.description} onChange={(e) => setT({ ...t, description: e.target.value })} /></label>
        </div>
        {t.lines.map((l: any, i: number) => {
          const set = (p: any) => setT({ ...t, lines: t.lines.map((x: any, j: number) => j === i ? { ...x, ...p } : x) });
          return <div key={i} className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mt-1">
            <label className="lg-label">Fee from the schedule<select className="lg-input" value={l.feeId} onChange={(e) => set({ feeId: e.target.value })}><option value="">A typed line</option>{fees.map((f: any) => <option key={f.id} value={f.id}>{f.name}</option>)}</select></label>
            {!l.feeId && <><label className="lg-label">Description<input className="lg-input" value={l.description} onChange={(e) => set({ description: e.target.value })} /></label>
              <label className="lg-label">Price<input className="lg-input lg-receivables-extras__invoice-templates-panel-w-100" inputMode="decimal" value={l.unitPrice} onChange={(e) => set({ unitPrice: e.target.value })} /></label></>}
            <label className="lg-label">Quantity<input className="lg-input lg-receivables-extras__invoice-templates-panel-w-70" inputMode="decimal" value={l.quantity} onChange={(e) => set({ quantity: e.target.value })} /></label>
          </div>;
        })}
        <div className="lg-flex lg-gap-2 lg-mt-2">
          <button type="button" className="lg-btn--ghost" onClick={() => setT({ ...t, lines: [...t.lines, { feeId: '', description: '', quantity: '1', unitPrice: '' }] })}>Add a line</button>
          <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.saveArInvoiceTemplate({ ...t, groupId: t.groupId || null }), () => `${t.name} saved.`)}>Save template</button>
        </div>
      </div>}
    </div>
  );
}

/* ---- Direct debit plans -------------------------------------------------------- */
export function DirectDebitPanel({ canEdit }: { canEdit: boolean }) {
  const [debtors, setDebtors] = useState<any[]>([]);
  const [plans, setPlans] = useState<any[]>([]);
  const [runs, setRuns] = useState<any[]>([]);
  const [f, setF] = useState<any>({ debtorId: '', frequency: 'fortnightly', basis: 'instalments', instalments: '6', payOffBy: '', firstDueOn: today(), paymentMethod: 'direct_debit', accountName: '', bsb: '', accountNumber: '', authorityRef: '' });
  const [calc, setCalc] = useState<any>(null);
  const [asAt, setAsAt] = useState(today());
  const [preview, setPreview] = useState<any>(null);
  const load = async () => { setPlans(await api.ddPlans()); setRuns(await api.arDdRuns()); };
  const { act, busy, banner, setErr } = useAct(load);
  useEffect(() => { load().catch(() => undefined); api.arDebtors().then(setDebtors).catch(() => undefined); }, []);
  const q = () => ({ frequency: f.frequency, firstDueOn: f.firstDueOn, ...(f.basis === 'instalments' ? { instalments: f.instalments } : { payOffBy: f.payOffBy }) });
  return (
    <div>
      {banner}
      <div className="lg-receivables-extras__cashier-panel-box-box">
        <h3 className="lg-receivables-extras__cashier-panel-h3">A plan with calculated instalments</h3>
        <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
          <label className="lg-label">Debtor<select className="lg-input" value={f.debtorId} onChange={(e) => setF({ ...f, debtorId: e.target.value })}><option value="">Choose…</option>{debtors.map((d) => <option key={d.id} value={d.id}>{d.debtorNumber} {d.name}</option>)}</select></label>
          <label className="lg-label">How often<select className="lg-input" value={f.frequency} onChange={(e) => setF({ ...f, frequency: e.target.value })}><option value="weekly">Weekly</option><option value="fortnightly">Fortnightly</option><option value="monthly">Monthly</option></select></label>
          <label className="lg-label">First instalment<DateInput type="date" className="lg-input" value={f.firstDueOn} onChange={(e) => setF({ ...f, firstDueOn: e.target.value })} /></label>
          <label className="lg-label">Worked out from<select className="lg-input" value={f.basis} onChange={(e) => setF({ ...f, basis: e.target.value })}><option value="instalments">Number of instalments</option><option value="payOffBy">Pay off by date</option></select></label>
          {f.basis === 'instalments'
            ? <label className="lg-label">Instalments<input className="lg-input lg-receivables-extras__invoice-templates-panel-w-80" inputMode="numeric" value={f.instalments} onChange={(e) => setF({ ...f, instalments: e.target.value })} /></label>
            : <label className="lg-label">Paid off by<DateInput type="date" className="lg-input" value={f.payOffBy} onChange={(e) => setF({ ...f, payOffBy: e.target.value })} /></label>}
          <button type="button" className="lg-btn--ghost" onClick={async () => { if (!f.debtorId) { setErr('Choose the debtor first.'); return; } try { setErr(null); setCalc(await api.ddCalculate(f.debtorId, q())); } catch (e: any) { setErr(e.message); } }}>Calculate</button>
        </div>
        {calc && <div className="lg-fs-md lg-mt-2">{fmtMoney(calc.owing)} over {calc.instalments} instalments of {fmtMoney(calc.instalmentAmount)}{calc.lastAmount !== calc.instalmentAmount ? ` (last ${fmtMoney(calc.lastAmount)})` : ''}, paid off on {calc.payOffOn}.</div>}
        {canEdit && calc && <div className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mt-2">
          <label className="lg-label">Paid by<select className="lg-input" value={f.paymentMethod} onChange={(e) => setF({ ...f, paymentMethod: e.target.value })}><option value="direct_debit">Direct debit</option><option value="manual">The debtor pays each instalment</option></select></label>
          {f.paymentMethod === 'direct_debit' && <>
            <label className="lg-label">Name on the account<input className="lg-input" value={f.accountName} onChange={(e) => setF({ ...f, accountName: e.target.value })} /></label>
            <label className="lg-label">BSB<input className="lg-input lg-receivables-extras__cashier-panel-w-90" value={f.bsb} onChange={(e) => setF({ ...f, bsb: e.target.value })} /></label>
            <label className="lg-label">Account number<input className="lg-input lg-receivables-extras__cashier-panel-w-120" value={f.accountNumber} onChange={(e) => setF({ ...f, accountNumber: e.target.value })} /></label>
            <label className="lg-label">Signed request reference<input className="lg-input" value={f.authorityRef} onChange={(e) => setF({ ...f, authorityRef: e.target.value })} /></label>
          </>}
          <button type="button" className="lg-btn" disabled={busy} onClick={async () => { const r = await act(() => api.ddCreatePlan(f.debtorId, { ...q(), paymentMethod: f.paymentMethod, accountName: f.accountName, bsb: f.bsb, accountNumber: f.accountNumber, authorityRef: f.authorityRef }), (x) => `Plan ${x.arrangementNumber} made. It is decided under Arrangements.`); if (r) setCalc(null); }}>Make the plan</button>
        </div>}
      </div>
      <div className="lg-receivables-extras__cashier-panel-box-box">
        <h3 className="lg-receivables-extras__cashier-panel-h3">Direct debit plans</h3>
        <table className="lg-table"><thead><tr>{['Plan', 'Debtor', 'Status', 'Instalment', 'Next', 'Paid', 'Account'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{plans.map((p) => <tr key={p.id}><td className="lg-td">{p.arrangementNumber}</td><td className="lg-td">{p.debtorNumber} {p.debtor}</td><td className="lg-td">{p.status}</td><td className="lg-td">{fmtMoney(p.instalmentAmount)} {p.frequency}</td><td className="lg-td">{p.nextDueOn ? String(p.nextDueOn).slice(0, 10) : ''}</td><td className="lg-td">{fmtMoney(p.paidSinceStart)} of {fmtMoney(p.totalAtStart)}</td><td className="lg-td">{p.bsb} {p.accountMasked}</td></tr>)}</tbody></table>
      </div>
      <div className="lg-receivables-extras__cashier-panel-box-box">
        <h3 className="lg-receivables-extras__cashier-panel-h3">Runs</h3>
        <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
          <label className="lg-label">Instalments due by<DateInput type="date" className="lg-input" value={asAt} onChange={(e) => setAsAt(e.target.value)} /></label>
          <button type="button" className="lg-btn--ghost" onClick={async () => { try { setPreview(await api.arDdRun({ asAt, preview: true })); } catch (e: any) { setErr(e.message); } }}>Preview</button>
          {canEdit && <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.arDdRun({ asAt }), (x) => `Run ${x.runNumber}: ${x.processed} debited, ${fmtMoney(x.total)}${x.failed.length ? `; ${x.failed.length} could not be receipted` : ''}.`)}>Run</button>}
        </div>
        {preview && <div className="lg-fs-md lg-mt-2">{preview.count} instalments due, {fmtMoney(preview.total)}.</div>}
        <table className="lg-table lg-mt-2" ><thead><tr>{['Run', 'Date', 'Debits', 'Total', 'Not receipted', 'File'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{runs.map((r) => <tr key={r.id}><td className="lg-td">{r.runNumber}</td><td className="lg-td">{String(r.runDate).slice(0, 10)}</td><td className="lg-td">{r.itemCount}</td><td className="lg-td">{fmtMoney(r.totalAmount)}</td><td className="lg-td">{r.failed}</td><td className="lg-td"><a href={api.ddRunAbaUrl(r.id)} download={`${r.runNumber}.aba`}>ABA file</a></td></tr>)}</tbody></table>
      </div>
    </div>
  );
}

/* ---- Settings ------------------------------------------------------------------- */
export function ArSettingsPanel({ canEdit }: { canEdit: boolean }) {
  const [s, setS] = useState<any>({ invoiceMinAmount: '', invoiceMinQuantity: '' });
  const load = async () => { const r = await api.arSettings(); setS({ invoiceMinAmount: r.invoiceMinAmount ?? '', invoiceMinQuantity: r.invoiceMinQuantity ?? '' }); };
  const { act, busy, banner } = useAct(load);
  useEffect(() => { load().catch(() => undefined); }, []);
  return (
    <div className="lg-receivables-extras__cashier-panel-box-box">
      {banner}
      <h3 className="lg-receivables-extras__cashier-panel-h3">Invoice or receipt</h3>
      <div className="lg-hint lg-mb-2" >Below these, a charge is receipted at the counter rather than invoiced. An officer can still invoice a smaller charge by giving the reason, which is kept on the invoice. Leave blank for no threshold.</div>
      <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
        <label className="lg-label">Smallest amount to invoice<input className="lg-input lg-receivables-extras__ar-settings-panel-w-130" inputMode="decimal" value={s.invoiceMinAmount} onChange={(e) => setS({ ...s, invoiceMinAmount: e.target.value })} /></label>
        <label className="lg-label">Smallest quantity to invoice<input className="lg-input lg-receivables-extras__ar-settings-panel-w-130" inputMode="decimal" value={s.invoiceMinQuantity} onChange={(e) => setS({ ...s, invoiceMinQuantity: e.target.value })} /></label>
        {canEdit && <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.saveArSettings(s), () => 'Saved.')}>Save</button>}
      </div>
    </div>
  );
}
