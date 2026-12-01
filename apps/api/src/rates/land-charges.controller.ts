import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { LandChargesService } from './land-charges.service';

/** One-off land charges (M06 WP01.13). The catalogue is rating configuration;
 *  raising a charge is a rates edit; reversing one is an adjustment. */
@PermModule('rates')
@Controller('api/rates/land-charges')
export class LandChargesController {
  constructor(private readonly svc: LandChargesService) {}

  @Get('types') types(@Council() c: string) { return this.svc.types(c); }
  @Put('types') @RequirePermission('rates.config') saveType(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveType(c, u || null, b || {}); }
  @Get() raised(@Council() c: string, @Query('assessmentId') a?: string, @Query('typeId') t?: string) { return this.svc.raised(c, { assessmentId: a, typeId: t }); }
  @Post() @HttpCode(200) @RequirePermission('rates.edit') raise(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.raise(c, u || null, b || {}); }
  @Post(':id/reverse') @HttpCode(200) @RequirePermission('rates.writeoff') reverse(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.reverse(c, u || null, id, b || {}); }
}
