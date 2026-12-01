import { BadRequestException, Logger } from '@nestjs/common';
import { fetchWithTimeout, assertConfiguredUrl } from '../common/http-client';
import { round2 } from '../common/money';
import type {
  CaptureEvidence, CapturePlan, CardAuthResult, GatewayAdapter, GatewayContext, GatewayRequest,
} from './gateway.types';

/* =============================================================================
 * gateway.payway.ts — St George / Westpac PayWay.
 *
 * Built against the PayWay REST API Reference at
 * https://payway.stgeorge.com.au/docs/rest.html (the same API serves Westpac,
 * St George, Bank of Melbourne and BankSA, which is why one adapter covers every
 * council in that banking group).
 *
 * =============================================================================
 * WHY THIS IS THE ONE TO RECOMMEND
 * =============================================================================
 * PayWay is the only one of the three gateways this product speaks that gets all
 * three of the following right at once, and each of them is a thing that costs a
 * council real money when a gateway gets it wrong.
 *
 * 1. THE CARD NEVER REACHES US. `payway.js` draws Westpac's own card fields
 *    inside an iframe served from Westpac's origin. The council's page cannot
 *    read those fields — not because we promise not to, but because the browser
 *    will not let it. What comes back is a `singleUseTokenId`, which is good for
 *    exactly one transaction against exactly one merchant and is worthless to
 *    anybody who steals it afterwards.
 *
 * 2. IT HAS A REAL IDEMPOTENCY KEY. `Idempotency-Key` on the request means a
 *    retried payment returns the ORIGINAL result instead of charging a second
 *    time. A gateway without this cannot be retried safely at all, and "cannot
 *    be retried safely" means every network timeout is a coin toss between
 *    losing the payment and taking it twice.
 *
 * 3. IT TELLS YOU WHEN IT DOES NOT KNOW. `status` has `pending` and `suspended`
 *    alongside `approved` and `declined`. Most of the ways a payment integration
 *    hurts somebody come from flattening that into a boolean and picking wrong.
 *
 * =============================================================================
 * TWO WAYS IN, AND THE SECOND ONE IS A COMPROMISE
 * =============================================================================
 * `prepare()` + a single-use token from the browser is the real integration.
 *
 * But this product already had five call sites that hand a card number to the
 * API — the counter, rates, permits, venue hire and planning — because the
 * gateway that was here first works that way. Rewriting all five in one go, in
 * the same change that introduces a second bank, is how both end up half done.
 * So PayWay also accepts a card through `authorise()` and tokenises it
 * server-side via `POST /single-use-tokens` before charging it.
 *
 * That path is CORRECT — PayWay documents the endpoint and it is what a staff
 * virtual terminal uses — but it is not equivalent: the card number passes
 * through this process to get there, so the API server stays inside the
 * cardholder-data environment and the council keeps the wider PCI scope. The
 * catalogue says so in a sentence and the settings screen prints it, because a
 * council that chose PayWay to get out of that scope and then kept using the
 * counter screen would be paying for a benefit it is not receiving.
 *
 * `customerIpAddress` is deliberately NOT sent on that path: PayWay's own
 * reference says to omit it when staff entered the card, and sending the
 * officer's IP as the cardholder's would quietly poison the bank's fraud
 * screening for every counter payment the council takes.
 * ===========================================================================*/

const PAYWAY_BASE = 'https://api.payway.com.au/rest/v1';

/** PayWay's `cardScheme` values, mapped to the names this product's register and
 *  receipts already use. An unknown scheme is passed through capitalised rather
 *  than discarded, so a scheme PayWay adds next year still prints something. */
const SCHEME_NAMES: Record<string, string> = {
  visa: 'Visa',
  mastercard: 'Mastercard',
  amex: 'Amex',
  diners: 'Diners',
  unionpay: 'UnionPay',
  eftpos: 'eftpos',
  jcb: 'JCB',
};

export class PaywayAdapter implements GatewayAdapter {
  readonly code = 'PAYWAY';
  readonly name = 'PayWay (St George / Westpac)';
  /** The real integration. The server-post compromise above does not change what
   *  this gateway IS, and the capture model is what the settings screen reports. */
  readonly capture = 'hosted-fields' as const;

  private readonly log = new Logger('PayWay');

  // ---- plumbing -------------------------------------------------------------

  private base(ctx: GatewayContext): string {
    return String(ctx.config.apiUrl || PAYWAY_BASE).replace(/\/+$/, '');
  }

  /** PayWay authenticates with HTTP Basic where the API key is the USERNAME and
   *  the password is EMPTY. The trailing colon is not a typo and the request
   *  fails without it. */
  private authHeader(key: string): string {
    return 'Basic ' + Buffer.from(`${key}:`).toString('base64');
  }

  /**
   * Which key for which call.
   *
   * The secret key can take money and must never leave the server. The
   * publishable key can only tokenise a card, which is why it is safe to hand to
   * a browser. Using the secret key where the publishable one would do is not a
   * failure that shows up in testing — it works perfectly — so the choice is
   * made here, once, rather than at each call site.
   */
  private secretKey(ctx: GatewayContext): string {
    const k = String(ctx.config.secret || '').trim();
    if (!k) {
      throw new BadRequestException(
        'PayWay is set to live mode but its secret API key is missing. '
        + 'Add it under Administration, Payment gateways. It is the key marked "secret" in PayWay, not the publishable one.');
    }
    return k;
  }

  private async form(
    ctx: GatewayContext,
    method: 'GET' | 'POST',
    path: string,
    fields: Record<string, string | number | undefined | null> | null,
    idempotencyKey?: string,
  ): Promise<{ ok: boolean; status: number; body: any; text: string }> {
    const base = this.base(ctx);
    /* Beside the card, not only on the settings screen. A stored endpoint can
       reach that column without passing through saveGateway — a restored
       database, a hand-edited row — and THIS is the request that carries the
       credential that can take money. Same reasoning as the BPOINT adapter. */
    await assertConfiguredUrl(base, 'PayWay endpoint', { requireHttps: true });
    const headers: Record<string, string> = {
      Authorization: this.authHeader(this.secretKey(ctx)),
      Accept: 'application/json',
    };
    let body: string | undefined;
    if (fields) {
      const p = new URLSearchParams();
      for (const [k, v] of Object.entries(fields)) {
        if (v === undefined || v === null || v === '') continue;
        p.append(k, String(v));
      }
      body = p.toString();
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
    }
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    const r = await fetchWithTimeout(`${base}${path}`, { method, headers, body, timeoutMs: 30000 });
    const text = await r.text().catch(() => '');
    let parsed: any = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    return { ok: r.ok, status: r.status, body: parsed, text };
  }

  /**
   * Turn a PayWay error body into a sentence.
   *
   * The published reference's error-body section was not reachable when this was
   * written, so the exact shape is NOT verified. Both plausible shapes are
   * handled — an array of field errors and a single message — and anything else
   * falls back to the status code rather than to `undefined`, which is what
   * would otherwise reach a resident as "Payment failed: undefined".
   */
  private errorMessage(res: { status: number; body: any; text: string }): string {
    const b = res.body;
    const list = Array.isArray(b) ? b : Array.isArray(b?.errors) ? b.errors : null;
    if (list && list.length) {
      const msgs = list
        .map((e: any) => String(e?.message || e?.messageCode || '').trim())
        .filter(Boolean);
      if (msgs.length) return msgs.join(' ');
    }
    const single = String(b?.message || b?.error || '').trim();
    if (single) return single;
    if (res.status === 401 || res.status === 403) {
      return 'PayWay refused the credential. Check the secret API key under Administration, Payment gateways.';
    }
    if (res.status === 422) return 'PayWay rejected the payment details.';
    return `PayWay returned HTTP ${res.status}.`;
  }

  // ---- reading a transaction back ------------------------------------------

  /**
   * PayWay's six statuses, flattened into the three outcomes the product acts on.
   *
   * `approved*` is PayWay's marker for "approved, but inside the window where a
   * direct debit can still be dishonoured", so it IS an approval — the money
   * moved — and the prefix test rather than an equality test is what keeps it
   * one. `suspended` means PayWay's fraud screening has held the payment for the
   * council to look at: not approved, not declined, and emphatically not
   * something to tell the resident failed.
   */
  private normalise(ctx: GatewayContext, txn: any, fallbackText: string): CardAuthResult {
    const status = String(txn?.status || '').toLowerCase();
    const approved = status.startsWith('approved');
    const pending = status === 'pending' || status === 'suspended';
    const card = txn?.creditCard || {};
    const masked = String(card.cardNumber || '');
    const digits = masked.replace(/\D/g, '');
    const scheme = String(card.cardScheme || '').toLowerCase();
    return {
      approved,
      pending,
      gatewayCode: ctx.config.code,
      mode: 'live',
      responseCode: String(txn?.responseCode ?? ''),
      responseText: String(txn?.responseText || fallbackText || (approved ? 'Approved' : 'Declined')),
      /* PayWay has no separate authorisation code in its transaction model: the
         receipt number is what a cardholder quotes and what the council's own
         bank statement carries. Left null rather than filled with the response
         code, because a receipt that prints a decline reason in the "auth code"
         box is worse than one that leaves it blank. */
      authCode: null,
      bankReceipt: txn?.receiptNumber ? String(txn.receiptNumber) : null,
      bankTransNo: txn?.transactionId ? String(txn.transactionId) : null,
      cardType: SCHEME_NAMES[scheme] || (scheme ? scheme[0].toUpperCase() + scheme.slice(1) : 'Card'),
      cardLast4: digits.slice(-4),
      processedOn: new Date().toISOString(),
      settlementDate: txn?.settlementDate ? String(txn.settlementDate) : null,
    };
  }

  /** The result returned when the bank could not be reached at all. Distinct
   *  from a decline, because nothing was charged and the caller may start again. */
  private unreachable(ctx: GatewayContext, detail: string): CardAuthResult {
    return {
      approved: false, pending: false,
      gatewayCode: ctx.config.code, mode: 'live',
      responseCode: 'COMMS_ERROR',
      responseText: 'Could not reach PayWay. No payment was taken.',
      authCode: null, bankReceipt: null, bankTransNo: null,
      cardType: 'Card', cardLast4: '', processedOn: new Date().toISOString(),
      settlementDate: null,
    };
    // `detail` is logged by the caller, never returned: a gateway's own error
    // text can quote the request back, and the request carried a card.
  }

  // ---- the adapter contract ------------------------------------------------

  /**
   * What the browser needs to draw Westpac's card fields.
   *
   * Note what is NOT here: no card fields of our own, no endpoint of ours that
   * accepts a card, and no secret key. The page gets a script URL and a
   * publishable key, and that is the whole attack surface.
   */
  async prepare(ctx: GatewayContext, req: GatewayRequest): Promise<CapturePlan> {
    const pub = String(ctx.config.publishableKey || '').trim();
    if (!pub) {
      throw new BadRequestException(
        'PayWay needs its publishable API key before a card can be entered. '
        + 'Add it under Administration, Payment gateways — it is the key marked "publishable", and it is the only one that is safe to put in a web page.');
    }
    return {
      gatewayCode: ctx.config.code,
      capture: 'hosted-fields',
      reference: req.reference,
      chargeAmount: round2(req.amount + req.surchargeAmount),
      currency: req.currency,
      scriptUrl: `${this.base(ctx)}/payway.js`,
      publishableKey: pub,
      expiresInSeconds: Math.max(60, Math.floor((new Date(req.expiresAt).getTime() - Date.now()) / 1000)),
    };
  }

  async authorise(ctx: GatewayContext, req: GatewayRequest, ev: CaptureEvidence): Promise<CardAuthResult> {
    let token = String(ev.singleUseToken || '').trim();
    /* The compromise path documented at the top of this file: a card arrived
       instead of a token, because the counter screen has worked that way since
       before this gateway existed. Tokenise it at PayWay first, so that the one
       request that can take money carries a token like every other. */
    if (!token && ev.card?.cardNumber) {
      token = await this.tokeniseCard(ctx, ev.card);
    }
    if (!token) {
      throw new BadRequestException('No card details were supplied for this payment.');
    }

    const customerNumber = this.customerNumber(ctx, req);
    let res;
    try {
      res = await this.form(ctx, 'POST', '/transactions', {
        singleUseTokenId: token,
        customerNumber,
        transactionType: 'payment',
        principalAmount: round2(req.amount + req.surchargeAmount).toFixed(2),
        currency: String(req.currency || 'aud').toLowerCase(),
        orderNumber: req.reference.slice(0, 20),
        merchantId: ctx.config.merchantId || undefined,
        /* Only when a cardholder typed their own card. PayWay's reference is
           explicit: "If your staff entered the card number, do not send this
           field." Sending the officer's address instead would make every
           counter payment look like it came from the council's own network. */
        customerIpAddress: ev.customerIpAddress || undefined,
      }, req.idempotencyKey);
    } catch (e: any) {
      this.log.warn(`PayWay transaction could not be sent: ${e?.name || 'error'}`);
      return this.unreachable(ctx, String(e?.message || e));
    }

    /*
     * ---- THE RETRY RULE, AND THE ONE PLACE PAYWAY'S DOCS DISAGREE WITH ITSELF
     *
     * PayWay's general guidance says a 503 should be retried with the SAME
     * idempotency key; its transactions section says a 503 means the payment did
     * not process and the retry should use a NEW key. Those cannot both be safe.
     *
     * This adapter follows the transactions section — it is the specific rule for
     * the specific endpoint — but it does NOT retry here at all. It reports the
     * failure, leaves the request row in a state the ledger can reconcile, and
     * lets `confirm()` ask PayWay what really happened. An automatic retry on an
     * ambiguous response is exactly how one payment becomes two, and the cost of
     * asking afterwards is a few seconds.
     */
    if (!res.ok) {
      const msg = this.errorMessage(res);
      this.log.warn(`PayWay transaction rejected: HTTP ${res.status}`);
      if (res.status === 429 || res.status >= 500) {
        return { ...this.unreachable(ctx, msg), responseCode: `HTTP_${res.status}`, responseText: msg };
      }
      return {
        approved: false, pending: false,
        gatewayCode: ctx.config.code, mode: 'live',
        responseCode: `HTTP_${res.status}`, responseText: msg,
        authCode: null, bankReceipt: null, bankTransNo: null,
        cardType: 'Card', cardLast4: '', processedOn: new Date().toISOString(), settlementDate: null,
      };
    }
    return this.normalise(ctx, res.body, '');
  }

  /**
   * Ask PayWay what happened to a request we have no answer for.
   *
   * Searched by OUR order number rather than by a transaction id, because the
   * case this exists for is the one where we never received a transaction id.
   * That is also why `reference` had to be unique and ours — a search by
   * assessment number would return every payment that assessment ever took.
   */
  async confirm(ctx: GatewayContext, req: GatewayRequest): Promise<CardAuthResult | null> {
    let res;
    try {
      res = await this.form(ctx, 'GET', `/transactions/search-order?orderNumber=${encodeURIComponent(req.reference.slice(0, 20))}`, null);
    } catch (e: any) {
      this.log.warn(`PayWay confirm could not be sent: ${e?.name || 'error'}`);
      return null;
    }
    if (!res.ok) return null;
    const list = Array.isArray(res.body?.data) ? res.body.data : Array.isArray(res.body) ? res.body : [];
    /* Most recent first, per the reference. An empty list is a real answer and
       the most valuable one this method gives: PayWay has no record of this
       order, so nothing was charged and the request can be safely failed. */
    if (!list.length) return null;
    return this.normalise(ctx, list[0], '');
  }

  async refund(
    ctx: GatewayContext,
    original: { bankTransNo: string; reference: string },
    amount: number,
    idempotencyKey: string,
  ): Promise<CardAuthResult> {
    if (!original.bankTransNo) {
      throw new BadRequestException('This payment has no PayWay transaction id, so PayWay cannot refund it. Refund it in PayWay directly and record it here.');
    }
    let res;
    try {
      res = await this.form(ctx, 'POST', '/transactions', {
        transactionType: 'refund',
        parentTransactionId: original.bankTransNo,
        /* Positive, per the reference. The register stores a refund as a
           negative amount; the bank is told a positive one. Getting that round
           the wrong way asks PayWay to refund minus two hundred dollars, which
           it would be entitled to read as a payment. */
        principalAmount: round2(Math.abs(amount)).toFixed(2),
        orderNumber: original.reference.slice(0, 20),
      }, idempotencyKey);
    } catch (e: any) {
      this.log.warn(`PayWay refund could not be sent: ${e?.name || 'error'}`);
      return this.unreachable(ctx, String(e?.message || e));
    }
    if (!res.ok) {
      const msg = this.errorMessage(res);
      return {
        approved: false, pending: false, gatewayCode: ctx.config.code, mode: 'live',
        responseCode: `HTTP_${res.status}`, responseText: msg,
        authCode: null, bankReceipt: null, bankTransNo: null,
        cardType: 'Card', cardLast4: '', processedOn: new Date().toISOString(), settlementDate: null,
      };
    }
    return this.normalise(ctx, res.body, '');
  }

  /** Cancel before settlement. Cheaper for the council than a refund and it
   *  leaves nothing on the cardholder's statement, so it is worth offering
   *  separately rather than refunding everything. */
  async voidTransaction(ctx: GatewayContext, bankTransNo: string): Promise<CardAuthResult> {
    const res = await this.form(ctx, 'POST', `/transactions/${encodeURIComponent(bankTransNo)}/void`, {});
    if (!res.ok) {
      const msg = this.errorMessage(res);
      return {
        approved: false, pending: false, gatewayCode: ctx.config.code, mode: 'live',
        responseCode: `HTTP_${res.status}`, responseText: msg,
        authCode: null, bankReceipt: null, bankTransNo: null,
        cardType: 'Card', cardLast4: '', processedOn: new Date().toISOString(), settlementDate: null,
      };
    }
    return this.normalise(ctx, res.body, 'Voided');
  }

  /**
   * What PayWay says the surcharge would be.
   *
   * Asked of the bank rather than computed from the council's own percentage,
   * because the bank is the one that will actually charge it and the two drifting
   * apart means the receipt disagrees with the cardholder's statement. Returns
   * null when PayWay cannot say, and the caller falls back to the council's
   * configured percentage — a surcharge nobody can compute must not stop a
   * resident paying their rates.
   */
  async surcharge(ctx: GatewayContext, principal: number): Promise<number | null> {
    const customerNumber = String(ctx.config.config?.surchargeCustomerNumber || '').trim();
    if (!customerNumber) return null;
    try {
      const res = await this.form(ctx, 'GET',
        `/customers/${encodeURIComponent(customerNumber)}/surcharge?principalAmount=${round2(principal).toFixed(2)}`, null);
      if (!res.ok) return null;
      const v = Number(res.body?.surchargeAmount);
      return Number.isFinite(v) ? round2(v) : null;
    } catch { return null; }
  }

  // ---- internals ------------------------------------------------------------

  /**
   * Exchange a card for a single-use token, server-side.
   *
   * The ONE method in this adapter that touches a card number. It is kept
   * separate and small for exactly that reason: everything that handles a PAN in
   * this file is in these fifteen lines, there is no logging in them, and the
   * local variable goes out of scope the moment the request is sent.
   */
  private async tokeniseCard(ctx: GatewayContext, card: NonNullable<CaptureEvidence['card']>): Promise<string> {
    const digits = (v: any) => String(v ?? '').replace(/\D/g, '');
    let year = digits(card.expiryYear);
    /* PayWay wants a two-digit expiry year. A four-digit one is what a date
       picker produces and what three of this product's own screens send, so it
       is trimmed here rather than refused — and trimmed from the END, because
       "2029" truncated from the front is 20, which is a valid-looking year
       nine years in the past. */
    if (year.length === 4) year = year.slice(-2);
    const res = await this.form(ctx, 'POST', '/single-use-tokens', {
      paymentMethod: 'creditCard',
      cardNumber: digits(card.cardNumber),
      expiryDateMonth: digits(card.expiryMonth).padStart(2, '0').slice(-2),
      expiryDateYear: year,
      cvn: digits(card.cvn),
      cardholderName: card.cardHolder || undefined,
    });
    if (!res.ok || !res.body?.singleUseTokenId) {
      throw new BadRequestException(this.errorMessage(res));
    }
    return String(res.body.singleUseTokenId);
  }

  /**
   * The customer number PayWay is told about.
   *
   * THE ONE FIELD IN THIS ADAPTER THAT THE PUBLISHED REFERENCE DID NOT SETTLE.
   * PayWay's "take payment" table lists `customerNumber` as required, which makes
   * sense for charging a stored card and is odd for a one-off token payment where
   * no customer exists yet. The reference's own single-use-token tutorial does not
   * resolve it.
   *
   * So this sends our request reference, which already satisfies PayWay's stated
   * rule for the field ("up to 20 letters and digits, case insensitive"), and a
   * council whose facility is configured to expect something else can set a
   * prefix. If a sandbox run with real credentials shows PayWay wants this field
   * absent or formatted differently, THIS is the method to change and nothing
   * else moves.
   */
  private customerNumber(ctx: GatewayContext, req: GatewayRequest): string {
    const explicit = String(ctx.config.config?.customerNumber || '').trim();
    if (explicit) return explicit.slice(0, 20);
    const prefix = String(ctx.config.config?.customerNumberPrefix || '').replace(/[^A-Za-z0-9]/g, '');
    return (prefix + req.reference).replace(/[^A-Za-z0-9]/g, '').slice(0, 20);
  }
}

