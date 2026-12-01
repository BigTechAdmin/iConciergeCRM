import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { AwardCurrencyService } from './award-currency.service';

/** Is the award current? (WF-B1). Reading needs People; loading a pack and
 *  deciding an increase need payroll.approve. */
@PermModule('people')
@Controller('api/payroll/award-currency')
export class AwardCurrencyController {
  constructor(private readonly svc: AwardCurrencyService) {}

  @Get() status(@Council() c: string) { return this.svc.status(c); }
  @Post('load-shipped') @HttpCode(200) @RequirePermission('payroll.approve') loadShipped(@Council() c: string, @ActingUser() u: string | null) { return this.svc.loadShipped(c, u || null); }
  @Post('preview') @HttpCode(200) @RequirePermission('payroll.approve') preview(@Council() c: string, @Body() b: any) { return this.svc.preview(c, b?.pack); }
  @Post('load') @HttpCode(200) @RequirePermission('payroll.approve') load(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.load(c, u || null, b?.pack, 'file'); }
  @Post('increases/:id/decide') @HttpCode(200) @RequirePermission('payroll.approve') decide(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.decideIncrease(c, u || null, id, b || {}); }
}
