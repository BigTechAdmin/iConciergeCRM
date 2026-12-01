import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { WorkersCompService } from './workers-comp.service';

/* =============================================================================
 * WORKERS COMPENSATION, STAFF ROUTES (build 19b). Part of Utilities, Registry &
 * Enterprises: view to read; edit to register employers, open policy years,
 * declare wages, lodge claims and record payments; register to decide a claim,
 * close it, or cease or cancel an employer; config for rates and settings.
 * ===========================================================================*/
@Controller('api/workers-comp')
@PermModule('councilsvc')
export class WorkersCompController {
  constructor(private readonly svc: WorkersCompService) {}
  @Get('dashboard') dashboard(@Council() c: string) { return this.svc.dashboard(c); }
  @Get('industries') industries(@Council() c: string) { return this.svc.industries(c); }
  @Get('rates') rates(@Council() c: string, @Query('year') year: string) { return this.svc.rates(c, year); }
  @RequirePermission('councilsvc.config') @Put('rates/:year/:industry') saveRate(@Council() c: string, @ActingUser() u: string | null, @Param('year') y: string, @Param('industry') i: string, @Body() b: any) { return this.svc.saveRate(c, u || null, y, i, b); }
  @RequirePermission('councilsvc.config') @Post('rates/:year/:industry/confirm') confirmRate(@Council() c: string, @ActingUser() u: string | null, @Param('year') y: string, @Param('industry') i: string) { return this.svc.confirmRate(c, u || null, y, i); }
  @Get('settings') settings(@Council() c: string) { return this.svc.settings(c); }
  @RequirePermission('councilsvc.config') @Put('settings/:code') saveSetting(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string, @Body() b: any) { return this.svc.saveSetting(c, u || null, code, b); }
  @RequirePermission('councilsvc.config') @Post('settings/:code/confirm') confirmSetting(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string) { return this.svc.confirmSetting(c, u || null, code); }
  @Get('due') due(@Council() c: string) { return this.svc.due(c); }
  @Get('employers') employers(@Council() c: string) { return this.svc.listEmployers(c); }
  @Get('employers/:id') employer(@Council() c: string, @Param('id') id: string) { return this.svc.getEmployer(c, id); }
  @Post('employers') register(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.registerEmployer(c, u || null, b); }
  @RequirePermission('councilsvc.register') @Post('employers/:id/status') status(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setEmployerStatus(c, u || null, id, b); }
  @Post('employers/:id/policies') openPolicy(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.openPolicy(c, u || null, id, b); }
  @Post('policies/:id/declare') declare(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.declareWages(c, u || null, id, b); }
  @Get('claims') claims(@Council() c: string, @Query('status') status?: string) { return this.svc.listClaims(c, status); }
  @Get('claims/:id') claim(@Council() c: string, @Param('id') id: string) { return this.svc.getClaim(c, id); }
  @Post('claims') lodge(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.lodgeClaim(c, u || null, b); }
  @RequirePermission('councilsvc.register') @Post('claims/:id/decide') decide(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.decideClaim(c, u || null, id, b); }
  @Post('claims/:id/payments') pay(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addPayment(c, u || null, id, b); }
  @RequirePermission('councilsvc.register') @Post('claims/:id/close') close(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.closeClaim(c, u || null, id, b); }
}
