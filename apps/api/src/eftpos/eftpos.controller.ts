import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { LinklyService } from './linkly.service';

/** EFTPOS at the counter through Linkly (BR-23). Cashiering is finance work;
 *  pairing PIN pads and the settings need finance.admin. */
@PermModule('finance')
@Controller('api/eftpos')
export class EftposController {
  constructor(private readonly svc: LinklyService) {}

  @Get('settings') settings(@Council() c: string) { return this.svc.settings(c); }
  @Post('settings') @HttpCode(200) @RequirePermission('finance.admin') save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveSettings(c, u || null, b || {}); }
  @Post('terminals/pair') @HttpCode(200) @RequirePermission('finance.admin') pair(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.pair(c, u || null, b || {}); }
  @Get('transactions') recent(@Council() c: string) { return this.svc.recent(c); }
  @Post('transactions') @HttpCode(200) purchase(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.purchase(c, u || null, b || {}); }
  @Get('transactions/:id') status(@Council() c: string, @Param('id') id: string) { return this.svc.status(c, id); }
  @Post('transactions/:id/cancel') @HttpCode(200) cancel(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.cancel(c, u || null, id); }
}
