import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, PermScope, RequirePermission } from '../auth/auth.decorators';
import { CounterReceiptsService } from './counter-receipts.service';

/** Build 58 (Changes v18): receipt types, counter receipts by receipt type, the
 *  receipt enquiry across every ledger, and the cashier's close-off and banking
 *  reconciliation reports. Under Financials with the receivables permissions, as
 *  the rest of receipting is; setting up receipt types needs finance.config. */
@PermModule('finance')
@PermScope('receivables')
@Controller('api/receipting')
export class CounterReceiptsController {
  constructor(private readonly svc: CounterReceiptsService) {}

  @Get('types') types(@Council() c: string, @Query() q: any) { return this.svc.types(c, q || {}); }
  @Post('types') @RequirePermission('finance.config') saveType(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveType(c, u || null, b || {}); }
  @Post('types/import') @HttpCode(200) @RequirePermission('finance.config') importTypes(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.importTypes(c, u || null, b || {}); }
  /* Build 59 (Changes v19): delete or change any or all receipting codes at once. */
  @Post('types/bulk') @HttpCode(200) @RequirePermission('finance.config') bulkTypes(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.bulkTypes(c, u || null, b || {}); }
  @Delete('types/:id') @RequirePermission('finance.config') removeType(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.removeType(c, u || null, id); }
  @Get('destinations') destinations(@Council() c: string) { return this.svc.destinations(c); }
  @Put('destinations') @RequirePermission('finance.config') saveDestination(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveDestination(c, u || null, b || {}); }
  @Get('gst-codes') gstCodes(@Council() c: string) { return this.svc.gstCodes(c); }
  @Put('gst-codes') @RequirePermission('finance.config') saveGstCode(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveGstCode(c, u || null, b || {}); }
  @Get('settings') settings(@Council() c: string) { return this.svc.settings(c); }
  @Put('settings') @RequirePermission('finance.config') saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveSettings(c, u || null, b || {}); }

  @Post('receipts') @HttpCode(200) create(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.create(c, u || null, b || {}); }
  @Get('receipts/:id') get(@Council() c: string, @Param('id') id: string) { return this.svc.get(c, id); }
  @Post('receipts/:id/email') @HttpCode(200) email(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.sendEmail(c, u || null, id, b?.to); }
  @Post('receipts/:id/printed') @HttpCode(200) printed(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.markPrinted(c, u || null, id); }
  @Post('receipts/:id/reverse') @HttpCode(200) @RequirePermission('finance.edit') reverse(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.reverse(c, u || null, id, b || {}); }

  @Get('enquiry') enquiry(@Council() c: string, @Query() q: any) { return this.svc.enquiry(c, q || {}); }
  @Get('reconciliation') reconciliation(@Council() c: string, @Query() q: any) { return this.svc.reconciliation(c, q || {}); }
  /* Build 59: every payment taken on a day, by cashier and by tender. */
  @Get('payments-taken') paymentsTaken(@Council() c: string, @Query() q: any) { return this.svc.paymentsTaken(c, q || {}); }
  @Get('sessions/:id/report') sessionReport(@Council() c: string, @Param('id') id: string) { return this.svc.sessionReport(c, id); }
}
