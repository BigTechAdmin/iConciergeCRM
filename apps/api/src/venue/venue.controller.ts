import { Body, Controller, Delete, Get, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { RequirePermission, PermModule } from '../auth/auth.decorators';
import { VenueService } from './venue.service';
import { oneNamePerFieldAll } from '../common/row-shape';

/**
 * VenueController — Venue Hire API. Gated `@PermModule('venue')`:
 * reads need venue.view, writes need venue.edit.
 */
@PermModule('venue')
@Controller('api/venue')
export class VenueController {
  constructor(private readonly svc: VenueService) {}

  // venues + custom fields
  /* ---- ONE FIELD, ONE NAME, AT THE EDGE ----------------------------------
     `SELECT v.*` beside thirty-one aliases put every one of those fields on the
     wire TWICE per row, once under each spelling — and the camelCase one is the
     fee-module price overlaid after the query, so the snake_case twin beside it
     was the raw column and quietly stale, with nothing to tell a client which
     to believe.

     It is cleaned HERE rather than inside the service on purpose. The service's
     rows are read by other service code — the resident venue view, the fee
     resolution — some of which legitimately reads a column that has no overlay,
     and rewriting all of those to chase a response-shape problem would be a
     wide change in service of a narrow one. The response is where the
     duplication is a defect, so the response is where it is removed.
     See common/row-shape.ts. */
  @Get('venues') async venues(@Council() c: string, @Query('activeOnly') a?: string) {
    return oneNamePerFieldAll(await this.svc.listVenues(c, { activeOnly: a === '1' || a === 'true' }) as any[]);
  }
  @Post('venues') saveVenue(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveVenue(c, u || null, b); }
  @Get('venues/:id/fields') venueFields(@Council() c: string, @Param('id') id: string) { return this.svc.venueFields(c, id); }
  @Get('fee-options') feeOptions(@Council() c: string) { return this.svc.feeOptions(c); }

  // hierarchy + worklists
  @Get('masters') async masters(@Council() c: string) {
    const rows = await this.svc.masters(c) as any[];
    // Masters carry their children, and a child is the same row shape.
    for (const m of rows) oneNamePerFieldAll(m.children || []);
    return oneNamePerFieldAll(rows);
  }
  // configurable types + map
  @Get('facility-types') facilityTypes(@Council() c: string) { return this.svc.listFacilityTypes(c); }
  /* ---------------------------------------------------------------------------
   * THE VENUE TYPE CATALOGUE IS CONFIGURATION, NOT CASEWORK.
   *
   * The facility / event / venue type catalogue is the schema other people's records are created FROM: change it and
   * every venue and booking in the council — past and future — is affected, along with what
   * residents are offered. That is the same kind of thing `metadata.controller`
   * already gates on `admin.config` (the field designer, lookup sets and grid
   * views), so it is held to the same bar rather than to the `venue.edit` an
   * ordinary officer uses all day to do their casework.
   *
   * The officer keeps everything that IS their job — taking, pricing, confirming and cancelling hire bookings — and loses only the
   * ability to redefine the catalogue underneath it. `admin.config` is the role
   * editor's "System configuration" tick, so granting it is one deliberate act by
   * an administrator rather than a side effect of being able to do the work.
   * ------------------------------------------------------------------------- */
  @Post('facility-types') @RequirePermission('admin.config') saveFacilityType(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveType(c, u || null, 'facility', b); }
  @Delete('facility-types/:id') @RequirePermission('admin.config') deleteFacilityType(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteType(c, u || null, 'facility', id); }
  @Get('event-types') eventTypes(@Council() c: string) { return this.svc.listEventTypes(c); }
  @Post('event-types') @RequirePermission('admin.config') saveEventType(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveType(c, u || null, 'event', b); }
  @Delete('event-types/:id') @RequirePermission('admin.config') deleteEventType(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteType(c, u || null, 'event', id); }
  @Get('venue-types') venueTypes(@Council() c: string) { return this.svc.listVenueTypes(c); }
  @Post('venue-types') @RequirePermission('admin.config') saveVenueType(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveType(c, u || null, 'venue', b); }
  @Delete('venue-types/:id') @RequirePermission('admin.config') deleteVenueType(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteType(c, u || null, 'venue', id); }
  @Get('map') map(@Council() c: string) { return this.svc.mapVenues(c); }
  @Get('financial-years') financialYears(@Council() c: string) { return this.svc.financialYears(c); }
  @Get('incomplete') incomplete(@Council() c: string) { return this.svc.incomplete(c); }
  @Get('breakdown') breakdown(@Council() c: string) { return this.svc.breakdown(c); }

  // configurable fee framework
  @Get('fee-sections') feeSections(@Council() c: string) { return this.svc.feeSections(c); }
  @Post('fee-components') saveFeeComponent(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveFeeComponent(c, u || null, b); }
  @Delete('fee-components/:id') deleteFeeComponent(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteFeeComponent(c, u || null, id); }
  @Post('fee-sections') saveFeeSection(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveFeeSection(c, u || null, b); }
  @Delete('fee-sections/:id') deleteFeeSection(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteFeeSection(c, u || null, id); }
  @Get('venues/:id/fees') venueFees(@Council() c: string, @Param('id') id: string, @Query('financialYearId') fy?: string) { return this.svc.venueFeeSchedule(c, id, fy); }
  @Post('venues/:id/fees') saveVenueFees(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.saveVenueFees(c, u || null, id, b?.financialYearId, b?.values || []); }
  @Get('venues/:id/hours') venueHours(@Council() c: string, @Param('id') id: string) { return this.svc.venueHours(c, id); }
  @Post('venues/:id/hours') saveVenueHours(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.saveVenueHours(c, u || null, id, b?.hours || []); }
  // copy / apply-to-fields (save re-entry across similar fields)
  @Post('venues/:id/fees/copy-from') copyFees(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.copyFeesFrom(c, u || null, id, b?.fromVenueId, b?.financialYearId); }
  @Post('venues/:id/fees/apply-to-fields') applyFees(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.applyFeesToFields(c, u || null, id, b?.financialYearId); }
  @Post('venues/:id/hours/copy-from') copyHours(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.copyHoursFrom(c, u || null, id, b?.fromVenueId); }
  @Post('venues/:id/hours/apply-to-fields') applyHours(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.applyHoursToFields(c, u || null, id); }
  // shared-use availability exclusions
  @Get('venues/:id/exclusions') exclusions(@Council() c: string, @Param('id') id: string) { return this.svc.venueExclusions(c, id); }
  @Post('venues/:id/exclusions') saveExclusions(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.saveExclusions(c, u || null, id, b?.excludedIds || []); }
  @Delete('venues/:id') deleteVenue(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteVenue(c, u || null, id); }

  // availability + quote
  @Get('availability') availability(@Council() c: string, @Query('venueId') venueId: string, @Query('startAt') startAt: string, @Query('endAt') endAt: string, @Query('excludeId') excludeId?: string) { return this.svc.availability(c, venueId, startAt, endAt, excludeId); }
  @Post('quote') quote(@Council() c: string, @Body() b: any) { return this.svc.quoteBooking(c, b || {}); }
  @Get('venues/:id/times') venueTimes(@Council() c: string, @Param('id') id: string, @Query('date') date: string, @Query('duration') duration?: string, @Query('excludeId') excludeId?: string, @Query('recurrence') recurrence?: string) { return this.svc.availableTimes(c, id, date, Number(duration) || 60, excludeId, parseRecurrence(recurrence)); }
  // Which DATES can be booked, and why not when they can't — so a booking form can
  // rule a date out before the person fills in the rest of it.
  @Get('venues/:id/openings') venueOpenings(@Council() c: string, @Param('id') id: string, @Query('from') from?: string, @Query('to') to?: string) { return this.svc.openings(c, id, from, to); }
  @Post('costs') costs(@Council() c: string, @Body() b: any) { return this.svc.bookingCosts(c, b?.venueId, b || {}); }
  @Get('fee-categories') feeCategories(@Council() c: string, @Query('activeOnly') a?: string) { return this.svc.listFeeCategories(c, { activeOnly: a === '1' || a === 'true' }); }
  @Post('fee-categories') saveFeeCategory(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveFeeCategory(c, u || null, b || {}); }

  // bookings + workflow
  @Get('bookings') bookings(@Council() c: string, @Query('status') status?: string, @Query('venueId') venueId?: string, @Query('customerId') customerId?: string, @Query('scope') scope?: string, @Query('from') from?: string, @Query('to') to?: string) {
    return this.svc.listBookings(c, { status, venueId, customerId, scope, from, to });
  }
  /* How many bookings the same filters really match, and the hire income across
     all of them. The register above returns 500 ordered by start date descending,
     which on a council with a dozen halls kept the most distant FUTURE bookings
     and dropped last month's, so an officer settling a bond dispute was told the
     booking did not exist. Separate endpoint, called once per screen open, so the
     hot register read is unchanged; see common/register-cap.ts.
     DECLARED BEFORE 'bookings/:id', which would otherwise swallow "count" as an
     id and answer this with a 404 about a booking nobody asked for. */
  @Get('bookings/count') bookingsCount(@Council() c: string, @Query('status') status?: string, @Query('venueId') venueId?: string, @Query('customerId') customerId?: string, @Query('scope') scope?: string, @Query('from') from?: string, @Query('to') to?: string) {
    return this.svc.bookingsCount(c, { status, venueId, customerId, scope, from, to });
  }
  @Get('bookings/:id') booking(@Council() c: string, @Param('id') id: string) { return this.svc.getBooking(c, id); }
  @Post('bookings') saveBooking(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return b?.recurrence?.frequency ? this.svc.saveRecurringBooking(c, u || null, b) : this.svc.saveBooking(c, u || null, b);
  }
  /* BR-21: several spaces as one booking. */
  @Get('carts') carts(@Council() c: string, @Query() q: any) { return this.svc.listCarts(c, q || {}); }
  @Post('carts/quote') quoteCart(@Council() c: string, @Body() b: any) { return this.svc.quoteCart(c, b || {}); }
  @Post('carts') createCart(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.createCart(c, u || null, b || {}); }
  @Get('carts/:id') cart(@Council() c: string, @Param('id') id: string) { return this.svc.getCart(c, id); }
  @Post('carts/:id/approve') approveCart(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.approveCart(c, u || null, id, b || {}); }
  @Post('bookings/:id/approve') approve(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.approve(c, u || null, id, b || {}); }
  @Post('bookings/:id/decline') decline(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.decline(c, u || null, id, b || {}); }
  @Post('bookings/:id/confirm') confirm(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.confirm(c, u || null, id); }
  @Post('bookings/:id/complete') complete(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.complete(c, u || null, id, b || {}); }
  @Post('bookings/:id/cancel') cancel(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.cancel(c, u || null, id, b || {}); }
  @Get('bookings/:id/history') bookingHistory(@Council() c: string, @Param('id') id: string) { return this.svc.bookingHistory(c, id); }
  @Get('bookings/:id/finance') bookingFinance(@Council() c: string, @Param('id') id: string) { return this.svc.bookingFinance(c, id); }
  @Get('bookings/:id/costs') bookingCostsForId(@Council() c: string, @Param('id') id: string) { return this.svc.bookingBreakdown(c, id); }
  @Get('bookings/:id/confirmation') bookingConfirmation(@Council() c: string, @Param('id') id: string) { return this.svc.bookingConfirmation(c, id); }
  /* A series as one thing (crm-2026-11-05d): every date with its fee, paid
     together, and moved one date (or one weekday) at a time without a clash. */
  @Get('bookings/:id/series') series(@Council() c: string, @Param('id') id: string) { return this.svc.seriesSummary(c, id); }
  @Post('bookings/:id/series/payment') seriesPayment(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.takeSeriesPayment(c, u || null, id, b || {}); }
  @Post('bookings/:id/series/reschedule') seriesReschedule(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.rescheduleSeries(c, u || null, id, b || {}); }
  @Post('bookings/:id/payment') takePayment(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.takeBookingPayment(c, u || null, id, b || {}); }
  @Post('bookings/:id/refund') refund(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.refundBookingPayment(c, u || null, id, b || {}); }
  @Post('bookings/:id/confirm-hold') confirmHold(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.confirmHold(c, u || null, id); }

  // Bookings calendar + tentative-hold config
  @Get('dashboard') dashboard(@Council() c: string, @Query() q: any) { return this.svc.dashboard(c, q || {}); }
  @Get('calendar') calendar(@Council() c: string, @Query() q: any) { return this.svc.calendar(c, q || {}); }
  @Get('settings') settings(@Council() c: string) { return this.svc.getSettings(c); }
  @Post('settings') saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveSettings(c, u || null, b || {}); }
  @Get('venues/:id/tentative-policy') tentativePolicy(@Council() c: string, @Param('id') id: string) { return this.svc.tentativePolicy(c, id); }
  @Post('expire-holds') expireHolds(@Council() c: string, @ActingUser() u: string | null) { return this.svc.expireHolds(c, u || null); }
  @Post('expire-payments') expirePayments(@Council() c: string, @ActingUser() u: string | null) { return this.svc.expirePendingPayments(c, u || null); }

  @Get('reconcile-bonds') reconcile(@Council() c: string) { return this.svc.reconcileBonds(c); }
  @Get('summary') summary(@Council() c: string) { return this.svc.summary(c); }
}

/** A recurrence rule passed on a query string as JSON, or nothing. */
function parseRecurrence(v?: string): any {
  if (!v) return undefined;
  try { const r = JSON.parse(v); return r && typeof r === 'object' ? r : undefined; } catch { return undefined; }
}
