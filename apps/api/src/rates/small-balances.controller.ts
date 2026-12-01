import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { SmallBalancesService } from './small-balances.service';

/** Small balance write-offs with approval, and prepaid rates posted to a
 *  liability (M06 WP01.29). */
@PermModule('rates')
@Controller('api/rates/small-balances')
export class SmallBalancesController {
  constructor(private readonly svc: SmallBalancesService) {}

  @Get() batches(@Council() c: string) { return this.svc.batches(c); }
  @Get('prepaid') prepaid(@Council() c: string) { return this.svc.prepaid(c); }
  @Post('prepaid') @HttpCode(200) @RequirePermission('rates.gl') postPrepaid(@Council() c: string, @ActingUser() u: string | null) { return this.svc.postPrepaid(c, u || null); }
  @Get(':id/lines') lines(@Council() c: string, @Param('id') id: string) { return this.svc.lines(c, id); }
  @Post() @HttpCode(200) @RequirePermission('rates.writeoff') propose(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.propose(c, u || null, b || {}); }
  @Post(':id/approve') @HttpCode(200) @RequirePermission('rates.writeoff') approve(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.approve(c, u || null, id); }
  @Post(':id/decline') @HttpCode(200) @RequirePermission('rates.writeoff') decline(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.decline(c, u || null, id, b || {}); }
}
