import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { TenantService } from '../database/tenant.service';
import { CurrentUser, RequirePermission } from '../auth/auth.decorators';
import { buildTableFile, readTableInput } from './table-file';
import { ExportApprovalService } from './export-approval.service';

/* =============================================================================
 * EXPORT WHAT IS ON THE SCREEN AS EXCEL, PDF OR CSV (11 November, Changes for
 * Claude v1: "All lists and reports should have a button to export to EXCEL,
 * PDF or CSV in the Preview Screen").
 *
 * The rows come from the screen the officer is looking at: the register as
 * they have filtered it, with the columns they chose to show. This route only
 * turns them into a file, with the same Excel and PDF builders the scheduled
 * reports use, so it reads nothing from the database except the council's name
 * for the PDF masthead and grants nothing the screen had not already shown.
 * Signed in only; no module permission, because there is no data access.
 * ===========================================================================*/

@Controller('api/export')
export class TableExportController {
  constructor(private readonly tenant: TenantService, private readonly approvals: ExportApprovalService) {}

  @Post('table')
  async table(@Council() council: string, @CurrentUser() user: any, @Body() b: any) {
    const input = readTableInput(b);
    /* Build 34 (item 27): above the council's row limit, or the whole of a
       register, the export waits for someone with the approve exports permission. */
    const gate = await this.approvals.needs(council, user, input.rows.length, input.fullRegister);
    if (gate.needed) return this.approvals.request(council, user, input, gate.reason);
    const file = await buildTableFile(this.tenant, council, input);
    await this.approvals.logDirect(council, user, input, gate);
    return file;
  }

  /* Build 34 (item 27): the requests, the decision and the download. */
  @Get('requests') requests(@Council() c: string, @CurrentUser() u: any, @Query('status') status?: string) { return this.approvals.list(c, u, status); }
  @RequirePermission('exports.approve') @Post('requests/:id/approve') @HttpCode(200)
  approve(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.approvals.decide(c, u, id, true, b?.note); }
  @RequirePermission('exports.approve') @Post('requests/:id/refuse') @HttpCode(200)
  refuse(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.approvals.decide(c, u, id, false, b?.note); }
  @Post('requests/:id/download') @HttpCode(200)
  download(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string) { return this.approvals.download(c, u, id); }
}
