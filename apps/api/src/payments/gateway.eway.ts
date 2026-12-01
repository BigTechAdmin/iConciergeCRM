import { BadRequestException, Logger } from '@nestjs/common';
import { fetchWithTimeout, assertConfiguredUrl } from '../common/http-client';
import { round2 } from '../common/money';
import type {
  CaptureEvidence, CapturePlan, CardAuthResult, GatewayAdapter, GatewayContext,
  GatewayRequest, GatewayVerification,
} from './gateway.types';

/* =============================================================================
 * gateway.eway.ts: eWAY, the gateway Bendigo Bank offers its councils
 * (the Lockhart demonstration, 12 November: "they would then go to a payment
 * gateway, which for us would be Bendigo Bank").
 *
 * eWAY's Responsive Shared Page: the card is typed into eWAY's own page, on
 * eWAY's own address, so no card number reaches the council's servers and the
 * council qualifies for the short self-assessment (SAQ A), as with BPOINT's
 * payment page.
 *
 *   1. PREPARE. This server asks eWAY for an AccessCode for one payment:
 *      POST {base}/AccessCodesShared with the amount in cents, the council's
 *      reference for the payment and the payment type, and where eWAY should
 *      send the browser afterwards. eWAY answers with the AccessCode and the
 *      address of its page (SharedPaymentUrl).
 *   2. CAPTURE. The browser shows eWAY's page. The card is typed there.
 *   3. RESULT. eWAY sends the browser back with ?AccessCode=... . Nothing the
 *      browser brings is believed: this server asks eWAY, server to server
 *      (GET {base}/AccessCode/{AccessCode}), what happened, and checks the
 *      answer is for THIS payment and THIS amount before recording it.
 *
 * Refunds go through POST {base}/Transaction/{TransactionID}/Refund.
 * Authentication is HTTP Basic with the eWAY API key and API password.
 *
 * THE PAYMENT TYPE TRAVELS WITH THE PAYMENT. The invoice description eWAY
 * holds, and shows in its reports and settlement files, starts with the
 * payment type (for example "RATES" or a fee code such as "DOG-REG"), which is
 * what lets the bank reconciliation say what each deposit was for.
 *
 * Built to eWAY's published Rapid API (v3.1). As with every gateway in this
 * product, it is run against the council's own eWAY sandbox before go-live,
 * and the gateway's mode stays on simulator until somebody has done that.
 * ===========================================================================*/

const EWAY_LIVE = 'https://api.ewaypayments.com';
const EWAY_SANDBOX = 'https://api.sandbox.ewaypayments.com';

export class EwayAdapter implements GatewayAdapter {
  readonly code = 'EWAY';
  readonly name = 'eWAY (Bendigo Bank)';
  readonly capture = 'hosted-page' as const;
  private readonly log = new Logger('eWAY');

  private creds(ctx: GatewayContext) {
    const cfg = ctx.config.config || {};
    const apiUrl = String(ctx.config.apiUrl || cfg.apiUrl || (cfg.sandbox === true ? EWAY_SANDBOX : EWAY_LIVE)).replace(/\/+$/, '');
    const key = ctx.config.username || cfg.username || '';
    const password = ctx.config.secret || '';
    if (!key || !password) throw new BadRequestException('eWAY is set to live mode but its API key or API password is missing. Set them in Payment gateways.');
    return { cfg, apiUrl, auth: Buffer.from(`${key}:${password}`).toString('base64') };
  }

  /** Where eWAY sends the browser when the card has been dealt with. */
  static resultUrl(publicBaseUrl: string, council: string, reference: string): string {
    return `${String(publicBaseUrl).replace(/\/+$/, '')}/api/payments/eway-result/${encodeURIComponent(council)}/${encodeURIComponent(reference)}`;
  }

  /** The words eWAY shows against the payment: the payment type first. */
  static description(req: GatewayRequest): string {
    const type = String((req as any).paymentType || req.purpose || 'PAYMENT').toUpperCase().replace(/[^A-Z0-9-]+/g, '-').slice(0, 30);
    return `${type} ${req.callerReference || req.reference}`.slice(0, 64);
  }

  async prepare(ctx: GatewayContext, req: GatewayRequest): Promise<CapturePlan> {
    const { cfg, apiUrl, auth } = this.creds(ctx);
    const publicBase = String(cfg.publicBaseUrl || '').trim();
    if (!/^https:\/\//i.test(publicBase) && process.env.ALLOW_PRIVATE_URL_FETCH !== 'true') {
      throw new BadRequestException('eWAY\'s payment page needs this council\'s web address (https) to send the browser back to. Set it under Administration, Payment gateways.');
    }
    await assertConfiguredUrl(apiUrl, 'payment gateway', { requireHttps: true });
    const cents = Math.round(round2(req.amount + req.surchargeAmount) * 100);
    const back = EwayAdapter.resultUrl(publicBase, ctx.council, req.reference);
    const body = {
      Payment: {
        TotalAmount: cents,
        InvoiceNumber: req.reference.slice(-12),
        InvoiceReference: req.reference,
        InvoiceDescription: EwayAdapter.description(req),
        CurrencyCode: String(req.currency || cfg.currency || 'AUD').toUpperCase(),
      },
      RedirectUrl: back,
      CancelUrl: `${back}?cancelled=1`,
      Method: 'ProcessPayment',
      TransactionType: 'Purchase',
    };
    let resp: any = null; let status = 0;
    try {
      const r = await fetchWithTimeout(`${apiUrl}/AccessCodesShared`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Basic ${auth}` }, body: JSON.stringify(body), timeoutMs: 20000,
      });
      status = r.status;
      resp = await r.json().catch(() => null);
    } catch (e: any) {
      this.log.warn(`eWAY AccessCode request failed: ${e?.name || 'error'}`);
      throw new BadRequestException('Could not reach eWAY to start this payment. No payment was taken.');
    }
    if (status === 401 || status === 403) throw new BadRequestException('eWAY refused the council\'s API key or password. Check them under Administration, Payment gateways. No payment was taken.');
    const code = String(resp?.AccessCode || '').trim();
    const url = String(resp?.SharedPaymentUrl || '').trim();
    if (!code || !/^https?:\/\//i.test(url) || String(resp?.Errors || '').trim()) {
      throw new BadRequestException(`eWAY would not start this payment${resp?.Errors ? ` (${String(resp.Errors).slice(0, 80)})` : ''}. No payment was taken.`);
    }
    return {
      gatewayCode: ctx.config.code,
      capture: 'hosted-page',
      reference: req.reference,
      chargeAmount: cents / 100,
      currency: req.currency,
      pageUrl: url,
      expiresInSeconds: Math.max(60, Math.floor((new Date(req.expiresAt).getTime() - Date.now()) / 1000)),
      notice: 'Your card details go to eWAY\'s own page and are not sent to the council.',
    };
  }

  async authorise(ctx: GatewayContext, req: GatewayRequest, ev: CaptureEvidence): Promise<CardAuthResult> {
    if (ev.card?.cardNumber) throw new BadRequestException('eWAY\'s payment page takes the card itself. Card details are not accepted by the council\'s server.');
    const access = String(ev.bankResult?.AccessCode || ev.bankResult?.accessCode || '').trim();
    const base = { gatewayCode: ctx.config.code, mode: 'live' as const, cardType: 'Card', cardLast4: '', processedOn: new Date().toISOString() };
    const pending = (code: string, text: string) => ({ ...base, approved: false, pending: true, responseCode: code, responseText: text, authCode: null, bankReceipt: null, bankTransNo: null, settlementDate: null });
    if (!/^[A-Za-z0-9_-]{8,512}$/.test(access)) return pending('NO_RESULT', 'eWAY did not say what happened to this payment. Do not take it again. Check it in eWAY before anything else.');
    const { cfg, apiUrl, auth } = this.creds(ctx);
    await assertConfiguredUrl(apiUrl, 'payment gateway', { requireHttps: true });
    let resp: any = null; let status = 0;
    try {
      const r = await fetchWithTimeout(`${apiUrl}/AccessCode/${encodeURIComponent(access)}`, { method: 'GET', headers: { Authorization: `Basic ${auth}`, Accept: 'application/json' }, timeoutMs: 20000 });
      status = r.status;
      resp = await r.json().catch(() => null);
    } catch (e: any) {
      this.log.warn(`eWAY result lookup failed: ${e?.name || 'error'}`);
      return pending('COMMS_ERROR', 'Could not ask eWAY what happened to this payment. Do not take it again. It will be checked with the bank.');
    }
    if (status >= 400 || !resp) return pending(`HTTP_${status || 0}`, 'eWAY did not return this payment\'s result. Do not take it again. Check it in eWAY before anything else.');
    const cents = Math.round(round2(req.amount + req.surchargeAmount) * 100);
    const ref = String(resp.InvoiceReference || '').trim();
    if (ref !== req.reference || Number(resp.TotalAmount) !== cents) {
      this.log.error(`An eWAY result for ${ref || 'no reference'} and ${resp.TotalAmount} cents arrived against ${req.reference} for ${cents}. Refused.`);
      throw new BadRequestException('That payment result does not belong to this payment.');
    }
    const approved = resp.TransactionStatus === true;
    return {
      ...base,
      approved,
      pending: false,
      responseCode: String(resp.ResponseCode ?? ''),
      responseText: String(resp.ResponseMessage || (approved ? 'Approved' : 'Declined')),
      authCode: resp.AuthorisationCode || null,
      bankReceipt: resp.TransactionID ? String(resp.TransactionID) : null,
      bankTransNo: resp.TransactionID ? String(resp.TransactionID) : null,
      settlementDate: null,
      testMode: cfg.sandbox === true,
    } as CardAuthResult;
  }

  async refund(ctx: GatewayContext, original: { bankTransNo: string; reference: string }, amount: number): Promise<CardAuthResult> {
    const base = { gatewayCode: ctx.config.code, mode: 'live' as const, cardType: 'Card', cardLast4: '', processedOn: new Date().toISOString() };
    if (!original.bankTransNo) throw new BadRequestException('The original eWAY transaction number is not recorded, so this refund has to be made in eWAY itself.');
    const { apiUrl, auth } = this.creds(ctx);
    await assertConfiguredUrl(apiUrl, 'payment gateway', { requireHttps: true });
    const cents = Math.round(round2(amount) * 100);
    try {
      const r = await fetchWithTimeout(`${apiUrl}/Transaction/${encodeURIComponent(original.bankTransNo)}/Refund`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Basic ${auth}` },
        body: JSON.stringify({ Refund: { TotalAmount: cents, TransactionID: original.bankTransNo, InvoiceReference: original.reference } }), timeoutMs: 20000,
      });
      const resp: any = await r.json().catch(() => ({}));
      const approved = r.ok && resp?.TransactionStatus === true;
      return { ...base, approved, pending: false, responseCode: String(resp?.ResponseCode ?? `HTTP_${r.status}`),
        responseText: approved ? 'Refunded' : `eWAY did not accept the refund${resp?.Errors ? ` (${String(resp.Errors).slice(0, 80)})` : ''}. Nothing was refunded.`,
        authCode: resp?.AuthorisationCode || null, bankReceipt: resp?.TransactionID ? String(resp.TransactionID) : null,
        bankTransNo: resp?.TransactionID ? String(resp.TransactionID) : null, settlementDate: null };
    } catch (e: any) {
      this.log.warn(`eWAY refund failed: ${e?.name || 'error'}`);
      return { ...base, approved: false, pending: true, responseCode: 'COMMS_ERROR', responseText: 'Could not reach eWAY. Check in eWAY whether the refund was made before trying again.', authCode: null, bankReceipt: null, bankTransNo: null, settlementDate: null };
    }
  }

  /** Can this council reach eWAY with this key? Asking for a transaction that does not exist answers 401 for a bad key and anything else for a good one. */
  async verify(ctx: GatewayContext): Promise<GatewayVerification> {
    let apiUrl = EWAY_LIVE;
    try {
      const c = this.creds(ctx); apiUrl = c.apiUrl;
      await assertConfiguredUrl(apiUrl, 'payment gateway', { requireHttps: true });
      const r = await fetchWithTimeout(`${apiUrl}/Transaction/0`, { method: 'GET', headers: { Authorization: `Basic ${c.auth}`, Accept: 'application/json' }, timeoutMs: 15000 });
      if (r.status === 401 || r.status === 403) return { state: 'rejected', detail: 'eWAY answered and refused this API key or password.', status: r.status, endpoint: apiUrl };
      return { state: 'reachable', detail: 'eWAY answered and accepted this API key.', status: r.status, endpoint: apiUrl };
    } catch (e: any) {
      if (e instanceof BadRequestException) return { state: 'rejected', detail: String(e.message), status: null, endpoint: apiUrl };
      return { state: 'unreachable', detail: 'Nothing answered at eWAY\'s address from this server.', status: null, endpoint: apiUrl };
    }
  }
}
