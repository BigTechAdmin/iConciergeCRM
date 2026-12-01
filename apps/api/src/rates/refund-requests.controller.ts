import { Body, Controller, ForbiddenException, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CurrentUser, PermModule, RequirePermission, hasPermission } from '../auth/auth.decorators';
import { RefundRequestsService } from './refund-requests.service';

/** Rates refunds through accounts payable (M06 WP01.12). Every step needs
 *  rates.refund; approval also needs the Financials edit permission, because
 *  approval raises the AP bill. */
@PermModule('rates')
@Controller('api/rates/refund-requests')
export class RefundRequestsController {
  constructor(private readonly svc: RefundRequestsService) {}

  @Get() @RequirePermission('rates.refund') list(@Council() c: string, @Query('status') s?: string) { return this.svc.list(c, s); }
  @Get(':id') @RequirePermission('rates.refund') get(@Council() c: string, @Param('id') id: string) { return this.svc.get(c, id); }
  @Post() @HttpCode(200) @RequirePermission('rates.refund') request(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.request(c, u || null, b || {}); }
  @Post(':id/verify') @HttpCode(200) @RequirePermission('rates.refund') verify(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.verify(c, u || null, id, b || {}); }
  @Post(':id/approve') @HttpCode(200) @RequirePermission('rates.refund')
  approve(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() user: any, @Param('id') id: string) {
    if (!hasPermission(user?.permissions, 'finance.edit')) throw new ForbiddenException('Approving a refund raises an accounts payable bill, so it needs the Financials edit permission as well.');
    return this.svc.approve(c, u || null, id);
  }
  @Post(':id/decline') @HttpCode(200) @RequirePermission('rates.refund') decline(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.decline(c, u || null, id, b || {}); }
}
