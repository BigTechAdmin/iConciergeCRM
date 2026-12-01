import { Body, Controller, Delete, Get, Param, Post, Put, Query, Header, HttpCode, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { Perms } from '../common/perms.decorator';
import { ProcurementService } from './procurement.service';
import { ProcurementLifecycleService } from './procurement-lifecycle.service';
import { PoDocumentsService } from './po-documents.service';
import { DocumentLinksService } from './document-links.service';
import { CurrentUser } from '../auth/auth.decorators';

/**
 * ProcurementController — requisitions, purchase orders, receipting and 3-way
 * matching. Gated `@PermModule('procurement')`: reads need procurement.view,
 * writes need procurement.edit; approvals/matching additionally need
 * procurement.approve.
 */
@PermModule('procurement')
@Controller('api/procurement')
export class ProcurementController {
  constructor(private readonly svc: ProcurementService, private readonly life: ProcurementLifecycleService, private readonly docs: PoDocumentsService, private readonly links: DocumentLinksService) {}

  /* ---- Build 59 (Changes v19): documents on a requisition or order, attached or linked from a repository. */
  @Get('documents') docList(@Council() c: string, @Query('entityCode') e: string, @Query('recordId') id: string) { return this.links.list(c, e, id); }
  @Get('documents/search') docSearch(@Council() c: string, @CurrentUser() user: any, @Query('q') q: string) { return this.links.search(c, user, q); }
  @Post('documents/link') @HttpCode(200) @RequirePermission('procurement.edit') docLink(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.links.link(c, u || null, b || {}); }
  @Delete('documents/link/:id') @RequirePermission('procurement.edit') docUnlink(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.links.unlink(c, u || null, id); }
  @Get('approval-documents/:approvalId') approvalDocs(@Council() c: string, @Param('approvalId') id: string) { return this.links.forApproval(c, id); }

  /* ---- Build 46 (demo C3, C4, C5, C7): the order as a document, its email, receipts, progress. */
  @Get('orders/:id/pdf') async poPdf(@Council() c: string, @Param('id') id: string, @Query('layout') layout: string | undefined, @Res() res: Response) {
    const d = await this.docs.pdf(c, id, layout);
    res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(d.fileName)}"`); res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(d.pdf);
  }
  @Post('orders/:id/email') @RequirePermission('procurement.edit') poEmail(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.docs.send(c, u || null, id, { mode: 'manual', to: b?.to, release: b?.release === true }); }
  @Post('orders/:id/hold') @RequirePermission('procurement.edit') poHold(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setEmailHold(c, u || null, id, b?.hold !== false); }
  @Get('orders/:id/send-log') poSendLog(@Council() c: string, @Param('id') id: string) { return this.docs.sendLog(c, id); }
  @Get('orders/:id/progress') poProgress(@Council() c: string, @Param('id') id: string) { return this.docs.progress(c, id); }
  @Get('po-send-failures') poSendFailures(@Council() c: string) { return this.docs.failedSends(c); }
  @Post('receipts/:id/sign') @RequirePermission('procurement.edit') signReceipt(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.docs.signReceipt(c, u || null, id, b || {}); }
  @Get('bills-waiting-on-receipt') waitingOnReceipt(@Council() c: string) { return this.docs.waitingOnReceipt(c); }
  @Post('bills/:id/prompt-receipt') @RequirePermission('procurement.edit') promptReceipt(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.docs.promptRequisitioner(c, u || null, id); }
  @Get('bills/:id/signatures') billSignatures(@Council() c: string, @Param('id') id: string) { return this.docs.signatures(c, id); }

  // reference + dashboard
  @Get('settings') settings(@Council() c: string) { return this.svc.settings(c); }
  @Post('settings') @RequirePermission('procurement.approve') saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveSettings(c, u || null, b); }
  @Get('creditors') creditors(@Council() c: string) { return this.svc.listCreditors(c); }
  @Get('accounts') accounts(@Council() c: string) { return this.svc.listAccounts(c); }
  @Get('cost-centres') costCentres(@Council() c: string) { return this.svc.listCostCentres(c); }
  @Get('dashboard') dashboard(@Council() c: string) { return this.svc.dashboard(c); }
  /** WP03.10: the accounts and cost centres this officer may code to. */
  @Get('coding-options') codingOptions(@Council() c: string, @ActingUser() u: string | null) { return this.svc.codingOptions(c, u || null); }
  @Get('budget-availability') budget(@Council() c: string, @Query('yearId') y?: string) { return this.svc.budgetAvailability(c, y); }

  // requisitions
  @Get('requisitions') listReqs(@Council() c: string, @Query('status') s?: string, @Query('q') q?: string) { return this.svc.listRequisitions(c, { status: s, q }); }
  @Get('requisitions/:id') getReq(@Council() c: string, @Param('id') id: string) { return this.svc.getRequisition(c, id); }
  @Post('requisitions') saveReq(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveRequisition(c, u || null, b); }
  @Post('requisitions/:id/submit') submitReq(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.setRequisitionStatus(c, u || null, id, 'submit'); }
  @Post('requisitions/:id/approve') @RequirePermission('procurement.approve') approveReq(@Council() c: string, @ActingUser() u: string | null, @Perms() p: string[], @Param('id') id: string, @Body() b: any = {}) { return this.svc.setRequisitionStatus(c, u || null, id, 'approve', b || {}, p); }
  @Post('requisitions/:id/reject') @RequirePermission('procurement.approve') rejectReq(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setRequisitionStatus(c, u || null, id, 'reject', b); }
  /* Build 50: the approver a requisition would go to, and whether their delegation covers it. */
  @Post('requisitions/approval-preview') reqApprovalPreview(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.requisitionApprovalPreview(c, u || null, b || {}); }
  @Post('requisitions/:id/cancel') cancelReq(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.setRequisitionStatus(c, u || null, id, 'cancel'); }
  @Post('requisitions/:id/convert') convertReq(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.convertRequisitionToPo(c, u || null, id, b); }

  // purchase orders
  @Get('orders') listPos(@Council() c: string, @Query('status') s?: string, @Query('q') q?: string, @Query('creditorId') cr?: string) { return this.svc.listPurchaseOrders(c, { status: s, q, creditorId: cr }); }
  @Get('orders/:id') getPo(@Council() c: string, @Param('id') id: string) { return this.svc.getPurchaseOrder(c, id); }
  @Post('orders') savePo(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.savePurchaseOrder(c, u || null, b); }
  @Post('orders/:id/approve') @RequirePermission('procurement.approve') approvePo(@Council() c: string, @ActingUser() u: string | null, @Perms() p: string[], @Param('id') id: string, @Body() b: any = {}) { return this.svc.approvePurchaseOrder(c, u || null, id, { ...(b || {}), fromApproval: undefined }, p); }
  /* Build 48: send an order through Approvals, up the Org Structure by purchase limit. */
  @Post('orders/:id/send-for-approval') sendPoForApproval(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any = {}) { return this.svc.sendPurchaseOrderForApproval(c, u || null, id, b || {}); }
  @Post('orders/:id/send') sendPo(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.sendPurchaseOrder(c, u || null, id); }
  @Post('orders/:id/receive') receivePo(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.receiveGoods(c, u || null, id, b); }
  @Post('orders/:id/match') matchPo(@Council() c: string, @ActingUser() u: string | null, @Perms() p: string[], @Param('id') id: string, @Body() b: any) { return this.svc.matchAndBill(c, u || null, id, b, p); }
  /* M09: one invoice against several orders, with authorised recoding. */
  @Post('match-invoice') @HttpCode(200) matchInvoice(@Council() c: string, @ActingUser() u: string | null, @Perms() p: string[], @Body() b: any) { return this.svc.matchInvoice(c, u || null, b || {}, p); }
  @Get('quote-bands') bands(@Council() c: string) { return this.life.bands(c); }
  @Put('quote-bands') @RequirePermission('admin.config') saveBands(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.life.saveBands(c, u || null, b || {}); }
  @Get('panels') panels(@Council() c: string) { return this.life.panels(c); }
  @Put('panels') savePanel(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.life.savePanel(c, u || null, b || {}); }
  @Get('rfq/:id') rfq(@Council() c: string, @Param('id') id: string) { return this.life.rfq(c, id); }
  @Put('rfq/:id') saveRfq(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.life.saveRfqDetail(c, u || null, id, b || {}); }
  @Post('rfq/:id/invite') @HttpCode(200) inviteRfq(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.life.invite(c, u || null, id, b || {}); }
  @Get('rfq/:id/evaluation') evaluation(@Council() c: string, @Param('id') id: string) { return this.life.evaluation(c, id); }
  @Post('rfq/responses/:id/score') @HttpCode(200) scoreResponse(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.life.scoreResponse(c, u || null, id, b || {}); }
  @Post('rfq/:id/purchase-order') @HttpCode(200) rfqToPo(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.life.toPurchaseOrder(c, u || null, id, b || {}); }
  @Get('contracts/:id/kpis') kpis(@Council() c: string, @Param('id') id: string) { return this.life.kpis(c, id); }
  @Put('contracts/:id/kpis') saveKpi(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.life.saveKpi(c, u || null, id, b || {}); }
  @Post('kpis/:id/results') @HttpCode(200) recordKpi(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.life.recordKpi(c, u || null, id, b || {}); }
  @Get('reports/retrospective') retrospective(@Council() c: string, @Query() q: any) { return this.life.retrospective(c, q || {}); }
  @Get('reports/variance') variance(@Council() c: string, @Query() q: any) { return this.life.variance(c, q || {}); }
  @Get('reports/orders-with-invoices') ordersWithInvoices(@Council() c: string, @Query() q: any) { return this.life.ordersWithInvoices(c, q || {}); }
  @Get('reports/open-orders') openOrders(@Council() c: string, @Query() q: any) { return this.life.openOrders(c, q || {}); }
  @Get('reports/grni') grni(@Council() c: string, @Query() q: any) { return this.life.grni(c, q || {}); }
  @Get('reports/by-project') byProject(@Council() c: string, @Query() q: any) { return this.life.byProject(c, q || {}); }
  @Get('reports/conflicts-of-interest') coi(@Council() c: string, @Query() q: any) { return this.life.coiRegister(c, q || {}); }
  @Get('claims') claims(@Council() c: string) { return this.life.claimsToPay(c); }
  @Post('claims/:id/reimburse') @HttpCode(200) @RequirePermission('finance.edit') reimburse(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.life.reimburseClaim(c, u || null, id, b || {}); }
  @Post('orders/:id/close') closePo(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.closePurchaseOrder(c, u || null, id); }
  @Post('orders/:id/cancel') cancelPo(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.cancelPurchaseOrder(c, u || null, id, b); }

  // tenders / quotations (LG Act s55)
  @Get('tenders') listTenders(@Council() c: string, @Query('status') s?: string) { return this.svc.listTenders(c, s); }
  /* How many tenders the same filter really matches, the value awarded across all
     of them, and - the number the cap hid that matters most - how many were
     NON-COMPLIANT with s55. A breach rate computed over the most recent 500 of
     1,800 is not a rate of anything, and a smaller number reads as a better
     council. Separate endpoint, called once per screen open; see
     common/register-cap.ts.
     DECLARED BEFORE 'tenders/:id', which would otherwise swallow "count" as an id
     and answer this with a 404 about a tender nobody asked for. */
  @Get('tenders/count') tendersCount(@Council() c: string, @Query('status') s?: string) { return this.svc.tendersCount(c, s); }
  @Get('tenders/:id') getTender(@Council() c: string, @Param('id') id: string) { return this.svc.getTender(c, id); }
  @Post('tenders') saveTender(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveTender(c, u || null, b); }
  @Post('tenders/:id/status') tenderStatus(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setTenderStatus(c, u || null, id, b?.status); }
  @Post('tenders/:id/responses') addResponse(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addTenderResponse(c, u || null, id, b); }
  @Post('responses/:rid/remove') removeResponse(@Council() c: string, @ActingUser() u: string | null, @Param('rid') rid: string) { return this.svc.removeTenderResponse(c, u || null, rid); }
  @Post('tenders/:id/award') @RequirePermission('procurement.approve') award(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.awardTender(c, u || null, id, b); }

  // contracts register (GIPA s.27E)
  @Get('contracts') listContracts(@Council() c: string, @Query('status') s?: string, @Query('publishable') p?: string) { return this.svc.listContracts(c, { status: s, publishable: p === 'true' || p === '1' }); }
  /* How many contracts the same filters really match, and their total value. With
     `publishable` this register IS the council's GIPA s.27E disclosure, so a cap
     meant publishing the most recent 500 qualifying contracts as though they were
     the register. Separate endpoint, called once per screen open; see
     common/register-cap.ts.
     DECLARED BEFORE 'contracts/:id', which would otherwise swallow "count" as an
     id and answer this with a 404 about a contract nobody asked for. */
  @Get('contracts/count') contractsCount(@Council() c: string, @Query('status') s?: string, @Query('publishable') p?: string) { return this.svc.contractsCount(c, { status: s, publishable: p === 'true' || p === '1' }); }
  @Get('contracts/:id') getContract(@Council() c: string, @Param('id') id: string) { return this.svc.getContract(c, id); }
  @Post('contracts') saveContract(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveContract(c, u || null, b); }

  // year-end
  @Post('carry-forward') @RequirePermission('procurement.approve') carry(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.carryForwardCommitments(c, u || null, b); }
}
