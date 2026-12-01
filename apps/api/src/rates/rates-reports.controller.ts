import { Body, Controller, Get, Param, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { XLSX_CONTENT_TYPE } from '../common/xlsx';
import { PDF_CONTENT_TYPE } from '../common/pdf';
import { DOCX_CONTENT_TYPE } from '../common/docx';
import { RatesReportsService } from './rates-reports.service';

/** Rates reports as at any date, on screen and as Excel, Word, PDF and CSV
 *  (M06 WP01.14, WP01.21, WP01.26). Reading them is reading rates. */
@PermModule('rates')
@Controller('api/rates/report-library')
export class RatesReportsController {
  constructor(private readonly svc: RatesReportsService) {}

  @Get() catalogue() { return this.svc.catalogue(); }
  @Get('budget') budget(@Council() c: string, @Query('yearId') y: string) { return this.svc.budget(c, y); }
  @Put('budget') @RequirePermission('rates.config') saveBudget(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveBudget(c, u || null, b || {}); }

  @Get(':key')
  async run(@Council() c: string, @Param('key') key: string, @Query('asAt') asAt: string | undefined, @Query('format') format: string | undefined, @Res() res: Response) {
    const r = await this.svc.run(c, key, asAt);
    const stem = `${r.title} as at ${r.asAt}`.replace(/[^A-Za-z0-9 .-]/g, '');
    if (format === 'xlsx') { res.setHeader('Content-Type', XLSX_CONTENT_TYPE); res.setHeader('Content-Disposition', `attachment; filename="${stem}.xlsx"`); res.send(this.svc.xlsx(r)); return; }
    if (format === 'docx') {
      res.setHeader('Content-Type', DOCX_CONTENT_TYPE); res.setHeader('Content-Disposition', `attachment; filename="${stem}.docx"`); res.send(this.svc.docx(r, await this.svc.councilName(c))); return;
    }
    if (format === 'pdf') { res.setHeader('Content-Type', PDF_CONTENT_TYPE); res.setHeader('Content-Disposition', `attachment; filename="${stem}.pdf"`); res.send(this.svc.pdf(r)); return; }
    if (format === 'csv') { res.setHeader('Content-Type', 'text/csv; charset=utf-8'); res.setHeader('Content-Disposition', `attachment; filename="${stem}.csv"`); res.send(this.svc.csv(r)); return; }
    res.json(r);
  }
}
