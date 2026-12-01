import { Body, Controller, Get, HttpCode, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, PermScope, RequirePermission } from '../auth/auth.decorators';
import { CashierService } from './cashier.service';

/** The cashier: sessions, close-off, end of day and split receipts (M08
 *  WP07.06, .07, .08). Under Financials with the receivables permissions,
 *  as receipting is. */
@PermModule('finance')
@PermScope('receivables')
@Controller('api/cashier')
export class CashierController {
  constructor(private readonly svc: CashierService) {}

  @Get('session') mySession(@Council() c: string, @ActingUser() u: string | null) { return this.svc.mySession(c, u || null); }
  @Post('close') @HttpCode(200) close(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.close(c, u || null, b || {}); }
  @Get('sessions') sessions(@Council() c: string, @Query() q: any) { return this.svc.sessions(c, q || {}); }
  @Get('end-of-day') endOfDay(@Council() c: string, @Query() q: any) { return this.svc.endOfDay(c, q || {}); }
  @Get('locations') locations(@Council() c: string) { return this.svc.locations(c); }
  @Put('locations') saveLocation(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveLocation(c, u || null, b || {}); }
  @Put('assignments') @RequirePermission('finance.edit') assign(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.assign(c, u || null, b || {}); }
  @Post('split') @HttpCode(200) split(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.split(c, u || null, b || {}); }
}
