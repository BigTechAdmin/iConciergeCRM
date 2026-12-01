import { Body, Controller, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { HirerDebtRulesService } from './hirer-debt-rules.service';

/** Debtor rules on future bookings (M08 BR-05). The settings and a manual run
 *  are configuration-level (admin.config); an override is ordinary venue work,
 *  recorded with its reason and expiry and audited. */
@PermModule('venue')
@Controller('api/venue/debtor-rules')
export class HirerDebtRulesController {
  constructor(private readonly svc: HirerDebtRulesService) {}

  @Get('settings') settings(@Council() c: string) { return this.svc.settings(c); }
  @Put('settings') @RequirePermission('admin.config') saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveSettings(c, u || null, b || {}); }
  @Get('hirers') hirers(@Council() c: string) { return this.svc.hirers(c); }
  @Post('overrides') override(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.override(c, u || null, b || {}); }
  @Post('overrides/:id/revoke') @HttpCode(200) revoke(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.revokeOverride(c, u || null, id); }
  @Get('runs') runs(@Council() c: string) { return this.svc.runs(c); }
  @Get('runs/:id') runItems(@Council() c: string, @Param('id') id: string) { return this.svc.runItems(c, id); }
  @Post('run') @HttpCode(200) @RequirePermission('admin.config') run(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.run(c, u || null, { asAt: b?.asAt, trigger: 'manual' }); }
}
