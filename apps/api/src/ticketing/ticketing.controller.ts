import { Body, Controller, Get, Header, HttpCode, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { TicketingService } from './ticketing.service';

/** Ticketing (BR-T0 to BR-T9), part of Venues and Events. Selling and checking
 *  in are venue staff work; the settings, the wallet credentials and the
 *  external platform need venue.config. */
@PermModule('venue')
@Controller('api/ticketing')
export class TicketingController {
  constructor(private readonly svc: TicketingService) {}

  @Get('settings') settings(@Council() c: string) { return this.svc.settings(c); }
  @Post('settings') @HttpCode(200) @RequirePermission('venue.config') saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveSettings(c, u || null, b || {}); }
  @Get('policies') policies(@Council() c: string) { return this.svc.policies(c); }
  @Post('policies') @HttpCode(200) @RequirePermission('venue.config') savePolicy(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.savePolicy(c, u || null, b || {}); }
  @Get('seat-maps') seatMaps(@Council() c: string) { return this.svc.seatMaps(c); }
  @Get('seat-maps/:id') seatMap(@Council() c: string, @Param('id') id: string) { return this.svc.getSeatMap(c, id); }
  @Post('seat-maps') @HttpCode(200) @RequirePermission('venue.config') saveSeatMap(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveSeatMap(c, u || null, b || {}); }
  @Get('events') events(@Council() c: string, @Query() q: any) { return this.svc.events(c, q || {}); }
  @Get('events/:id') event(@Council() c: string, @Param('id') id: string) { return this.svc.getEvent(c, id); }
  @Post('events') @HttpCode(200) saveEvent(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveEvent(c, u || null, b || {}); }
  @Post('events/:id/status') @HttpCode(200) status(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setStatus(c, u || null, id, b || {}); }
  @Get('events/:id/attendees') attendees(@Council() c: string, @Param('id') id: string) { return this.svc.attendees(c, id); }
  @Get('events/:id/report') report(@Council() c: string, @Param('id') id: string) { return this.svc.report(c, id); }
  @Get('orders') orders(@Council() c: string, @Query() q: any) { return this.svc.orders(c, q || {}); }
  @Get('orders/:id') order(@Council() c: string, @Param('id') id: string) { return this.svc.order(c, id); }
  @Post('orders') @HttpCode(200) createOrder(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    const ch = ['phone', 'counter', 'door', 'online'].includes(b?.channel) ? b.channel : 'counter';
    return this.svc.createOrder(c, u || null, b || {}, { channel: ch, customerId: b?.customerId || null });
  }
  @Post('orders/:id/pay') @HttpCode(200) pay(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.pay(c, u || null, id, b || {}); }
  @Post('orders/:id/cancel') @HttpCode(200) cancel(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.cancelHeld(c, u || null, id); }
  @Post('refund-quote') @HttpCode(200) quote(@Council() c: string, @Body() b: any) { return this.svc.refundQuote(c, b?.ticketIds || []).then((q) => ({ ...q, tickets: q.tickets.map((t: any) => t.ticket_number) })); }
  @Post('refunds') @HttpCode(200) refund(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.refund(c, u || null, b || {}); }
  @Get('customers/:id') customer(@Council() c: string, @Param('id') id: string) { return this.svc.customerTickets(c, id); }
  @Get('credits/outstanding') creditsOutstanding(@Council() c: string) { return this.svc.creditsOutstanding(c); }
  @Post('check-in') @HttpCode(200) checkIn(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.checkIn(c, u || null, b || {}); }
  @Post('print') @HttpCode(200) @Header('Content-Type', 'text/html; charset=utf-8') print(@Council() c: string, @Body() b: any) { return this.svc.printHtml(c, b || {}); }
  @Get('tickets/:id/escpos') escpos(@Council() c: string, @Param('id') id: string, @Query('width') w: string) { return this.svc.escposTicket(c, id, Number(w) || 80); }
  @Get('tickets/:id/apple-wallet') apple(@Council() c: string, @Param('id') id: string) { return this.svc.applePass(c, id); }
  @Get('tickets/:id/google-wallet') google(@Council() c: string, @Param('id') id: string) { return this.svc.googleLink(c, id); }
  @Get('seasons') seasons(@Council() c: string) { return this.svc.seasons(c); }
  @Post('seasons') @HttpCode(200) saveSeason(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveSeason(c, u || null, b || {}); }
  @Post('passes/:id/redeem') @HttpCode(200) redeem(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.redeemPass(c, u || null, id, b || {}); }
  @Post('external/sync') @HttpCode(200) @RequirePermission('venue.config') externalSync(@Council() c: string, @ActingUser() u: string | null) { return this.svc.externalSync(c, u || null); }
  @Get('external') external(@Council() c: string) { return this.svc.externalReport(c); }
}
