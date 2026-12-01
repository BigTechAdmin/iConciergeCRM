import { useEffect, useMemo, useState } from 'react';
import { Lead } from './ScreenTabs';
import { api } from './api';
import { PURPLE, fmtDateTime, fmtMoney, useFlash, cssVars, cssPx } from './ui';
import { ScreenTitleBar, moduleHeader } from './ScreenChrome';
import { Drawer } from './Drawer';
import { DataGrid, GridCol, GridAction, emptyState } from './DataGrid';
import { PasswordInput } from './PasswordInput';
import './styles/screens/batch1.css';

/* All Payment Transactions — one register for every payment and refund across the
 * system, capturing full gateway integration details (BPOINT / eWAY / counter).
 * Full, partial and bond refunds link back to the original and reverse the GL. */

const cap = (s: string) => s ? s.charAt(0).toUpperCase() + s.slice(1) : '';

export function PaymentsWorkspace({ canEdit = true }: { canEdit?: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [summary, setSummary] = useState<any>(null);
  const [recon, setRecon] = useState<any>(null);
  const [take, setTake] = useState(false);
  const [refundOf, setRefundOf] = useState<any | null>(null);
  /* One confirmation, one duration, cleared on unmount — useFlash in ui.ts.
     This screen ran its own 6-second timer over its own `msg` state, which was
     one of the nine different lengths of time the product showed the same kind
     of sentence for. */
  const { setFlash, flashRegion } = useFlash('lg-mb-3');
  const [reload, setReload] = useState(0);
  const [tf, setTf] = useState('');   // tile filter: '' | receipts | refunds | bonds

  /* All three were swallowed. An empty transaction register reads as a day on
     which no money was taken, and a missing summary and reconciliation take
     the figures off the screen without saying they are missing. */
  const [loadErr, setLoadErr] = useState<string | null>(null);
  useEffect(() => {
    api.paymentTransactions().then((r) => { setRows(r); setLoadErr(null); }).catch((e: any) => { setRows([]); setLoadErr(`The payments could not be loaded, so none are listed. ${e?.message || String(e)}`.trim()); });
    api.paymentSummary().then(setSummary).catch((e: any) => setLoadErr(`The payment totals could not be loaded, so none are shown. ${e?.message || String(e)}`.trim()));
    api.paymentReconcile().then(setRecon).catch((e: any) => setLoadErr(`The reconciliation could not be loaded, so nothing here says whether the day balances. ${e?.message || String(e)}`.trim()));
  }, [reload]);
  const flash = (m: string) => { setFlash(m); };
  const refresh = (m?: string) => { setReload((k) => k + 1); if (m) flash(m); };

  const cols: GridCol[] = [
    { key: 'customer', label: 'Customer', render: (r) => r.customer || '' },
    { key: 'cardHolder', label: 'Card Holder' },
    { key: 'paymentFor', label: 'Payment For' },
    /* What the payment is for, as the bank reconciliation reads it (the Lockhart demonstration). */
    { key: 'paymentType', label: 'Payment Type' },
    { key: 'regarding', label: 'Regarding' },
    { key: 'createdBy', label: 'Created By' },
    { key: 'amount', label: 'Amount', align: 'right' as const, render: (r) => <span className={`${(Number(r.amount) < 0) ? 'lg-payments-workspace__span-i1--v1a' : 'lg-payments-workspace__span-i1--v1b'}`}>{fmtMoney(r.amount)}</span>, value: (r) => Number(r.amount) },
    { key: 'processedOn', label: 'Processed On', render: (r) => fmtDateTime(r.processedOn), value: (r) => r.processedOn },
    { key: 'councilReceipt', label: 'Council Receipt', align: 'right' as const },
    { key: 'bankReceipt', label: 'Bank Receipt' },
    { key: 'bankTransNo', label: 'Bank Trans No' },
    { key: 'originalTransNo', label: 'Original Trans No' },
    { key: 'gateway', label: 'Gateway', defaultHidden: true },
    { key: 'method', label: 'Method', defaultHidden: true, render: (r) => cap(r.method) },
    { key: 'action', label: 'Action', render: (r) => r.action === 'bond_refund' ? 'bond refund' : r.action },
    { key: 'status', label: 'Status', render: (r) => <span className="lg-fw-600 lg-payments-workspace__span-i2" style={cssVars({ '--lg-payments-workspace-i2-color': cssPx(r.status === 'approved' ? 'var(--lg-green-750)' : r.status === 'declined' ? 'var(--lg-red-650-2)' : 'var(--lg-orange-650)') })}>{cap(r.status)}</span>, value: (r) => r.status },
  ];
  // The tile filter builds a SUBSET, and it must be memoised. Inline in the JSX
  // (`rows={rows.filter(…)}`) it produced a brand-new array object on every
  // render, and DataGrid used to reset its page whenever the array identity
  // changed — so this register was permanently pinned to its first 25
  // transactions: press Next, the parent re-renders, a new array arrives, page
  // 1. Memoising on [rows, tf] means the array only changes when the data or the
  // chosen tile actually changes, which is exactly when paging SHOULD reset.
  const tiled = useMemo(() => rows.filter((r) =>
    tf === '' ? true
      : tf === 'receipts' ? r.action === 'payment' && !r.isBond
      : tf === 'refunds' ? String(r.action || '').includes('refund')
      : tf === 'bonds' ? r.isBond
      : true), [rows, tf]);

  const refundable = (r: any) => r.action === 'payment' && r.status === 'approved' && Number(r.refundable) > 0;
  const actions: GridAction[] = [
    { label: 'View', onClick: (r) => setRefundOf({ ...r, viewOnly: true }) },
    { label: 'Refund Payment', onClick: (r) => setRefundOf(r), hide: (r) => !canEdit || !refundable(r) || r.isBond },
    { label: 'Refund Bond', onClick: (r) => setRefundOf(r), hide: (r) => !canEdit || !refundable(r) || !r.isBond },
  ];

  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Financials', 'Payment Transactions')} />
      <div className="lg-p-5">
        {flashRegion}
        {loadErr && <div className="lg-err" role="alert">{loadErr}</div>}

        <div className="lg-flex lg-gap-3 lg-wrap lg-mb-4 lg-items-stretch">
          {summary && <>
            <Tile label="Receipts" value={fmtMoney(summary.receiptsTotal)} sub={`${summary.payments} payments`} active={tf === 'receipts'} onClick={() => setTf(tf === 'receipts' ? '' : 'receipts')} />
            <Tile label="Refunds" value={fmtMoney(-summary.refundsTotal)} sub={`${summary.refunds} refunds`} active={tf === 'refunds'} onClick={() => setTf(tf === 'refunds' ? '' : 'refunds')} />
            <Tile label="Bonds held" value={`${summary.bonds}`} sub="bond payments" active={tf === 'bonds'} onClick={() => setTf(tf === 'bonds' ? '' : 'bonds')} />
          </>}
          {recon && <Tile label="GL reconciliation" value={recon.reconciled ? '✓ Balanced' : '✗ Off'} sub={`register ${fmtMoney(recon.registerNet)} · GL ${fmtMoney(recon.glBankMovement)}`} good={recon.reconciled} onClick={() => setTf('')} />}
          <div className="lg-flex-1" />
          <div className="lg-flex lg-gap-2 lg-items-end">
            <a href={api.paymentExportUrl()} target="_blank" rel="noreferrer" className="lg-btn--ghost lg-payments-workspace__link-plain">Full ledger extract (CSV)</a>
          </div>
        </div>
        <ByPaymentType reload={reload} />
        {tf && <div className="lg-fs-md lg-text-muted lg-mb-2">Showing {tf} only · <a className="lg-text-brand lg-pointer" onClick={() => setTf('')}>clear filter</a></div>}

        <DataGrid gridId="payment-transactions" columns={cols}
          createLabel={canEdit ? 'Take a payment' : undefined} onCreate={canEdit ? () => setTake(true) : undefined}
          rows={tiled}
          actions={actions} error={loadErr}
          onRowClick={(r) => setRefundOf({ ...r, viewOnly: true })} empty={emptyState('No transactions match this view.', 'A transaction is money taken or refunded at the counter or in the app. They appear as payments are receipted; change the filters above to widen the view.')} />
      </div>

      {take && <TakePaymentDrawer onClose={() => setTake(false)} onDone={(m) => { setTake(false); refresh(m); }} />}
      {refundOf && <RefundDrawer txn={refundOf} onClose={() => setRefundOf(null)} onDone={(m) => { setRefundOf(null); refresh(m); }} canEdit={canEdit} />}
    </div>
  );
}

function Tile({ label, value, sub, good, onClick, active }: { label: string; value: any; sub?: string; good?: boolean; onClick?: () => void; active?: boolean }) {
  return (
    <div onClick={onClick} title={onClick ? 'Filter transactions' : undefined} className={`lg-payments-workspace__box-rounded-padded lg-payments-workspace__div-i3${onClick ? ' lg-lift-on-hover' : ''} ${(active) ? 'lg-payments-workspace__div-i3--v1a' : 'lg-payments-workspace__div-i3--v1b'} ${(onClick) ? 'lg-payments-workspace__div-i3--v2a' : 'lg-payments-workspace__div-i3--v2b'}`} style={cssVars({ '--lg-payments-workspace-i3-border': cssPx(`1px solid ${active ? PURPLE : 'var(--lg-grey-50)'}`) })}>
      {/* The chevron that says this tile filters the table below it was
          'var(--lg-blue-150)', measured at 1.485:1 on four nodes. It is marked aria-hidden
          because the tile's own title already says "Filter transactions", and it
          is painted in the muted-text token so it can still be seen: a "you can
          click this" cue nobody with low vision can make out is not a cue. */}
      <div className="lg-fs-xs lg-text-muted lg-uppercase lg-flex lg-items-center lg-gap-1 lg-payments-workspace__box-tracked">{label}{onClick && <span aria-hidden="true" className="lg-text-muted">›</span>}</div>
      <div className="lg-fs-2xl lg-fw-700 lg-payments-workspace__div-i4" style={cssVars({ '--lg-payments-workspace-i4-color': cssPx(good === false ? 'var(--lg-red-650-2)' : good ? 'var(--lg-green-750)' : 'var(--lg-ink)') })}>{value}</div>
      {sub && <div className="lg-fs-sm lg-text-muted">{sub}</div>}
    </div>
  );
}

function TakePaymentDrawer({ onClose, onDone }: { onClose: () => void; onDone: (m: string) => void; }) {
  const [mode, setMode] = useState<'fee' | 'other'>('fee');
  const [fees, setFees] = useState<any[]>([]);
  const [gateways, setGateways] = useState<any[]>([]);
  const [feeId, setFeeId] = useState(''); const [quantity, setQuantity] = useState('1');
  const [amount, setAmount] = useState(''); const [paymentFor, setPaymentFor] = useState('');
  const [cardHolder, setCardHolder] = useState(''); const [regarding, setRegarding] = useState('');
  const [gateway, setGateway] = useState('BPOINT'); const [method, setMethod] = useState('card');
  const [bankReceipt, setBankReceipt] = useState(''); const [bankTransNo, setBankTransNo] = useState('');
  const [cardType, setCardType] = useState(''); const [cardLast4, setCardLast4] = useState(''); const [authCode, setAuthCode] = useState('');
  const [crn, setCrn] = useState(''); const [status, setStatus] = useState('approved');
  const [quote, setQuote] = useState<any>(null);
  const [error, setError] = useState<string | null>(null); const [busy, setBusy] = useState(false);

  /* THE FALLBACK THAT GETS WRITTEN. `gateway` starts at the literal 'BPOINT'
     and the default gateway is meant to replace it. Swallowed, a failed read
     left 'BPOINT' in place and the receipt was recorded against a gateway this
     council may not even use. The failure is stated and the payment cannot be
     recorded until the council's own gateways are in front of the officer. */
  const [gwErr, setGwErr] = useState<string | null>(null);
  useEffect(() => {
    api.fees({ activeOnly: '1' }).then(setFees).catch((e: any) => setGwErr(`The fees could not be loaded, so no fee can be chosen. ${e?.message || String(e)}`.trim()));
    api.paymentGateways().then((g) => { setGateways(g); const d = g.find((x) => x.isDefault); if (d) setGateway(d.code); setGwErr(null); })
      .catch((e: any) => setGwErr(`This council's payment gateways could not be read, so the one shown is not this council's default. Nothing can be recorded until they load. ${e?.message || String(e)}`.trim()));
  }, []);
  const fee = fees.find((f) => f.id === feeId);
  useEffect(() => { if (mode === 'fee' && feeId) api.quoteFee(feeId, Number(quantity) || 1).then(setQuote).catch(() => setQuote(null)); else setQuote(null); }, [mode, feeId, quantity]);

  async function submit() {
    setBusy(true); setError(null);
    try {
      const dto: any = { cardHolder, regarding, gateway, method, bankReceipt, bankTransNo, cardType, cardLast4, authCode, crn, status,
        moduleCode: fee?.moduleCode };
      if (mode === 'fee') { dto.feeId = feeId; dto.quantity = Number(quantity) || 1; }
      else { dto.amount = Number(amount); dto.paymentFor = paymentFor; }
      const r = await api.takePayment(dto);
      onDone(r.status === 'approved' ? `Receipt ${r.councilReceipt} for ${fmtMoney(r.amount)} recorded.` : `Payment recorded as ${r.status}.`);
    } catch (e: any) { setError(e.message || String(e)); } finally { setBusy(false); }
  }

  return (
    <Drawer width={600} onClose={onClose} title="Take a payment"
      footer={<><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" disabled={busy || !!gwErr || (mode === 'fee' ? !feeId : !(Number(amount) > 0 && paymentFor))} onClick={submit}>{busy ? 'Processing…' : 'Record payment'}</button></>}>
      <div className="lg-drawer-body">
        {error && <div className="lg-err" role="alert">{error}</div>}
        {gwErr && <div className="lg-err" role="alert">{gwErr}</div>}
        <div className="lg-flex lg-gap-4 lg-mb-3">
          <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md"><input type="radio" checked={mode === 'fee'} onChange={() => setMode('fee')} /> Pay a fee</label>
          <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md"><input type="radio" checked={mode === 'other'} onChange={() => setMode('other')} /> Other amount</label>
        </div>
        {mode === 'fee' ? (
          <div className="lg-flex lg-gap-3">
            <div className="lg-field lg-flex-2" ><label className="lg-label">Fee</label>
              <select className="lg-input" value={feeId} onChange={(e) => setFeeId(e.target.value)}>
                <option value="">— choose a fee —</option>
                {fees.map((f) => <option key={f.id} value={f.id}>{f.name}{f.amount != null ? ` — ${fmtMoney(f.amount)}${f.feeKind === 'per_unit' && f.unitLabel ? ` ${f.unitLabel}` : ''}` : ''}</option>)}
              </select></div>
            {fee?.feeKind === 'per_unit' && <div className="lg-field lg-flex-1" ><label className="lg-label">Quantity {fee?.unitLabel ? `(${fee.unitLabel})` : ''}</label>
              <input className="lg-input" type="number" value={quantity} onChange={(e) => setQuantity(e.target.value)} /></div>}
          </div>
        ) : (
          <div className="lg-flex lg-gap-3">
            <div className="lg-field lg-flex-1" ><label className="lg-label">Amount</label><input className="lg-input" type="number" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" /></div>
            <div className="lg-field lg-flex-2" ><label className="lg-label">Payment for</label><input className="lg-input" value={paymentFor} onChange={(e) => setPaymentFor(e.target.value)} placeholder="e.g. Photocopying" /></div>
          </div>
        )}
        {quote && <div className="lg-hint lg-mb-2 lg-payments-workspace__box-spaced">Will charge <b>{fmtMoney(quote.total)}</b>{quote.gstAmount ? ` (incl. ${fmtMoney(quote.gstAmount)} GST)` : quote.isBond ? ' — refundable bond' : ' — GST-free'}.</div>}
        <div className="lg-flex lg-gap-3">
          <div className="lg-field lg-flex-1" ><label className="lg-label">Card holder / payer</label><input className="lg-input" value={cardHolder} onChange={(e) => setCardHolder(e.target.value)} /></div>
          <div className="lg-field lg-flex-1" ><label className="lg-label">Regarding (reference)</label><input className="lg-input" value={regarding} onChange={(e) => setRegarding(e.target.value)} placeholder="e.g. Booking Reference No: 661" /></div>
        </div>
        <div className="lg-group-head">Payment gateway</div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-field lg-flex-1" ><label className="lg-label">Gateway</label>
            <select className="lg-input" value={gateway} onChange={(e) => setGateway(e.target.value)}>{gateways.map((g) => <option key={g.code} value={g.code}>{g.name}</option>)}</select></div>
          <div className="lg-field lg-flex-1" ><label className="lg-label">Method</label>
            <select className="lg-input" value={method} onChange={(e) => setMethod(e.target.value)}>{['card', 'eftpos', 'bpay', 'eft', 'cash', 'cheque', 'other'].map((m) => <option key={m} value={m}>{cap(m)}</option>)}</select></div>
          <div className="lg-field lg-flex-1" ><label className="lg-label">Result</label>
            <select className="lg-input" value={status} onChange={(e) => setStatus(e.target.value)}>{['approved', 'declined', 'pending'].map((s) => <option key={s} value={s}>{cap(s)}</option>)}</select></div>
        </div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-field lg-flex-1" ><label className="lg-label">Bank receipt</label><input className="lg-input" value={bankReceipt} onChange={(e) => setBankReceipt(e.target.value)} /></div>
          <div className="lg-field lg-flex-1" ><label className="lg-label">Bank trans no</label><input className="lg-input" value={bankTransNo} onChange={(e) => setBankTransNo(e.target.value)} /></div>
          <div className="lg-field lg-flex-1" ><label className="lg-label">Auth code</label><input className="lg-input" value={authCode} onChange={(e) => setAuthCode(e.target.value)} /></div>
        </div>
        <div className="lg-flex lg-gap-3">
          <div className="lg-field lg-flex-1" ><label className="lg-label">Card type</label><input className="lg-input" value={cardType} onChange={(e) => setCardType(e.target.value)} placeholder="Visa / Mastercard" /></div>
          <div className="lg-field lg-flex-1" ><label className="lg-label">Card last 4</label><input className="lg-input" value={cardLast4} maxLength={4} onChange={(e) => setCardLast4(e.target.value)} /></div>
          <div className="lg-field lg-flex-1" ><label className="lg-label">CRN</label><input className="lg-input" value={crn} onChange={(e) => setCrn(e.target.value)} /></div>
        </div>
      </div>
    </Drawer>
  );
}

function RefundDrawer({ txn, onClose, onDone, canEdit }: { txn: any; onClose: () => void; onDone: (m: string) => void; canEdit: boolean; }) {
  const viewOnly = txn.viewOnly;
  const refundable = Number(txn.refundable);
  const canRefund = canEdit && txn.action === 'payment' && txn.status === 'approved' && refundable > 0;
  const [amount, setAmount] = useState(String(refundable.toFixed(2)));
  const [reason, setReason] = useState('');
  const [bankReceipt, setBankReceipt] = useState(''); const [bankTransNo, setBankTransNo] = useState('');
  const [error, setError] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<'full' | 'partial'>('full');

  async function submit() {
    setBusy(true); setError(null);
    try {
      const dto: any = { reason, bankReceipt, bankTransNo };
      if (mode === 'partial') dto.amount = Number(amount);
      const r = await api.refundTransaction(txn.id, dto);
      onDone(`${txn.isBond ? 'Bond refund' : 'Refund'} of ${fmtMoney(-r.refunded)} processed (receipt ${r.councilReceipt}).`);
    } catch (e: any) { setError(e.message || String(e)); } finally { setBusy(false); }
  }

  return (
    <Drawer width={520} onClose={onClose} title={viewOnly ? `Transaction — receipt ${txn.councilReceipt}` : (txn.isBond ? 'Refund bond' : 'Refund payment')}
      footer={!viewOnly && canRefund ? <><button className="lg-btn--ghost" onClick={onClose}>Cancel</button><button className="lg-btn" disabled={busy} onClick={submit}>{busy ? 'Processing…' : (txn.isBond ? 'Refund bond' : 'Process refund')}</button></> : <button className="lg-btn" onClick={onClose}>Close</button>}>
      <div className="lg-drawer-body">
        {error && <div className="lg-err" role="alert">{error}</div>}
        <div className="lg-mb-4 lg-payments-workspace__box-bg-page-bordered">
          <Row k="Council receipt" v={txn.councilReceipt} />
          <Row k="Customer / payer" v={txn.customer || txn.cardHolder || '—'} />
          <Row k="Payment for" v={txn.paymentFor || '—'} />
          <Row k="Regarding" v={txn.regarding || '—'} />
          <Row k="Amount" v={<b className={`${(Number(txn.amount) < 0) ? 'lg-payments-workspace__b-i5--v1a' : 'lg-payments-workspace__b-i5--v1b'}`}>{fmtMoney(txn.amount)}</b>} />
          <Row k="GST" v={fmtMoney(txn.gstAmount)} />
          <Row k="Action / status" v={`${txn.action === 'bond_refund' ? 'bond refund' : txn.action} · ${cap(txn.status)}`} />
          <Row k="Method / gateway" v={`${cap(txn.method || '')}${txn.gateway ? ` · ${txn.gateway}` : ''}`} />
          <Row k="Bank receipt" v={txn.bankReceipt || '—'} />
          <Row k="Bank trans no" v={txn.bankTransNo || '—'} />
          {txn.originalTransNo && <Row k="Original trans no" v={txn.originalTransNo} />}
          {txn.cardType && <Row k="Card" v={`${txn.cardType}${txn.cardLast4 ? ` ••••${txn.cardLast4}` : ''}`} />}
          {txn.authCode && <Row k="Auth code" v={txn.authCode} />}
          {txn.crn && <Row k="CRN" v={txn.crn} />}
          {Number(txn.refundedAmount) > 0 && <Row k="Already refunded" v={fmtMoney(txn.refundedAmount)} />}
          <Row k="Processed on" v={fmtDateTime(txn.processedOn)} />
        </div>
        {!viewOnly && canRefund && (<>
          <div className="lg-flex lg-gap-4 lg-mb-3">
            <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md"><input type="radio" checked={mode === 'full'} onChange={() => setMode('full')} /> Full refund ({fmtMoney(refundable)})</label>
            <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md"><input type="radio" checked={mode === 'partial'} onChange={() => setMode('partial')} /> Partial</label>
          </div>
          {mode === 'partial' && <div className="lg-field"><label className="lg-label">Refund amount (max {fmtMoney(refundable)})</label>
            <input className="lg-input" type="number" value={amount} onChange={(e) => setAmount(e.target.value)} /></div>}
          <div className="lg-field"><label className="lg-label">Reason</label><input className="lg-input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Booking cancelled" /></div>
          <div className="lg-flex lg-gap-3">
            <div className="lg-field lg-flex-1" ><label className="lg-label">Refund bank receipt</label><input className="lg-input" value={bankReceipt} onChange={(e) => setBankReceipt(e.target.value)} /></div>
            <div className="lg-field lg-flex-1" ><label className="lg-label">Refund trans no</label><input className="lg-input" value={bankTransNo} onChange={(e) => setBankTransNo(e.target.value)} /></div>
          </div>
        </>)}
        {!viewOnly && !canRefund && <div className="lg-hint">This transaction can't be refunded (already refunded, not an approved payment, or you lack permission).</div>}
      </div>
    </Drawer>
  );
}

/** How much of the council ends up inside the cardholder-data environment, said
 *  in three words rather than in an acronym. Ordered narrowest first, same as
 *  the catalogue, so the colour reads as a recommendation. */
const CAPTURE_LABEL: Record<string, { text: string; colour: string }> = {
  'hosted-fields': { text: 'Card entered on the bank’s own page', colour: 'var(--lg-teal-750)' },
  'hosted-page': { text: 'Card entered on the bank’s own payment page', colour: 'var(--lg-teal-750)' },
  'browser-post': { text: 'Card sent straight to the bank', colour: 'var(--lg-olive-750-2)' },
  'server-post': { text: 'Card passes through this council’s server', colour: 'var(--lg-orange-650)' },
  none: { text: 'Records payments taken elsewhere', colour: 'var(--lg-blue-650-3)' },
};

/**
 * Payment gateways.
 *
 * The form is drawn from the catalogue the API serves rather than hard-coded,
 * which is the only reason this screen did not have to grow a second and third
 * copy of itself when a second and third bank arrived. It also means the fields
 * are the ones that gateway actually needs: a council on PayWay is not asked for
 * a BPOINT merchant number, and nobody has to work out which of six boxes to
 * leave blank.
 *
 * The compliance sentence is on the screen for a blunter reason. Choosing a
 * gateway here commits the council to a PCI DSS self-assessment questionnaire,
 * which is the difference between an afternoon and several weeks of somebody's
 * work, every year. Nothing else on this screen would have told them that.
 */
/**
 * The credentials this gateway still needs before it could take a card.
 *
 * Named rather than counted, because "incomplete" and "missing the password"
 * send an administrator to two different places. Until this existed, a gateway
 * configured except for one field looked exactly like one nobody had touched,
 * and the council found out which when a resident could not pay.
 */
function missingFor(g: any, cat: any[]): string[] {
  if (g?.canAuthorise === false) return [];
  const desc = cat.find((d) => d.code === String(g?.code || '').toUpperCase());
  const creds: any[] = desc?.credentials || g?.credentials || [];
  const out: string[] = [];
  for (const f of creds) {
    if (!f.required) continue;
    const have = f.secret
      ? (g.hasSecret || g.hasPassword)
      : f.key === 'merchantId' ? !!g.merchantId
        : f.key === 'username' ? !!g.username
          : f.key === 'apiUrl' ? !!g.apiUrl
            : f.key === 'publishableKey' ? !!g.publishableKey
              : f.key === 'billerCode' ? !!g.billerCode
                : true;
    if (!have) out.push(String(f.label || f.key).toLowerCase());
  }
  return out;
}

/**
 * PAYMENT GATEWAYS.
 *
 * ---- WHY THIS IS AN ADMINISTRATION SCREEN AND NOT A BUTTON -------------
 * It used to be a drawer behind a button on Payment Transactions, which put
 * the council's merchant credentials inside a register of money that has
 * already moved. They are not the same kind of thing and they are not for the
 * same person: the transaction register is read by whoever reconciles the
 * day's takings, and this decides which bank the council's cards go to and
 * carries the credential that can take money. It also needs `admin.config` to
 * save, while the screen it was hiding behind needs only `finance.edit`, so
 * the one place it could be found was a screen where half the people who could
 * open it could not use it.
 *
 * It lives under Administration now. `onClose` is what tells the component
 * which it is: with one it draws as the old drawer, without one it draws as a
 * page. Nothing inside it changes, so there is one copy of the screen rather
 * than two that drift.
 */
export function PaymentGatewaysScreen() {
  return (
    <div className="lg-app">
      <ScreenTitleBar {...moduleHeader('Administration', 'Payment Gateways')} />
      <GatewaysDrawer />
    </div>
  );
}

function GatewaysDrawer({ onClose }: { onClose?: () => void; }) {
  const [rows, setRows] = useState<any[]>([]);
  const [cat, setCat] = useState<any[]>([]);
  const [edit, setEdit] = useState<any | null>(null);
  const [stuck, setStuck] = useState<any[]>([]);
  const [asking, setAsking] = useState(false);
  const [asked, setAsked] = useState<any[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  /* The result of the last connection test, keyed by gateway, so pressing it on
     one row does not blank the answer on another. */
  const [tested, setTested] = useState<Record<string, any>>({});
  const [testing, setTesting] = useState<string | null>(null);
  /* The test transaction's own state. One gateway at a time, because this is a
     deliberate act rather than a thing to leave open on three rows. */
  const [txnFor, setTxnFor] = useState<string | null>(null);
  const [txnCard, setTxnCard] = useState<any>({ cardNumber: '', cvn: '', expiryMonth: '', expiryYear: '', amount: 1 });
  const [txnBusy, setTxnBusy] = useState(false);
  const [txnResult, setTxnResult] = useState<any>(null);
  const load = () => Promise.all([
    api.paymentGateways().then(setRows),
    api.paymentGatewayCatalogue().then(setCat).catch(() => setCat([])),
    api.paymentUnanswered().then(setStuck).catch(() => setStuck([])),
  ]).catch((e) => setError(e.message || String(e)));
  useEffect(() => { load(); }, []);
  async function save() { try { await api.savePaymentGateway(edit); setEdit(null); setError(null); await load(); } catch (e: any) { setError(e.message || String(e)); } }
  async function testOne(code: string) {
    setTesting(code); setError(null);
    try {
      const r = await api.testPaymentGateway(code);
      setTested((prev) => ({ ...prev, [code]: r }));
    } catch (e: any) {
      setTested((prev) => ({ ...prev, [code]: { state: 'unreachable', detail: e?.message || String(e) } }));
    } finally { setTesting(null); }
  }

  /* ---- AND THE OTHER HALF ------------------------------------------------
     The connection test signs in and reads nothing, which proves the
     credential and the network. It says nothing about whether this product
     builds a request the bank will accept, which is the other half of "it does
     not work" and the half a council could not check any other way. */
  async function sendTestTxn(code: string) {
    setTxnBusy(true); setError(null);
    try {
      const r = await api.testPaymentGatewayTransaction(code, txnCard);
      setTxnResult(r);
    } catch (e: any) {
      setTxnResult({ approved: false, responseCode: 'REFUSED', responseText: e?.message || String(e) });
    } finally { setTxnBusy(false); }
  }

  async function askTheBank() {
    setAsking(true); setError(null);
    try { const r = await api.paymentReconcileUnanswered({}); setAsked(r.results); await load(); }
    catch (e: any) { setError(e.message || String(e)); } finally { setAsking(false); }
  }

  /** The catalogue entry behind whatever is being edited, which is what decides
   *  the fields. Falls back to an empty credential list for a gateway a council
   *  added by hand, so the form degrades to "no credentials" rather than to a
   *  crash. */
  const desc = edit ? (cat.find((d) => d.code === String(edit.code || '').toUpperCase()) || null) : null;
  const creds: any[] = desc?.credentials || edit?.credentials || [];
  const capture = CAPTURE_LABEL[desc?.capture || edit?.capture || 'none'];

  return (
    <Shell onClose={onClose}>
      <div className={`${(onClose ? 'lg-drawer-body' : undefined) || ''} ${((onClose)) ? '' : 'lg-payments-workspace__div-i16--v1b'}`}>
        {error && <div className="lg-err" role="alert">{error}</div>}
        <p className="lg-fs-md lg-mt-0 lg-payments-workspace__para-blue-750">
          Which bank takes the council&rsquo;s card payments. A gateway stays in simulator mode until somebody has run a test payment with the bank&rsquo;s own test credentials, because nothing in this system can do that step for you.
        </p>

        {/* Payments handed to a bank that never came back. Hidden when there are
            none, because an empty panel on every visit trains people to ignore
            the place the one real problem will appear. */}
        {!edit && stuck.length > 0 && (
          <div className="lg-mb-3 lg-payments-workspace__box-bg-grey-50-14-bordered">
            <div className="lg-fw-700 lg-fs-md">{stuck.length} payment{stuck.length === 1 ? '' : 's'} with no answer from the bank</div>
            <div className="lg-fs-md lg-payments-workspace__box-blue-750-spaced">
              These were sent to the bank and the bank never replied, so the money may or may not have left the cardholder&rsquo;s account. <b>Do not take them again.</b> Ask the bank what happened.
            </div>
            <table className="lg-w-full lg-collapse lg-fs-md">
              <tbody>{stuck.slice(0, 10).map((r) => (
                <tr key={r.reference}>
                  <td className="lg-payments-workspace__cell-inherit-font-padded">{r.reference}</td>
                  <td className="lg-payments-workspace__cell-padded">{r.gateway}</td>
                  <td className="lg-payments-workspace__cell-padded">{fmtMoney(Number(r.amount) + Number(r.surchargeAmount || 0))}</td>
                  <td className="lg-text-muted lg-payments-workspace__cell-padded">{r.callerReference || r.purpose}</td>
                  <td className={`lg-payments-workspace__cell-padded-2 ${(r.status === 'reconciled') ? 'lg-payments-workspace__td-i6--v1a' : 'lg-payments-workspace__td-i6--v1b'}`}>{r.status === 'reconciled' ? 'the bank took it — receipt it by hand' : r.responseText || 'waiting'}</td>
                </tr>
              ))}</tbody>
            </table>
            <button className="lg-btn--sm lg-mt-2" disabled={asking} onClick={askTheBank}>{asking ? 'Asking the bank…' : 'Ask the bank what happened'}</button>
            {asked && (
              <ul className="lg-fs-md lg-pl-5 lg-payments-workspace__list-spaced">
                {asked.length === 0 ? <li>Nothing to ask about.</li>
                  : asked.map((a) => <li key={a.reference}><b>{a.reference}</b>: {a.outcome}. {a.detail}</li>)}
              </ul>
            )}
          </div>
        )}

        {!edit && cat.length > 0 && (
          <div className="lg-mb-3">
            <label className="lg-label lg-block" >Add a gateway</label>
            <select className="lg-input lg-payments-workspace__select-max-w320" value="" onChange={(e) => {
              const d = cat.find((x) => x.code === e.target.value);
              if (d) setEdit({ isActive: true, mode: 'simulator', code: d.code, name: d.name, apiUrl: '', capture: d.capture, credentials: d.credentials });
            }}>
              <option value="">&mdash; choose a bank &mdash;</option>
              {cat.map((d) => <option key={d.code} value={d.code}>{d.name} &mdash; {d.bank}</option>)}
            </select>
          </div>
        )}

        {edit ? (
          <div className="lg-payments-workspace__box-bg-page-bordered">
            <div className="lg-fw-700 lg-fs-base">{desc?.name || edit.name || edit.code}</div>
            {desc?.bank && <div className="lg-fs-sm lg-text-muted lg-mb-2">{desc.bank}</div>}
            {capture && (
              <div className="lg-fs-sm lg-fw-700 lg-mb-1 lg-payments-workspace__div-i7" style={cssVars({ '--lg-payments-workspace-i7-color': cssPx(capture.colour) })}>{capture.text}</div>
            )}
            {desc?.pciScope && (
              <div className="lg-fs-sm lg-payments-workspace__box-bg-white-bordered">
                <b>What this costs in compliance.</b> {desc.pciScope}
              </div>
            )}
            {!edit.id && !desc && <div className="lg-field"><label className="lg-label">Code</label><input className="lg-input" value={edit.code || ''} onChange={(e) => setEdit({ ...edit, code: e.target.value })} placeholder="e.g. BPOINT" /></div>}
            <div className="lg-field"><label className="lg-label">Name shown to staff</label><input className="lg-input" value={edit.name || ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></div>
            {desc?.authorises !== false && (
              <div className="lg-field"><label className="lg-label">Operating mode</label>
                <select className="lg-input" value={edit.mode || 'simulator'} onChange={(e) => setEdit({ ...edit, mode: e.target.value })}>
                  <option value="simulator">Simulator &mdash; no money moves, nothing is sent to the bank</option>
                  <option value="live">Live &mdash; real cards, real money</option>
                </select>
                <div className={`lg-fs-sm lg-mt-1 ${(edit.mode === 'live') ? 'lg-payments-workspace__div-i8--v1a' : 'lg-payments-workspace__div-i8--v1b'}`}>
                  {edit.mode === 'live'
                    ? `Live mode sends real cards to ${desc?.bank || 'the bank'}. Tick the bank's test facility below first, run a test transaction, and untick it once the bank has approved one.`
                    : 'Simulator approves cards and writes to the register so you can prove the receipting and the ledger work. Nothing reaches a bank and no card details leave this system.'}
                </div>
              </div>
            )}
            {/* ---- THE BANK'S OWN TEST FACILITY, WHICH IS NOT THE SIMULATOR
                 Two different things, and the council that confuses them never
                 gets live. The simulator answers payments ITSELF and contacts
                 nobody, which proves this product and proves nothing about the
                 council's merchant facility. This is a REAL call to the REAL
                 bank against its test merchant: the credential, the network,
                 the request and the bank's own validation are all exercised
                 and no money moves. It is the step every council does first,
                 and until this build there was no way to do it. */}
            {desc?.authorises !== false && edit.mode === 'live' && (
              <div className="lg-mb-3 lg-payments-workspace__box-bg-grey-50-2-bordered">
                <label className="lg-fw-700 lg-flex lg-items-center lg-gap-2 lg-fs-md">
                  <input type="checkbox" checked={edit.testMode === true} onChange={(e) => setEdit({ ...edit, testMode: e.target.checked })} />
                  Send to the bank&rsquo;s TEST facility, not its real one
                </label>
                <div className="lg-fs-sm lg-mt-1 lg-payments-workspace__box-blue-750-lh1_55">
                  {edit.testMode
                    ? 'Every payment this council takes goes to the bank as a TEST and no money moves, including payments residents make in the app. Right for proving the integration, wrong to leave on.'
                    : 'Payments go to the bank for real. Tick this while you are setting the gateway up, prove a transaction with the bank\u2019s test card, then untick it.'}
                </div>
              </div>
            )}
            {creds.map((f: any) => {
              const stored = f.secret && (edit.hasSecret || edit.hasPassword);
              const value = f.key === 'secret' ? (edit.secret ?? edit.password ?? '') : (edit[f.key] ?? '');
              return (
                <div key={f.key} className="lg-field">
                  <label className="lg-label">
                    {f.label}{f.required && !stored ? ' *' : ''}
                    {stored && <span className="lg-text-muted lg-fw-400">{' (stored — leave blank to keep it)'}</span>}
                  </label>
                  <PasswordInput
                    className="lg-input"
                    type={f.secret ? 'password' : 'text'}
                    value={value}
                    onChange={(e) => setEdit({ ...edit, [f.key === 'secret' ? 'secret' : f.key]: e.target.value })}
                    placeholder={stored ? '••••••••' : (f.key === 'apiUrl' ? (desc?.defaultApiUrl || '') : '')}
                    autoComplete={f.secret ? 'new-password' : 'off'}
                  />
                  {f.hint && <div className="lg-fs-sm lg-text-muted lg-mt-1">{f.hint}</div>}
                </div>
              );
            })}
            <div className="lg-flex lg-gap-3">
              <div className="lg-field lg-flex-1" ><label className="lg-label">Card surcharge %</label><input className="lg-input" type="number" value={edit.surchargePercent ?? ''} onChange={(e) => setEdit({ ...edit, surchargePercent: e.target.value })} placeholder="0" /></div>
              <div className="lg-field lg-flex-1" ><label className="lg-label">Currency</label><input className="lg-input" value={edit.currency || ''} onChange={(e) => setEdit({ ...edit, currency: e.target.value })} placeholder="AUD" /></div>
            </div>
            <div className="lg-flex lg-gap-5">
              <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md"><input type="checkbox" checked={edit.isActive !== false} onChange={(e) => setEdit({ ...edit, isActive: e.target.checked })} /> Active</label>
              <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md"><input type="checkbox" checked={!!edit.isDefault} onChange={(e) => setEdit({ ...edit, isDefault: e.target.checked })} /> Default gateway</label>
            </div>
            <Lead tone="plain" className="lg-payments-workspace__lead-i9">
              Card numbers and security numbers are never stored anywhere in this system &mdash; only the card type and the last four digits are kept on each receipt. The credential above is encrypted with a key held outside the database, so a stolen database backup does not hand over the council&rsquo;s merchant facility.
            </Lead>
            <div className="lg-flex lg-justify-end lg-gap-2"><button className="lg-btn--ghost" onClick={() => { setEdit(null); setError(null); }}>Cancel</button><button className="lg-btn" onClick={save}>Save</button></div>
          </div>
        ) : (
          <table className="lg-w-full lg-collapse lg-fs-md">
            <tbody>{rows.map((g) => {
              const c = CAPTURE_LABEL[g.capture || 'none'];
              return (
                <tr key={g.id}>
                  <td className="lg-payments-workspace__cell-padded-3">
                    <b>{g.name}</b> {g.isDefault && <span className="lg-fs-xs lg-text-brand">&middot; default</span>} {g.mode && g.canAuthorise !== false && <span className={`lg-fs-xs lg-fw-700 ${(g.mode === 'live') ? 'lg-payments-workspace__span-i10--v1a' : 'lg-payments-workspace__span-i10--v1b'}`}>&middot; {g.mode === 'live' ? 'LIVE' : 'SIMULATOR'}</span>} {!g.isActive && <span className="lg-fs-xs lg-payments-workspace__text-red-650-2">&middot; inactive</span>}
                    <div className="lg-text-muted lg-fs-sm">{g.bank || g.code}{g.merchantId ? ` · ${g.merchantId}` : ''}{g.canAuthorise !== false && !g.hasSecret ? ' · no credential stored' : ''}</div>
                    {c && <div className="lg-fs-sm lg-payments-workspace__div-i11" style={cssVars({ '--lg-payments-workspace-i11-color': cssPx(c.colour) })}>{c.text}</div>}
                    {/* ---- WHAT IS STILL MISSING, NAMED ---------------------
                        A gateway that is configured except for one field used
                        to look exactly like one that was never touched. The
                        council found out which when a resident could not pay. */}
                    {missingFor(g, cat).length > 0 && (
                      <div className="lg-fs-sm lg-mt-1 lg-payments-workspace__box-red-650-5">
                        Still needed before this can go live: {missingFor(g, cat).join(', ')}.
                      </div>
                    )}
                    {g.testMode && (
                      <div className="lg-fs-sm lg-mt-1 lg-fw-700 lg-payments-workspace__box-amber-750-4">
                        Sending to the bank&rsquo;s TEST facility. No money moves, including payments residents make in the app.
                      </div>
                    )}
                    {tested[g.code] && (
                      <div className="lg-fs-sm lg-mt-1 lg-payments-workspace__box-rounded-lh1_55 lg-payments-workspace__div-i12" style={cssVars({ '--lg-payments-workspace-i12-background': cssPx(tested[g.code].state === 'reachable' ? 'var(--lg-grey-50-8)' : tested[g.code].state === 'rejected' ? 'var(--lg-grey-50-11)' : 'var(--lg-grey-50-2)'), '--lg-payments-workspace-i12-border': cssPx(`1px solid ${tested[g.code].state === 'reachable' ? 'var(--lg-green-750-3)' : tested[g.code].state === 'rejected' ? 'var(--lg-red-550-2)' : 'var(--lg-amber-550)'}`) })} role="status">
                        {tested[g.code].detail}
                      </div>
                    )}
                    {/* ---- THE TEST TRANSACTION -----------------------------
                        A real call to the real bank, against its test
                        facility, with the bank's own test card. The server
                        forces test mode on for this one call whatever the
                        setting above says, caps the amount, and records
                        nothing as a payment. */}
                    {txnFor === g.code && (
                      <div className="lg-mt-2 lg-payments-workspace__box-bg-grey-50-2-bordered">
                        <div className="lg-fw-700 lg-fs-md">Send one test transaction</div>
                        <div className="lg-fs-sm lg-payments-workspace__box-blue-750-lh1_55-2">
                          Use the test card your bank publishes, not a real one. This goes to the bank&rsquo;s test
                          facility, so no money moves and nothing is recorded as a payment. What comes back is the
                          bank&rsquo;s own answer, word for word.
                        </div>
                        <div className="lg-flex lg-gap-2 lg-wrap">
                          <input className="lg-input lg-mb-0 lg-payments-workspace__input-i13" inputMode="numeric"
                            placeholder="Test card number" value={txnCard.cardNumber}
                            onChange={(e) => setTxnCard({ ...txnCard, cardNumber: e.target.value })} aria-label="Test card number" />
                          <input className="lg-input lg-mb-0 lg-payments-workspace__input-i14" inputMode="numeric"
                            placeholder="CVN" value={txnCard.cvn}
                            onChange={(e) => setTxnCard({ ...txnCard, cvn: e.target.value })} aria-label="Card security number" />
                          <input className="lg-input lg-mb-0 lg-payments-workspace__input-i15" inputMode="numeric"
                            placeholder="MM" value={txnCard.expiryMonth}
                            onChange={(e) => setTxnCard({ ...txnCard, expiryMonth: e.target.value })} aria-label="Expiry month" />
                          <input className="lg-input lg-mb-0 lg-payments-workspace__input-i14" inputMode="numeric"
                            placeholder="YYYY" value={txnCard.expiryYear}
                            onChange={(e) => setTxnCard({ ...txnCard, expiryYear: e.target.value })} aria-label="Expiry year" />
                          <input className="lg-input lg-mb-0 lg-payments-workspace__input-i14" type="number" min={0.01} max={5} step={0.01}
                            value={txnCard.amount}
                            onChange={(e) => setTxnCard({ ...txnCard, amount: e.target.value })} aria-label="Amount, up to five dollars" />
                        </div>
                        <div className="lg-flex lg-gap-2 lg-mt-2">
                          <button className="lg-btn--sm" onClick={() => sendTestTxn(g.code)} disabled={txnBusy}>
                            {txnBusy ? 'Sending…' : 'Send it'}
                          </button>
                          <button className="lg-btn--ghost" onClick={() => { setTxnFor(null); setTxnResult(null); }}>Close</button>
                        </div>
                        {txnResult && (
                          <div className={`lg-fs-sm lg-mt-2 lg-payments-workspace__box-rounded-lh1_55 lg-payments-workspace__div-i18 ${(txnResult.approved) ? 'lg-payments-workspace__div-i18--v1a' : 'lg-payments-workspace__div-i18--v1b'}`} style={cssVars({ '--lg-payments-workspace-i18-border': cssPx(`1px solid ${txnResult.approved ? 'var(--lg-green-750-3)' : 'var(--lg-red-550-2)'}`) })} role="status">
                            <div className="lg-fw-700">
                              {txnResult.approved ? 'The bank APPROVED it' : 'The bank did not approve it'}
                              {txnResult.responseCode ? ` · code ${txnResult.responseCode}` : ''}
                            </div>
                            <div className="lg-mt-1">{txnResult.responseText}</div>
                            {txnResult.approved && (
                              <div className="lg-mt-1 lg-text-muted">
                                {txnResult.cardType} ending {txnResult.cardLast4}
                                {txnResult.authCode ? ` · auth ${txnResult.authCode}` : ''}
                                {txnResult.bankReceipt ? ` · receipt ${txnResult.bankReceipt}` : ''}
                                . Nothing has been recorded as a payment, so this will not appear in the register.
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </td>
                  <td className="lg-text-right lg-nowrap lg-payments-workspace__cell-padded-3">
                    {g.canAuthorise !== false && (
                      <button className="lg-btn--sm lg-mr-2" onClick={() => testOne(g.code)} disabled={testing === g.code} title="Signs in to the bank with what is stored here. No card is sent and no money moves."
                      >{testing === g.code ? 'Testing…' : 'Test the connection'}</button>
                    )}
                    {g.canAuthorise !== false && g.mode === 'live' && (
                      <button className="lg-btn--sm lg-mr-2" onClick={() => { setTxnFor(txnFor === g.code ? null : g.code); setTxnResult(null); }} title="Sends one real transaction to the bank's TEST facility with a test card. No money moves and nothing is recorded."
                      >Test a transaction</button>
                    )}
                    <button className="lg-btn--sm" onClick={() => setEdit({ ...g, secret: '' })}>Edit</button>
                  </td>
                </tr>
              );
            })}</tbody>
          </table>
        )}
        {!edit && <EmbedPanel />}
      </div>
    </Shell>
  );
}

/** A drawer where one was asked for, a plain page where one was not. The screen
 *  moved to Administration and is still reachable as a drawer, so the body is
 *  written once and wrapped twice rather than copied. */
function Shell({ onClose, children }: { onClose?: () => void; children: any }) {
  if (onClose) return <Drawer width={620} onClose={onClose} title="Payment gateways">{children}</Drawer>;
  return <>{children}</>;
}

/**
 * Which of the council's own websites may show a payment form.
 *
 * This list is the ONLY thing deciding which pages can frame a payment in this
 * council's name, so the screen says that in as many words. It is the one
 * setting here where a vague entry is not a small mistake: a wildcard would mean
 * any page anywhere, which is why the server refuses one and this explains why
 * before somebody tries.
 *
 * The key is shown once, by the save that mints it, and there is deliberately no
 * way to read it back. A key that can be read back leaks out of a screenshot or
 * a support ticket, and the cost of losing this one is pressing the button again.
 */
function EmbedPanel() {
  const [cfg, setCfg] = useState<any | null>(null);
  const [origins, setOrigins] = useState('');
  const [newKey, setNewKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.paymentEmbedConfig()
      .then((c) => { setCfg(c); setOrigins((c.allowedOrigins || []).join('\n')); })
      .catch((e) => setError(e.message || String(e)));
  }, []);
  async function save(rotate: boolean) {
    setBusy(true); setError(null); setNewKey(null);
    try {
      const r = await api.savePaymentEmbedConfig({
        enabled: !!cfg?.enabled,
        allowedOrigins: origins.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean),
        tokenTtlSeconds: Number(cfg?.tokenTtlSeconds) || 900,
        channelLabel: cfg?.channelLabel || 'Council website',
        rotateApiKey: rotate,
      });
      setCfg({ ...r, apiKey: undefined });
      setOrigins((r.allowedOrigins || []).join('\n'));
      if (r.apiKey) setNewKey(r.apiKey);
    } catch (e: any) { setError(e.message || String(e)); } finally { setBusy(false); }
  }
  /* role="alert" here as well as on the banner below. This is the one that
     shows when the settings could not be LOADED at all, which is exactly the
     case where somebody using a screen reader would otherwise sit looking at a
     panel that never finished loading and never be told why. */
  if (!cfg) return <div className="lg-mt-3 lg-payments-workspace__box-bg-page-bordered">{error ? <div className="lg-err" role="alert">{error}</div> : <div className="lg-hint">Loading&hellip;</div>}</div>;
  return (
    <div className="lg-mt-4 lg-payments-workspace__box-bg-page-bordered">
      <div className="lg-fw-700 lg-fs-base lg-mb-1">Payments on the council&rsquo;s own website</div>
      <Lead tone="plain" className="lg-payments-workspace__lead-i19">
        A small payment form that the council&rsquo;s website can show inside a frame. It takes one payment, of an amount the
        council&rsquo;s own web server states, and it can do nothing else: it cannot look up an account, a balance or a name,
        so a payment link cannot be used to read somebody&rsquo;s details. Nothing else in this system becomes framable.
      </Lead>
      {error && <div className="lg-err" role="alert">{error}</div>}
      <label className="lg-flex lg-items-center lg-gap-2 lg-fs-md"><input type="checkbox" checked={!!cfg.enabled} onChange={(e) => setCfg({ ...cfg, enabled: e.target.checked })} /> Allow the council&rsquo;s website to show a payment form</label>
      <div className="lg-field">
        <label className="lg-label">The council&rsquo;s websites, one per line</label>
        <textarea
          className="lg-input lg-fs-md lg-payments-workspace__textarea-min-h68-inherit-font"
          value={origins}
          onChange={(e) => setOrigins(e.target.value)}
          placeholder={'https://www.yourcouncil.nsw.gov.au\nhttps://pay.yourcouncil.nsw.gov.au'}
        />
        <Lead tone="plain" className="lg-payments-workspace__lead-i20">
          The site&rsquo;s address only, not a page on it, and https. <b>This list is the only thing that decides which pages
          can show a payment form in this council&rsquo;s name</b>, so a wildcard is not accepted. Each payment is tied to one
          of these, and no other page &mdash; not even another of these &mdash; can show that payment.
        </Lead>
      </div>
      <div className="lg-flex lg-gap-3">
        <div className="lg-field lg-flex-1" ><label className="lg-label">A form stays usable for (seconds)</label>
          <input className="lg-input" type="number" value={cfg.tokenTtlSeconds ?? 900} onChange={(e) => setCfg({ ...cfg, tokenTtlSeconds: e.target.value })} />
          <div className="lg-fs-sm lg-text-muted lg-mt-1">Between 2 and 60 minutes. Shorter is safer: the window is how long a copied link could still pay.</div>
        </div>
        <div className="lg-field lg-flex-1" ><label className="lg-label">Shown on receipts as</label>
          <input className="lg-input" value={cfg.channelLabel || ''} onChange={(e) => setCfg({ ...cfg, channelLabel: e.target.value })} placeholder="Council website" /></div>
      </div>
      <div className="lg-fs-md lg-payments-workspace__box-blue-750-spaced">
        {cfg.hasApiKey
          ? 'A key is stored. The council’s web server sends it to ask for a payment form; it cannot read anything and cannot take money on its own.'
          : 'No key yet. The council’s web server needs one before it can ask for a payment form.'}
      </div>
      {newKey && (
        <div className="lg-mb-3 lg-payments-workspace__box-bg-grey-50-8-bordered">
          <div className="lg-fw-700 lg-fs-md">Copy this key now. It is not shown again.</div>
          <code className="lg-block lg-fs-md lg-mt-1 lg-payments-workspace__code-break">{newKey}</code>
          <div className="lg-fs-sm lg-text-muted lg-mt-1">
            Give it to whoever maintains the council&rsquo;s website. It belongs on their <b>server</b>, never in a web page.
            If it is lost, generate a new one here &mdash; the old one stops working the moment you do.
          </div>
        </div>
      )}
      <div className="lg-flex lg-justify-end lg-gap-2">
        <button className="lg-btn--ghost" disabled={busy} onClick={() => save(true)}>{cfg.hasApiKey ? 'Save and generate a new key' : 'Save and generate a key'}</button>
        <button className="lg-btn" disabled={busy} onClick={() => save(false)}>Save</button>
      </div>
    </div>
  );
}

function Row({ k, v }: { k: string; v: any }) {
  return <div className="lg-flex lg-fs-base lg-payments-workspace__box-padded"><div className="lg-text-muted lg-payments-workspace__box-w150">{k}</div><div className="lg-flex-1">{v}</div></div>;
}


/* TAKINGS BY PAYMENT TYPE (the Lockhart demonstration, 12 November: "a specific
   identifier ... this is a cat registration, this is a dog registration, this
   is rates ... make a lot of the bank rec partly automated"). Every payment
   carries its type: the fee's code where it paid a fee, else the module. */
function ByPaymentType({ reload }: { reload: number }) {
  const [open, setOpen] = useState(false);
  const [d, setD] = useState<{ rows: any[]; total: number } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { if (open) api.paymentsByType().then(setD).catch((e: any) => setErr(e?.message || String(e))); }, [open, reload]);
  return (
    <div className="lg-mb-3">
      <button type="button" className="lg-btn lg-btn--ghost lg-fs-sm" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{open ? 'Hide takings by payment type' : 'Takings by payment type'}</button>
      {open && err && <div className="lg-err lg-mt-2" role="alert">{err}</div>}
      {open && d && (
        <table className="lg-rx-table">
          <thead><tr><th>Payment type</th><th className="lg-text-right">Payments</th><th className="lg-text-right">Amount</th><th className="lg-text-right">Card surcharge</th></tr></thead>
          <tbody>
            {d.rows.map((r) => <tr key={r.paymentType}><td>{r.paymentType}</td><td className="lg-text-right">{r.count}</td><td className="lg-text-right">{fmtMoney(r.amount)}</td><td className="lg-text-right">{fmtMoney(r.surcharge)}</td></tr>)}
            <tr className="lg-fw-700"><td>Total</td><td /><td className="lg-text-right">{fmtMoney(d.total)}</td><td /></tr>
          </tbody>
        </table>
      )}
    </div>
  );
}
