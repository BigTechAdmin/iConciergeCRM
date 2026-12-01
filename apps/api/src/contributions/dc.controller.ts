import { Body, Controller, Get, Header, Param, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CurrentUser, PermModule, RequirePermission } from '../auth/auth.decorators';
import { XLSX_CONTENT_TYPE } from '../common/xlsx';
import { ContributionsService } from './contributions.service';
import { DcAgreementsService } from './dc-agreements.service';
import { DcProjectsService } from './dc-projects.service';
import { DcInsightService } from './dc-insight.service';
import { DcT1Service } from './dc-t1.service';
import { DcAlertsService } from './dc-alerts.service';
import { DcReportsService } from './dc-reports.service';
import { DcDemoService } from './dc-demo.service';

/**
 * The rest of the developer contributions module (BTC-SPEC-DC-01). Gated like the
 * register it extends, @PermModule('planning'): reads need planning.view and
 * writes planning.edit. A decision not to collect money (accepting land or works
 * in place of a payment, waiving an obligation, releasing or calling a security)
 * is on planning.wik, which the install grants to nothing. The TechnologyOne
 * interface, the alerts and the demonstration data are configuration, on
 * planning.config.
 */
const who = (me: any) => me?.displayName || me?.username || null;

@PermModule('planning')
@Controller('api/contributions')
export class DcController {
  constructor(
    private readonly contrib: ContributionsService,
    private readonly agreements: DcAgreementsService,
    private readonly projects: DcProjectsService,
    private readonly insight: DcInsightService,
    private readonly t1: DcT1Service,
    private readonly alerts: DcAlertsService,
    private readonly reports: DcReportsService,
    private readonly demo: DcDemoService,
  ) {}

  // ---- DC-01 planning agreements -------------------------------------------
  @Get('agreements') agreementList(@Council() c: string, @Query() q: any) { return this.agreements.list(c, q); }
  @Get('agreements/register/print') @Header('Content-Type', 'text/html; charset=utf-8')
  agreementRegister(@Council() c: string) { return this.agreements.publicRegisterHtml(c); }
  @Get('agreements/register') agreementRegisterRows(@Council() c: string) { return this.agreements.publicRegister(c); }
  @Get('agreements/statement') agreementStatement(@Council() c: string, @Query('year') y?: string) { return this.agreements.statementSection(c, y); }
  @Get('agreements/:id') agreement(@Council() c: string, @Param('id') id: string) { return this.agreements.get(c, id); }
  @Post('agreements') saveAgreement(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Body() b: any) { return this.agreements.save(c, u || null, who(me), b); }
  @Post('agreements/:id/status') agreementStatus(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) {
    return this.agreements.setStatus(c, u || null, who(me), id, b);
  }
  @Post('agreements/:id/parties') addParty(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.agreements.addParty(c, u || null, id, b); }
  @Post('agreements/:id/parties/:partyId/remove') removeParty(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Param('partyId') p: string) { return this.agreements.removeParty(c, u || null, id, p); }
  @Post('agreements/:id/applications') addApplication(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.agreements.addApplication(c, u || null, id, b); }
  @Post('agreements/:id/applications/:applicationId/remove') removeApplication(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Param('applicationId') a: string) { return this.agreements.removeApplication(c, u || null, id, a); }
  @Post('agreements/:id/land') addLand(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.agreements.addLand(c, u || null, id, b); }
  @Post('agreements/:id/land/:landId/remove') removeLand(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Param('landId') l: string) { return this.agreements.removeLand(c, u || null, id, l); }
  @Post('agreements/:id/plans') setAgreementPlan(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.agreements.setPlan(c, u || null, id, b); }
  @Post('agreements/:id/plans/:planId/remove') removeAgreementPlan(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Param('planId') p: string) { return this.agreements.removePlan(c, u || null, id, p); }
  @Get('by-application/:applicationId/agreements') agreementsForApplication(@Council() c: string, @Param('applicationId') a: string) { return this.agreements.forApplication(c, a); }

  // ---- DC-02 obligations -----------------------------------------------------
  @Get('obligations') obligations(@Council() c: string, @Query() q: any) { return this.agreements.obligations(c, undefined, q); }
  @Post('agreements/:id/obligations') saveObligation(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.agreements.saveObligation(c, u || null, id, b); }
  @Get('obligations/:id/payable') obligationPayable(@Council() c: string, @Param('id') id: string, @Query('asAt') a?: string) { return this.agreements.payable(c, id, a); }
  @Post('obligations/:id/trigger') triggerObligation(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.agreements.triggerObligation(c, u || null, id, b); }
  @Post('obligations/:id/receipt') receiptObligation(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.agreements.receiptObligation(c, u || null, id, b); }
  @Post('obligations/:id/deliver') deliverObligation(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.agreements.deliverObligation(c, u || null, id, b); }
  @Post('obligations/:id/accept') @RequirePermission('planning.wik')
  acceptObligation(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) { return this.agreements.acceptObligation(c, u || null, who(me), id, b); }
  @Post('obligations/:id/waive') @RequirePermission('planning.wik')
  waiveObligation(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.agreements.waiveObligation(c, u || null, id, b); }

  // ---- DC-03 securities ------------------------------------------------------
  @Get('securities') securities(@Council() c: string, @Query() q: any) { return this.agreements.securities(c, q); }
  @Get('securities/expiring') async expiring(@Council() c: string, @Query('days') d?: string) {
    return this.agreements.securities(c, { expiringDays: d != null && d !== '' ? Number(d) : await this.agreements.expiringDays(c) });
  }
  @Get('securities/:id') security(@Council() c: string, @Param('id') id: string) { return this.agreements.security(c, id); }
  @Post('securities') saveSecurity(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Body() b: any) { return this.agreements.saveSecurity(c, u || null, who(me), b); }
  @Post('securities/:id/release') @RequirePermission('planning.wik')
  releaseSecurity(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) { return this.agreements.moveSecurity(c, u || null, who(me), id, 'release', b); }
  @Post('securities/:id/call') @RequirePermission('planning.wik')
  callSecurity(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) { return this.agreements.moveSecurity(c, u || null, who(me), id, 'call', b); }
  @Post('securities/:id/extend') extendSecurity(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) { return this.agreements.extendSecurity(c, u || null, who(me), id, b); }

  // ---- DC-07 infrastructure projects -----------------------------------------
  @Get('projects') projectList(@Council() c: string, @Query() q: any) { return this.projects.list(c, q); }
  @Get('projects/pick') projectPick(@Council() c: string) { return this.projects.pick(c); }
  @Get('projects/:id') project(@Council() c: string, @Param('id') id: string) { return this.projects.get(c, id); }
  @Post('projects') saveProject(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.projects.save(c, u || null, b); }
  @Post('projects/:id/funding') saveFunding(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.projects.saveFunding(c, u || null, id, b); }
  @Post('projects/:id/funding/:fundingId/remove') removeFunding(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Param('fundingId') f: string) { return this.projects.removeFunding(c, u || null, id, f); }
  @Post('projects/:id/works') linkWork(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.projects.linkWork(c, u || null, id, b); }
  @Post('projects/:id/expenditure') linkExpenditure(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.projects.linkExpenditure(c, u || null, id, b); }
  @Post('projects/:id/spend') spend(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.projects.spend(c, u || null, id, b); }

  // ---- DC-06 outstanding, arrangements, refunds --------------------------------
  @Get('outstanding') outstanding(@Council() c: string, @Query() q: any) { return this.insight.outstanding(c, q); }
  @Post('levies/:levyId/arrangement') arrangement(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('levyId') id: string, @Body() b: any) {
    return this.insight.setArrangement(c, u || null, who(me), id, b);
  }
  @Post('levies/:levyId/details') levyDetails(@Council() c: string, @ActingUser() u: string | null, @Param('levyId') id: string, @Body() b: any) { return this.contrib.setLevyDetails(c, u || null, id, b); }
  @Get('levies/:levyId/receipt') @Header('Content-Type', 'text/html; charset=utf-8') levyReceipt(@Council() c: string, @Param('levyId') id: string) { return this.contrib.levyReceiptHtml(c, id); }
  @Get('refunds') refunds(@Council() c: string, @Query('levyId') l?: string) { return this.contrib.refunds(c, l); }
  @Post('refunds') refund(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.agreements.refund(c, u || null, b); }

  // ---- DC-05 forecast ----------------------------------------------------------
  @Get('forecast') forecast(@Council() c: string, @Query() q: any) { return this.insight.forecast(c, q); }
  @Get('forecast/scenarios') scenarios(@Council() c: string) { return this.insight.scenarios(c); }
  @Get('forecast/compare') compare(@Council() c: string, @Query() q: any) { return this.insight.compareScenarios(c, q); }
  @Post('forecast/scenarios') saveScenario(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.insight.saveScenario(c, u || null, b); }
  @Get('forecast/growth') growth(@Council() c: string, @Query('scenarioId') s: string, @Query('planId') p?: string) { return this.insight.growth(c, s, p); }
  @Post('forecast/growth') saveGrowth(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.insight.saveGrowth(c, u || null, b); }
  @Post('forecast/growth/:id/remove') removeGrowth(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.insight.removeGrowth(c, u || null, id); }
  @Get('forecast/snapshots') snapshots(@Council() c: string) { return this.insight.snapshots(c); }
  @Post('forecast/snapshots') saveSnapshot(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Body() b: any) { return this.insight.saveSnapshot(c, u || null, who(me), b); }

  // ---- DC-08 funding gap -------------------------------------------------------
  @Get('funding-gap') fundingGap(@Council() c: string, @Query() q: any) { return this.insight.fundingGap(c, q); }

  // ---- DC-13 dashboard ---------------------------------------------------------
  @Get('insight') insightDashboard(@Council() c: string, @Query() q: any) { return this.insight.dashboard(c, q); }
  @Get('drill/:tile') drill(@Council() c: string, @Param('tile') t: string, @Query() q: any) { return this.insight.drill(c, t, q); }

  // ---- DC-09 to DC-12 TechnologyOne --------------------------------------------
  @Get('t1/settings') t1Settings(@Council() c: string) { return this.t1.settings(c); }
  @Put('t1/settings') @RequirePermission('planning.config') saveT1Settings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.t1.saveSettings(c, u || null, b); }
  @Post('t1/import/:feed') t1Import(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('feed') f: string, @Body() b: any) { return this.t1.importFile(c, u || null, who(me), f, b); }
  @Post('t1/pull/:feed') t1Pull(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('feed') f: string, @Body() b: any) { return this.t1.pull(c, u || null, who(me), f, b); }
  @Get('t1/imports') t1Imports(@Council() c: string) { return this.t1.imports(c); }
  @Get('t1/imports/:id') t1ImportDetail(@Council() c: string, @Param('id') id: string) { return this.t1.importDetail(c, id); }
  @Get('t1/receipts') t1Receipts(@Council() c: string, @Query('status') s?: string) { return this.t1.receipts(c, { status: s }); }
  @Post('t1/receipts/:id/match') t1Match(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) { return this.t1.matchReceipt(c, u || null, who(me), id, b); }
  @Post('t1/receipts/:id/ignore') t1Ignore(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.t1.ignoreReceipt(c, u || null, id, b); }
  @Get('t1/proposals') proposals(@Council() c: string, @Query('status') s?: string) { return this.t1.proposals(c, { status: s }); }
  @Post('t1/proposals/:id/accept') acceptProposal(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) { return this.t1.acceptProposal(c, u || null, who(me), id, b); }
  @Post('t1/proposals/:id/reject') rejectProposal(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) { return this.t1.rejectProposal(c, u || null, who(me), id, b); }
  @Get('t1/condition-rules') conditionRules(@Council() c: string) { return this.t1.conditionRules(c); }
  @Post('t1/condition-rules') saveConditionRule(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.t1.saveConditionRule(c, u || null, b); }
  @Get('t1/events') events(@Council() c: string, @Query('applicationId') a?: string) { return this.t1.events(c, a); }
  @Post('applications/:applicationId/events') recordEvent(@Council() c: string, @ActingUser() u: string | null, @Param('applicationId') a: string, @Body() b: any) { return this.t1.recordEvent(c, u || null, a, { ...b, source: 'manual' }); }
  @Get('t1/property-search') propertySearch(@Council() c: string, @Query('q') q: string) { return this.t1.searchProperty(c, q); }
  @Post('parcels/lineage') addLineage(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.t1.addLineage(c, u || null, b); }
  @Get('parcels/:parcelId/contributions') forParcel(@Council() c: string, @Param('parcelId') p: string) { return this.t1.forParcel(c, p); }
  @Post('t1/export') t1Export(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.t1.exportJournals(c, u || null, b); }
  @Get('t1/exports') t1Exports(@Council() c: string) { return this.t1.exports(c); }
  @Get('reconciliation') reconcile(@Council() c: string, @Query() q: any) { return this.t1.reconcile(c, q); }
  @Post('reconciliation/confirm') confirmRecon(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.t1.confirmReconciliation(c, u || null, b); }

  // ---- DC-14 alerts ------------------------------------------------------------
  @Get('alerts/worklist') alertWorklist(@Council() c: string) { return this.alerts.worklist(c); }
  @Get('alerts/settings') alertSettings(@Council() c: string) { return this.alerts.settings(c); }
  @Put('alerts/settings') @RequirePermission('planning.config') saveAlert(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.alerts.saveSetting(c, u || null, b); }
  @Post('alerts/run') @RequirePermission('planning.config') runAlerts(@Council() c: string) { return this.alerts.sweep(c); }
  @Get('alerts/sent') alertsSent(@Council() c: string) { return this.alerts.sentLog(c); }
  @Get('alerts/officers') alertOfficers(@Council() c: string) { return this.alerts.officers(c); }

  // ---- DC-15 history -----------------------------------------------------------
  @Get('history/:kind/:id') history(@Council() c: string, @Param('kind') k: string, @Param('id') id: string) { return this.reports.history(c, k, id); }

  // ---- DC-16 reports -----------------------------------------------------------
  @Get('reports') reportList() { return this.reports.list(); }
  @Get('reports/:key') report(@Council() c: string, @Param('key') k: string, @Query() q: any) { return this.reports.run(c, k, q); }
  @Get('reports/:key/print') @Header('Content-Type', 'text/html; charset=utf-8') reportPrint(@Council() c: string, @Param('key') k: string, @Query() q: any) { return this.reports.html(c, k, q); }
  @Get('reports/:key/xlsx') async reportXlsx(@Council() c: string, @Param('key') k: string, @Query() q: any, @Res() res: Response) {
    const x = await this.reports.xlsx(c, k, q);
    res.setHeader('Content-Type', XLSX_CONTENT_TYPE); res.setHeader('Content-Disposition', `attachment; filename="${x.name.replace(/[^a-z0-9_.-]/gi, '')}"`); res.send(x.buf);
  }
  @Post('reports/:key/schedule') scheduleReport(@Council() c: string, @CurrentUser() me: any, @Param('key') k: string, @Body() b: any) { return this.reports.schedule(c, me, k, b); }

  // ---- DC-18 demonstration data ------------------------------------------------
  @Get('demo') demoStatus(@Council() c: string) { return this.demo.status(c); }
  @Post('demo/load') @RequirePermission('planning.config') loadDemo(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any) { return this.demo.load(c, u || null, who(me)); }
}
