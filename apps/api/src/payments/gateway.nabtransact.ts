import { BadRequestException, Logger } from '@nestjs/common';
import { fetchWithTimeout, assertConfiguredUrl } from '../common/http-client';
import type {
  CaptureEvidence, CapturePlan, CardAuthResult, GatewayAdapter, GatewayContext, GatewayRequest,
} from './gateway.types';

/* =============================================================================
 * gateway.nabtransact.ts — NAB Transact, Direct Post.
 *
 * Built against NAB's own Direct Post Integration Guide (v2.1.2).
 *
 * =============================================================================
 * IT WORKS THE OPPOSITE WAY ROUND FROM PAYWAY
 * =============================================================================
 * PayWay puts the bank's card fields in an iframe and hands our server a token.
 * NAB Transact does neither. The sequence is:
 *
 *   1. OUR SERVER asks NAB for a fingerprint, posting the merchant code, the
 *      transaction password, the amount, our reference and a timestamp to NAB's
 *      `genfingerprint` endpoint.
 *   2. We give the browser a form whose ACTION IS NAB'S OWN URL, carrying that
 *      fingerprint in a hidden field. The resident types the card into our page.
 *   3. THE BROWSER POSTS THE CARD STRAIGHT TO NAB. It never touches our server.
 *   4. NAB posts the result back to a URL of ours and shows the resident whatever
 *      that URL returns.
 *
 * Step 3 is the good part and it is not negotiable: NAB's guide is explicit that
 * card numbers must go "directly to the payment URLs ... and not to your own or
 * a third party server". So this adapter REFUSES a card offered to it, which is
 * enforced one level up as well, because a front end that posted one anyway
 * would silently undo the only reason to choose this gateway.
 *
 * =============================================================================
 * THE FINGERPRINT IS NOT COMPUTED HERE, AND THAT IS NOT LAZINESS
 * =============================================================================
 * NAB's guide does not publish the fingerprint algorithm. It gives no field
 * order, no separator and no hash function; it gives an endpoint that returns
 * one, and an example that posts five fields to it.
 *
 * The internet is full of implementations that compute it locally as a SHA-1 of
 * five pipe-joined fields, and they may well be right. They are also a guess
 * about how a bank authenticates a payment, and if the guess is stale every
 * transaction fails with "invalid fingerprint" at the worst possible moment. So
 * this adapter does what the guide documents: it ASKS NAB. That is one extra
 * round trip per payment, on a path that already has a form submission in it,
 * and it cannot drift.
 *
 * =============================================================================
 * THE RESULT ARRIVES UNSIGNED. THIS IS THE REAL PROBLEM WITH THIS GATEWAY.
 * =============================================================================
 * The result comes back as a POST to our result URL carrying `rescode`,
 * `restext`, `txnid`, `authid`, `settdate` and `refid`. There is a `sig` field,
 * and NAB's guide says of it, in as many words: "Currently not used."
 *
 * So there is NOTHING in the result a council can verify. Anybody who can reach
 * the result URL and knows what to put in the body can assert that a payment was
 * approved. And NAB's own guide requires that URL to be publicly reachable:
 * "localhost will fail".
 *
 * Worse, NAB Transact's Direct Post has no documented way to ask afterwards. The
 * guide lists three transaction URLs and none of them answers a question. So
 * `confirm()` is deliberately NOT implemented on this adapter, and the
 * reconciliation sweep reports "cannot ask" for it rather than pretending.
 *
 * What is done about it, in layers, since no single one is sufficient:
 *
 *   • THE RESULT URL IS UNGUESSABLE. It carries our own request reference, which
 *     is 72 bits of randomness generated per payment, not an assessment number
 *     or an incrementing id. An attacker cannot post a result for a payment they
 *     have not been shown.
 *   • THE RESULT IS ACCEPTED ONCE. The ledger's conditional claim means a replay
 *     of a genuine approval settles nothing a second time.
 *   • THE RESULT MUST MATCH WHAT WE SENT. `refid` has to equal the reference in
 *     the path, and the request has to still be open and unexpired. A result for
 *     a payment that was never started, or that has already finished, or whose
 *     window has closed, is refused.
 *   • THE SOURCE CAN BE PINNED. A council can configure the addresses NAB posts
 *     from (`resultAllowFrom` in the gateway's config) and anything else is
 *     refused. Off by default, because a wrong value here breaks every payment
 *     and only the council knows what NAB's own ranges are.
 *   • AND THE MONEY IS STILL RECONCILED AGAINST THE BANK. A receipt produced
 *     from an unsigned result is a claim, not proof, and the council's bank
 *     reconciliation remains the thing that settles it. That is true of every
 *     gateway and it is load-bearing for this one.
 *
 * A council that finds that unsatisfactory is right to, and the honest advice is
 * on the settings screen: if the choice of bank is open, PayWay's integration is
 * better. NAB also has a newer REST gateway with a client-side tokenisation
 * product, which would be the thing to build next if a council's NAB facility
 * turns out to be on it rather than on Transact.
 * ===========================================================================*/

const NAB_BASE = 'https://transact.nab.com.au';

/** NAB's own card type names, which it requires and will reject if wrong. */
const NAB_CARD_TYPES = ['visa', 'mastercard', 'amex', 'dinersclub', 'jcb'] as const;

/** The result codes that mean the money moved. From the guide: "Rescode's of 00,
 *  08 and 11 indicate approved transactions, while all other codes represent
 *  declines." Appendix 3 also lists 16 as an approval, so it is included: reading
 *  an approval as a decline tells a resident their payment failed after it
 *  succeeded, which is the more expensive of the two mistakes. */
const APPROVED_RESCODES = new Set(['00', '08', '11', '16']);

export class NabTransactAdapter implements GatewayAdapter {
  readonly code = 'NABTRANSACT';
  readonly name = 'NAB Transact';
  readonly capture = 'browser-post' as const;

  private readonly log = new Logger('NABTransact');

  // ---- plumbing -------------------------------------------------------------

  private base(ctx: GatewayContext): string {
    return String(ctx.config.apiUrl || NAB_BASE).replace(/\/+$/, '');
  }

  /** NAB keeps test and live on the same host under different path segments, so
   *  the operating mode picks the segment rather than a second configured URL.
   *  One fewer thing for a council to get wrong, and it means switching a gateway
   *  to live mode switches the endpoint with it rather than leaving it pointed at
   *  the test rig while the screen says LIVE. */
  private leg(ctx: GatewayContext): string {
    return ctx.config.mode === 'live' ? 'live' : 'test';
  }

  private credentials(ctx: GatewayContext): { merchant: string; password: string } {
    const merchant = String(ctx.config.username || ctx.config.config?.merchantCode || '').trim();
    const password = String(ctx.config.secret || '').trim();
    if (!merchant || !password) {
      throw new BadRequestException(
        'NAB Transact is set to live mode but its merchant code or transaction password is missing. '
        + 'Set them under Administration, Payment gateways. The merchant code is the short one in the form ABC0010, not the eight-digit merchant number.');
    }
    return { merchant, password };
  }

  /** NAB wants YYYYMMDDHHMMSS in GMT. Built from the UTC parts rather than from a
   *  formatted string, because a local-time slip here produces a fingerprint that
   *  does not match the form and a payment that fails for no visible reason. */
  private stamp(d = new Date()): string {
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
  }

  /** NAB takes dollars and cents with a decimal point, NOT cents. The guide is
   *  explicit: "$1.00 would be passed as 1.00". BPOINT, three files over, takes
   *  cents for the same money, which is exactly the kind of difference an adapter
   *  per gateway exists to keep apart. */
  private amount(req: GatewayRequest): string {
    return (Math.round((req.amount + req.surchargeAmount) * 100) / 100).toFixed(2);
  }

  // ---- the adapter contract ------------------------------------------------

  /**
   * Ask NAB for a fingerprint and hand the browser a form pointed at NAB.
   *
   * What is NOT in the returned plan: any URL of ours that accepts a card, and
   * the transaction password. The password reaches NAB in the fingerprint
   * request, server to server, and never goes near the browser.
   */
  async prepare(ctx: GatewayContext, req: GatewayRequest): Promise<CapturePlan> {
    const { merchant, password } = this.credentials(ctx);
    const base = this.base(ctx);
    await assertConfiguredUrl(base, 'NAB Transact endpoint', { requireHttps: true });
    const leg = this.leg(ctx);
    const timestamp = this.stamp();
    const amount = this.amount(req);

    const resultUrl = this.resultUrl(ctx, req);

    /* The five fields NAB's own example posts to genfingerprint. The guide does
       not state that this is the complete list, which is noted here because it is
       the single most likely thing to need changing after a sandbox run: if NAB
       answers "error =invalid fingerprint fields", THIS is the object to add to. */
    let fingerprint: string;
    try {
      const body = new URLSearchParams({
        EPS_MERCHANT: merchant,
        EPS_PASSWORD: password,
        EPS_AMOUNT: amount,
        EPS_REFERENCEID: req.reference,
        EPS_TIMESTAMP: timestamp,
      });
      const r = await fetchWithTimeout(`${base}/${leg}/directpost/genfingerprint`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        timeoutMs: 20000,
      });
      const text = (await r.text()).trim();
      /* NAB signals failure by returning a body that begins "error =", with a
         200. A client that only checked the status would put that error string
         into the form's fingerprint field and the resident would be shown an
         opaque failure by the bank. */
      if (!r.ok || /^error\s*=/i.test(text) || !text) {
        const detail = text.replace(/^error\s*=\s*/i, '').trim();
        this.log.warn(`NAB genfingerprint refused: ${detail.slice(0, 120) || `HTTP ${r.status}`}`);
        throw new BadRequestException(
          `NAB Transact would not authorise this payment form${detail ? `: ${detail}` : ''}. Check the merchant code and transaction password under Administration, Payment gateways.`);
      }
      fingerprint = text;
    } catch (e: any) {
      if (e instanceof BadRequestException) throw e;
      this.log.warn(`NAB genfingerprint could not be sent: ${e?.name || 'error'}`);
      throw new BadRequestException('Could not reach NAB Transact to start this payment. No payment was taken.');
    }

    return {
      gatewayCode: ctx.config.code,
      capture: 'browser-post',
      reference: req.reference,
      chargeAmount: Number(amount),
      currency: req.currency,
      /* The form's action is NAB's address, which is the whole point. A front end
         must post the card HERE and must not post it to this API. */
      formAction: `${base}/${leg}/directpost/authorise`,
      formFields: {
        EPS_MERCHANT: merchant,
        EPS_REFERENCEID: req.reference,
        EPS_AMOUNT: amount,
        EPS_TIMESTAMP: timestamp,
        EPS_FINGERPRINT: fingerprint,
        EPS_TXNTYPE: 'PAYMENT',
        EPS_RESULTURL: resultUrl,
      },
      expiresInSeconds: Math.max(60, Math.floor((new Date(req.expiresAt).getTime() - Date.now()) / 1000)),
      notice: 'Your card details go directly to NAB and are not sent to the council.',
    };
  }

  /**
   * Turn NAB's result POST into an authorisation.
   *
   * Everything checkable is checked, and the comment at the top of this file is
   * honest about how little that is. The one guarantee worth having here is that
   * a result for a DIFFERENT payment cannot settle this one, which is what the
   * `refid` comparison is for.
   */
  async authorise(ctx: GatewayContext, req: GatewayRequest, ev: CaptureEvidence): Promise<CardAuthResult> {
    if (ev.card?.cardNumber) {
      throw new BadRequestException(
        'NAB Transact does not accept card details from this council\'s server. The card has to be posted to NAB directly from the payment form.');
    }
    const r = ev.bankResult || {};
    const base = {
      gatewayCode: ctx.config.code, mode: 'live' as const,
      /* NAB's result carries no card details at all, not even a brand or a last
         four. Left empty rather than guessed: a receipt that says "Visa" because
         Visa is the common case is a receipt that will one day be wrong, and the
         register's own constraint refuses anything but four real digits. */
      cardType: String(r.cardtype || r.EPS_CARDTYPE || '') || 'Card',
      cardLast4: '',
      processedOn: new Date().toISOString(),
    };

    const refid = String(r.refid ?? r.REFID ?? '').trim();
    if (refid && refid !== req.reference) {
      /* A result that names a different payment. Refused loudly rather than
         applied to whichever request happened to be open: applying it would be a
         way of settling one resident's payment with another's approval. */
      this.log.error(`NAB result for ${refid} arrived against request ${req.reference}. Refused.`);
      throw new BadRequestException('That payment result does not belong to this payment.');
    }

    /*
     * THE PADDING HAPPENS ONLY IF THERE IS SOMETHING TO PAD, AND THAT MATTERS.
     *
     * NAB's codes are two characters and its examples show them as "08", so a
     * single-digit code has to be padded to compare against the approval set.
     * Written as `String(...).trim().padStart(2, '0')` in one breath, which is
     * the obvious way to write it, an ABSENT code becomes the empty string,
     * which pads to "00" — and "00" is NAB's code for Approved.
     *
     * So a result POST carrying no result code at all would have been read as a
     * successful payment. On a gateway whose results are unsigned and arrive at a
     * publicly reachable URL, that is the difference between needing a live
     * reference and a plausible code, and needing a live reference and an empty
     * body. Asserted in db/gatewaytest.js, which is how it was found.
     */
    const rawRescode = String(r.rescode ?? r.RESCODE ?? '').trim();
    const rescode = rawRescode ? rawRescode.padStart(2, '0') : '';
    const restext = String(r.restext ?? r.RESTEXT ?? '').trim();
    if (!rescode) {
      return {
        ...base, approved: false, pending: true,
        responseCode: 'NO_RESULT',
        responseText: 'NAB Transact did not say what happened to this payment. Do not take it again — check it in NAB Transact before anything else.',
        authCode: null, bankReceipt: null, bankTransNo: null, settlementDate: null,
      };
    }

    const approved = APPROVED_RESCODES.has(rescode);
    const txnid = String(r.txnid ?? r.TXNID ?? '').trim();
    const settdate = String(r.settdate ?? r.SETTDATE ?? '').trim();
    return {
      ...base,
      approved,
      pending: false,
      responseCode: rescode,
      responseText: restext || (approved ? 'Approved' : 'Declined'),
      authCode: String(r.authid ?? r.AUTHID ?? '').trim() || null,
      /* NAB has no separate receipt number. Its transaction id is what a refund
         is keyed on and what the council would quote, so it fills both. */
      bankReceipt: txnid || null,
      bankTransNo: txnid || null,
      settlementDate: settdate || null,
    };
  }

  /*
   * NO `confirm` AND NO `refund`, DELIBERATELY.
   *
   * `confirm`: NAB Transact's Direct Post has no documented endpoint that
   * answers a question about a past transaction. The guide lists three URLs and
   * all three take payments. An implementation here would have to be invented,
   * and an invented reconciliation that quietly returns "no record" would close
   * requests the bank actually charged. The sweep reports "cannot ask" for this
   * gateway and tells the council to look in NAB Transact, which is the true
   * answer.
   *
   * `refund`: NAB's guide says a refund must resend "all the fields exactly as
   * they were for the original payment, including the card details". We do not
   * have the card details, because the whole point of this integration is that
   * they never arrived — and the same guide forbids them passing through our
   * server. The two requirements cannot both be met, and the resolution is not to
   * keep a card number "just for refunds". So a NAB refund is recorded here and
   * performed in NAB Transact, and the product says so instead of offering a
   * button that reports success for money that never moved.
   */

  // ---- internals ------------------------------------------------------------

  /**
   * Where NAB posts the result.
   *
   * It has to be publicly reachable — NAB's guide says "localhost will fail" —
   * so a council has to tell us its own public address. There is no safe default
   * and guessing one from the request would be worse than asking: a result URL
   * derived from a Host header is a result URL an attacker can choose.
   */
  private resultUrl(ctx: GatewayContext, req: GatewayRequest): string {
    const configured = String(ctx.config.config?.publicBaseUrl || process.env.LGERP_PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
    if (!configured) {
      throw new BadRequestException(
        'NAB Transact needs this council\'s own public web address before it can take a payment, because NAB posts the result back to it. '
        + 'Set "Public address" on the gateway under Administration, Payment gateways.');
    }
    /* The COUNCIL CODE is in the path, not in a header. NAB sends no header, and
       deriving the tenant from a Host header would mean a council code whoever
       posts to the endpoint can choose. See gateway-callback.controller.ts. */
    return `${configured}/api/payments/nab-result/${encodeURIComponent(ctx.council)}/${encodeURIComponent(req.reference)}`;
  }

  /** The card types NAB accepts, for a front end to offer. Exposed so the one
   *  list lives here beside the gateway that enforces it. */
  static cardTypes(): readonly string[] { return NAB_CARD_TYPES; }

  /**
   * Is this result POST coming from somewhere the council expects?
   *
   * Static and public so the controller can ask before it does anything at all
   * with the body. Empty configuration means "do not check", which is the
   * default: a wrong value here breaks every payment the council takes, and only
   * the council can find out NAB's own posting addresses.
   */
  static sourceAllowed(allowFrom: unknown, ip: string): boolean {
    const list = (Array.isArray(allowFrom) ? allowFrom : String(allowFrom || '').split(','))
      .map((s) => String(s).trim()).filter(Boolean);
    if (!list.length) return true;
    const seen = String(ip || '').replace(/^::ffff:/, '');
    return list.some((entry) => {
      const e = entry.replace(/^::ffff:/, '');
      /* Prefix matching rather than real CIDR arithmetic, and said out loud
         because it is a limitation: "203.0.113." matches that /24 and
         "203.0.113.7" matches one address. A council that needs a mask NAB
         expresses as /22 should list the prefixes, or put the allowlist on its
         own firewall where CIDR belongs. A half-right CIDR parser here would be
         worse than a rule that is obvious about what it does. */
      return e.endsWith('.') || e.endsWith(':') ? seen.startsWith(e) : seen === e;
    });
  }
}
