import { Body, Controller, Delete, Get, Param, Post, Res } from '@nestjs/common';
import { Response } from 'express';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { Perms } from '../common/perms.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { PayrollService } from './payroll.service';

@PermModule('people')
@Controller('api/payroll')
export class PayrollController {
  constructor(private readonly svc: PayrollService) {}

  @Get('award-rules') awardRules(@Council() c: string) { return this.svc.awardRuleList(c); }
  @Post('award-rules') saveAwardRule(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveAwardRule(c, u || null, b); }
  @Delete('award-rules/:id') deleteAwardRule(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteAwardRule(c, u || null, id); }
  @Get('runs') runs(@Council() c: string) { return this.svc.payRuns(c); }
  @Post('runs') createRun(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.createRun(c, u || null, b); }
  @Delete('runs/:id') deleteRun(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteRun(c, u || null, id); }
  @Get('runs/:id') run(@Council() c: string, @Param('id') id: string) { return this.svc.payRun(c, id); }
  @Get('runs/:id/payslip/:employeeId') payslip(@Council() c: string, @Param('id') id: string, @Param('employeeId') employeeId: string) {
    return this.svc.payslip(c, id, employeeId);
  }
  // Approving a pay run commits real payments — a segregation-of-duties action
  // gated by its own permission, so merely being able to edit HR records
  // (people.edit) is NOT enough to authorise a payroll.
  @RequirePermission('payroll.approve')
  @Post('runs/:id/approve') approve(@Council() c: string, @ActingUser() u: string | null, @Perms() p: string[], @Param('id') id: string, @Body() b: any = {}) {
    return this.svc.approve(c, u || null, id, p, b);
  }

  /* MARKING A RUN PAID is the same permission as approving it, and deliberately
   * not a lower one: it is the act that clears the bank and it is the one a
   * council reconciles against a statement. `paid` had been in the status
   * constraint since the module was written with nothing ever setting it, so
   * every run in the system was approved for ever. */
  @RequirePermission('payroll.approve')
  @Post('runs/:id/paid') markPaid(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.markPaid(c, u || null, id, b || {});
  }

  /* THE BANK FILE. payroll.approve, because it carries every employee's real
   * account number — the only place in the product where they leave the server
   * — and because producing one is the act that moves the money. */
  @RequirePermission('payroll.approve')
  @Get('runs/:id/aba') async aba(@Council() c: string, @Param('id') id: string, @Res() res: Response) {
    const f = await this.svc.abaFile(c, id);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${f.fileName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(f.content);
  }

  // ---- Deductions ---------------------------------------------------------
  @Get('deduction-types') deductionTypes(@Council() c: string) { return this.svc.deductionTypes(c); }
  @Get('deductions/:employeeId') deductions(@Council() c: string, @Param('employeeId') id: string) {
    return this.svc.employeeDeductions(c, id);
  }
  /* What comes off somebody's pay is payroll.approve, not people.edit: a
   * deduction is money leaving an employee's net pay, and the bar for that is
   * the payroll bar rather than the HR one. */
  @RequirePermission('payroll.approve')
  @Post('deductions') saveDeduction(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveDeduction(c, u || null, b);
  }
  @RequirePermission('payroll.approve')
  @Post('deductions/:id/end') endDeduction(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.endDeduction(c, u || null, id, b?.endDate);
  }
}
