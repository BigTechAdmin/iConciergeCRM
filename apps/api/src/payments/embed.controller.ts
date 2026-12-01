import { Body, Controller, Get, Headers, NotFoundException, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { randomBytes } from 'node:crypto';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { Public, PermModule, RequirePermission } from '../auth/auth.decorators';
import { RateLimit } from '../common/rate-limit.guard';
import { EmbedService } from './embed.service';
import { isRegisteredCouncil } from './public-council';
import { describeGateway } from './gateway.registry';
import type { CapturePlan } from './gateway.types';

import { round2 } from '../common/money';
/* =============================================================================
 * embed.controller.ts — the payment form a council puts on its own website.
 *
 * Read embed.service.ts first: it holds the reasoning. This file is the three
 * doors and the page.
 *
 *   POST /api/payments/embed/requests        the COUNCIL'S SERVER, with its key
 *   GET  /api/payments/embed/:council/:token the frame itself, no credential
 *   POST /api/payments/embed/:council/:token/complete   the frame, finishing
 *
 * and two staff routes for the settings screen.
 *
 * =============================================================================
 * THE HEADERS ARE THE FEATURE
 * =============================================================================
 * Everything that makes this safe to frame is in the response headers of the
 * middle route, and two of them are doing work that is easy to undo by accident:
 *
 *   • `frame-ancestors` names THE ONE ORIGIN this payment was created for. Not
 *     the council's whole allowlist, and never a wildcard. So even another of
 *     the council's own sites cannot frame this particular payment.
 *
 *   • `X-Frame-Options` is REMOVED on this response and only this one. The
 *     global middleware sets `DENY` on everything, which is correct for every
 *     other route in the product and would stop this one loading at all. There
 *     is no allowlist form of that header — it is `DENY` or `SAMEORIGIN` or
 *     nothing — which is exactly why `frame-ancestors` has to be the thing doing
 *     the work here.
 *
 * `script-src` carries a per-response nonce and the gateway's own script origin,
 * and nothing else. `default-src 'none'` means the page cannot reach anything
 * that is not named. `connect-src 'self'` means the one request it makes goes
 * back here. `form-action 'none'` means the page cannot be made to post
 * somewhere else.
 *
 * =============================================================================
 * WHAT THE FRAME TELLS THE PARENT, AND WHAT IT DOES NOT
 * =============================================================================
 * `postMessage` with `targetOrigin` set to that one origin. NEVER `'*'`: a
 * postMessage to `*` from inside a frame is readable by whatever framed it, and
 * whatever framed it is the thing an attacker controls.
 *
 * The message carries the outcome, the council's own reference, the amount and a
 * receipt number. It does not carry a name, an address, a balance, a customer
 * id, or anything the frame was not handed when the council's server created the
 * payment — because the frame was never told any of those things in the first
 * place.
 *
 * One asymmetry worth naming: a token that does not resolve gets a plain page
 * and NO message at all. We do not know which origin that request belongs to, so
 * there is no origin to address a message to, and the alternative — posting to
 * `'*'` so the parent is not left waiting — would hand the outcome of an unknown
 * payment to an unknown page. The parent's own timeout is the right answer there.
 * ===========================================================================*/


@Controller('api/payments/embed')
export class EmbedController {
  constructor(private readonly svc: EmbedService) {}

  // ---- staff settings -------------------------------------------------------

  /** The embed settings, for the administration screen. Read with the ordinary
   *  finance view, because what sites a council has registered is not a secret
   *  and a finance officer being unable to see it helps nobody. */
  @PermModule('finance')
  @Get('config')
  config(@Council() c: string) { return this.svc.getConfig(c); }

  /**
   * Change them. `admin.config`, for the same reason configuring a gateway is:
   * the list of origins here is the ONLY thing that decides which websites may
   * show a payment form in this council's name, and the key this mints can start
   * a payment. That is not a finance edit.
   */
  @PermModule('finance')
  @RequirePermission('admin.config')
  @Post('config')
  saveConfig(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveConfig(c, u || null, b || {});
  }

  // ---- the council's own server --------------------------------------------

  /**
   * The council's web server asks for a payment form and is given a one-use link.
   *
   * Public to the guard because it is not a staff session; authenticated by the
   * council's own key, which `EmbedService` checks in constant time. Rate limited
   * per address, because this is the door that creates work for a bank.
   */
  @Public()
  @RateLimit({ limit: 60, windowMs: 60_000 })
  @Post('requests')
  createRequest(
    @Council() c: string,
    @Headers('x-lgerp-embed-key') key: string | undefined,
    @Body() b: any,
    @Req() req: Request,
  ) {
    return this.svc.createRequest(c, key, {
      parentOrigin: b?.parentOrigin || b?.origin,
      amount: Number(b?.amount),
      description: b?.description,
      reference: b?.reference || null,
      gateway: b?.gateway || b?.gatewayCode || null,
      arInvoiceId: b?.arInvoiceId || null,
    }, clientIp(req));
  }

  // ---- the frame ------------------------------------------------------------

  @Public()
  /* Generous for a real resident reloading a form, tight enough that grinding
     tokens from one address is not free. The token itself is 32 random bytes, so
     this is about the cost of the attempt rather than the security of it. */
  @RateLimit({ limit: 60, windowMs: 60_000 })
  @Get(':council/:token')
  async frame(
    @Param('council') council: string,
    @Param('token') token: string,
    @Res() res: Response,
  ) {
    /* The council code comes from the path because a browser loading a frame
       sends no council header, so it is checked against the deployment's own
       registry before it reaches the tenant resolver. A council code that is not
       served here is answered exactly like a token that does not exist, so the
       failures cannot be used to find out which councils this deployment runs. */
    const found = isRegisteredCouncil(council)
      ? await this.svc.resolve(council, token).catch(() => null)
      : null;

    /* No origin to trust, so no message and the strictest framing there is. A
       page served with `frame-ancestors 'none'` simply does not render in the
       council's frame, which is the correct outcome for a link that is not ours:
       the parent sees nothing and times out. */
    if (!found) {
      this.headers(res, { frameAncestors: "'none'", nonce: null, scriptOrigin: null, formAction: "'none'" });
      return res.status(404).send(this.shell(
        null, null, 'This payment link is not valid',
        'It may have already been used, or it may have expired. Go back to the council\'s website and start the payment again.'));
    }

    const nonce = randomBytes(16).toString('base64');
    const parent = found.parentOrigin;

    if (found.expired || found.settled) {
      this.headers(res, { frameAncestors: parent, nonce, scriptOrigin: null, formAction: "'none'" });
      const status = found.expired ? 'expired' : 'done';
      return res.status(200).send(this.shell(
        nonce, { parent, reference: found.request.reference, status, amount: round2(found.request.amount + found.request.surchargeAmount) },
        found.expired ? 'This payment form has timed out' : 'This payment has already been dealt with',
        found.expired
          ? 'Nothing has been charged. Go back to the council\'s website and start the payment again.'
          : 'Nothing further is needed. If you are not sure whether it went through, contact the council and quote your reference.'));
    }

    /*
     * ONLY THE CAPTURE MODELS THAT KEEP THIS SURFACE SMALL, AND CHECKED BEFORE
     * THE BANK IS TOUCHED.
     *
     * `hosted-fields` is the one this is built for: the bank's own card frame
     * inside our frame, so no card number touches either the council's page or
     * its server. The simulator needs no card at all.
     *
     * `browser-post` (NAB Transact) is REFUSED, and that is a scoping decision
     * rather than an oversight. Making it work means our page posting a form to
     * NAB's own address and then NAB's result landing on a page of ours INSIDE
     * the council's frame — a third-party form target and a second framable
     * page. Both are defensible and neither belongs in the same change as a new
     * public surface. A NAB council takes embedded payments on a page it serves
     * itself, which NAB's own guide is written for.
     *
     * `server-post` (BPOINT) is refused for a blunter reason: it would mean a
     * card number typed into a frame on a public web page and posted to this
     * API, and a council's own staff screen can make that PCI scope decision
     * knowingly where a web page cannot make it on the council's behalf.
     *
     * Asked HERE, from the catalogue, rather than after building a capture plan.
     * Preparing a plan for NAB means asking NAB for a fingerprint, which is a
     * request to a bank for a payment this page is never going to take — and it
     * would surface as "card payments are not available just now" rather than
     * as the real reason.
     */
    const capture = describeGateway(found.request.gatewayCode)?.capture;
    if (capture === 'browser-post' || capture === 'server-post') {
      this.headers(res, { frameAncestors: parent, nonce, scriptOrigin: null, formAction: "'none'" });
      return res.status(200).send(this.shell(
        nonce, { parent, reference: found.request.reference, status: 'unavailable', amount: round2(found.request.amount + found.request.surchargeAmount) },
        'This council does not take card payments on its website yet',
        'Nothing has been charged. Please pay through the council\'s own payment page, or contact the council.'));
    }

    let plan: CapturePlan;
    try {
      plan = await this.svc.capturePlan(council, found.request);
    } catch (e: any) {
      this.headers(res, { frameAncestors: parent, nonce, scriptOrigin: null, formAction: "'none'" });
      return res.status(200).send(this.shell(
        nonce, { parent, reference: found.request.reference, status: 'unavailable', amount: round2(found.request.amount + found.request.surchargeAmount) },
        'Card payments are not available just now',
        'Nothing has been charged. Please try again shortly, or contact the council to pay another way.'));
    }

    await this.svc.markOpened(council, found.request.id);

    /* The gateway's script origin, derived from the plan rather than configured
       here, so a gateway that serves its card frame from somewhere else works
       without a second place to keep in step. Nothing else is allowed: no
       analytics, no fonts, no images from anywhere. */
    let scriptOrigin: string | null = null;
    if (plan.scriptUrl) {
      try { scriptOrigin = new URL(plan.scriptUrl).origin; } catch { scriptOrigin = null; }
    }
    this.headers(res, { frameAncestors: parent, nonce, scriptOrigin, formAction: "'none'" });
    return res.status(200).send(this.payPage(council, token, found, plan, nonce));
  }

  @Public()
  @RateLimit({ limit: 20, windowMs: 60_000 })
  @Post(':council/:token/complete')
  complete(
    @Param('council') council: string,
    @Param('token') token: string,
    @Body() b: any,
    @Req() req: Request,
  ) {
    /* Same reasoning as the frame above, and the same answer for an unserved
       council code as for an unknown token: "that payment could not be found". */
    if (!isRegisteredCouncil(council)) throw new NotFoundException('That payment could not be found.');
    return this.svc.complete(council, token, b || {}, clientIp(req));
  }

  // ---- the page ------------------------------------------------------------

  /**
   * The headers, in one place, because getting one of them wrong is the whole
   * risk of this feature and a header set in three handlers is a header that
   * differs in three handlers.
   */
  private headers(
    res: Response,
    opts: { frameAncestors: string; nonce: string | null; scriptOrigin: string | null; formAction: string },
  ): void {
    const script = opts.nonce
      ? `'nonce-${opts.nonce}'${opts.scriptOrigin ? ` ${opts.scriptOrigin}` : ''}`
      : "'none'";
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Content-Security-Policy', [
      "default-src 'none'",
      `script-src ${script}`,
      "style-src 'unsafe-inline'",
      "img-src 'self' data:",
      "connect-src 'self'",
      `frame-src ${opts.scriptOrigin || "'none'"}`,
      `frame-ancestors ${opts.frameAncestors}`,
      `form-action ${opts.formAction}`,
      "base-uri 'none'",
      "object-src 'none'",
    ].join('; '));
    /*
     * REMOVED, on this response only.
     *
     * The global middleware sets `X-Frame-Options: DENY` on every response,
     * which is right for every other route in this product and would stop this
     * page loading in the council's frame at all. The header has no allowlist
     * form, so it cannot be narrowed — it can only be dropped, leaving
     * `frame-ancestors` above to do the work. Modern browsers prefer
     * frame-ancestors anyway; an older one that only understands X-Frame-Options
     * would otherwise refuse the frame outright.
     */
    res.removeHeader('X-Frame-Options');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('X-Content-Type-Options', 'nosniff');
  }

  /** A plain page, with an optional one-shot message to the parent so the
   *  council's own page is not left waiting on a payment that cannot happen. */
  private shell(
    nonce: string | null,
    tell: { parent: string; reference: string; status: string; amount: number } | null,
    title: string,
    detail: string,
  ): string {
    const script = nonce && tell
      ? `<script nonce="${nonce}">(function(){try{parent.postMessage(${jsonForScript({
        source: 'lgerp-payment', status: tell.status, reference: tell.reference, amount: tell.amount,
      })},${jsonForScript(tell.parent)});}catch(e){}})();</script>`
      : '';
    return `<!doctype html><html lang="en"><head><meta charset="utf-8">`
      + `<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>`
      + `<style>${CSS}</style></head><body><main><h1>${esc(title)}</h1><p>${esc(detail)}</p></main>${script}</body></html>`;
  }

  /**
   * The payment form.
   *
   * Everything on it was supplied by the council's own server when the payment
   * was created. There is no lookup behind this page: the amount, the surcharge
   * and the description are the ones its caller stated, which is what stops a
   * payment link being a way to read somebody's account.
   */
  private payPage(
    council: string,
    token: string,
    found: { request: { reference: string; amount: number; surchargeAmount: number }; parentOrigin: string; description: string },
    plan: CapturePlan,
    nonce: string,
  ): string {
    const charge = round2(found.request.amount + found.request.surchargeAmount);
    const cfg = {
      completeUrl: `/api/payments/embed/${encodeURIComponent(council)}/${encodeURIComponent(token)}/complete`,
      parent: found.parentOrigin,
      reference: found.request.reference,
      amount: charge,
      capture: plan.capture,
      publishableKey: plan.publishableKey || null,
      expiresInSeconds: plan.expiresInSeconds,
    };
    const money = (n: number) => '$' + n.toFixed(2);
    const surchargeLine = found.request.surchargeAmount > 0
      ? `<p class="muted">${esc(money(found.request.amount))} plus a card surcharge of ${esc(money(found.request.surchargeAmount))}.</p>`
      : '';
    const notice = plan.notice ? `<p class="notice">${esc(plan.notice)}</p>` : '';
    const scriptTag = plan.scriptUrl ? `<script src="${esc(plan.scriptUrl)}"></script>` : '';
    /* The bank's own card frame goes in this div, served from the bank's origin.
       Our page cannot read it, and that is enforced by the browser's same-origin
       policy rather than by this code behaving well. */
    const fields = plan.capture === 'hosted-fields'
      ? '<div id="card" class="card"></div>'
      : '<p class="notice">This council\'s payment gateway is in test mode. Pressing Pay records a test payment and takes no money.</p>';

    return `<!doctype html><html lang="en"><head><meta charset="utf-8">`
      + `<meta name="viewport" content="width=device-width,initial-scale=1"><title>Pay the council</title>`
      + `<style>${CSS}${PAY_CSS}</style></head><body><main>`
      + `<h1>${esc(found.description)}</h1>`
      + `<p class="amount">${esc(money(charge))}</p>${surchargeLine}${notice}`
      + `<div id="err" class="err" hidden role="alert"></div>`
      + fields
      + `<button id="pay" type="button">Pay ${esc(money(charge))}</button>`
      + `<p class="muted">Your card details are handled by the bank. The council does not see or keep your card number.</p>`
      + `</main>${scriptTag}<script nonce="${nonce}">${PAY_JS}</script>`
      + `<script nonce="${nonce}">window.__lgerpStart(${jsonForScript(cfg)});</script>`
      + `</body></html>`;
  }
}

function clientIp(req: any): string {
  return (req?.ip as string) || req?.socket?.remoteAddress || 'unknown';
}

function esc(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

/**
 * JSON for embedding inside a `<script>` block.
 *
 * `JSON.stringify` is correct JSON and NOT safe here: it leaves `<` alone, so a
 * value containing `</script>` closes the block and whatever follows is markup.
 * Two of the values on this page come from a council administrator rather than
 * from this code — the gateway's publishable key and its endpoint — and an
 * administrator is a person who can paste the wrong thing into a box.
 *
 * The page also carries a strict `script-src` with a per-response nonce, so an
 * injected `<script>` would not run. Both, because the nonce is one line in a
 * header and this is one line here, and a page that depends on exactly one of
 * them is a page that breaks badly the day somebody edits the other.
 *
 * U+2028 and U+2029 are line terminators in JavaScript and not in JSON, so a
 * string containing one parses as JSON and is a syntax error in a script block.
 */
function jsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

const CSS =
  'body{font:16px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;margin:0;padding:20px;color:#1f2937;background:#fff}'
  + 'main{max-width:30rem;margin:0 auto}h1{font-size:18px;margin:0 0 6px}p{margin:0 0 10px}'
  + '.muted{color:#6b7280;font-size:13px}'
  + '.notice{background:#fffaf0;border:1px solid #e6b800;border-radius:6px;padding:8px 10px;font-size:13px}'
  + '.err{background:#fef2f2;border:1px solid #dc2626;color:#991b1b;border-radius:6px;padding:8px 10px;font-size:14px;margin-bottom:10px}'
  + '@media(prefers-color-scheme:dark){body{background:#14171a;color:#e5e7eb}.muted{color:#9aa3af}}';

const PAY_CSS =
  '.amount{font-size:26px;font-weight:700;margin:0 0 4px}'
  + '.card{min-height:88px;margin:12px 0}'
  + 'button{width:100%;padding:12px 16px;font-size:16px;font-weight:600;color:#fff;background:#4c1d95;'
  + 'border:0;border-radius:8px;cursor:pointer}button[disabled]{opacity:.55;cursor:default}';

/*
 * The frame's own script, as one string so it can carry the per-response nonce.
 *
 * Deliberately small and deliberately dull. It draws the bank's card frame, asks
 * the bank for a token, posts that token back here, and tells the parent page
 * what happened. It holds no credential, makes exactly one request, and never
 * sees a card number.
 *
 * Two things in it are load-bearing rather than tidy:
 *
 *   • EVERY postMessage goes to CFG.parent, never to '*'. A message to '*' from
 *     inside a frame is readable by whatever framed it.
 *   • THE PAY BUTTON DISABLES ITSELF AND STAYS DISABLED. The server cannot be
 *     made to charge twice — the request ledger's claim is what guarantees that —
 *     but a button that can be pressed again invites a resident to try, and
 *     "nothing happened" is a worse experience than a disabled button even when
 *     the money is safe.
 */
const PAY_JS = `
window.__lgerpStart = function (CFG) {
  var btn = document.getElementById('pay');
  var errBox = document.getElementById('err');
  var frame = null, done = false;

  function tell(status, extra) {
    var msg = { source: 'lgerp-payment', status: status, reference: CFG.reference, amount: CFG.amount };
    for (var k in (extra || {})) msg[k] = extra[k];
    try { parent.postMessage(msg, CFG.parent); } catch (e) {}
  }
  function sizeParent() {
    try {
      parent.postMessage({ source: 'lgerp-payment', status: 'resize', reference: CFG.reference,
        height: Math.ceil(document.documentElement.scrollHeight) }, CFG.parent);
    } catch (e) {}
  }
  function fail(text) {
    errBox.textContent = text;
    errBox.hidden = false;
    sizeParent();
  }
  function finish(status, text, extra) {
    done = true;
    btn.disabled = true;
    btn.textContent = status === 'paid' ? 'Paid' : status === 'pending' ? 'Being processed' : 'Not completed';
    if (text) fail(text);
    tell(status, extra);
  }

  function send(body) {
    btn.disabled = true;
    btn.textContent = 'Working...';
    fetch(CFG.completeUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'omit',
      body: JSON.stringify(body),
    }).then(function (r) { return r.json().catch(function () { return null; }); })
      .then(function (out) {
        if (!out) { btn.disabled = false; btn.textContent = 'Pay'; return fail('We could not confirm that payment. Please contact the council before trying again.'); }
        if (out.approved) return finish('paid', null, { receiptNumber: out.receiptNumber || null, councilReference: out.councilReference || null });
        if (out.pending) return finish('pending', out.message || null);
        /* A decline is the one failure the person can act on, so the button comes
           back. Everything else leaves it disabled, because a payment whose
           outcome we do not know must not be retried from here. */
        btn.disabled = false;
        btn.textContent = 'Try again';
        fail(out.message || 'The payment was not accepted.');
        tell('declined', { message: out.message || null });
      })
      .catch(function () {
        btn.disabled = true;
        btn.textContent = 'Not confirmed';
        fail('We could not reach the council to confirm that payment. Do not pay again - contact the council and quote your reference.');
        tell('unknown');
      });
  }

  if (CFG.capture === 'hosted-fields' && window.payway) {
    window.payway.createCreditCardFrame({
      publishableApiKey: CFG.publishableKey,
      tokenMode: 'callback',
      onValid: function () { errBox.hidden = true; sizeParent(); },
      onInvalid: function () { sizeParent(); },
    }, function (err, f) {
      if (err) { btn.disabled = true; return fail('The card form could not be loaded. Please contact the council to pay another way.'); }
      frame = f;
      sizeParent();
    });
    btn.addEventListener('click', function () {
      if (done || !frame) return;
      errBox.hidden = true;
      frame.getToken(function (err, data) {
        if (err || !data || !data.singleUseTokenId) {
          return fail((err && err.message) || 'Please check the card details and try again.');
        }
        send({ singleUseToken: data.singleUseTokenId });
      });
    });
  } else if (CFG.capture === 'hosted-fields') {
    btn.disabled = true;
    fail('The card form could not be loaded. Please contact the council to pay another way.');
  } else {
    btn.addEventListener('click', function () { if (!done) send({}); });
  }

  window.addEventListener('resize', sizeParent);
  sizeParent();
  tell('ready');
};
`;
