import { Controller, Get, Param, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { CurrentUser, PermModule, RequirePermission } from '../auth/auth.decorators';
import { LegacyHistoryService } from './legacy-history.service';

/** The prior-year general ledger brought across from the old system (M21
 *  WP19.02; migration 0401). Finance's to read, nobody's to change. */
@Controller('api/legacy/ledger')
@PermModule('finance')
export class LegacyLedgerController {
  constructor(private readonly svc: LegacyHistoryService) {}
  @Get() summary(@Council() c: string, @Query() q: any) { return this.svc.glHistorySummary(c, q || {}); }
  @Get('lines') lines(@Council() c: string, @Query() q: any) { return this.svc.glHistoryLines(c, q || {}); }
}

/** Pay history from the old system (M21 WP19.01). A payslip is as private as
 *  payroll gets, so it is the payroll officers' alone: payroll.approve, the
 *  same bar as the bank file and emailing payslips. */
@Controller('api/legacy/payroll')
@PermModule('people')
export class LegacyPayrollController {
  constructor(private readonly svc: LegacyHistoryService) {}
  @Get() @RequirePermission('payroll.approve') history(@Council() c: string, @Query() q: any) { return this.svc.payrollHistory(c, q || {}); }
}

/** The read-only archive of everything else the old system knew (M21 WP19.01).
 *  No module of its own: each record is shown only to staff who may see the
 *  module it came from, checked record by record in the service. */
@Controller('api/legacy/archive')
export class LegacyArchiveController {
  constructor(private readonly svc: LegacyHistoryService) {}
  @Get('modules') modules(@Council() c: string, @CurrentUser() u: any) { return this.svc.archiveModules(c, u); }
  @Get() search(@Council() c: string, @CurrentUser() u: any, @Query() q: any) { return this.svc.archiveSearch(c, u, q || {}); }
  @Get(':id') record(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string) { return this.svc.archiveRecord(c, u, id); }
}
