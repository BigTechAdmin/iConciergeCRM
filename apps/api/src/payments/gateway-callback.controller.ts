import { Body, Controller, Get, Logger, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { randomBytes } from 'node:crypto';
import { Public } from '../auth/auth.decorators';
import { RateLimit } from '../common/rate-limit.guard';
import { GatewayService } from './gateway.service';
import { GatewayRegistry } from './gateway.registry';
import { NabTransactAdapter } from './gateway.nabtransact';
import { isRegisteredCouncil } from './public-council';
import { describeGateway } from './gateway.registry';

/* =============================================================================
 * gateway-callback.controller.ts — the one door a BANK knocks on.
 *
 * =============================================================================
 * WHY THIS IS ITS OWN CONTROLLER
 * =============================================================================
 * Everything else in the payments module answers to a signed-in officer or a
 * signed-in resident. This answers to NOBODY: NAB Transact's Direct Post posts
 * its result to a URL of the council's, from NAB's own servers, with no
 * credential, no session and no council header. NAB's guide requires that URL to
 * be publicly reachable; it says "localhost will fail".
 *
 * So it is an unauthenticated POST endpoint on a system that has no others
 * except sign-in, resident registration and a handful of public consultation
 * views. Putting it beside the staff payments routes, under their
 * `@PermModule('finance')` tag, would have made it look like one of them while
 * being nothing of the kind: `@Public()` short-circuits the guard before the
 * module check, so it would have been a public route wearing a permission tag
 * that did nothing. A separate file says what it is.
 *
 * =============================================================================
 * WHAT IT WILL AND WILL NOT DO
 * =============================================================================
 * It settles ONE payment request, named in the URL by a reference that is 72
 * bits of randomness generated when that payment started. That is the whole of
 * its power. It cannot read anything, cannot list anything, cannot start a
 * payment, cannot name a resident, and cannot reach a staff route. Everything it
 * returns is about the one payment in the path, and the answer is four words and
 * a reference.
 *
 * The honest statement of the risk is in gateway.nabtransact.ts: NAB's result
 * carries no signature (its own guide says the `sig` field is "currently not
 * used"), so a party who learns a live reference inside its few-minute window
 * could assert an approval. The reference being unguessable, single-use and
 * short-lived is what stands between that and a forged receipt, together with an
 * optional source-address pin and the council's own bank reconciliation. A
 * council that wants a gateway where the bank signs its answers should be on
 * PayWay, and the settings screen says so.
 *
 * The council code is in the PATH and not taken from a header, which matters.
 * `resolveCouncilCode` falls back to the default council only on a single-tenant
 * install and fails closed otherwise — correct for a staff request and no use
 * here, because NAB sends no header at all. Deriving it from the Host header
 * instead would mean a council code an attacker could choose.
 * ===========================================================================*/
@Controller('api/payments')
export class GatewayCallbackController {
  private readonly log = new Logger('GatewayCallback');
  constructor(private readonly gateway: GatewayService, private readonly registry: GatewayRegistry) {}

  /**
   * NAB Transact posts its result here and shows the resident whatever comes
   * back, so this returns a page rather than JSON.
   *
   * The page is deliberately plain: no script, no stylesheet, no link back into
   * the council's system, and nothing on it that was not already about this one
   * payment. A richer page would be a richer thing to have served from an
   * unauthenticated endpoint to whoever posts to it.
   */
  @Public()
  /* Per address, and generous enough for a real bank retrying a result it thinks
     it failed to deliver, while still closing the door on somebody grinding
     references. The ledger's single-use claim is what makes a replay harmless;
     this is about the cost of the attempt. */
  @RateLimit({ limit: 30, windowMs: 60_000 })
  @Post('nab-result/:council/:reference')
  async nabResult(
    @Param('council') council: string,
    @Param('reference') reference: string,
    @Body() body: any,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    /* No frame, no sniffing, no referrer, no cache, nothing embedded. This page
       is shown inside NAB's own flow and has no business being framed, indexed
       or kept. Set here rather than relying on the global middleware, because a
       page that discusses somebody's payment should carry its own instructions. */
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");

    const page = (title: string, detail: string, status = 200) => {
      res.status(status).send(
        '<!doctype html><html lang="en"><head><meta charset="utf-8">'
        + '<meta name="viewport" content="width=device-width,initial-scale=1">'
        + `<title>${esc(title)}</title>`
        + '<style>body{font:16px/1.5 system-ui,sans-serif;margin:0;padding:40px 20px;color:#1f2937;background:#f7f8fa}'
        + 'main{max-width:34rem;margin:0 auto;background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:24px 28px}'
        + 'h1{font-size:20px;margin:0 0 10px}p{margin:0 0 10px}code{font:14px ui-monospace,monospace;color:#4b5563}</style>'
        + `</head><body><main><h1>${esc(title)}</h1><p>${esc(detail)}</p>`
        + '<p>You can close this window and return to the council&rsquo;s website.</p>'
        + '</main></body></html>');
    };

    /* The council code is validated against the deployment's own registry before
       it is used for anything. Without that, this endpoint would tell whoever
       asked which council codes exist by the shape of its failures, and would
       hand an arbitrary string to the tenant resolver. */
    if (!isRegisteredCouncil(council)) {
      this.log.warn(`NAB result arrived for an unknown council code from ${clientIp(req)}.`);
      return page('That payment could not be matched', 'This payment link is not valid. Nothing was charged by this page.', 400);
    }

    /* The reference shape is checked before the database is touched. It is ours
       and it is fixed, so anything else is not a reference we issued and there is
       no reason to go looking for it. */
    if (!/^LG[0-9A-F]{18}$/.test(String(reference || ''))) {
      return page('That payment could not be matched', 'This payment link is not valid. Nothing was charged by this page.', 400);
    }

    let outcome: { title: string; detail: string; status: number };
    try {
      const gw = await this.registry.resolve(council, 'NABTRANSACT');
      if (!gw) return page('That payment could not be matched', 'This council does not take payments this way.', 400);

      /* The optional source pin, asked BEFORE the body is looked at, so an
         unexpected sender gets nowhere near the ledger. Empty configuration
         means no check, which is the default: only the council can find out
         NAB's own posting addresses, and a wrong value here would break every
         payment it takes. */
      const ip = clientIp(req);
      if (!NabTransactAdapter.sourceAllowed(gw.config?.resultAllowFrom, ip)) {
        this.log.error(`A NAB result for ${reference} arrived from ${ip}, which is not on this council's allowed list. Refused.`);
        return page('That payment could not be matched', 'This payment result did not come from the bank. Nothing was changed.', 403);
      }

      const request = await this.gateway.findRequest(council, reference);
      if (!request) {
        /* Deliberately the same wording as an invalid reference. A different
           message for "no such payment" and "not yours" is how somebody works
           out which references are real. */
        return page('That payment could not be matched', 'This payment link is not valid. Nothing was charged by this page.', 400);
      }
      if (request.gatewayCode !== 'NABTRANSACT') {
        return page('That payment could not be matched', 'This payment link is not valid. Nothing was charged by this page.', 400);
      }

      const result = await this.gateway.completeRequest(council, request, { bankResult: body || {} });
      if (result.approved) {
        outcome = {
          title: 'Your payment went through',
          detail: `Thank you. The council has recorded your payment${result.bankReceipt ? `, reference ${result.bankReceipt}` : ''}.`,
          status: 200,
        };
      } else if (result.pending) {
        /* The one answer that must not read as a failure. A resident told
           "declined" for a payment the bank is still holding tries again, and
           pays twice. */
        outcome = {
          title: 'Your payment is still being processed',
          detail: 'The bank has not finished with this payment yet. Please do not pay again. The council will see the result and will be in touch if anything is needed.',
          status: 200,
        };
      } else {
        outcome = {
          title: 'Your payment was not completed',
          detail: `${result.responseText || 'The bank did not accept the payment.'} Nothing has been charged. You can try again, or pay another way.`,
          status: 200,
        };
      }
    } catch (e: any) {
      /* Whatever went wrong, the resident is told one thing and the detail goes
         to the log. A bank's own error text can quote the request back, and the
         request that produced it is about somebody's money. */
      this.log.error(`NAB result for ${reference} could not be processed: ${e?.message || e}`);
      outcome = {
        title: 'We could not confirm this payment',
        detail: 'Something went wrong recording this payment. Please do not pay again — contact the council and quote this page.',
        status: 200,
      };
    }
    return page(outcome.title, outcome.detail, outcome.status);
  }

  /* =========================================================================
   * BPOINT'S PAYMENT PAGE, COMING BACK (BR-14)
   *
   * BPOINT sends the browser here, inside the frame the app opened, with a
   * ResultKey. The page asks BPOINT what happened to that key, server to
   * server, and records it. Then it says so in a sentence, and tells the frame
   * it was opened from that it is finished, so the app can carry on. What it
   * tells the app is the reference and "finished", nothing more: the app then
   * asks the server, with its own sign-in, what the outcome was.
   *
   * It is framed by the staff app and the resident app, which may be on other
   * addresses, so frame-ancestors is the CORS list when one is set.
   * ======================================================================= */
  @Public()
  @RateLimit({ limit: 30, windowMs: 60_000 })
  @Get('bpoint-result/:council/:reference')
  async bpointResult(@Param('council') council: string, @Param('reference') reference: string, @Query() q: any, @Res() res: Response) {
    const page = hostedPage(res);
    if (!isRegisteredCouncil(council) || !/^LG[0-9A-F]{18}$/.test(String(reference || ''))) {
      return page('That payment could not be matched', 'This payment link is not valid. Nothing was charged by this page.', 400, null);
    }
    try {
      const result = await this.gateway.completeHosted(council, reference, { ResultKey: String(q?.ResultKey || q?.resultKey || '') });
      return outcomePage(page, result, reference);
    } catch (e: any) {
      this.log.error(`BPOINT result for ${reference} could not be processed: ${e?.message || e}`);
      return page('We could not confirm this payment', 'Something went wrong recording this payment. Please do not pay again. Contact the council and quote ' + reference + '.', 200, reference);
    }
  }

  /* =========================================================================
   * eWAY'S PAYMENT PAGE, COMING BACK (the Lockhart demonstration, 12 November)
   *
   * The same shape as BPOINT's: eWAY sends the browser here with an
   * AccessCode, this page asks eWAY server to server what happened, records
   * it, and says so in a sentence. A press on eWAY's Cancel comes back with
   * cancelled=1 and nothing is recorded.
   * ======================================================================= */
  @Public()
  @RateLimit({ limit: 30, windowMs: 60_000 })
  @Get('eway-result/:council/:reference')
  async ewayResult(@Param('council') council: string, @Param('reference') reference: string, @Query() q: any, @Res() res: Response) {
    const page = hostedPage(res);
    if (!isRegisteredCouncil(council) || !/^LG[0-9A-F]{18}$/.test(String(reference || ''))) {
      return page('That payment could not be matched', 'This payment link is not valid. Nothing was charged by this page.', 400, null);
    }
    if (String(q?.cancelled || '') === '1') return page('Payment cancelled', 'The payment was cancelled on eWAY\'s page. Nothing was charged.', 200, reference);
    try {
      const result = await this.gateway.completeHosted(council, reference, { AccessCode: String(q?.AccessCode || q?.accessCode || '') });
      return outcomePage(page, result, reference);
    } catch (e: any) {
      this.log.error(`eWAY result for ${reference} could not be processed: ${e?.message || e}`);
      return page('We could not confirm this payment', 'Something went wrong recording this payment. Please do not pay again. Contact the council and quote ' + reference + '.', 200, reference);
    }
  }

  /* =========================================================================
   * THE BANK'S PAGE, PLAYED BY THIS SERVER, FOR A GATEWAY IN TEST MODE
   *
   * Only for a gateway whose mode is simulator: the whole hosted journey can be
   * rehearsed with no bank. It says it is a test, takes no money, and the card
   * typed here goes no further than the simulator's own rules (a card ending
   * 0008 is declined, 0077 is left pending).
   * ======================================================================= */
  @Public()
  @RateLimit({ limit: 30, windowMs: 60_000 })
  @Get('hosted-sim/:council/:reference')
  async hostedSim(@Param('council') council: string, @Param('reference') reference: string, @Res() res: Response) {
    const page = hostedPage(res);
    const r = await this.simRequest(council, reference);
    if (!r) return page('That payment could not be matched', 'This payment link is not valid. Nothing was charged by this page.', 400, null);
    const amount = (r.amount + r.surchargeAmount).toLocaleString('en-AU', { style: 'currency', currency: 'AUD' });
    return page('Test payment page', `TEST MODE: no money will be taken. Do not enter a real card. Amount ${amount}.`, 200, null,
      `<form method="post" action="${esc(reference)}" autocomplete="off">`
      + '<label>Card number<input name="cardNumber" inputmode="numeric" value="4111111111111111"></label>'
      + '<label>Expiry month<input name="expiryMonth" value="12"></label><label>Expiry year<input name="expiryYear" value="30"></label>'
      + '<label>Security code<input name="cvn" value="123"></label><button type="submit">Pay ' + esc(amount) + '</button></form>');
  }

  @Public()
  @RateLimit({ limit: 30, windowMs: 60_000 })
  @Post('hosted-sim/:council/:reference')
  async hostedSimPay(@Param('council') council: string, @Param('reference') reference: string, @Body() b: any, @Res() res: Response) {
    const page = hostedPage(res);
    const r = await this.simRequest(council, reference);
    if (!r) return page('That payment could not be matched', 'This payment link is not valid. Nothing was charged by this page.', 400, null);
    try {
      const result = await this.gateway.completeRequest(council, r, { card: { cardNumber: String(b?.cardNumber || ''), cvn: b?.cvn, expiryMonth: b?.expiryMonth, expiryYear: b?.expiryYear } }, { simulatedHostedPage: true });
      return outcomePage(page, result, reference);
    } catch (e: any) {
      return page('The test payment was not completed', String(e?.message || 'It could not be completed.'), 200, reference);
    }
  }

  private async simRequest(council: string, reference: string) {
    if (!isRegisteredCouncil(council) || !/^LG[0-9A-F]{18}$/.test(String(reference || ''))) return null;
    const r = await this.gateway.findRequest(council, reference);
    if (!r || r.expired) return null;
    const gw = await this.registry.resolve(council, r.gatewayCode);
    if (!gw || gw.mode !== 'simulator' || describeGateway(gw.code)?.capture !== 'hosted-page') return null;
    return r;
  }

}

function esc(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

function clientIp(req: any): string {
  return (req?.ip as string) || req?.socket?.remoteAddress || 'unknown';
}

/** The page shown inside the payment frame: no scripts but the one that tells the app it is done. */
function hostedPage(res: Response) {
  return (title: string, detail: string, status: number, reference: string | null, extra = '') => {
    const nonce = randomBytes(16).toString('base64');
    const ancestors = (process.env.CORS_ORIGINS || '').split(',').map((x) => x.trim()).filter(Boolean).join(' ') || '*';
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.removeHeader('X-Frame-Options');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; frame-ancestors ${ancestors}; base-uri 'none'; form-action 'self'`);
    const tell = reference
      ? `<script nonce="${nonce}">try{parent.postMessage({lgerpPayment:'finished',reference:${JSON.stringify(reference)}},'*')}catch(e){}</script>`
      : '';
    res.status(status).send(
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
      + `<title>${esc(title)}</title>`
      + '<style>body{font:15px/1.5 system-ui,sans-serif;margin:0;padding:24px 18px;color:#1f2937;background:#fff}h1{font-size:19px;margin:0 0 10px}'
      + 'p{margin:0 0 12px}form{display:grid;gap:10px;max-width:22rem}label{display:grid;gap:3px;font-size:13px}input{font:inherit;padding:8px;border:1px solid #cbd0d6;border-radius:6px}'
      + 'button{font:inherit;font-weight:600;padding:10px;border:0;border-radius:6px;background:#0f6b5c;color:#fff;cursor:pointer}.test{color:#b42318;font-weight:700}</style>'
      + `</head><body><main><h1>${esc(title)}</h1><p${/TEST MODE/.test(detail) ? ' class="test"' : ''}>${esc(detail)}</p>${extra}</main>${tell}</body></html>`);
  };
}

/* The postMessage above goes to '*' and carries only the reference and the
   word "finished": the outcome is not in it. The app asks the server, with its
   own sign-in, what happened, so a page that framed this one learns nothing
   it did not already know. */
function outcomePage(page: ReturnType<typeof hostedPage>, result: any, reference: string) {
  if (result.approved) return page('Payment approved', `Thank you. The bank approved the payment${result.bankReceipt ? `, receipt ${result.bankReceipt}` : ''}. You can close this window.`, 200, reference);
  if (result.pending) return page('Your payment is still being processed', 'The bank has not finished with this payment yet. Please do not pay again.', 200, reference);
  return page('Your payment was not completed', `${result.responseText || 'The bank did not accept the payment.'} Nothing has been charged.`, 200, reference);
}
