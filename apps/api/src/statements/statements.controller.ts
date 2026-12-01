import { Body, Controller, Get, HttpCode, Post, Query, Header } from '@nestjs/common';
import { ActingUser } from '../common/acting-user.decorator';
import { Council } from '../common/council.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { StatementsService } from './statements.service';

/**
 * StatementsController — the NSW general-purpose annual financial statements.
 * Read-only apart from the permissible income figures; `?yearId=` selects the financial year (defaults to current).
 */
@PermModule('finance')
@Controller('api/statements')
export class StatementsController {
  constructor(private readonly svc: StatementsService) {}

  @Get('years') years(@Council() c: string) { return this.svc.years(c); }
  @Get('income-statement') income(@Council() c: string, @Query('yearId') y?: string) { return this.svc.incomeStatement(c, y); }
  @Get('financial-position') position(@Council() c: string, @Query('yearId') y?: string) { return this.svc.financialPosition(c, y); }
  @Get('cash-flows') cashFlows(@Council() c: string, @Query('yearId') y?: string) { return this.svc.cashFlow(c, y); }
  @Get('changes-in-equity') equity(@Council() c: string, @Query('yearId') y?: string) { return this.svc.changesInEquity(c, y); }
  @Get('special-schedule-1') ss1(@Council() c: string, @Query('yearId') y?: string) { return this.svc.specialSchedule1(c, y); }
  /** ML-07: the permissible income figures only the council knows (Crown land, carry forward, objections). */
  @RequirePermission('finance.config') @Post('permissible-income') @HttpCode(200) savePi(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.savePermissibleIncome(c, u || null, b || {}); }
  @Get('special-schedule-2') ss2(@Council() c: string, @Query('yearId') y?: string) { return this.svc.specialSchedule2(c, y); }
  @Get('special-schedule-7') ss7(@Council() c: string) { return this.svc.specialSchedule7(c); }
  @Get('spfs') spfs(@Council() c: string, @Query('yearId') y?: string) { return this.svc.spfs(c, y); }
  @Get('notes') notes(@Council() c: string, @Query('yearId') y?: string) { return this.svc.notes(c, y); }
  @Get('performance-ratios') ratios(@Council() c: string, @Query('yearId') y?: string) { return this.svc.performanceRatios(c, y); }
  @Get('annual') annual(@Council() c: string, @Query('yearId') y?: string) { return this.svc.annualStatements(c, y); }
  @Get('annual/print') @Header('Content-Type', 'text/html; charset=utf-8')
  annualPrint(@Council() c: string, @Query('yearId') y?: string) { return this.svc.annualStatementsHtml(c, y); }
}
