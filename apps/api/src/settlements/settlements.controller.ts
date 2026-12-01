import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Req } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, Public, RequirePermission } from '../auth/auth.decorators';
import { RateLimit } from '../common/rate-limit.guard';
import { SettlementsService } from './settlements.service';

/**
 * Payment settlements (M02, migration 0333), under Rates.
 *
 *   POST  /api/settlements/:channel/preview     read a BPAY or Australia Post file, post nothing
 *   POST  /api/settlements/:channel/import      post it (once)
 *   GET   /api/settlements/files                files loaded
 *   GET   /api/settlements/unmatched            payments that matched no assessment
 *   POST  /api/settlements/items/:id/apply      apply one to an assessment
 *   GET   /api/settlements/payble               the Payble connection
 *   PATCH /api/settlements/payble               switch it on, set the webhook secret
 */
@PermModule('rates')
@Controller('api/settlements')
export class SettlementsController {
  constructor(private readonly svc: SettlementsService) {}

  @Post(':channel/preview') @RequirePermission('rates.receipt') @HttpCode(200)
  preview(@Council() c: string, @Param('channel') ch: string, @Body() b: any) { return this.svc.preview(c, ch, b); }
  @Post(':channel/import') @RequirePermission('rates.receipt')
  load(@Council() c: string, @ActingUser() u: string | null, @Param('channel') ch: string, @Body() b: any) { return this.svc.load(c, u || null, ch, b); }
  @Get('files') files(@Council() c: string) { return this.svc.files(c); }
  @Get('unmatched') unmatched(@Council() c: string) { return this.svc.unmatched(c); }
  @Post('items/:id/apply') @RequirePermission('rates.receipt')
  apply(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.apply(c, u || null, id, b); }
  @Get('payble') payble(@Council() c: string) { return this.svc.paybleConfig(c); }
  @Patch('payble') @RequirePermission('rates.config')
  savePayble(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.savePaybleConfig(c, u || null, b); }
}

/**
 * Payble's side (M02, migration 0333).
 *
 *   POST /api/integration/payble/webhook           a payment, signed with the council's secret
 *   GET  /api/integration/payble/balances/:ref     an assessment's balance, for an integration client
 */
@Controller('api/integration/payble')
export class PaybleController {
  constructor(private readonly svc: SettlementsService) {}

  /* Public because Payble calls it; trusted only by its signature. */
  @Public() @RateLimit({ limit: Number(process.env.PAYBLE_WEBHOOK_RATE_LIMIT ?? 600), windowMs: 60_000, scope: 'ip' })
  @Post('webhook') @HttpCode(200)
  webhook(@Council() c: string, @Req() req: any, @Body() b: any) { return this.svc.paybleWebhook(c, req?.rawBody, b, req?.headers || {}); }

  @Get('balances/:ref') @RequirePermission('integration.balances')
  balance(@Council() c: string, @Param('ref') ref: string) { return this.svc.balance(c, ref); }
}
