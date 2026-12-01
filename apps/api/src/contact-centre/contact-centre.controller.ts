import { Body, Controller, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CurrentUser, PermModule, Public, RequirePermission } from '../auth/auth.decorators';
import { RateLimit } from '../common/rate-limit.guard';
import { ContactCentreService } from './contact-centre.service';

/** The platform posts call events here. Public because the platform calls it;
 *  trusted only by the HMAC signature over the raw body. */
@Controller('api/cc')
export class ContactCentreEventsController {
  constructor(private readonly svc: ContactCentreService) {}
  @Public() @RateLimit({ limit: Number(process.env.CC_EVENT_RATE_LIMIT ?? 1200), windowMs: 60_000, scope: 'ip' })
  @Post('events') @HttpCode(200)
  events(@Council() c: string, @Req() req: any, @Body() b: any) { return this.svc.ingest(c, req?.rawBody, req?.headers?.['x-cc-signature'], b); }
}

/**
 * The contact centre for staff (CRM-01). Under Service Requests: the agents
 * are customer service officers, and a call becomes a request. The connection
 * settings need requests.admin.
 */
@PermModule('requests')
@Controller('api/cc')
export class ContactCentreController {
  constructor(private readonly svc: ContactCentreService) {}
  @Get('config') config(@Council() c: string) { return this.svc.config(c); }
  @RequirePermission('requests.admin') @Post('config') save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveConfig(c, u || null, b); }
  @RequirePermission('requests.admin') @Post('config/test') test(@Council() c: string, @ActingUser() u: string | null) { return this.svc.testConnection(c, u || null); }
  @Get('pop') pop(@Council() c: string, @CurrentUser() u: any, @Query() q: any) { return this.svc.pop(c, u, q); }
  @Get('calls') list(@Council() c: string, @Query() q: any) { return this.svc.list(c, q); }
  @Get('report') report(@Council() c: string, @Query() q: any) { return this.svc.report(c, q); }
  @Get('calls/:id') call(@Council() c: string, @Param('id') id: string) { return this.svc.call(c, id); }
  @Post('calls/:id/customer') customer(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setCustomer(c, u || null, id, b?.customerId); }
  @Post('calls/:id/request') request(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.createRequest(c, u || null, id, b); }
  @Post('calls/:id/link') link(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.linkRequest(c, u || null, id, b?.requestId); }
  @Post('calls/:id/wrap-up') wrap(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.wrapUp(c, u || null, id, b); }
  @Post('calls/:id/end') end(@Council() c: string, @Param('id') id: string) { return this.svc.endFromScreen(c, id); }
  @Post('dial') dial(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.svc.dial(c, u, b); }
}
