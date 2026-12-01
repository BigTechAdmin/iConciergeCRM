import { BadRequestException, Logger } from '@nestjs/common';
import { fetchWithTimeout, assertConfiguredUrl } from '../common/http-client';
import type {
  CaptureEvidence, CapturePlan, CardAuthResult, GatewayAdapter, GatewayContext,
  GatewayRequest, GatewayVerification,
} from './gateway.types';
import { BpointAdapter, bpointRefund } from './gateway.bpoint';

import { round2 } from '../common/money';
/* =============================================================================
 * gateway.bpoint-hosted.ts: BPOINT with the card entered on BPOINT's own page.
 *
 * Requirements list v0.1, BR-14 (hosted card entry, PCI scope). The card is
 * typed into BPOINT's payment page, in a frame on BPOINT's own address, so no
 * card number or security code ever reaches the council's servers. That is
 * what lets a council on BPOINT complete the short self-assessment (SAQ A)
 * instead of the full one (SAQ D) that the server-post BPOINT integration
 * needs.
 *
 * The flow is BPOINT's three-party AuthKey payment:
 *
 *   1. PREPARE. This server asks BPOINT for an AuthKey for one payment: the
 *      amount, the council's reference for it, and where BPOINT should send
 *      the browser afterwards. The AuthKey is single use and short lived.
 *   2. CAPTURE. The browser shows BPOINT's page for that AuthKey, in a frame.
 *      The resident or the officer types the card there.
 *   3. RESULT. BPOINT sends the browser to the redirection address with a
 *      ResultKey. The page at that address does not believe anything the
 *      browser says: it asks BPOINT, server to server and with the merchant's
 *      credential, what happened to that ResultKey, and checks the answer is
 *      for THIS payment and THIS amount before recording it.
 *
 * Refunds go through the BPOINT API against the original transaction number,
 * as they do for the server-post integration, since a refund carries no card.
 *
 * Built to BPOINT's published API (version 3). The field names are to be run
 * against the council's BPOINT test merchant before go-live, which is the
 * same sandbox step every gateway in this product requires.
 * ===========================================================================*/

const BPOINT_BASE = 'https://www.bpoint.com.au/webapi/v3';

export class BpointHostedAdapter implements GatewayAdapter {
  readonly code = 'BPOINT_HOSTED';
  readonly name = 'BPOINT payment page (Commonwealth Bank)';
  readonly capture = 'hosted-page' as const;
  private readonly log = new Logger('BPOINT hosted');
  /** The server-post adapter's credential test and card-brand reading are the same bank and the same credential. */
  private readonly base = new BpointAdapter();

  private creds(ctx: GatewayContext) {
    const cfg = ctx.config.config || {};
    const apiUrl = String(ctx.config.apiUrl || cfg.apiUrl || BPOINT_BASE).replace(/\/+$/, '');
    const username = ctx.config.username || cfg.username || '';
    const merchant = ctx.config.merchantId || cfg.merchantNumber || '';
    const password = ctx.config.secret || '';
    if (!username || !merchant || !password) {
      throw new BadRequestException('BPOINT is set to live mode but its username, merchant number or password is missing. Set them in Payment gateways.');
    }
    return { cfg, apiUrl, auth: Buffer.from(`${username}|${merchant}:${password}`).toString('base64') };
  }

  /** Where BPOINT sends the browser when the card has been dealt with. */
  static resultUrl(publicBaseUrl: string, council: string, reference: string): string {
    return `${String(publicBaseUrl).replace(/\/+$/, '')}/api/payments/bpoint-result/${encodeURIComponent(council)}/${encodeURIComponent(reference)}`;
  }

  async prepare(ctx: GatewayContext, req: GatewayRequest): Promise<CapturePlan> {
    const { cfg, apiUrl, auth } = this.creds(ctx);
    const publicBase = String(cfg.publicBaseUrl || '').trim();
    if (!/^https:\/\//i.test(publicBase)) {
      throw new BadRequestException('BPOINT\'s payment page needs this council\'s web address (https) to send the browser back to. Set it under Administration, Payment gateways.');
    }
    await assertConfiguredUrl(apiUrl, 'payment gateway', { requireHttps: true });
    const cents = Math.round(round2(req.amount + req.surchargeAmount) * 100);
    const body = {
      ProcessTxnData: {
        Action: 'payment',
        Amount: cents,
        Currency: String(req.currency || cfg.currency || 'AUD').toUpperCase(),
        Crn1: req.crn || req.callerReference || req.reference,
        Crn2: req.reference,
        MerchantReference: req.reference,
        Type: String(cfg.txnType || 'internet'),
        SubType: String(cfg.txnSubType || 'single'),
        TestMode: cfg.testMode === true,
      },
      RedirectionUrl: BpointHostedAdapter.resultUrl(publicBase, ctx.council, req.reference),
      IframeParameters: { ShowSubmitButton: true },
    };
    let resp: any = null; let status = 0;
    try {
      const r = await fetchWithTimeout(`${apiUrl}/txns/processtxnauthkey`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8', Authorization: `Basic ${auth}` },
        body: JSON.stringify(body),
        timeoutMs: 20000,
      });
      status = r.status;
      resp = await r.json().catch(() => null);
    } catch (e: any) {
      this.log.warn(`BPOINT AuthKey request failed: ${e?.name || 'error'}`);
      throw new BadRequestException('Could not reach BPOINT to start this payment. No payment was taken.');
    }
    const authKey = String(resp?.AuthKey || '').trim();
    if (status === 401 || status === 403) {
      throw new BadRequestException('BPOINT refused the council\'s credential. Check the username, merchant number and password under Administration, Payment gateways. No payment was taken.');
    }
    if (!authKey || Number(resp?.APIResponse?.ResponseCode ?? 0) !== 0) {
      const said = String(resp?.APIResponse?.ResponseText || '').slice(0, 160);
      throw new BadRequestException(`BPOINT would not start this payment${said ? `: ${said}` : ''}. No payment was taken.`);
    }
    return {
      gatewayCode: ctx.config.code,
      capture: 'hosted-page',
      reference: req.reference,
      chargeAmount: cents / 100,
      currency: req.currency,
      pageUrl: `${apiUrl}/txns/iframe/${encodeURIComponent(authKey)}`,
      expiresInSeconds: Math.max(60, Math.floor((new Date(req.expiresAt).getTime() - Date.now()) / 1000)),
      notice: 'Your card details go to the Commonwealth Bank\'s own page and are not sent to the council.',
    };
  }

  /**
   * Turn a ResultKey into an authorisation, by asking BPOINT.
   *
   * The browser brought the ResultKey; nothing else it brought is believed.
   * The answer must name THIS payment's reference and THIS amount, or it is
   * refused: otherwise a ResultKey from somebody's $1 payment could settle a
   * $500 one.
   */
  async authorise(ctx: GatewayContext, req: GatewayRequest, ev: CaptureEvidence): Promise<CardAuthResult> {
    if (ev.card?.cardNumber) {
      throw new BadRequestException('BPOINT\'s payment page takes the card itself. Card details are not accepted by the council\'s server.');
    }
    const resultKey = String(ev.bankResult?.ResultKey || ev.bankResult?.resultKey || '').trim();
    const base = { gatewayCode: ctx.config.code, mode: 'live' as const, cardType: 'Card', cardLast4: '', processedOn: new Date().toISOString() };
    if (!/^[A-Za-z0-9-]{8,80}$/.test(resultKey)) {
      return { ...base, approved: false, pending: true, responseCode: 'NO_RESULT',
        responseText: 'BPOINT did not say what happened to this payment. Do not take it again. Check it in BPOINT before anything else.',
        authCode: null, bankReceipt: null, bankTransNo: null, settlementDate: null };
    }
    const { cfg, apiUrl, auth } = this.creds(ctx);
    await assertConfiguredUrl(apiUrl, 'payment gateway', { requireHttps: true });
    let resp: any = null; let status = 0;
    try {
      const r = await fetchWithTimeout(`${apiUrl}/txns/withauthkey/${encodeURIComponent(resultKey)}`, {
        method: 'GET', headers: { Authorization: `Basic ${auth}`, Accept: 'application/json' }, timeoutMs: 20000,
      });
      status = r.status;
      resp = await r.json().catch(() => null);
    } catch (e: any) {
      this.log.warn(`BPOINT result lookup failed: ${e?.name || 'error'}`);
      return { ...base, approved: false, pending: true, responseCode: 'COMMS_ERROR',
        responseText: 'Could not ask BPOINT what happened to this payment. Do not take it again. It will be checked with the bank.',
        authCode: null, bankReceipt: null, bankTransNo: null, settlementDate: null };
    }
    const txn = resp?.TxnResp || {};
    if (status >= 400 || !resp?.TxnResp) {
      return { ...base, approved: false, pending: true, responseCode: `HTTP_${status || 0}`,
        responseText: 'BPOINT did not return this payment\'s result. Do not take it again. Check it in BPOINT before anything else.',
        authCode: null, bankReceipt: null, bankTransNo: null, settlementDate: null };
    }
    const cents = Math.round(round2(req.amount + req.surchargeAmount) * 100);
    const ref = String(txn.MerchantReference || txn.Crn2 || '').trim();
    if (ref !== req.reference || Number(txn.Amount) !== cents) {
      this.log.error(`A BPOINT result for ${ref || 'no reference'} and ${txn.Amount} cents arrived against ${req.reference} for ${cents}. Refused.`);
      throw new BadRequestException('That payment result does not belong to this payment.');
    }
    const masked = String(txn.CardDetails?.MaskedCardNumber || '');
    const last4 = (masked.match(/(\d{4})\s*$/) || [])[1] || '';
    const approved = String(txn.ResponseCode) === '0';
    return {
      ...base,
      approved,
      pending: false,
      responseCode: String(txn.ResponseCode ?? ''),
      responseText: txn.ResponseText || (approved ? 'Approved' : 'Declined'),
      authCode: txn.AuthoriseId || null,
      bankReceipt: txn.ReceiptNumber || null,
      bankTransNo: txn.TxnNumber ? String(txn.TxnNumber) : null,
      cardType: txn.CardType || (masked ? this.base.cardType(masked.replace(/\D/g, '').padEnd(6, '0')) : 'Card'),
      cardLast4: last4,
      settlementDate: txn.SettlementDate ? String(txn.SettlementDate) : null,
      testMode: cfg.testMode === true,
    } as CardAuthResult;
  }

  /** A refund carries no card, so it goes through the API against the original transaction. */
  async refund(ctx: GatewayContext, original: { bankTransNo: string; reference: string }, amount: number): Promise<CardAuthResult> {
    return bpointRefund(ctx, original, amount, this.creds(ctx), this.log);
  }

  verify(ctx: GatewayContext): Promise<GatewayVerification> { return this.base.verify(ctx); }
}

