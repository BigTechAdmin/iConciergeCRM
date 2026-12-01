import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { assertConfiguredUrl } from '../common/http-client';
import { FinanceService } from '../finance/finance.service';
import { FeesService } from '../fees/fees.service';
import { ArService } from '../ar/ar.service';
import { GatewayService } from './gateway.service';
import { describeGateway } from './gateway.registry';
import { secrets, SECRET } from '../identity/secret-store';


import { round2 } from '../common/money';
const BANK = '1100';   // Cash at Bank
const GST = '2200';    // GST Collected
const BOND = '2500';   // Bonds & Deposits Held
const DEBTORS = '1210'; // Sundry Debtors Control (AR)
const FEE_REVENUE = '4400'; // default User Charges & Fees

/**
 * Payments & transactions — one register for every payment and refund, capturing
 * full gateway integration details (BPOINT / eWAY / counter / manual). Payments
 * attach to a fee charge (from the fees module) or stand alone; refunds (full,
 * partial and bond) link back to the original and reverse the ledger. Everything
 * posts to the GL so the register reconciles to the bank + revenue + bond accounts.
 */
@Injectable()
export class PaymentsService {
  constructor(private readonly tenant: TenantService, private readonly finance: FinanceService, private readonly fees: FeesService, private readonly ar: ArService, private readonly gateway: GatewayService) {}

  // ---- Gateways (integration settings) --------------------------------------
  /**
   * List gateways for the administration screen.
   *
   * `api_secret` IS NOT IN THIS QUERY AT ALL, and that is deliberate rather than
   * incidental. The previous version selected the whole `config` blob — which
   * held the password — and then stripped it in JavaScript on the way out. That
   * works until somebody adds a field, or logs the row, or returns it from a
   * second code path, and then a council's merchant credential is in a browser.
   * Not selecting the column is the version of this that cannot be undone by a
   * later edit. `GatewayRegistry.resolve` is the one place that reads it.
   *
   * The screen is told the gateway's capture model and what that costs the
   * council in compliance, from the catalogue, because the choice on this screen
   * is a PCI DSS decision and nothing else on it says so.
   */
  async listGateways(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT id, code::text AS code, name, mode, merchant_id AS "merchantId", biller_code AS "billerCode",
              surcharge_percent AS "surchargePercent", is_active AS "isActive", is_default AS "isDefault",
              api_url AS "apiUrl", api_username AS "username", api_publishable AS "publishableKey",
              api_secret IS NOT NULL AND api_secret <> '' AS "hasSecret",
              config
         FROM property.payment_gateway ORDER BY is_default DESC, name`);
    return rows.map((g) => {
      const cfg = g.config || {};
      const { config, ...rest } = g;
      const d = describeGateway(g.code);
      return {
        ...rest,
        currency: cfg.currency || null,
        /* Not secrets: an address the bank posts to, and a list of addresses it
           posts from. An administrator who cannot see what they typed cannot
           tell a working value from a typo. */
        publicBaseUrl: cfg.publicBaseUrl || null,
        resultAllowFrom: cfg.resultAllowFrom || null,
        testMode: cfg.testMode === true,
        txnType: cfg.txnType || null,
        txnSubType: cfg.txnSubType || null,
        /* Kept under the old name as well. The settings screen in a council's
           browser may be a cached build from before this change, and a field
           that silently became undefined would show "no credential stored" for a
           gateway that has one — inviting somebody to re-type a credential they
           did not need to. */
        hasPassword: rest.hasSecret,
        bank: d?.bank || null,
        capture: d?.capture || null,
        pciScope: d?.pciScope || null,
        credentials: d?.credentials || [],
        canAuthorise: d ? d.authorises : true,
        /* Whether this build can actually talk to it, which is not the same as
           whether the catalogue knows about it. A council switching a gateway to
           live mode should be told before it tries to take a payment, not after. */
        implemented: !!this.gateway.catalogue().find((x) => x.code === g.code && x.authorises)
          && !!describeGateway(g.code),
      };
    });
  }

  /** The gateways this build can be configured for, for the screen's "add"
   *  picker and for the setting-up-your-council wizard. */
  gatewayCatalogue() { return this.gateway.catalogue(); }

  /** Test the connection to one gateway. No card, no money: it signs in and
   *  reports what the bank said. See GatewayService.verifyGateway. */
  verifyGateway(council: string, code: string) { return this.gateway.verifyGateway(council, String(code || '').toUpperCase()); }

  /** One real transaction against the bank's TEST facility. Test mode is forced
   *  on, the amount is capped, and nothing is recorded as a payment. See
   *  GatewayService.testTransaction. */
  testGatewayTransaction(council: string, code: string, dto: any) {
    return this.gateway.testTransaction(council, String(code || '').toUpperCase(), dto || {});
  }

  async saveGateway(council: string, userId: string | null, dto: any) {
    const code = dto.id
      ? String((await this.tenant.query<any>(council, `SELECT code::text AS code FROM property.payment_gateway WHERE id=$1`, [dto.id]))[0]?.code || '').toUpperCase()
      : String(dto.code || dto.name).trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_');
    if (!code) throw new NotFoundException('Gateway not found');

    /* THE MOST IMPORTANT LINE IN THIS METHOD. Every live card authorisation
       posts the full card number, the CVV, the expiry and the gateway's own
       credential to this address. It was stored with no validation at all and
       needed only `finance.edit` - not an administrator - so one officer could
       have had every resident's card details delivered to a host of their
       choosing, and the first sign of it would have been a breach notification.
       https only, for the same reason. */
    let apiUrl: string | null | undefined;
    if (dto.apiUrl !== undefined) {
      apiUrl = dto.apiUrl ? String(dto.apiUrl).trim() : null;
      if (apiUrl) await assertConfiguredUrl(apiUrl, 'payment gateway', { requireHttps: true, when: 'saving' });
    }

    /* Sealed BEFORE the transaction opens, because sealing can fail — a lost or
       unreadable keyring — and a gateway row saved with an unsealed credential
       beside a sealed one is the state that is hardest to recover from. Failing
       with nothing written is the better half of that choice.

       A blank value leaves the stored credential alone. That is what makes it
       possible to edit a gateway's name without re-typing a credential nobody
       can read back, and it is why the screen shows "stored" rather than dots. */
    let sealed: string | null = null;
    const supplied = dto.secret !== undefined ? dto.secret : dto.password;
    if (supplied) {
      sealed = await secrets.seal(this.tenant, council, SECRET.paymentGatewaySecret(council, code), String(supplied));
    }

    return this.tenant.withUser(council, userId, async (c) => {
      if (dto.isDefault) await c.query(`UPDATE property.payment_gateway SET is_default=false WHERE is_default`);
      const mode = dto.mode === 'live' ? 'live' : 'simulator';
      const cfgPatch: any = {};
      if (dto.currency !== undefined) cfgPatch.currency = dto.currency || null;
      if (dto.customerNumberPrefix !== undefined) cfgPatch.customerNumberPrefix = dto.customerNumberPrefix || null;
      if (dto.surchargeCustomerNumber !== undefined) cfgPatch.surchargeCustomerNumber = dto.surchargeCustomerNumber || null;
      /* NAB Transact's two. In the config blob rather than their own columns
         because one gateway of three needs them, but declared in the catalogue
         like every other credential so the screen still draws itself. */
      if (dto.resultAllowFrom !== undefined) cfgPatch.resultAllowFrom = dto.resultAllowFrom || null;
      /* ---- THE BANK'S OWN TEST FACILITY ---------------------------------
         Not the same thing as this product's simulator, and the difference is
         the whole reason it exists. The simulator answers payments ITSELF and
         contacts nobody, which proves this product works and proves nothing
         about the council's merchant facility. Test mode is a REAL call to the
         REAL bank against the bank's test merchant: the credential, the
         network, the request shape and the bank's own validation are all
         exercised, and no money moves. It is the step every council does first
         and the one thing this product could not do. */
      if (dto.testMode !== undefined) cfgPatch.testMode = dto.testMode === true;
      if (dto.txnType !== undefined) cfgPatch.txnType = dto.txnType || null;
      if (dto.txnSubType !== undefined) cfgPatch.txnSubType = dto.txnSubType || null;
      if (dto.publicBaseUrl !== undefined) {
        const pub = dto.publicBaseUrl ? String(dto.publicBaseUrl).trim().replace(/\/+$/, '') : null;
        /* The address a bank is told to post a payment result to. Validated on
           the way in for the same reason the API endpoint is: it is typed by a
           person, it ends up in a request to a bank, and a mistyped one sends
           every resident's payment outcome somewhere nobody is reading. */
        if (pub) await assertConfiguredUrl(pub, 'public web address', { requireHttps: true, when: 'saving' });
        cfgPatch.publicBaseUrl = pub;
      }
      const surcharge = dto.surchargePercent != null && dto.surchargePercent !== '' ? Number(dto.surchargePercent) : null;
      if (dto.id) {
        await c.query(
          `UPDATE property.payment_gateway
              SET name=$2, mode=$3, merchant_id=$4, biller_code=$5, surcharge_percent=$6, is_active=$7, is_default=$8,
                  config = coalesce(config,'{}'::jsonb) || $9::jsonb,
                  api_url = CASE WHEN $10::boolean THEN $11 ELSE api_url END,
                  api_username = CASE WHEN $12::boolean THEN $13 ELSE api_username END,
                  api_publishable = CASE WHEN $14::boolean THEN $15 ELSE api_publishable END,
                  api_secret = COALESCE($16, api_secret)
            WHERE id=$1`,
          [dto.id, dto.name, mode, dto.merchantId || null, dto.billerCode || null, surcharge,
           dto.isActive !== false, !!dto.isDefault, JSON.stringify(cfgPatch),
           apiUrl !== undefined, apiUrl ?? null,
           dto.username !== undefined, dto.username || null,
           dto.publishableKey !== undefined, dto.publishableKey || null,
           sealed]);
        return { id: dto.id };
      }
      const r = await c.query(
        `INSERT INTO property.payment_gateway
           (code, name, mode, merchant_id, biller_code, surcharge_percent, is_active, is_default, config,
            api_url, api_username, api_publishable, api_secret)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13)
         /* EVERY field the caller supplied, not a subset.

            The previous version updated only the name, the mode and the config
            blob on conflict - which meant configuring a gateway that was already
            seeded in the table silently discarded "active", "default", the
            merchant number, the biller code and the surcharge. The screen said
            saved, the row said inactive, and the next payment said "the PayWay
            gateway is inactive" with nothing to explain why. It is exactly the
            shape of bug an upsert invites: the INSERT list is the complete set
            and the DO UPDATE list is whatever somebody remembered.

            The three credential columns keep their COALESCE, because for those
            a blank genuinely does mean "leave what is there" - that is how an
            administrator renames a gateway without re-typing a credential
            nobody can read back. */
         ON CONFLICT (code) DO UPDATE SET
            name=EXCLUDED.name, mode=EXCLUDED.mode,
            merchant_id=EXCLUDED.merchant_id, biller_code=EXCLUDED.biller_code,
            surcharge_percent=EXCLUDED.surcharge_percent,
            is_active=EXCLUDED.is_active, is_default=EXCLUDED.is_default,
            config=coalesce(property.payment_gateway.config,'{}'::jsonb)||EXCLUDED.config,
            api_url=COALESCE(EXCLUDED.api_url, property.payment_gateway.api_url),
            api_username=COALESCE(EXCLUDED.api_username, property.payment_gateway.api_username),
            api_publishable=COALESCE(EXCLUDED.api_publishable, property.payment_gateway.api_publishable),
            api_secret=COALESCE(EXCLUDED.api_secret, property.payment_gateway.api_secret)
         RETURNING id`,
        [code, dto.name, mode, dto.merchantId || null, dto.billerCode || null, surcharge,
         dto.isActive !== false, !!dto.isDefault, JSON.stringify(cfgPatch),
         apiUrl ?? null, dto.username || null, dto.publishableKey || null, sealed]);
      return { id: r.rows[0].id };
    });
  }

  // ---- The register ---------------------------------------------------------
  listTransactions(council: string, q: { id?: string; action?: string; status?: string; customerId?: string; gateway?: string; q?: string; limit?: string; paymentType?: string }) {
    const where: string[] = []; const params: any[] = [];
    if (q.id) { params.push(q.id); where.push(`t.id=$${params.length}`); }
    if (q.action) { params.push(q.action); where.push(`t.action=$${params.length}`); }
    if (q.status) { params.push(q.status); where.push(`t.status=$${params.length}`); }
    if (q.customerId) { params.push(q.customerId); where.push(`t.customer_id=$${params.length}`); }
    if (q.gateway) { params.push(q.gateway); where.push(`t.gateway_code=$${params.length}`); }
    if (q.paymentType) { params.push(String(q.paymentType).toUpperCase()); where.push(`t.payment_type=$${params.length}`); }
    if (q.q) { params.push(`%${q.q}%`); const i = params.length; where.push(`(t.council_receipt ILIKE $${i} OR t.bank_receipt ILIKE $${i} OR t.bank_trans_no ILIKE $${i} OR t.payment_for ILIKE $${i} OR t.regarding ILIKE $${i} OR t.card_holder ILIKE $${i} OR cust.full_name ILIKE $${i})`); }
    const wsql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const limit = Math.max(1, Math.min(Number(q.limit) || 500, 2000));
    return this.tenant.query(council,
      `SELECT t.id, t.council_receipt AS "councilReceipt", t.action, t.status,
              cust.full_name AS "customer", t.card_holder AS "cardHolder", t.payment_for AS "paymentFor", t.regarding,
              u.display_name AS "createdBy", t.amount, t.gst_amount AS "gstAmount", t.surcharge_amount AS "surchargeAmount",
              t.is_bond AS "isBond", t.method, t.gateway_code AS "gateway",
              t.bank_receipt AS "bankReceipt", t.bank_trans_no AS "bankTransNo", t.original_trans_no AS "originalTransNo",
              t.card_type AS "cardType", t.card_last4 AS "cardLast4", t.auth_code AS "authCode", t.crn,
              t.gateway_response_code AS "responseCode", t.gateway_response_text AS "responseText",
              t.refunded_amount AS "refundedAmount", (t.amount - t.refunded_amount) AS "refundable",
              t.processed_on AS "processedOn", t.notes, t.payment_type AS "paymentType"
         FROM property.payment_transaction t
         LEFT JOIN property.customer cust ON cust.id=t.customer_id
         LEFT JOIN platform.app_user u ON u.id=t.created_by
         ${wsql}
        ORDER BY t.processed_on DESC, t.created_at DESC LIMIT ${limit}`, params);
  }

  /** Takings by payment type, for the bank reconciliation (the Lockhart
   *  demonstration: "a specific identifier ... this is a cat registration,
   *  this is a dog registration, this is rates"). */
  async byPaymentType(council: string, q: { from?: string; to?: string; gateway?: string }) {
    const params: any[] = []; const where: string[] = [`t.status = 'approved'`];
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(q.from || ''))) { params.push(q.from); where.push(`t.processed_on::date >= $${params.length}`); }
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(q.to || ''))) { params.push(q.to); where.push(`t.processed_on::date <= $${params.length}`); }
    if (q.gateway) { params.push(q.gateway); where.push(`t.gateway_code = $${params.length}`); }
    const rows = await this.tenant.query<any>(council,
      `SELECT COALESCE(t.payment_type, 'PAYMENT') AS "paymentType", count(*)::int AS "count",
              COALESCE(sum(t.amount),0) AS "amount", COALESCE(sum(t.surcharge_amount),0) AS "surcharge"
         FROM property.payment_transaction t WHERE ${where.join(' AND ')}
        GROUP BY 1 ORDER BY 1`, params);
    const total = rows.reduce((x, r) => x + Number(r.amount), 0);
    return { rows: rows.map((r) => ({ ...r, amount: Math.round(Number(r.amount) * 100) / 100, surcharge: Math.round(Number(r.surcharge) * 100) / 100 })), total: Math.round(total * 100) / 100 };
  }

  async getTransaction(council: string, id: string) {
    const t = (await this.listTransactions(council, { id }))[0];
    if (!t) throw new NotFoundException('Transaction not found');
    return t;
  }

  // ---- Take a payment -------------------------------------------------------
  /**
   * Record a payment. Either pays an existing fee charge (feeChargeId), raises &
   * pays a fee (feeId + quantity), or is ad-hoc (amount + paymentFor). Captures
   * the gateway result and posts the money to the GL.
   */
  async takePayment(council: string, userId: string | null, dto: any) {
    // Paying down an existing AR invoice (e.g. a venue-hire invoice raised on
    // booking approval): the revenue + GST were already recognised when the
    // invoice was raised, so the money posts Dr Bank / Cr Debtors and settles AR.
    if (dto.arInvoiceId) return this.takeArInvoicePayment(council, userId, dto);
    /* The fee is QUOTED here, outside the transaction, so that the charge itself
       can be raised inside it. `raiseFee` opens its own connection and commits the
       charge immediately, which meant a payment that failed afterwards rolled
       back and left an outstanding charge behind for money nobody took. The quote
       is a read, so doing it first costs nothing and is not part of the write. */
    const feeQuote = (!dto.feeChargeId && dto.feeId)
      ? { fyId: (await this.fees.currentYearId(council)), quote: await this.fees.quoteFee(council, dto.feeId, dto.quantity ?? 1) }
      : null;
    return this.tenant.withUser(council, userId, async (c) => {
      // resolve the charge / amount being paid
      let chargeId: string | null = dto.feeChargeId || null;
      let feeGlAccount = FEE_REVENUE;
      let paymentFor = dto.paymentFor || null;
      let isBond = !!dto.isBond;
      let grossTotal: number, gstOfCharge = 0, chargeGross = 0;

      if (!chargeId && dto.feeId && feeQuote) {
        // On THIS connection, so the charge and the payment are one event.
        const raised = await this.fees.raiseFeeOn(c, userId,
          { feeId: dto.feeId, quantity: dto.quantity, customerId: dto.customerId, moduleCode: dto.moduleCode, sourceRecordId: dto.sourceRecordId, regarding: dto.regarding },
          feeQuote.fyId, feeQuote.quote);
        chargeId = raised.id;
      }
      if (chargeId) {
        // FOR UPDATE OF fc: the balance read here decides how much of the payment
        // is taken (the clamp below), and the charge is written back further down.
        // The write itself is atomic (`amount_paid = amount_paid + $2`) but the
        // CLAMP was not: two counter staff part-paying the same charge at once each
        // read balance 100, each took 100, and the charge finished overpaid with a
        // negative balance and status 'paid'. Locking the charge row for the life of
        // this transaction makes the second one wait and re-clamp against what is
        // really left. Only `fc` is locked — `f` is the shared fee definition, and
        // locking it would block fee maintenance behind every counter payment.
        const ch = (await c.query(
          `SELECT fc.amount, fc.gst_amount, fc.amount_paid, fc.balance, fc.is_bond, fc.status, f.name AS fee_name, f.gl_account_code
             FROM property.fee_charge fc JOIN property.fee f ON f.id=fc.fee_id WHERE fc.id=$1 FOR UPDATE OF fc`, [chargeId])).rows[0];
        if (!ch) throw new NotFoundException('Fee charge not found');
        if (['paid', 'waived', 'cancelled', 'refunded'].includes(ch.status)) throw new BadRequestException(`This charge is ${ch.status} and can't take a payment.`);
        chargeGross = round2(Number(ch.amount) + Number(ch.gst_amount));
        gstOfCharge = Number(ch.gst_amount);
        isBond = ch.is_bond;
        feeGlAccount = ch.gl_account_code || FEE_REVENUE;
        paymentFor = paymentFor || ch.fee_name;
        const outstanding = round2(Number(ch.balance));
        grossTotal = dto.amount != null && dto.amount !== '' ? Math.min(round2(Number(dto.amount)), outstanding) : outstanding;
        if (grossTotal <= 0) throw new BadRequestException('Nothing left to pay on this charge.');
      } else {
        grossTotal = round2(Number(dto.amount));
        if (!grossTotal || grossTotal <= 0) throw new BadRequestException('Enter a payment amount greater than zero.');
        chargeGross = grossTotal;
        gstOfCharge = isBond ? 0 : (dto.gstAmount != null ? round2(Number(dto.gstAmount)) : 0);
        if (!paymentFor) throw new BadRequestException('Enter what the payment is for.');
      }

      // GST for THIS payment (prorated if a part payment of the charge)
      const gst = isBond ? 0 : round2(gstOfCharge * (chargeGross ? grossTotal / chargeGross : 1));
      const surcharge = dto.surchargeAmount != null && dto.surchargeAmount !== '' ? round2(Number(dto.surchargeAmount)) : 0;

      // gateway result — a real integration fills these; a declined result is recorded, not posted
      const status = dto.status === 'declined' ? 'declined' : dto.status === 'pending' ? 'pending' : 'approved';
      const receipt = (await c.query(`SELECT meta.next_sequence_value('PAYMENT_RECEIPT_NUMBER') AS v`)).rows[0].v;

      let glJournalId: string | null = null;
      if (status === 'approved') {
        const net = round2(grossTotal - gst);
        const lines = isBond
          ? [{ accountCode: BANK, debit: grossTotal + surcharge, credit: 0 }, { accountCode: BOND, debit: 0, credit: grossTotal }]
          : [{ accountCode: BANK, debit: grossTotal + surcharge, credit: 0 }, { accountCode: feeGlAccount, debit: 0, credit: net }, ...(gst ? [{ accountCode: GST, debit: 0, credit: gst }] : [])];
        if (surcharge) lines.push({ accountCode: FEE_REVENUE, debit: 0, credit: surcharge });
        const j = await this.finance.postSubledgerJournal(c, userId, { narration: `Receipt ${receipt} — ${paymentFor || 'payment'}`, source: 'payment', lines });
        glJournalId = j?.id || null;
      }

      const r = await c.query(
        `INSERT INTO property.payment_transaction
           (council_receipt, action, status, customer_id, card_holder, fee_charge_id, payment_for, regarding, module_code, source_record_id,
            amount, gst_amount, surcharge_amount, is_bond, method, gateway_code, bank_receipt, bank_trans_no,
            card_type, card_last4, auth_code, crn, gateway_response_code, gateway_response_text, processed_on, gl_journal_id, notes, created_by)
         VALUES ($1,'payment',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,COALESCE($24::timestamptz, now()),$25,$26,$27)
         RETURNING id, council_receipt AS "councilReceipt"`,
        [receipt, status, dto.customerId || null, dto.cardHolder || null, chargeId, paymentFor, dto.regarding || null, dto.moduleCode || null, dto.sourceRecordId || null,
         grossTotal, gst, surcharge, isBond, dto.method || 'card', dto.gateway || dto.gatewayCode || null, dto.bankReceipt || null, dto.bankTransNo || null,
         dto.cardType || null, dto.cardLast4 || null, dto.authCode || null, dto.crn || null, dto.responseCode || null, dto.responseText || null,
         dto.processedOn || null, glJournalId, dto.notes || null, userId]);

      // update the fee charge (only for approved payments)
      if (chargeId && status === 'approved') {
        await c.query(
          `UPDATE property.fee_charge
              SET amount_paid = amount_paid + $2,
                  balance = (amount + gst_amount) - (amount_paid + $2),
                  status = CASE WHEN (amount + gst_amount) - (amount_paid + $2) <= 0 THEN 'paid' ELSE 'part_paid' END
            WHERE id=$1`, [chargeId, grossTotal]);
      }
      return { id: r.rows[0].id, councilReceipt: r.rows[0].councilReceipt, status, amount: grossTotal, gstAmount: gst, isBond };
    });
  }

  /**
   * Take a payment against an existing AR invoice. Posts Dr Bank / Cr Debtors
   * Control (revenue/GST were recognised at invoice time), settles the invoice via
   * the AR sub-ledger, and records the receipt in this same payments register so
   * counter/card/gateway payments and their bank movement reconcile in one place.
   */
  async takeArInvoicePayment(council: string, userId: string | null, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      // FOR UPDATE OF i: same defect as a fee charge. The balance read here is what
      // the payment is clamped to, and the invoice is written down later in this
      // same transaction (via ArService.recordReceiptInTxn). Unlocked, two staff
      // taking a card payment on the same invoice at once both saw the full
      // outstanding balance, both took it, and the debtor was charged twice for one
      // debt. `d` is not locked — nothing here decides anything from the debtor row.
      const inv = (await c.query(
        `SELECT i.id, i.invoice_number, i.balance, i.total, i.gst, i.status, i.description, d.id AS debtor_id, d.customer_id
           FROM property.ar_invoice i JOIN property.ar_debtor d ON d.id=i.debtor_id WHERE i.id=$1 FOR UPDATE OF i`, [dto.arInvoiceId])).rows[0];
      if (!inv) throw new NotFoundException('Invoice not found');
      if (inv.status === 'cancelled') throw new BadRequestException('This invoice is cancelled and cannot take a payment.');
      // Lock ordering. meta.next_sequence_value() takes a row lock held to COMMIT,
      // and this transaction takes three of them (payment receipt, GL journal, AR
      // receipt) before recordReceiptInTxn touches any invoice. AR's rule is that a
      // transaction acquires EVERY ar_invoice lock it will need, in id order, before
      // its first sequence number — so take the allocation set now rather than
      // letting recordReceiptInTxn take it after the sequences and deadlock against
      // a concurrent AR receipt that locked those same invoices first.
      await this.ar.lockOpenInvoices(c, inv.debtor_id, [inv.id]);
      const outstanding = round2(Number(inv.balance));
      if (outstanding <= 0) throw new BadRequestException('This invoice is already paid in full.');
      const grossTotal = dto.amount != null && dto.amount !== '' ? Math.min(round2(Number(dto.amount)), outstanding) : outstanding;
      if (grossTotal <= 0) throw new BadRequestException('Enter a payment amount greater than zero.');
      // GST portion of THIS payment, prorated from the invoice (for the receipt record only).
      const gst = round2(Number(inv.gst) * (Number(inv.total) ? grossTotal / Number(inv.total) : 0));
      const surcharge = dto.surchargeAmount != null && dto.surchargeAmount !== '' ? round2(Number(dto.surchargeAmount)) : 0;
      const paymentFor = dto.paymentFor || inv.description || `Invoice ${inv.invoice_number}`;
      const customerId = dto.customerId || inv.customer_id || null;

      const status = dto.status === 'declined' ? 'declined' : dto.status === 'pending' ? 'pending' : 'approved';
      const receipt = (await c.query(`SELECT meta.next_sequence_value('PAYMENT_RECEIPT_NUMBER') AS v`)).rows[0].v;

      let glJournalId: string | null = null;
      if (status === 'approved') {
        const lines = [
          { accountCode: BANK, debit: grossTotal + surcharge, credit: 0 },
          { accountCode: DEBTORS, debit: 0, credit: grossTotal },
          ...(surcharge ? [{ accountCode: FEE_REVENUE, debit: 0, credit: surcharge }] : []),
        ];
        const j = await this.finance.postSubledgerJournal(c, userId, { narration: `Receipt ${receipt} — invoice ${inv.invoice_number}`, source: 'payment', lines });
        glJournalId = j?.id || null;
        // Settle the AR side (allocate to this invoice; caller owns the GL above).
        await this.ar.recordReceiptInTxn(c, userId, { debtorId: inv.debtor_id, amount: grossTotal, glJournalId, reference: receipt, method: dto.method || 'card', invoiceId: inv.id });
      }

      const r = await c.query(
        `INSERT INTO property.payment_transaction
           (council_receipt, action, status, customer_id, card_holder, ar_invoice_id, payment_for, regarding, module_code, source_record_id,
            amount, gst_amount, surcharge_amount, is_bond, method, gateway_code, bank_receipt, bank_trans_no,
            card_type, card_last4, auth_code, crn, gateway_response_code, gateway_response_text, processed_on, gl_journal_id, notes, created_by)
         VALUES ($1,'payment',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,false,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,COALESCE($23::timestamptz, now()),$24,$25,$26)
         RETURNING id, council_receipt AS "councilReceipt"`,
        [receipt, status, customerId, dto.cardHolder || null, inv.id, paymentFor, dto.regarding || null, dto.moduleCode || 'ar', dto.sourceRecordId || null,
         grossTotal, gst, surcharge, dto.method || 'card', dto.gateway || dto.gatewayCode || null, dto.bankReceipt || null, dto.bankTransNo || null,
         dto.cardType || null, dto.cardLast4 || null, dto.authCode || null, dto.crn || null, dto.responseCode || null, dto.responseText || null,
         dto.processedOn || null, glJournalId, dto.notes || null, userId]);

      return { id: r.rows[0].id, councilReceipt: r.rows[0].councilReceipt, status, amount: grossTotal, gstAmount: gst, surchargeAmount: surcharge, arInvoiceId: inv.id, invoiceBalance: round2(outstanding - (status === 'approved' ? grossTotal : 0)) };
    });
  }

  // ---- Refunds (full, partial, bond) ----------------------------------------
  async refund(council: string, userId: string | null, transactionId: string, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      // FOR UPDATE: refunded_amount is read here, the "is this refund too large"
      // guard below is decided from it, and it is written back at the end of this
      // transaction. Unlocked, two staff refunding the same $200 receipt at once
      // both read refunded_amount 0, both passed the guard, both posted a $200
      // refund journal and both wrote refunded_amount=200 — the council paid out
      // $400 while the register showed a single $200 refund. Holding the row for
      // the whole transaction makes the second refund see the first one's total.
      const o = (await c.query(`SELECT * FROM property.payment_transaction WHERE id=$1 FOR UPDATE`, [transactionId])).rows[0];
      if (!o) throw new NotFoundException('Transaction not found');
      if (o.action !== 'payment') throw new BadRequestException('Only a payment can be refunded.');
      if (o.status !== 'approved') throw new BadRequestException('Only an approved payment can be refunded.');
      const remaining = round2(Number(o.amount) - Number(o.refunded_amount));
      if (remaining <= 0) throw new BadRequestException('This payment has already been fully refunded.');
      const refund = dto.amount != null && dto.amount !== '' ? round2(Number(dto.amount)) : remaining;
      if (refund <= 0) throw new BadRequestException('Enter a refund amount greater than zero.');
      if (refund > remaining + 0.0001) throw new BadRequestException(`Refund can't exceed the ${remaining.toFixed(2)} still refundable on this payment.`);

      /* THE MONEY GOES BACK THROUGH THE BANK WHERE THE BANK CAN DO IT (BR-14).
         A card payment taken through a live gateway that refunds by transaction
         number (BPOINT, both kinds, and PayWay) is refunded at the bank first,
         and the refund is recorded only if the bank accepted it. Where the bank
         cannot be asked from here (NAB Transact, a simulator, a test copy, a
         payment with no transaction number), the refund is recorded as before
         and performed in the bank's own portal. */
      if (!dto.recordOnly && o.method === 'card' && o.gateway_code && o.bank_trans_no) {
        const atBank = await this.gateway.refundAtGateway(council, o.gateway_code, { bankTransNo: o.bank_trans_no, reference: o.crn || o.council_receipt }, refund);
        if (atBank && !atBank.approved) {
          throw new BadRequestException(`The bank did not make the refund: ${atBank.responseText || 'it was declined'}. Nothing has been recorded.`);
        }
        if (atBank?.approved) {
          dto = { ...dto, bankReceipt: atBank.bankReceipt, bankTransNo: atBank.bankTransNo, authCode: atBank.authCode, responseCode: atBank.responseCode, responseText: atBank.responseText };
        }
      }

      // Lock the fee charge this refund writes back to BEFORE the receipt sequence
      // is taken, which is the order takePayment uses (charge, then sequence). Taken
      // the other way round, a refund holding the receipt sequence and waiting on the
      // charge would deadlock against a payment holding the charge and waiting on the
      // sequence — meta.next_sequence_value() holds its row lock until COMMIT.
      if (o.fee_charge_id) await c.query(`SELECT id FROM property.fee_charge WHERE id=$1 FOR UPDATE`, [o.fee_charge_id]);

      const gstRefund = round2(Number(o.gst_amount) * (Number(o.amount) ? refund / Number(o.amount) : 0));
      const action = o.is_bond ? 'bond_refund' : 'refund';
      const receipt = (await c.query(`SELECT meta.next_sequence_value('PAYMENT_RECEIPT_NUMBER') AS v`)).rows[0].v;

      // reverse the ledger: revenue+GST (or bond) back out, bank down
      const netRefund = round2(refund - gstRefund);
      const feeGl = o.fee_charge_id
        ? ((await c.query(`SELECT f.gl_account_code FROM property.fee_charge fc JOIN property.fee f ON f.id=fc.fee_id WHERE fc.id=$1`, [o.fee_charge_id])).rows[0]?.gl_account_code || FEE_REVENUE)
        : FEE_REVENUE;
      const lines = o.is_bond
        ? [{ accountCode: BOND, debit: refund, credit: 0 }, { accountCode: BANK, debit: 0, credit: refund }]
        : [{ accountCode: feeGl, debit: netRefund, credit: 0 }, ...(gstRefund ? [{ accountCode: GST, debit: gstRefund, credit: 0 }] : []), { accountCode: BANK, debit: 0, credit: refund }];
      const j = await this.finance.postSubledgerJournal(c, userId, { narration: `Refund ${receipt} of receipt ${o.council_receipt}`, source: 'payment-refund', lines });

      const r = await c.query(
        `INSERT INTO property.payment_transaction
           (council_receipt, action, status, customer_id, card_holder, fee_charge_id, payment_for, regarding, module_code, source_record_id,
            amount, gst_amount, is_bond, method, gateway_code, bank_receipt, bank_trans_no, original_trans_no, original_transaction_id,
            card_type, card_last4, auth_code, crn, gateway_response_code, gateway_response_text, gl_journal_id, notes, created_by)
         VALUES ($1,$2,'approved',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27)
         RETURNING id, council_receipt AS "councilReceipt"`,
        [receipt, action, o.customer_id, o.card_holder, o.fee_charge_id, o.payment_for, dto.reason || o.regarding, o.module_code, o.source_record_id,
         -refund, -gstRefund, o.is_bond, o.method, dto.gateway || o.gateway_code, dto.bankReceipt || null, dto.bankTransNo || null, o.bank_trans_no, o.id,
         o.card_type, o.card_last4, dto.authCode || null, o.crn, dto.responseCode || null, dto.responseText || null, j?.id || null, dto.reason || null, userId]);

      // track on the original + the fee charge
      const newRefunded = round2(Number(o.refunded_amount) + refund);
      // Let the database do the arithmetic as well, so the running total can only
      // ever be the sum of the refunds actually taken — belt and braces alongside
      // the row lock above, and it costs nothing.
      await c.query(`UPDATE property.payment_transaction SET refunded_amount = refunded_amount + $2 WHERE id=$1`, [o.id, refund]);
      if (o.fee_charge_id) {
        await c.query(
          `UPDATE property.fee_charge
              SET amount_paid = GREATEST(amount_paid - $2, 0),
                  balance = (amount + gst_amount) - GREATEST(amount_paid - $2, 0),
                  status = CASE WHEN GREATEST(amount_paid - $2, 0) <= 0 THEN (CASE WHEN $3 THEN 'refunded' ELSE 'outstanding' END)
                                WHEN (amount + gst_amount) - GREATEST(amount_paid - $2, 0) > 0 THEN 'part_paid' ELSE status END
            WHERE id=$1`, [o.fee_charge_id, refund, newRefunded >= Number(o.amount) - 0.0001]);
      }
      return { id: r.rows[0].id, councilReceipt: r.rows[0].councilReceipt, action, refunded: refund, fullyRefunded: newRefunded >= Number(o.amount) - 0.0001 };
    });
  }

  // ---- Reconciliation + summary ---------------------------------------------
  /** Prove the register nets to the GL bank movement from payments. */
  async reconcile(council: string) {
    const reg = (await this.tenant.query<any>(council,
      `SELECT COALESCE(SUM(amount + surcharge_amount) FILTER (WHERE status='approved'),0) AS net,
              count(*) FILTER (WHERE action='payment' AND status='approved')::int AS payments,
              count(*) FILTER (WHERE action IN ('refund','bond_refund'))::int AS refunds
         FROM property.payment_transaction`))[0];
    const gl = (await this.tenant.query<any>(council,
      `SELECT COALESCE(SUM(e.debit - e.credit),0) AS bank
         FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id
         JOIN property.gl_journal j ON j.id=e.journal_id
        WHERE a.code=$1 AND j.source IN ('payment','payment-refund') AND j.status='posted'`, [BANK]))[0];
    const registerNet = round2(Number(reg.net));
    const glBank = round2(Number(gl.bank));
    return { registerNet, glBankMovement: glBank, reconciled: Math.abs(registerNet - glBank) < 0.01, payments: reg.payments, refunds: reg.refunds };
  }

  async summary(council: string) {
    const s = (await this.tenant.query<any>(council,
      `SELECT COALESCE(SUM(amount) FILTER (WHERE action='payment' AND status='approved'),0) AS "receiptsTotal",
              COALESCE(SUM(-amount) FILTER (WHERE action IN ('refund','bond_refund')),0) AS "refundsTotal",
              count(*) FILTER (WHERE action='payment' AND status='approved')::int AS "payments",
              count(*) FILTER (WHERE action IN ('refund','bond_refund'))::int AS "refunds",
              count(*) FILTER (WHERE is_bond AND action='payment')::int AS "bonds"
         FROM property.payment_transaction`))[0];
    return { receiptsTotal: round2(Number(s.receiptsTotal)), refundsTotal: round2(Number(s.refundsTotal)),
             payments: s.payments, refunds: s.refunds, bonds: s.bonds };
  }

  // ---- CSV export (the register's Excel button) -----------------------------
  async exportCsv(council: string, q: any): Promise<string> {
    const rows = await this.listTransactions(council, { ...q, limit: '5000' });
    const header = ['Council Receipt', 'Action', 'Status', 'Customer', 'Card Holder', 'Payment For', 'Regarding', 'Created By',
      'Amount', 'GST', 'Method', 'Gateway', 'Bank Receipt', 'Bank Trans No', 'Original Trans No', 'Card Type', 'Card Last4', 'Auth Code', 'CRN', 'Processed On'];
    const esc = (v: any) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const lines = [header.join(',')];
    for (const r of rows as any[]) lines.push([r.councilReceipt, r.action, r.status, r.customer, r.cardHolder, r.paymentFor, r.regarding, r.createdBy,
      r.amount, r.gstAmount, r.method, r.gateway, r.bankReceipt, r.bankTransNo, r.originalTransNo, r.cardType, r.cardLast4, r.authCode, r.crn,
      r.processedOn ? new Date(r.processedOn).toISOString() : ''].map(esc).join(','));
    return lines.join('\n') + '\n';
  }
}
