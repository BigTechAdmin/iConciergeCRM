import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { VendorIntegrationsService } from './vendor-integrations.service';

/**
 * Bing Mail, EftSure and Credit Sense (build 39).
 *
 *   GET   /api/integrations/vendor/:code            settings (never the key)
 *   PATCH /api/integrations/vendor/:code            save settings          admin.config
 *   POST  /api/integrations/vendor/:code/test       a harmless call        admin.config
 *   POST  /api/integrations/bing/address-check      EasyPost Address Check
 *   POST  /api/integrations/bing/letter-status      JSON Mailing Queries: get_letter_status
 *   GET   /api/integrations/bing/uploads            JSON Mailing Queries: recent_uploads
 *   POST  /api/integrations/bing/fetch/:kind        Returned Mail or Failover Listing, brought in
 *   GET   /api/integrations/bing/events             what has been brought in
 *   POST  /api/integrations/bing/upload             EasyPost Direct Upload    admin.config
 *   GET   /api/integrations/bank/:kind/:id          checks on a supplier or direct debit
 *   POST  /api/integrations/bank/:kind/:id/verify   ask EftSure or Credit Sense  finance.bank_details
 *   POST  /api/integrations/bank/:kind/:id/manual   an officer's own check       finance.bank_details
 *   POST  /api/integrations/bank/checks/:id/refresh ask again about a pending check
 */
@PermModule('customers')
@Controller('api/integrations')
export class VendorIntegrationsController {
  constructor(private readonly svc: VendorIntegrationsService) {}

  @RequirePermission('admin.config')
  @Get('vendor/:code') settings(@Council() c: string, @Param('code') code: string) { return this.svc.settings(c, code); }
  @RequirePermission('admin.config')
  @Patch('vendor/:code') save(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string, @Body() b: any) { return this.svc.save(c, u || null, code, b || {}); }
  @RequirePermission('admin.config')
  @Post('vendor/:code/test') @HttpCode(200) test(@Council() c: string, @Param('code') code: string) { return this.svc.test(c, code); }

  @Post('bing/address-check') @HttpCode(200) addr(@Council() c: string, @Body() b: any) { return this.svc.bingAddressCheck(c, b || {}); }
  @RequirePermission('admin.config')
  @Post('bing/letter-status') @HttpCode(200) letters(@Council() c: string, @Body() b: any) { return this.svc.bingLetterStatus(c, b || {}); }
  @RequirePermission('admin.config')
  @Get('bing/uploads') uploads(@Council() c: string, @Query('limit') limit?: string) { return this.svc.bingRecentUploads(c, Number(limit) || 20); }
  @RequirePermission('admin.config')
  @Post('bing/fetch/:kind') @HttpCode(200) fetchEvents(@Council() c: string, @ActingUser() u: string | null, @Param('kind') kind: string) {
    return this.svc.bingFetchEvents(c, u || null, kind === 'failover' ? 'failover' : 'returned');
  }
  @RequirePermission('admin.config')
  @Get('bing/events') events(@Council() c: string, @Query('kind') kind?: string) { return this.svc.bingEvents(c, kind); }
  @RequirePermission('admin.config')
  @Post('bing/upload') @HttpCode(200) upload(@Council() c: string, @Body() b: any) { return this.svc.bingUpload(c, b || {}); }

}

/** Bank account checks on suppliers and direct debits sit with finance. */
@PermModule('finance')
@Controller('api/integrations')
export class BankVerificationController {
  constructor(private readonly svc: VendorIntegrationsService) {}

  @Get('bank/:kind/:id') checks(@Council() c: string, @Param('kind') kind: string, @Param('id') id: string) { return this.svc.verifications(c, kind, id); }
  @RequirePermission('finance.bank_details')
  @Post('bank/:kind/:id/verify') @HttpCode(200) verify(@Council() c: string, @ActingUser() u: string | null, @Param('kind') kind: string, @Param('id') id: string, @Body() b: any) {
    return this.svc.requestVerification(c, u || null, String(b?.provider || ''), kind, id);
  }
  @RequirePermission('finance.bank_details')
  @Post('bank/:kind/:id/manual') @HttpCode(200) manual(@Council() c: string, @ActingUser() u: string | null, @Param('kind') kind: string, @Param('id') id: string, @Body() b: any) {
    return this.svc.verifyManually(c, u || null, kind, id, b || {});
  }
  @Post('bank/checks/:id/refresh') @HttpCode(200) refresh(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.refreshVerification(c, u || null, id); }
}
