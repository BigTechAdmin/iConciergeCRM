import { Body, Controller, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, Public, RequirePermission } from '../auth/auth.decorators';
import { RateLimit } from '../common/rate-limit.guard';
import { SocialChannelsService } from './social-channels.service';

/** Where Meta and other platforms post messages. Public because the platform
 *  calls it; trusted only by the signature over the raw body. */
@Controller('api/channels')
export class SocialChannelsInboundController {
  constructor(private readonly svc: SocialChannelsService) {}
  @Public() @RateLimit({ limit: 120, windowMs: 60_000, scope: 'ip' })
  @Get(':code/meta') verify(@Council() c: string, @Param('code') code: string, @Query() q: any) { return this.svc.verifyMeta(c, code, q); }
  @Public() @RateLimit({ limit: Number(process.env.SOCIAL_RATE_LIMIT ?? 600), windowMs: 60_000, scope: 'ip' })
  @Post(':code/meta') @HttpCode(200) meta(@Council() c: string, @Param('code') code: string, @Req() req: any, @Body() b: any) { return this.svc.ingestMeta(c, code, req?.rawBody, req?.headers?.['x-hub-signature-256'], b); }
  @Public() @RateLimit({ limit: Number(process.env.SOCIAL_RATE_LIMIT ?? 600), windowMs: 60_000, scope: 'ip' })
  @Post(':code/inbound') @HttpCode(200) inbound(@Council() c: string, @Param('code') code: string, @Req() req: any, @Body() b: any) { return this.svc.ingestGeneric(c, code, req?.rawBody, req?.headers?.['x-channel-signature'], b); }
}

/** Staff: set up channels (requests.admin), read the log, reply from a request. */
@PermModule('requests')
@Controller('api/channels')
export class SocialChannelsController {
  constructor(private readonly svc: SocialChannelsService) {}
  @Get() list(@Council() c: string) { return this.svc.list(c); }
  @RequirePermission('requests.admin') @Post() save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.save(c, u || null, b || {}); }
  @Get('messages') messages(@Council() c: string, @Query() q: any) { return this.svc.messages(c, q); }
  @Get('requests/:id') forRequest(@Council() c: string, @Param('id') id: string) { return this.svc.forRequest(c, id); }
  @RequirePermission('requests.edit') @Post('requests/:id/reply') @HttpCode(200) reply(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.reply(c, u || null, id, b || {}); }
}
