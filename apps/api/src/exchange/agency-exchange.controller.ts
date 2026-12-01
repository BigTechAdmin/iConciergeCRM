import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { RequirePermission } from '../auth/auth.decorators';
import { AgencyExchangeService } from './agency-exchange.service';
import { SftpService } from './sftp.service';

/** Outside connections (ML-02 to ML-05). Setting a connection up is an
 *  administrator's decision; reading the log and sending a failed message
 *  again is open to any signed-in officer, because the officer who made the
 *  referral is the one who needs to see that it failed. */
@Controller('api/connections')
export class AgencyExchangeController {
  constructor(private readonly svc: AgencyExchangeService, private readonly sftp: SftpService) {}
  /* Build 34 (item 21): SFTP destinations for scheduled reports and integration files, and every delivery. */
  @Get('sftp/destinations') sftpDestinations(@Council() c: string) { return this.sftp.destinations(c); }
  @RequirePermission('admin.config') @Post('sftp/destinations') @HttpCode(200) saveSftp(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.sftp.saveDestination(c, u || null, b || {}); }
  @RequirePermission('admin.config') @Post('sftp/destinations/:code/test') @HttpCode(200) testSftp(@Council() c: string, @Param('code') code: string) { return this.sftp.test(c, code); }
  @Get('sftp/deliveries') sftpDeliveries(@Council() c: string, @Query() q: any) { return this.sftp.deliveries(c, q || {}); }
  /* Build 56 (SEC-07): re-sending to an outside agency needs the same permission as cancelling it. */
  @RequirePermission('admin.config') @Post('sftp/deliveries/:id/retry') @HttpCode(200) retrySftp(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.sftp.retry(c, u || null, id); }
  @Get() channels(@Council() c: string) { return this.svc.channels(c); }
  @RequirePermission('admin.config') @Post(':code') @HttpCode(200) save(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string, @Body() b: any) { return this.svc.saveChannel(c, u || null, code, b || {}); }
  @RequirePermission('admin.config') @Post(':code/test') @HttpCode(200) test(@Council() c: string, @Param('code') code: string) { return this.svc.testChannel(c, code); }
  @Get('messages/list') messages(@Council() c: string, @Query() q: any) { return this.svc.messages(c, q || {}); }
  @Get('messages/for/:type/:id') forSubject(@Council() c: string, @Param('type') t: string, @Param('id') id: string) { return this.svc.forSubject(c, t, id); }
  @RequirePermission('admin.config') @Post('messages/:id/retry') @HttpCode(200) retry(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.retry(c, u || null, id); }
  @RequirePermission('admin.config') @Post('messages/:id/cancel') @HttpCode(200) cancel(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.cancel(c, u || null, id); }
}
