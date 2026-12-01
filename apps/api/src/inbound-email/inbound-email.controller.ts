import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { InboundEmailService } from './inbound-email.service';

/** Email in (CRM-09). Under Service Requests: reading the log and replying is
 *  casework; the mailboxes and protections are configuration. */
@PermModule('requests')
@Controller('api/sr/email-in')
export class InboundEmailController {
  constructor(private readonly svc: InboundEmailService) {}
  @Get('config') config(@Council() c: string) { return this.svc.config(c); }
  @Get('log') log(@Council() c: string, @Query() q: any) { return this.svc.log_(c, q); }
  @RequirePermission('requests.edit') @Post('requests/:id/reply') reply(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.reply(c, u || null, id, b); }
  @RequirePermission('requests.admin') @Post('mailboxes') mailbox(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveMailbox(c, u || null, b); }
  @RequirePermission('requests.admin') @Post('settings') settings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveSettings(c, u || null, b); }
  @RequirePermission('requests.admin') @Post('poll') poll(@Council() c: string) { return this.svc.pollAll(c); }
}
