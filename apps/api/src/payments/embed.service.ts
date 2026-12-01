import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { TenantService } from '../database/tenant.service';
import { secrets, SECRET } from '../identity/secret-store';
import { GatewayService } from './gateway.service';
import { PaymentsService } from './payments.service';
import type { CapturePlan, GatewayRequest } from './gateway.types';

import { round2 } from '../common/money';
/* =============================================================================
 * embed.service.ts — one payment, on somebody else's page.
 *
 * =============================================================================
 * THE DANGEROUS READING OF THE REQUEST, AND WHY THIS IS NOT IT
 * =============================================================================
 * "Let the council's website reach this system through an iframe" has an obvious
 * implementation and it would be the worst change ever made to this product:
 * relax `frame-ancestors` and let the council's pages frame the application.
 *
 * That API answers every response with `frame-ancestors 'none'` and
 * `X-Frame-Options: DENY`, and those two headers are what stop a page the
 * council does not control from framing the STAFF application, or the resident
 * portal, and driving it with the signed-in person's own session. In an ERP that
 * means clicks the officer did not make landing in the rates ledger.
 *
 * None of that changes. What this adds is a separate surface that:
 *
 *   • can do ONE thing — take one payment, of one amount, that the council's own
 *     server already described;
 *   • READS NOTHING. Not a balance, not a name, not an assessment. The council's
 *     server states the amount and the description when it creates the request,
 *     and the frame shows back only what it was given. A surface that reads
 *     nothing cannot show one resident another resident's information, which is
 *     this product's central rule satisfied by construction rather than by a
 *     check somebody has to remember;
 *   • CARRIES NO SESSION. No cookie, no bearer token. A cross-site frame can
 *     only carry a cookie as SameSite=None, which browsers are busy blocking,
 *     and a frame that carried a session would be a request-forgery surface. It
 *     is authorised by a token that identifies one payment and grants nothing
 *     else, so there is nothing for a forged request to forge;
 *   • is framable by exactly ONE origin, named per payment by the council's own
 *     server out of a list an administrator registered. Not an allowlist
 *     evaluated per response, and never a wildcard.
 *
 * =============================================================================
 * ONE ORIGIN PER PAYMENT IS THE KEY DECISION
 * =============================================================================
 * It means `frame-ancestors` on an embed response names one origin, so even
 * another of the council's own sites cannot frame that payment. And it means the
 * message sent back to the parent page when the payment finishes is addressed to
 * one exact origin rather than to `*` — a postMessage to `*` from inside a frame
 * is readable by whatever framed it, and whatever framed it is the thing an
 * attacker controls.
 *
 * It also removes the moment where code has to work out which of several allowed
 * origins it is talking to, which is where this sort of thing goes wrong.
 * ===========================================================================*/

const TOKEN_BYTES = 32;

export interface EmbedRequestInput {
  /** The origin that will frame this payment. Must be one the council registered. */
  parentOrigin: string;
  amount: number;
  /** What the resident is told they are paying for. The council's own words. */
  description: string;
  /** The council's own reference, for its receipting. Reaches the bank narrative. */
  reference?: string | null;
  /** Which gateway, when the council has more than one configured. */
  gateway?: string | null;
  /**
   * An AR invoice this payment settles, when the council's server knows one.
   *
   * Validated here, server to server, and never echoed to the browser: the frame
   * is told the amount and the description its caller supplied and nothing else.
   * Checking it is not the same as disclosing it.
   */
  arInvoiceId?: string | null;
}

@Injectable()
export class EmbedService {
  private readonly log = new Logger('PaymentEmbed');
  constructor(
    private readonly tenant: TenantService,
    private readonly gateway: GatewayService,
    private readonly payments: PaymentsService,
  ) {}

  // ---- configuration --------------------------------------------------------

  /**
   * The council's embed settings, for the administration screen.
   *
   * `api_key` IS NOT IN THIS QUERY, the same way the gateway credential is not in
   * `listGateways`. Not selecting a secret is the version of "do not return it"
   * that a later edit cannot undo.
   */
  async getConfig(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT enabled, allowed_origins AS "allowedOrigins", token_ttl_seconds AS "tokenTtlSeconds",
              channel_label AS "channelLabel",
              api_key IS NOT NULL AND api_key <> '' AS "hasApiKey"
         FROM property.payment_embed_config WHERE id = 1`);
    return rows[0] || { enabled: false, allowedOrigins: [], tokenTtlSeconds: 900, channelLabel: 'Council website', hasApiKey: false };
  }

  /**
   * An origin, normalised, or a refusal saying why.
   *
   * Every rejection here is a thing somebody will type. A path means they pasted
   * a page URL instead of an origin; a wildcard means they want "any of our
   * sites" and have to be told that is not on offer; plain http means they are
   * about to put a payment frame on a page an attacker can rewrite in transit.
   */
  private normaliseOrigin(raw: string): string {
    const value = String(raw || '').trim();
    if (!value) throw new BadRequestException('Enter the address of the council website that will show the payment form.');
    if (value === '*' || value.includes('*')) {
      throw new BadRequestException(
        'A wildcard cannot be used here. Every site that will show the payment form has to be listed in full, because this is the only thing that stops any other page framing a payment.');
    }
    let u: URL;
    try { u = new URL(value); } catch { throw new BadRequestException(`"${value}" is not a web address. Use the form https://www.yourcouncil.nsw.gov.au`); }
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1'))) {
      throw new BadRequestException(
        'The council website has to be https. A payment form on a plain http page can be rewritten by anybody on the network between the resident and the council.');
    }
    if (u.username || u.password) throw new BadRequestException('The address cannot carry a username or a password.');
    if ((u.pathname && u.pathname !== '/') || u.search || u.hash) {
      throw new BadRequestException(
        `Enter the site's address only, not a page on it: "${u.protocol}//${u.host}" rather than "${value}".`);
    }
    /* `URL.origin` is the normalised form the browser itself will send in the
       Origin header and compare `frame-ancestors` against, so it is what gets
       stored. Normalising by hand would eventually disagree with the browser,
       and a frame-ancestors value that disagrees with the browser is a payment
       form that does not load for reasons nobody can see. */
    return u.origin;
  }

  async saveConfig(council: string, userId: string | null, dto: any) {
    const origins: string[] = Array.isArray(dto?.allowedOrigins)
      ? dto.allowedOrigins
      : String(dto?.allowedOrigins || '').split(/[\s,]+/);
    const normalised = [...new Set(origins.map((o) => String(o).trim()).filter(Boolean).map((o) => this.normaliseOrigin(o)))];
    if (dto?.enabled && !normalised.length) {
      throw new BadRequestException('Add at least one council website address before switching this on. With no addresses, no page is allowed to show a payment form, so it would do nothing.');
    }
    const ttl = Math.max(120, Math.min(Number(dto?.tokenTtlSeconds) || 900, 3600));

    /* A new key is minted here and shown to the administrator ONCE, which is the
       only moment it exists outside the vault. There is deliberately no way to
       read it back: a key that can be read back is a key that leaks out of a
       screenshot, a support ticket or a browser cache, and the cost of losing it
       is pressing a button. */
    let newKey: string | null = null;
    let sealed: string | null = null;
    if (dto?.rotateApiKey) {
      newKey = randomBytes(24).toString('base64url');
      sealed = await secrets.seal(this.tenant, council, SECRET.paymentEmbedApiKey(council), newKey);
    }

    await this.tenant.withUser(council, userId, async (c) => {
      await c.query(
        `UPDATE property.payment_embed_config
            SET enabled=$1, allowed_origins=$2::text[], token_ttl_seconds=$3,
                channel_label=COALESCE($4, channel_label),
                api_key = COALESCE($5, api_key)
          WHERE id = 1`,
        [!!dto?.enabled, normalised, ttl, dto?.channelLabel || null, sealed]);
    });
    this.log.log(`${council}: embedded payments ${dto?.enabled ? 'enabled' : 'disabled'} for ${normalised.length} origin(s)${newKey ? ', with a new API key' : ''}.`);
    return { ...(await this.getConfig(council)), apiKey: newKey };
  }

  // ---- the server-to-server door -------------------------------------------

  /**
   * Is this the council's own web server?
   *
   * Compared in constant time against the sealed key. A plain `===` on a secret
   * leaks its length and, in principle, its prefix, through how long the
   * comparison takes. That is a long way from a practical attack on an API key
   * over a network, and it costs four lines to not have the argument.
   */
  private async checkApiKey(council: string, presented: string | undefined): Promise<void> {
    const offered = String(presented || '');
    if (!offered) throw new ForbiddenException('This request needs the council\'s embedded-payments key.');
    const rows = await this.tenant.query<any>(council,
      `SELECT api_key, enabled FROM property.payment_embed_config WHERE id = 1`);
    const row = rows[0];
    if (!row?.enabled) throw new ForbiddenException('Embedded payments are switched off for this council.');
    const stored = await secrets.readOrNull(this.tenant, council, SECRET.paymentEmbedApiKey(council), row.api_key);
    if (!stored) throw new ForbiddenException('Embedded payments have no key set for this council.');
    const a = Buffer.from(offered, 'utf8');
    const b = Buffer.from(stored, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      this.log.warn(`${council}: an embedded-payment request arrived with the wrong key.`);
      throw new ForbiddenException('That embedded-payments key is not right.');
    }
  }

  private hash(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  /**
   * The council's own web server asks for a payment form.
   *
   * Everything the frame will ever know arrives in this call. That is the whole
   * design: the frame is a renderer for what its caller already knew, so there
   * is no lookup in it to abuse.
   */
  async createRequest(council: string, apiKey: string | undefined, input: EmbedRequestInput, fromIp: string) {
    await this.checkApiKey(council, apiKey);
    const cfg = await this.getConfig(council);

    /* The parent origin is checked against the registered list by exact match on
       the browser's own normalised form. Not a prefix test, not a suffix test:
       `https://www.council.nsw.gov.au.attacker.example` ends with the council's
       domain, and a suffix test is how that becomes an allowed origin. */
    const parent = this.normaliseOrigin(input.parentOrigin);
    if (!(cfg.allowedOrigins || []).includes(parent)) {
      this.log.warn(`${council}: an embedded payment was asked for on behalf of ${parent}, which is not a registered site. Refused.`);
      throw new ForbiddenException(
        `${parent} is not one of this council's registered payment sites. An administrator can add it under Administration, Payment gateways.`);
    }

    const amount = round2(Number(input.amount));
    if (!(amount > 0)) throw new BadRequestException('Enter the amount to be paid.');
    const description = String(input.description || '').trim().slice(0, 200);
    if (!description) throw new BadRequestException('Say what the payment is for. It is shown to the person paying.');

    /* The invoice is checked HERE, server to server, and never echoed back. A
       request that names an invoice which does not exist, is cancelled or is
       already paid is refused now rather than taking money that cannot be
       allocated. Checking is not disclosing: the caller is the council's own
       server and already knows. */
    let arInvoiceId: string | null = null;
    if (input.arInvoiceId) {
      const inv = (await this.tenant.query<any>(council,
        `SELECT id, balance, status FROM property.ar_invoice WHERE id = $1`, [input.arInvoiceId]))[0];
      if (!inv) throw new NotFoundException('That invoice does not exist.');
      if (inv.status === 'cancelled') throw new BadRequestException('That invoice is cancelled and cannot take a payment.');
      if (round2(Number(inv.balance)) <= 0) throw new BadRequestException('That invoice is already paid in full.');
      arInvoiceId = inv.id;
    }

    const surcharge = await this.gateway.surchargeFor(council, input.gateway || null, amount);
    const req = await this.gateway.openRequest(council, {
      gatewayCode: input.gateway || null,
      purpose: 'embed',
      amount,
      surchargeAmount: surcharge,
      callerReference: input.reference || null,
      crn: input.reference || null,
      moduleCode: 'embed',
      sourceRecordId: arInvoiceId,
      ttlSeconds: cfg.tokenTtlSeconds,
    });

    /* Thirty-two bytes. The token is the ONLY thing standing between a stranger
       and this payment form, it travels in a URL through the council's web
       server and into browser history, and it is worth nothing afterwards. Its
       HASH is what is stored: a council's database gets backed up, and these are
       short-lived rather than instantaneous. */
    const token = randomBytes(TOKEN_BYTES).toString('base64url');
    await this.tenant.query(council,
      `UPDATE property.gateway_request
          SET embed_token_hash=$2, embed_parent_origin=$3, embed_description=$4, embed_created_from=$5
        WHERE id=$1`,
      [req.id, this.hash(token), parent, description, fromIp]);

    return {
      reference: req.reference,
      token,
      amount: req.amount,
      surchargeAmount: req.surchargeAmount,
      chargeAmount: round2(req.amount + req.surchargeAmount),
      expiresAt: req.expiresAt,
      /* The path only. The council's server knows its own public address, and a
         URL built here from a Host header would be a URL an attacker could
         influence. */
      embedPath: `/api/payments/embed/${encodeURIComponent(council)}/${encodeURIComponent(token)}`,
    };
  }

  // ---- the frame ------------------------------------------------------------

  /**
   * Resolve an embed token to the payment it is for.
   *
   * Looked up BY HASH, so the stored value cannot be replayed from a backup and
   * the lookup is an index probe on a fixed-width value rather than a string
   * comparison over a secret.
   */
  async resolve(council: string, token: string): Promise<{
    request: GatewayRequest; parentOrigin: string; description: string; expired: boolean; settled: boolean;
  } | null> {
    if (!token || token.length < 20 || token.length > 128 || !/^[A-Za-z0-9_-]+$/.test(token)) return null;
    const rows = await this.tenant.query<any>(council,
      `SELECT id, gateway_code AS "gatewayCode", reference, caller_reference AS "callerReference", purpose,
              amount, surcharge_amount AS "surchargeAmount", currency, crn,
              idempotency_key AS "idempotencyKey", status, expires_at AS "expiresAt",
              expires_at < now() AS expired,
              embed_parent_origin AS "parentOrigin", embed_description AS "description"
         FROM property.gateway_request
        WHERE embed_token_hash = $1`, [this.hash(token)]);
    const r = rows[0];
    if (!r) return null;
    return {
      request: {
        id: r.id, gatewayCode: r.gatewayCode, reference: r.reference, callerReference: r.callerReference,
        purpose: r.purpose, amount: Number(r.amount), surchargeAmount: Number(r.surchargeAmount),
        currency: r.currency, crn: r.crn, idempotencyKey: r.idempotencyKey, status: r.status,
        expiresAt: new Date(r.expiresAt).toISOString(),
      },
      parentOrigin: r.parentOrigin,
      description: r.description || 'Payment to the council',
      expired: !!r.expired,
      settled: ['approved', 'declined', 'reconciled', 'abandoned'].includes(r.status),
    };
  }

  /** Record that the frame was actually opened, so a request created and never
   *  used is distinguishable from one somebody opened and walked away from. */
  async markOpened(council: string, requestId: string): Promise<void> {
    await this.tenant.query(council,
      `UPDATE property.gateway_request SET embed_opened_at = COALESCE(embed_opened_at, now()) WHERE id=$1`, [requestId])
      .catch(() => undefined);
  }

  /** What the browser needs in order to capture a card for this payment. */
  capturePlan(council: string, request: GatewayRequest): Promise<CapturePlan> {
    return this.gateway.prepareCapture(council, request);
  }

  /**
   * Take the payment, and put the money where the council said it goes.
   *
   * The gateway call and the receipt are two separate concerns and they are kept
   * that way: `completeRequest` is the only thing that talks to a bank and it is
   * claim-protected, so the receipting below cannot cause a second charge even if
   * it fails and the resident tries again.
   */
  async complete(council: string, token: string, evidence: any, fromIp: string) {
    const found = await this.resolve(council, token);
    if (!found) throw new NotFoundException('That payment could not be found.');
    const { request } = found;

    const result = await this.gateway.completeRequest(council, request, {
      singleUseToken: evidence?.singleUseToken || evidence?.singleUseTokenId || undefined,
      bankResult: evidence?.bankResult || undefined,
      /* No `card` branch, deliberately. A card number is never accepted on this
         surface, whatever the gateway: a council's own staff screen can make the
         wide-PCI-scope choice knowingly, and a frame on a public web page cannot
         make it on the council's behalf. */
      customerIpAddress: fromIp,
    });

    let receiptNumber: string | null = null;
    if (result.approved) {
      /*
       * THE SECOND CLAIM, and it is not the same as the first.
       *
       * `completeRequest` above cannot charge twice: a repeated completion loses
       * the gateway claim and is handed the winner's result. But the result it is
       * handed is an APPROVED one, so carrying straight on to receipt it would
       * write a SECOND receipt for one payment — the register would disagree with
       * the bank by the amount of the payment, and the first anybody would know
       * is a reconciliation that will not balance.
       *
       * So the right to receipt is claimed the same way the right to charge is:
       * one conditional update, one winner. The loser reads back what the winner
       * recorded.
       */
      const claimed = await this.tenant.query<any>(council,
        `UPDATE property.gateway_request SET receipted_at = now()
          WHERE id = $1 AND receipted_at IS NULL RETURNING id`, [request.id]);
      if (claimed.length) {
        try {
          const receipt = await this.receipt(council, found, result);
          receiptNumber = receipt?.councilReceipt || null;
          await this.tenant.query(council,
            `UPDATE property.gateway_request SET payment_transaction_id = $2 WHERE id = $1`,
            [request.id, receipt?.id || null]).catch(() => undefined);
        } catch (e: any) {
          /* THE MONEY HAS ALREADY MOVED. Whatever happens here, the resident must
             not be told their payment failed and must not be invited to try
             again. The claim is released so a retry can receipt it rather than
             the row looking permanently done, the ledger keeps the bank's own
             references, and the council's unanswered list and the log both name
             it. Saying so out loud beats a 500 that looks like a declined card. */
          await this.tenant.query(council,
            `UPDATE property.gateway_request SET receipted_at = NULL WHERE id = $1`, [request.id]).catch(() => undefined);
          this.log.error(
            `${council}: payment ${request.reference} was APPROVED by the bank and could not be receipted: ${e?.message || e}. `
            + 'Receipt it by hand against that reference.');
        }
      } else {
        const prior = await this.tenant.query<any>(council,
          `SELECT t.council_receipt AS "councilReceipt"
             FROM property.gateway_request r
             JOIN property.payment_transaction t ON t.id = r.payment_transaction_id
            WHERE r.id = $1`, [request.id]).catch(() => []);
        receiptNumber = prior[0]?.councilReceipt || null;
      }
    }

    return {
      approved: result.approved,
      pending: !!result.pending,
      reference: request.reference,
      councilReference: request.callerReference || null,
      receiptNumber: receiptNumber || result.bankReceipt || null,
      amount: round2(request.amount + request.surchargeAmount),
      /* The bank's own wording for a decline, which is what a cardholder needs
         ("insufficient funds" tells them something; "declined" does not), and
         nothing about the council's own records. */
      message: result.approved
        ? 'Payment received.'
        : result.pending
          ? 'The bank has not finished with this payment. Please do not pay again.'
          : result.responseText || 'The payment was not accepted.',
      cardType: result.cardType || null,
      cardLast4: result.cardLast4 || null,
    };
  }

  /**
   * Put the money in the register.
   *
   * Two routes, both of them existing and tested ones rather than a third
   * written for this surface:
   *
   *   • an AR invoice named by the council's server settles through the AR
   *     sub-ledger, so the invoice is written down and the money posts Dr Bank /
   *     Cr Debtors, exactly as a counter card payment on that invoice does;
   *   • anything else is an ad-hoc receipt carrying the council's own
   *     description, which posts Dr Bank / Cr the default fee revenue account.
   *
   * RATES ARE DELIBERATELY NOT HERE. A rates receipt posts to the rates ledger
   * and is picked up by the rates GL posting run, and routing an anonymous
   * website payment into a ratepayer's account needs the same care the resident
   * app's path got rather than being added in the same change as a new public
   * surface. A council taking rates this way allocates the receipt, and that is
   * said plainly rather than half-built.
   */
  private async receipt(council: string, found: { request: GatewayRequest; description: string }, result: any) {
    const { request, description } = found;
    const cfg = await this.getConfig(council);
    const common = {
      amount: request.amount,
      surchargeAmount: request.surchargeAmount,
      method: 'card',
      gateway: result.gatewayCode,
      bankReceipt: result.bankReceipt,
      bankTransNo: result.bankTransNo,
      authCode: result.authCode,
      cardType: result.cardType,
      cardLast4: /^[0-9]{4}$/.test(String(result.cardLast4 || '')) ? result.cardLast4 : null,
      responseCode: result.responseCode,
      responseText: result.responseText,
      regarding: request.callerReference || null,
      notes: `Paid on the ${cfg.channelLabel}`,
      status: 'approved',
    };
    const arInvoiceId = await this.arInvoiceFor(council, request);
    return this.payments.takePayment(council, null, {
      ...common, paymentFor: description, ...(arInvoiceId ? { arInvoiceId } : {}),
    });
  }

  private async arInvoiceFor(council: string, request: GatewayRequest): Promise<string | null> {
    const rows = await this.tenant.query<any>(council,
      `SELECT source_record_id AS id FROM property.gateway_request WHERE id = $1 AND module_code = 'embed'`, [request.id]);
    return rows[0]?.id || null;
  }
}
