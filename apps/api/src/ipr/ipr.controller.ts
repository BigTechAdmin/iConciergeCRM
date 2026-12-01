import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { IprService } from './ipr.service';

/** Integrated Planning and Reporting (ML-26). Under the Council Meetings
 *  switch; reading needs governance.view, building the plans and reporting
 *  progress needs governance.plan. */
@PermModule('governance')
@Controller('api/ipr')
export class IprController {
  constructor(private readonly svc: IprService) {}
  @RequirePermission('governance.view') @Get('plans') plans(@Council() c: string) { return this.svc.plans(c); }
  @RequirePermission('governance.plan') @Post('plans') @HttpCode(200) savePlan(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.savePlan(c, u || null, b || {}); }
  @RequirePermission('governance.view') @Get('plans/:id') plan(@Council() c: string, @Param('id') id: string) { return this.svc.plan(c, id); }
  @RequirePermission('governance.view') @Get('parents/:level') parents(@Council() c: string, @Param('level') l: string) { return this.svc.parentChoices(c, l); }
  @RequirePermission('governance.plan') @Post('plans/:id/items') @HttpCode(200) saveItem(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.saveItem(c, u || null, id, b || {}); }
  @RequirePermission('governance.plan') @Delete('items/:id') deleteItem(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteItem(c, u || null, id); }
  @RequirePermission('governance.plan') @Post('items/:id/measures') @HttpCode(200) saveMeasure(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.saveMeasure(c, u || null, id, b || {}); }
  @RequirePermission('governance.plan') @Post('plans/:id/periods') @HttpCode(200) savePeriod(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.savePeriod(c, u || null, id, b || {}); }
  @RequirePermission('governance.plan') @Put('periods/:pid/progress/:itemId') saveProgress(@Council() c: string, @ActingUser() u: string | null, @Param('pid') p: string, @Param('itemId') i: string, @Body() b: any) { return this.svc.saveProgress(c, u || null, p, i, b || {}); }
  @RequirePermission('governance.plan') @Put('periods/:pid/actuals/:measureId') saveActual(@Council() c: string, @ActingUser() u: string | null, @Param('pid') p: string, @Param('measureId') m: string, @Body() b: any) { return this.svc.saveActual(c, u || null, p, m, b || {}); }
  @RequirePermission('governance.plan') @Post('periods/:pid/close') @HttpCode(200) close(@Council() c: string, @ActingUser() u: string | null, @Param('pid') p: string) { return this.svc.closePeriod(c, u || null, p); }
  @RequirePermission('governance.view') @Get('plans/:id/periods/:pid/report') report(@Council() c: string, @Param('id') id: string, @Param('pid') p: string, @Query('format') f?: string) { return this.svc.report(c, id, p, f); }
}
