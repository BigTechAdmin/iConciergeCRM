import { Body, Controller, Get, Header, Param, Patch, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { JobCostingService } from './jobcosting.service';
import { RecurringJobsService } from './recurring-jobs.service';

/* =============================================================================
 * THE JOB COSTING ROUTES.
 *
 * @PermModule('jobs') gives every route a default of jobs.view for a read and
 * jobs.edit for a write, and tells the guard which module switch this controller
 * belongs to, so a council that has not switched job costing on has no reachable
 * route rather than a hidden menu entry.
 *
 * Three routes name a permission of their own, and N49 is the requirement behind
 * all three: configuration, schedule setup and the financial-controller
 * functions are restricted to authorised roles.
 *
 *   jobs.config    the code catalogue, the job types and the settings. Who may
 *                  code what is a council's control environment, not a works
 *                  officer's preference, and the thresholds decide which jobs
 *                  show red on a manager's screen.
 *   jobs.schedule  the agency schedules, their activities and their
 *                  reallocations. A schedule is an agreement with a state
 *                  agency, and its unit rates are what every claim is computed
 *                  from.
 *   jobs.claim     submitting a claim or raising a private works recovery, both
 *                  of which raise a debtor invoice. Billing somebody is not an
 *                  edit, and it is deliberately NOT the same permission as
 *                  setting the rate it is billed at.
 *
 * Everything else is view and edit, which is a works officer's whole day: open a
 * job, add a work order, set a budget, read what it has cost.
 * ===========================================================================*/

@PermModule('jobs')
@Controller('api/jobs')
export class JobCostingController {
  constructor(private readonly svc: JobCostingService, private readonly recurring: RecurringJobsService) {}

  // ---- Dashboard & settings -------------------------------------------------
  @Get('dashboard') dashboard(@Council() c: string) { return this.svc.dashboard(c); }
  @Get('settings')  settings(@Council() c: string) { return this.svc.settings(c); }
  @RequirePermission('jobs.config') @Post('settings')
  saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveSettings(c, u || null, b); }

  /* ---- The pickers ---------------------------------------------------------
     Served from this controller rather than from finance or fees, because a
     council can have job costing on with either of those off and a dropdown
     that 403s is a job nobody can code. */
  @Get('financial-years') years(@Council() c: string) { return this.svc.financialYears(c); }
  @Get('accounts') accounts(@Council() c: string) { return this.svc.accounts(c); }
  @Get('cost-centres') costCentres(@Council() c: string) { return this.svc.costCentres(c); }
  @Get('debtors') debtors(@Council() c: string) { return this.svc.debtors(c); }

  // ---- The catalogue --------------------------------------------------------
  @Get('codes')  codes(@Council() c: string, @Query('kind') kind?: string) { return this.svc.listCodes(c, kind); }
  @RequirePermission('jobs.config') @Post('codes')
  saveCode(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveCode(c, u || null, b); }
  @Get('types')  types(@Council() c: string) { return this.svc.listTypes(c); }
  @RequirePermission('jobs.config') @Post('types')
  saveType(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveType(c, u || null, b); }
  /* What a job of this type may be coded to (F200). The screen asks for it so
     the picker offers the right codes; the SERVICE refuses a code outside the
     list on save, because an officer with an old tab is exactly the person who
     files a cost against the wrong activity. */
  @Get('types/:id/codes') typeCodes(@Council() c: string, @Param('id') id: string) { return this.svc.codesForType(c, id); }

  // ---- Jobs -----------------------------------------------------------------
  /* 'jobs/count', 'jobs/positions' and 'jobs/archive-candidates' are declared
     BEFORE 'jobs/:id', which would otherwise take "count" for a job id and
     answer with a 404 about a job nobody asked for. */
  @Get('list') list(@Council() c: string, @Query() q: Record<string, string>) {
    return this.svc.listJobs(c, {
      q: q.q, level: q.level, status: q.status, typeId: q.typeId, parentId: q.parentId,
      assetId: q.assetId, grantId: q.grantId, customerId: q.customerId,
      includeArchived: q.includeArchived === 'true', privateWorksOnly: q.privateWorksOnly === 'true',
    });
  }
  @Get('count') count(@Council() c: string, @Query() q: Record<string, string>) {
    return this.svc.jobsCount(c, { level: q.level, status: q.status, typeId: q.typeId, includeArchived: q.includeArchived === 'true' });
  }
  /** The register with every row's position on it: what the dashboard and the exception list read. */
  @Get('positions') positions(@Council() c: string, @Query('level') level?: string,
    @Query('financialYearId') fy?: string, @Query('flag') flag?: string) {
    return this.svc.positions(c, { level, financialYearId: fy, flag });
  }
  /* WP12.11, WP12.12: recurring and routine work. Before ':id'. */
  @Get('recurring') recurringList(@Council() c: string) { return this.recurring.list(c); }
  @Post('recurring') recurringSave(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.recurring.save(c, u || null, b || {}); }
  @Post('recurring/generate') recurringGenerate(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.recurring.generate(c, u || null, b?.scheduleId || null, b?.asAt || null); }
  @Get('recurring/:id/occurrences') recurringOccurrences(@Council() c: string, @Param('id') id: string) { return this.recurring.occurrences(c, id); }
  @Post('recurring/:id/active') recurringActive(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.recurring.setActive(c, u || null, id, b?.isActive !== false); }
  /* WF-G5: labour and plant costs, consolidated, and as a file for finance. Before ':id'. */
  @Get('reports/labour-plant') labourPlant(@Council() c: string, @Query() q: any) { return this.svc.labourPlantReport(c, q || {}); }
  @Get('reports/labour-plant.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="labour-and-plant-costs.csv"')
  labourPlantCsv(@Council() c: string, @Query() q: any) { return this.svc.labourPlantCsv(c, q || {}); }
  @Get('archive-candidates') archiveCandidates(@Council() c: string) { return this.svc.archiveCandidates(c); }

  @Get(':id') get(@Council() c: string, @Param('id') id: string) { return this.svc.getJob(c, id); }
  @Post() save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveJob(c, u || null, b); }
  @Get(':id/position') position(@Council() c: string, @Param('id') id: string, @Query('financialYearId') fy?: string) {
    return this.svc.position(c, id, fy);
  }
  @Get(':id/costs') costs(@Council() c: string, @Param('id') id: string, @Query('from') from?: string, @Query('to') to?: string) {
    return this.svc.costsByType(c, id, { from, to });
  }
  /** The drill-down (F220): every ledger line on the job and its subtree. */
  @Get(':id/transactions') transactions(@Council() c: string, @Param('id') id: string,
    @Query('from') from?: string, @Query('to') to?: string) {
    return this.svc.listTransactions(c, id, { from, to });
  }
  @Post(':id/copy') copy(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.copyJob(c, u || null, id, b);
  }
  /* Moving a job is its own act rather than a field on the form: it moves every
     cost already posted under it to a different place in a council's reports. */
  @Patch(':id/parent') reparent(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.reparentJob(c, u || null, id, b);
  }
  /* The cleanse (F202). Nothing is deleted: this is an archive with a date and a
     name on it, and an archived job is still searchable. */
  @Post(':id/archive') archive(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.archiveJob(c, u || null, id, b);
  }
  @Post('budgets') saveBudget(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveBudget(c, u || null, b);
  }

  // ---- Private works recovery ----------------------------------------------
  @Get(':id/recovery/preview') recoveryPreview(@Council() c: string, @Param('id') id: string,
    @Query('marginPercent') margin?: string, @Query('to') to?: string) {
    return this.svc.recoveryPreview(c, id, { marginPercent: margin != null ? Number(margin) : undefined, to });
  }
  @RequirePermission('jobs.claim') @Post(':id/recovery')
  raiseRecovery(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.raiseRecovery(c, u || null, id, b);
  }
  @RequirePermission('jobs.claim') @Post('recoveries/:id/cancel')
  cancelRecovery(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.cancelRecovery(c, u || null, id, b);
  }

  // ---- Agency contract schedules and claims --------------------------------
  @Get('schedules/list') schedules(@Council() c: string, @Query('state') state?: string, @Query('financialYearId') fy?: string) {
    return this.svc.listSchedules(c, { state, financialYearId: fy });
  }
  @RequirePermission('jobs.schedule') @Post('schedules')
  saveSchedule(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveSchedule(c, u || null, b); }
  @Get('schedules/:id') schedule(@Council() c: string, @Param('id') id: string) { return this.svc.getSchedule(c, id); }
  @RequirePermission('jobs.schedule') @Post('schedule-activities')
  saveActivity(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveActivity(c, u || null, b); }
  @RequirePermission('jobs.schedule') @Post('reallocations')
  reallocate(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.reallocate(c, u || null, b); }

  @Get('schedules/:id/claim-preview') claimPreview(@Council() c: string, @Param('id') id: string,
    @Query('from') from?: string, @Query('to') to?: string) {
    return this.svc.claimPreview(c, id, { from, to });
  }
  @Get('claims/list') claims(@Council() c: string, @Query('state') state?: string) { return this.svc.listClaims(c, { state }); }
  @Post('claims') saveClaim(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveClaim(c, u || null, b); }
  @Get('claims/:id') claim(@Council() c: string, @Param('id') id: string) { return this.svc.getClaim(c, id); }
  @RequirePermission('jobs.claim') @Post('claims/:id/submit')
  submitClaim(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.submitClaim(c, u || null, id, b);
  }
  @RequirePermission('jobs.claim') @Post('claims/:id/cancel')
  cancelClaim(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.cancelClaim(c, u || null, id, b);
  }
  /* The file the agency asks for (F215). A CSV rather than a form on a website,
     because what a portal wants uploaded changes and a file a council can check
     in a spreadsheet before it goes does not. */
  @Get('claims/:id/claim.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="contract-claim.csv"')
  claimCsv(@Council() c: string, @Param('id') id: string) { return this.svc.claimCsv(c, id); }
}
