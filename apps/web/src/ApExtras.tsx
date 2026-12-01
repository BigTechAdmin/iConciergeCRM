import { useEffect, useState } from 'react';
import { api } from './api';
import { readCsvFile } from './csv-encoding.mjs';
import { fileToBase64 } from './Attachments';
import { fmtMoney } from './ui';
import { DateInput } from './DateInput';
import './styles/screens/batch2.css';

/* =============================================================================
 * ACCOUNTS PAYABLE: APPROVALS, CAPTURE, SUPPLIER CONTROLS, RUNS AND REPORTS (M09)
 *
 *   BillApprovalsPanel   bills waiting for a second officer (WP05.01)
 *   CapturePanel         read an emailed or PDF invoice into a new bill; import
 *                        recurring bills from a CSV (WP05.01, WP05.23)
 *   SupplierControlsPanel  status, payee type, flags, contractor super fund,
 *                        BPAY details; cancel a failed payment (WP05.02 to .11)
 *   RunFilesPanel        each payment run's CSV bank file, ABA file and
 *                        remittances by email (WP05.10, WP05.20)
 *   ApReportsPanel       trial balance, open items, active creditors, spend by
 *                        flag, contractor super, reimbursements, bank details
 *   ApSettingsPanel      bill approval, local postcodes, super rate, flags
 * ========================================================================== */
const today = () => new Date().toISOString().slice(0, 10);
const fyStart = () => { const n = new Date(); return `${n.getMonth() >= 6 ? n.getFullYear() : n.getFullYear() - 1}-07-01`; };
const num = (v: any) => <td className="lg-td lg-text-right" >{fmtMoney(v || 0)}</td>;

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

export function BillApprovalsPanel({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [note, setNote] = useState<Record<string, string>>({});
  const [trail, setTrail] = useState<{ id: string; rows: any[] } | null>(null);
  const load = async () => setRows(await api.apAwaiting());
  const { act, busy, banner } = useAct(load);
  useEffect(() => { load().catch(() => undefined); }, []);
  return (
    <div className="lg-ap-extras__box">
      {banner}
      <h3 className="lg-ap-extras__h3">Bills waiting for approval</h3>
      <div className="lg-hint lg-mb-2" >A bill is approved by somebody other than the officer who entered it. A declined bill is cancelled with the reason. Bills waiting here are left out of payment runs.</div>
      {!rows.length ? <div className="lg-fs-md">Nothing is waiting.</div> :
        <table className="lg-table"><thead><tr>{['Bill', 'Supplier', 'Invoice', 'Date', 'Total', 'Entered by', ''].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{rows.map((b) => <tr key={b.id}><td className="lg-td"><a href={api.apBillUrl(b.id)} target="_blank" rel="noreferrer">{b.billNumber}</a></td><td className="lg-td">{b.creditor}</td><td className="lg-td">{b.supplierRef}</td><td className="lg-td">{String(b.invoiceDate).slice(0, 10)}</td>{num(b.total)}<td className="lg-td">{b.enteredBy}</td>
            <td className="lg-td">{canEdit && <div className="lg-flex lg-gap-2 lg-items-center">
              <input aria-label={`Note on ${b.billNumber}`} placeholder="Note or reason" className="lg-input lg-ap-extras__width-180px" value={note[b.id] || ''} onChange={(e) => setNote({ ...note, [b.id]: e.target.value })} />
              <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.apDecideBill(b.id, { decision: 'approve', note: note[b.id] }), () => `${b.billNumber} approved.`)}>Approve</button>
              <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.apDecideBill(b.id, { decision: 'decline', note: note[b.id] }), () => `${b.billNumber} declined.`)}>Decline</button>
              <button type="button" className="lg-btn--ghost" onClick={async () => setTrail({ id: b.id, rows: await api.apBillApprovals(b.id) })}>Trail</button>
            </div>}</td></tr>)}</tbody></table>}
      {trail && <div className="lg-fs-md lg-mt-2">{trail.rows.map((t, i) => <div key={i}>{new Date(t.decidedAt).toLocaleString('en-AU')}: {t.decision} by {t.decidedBy || 'unknown'}{t.note ? ` (${t.note})` : ''}</div>)}</div>}
    </div>
  );
}

export function CapturePanel({ canEdit }: { canEdit: boolean }) {
  const [text, setText] = useState('');
  const [cap, setCap] = useState<any>(null);
  const [creditors, setCreditors] = useState<any[]>([]);
  const [bill, setBill] = useState<any>({ creditorId: '', supplierRef: '', invoiceDate: today(), description: '', net: '', gst: '', issuedToCouncil: true, account: '' });
  const [csv, setCsv] = useState<string | null>(null);
  const [imp, setImp] = useState<any>(null);
  const load = async () => undefined;
  const { act, busy, banner, setErr } = useAct(load);
  useEffect(() => { api.apCreditors().then(setCreditors).catch(() => undefined); }, []);
  const apply = (r: any) => {
    setCap(r); const f = r.fields || {};
    setBill({ ...bill, creditorId: f.creditor?.id || bill.creditorId, supplierRef: f.invoiceNumber || '', invoiceDate: f.invoiceDate || today(), net: f.net ?? (f.total != null ? f.total : ''), gst: f.gst ?? '', issuedToCouncil: f.issuedToCouncil !== false, description: f.poNumber ? `PO ${f.poNumber}` : bill.description });
  };
  return (
    <div>
      {banner}
      <div className="lg-ap-extras__box">
        <h3 className="lg-ap-extras__h3">Capture an invoice</h3>
        <div className="lg-hint lg-mb-2" >Paste an emailed invoice, or choose the PDF or a scan. The supplier (by ABN), invoice number, PO number, date, total and GST are read and put into a new bill for you to check. A scan is read by OCR here on the council's own server; nothing is sent anywhere else.</div>
        <textarea aria-label="Invoice text" className="lg-input lg-fs-sm lg-ap-extras__capture-panel-input" value={text} onChange={(e) => setText(e.target.value)} />
        <div className="lg-flex lg-gap-2 lg-items-center lg-mt-2 lg-wrap">
          <button type="button" className="lg-btn--ghost" disabled={busy} onClick={async () => { try { setErr(null); apply(await api.apCapture({ text })); } catch (e: any) { setErr(e.message); } }}>Read the text</button>
          <label className="lg-fs-md">Or the PDF or scan <input type="file" accept="application/pdf,image/png,image/jpeg,image/bmp,image/webp" onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; try { setErr(null); apply(await api.apCapture({ fileBase64: await fileToBase64(f) })); } catch (x: any) { setErr(x.message); } }} /></label>
        </div>
        {cap && !cap.hasText && <div className="lg-fs-md lg-mt-2">{cap.note}</div>}
        {cap?.ocr && cap.hasText && <div className="lg-fs-md lg-mt-2" role="status">{cap.note}</div>}
        {cap?.hasText && <div className="lg-fs-md lg-mt-2">Read {cap.found} of 5 fields{cap.fields.creditor ? `; supplier ${cap.fields.creditor.name}` : cap.fields.supplierAbn ? `; ABN ${cap.fields.supplierAbn} is not on the creditor register` : ''}{cap.fields.purchaseOrder ? `; order ${cap.fields.purchaseOrder.poNumber} found` : ''}.</div>}
        {canEdit && <div className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mt-2">
          <label className="lg-label">Supplier<select className="lg-input" value={bill.creditorId} onChange={(e) => setBill({ ...bill, creditorId: e.target.value })}><option value="">Choose…</option>{creditors.map((c) => <option key={c.id} value={c.id}>{c.creditorNumber} {c.name}</option>)}</select></label>
          <label className="lg-label">Invoice number<input className="lg-input" value={bill.supplierRef} onChange={(e) => setBill({ ...bill, supplierRef: e.target.value })} /></label>
          <label className="lg-label">Date<DateInput type="date" className="lg-input" value={bill.invoiceDate} onChange={(e) => setBill({ ...bill, invoiceDate: e.target.value })} /></label>
          <label className="lg-label">Amount excluding GST<input className="lg-input lg-ap-extras__width-120px" inputMode="decimal" value={bill.net} onChange={(e) => setBill({ ...bill, net: e.target.value })} /></label>
          <label className="lg-label">GST<input className="lg-input lg-ap-extras__width-90px" inputMode="decimal" value={bill.gst} onChange={(e) => setBill({ ...bill, gst: e.target.value })} /></label>
          <label className="lg-label">Account<input className="lg-input lg-ap-extras__width-90px" value={bill.account} onChange={(e) => setBill({ ...bill, account: e.target.value })} /></label>
          <label className="lg-fs-md"><input type="checkbox" checked={bill.issuedToCouncil} onChange={(e) => setBill({ ...bill, issuedToCouncil: e.target.checked })} /> Issued to the council</label>
          <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.apCreateBill({ creditorId: bill.creditorId, supplierRef: bill.supplierRef, invoiceDate: bill.invoiceDate, description: bill.description || 'Captured invoice', issuedToCouncil: bill.issuedToCouncil, capturedFrom: cap?.source || 'manual', gst: bill.gst === '' ? undefined : Number(bill.gst),
            lines: [{ description: bill.description || 'Captured invoice', amount: Number(bill.net), taxable: Number(bill.gst || 0) > 0, expenseAccountCode: bill.account || undefined }] }), (r) => `Bill ${r.billNumber} entered${r.status === 'awaiting_approval' ? ', waiting for approval' : ''}. Attach the invoice file to it from the bill.`)}>Enter the bill</button>
        </div>}
      </div>
      {canEdit && <div className="lg-ap-extras__box">
        <h3 className="lg-ap-extras__h3">Import recurring bills</h3>
        <div className="lg-hint lg-mb-2" >A CSV with a header row: Creditor (number) or ABN, Invoice number, Invoice date, Description, Amount (excluding GST), GST, Account and optionally Job. Each row is posted on its own; a row that cannot be posted is listed with the reason and the rest still load.</div>
        <input type="file" accept=".csv,text/csv" aria-label="Bills CSV" onChange={async (e) => { const f = e.target.files?.[0]; setImp(null); if (!f) return; const t = (await readCsvFile(f)).text; setCsv(t); try { setImp(await api.apImportBills({ content: t, preview: true })); } catch (x: any) { setErr(x.message); } }} />
        {imp && <div className="lg-fs-md lg-mt-2">{imp.preview ? 'Preview: ' : ''}{imp.loaded} ready, {imp.rejected} rejected.{imp.results.filter((r: any) => !r.ok).map((r: any) => ` Line ${r.line}: ${r.reason}.`).join('')}</div>}
        {imp?.preview && csv && <button type="button" className="lg-btn lg-mt-2" disabled={busy} onClick={async () => { const r = await act(() => api.apImportBills({ content: csv }), (x) => `${x.loaded} bills entered, ${x.rejected} rejected.`); if (r) setImp(r); }}>Import</button>}
      </div>}
    </div>
  );
}

export function SupplierControlsPanel({ canEdit }: { canEdit: boolean }) {
  const [creditors, setCreditors] = useState<any[]>([]);
  const [flags, setFlags] = useState<any[]>([]);
  const [id, setId] = useState('');
  const [c, setC] = useState<any>(null);
  const [pays, setPays] = useState<any[]>([]);
  const [cancel, setCancel] = useState<{ id: string; why: string } | null>(null);
  const load = async () => { if (id) { setC(await api.apCreditor(id)); setPays(await api.apCreditorPayments(id)); } };
  const { act, busy, banner } = useAct(load);
  useEffect(() => { api.apCreditors().then(setCreditors).catch(() => undefined); api.apFlags().then(setFlags).catch(() => undefined); }, []);
  useEffect(() => { setC(null); if (id) load().catch(() => undefined); }, [id]);
  const set = (k: string, v: any) => setC({ ...c, [k]: v });
  return (
    <div className="lg-ap-extras__box">
      {banner}
      <h3 className="lg-ap-extras__h3">Supplier controls</h3>
      <label className="lg-label lg-ap-extras__max-width-420px">Creditor<select className="lg-input" value={id} onChange={(e) => setId(e.target.value)}><option value="">Choose…</option>{creditors.map((x) => <option key={x.id} value={x.id}>{x.creditorNumber} {x.name}</option>)}</select></label>
      {c && <>
        <div className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mt-2">
          <label className="lg-label">Payee type<select className="lg-input" value={c.creditorType || 'supplier'} onChange={(e) => set('creditorType', e.target.value)}><option value="supplier">Supplier</option><option value="staff">Staff member</option><option value="customer">Customer</option><option value="one_off">One-off payee</option></select></label>
          <label className="lg-label">Status<select className="lg-input" value={c.status || 'active'} onChange={(e) => set('status', e.target.value)}><option value="active">Active</option><option value="inactive">Inactive (no new bills)</option><option value="closed">Closed (no bills or payments)</option></select></label>
          {c.status && c.status !== 'active' && <label className="lg-label lg-ap-extras__label-i1">Why<input className="lg-input" value={c.statusReason || ''} onChange={(e) => set('statusReason', e.target.value)} /></label>}
          <label className="lg-label">Pays by<select className="lg-input" value={c.paymentMethod || 'eft'} onChange={(e) => set('paymentMethod', e.target.value)}><option value="eft">EFT</option><option value="cheque">Cheque</option><option value="bpay">BPAY</option><option value="direct_debit">Direct debit</option><option value="card">Credit card</option></select></label>
          {c.paymentMethod === 'bpay' && <><label className="lg-label">BPAY biller<input className="lg-input lg-ap-extras__width-100px" value={c.bpayBiller || ''} onChange={(e) => set('bpayBiller', e.target.value)} /></label><label className="lg-label">Reference<input className="lg-input lg-ap-extras__width-140px" value={c.bpayCrn || ''} onChange={(e) => set('bpayCrn', e.target.value)} /></label></>}
        </div>
        <div className="lg-flex lg-gap-4 lg-wrap lg-mt-2 lg-fs-md">
          <label><input type="checkbox" checked={!!c.isIndigenous} onChange={(e) => set('isIndigenous', e.target.checked)} /> Aboriginal or Torres Strait Islander business</label>
          <label>Local <select className="lg-input lg-inline-block lg-ap-extras__width-150px" value={c.isLocal == null ? '' : c.isLocal ? 'y' : 'n'} onChange={(e) => set('isLocal', e.target.value === '' ? null : e.target.value === 'y')}><option value="">By postcode</option><option value="y">Local</option><option value="n">Out of region</option></select></label>
          <label><input type="checkbox" checked={!!c.contractorSuper} onChange={(e) => set('contractorSuper', e.target.checked)} /> Subject to contractor superannuation</label>
          <label><input type="checkbox" checked={c.tparReportable !== false} onChange={(e) => set('tparReportable', e.target.checked)} /> TPAR reportable</label>
          {flags.filter((f) => f.isActive).map((f) => <label key={f.code}><input type="checkbox" checked={(c.flags || []).includes(f.code)} onChange={(e) => set('flags', e.target.checked ? [...(c.flags || []), f.code] : (c.flags || []).filter((x: string) => x !== f.code))} /> {f.name}</label>)}
        </div>
        {c.contractorSuper && <div className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mt-2">
          <label className="lg-label">Super fund<input className="lg-input" value={c.superFundName || ''} onChange={(e) => set('superFundName', e.target.value)} /></label>
          <label className="lg-label">Fund ABN<input className="lg-input lg-ap-extras__width-130px" value={c.superFundAbn || ''} onChange={(e) => set('superFundAbn', e.target.value)} /></label>
          <label className="lg-label">Fund USI<input className="lg-input lg-ap-extras__width-130px" value={c.superFundUsi || ''} onChange={(e) => set('superFundUsi', e.target.value)} /></label>
          <label className="lg-label">Member number<input className="lg-input lg-ap-extras__width-130px" value={c.superMemberNumber || ''} onChange={(e) => set('superMemberNumber', e.target.value)} /></label>
        </div>}
        {canEdit && <button type="button" className="lg-btn lg-mt-2" disabled={busy} onClick={() => act(() => api.apSaveCreditor(c), () => `${c.name} saved.`)}>Save</button>}
        <div className="lg-fw-600 lg-fs-md lg-mt-3">Payments</div>
        <table className="lg-table"><thead><tr>{['Payment', 'Date', 'Amount', 'Method', 'Status', ''].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{pays.map((p) => <tr key={p.id}><td className="lg-td"><a href={api.apRemittanceUrl(p.id)} target="_blank" rel="noreferrer">{p.paymentNumber}</a></td><td className="lg-td">{String(p.paymentDate).slice(0, 10)}</td>{num(p.amount)}<td className="lg-td">{p.method}</td><td className="lg-td">{p.status}{p.cancelReason ? `: ${p.cancelReason}` : ''}</td>
            <td className="lg-td">{canEdit && p.status === 'paid' && (cancel?.id === p.id
              ? <span className="lg-flex lg-gap-2"><input aria-label="Why the payment failed" placeholder="Why it failed" className="lg-input lg-ap-extras__width-200px" value={cancel?.why || ""} onChange={(e) => setCancel({ id: p.id, why: e.target.value })} /><button type="button" className="lg-btn--ghost" disabled={busy} onClick={async () => { const r = await act(() => api.apCancelPayment(p.id, cancel?.why || ""), (x) => `Cancelled; ${x.billsReopened} bill(s) unpaid again.`); if (r) setCancel(null); }}>Confirm</button></span>
              : <button type="button" className="lg-btn--ghost" onClick={() => setCancel({ id: p.id, why: '' })}>Payment failed</button>)}</td></tr>)}</tbody></table>
      </>}
    </div>
  );
}

export function RunFilesPanel({ canEdit }: { canEdit: boolean }) {
  const [runs, setRuns] = useState<any[]>([]);
  const load = async () => setRuns(await api.apPaymentRuns());
  const { act, busy, banner } = useAct(load);
  useEffect(() => { load().catch(() => undefined); }, []);
  return (
    <div className="lg-ap-extras__box">
      {banner}
      <h3 className="lg-ap-extras__h3">Payment run files and remittances</h3>
      <table className="lg-table"><thead><tr>{['Date', 'Payments', 'Total', 'Cancelled', 'Remittances sent', 'Files', ''].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{runs.map((r) => <tr key={r.runId}><td className="lg-td">{String(r.paymentDate).slice(0, 10)}</td><td className="lg-td">{r.payments}</td>{num(r.total)}<td className="lg-td">{r.cancelled}</td><td className="lg-td">{r.remittancesSent}</td>
          <td className="lg-td"><a href={api.apBankFileUrl(r.runId)} download="payment-run.csv">CSV bank file</a> · <a href={api.apAbaUrl(r.runId)} download="payment-run.aba">ABA file</a></td>
          <td className="lg-td">{canEdit && <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.apEmailRemittances({ runId: r.runId }), (x) => `${x.sent} remittances emailed.${x.noEmail.length ? ` No email address for ${x.noEmail.join(', ')}.` : ''}`)}>Email remittances</button>}</td></tr>)}</tbody></table>
    </div>
  );
}

export function ApReportsPanel() {
  const [from, setFrom] = useState(fyStart());
  const [to, setTo] = useState(today());
  const [kind, setKind] = useState('trial-balance');
  const [rep, setRep] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const run = async () => { try { setErr(null); setRep({ kind, data: await api.apReport(kind, kind === 'open-items' ? { asAt: to } : { from, to }) }); } catch (e: any) { setErr(e.message); setRep(null); } };
  const d = rep?.data;
  return (
    <div className="lg-ap-extras__box">
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-2 lg-items-end lg-wrap">
        <label className="lg-label">Report<select className="lg-input" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="trial-balance">Creditor trial balance</option><option value="open-items">Open items</option><option value="active-creditors">Active creditors, last used</option>
          <option value="fund-unallocated">Bill lines in no fund</option><option value="spend-by-flag">Spend by supplier flag</option><option value="contractor-super">Contractor superannuation</option><option value="reimbursements">Staff reimbursements</option><option value="bank-details">Supplier bank details (restricted)</option></select></label>
        {kind !== 'open-items' && <label className="lg-label">From<DateInput type="date" className="lg-input" value={from} onChange={(e) => setFrom(e.target.value)} /></label>}
        <label className="lg-label">{kind === 'open-items' ? 'As at' : 'To'}<DateInput type="date" className="lg-input" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <button type="button" className="lg-btn" onClick={run}>Run</button>
        {kind === 'contractor-super' && <a href={api.apContractorSuperFileUrl(from, to)} download="contractor-super.csv">Clearing house file</a>}
      </div>
      {rep?.kind === 'trial-balance' && <table className="lg-table lg-mt-3" ><thead><tr>{['Creditor', 'Opening', 'Billed', 'Paid', 'Adjusted', 'Closing'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{d.rows.map((r: any) => <tr key={r.creditorNumber}><td className="lg-td">{r.creditorNumber} {r.name}</td>{num(r.opening)}{num(r.billed)}{num(r.paid)}{num(r.adjusted)}{num(r.closing)}</tr>)}
          <tr><td className="lg-td lg-fw-700" >Total (control {fmtMoney(d.control)})</td>{num(d.totals.opening)}{num(d.totals.billed)}{num(d.totals.paid)}{num(d.totals.adjusted)}{num(d.totals.closing)}</tr></tbody></table>}
      {rep?.kind === 'open-items' && <table className="lg-table lg-mt-3" ><thead><tr>{['Creditor', 'Bill', 'Invoice', 'Due', 'Days overdue', 'Owing'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{d.items.map((r: any, i: number) => <tr key={i}><td className="lg-td">{r.creditor}</td><td className="lg-td">{r.billNumber}</td><td className="lg-td">{r.supplierRef}</td><td className="lg-td">{String(r.dueDate).slice(0, 10)}</td><td className="lg-td">{r.daysOverdue}</td>{num(r.owing)}</tr>)}</tbody></table>}
      {rep?.kind === 'active-creditors' && <table className="lg-table lg-mt-3" ><thead><tr>{['Creditor', 'ABN', 'Type', 'Pays by', 'Balance', 'Last used'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{d.map((r: any) => <tr key={r.creditorNumber}><td className="lg-td">{r.creditorNumber} {r.name}</td><td className="lg-td">{r.abn}</td><td className="lg-td">{r.type}</td><td className="lg-td">{r.paymentMethod}</td>{num(r.balance)}<td className="lg-td">{r.lastUsed ? String(r.lastUsed).slice(0, 10) : 'Never'}</td></tr>)}</tbody></table>}
      {/* Build 56 (FIN-01): listed, never assigned. Which fund an old expense
          belonged to is an accounting decision. */}
      {rep?.kind === 'fund-unallocated' && <>
        <div className="lg-fs-md lg-mt-2">{d.length ? `${d.length} bill line${d.length === 1 ? '' : 's'} with no fund on the line or its account. Decide each one's fund before the special purpose statements are signed.` : 'Every bill line in this period belongs to a fund.'}</div>
        {d.length > 0 && <table className="lg-table"><thead><tr>{['Bill', 'Date', 'Creditor', 'Line', 'Account', 'Amount'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{d.map((r: any, i: number) => <tr key={i}><td className="lg-td">{r.billNumber}</td><td className="lg-td">{String(r.invoiceDate).slice(0, 10)}</td><td className="lg-td">{r.creditor}</td><td className="lg-td">{r.description}</td><td className="lg-td">{r.accountCode} {r.accountName}</td>{num(r.amount)}</tr>)}</tbody></table>}
      </>}
      {rep?.kind === 'spend-by-flag' && <><div className="lg-fs-md lg-mt-2">Total supplier spend {fmtMoney(d.total)}; {d.localShare}% local.</div>
        <table className="lg-table"><thead><tr>{['Flag', 'Suppliers', 'Spend', 'Share'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{d.byFlag.map((r: any) => <tr key={r.flag}><td className="lg-td">{r.flag}</td><td className="lg-td">{r.suppliers}</td>{num(r.spend)}<td className="lg-td">{r.share}%</td></tr>)}</tbody></table></>}
      {rep?.kind === 'contractor-super' && <table className="lg-table lg-mt-3" ><thead><tr>{['Contractor', 'Fund', 'Labour paid', `Super at ${d.rate}%`, ''].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{d.lines.map((r: any) => <tr key={r.id}><td className="lg-td">{r.name}</td><td className="lg-td">{r.fundName || ''} {r.fundUsi || ''}</td>{num(r.labour)}{num(r.super)}<td className="lg-td">{r.missingFund ? 'Fund details missing' : ''}</td></tr>)}
          <tr><td className="lg-td lg-fw-700" colSpan={3}>Total payable</td>{num(d.total)}<td className="lg-td"></td></tr></tbody></table>}
      {rep?.kind === 'reimbursements' && <table className="lg-table lg-mt-3" ><thead><tr>{['Date', 'Payee', 'Payment', 'For', 'Amount', 'Status'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{d.rows.map((r: any) => <tr key={r.paymentNumber}><td className="lg-td">{String(r.paymentDate).slice(0, 10)}</td><td className="lg-td">{r.payee}</td><td className="lg-td">{r.paymentNumber}</td><td className="lg-td">{r.forWhat}</td>{num(r.amount)}<td className="lg-td">{r.status}</td></tr>)}</tbody></table>}
      {rep?.kind === 'bank-details' && <table className="lg-table lg-mt-3" ><thead><tr>{['Creditor', 'Pays by', 'Account name', 'BSB', 'Account', 'BPAY', 'Last changed'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{d.map((r: any) => <tr key={r.creditorNumber}><td className="lg-td">{r.creditorNumber} {r.name}</td><td className="lg-td">{r.paymentMethod}</td><td className="lg-td">{r.accountName}</td><td className="lg-td">{r.bsb}</td><td className="lg-td">{r.accountNumber}</td><td className="lg-td">{r.bpayBiller ? `${r.bpayBiller} / ${r.bpayCrn}` : ''}</td><td className="lg-td">{String(r.lastChanged).slice(0, 10)}</td></tr>)}</tbody></table>}
    </div>
  );
}

export function ApSettingsPanel({ canEdit }: { canEdit: boolean }) {
  const [s, setS] = useState<any>(null);
  const [flags, setFlags] = useState<any[]>([]);
  const [nf, setNf] = useState({ code: '', name: '' });
  const load = async () => { const x = await api.apSettings(); setS({ ...x, localPostcodes: (x.localPostcodes || []).join(' ') }); setFlags(await api.apFlags()); };
  const { act, busy, banner } = useAct(load);
  useEffect(() => { load().catch(() => undefined); }, []);
  if (!s) return null;
  return (
    <div className="lg-ap-extras__box">
      {banner}
      <h3 className="lg-ap-extras__h3">Accounts payable settings</h3>
      <div className="lg-flex lg-gap-3 lg-wrap lg-items-end">
        <label className="lg-fs-md"><input type="checkbox" checked={s.requireBillApproval} onChange={(e) => setS({ ...s, requireBillApproval: e.target.checked })} /> Bills need approval by a second officer</label>
        <label className="lg-fs-md"><input type="checkbox" checked={!!s.cloudReader} onChange={(e) => setS({ ...s, cloudReader: e.target.checked })} /> Read the lines of captured invoices with the council's configured AI (the text read on the council's server is sent, never the image; recorded in the AI register)</label>
        <label className="lg-label lg-ap-extras__label-i2">Local postcodes<input className="lg-input" value={s.localPostcodes} onChange={(e) => setS({ ...s, localPostcodes: e.target.value })} /></label>
        <label className="lg-label">Contractor super rate (%)<input className="lg-input lg-ap-extras__width-90px" inputMode="decimal" value={s.contractorSuperRate} onChange={(e) => setS({ ...s, contractorSuperRate: e.target.value })} /></label>
        {canEdit && <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => api.apSaveSettings({ ...s, contractorSuperRate: Number(s.contractorSuperRate) }), () => 'Saved.')}>Save</button>}
      </div>
      <h3 className="lg-mt-4 lg-ap-extras__h3">Supplier flags</h3>
      <div className="lg-fs-md">{flags.map((f) => f.name).join(', ')}</div>
      {canEdit && <div className="lg-flex lg-gap-2 lg-items-end lg-mt-2">
        <label className="lg-label">Code<input className="lg-input lg-ap-extras__width-140px" value={nf.code} onChange={(e) => setNf({ ...nf, code: e.target.value })} /></label>
        <label className="lg-label">Name<input className="lg-input" value={nf.name} onChange={(e) => setNf({ ...nf, name: e.target.value })} /></label>
        <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.apSaveFlag(nf), () => `${nf.name} added.`)}>Add flag</button>
      </div>}
    </div>
  );
}

/* ---- Build 56 (remediation plan FIN-01): a supplier credit note ---------------
 * Line by line: the amount credited on each line (without GST). The credit
 * reverses the expense on the same account and fund as the line and takes the
 * GST off in proportion. It cannot exceed what a line has left or what is still
 * owed on the bill. */
export function CreditBillPanel({ billId, onDone }: { billId: string; onDone: (msg: string) => void }) {
  const [bill, setBill] = useState<any>(null);
  const [credits, setCredits] = useState<any[]>([]);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [ref, setRef] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { Promise.all([api.apBill(billId), api.apBillCredits(billId)]).then(([b, c]) => { setBill(b); setCredits(c || []); }).catch((e: any) => setErr(e.message)); }, [billId]);
  if (err && !bill) return <div className="lg-err" role="alert">{err}</div>;
  if (!bill) return <div className="lg-text-muted">Loading…</div>;
  const creditedOn = (lineId: string) => credits.reduce((s, c) => s + (c.lines || []).filter((x: any) => x.lineId === lineId).reduce((t: number, x: any) => t + Number(x.amount), 0), 0);
  const chosen = (bill.lines || []).map((l: any) => ({ lineId: l.id, amount: Number(amounts[l.id] || 0) })).filter((x: any) => x.amount > 0);
  const total = chosen.reduce((s: number, x: any) => s + x.amount, 0);
  const submit = async () => {
    setBusy(true); setErr(null);
    try { const r = await api.apCreditBill(billId, { reason, supplierRef: ref || undefined, lines: chosen }); onDone(`Credit ${r.creditNumber} recorded: ${fmtMoney(r.total)} off bill ${bill.billNumber}, which now owes ${fmtMoney(r.billBalance)}.`); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const why = !chosen.length ? 'Enter the amount credited on at least one line.' : !reason.trim() ? 'Say why the supplier is crediting this bill.' : '';
  return (
    <div>
      <div className="lg-fs-md lg-mb-2">Bill {bill.billNumber} from {bill.creditor}: {fmtMoney(bill.total)}, {fmtMoney(bill.balance)} still owed.</div>
      {err && <div className="lg-err" role="alert">{err}</div>}
      <table className="lg-table"><thead><tr>{['Line', 'Fund', 'Amount', 'Already credited', 'Credit now (without GST)'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{(bill.lines || []).map((l: any) => (
          <tr key={l.id}><td className="lg-td">{l.description}</td><td className="lg-td">{l.fund ? l.fund.charAt(0).toUpperCase() + l.fund.slice(1) : 'The account\'s fund'}</td><td className="lg-td lg-text-right">{fmtMoney(l.amount)}</td><td className="lg-td lg-text-right">{fmtMoney(creditedOn(l.id))}</td>
            <td className="lg-td"><input className="lg-input lg-form-num lg-text-right" inputMode="decimal" aria-label={`Credit on ${l.description || 'this line'}`} value={amounts[l.id] || ''} onChange={(e) => setAmounts({ ...amounts, [l.id]: e.target.value.replace(/[^0-9.]/g, '') })} /></td></tr>
        ))}</tbody></table>
      <label className="lg-label lg-mt-3">Why the supplier is crediting it<RequiredMark0 /><textarea className="lg-input" value={reason} onChange={(e) => setReason(e.target.value)} /></label>
      <label className="lg-label">The supplier's credit note number (optional)<input className="lg-input" value={ref} onChange={(e) => setRef(e.target.value)} /></label>
      <div className="lg-flex lg-gap-2 lg-items-center lg-mt-3">
        <button type="button" className="lg-btn" aria-busy={busy} onClick={() => { if (busy) return; if (why) { setErr(why); return; } void submit(); }}>{busy ? 'Recording…' : `Record credit of ${fmtMoney(total)} plus GST`}</button>
        {why && <span className="lg-fs-sm lg-text-muted">{why}</span>}
      </div>
    </div>
  );
}
function RequiredMark0() { return <span className="lg-req" aria-hidden="true">*</span>; }
