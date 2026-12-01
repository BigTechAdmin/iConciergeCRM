import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import { TenantService } from '../database/tenant.service';
import { outboundGateFor, recordWithheld } from '../common/outbound-guard';
import { GatewayRegistry, describeGateway } from './gateway.registry';
import { round2 } from '../common/money';
import type {
  CaptureEvidence, CapturePlan, CardAuthResult, GatewayRequest, GatewayRequestStatus,
  GatewayVerification, ResolvedGateway,
} from './gateway.types';

export type { CardAuthResult, CapturePlan, CaptureEvidence, GatewayRequest } from './gateway.types';

/** What the counter, rates, permits, venue hire and planning hand us to
 *  authorise a card. The PAN and CVN are used only to reach the bank — they are
 *  never persisted or logged. Unchanged from the single-gateway build, because
 *  five call sites depend on it and introducing two banks is not the change in
 *  which to also move all five. */
export interface CardAuthRequest {
  gatewayCode?: string;
  /** Dollars, INCLUDING any surcharge the caller has already worked out. */
  amount: number;
  /** Empty when the council's gateway takes the card on the bank's own page (BR-14). */
  cardNumber?: string;
  /**
   * HOSTED CARD ENTRY (BR-14). When the council's gateway takes the card on
   * the bank's own page, a payment is two calls to the SAME route:
   *   1. `hosted: true` and no card. The amount is worked out exactly as for a
   *      card, a request is opened for it, and the answer is a 409 carrying the
   *      bank's page. Nothing is posted.
   *   2. `hostedReference`, once the bank's page is done. The request must be
   *      for this same purpose and this same amount, approved, and not used
   *      before; then it is used, and the route posts exactly as it would have
   *      after a card authorisation.
   */
  hosted?: boolean;
  hostedReference?: string;
  cvn?: string;
  expiryMonth?: string | number;
  expiryYear?: string | number;
  cardHolder?: string;
  crn?: string;
  reference?: string;
  currency?: string;
  /** Which part of the product is asking, for the request ledger. */
  purpose?: string;
  customerId?: string | null;
  /** The cardholder's own IP, when a cardholder typed the card themselves.
   *  Deliberately absent for a payment keyed by staff at the counter. */
  customerIpAddress?: string;
}

/** What `openRequest` needs in order to write down an intention to take money. */
export interface OpenRequestInput {
  gatewayCode?: string | null;
  purpose: string;
  amount: number;
  surchargeAmount?: number;
  currency?: string;
  crn?: string | null;
  callerReference?: string | null;
  moduleCode?: string | null;
  sourceRecordId?: string | null;
  customerId?: string | null;
  userId?: string | null;
  /** What the payment is for, as the bank reconciliation reads it (RATES, a fee
   *  code such as DOG-REG). Worked out from the module when not given. */
  paymentType?: string | null;
  /** How long the request stays usable. Short by default: a payment form left
   *  open overnight should fail honestly rather than charge yesterday's amount. */
  ttlSeconds?: number;
}

const DEFAULT_TTL_SECONDS = 20 * 60;

/**
 * Payment gateways.
 *
 * =============================================================================
 * WHAT THIS CLASS IS AND IS NOT
 * =============================================================================
 * It is NOT a gateway. It knows nothing about any bank's wire format — that
 * lives in one adapter per gateway, written against that bank's own published
 * reference. What this class owns is everything that is true of all of them:
 *
 *   • THE LEDGER. One row per attempt, written before the bank is asked. See
 *     migration 0307 for why that row is the thing that makes the money safe.
 *
 *   • THE CLAIM. Only one caller may hand a given request to a bank, enforced by
 *     a conditional update rather than by the callers being careful.
 *
 *   • THE SIMULATOR. A gateway in simulator mode never reaches a bank, and the
 *     simulator is the same for all of them, because what a council is testing
 *     with it is the receipting, the allocation and the ledger behind the
 *     payment, not the bank's dialect.
 *
 *   • THE TEST-ENVIRONMENT BLOCK. A test environment restored from production
 *     carries the council's REAL merchant credential, and must not be able to
 *     take real money with it.
 *
 *   • PRE-FLIGHT CARD CHECKS, on the one capture model where a card arrives
 *     here at all. A card that fails its own checksum has not been declined by
 *     anybody and should not be sent to a bank to be told so.
 * ===========================================================================*/
@Injectable()
export class GatewayService {
  private readonly log = new Logger('GatewayService');
  constructor(private readonly tenant: TenantService, private readonly registry: GatewayRegistry) {}

  // ---- helpers --------------------------------------------------------------
  private onlyDigits(s: any): string { return String(s ?? '').replace(/\D/g, ''); }

  /** Brand from the PAN's issuer range. */
  cardType(pan: string): string {
    const n = this.onlyDigits(pan);
    if (/^4/.test(n)) return 'Visa';
    if (/^(5[1-5]|2[2-7])/.test(n)) return 'Mastercard';
    if (/^3[47]/.test(n)) return 'Amex';
    if (/^3(0[0-5]|[68])/.test(n)) return 'Diners';
    return 'Card';
  }

  /** Luhn checksum — a basic sanity check before we bother the bank. */
  private luhnOk(pan: string): boolean {
    const n = this.onlyDigits(pan);
    if (n.length < 12) return false;
    let sum = 0, alt = false;
    for (let i = n.length - 1; i >= 0; i--) {
      let d = n.charCodeAt(i) - 48;
      if (alt) { d *= 2; if (d > 9) d -= 9; }
      sum += d; alt = !alt;
    }
    return sum % 10 === 0;
  }

  /** Classify a card expiry: is the month/year well-formed, and if so is it past? */
  private checkExpiry(mm?: string | number, yy?: string | number): { invalid: boolean; expired: boolean } {
    const m = Number(this.onlyDigits(mm));
    let y = Number(this.onlyDigits(yy));
    if (!m || m < 1 || m > 12 || !this.onlyDigits(yy)) return { invalid: true, expired: false };
    if (y < 100) y += 2000;
    const now = new Date();
    const exp = new Date(y, m, 0, 23, 59, 59); // last day of the expiry month
    return { invalid: false, expired: exp.getTime() < now.getTime() };
  }

  /**
   * The checks that can be made without a bank: is this a card number at all,
   * and has it expired.
   *
   * Extracted because it was originally only on the `authoriseCard` path, and
   * writing the test for the request-based path found that out: a card number
   * that failed its own checksum went straight past these and was APPROVED by
   * the simulator. Harmless in simulator mode and not harmless at all in live
   * mode, where the bank would decline it and the council would have spent a
   * transaction finding out something arithmetic could have told it.
   *
   * It is the general lesson about adding a second path to a feature. The checks
   * were not missing from the design; they were attached to one route into it,
   * which looks identical until there are two routes.
   *
   * Returns a finished result when the card is refused, or null to carry on.
   * A refusal here has NOT been declined by anybody, which is why it never
   * reaches a bank and never claims a ledger row.
   */
  private preflightCard(ev: CaptureEvidence, base: any): CardAuthResult | null {
    const pan = this.onlyDigits(ev.card?.cardNumber);
    if (!pan) return null;   // a token, or a bank result: nothing here to check
    const refuse = (responseCode: string, responseText: string): CardAuthResult => ({
      ...base, approved: false, pending: false, responseCode, responseText,
      authCode: null, bankReceipt: null, bankTransNo: null, settlementDate: null,
    });
    if (pan.length < 12 || !this.luhnOk(pan)) {
      return refuse('INVALID_CARD', 'Invalid card number — please check and re-enter it.');
    }
    const exp = this.checkExpiry(ev.card?.expiryMonth, ev.card?.expiryYear);
    if (exp.invalid) return refuse('INVALID_EXPIRY', 'Invalid expiry date — enter the month (01–12) and year.');
    if (exp.expired) return refuse('EXPIRED_CARD', 'The card has expired.');
    return null;
  }

  /** The published BPOINT/CommBank test card numbers, accepted in simulator mode
   *  so a full end-to-end test can be run without a live merchant account. */
  static readonly TEST_CARDS: Record<string, string> = {
    '4987654321098769': 'Visa',
    '4111111111111111': 'Visa',
    '5123456789012346': 'Mastercard',
    '5555555555554444': 'Mastercard',
    '345678901234564': 'Amex',
    '376000000000006': 'Amex',
    '30123456789019': 'Diners',
  };

  /**
   * Load a gateway row. The credential comes back decrypted, so the result of
   * this must never be returned to a caller — `PaymentsService.listGateways`
   * builds the settings screen's answer from its own query that does not select
   * the column at all.
   */
  resolveGateway(council: string, code?: string): Promise<ResolvedGateway | null> {
    return this.registry.resolve(council, code);
  }

  /** The catalogue, for the settings screen and the onboarding wizard. */
  catalogue() { return this.registry.catalogue(); }

  /**
   * TEST THE CONNECTION TO ONE GATEWAY.
   *
   * The question an administrator has the moment they have typed a password
   * they can never read back, and one this product could not answer: until
   * now the only way to find out whether a gateway was configured correctly
   * was for a resident to try to pay. A typo in a merchant number was
   * discovered by a resident, at the till, with a card in their hand.
   *
   * No card is sent and no money moves. The gateway's own `verify` signs in,
   * reads nothing of consequence, and reports what the bank said.
   *
   * ---- THE TWO THINGS THAT STOP IT, SAID SEPARATELY ----------------------
   * A council that presses this and gets nothing deserves to be told WHICH of
   * the two applies, because they have completely different fixes:
   *
   *   • the gateway is in SIMULATOR mode, so there is no bank to contact. The
   *     credentials are stored and will be used the moment it goes live.
   *   • this install is not a PRODUCTION one, and outside production this
   *     product refuses to open a connection to a payment gateway at all.
   *     That is the guard that stops a test copy of a council's database
   *     charging real cards, and it is working as designed.
   */
  async verifyGateway(council: string, code: string): Promise<GatewayVerification & { gatewayCode: string; mode: string; name: string }> {
    const cfg = await this.registry.resolve(council, code);
    if (!cfg) throw new NotFoundException(`There is no ${code} gateway configured for this council.`);
    const adapter = this.registry.adapterFor(cfg.code);
    const head = { gatewayCode: cfg.code, mode: cfg.mode, name: cfg.name };
    if (!adapter?.verify) {
      return {
        ...head,
        state: 'unsupported' as const,
        detail: `${cfg.name} cannot be tested without a card, so there is nothing this would prove about it.`,
      };
    }
    if (cfg.mode !== 'live') {
      return {
        ...head,
        state: 'unsupported' as const,
        detail:
          `${cfg.name} is in simulator mode, so there is no bank to contact: a payment is answered by this system and `
          + 'no card leaves it. Its credentials are stored and will be used the moment it is switched to live. Switch '
          + 'it to live and test again when the council is ready to take real cards.',
      };
    }
    /* ---- THE SAME GUARD THE PAYMENT ITSELF MEETS -----------------------
     * Checked here so a council is told why rather than reading a socket error
     * out of a log. Two things about it were wrong when this was written, and
     * both made the button lie in exactly the way that matters:
     *
     *   • the CHANNEL was `payment`, which this product has never had. The
     *     guard names channels it does not recognise, so a test install got
     *     "an outbound message on the unrecognised channel payment" instead of
     *     the sentence about payment gateways. The real payment uses
     *     `payment-gateway`, and a test that checks a different gate from the
     *     thing it is testing is worse than no test.
     *   • it used the SYNCHRONOUS gate, which checks the process only. The
     *     payment itself uses the async one, which also reads the database's
     *     own environment stamp — so a council restored from a production
     *     backup onto a test database could be told the connection was fine
     *     and still have every payment withheld. */
    const gate = await outboundGateFor(council, 'payment-gateway', cfg.apiUrl || null);
    if (!gate.allowed) {
      return {
        ...head,
        state: 'unsupported' as const,
        detail:
          `This install is running as the ${gate.environment} environment, and outside production this product will `
          + 'not open a connection to a payment gateway at all. That is the guard that stops a copy of a council\'s '
          + 'database charging real cards, and it is working. Nothing was sent, and the credentials stored here are '
          + 'untouched.',
      };
    }
    const out = await adapter.verify({ council, config: cfg });
    return { ...head, ...out };
  }

  /**
   * ONE REAL TRANSACTION AGAINST THE BANK'S TEST FACILITY.
   *
   * ==========================================================================
   * WHY THE CONNECTION TEST IS NOT ENOUGH
   * ==========================================================================
   * The connection test signs in and reads nothing. It proves the credential
   * and the network, which is most of what goes wrong and not all of it: it
   * says nothing about whether this product builds a request the bank will
   * accept, which is the other half and the half a council cannot check any
   * other way. Until this existed, the only way to find out was to take a real
   * payment from a real resident and see.
   *
   * So this sends a REAL transaction to the REAL bank, against the bank's TEST
   * facility, and reports the bank's own answer word for word.
   *
   * ---- THE FOUR THINGS THAT MAKE IT SAFE ---------------------------------
   *   1. TEST MODE IS FORCED ON for this one call, whatever the gateway's own
   *      setting says. A council cannot accidentally charge a card from the
   *      configuration screen.
   *   2. NOTHING IS RECORDED AS A PAYMENT. No request ledger row, no
   *      transaction, no receipt. A test that left a $1 receipt in the
   *      register would be a test that has to be explained to an auditor.
   *   3. THE AMOUNT IS CAPPED at five dollars. There is no reason for a
   *      connection test to be larger and every reason for it not to be.
   *   4. THE CARD IS NEVER STORED. It is a local variable for the length of
   *      one outbound request, exactly as a real payment's is, and what comes
   *      back carries only the card type and the last four digits.
   */
  async testTransaction(council: string, code: string, dto: any = {}): Promise<any> {
    const cfg = await this.registry.resolve(council, code);
    if (!cfg) throw new NotFoundException(`There is no ${code} gateway configured for this council.`);
    const adapter = this.registry.adapterFor(cfg.code);
    if (!adapter?.authorise) {
      throw new BadRequestException(`${cfg.name} does not authorise cards, so there is nothing to test.`);
    }
    if (cfg.mode !== 'live') {
      throw new BadRequestException(
        `${cfg.name} is in simulator mode, so this would prove nothing: a payment is answered by this system and no `
        + 'card leaves it. Switch it to live and test again. Test mode is forced on for this call, so no money can move.');
    }
    const gate = await outboundGateFor(council, 'payment-gateway', cfg.apiUrl || null);
    if (!gate.allowed) {
      throw new BadRequestException(
        `This install is running as the ${gate.environment} environment, and outside production this product will not `
        + 'open a connection to a payment gateway at all. That is the guard that stops a copy of a council\'s database '
        + 'charging real cards. Nothing was sent.');
    }
    const pan = String(dto?.cardNumber || '').replace(/\D/g, '');
    if (pan.length < 12) {
      throw new BadRequestException(
        'Enter the test card number your bank publishes for its test facility. A real card is not needed and should not be used.');
    }
    const amount = Math.min(5, Math.max(0.01, Number(dto?.amount) || 1));

    /* A REQUEST THAT IS NOT IN THE LEDGER. Shaped like one so the adapter is
       the same code path a real payment takes, and never written down, because
       this is a test rather than money. */
    const req: GatewayRequest = {
      id: randomUUID(),
      gatewayCode: cfg.code,
      reference: `TEST${randomBytes(8).toString('hex').toUpperCase()}`.slice(0, 20),
      callerReference: 'CONNECTION TEST',
      purpose: 'test',
      amount,
      surchargeAmount: 0,
      currency: String(cfg.config?.currency || 'AUD').toUpperCase(),
      crn: 'TEST',
      idempotencyKey: randomUUID(),
      status: 'authorising',
      expiresAt: new Date(Date.now() + 120_000).toISOString(),
    };
    /* TEST MODE FORCED, by handing the adapter a copy of the configuration
       rather than by changing what is stored. The council's own setting is
       untouched and the next real payment is unaffected. */
    const ctx = { council, config: { ...cfg, config: { ...(cfg.config || {}), testMode: true } } };
    const out = await adapter.authorise(ctx as any, req, {
      card: {
        cardNumber: pan,
        cvn: String(dto?.cvn || dto?.cvv || ''),
        expiryMonth: String(dto?.expiryMonth || dto?.mm || ''),
        expiryYear: String(dto?.expiryYear || dto?.yy || ''),
        cardHolder: String(dto?.cardHolder || 'Connection test').slice(0, 60),
      },
    } as any);

    return {
      gatewayCode: cfg.code,
      name: cfg.name,
      testMode: true,
      amount,
      approved: out.approved,
      pending: out.pending === true,
      responseCode: out.responseCode,
      responseText: out.responseText,
      authCode: out.authCode,
      bankReceipt: out.bankReceipt,
      cardType: out.cardType,
      cardLast4: out.cardLast4,
      /* NOT RECORDED ANYWHERE, said on the screen as well as in this comment,
         because an approved transaction that appears in no register is the one
         thing somebody would otherwise go looking for. */
      recorded: false,
    };
  }

  // ---- the request ledger ---------------------------------------------------

  /**
   * Write down an intention to take money, before any card is involved.
   *
   * The reference is generated HERE and is twenty characters of letters and
   * digits, which is the narrowest format any of the three gateways accepts
   * (PayWay's `orderNumber` is "at most 20 ascii characters"). Generating one
   * shape that fits all three beats a per-gateway reference that works until a
   * council switches banks and then silently truncates.
   *
   * Eighteen hex characters is 72 bits. That is not for uniqueness — the unique
   * index handles that — it is because this reference is quoted back by a
   * browser to complete a payment, and a guessable one would let somebody
   * complete a payment request that was not theirs.
   */
  /** The payment type the bank reconciliation reads: the caller's, else the module's, else the purpose's. */
  static paymentTypeOf(input: { paymentType?: string | null; moduleCode?: string | null; purpose?: string | null }): string {
    const raw = String(input.paymentType || input.moduleCode || input.purpose || 'PAYMENT');
    return raw.toUpperCase().replace(/[^A-Z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'PAYMENT';
  }

  async openRequest(council: string, input: OpenRequestInput): Promise<GatewayRequest> {
    const gw = await this.registry.resolve(council, input.gatewayCode);
    if (!gw) throw new BadRequestException('No payment gateway is configured.');
    if (!gw.isActive) throw new BadRequestException(`The ${gw.name} gateway is inactive.`);
    const amount = round2(Number(input.amount));
    if (!(amount > 0)) throw new BadRequestException('Enter a payment amount greater than zero.');
    const surcharge = round2(Number(input.surchargeAmount || 0));
    const reference = 'LG' + randomBytes(9).toString('hex').toUpperCase();
    const ttl = Math.max(60, Math.min(Number(input.ttlSeconds) || DEFAULT_TTL_SECONDS, 24 * 3600));
    const rows = await this.tenant.query<any>(council,
      `INSERT INTO property.gateway_request
         (gateway_code, reference, caller_reference, purpose, module_code, source_record_id, customer_id,
          amount, surcharge_amount, currency, crn, idempotency_key, status, expires_at, created_by, payment_type)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'created', now() + ($13 || ' seconds')::interval, $14, $15)
       RETURNING id, gateway_code AS "gatewayCode", reference, caller_reference AS "callerReference",
                 purpose, amount, surcharge_amount AS "surchargeAmount", currency, crn,
                 idempotency_key AS "idempotencyKey", status, expires_at AS "expiresAt", payment_type AS "paymentType"`,
      [gw.code, reference, input.callerReference || null, input.purpose, input.moduleCode || null,
       input.sourceRecordId || null, input.customerId || null, amount, surcharge,
       String(input.currency || 'AUD').toUpperCase(), input.crn || null, randomUUID(),
       String(ttl), input.userId || null, GatewayService.paymentTypeOf(input)]);
    const r = rows[0];
    return {
      id: r.id, gatewayCode: r.gatewayCode, reference: r.reference, callerReference: r.callerReference,
      purpose: r.purpose, amount: Number(r.amount), surchargeAmount: Number(r.surchargeAmount),
      currency: r.currency, crn: r.crn, idempotencyKey: r.idempotencyKey,
      status: r.status as GatewayRequestStatus, expiresAt: new Date(r.expiresAt).toISOString(), paymentType: r.paymentType || null,
    };
  }

  /** Load a request by our reference. Used to complete one a browser is holding. */
  async findRequest(council: string, reference: string): Promise<(GatewayRequest & { expired: boolean; moduleCode: string | null; sourceRecordId: string | null; customerId: string | null }) | null> {
    const rows = await this.tenant.query<any>(council,
      `SELECT id, gateway_code AS "gatewayCode", reference, caller_reference AS "callerReference", purpose,
              module_code AS "moduleCode", source_record_id AS "sourceRecordId", customer_id AS "customerId",
              amount, surcharge_amount AS "surchargeAmount", currency, crn,
              idempotency_key AS "idempotencyKey", status, expires_at AS "expiresAt", payment_type AS "paymentType",
              expires_at < now() AS expired
         FROM property.gateway_request WHERE reference = $1`, [reference]);
    const r = rows[0];
    if (!r) return null;
    return {
      id: r.id, gatewayCode: r.gatewayCode, reference: r.reference, callerReference: r.callerReference,
      purpose: r.purpose, moduleCode: r.moduleCode, sourceRecordId: r.sourceRecordId, customerId: r.customerId,
      amount: Number(r.amount), surchargeAmount: Number(r.surchargeAmount), currency: r.currency, crn: r.crn,
      idempotencyKey: r.idempotencyKey, status: r.status as GatewayRequestStatus,
      expiresAt: new Date(r.expiresAt).toISOString(), expired: !!r.expired, paymentType: r.paymentType || null,
    };
  }

  /**
   * Take exclusive ownership of a request so it can be handed to a bank.
   *
   * THE ONE PIECE OF CONCURRENCY CONTROL THAT STOPS A DOUBLE CHARGE.
   *
   * A conditional UPDATE, not a read followed by a write: the condition and the
   * change are one statement, so of two callers arriving at the same moment
   * exactly one gets a row back. The loser does NOT retry and does NOT call the
   * bank — it reads what the winner recorded. That is the whole mechanism, and
   * it works for the cases careful callers cannot cover: the same resident
   * double-clicking Pay, a mobile browser replaying a request on reconnect, and
   * a gateway posting its result back twice.
   *
   * `created` and `capturing` are the only states that may be claimed.
   * `authorising` deliberately cannot: a request in that state has been handed
   * to a bank and the answer has not come back, and claiming it again would be
   * precisely the retry that charges twice.
   */
  private async claim(council: string, requestId: string): Promise<boolean> {
    const rows = await this.tenant.query<any>(council,
      `UPDATE property.gateway_request
          SET status='authorising', attempts = attempts + 1, authorised_at = now()
        WHERE id = $1 AND status IN ('created','capturing') AND expires_at > now()
        RETURNING id`, [requestId]);
    return rows.length > 0;
  }

  /** Mark a request as having been given a capture plan. Advisory only — the
   *  claim above is what protects the money — so a failure here is not fatal. */
  private async markCapturing(council: string, requestId: string): Promise<void> {
    await this.tenant.query(council,
      `UPDATE property.gateway_request SET status='capturing' WHERE id=$1 AND status='created'`, [requestId])
      .catch(() => undefined);
  }

  /**
   * Record what the bank said.
   *
   * `pending` lands as `authorising`, not as a terminal state, because that is
   * what it means: the bank has the payment and has not decided. A council
   * looking at the unanswered-requests list should see it, and the
   * reconciliation sweep should keep asking about it.
   */
  private async settle(council: string, requestId: string, res: CardAuthResult): Promise<void> {
    const status: GatewayRequestStatus = res.approved ? 'approved' : res.pending ? 'authorising' : 'declined';
    await this.tenant.query(council,
      `UPDATE property.gateway_request
          SET status=$2, bank_receipt=$3, bank_trans_no=$4, auth_code=$5,
              response_code=$6, response_text=$7, card_type=$8, card_last4=$9,
              settlement_date=$10,
              completed_at = CASE WHEN $2 IN ('approved','declined') THEN now() ELSE completed_at END
        WHERE id=$1`,
      [requestId, status, res.bankReceipt, res.bankTransNo, res.authCode,
       res.responseCode, res.responseText, res.cardType,
       /* The register's own CHECK refuses anything but four digits, and a
          gateway that declined before it saw a card returns an empty string.
          Normalised to null here rather than letting the constraint reject the
          whole settle and lose the bank's answer entirely. */
       /^[0-9]{4}$/.test(String(res.cardLast4 || '')) ? res.cardLast4 : null,
       res.settlementDate || null]);
  }

  /** A request that never reached the bank at all: safe to start again. */
  private async markFailed(council: string, requestId: string, code: string, text: string): Promise<void> {
    await this.tenant.query(council,
      `UPDATE property.gateway_request
          SET status='failed', response_code=$2, response_text=$3, completed_at=now()
        WHERE id=$1 AND status IN ('created','capturing','authorising')`, [requestId, code, text])
      .catch(() => undefined);
  }

  /** The outcome already recorded against a request, for the caller that lost
   *  the claim. Returns null when there is nothing recorded yet. */
  private async recordedOutcome(council: string, requestId: string): Promise<CardAuthResult | null> {
    const rows = await this.tenant.query<any>(council,
      `SELECT gateway_code AS "gatewayCode", status, bank_receipt AS "bankReceipt", bank_trans_no AS "bankTransNo",
              auth_code AS "authCode", response_code AS "responseCode", response_text AS "responseText",
              card_type AS "cardType", card_last4 AS "cardLast4", settlement_date AS "settlementDate",
              authorised_at AS "authorisedAt"
         FROM property.gateway_request WHERE id=$1`, [requestId]);
    const r = rows[0];
    if (!r) return null;
    if (r.status === 'created' || r.status === 'capturing') return null;
    const approved = r.status === 'approved';
    const pending = r.status === 'authorising';
    return {
      approved, pending,
      gatewayCode: r.gatewayCode,
      mode: 'live',
      responseCode: r.responseCode || (pending ? 'IN_PROGRESS' : ''),
      responseText: r.responseText
        || (pending
          ? 'This payment is already being processed. Do not try again — check the payment register in a few minutes, or ask the bank.'
          : approved ? 'Approved' : 'Declined'),
      authCode: r.authCode || null,
      bankReceipt: r.bankReceipt || null,
      bankTransNo: r.bankTransNo || null,
      cardType: r.cardType || 'Card',
      cardLast4: r.cardLast4 || '',
      processedOn: r.authorisedAt ? new Date(r.authorisedAt).toISOString() : new Date().toISOString(),
      settlementDate: r.settlementDate || null,
    };
  }

  // ---- capture --------------------------------------------------------------

  /**
   * What the browser needs in order to capture a card for a request.
   *
   * The council's gateway decides, not us. A front end that hard-coded card
   * fields because BPOINT needed them would send a card number to PayWay, which
   * is the one thing a council chose PayWay to avoid.
   */
  async prepareCapture(council: string, req: GatewayRequest): Promise<CapturePlan> {
    const gw = await this.registry.resolve(council, req.gatewayCode);
    if (!gw) throw new BadRequestException('No payment gateway is configured.');
    const adapter = this.registry.adapterFor(gw.code);
    if (!adapter) {
      const d = describeGateway(gw.code);
      throw new BadRequestException(
        d && !d.authorises
          ? `${d.name} records payments taken elsewhere. It cannot take a card online.`
          : `This council's payment gateway (${gw.name}) cannot take a card online in this build.`);
    }
    /*
     * In simulator mode the plan describes OUR OWN simulated card form, not the
     * bank's. A plan that handed back the bank's script URL while the gateway was
     * in simulator mode would load the real `payway.js` from Westpac, draw a real
     * card frame, and produce a real single-use token — against a gateway that is
     * not going to use it. The resident would type a real card into something
     * that did nothing with it.
     */
    if (gw.mode === 'simulator' && adapter.capture === 'hosted-page') {
      /* The bank's page, played by this server, so the whole hosted journey can
         be rehearsed with no bank: a page that LOOKS like the bank's, says it is
         a test in red, and takes no money. A path, so each front end puts its
         own API address in front of it. */
      await this.markCapturing(council, req.id);
      return {
        gatewayCode: gw.code, capture: 'hosted-page', reference: req.reference,
        chargeAmount: round2(req.amount + req.surchargeAmount), currency: req.currency,
        pageUrl: `/api/payments/hosted-sim/${encodeURIComponent(council)}/${req.reference}`,
        expiresInSeconds: Math.max(60, Math.floor((new Date(req.expiresAt).getTime() - Date.now()) / 1000)),
        notice: 'This gateway is in test mode. No money will be taken and no card details are sent to a bank.',
      };
    }
    if (gw.mode === 'simulator') {
      await this.markCapturing(council, req.id);
      return {
        gatewayCode: gw.code,
        capture: 'server-post',
        reference: req.reference,
        chargeAmount: round2(req.amount + req.surchargeAmount),
        currency: req.currency,
        expiresInSeconds: Math.max(60, Math.floor((new Date(req.expiresAt).getTime() - Date.now()) / 1000)),
        notice: 'This gateway is in test mode. No money will be taken and no card details are sent to a bank.',
      };
    }
    const plan = await adapter.prepare({ council, config: gw }, req);
    await this.markCapturing(council, req.id);
    return plan;
  }

  /**
   * Complete a request: turn the browser's evidence into an authorisation and
   * record it. The only route to a bank, for every gateway and every front end.
   */
  async completeRequest(council: string, req: GatewayRequest, ev: CaptureEvidence, opts: { simulatedHostedPage?: boolean } = {}): Promise<CardAuthResult> {
    const gw = await this.registry.resolve(council, req.gatewayCode);
    if (!gw) throw new BadRequestException('No payment gateway is configured.');
    if (!gw.isActive) throw new BadRequestException(`The ${gw.name} gateway is inactive.`);

    /*
     * A PAN offered to a gateway that did not ask for one.
     *
     * Refused rather than forwarded. A council on PayWay or NAB Transact has
     * chosen a gateway whose whole value is that the card does not arrive here,
     * and a front end that posted one anyway — an old build, a copied screen, a
     * mistake — would silently put the API server back inside the
     * cardholder-data environment while the settings screen still said SAQ A.
     * The one documented exception is PayWay's server-side tokenisation, which
     * the PayWay adapter implements deliberately and says so.
     */
    const adapter = this.registry.adapterFor(gw.code);
    if (ev.card?.cardNumber && adapter && (adapter.capture === 'browser-post'
      || (adapter.capture === 'hosted-page' && !(opts.simulatedHostedPage && gw.mode === 'simulator')))) {
      throw new BadRequestException(
        `${gw.name} does not accept card details from this council's server. The card has to be entered on the bank's own form.`);
    }

    /* Before the claim, so a typing mistake does not burn the request. A card
       whose checksum does not add up has not been declined by anybody, and the
       person should be able to correct it and try the same payment again rather
       than start a new one. */
    const pan = this.onlyDigits(ev.card?.cardNumber);
    const refused = this.preflightCard(ev, {
      gatewayCode: gw.code, mode: gw.mode,
      cardType: pan ? this.cardType(pan) : 'Card', cardLast4: pan.slice(-4),
      processedOn: new Date().toISOString(),
    });
    if (refused) return refused;

    if (!await this.claim(council, req.id)) {
      /* Lost the claim, or the request has expired. Either way this caller must
         not talk to the bank. Return what is recorded; if nothing is recorded
         the request expired before anybody used it. */
      const recorded = await this.recordedOutcome(council, req.id);
      if (recorded) return recorded;
      throw new BadRequestException('This payment request has expired. Start the payment again.');
    }

    try {
      const res = await this.authoriseThrough(council, gw, req, ev);
      await this.settle(council, req.id, res);
      return res;
    } catch (e: any) {
      /* An exception here means the authorisation never completed — a bad
         credential, a refused endpoint, an adapter rejecting the evidence. The
         request is marked failed so it reads as "nothing was charged" rather
         than sitting in `authorising` and drawing a reconciliation sweep at a
         bank that was never asked. */
      await this.markFailed(council, req.id, 'NOT_SENT', String(e?.message || 'The payment could not be sent.'));
      throw e;
    }
  }

  /**
   * Ask the bank about every request that was handed to it and never answered.
   *
   * This is the method that turns the ledger from a record into a safeguard. A
   * request stuck in `authorising` is money that may or may not have left a
   * resident's account, and the only way to find out is to ask — which is why
   * `reference` is unique and ours, and why the adapters search on it.
   *
   * Deliberately not scheduled here. It is exposed so the payments screen can
   * run it and show the result, because a council watching it happen is worth
   * more than a background job nobody knows ran.
   */
  async reconcileUnanswered(council: string, opts: { olderThanSeconds?: number; limit?: number } = {}) {
    const age = Math.max(30, Number(opts.olderThanSeconds) || 120);
    const limit = Math.max(1, Math.min(Number(opts.limit) || 50, 500));
    const rows = await this.tenant.query<any>(council,
      `SELECT id, gateway_code AS "gatewayCode", reference, caller_reference AS "callerReference", purpose,
              amount, surcharge_amount AS "surchargeAmount", currency, crn,
              idempotency_key AS "idempotencyKey", status, expires_at AS "expiresAt"
         FROM property.gateway_request
        WHERE status = 'authorising' AND authorised_at < now() - ($1 || ' seconds')::interval
        ORDER BY authorised_at LIMIT ${limit}`, [String(age)]);
    const out: Array<{ reference: string; outcome: string; detail: string }> = [];
    for (const r of rows) {
      const gw = await this.registry.resolve(council, r.gatewayCode);
      const adapter = gw ? this.registry.adapterFor(gw.code) : null;
      if (!gw || !adapter?.confirm) {
        out.push({ reference: r.reference, outcome: 'cannot ask', detail: `${r.gatewayCode} cannot be asked about a past payment from here. Check it in the bank's own portal.` });
        continue;
      }
      const req: GatewayRequest = {
        id: r.id, gatewayCode: r.gatewayCode, reference: r.reference, callerReference: r.callerReference,
        purpose: r.purpose, amount: Number(r.amount), surchargeAmount: Number(r.surchargeAmount),
        currency: r.currency, crn: r.crn, idempotencyKey: r.idempotencyKey,
        status: 'authorising', expiresAt: new Date(r.expiresAt).toISOString(),
      };
      let res: CardAuthResult | null = null;
      try {
        res = await adapter.confirm({ council, config: gw }, req);
      } catch (e: any) {
        out.push({ reference: r.reference, outcome: 'could not reach the bank', detail: String(e?.name || 'error') });
        continue;
      }
      if (!res) {
        /* The bank has no record of this reference. That is a definite answer
           and the valuable one: nothing was charged, so the request can be
           closed rather than left as a payment nobody can account for. */
        await this.tenant.query(council,
          `UPDATE property.gateway_request
              SET status='failed', response_code='NO_RECORD',
                  response_text='The bank has no record of this request, so no payment was taken.',
                  completed_at=now()
            WHERE id=$1 AND status='authorising'`, [r.id]);
        out.push({ reference: r.reference, outcome: 'nothing was charged', detail: 'The bank has no record of it.' });
        continue;
      }
      await this.tenant.query(council,
        `UPDATE property.gateway_request
            SET status = CASE WHEN $2 THEN 'reconciled' ELSE 'declined' END,
                bank_receipt=$3, bank_trans_no=$4, response_code=$5, response_text=$6,
                settlement_date=$7, completed_at=now()
          WHERE id=$1 AND status='authorising'`,
        [r.id, res.approved, res.bankReceipt, res.bankTransNo, res.responseCode, res.responseText, res.settlementDate || null]);
      out.push({
        reference: r.reference,
        outcome: res.approved ? 'the money was taken' : 'declined',
        detail: res.approved
          ? `Receipt ${res.bankReceipt || res.bankTransNo || '(none given)'}. This payment has NOT been receipted in the ledger — receipt it by hand against the reference.`
          : res.responseText,
      });
    }
    return { asked: rows.length, results: out };
  }

  /** The unanswered requests themselves, for the payments screen to show. */
  unanswered(council: string, limit = 100) {
    return this.tenant.query<any>(council,
      `SELECT reference, caller_reference AS "callerReference", gateway_code AS "gateway", purpose,
              amount, surcharge_amount AS "surchargeAmount", status, attempts,
              response_code AS "responseCode", response_text AS "responseText",
              authorised_at AS "authorisedAt", created_at AS "createdAt"
         FROM property.gateway_request
        WHERE status IN ('authorising','reconciled')
        ORDER BY authorised_at DESC NULLS LAST LIMIT ${Math.max(1, Math.min(Number(limit) || 100, 500))}`);
  }

  // ---- authorise ------------------------------------------------------------

  /**
   * The compatibility entry point: a card in, an authorisation out.
   *
   * Used by the counter payments screen, rates, permits, venue hire and
   * planning, all of which collect a card themselves because the gateway that
   * was here first works that way. It now opens a ledger row, so an attempt that
   * crashes between the bank and the receipt leaves evidence instead of nothing,
   * and routes through whichever adapter the council's gateway needs.
   *
   * Worth being precise about what the ledger does and does not buy on THIS
   * path. Each call creates a fresh request, so it does not make a double-click
   * on the counter screen idempotent — nothing can, because two clicks are two
   * genuinely separate instructions to charge a card and only the officer knows
   * which they meant. What it buys is that every attempt is recorded before the
   * money moves and can be reconciled afterwards. The idempotency guarantee
   * belongs to the request-based path, where the browser holds one reference and
   * completing it twice is the same payment twice.
   */
  async authoriseCard(council: string, req: CardAuthRequest): Promise<CardAuthResult> {
    {
      const gwh = await this.registry.resolve(council, req.gatewayCode);
      const hostedGateway = !!gwh && describeGateway(gwh.code)?.capture === 'hosted-page';
      if (hostedGateway) return this.authoriseHosted(council, gwh!, req);
      if (req.hosted || req.hostedReference) {
        throw new BadRequestException('This council takes cards on its own payment form, not on the bank\'s page. Enter the card details.');
      }
    }
    const pan = this.onlyDigits(req.cardNumber);
    if (pan.length < 12) throw new BadRequestException('Enter a valid card number.');
    const gw = await this.registry.resolve(council, req.gatewayCode);
    if (!gw) throw new BadRequestException('No payment gateway is configured.');
    if (gw.isActive === false) throw new BadRequestException(`The ${gw.name} gateway is inactive.`);
    const cardType = this.cardType(pan);
    const cardLast4 = pan.slice(-4);
    const mode: 'simulator' | 'live' = gw.mode === 'live' ? 'live' : 'simulator';
    const base = { gatewayCode: gw.code, mode, cardType, cardLast4, processedOn: new Date().toISOString() };

    /* Fail fast on a broken card WITHOUT writing a ledger row and without
       contacting the bank. A card whose checksum does not add up has not been
       attempted anywhere, and a ledger of attempts that includes typing mistakes
       is a ledger nobody reads. */
    const refused = this.preflightCard({
      card: {
        cardNumber: req.cardNumber || '', cvn: req.cvn,
        expiryMonth: req.expiryMonth, expiryYear: req.expiryYear, cardHolder: req.cardHolder,
      },
    }, base);
    if (refused) return refused;

    /* The caller has already added the surcharge into `amount`, and only the
       caller knows how it split it, so the whole figure is recorded as the
       principal rather than guessed apart. The split that matters for the money
       is on the receipt, where the caller writes it. */
    const request = await this.openRequest(council, {
      gatewayCode: gw.code,
      purpose: req.purpose || 'counter',
      amount: req.amount,
      currency: req.currency,
      crn: req.crn || req.reference || null,
      callerReference: req.reference || req.crn || null,
      customerId: req.customerId || null,
    });

    if (!await this.claim(council, request.id)) {
      // Unreachable in practice — the row was created a moment ago by us — but
      // the authorisation path does not get to assume that.
      const recorded = await this.recordedOutcome(council, request.id);
      if (recorded) return recorded;
      throw new BadRequestException('This payment could not be started. Try again.');
    }

    const evidence: CaptureEvidence = {
      card: {
        cardNumber: req.cardNumber || '', cvn: req.cvn,
        expiryMonth: req.expiryMonth, expiryYear: req.expiryYear, cardHolder: req.cardHolder,
      },
      customerIpAddress: req.customerIpAddress,
    };
    try {
      const res = await this.authoriseThrough(council, gw, request, evidence, base);
      await this.settle(council, request.id, res);
      return res;
    } catch (e: any) {
      await this.markFailed(council, request.id, 'NOT_SENT', String(e?.message || 'The payment could not be sent.'));
      throw e;
    }
  }

  /** How this council's card payments are entered, for the staff app and the resident app (BR-14). */
  async cardEntry(council: string) {
    const gw = await this.registry.resolve(council, null).catch(() => null);
    const capture = gw ? (describeGateway(gw.code)?.capture || 'server-post') : 'none';
    return { capture, hosted: capture === 'hosted-page', gatewayCode: gw?.code || null, name: gw?.name || null, mode: gw?.mode || null };
  }

  /**
   * The two halves of a hosted card payment, behind the same call every module
   * already makes (BR-14). See `hosted` on CardAuthRequest.
   */
  private async authoriseHosted(council: string, gw: ResolvedGateway, req: CardAuthRequest): Promise<CardAuthResult> {
    if (!gw.isActive) throw new BadRequestException(`The ${gw.name} gateway is inactive.`);
    if (req.cardNumber && this.onlyDigits(req.cardNumber)) {
      throw new BadRequestException(`${gw.name} takes the card on the bank's own page. Card details are not accepted by the council's server.`);
    }
    const purpose = req.purpose || 'counter';
    const amount = round2(Number(req.amount));
    if (!req.hostedReference) {
      const request = await this.openRequest(council, {
        gatewayCode: gw.code, purpose, amount, currency: req.currency,
        crn: req.crn || req.reference || null, callerReference: req.reference || req.crn || null,
        customerId: req.customerId || null,
      });
      const plan = await this.prepareCapture(council, request);
      throw new ConflictException({
        statusCode: 409, code: 'HOSTED_CHECKOUT',
        message: 'Enter the card on the bank\'s payment page, then this payment is finished.',
        checkout: { reference: plan.reference, pageUrl: plan.pageUrl, chargeAmount: plan.chargeAmount, expiresInSeconds: plan.expiresInSeconds, notice: plan.notice },
      });
    }
    const ref = String(req.hostedReference);
    if (!/^LG[0-9A-F]{18}$/.test(ref)) throw new BadRequestException('That payment reference is not one this council issued.');
    const r = await this.findRequest(council, ref);
    /* The same answer for "no such payment" and "not this payment": telling them
       apart is how somebody works out which references are real. */
    const notThis = () => new BadRequestException('That payment does not match this payment. Nothing has been recorded.');
    if (!r || r.gatewayCode !== gw.code || r.purpose !== purpose) throw notThis();
    if (req.customerId && r.customerId && r.customerId !== req.customerId) throw notThis();
    if (Math.abs(round2(r.amount + r.surchargeAmount) - amount) > 0.005) {
      throw new BadRequestException('The amount owing has changed since the card was entered. Nothing has been recorded against this payment; the council will refund it or apply it. Please contact the council and quote ' + ref + '.');
    }
    if (r.status === 'created' || r.status === 'capturing') {
      if (r.expired) throw new BadRequestException('This payment page has expired without a card being entered. Start the payment again.');
      throw new ConflictException({ statusCode: 409, code: 'HOSTED_PENDING', message: 'The bank has not finished with this payment yet.', reference: ref });
    }
    const recorded = await this.recordedOutcome(council, r.id);
    if (!recorded) throw new ConflictException({ statusCode: 409, code: 'HOSTED_PENDING', message: 'The bank has not finished with this payment yet.', reference: ref });
    if (recorded.approved) {
      /* USED ONCE. The same approval cannot post two receipts. */
      const used = await this.tenant.query<any>(council,
        `UPDATE property.gateway_request SET consumed_at = now() WHERE id = $1 AND consumed_at IS NULL RETURNING id`, [r.id]);
      if (!used.length) throw new BadRequestException('This payment has already been recorded.');
    }
    return recorded;
  }

  /** What the bank's page needs once it is finished: the request, completed from the bank's own answer. */
  async completeHosted(council: string, reference: string, bankResult: Record<string, any>): Promise<CardAuthResult> {
    const r = await this.findRequest(council, reference);
    if (!r) throw new NotFoundException('No such payment.');
    if (describeGateway(r.gatewayCode)?.capture !== 'hosted-page') throw new NotFoundException('No such payment.');
    return this.completeRequest(council, r, { bankResult });
  }

  /**
   * Simulator, test-environment block, or the real bank — in that order of
   * precedence, and the order is the safety property.
   */
  private async authoriseThrough(
    council: string,
    gw: ResolvedGateway,
    req: GatewayRequest,
    ev: CaptureEvidence,
    base?: any,
  ): Promise<CardAuthResult> {
    const pan = this.onlyDigits(ev.card?.cardNumber);
    const fallbackBase = base || {
      gatewayCode: gw.code, mode: gw.mode, cardType: pan ? this.cardType(pan) : 'Card',
      cardLast4: pan.slice(-4), processedOn: new Date().toISOString(),
    };

    if (gw.mode !== 'live') return this.authoriseSimulated(req, { ...fallbackBase, mode: 'simulator' }, pan, ev);

    /*
     * ---- A TEST ENVIRONMENT DOES NOT MOVE MONEY -----------------------------
     *
     * The gateway row, the merchant number and the credential are restored along
     * with everything else, so a test environment left in `live` mode is pointed
     * at the council's REAL merchant facility. A staff member rehearsing an
     * over-the-counter payment, or anybody exercising the payments screen, would
     * put real authorisations through it — money taken from a real card, against
     * a receipt that exists only in a database nobody reconciles.
     *
     * Rather than fail, the transaction FALLS BACK TO THE SIMULATOR and says so.
     * This is the one place in this feature where the block redirects instead of
     * refusing, and it is deliberate: the point of testing a payment is to
     * exercise the receipting, the allocation and the ledger behind it, and all
     * of that needs an authorisation result to carry on with. A flat refusal
     * would make the payments module untestable in the environment that exists
     * for testing. `mode` on the result stays 'simulator', so nothing downstream
     * can mistake it for a real bank response, and the substitution is written
     * into the response text a person reads.
     */
    const gate = await outboundGateFor(council, 'payment-gateway', String(gw.merchantId || gw.code || ''));
    if (!gate.allowed) {
      await recordWithheld(council, gate, {
        target: String(gw.merchantId || gw.code || ''),
        summary: `Card authorisation for $${round2(req.amount + req.surchargeAmount).toFixed(2)}`,
      });
      const simulated = this.authoriseSimulated(req, { ...fallbackBase, mode: 'simulator' }, pan, ev);
      return { ...simulated, responseText: `${simulated.responseText} (simulated — ${gate.reason})` };
    }

    const adapter = this.registry.adapterFor(gw.code);
    if (!adapter) {
      const d = describeGateway(gw.code);
      throw new BadRequestException(
        d && !d.authorises
          ? `${d.name} records payments taken elsewhere, so it cannot authorise a card. Record the payment against the terminal receipt instead.`
          : `This build cannot authorise a card through ${gw.name}.`);
    }
    return adapter.authorise({ council, config: gw }, req, ev);
  }

  /**
   * Deterministic simulator: lets us prove the end-to-end write path without a
   * bank. Test triggers (so declines can be exercised on demand):
   *   • PAN ending 0008 → declined (insufficient funds)
   *   • CVN 000        → declined (CVN check failed)
   *   • amount cents 51 → declined (do not honour)   e.g. $10.51
   *   • PAN ending 0077, or an amount of exactly $1.77 → PENDING, so the "the
   *     bank has not decided" path can be exercised. It is the one outcome a
   *     council cannot produce on demand at a real gateway, and the one most
   *     likely to be handled badly.
   *  Everything else is approved with a synthetic auth code + receipt.
   *
   * =========================================================================
   * A TRIGGER IN A SHARED SIMULATOR IS A LANDMINE, AND I TROD ON ONE
   * =========================================================================
   * The pending trigger was first written as "any amount whose cents are 77",
   * matching the shape of the decline trigger above it. The release gate failed
   * on an existing venue-hire journey, three suites away, because that booking's
   * fee happened to end in 77: a resident who had been able to pay their hall
   * hire for months suddenly could not, and the failure said the bank had not
   * decided.
   *
   * Nothing was wrong with the pending path. What was wrong is that adding a
   * magic value to a simulator EVERY OTHER TEST AND EVERY DEMONSTRATION SHARES
   * silently reclassifies some of their amounts. It is the same lesson as the
   * loader vocabularies that nearly matched their registers' constraints: a
   * near-miss is worse than an obvious mismatch, because it passes everything
   * until it does not.
   *
   * So the trigger is now a CARD NUMBER, which cannot collide with a fee, plus
   * one exact and implausible amount for the surfaces that take no card. The
   * cents-51 decline above keeps its broad form because narrowing it would
   * change behaviour suites already rely on, and it is noted here so that
   * whoever adds the next trigger adds it in the narrow shape rather than
   * copying the old one.
   */
  private authoriseSimulated(req: GatewayRequest, base: any, pan: string, ev: CaptureEvidence): CardAuthResult {
    const cents = Math.round(round2(req.amount + req.surchargeAmount) * 100);
    const cvn = this.onlyDigits(ev.card?.cvn);
    let decline: { code: string; text: string } | null = null;
    if (pan.endsWith('0008')) decline = { code: '51', text: 'Declined — insufficient funds' };
    else if (cvn === '000') decline = { code: '55', text: 'Declined — CVN check failed' };
    else if (cents % 100 === 51) decline = { code: '05', text: 'Declined — do not honour' };
    if (decline) {
      return { ...base, approved: false, pending: false, responseCode: decline.code, responseText: decline.text, authCode: null, bankReceipt: null, bankTransNo: null, settlementDate: null };
    }
    /* A card that cannot be a fee, and one amount nobody charges. See the note
       above this method for why this is not "any amount ending in 77". */
    if (pan.endsWith('0077') || cents === 177) {
      return {
        ...base, approved: false, pending: true, responseCode: 'PENDING',
        responseText: 'The bank has not decided yet. Do not take the payment again — check the payment register shortly.',
        authCode: null, bankReceipt: null, bankTransNo: `SIMP${Date.now()}`, settlementDate: null,
      };
    }
    // Approved — build stable-but-unique references.
    const stamp = Date.now().toString(36).toUpperCase();
    const seed = (cents + Number(base.cardLast4 || 0)) % 1000000;
    return {
      ...base, approved: true, pending: false, responseCode: '0', responseText: 'Approved',
      authCode: String(100000 + (seed % 900000)),
      bankReceipt: `SIM${stamp}`,
      bankTransNo: `${Date.now()}`,
      settlementDate: null,
    };
  }

  // ---- refunds and surcharges ----------------------------------------------

  /**
   * Refund at the gateway.
   *
   * Returns null — rather than throwing or pretending — when the council's
   * gateway cannot be refunded from here. The caller then records a refund that
   * somebody performs in the bank's own portal, which is what actually happens
   * in a council today and is better served by saying so than by a button that
   * reports success for money that never moved.
   */
  async refundAtGateway(
    council: string,
    gatewayCode: string | null,
    original: { bankTransNo: string | null; reference: string | null },
    amount: number,
  ): Promise<CardAuthResult | null> {
    const gw = await this.registry.resolve(council, gatewayCode);
    if (!gw || gw.mode !== 'live') return null;
    const adapter = this.registry.adapterFor(gw.code);
    if (!adapter?.refund || !original.bankTransNo) return null;
    const gate = await outboundGateFor(council, 'payment-gateway', String(gw.merchantId || gw.code || ''));
    if (!gate.allowed) {
      await recordWithheld(council, gate, {
        target: String(gw.merchantId || gw.code || ''),
        summary: `Card refund of $${round2(Math.abs(amount)).toFixed(2)}`,
      });
      return null;
    }
    return adapter.refund({ council, config: gw },
      { bankTransNo: original.bankTransNo, reference: original.reference || '' },
      round2(Math.abs(amount)), randomUUID());
  }

  /**
   * What the surcharge on this principal is, in dollars.
   *
   * The bank is asked first where it can answer, because the bank is the one
   * that will charge it and a receipt that disagrees with the cardholder's
   * statement is a complaint. The council's configured percentage is the
   * fallback, and zero is the answer when there is neither — a surcharge nobody
   * can work out must not stop a resident paying.
   */
  async surchargeFor(council: string, gatewayCode: string | null, principal: number): Promise<number> {
    const gw = await this.registry.resolve(council, gatewayCode);
    if (!gw) return 0;
    const adapter = this.registry.adapterFor(gw.code);
    if (gw.mode === 'live' && adapter?.surcharge) {
      const gate = await outboundGateFor(council, 'payment-gateway', String(gw.merchantId || gw.code || ''));
      if (gate.allowed) {
        const asked = await adapter.surcharge({ council, config: gw }, principal).catch(() => null);
        if (asked != null) return asked;
      }
    }
    const pct = Number(gw.surchargePercent || 0);
    return pct > 0 ? round2(round2(principal) * pct / 100) : 0;
  }
}
