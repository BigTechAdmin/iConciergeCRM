import { BadRequestException, Logger } from '@nestjs/common';
import { fetchWithTimeout, assertConfiguredUrl } from '../common/http-client';
import { round2 } from '../common/money';
import type {
  CaptureEvidence, CapturePlan, CardAuthResult, GatewayAdapter, GatewayContext,
  GatewayRequest, GatewayVerification,
} from './gateway.types';

/* =============================================================================
 * gateway.bpoint.ts — BPOINT (Commonwealth Bank).
 *
 * This is the integration this product had first, moved behind the adapter
 * contract WITHOUT changing a single thing it sends or how it reads the answer.
 * That restraint is the point: it is the gateway a council is already taking
 * live payments through, and a refactor that improved it at the same time as
 * introducing two new banks would be untestable against the thing that matters,
 * which is that nobody's existing payments broke.
 *
 * =============================================================================
 * WHAT A COUNCIL SHOULD KNOW BEFORE CHOOSING IT
 * =============================================================================
 * This is a server-post integration. The resident types their card into a page
 * the council serves, the card number and the security number arrive at this
 * API, and this API forwards them to CommBank.
 *
 * That works, and it is the easiest kind of integration to write, and it puts
 * the API server, its reverse proxy, its logs, its backups and everything that
 * can reach them inside the cardholder-data environment. In PCI DSS terms that
 * is the widest scope available — SAQ D rather than SAQ A — and it is an annual
 * obligation, not a one-off.
 *
 * BPOINT itself offers a hosted card-capture mode that would narrow this
 * considerably. This adapter does not implement it yet, and the catalogue says
 * so plainly rather than letting a council assume otherwise. A council that
 * wants the narrow scope today and banks with Westpac or St George already has
 * it, because PayWay is hosted-fields.
 *
 * The one thing this adapter does do, and has always done, is refuse to store
 * the card: the PAN and the CVN exist as local variables for the length of one
 * outbound request, are never written to the database, never logged, and never
 * returned in a response.
 * ===========================================================================*/

const BPOINT_BASE = 'https://www.bpoint.com.au/webapi/v3';

export class BpointAdapter implements GatewayAdapter {
  readonly code = 'BPOINT';
  readonly name = 'BPOINT (Commonwealth Bank)';
  readonly capture = 'server-post' as const;

  private readonly log = new Logger('BPOINT');

  private onlyDigits(s: any): string { return String(s ?? '').replace(/\D/g, ''); }

  /** Brand from the PAN's issuer range. Unchanged from the original
   *  implementation, and deliberately computed BEFORE the card is sent, so a
   *  declined payment still records what kind of card was tried. */
  cardType(pan: string): string {
    const n = this.onlyDigits(pan);
    if (/^4/.test(n)) return 'Visa';
    if (/^(5[1-5]|2[2-7])/.test(n)) return 'Mastercard';
    if (/^3[47]/.test(n)) return 'Amex';
    if (/^3(0[0-5]|[68])/.test(n)) return 'Diners';
    return 'Card';
  }

  /**
   * There is no capture plan for a server-post gateway: the fields belong to the
   * council's own page, which is the whole reason this model costs more to
   * comply with. Saying that out loud beats returning an empty plan that a front
   * end would quietly treat as "nothing to set up".
   */
  async prepare(ctx: GatewayContext, req: GatewayRequest): Promise<CapturePlan> {
    return {
      gatewayCode: ctx.config.code,
      capture: 'server-post',
      reference: req.reference,
      chargeAmount: round2(req.amount + req.surchargeAmount),
      currency: req.currency,
      expiresInSeconds: Math.max(60, Math.floor((new Date(req.expiresAt).getTime() - Date.now()) / 1000)),
      notice: 'Card details are collected by this council and forwarded to the bank.',
    };
  }

  /**
   * Live BPOINT REST call, server to server.
   *
   * BPOINT authenticates with HTTP Basic where the credential string is
   * `username|merchantNumber:password` — the pipe inside the username half is
   * BPOINT's own convention and not a typo. Amounts are in CENTS, and an
   * approved transaction has `TxnResp.ResponseCode` of exactly '0'.
   */
  async authorise(ctx: GatewayContext, req: GatewayRequest, ev: CaptureEvidence): Promise<CardAuthResult> {
    const card = ev.card;
    if (!card?.cardNumber) {
      /* A token arrived for a gateway that has no tokens. Refused rather than
         ignored: silently falling through would present a resident with a
         decline for a card that was never sent anywhere. */
      throw new BadRequestException('BPOINT needs the card details themselves. This council\'s gateway does not use card tokens.');
    }
    const cfg = ctx.config.config || {};
    const apiUrl = String(ctx.config.apiUrl || cfg.apiUrl || BPOINT_BASE).replace(/\/+$/, '');
    const username = ctx.config.username || cfg.username || '';
    const merchant = ctx.config.merchantId || cfg.merchantNumber || '';
    const password = ctx.config.secret || '';
    if (!username || !merchant || !password) {
      throw new BadRequestException('BPOINT is set to live mode but its username, merchant number or password is missing. Set them in Payment gateways.');
    }
    /* Beside the card, not only on the settings screen. A stored URL can reach
       that column without passing through saveGateway, and this is the request
       that carries the PAN and the CVV. */
    await assertConfiguredUrl(apiUrl, 'payment gateway', { requireHttps: true });

    const pan = this.onlyDigits(card.cardNumber);
    const cardType = this.cardType(pan);
    const cardLast4 = pan.slice(-4);
    const auth = Buffer.from(`${username}|${merchant}:${password}`).toString('base64');
    const mm = String(this.onlyDigits(card.expiryMonth)).padStart(2, '0').slice(-2);
    let yy = String(this.onlyDigits(card.expiryYear));
    if (yy.length === 4) yy = yy.slice(-2);
    /* ---- THE THREE FIELDS THAT WERE NOT BEING SENT ---------------------
     *
     * This adapter was moved behind the gateway contract without changing a
     * single thing it sent, deliberately, so that nobody's existing payments
     * broke. That restraint was about the REFACTOR and it has been read since
     * as a rule against ever correcting the request, which it was not.
     *
     * TYPE and SUBTYPE. BPOINT's transaction request takes both, and a request
     * without them is at the bank's discretion rather than at the council's.
     * `internet` and `single` are the values for a one-off card payment taken
     * on a website, which is every payment this product makes. Both are
     * overridable from the gateway's own configuration, so a council whose
     * facility is set up differently changes a setting rather than waiting for
     * a build.
     *
     * TESTMODE was hardcoded FALSE, and that is the one that matters today.
     * Every council going live with BPOINT does the same first thing: run
     * transactions against the bank's own test merchant to prove the
     * integration before any resident's card is involved. With this nailed
     * shut there was no way to do it from inside this product at all — the
     * choice was a real payment or nothing, which is not a choice anybody
     * makes on a Tuesday afternoon. It now follows the gateway's `testMode`
     * setting, which the screen draws as a tick box and which is OFF unless
     * somebody turns it on. */
    const body = {
      TxnReq: {
        Action: 'payment',
        Amount: Math.round(round2(req.amount + req.surchargeAmount) * 100),
        Currency: String(req.currency || cfg.currency || 'AUD').toUpperCase(),
        Crn1: req.crn || req.callerReference || '',
        Type: String(cfg.txnType || 'internet'),
        SubType: String(cfg.txnSubType || 'single'),
        TestMode: cfg.testMode === true,
        CardDetails: {
          CardHolderName: card.cardHolder || '',
          CardNumber: pan,
          Cvn: this.onlyDigits(card.cvn),
          ExpiryDate: `${mm}${yy}`,
        },
      },
    };
    const base = {
      gatewayCode: ctx.config.code, mode: 'live' as const, cardType, cardLast4,
      processedOn: new Date().toISOString(),
    };
    let resp: any;
    let httpStatus = 0;
    let httpOk = false;
    try {
      const r = await fetchWithTimeout(`${apiUrl}/txns`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Basic ${auth}` },
        body: JSON.stringify(body),
        timeoutMs: 20000,
      });
      httpStatus = r.status;
      httpOk = r.ok;
      resp = await r.json().catch(() => ({}));
    } catch (e: any) {
      // Network or timeout. Recorded as something the caller may retry, and the
      // error is summarised rather than echoed, because the request body that
      // produced it contained a card number.
      this.log.warn(`BPOINT live call failed: ${e?.name || 'error'}`);
      return {
        ...base, approved: false, pending: false, responseCode: 'COMMS_ERROR',
        responseText: 'Could not reach the payment gateway. No payment was taken.',
        authCode: null, bankReceipt: null, bankTransNo: null, settlementDate: null,
      };
    }
    const txn = resp?.TxnResp || {};
    const api = resp?.APIResponse || {};

    /* ---- A REFUSED CREDENTIAL IS NOT A DECLINED CARD -------------------
     *
     * The HTTP status was never read. Everything the bank said that was not a
     * transaction response fell through to the same two lines below, so a 401
     * on the merchant credential, a 400 on a malformed request and a genuine
     * decline all reached the council as the single word "Declined" with no
     * code beside it. The council's conclusion, correctly, is that the
     * integration does not work, and there is nothing on the screen that says
     * which of the three it is or what to do about it.
     *
     * These are three different problems with three different fixes: retype
     * the credential, fix the configuration, or tell the cardholder their bank
     * said no. The status is what tells them apart, so it is read first and
     * the sentence names the one that happened. */
    if (!httpOk) {
      const said = String(api.ResponseText || api.ResponseCode || txn.ResponseText || '').trim();
      const why = httpStatus === 401 || httpStatus === 403
        ? 'BPOINT refused the council\'s credential. The username, the merchant number or the password is wrong, '
          + 'and because BPOINT signs in with the username and merchant number joined together, any one of the three '
          + 'looks the same from here. Check all three under Administration, Payment Gateways. No card was charged.'
        : httpStatus >= 500
          ? 'BPOINT answered with a fault of its own. Nothing was charged. This is the bank\'s end rather than the '
            + 'council\'s configuration, so try again shortly and contact CommBank if it continues.'
          : 'BPOINT rejected the request itself rather than the card. That is a configuration problem at this end: '
            + 'check the merchant number, the currency and the transaction type under Administration, Payment '
            + 'Gateways. No card was charged.';
      return {
        ...base,
        approved: false,
        pending: false,
        responseCode: `HTTP_${httpStatus}`,
        responseText: `${why}${said ? ` BPOINT said: ${said}` : ''}`,
        authCode: null, bankReceipt: null, bankTransNo: null, settlementDate: null,
      };
    }

    const approved = String(txn.ResponseCode) === '0';
    return {
      ...base,
      approved,
      pending: false,
      responseCode: String(txn.ResponseCode ?? api.ResponseCode ?? ''),
      responseText: txn.ResponseText || api.ResponseText || (approved ? 'Approved' : 'Declined'),
      authCode: txn.AuthoriseId || txn.AuthorisationResult || null,
      bankReceipt: txn.ReceiptNumber || null,
      bankTransNo: txn.TxnNumber ? String(txn.TxnNumber) : null,
      cardType: txn.CardType || cardType,
      settlementDate: txn.SettlementDate ? String(txn.SettlementDate) : null,
      /* So a council can see on the receipt that this was a test against the
         bank's test merchant and not money anybody owes. */
      testMode: cfg.testMode === true,
    } as CardAuthResult;
  }

  /**
   * THE CONNECTION TEST, and what it deliberately does not do.
   *
   * It sends NO CARD and MOVES NO MONEY. It makes one authenticated GET
   * against the transaction list and reads the HTTP status, which is enough to
   * tell apart the three things an administrator actually needs to tell apart:
   *
   *   • 401 or 403 — the bank answered and refused the credential. The
   *     username, the merchant number or the password is wrong, and because
   *     BPOINT's credential is the three of them joined (`username|merchant`
   *     as the user, password as the pass) the bank cannot say which.
   *   • anything else the bank answers — the credential was accepted. A 400 or
   *     a 404 here is the bank disliking the QUERY, which still proves it read
   *     and accepted the credential, and is a pass.
   *   • no answer at all — a firewall, a proxy, or no route out. A different
   *     problem with a different fix, and the sentence says so.
   *
   * The password itself is never echoed, logged or returned.
   */
  /**
   * A refund carries no card, so it goes through BPOINT's API against the
   * original transaction number, for both BPOINT integrations (BR-14).
   */
  async refund(ctx: GatewayContext, original: { bankTransNo: string; reference: string }, amount: number): Promise<CardAuthResult> {
    const cfg = ctx.config.config || {};
    const apiUrl = String(ctx.config.apiUrl || cfg.apiUrl || BPOINT_BASE).replace(/\/+$/, '');
    const username = ctx.config.username || cfg.username || '';
    const merchant = ctx.config.merchantId || cfg.merchantNumber || '';
    const password = ctx.config.secret || '';
    if (!username || !merchant || !password) throw new BadRequestException('BPOINT\'s username, merchant number or password is missing. Set them in Payment gateways.');
    const auth = Buffer.from(`${username}|${merchant}:${password}`).toString('base64');
    return bpointRefund(ctx, original, amount, { cfg, apiUrl, auth }, this.log);
  }

  async verify(ctx: GatewayContext): Promise<GatewayVerification> {
    const cfg = ctx.config.config || {};
    const apiUrl = String(ctx.config.apiUrl || cfg.apiUrl || BPOINT_BASE).replace(/\/+$/, '');
    const username = ctx.config.username || cfg.username || '';
    const merchant = ctx.config.merchantId || cfg.merchantNumber || '';
    const password = ctx.config.secret || '';
    const missing = [
      !username ? 'the username' : null,
      !merchant ? 'the merchant number' : null,
      !password ? 'the password' : null,
    ].filter(Boolean);
    if (missing.length) {
      return {
        state: 'rejected',
        endpoint: apiUrl,
        detail: `BPOINT cannot be tested until ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} set. Nothing was sent.`,
      };
    }
    await assertConfiguredUrl(apiUrl, 'payment gateway', { requireHttps: true });
    const auth = Buffer.from(`${username}|${merchant}:${password}`).toString('base64');
    const endpoint = `${apiUrl}/txns?pageSize=1`;
    try {
      const r = await fetchWithTimeout(endpoint, {
        method: 'GET',
        headers: { Authorization: `Basic ${auth}`, Accept: 'application/json' },
        timeoutMs: 15000,
      });
      if (r.status === 401 || r.status === 403) {
        return {
          state: 'rejected', status: r.status, endpoint,
          detail:
            `BPOINT answered and refused the credential (HTTP ${r.status}). BPOINT signs in with the username and the `
            + 'merchant number joined together, so any one of the three being wrong looks the same from here. Check all '
            + 'three against your BPOINT back office. No card and no money were involved.',
        };
      }
      return {
        state: 'reachable', status: r.status, endpoint,
        detail:
          `BPOINT answered and accepted the credential (HTTP ${r.status}). The council can reach the bank and sign in `
          + 'with what is stored here. No card and no money were involved, so this does not prove a payment will be '
          + 'approved, only that the connection and the credential are right.',
      };
    } catch (e: any) {
      const why = String(e?.message || e);
      this.log.warn(`connection test could not reach ${endpoint}`);
      return {
        state: 'unreachable', endpoint,
        detail:
          'Nothing answered at BPOINT. That is a network problem rather than a credential one: a firewall, a proxy '
          + 'that needs configuring, or no route out of this server. Nothing was sent and nothing was charged. '
          + `The attempt reported: ${why.slice(0, 200)}`,
      };
    }
  }
}


/** Shared by both BPOINT adapters: refund an earlier transaction by its number. */
export async function bpointRefund(
  ctx: GatewayContext, original: { bankTransNo: string; reference: string }, amount: number,
  c: { cfg: any; apiUrl: string; auth: string }, log: Logger,
): Promise<CardAuthResult> {
  const base = { gatewayCode: ctx.config.code, mode: 'live' as const, cardType: 'Card', cardLast4: '', processedOn: new Date().toISOString() };
  if (!original.bankTransNo) throw new BadRequestException('The original BPOINT transaction number is not recorded, so this refund has to be made in BPOINT itself.');
  await assertConfiguredUrl(c.apiUrl, 'payment gateway', { requireHttps: true });
  const body = {
    TxnReq: {
      Action: 'refund',
      Amount: Math.round(round2(amount) * 100),
      Currency: String(c.cfg.currency || 'AUD').toUpperCase(),
      Crn1: original.reference || '',
      OriginalTxnNumber: String(original.bankTransNo),
      Type: String(c.cfg.txnType || 'internet'),
      SubType: String(c.cfg.txnSubType || 'single'),
      TestMode: c.cfg.testMode === true,
    },
  };
  try {
    const r = await fetchWithTimeout(`${c.apiUrl}/txns`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Basic ${c.auth}` }, body: JSON.stringify(body), timeoutMs: 20000,
    });
    const resp: any = await r.json().catch(() => ({}));
    const txn = resp?.TxnResp || {};
    if (!r.ok) {
      return { ...base, approved: false, pending: false, responseCode: `HTTP_${r.status}`,
        responseText: `BPOINT did not accept the refund${resp?.APIResponse?.ResponseText ? `: ${String(resp.APIResponse.ResponseText).slice(0, 160)}` : ''}. Nothing was refunded.`,
        authCode: null, bankReceipt: null, bankTransNo: null, settlementDate: null };
    }
    const approved = String(txn.ResponseCode) === '0';
    return { ...base, approved, pending: false, responseCode: String(txn.ResponseCode ?? ''),
      responseText: txn.ResponseText || (approved ? 'Refunded' : 'Refund declined'),
      authCode: txn.AuthoriseId || null, bankReceipt: txn.ReceiptNumber || null,
      bankTransNo: txn.TxnNumber ? String(txn.TxnNumber) : null, settlementDate: txn.SettlementDate ? String(txn.SettlementDate) : null };
  } catch (e: any) {
    log.warn(`BPOINT refund could not be sent: ${e?.name || 'error'}`);
    return { ...base, approved: false, pending: true, responseCode: 'COMMS_ERROR',
      responseText: 'Could not reach BPOINT to make the refund. Check BPOINT before trying again, in case it went through.',
      authCode: null, bankReceipt: null, bankTransNo: null, settlementDate: null };
  }
}

