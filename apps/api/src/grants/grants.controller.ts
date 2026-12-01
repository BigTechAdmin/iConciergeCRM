import { Body, Controller, Get, HttpCode, Param, Patch, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { XLSX_CONTENT_TYPE } from '../common/xlsx';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule } from '../auth/auth.decorators';
import { GrantsService } from './grants.service';

@PermModule('finance')
@Controller('api/grants')
export class GrantsController {
  constructor(private readonly svc: GrantsService) {}

  @Get() list(@Council() c: string, @Query('status') status?: string) { return this.svc.list(c, status); }
  @Get('dashboard') dashboard(@Council() c: string) { return this.svc.dashboard(c); }
  /* M07 WP02.01, .02, .03, .08, .13, .19, .20 */
  @Get('funders') funders(@Council() c: string) { return this.svc.funders(c); }
  @Put('funders') saveFunder(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveFunder(c, u || null, b || {}); }
  @Get('reports/program/:format') programReport(@Council() c: string, @Param('format') f: string, @Query('asAt') a?: string) { return this.svc.programReport(c, f, a); }
  @Get('reports/road-expenditure') roadExpenditure(@Council() c: string, @Query('asAt') a?: string) { return this.svc.roadExpenditure(c, a); }
  @Get('reports/grants-commission') grantsCommission(@Council() c: string, @Query('asAt') a?: string) { return this.svc.grantsCommission(c, a); }
  @Get('reports/aasb1058') aasb1058(@Council() c: string, @Query('asAt') a?: string) { return this.svc.aasb1058(c, a); }
  @Get('reports/register') registerReport(@Council() c: string, @Query('by') by: string) { return this.svc.registerReport(c, by || 'funder'); }
  @Get('reports/budget-commitments') budgetCommitments(@Council() c: string, @Query('year') y?: string) { return this.svc.budgetCommitments(c, y); }
  @Get('reports/:kind/xlsx') async reportXlsx(@Council() c: string, @Param('kind') k: string, @Query() q: any, @Res() res: Response) {
    res.setHeader('Content-Type', XLSX_CONTENT_TYPE); res.setHeader('Content-Disposition', `attachment; filename="grants-${k.replace(/[^a-z0-9_-]/gi, '')}.xlsx"`); res.send(await this.svc.reportXlsx(c, k, q || {}));
  }
  @Get(':id/acquittal') acquittal(@Council() c: string, @Param('id') id: string, @Query() q: any) { return this.svc.acquittal(c, id, q || {}); }
  @Get(':id/claims') claims(@Council() c: string, @Param('id') id: string) { return this.svc.claims(c, id); }
  @Post(':id/claims') @HttpCode(200) raiseClaim(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.raiseClaim(c, u || null, id, b || {}); }
  @Post(':id/pay') @HttpCode(200) payProvided(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.payProvided(c, u || null, id, b || {}); }
  @Get(':id') get(@Council() c: string, @Param('id') id: string) { return this.svc.get(c, id); }
  @Post() save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.save(c, u || null, b); }
  @Post(':id/receive') receive(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.receiveFunds(c, u || null, id, b); }
  @Post(':id/expenditure') spend(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.recordExpenditure(c, u || null, id, b); }
  @Patch(':id/status') status(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setStatus(c, u || null, id, b?.status, b?.date); }
}
