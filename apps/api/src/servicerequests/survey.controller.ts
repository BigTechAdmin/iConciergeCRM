import { Body, Controller, Get, Header, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, Public, RequirePermission } from '../auth/auth.decorators';
import { RateLimit } from '../common/rate-limit.guard';
import { SurveyService } from './survey.service';

/**
 * The survey after a request is finished (CRM-10). Results and follow ups need
 * requests.view and requests.edit; the questions, the sampling and the team
 * leaders are council-wide settings and need requests.admin.
 */
@PermModule('requests')
@Controller('api/sr/surveys')
export class SurveyController {
  constructor(private readonly svc: SurveyService) {}

  @Get('config') config(@Council() c: string) { return this.svc.config(c); }
  @Get() list(@Council() c: string, @Query() q: any) { return this.svc.list(c, q); }
  @Get('report') report(@Council() c: string, @Query() q: any) { return this.svc.report(c, q); }
  @Get('followups') followups(@Council() c: string, @Query() q: any) { return this.svc.followups(c, q); }
  @Get('requests/:id') forRequest(@Council() c: string, @Param('id') id: string) { return this.svc.forRequest(c, id); }
  @Get('customers/:id') forCustomer(@Council() c: string, @Param('id') id: string) { return this.svc.forCustomer(c, id); }
  @RequirePermission('requests.edit') @Post('followups/:id/done') done(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.completeFollowup(c, u || null, id, b); }
  @RequirePermission('requests.edit') @Post('requests/:id/send') sendNow(@Council() c: string, @Param('id') id: string) { return this.svc.sendNow(c, id); }

  @RequirePermission('requests.admin') @Post('settings') settings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveSettings(c, u || null, b); }
  @RequirePermission('requests.admin') @Post('questions') question(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveQuestion(c, u || null, b); }
  @RequirePermission('requests.admin') @Post('types/:id') typeRule(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.saveTypeRule(c, u || null, id, b); }
  @RequirePermission('requests.admin') @Post('teams/:id/leader') leader(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setTeamLeader(c, u || null, id, b?.leaderUserId ?? null); }
  @RequirePermission('requests.admin') @Post('sweep') sweep(@Council() c: string) { return this.svc.sweep(c); }
}

/* The page the survey link opens: no sign in, the signed single-use link is
   the credential. Rate limited like every public route. */
@Public()
@Controller('api/public')
export class PublicSurveyController {
  constructor(private readonly svc: SurveyService) {}
  @RateLimit({ limit: 30, windowMs: 60_000 })
  @Get('survey/:token') @Header('Content-Type', 'text/html; charset=utf-8') @Header('Cache-Control', 'no-store')
  form(@Param('token') token: string) { return this.svc.publicForm(token); }
  @RateLimit({ limit: 10, windowMs: 60_000 })
  @Post('survey/:token') @Header('Content-Type', 'text/html; charset=utf-8') @Header('Cache-Control', 'no-store')
  submit(@Param('token') token: string, @Body() b: any) { return this.svc.publicSubmit(token, b || {}); }
}
