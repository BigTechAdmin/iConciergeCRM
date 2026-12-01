import { Body, Controller, Get, HttpCode, Patch, Post } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { RequirePermission } from '../auth/auth.decorators';
import { M365Service } from './m365.service';

/** Microsoft 365 calendars and SharePoint (WP17.15). Configuration, so admin.config. */
@Controller('api/m365')
export class M365Controller {
  constructor(private readonly m365: M365Service) {}

  @Get('settings') @RequirePermission('admin.config') settings(@Council() c: string) { return this.m365.settings(c); }
  @Patch('settings') @RequirePermission('admin.config')
  save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.m365.saveSettings(c, u || null, b || {}); }
  /** Proves the app registration can reach the SharePoint library, or the tenant. */
  @Post('test') @HttpCode(200) @RequirePermission('admin.config') test(@Council() c: string) { return this.m365.test(c); }
  /** How many appointments and documents are synced, and how many failed. */
  @Get('status') @RequirePermission('admin.config') status(@Council() c: string) { return this.m365.status(c); }
}
