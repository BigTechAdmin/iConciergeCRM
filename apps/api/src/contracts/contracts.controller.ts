import { Body, Controller, Delete, Get, Header, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { Perms } from '../common/perms.decorator';
import { PermModule, RequirePermission, hasPermission } from '../auth/auth.decorators';
import { ContractsService } from './contracts.service';

/* =============================================================================
 * THE CONTRACT MANAGEMENT ROUTES.
 *
 * @PermModule('contracts') gives every route a default of contracts.view for a
 * read and contracts.edit for a write, and names the module switch, so a council
 * that manages its contracts in a spreadsheet has no reachable route rather than
 * a menu entry that 404s.
 *
 * THREE ROUTE GROUPS NAME A PERMISSION OF THEIR OWN, which is what the
 * non-functional requirement means by strict role-based access control:
 *
 *   contracts.vary        submitting and withdrawing a variation, and releasing
 *                         a retention or a bank guarantee. Both change what the
 *                         council is committed to or what it is holding, and
 *                         neither is the same authority as keeping a contract's
 *                         record up to date.
 *   contracts.performance reading and writing a contractor's performance score
 *                         AND ITS COMMENT. The comment is a frank note about a
 *                         named company and sometimes a named person, and the
 *                         service strips it from every response that does not
 *                         hold this permission rather than relying on a screen
 *                         not to draw it.
 *   contracts.config      the types, the checklists, the compliance requirement
 *                         list and the settings. These decide what every
 *                         contract in the council is held to.
 *
 * Everything else is view and edit, which is a contract officer's day: open a
 * contract, tick a planning item, record a phone call, enter a milestone, draft
 * a variation, log a certificate of currency.
 * ===========================================================================*/

@PermModule('contracts')
@Controller('api/contracts')
export class ContractsController {
  constructor(private readonly svc: ContractsService) {}

  // ---- Dashboard, settings and pickers -------------------------------------
  @Get('dashboard') dashboard(@Council() c: string, @ActingUser() u: string | null) {
    return this.svc.dashboard(c, u || null);
  }
  @Get('settings') settings(@Council() c: string) { return this.svc.settingsFor(c); }
  @RequirePermission('contracts.config') @Post('settings')
  saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveSettings(c, u || null, b);
  }
  @Get('creditors') creditors(@Council() c: string) { return this.svc.creditors(c); }
  @Get('jobs') jobs(@Council() c: string) { return this.svc.jobs(c); }
  @Get('grants') grants(@Council() c: string) { return this.svc.grants(c); }
  @Get('tenders') tenders(@Council() c: string) { return this.svc.tenders(c); }
  @Get('owners') owners(@Council() c: string) { return this.svc.owners(c); }
  /** Who the caller is as an employee, so a variation can route up their line. */
  @Get('me') me(@Council() c: string, @ActingUser() u: string | null) { return this.svc.meAsEmployee(c, u || null); }

  // ---- Types, checklists and the compliance list (F: configurable templates) --
  @Get('types') types(@Council() c: string) { return this.svc.listTypes(c); }
  @Get('types/:id') getType(@Council() c: string, @Param('id') id: string) { return this.svc.getType(c, id); }
  @RequirePermission('contracts.config') @Post('types')
  saveType(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveType(c, u || null, b); }
  @RequirePermission('contracts.config') @Post('type-checklist')
  saveTypeChecklistItem(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveTypeChecklistItem(c, u || null, b);
  }
  @RequirePermission('contracts.config') @Delete('type-checklist/:id')
  deleteTypeChecklistItem(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.svc.deleteTypeChecklistItem(c, u || null, id);
  }
  @Get('requirements') requirements(@Council() c: string) { return this.svc.listRequirements(c); }
  @RequirePermission('contracts.config') @Post('requirements')
  saveRequirement(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveRequirement(c, u || null, b);
  }

  /* ---- The register ------------------------------------------------------
     EVERY ID ROUTE IN THIS FILE SITS UNDER ITS OWN COLLECTION SEGMENT, and
     there is no bare ':id' anywhere. Nest matches in declaration order, so a
     `@Get(':id')` swallows every one-segment GET below it, which silently 404ed
     six working screens in the plant register once. Putting the contract under
     /list and /get/:id style segments makes the ordering unable to go wrong
     rather than relying on the next person to add their route in the right
     place. */
  @Get('list') list(@Council() c: string, @Query() q: Record<string, string>, @ActingUser() u?: string | null) {
    return this.svc.listContracts(c, {
      q: q.q, status: q.status, procurementStatus: q.procurementStatus, typeId: q.typeId,
      ownerUserId: q.mine === 'true' ? (u || undefined) : q.ownerUserId,
      creditorId: q.creditorId,
      expiringDays: q.expiringDays != null ? Number(q.expiringDays) : undefined,
      includeClosed: q.includeClosed === 'true',
    });
  }
  @Get('count') count(@Council() c: string, @Query() q: Record<string, string>) {
    return this.svc.contractsCount(c, { status: q.status, typeId: q.typeId, includeClosed: q.includeClosed === 'true' });
  }
  @Get('register.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="contracts-register.csv"')
  registerCsv(@Council() c: string, @Query('includeClosed') ic?: string) {
    return this.svc.registerCsv(c, { includeClosed: ic === 'true' });
  }
  @Post('save') save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveContract(c, u || null, b);
  }
  /* The performance permission decides whether the comments come back at all,
     so the contract read needs to know whether the caller holds it. */
  @Get('record/:id') get(@Council() c: string, @Param('id') id: string, @Perms() perms: string[]) {
    return this.svc.getContract(c, id, { canSeeComments: hasPerformance(perms) });
  }
  @Get('record/:id/financials') financials(@Council() c: string, @Param('id') id: string) {
    return this.svc.financialPosition(c, id);
  }
  /** F: notify purchasing officers when a new order is going to exceed the contract value. */
  @Get('record/:id/order-check') orderCheck(@Council() c: string, @Param('id') id: string, @Query('amount') amount: string) {
    return this.svc.orderCheck(c, id, Number(amount || 0));
  }
  /* F: a contract summary document with every field, the financial information,
     the variations, the communication log and the audit trail.
     Named `/print` rather than `/summary.pdf`, which is the convention every
     other printable document in this product follows: the handler returns an
     HTML page and the global PdfInterceptor turns it into a real PDF when the
     request carries `?format=pdf`. One source for both, which is what stops the
     page and the PDF disagreeing about the money. */
  @Get('record/:id/print')
  @Header('Content-Type', 'text/html; charset=utf-8')
  summary(@Council() c: string, @Param('id') id: string, @Perms() perms: string[]) {
    return this.svc.summaryHtml(c, id, { canSeeComments: hasPerformance(perms) });
  }
  @Post('record/:id/apply-checklist')
  applyChecklist(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.svc.applyChecklist(c, u || null, id);
  }
  @Post('record/:id/close') close(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.closeContract(c, u || null, id, b);
  }
  @Post('record/:id/notify-records')
  notifyRecords(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.svc.renotifyRecords(c, u || null, id);
  }

  // ---- The contract's own checklist ----------------------------------------
  @Post('checklist') saveChecklistItem(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveChecklistItem(c, u || null, b);
  }

  // ---- Milestones, reviews and deliverables --------------------------------
  @Post('milestones') saveMilestone(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveMilestone(c, u || null, b);
  }
  @Post('milestones/:id/decide')
  decideMilestone(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.decideMilestone(c, u || null, id, b);
  }
  /** Recording that the council has claimed a grant-funded milestone from the funder. */
  @Post('milestones/:id/claim')
  claimMilestone(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.claimMilestone(c, u || null, id, b);
  }

  /* ---- Variations ------------------------------------------------------
     Drafting is edit; SUBMITTING is contracts.vary, because what a submission
     does is commit a Director's time to a decision about the council's money. */
  @Post('variations') saveVariation(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveVariation(c, u || null, b);
  }
  @RequirePermission('contracts.vary') @Post('variations/:id/submit')
  submitVariation(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.submitVariation(c, u || null, id, b);
  }
  @RequirePermission('contracts.vary') @Post('variations/:id/withdraw')
  withdrawVariation(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.withdrawVariation(c, u || null, id, b);
  }

  /* ---- Securities held --------------------------------------------------
     Recording one is edit; RELEASING one hands money or a bank guarantee back,
     which is contracts.vary. */
  @Get('securities') securities(@Council() c: string, @Query('withinDays') d?: string) {
    return this.svc.securitiesHeld(c, { withinDays: d != null ? Number(d) : undefined });
  }
  @Post('securities-save') saveSecurity(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveSecurity(c, u || null, b);
  }
  @RequirePermission('contracts.vary') @Post('securities/:id/release')
  releaseSecurity(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.releaseSecurity(c, u || null, id, b);
  }

  // ---- The communication log -----------------------------------------------
  @Post('communications') saveCommunication(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveCommunication(c, u || null, b);
  }
  @Post('communications/:id/resolve')
  resolveCommunication(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.resolveCommunication(c, u || null, id, b);
  }

  // ---- Contractor compliance ----------------------------------------------
  @Get('compliance') complianceRegister(@Council() c: string, @Query('problemsOnly') p?: string) {
    return this.svc.complianceRegister(c, { problemsOnly: p === 'true' });
  }
  @Get('compliance/:creditorId') complianceFor(@Council() c: string, @Param('creditorId') id: string,
    @Query('category') category?: string, @Query('contractId') contractId?: string) {
    return this.svc.complianceFor(c, id, { category, contractId });
  }
  /** The question procurement asks before raising an order: may this contractor be engaged or paid? */
  @Get('engagement-check/:creditorId') engagementCheck(@Council() c: string, @Param('creditorId') id: string,
    @Query('category') category?: string, @Query('contractId') contractId?: string) {
    return this.svc.engagementCheck(c, id, { category, contractId });
  }
  @Post('compliance-docs') saveComplianceDoc(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveComplianceDoc(c, u || null, b);
  }

  /* ---- Contractor performance -------------------------------------------
     BOTH the read and the write are on contracts.performance, which is unusual
     in this product and deliberate: the comment is the sensitive part and it
     comes back on the read. */
  @RequirePermission('contracts.performance') @Get('performance')
  performance(@Council() c: string, @Query('creditorId') creditorId?: string, @Query('contractId') contractId?: string) {
    return this.svc.listPerformance(c, { creditorId, contractId, canSeeComments: true });
  }
  @RequirePermission('contracts.performance') @Get('performance/summary')
  performanceSummary(@Council() c: string) { return this.svc.performanceSummary(c); }
  @RequirePermission('contracts.performance') @Post('performance')
  savePerformance(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.savePerformance(c, u || null, b);
  }

  // ---- Lessons learned -----------------------------------------------------
  @Get('lessons') lessons(@Council() c: string, @Query() q: Record<string, string>) {
    return this.svc.listLessons(c, { contractTypeId: q.contractTypeId, category: q.category, q: q.q });
  }
  @Post('lessons') saveLesson(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveLesson(c, u || null, b);
  }
}

/* Asked through the guard's own matcher, so a wildcard grant means the same
   thing here as it does when the guard refuses a route. */
const hasPerformance = (perms: string[] | undefined) => hasPermission(perms, 'contracts.performance');
