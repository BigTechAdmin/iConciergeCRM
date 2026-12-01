import { Body, Controller, Get, NotFoundException, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PaymentsService } from './payments.service';
import { GatewayService } from './gateway.service';
import { PermModule, RequirePermission } from '../auth/auth.decorators';

@PermModule('finance')
@Controller('api/payments')
export class PaymentsController {
  constructor(private readonly svc: PaymentsService, private readonly gateway: GatewayService) {}

  @Get('transactions') list(@Council() c: string, @Query() q: any) { return this.svc.listTransactions(c, q); }
  @Get('transactions/by-type') byType(@Council() c: string, @Query() q: any) { return this.svc.byPaymentType(c, q || {}); }
  @Get('transactions/:id') get(@Council() c: string, @Param('id') id: string) { return this.svc.getTransaction(c, id); }
  @Get('summary') summary(@Council() c: string) { return this.svc.summary(c); }
  @Get('reconcile') reconcile(@Council() c: string) { return this.svc.reconcile(c); }

  @Post('take') take(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.takePayment(c, u || null, b); }
  @Post('transactions/:id/refund') refund(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.refund(c, u || null, id, b || {}); }

  @Get('gateways') gateways(@Council() c: string) { return this.svc.listGateways(c); }

  /** What this build can be configured to talk to, and what each choice costs
   *  the council in compliance. Read-only, so the ordinary finance view is
   *  enough — a council deciding which bank to use should be able to read the
   *  comparison without an administrator present. */
  @Get('gateways/catalogue') catalogue() { return this.svc.gatewayCatalogue(); }

  /**
   * Configuring a gateway needs `admin.config`, NOT `finance.edit`.
   *
   * This is a deliberate tightening, and it is the one change in this delivery
   * that can take something away from somebody. What this endpoint writes is the
   * credential that can take money from residents' cards through the council's
   * own merchant facility, plus the address every live card authorisation is
   * sent to. Until now it needed only the same permission as raising a fee,
   * which meant any officer who could edit a fee could have had every resident's
   * card details delivered to a host of their choosing — and the first sign of
   * it would have been a breach notification.
   *
   * The same reasoning the community module's catalogue already uses: a
   * permission that lets somebody USE a module is not the permission to redefine
   * what the module talks to. A finance manager who needs to do this is granted
   * "System configuration" in the role editor, which is a decision somebody
   * makes on purpose rather than a side effect of being able to edit a fee.
   */
  @RequirePermission('admin.config')
  @Post('gateways') saveGateway(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveGateway(c, u || null, b); }

  /**
   * CAN THE COUNCIL ACTUALLY REACH ITS BANK, WITH WHAT IS STORED HERE?
   *
   * The same permission as configuring one, and for the same reason: it signs
   * in to the council's merchant facility. It sends no card and moves no
   * money, and it is the only way an administrator can find out whether a
   * password they can never read back was typed correctly, short of a resident
   * trying to pay.
   */
  @RequirePermission('admin.config')
  @Post('gateways/:code/test') testGateway(@Council() c: string, @Param('code') code: string) {
    return this.svc.verifyGateway(c, code);
  }

  /**
   * ONE REAL TRANSACTION AGAINST THE BANK'S TEST FACILITY.
   *
   * The connection test above proves the credential and the network. This
   * proves the other half: that this product builds a request the bank will
   * accept, which a council cannot check any other way short of taking a
   * payment from a resident and watching.
   *
   * Test mode is FORCED ON for the call, the amount is capped at five dollars,
   * and nothing is written to the payment register. The card is a local
   * variable for the length of one outbound request and is never stored.
   */
  @RequirePermission('admin.config')
  @Post('gateways/:code/test-transaction')
  testGatewayTransaction(@Council() c: string, @Param('code') code: string, @Body() b: any) {
    return this.svc.testGatewayTransaction(c, code, b || {});
  }

  /**
   * Payments handed to a bank that never came back.
   *
   * In a healthy council this list is empty, which is exactly why it has to be
   * visible: the one time it is not empty, somebody's money is in a state nobody
   * has accounted for, and the alternative to showing it is a resident ringing
   * up about a charge the system has no record of.
   */
  @Get('unanswered') unanswered(@Council() c: string, @Query('limit') limit?: string) {
    return this.gateway.unanswered(c, Number(limit) || 100);
  }

  /**
   * Ask the bank what happened to each of them.
   *
   * A write, because it settles the ledger, and held to `admin.config` for a
   * blunter reason than the one above: it makes an outbound call per unanswered
   * request to the council's merchant facility, and a screen anybody could
   * hammer would be a way to hammer the bank.
   */
  @RequirePermission('admin.config')
  @Post('reconcile-unanswered') reconcileUnanswered(@Council() c: string, @Body() b: any) {
    return this.gateway.reconcileUnanswered(c, { olderThanSeconds: Number(b?.olderThanSeconds) || undefined, limit: Number(b?.limit) || undefined });
  }

  /**
   * Start a payment: write down the intention, and get back what the browser
   * needs in order to capture a card for it.
   *
   * The pair below is the request-based path the whole of this delivery is
   * about, and it exists in its own right rather than only to serve the
   * embedded payment page that comes next. What it gives the counter, and will
   * give the resident app, is the one thing `POST take` cannot: a reference that
   * can be completed exactly once, so a double-click, a reconnecting mobile
   * browser or a gateway posting its result twice cannot charge a resident
   * twice.
   */
  @Post('requests') async openRequest(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    const req = await this.gateway.openRequest(c, {
      gatewayCode: b?.gateway || b?.gatewayCode || null,
      purpose: String(b?.purpose || 'counter'),
      amount: Number(b?.amount),
      surchargeAmount: b?.surchargeAmount != null ? Number(b.surchargeAmount) : await this.gateway.surchargeFor(c, b?.gateway || b?.gatewayCode || null, Number(b?.amount)),
      currency: b?.currency,
      crn: b?.crn || null,
      callerReference: b?.reference || null,
      moduleCode: b?.moduleCode || null,
      sourceRecordId: b?.sourceRecordId || null,
      customerId: b?.customerId || null,
      userId: u || null,
      paymentType: b?.paymentType || null,
      ttlSeconds: b?.ttlSeconds != null ? Number(b.ttlSeconds) : undefined,
    });
    const plan = await this.gateway.prepareCapture(c, req);
    /* The request and the plan, and deliberately nothing else. No credential,
       no merchant number beyond what the plan itself needs, and no hint of what
       else the council holds about this payer. */
    return { reference: req.reference, amount: req.amount, surchargeAmount: req.surchargeAmount, expiresAt: req.expiresAt, plan };
  }

  /**
   * Complete a payment request with whatever the browser got back.
   *
   * Completing the same reference twice does NOT charge twice: the second call
   * loses the claim on the request row and is handed the first one's outcome.
   * That is asserted in db/gatewaytest.js against a bank that counts how many
   * transactions it was actually sent.
   */
  @Post('requests/:reference/complete')
  async completeRequest(@Council() c: string, @Param('reference') reference: string, @Body() b: any) {
    const req = await this.gateway.findRequest(c, reference);
    if (!req) throw new NotFoundException('Payment request not found');
    return this.gateway.completeRequest(c, req, {
      singleUseToken: b?.singleUseToken || b?.singleUseTokenId || undefined,
      bankResult: b?.bankResult || undefined,
      card: b?.cardNumber ? {
        cardNumber: b.cardNumber, cvn: b.cvn, expiryMonth: b.expiryMonth,
        expiryYear: b.expiryYear, cardHolder: b.cardHolder,
      } : undefined,
      customerIpAddress: b?.customerIpAddress || undefined,
    });
  }

  @Get('export.csv') async export(@Council() c: string, @Query() q: any, @Res() res: Response) {
    const body = await this.svc.exportCsv(c, q);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="payment-transactions.csv"');
    res.send(body);
  }
}
