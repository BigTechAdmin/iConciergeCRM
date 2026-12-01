import { Body, Controller, Get, Header, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { PayrollReportsService } from './payroll-reports.service';
import { PayrollService } from './payroll.service';

/** Payroll pay groups, employee reporting fields, files, elected members and
 *  reports (M11). Under People; changing pay groups and running files needs
 *  payroll.approve; the bank details report needs payroll.bank_details. */
@PermModule('people')
@Controller('api/payroll')
export class PayrollReportsController {
  constructor(private readonly svc: PayrollReportsService, private readonly payroll: PayrollService) {}

  @Get('groups') groups(@Council() c: string) { return this.svc.groups(c); }
  @Put('groups') @RequirePermission('payroll.approve') saveGroup(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveGroup(c, u || null, b || {}); }
  @Put('employees/:id/details') saveDetails(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.saveEmployeeDetails(c, u || null, id, b || {}); }
  @Get('employees/:id/costing') costing(@Council() c: string, @Param('id') id: string) { return this.svc.costing(c, id); }
  @Put('employees/:id/costing') saveCosting(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.saveCosting(c, u || null, id, b || {}); }
  @Get('employees/incomplete') incomplete(@Council() c: string) { return this.svc.incompleteRecords(c); }
  @Get('runs/:id/bank-file.csv') @Header('Content-Type', 'text/csv; charset=utf-8') @RequirePermission('payroll.approve') bankFile(@Council() c: string, @Param('id') id: string) { return this.svc.bankFileCsv(c, id); }
  @Post('runs/:id/email-payslips') @HttpCode(200) @RequirePermission('payroll.approve') emailPayslips(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.svc.emailPayslips(c, u || null, id, (emp) => this.payroll.payslipHtml(c, id, emp));
  }
  @Post('elected-members/payments') @HttpCode(200) recordMember(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.recordMemberPayment(c, u || null, b || {}); }
  @Get('reports/audit-pack') auditPack(@Council() c: string, @Query() q: any) { return this.svc.auditPack(c, q || {}); }
  @Get('reports/audit-pack.html') @Header('Content-Type', 'text/html; charset=utf-8') auditPackHtml(@Council() c: string, @Query() q: any) { return this.svc.auditPackHtml(c, q || {}); }
  @Get('reports/elected-members') members(@Council() c: string, @Query() q: any) { return this.svc.memberRemuneration(c, q || {}); }
  @Put('fbt') saveFbt(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveFbt(c, u || null, b || {}); }
  @Get('reports/drilldown') drilldown(@Council() c: string, @Query() q: any) { return this.svc.drilldown(c, q || {}); }
  @Get('reports/employee-trial-balance') etb(@Council() c: string, @Query() q: any) { return this.svc.employeeTrialBalance(c, q || {}); }
  @Get('reports/wages-breakdown') wages(@Council() c: string, @Query() q: any) { return this.svc.wagesBreakdown(c, q || {}); }
  @Get('reports/gl-reconciliation') glRec(@Council() c: string, @Query() q: any) { return this.svc.glReconciliation(c, q || {}); }
  @Get('reports/deductions') deductions(@Council() c: string, @Query() q: any) { return this.svc.deductions(c, q || {}); }
  @Get('reports/allowances') allowances(@Council() c: string, @Query() q: any) { return this.svc.allowances(c, q || {}); }
  @Get('reports/novated-leases') novated(@Council() c: string, @Query() q: any) { return this.svc.novatedLeases(c, q || {}); }
  @Get('reports/workforce-profile') workforce(@Council() c: string, @Query() q: any) { return this.svc.workforceProfile(c, q || {}); }
  @Get('reports/employees') employees(@Council() c: string, @Query() q: any) { return this.svc.employeeListing(c, q || {}); }
  @Get('reports/bank-details') @RequirePermission('payroll.bank_details') bankDetails(@Council() c: string) { return this.svc.bankDetails(c); }
  @Get('reports/leave-taken') leaveTaken(@Council() c: string, @Query() q: any) { return this.svc.leaveTaken(c, q || {}); }
  @Get('reports/kmp') kmp(@Council() c: string, @Query() q: any) { return this.svc.kmp(c, q || {}); }
  @Get('reports/compare') compare(@Council() c: string, @Query('a') a: string, @Query('b') b: string) { return this.svc.compareRuns(c, a, b); }
  @Get('employees/:id/history') history(@Council() c: string, @Param('id') id: string) { return this.svc.history(c, id); }
  @Put('employees/:id/super') saveSuper(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.saveSuperDetails(c, u || null, id, b || {}); }
  @Get('settings') settings(@Council() c: string) { return this.svc.settings(c); }
  @Put('settings') @RequirePermission('payroll.approve') saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveSettings(c, u || null, b || {}); }
  @Get('runs/:id/superstream.csv') @Header('Content-Type', 'text/csv; charset=utf-8') @RequirePermission('payroll.approve') superStream(@Council() c: string, @Param('id') id: string) { return this.svc.superStreamFile(c, id); }
  @Get('runs/:id/remittance/:code.csv') @Header('Content-Type', 'text/csv; charset=utf-8') @RequirePermission('payroll.approve') remittance(@Council() c: string, @Param('id') id: string, @Param('code') code: string) { return this.svc.remittance(c, id, code); }
  @Post('employees/:id/final-pay') @HttpCode(200) @RequirePermission('payroll.approve') finalPay(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.finalPay(c, u || null, id, b || {}); }
  @Get('reports/overtime-by-unit') overtime(@Council() c: string, @Query() q: any) { return this.svc.overtimeByUnit(c, q || {}); }
}
