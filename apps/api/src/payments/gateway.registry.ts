import { Injectable, Logger } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { secrets, SECRET } from '../identity/secret-store';
import { PaywayAdapter } from './gateway.payway';
import { BpointAdapter } from './gateway.bpoint';
import { BpointHostedAdapter } from './gateway.bpoint-hosted';
import { NabTransactAdapter } from './gateway.nabtransact';
import { EwayAdapter } from './gateway.eway';
import type { GatewayAdapter, GatewayDescriptor, ResolvedGateway } from './gateway.types';

/* =============================================================================
 * gateway.registry.ts — which gateways exist, what each one needs, and what
 * choosing it costs the council.
 *
 * =============================================================================
 * THE CATALOGUE IS THE DOCUMENTATION
 * =============================================================================
 * A council's finance officer opening the Payment gateways screen is making a
 * decision with three consequences they almost certainly do not know about:
 *
 *   • which PCI DSS self-assessment questionnaire they will have to complete
 *     every year, which is the difference between an afternoon and several weeks
 *     of somebody's time;
 *   • whether a retried payment can double-charge a resident;
 *   • whether the council can refund from this system or has to log in to the
 *     bank's own portal to do it.
 *
 * None of that is discoverable from a list of bank names. So the catalogue
 * carries it, in sentences, and the settings screen prints them beside the
 * choice. The alternative is a dropdown that looks like a preference and is
 * actually a compliance commitment.
 *
 * =============================================================================
 * WHAT I COULD AND COULD NOT PROVE
 * =============================================================================
 * Every adapter here is written against the bank's own published integration
 * reference, and every one is exercised end to end in db/gatewaytest.js against
 * a local server that speaks that bank's wire format — the right fields, the
 * right content type, the right authentication header, the right way of reading
 * an approval out of the answer.
 *
 * That proves the adapter sends what the specification says to send. It does NOT
 * prove the specification is current, and it cannot: each bank issues test
 * merchant credentials against its own sandbox, and this build has never held a
 * set. A sandbox run with real credentials from the council's own bank is a
 * required step before any council takes a live payment through any of these,
 * and the gateway's `mode` stays on `simulator` until somebody has done it.
 * ===========================================================================*/

/**
 * Every gateway this product can speak to.
 *
 * Ordered by how much of the council's own infrastructure each one drags into
 * the cardholder-data environment, narrowest first, so the screen reads as a
 * recommendation without having to say so.
 */
export const GATEWAY_CATALOGUE: GatewayDescriptor[] = [
  {
    code: 'PAYWAY',
    name: 'PayWay',
    bank: 'St George, Westpac, Bank of Melbourne or BankSA',
    capture: 'hosted-fields',
    pciScope:
      'Narrowest. The card is typed into Westpac\'s own frame on Westpac\'s own address, so no card number ever reaches this council\'s servers and the council qualifies for the short self-assessment (SAQ A). '
      + 'Taking a card over the counter on the payments screen is the exception: that path sends the card through this system, and a council that wants the narrow scope should take counter payments on the EFTPOS terminal instead.',
    credentials: [
      { key: 'merchantId', label: 'Merchant ID', required: true, hint: 'In PayWay under Setup, Merchants. Usually begins with the bank\'s prefix.' },
      { key: 'secret', label: 'Secret API key', secret: true, required: true, hint: 'PayWay, Setup, REST API keys. The one marked secret. It can take money, so it is stored encrypted and never shown again.' },
      { key: 'publishableKey', label: 'Publishable API key', hint: 'The same screen, the one marked publishable. It goes into the resident\'s web page, which is safe: it can only tokenise a card.' },
      { key: 'apiUrl', label: 'API address', hint: 'Leave blank to use PayWay\'s own address. Only set this if the bank has given you a different one.' },
    ],
    defaultApiUrl: 'https://api.payway.com.au/rest/v1',
    authorises: true,
  },
  {
    code: 'BPOINT_HOSTED',
    name: 'BPOINT payment page',
    bank: 'Commonwealth Bank',
    capture: 'hosted-page',
    pciScope:
      'Narrowest. The card is typed into the Commonwealth Bank\'s own BPOINT payment page, on the bank\'s own address, so no card number ever reaches this council\'s servers and the council qualifies for the short self-assessment (SAQ A). '
      + 'The staff app and the resident app both open the bank\'s page for every card payment. Refunds go through BPOINT against the original transaction.',
    credentials: [
      { key: 'username', label: 'Username', required: true, hint: 'The BPOINT API username, not a staff login.' },
      { key: 'merchantId', label: 'Merchant number', required: true, hint: 'The BPOINT merchant number. It forms part of the credential BPOINT expects.' },
      { key: 'secret', label: 'Password', secret: true, required: true, hint: 'The BPOINT API password. Stored encrypted and never shown again.' },
      { key: 'publicBaseUrl', label: 'This council\'s web address for LGERP', required: true, hint: 'For example https://lgerp.yourcouncil.nsw.gov.au. BPOINT sends the browser back here after the card, so it must be the https address staff and residents reach LGERP\'s server on.' },
      { key: 'apiUrl', label: 'API address', hint: 'Leave blank to use BPOINT\'s own address.' },
    ],
    defaultApiUrl: 'https://www.bpoint.com.au/webapi/v3',
    authorises: true,
  },
  {
    code: 'EWAY',
    name: 'eWAY payment page',
    bank: 'Bendigo Bank (and other banks that offer eWAY)',
    capture: 'hosted-page',
    pciScope:
      'Narrowest. The card is typed into eWAY\'s own Responsive Shared Page, on eWAY\'s own address, so no card number ever reaches this council\'s servers and the council qualifies for the short self-assessment (SAQ A). '
      + 'Each payment carries its payment type (for example RATES or a fee code) in the description eWAY holds, for the bank reconciliation. Refunds go through eWAY against the original transaction.',
    credentials: [
      { key: 'username', label: 'API key', required: true, hint: 'The Rapid API key from eWAY MYeWAY, Settings, API key. Not a staff login.' },
      { key: 'secret', label: 'API password', secret: true, required: true, hint: 'The Rapid API password set beside the key. Stored encrypted and never shown again.' },
      { key: 'publicBaseUrl', label: 'This council\'s web address for LGERP', required: true, hint: 'For example https://lgerp.yourcouncil.nsw.gov.au. eWAY sends the browser back here after the card, so it must be the https address staff and residents reach LGERP\'s server on.' },
      { key: 'apiUrl', label: 'API address', hint: 'Leave blank to use eWAY\'s live address. For eWAY\'s sandbox use https://api.sandbox.ewaypayments.com.' },
    ],
    defaultApiUrl: 'https://api.ewaypayments.com',
    authorises: true,
  },
  {
    code: 'NABTRANSACT',
    name: 'NAB Transact',
    bank: 'National Australia Bank',
    capture: 'browser-post',
    pciScope:
      'Narrow. The resident\'s browser posts the card straight to NAB, so no card number reaches this council\'s servers — but the page the card is typed into is served by the council, which keeps the page itself in scope (SAQ A-EP).',
    credentials: [
      { key: 'username', label: 'Merchant code', required: true, hint: 'The short alphanumeric code NAB Transact allocated, in the form ABC0010. Not the eight-digit merchant number.' },
      { key: 'secret', label: 'Transaction password', secret: true, required: true, hint: 'The transaction processing password from NAB Transact. Stored encrypted and never shown again.' },
      { key: 'publicBaseUrl', label: 'This council\'s public web address', required: true, hint: 'For example https://payments.yourcouncil.nsw.gov.au. NAB posts the result of every payment back to it, so it has to be reachable from the internet. NAB will not accept an address on this machine.' },
      { key: 'resultAllowFrom', label: 'Accept results only from', hint: 'Optional but worth setting. The addresses NAB posts results from, separated by commas, or a prefix such as 203.0.113. NAB does not sign its results, so this is the only way to be sure one came from the bank. Ask NAB for its ranges. Leave blank to accept from anywhere.' },
      { key: 'merchantId', label: 'Merchant number', hint: 'The eight-digit number. Needed only if the council has Fraud Guard.' },
      { key: 'apiUrl', label: 'API address', hint: 'Leave blank to use NAB\'s own address. Test and live are the same address under different paths, chosen by the operating mode above.' },
    ],
    defaultApiUrl: 'https://transact.nab.com.au',
    authorises: true,
  },
  {
    code: 'BPOINT',
    name: 'BPOINT',
    bank: 'Commonwealth Bank',
    capture: 'server-post',
    pciScope:
      'Widest. The card number and security number are sent to this council\'s own server and forwarded to the bank, which puts the server, its logs and its backups inside the cardholder-data environment and means the full annual assessment (SAQ D). '
      + 'BPOINT\'s own payment page narrows this to SAQ A: choose BPOINT payment page instead.',
    credentials: [
      { key: 'username', label: 'Username', required: true, hint: 'The BPOINT API username, not a staff login.' },
      { key: 'merchantId', label: 'Merchant number', required: true, hint: 'The BPOINT merchant number. It forms part of the credential BPOINT expects.' },
      { key: 'secret', label: 'Password', secret: true, required: true, hint: 'The BPOINT API password. Stored encrypted and never shown again.' },
      { key: 'billerCode', label: 'Biller code', hint: 'For BPAY. Not used by card payments.' },
      { key: 'apiUrl', label: 'API address', hint: 'Leave blank to use BPOINT\'s own address.' },
    ],
    defaultApiUrl: 'https://www.bpoint.com.au/webapi/v3',
    authorises: true,
  },
  {
    code: 'COUNTER',
    name: 'Counter / EFTPOS',
    bank: 'Whichever terminal is on the counter',
    capture: 'none',
    pciScope:
      'None, as far as this system is concerned. The card is read by the bank\'s own terminal and this system only records the receipt, which is why it is the right way to take a card at the counter.',
    credentials: [],
    authorises: false,
  },
  {
    code: 'MANUAL',
    name: 'Manual / Other',
    bank: 'None',
    capture: 'none',
    pciScope: 'None. A record of a payment taken somewhere else — a cheque, a bank transfer, a payment made at Australia Post.',
    credentials: [],
    authorises: false,
  },
];

const BY_CODE = new Map(GATEWAY_CATALOGUE.map((d) => [d.code, d]));

export function describeGateway(code: string): GatewayDescriptor | null {
  return BY_CODE.get(String(code || '').toUpperCase()) || null;
}

@Injectable()
export class GatewayRegistry {
  private readonly log = new Logger('GatewayRegistry');

  /**
   * One adapter instance per gateway, for the life of the process.
   *
   * They hold no per-council state — everything they need arrives in the
   * `GatewayContext` — which is what makes one instance safe to share and is
   * worth stating, because an adapter that cached a credential between calls
   * would serve one council's merchant facility to another.
   */
  private readonly adapters = new Map<string, GatewayAdapter>([
    ['PAYWAY', new PaywayAdapter()],
    ['NABTRANSACT', new NabTransactAdapter()],
    ['BPOINT', new BpointAdapter()],
    ['BPOINT_HOSTED', new BpointHostedAdapter()],
    ['EWAY', new EwayAdapter()],
  ]);

  constructor(private readonly tenant: TenantService) {}

  /** The adapter for a gateway code, or null for one that only records
   *  payments taken elsewhere (counter, manual) or one not built yet. */
  adapterFor(code: string): GatewayAdapter | null {
    return this.adapters.get(String(code || '').toUpperCase()) || null;
  }

  /** The catalogue, for the settings screen. */
  catalogue(): GatewayDescriptor[] { return GATEWAY_CATALOGUE; }

  /**
   * Load a council's gateway row and decrypt its credential.
   *
   * The credential is read HERE and nowhere else, at the moment it is needed,
   * and the resolved object it lands in never leaves this module's callers —
   * `listGateways` builds its own answer from a separate query that does not
   * select the column at all. A single function that both served the settings
   * screen and carried the secret would eventually return the secret to the
   * settings screen, and nobody would notice until it was in somebody's browser.
   */
  async resolve(council: string, code?: string | null): Promise<ResolvedGateway | null> {
    const rows = await this.tenant.query<any>(council,
      `SELECT id, code::text AS code, name, mode, merchant_id AS "merchantId", biller_code AS "billerCode",
              surcharge_percent AS "surchargePercent", is_active AS "isActive", is_default AS "isDefault",
              api_url AS "apiUrl", api_username AS "username", api_publishable AS "publishableKey",
              api_secret AS "storedSecret", config
         FROM property.payment_gateway
        WHERE ($1::text IS NULL AND is_default) OR upper(code::text) = upper($1::text)
        ORDER BY is_default DESC LIMIT 1`, [code || null]);
    const g = rows[0];
    if (!g) return null;
    const cfg = g.config || {};

    /* The credential moved out of the `config` jsonb blob and into its own
       column in migration 0307 so that it could be sealed by the vault like
       every other stored secret in this product. Until that migration ran it was
       PLAINTEXT, in a jsonb column, in every database backup — the only major
       secret here that was not encrypted at rest, and the one that can take
       money. `config.password` is still read as a fallback purely so an install
       part-way through an upgrade keeps working; the migration empties it. */
    let secret: string | null = null;
    const stored = g.storedSecret || null;
    if (stored) {
      secret = await secrets.readOrNull(
        this.tenant, council, SECRET.paymentGatewaySecret(council, g.code), stored);
      if (!secret) {
        this.log.error(
          `${council}: the ${g.name} gateway credential could not be decrypted. `
          + 'Re-enter it under Administration, Payment gateways, or restore the keyring file. Card payments through this gateway will fail until then.');
      }
    } else if (cfg.password) {
      secret = String(cfg.password);
    }

    return {
      id: g.id,
      code: String(g.code).toUpperCase(),
      name: g.name,
      mode: g.mode === 'live' ? 'live' : 'simulator',
      merchantId: g.merchantId || null,
      billerCode: g.billerCode || null,
      surchargePercent: g.surchargePercent != null ? Number(g.surchargePercent) : null,
      isActive: g.isActive !== false,
      isDefault: !!g.isDefault,
      apiUrl: g.apiUrl || cfg.apiUrl || describeGateway(g.code)?.defaultApiUrl || null,
      username: g.username || cfg.username || null,
      publishableKey: g.publishableKey || null,
      secret,
      config: cfg,
    };
  }
}
