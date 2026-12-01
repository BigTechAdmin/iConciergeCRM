import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { Perms } from '../common/perms.decorator';
import { PermModule, PermScope, RequirePermission } from '../auth/auth.decorators';
import { PcardService } from './pcard.service';

/** Purchasing cards (M10). Under Financials with the pcard permissions, which
 *  follow finance.* until a role is given its own: a cardholder needs only
 *  pcard.view and pcard.edit to code their own transactions. Setting up cards
 *  and importing statements need pcard.manage; Finance approval and settling
 *  need pcard.approve (checked in the service, as finance.edit also counts). */
@PermModule('finance')
@PermScope('pcard')
@Controller('api/pcard')
export class PcardController {
  constructor(private readonly svc: PcardService) {}

  @Get('cards') cards(@Council() c: string, @ActingUser() u: string | null, @Perms() p: string[]) { return this.svc.cards(c, u || null, p || []); }
  @Put('cards') @RequirePermission('pcard.manage') saveCard(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveCard(c, u || null, b || {}); }
  @Post('statements') @HttpCode(200) @RequirePermission('pcard.manage') importStatement(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.importStatement(c, u || null, b || {}); }
  @Get('statements') statements(@Council() c: string) { return this.svc.statements(c); }
  @Get('statements/:id/reconciliation') reconciliation(@Council() c: string, @Param('id') id: string) { return this.svc.reconciliation(c, id); }
  @Post('statements/:id/settle') @HttpCode(200) settle(@Council() c: string, @ActingUser() u: string | null, @Perms() p: string[], @Param('id') id: string, @Body() b: any) { return this.svc.settle(c, u || null, p || [], id, b || {}); }
  @Get('transactions') txns(@Council() c: string, @ActingUser() u: string | null, @Perms() p: string[], @Query() q: any) { return this.svc.txns(c, u || null, p || [], q || {}); }
  @Post('transactions/:id/code') @HttpCode(200) code(@Council() c: string, @ActingUser() u: string | null, @Perms() p: string[], @Param('id') id: string, @Body() b: any) { return this.svc.code(c, u || null, p || [], id, b || {}); }
  @Post('transactions/:id/supervisor') @HttpCode(200) supervisor(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.supervisorApprove(c, u || null, id, b || {}); }
  @Post('transactions/:id/finance') @HttpCode(200) finance(@Council() c: string, @ActingUser() u: string | null, @Perms() p: string[], @Param('id') id: string, @Body() b: any) { return this.svc.financeApprove(c, u || null, p || [], id, b || {}); }
  @Get('transactions/:id/history') history(@Council() c: string, @Param('id') id: string) { return this.svc.history(c, id); }
  @Get('reports/monthly') monthly(@Council() c: string, @Query() q: any) { return this.svc.monthly(c, q || {}); }
  @Get('reports/unreconciled') unreconciled(@Council() c: string) { return this.svc.unreconciled(c); }
}
