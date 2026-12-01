import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { RequirePermission } from '../auth/auth.decorators';
import { SiemService, EVENT_TYPES } from './siem.service';

/** Build 34 (item 22). SIEM destinations are an administrator's decision. */
@RequirePermission('admin.config')
@Controller('api/siem')
export class SiemController {
  constructor(private readonly svc: SiemService) {}
  @Get('destinations') list(@Council() c: string) { return this.svc.destinations(c).then((rows) => ({ rows, eventTypes: EVENT_TYPES })); }
  @Post('destinations') @HttpCode(200) save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.save(c, u || null, b || {}); }
  @Post('destinations/:code/test') @HttpCode(200) test(@Council() c: string, @Param('code') code: string) { return this.svc.test(c, code); }
  @Post('forward') @HttpCode(200) forward(@Council() c: string) { return this.svc.forward(c); }
}
