import { Body, Controller, Get, Headers, HttpCode, Param, Post, Req } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, Public, RequirePermission } from '../auth/auth.decorators';
import { RateLimit } from '../common/rate-limit.guard';
import { SrFieldServiceService } from './sr-field-service.service';

/** Build 34 (item 20). Where the field service system posts status, notes,
 *  completion details and photos. Public because the other system calls it;
 *  trusted only by the signature over the raw body. */
@Controller('api/field-service')
export class SrFieldServiceInboundController {
  constructor(private readonly svc: SrFieldServiceService) {}
  @Public() @RateLimit({ limit: Number(process.env.FIELD_SERVICE_RATE_LIMIT ?? 600), windowMs: 60_000, scope: 'ip' })
  @Post('inbound') @HttpCode(200)
  inbound(@Council() c: string, @Req() req: any, @Headers('x-signature') sig: string, @Body() b: any) { return this.svc.inbound(c, req?.rawBody, sig, b || {}); }
}

/** The mapping (an administrator's decision) and sending a request as a work order. */
@PermModule('requests')
@Controller('api/sr/field-service')
export class SrFieldServiceController {
  constructor(private readonly svc: SrFieldServiceService) {}
  @Get('mapping') mapping(@Council() c: string) { return this.svc.mapping(c); }
  @RequirePermission('requests.admin') @Post('mapping') @HttpCode(200) saveMapping(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveMapping(c, u || null, b || {}); }
  @Get('requests/:id') forRequest(@Council() c: string, @Param('id') id: string) { return this.svc.forRequest(c, id); }
  @Get('requests/:id/preview') preview(@Council() c: string, @Param('id') id: string) { return this.svc.workOrder(c, id).then((w) => w.payload); }
  @RequirePermission('requests.edit') @Post('requests/:id/send') @HttpCode(200)
  send(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.send(c, u || null, id, { again: b?.again === true }); }
}
