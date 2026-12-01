import { Body, Controller, Delete, Get, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { RequirePermission, PermModule } from '../auth/auth.decorators';
import { WasteService } from './waste.service';
import { CollectionService } from './collection.service';
import { CollectionAdminService } from './collection-admin.service';
import { sendFileStream } from '../common/file-response';

/**
 * WasteController — Waste Bookings API. Gated `@PermModule('waste')`:
 * reads need waste.view, writes need waste.edit.
 */
@PermModule('waste')
@Controller('api/waste')
export class WasteController {
  constructor(
    private readonly svc: WasteService,
    private readonly kerbside: CollectionService,
    private readonly setup: CollectionAdminService,
  ) {}

  /* ===========================================================================
   * KERBSIDE COLLECTIONS
   *
   * The bins, the services, the rounds and which property is on which. Reads
   * are `waste.view` like everything else on this controller.
   *
   * WRITES ARE `admin.config`, and for the same reason the booking-type
   * catalogue above is: this is the schema everybody else's answers come FROM.
   * A waste officer takes and schedules bookings all day on `waste.edit`;
   * changing a zone's weekday or its cycle anchor moves the bin day for every
   * property in the round at once, which is not casework. The one exception is
   * a published CHANGE (Christmas, a flooded round), which IS casework and is
   * why it sits on `waste.edit`.
   * ========================================================================= */

  // ---- bins -----------------------------------------------------------------
  @Get('bin-types') binTypes(@Council() c: string, @Query('activeOnly') a?: string) {
    return this.setup.listBinTypes(c, a === '1' || a === 'true');
  }
  @Post('bin-types') @RequirePermission('admin.config')
  saveBinType(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.setup.saveBinType(c, u || null, b);
  }
  @Delete('bin-types/:id') @RequirePermission('admin.config')
  removeBinType(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.setup.removeBinType(c, u || null, id).then(() => ({ ok: true }));
  }

  // ---- services -------------------------------------------------------------
  @Get('service-types') serviceTypes(@Council() c: string) { return this.setup.listServiceTypes(c); }
  @Post('service-types') @RequirePermission('admin.config')
  saveServiceType(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.setup.saveServiceType(c, u || null, b);
  }
  @Post('service-types/:id/bins') @RequirePermission('admin.config')
  saveServiceBin(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.setup.saveServiceBin(c, u || null, id, b);
  }
  @Delete('service-types/:id/bins/:binId') @RequirePermission('admin.config')
  removeServiceBin(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Param('binId') binId: string) {
    return this.setup.removeServiceBin(c, u || null, id, binId).then(() => ({ ok: true }));
  }

  // ---- zones ----------------------------------------------------------------
  @Get('zones') zones(@Council() c: string) { return this.setup.listZones(c); }
  @Post('zones') @RequirePermission('admin.config')
  saveZone(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.setup.saveZone(c, u || null, b);
  }
  @Delete('zones/:id') @RequirePermission('admin.config')
  removeZone(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.setup.removeZone(c, u || null, id).then(() => ({ ok: true }));
  }

  // ---- who is on what -------------------------------------------------------
  @Get('collection-coverage') coverage(@Council() c: string) { return this.setup.coverage(c); }
  /** Find a street, suburb or property by name, so the assignment screen can
   *  ask an officer for "Poplar Avenue" rather than a pasted uuid. Read-only,
   *  and it returns the property counts the officer needs to decide. */
  @Get('collection-places') places(@Council() c: string, @Query('kind') kind?: string, @Query('q') q?: string) {
    return this.setup.searchPlaces(c, kind || 'street', q || '');
  }
  /** Always call this with dryRun first. It says how many properties it will
   *  touch and how many are currently somewhere else; there is no undo. */
  @Post('assign-collections') @RequirePermission('admin.config')
  assign(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.setup.assign(c, u || null, b);
  }
  @Delete('assign-collections/:propertyId') @RequirePermission('admin.config')
  unassign(@Council() c: string, @ActingUser() u: string | null, @Param('propertyId') id: string) {
    return this.setup.unassign(c, u || null, id).then(() => ({ ok: true }));
  }

  // ---- published changes ----------------------------------------------------
  @Get('collection-changes') changes(@Council() c: string, @Query('from') from?: string) {
    return this.setup.listChanges(c, from);
  }
  @Post('collection-changes') @RequirePermission('waste.edit')
  saveChange(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.setup.saveChange(c, u || null, b);
  }
  @Delete('collection-changes/:id') @RequirePermission('waste.edit')
  removeChange(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.setup.removeChange(c, u || null, id).then(() => ({ ok: true }));
  }
  /** Write down what the public holidays do, so an officer can correct them
   *  before residents see them. dryRun shows the list without writing. */
  @Post('collection-changes/apply-holidays') @RequirePermission('waste.edit')
  applyHolidays(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.setup.applyHolidays(c, u || null, b || {});
  }

  // ---- the calendar itself --------------------------------------------------
  @Get('collections/property/:id') propertyCollections(
    @Council() c: string, @Param('id') id: string, @Query('from') from?: string, @Query('to') to?: string) {
    return this.kerbside.forProperty(c, id, from, to);
  }
  @Get('collections/zone/:id') zoneCollections(
    @Council() c: string, @Param('id') id: string, @Query('from') from?: string, @Query('to') to?: string) {
    return this.kerbside.forZone(c, id, from, to);
  }

  // booking types + custom fields
  @Get('booking-types') types(@Council() c: string, @Query('activeOnly') a?: string) { return this.svc.listTypes(c, { activeOnly: a === '1' || a === 'true' }); }
  /* ---------------------------------------------------------------------------
   * THE WASTE BOOKING-TYPE CATALOGUE IS CONFIGURATION, NOT CASEWORK.
   *
   * A booking type — what a resident may book and the intake it demands — is the schema other people's records are created FROM: change it and
   * every booking in the council — past and future — is affected, along with what
   * residents are offered. That is the same kind of thing `metadata.controller`
   * already gates on `admin.config` (the field designer, lookup sets and grid
   * views), so it is held to the same bar rather than to the `waste.edit` an
   * ordinary officer uses all day to do their casework.
   *
   * The officer keeps everything that IS their job — taking, scheduling, rescheduling, collecting and cancelling bookings — and loses only the
   * ability to redefine the catalogue underneath it. `admin.config` is the role
   * editor's "System configuration" tick, so granting it is one deliberate act by
   * an administrator rather than a side effect of being able to do the work.
   * ------------------------------------------------------------------------- */
  @Post('booking-types') @RequirePermission('admin.config') saveType(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveType(c, u || null, b); }
  @Get('booking-types/:id/fields') typeFields(@Council() c: string, @Param('id') id: string) { return this.svc.typeFields(c, id); }
  @Delete('booking-types/:id') @RequirePermission('admin.config') deleteType(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteType(c, u || null, id); }

  // entitlement + slots
  @Get('entitlement') entitlement(@Council() c: string, @Query('typeId') typeId: string, @Query('propertyId') propertyId?: string, @Query('at') at?: string) { return this.svc.entitlement(c, typeId, propertyId, at); }
  @Get('slots') slots(@Council() c: string, @Query('typeId') typeId?: string, @Query('from') from?: string, @Query('to') to?: string, @Query('upcomingOnly') up?: string) { return this.svc.listSlots(c, { typeId, from, to, upcomingOnly: up === '1' || up === 'true' }); }
  @Post('slots') saveSlot(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveSlot(c, u || null, b); }
  @Delete('slots/:id') deleteSlot(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteSlot(c, u || null, id); }

  // Configurable capacity (annual parameters) + booking calendar
  @Get('year-config') yearConfigs(@Council() c: string) { return this.svc.yearConfigs(c); }
  @Post('year-config') saveYearConfig(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveYearConfig(c, u || null, b || {}); }
  @Post('year-config/add') addYear(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.addYear(c, u || null, b?.year); }
  // `excludeBookingId` is the booking being edited: leaving it out of the day's
  // tally stops its own (full) day showing as unavailable to the officer moving it.
  @Get('calendar') calendar(@Council() c: string, @Query('from') from?: string, @Query('to') to?: string, @Query('excludeBookingId') ex?: string) { return this.svc.calendar(c, { from, to, excludeBookingId: ex || null }); }
  @Get('day-capacity') dayCapacity(@Council() c: string, @Query('date') date: string) { return this.svc.dayCapacity(c, date); }
  // Every day in a window with a bookable/why-not verdict — the same verdict
  // saveBooking applies, so a caller that offers only bookable days is never refused.
  @Get('bookable-days') bookableDays(@Council() c: string, @Query('from') from?: string, @Query('to') to?: string, @Query('leadDays') lead?: string, @Query('excludeBookingId') ex?: string) {
    return this.svc.bookableDays(c, { from, to, leadDays: lead == null || lead === '' ? null : Number(lead), excludeBookingId: ex || null });
  }
  @Get('settings') settings(@Council() c: string) { return this.svc.settings(c); }
  @Post('settings') saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveSettings(c, u || null, b || {}); }

  // Today's collections + navigation plan
  @Get('collections') collections(@Council() c: string, @Query('date') date?: string) { return this.svc.collections(c, { date }); }
  @Get('collections/upcoming') upcoming(@Council() c: string) { return this.svc.upcomingCollections(c); }
  @Get('navigation-plan') navigationPlan(@Council() c: string, @Query('date') date?: string) { return this.svc.navigationPlan(c, { date }); }
  @Post('collections/complete') bulkComplete(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.bulkComplete(c, u || null, b?.ids || []); }

  // AI intake + disposal guide
  @Post('ai/interpret') interpret(@Council() c: string, @Body() b: any) { return this.svc.interpret(c, b || {}); }
  @Get('guide') guide(@Council() c: string, @Query('q') q?: string) { return this.svc.listGuide(c, q); }
  @Post('guide') saveGuide(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveGuide(c, u || null, b); }
  @Delete('guide/:id') deleteGuide(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteGuide(c, u || null, id); }

  // bookings
  @Get('bookings') bookings(@Council() c: string, @Query('status') status?: string, @Query('scope') scope?: string, @Query('customerId') customerId?: string, @Query('propertyId') propertyId?: string) {
    return this.svc.listBookings(c, { status, scope, customerId, propertyId });
  }
  /* How many waste bookings the same filters really match, and the fees raised
     across all of them. The register above returns the 500 most recently created
     and the grid filters THOSE in the browser, so on the highest-volume booking
     register in the product a resident ringing about last quarter's collection
     could not be found. Separate endpoint, called once per screen open, so the
     hot register read is unchanged; see common/register-cap.ts.
     DECLARED BEFORE 'bookings/:id', which would otherwise swallow "count" as an
     id and answer this with a 404 about a booking nobody asked for. */
  @Get('bookings/count') bookingsCount(@Council() c: string, @Query('status') status?: string, @Query('scope') scope?: string, @Query('customerId') customerId?: string, @Query('propertyId') propertyId?: string) {
    return this.svc.bookingsCount(c, { status, scope, customerId, propertyId });
  }
  @Get('bookings/:id') booking(@Council() c: string, @Param('id') id: string) { return this.svc.getBooking(c, id); }
  @Post('bookings') saveBooking(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveBooking(c, u || null, b); }
  @Post('bookings/:id/schedule') schedule(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.schedule(c, u || null, id, b || {}); }
  @Post('bookings/:id/reschedule') reschedule(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.reschedule(c, u || null, id, b || {}); }
  @Post('bookings/:id/collect') collect(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.collect(c, u || null, id); }
  @Post('bookings/:id/cancel') cancel(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.cancel(c, u || null, id, b || {}); }

  // activity trail, comments & communications
  @Get('bookings/:id/history') history(@Council() c: string, @Param('id') id: string) { return this.svc.bookingHistory(c, id); }
  @Post('bookings/:id/comment') comment(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addComment(c, u || null, id, b || {}); }
  @Get('bookings/:id/communications') comms(@Council() c: string, @Param('id') id: string) { return this.svc.listCommunications(c, id); }
  @Post('bookings/:id/communications') addComm(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addCommunication(c, u || null, id, b || {}); }

  // photos / attachments
  @Get('bookings/:id/attachments') attachments(@Council() c: string, @Param('id') id: string) { return this.svc.listAttachments(c, id); }
  @Post('bookings/:id/attachments') addAttachment(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addAttachment(c, u || null, id, b); }
  /**
   * A booking's photo or document, for the staff gallery.
   *
   * The three headers are unchanged, byte for byte. `inline` stays because the
   * staff booking screen renders these in an `<img>` and an `attachment`
   * disposition would make every thumbnail a download instead; the five minutes of
   * private caching stays for the same reason it was added, which is that a
   * gallery re-requests every image as the officer scrolls.
   *
   * What has changed is that the bytes are no longer read into memory first. A
   * kerbside photo is a phone photograph, three or four megabytes of it, and a
   * council-wide clean-up week is a lot of those at once; on the share or in the
   * bucket it is now piped, and in a `bytea` or an encrypted envelope it is
   * buffered under one bound. See `AttachmentStorageService.openStored`.
   */
  @Get('attachments/:id') async attachment(@Council() c: string, @Param('id') id: string, @Res() res: Response) {
    const a = await this.svc.openAttachment(c, id);
    const headers = {
      'Content-Type': a.contentType,
      'Content-Disposition': `inline; filename="${encodeURIComponent(a.filename)}"`,
      'Cache-Control': 'private, max-age=300',
    };
    const body = await a.body();
    if (body.kind === 'stream') {
      // The store's own length, never the row's remembered `byteSize` — a wrong
      // Content-Length is worse than no Content-Length.
      await sendFileStream(res, headers, body.stream, `waste attachment ${id}`, body.size);
      return;
    }
    res.set(headers);
    res.send(body.data);
  }

  // iWasteless noticeboard
  @Get('noticeboard') noticeboard(@Council() c: string, @Query('status') status?: string) { return this.svc.noticeboard(c, { status }); }
  @Post('noticeboard/:id/claim') claim(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.claimNotice(c, u || null, id, b || {}); }
  @Post('noticeboard/:id/withdraw') withdraw(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.withdrawNotice(c, u || null, id); }

  @Get('summary') summary(@Council() c: string) { return this.svc.summary(c); }
  @Get('dashboard') dashboard(@Council() c: string, @Query() q: any) { return this.svc.dashboard(c, q || {}); }
}
