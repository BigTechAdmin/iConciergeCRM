import { Body, Controller, Delete, Get, Header, Param, Post, Put, Query, Req } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { Public, RequirePermission, PermModule } from '../auth/auth.decorators';
import { RateLimit } from '../common/rate-limit.guard';
import { VenueEventsService } from './venue-events.service';

/** Venue events: pipelines, proposals and contracts, catering, event orders,
 *  run sheets and reminder rules (M18 BR-08 to BR-12; migration 0398). */
@PermModule('venue')
@Controller('api/venue/events')
export class VenueEventsController {
  constructor(private readonly svc: VenueEventsService) {}

  @Get('statuses') statuses(@Council() c: string, @Query('eventTypeId') t?: string) { return this.svc.statuses(c, t || null); }
  @Put('statuses') @RequirePermission('admin.config') savePipeline(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.savePipeline(c, u, b?.eventTypeId || null, b?.statuses || []); }
  @Get('pipeline') pipeline(@Council() c: string, @Query() q: any) { return this.svc.pipeline(c, q); }
  @Post() saveEvent(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveEvent(c, u, b || {}); }

  @Get('catering-items') cateringItems(@Council() c: string, @Query() q: any) { return this.svc.cateringItems(c, q); }
  @Post('catering-items') @RequirePermission('admin.config') saveCateringItem(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveCateringItem(c, u, b || {}); }
  @Get('orders') ordersBoard(@Council() c: string, @Query() q: any) { return this.svc.ordersBoard(c, q); }
  @Get('orders/:id') @Header('Content-Type', 'text/html; charset=utf-8') orderHtml(@Council() c: string, @Param('id') id: string) { return this.svc.orderHtml(c, id); }
  @Get('reminder-rules') reminderRules(@Council() c: string) { return this.svc.reminderRules(c); }
  @Post('reminder-rules') @RequirePermission('admin.config') saveReminderRule(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveReminderRule(c, u, b || {}); }
  @Post('reminders/run') runReminders(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.runReminders(c, u, b || {}); }
  @Delete('run-items/:id') removeRunItem(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.removeRunItem(c, u, id); }

  @Get(':id') getEvent(@Council() c: string, @Param('id') id: string) { return this.svc.getEvent(c, id); }
  @Post(':id/status') setStatus(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setStatus(c, u, id, b || {}); }
  @Post(':id/bookings/:bookingId') linkBooking(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Param('bookingId') b: string) { return this.svc.linkBooking(c, u, id, b); }
  @Post(':id/proposals') createProposal(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.createProposal(c, u, id, b || {}); }
  @Put(':id/catering') setCatering(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setCatering(c, u, id, b || {}); }
  @Post(':id/catering/invoice') invoiceCatering(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.invoiceCatering(c, u, id); }
  @Post(':id/run-items') saveRunItem(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.saveRunItem(c, u, id, b || {}); }
  @Get(':id/run-sheet') @Header('Content-Type', 'text/html; charset=utf-8') runSheet(@Council() c: string, @Param('id') id: string) { return this.svc.runSheetHtml(c, id); }
  @Post(':id/orders') issueOrder(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.issueOrder(c, u, id); }
}

/** A hirer's proposal, opened from the secure link in its email. The link is
 *  the only authority: it shows that one proposal and accepts it. Rate
 *  limited because it is unauthenticated and its argument is a secret. */
@Controller('api/public/venue-proposals')
export class VenueProposalPublicController {
  constructor(private readonly svc: VenueEventsService) {}
  @Public() @RateLimit({ limit: 30, windowMs: 60_000 })
  @Get(':token') view(@Council() c: string, @Param('token') t: string) { return this.svc.publicProposal(c, t); }
  @Public() @RateLimit({ limit: 10, windowMs: 60_000 })
  @Post(':token/accept') accept(@Council() c: string, @Param('token') t: string, @Body() b: any, @Req() req: any) { return this.svc.acceptProposal(c, t, b || {}, req?.ip || null); }
  @Public() @RateLimit({ limit: 30, windowMs: 60_000 })
  @Get(':token/page') @Header('Content-Type', 'text/html; charset=utf-8') page(@Council() c: string, @Param('token') t: string) { return this.svc.proposalPage(c, t); }
  @Public() @RateLimit({ limit: 10, windowMs: 60_000 })
  @Post(':token/accept-form') @Header('Content-Type', 'text/html; charset=utf-8')
  async acceptForm(@Council() c: string, @Param('token') t: string, @Body() b: any, @Req() req: any) {
    try { await this.svc.acceptProposal(c, t, { name: b?.name }, req?.ip || null); return this.svc.proposalPage(c, t, { done: 'Thank you. The proposal is accepted; please read and sign the contract below.' }); }
    catch (e: any) { return this.svc.proposalPage(c, t, { error: String(e?.message || 'That did not work.') }); }
  }
  @Public() @RateLimit({ limit: 10, windowMs: 60_000 })
  @Post(':token/contract-form') @Header('Content-Type', 'text/html; charset=utf-8')
  async contractForm(@Council() c: string, @Param('token') t: string, @Body() b: any) {
    try { await this.svc.acceptContract(c, t, { name: b?.name, agree: b?.agree === 'on' || b?.agree === true || b?.agree === 'true' }); return this.svc.proposalPage(c, t); }
    catch (e: any) { return this.svc.proposalPage(c, t, { error: String(e?.message || 'That did not work.') }); }
  }
  @Public() @RateLimit({ limit: 10, windowMs: 60_000 })
  @Post(':token/contract') contract(@Council() c: string, @Param('token') t: string, @Body() b: any) { return this.svc.acceptContract(c, t, b || {}); }
}
