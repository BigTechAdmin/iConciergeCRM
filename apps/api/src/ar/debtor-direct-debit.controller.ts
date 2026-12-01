import { Body, Controller, Get, Header, HttpCode, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CurrentUser, PermModule, PermScope, RequirePermission } from '../auth/auth.decorators';
import { DebtorDirectDebitService } from './debtor-direct-debit.service';

/** Debtor direct debit plans and runs (M08 WP07.14). Making a plan is
 *  ordinary receivables work, as asking for an arrangement is; deciding it
 *  stays with the arrangement permission; a run debits debtors' accounts and
 *  needs finance.edit. */
@PermModule('finance')
@PermScope('receivables')
@Controller('api/ar/direct-debit')
export class DebtorDirectDebitController {
  constructor(private readonly svc: DebtorDirectDebitService) {}

  @Get('plans') plans(@Council() c: string) { return this.svc.plans(c); }
  @Get('debtors/:id/calculate') calculate(@Council() c: string, @Param('id') id: string, @Query() q: any) { return this.svc.calculate(c, id, q || {}); }
  @Post('debtors/:id/plan') createPlan(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) {
    return this.svc.createPlan(c, u || null, me?.displayName || me?.username || null, id, b || {});
  }
  @Get('runs') runs(@Council() c: string) { return this.svc.runs(c); }
  @Post('runs') @HttpCode(200) @RequirePermission('finance.edit') run(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.run(c, u || null, b || {}); }
  @Get('runs/:id/aba') @Header('Content-Type', 'text/plain; charset=utf-8') aba(@Council() c: string, @Param('id') id: string) { return this.svc.aba(c, id); }
}
