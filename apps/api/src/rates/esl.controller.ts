import { Body, Controller, Get, HttpCode, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { EslService } from './esl.service';

/** The WA Emergency Services Levy (M06 WP01.07, WP01.19, WP01.25). The figures
 *  are rating configuration; a remittance is a payment to DFES and goes with
 *  the rates ledger. */
@PermModule('rates')
@Controller('api/rates/esl')
export class EslController {
  constructor(private readonly svc: EslService) {}

  @Get('categories') categories(@Council() c: string, @Query('yearId') y?: string) { return this.svc.categories(c, y); }
  @Put('categories') @RequirePermission('rates.config') saveCategory(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveCategory(c, u || null, b || {}); }
  @Post('assign') @HttpCode(200) @RequirePermission('rates.config') assign(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.assign(c, u || null, b || {}); }
  @Get('levy-report') levyReport(@Council() c: string, @Query('yearId') y?: string) { return this.svc.levyReport(c, y); }
  @Get('remittances') remittances(@Council() c: string, @Query('yearId') y?: string) { return this.svc.remittances(c, y); }
  @Post('remittances') @HttpCode(200) @RequirePermission('rates.receipt') remit(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.remit(c, u || null, b || {}); }
}
