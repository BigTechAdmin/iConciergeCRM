import { Body, Controller, Get, Header, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { RequirePermission, PermModule } from '../auth/auth.decorators';
import { StatutoryReportsService } from './statutory-reports.service';

/** Statutory and management financial reports (M20; migration 0400). Part of
 *  Finance: reading needs finance.view; the classifications and thresholds
 *  are Finance's to set; a dashboard is the officer's own. */
@Controller('api/finance/statutory')
@PermModule('finance')
export class StatutoryReportsController {
  constructor(private readonly svc: StatutoryReportsService) {}

  @Get('list-of-payments') listOfPayments(@Council() c: string, @Query() q: any) { return this.svc.listOfPayments(c, q); }
  @Get('list-of-payments.html') @Header('Content-Type', 'text/html; charset=utf-8') listOfPaymentsHtml(@Council() c: string, @Query() q: any) { return this.svc.listOfPaymentsHtml(c, q); }
  @Get('list-of-payments.csv') @Header('Content-Type', 'text/csv; charset=utf-8') @Header('Content-Disposition', 'attachment; filename="list-of-payments.csv"') listOfPaymentsCsv(@Council() c: string, @Query() q: any) { return this.svc.listOfPaymentsCsv(c, q); }
  @Get('creditor-payments') creditorPayments(@Council() c: string, @Query() q: any) { return this.svc.creditorPayments(c, q); }
  @Get('program') program(@Council() c: string, @Query() q: any) { return this.svc.programReport(c, q); }
  @Get('interest') interest(@Council() c: string, @Query() q: any) { return this.svc.interestByAccount(c, q); }
  @Get('sfa') sfa(@Council() c: string, @Query() q: any) { return this.svc.sfa(c, q); }
  @Get('sfa.html') @Header('Content-Type', 'text/html; charset=utf-8') sfaHtml(@Council() c: string, @Query() q: any) { return this.svc.sfaHtml(c, q); }
  @Get('nature-type') natureType(@Council() c: string, @Query() q: any) { return this.svc.natureType(c, q); }
  @Get('function-activity') functionActivity(@Council() c: string, @Query() q: any) { return this.svc.functionActivity(c, q); }
  @Get('assets-by-function') assetsByFunction(@Council() c: string, @Query() q: any) { return this.svc.assetsByFunction(c, q); }
  @Get('reserves') reserves(@Council() c: string, @Query() q: any) { return this.svc.reserves(c, q); }
  @Get('drill') drill(@Council() c: string, @Query() q: any) { return this.svc.drill(c, q); }

  @Get('settings') settings(@Council() c: string) { return this.svc.settings(c); }
  @Put('settings') @RequirePermission('finance.edit') saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveSettings(c, u, b || {}); }

  @Get('measures') measures() { return this.svc.measures(); }
  @Get('dashboards') dashboards(@Council() c: string, @ActingUser() u: string | null) { return this.svc.dashboards(c, u); }
  @Post('dashboards') @RequirePermission('finance.view') saveDashboard(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveDashboard(c, u, b || {}); }
  @Get('dashboards/:id') renderDashboard(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.renderDashboard(c, u, id); }
}
