import { useEffect, useState } from 'react';
import { PURPLE, cssVars, cssPx } from './ui';
import { cardEntry } from './api';
import './styles/screens/batch5.css';

/* ---- WHERE THE CARD IS TYPED (BR-14) ---------------------------------------
 * A council whose gateway takes the card on the bank's own page has no card
 * fields here at all: the officer presses the screen's pay button and the
 * bank's page opens (HostedCheckout.tsx). Read once per session. */
let HOSTED: boolean | null = null;
let loading: Promise<boolean> | null = null;
function loadHosted(): Promise<boolean> {
  if (HOSTED != null) return Promise.resolve(HOSTED);
  loading = loading || cardEntry().then((r) => (HOSTED = !!r?.hosted)).catch(() => (HOSTED = false));
  return loading;
}
export function useHostedCardEntry(): boolean {
  const [h, setH] = useState<boolean>(HOSTED === true);
  useEffect(() => { let on = true; loadHosted().then((v) => { if (on) setH(v); }); return () => { on = false; }; }, []);
  return h;
}

/* =============================================================================
 * Taking a card, at the counter or over the telephone.
 *
 * This lived inside VenueWorkspace, because venue hire was the only staff screen
 * that took a card. It is here now because permits take one too, and a second
 * copy of a card form is the kind of duplication that ends with the two of them
 * disagreeing about what a valid expiry is. The venue workspace imports it from
 * here and renders exactly what it rendered before.
 *
 * The full card number reaches the gateway through the API and is never stored:
 * the card type and the last four digits are all that are kept, on the receipt.
 * Nothing in this file holds a number after the request is sent.
 * ===========================================================================*/

/** Card brand from the PAN's IIN range (display only — the gateway decides). */
export const cardBrand = (pan: string) => { const n = String(pan || '').replace(/\D/g, ''); if (/^4/.test(n)) return 'Visa'; if (/^(5[1-5]|2[2-7])/.test(n)) return 'Mastercard'; if (/^3[47]/.test(n)) return 'Amex'; if (/^3(0[0-5]|[68])/.test(n)) return 'Diners'; return ''; };

/** Build the card fields to send to the gateway from the pay state. */
export const cardPayDto = (pay: any) => (HOSTED ? { hosted: true } : { cardNumber: String(pay.cardNumber || '').replace(/\D/g, ''), cvn: pay.cvn || undefined, expiryMonth: pay.expMonth || undefined, expiryYear: pay.expYear || undefined, cardHolder: pay.cardHolder || undefined });

/** Enough of a card to be worth sending. Checked here so the officer is told
 *  before the card is touched; the API checks it again regardless. */
export const cardReady = (pay: any) => { if (HOSTED) return true; const n = String(pay.cardNumber || '').replace(/\D/g, ''); const m = Number(pay.expMonth); return n.length >= 12 && m >= 1 && m <= 12 && /^\d{2}$/.test(String(pay.expYear || '')) && /^\d{3,4}$/.test(String(pay.cvn || '')); };

/**
 * Has this expiry already passed?
 *
 * A card is good until the LAST DAY of its expiry month, so this compares month
 * against month. Conservative on purpose: anything it cannot read as a month and
 * a year comes back false and is left to `cardReady`, so it can never be the
 * thing that blocks a valid card.
 */
export const cardExpired = (mm: any, yy: any): boolean => {
  const month = Number(String(mm ?? '').trim());
  const year = Number(String(yy ?? '').trim());
  if (!Number.isInteger(month) || month < 1 || month > 12) return false;
  if (!Number.isInteger(year) || year < 0 || year > 99) return false;
  const now = new Date();
  return (2000 + year) * 12 + (month - 1) < now.getFullYear() * 12 + now.getMonth();
};

/** Credit-card entry, shared by the staff take-payment panels. */
export function CardFields({ v, set, holderDefault, testMode }: { v: any; set: (patch: any) => void; holderDefault?: string; testMode?: boolean }) {
  const hosted = useHostedCardEntry();
  const brand = cardBrand(v.cardNumber || '');
  if (hosted) {
    return (
      <div className="lg-fs-md lg-card-fields__box">
        The card is entered on the bank's own payment page, which opens when you take the payment. The card details never reach this system.
        {testMode && <> The gateway is in <b>test mode</b>: no money is taken.</>}
      </div>
    );
  }
  return (
    <div>
      {testMode && <div className="lg-fs-sm lg-mb-2 lg-card-fields__box">Gateway is in <b>test/simulator</b> mode — no real charge. Use a test card e.g. <b>4111 1111 1111 1111</b> (Visa) or <b>5123 4567 8901 2346</b> (Mastercard), any future expiry, any CVN. A card ending <b>0008</b> or CVN <b>000</b> will simulate a decline.</div>}
      <div className="lg-flex lg-gap-2 lg-card-fields__box-2">
        {['Visa', 'Mastercard', 'Amex', 'Diners'].map((b) => { const on = brand === b; return (
          <span key={b} className={`lg-fs-xs lg-fw-800 lg-card-fields__text lg-card-fields__span-i1 ${(on) ? 'lg-card-fields__span-i1--v1a' : 'lg-card-fields__span-i1--v1b'}`} style={cssVars({ '--lg-card-fields-i1-border': cssPx(`1px solid ${on ? PURPLE : 'var(--lg-grey-150)'}`) })}>{b === 'Mastercard' ? 'MC' : b === 'Diners' ? 'Diners' : b.toUpperCase()}</span>
        ); })}
      </div>
      <label className="lg-label">Card holder</label>
      <input className="lg-input" value={v.cardHolder ?? holderDefault ?? ''} onChange={(e) => set({ cardHolder: e.target.value })} placeholder="Name on card" />
      <label className="lg-label">Card number</label>
      <input className="lg-input" inputMode="numeric" autoComplete="off" placeholder="•••• •••• •••• ••••" value={v.cardNumber || ''} onChange={(e) => set({ cardNumber: e.target.value.replace(/[^\d ]/g, '').slice(0, 23) })} />
      <div className="lg-flex lg-gap-3">
        <div className="lg-flex-1"><label className="lg-label">Expiry MM</label><input className="lg-input" inputMode="numeric" maxLength={2} placeholder="MM" value={v.expMonth || ''} onChange={(e) => set({ expMonth: e.target.value.replace(/\D/g, '').slice(0, 2) })} /></div>
        <div className="lg-flex-1"><label className="lg-label">Expiry YY</label><input className="lg-input" inputMode="numeric" maxLength={2} placeholder="YY" value={v.expYear || ''} onChange={(e) => set({ expYear: e.target.value.replace(/\D/g, '').slice(0, 2) })} /></div>
        <div className="lg-flex-1"><label className="lg-label">CVN</label><input className="lg-input" inputMode="numeric" maxLength={4} placeholder="•••" value={v.cvn || ''} onChange={(e) => set({ cvn: e.target.value.replace(/\D/g, '').slice(0, 4) })} /></div>
      </div>
    </div>
  );
}
