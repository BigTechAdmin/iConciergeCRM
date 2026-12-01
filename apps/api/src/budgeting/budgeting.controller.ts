import { Body, Controller, Delete, Get, Header, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CurrentUser, PermModule, PermScope, RequirePermission, hasPermission } from '../auth/auth.decorators';
import { BudgetService, BudgetWho } from './budget.service';
import { LtfpService } from './ltfp.service';
import { BudgetReviewService } from './budget-review.service';

/** Budget preparation, forecasting and the long term financial plan (M18;
 *  migration 0396). Part of Finance (its switch), under its own permission
 *  `budget.*`, which follows Finance unless a role sets it. Three tiers:
 *    budget.view / budget.edit  read and prepare lines; an officer without
 *                               finance.edit or budget.approve is limited to
 *                               the cost centres they are responsible for.
 *    finance.edit               build versions, the salary model, the
 *                               allocations and the plan.
 *    budget.approve             approve or return submissions, lock rounds,
 *                               push a budget into the ledger, set who is
 *                               responsible, record the council's acceptance. */
const who = (user: any): BudgetWho => ({ id: user?.id || null, wide: hasPermission(user?.permissions, 'budget.approve') || hasPermission(user?.permissions, 'finance.edit') });

@Controller('api/budget')
@PermModule('finance')
@PermScope('budget')
export class BudgetingController {
  constructor(private readonly svc: BudgetService, private readonly ltfp: LtfpService, private readonly reviews: BudgetReviewService) {}

  /* ---- Build 51 (Changes v14): settings, fiscal periods, the worksheet, review rounds and the QBRS ---- */
  @Get('settings') settings(@Council() c: string) { return this.reviews.settings(c); }
  @Put('settings') @RequirePermission('budget.approve')
  saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.reviews.saveSettings(c, u, b || {}); }
  @Get('qbrs-lines') @RequirePermission('finance.view') qbrsLines(@Council() c: string) { return this.reviews.qbrsLines(c); }
  @Put('qbrs-lines/:id') @RequirePermission('finance.edit')
  saveQbrsLine(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.reviews.saveQbrsLine(c, u, id, b?.line ?? null); }
  @Get('years/:id/periods') periods(@Council() c: string, @Param('id') id: string) { return this.reviews.periods(c, id); }
  @Get('actuals') actuals(@Council() c: string, @CurrentUser() user: any, @Query() q: any) { return this.reviews.budgetActual(c, who(user), q); }
  /** My Budget: the cost centres the officer is responsible for; an officer responsible for none, who may see every line, sees every line. */
  @Get('actuals/mine') async actualsMine(@Council() c: string, @CurrentUser() user: any, @Query() q: any) {
    const mine = await this.svc.scope(c, { id: user?.id || null, wide: false });
    if (mine && mine.length) return { ...(await this.reviews.budgetActual(c, { id: user?.id || null, wide: false }, q)), mine: true };
    return { ...(await this.reviews.budgetActual(c, who(user), q)), mine: false };
  }
  @Get('versions/:id/worksheet') worksheet(@Council() c: string, @CurrentUser() user: any, @Param('id') id: string, @Query() q: any) { return this.reviews.worksheet(c, who(user), id, q); }
  @Put('lines/:id/periods') @RequirePermission('budget.edit')
  saveWorksheetLine(@Council() c: string, @CurrentUser() user: any, @Param('id') id: string, @Body() b: any) { return this.reviews.saveWorksheetLine(c, who(user), id, b || {}); }
  @Get('versions/:id/reviews') rounds(@Council() c: string, @Param('id') id: string) { return this.reviews.rounds(c, id); }
  @Post('versions/:id/reviews') @RequirePermission('budget.approve')
  createRound(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.reviews.createRound(c, u, id, b || {}); }
  @Get('reviews/:id') round(@Council() c: string, @CurrentUser() user: any, @Param('id') id: string) { return this.reviews.round(c, id, who(user)); }
  @Put('reviews/:id') @RequirePermission('budget.approve')
  updateRound(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.reviews.updateRound(c, u, id, b || {}); }
  @Post('reviews/:id/variations') @RequirePermission('budget.edit')
  addRoundVariation(@Council() c: string, @CurrentUser() user: any, @Param('id') id: string, @Body() b: any) { return this.reviews.addRoundVariation(c, who(user), id, b || {}); }
  @Post('variations/:id/withdraw') @RequirePermission('budget.edit')
  withdrawVariation(@Council() c: string, @CurrentUser() user: any, @Param('id') id: string) { return this.reviews.withdrawRoundVariation(c, who(user), id); }
  @Get('reviews/:id/chain/:ccId') chain(@Council() c: string, @CurrentUser() user: any, @Param('id') id: string, @Param('ccId') cc: string, @Query('nomineeEmployeeId') n: string) { return this.reviews.previewChain(c, who(user), id, cc, n || null); }
  @Post('reviews/:id/submit/:ccId') @RequirePermission('budget.edit')
  submitRound(@Council() c: string, @CurrentUser() user: any, @Param('id') id: string, @Param('ccId') cc: string, @Body() b: any) { return this.reviews.submitRound(c, who(user), id, cc, b || {}); }
  @Get('reviews/:id/qbrs') @RequirePermission('finance.view') qbrs(@Council() c: string, @Param('id') id: string, @Query() q: any) { return this.reviews.qbrs(c, id, q); }
  @Get('reviews/:id/qbrs.html') @RequirePermission('finance.view') @Header('Content-Type', 'text/html; charset=utf-8')
  qbrsHtml(@Council() c: string, @Param('id') id: string, @Query() q: any) { return this.reviews.qbrsHtml(c, id, q); }

  @Get('years') years(@Council() c: string) { return this.svc.years(c); }
  @Get('officers') @RequirePermission('budget.approve') officers(@Council() c: string) { return this.svc.officers(c); }
  @Get('hierarchy') hierarchy(@Council() c: string) { return this.svc.hierarchy(c); }
  @Put('hierarchy/:id') @RequirePermission('budget.approve')
  saveHierarchy(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.saveHierarchy(c, u, id, b || {}); }

  @Get('phasing') phasing(@Council() c: string) { return this.svc.phasingProfiles(c); }
  @Post('phasing') @RequirePermission('finance.edit')
  savePhasing(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.savePhasing(c, u, b || {}); }

  @Get('versions') versions(@Council() c: string, @Query() q: any) { return this.svc.versions(c, q); }
  @Post('versions') @RequirePermission('finance.edit')
  createVersion(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.createVersion(c, u, b || {}); }
  @Get('versions/:id') getVersion(@Council() c: string, @CurrentUser() user: any, @Param('id') id: string, @Query() q: any) { return this.svc.getVersion(c, who(user), id, q); }
  @Post('versions/:id/lock') @RequirePermission('budget.approve')
  lock(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.setLock(c, u, id, true); }
  @Post('versions/:id/unlock') @RequirePermission('budget.approve')
  unlock(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.setLock(c, u, id, false); }
  @Post('versions/:id/push') @RequirePermission('budget.approve')
  push(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.push(c, u, id); }
  @Post('versions/:id/allocate') @RequirePermission('finance.edit')
  allocate(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.allocate(c, u, id, b || {}); }
  @Get('versions/:id/sensitivity') sensitivity(@Council() c: string, @CurrentUser() user: any, @Param('id') id: string, @Query() q: any) { return this.svc.sensitivity(c, who(user), id, q); }
  @Get('versions/:id/history') @RequirePermission('finance.view') history(@Council() c: string, @Param('id') id: string) { return this.svc.history(c, id); }

  @Post('versions/:id/lines') saveLine(@Council() c: string, @CurrentUser() user: any, @Param('id') id: string, @Body() b: any) { return this.svc.saveLine(c, who(user), id, b || {}); }
  @Get('lines/:id/detail') lineDetail(@Council() c: string, @CurrentUser() user: any, @Param('id') id: string) { return this.svc.lineDetail(c, who(user), id); }
  @Delete('lines/:id') @RequirePermission('budget.edit') removeLine(@Council() c: string, @CurrentUser() user: any, @Param('id') id: string) { return this.svc.removeLine(c, who(user), id); }

  @Post('versions/:id/submissions/:ccId/submit') submit(@Council() c: string, @CurrentUser() user: any, @Param('id') id: string, @Param('ccId') cc: string) { return this.svc.submit(c, who(user), id, cc); }
  @Post('versions/:id/submissions/:ccId/decision') @RequirePermission('budget.approve')
  decide(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Param('ccId') cc: string, @Body() b: any) { return this.svc.decide(c, u, id, cc, b || {}); }

  @Post('versions/:id/variations') requestVariation(@Council() c: string, @CurrentUser() user: any, @Param('id') id: string, @Body() b: any) { return this.svc.requestVariation(c, who(user), id, b || {}); }
  @Get('versions/:id/variations') variations(@Council() c: string, @CurrentUser() user: any, @Param('id') id: string) { return this.svc.variations(c, who(user), id); }
  @Get('versions/:id/council-report') councilReport(@Council() c: string, @CurrentUser() user: any, @Param('id') id: string) { return this.svc.councilReport(c, who(user), id); }
  @Get('versions/:id/council-report.html') @Header('Content-Type', 'text/html; charset=utf-8') councilReportHtml(@Council() c: string, @CurrentUser() user: any, @Param('id') id: string) { return this.svc.councilReportHtml(c, who(user), id); }
  @Get('salary/settings') salarySettings(@Council() c: string) { return this.svc.salarySettings(c); }
  @Put('salary/settings') @RequirePermission('finance.edit')
  saveSalarySettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveSalarySettings(c, u, b || {}); }
  @Post('versions/:id/salary-changes') @RequirePermission('finance.edit')
  saveSalaryChange(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.saveSalaryChange(c, u, id, b || {}); }
  @Delete('salary-changes/:id') @RequirePermission('finance.edit')
  removeSalaryChange(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.removeSalaryChange(c, u, id); }
  @Get('versions/:id/salary-model') @RequirePermission('finance.view')
  salaryModel(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.salaryModel(c, u, id, {}); }
  @Post('versions/:id/salary-model') @RequirePermission('finance.edit')
  applySalaryModel(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.salaryModel(c, u, id, { apply: true }); }

  @Get('mine') mine(@Council() c: string, @CurrentUser() user: any, @Query() q: any) { return this.svc.myBudget(c, who(user), q); }
  @Get('transactions') transactions(@Council() c: string, @CurrentUser() user: any, @Query() q: any) { return this.svc.transactions(c, who(user), q); }

  @Get('ltfp') models(@Council() c: string) { return this.ltfp.models(c); }
  @Post('ltfp') @RequirePermission('finance.edit')
  createModel(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.ltfp.createModel(c, u, b || {}); }
  @Get('ltfp/:id') getModel(@Council() c: string, @Param('id') id: string) { return this.ltfp.getModel(c, id); }
  @Post('ltfp/:id/scenarios') @RequirePermission('finance.edit')
  saveScenario(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.ltfp.saveScenario(c, u, id, b || {}); }
  @Put('ltfp/scenarios/:sid/assumptions') @RequirePermission('finance.edit')
  saveAssumptions(@Council() c: string, @ActingUser() u: string | null, @Param('sid') sid: string, @Body() b: any) { return this.ltfp.saveAssumptions(c, u, sid, b || {}); }
  /* WP15.18 to WP15.21: the registers year by year, put into a scenario, and an officer's own figure. */
  @Get('ltfp/:id/register-feeds') feeds(@Council() c: string, @Param('id') id: string) { return this.ltfp.registerFeeds(c, id); }
  @Post('ltfp/scenarios/:scenarioId/register-feeds') @RequirePermission('finance.edit') applyFeeds(@Council() c: string, @ActingUser() u: string | null, @Param('scenarioId') s: string, @Body() b: any) { return this.ltfp.applyRegisterFeeds(c, u, s, b || {}); }
  @Post('ltfp/scenarios/:scenarioId/overrides') @RequirePermission('finance.edit') override(@Council() c: string, @ActingUser() u: string | null, @Param('scenarioId') s: string, @Body() b: any) { return this.ltfp.saveOverride(c, u, s, b || {}); }
  @Get('ltfp/:id/projection') project(@Council() c: string, @Param('id') id: string, @Query('scenarioId') s: string) { return this.ltfp.project(c, id, s || undefined); }
  @Get('ltfp/:id/compare') compare(@Council() c: string, @Param('id') id: string) { return this.ltfp.compare(c, id); }
  @Get('ltfp/:id/reconcile') reconcile(@Council() c: string, @Param('id') id: string) { return this.ltfp.reconcile(c, id); }
  @Post('ltfp/:id/accept') @RequirePermission('budget.approve')
  accept(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.ltfp.accept(c, u, id, b || {}); }
  @Post('ltfp/:id/copy') @RequirePermission('finance.edit')
  copy(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.ltfp.copyModel(c, u, id, b || {}); }
  @Get('ltfp/:id/history') @RequirePermission('finance.view') ltfpHistory(@Council() c: string, @Param('id') id: string) { return this.ltfp.history(c, id); }
}
