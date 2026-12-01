import { Body, Controller, Get, Header, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CurrentUser, PermModule, RequirePermission } from '../auth/auth.decorators';
import { ContributionsService } from './contributions.service';

/**
 * ContributionsController — the s7.11 / s7.12 developer-contributions register.
 * Gated `@PermModule('planning')`: reads need planning.view, writes planning.edit.
 */
@PermModule('planning')
@Controller('api/contributions')
export class ContributionsController {
  constructor(private readonly svc: ContributionsService) {}

  @Get('dashboard') dashboard(@Council() c: string) { return this.svc.dashboard(c); }
  @Get('plans') listPlans(@Council() c: string) { return this.svc.listPlans(c); }
  @Get('plans/:id') getPlan(@Council() c: string, @Param('id') id: string) { return this.svc.getPlan(c, id); }
  @Post('plans') savePlan(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.savePlan(c, u || null, b); }
  @Post('plans/:id/rates') saveRate(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.saveRate(c, u || null, id, b); }
  @Post('rates/:rateId/remove') removeRate(@Council() c: string, @ActingUser() u: string | null, @Param('rateId') rid: string) { return this.svc.removeRate(c, u || null, rid); }
  @Post('plans/:id/expenditure') addExpenditure(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addExpenditure(c, u || null, id, b); }
  @Post('expenditure/:expId/remove') removeExpenditure(@Council() c: string, @ActingUser() u: string | null, @Param('expId') eid: string) { return this.svc.removeExpenditure(c, u || null, eid); }

  // works schedule + interest + annual statement
  @Get('plans/:id/works') listWorks(@Council() c: string, @Param('id') id: string) { return this.svc.listWorks(c, id); }
  /* RE-PROGRAMMING A WORK RECORDS WHO DID IT, which is why the acting user's
     name is handed down: a work moving from one year to the next is the fact a
     council is asked about most often, and "deferred, by somebody" is not an
     answer. */
  @Post('plans/:id/works') saveWork(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) {
    return this.svc.saveWork(c, u || null, id, b, me?.displayName || me?.username || null);
  }
  @Get('plans/:id/position') position(@Council() c: string, @Param('id') id: string) { return this.svc.planPosition(c, id); }

  /* ---- The works schedule, across the plans and by year -------------------
     A council does not ask "what is in the open space plan"; it asks "what are
     we building in 2027/28 and can we afford it". That question crosses the
     plans, which is why it is one read rather than one per plan. */
  @Get('works-schedule') worksSchedule(@Council() c: string, @Query() q: any) { return this.svc.worksSchedule(c, q); }
  @Get('worklist') worklist(@Council() c: string) { return this.svc.worklist(c); }

  @Get('settings') settings(@Council() c: string) { return this.svc.settings(c); }
  /* The figures that decide what every plan screen says, so they are a
     configuration decision rather than a day's work. */
  @Put('settings') @RequirePermission('planning.config')
  saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveSettings(c, u || null, b);
  }

  /* ---- The work a developer built instead of paying -----------------------
     OFFERING IS RECORDED BY ANYBODY WHO TAKES THE CALL; AGREEING AND ACCEPTING
     ARE NOT. Agreeing to take a roundabout instead of a million dollars is a
     decision not to collect money in cash, and accepting the delivery is what
     credits the levy. Both are on `planning.wik`, which the install grants to
     nothing. */
  @Get('works-in-kind') wikList(@Council() c: string, @Query() q: any) { return this.svc.wikList(c, q); }
  @Post('plans/:id/works-in-kind') wikOffer(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) {
    return this.svc.wikOffer(c, u || null, me?.displayName || me?.username || null, id, b);
  }
  @Post('works-in-kind/:wikId/agree') @RequirePermission('planning.wik')
  wikAgree(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('wikId') id: string, @Body() b: any) {
    return this.svc.wikAgree(c, u || null, me?.displayName || me?.username || null, id, b);
  }
  @Post('works-in-kind/:wikId/decline') @RequirePermission('planning.wik')
  wikDecline(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('wikId') id: string, @Body() b: any) {
    return this.svc.wikDecline(c, u || null, me?.displayName || me?.username || null, id, b);
  }
  @Post('works-in-kind/:wikId/accept') @RequirePermission('planning.wik')
  wikAccept(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('wikId') id: string, @Body() b: any) {
    return this.svc.wikAccept(c, u || null, me?.displayName || me?.username || null, id, b);
  }
  @Post('works/:workId/remove') removeWork(@Council() c: string, @ActingUser() u: string | null, @Param('workId') wid: string) { return this.svc.removeWork(c, u || null, wid); }
  @Post('plans/:id/interest') recordInterest(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.recordInterest(c, u || null, id, b); }
  @Get('annual-statement') annualStatement(@Council() c: string, @Query('year') year?: string) { return this.svc.annualStatement(c, year); }
  @Get('annual-statement/print') @Header('Content-Type', 'text/html; charset=utf-8') annualStatementPrint(@Council() c: string, @Query('year') year?: string) { return this.svc.annualStatementHtml(c, year); }

  // levies
  @Get('levies') listLevies(@Council() c: string, @Query('status') s?: string, @Query('planId') p?: string, @Query('q') q?: string) { return this.svc.listLevies(c, { status: s, planId: p, q }); }
  /* How many levies the same filters really match, and how much was levied and is
     still outstanding across all of them. The register above returns 500 and the
     grid filters THOSE in the browser, so an application number typed into the
     column filter came back as "never levied" - a developer proceeding without
     paying - and the restricted-money totals covered only the visible page. This
     is s7.11 money that has to be accounted for in the annual statements, so the
     totals come from the database over the whole set. Separate endpoint, called
     once per screen open; see common/register-cap.ts.
     'levies/count' cannot collide with 'levies/:id/payable' (different depth),
     but it is declared here beside the list it belongs to. */
  @Get('levies/count') leviesCount(@Council() c: string, @Query('status') s?: string, @Query('planId') p?: string, @Query('q') q?: string) { return this.svc.leviesCount(c, { status: s, planId: p, q }); }
  @Get('levies/:id/payable') payable(@Council() c: string, @Param('id') id: string, @Query('asAt') asAt?: string) { return this.svc.currentPayable(c, id, asAt); }
  @Get('by-application/:applicationId') byApplication(@Council() c: string, @Param('applicationId') aid: string) { return this.svc.listByApplication(c, aid); }
  @Post('applications/:applicationId/levy') levy(@Council() c: string, @ActingUser() u: string | null, @Param('applicationId') aid: string, @Body() b: any) { return this.svc.levy(c, u || null, aid, b); }
  @Post('levies/:levyId/pay') payLevy(@Council() c: string, @ActingUser() u: string | null, @Param('levyId') lid: string, @Body() b: any) { return this.svc.payLevy(c, u || null, lid, b); }
  @Post('levies/:levyId/waive') waiveLevy(@Council() c: string, @ActingUser() u: string | null, @Param('levyId') lid: string, @Body() b: any) { return this.svc.waiveLevy(c, u || null, lid, b); }
  @Post('levies/:levyId/remove') removeLevy(@Council() c: string, @ActingUser() u: string | null, @Param('levyId') lid: string) { return this.svc.removeLevy(c, u || null, lid); }
}
