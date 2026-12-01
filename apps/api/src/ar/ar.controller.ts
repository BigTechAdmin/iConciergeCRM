import { Body, Controller, Get, Param, Post, Patch, Put, Query, Header } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CurrentUser, PermModule, PermScope, RequirePermission } from '../auth/auth.decorators';
import { ArService } from './ar.service';

@PermModule('finance')
@Controller('api/ar')
/* Debtors belong to Financials (the switch), and their read and process
   permissions are receivables.*, which follow finance.* until a council
   sets a role's receivables access on its own (WP04.05). */
@PermScope('receivables')
export class ArController {
  constructor(private readonly svc: ArService) {}

  @Get('summary') summary(@Council() c: string) { return this.svc.summary(c); }
  @Get('categories') categories(@Council() c: string) { return this.svc.listCategories(c); }
  @Get('reconcile') reconcile(@Council() c: string) { return this.svc.reconcile(c); }
  @Get('aged') aged(@Council() c: string) { return this.svc.agedDebtors(c); }

  // debtors
  @Get('debtors') debtors(@Council() c: string, @Query('q') q?: string) { return this.svc.listDebtors(c, q); }
  @Get('debtors/:id') debtor(@Council() c: string, @Param('id') id: string) { return this.svc.getDebtor(c, id); }
  @Post('debtors') saveDebtor(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveDebtor(c, u || null, b); }
  @Get('debtors/:id/statement') @Header('Content-Type', 'text/html; charset=utf-8') statement(@Council() c: string, @Param('id') id: string) { return this.svc.statementHtml(c, id); }
  @Post('debtors/:id/email-statement') emailStatement(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.emailStatement(c, u || null, id, b || {}); }
  @Get('debtors/:id/dunning-history') dunningHistory(@Council() c: string, @Param('id') id: string) { return this.svc.dunningHistory(c, id); }
  @Post('invoices/:id/email') emailInvoice(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.emailInvoice(c, u || null, id, b || {}); }

  // Dunning (collections)
  @Get('dunning') dunning(@Council() c: string) { return this.svc.dunningRegister(c); }
  @Get('dunning/runs') dunningRuns(@Council() c: string) { return this.svc.listDunningRuns(c); }
  /* THE LADDER IS RUN ON ITS OWN PERMISSION. One press writes to every overdue
     debtor in the area, and that is not the same act as raising an invoice. */
  @Post('dunning/run') @RequirePermission('finance.dunning')
  runDunning(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Body() b: any) {
    return this.svc.runDunning(c, u || null, {
      minStage: b?.minStage, email: !!b?.email, preview: !!b?.preview,
      officerName: me?.displayName || me?.username || null,
    });
  }
  @Get('dunning/:id/notice') @Header('Content-Type', 'text/html; charset=utf-8') dunningNotice(@Council() c: string, @Param('id') id: string, @Query('stage') stage?: string) { return this.svc.dunningNoticeHtml(c, id, stage); }

  /* Receivables cashiering and reports (M08, migration 0376). Declared before
     any ':id' route they could be mistaken for. */
  @Get('settings') settings(@Council() c: string) { return this.svc.settings(c); }
  @Patch('settings') @RequirePermission('finance.edit') saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveSettings(c, u || null, b || {}); }
  @Get('route') route(@Council() c: string, @Query() q: any) { return this.svc.route(c, q || {}); }
  @Get('invoice-groups') invoiceGroups(@Council() c: string) { return this.svc.invoiceGroups(c); }
  @Put('invoice-groups') @RequirePermission('finance.edit') saveInvoiceGroup(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveInvoiceGroup(c, u || null, b || {}); }
  @Get('invoice-templates') invoiceTemplates(@Council() c: string, @Query('groupId') groupId?: string) { return this.svc.invoiceTemplates(c, { groupId }); }
  @Put('invoice-templates') @RequirePermission('finance.edit') saveInvoiceTemplate(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveInvoiceTemplate(c, u || null, b || {}); }
  @Get('reports/trial-balance') trialBalance(@Council() c: string, @Query() q: any) { return this.svc.trialBalance(c, q || {}); }
  @Get('reports/balances-by-type') balancesByType(@Council() c: string, @Query() q: any) { return this.svc.balancesByType(c, q || {}); }
  @Get('reports/write-offs') writeOffs(@Council() c: string, @Query() q: any) { return this.svc.writeOffsReport(c, q || {}); }
  @Get('receipts/:id/allocations') receiptAllocations(@Council() c: string, @Param('id') id: string) { return this.svc.receiptAllocations(c, id); }
  @Post('receipts/:id/apply') applyReceipt(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.applyReceipt(c, u || null, id, b || {}); }
  @Post('allocations/:id/reverse') reverseAllocation(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.reverseAllocation(c, u || null, id, b || {}); }

  // invoices
  @Get('invoices') invoices(@Council() c: string, @Query('debtorId') debtorId?: string, @Query('status') status?: string) { return this.svc.listInvoices(c, { debtorId, status }); }
  /* How many sundry invoices the same filters really match, and how much of it
     is still owed across all of them. The register above returns 500 and the
     grid filters THOSE in the browser, so an invoice number read off a debtor's
     phone call could not be found and the outstanding figure covered only the
     visible page. Separate endpoint, called once per screen open, so the hot
     register read is unchanged; see common/register-cap.ts.
     DECLARED BEFORE 'invoices/:id', which would otherwise swallow "count" as an
     id and answer this with a 404 about an invoice nobody asked for. */
  @Get('invoices/count') invoicesCount(@Council() c: string, @Query('debtorId') debtorId?: string, @Query('status') status?: string) { return this.svc.invoicesCount(c, { debtorId, status }); }
  @Get('invoices/:id') invoice(@Council() c: string, @Param('id') id: string) { return this.svc.getInvoice(c, id); }
  @Post('invoices') createInvoice(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.createInvoice(c, u || null, b); }
  @Post('invoices/:id/cancel') cancelInvoice(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.cancelInvoice(c, u || null, id); }
  @Post('invoices/:id/writeoff') writeOff(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.writeOff(c, u || null, { invoiceId: id, ...b }); }
  @Get('invoices/:id/print') @Header('Content-Type', 'text/html; charset=utf-8') printInvoice(@Council() c: string, @Param('id') id: string) { return this.svc.invoiceHtml(c, id); }

  // receipts & credits
  @Post('receipts') receipt(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.createReceipt(c, u || null, b); }
  @Post('credit-notes') credit(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.createCreditNote(c, u || null, b); }

  // interest
  @Post('interest-run') interest(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.runInterest(c, u || null, { ratePercent: b?.ratePercent, asAt: b?.asAt, preview: b?.preview }); }

  // standing invoices
  @Get('standing') standing(@Council() c: string) { return this.svc.listStanding(c); }
  @Post('standing') saveStanding(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveStanding(c, u || null, b); }
  @Post('standing/:id/post') postStanding(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.postStanding(c, u || null, id, b?.date); }
  @Post('standing/run-due') runDue(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.runDueStanding(c, u || null, b?.asAt); }
}
