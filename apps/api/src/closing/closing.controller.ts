import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { Perms } from '../common/perms.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { PeriodControlService } from './period-control.service';
import { ReconciliationService } from './reconciliation.service';
import { TaxService } from './tax.service';

/**
 * Closing the period module by module, and the reconciliation register (M05).
 * Reading is finance.view. Closing, rolling over, reopening and the module
 * rules are finance.admin, as opening and closing a period always was.
 * Preparing a reconciliation is finance.edit; signing one off is
 * finance.reconcile, checked in the service with the four-eyes rule.
 */
@PermModule('finance')
@Controller('api/closing')
export class ClosingController {
  constructor(private readonly periods: PeriodControlService, private readonly recon: ReconciliationService) {}

  @Get('module-rules') rules(@Council() c: string) { return this.periods.rules(c); }
  @Patch('module-rules/:module') @RequirePermission('finance.admin')
  saveRule(@Council() c: string, @ActingUser() u: string | null, @Param('module') m: string, @Body() b: any) { return this.periods.saveRule(c, u || null, m, b || {}); }

  @Get('periods/:id') status(@Council() c: string, @Param('id') id: string) { return this.periods.status(c, id); }
  @Get('periods/:id/checklist') checklist(@Council() c: string, @Param('id') id: string) { return this.periods.checklist(c, id); }
  @Get('periods/:id/log') log(@Council() c: string, @Param('id') id: string) { return this.periods.log(c, id); }
  @Post('periods/:id/close') @RequirePermission('finance.admin')
  close(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.periods.close(c, u || null, id); }
  @Post('periods/:id/rollover') @RequirePermission('finance.admin')
  rollover(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.periods.rollover(c, u || null, id); }
  @Post('periods/:id/reopen') @RequirePermission('finance.admin')
  reopen(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.periods.reopen(c, u || null, id, b?.module || null); }
  @Post('auto-close') @RequirePermission('finance.admin')
  autoClose(@Council() c: string, @ActingUser() u: string | null) { return this.periods.autoClose(c, u || null); }

  @Get('reconciliations') dashboard(@Council() c: string) { return this.recon.dashboard(c); }
  @Get('reconciliations/register') register(@Council() c: string, @Query('module') m?: string) { return this.recon.register(c, m); }
  @Get('reconciliations/:module') position(@Council() c: string, @Param('module') m: string) { return this.recon.position(c, m); }
  @Patch('reconciliations/:module/schedule') @RequirePermission('finance.admin')
  schedule(@Council() c: string, @ActingUser() u: string | null, @Param('module') m: string, @Body() b: any) { return this.recon.saveSchedule(c, u || null, m, b || {}); }
  @Post('reconciliations/:module/prepare')
  prepare(@Council() c: string, @ActingUser() u: string | null, @Param('module') m: string, @Body() b: any) { return this.recon.prepare(c, u || null, m, b || {}); }
  @Post('reconciliations/signoffs/:id/sign') @RequirePermission('finance.reconcile')
  sign(@Council() c: string, @ActingUser() u: string | null, @Perms() p: string[], @Param('id') id: string) { return this.recon.signOff(c, u || null, p, id); }

  @Get('trial-balance/:module') tb(@Council() c: string, @Param('module') m: string) { return this.recon.moduleTrialBalance(c, m); }
  @Get('trial-balance/:module/csv') async tbCsv(@Council() c: string, @Param('module') m: string, @Res() res: Response) {
    const out = await this.recon.moduleTrialBalanceCsv(c, m);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${out.name}"`);
    res.send(out.body);
  }
}

/** GST exceptions and fringe benefits tax (WP03.12, WP03.13), under Financials. */
@PermModule('finance')
@Controller('api/tax')
export class TaxController {
  constructor(private readonly tax: TaxService) {}

  @Get('gst-exceptions') gst(@Council() c: string, @Query() q: any) { return this.tax.gstExceptions(c, q || {}); }
  @Get('gst-exceptions/csv') async gstCsv(@Council() c: string, @Query() q: any, @Res() res: Response) {
    const out = await this.tax.gstExceptionsCsv(c, q || {});
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${out.name}"`);
    res.send(out.body);
  }
  @Get('fbt/years') years(@Council() c: string) { return this.tax.years(c); }
  @Post('fbt/years') @RequirePermission('finance.admin')
  saveYear(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.tax.saveYear(c, u || null, b || {}); }
  @Get('fbt') calc(@Council() c: string, @Query('yearEnd') ye?: string) { return this.tax.calculation(c, ye); }
  @Get('fbt/return/csv') async fbtCsv(@Council() c: string, @Query('yearEnd') ye: string, @Res() res: Response) {
    const out = await this.tax.returnCsv(c, ye);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${out.name}"`);
    res.send(out.body);
  }
  @Post('fbt/benefits') saveBenefit(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.tax.saveBenefit(c, u || null, b || {}); }
  @Delete('fbt/benefits/:id') removeBenefit(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.tax.removeBenefit(c, u || null, id); }
}
