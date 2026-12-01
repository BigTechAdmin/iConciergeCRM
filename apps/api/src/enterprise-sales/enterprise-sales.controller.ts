import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { EnterpriseSalesService } from './enterprise-sales.service';

/* =============================================================================
 * COUNCIL ENTERPRISE SALES, STAFF ROUTES (build 20a). Part of Utilities,
 * Registry & Enterprises: view to read; edit to sell, open trade accounts and
 * handle orders; register to suspend, close or refuse an account; config for
 * the outlets' stores and the price lists.
 * ===========================================================================*/
@Controller('api/enterprise-sales')
@PermModule('councilsvc')
export class EnterpriseSalesController {
  constructor(private readonly svc: EnterpriseSalesService) {}
  @Get('dashboard') dashboard(@Council() c: string) { return this.svc.dashboard(c); }
  @Get('outlets') outlets(@Council() c: string) { return this.svc.outlets(c); }
  @RequirePermission('councilsvc.config') @Put('outlets/:code') saveOutlet(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string, @Body() b: any) { return this.svc.saveOutlet(c, u || null, code, b); }
  @Get('outlets/:code/prices') prices(@Council() c: string, @Param('code') code: string) { return this.svc.prices(c, code); }
  @RequirePermission('councilsvc.config') @Put('outlets/:code/prices/:item') savePrice(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string, @Param('item') item: string, @Body() b: any) { return this.svc.savePrice(c, u || null, code, item, b); }
  @RequirePermission('councilsvc.config') @Post('outlets/:code/prices/:item/confirm') confirmPrice(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string, @Param('item') item: string) { return this.svc.confirmPrice(c, u || null, code, item); }
  @Post('outlets/:code/sales') sell(@Council() c: string, @ActingUser() u: string | null, @Param('code') code: string, @Body() b: any) { return this.svc.sell(c, u || null, code, b); }
  @Get('accounts') accounts(@Council() c: string, @Query('outlet') outlet?: string) { return this.svc.listAccounts(c, outlet); }
  @Get('accounts/:id') account(@Council() c: string, @Param('id') id: string) { return this.svc.getAccount(c, id); }
  @Post('accounts') open(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.openAccount(c, u || null, b); }
  @RequirePermission('councilsvc.register') @Post('accounts/:id/status') status(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setAccountStatus(c, u || null, id, b); }
  @Post('statements') statements(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.runStatements(c, u || null, b?.month); }
  @Get('sales') sales(@Council() c: string, @Query('outlet') outlet?: string) { return this.svc.listSales(c, outlet); }
  @Get('sales/:id') sale(@Council() c: string, @Param('id') id: string) { return this.svc.getSale(c, id); }
  @Get('orders') orders(@Council() c: string, @Query('status') status?: string) { return this.svc.listOrders(c, status); }
  @Get('orders/:id') order(@Council() c: string, @Param('id') id: string) { return this.svc.getOrder(c, id); }
  @Post('orders') place(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.placeOrder(c, u || null, b); }
  @Post('orders/:id/ready') ready(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.orderReady(c, u || null, id, b); }
  @Post('orders/:id/collect') collect(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.collect(c, u || null, id); }
  @Post('orders/:id/cancel') cancel(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.cancelOrder(c, u || null, id, b); }
}
