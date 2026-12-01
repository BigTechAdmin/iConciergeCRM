import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { PayrollAdjustmentsService } from './payroll-adjustments.service';

/** Back pay, correcting journals, the wages accrual and costing by
 *  classification (M11). Previews need People; committing or posting needs
 *  payroll.approve. */
@PermModule('people')
@Controller('api/payroll')
export class PayrollAdjustmentsController {
  constructor(private readonly svc: PayrollAdjustmentsService) {}

  @Post('back-pay') @HttpCode(200) backPay(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.backPay(c, u || null, { ...(b || {}), commit: false }); }
  @Post('back-pay/commit') @HttpCode(200) @RequirePermission('payroll.approve') backPayCommit(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.backPay(c, u || null, { ...(b || {}), commit: true }); }
  @Get('adjustments') adjustments(@Council() c: string, @Query('status') status?: string) { return this.svc.adjustments(c, status); }
  @Post('adjustments/:id/cancel') @HttpCode(200) @RequirePermission('payroll.approve') cancel(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.cancelAdjustment(c, u || null, id); }
  @Post('corrections') @HttpCode(200) correction(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.correction(c, u || null, { ...(b || {}), post: false }); }
  @Post('corrections/post') @HttpCode(200) @RequirePermission('payroll.approve') correctionPost(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.correction(c, u || null, { ...(b || {}), post: true }); }
  @Post('accrual') @HttpCode(200) accrual(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.accrual(c, u || null, { ...(b || {}), post: false }); }
  @Post('accrual/post') @HttpCode(200) @RequirePermission('payroll.approve') accrualPost(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.accrual(c, u || null, { ...(b || {}), post: true }); }
  @Get('journals') journals(@Council() c: string) { return this.svc.journals(c); }
  @Post('recalculate') @HttpCode(200) recalc(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.recalculate(c, u || null, { ...(b || {}), commit: false }); }
  @Post('recalculate/commit') @HttpCode(200) @RequirePermission('payroll.approve') recalcCommit(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.recalculate(c, u || null, { ...(b || {}), commit: true }); }
  @Get('tax-tables') taxTables(@Council() c: string) { return this.svc.taxTables(c); }
  @Post('tax-tables') @HttpCode(200) @RequirePermission('payroll.approve') loadTaxTables(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.loadTaxTables(c, u || null, b || {}); }
  @Get('reports/costing-by-classification') costing(@Council() c: string, @Query() q: any) { return this.svc.costingByClassification(c, q || {}); }
}
