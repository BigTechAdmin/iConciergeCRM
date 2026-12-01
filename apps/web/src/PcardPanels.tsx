import { useEffect, useState } from 'react';
import { api, auth } from './api';
import { readCsvFile } from './csv-encoding.mjs';
import { Attachments } from './Attachments';
import { RecordFilesDialog } from './RecordFilesDialog';
import { fmtMoney } from './ui';
import { DateInput } from './DateInput';
import './styles/screens/batch6.css';

/* =============================================================================
 * PURCHASING CARDS (M10)
 *
 *   MyCardPanel        the cardholder codes each transaction and attaches the
 *                      receipt
 *   CardApprovalsPanel the supervisor's first approval, then Finance's
 *   CardStatementsPanel import the bank's card statement, the reconciliation,
 *                      settling it; the cards themselves
 *   CardReportsPanel   the monthly listing and what is unreconciled
 * ========================================================================== */
const num = (v: any) => <td className="lg-td lg-text-right" >{fmtMoney(v || 0)}</td>;
const STATUS: Record<string, string> = { imported: 'To code', returned: 'Returned to you', coded: 'With supervisor', supervisor_approved: 'With Finance', posted: 'Posted' };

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

export function MyCardPanel() {
  const [rows, setRows] = useState<any[]>([]);
  const [open, setOpen] = useState<any>(null);
  const [f, setF] = useState<any>({});
  const load = async () => setRows(await api.pcTxns({ mine: 'true' }));
  const { act, busy, banner } = useAct(load);
  useEffect(() => { load().catch(() => undefined); }, []);
  return (
    <div className="lg-p-4 lg-mt-4 lg-pcard-panels__my-card-panel-box">
      {banner}
      <h3 className="lg-fs-lg lg-text-brand lg-pcard-panels__my-card-panel-heading">My card transactions</h3>
      <div className="lg-hint lg-mb-2" >Code each purchase, say what it was for and attach the receipt. Your supervisor approves it, then Finance.</div>
      <table className="lg-table"><thead><tr>{['Date', 'Supplier', 'Amount', 'Account', 'Receipts', 'Status', ''].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
        <tbody>{rows.map((t) => <tr key={t.id}><td className="lg-td">{String(t.txnDate).slice(0, 10)}</td><td className="lg-td">{t.supplier}{t.overLimit ? ' (over your single limit)' : ''}</td>{num(t.amount)}<td className="lg-td">{t.accountCode}</td><td className="lg-td">{t.receipts}</td>
          <td className="lg-td">{STATUS[t.status] || t.status}{t.returnedReason ? `: ${t.returnedReason}` : ''}</td>
          <td className="lg-td">{['imported', 'returned', 'coded'].includes(t.status) && <button type="button" className="lg-btn--ghost" onClick={() => { setOpen(t); setF({ accountCode: t.accountCode || '', businessPurpose: t.businessPurpose || '', gst: Math.abs(Number(t.gst || 0)), noReceiptReason: '' }); }}>Code</button>}</td></tr>)}</tbody></table>
      {open && <div className="lg-mt-3 lg-pt-3 lg-pcard-panels__my-card-panel-box-2">
        <div className="lg-fs-md lg-fw-600">{open.supplier} {fmtMoney(open.amount)} on {String(open.txnDate).slice(0, 10)}</div>
        <div className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mt-2">
          <label className="lg-label">Account<input className="lg-input lg-pcard-panels__my-card-panel-input" value={f.accountCode} onChange={(e) => setF({ ...f, accountCode: e.target.value })} /></label>
          <label className="lg-label">GST<input className="lg-input lg-pcard-panels__my-card-panel-input-2" inputMode="decimal" value={f.gst} onChange={(e) => setF({ ...f, gst: e.target.value })} /></label>
          <label className="lg-label lg-pcard-panels__label-i1">What it was for<input className="lg-input" value={f.businessPurpose} onChange={(e) => setF({ ...f, businessPurpose: e.target.value })} /></label>
        </div>
        <div className="lg-mt-2"><Attachments entityCode="pcard_txn" recordId={open.id} canEdit compact /></div>
        <label className="lg-label lg-mt-2" >No receipt? Say why<input className="lg-input" value={f.noReceiptReason} onChange={(e) => setF({ ...f, noReceiptReason: e.target.value })} /></label>
        <div className="lg-flex lg-gap-2 lg-mt-2">
          <button type="button" className="lg-btn" disabled={busy} onClick={async () => { const r = await act(() => api.pcCode(open.id, { ...f, gst: Number(f.gst) }), () => 'Sent to your supervisor.'); if (r) setOpen(null); }}>Send for approval</button>
          <button type="button" className="lg-btn--ghost" onClick={() => setOpen(null)}>Close</button>
        </div>
      </div>}
    </div>
  );
}

export function CardApprovalsPanel({ canFinance }: { canFinance: boolean }) {
  const [sup, setSup] = useState<any[]>([]);
  const [finRows, setFinRows] = useState<any[]>([]);
  const [note, setNote] = useState<Record<string, string>>({});
  const [hist, setHist] = useState<any[] | null>(null);
  const [files, setFiles] = useState<any>(null);
  const load = async () => { setSup(await api.pcTxns({ forApproval: 'true' })); if (canFinance) setFinRows(await api.pcTxns({ status: 'supervisor_approved' }).catch(() => [])); };
  const { act, busy, banner } = useAct(load);
  useEffect(() => { load().catch(() => undefined); }, []);
  const table = (rows: any[], step: 'supervisor' | 'finance') => <table className="lg-table"><thead><tr>{['Cardholder', 'Date', 'Supplier', 'Amount', 'Account', 'For', 'Receipts', ''].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
    <tbody>{rows.map((t) => <tr key={t.id}><td className="lg-td">{t.cardholder}</td><td className="lg-td">{String(t.txnDate).slice(0, 10)}</td><td className="lg-td">{t.supplier}</td>{num(t.amount)}<td className="lg-td">{t.accountCode}</td><td className="lg-td">{t.businessPurpose}</td><td className="lg-td">{t.receipts}</td>
      <td className="lg-td"><div className="lg-flex lg-gap-2">
        <input aria-label={`Note on ${t.supplier}`} placeholder="Note or reason" className="lg-input lg-pcard-panels__card-approvals-panel-input" value={note[t.id] || ''} onChange={(e) => setNote({ ...note, [t.id]: e.target.value })} />
        <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => (step === 'supervisor' ? api.pcSupervisor : api.pcFinance)(t.id, { note: note[t.id] }), (r) => r.status === 'posted' ? `Posted, journal ${r.journalNumber}.` : 'Approved.')}>{step === 'finance' ? 'Approve and post' : 'Approve'}</button>
        <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => (step === 'supervisor' ? api.pcSupervisor : api.pcFinance)(t.id, { decision: 'return', note: note[t.id] }), () => 'Returned to the cardholder.')}>Return</button>
        <button type="button" className="lg-btn--ghost" onClick={async () => setHist(await api.pcHistory(t.id))}>History</button>
        <button type="button" className="lg-btn--ghost" onClick={() => setFiles(t)}>Receipts</button>
      </div></td></tr>)}</tbody></table>;
  return (
    <div>
      {banner}
      <div className="lg-p-4 lg-mt-4 lg-pcard-panels__my-card-panel-box"><h3 className="lg-fs-lg lg-text-brand lg-pcard-panels__my-card-panel-heading">Waiting for you as supervisor</h3>{sup.length ? table(sup, 'supervisor') : <div className="lg-fs-md">Nothing is waiting.</div>}</div>
      {canFinance && <div className="lg-p-4 lg-mt-4 lg-pcard-panels__my-card-panel-box"><h3 className="lg-fs-lg lg-text-brand lg-pcard-panels__my-card-panel-heading">Waiting for Finance</h3>{finRows.length ? table(finRows, 'finance') : <div className="lg-fs-md">Nothing is waiting.</div>}</div>}
      {files && <RecordFilesDialog register="pcard_txn" recordId={files.id} canEdit={false} title={`${files.supplier} ${fmtMoney(files.amount)}`} onClose={() => setFiles(null)} />}
      {hist && <div className="lg-fs-md lg-p-4 lg-mt-4 lg-pcard-panels__my-card-panel-box">{hist.map((e, i) => <div key={i}>{new Date(e.at).toLocaleString('en-AU')}: {e.kind} by {e.by || 'system'}{e.note ? ` (${e.note})` : ''}</div>)}</div>}
    </div>
  );
}

export function CardStatementsPanel({ canManage }: { canManage: boolean }) {
  const [sts, setSts] = useState<any[]>([]);
  const [cards, setCards] = useState<any[]>([]);
  const [users, setUsers] = useState<any[]>([]);
  const [rec, setRec] = useState<any>(null);
  const [imp, setImp] = useState<any>({ periodEnd: new Date().toISOString().slice(0, 10), fileTotal: '', content: '', fileName: '' });
  const [card, setCard] = useState<any>({ last4: '', holderUserId: '', singleLimit: 1000, monthlyLimit: 5000, defaultAccountCode: '' });
  const load = async () => { setSts(await api.pcStatements()); setCards(await api.pcCards()); };
  const { act, busy, banner } = useAct(load);
  useEffect(() => { load().catch(() => undefined); if (canManage) auth.users().then(setUsers).catch(() => undefined); }, []);
  return (
    <div>
      {banner}
      {canManage && <div className="lg-p-4 lg-mt-4 lg-pcard-panels__my-card-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-pcard-panels__my-card-panel-heading">Import the card statement</h3>
        <div className="lg-hint lg-mb-2" >The bank's CSV with card, date, merchant, amount and, if it has them, GST and reference columns. Each line loads once; a line for a card that is not set up is listed.</div>
        <div className="lg-flex lg-gap-2 lg-wrap lg-items-end">
          <input type="file" accept=".csv,text/csv" aria-label="Card statement CSV" onChange={async (e) => { const fl = e.target.files?.[0]; if (!fl) return; setImp({ ...imp, content: (await readCsvFile(fl)).text, fileName: fl.name }); }} />
          <label className="lg-label">Period end<DateInput type="date" className="lg-input" value={imp.periodEnd} onChange={(e) => setImp({ ...imp, periodEnd: e.target.value })} /></label>
          <label className="lg-label">Statement total<input className="lg-input lg-pcard-panels__card-statements-panel-input" inputMode="decimal" value={imp.fileTotal} onChange={(e) => setImp({ ...imp, fileTotal: e.target.value })} /></label>
          <button type="button" className="lg-btn" disabled={busy} onClick={() => act(() => { if (!imp.content) throw new Error('Choose the statement file first.'); return api.pcImport(imp); }, (r) => `${r.loaded} transactions loaded, ${fmtMoney(r.total)}.${r.agreesWithFile === false ? ' This does not agree with the statement total.' : ''}${r.problems.length ? ` ${r.problems.length} line(s) not loaded: ${r.problems.map((p: any) => `line ${p.line} ${p.reason}`).join('; ')}.` : ''}`)}>Import</button>
        </div>
      </div>}
      <div className="lg-p-4 lg-mt-4 lg-pcard-panels__my-card-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-pcard-panels__my-card-panel-heading">Statements</h3>
        <table className="lg-table"><thead><tr>{['Statement', 'Period end', 'Lines', 'Imported', 'Posted', 'Status', ''].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{sts.map((s) => <tr key={s.id}><td className="lg-td">{s.statementRef}</td><td className="lg-td">{String(s.periodEnd).slice(0, 10)}</td><td className="lg-td">{s.lines}</td>{num(s.importedTotal)}{num(s.postedTotal)}<td className="lg-td">{s.status}{s.settledOn ? ` ${String(s.settledOn).slice(0, 10)}` : ''}</td>
            <td className="lg-td"><button type="button" className="lg-btn--ghost" onClick={async () => setRec(await api.pcReconciliation(s.id))}>Reconciliation</button>{canManage && s.status === 'open' && <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.pcSettle(s.id), (r) => `Settled ${fmtMoney(r.settled)}, journal ${r.journalNumber}.`)}>Settle</button>}</td></tr>)}</tbody></table>
        {rec && <div className="lg-fs-md lg-mt-2">
          <div>{rec.statementRef}: imported {fmtMoney(rec.importedTotal)}{rec.fileTotal != null ? ` against the statement's ${fmtMoney(rec.fileTotal)} (${rec.fileAgrees ? 'agrees' : 'does not agree'})` : ''}; posted {fmtMoney(rec.posted)}; not yet posted {fmtMoney(rec.unposted)}. Card liability balance {fmtMoney(rec.liabilityBalance)}.</div>
          <table className="lg-table lg-mt-2" ><thead><tr>{['Cardholder', 'Card', 'Lines', 'Total', 'Posted', 'Over limit', 'No receipt'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
            <tbody>{rec.byCard.map((b: any) => <tr key={b.last4 + b.cardholder}><td className="lg-td">{b.cardholder}</td><td className="lg-td">{b.last4}</td><td className="lg-td">{b.n}</td>{num(b.total)}<td className="lg-td">{b.posted}</td><td className="lg-td">{b.overLimit}</td><td className="lg-td">{b.noReceipt}</td></tr>)}</tbody></table>
        </div>}
      </div>
      <div className="lg-p-4 lg-mt-4 lg-pcard-panels__my-card-panel-box">
        <h3 className="lg-fs-lg lg-text-brand lg-pcard-panels__my-card-panel-heading">Cards</h3>
        <table className="lg-table"><thead><tr>{['Cardholder', 'Card', 'Single limit', 'Monthly limit', 'Spent this month', 'Status'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{cards.map((c) => <tr key={c.id}><td className="lg-td">{c.holderName}</td><td className="lg-td">{c.last4}</td>{num(c.singleLimit)}{num(c.monthlyLimit)}{num(c.spentThisMonth)}<td className="lg-td">{c.status}</td></tr>)}</tbody></table>
        {canManage && <div className="lg-flex lg-gap-2 lg-wrap lg-items-end lg-mt-2">
          <label className="lg-label">Cardholder<select className="lg-input" value={card.holderUserId} onChange={(e) => setCard({ ...card, holderUserId: e.target.value })}><option value="">Choose…</option>{users.map((u) => <option key={u.id} value={u.id}>{u.displayName || u.username}</option>)}</select></label>
          <label className="lg-label">Last four digits<input className="lg-input lg-pcard-panels__card-statements-panel-input-2" value={card.last4} onChange={(e) => setCard({ ...card, last4: e.target.value })} /></label>
          <label className="lg-label">Single limit<input className="lg-input lg-pcard-panels__my-card-panel-input" value={card.singleLimit} onChange={(e) => setCard({ ...card, singleLimit: e.target.value })} /></label>
          <label className="lg-label">Monthly limit<input className="lg-input lg-pcard-panels__my-card-panel-input" value={card.monthlyLimit} onChange={(e) => setCard({ ...card, monthlyLimit: e.target.value })} /></label>
          <label className="lg-label">Default account<input className="lg-input lg-pcard-panels__my-card-panel-input-2" value={card.defaultAccountCode} onChange={(e) => setCard({ ...card, defaultAccountCode: e.target.value })} /></label>
          <button type="button" className="lg-btn--ghost" disabled={busy} onClick={() => act(() => api.pcSaveCard({ ...card, singleLimit: Number(card.singleLimit), monthlyLimit: Number(card.monthlyLimit) }), () => 'Card saved.')}>Add card</button>
        </div>}
      </div>
    </div>
  );
}

export function CardReportsPanel() {
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const [m, setM] = useState<any>(null);
  const [u, setU] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const run = async () => { try { setErr(null); setM(await api.pcMonthly(month)); setU(await api.pcUnreconciled()); } catch (e: any) { setErr(e.message); } };
  useEffect(() => { run(); }, []);
  return (
    <div className="lg-p-4 lg-mt-4 lg-pcard-panels__my-card-panel-box">
      {err && <div className="lg-err" role="alert">{err}</div>}
      <div className="lg-flex lg-gap-2 lg-items-end">
        <label className="lg-label">Month<input type="month" className="lg-input" value={month} onChange={(e) => setMonth(e.target.value)} /></label>
        <button type="button" className="lg-btn" onClick={run}>Run</button>
      </div>
      {m && <><h3 className="lg-mt-3 lg-fs-lg lg-text-brand lg-pcard-panels__my-card-panel-heading">Card transactions in {m.month}</h3>
        <table className="lg-table"><thead><tr>{['Date', 'Supplier', 'Description', 'Amount', 'Cardholder', 'Status'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{m.rows.map((r: any, i: number) => <tr key={i}><td className="lg-td">{String(r.txnDate).slice(0, 10)}</td><td className="lg-td">{r.supplier}</td><td className="lg-td">{r.description || r.businessPurpose || ''}</td>{num(r.amount)}<td className="lg-td">{r.cardholder} ({r.last4})</td><td className="lg-td">{STATUS[r.status] || r.status}</td></tr>)}
            <tr><td className="lg-td lg-fw-700" colSpan={3}>Total</td>{num(m.total)}<td className="lg-td" colSpan={2}></td></tr></tbody></table></>}
      {u && <><h3 className="lg-mt-3 lg-fs-lg lg-text-brand lg-pcard-panels__my-card-panel-heading">Not yet reconciled or posted</h3>
        <table className="lg-table"><thead><tr>{['Date', 'Supplier', 'Amount', 'Cardholder', 'Days', 'Waiting for'].map((h) => <th key={h} className="lg-th--last">{h}</th>)}</tr></thead>
          <tbody>{u.rows.map((r: any, i: number) => <tr key={i}><td className="lg-td">{String(r.txnDate).slice(0, 10)}</td><td className="lg-td">{r.supplier}</td>{num(r.amount)}<td className="lg-td">{r.cardholder}</td><td className="lg-td">{r.daysOld}</td><td className="lg-td">{r.waitingFor}</td></tr>)}</tbody></table></>}
    </div>
  );
}
