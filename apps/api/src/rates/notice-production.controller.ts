import { Body, Controller, Get, Header, HttpCode, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { NoticeProductionService } from './notice-production.service';

/** Rates notices through the notice production supplier (M06 WP01.01, WP01.27).
 *  The print file names and addresses every ratepayer, so making one is rates.edit. */
@PermModule('rates')
@Controller('api/rates/notice-production')
export class NoticeProductionController {
  constructor(private readonly svc: NoticeProductionService) {}

  @Get('runs') runs(@Council() c: string) { return this.svc.runs(c); }
  /** Print-ready paper notices, presorted with the 4-state barcode (WP01.32). */
  @Get('print') @Header('Content-Type', 'text/html; charset=utf-8') print(@Council() c: string, @Query() q: any) { return this.svc.printBatch(c, q); }
  @Post('extract') @HttpCode(200) @RequirePermission('rates.edit')
  extract(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.extract(c, u || null, b || {}); }
  @Get('returns') returns(@Council() c: string) { return this.svc.returnRuns(c); }
  @Post('status') @HttpCode(200) @RequirePermission('rates.edit')
  status(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.importStatus(c, u || null, b || {}); }
  @Post('documents') @HttpCode(200) @RequirePermission('rates.edit')
  document(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.attachDocument(c, u || null, b || {}); }
  @Post('customers/:id/delivery') @HttpCode(200) @RequirePermission('rates.edit')
  delivery(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setDelivery(c, u || null, id, b?.byEmail === true); }
}
