import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { RequirePermission } from '../auth/auth.decorators';
import { WebhooksService } from './webhooks.service';

/** Outbound webhooks (CRM-16). Council configuration: who is told about what
 *  is an administrator's decision, as is reading the delivery log. */
@Controller('api/integrations/webhooks')
export class WebhooksController {
  constructor(private readonly svc: WebhooksService) {}
  @RequirePermission('admin.config') @Get() list(@Council() c: string) { return this.svc.list(c); }
  @RequirePermission('admin.config') @Post() save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.save(c, u || null, b); }
  @RequirePermission('admin.config') @Get('deliveries') deliveries(@Council() c: string, @Query() q: any) { return this.svc.deliveries(c, q); }
  @RequirePermission('admin.config') @Post('deliveries/:id/redeliver') redeliver(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.redeliver(c, u || null, id); }
  @RequirePermission('admin.config') @Post(':id/ping') ping(@Council() c: string, @Param('id') id: string) { return this.svc.ping(c, id); }
  @RequirePermission('admin.config') @Delete(':id') remove(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.remove(c, u || null, id); }
}
