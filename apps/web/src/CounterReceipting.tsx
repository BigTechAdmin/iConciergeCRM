import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api';
import { DataGrid, GridCol, emptyState } from './DataGrid';
import { DateInput } from './DateInput';
import { Drawer } from './Drawer';
import { useConfirm } from './Dialog';
import { ScreenTabs } from './ScreenTabs';
import { readCsvFile, encodingNotice } from './csv-encoding.mjs';
import { StatusChip, fmtDate, fmtDateTime, fmtMoney, useFlash } from './ui';
import { CardFields, cardPayDto, cardReady, useHostedCardEntry } from './CardFields';
import { chargeOnPinPad, useEftpos } from './Eftpos';
import './styles/screens/counter-receipting.css';

/* =============================================================================
 * COUNTER RECEIPTING BY RECEIPT TYPE (build 58, Changes for Claude version 18).
 *
 *   CounterReceipt       take a receipt over the counter: one or more receipt
 *                        types, paid by one or more tenders at once, printed on
 *                        a slip printer or A4 and emailed, either or both
 *   ReceiptTypesAdmin    the council's receipting codes, where their money goes,
 *                        GST codes, how receipts look, and loading a list from a
 *                        spreadsheet saved as CSV
 *   ReceiptEnquiry       find any receipt, whether it was taken by receipting code
 *                        or matched to a rates assessment, a debtor or a fee
 *   CashReconciliation   the day's banking: what each cashier's receipts say
 *                        against what was counted, the cheques for the deposit
 *                        slip, and what the receipting codes took by account
 *   printSessionReport   the close-off report for one cashier's session
 * ===========================================================================*/
const TENDERS = [
  { code: 'cash', label: 'Cash' }, { code: 'cheque', label: 'Cheque' }, { code: 'eftpos', label: 'EFTPOS' },
  { code: 'card', label: 'Credit card' }, { code: 'money_order', label: 'Money order' },
];
const tenderLabel = (t: string) => TENDERS.find((x) => x.code === t)?.label || (t === 'other' ? 'Other' : t);
const errText = (e: any) => String(e?.message || e || 'That did not work.');
const num = (v: any) => (v === '' || v == null || !Number.isFinite(Number(v)) ? 0 : Math.round(Number(v) * 100) / 100);
const escHtml = (s: any) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] as string));

/** Print a piece of HTML without leaving the screen: a hidden frame, printed, then removed. */
export function printHtml(html: string, format: 'slip' | 'a4' = 'a4') {
  const page = format === 'slip'
    ? '@page { size: 80mm auto; margin: 3mm; } body { width: 72mm; font-size: 11px; }'
    : '@page { size: A4; margin: 15mm; } body { font-size: 12px; }';
  const doc = `<!doctype html><html><head><meta charset="utf-8"><title>Print</title><style>
    body { font-family: Arial, sans-serif; color: black; margin: 0; } ${page}
    h1 { font-size: 1.35em; margin: 0 0 2px; } h2 { font-size: 1.15em; margin: 10px 0 4px; } h3 { font-size: 1em; margin: 10px 0 4px; }
    table { width: 100%; border-collapse: collapse; } td, th { padding: 2px 3px; vertical-align: top; text-align: left; }
    th { border-bottom: 1px solid black; } .r { text-align: right; } .tot td { border-top: 1px solid black; font-weight: bold; }
    .muted { color: dimgray; } .small { font-size: 0.85em; } .grid td, .grid th { border: 1px solid silver; } .gap { margin-top: 8px; } .sign { margin-top: 24px; }
  </style></head><body>${html}</body></html>`;
  const f = document.createElement('iframe');
  f.setAttribute('aria-hidden', 'true'); f.className = 'lg-cr-print-frame';
  document.body.appendChild(f);
  const d = f.contentWindow?.document; if (!d) return;
  d.open(); d.write(doc); d.close();
  setTimeout(() => { try { f.contentWindow?.focus(); f.contentWindow?.print(); } finally { setTimeout(() => f.remove(), 2000); } }, 250);
}

/** The receipt itself, for the slip printer or A4. */
export function receiptHtml(r: any) {
  const lines = (r.lines || []).map((l: any) => `<tr><td>${escHtml(l.receiptTypeCode)} ${escHtml(l.description)}${l.reference ? `<br><span class="small">${escHtml(l.reference)}</span>` : ''}${Number(l.quantity) !== 1 ? `<br><span class="small">${Number(l.quantity)} x ${fmtMoney(l.unitAmount)}</span>` : ''}${l.linkedReceiptNumber ? `<br><span class="small">Receipt ${escHtml(l.linkedReceiptNumber)}</span>` : ''}</td><td class="r">${fmtMoney(l.amount)}</td></tr>`).join('');
  const tenders = (r.tenders || []).map((t: any) => `<tr><td>${escHtml(tenderLabel(t.tender))}${t.chequeNumber ? ` ${escHtml(t.chequeNumber)}` : ''}${t.cardLast4 ? ` ending ${escHtml(t.cardLast4)}` : ''}${t.authCode ? `<br><span class="small">Approved, auth ${escHtml(t.authCode)}${t.bankReceipt ? `, bank receipt ${escHtml(t.bankReceipt)}` : ''}</span>` : ''}</td><td class="r">${fmtMoney(t.amount)}</td></tr>`).join('');
  return `<h1>${escHtml(r.council?.name || '')}</h1>${r.council?.abn ? `<div>ABN ${escHtml(r.council.abn)}</div>` : ''}
    <h2>Tax invoice and receipt</h2>
    <div><b>${escHtml(r.receiptNumber)}</b> &middot; ${escHtml(fmtDateTime(r.createdAt))}</div>
    ${r.payerName ? `<div>Received from ${escHtml(r.payerName)}</div>` : ''}${r.location ? `<div class="muted small">${escHtml(r.location)}${r.cashier ? `, ${escHtml(r.cashier)}` : ''}</div>` : ''}
    <table class="gap"><tbody>${lines}
      <tr class="tot"><td>Total</td><td class="r">${fmtMoney(r.total)}</td></tr>
      <tr><td>GST included</td><td class="r">${fmtMoney(r.gstTotal)}</td></tr></tbody></table>
    <h3>Paid by</h3><table><tbody>${tenders}${Number(r.change) > 0 ? `<tr><td>Change</td><td class="r">${fmtMoney(r.change)}</td></tr>` : ''}</tbody></table>
    ${r.status === 'reversed' ? '<p><b>This receipt has been reversed.</b></p>' : ''}
    ${Number(r.printCount) > 0 ? '<p class="small muted">Copy</p>' : ''}
    ${r.footer ? `<p class="small">${escHtml(r.footer)}</p>` : ''}<p>Thank you.</p>`;
}

async function printReceipt(r: any, format: 'slip' | 'a4') {
  printHtml(receiptHtml(r), format);
  await api.rcPrinted(r.id).catch(() => undefined);
}

/* ============================================================ TAKE A RECEIPT */
type Line = { key: number; typeId: string; quantity: string; amount: string; reference: string; assessmentNumber: string; debtorNumber: string };
type Tender = { key: number; tender: string; amount: string; chequeNumber: string; drawer: string; bankBsb: string; cardLast4: string; eftposTransactionId?: string; approved?: string };
let seq = 1;
const newLine = (): Line => ({ key: seq++, typeId: '', quantity: '1', amount: '', reference: '', assessmentNumber: '', debtorNumber: '' });
const newTender = (tender = 'cash'): Tender => ({ key: seq++, tender, amount: '', chequeNumber: '', drawer: '', bankBsb: '', cardLast4: '' });

export function CounterReceipt({ canEdit }: { canEdit: boolean }) {
  const [types, setTypes] = useState<any[]>([]);
  const [settings, setSettings] = useState<any>(null);
  /* Build 59 (Changes v19): "The Name field must be mandatory and must have lookup
     to the customer record with an option to add new customer." */
  const [customer, setCustomer] = useState<{ id: string; name: string; email?: string; customerNumber?: string } | null>(null);
  const [payerEmail, setPayerEmail] = useState('');
  /* "Credit card payment must be an interactive live payment made via a payment
     gateway with confirmation", and EFTPOS through the counter's PIN pad. */
  const [card, setCard] = useState<any>({});
  const [gwMode, setGwMode] = useState('');
  const hosted = useHostedCardEntry();
  const eftpos = useEftpos();
  const [pinPad, setPinPad] = useState('');
  const [pinMsg, setPinMsg] = useState<string | null>(null);
  const [lines, setLines] = useState<Line[]>([newLine()]);
  const [tenders, setTenders] = useState<Tender[]>([newTender()]);
  const [print, setPrint] = useState(true);
  const [email, setEmail] = useState(false);
  const [format, setFormat] = useState<'slip' | 'a4'>('slip');
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<any | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  useEffect(() => {
    api.rcTypes().then(setTypes).catch((e: any) => setErr(`The receipting codes could not be loaded, so no receipt can be taken. ${errText(e)}`));
    api.rcSettings().then((s: any) => { setSettings(s); setPrint(s.printByDefault !== false); setEmail(!!s.emailByDefault); setFormat(s.defaultFormat === 'a4' ? 'a4' : 'slip'); }).catch(() => undefined);
    api.paymentGateways().then((gs: any[]) => { const d = gs.find((g) => g.isDefault) || gs[0]; setGwMode(d?.mode || ''); }).catch(() => undefined);
  }, []);
  useEffect(() => { if (!pinPad && eftpos.terminals.length) setPinPad(eftpos.terminals[0].id); }, [eftpos.terminals.length]);
  const byId = useMemo(() => new Map(types.map((t) => [t.id, t])), [types]);
  const shown = useMemo(() => { const f = filter.trim().toLowerCase(); return f ? types.filter((t) => `${t.code} ${t.description}`.toLowerCase().includes(f)) : types; }, [types, filter]);
  const total = num(lines.reduce((a, l) => a + num(l.amount), 0));
  const tendered = num(tenders.reduce((a, t) => a + num(t.amount), 0));
  const cash = num(tenders.filter((t) => t.tender === 'cash').reduce((a, t) => a + num(t.amount), 0));
  const owing = num(total - tendered);
  const change = tendered > total ? num(tendered - total) : 0;
  const changeTooBig = change > 0 && change > cash + 0.001;
  const setLine = (k: number, p: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === k ? { ...l, ...p } : l)));
  const setTender = (k: number, p: Partial<Tender>) => setTenders((ts) => ts.map((t) => (t.key === k ? { ...t, ...p } : t)));
  const chooseType = (l: Line, id: string) => {
    const t = byId.get(id); const q = num(l.quantity) || 1;
    setLine(l.key, { typeId: id, amount: t?.defaultAmount != null && Number(t.defaultAmount) > 0 ? String(num(Number(t.defaultAmount) * q)) : l.amount });
  };
  const setQty = (l: Line, q: string) => {
    const t = byId.get(l.typeId);
    setLine(l.key, { quantity: q, ...(t?.defaultAmount != null && Number(t.defaultAmount) > 0 && num(q) > 0 ? { amount: String(num(Number(t.defaultAmount) * num(q))) } : {}) });
  };
  const fillRest = (k: number) => { const others = num(tenders.filter((t) => t.key !== k).reduce((a, t) => a + num(t.amount), 0)); setTender(k, { amount: String(Math.max(0, num(total - others))) }); };
  const cardTenders = tenders.filter((t) => t.tender === 'card' && num(t.amount) > 0);
  const why = !canEdit ? 'Your role does not allow taking receipts.' : !customer ? 'Choose who is paying: find their customer record, or add them as a new customer.' : !lines.some((l) => l.typeId) ? 'Choose a receipting code.' : !(total > 0) ? 'Enter the amounts.'
    : owing > 0.004 ? `${fmtMoney(owing)} is still to be paid.` : changeTooBig ? 'Change is only given from cash. Reduce the cheque, EFTPOS or card amount.'
    : cardTenders.length > 1 ? 'Take one credit card payment per receipt. For two cards, take two receipts.'
    : cardTenders.length && !cardReady(card) ? 'Enter the card number, expiry and CVN.'
    : email && !payerEmail.trim() ? 'Enter the email address, or untick Email.' : undefined;
  async function take() {
    setBusy(true); setErr(null);
    try {
      /* EFTPOS on the PIN pad first: the amount goes to the terminal, the customer taps
         or inserts, and only an approved payment is written onto the receipt. */
      const ts = tenders.map((t) => ({ ...t }));
      if (eftpos.enabled && pinPad) {
        for (const t of ts.filter((x) => x.tender === 'eftpos' && num(x.amount) > 0 && !x.eftposTransactionId)) {
          const r = await chargeOnPinPad(pinPad, num(t.amount), setPinMsg);
          if (r.status !== 'approved') {
            setPinMsg(null); setTenders(ts);
            throw new Error(r.status === 'declined' ? `The bank declined the card on the PIN pad: ${r.responseText || 'declined'}. Nothing was receipted.` : r.status === 'unknown' ? (r.lastError || 'The outcome is not known. Check the PIN pad before charging again.') : `${r.lastError || r.responseText || r.status}. Nothing was receipted.`);
          }
          t.eftposTransactionId = r.id; t.approved = [r.cardType, r.panMasked, r.authCode ? `auth ${r.authCode}` : ''].filter(Boolean).join(' ');
          setTenders(ts.map((x) => ({ ...x })));
        }
        setPinMsg(null);
      }
      const r = await api.rcCreate({
        customerId: customer!.id, payerName: customer!.name, payerEmail, email,
        lines: lines.filter((l) => l.typeId).map((l) => ({ receiptTypeId: l.typeId, quantity: l.quantity, amount: l.amount, reference: l.reference, assessmentNumber: l.assessmentNumber, debtorNumber: l.debtorNumber })),
        tenders: ts.filter((t) => num(t.amount) > 0).map((t) => ({ tender: t.tender, amount: t.amount, chequeNumber: t.chequeNumber, drawer: t.drawer, bankBsb: t.bankBsb, cardLast4: t.cardLast4,
          ...(t.eftposTransactionId ? { eftposTransactionId: t.eftposTransactionId } : {}),
          ...(t.tender === 'card' ? { ...cardPayDto(card), cardHolder: card.cardHolder || customer!.name } : {}) })),
      });
      setDone(r);
      if (print) await printReceipt(r, format);
      setFlash(`Receipt ${r.receiptNumber} for ${fmtMoney(r.total)}.${r.change > 0 ? ` Change ${fmtMoney(r.change)}.` : ''}${r.emailed ? (r.emailed.sent ? ` Emailed to ${r.emailed.to}.` : ` Not emailed: ${r.emailed.reason}`) : ''}`);
      setLines([newLine()]); setTenders([newTender()]); setCustomer(null); setPayerEmail(''); setCard({});
    } catch (e: any) { setPinMsg(null); setErr(errText(e)); } finally { setBusy(false); }
  }
  return (
    <div className="lg-cr">
      {flashRegion}
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      {done && <div className="lg-cr__done lg-mb-3" role="status">
        <b>Receipt {done.receiptNumber}</b> for {fmtMoney(done.total)}{done.change > 0 ? `, change ${fmtMoney(done.change)}` : ''}.
        {(done.problems || []).map((p: string, i: number) => <div key={i} className="lg-text-danger lg-fs-sm">{p}</div>)}
        <span className="lg-cr__actions">
          <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => printReceipt(done, 'slip')}>Print slip</button>
          <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => printReceipt(done, 'a4')}>Print A4</button>
          <EmailButton receipt={done} onSent={(m) => setFlash(m)} onError={setErr} />
        </span>
      </div>}
      <section className="lg-cr__box" aria-labelledby="cr-payer">
        <h3 id="cr-payer" className="lg-cr__h">Received from</h3>
        <div className="lg-cr__row">
          <PayerLookup value={customer} onChange={(c) => { setCustomer(c); setPayerEmail(c?.email || ''); }} canAdd={canEdit} />
          <label className="lg-label">Email for the receipt<input className="lg-input" type="email" value={payerEmail} onChange={(e) => setPayerEmail(e.target.value)} placeholder="name@example.com" /></label>
        </div>
      </section>
      <section className="lg-cr__box" aria-labelledby="cr-lines">
        <h3 id="cr-lines" className="lg-cr__h">What is being paid for</h3>
        <label className="lg-label lg-cr__filter">Find a receipting code<input className="lg-input" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Type a code or a word, for example bin or 10.7" /></label>
        <table className="lg-table lg-cr__lines"><thead><tr><th>Receipting code</th><th>Quantity</th><th>Details</th><th>Amount</th><th><span className="lg-sr-only">Remove</span></th></tr></thead>
          <tbody>{lines.map((l, i) => {
            const t = byId.get(l.typeId);
            return (<tr key={l.key}>
              <td><select className="lg-input" aria-label={`Receipting code, line ${i + 1}`} value={l.typeId} onChange={(e) => chooseType(l, e.target.value)}>
                <option value="">Choose…</option>
                {(t && !shown.includes(t) ? [t, ...shown] : shown).map((x) => <option key={x.id} value={x.id}>{x.code} {x.description}{x.defaultAmount != null && Number(x.defaultAmount) > 0 ? ` (${fmtMoney(x.defaultAmount)})` : ''}</option>)}
              </select>{t && <div className="lg-fs-xs lg-text-muted">{t.destinationName}{t.gstName ? `, ${t.gstName}` : ''}</div>}</td>
              <td><input className="lg-input lg-cr__qty" aria-label={`Quantity, line ${i + 1}`} inputMode="decimal" value={l.quantity} onChange={(e) => setQty(l, e.target.value)} /></td>
              <td>{t?.behaviour === 'rates'
                ? <input className="lg-input" aria-label={`Assessment number, line ${i + 1}`} placeholder="Assessment number" value={l.assessmentNumber} onChange={(e) => setLine(l.key, { assessmentNumber: e.target.value })} />
                : t?.behaviour === 'debtor'
                  ? <input className="lg-input" aria-label={`Debtor number, line ${i + 1}`} placeholder="Debtor number" value={l.debtorNumber} onChange={(e) => setLine(l.key, { debtorNumber: e.target.value })} />
                  : <input className="lg-input" aria-label={`Reference, line ${i + 1}`} placeholder={t?.referenceLabel || 'Reference (optional)'} value={l.reference} onChange={(e) => setLine(l.key, { reference: e.target.value })} />}</td>
              <td><input className="lg-input lg-text-right lg-cr__amt" aria-label={`Amount, line ${i + 1}`} inputMode="decimal" value={l.amount} onChange={(e) => setLine(l.key, { amount: e.target.value })} placeholder="0.00" /></td>
              <td><button type="button" className="lg-btn--ghost lg-btn--sm" data-edit-action="remove" title={lines.length === 1 ? 'A receipt needs at least one line.' : undefined} disabled={lines.length === 1} onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}>Remove</button></td>
            </tr>);
          })}</tbody>
          <tfoot><tr><td colSpan={3}><button type="button" className="lg-btn--ghost lg-btn--sm" data-edit-action="add" onClick={() => setLines((ls) => [...ls, newLine()])}>+ Add another receipting code</button></td><td className="lg-fw-700 lg-cr__foot-amt">{fmtMoney(total)}</td><td /></tr></tfoot>
        </table>
      </section>
      <section className="lg-cr__box" aria-labelledby="cr-tenders">
        <h3 id="cr-tenders" className="lg-cr__h">How it is paid</h3>
        <p className="lg-hint lg-mt-0">Add a line for each way the customer pays: for example part cash and part EFTPOS. Change is given from cash.</p>
        <table className="lg-table lg-cr__lines"><thead><tr><th>Paid by</th><th>Amount</th><th>Details</th><th><span className="lg-sr-only">Actions</span></th></tr></thead>
          <tbody>{tenders.map((t, i) => (<tr key={t.key}>
            <td><select className="lg-input" aria-label={`Paid by, payment ${i + 1}`} value={t.tender} onChange={(e) => setTender(t.key, { tender: e.target.value })}>{TENDERS.map((x) => <option key={x.code} value={x.code}>{x.label}</option>)}</select></td>
            <td><input className="lg-input lg-text-right lg-cr__amt" aria-label={`Amount, payment ${i + 1}`} inputMode="decimal" value={t.amount} onChange={(e) => setTender(t.key, { amount: e.target.value })} placeholder="0.00" /></td>
            <td className="lg-cr__tender-details">
              {t.tender === 'cheque' && <><input className="lg-input" aria-label={`Cheque number, payment ${i + 1}`} placeholder="Cheque number" value={t.chequeNumber} onChange={(e) => setTender(t.key, { chequeNumber: e.target.value })} />
                <input className="lg-input" aria-label={`Drawer, payment ${i + 1}`} placeholder="Drawer (optional)" value={t.drawer} onChange={(e) => setTender(t.key, { drawer: e.target.value })} />
                <input className="lg-input lg-cr__bsb" aria-label={`BSB, payment ${i + 1}`} placeholder="BSB" value={t.bankBsb} onChange={(e) => setTender(t.key, { bankBsb: e.target.value })} /></>}
              {t.tender === 'card' && <span className="lg-hint">Taken live through the payment gateway when you take the receipt. Card details are below.</span>}
              {t.tender === 'eftpos' && (t.approved ? <span className="lg-text-success">Approved on the PIN pad: {t.approved}</span>
                : eftpos.enabled && pinPad ? <span className="lg-hint">Sent to the PIN pad when you take the receipt.</span>
                : <><input className="lg-input lg-cr__bsb" aria-label={`Last four digits of the card, payment ${i + 1}`} placeholder="Last 4 digits (optional)" maxLength={4} value={t.cardLast4} onChange={(e) => setTender(t.key, { cardLast4: e.target.value })} /><span className="lg-hint"> Taken on a separate terminal.</span></>)}
            </td>
            <td className="lg-cr__row-actions">
              <button type="button" className="lg-btn--ghost lg-btn--sm" data-edit-action="fill" onClick={() => fillRest(t.key)}>Exact amount</button>
              <button type="button" className="lg-btn--ghost lg-btn--sm" data-edit-action="remove" title={tenders.length === 1 ? 'A receipt needs at least one payment.' : undefined} disabled={tenders.length === 1} onClick={() => setTenders((ts) => ts.filter((x) => x.key !== t.key))}>Remove</button>
            </td>
          </tr>))}</tbody>
          <tfoot><tr><td><button type="button" className="lg-btn--ghost lg-btn--sm" data-edit-action="add" onClick={() => setTenders((ts) => [...ts, newTender(ts.some((x) => x.tender === 'cash') ? 'eftpos' : 'cash')])}>+ Add another payment</button></td><td className="lg-fw-700 lg-cr__foot-amt">{fmtMoney(tendered)}</td><td colSpan={2} /></tr></tfoot>
        </table>
        {tenders.some((t) => t.tender === 'eftpos') && eftpos.enabled && eftpos.terminals.length > 0 && (
          <label className="lg-label lg-cr__pinpad">PIN pad<select className="lg-input" value={pinPad} onChange={(e) => setPinPad(e.target.value)}>
            {eftpos.terminals.map((x: any) => <option key={x.id} value={x.id}>{x.name}{x.location ? `, ${x.location}` : ''}</option>)}
            <option value="">A separate terminal (record it only)</option></select></label>)}
        {pinMsg && <div className="lg-cr__pinmsg" role="status">{pinMsg}</div>}
        {cardTenders.length > 0 && (
          <div className="lg-cr__card">
            <h4 className="lg-cr__h">Credit card, {fmtMoney(num(cardTenders[0].amount))}</h4>
            <CardFields v={card} set={(patch) => setCard((p: any) => ({ ...p, ...patch }))} holderDefault={customer?.name} testMode={gwMode === 'simulator'} />
            <p className="lg-hint">{hosted ? 'The bank\'s page opens when you take the receipt.' : 'The card is charged when you take the receipt, and the receipt is written only once the bank approves it.'}</p>
          </div>)}
        <div className="lg-cr__summary" aria-live="polite">
          <span>Total <b>{fmtMoney(total)}</b></span>
          <span>Paid <b>{fmtMoney(tendered)}</b></span>
          {owing > 0.004 ? <span className="lg-text-danger">Still to pay <b>{fmtMoney(owing)}</b></span> : <span>Change <b>{fmtMoney(change)}</b></span>}
        </div>
      </section>
      <section className="lg-cr__box lg-cr__finish">
        <label className="lg-cr__check"><input type="checkbox" checked={print} onChange={(e) => setPrint(e.target.checked)} /> Print the receipt</label>
        <select className="lg-input lg-cr__format" aria-label="Printer" value={format} onChange={(e) => setFormat(e.target.value === 'a4' ? 'a4' : 'slip')}><option value="slip">Slip printer (80 mm)</option><option value="a4">A4</option></select>
        <label className="lg-cr__check"><input type="checkbox" checked={email} onChange={(e) => setEmail(e.target.checked)} /> Email the receipt</label>
        <button type="button" className="lg-btn" title={why} disabled={busy} onClick={() => (why ? setErr(why) : take())}>{busy ? 'Receipting…' : `Take ${fmtMoney(total)}`}</button>
        {settings === null && <span className="lg-hint">Loading the receipting settings…</span>}
      </section>
    </div>
  );
}

/** Who is paying: a customer record found by name, number, email or phone, or a new one added on the spot. */
function PayerLookup({ value, onChange, canAdd }: { value: any; onChange: (c: any) => void; canAdd: boolean }) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<any[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [n, setN] = useState<any>({ kind: 'person', firstName: '', lastName: '', businessName: '', email: '', mobile: '', consent: false });
  const [err, setErr] = useState<string | null>(null);
  const timer = useRef<any>(null);
  useEffect(() => {
    clearTimeout(timer.current);
    if (value || q.trim().length < 2) { setHits(null); return; }
    timer.current = setTimeout(() => { api.searchCustomers(q.trim()).then(setHits).catch(() => setHits([])); }, 250);
    return () => clearTimeout(timer.current);
  }, [q, value]);
  async function add() {
    setErr(null);
    const person = n.kind === 'person';
    if (person ? !n.firstName.trim() || !n.lastName.trim() : !n.businessName.trim()) { setErr(person ? 'Enter the first and last name.' : 'Enter the business name.'); return; }
    if (!n.consent) { setErr('Tick that the customer agrees to their details being kept.'); return; }
    try {
      const dto: any = person ? { kind: 'person', first_name: n.firstName.trim(), last_name: n.lastName.trim() } : { kind: 'organisation', business_name: n.businessName.trim() };
      if (n.email.trim()) dto.email = n.email.trim();
      if (n.mobile.trim()) dto.mobile = n.mobile.trim();
      const r = await api.createCustomer({ ...dto, consentGiven: true });
      onChange({ id: r.id, name: person ? `${n.firstName.trim()} ${n.lastName.trim()}` : n.businessName.trim(), email: n.email.trim() });
      setAdding(false); setQ('');
    } catch (e: any) { setErr(errText(e)); }
  }
  if (value) return (
    <div className="lg-cr__payer">
      <span className="lg-label">Name<span className="lg-req" aria-hidden="true"> *</span></span>
      <div className="lg-cr__payer-chosen"><b>{value.name}</b>{value.customerNumber ? <span className="lg-text-muted"> {value.customerNumber}</span> : null}
        <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => onChange(null)}>Change</button></div>
    </div>);
  return (
    <div className="lg-cr__payer">
      <label className="lg-label">Name<span className="lg-req" aria-hidden="true"> *</span>
        <input className="lg-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find the customer: name, number, email or phone" aria-required="true" /></label>
      {hits && <ul className="lg-cr__hits" role="listbox" aria-label="Customers found">
        {hits.slice(0, 8).map((h) => <li key={h.id}><button type="button" className="lg-cr__hit" onClick={() => onChange({ id: h.id, name: h.name, email: h.email, customerNumber: h.customerNumber })}>
          <b>{h.name}</b> <span className="lg-text-muted">{[h.customerNumber, h.email, h.address].filter(Boolean).join(', ')}</span></button></li>)}
        {!hits.length && <li className="lg-hint">No customer found.</li>}
      </ul>}
      {canAdd && !adding && <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => { setAdding(true); const parts = q.trim().split(/\s+/); setN((x: any) => ({ ...x, firstName: parts[0] || '', lastName: parts.slice(1).join(' ') })); }}>+ Add a new customer</button>}
      {adding && <div className="lg-cr__newcust">
        {err && <div className="lg-err" role="alert">{err}</div>}
        <label className="lg-label">This customer is<select className="lg-input" value={n.kind} onChange={(e) => setN({ ...n, kind: e.target.value })}><option value="person">A person</option><option value="organisation">A business or organisation</option></select></label>
        {n.kind === 'person'
          ? <><label className="lg-label">First name<input className="lg-input" value={n.firstName} onChange={(e) => setN({ ...n, firstName: e.target.value })} /></label>
              <label className="lg-label">Last name<input className="lg-input" value={n.lastName} onChange={(e) => setN({ ...n, lastName: e.target.value })} /></label></>
          : <label className="lg-label">Business name<input className="lg-input" value={n.businessName} onChange={(e) => setN({ ...n, businessName: e.target.value })} /></label>}
        <label className="lg-label">Email<input className="lg-input" type="email" value={n.email} onChange={(e) => setN({ ...n, email: e.target.value })} /></label>
        <label className="lg-label">Mobile (optional)<input className="lg-input" value={n.mobile} onChange={(e) => setN({ ...n, mobile: e.target.value })} /></label>
        <label className="lg-cr__check"><input type="checkbox" checked={n.consent} onChange={(e) => setN({ ...n, consent: e.target.checked })} /> The customer agrees to the council keeping these details</label>
        <span className="lg-cr__actions"><button type="button" className="lg-btn lg-btn--sm" onClick={add}>Add the customer</button><button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => setAdding(false)}>Cancel</button></span>
      </div>}
    </div>);
}

function EmailButton({ receipt, onSent, onError }: { receipt: any; onSent: (m: string) => void; onError: (m: string) => void }) {
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState(receipt.payerEmail || '');
  if (!open) return <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => setOpen(true)}>Email</button>;
  return (<span className="lg-cr__email">
    <input className="lg-input" type="email" aria-label="Email the receipt to" value={to} onChange={(e) => setTo(e.target.value)} placeholder="name@example.com" />
    <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={async () => {
      if (!to.trim()) { onError('Enter the email address to send the receipt to.'); return; }
      try { const r = await api.rcEmail(receipt.id, to); if (r.sent) { onSent(`Receipt ${receipt.receiptNumber} emailed to ${r.to}.`); setOpen(false); } else onError(`Not emailed: ${r.reason}`); } catch (e: any) { onError(errText(e)); }
    }}>Send</button>
  </span>);
}

/* ============================================================ RECEIPT TYPES */
export function ReceiptTypesAdmin({ canConfig }: { canConfig: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [dests, setDests] = useState<any[]>([]);
  const [gst, setGst] = useState<any[]>([]);
  const [settings, setSettings] = useState<any>(null);
  const [edit, setEdit] = useState<any | null>(null);
  const [err, setErr] = useState<string | null>(null);
  /* Build 59 (Changes v19): "In the receipt codes query, please provide the ability to
     add, view, edit or delete any or all of the receipt codes (in bulk)." */
  const [picked, setPicked] = useState<string[]>([]);
  const [bulkSet, setBulkSet] = useState<any | null>(null);
  const confirm = useConfirm();
  const fileRef = useRef<HTMLInputElement>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const load = () => Promise.all([api.rcTypes(true), api.rcDestinations(), api.rcGstCodes(), api.rcSettings()])
    .then(([t, d, g, s]) => { setRows(t); setDests(d); setGst(g); setSettings(s); setErr(null); }).catch((e: any) => setErr(errText(e)));
  useEffect(() => { load(); }, []);
  const importCsv = async (f?: File) => {
    if (fileRef.current) fileRef.current.value = '';
    if (!f) return;
    /* readCsvFile, not f.text(): a spreadsheet saved as CSV from Excel is usually Windows-1252, not UTF-8 (see csv-encoding.mjs). */
    try { const read = await readCsvFile(f); const note = encodingNotice(read); const r = await api.rcImportTypes(read.text); setFlash(`${r.added} receipting codes added and ${r.updated} updated${r.markedNotInUse ? `; ${r.markedNotInUse} marked not in use (their description says not to use them)` : ''}.${r.problems?.length ? ` ${r.problems.length} rows need a look: ${r.problems.slice(0, 3).join(' ')}` : ''}${note ? ` ${note}` : ''}`); load(); }
    catch (e: any) { setErr(errText(e)); }
  };
  const bulk = async (action: 'delete' | 'activate' | 'deactivate', ids: string[]) => {
    if (!ids.length) return;
    if (action === 'delete') {
      const one = ids.length === 1 ? rows.find((r) => r.id === ids[0]) : null;
      const ok = await confirm.ask({
        title: one ? `Delete receipting code ${one.code}?` : `Delete ${ids.length} receipting codes?`,
        consequence: 'A code that has never been used on a receipt is deleted. A code already on a receipt is kept, so the receipt still says what was paid for, and is marked not in use so the counter no longer offers it.',
        confirmLabel: one ? 'Delete it' : `Delete ${ids.length}`, cancelLabel: 'Keep them', danger: true,
      });
      if (ok === null) return;
    }
    try {
      const r = await api.rcBulkTypes({ ids, action });
      setFlash(action === 'delete'
        ? `${r.deleted} deleted.${r.keptNotInUse?.length ? ` ${r.keptNotInUse.length} already on receipts were kept and marked not in use: ${r.keptNotInUse.slice(0, 8).join(', ')}${r.keptNotInUse.length > 8 ? ' and more' : ''}.` : ''}`
        : `${r.changed} marked ${action === 'activate' ? 'in use' : 'not in use'}.`);
      setPicked([]); load();
    } catch (e: any) { setErr(errText(e)); }
  };
  const cols: GridCol[] = [
    { key: 'code', label: 'Code', value: (r) => r.code },
    { key: 'description', label: 'Description' },
    { key: 'destinationCode', label: 'Destination', render: (r) => `${r.destinationCode} ${r.destinationName || ''}`, value: (r) => `${r.destinationCode} ${r.destinationName || ''}` },
    { key: 'glAccount', label: 'Ledger account', render: (r) => r.glAccount ? <span>{r.glAccount}{!r.accountKnown && <span className="lg-cr__warn" title="This account is not in the chart of accounts, so receipts post to the suspense account until it is."> not in the chart</span>}</span> : '', value: (r) => r.glAccount || '' },
    { key: 'defaultAmount', label: 'Default amount', align: 'right', render: (r) => r.defaultAmount != null ? fmtMoney(r.defaultAmount) : '', value: (r) => r.defaultAmount },
    { key: 'gstCode', label: 'GST', render: (r) => r.gstCode ? `${r.gstCode} ${r.gstName || ''}` : '', value: (r) => r.gstCode || '' },
    { key: 'isActive', label: 'In use', render: (r) => <StatusChip label={r.isActive ? 'In use' : 'Not in use'} tone={r.isActive ? 'good' : 'neutral'} />, value: (r) => (r.isActive ? 'In use' : 'Not in use') },
    { key: 'timesUsed', label: 'Times used', align: 'right', defaultHidden: true },
  ];
  return (
    <div className="lg-cr">
      {flashRegion}
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      {confirm.node}
      <p className="lg-mt-0">Receipting codes are the things the counter takes money for that are not already a bill: a new bin, a certificate, a hire fee, a bond. Each has a code, where its money goes, a ledger account, a default amount and a GST code. Each council keeps its own list.</p>
      <ScreenTabs remember="ar.receipttypes" tabs={[
        { key: 'types', label: 'Receipting codes', render: () => <>
          {canConfig && <div className="lg-cr__toolbar lg-mb-3">
            <button type="button" className="lg-btn" onClick={() => setEdit({ code: '', description: '', destinationCode: 'GL', glAccount: '', defaultAmount: '', gstCode: '', isActive: true, notes: '' })}>+ Add a receipting code</button>
            <button type="button" className="lg-btn--ghost" onClick={() => fileRef.current?.click()}>Add or update many from a CSV file</button>
            <input ref={fileRef} type="file" accept=".csv,text/csv" className="lg-sr-only" tabIndex={-1} aria-label="CSV file of receipting codes" onChange={(e) => importCsv(e.target.files?.[0])} />
            <span className="lg-hint">Save the spreadsheet as CSV. Columns: ReceiptCode (or ReceiptType), Description, DestinationModule, GL Number, DefaultAmount, GSTCode. A code already here is updated; nothing is removed.</span>
          </div>}
          {canConfig && picked.length > 0 && <div className="lg-cr__bulkbar lg-mb-3" role="region" aria-label="Chosen receipting codes">
            <b>{picked.length} chosen</b>
            <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => setBulkSet({ destinationCode: '', gstCode: '', glAccount: '', defaultAmount: '', clearGst: false, clearAmount: false })}>Change the chosen</button>
            <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => bulk('activate', picked)}>Mark in use</button>
            <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => bulk('deactivate', picked)}>Mark not in use</button>
            <button type="button" className="lg-btn--danger lg-btn--sm" onClick={() => bulk('delete', picked)}>Delete the chosen</button>
            <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => setPicked([])}>Clear the choice</button>
          </div>}
          <DataGrid gridId="receipting:types" columns={cols} rows={rows} error={err}
            selection={canConfig ? { selected: picked, onChange: setPicked, rowLabel: (r: any) => `${r.code} ${r.description}`, noun: 'receipting code', nounPlural: 'receipting codes' } : undefined}
            actions={[
              { label: canConfig ? 'View or edit' : 'View', onClick: (r) => setEdit({ ...r, defaultAmount: r.defaultAmount ?? '', gstCode: r.gstCode || '', glAccount: r.glAccount || '', notes: r.notes || '', readOnly: !canConfig }) },
              ...(canConfig ? [{ label: 'Delete', onClick: (r: any) => bulk('delete', [r.id]) }] : []),
            ]}
            empty={emptyState('There are no receipting codes yet.', 'Add one, or load the council\'s list from a CSV file.')} />
        </> },
        { key: 'destinations', label: 'Destinations', render: () => <CodeTable rows={dests} canConfig={canConfig} kind="destination" onSaved={(r) => { setDests(r); setFlash('Destination saved.'); }} onError={setErr} /> },
        { key: 'gst', label: 'GST codes', render: () => <CodeTable rows={gst} canConfig={canConfig} kind="gst" onSaved={(r) => { setGst(r); setFlash('GST code saved.'); }} onError={setErr} /> },
        { key: 'settings', label: 'Receipt settings', render: () => settings ? <ReceiptSettings s={settings} canConfig={canConfig} onSaved={(s) => { setSettings(s); setFlash('Receipt settings saved.'); }} onError={setErr} /> : <div className="lg-text-muted">Loading…</div> },
      ]} />
      {edit && <TypeEditor t={edit} dests={dests} gst={gst} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); setFlash('Receipting code saved.'); load(); }} />}
      {bulkSet && <BulkChange n={picked.length} f={bulkSet} setF={setBulkSet} dests={dests} gst={gst} onClose={() => setBulkSet(null)}
        onApply={async (set) => { try { const r = await api.rcBulkTypes({ ids: picked, action: 'set', set }); setBulkSet(null); setFlash(`${r.changed} receipting codes changed.`); load(); } catch (e: any) { setErr(errText(e)); } }} />}
    </div>
  );
}

/** Change the chosen receipting codes together: only the fields filled in are changed. */
function BulkChange({ n, f, setF, dests, gst, onClose, onApply }: { n: number; f: any; setF: (f: any) => void; dests: any[]; gst: any[]; onClose: () => void; onApply: (set: any) => void }) {
  const [err, setErr] = useState<string | null>(null);
  const set = (k: string, v: any) => setF({ ...f, [k]: v });
  const apply = () => {
    const out: any = {};
    if (f.destinationCode) out.destinationCode = f.destinationCode;
    if (f.clearGst) out.gstCode = null; else if (f.gstCode) out.gstCode = f.gstCode;
    if (String(f.glAccount).trim()) out.glAccount = String(f.glAccount).trim();
    if (f.clearAmount) out.defaultAmount = null; else if (String(f.defaultAmount).trim()) out.defaultAmount = f.defaultAmount;
    if (!Object.keys(out).length) { setErr('Fill in at least one thing to change.'); return; }
    onApply(out);
  };
  return (
    <Drawer title={`Change ${n} receipting codes`} width={520} onClose={onClose}
      footer={<><button type="button" className="lg-btn--ghost" onClick={onClose}>Cancel</button><button type="button" className="lg-btn" onClick={apply}>Change {n}</button></>}>
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      <p className="lg-hint lg-mt-0">Only what you fill in is changed. Anything left empty stays as it is on each code.</p>
      <div className="lg-cr__form">
        <label className="lg-label">Where the money goes<select className="lg-input" value={f.destinationCode} onChange={(e) => set('destinationCode', e.target.value)}><option value="">Leave as it is</option>{dests.map((d) => <option key={d.code} value={d.code}>{d.code} {d.name}</option>)}</select></label>
        <label className="lg-label">Ledger account<input className="lg-input" value={f.glAccount} onChange={(e) => set('glAccount', e.target.value)} placeholder="Leave empty to keep each code's account" /></label>
        <label className="lg-label">GST code<select className="lg-input" disabled={f.clearGst} value={f.gstCode} onChange={(e) => set('gstCode', e.target.value)}><option value="">Leave as it is</option>{gst.map((g) => <option key={g.code} value={g.code}>{g.code} {g.name}</option>)}</select></label>
        <label className="lg-cr__check"><input type="checkbox" checked={f.clearGst} onChange={(e) => set('clearGst', e.target.checked)} /> Take the GST code off</label>
        <label className="lg-label">Default amount<input className="lg-input" inputMode="decimal" disabled={f.clearAmount} value={f.defaultAmount} onChange={(e) => set('defaultAmount', e.target.value)} placeholder="Leave empty to keep each code's amount" /></label>
        <label className="lg-cr__check"><input type="checkbox" checked={f.clearAmount} onChange={(e) => set('clearAmount', e.target.checked)} /> Take the default amount off (it varies)</label>
      </div>
    </Drawer>
  );
}

function TypeEditor({ t, dests, gst, onClose, onSaved }: { t: any; dests: any[]; gst: any[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<any>(t);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  const save = async () => { setBusy(true); setErr(null); try { await api.rcSaveType(f); onSaved(); } catch (e: any) { setErr(errText(e)); } finally { setBusy(false); } };
  const why = !String(f.code).trim() ? 'Enter a code.' : !String(f.description).trim() ? 'Enter a description.' : undefined;
  return (
    <Drawer title={t.id ? `Receipting code ${t.code}` : 'Add a receipting code'} width={560} onClose={onClose}
      footer={t.readOnly ? <button type="button" className="lg-btn--ghost" onClick={onClose}>Close</button>
        : <><button type="button" className="lg-btn--ghost" onClick={onClose}>Cancel</button><button type="button" className="lg-btn" title={why} disabled={busy} onClick={() => (why ? setErr(why) : save())}>{busy ? 'Saving…' : 'Save'}</button></>}>
      {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
      {t.id && <p className="lg-hint lg-mt-0">{t.timesUsed ? `Used on ${t.timesUsed} receipt${Number(t.timesUsed) === 1 ? '' : 's'}.` : 'Not used on any receipt yet.'}</p>}
      <fieldset className="lg-cr__form lg-cr__fieldset" disabled={!!t.readOnly}>
        <label className="lg-label">Code<input className="lg-input" value={f.code} onChange={(e) => set('code', e.target.value)} /></label>
        <label className="lg-label">Description<input className="lg-input" value={f.description} onChange={(e) => set('description', e.target.value)} /></label>
        <label className="lg-label">Where the money goes<select className="lg-input" value={f.destinationCode} onChange={(e) => set('destinationCode', e.target.value)}>{dests.map((d) => <option key={d.code} value={d.code}>{d.code} {d.name}</option>)}</select></label>
        <label className="lg-label">Ledger account<input className="lg-input" value={f.glAccount} onChange={(e) => set('glAccount', e.target.value)} placeholder="An account code, or the four-part account number" /></label>
        <label className="lg-label">Default amount<input className="lg-input" inputMode="decimal" value={f.defaultAmount} onChange={(e) => set('defaultAmount', e.target.value)} placeholder="Leave empty when it varies" /></label>
        <label className="lg-label">GST code<select className="lg-input" value={f.gstCode} onChange={(e) => set('gstCode', e.target.value)}><option value="">None</option>{gst.map((g) => <option key={g.code} value={g.code}>{g.code} {g.name}</option>)}</select></label>
        <label className="lg-label">Notes<input className="lg-input" value={f.notes} onChange={(e) => set('notes', e.target.value)} /></label>
        <label className="lg-cr__check"><input type="checkbox" checked={f.isActive !== false} onChange={(e) => set('isActive', e.target.checked)} /> In use (offered at the counter)</label>
      </fieldset>
    </Drawer>
  );
}

function CodeTable({ rows, canConfig, kind, onSaved, onError }: { rows: any[]; canConfig: boolean; kind: 'destination' | 'gst'; onSaved: (r: any[]) => void; onError: (m: string) => void }) {
  const blank = kind === 'destination' ? { code: '', name: '', behaviour: 'ledger', referenceLabel: '', isActive: true } : { code: '', name: '', rate: '0', isActive: true };
  const [f, setF] = useState<any>(blank);
  const save = async (row: any) => { try { onSaved(kind === 'destination' ? await api.rcSaveDestination(row) : await api.rcSaveGstCode(row)); setF(blank); } catch (e: any) { onError(errText(e)); } };
  return (<div>
    <p className="lg-hint lg-mt-0">{kind === 'destination'
      ? 'Where a receipting code\'s money goes. A general ledger destination posts to the receipting code\'s account; a rates destination asks for the assessment and becomes a rates receipt; a debtor destination asks for the debtor and becomes a receivables receipt.'
      : 'The GST codes receipting codes carry. Amounts at the counter include GST, and the rate here splits it out to the GST account.'}</p>
    <table className="lg-table lg-table--plain"><thead><tr><th>Code</th><th>Name</th>{kind === 'destination' ? <><th>Behaves as</th><th>Reference asked for</th></> : <th className="lg-text-right">Rate %</th>}<th>In use</th><th><span className="lg-sr-only">Actions</span></th></tr></thead>
      <tbody>{rows.map((r) => <tr key={r.code}><td>{r.code}</td><td>{r.name}</td>{kind === 'destination' ? <><td>{r.behaviour === 'rates' ? 'Rates receipt' : r.behaviour === 'debtor' ? 'Debtor receipt' : 'General ledger'}</td><td>{r.referenceLabel || ''}</td></> : <td className="lg-text-right">{Number(r.rate)}</td>}<td>{r.isActive ? 'Yes' : 'No'}</td>
        <td>{canConfig && <button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => setF({ ...r, referenceLabel: r.referenceLabel || '', rate: String(r.rate ?? '0') })}>Edit</button>}</td></tr>)}</tbody></table>
    {canConfig && <div className="lg-cr__toolbar lg-mt-3">
      <label className="lg-label">Code<input className="lg-input lg-cr__qty" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} /></label>
      <label className="lg-label">Name<input className="lg-input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
      {kind === 'destination'
        ? <><label className="lg-label">Behaves as<select className="lg-input" value={f.behaviour} onChange={(e) => setF({ ...f, behaviour: e.target.value })}><option value="ledger">General ledger</option><option value="rates">Rates receipt</option><option value="debtor">Debtor receipt</option></select></label>
          <label className="lg-label">Reference asked for<input className="lg-input" value={f.referenceLabel} onChange={(e) => setF({ ...f, referenceLabel: e.target.value })} /></label></>
        : <label className="lg-label">Rate %<input className="lg-input lg-cr__qty" inputMode="decimal" value={f.rate} onChange={(e) => setF({ ...f, rate: e.target.value })} /></label>}
      <label className="lg-cr__check"><input type="checkbox" checked={f.isActive !== false} onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> In use</label>
      <button type="button" className="lg-btn--ghost" onClick={() => (!f.code || !f.name ? onError('Enter a code and a name.') : save(f))}>Save</button>
    </div>}
  </div>);
}

function ReceiptSettings({ s, canConfig, onSaved, onError }: { s: any; canConfig: boolean; onSaved: (s: any) => void; onError: (m: string) => void }) {
  const [f, setF] = useState<any>({ ...s, receiptFooter: s.receiptFooter || '' });
  const set = (k: string, v: any) => setF((p: any) => ({ ...p, [k]: v }));
  return (<div className="lg-cr__form lg-cr__form--wide">
    <label className="lg-label">Printer the counter uses by default<select className="lg-input" disabled={!canConfig} value={f.defaultFormat} onChange={(e) => set('defaultFormat', e.target.value)}><option value="slip">Slip printer (80 mm)</option><option value="a4">A4</option></select></label>
    <label className="lg-cr__check"><input type="checkbox" disabled={!canConfig} checked={!!f.printByDefault} onChange={(e) => set('printByDefault', e.target.checked)} /> Print each receipt unless the cashier unticks it</label>
    <label className="lg-cr__check"><input type="checkbox" disabled={!canConfig} checked={!!f.emailByDefault} onChange={(e) => set('emailByDefault', e.target.checked)} /> Email each receipt unless the cashier unticks it</label>
    <label className="lg-label">Bank account counter receipts are banked to<input className="lg-input" disabled={!canConfig} value={f.bankAccountCode} onChange={(e) => set('bankAccountCode', e.target.value)} /></label>
    <label className="lg-label">GST account<input className="lg-input" disabled={!canConfig} value={f.gstAccountCode} onChange={(e) => set('gstAccountCode', e.target.value)} /></label>
    <label className="lg-label">Suspense account (for a receipting code whose account is not in the chart)<input className="lg-input" disabled={!canConfig} value={f.suspenseAccountCode} onChange={(e) => set('suspenseAccountCode', e.target.value)} /></label>
    <label className="lg-label">Line printed at the foot of every receipt<input className="lg-input" disabled={!canConfig} value={f.receiptFooter} onChange={(e) => set('receiptFooter', e.target.value)} placeholder="For example: opening hours, or how to ask for a refund" /></label>
    {canConfig && <div><button type="button" className="lg-btn" onClick={async () => { try { onSaved(await api.rcSaveSettings(f)); } catch (e: any) { onError(errText(e)); } }}>Save settings</button></div>}
  </div>);
}

/* ============================================================ RECEIPT ENQUIRY */
export function ReceiptEnquiry({ canEdit }: { canEdit: boolean }) {
  const today = new Date().toISOString().slice(0, 10);
  const monthAgo = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
  const [q, setQ] = useState({ q: '', from: monthAgo, to: today, kind: '', tender: '', receiptTypeId: '', amount: '' });
  const [rows, setRows] = useState<any[]>([]);
  const [types, setTypes] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState<any | null>(null);
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const find = () => api.rcEnquiry(q).then((r) => { setRows(r); setErr(null); }).catch((e: any) => setErr(errText(e)));
  useEffect(() => { find(); api.rcTypes(true).then(setTypes).catch(() => undefined); }, []);
  const cols: GridCol[] = [
    { key: 'at', label: 'Taken', render: (r) => fmtDateTime(r.at || r.date), value: (r) => r.at || r.date },
    { key: 'number', label: 'Receipt' },
    { key: 'kindLabel', label: 'Where' },
    { key: 'payer', label: 'Received from' },
    { key: 'what', label: 'For' },
    { key: 'tender', label: 'Paid by', render: (r) => String(r.tender || '').split(', ').map(tenderLabel).join(', ') },
    { key: 'amount', label: 'Amount', align: 'right', render: (r) => fmtMoney(r.amount), value: (r) => r.amount },
    { key: 'status', label: 'Status', render: (r) => <StatusChip label={r.status === 'reversed' ? 'Reversed' : r.status === 'issued' || r.status === 'approved' ? 'Issued' : r.status} tone={r.status === 'reversed' ? 'bad' : 'good'} />, value: (r) => r.status },
    { key: 'partOf', label: 'Part of', render: (r) => r.partOf || '' },
    { key: 'cashier', label: 'Cashier', defaultHidden: true },
  ];
  return (<div className="lg-cr">
    {flashRegion}
    {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
    <p className="lg-mt-0">Every receipt, wherever it was taken: counter receipts by receipting code, rates receipts, receivables receipts and the payments register. A rates or debtor receipt taken on a counter receipt shows the counter receipt it was part of.</p>
    <div className="lg-cr__toolbar">
      <label className="lg-label">Receipt number, payer or reference<input className="lg-input" value={q.q} onChange={(e) => setQ({ ...q, q: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') find(); }} /></label>
      <label className="lg-label">From<DateInput type="date" className="lg-input" value={q.from} onChange={(e) => setQ({ ...q, from: e.target.value })} /></label>
      <label className="lg-label">To<DateInput type="date" className="lg-input" value={q.to} onChange={(e) => setQ({ ...q, to: e.target.value })} /></label>
      <label className="lg-label">Where<select className="lg-input" value={q.kind} onChange={(e) => setQ({ ...q, kind: e.target.value })}><option value="">Anywhere</option><option value="counter">Counter receipts</option><option value="rates">Rates</option><option value="receivables">Receivables</option><option value="payments">Payments register</option></select></label>
      <label className="lg-label">Paid by<select className="lg-input" value={q.tender} onChange={(e) => setQ({ ...q, tender: e.target.value })}><option value="">Any</option>{TENDERS.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}</select></label>
      <label className="lg-label">Receipting code<select className="lg-input" value={q.receiptTypeId} onChange={(e) => setQ({ ...q, receiptTypeId: e.target.value })}><option value="">Any</option>{types.map((t) => <option key={t.id} value={t.id}>{t.code} {t.description}</option>)}</select></label>
      <label className="lg-label">Amount<input className="lg-input lg-cr__amt" inputMode="decimal" value={q.amount} onChange={(e) => setQ({ ...q, amount: e.target.value })} /></label>
      <button type="button" className="lg-btn" onClick={find}>Find</button>
    </div>
    <DataGrid gridId="receipting:enquiry" columns={cols} rows={rows} error={err}
      onRowClick={(r) => { if (r.kind === 'counter') api.rcGet(r.id).then(setOpen).catch((e: any) => setErr(errText(e))); }}
      empty={emptyState('No receipt matches.', 'Widen the dates or clear a filter.')} />
    {open && <ReceiptView r={open} canEdit={canEdit} onClose={() => setOpen(null)} onChanged={(r, m) => { setOpen(r); setFlash(m); find(); }} />}
  </div>);
}

function ReceiptView({ r, canEdit, onClose, onChanged }: { r: any; canEdit: boolean; onClose: () => void; onChanged: (r: any, m: string) => void }) {
  const [err, setErr] = useState<string | null>(null);
  const [rev, setRev] = useState(false);
  const [reason, setReason] = useState('');
  return (<Drawer title={`Receipt ${r.receiptNumber}`} width={620} onClose={onClose}
    footer={<><button type="button" className="lg-btn--ghost" onClick={onClose}>Close</button></>}>
    {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
    <div className="lg-cr__view" dangerouslySetInnerHTML={{ __html: receiptHtml(r) }} />
    <div className="lg-cr__toolbar lg-mt-3">
      <button type="button" className="lg-btn--ghost" onClick={() => printReceipt(r, 'slip')}>Print slip</button>
      <button type="button" className="lg-btn--ghost" onClick={() => printReceipt(r, 'a4')}>Print A4</button>
      <EmailButton receipt={r} onSent={(m) => onChanged(r, m)} onError={setErr} />
      {canEdit && r.status !== 'reversed' && <button type="button" className="lg-btn--ghost lg-btn--danger" onClick={() => setRev(true)}>Reverse…</button>}
    </div>
    {r.emailedTo && <p className="lg-hint">Emailed to {r.emailedTo} on {fmtDateTime(r.emailedAt)}.</p>}
    {r.reversedAt && <p className="lg-text-danger">Reversed on {fmtDateTime(r.reversedAt)}: {r.reversalReason}</p>}
    {rev && <div className="lg-cr__box lg-mt-3">
      <p className="lg-mt-0">Reversing takes the receipt's money back out of the ledger, and reverses a rates receipt it made. Give the money back to the customer separately.</p>
      <label className="lg-label">Why is it being reversed?<input className="lg-input" value={reason} onChange={(e) => setReason(e.target.value)} /></label>
      <div className="lg-cr__toolbar lg-mt-2">
        <button type="button" className="lg-btn lg-btn--danger" onClick={async () => { if (!reason.trim()) { setErr('Say why the receipt is being reversed.'); return; } try { const x = await api.rcReverse(r.id, reason); setRev(false); onChanged(x, `Receipt ${r.receiptNumber} reversed.`); } catch (e: any) { setErr(errText(e)); } }}>Reverse the receipt</button>
        <button type="button" className="lg-btn--ghost" onClick={() => setRev(false)}>Cancel</button>
      </div>
    </div>}
  </Drawer>);
}

/* ============================================================ CLOSE-OFF AND RECONCILIATION */
/** The cashier's close-off report for one session, printed. */
export async function printSessionReport(sessionId: string) {
  const r = await api.rcSessionReport(sessionId);
  const s = r.session;
  const html = `<h1>Cashier close-off report</h1>
    <div>${escHtml(s.cashier || '')}, ${escHtml(s.location || '')}</div>
    <div class="muted">Opened ${escHtml(fmtDateTime(s.openedAt))}${s.closedAt ? `, closed ${escHtml(fmtDateTime(s.closedAt))}` : ', still open'}</div>
    <h2>By tender</h2><table class="grid"><thead><tr><th>Tender</th><th class="r">Receipts say</th><th class="r">Counted</th><th class="r">Difference</th></tr></thead><tbody>
    ${r.tenders.map((t: any) => `<tr><td>${escHtml(t.label)}</td><td class="r">${fmtMoney(t.expected)}</td><td class="r">${t.counted == null ? '' : fmtMoney(t.counted)}</td><td class="r">${t.difference == null ? '' : fmtMoney(t.difference)}</td></tr>`).join('')}
    <tr class="tot"><td>Total</td><td class="r">${fmtMoney(r.total)}</td><td></td><td class="r">${s.variance == null ? '' : fmtMoney(s.variance)}</td></tr></tbody></table>
    ${s.closeNote ? `<p>Note: ${escHtml(s.closeNote)}</p>` : ''}
    <h2>Cheques to bank (${r.cheques.length})</h2><table class="grid"><thead><tr><th>Receipt</th><th>Cheque</th><th>Drawer</th><th>BSB</th><th class="r">Amount</th></tr></thead><tbody>
    ${r.cheques.map((c: any) => `<tr><td>${escHtml(c.receiptNumber)}</td><td>${escHtml(c.chequeNumber)}</td><td>${escHtml(c.drawer || '')}</td><td>${escHtml(c.bankBsb || '')}</td><td class="r">${fmtMoney(c.amount)}</td></tr>`).join('')}
    <tr class="tot"><td colspan="4">Total cheques</td><td class="r">${fmtMoney(r.chequeTotal)}</td></tr></tbody></table>
    <h2>Receipts (${r.receipts.length})</h2><table class="grid"><thead><tr><th>Time</th><th>Where</th><th>Receipt</th><th>Paid by</th><th class="r">Amount</th></tr></thead><tbody>
    ${r.receipts.map((x: any) => `<tr><td>${escHtml(fmtDateTime(x.at))}</td><td>${escHtml(x.kind)}</td><td>${escHtml(x.number)}${x.status === 'reversed' ? ' (reversed)' : ''}</td><td>${escHtml(x.tenders || '')}</td><td class="r">${fmtMoney(x.amount)}</td></tr>`).join('')}
    </tbody></table>
    <p class="sign">Cashier signature ____________________ &nbsp; Checked by ____________________</p>`;
  printHtml(html, 'a4');
}

/** Build 59: every payment taken on a day, at every counter and by every channel, by cashier and tender. */
export async function printPaymentsTaken(date: string, cashier = '') {
  const r = await api.rcPaymentsTaken(date, cashier || undefined);
  const html = `<h1>Payments taken</h1><div>${escHtml(fmtDate(r.date))}${r.cashier ? `, ${escHtml(r.cashier)} only` : ', every cashier and channel'}</div>
    <p>${r.receipts} receipts, <b>${fmtMoney(r.total)}</b></p>
    <h2>By cashier</h2><table class="grid"><thead><tr><th>Cashier</th><th class="r">Receipts</th><th class="r">Amount</th></tr></thead><tbody>
    ${r.byCashier.map((c: any) => `<tr><td>${escHtml(c.cashier)}</td><td class="r">${c.receipts}</td><td class="r">${fmtMoney(c.amount)}</td></tr>`).join('')}
    <tr class="tot"><td>Total</td><td class="r">${r.receipts}</td><td class="r">${fmtMoney(r.total)}</td></tr></tbody></table>
    <h2>By tender</h2><table class="grid"><thead><tr><th>Paid by</th><th class="r">Amount</th></tr></thead><tbody>
    ${r.byTender.map((t: any) => `<tr><td>${escHtml(t.label)}</td><td class="r">${fmtMoney(t.amount)}</td></tr>`).join('')}</tbody></table>
    <h2>Every payment</h2><table class="grid"><thead><tr><th>Time</th><th>Where</th><th>Receipt</th><th>Paid by</th><th>Cashier</th><th class="r">Amount</th></tr></thead><tbody>
    ${r.rows.map((x: any) => `<tr><td>${escHtml(fmtDateTime(x.at || x.date))}</td><td>${escHtml(x.kind || '')}</td><td>${escHtml(x.number || '')}</td><td>${escHtml(tenderLabel(String(x.tender || '')))}</td><td>${escHtml(x.cashier || 'Online and other channels')}</td><td class="r">${fmtMoney(x.amount)}</td></tr>`).join('')}
    </tbody></table>`;
  printHtml(html, 'a4');
}

export function CashReconciliation() {
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [locs, setLocs] = useState<any[]>([]);
  const [loc, setLoc] = useState('');
  /* Build 59 (Changes v19): "allow multiple cashiers, with end-of-day reconciliation
     for each cashier, as well as an aggregate report showing all payments." */
  const [who, setWho] = useState('');
  const [cashiers, setCashiers] = useState<Array<{ id: string; name: string }>>([]);
  const [r, setR] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.rcReconciliation(date, loc || undefined, who || undefined).then((x) => {
    setR(x); setErr(null);
    if (!who) { const m = new Map<string, string>(); for (const s of x.sessions || []) if (s.userId) m.set(s.userId, s.cashier || 'A cashier'); setCashiers([...m.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name))); }
  }).catch((e: any) => setErr(errText(e)));
  useEffect(() => { api.cashierLocations().then((l: any) => setLocs(l || [])).catch(() => undefined); }, []);
  useEffect(() => { load(); }, [date, loc, who]);
  const whoName = cashiers.find((c) => c.id === who)?.name || '';
  const print = () => {
    if (!r) return;
    const html = `<h1>Banking reconciliation</h1><div>${escHtml(fmtDate(r.date))}${loc ? `, ${escHtml(locs.find((l) => l.id === loc)?.name || '')}` : ', every counter'}${who ? `, ${escHtml(whoName)} only` : ', every cashier'}</div>
      ${r.warnings.map((w: string) => `<p><b>${escHtml(w)}</b></p>`).join('')}
      <h2>By tender</h2><table class="grid"><thead><tr><th>Tender</th><th class="r">Receipts say</th><th class="r">Counted</th><th class="r">Difference</th></tr></thead><tbody>
      ${r.totals.map((t: any) => `<tr><td>${escHtml(t.label)}</td><td class="r">${fmtMoney(t.expected)}</td><td class="r">${fmtMoney(t.counted)}</td><td class="r">${fmtMoney(t.difference)}</td></tr>`).join('')}</tbody></table>
      <p>To bank (cash, cheques and money orders counted): <b>${fmtMoney(r.bankDeposit)}</b></p>
      <h2>Sessions</h2><table class="grid"><thead><tr><th>Cashier</th><th>Counter</th><th>Status</th><th class="r">Difference</th><th>Note</th></tr></thead><tbody>
      ${r.sessions.map((s: any) => `<tr><td>${escHtml(s.cashier || '')}</td><td>${escHtml(s.location || '')}</td><td>${s.open ? 'Open' : 'Closed'}</td><td class="r">${s.variance == null ? '' : fmtMoney(s.variance)}</td><td>${escHtml(s.closeNote || '')}</td></tr>`).join('')}</tbody></table>
      <h2>Cheques for the deposit slip (${r.cheques.length})</h2><table class="grid"><thead><tr><th>Receipt</th><th>Cheque</th><th>Drawer</th><th>BSB</th><th class="r">Amount</th></tr></thead><tbody>
      ${r.cheques.map((c: any) => `<tr><td>${escHtml(c.receiptNumber)}</td><td>${escHtml(c.chequeNumber)}</td><td>${escHtml(c.drawer || '')}</td><td>${escHtml(c.bankBsb || '')}</td><td class="r">${fmtMoney(c.amount)}</td></tr>`).join('')}
      <tr class="tot"><td colspan="4">Total</td><td class="r">${fmtMoney(r.chequeTotal)}</td></tr></tbody></table>
      <h2>Receipting codes by account</h2><table class="grid"><thead><tr><th>Account</th><th>Receipting code</th><th class="r">Lines</th><th class="r">Amount</th><th class="r">GST</th></tr></thead><tbody>
      ${r.byAccount.map((a: any) => `<tr><td>${escHtml(a.account)}</td><td>${escHtml(a.receiptType)} ${escHtml(a.description)}</td><td class="r">${a.lines}</td><td class="r">${fmtMoney(a.amount)}</td><td class="r">${fmtMoney(a.gst)}</td></tr>`).join('')}</tbody></table>
      <p class="sign">Prepared by ____________________ &nbsp; Checked by ____________________</p>`;
    printHtml(html, 'a4');
  };
  return (<div className="lg-cr">
    {err && <div className="lg-err lg-mb-3" role="alert">{err}</div>}
    <p className="lg-mt-0">The day's banking. For each cashier, what their receipts say against what they counted when they closed off, by tender; the cheques to list on the deposit slip; and what the receipting codes took, by ledger account.</p>
    <div className="lg-cr__toolbar">
      <label className="lg-label">Day<DateInput type="date" className="lg-input" value={date} onChange={(e) => setDate(e.target.value)} /></label>
      <label className="lg-label">Counter<select className="lg-input" value={loc} onChange={(e) => setLoc(e.target.value)}><option value="">Every counter</option>{locs.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
      <label className="lg-label">Cashier<select className="lg-input" value={who} onChange={(e) => setWho(e.target.value)}><option value="">Every cashier</option>{cashiers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      {r && <button type="button" className="lg-btn--ghost" onClick={print}>Print the reconciliation</button>}
      <button type="button" className="lg-btn--ghost" onClick={() => printPaymentsTaken(date, who ? whoName : '').catch((e: any) => setErr(errText(e)))}>Print every payment taken</button>
    </div>
    {r && <>
      {r.warnings.map((w: string, i: number) => <div key={i} className="lg-banner lg-mb-2" role="status">{w}</div>)}
      <div className="lg-cr__cards">
        {r.totals.map((t: any) => <div key={t.tender} className="lg-cr__card"><div className="lg-cr__card-label">{t.label}</div><div className="lg-cr__card-value">{fmtMoney(t.expected)}</div>
          <div className="lg-fs-sm">Counted {fmtMoney(t.counted)}</div><div className={`lg-fs-sm ${Math.abs(t.difference) > 0.004 ? 'lg-text-danger' : 'lg-text-success'}`}>{Math.abs(t.difference) > 0.004 ? `${t.difference > 0 ? 'Over' : 'Short'} ${fmtMoney(Math.abs(t.difference))}` : 'Agrees'}</div></div>)}
        <div className="lg-cr__card"><div className="lg-cr__card-label">To bank</div><div className="lg-cr__card-value">{fmtMoney(r.bankDeposit)}</div><div className="lg-fs-sm">Cash, cheques and money orders counted</div></div>
      </div>
      <h3 className="lg-cr__h">Sessions</h3>
      <table className="lg-table lg-table--plain"><thead><tr><th>Cashier</th><th>Counter</th><th>Status</th>{['cash', 'cheque', 'eftpos', 'card'].map((t) => <th key={t} className="lg-text-right">{tenderLabel(t)} (says / counted)</th>)}<th className="lg-text-right">Difference</th><th><span className="lg-sr-only">Report</span></th></tr></thead>
        <tbody>{r.sessions.map((s: any) => <tr key={s.id}><td>{s.cashier}</td><td>{s.location}</td><td>{s.open ? <StatusChip label="Open" tone="warning" /> : <StatusChip label="Closed" tone="good" />}</td>
          {['cash', 'cheque', 'eftpos', 'card'].map((t) => { const l = s.lines.find((x: any) => x.tender === t); return <td key={t} className="lg-text-right">{l ? `${fmtMoney(l.expected)} / ${l.counted == null ? '' : fmtMoney(l.counted)}` : ''}</td>; })}
          <td className="lg-text-right">{s.variance == null ? '' : fmtMoney(s.variance)}</td>
          <td><button type="button" className="lg-btn--ghost lg-btn--sm" onClick={() => printSessionReport(s.id).catch((e: any) => setErr(errText(e)))}>Close-off report</button></td></tr>)}
          {!r.sessions.length && <tr><td colSpan={9} className="lg-empty">No cashier session that day.</td></tr>}</tbody></table>
      <h3 className="lg-cr__h">Cheques for the deposit slip</h3>
      <table className="lg-table lg-table--plain"><thead><tr><th>Receipt</th><th>Cheque</th><th>Drawer</th><th>BSB</th><th>Cashier</th><th className="lg-text-right">Amount</th></tr></thead>
        <tbody>{r.cheques.map((c: any, i: number) => <tr key={i}><td>{c.receiptNumber}</td><td>{c.chequeNumber}</td><td>{c.drawer}</td><td>{c.bankBsb}</td><td>{c.cashier}</td><td className="lg-text-right">{fmtMoney(c.amount)}</td></tr>)}
          {!r.cheques.length && <tr><td colSpan={6} className="lg-empty">No cheques that day.</td></tr>}</tbody>
        <tfoot><tr><td colSpan={5} className="lg-fw-700">Total</td><td className="lg-text-right lg-fw-700">{fmtMoney(r.chequeTotal)}</td></tr></tfoot></table>
      <h3 className="lg-cr__h">Receipting codes by account</h3>
      <table className="lg-table lg-table--plain"><thead><tr><th>Account</th><th>Receipting code</th><th className="lg-text-right">Lines</th><th className="lg-text-right">Amount</th><th className="lg-text-right">GST</th></tr></thead>
        <tbody>{r.byAccount.map((a: any, i: number) => <tr key={i}><td>{a.account}</td><td>{a.receiptType} {a.description}</td><td className="lg-text-right">{a.lines}</td><td className="lg-text-right">{fmtMoney(a.amount)}</td><td className="lg-text-right">{fmtMoney(a.gst)}</td></tr>)}
          {!r.byAccount.length && <tr><td colSpan={5} className="lg-empty">No receipting codes taken that day.</td></tr>}</tbody></table>
    </>}
  </div>);
}
