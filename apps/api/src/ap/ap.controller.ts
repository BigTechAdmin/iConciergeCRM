import { Body, Controller, Get, Param, Post, Put, Query, Header, HttpCode, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ApCaptureService } from './ap-capture.service';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { ApExtrasService } from './ap-extras.service';
import { ApService } from './ap.service';

@PermModule('finance')
@Controller('api/ap')
export class ApController {
  constructor(private readonly svc: ApService, private readonly extras: ApExtrasService, private readonly cap: ApCaptureService) {}

  /* ---- Build 46 (demo C8, C9): the invoice capture queue. */
  @Get('capture-queue') captureQueue(@Council() c: string, @Query('status') status?: string) { return this.cap.list(c, status); }
  @Post('capture-queue') @RequirePermission('finance.edit') @HttpCode(200) captureUpload(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.cap.upload(c, u || null, b || {}); }
  @Post('capture-queue/read-new') @RequirePermission('finance.edit') @HttpCode(200) captureReadNew(@Council() c: string) { return this.cap.readNew(c); }
  @Get('capture-queue/:id') captureGet(@Council() c: string, @Param('id') id: string) { return this.cap.get(c, id); }
  @Get('capture-queue/:id/file') async captureFile(@Council() c: string, @Param('id') id: string, @Res() res: Response) {
    const f = await this.cap.file(c, id);
    res.setHeader('Content-Type', f.mime); res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(f.name)}"`); res.setHeader('X-Content-Type-Options', 'nosniff'); res.send(f.data);
  }
  @Post('capture-queue/:id/read') @RequirePermission('finance.edit') @HttpCode(200) captureRead(@Council() c: string, @Param('id') id: string) { return this.cap.read(c, id); }
  @Post('capture-queue/:id/claim') @RequirePermission('finance.edit') captureClaim(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.cap.claim(c, u || null, id); }
  @Post('capture-queue/:id/release') @RequirePermission('finance.edit') captureRelease(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.cap.release(c, u || null, id); }
  @Post('capture-queue/:id/finish') @RequirePermission('finance.edit') captureFinish(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.cap.finish(c, u || null, id, b || {}); }

  @Get('summary') summary(@Council() c: string) { return this.svc.summary(c); }
  @Get('categories') categories(@Council() c: string) { return this.svc.listCategories(c); }
  @Get('reconcile') reconcile(@Council() c: string) { return this.svc.reconcile(c); }
  @Get('aged') aged(@Council() c: string) { return this.svc.agedCreditors(c); }

  // creditors
  @Get('creditors') creditors(@Council() c: string, @Query('q') q?: string) { return this.svc.listCreditors(c, q); }
  @Get('creditors/:id') creditor(@Council() c: string, @Param('id') id: string) { return this.svc.getCreditor(c, id); }
  @Post('creditors') saveCreditor(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveCreditor(c, u || null, b); }

  // bills
  @Get('bills') bills(@Council() c: string, @Query('creditorId') creditorId?: string, @Query('status') status?: string) { return this.svc.listInvoices(c, { creditorId, status }); }
  /* How many bills the same filters really match, and what is still owed across
     all of them. The register above returns 500 and the grid filters THOSE in
     the browser, so a supplier reference off a statement could not be found -
     the first step towards paying an invoice twice - and the outstanding figure
     covered only the visible page. Separate endpoint, called once per screen
     open, so the register read is unchanged; see common/register-cap.ts.
     DECLARED BEFORE 'bills/:id', which would otherwise swallow "count" as an id
     and answer this with a 404 about an invoice nobody asked for. */
  @Get('bills/count') billsCount(@Council() c: string, @Query('creditorId') creditorId?: string, @Query('status') status?: string) { return this.svc.invoicesCount(c, { creditorId, status }); }
  /* M09: approval, capture and import. Declared before 'bills/:id'. */
  @Get('bills/awaiting-approval') awaiting(@Council() c: string) { return this.svc.awaitingApproval(c); }
  @Post('bills/capture') @HttpCode(200) capture(@Council() c: string, @Body() b: any) { return this.extras.capture(c, b || {}); }
  @Post('bills/import') @HttpCode(200) @RequirePermission('finance.edit') importBills(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.extras.importBills(c, u || null, b || {}); }
  @Post('bills/:id/decide') @HttpCode(200) @RequirePermission('finance.approve_bills') decideBill(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.decideBill(c, u || null, id, b || {}); }
  @Get('bills/:id/approvals') billApprovals(@Council() c: string, @Param('id') id: string) { return this.svc.billApprovals(c, id); }
  @Get('bills/:id') bill(@Council() c: string, @Param('id') id: string) { return this.svc.getInvoice(c, id); }
  @Post('bills') createBill(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.createInvoice(c, u || null, b); }
  /* Build 56 (FIN-01): supplier credit notes, coded like the bill lines they credit. */
  @Post('bills/:id/credit') @HttpCode(200) creditBill(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.creditInvoice(c, u || null, id, b || {}); }
  @Get('bills/:id/credits') billCredits(@Council() c: string, @Param('id') id: string) { return this.svc.creditNotes(c, id); }
  @Get('reports/fund-unallocated') fundUnallocated(@Council() c: string, @Query() q: any) { return this.svc.fundUnallocated(c, q || {}); }
  @Post('bills/:id/cancel') cancelBill(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.cancelInvoice(c, u || null, id); }
  @Get('bills/:id/print') @Header('Content-Type', 'text/html; charset=utf-8') printBill(@Council() c: string, @Param('id') id: string) { return this.svc.billHtml(c, id); }

  // payments
  @Post('payments') payment(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.createPayment(c, u || null, b); }
  @Post('payments/:id/cancel') @HttpCode(200) @RequirePermission('finance.edit') cancelPayment(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.cancelPayment(c, u || null, id, b || {}); }
  @Post('remittances/email') @HttpCode(200) emailRemittances(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.extras.emailRemittances(c, u || null, b || {}); }
  @Get('payments/:id/remittance') @Header('Content-Type', 'text/html; charset=utf-8') remittance(@Council() c: string, @Param('id') id: string) { return this.svc.remittanceHtml(c, id); }

  // payment run
  @Get('payment-run/preview') runPreview(@Council() c: string, @Query('asAt') asAt?: string, @Query('creditorId') creditorId?: string) { return this.svc.paymentRunPreview(c, { asAt, creditorId }); }
  @Post('payment-run') runExecute(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.paymentRunExecute(c, u || null, b); }
  @Get('payment-runs') paymentRuns(@Council() c: string) { return this.extras.paymentRuns(c); }
  @Get('creditors/:id/payments') creditorPayments(@Council() c: string, @Param('id') id: string) { return this.extras.creditorPayments(c, id); }
  @Get('payment-run/:runId/bank-file.csv') @Header('Content-Type', 'text/csv; charset=utf-8') bankFile(@Council() c: string, @Param('runId') runId: string) { return this.extras.bankFileCsv(c, runId); }

  // settings and reports (M09)
  @Get('settings') settings(@Council() c: string) { return this.extras.settings(c); }
  @Put('settings') @RequirePermission('admin.config') saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.extras.saveSettings(c, u || null, b || {}); }
  @Get('supplier-flags') flags(@Council() c: string) { return this.extras.flags(c); }
  @Put('supplier-flags') @RequirePermission('admin.config') saveFlag(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.extras.saveFlag(c, u || null, b || {}); }
  @Get('reports/trial-balance') trialBalance(@Council() c: string, @Query() q: any) { return this.extras.trialBalance(c, q || {}); }
  @Get('reports/open-items') openItems(@Council() c: string, @Query() q: any) { return this.extras.openItems(c, q || {}); }
  @Get('reports/active-creditors') activeCreditors(@Council() c: string) { return this.extras.activeCreditors(c); }
  @Get('reports/bank-details') @RequirePermission('finance.bank_details') bankDetails(@Council() c: string) { return this.extras.bankDetails(c); }
  @Get('reports/spend-by-flag') spendByFlag(@Council() c: string, @Query() q: any) { return this.extras.spendByFlag(c, q || {}); }
  @Get('reports/contractor-super') contractorSuper(@Council() c: string, @Query() q: any) { return this.extras.contractorSuper(c, q || {}); }
  @Get('reports/contractor-super.csv') @Header('Content-Type', 'text/csv; charset=utf-8') contractorSuperFile(@Council() c: string, @Query() q: any) { return this.extras.contractorSuperFile(c, q || {}); }
  @Get('reports/reimbursements') reimbursements(@Council() c: string, @Query() q: any) { return this.extras.reimbursements(c, q || {}); }
  @Get('payment-run/:runId/aba') @Header('Content-Type', 'text/plain; charset=utf-8') aba(@Council() c: string, @Param('runId') runId: string, @Query('bsb') bsb?: string, @Query('account') account?: string, @Query('name') name?: string) { return this.svc.abaFile(c, runId, { bsb, account, name }); }
}
