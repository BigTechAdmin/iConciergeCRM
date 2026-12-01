/* =============================================================================
 * gateway.types.ts — what a payment gateway has to be able to do.
 *
 * =============================================================================
 * WHY THIS FILE EXISTS
 * =============================================================================
 * Until now there was one gateway, BPOINT, and the code that talked to it was
 * the code that decided what a payment IS. `authoriseCard(council, { amount,
 * cardNumber, cvn, expiry })` reads like a universal shape, and it is not one.
 * It is BPOINT's shape — specifically, it is the shape of a gateway that expects
 * the merchant's own server to receive the card number and forward it.
 *
 * Councils are not all on BPOINT. The ones banking with Westpac or St George are
 * on PayWay; the ones banking with NAB are on NAB Transact. Those two do NOT
 * want the card number on the council's server, and the whole point of their
 * integration is that it never arrives there. PayWay captures the card in
 * Westpac's own iframe and hands back a single-use token. NAB Transact has the
 * browser post the card straight to NAB and tells the council afterwards.
 *
 * So a shape that starts with "here is the card number" cannot describe them. It
 * forces the one integration model that costs the council the most compliance
 * work, and it forces it on councils whose bank is offering them a cheaper one.
 *
 * =============================================================================
 * THE SHAPE THAT DOES WORK: A REQUEST, THEN EVIDENCE
 * =============================================================================
 * Every one of the three gateways fits this, and so does a counter EFTPOS
 * terminal and so does BPAY:
 *
 *   1. SOMEBODY OWES SOMETHING. We write down what is being paid, how much, and
 *      against what — a `GatewayRequest` — before any card is involved. It gets
 *      a reference of our own and an idempotency key of our own.
 *
 *   2. THE GATEWAY SAYS HOW THE CARD SHOULD BE CAPTURED. `prepare()` returns a
 *      `CapturePlan`: the script to load, the endpoint to post to, the fields to
 *      send, the public key to use. Our server does not decide this; the gateway
 *      does, because only the gateway knows what keeps the card away from us.
 *
 *   3. THE BROWSER PRODUCES EVIDENCE. A single-use token, a result posted back
 *      from the bank, or — on the server-post gateways only — the card itself.
 *
 *   4. THE GATEWAY TURNS EVIDENCE INTO AN AUTHORISATION. `authorise()` is the
 *      only thing that may charge money, it is called at most once per request
 *      row, and it returns a normalised result the rest of the product already
 *      understands.
 *
 * The important property of that sequence is that step 1 happens FIRST and is
 * durable. Every payments bug that costs a resident money is a bug about the gap
 * between "we asked the bank" and "we wrote down what the bank said" — a timeout
 * retried into a double charge, a browser closed between authorisation and
 * receipt, a result posted back twice. You cannot close that gap without a row
 * that existed before the money moved and that can be reconciled afterwards.
 * `GatewayRequest` is that row.
 *
 * =============================================================================
 * CAPTURE MODEL IS A COMPLIANCE DECISION, NOT A TECHNICAL ONE
 * =============================================================================
 * `CaptureModel` below is the single most consequential property a gateway has,
 * and it is NOT an implementation detail to be hidden. It decides which PCI DSS
 * self-assessment questionnaire the council has to complete, which is weeks of
 * somebody's work and an annual obligation. A council choosing a gateway on this
 * screen is making that decision, usually without knowing it, so the catalogue
 * carries the scope statement and the settings screen prints it.
 * ===========================================================================*/

/**
 * How the card reaches the bank. In increasing order of how much of the
 * council's own infrastructure ends up inside the cardholder-data environment.
 */
export type CaptureModel =
  /**
   * The bank's own fields, inside an iframe the bank serves, on the bank's
   * origin. The council's page cannot read them — that is enforced by the
   * browser's same-origin policy, not by our good intentions. What comes back is
   * a token that is worthless to anybody else.
   *
   * This is the narrowest scope of the three and it is what PayWay does.
   */
  | 'hosted-fields'
  /**
   * The bank's whole payment PAGE, on the bank's own address, shown in a frame
   * or opened in its own window. The bank sends the browser back with a key,
   * and the result is fetched from the bank server to server with the
   * merchant's credential. Like hosted-fields, nothing the council serves ever
   * holds the card (SAQ A).
   *
   * This is what BPOINT's payment page does (BR-14).
   */
  | 'hosted-page'
  /**
   * The browser posts the card DIRECTLY to the bank's own URL. Our server never
   * sees it either, but our page drew the input boxes, so the page is in scope in
   * a way the hosted-fields case is not.
   *
   * This is what NAB Transact Direct Post does.
   */
  | 'browser-post'
  /**
   * The card number arrives at our API and our API forwards it to the bank.
   *
   * It works, it is the easiest to write, and it drags the API server, the
   * reverse proxy, the logs, the backups and everything on the same network
   * segment into the cardholder-data environment. It is the widest scope there
   * is and it should be chosen deliberately or not at all.
   *
   * This is what the existing BPOINT integration does.
   */
  | 'server-post'
  /** No card. A counter receipt, a cheque, a BPAY file — recorded, not authorised. */
  | 'none';

/**
 * What the council is being asked to take, written down BEFORE any card exists.
 *
 * `reference` is ours and is unique. It is NOT the caller's reference: a rates
 * assessment number is the natural thing for an officer to quote and it repeats
 * across every payment that assessment ever takes, so it cannot be the key that
 * makes a payment unique. The caller's own reference travels alongside in
 * `callerReference` and reaches the bank narrative; `reference` is what the
 * ledger is keyed on.
 */
export interface GatewayRequest {
  id: string;
  gatewayCode: string;
  /** Our unique reference for this one attempt to take this one payment. */
  reference: string;
  /** Whatever the calling module calls it — an assessment number, a booking. */
  callerReference: string | null;
  /** Which part of the product asked: rates | fee | permit | venue | planning | embed. */
  purpose: string;
  /** Dollars. The principal, BEFORE any card surcharge. */
  amount: number;
  /** Dollars. The card surcharge, charged to the cardholder, never council income. */
  surchargeAmount: number;
  currency: string;
  /** The customer reference the bank shows on the cardholder's statement. */
  crn: string | null;
  /** Ours, for the gateways that honour one. A UUID. */
  idempotencyKey: string;
  /** What the payment is for, for the bank reconciliation (RATES, a fee code). */
  paymentType?: string | null;
  status: GatewayRequestStatus;
  expiresAt: string;
}

/**
 * Where a request has got to.
 *
 * `authorising` is the one that matters. A request is moved into it by a
 * conditional update that only one caller can win, and only the winner may talk
 * to the bank. A request found sitting in `authorising` has been handed to the
 * bank and we do not know the answer — which is NOT the same as declined, and
 * must never be retried as though it were. It is reconciled by asking the bank,
 * which is what `confirm()` is for.
 */
export type GatewayRequestStatus =
  | 'created'       // written down; no card yet
  | 'capturing'     // the browser has been given a capture plan
  | 'authorising'   // handed to the bank; the answer is unknown
  | 'approved'
  | 'declined'
  | 'failed'        // never reached the bank; safe to start again
  | 'abandoned'     // expired without an answer
  | 'reconciled';   // the bank was asked afterwards and told us what happened

/**
 * What the browser needs in order to capture a card for one request.
 *
 * Deliberately a description rather than rendered HTML. The council's staff app,
 * the resident app and the embedded iframe all consume this, and a gateway that
 * returned markup would be deciding what three different front ends look like.
 */
export interface CapturePlan {
  gatewayCode: string;
  capture: CaptureModel;
  /** Our request reference, which the front end quotes back on completion. */
  reference: string;
  /** Dollars the cardholder will actually be charged, principal plus surcharge. */
  chargeAmount: number;
  currency: string;
  /** hosted-fields: the script the page loads to draw the bank's iframe. */
  scriptUrl?: string;
  /**
   * hosted-fields: the bank's PUBLIC key. Safe in a browser by design — it can
   * tokenise a card and do nothing else. Never the secret key, which can take
   * money and which must not leave the server.
   */
  publishableKey?: string;
  /** hosted-page: the bank's own payment page for this one payment. */
  pageUrl?: string;
  /** browser-post: the bank's own URL the form posts the card to. */
  formAction?: string;
  /** browser-post: the hidden fields the bank requires, already signed. */
  formFields?: Record<string, string>;
  /** Minutes until the plan is no good, so a form left open fails honestly. */
  expiresInSeconds: number;
  /** One sentence for the person paying, if the gateway needs them to know something. */
  notice?: string;
}

/**
 * What the browser hands back. Exactly one of these is populated, and which one
 * is decided by the capture model — an adapter is entitled to refuse evidence of
 * a kind it does not use.
 */
export interface CaptureEvidence {
  /** hosted-fields: the bank's single-use token. */
  singleUseToken?: string;
  /** browser-post: the fields the bank posted back to our result URL. */
  bankResult?: Record<string, any>;
  /**
   * server-post ONLY: the card itself.
   *
   * Present on this type because one of the three gateways genuinely works this
   * way and pretending otherwise would mean a second, undocumented path. An
   * adapter whose capture model is not 'server-post' MUST refuse it rather than
   * quietly forward it, because a gateway accepting a PAN it did not ask for is
   * how a council ends up in the wide PCI scope it chose a gateway to avoid.
   */
  card?: {
    cardNumber: string;
    cvn?: string;
    expiryMonth?: string | number;
    expiryYear?: string | number;
    cardHolder?: string;
  };
  /** The cardholder's IP, when a cardholder typed the card themselves. Used for
   *  the banks' own fraud screening; deliberately NOT sent when staff keyed it. */
  customerIpAddress?: string;
}

/**
 * The normalised result of an authorisation.
 *
 * Only `cardType` and `cardLast4` describe the card, and that is the whole
 * permitted set: the register's own CHECK constraint refuses anything but four
 * digits in `card_last4`, and nothing in this product has a column a PAN would
 * fit in. Everything else here is a bank reference.
 */
export interface CardAuthResult {
  approved: boolean;
  gatewayCode: string;
  mode: 'simulator' | 'live';
  responseCode: string;
  responseText: string;
  authCode: string | null;
  /** The gateway's receipt number — what the cardholder would quote. */
  bankReceipt: string | null;
  /** The gateway's transaction id — what a refund is keyed on. */
  bankTransNo: string | null;
  cardType: string;
  cardLast4: string;
  processedOn: string;
  /**
   * True when the bank has neither approved nor declined: PayWay's `pending`
   * and `suspended`, a NAB result that never arrived, a timeout.
   *
   * This is separate from `approved` on purpose. Treating "unknown" as declined
   * is the error that charges a resident and tells them it failed, and it is the
   * single most common way a payment integration loses money for somebody.
   */
  pending?: boolean;
  /** Set when the gateway reported a settlement date. */
  settlementDate?: string | null;
  /**
   * True when this went to the bank's TEST facility rather than its real one.
   *
   * Carried on the result rather than looked up afterwards, because the one
   * question anybody asks about a transaction that says "Approved" and is not
   * in the settlement is whether it was a test, and the answer has to be the
   * gateway's own at the moment it happened rather than whatever the setting
   * says a week later.
   */
  testMode?: boolean;
}

/** Everything an adapter is allowed to know about the council it is acting for. */
export interface GatewayContext {
  council: string;
  /** The `property.payment_gateway` row, with its secret already decrypted. */
  config: ResolvedGateway;
}

/** A gateway row, resolved and ready to use. */
export interface ResolvedGateway {
  id: string;
  code: string;
  name: string;
  mode: 'simulator' | 'live';
  merchantId: string | null;
  billerCode: string | null;
  surchargePercent: number | null;
  isActive: boolean;
  isDefault: boolean;
  /** The endpoint, validated as a configured URL before anything is sent to it. */
  apiUrl: string | null;
  username: string | null;
  /** The bank's PUBLIC key, where the gateway has the concept. Browser-safe. */
  publishableKey: string | null;
  /**
   * The credential that can take money. Decrypted from the vault at the moment
   * it is needed and never returned to any caller, logged, or put in a response.
   */
  secret: string | null;
  config: Record<string, any>;
}

/**
 * What a gateway must be able to do.
 *
 * Only `prepare` and `authorise` are required, because those two are what
 * "taking a payment" means. The rest are optional and the product asks before it
 * assumes: a gateway with no `refund` is refunded by hand at the bank, and
 * saying so is better than offering a button that fails.
 */
export interface GatewayAdapter {
  readonly code: string;
  readonly name: string;
  readonly capture: CaptureModel;

  /** What the browser needs in order to capture a card for this request. */
  prepare(ctx: GatewayContext, req: GatewayRequest): Promise<CapturePlan>;

  /**
   * Turn evidence into an authorisation. THE ONLY METHOD THAT MOVES MONEY.
   *
   * Called at most once per request row, by the caller that won the conditional
   * claim on it. An adapter may assume it is not racing itself.
   */
  authorise(ctx: GatewayContext, req: GatewayRequest, ev: CaptureEvidence): Promise<CardAuthResult>;

  /**
   * Ask the bank what actually happened to a request.
   *
   * The only trustworthy source of truth, and the reason the request ledger
   * exists. Used to settle an `authorising` row whose answer never arrived, and
   * — on the gateways whose result comes back as an unauthenticated POST — to
   * verify an outcome rather than believe it.
   */
  confirm?(ctx: GatewayContext, req: GatewayRequest): Promise<CardAuthResult | null>;

  /** Refund at the gateway. `amount` is dollars and positive. */
  refund?(ctx: GatewayContext, original: { bankTransNo: string; reference: string }, amount: number, idempotencyKey: string): Promise<CardAuthResult>;

  /** Cancel before settlement, where the gateway distinguishes this from a refund. */
  voidTransaction?(ctx: GatewayContext, bankTransNo: string): Promise<CardAuthResult>;

  /** What the gateway says the surcharge on this principal would be, in dollars. */
  surcharge?(ctx: GatewayContext, principal: number): Promise<number | null>;

  /**
   * CAN THIS COUNCIL ACTUALLY REACH THE BANK, WITH THESE CREDENTIALS?
   *
   * The question an administrator has the moment they have typed a password
   * they can never read back, and the one nothing in this product could
   * answer. Until now the only way to find out whether a gateway was
   * configured correctly was for a resident to try to pay, which is the worst
   * possible place to discover a typo in a merchant number.
   *
   * It must NOT move money and must not need a card: it authenticates, reads
   * nothing of consequence, and reports what the bank said. An adapter that
   * cannot do that without a card does not implement this, and the screen says
   * so rather than offering a button that lies.
   */
  verify?(ctx: GatewayContext): Promise<GatewayVerification>;
}

/**
 * What a connection test found.
 *
 * FOUR STATES RATHER THAN A BOOLEAN, because "nothing answered" and "the bank
 * said no" are different problems with different fixes, and telling an
 * administrator which one they have is the whole value of the button.
 */
export interface GatewayVerification {
  /** reachable:   the bank answered and accepted the credential.
   *  rejected:    the bank answered and refused the credential.
   *  unreachable: nothing answered.
   *  unsupported: this gateway cannot be tested without a card. */
  state: 'reachable' | 'rejected' | 'unreachable' | 'unsupported';
  /** One sentence an administrator can act on. */
  detail: string;
  /** The HTTP status the bank gave, where there was one. */
  status?: number | null;
  /** The endpoint that was contacted, for an administrator checking a typo. */
  endpoint?: string | null;
}

/** One credential a gateway needs, so the settings screen can draw itself from
 *  the catalogue instead of from a hand-kept list per gateway. */
export interface CredentialField {
  /**
   * Which stored field this is.
   *
   * The first six are columns on `property.payment_gateway`. The last two are
   * settings that live in the gateway's `config` blob because only one gateway
   * needs them, and they are in this union anyway so that the settings screen
   * stays generated from the catalogue: a field the screen can draw and the save
   * endpoint cannot store is a box that silently does nothing, which the test
   * suite asserts against.
   */
  key: 'apiUrl' | 'username' | 'secret' | 'publishableKey' | 'merchantId' | 'billerCode'
    | 'publicBaseUrl' | 'resultAllowFrom';
  label: string;
  /** True for the credential that can take money: write-only, never read back. */
  secret?: boolean;
  required?: boolean;
  /** One sentence telling an administrator where in the bank's portal to find it. */
  hint?: string;
}

/** A gateway as the settings screen and the onboarding wizard see it. */
export interface GatewayDescriptor {
  code: string;
  name: string;
  /** The bank behind it, because "PayWay" means nothing to a new finance officer. */
  bank: string;
  capture: CaptureModel;
  /**
   * What choosing this gateway costs the council in compliance, in a sentence an
   * administrator can act on. Printed on the settings screen beside the choice.
   */
  pciScope: string;
  credentials: CredentialField[];
  /** The bank's own documented endpoint, used when the council has not set one. */
  defaultApiUrl?: string;
  /** False for the record-only methods (counter, manual, BPAY file). */
  authorises: boolean;
}
