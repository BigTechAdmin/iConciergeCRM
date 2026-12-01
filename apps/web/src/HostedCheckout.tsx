import { useEffect, useRef, useState } from 'react';
import { MUT } from './ui';
import { registerHostedCheckout, absoluteApiUrl } from './api';
import './styles/screens/batch1.css';

/* =============================================================================
 * THE BANK'S PAYMENT PAGE, IN A FRAME (BR-14)
 *
 * Mounted once at the root of the staff app. When a card payment answers that
 * the card goes on the bank's own page, api.ts asks this to show that page.
 * The card is typed into the bank's frame, on the bank's address: this app
 * cannot read it and never holds it. When the bank's page is finished, the
 * page it returns to tells this frame "finished", and the payment carries on
 * where it was. "I have finished" does the same for a browser that blocks the
 * message.
 * ========================================================================== */
type Plan = { reference: string; pageUrl: string; chargeAmount?: number; notice?: string };

export function HostedCheckoutHost() {
  const [cur, setCur] = useState<{ plan: Plan; resolve: (r: string) => void; reject: (e: Error) => void } | null>(null);
  const curRef = useRef(cur); curRef.current = cur;
  useEffect(() => {
    registerHostedCheckout((plan) => new Promise<string>((resolve, reject) => setCur({ plan, resolve, reject })));
    const onMsg = (e: MessageEvent) => {
      const c = curRef.current;
      if (c && e.data && e.data.lgerpPayment === 'finished' && e.data.reference === c.plan.reference) { setCur(null); c.resolve(c.plan.reference); }
    };
    window.addEventListener('message', onMsg);
    return () => { registerHostedCheckout(null); window.removeEventListener('message', onMsg); };
  }, []);
  if (!cur) return null;
  const amount = cur.plan.chargeAmount != null ? cur.plan.chargeAmount.toLocaleString('en-AU', { style: 'currency', currency: 'AUD' }) : '';
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="hosted-checkout-title" className="lg-overlay lg-flex lg-items-center lg-justify-center lg-hosted-checkout__box-layer">
      <div className="lg-flex lg-col lg-hosted-checkout__box-w-max-h">
        <div className="lg-hosted-checkout__box-rule-bottom-padded">
          <h2 id="hosted-checkout-title" className="lg-m-0 lg-fs-lg">Card payment{amount ? `: ${amount}` : ''}</h2>
          <div className="lg-fs-md lg-text-muted lg-mt-1">{cur.plan.notice || 'The card is entered on the bank’s own page and is not sent to the council.'}</div>
        </div>
        <iframe title="The bank's payment page" src={absoluteApiUrl(cur.plan.pageUrl)} className="lg-w-full lg-hosted-checkout__frame-h460-borderless" />
        <div className="lg-flex lg-gap-2 lg-justify-end lg-hosted-checkout__box-rule-top-padded">
          <button type="button" className="lg-btn--ghost" onClick={() => { const c = cur; setCur(null); c.reject(new Error('The card payment was closed before it finished. If the bank page said it was approved, check the payment register before taking it again.')); }}>Close</button>
          <button type="button" className="lg-btn" onClick={() => { const c = cur; setCur(null); c.resolve(c.plan.reference); }}>I have finished on the bank's page</button>
        </div>
      </div>
    </div>
  );
}
