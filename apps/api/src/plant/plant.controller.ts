import { Body, Controller, Delete, Get, Header, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { PlantService } from './plant.service';

/* =============================================================================
 * THE PLANT MANAGEMENT ROUTES.
 *
 * @PermModule('plant') gives every route a default of plant.view for a read and
 * plant.edit for a write, and names the module switch this controller belongs
 * to, so a council that has not switched plant on has no reachable route at all
 * rather than a menu entry that 404s.
 *
 * TWO ROUTES GROUPS NAME A PERMISSION OF THEIR OWN:
 *
 *   plant.rates   the charge-out rates, the fuel tax credit codes and their
 *                 rates, the asset linkage and the module settings. F224 and
 *                 N57: a charge-out rate is what every job in the council is
 *                 billed at and a fuel tax credit rate goes onto a business
 *                 activity statement, so neither is a plant officer's field.
 *                 The asset link is here too, because joining a machine to a
 *                 fixed asset decides where its depreciation lands.
 *   plant.recover the recoveries and the claims: posting a timesheet's plant and
 *                 labour to jobs, posting a usage batch, cancelling one, and
 *                 lodging a fuel tax credit claim. Every one of these WRITES A
 *                 JOURNAL, which is deliberately not the same permission as
 *                 entering the usage that will be posted.
 *
 * Everything else is view and edit, which is a plant officer's day: open a
 * machine, read a meter, book a service, enter a tank of fuel, cost a timesheet.
 * ===========================================================================*/

@PermModule('plant')
@Controller('api/plant')
export class PlantController {
  constructor(private readonly svc: PlantService) {}

  // ---- Dashboard and settings ----------------------------------------------
  @Get('dashboard') dashboard(@Council() c: string) { return this.svc.dashboard(c); }
  @Get('settings') settings(@Council() c: string) { return this.svc.settings(c); }
  @RequirePermission('plant.rates') @Post('settings')
  saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveSettings(c, u || null, b); }

  // ---- Groups and fuel tax credit codes ------------------------------------
  @Get('groups') groups(@Council() c: string) { return this.svc.listGroups(c); }
  @RequirePermission('plant.rates') @Post('groups')
  saveGroup(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveGroup(c, u || null, b); }
  @Get('ftc-codes') ftcCodes(@Council() c: string) { return this.svc.listFtcCodes(c); }
  @RequirePermission('plant.rates') @Post('ftc-codes')
  saveFtcCode(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveFtcCode(c, u || null, b); }
  @RequirePermission('plant.rates') @Post('ftc-rates')
  saveFtcRate(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveFtcRate(c, u || null, b); }

  /* ---- The register --------------------------------------------------------
     THE ':id' ROUTES ARE LAST IN THIS FILE, AT THE BOTTOM, and that is not
     tidiness. Nest matches in declaration order, so a bare `@Get(':id')`
     declared here swallows EVERY one-segment GET below it: /api/plant/usage,
     /fuel, /ftc-claims, /ftc-preview, /timesheets and /asset-actions all
     arrived as a plant id and answered "that plant item is not there", which
     is a 404 on six working screens that looks exactly like an empty register.
     It is written as a rule rather than a habit because the next route somebody
     adds will be added at the end of the file, which is where ':id' used to be. */
  @Get('list') list(@Council() c: string, @Query() q: Record<string, string>) {
    return this.svc.listPlant(c, {
      q: q.q, groupId: q.groupId, status: q.status, basis: q.basis,
      hiredOnly: q.hiredOnly === 'true',
    });
  }
  @Get('count') count(@Council() c: string, @Query() q: Record<string, string>) {
    return this.svc.plantCount(c, { groupId: q.groupId, status: q.status });
  }

  /** The service forecast (F228): what is due, by date or by meter, and what cannot be told. */
  @Get('service-due') serviceDue(@Council() c: string, @Query('leadDays') lead?: string, @Query('plantId') plantId?: string) {
    return this.svc.serviceDue(c, { leadDays: lead != null ? Number(lead) : undefined, plantId });
  }
  /** The fleet comparison (F240): cost and utilisation per machine, per hour and per kilometre. */
  @Get('performance') performance(@Council() c: string, @Query('from') from?: string,
    @Query('to') to?: string, @Query('groupId') groupId?: string) {
    return this.svc.fleetPerformance(c, { from, to, groupId });
  }

  @Post() save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.savePlant(c, u || null, b); }

  // ---- Charge-out rates and meters -----------------------------------------
  @RequirePermission('plant.rates') @Post('rates')
  saveRate(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveRate(c, u || null, b); }
  @Post('meter-readings') addMeterReading(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.addMeterReading(c, u || null, b);
  }

  // ---- Tools (F237) ---------------------------------------------------------
  @Post('tools') saveTool(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveTool(c, u || null, b); }
  @Post(':id/tool-audit') auditTools(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.auditTools(c, u || null, id, b);
  }

  // ---- Service regimes ------------------------------------------------------
  @Post('regimes') saveRegime(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveRegime(c, u || null, b); }
  @Post('regimes/:id/service') recordService(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.recordService(c, u || null, id, b);
  }

  /* ---- Timesheet costing (F233, F234) -------------------------------------
     The costing lines hang off a timesheet entry rather than sitting on it, so
     one clocking can be split across several jobs and several machines. */
  /* The work list, served here rather than from the time module: plant does not
     depend on the people module being on, and a council running its fleet with
     payroll off still has to reach the recovery. */
  @Get('timesheets') timesheets(@Council() c: string, @Query('weeks') weeks?: string) {
    return this.svc.recoverableTimesheets(c, { weeks: weeks != null ? Number(weeks) : undefined });
  }
  @Get('timesheets/:id/costs') timesheetCosts(@Council() c: string, @Param('id') id: string) {
    return this.svc.timesheetCosts(c, id);
  }
  @Post('timesheet-costs') saveTimesheetCost(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveTimesheetCost(c, u || null, b);
  }
  @Delete('timesheet-costs/:id') deleteTimesheetCost(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.svc.deleteTimesheetCost(c, u || null, id);
  }
  /* The recovery itself. A preview is a READ of what would post, so it is the
     ordinary view permission; posting it writes two journals and is not. */
  @Get('timesheets/:id/recovery-preview') recoveryPreview(@Council() c: string, @Param('id') id: string) {
    return this.svc.recoverTimesheet(c, null, id, true);
  }
  @RequirePermission('plant.recover') @Post('timesheets/:id/recover')
  recoverTimesheet(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.svc.recoverTimesheet(c, u || null, id, false);
  }

  // ---- Hand-entered usage ---------------------------------------------------
  @Get('usage') usage(@Council() c: string, @Query() q: Record<string, string>) {
    return this.svc.listUsage(c, { plantId: q.plantId, jobId: q.jobId, state: q.state, from: q.from, to: q.to });
  }
  @Post('usage') addUsage(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.addUsage(c, u || null, b); }
  @RequirePermission('plant.recover') @Post('usage/post')
  postUsage(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.postUsage(c, u || null, b); }
  @RequirePermission('plant.recover') @Post('usage/:id/cancel')
  cancelUsage(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.cancelUsage(c, u || null, id, b);
  }

  // ---- Fuel and the fuel tax credit ----------------------------------------
  @Get('fuel') fuel(@Council() c: string, @Query() q: Record<string, string>) {
    return this.svc.listFuel(c, { plantId: q.plantId, from: q.from, to: q.to });
  }
  @Post('fuel') addFuel(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.addFuel(c, u || null, b); }
  @Get('ftc-claims') ftcClaims(@Council() c: string) { return this.svc.listFtcClaims(c); }
  @Get('ftc-preview') ftcPreview(@Council() c: string, @Query('from') from: string, @Query('to') to: string) {
    return this.svc.ftcPreview(c, { from, to });
  }
  @RequirePermission('plant.recover') @Post('ftc-claims')
  saveFtcClaim(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveFtcClaim(c, u || null, b); }
  @RequirePermission('plant.recover') @Post('ftc-claims/:id/lodge')
  lodgeFtcClaim(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.lodgeFtcClaim(c, u || null, id, b);
  }
  /* The working the accountant keeps with the activity statement: litres, rate
     and amount per machine, which is what substantiates the claim if it is
     ever asked about. */
  @Get('ftc-claims/:id/claim.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="fuel-tax-credit-claim.csv"')
  ftcClaimCsv(@Council() c: string, @Param('id') id: string) { return this.svc.ftcClaimCsv(c, id); }

  // ---- Decommissioning and disposal (F243, F244, F245) ---------------------
  @Get('asset-actions') assetActions(@Council() c: string) { return this.svc.pendingAssetActions(c); }
  @Post(':id/decommission') startDecommission(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.startDecommission(c, u || null, id, b);
  }
  @Post(':id/reactivate') reactivate(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.reactivate(c, u || null, id, b);
  }
  @Post('decommission-tasks/:id/complete') completeTask(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.completeTask(c, u || null, id, b);
  }
  @Post(':id/disposal') recordDisposal(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.recordDisposal(c, u || null, id, b);
  }
  /* Marking the asset side done. The plant register cannot write off a fixed
     asset by itself (that is the asset module's own journal and its own
     approval), so this records that somebody did it, with their name on it. */
  @RequirePermission('plant.rates') @Post('disposals/:id/asset-actioned')
  markAssetActioned(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.markAssetActioned(c, u || null, id, b);
  }

  /* ---- AND THE ':id' ROUTES, LAST ------------------------------------------
     See the note at the top of the register. Anything declared after these
     with a single path segment is unreachable: it arrives here as a plant id
     and answers 404. New one-segment routes go ABOVE this line. */
  @Get(':id') get(@Council() c: string, @Param('id') id: string) { return this.svc.getPlant(c, id); }
  /** Build 46 (demo P6): the charging basis from a date. */
  @Get(':id/basis-history') basisHistory(@Council() c: string, @Param('id') id: string) { return this.svc.basisHistory(c, id); }
  @RequirePermission('plant.rates') @Post(':id/basis-history') addBasis(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addBasis(c, u || null, id, b || {}); }
  /** The whole-of-life cost of one machine (F239), which is its maintenance job plus its recoveries. */
  /** WP10.18: a machine started from the purchase order line that bought it. */
  @Post('from-purchase-order/:lineId') fromPo(@Council() c: string, @ActingUser() u: string | null, @Param('lineId') id: string, @Body() b: any) { return this.svc.fromPurchaseOrder(c, u || null, id, b || {}); }
  /** WP10.20: the transactions behind the cost, recovery and fuel figures. */
  @Get(':id/transactions') transactions(@Council() c: string, @Param('id') id: string, @Query() q: any) { return this.svc.transactions(c, id, q || {}); }
  @Get(':id/lifetime') lifetime(@Council() c: string, @Param('id') id: string,
    @Query('from') from?: string, @Query('to') to?: string) {
    return this.svc.lifetime(c, id, { from, to });
  }
}
