import { Body, Controller, Get, Header, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { ExternalPayrollService } from './external-payroll.service';

/** The external payroll interface (M11 WF-A). Reading needs People; sending,
 *  mapping and importing need payroll.approve. */
@PermModule('people')
@Controller('api/payroll/external')
export class ExternalPayrollController {
  constructor(private readonly svc: ExternalPayrollService) {}

  @Get('pay-codes') payCodes(@Council() c: string, @Query('all') all?: string) { return this.svc.payCodes(c, all === 'true'); }
  @Post('pay-codes') @HttpCode(200) @RequirePermission('payroll.approve') savePayCode(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.savePayCode(c, u || null, b || {}); }
  @Get('preview') preview(@Council() c: string, @Query() q: any) { return this.svc.preview(c, q || {}); }
  @Post('exports') @HttpCode(200) @RequirePermission('payroll.approve') export(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.export(c, u || null, b || {}); }
  @Get('exports') exports(@Council() c: string) { return this.svc.exports(c); }
  @Get('exports/:id/file.csv') @Header('Content-Type', 'text/csv; charset=utf-8') @RequirePermission('payroll.approve') file(@Council() c: string, @Param('id') id: string) { return this.svc.file(c, id); }
  @Get('exports/:id/reconciliation') reconciliation(@Council() c: string, @Param('id') id: string) { return this.svc.reconciliation(c, id); }
  @Post('exports/:id/result') @HttpCode(200) @RequirePermission('payroll.approve') result(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.recordResult(c, u || null, id, b || {}); }
  @Post('exports/:id/resend') @HttpCode(200) @RequirePermission('payroll.approve') resend(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.resend(c, u || null, id); }
  @Get('employees/pickup') pickupStatus(@Council() c: string) { return this.svc.pickupStatus(c); }
  @Post('employees/pickup') @HttpCode(200) @RequirePermission('payroll.approve') pickUp(@Council() c: string, @ActingUser() u: string | null) { return this.svc.pickUp(c, u || null); }
  @Post('employees/import') @HttpCode(200) @RequirePermission('payroll.approve') importEmployees(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.importEmployees(c, u || null, b || {}); }
  @Get('leave-types') leaveTypes(@Council() c: string) { return this.svc.leaveTypes(c); }
  @Put('leave-types/:code') @RequirePermission('payroll.approve') saveLeaveMaster(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string, @Body() b: any) { return this.svc.saveLeaveMaster(c, u || null, code, b || {}); }
  @Post('leave-balances/import') @HttpCode(200) @RequirePermission('payroll.approve') importLeave(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.importLeaveBalances(c, u || null, b || {}); }
  @Get('imports') imports(@Council() c: string) { return this.svc.imports(c); }
}
