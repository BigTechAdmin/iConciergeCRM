import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission, Public, CurrentUser } from '../auth/auth.decorators';
import { RateLimit } from '../common/rate-limit.guard';
import { CommunityService } from './community.service';
import { EventManagementService } from './event-management.service';

/**
 * CommunityController — Community & Stakeholder Engagement CRM API.
 *
 * Gated `@PermModule('community')`: reads need community.view, writes
 * community.edit, deletes community.delete.
 *
 * ---------------------------------------------------------------------------
 * THE FINER PERMISSIONS, AND WHY view/edit WERE NOT ENOUGH
 *
 * The module used to be one pair of permissions, which said that reading the
 * dashboard and emailing every stakeholder in the local government area were the
 * same kind of act. Three of the things this module now does are not:
 *
 *   community.attendees  READ AND MANAGE AN ATTENDEE LIST. An attendee list is a
 *                        page of names, organisations, email addresses and phone
 *                        numbers. Somebody who needs to see the events calendar
 *                        does not automatically need that.
 *   community.send       SEND. Invitations, attendee notifications and the
 *                        "please review your details" prompt. Modelled on
 *                        `notifications.send`, and for the same reason: there is
 *                        no un-send, and the number of people on the other end
 *                        of the button can be four figures.
 *   community.export     TAKE AN ATTENDEE LIST OUT OF THE SYSTEM as a file. Also
 *                        requires community.attendees — a permission to export
 *                        something you may not read is not a permission anybody
 *                        meant to grant, and the guard only ever checks one.
 *
 * A module Administrator (`community.*`) still holds all of them through the
 * wildcard, and the staff app asks GET /my-access which of them it actually has
 * so it can hide the buttons the API would refuse.
 */
@PermModule('community')
@Controller('api/community')
export class CommunityController {
  constructor(
    private readonly svc: CommunityService,
    private readonly evt: EventManagementService,
  ) {}

  // ---- What may this officer do? -------------------------------------------
  // The client asks rather than working it out from a copy of the rules; see
  // EventManagementService.myAccess.
  @Get('my-access') myAccess(@CurrentUser() u: any) { return this.evt.myAccess(u?.permissions); }

  // settings
  @Get('settings') settings(@Council() c: string) { return this.svc.getSettings(c); }
  @Post('settings') saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveSettings(c, u || null, b); }

  // dashboard
  @Get('dashboard') dashboard(@Council() c: string) { return this.svc.dashboard(c); }

  // segments
  @Get('segments') segments(@Council() c: string, @ActingUser() u: string | null) { return this.svc.listSegments(c, u || null); }
  @Post('segments') saveSegment(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveSegment(c, u || null, b); }
  @Delete('segments/:id') deleteSegment(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteSegment(c, u || null, id); }

  // organisations
  @Get('organisations') orgs(@Council() c: string, @Query('q') q?: string, @Query('orgType') orgType?: string, @Query('inLga') inLga?: string) {
    return this.svc.listOrganisations(c, { q, orgType, inLga: inLga == null ? undefined : (inLga === '1' || inLga === 'true') });
  }
  @Get('organisations/:id') org(@Council() c: string, @Param('id') id: string) { return this.svc.getOrganisation(c, id); }
  @Post('organisations') saveOrg(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveOrganisation(c, u || null, b); }
  @Delete('organisations/:id') deleteOrg(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteOrganisation(c, u || null, id); }

  // contacts
  // `community.attendees` is what gates a named individual's own email and mobile.
  // Without it the register still lists everyone — names, organisations, roles,
  // segments — with the personal contact routes masked. See maskPersonRow.
  @Post('contacts/search') searchContacts(@Council() c: string, @CurrentUser() u: any, @Body() b: any) {
    return this.svc.listContacts(c, b || {}, { mask: !EventManagementService.holds(u?.permissions, 'community.attendees') });
  }
  /* How many contacts the same filters really match. The register above returns
     500 and the grid filtered THOSE in the browser, and a council's community
     contact directory - every named person at every school, club, chamber, agency
     and business it deals with - does not stay under five hundred. So an officer
     looking up a club in the far half of the alphabet was told the council does
     not know them. Separate endpoint, called once per screen open, so the register
     read is unchanged; see common/register-cap.ts.
     A POST like the search it counts, taking the same body, so the two cannot be
     given different filters by a caller building one URL and one body. Gated
     exactly as the search is: it returns a number and no contact detail, and the
     masking that hides an individual's email and mobile is irrelevant to a count
     of how many rows matched. */
  @Post('contacts/search/count') searchContactsCount(@Council() c: string, @Body() b: any) {
    return this.svc.contactsCount(c, b || {});
  }
  @Get('contacts') contacts(@Council() c: string, @CurrentUser() u: any, @Query('q') q?: string, @Query('organisationId') organisationId?: string, @Query('needsUpdate') needsUpdate?: string) {
    return this.svc.listContacts(c, { q, organisationId, needsUpdate: needsUpdate === '1' || needsUpdate === 'true' },
      { mask: !EventManagementService.holds(u?.permissions, 'community.attendees') });
  }
  @Get('contacts/:id') contact(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string) {
    return this.svc.getContact(c, id, { mask: !EventManagementService.holds(u?.permissions, 'community.attendees') });
  }
  @Post('contacts') saveContact(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveContact(c, u || null, b); }
  @Delete('contacts/:id') deleteContact(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteContact(c, u || null, id); }
  @Post('contacts/:id/verify') verify(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.markVerified(c, u || null, id); }
  @Post('contacts/bulk-tag') bulkTag(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.bulkTag(c, u || null, b || {}); }
  @Post('import') importContacts(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.importContacts(c, u || null, b?.rows || []); }

  // grant history
  @Post('grants') saveGrant(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveGrant(c, u || null, b); }
  @Delete('grants/:id') deleteGrant(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteGrant(c, u || null, id); }

  // audience preview (shared by campaigns + reminders)
  @Post('audience/preview') preview(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.previewAudience(c, b?.audience || {}, b?.channel || 'email', u || null); }

  // campaigns
  @Get('campaigns') campaigns(@Council() c: string, @ActingUser() u: string | null) { return this.svc.listCampaigns(c, u || null); }
  @Get('campaigns/:id') campaign(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.getCampaign(c, id, u || null); }
  @Post('campaigns') saveCampaign(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveCampaign(c, u || null, b); }
  @Post('campaigns/:id/send') sendCampaign(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.sendCampaign(c, u || null, id); }
  @Delete('campaigns/:id') deleteCampaign(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteCampaign(c, u || null, id); }

  // reminders
  @Get('reminders') reminders(@Council() c: string) { return this.svc.listReminders(c); }
  @Post('reminders') saveReminder(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveReminder(c, u || null, b); }
  @Post('reminders/:id/run') runReminder(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.runReminder(c, u || null, id); }
  @Delete('reminders/:id') deleteReminder(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteReminder(c, u || null, id); }

  // events calendar
  @Get('events') events(@Council() c: string, @Query('from') from?: string, @Query('to') to?: string, @Query('category') category?: string, @Query('status') status?: string) {
    return this.svc.listEvents(c, { from, to, category, status });
  }
  @Get('events/:id') event(@Council() c: string, @Param('id') id: string) { return this.svc.getEvent(c, id); }
  @Post('events') saveEvent(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveEvent(c, u || null, b); }
  @Post('events/:id/status') setEventStatus(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setEventStatus(c, u || null, id, b?.status); }
  @Delete('events/:id') deleteEvent(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteEvent(c, u || null, id); }
  // event reminders (reuse the reminder run/delete endpoints above to send/remove)
  @Post('events/:id/reminders') saveEventReminder(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.saveEventReminder(c, u || null, id, b); }

  // ==========================================================================
  //  EVENT TYPES — the council-configurable catalogue
  // ==========================================================================
  @Get('event-types') eventTypes(@Council() c: string, @Query('activeOnly') a?: string) {
    return this.evt.listEventTypes(c, { activeOnly: a === '1' || a === 'true' });
  }
  /* ---------------------------------------------------------------------------
   * THE EVENT-TYPE CATALOGUE IS CONFIGURATION, NOT CASEWORK.
   *
   * The event-type catalogue is the schema other people's records are created FROM: change it and
   * every event in the council — past and future — is affected, along with what
   * residents are offered. That is the same kind of thing `metadata.controller`
   * already gates on `admin.config` (the field designer, lookup sets and grid
   * views), so it is held to the same bar rather than to the `community.edit` an
   * ordinary officer uses all day to do their casework.
   *
   * The officer keeps everything that IS their job — creating and running events, and managing attendees — and loses only the
   * ability to redefine the catalogue underneath it. `admin.config` is the role
   * editor's "System configuration" tick, so granting it is one deliberate act by
   * an administrator rather than a side effect of being able to do the work.
   * ------------------------------------------------------------------------- */
  @Post('event-types') @RequirePermission('admin.config') saveEventType(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.evt.saveEventType(c, u || null, b);
  }
  @Delete('event-types/:id') @RequirePermission('admin.config') deleteEventType(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.evt.deleteEventType(c, u || null, id);
  }

  // ==========================================================================
  //  EVENT SEARCH — POST because the filter is a structured object, exactly as
  //  contacts/search already is. Still a read, so it is gated on the read
  //  permission rather than the .edit the verb would otherwise derive.
  // ==========================================================================
  @RequirePermission('community.view')
  @Post('events/search') searchEvents(@Council() c: string, @Body() b: any) { return this.evt.searchEvents(c, b || {}); }

  // ==========================================================================
  //  ATTENDEES — personal information, so its own permission
  // ==========================================================================
  @RequirePermission('community.attendees')
  @Get('events/:id/attendees') attendees(@Council() c: string, @Param('id') id: string) {
    return this.evt.listAttendees(c, id);
  }
  @RequirePermission('community.attendees')
  @Post('events/:id/attendees') addAttendees(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.evt.addAttendees(c, u || null, id, b || {});
  }
  @RequirePermission('community.attendees')
  @Patch('events/:id/attendees/:attendeeId') updateAttendee(@Council() c: string, @ActingUser() u: string | null,
    @Param('id') id: string, @Param('attendeeId') aid: string, @Body() b: any) {
    return this.evt.updateAttendee(c, u || null, id, aid, b || {});
  }
  @RequirePermission('community.attendees')
  @Delete('events/:id/attendees/:attendeeId') removeAttendee(@Council() c: string, @ActingUser() u: string | null,
    @Param('id') id: string, @Param('attendeeId') aid: string) {
    return this.evt.removeAttendee(c, u || null, id, aid);
  }
  /** Somebody phoned. Recording an RSVP is managing the list, not sending. */
  @RequirePermission('community.attendees')
  @Post('events/:id/attendees/:attendeeId/rsvp') recordRsvp(@Council() c: string, @ActingUser() u: string | null,
    @Param('id') id: string, @Param('attendeeId') aid: string, @Body() b: any) {
    return this.evt.setRsvp(c, u || null, id, aid, b || {});
  }
  /** The picker behind "add someone": contacts, residents and organisations. */
  @RequirePermission('community.attendees')
  @Get('attendee-search') attendeeSearch(@Council() c: string, @Query('q') q: string, @Query('eventId') eventId?: string) {
    return this.evt.attendeeSearch(c, q, eventId);
  }
  /** The send log for one event — who was contacted, where, and what happened. */
  @RequirePermission('community.attendees')
  @Get('events/:id/messages') eventMessages(@Council() c: string, @Param('id') id: string) {
    return this.evt.listMessages(c, id);
  }
  /* How many rows that send log really holds. Bounded by one event, and not
     therefore harmless: a public meeting with three thousand invitations plus two
     reminder batches is nine thousand rows. Failed and skipped come first, so the
     cap is ordinarily invisible — what it costs is the ability to answer "was this
     person definitely emailed?" about somebody in the far half of a large list.
     Same `community.attendees` gate as the log it counts: it names no attendee, but
     a number about who was contacted belongs behind the same door as the list.
     See common/register-cap.ts. */
  @RequirePermission('community.attendees')
  @Get('events/:id/messages/count') eventMessagesCount(@Council() c: string, @Param('id') id: string) {
    return this.evt.messagesCount(c, id);
  }
  /** Who has taken this list out of the system before. */
  @RequirePermission('community.attendees')
  @Get('events/:id/exports') eventExports(@Council() c: string, @Param('id') id: string) {
    return this.evt.listExports(c, id);
  }

  /**
   * The export itself needs BOTH permissions. The guard checks one, so the
   * second is checked here — a role that could export a list it is not allowed
   * to open would be a hole shaped exactly like the feature.
   */
  @RequirePermission('community.export')
  @Get('events/:id/attendees-export') exportAttendees(@Council() c: string, @ActingUser() u: string | null,
    @CurrentUser() who: any, @Param('id') id: string) {
    EventManagementService.assertHolds(who?.permissions, 'community.attendees');
    return this.evt.exportAttendees(c, u || null, id);
  }

  // ==========================================================================
  //  INVITATIONS AND ATTENDEE NOTIFICATIONS — sending is its own permission
  // ==========================================================================
  @RequirePermission('community.send')
  @Post('events/:id/invite') invite(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.evt.invite(c, u || null, id, b || {});
  }
  @RequirePermission('community.send')
  @Post('events/:id/notify') notifyAttendees(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.evt.notifyAttendees(c, u || null, id, b || {});
  }

  // ==========================================================================
  //  INFORMATION UPDATE REMINDERS
  // ==========================================================================
  /** Who is overdue for a details refresh — individuals AND organisations. It
   *  is a list of people and their email addresses, so it sits behind the
   *  attendee/register permission rather than plain module read. */
  @RequirePermission('community.attendees')
  @Get('stale-register') staleRegister(@Council() c: string) { return this.evt.staleRegister(c); }
  @Post('organisations/:id/verify') verifyOrg(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.evt.markOrganisationVerified(c, u || null, id);
  }
  /** Send the prompt now. It reaches people, so it needs community.send.
   *  NOT under `reminders/…`: `POST reminders/:id/run` is declared above and
   *  Express matches in declaration order, so `reminders/update-details/run`
   *  would be swallowed by it with :id = 'update-details'. */
  @RequirePermission('community.send')
  @Post('update-details/run') runUpdateReminders(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.evt.sendUpdateReminders(c, u || null, b || {});
  }

  // ==========================================================================
  //  RSVP BY LINK — PUBLIC, and the only public surface this controller has
  // ==========================================================================
  /**
   * No login, deliberately. An invitee is typically a business owner or a
   * committee chair with no portal account at all, so requiring a sign-in would
   * not secure the RSVP, it would delete the feature.
   *
   * The token is a signed, expiring, single-purpose ticket carrying the council
   * code (there is no X-Council-Code header on a link opened from an email), and
   * everything it asserts is re-checked against the database inside — the ticket
   * is identity, never authority.
   *
   * Rate limited by IP: this is an unauthenticated endpoint whose argument is a
   * signature, and an unthrottled one is an offer to try signatures until one
   * works. 30 a minute is far more than a person clicking a link in an email and
   * far less than anything useful to a guesser.
   */
  @Public() @RateLimit({ limit: 30, windowMs: 60_000 })
  @Get('rsvp/:token') rsvpView(@Param('token') token: string) { return this.evt.rsvpView(token); }

  @Public() @RateLimit({ limit: 20, windowMs: 60_000 })
  @Post('rsvp/:token') rsvpRespond(@Param('token') token: string, @Body() b: any) { return this.evt.rsvpRespond(token, b || {}); }

  // ---- Consultations (Online Community Engagement Hub) ----------------------
  @Get('projects') projects(@Council() c: string, @Query('q') q?: string, @Query('status') status?: string, @Query('public') pub?: string) {
    return this.svc.listProjects(c, { q, status, publicOnly: pub === '1' || pub === 'true' });
  }
  @Get('projects/:id') project(@Council() c: string, @Param('id') id: string) { return this.svc.getProject(c, id); }
  @Post('projects') saveProject(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveProject(c, u || null, b); }
  @Post('projects/:id/status') setStatus(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setProjectStatus(c, u || null, id, b?.status); }
  @Post('projects/:id/view') view(@Council() c: string, @Param('id') id: string) { return this.svc.recordPageview(c, id); }
  @Get('engagement-report') hubReport(@Council() c: string, @Query('from') from?: string, @Query('to') to?: string) { return this.svc.hubReport(c, { from, to }); }
  @Get('projects/:id/report') report(@Council() c: string, @Param('id') id: string, @Query('from') from?: string, @Query('to') to?: string) { return this.svc.projectReport(c, id, { from, to }); }
  @Post('projects/:id/update-email') updateEmail(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.sendProjectUpdate(c, u || null, id, b || {}); }
  @Delete('projects/:id') deleteProject(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteProject(c, u || null, id); }

  // key dates + library
  @Post('key-dates') saveKeyDate(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveKeyDate(c, u || null, b); }
  @Delete('key-dates/:id') deleteKeyDate(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteKeyDate(c, u || null, id); }
  @Post('library') saveLibraryItem(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveLibraryItem(c, u || null, b); }
  @Delete('library/:id') deleteLibraryItem(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteLibraryItem(c, u || null, id); }

  // surveys
  @Post('surveys') saveSurvey(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveSurvey(c, u || null, b); }
  @Delete('surveys/:id') deleteSurvey(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteSurvey(c, u || null, id); }
  @Post('responses') submitResponse(@Council() c: string, @Body() b: any) { return this.svc.submitResponse(c, b); }

  // participants (the public user database)
  /* ======================================================================
   * THE ENGAGEMENT HALF OF THIS MODULE DID NOT HONOUR ITS OWN PERMISSION MODEL.
   *
   * The header of this file sets out the model: `community.attendees` to READ a
   * page of names and email addresses, `community.export` to take one out as a
   * file, and the export additionally requires `community.attendees`, because "a
   * permission to export something you may not read is not a permission anybody
   * meant to grant". The events half enforces exactly that, thirty lines above.
   *
   * These four carried no permission at all, so the guard derived
   * `community.view` from the module - the permission somebody is given in order
   * to look at the events calendar. That let anybody with the calendar read, and
   * DOWNLOAD AS A FILE, every registered "Have Your Say" participant's name,
   * email address, suburb, postcode, gender and age band, and every survey answer
   * joined back to the person who wrote it. Two thousand rows, no export record.
   *
   * These are the same kind of list as an attendee list. They are now gated the
   * same way.
   * ==================================================================== */
  @RequirePermission('community.attendees')
  @Get('participants') participants(@Council() c: string, @Query('q') q?: string, @Query('subscribed') sub?: string) {
    return this.svc.listParticipants(c, { q, subscribed: sub == null ? undefined : (sub === '1' || sub === 'true') });
  }
  /* How many community members there really are, against the newest 2,000 the
     register shows. Carries the SAME `community.attendees` permission as the list
     it counts, and deliberately so: this register is the same kind of list as an
     attendee list, and a number can disclose the existence of records the caller
     is not allowed to read. Declared beside the list rather than anywhere else in
     this file so the two gates are read together and cannot drift.
     See common/register-cap.ts. */
  @RequirePermission('community.attendees')
  @Get('participants/count') participantsCount(@Council() c: string, @Query('q') q?: string, @Query('subscribed') sub?: string) {
    return this.svc.participantsCount(c, { q, subscribed: sub == null ? undefined : (sub === '1' || sub === 'true') });
  }
  @Post('participants/register') register(@Council() c: string, @Body() b: any) { return this.svc.registerParticipant(c, b); }
  @Post('participants') saveParticipant(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveParticipant(c, u || null, b); }
  @Post('participants/:id/subscription') setSub(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setParticipantSubscription(c, u || null, id, b?.subscribed !== false); }
  @Delete('participants/:id') deleteParticipant(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteParticipant(c, u || null, id); }
  @RequirePermission('community.export')
  @Get('participants-export') exportParticipants(@Council() c: string, @CurrentUser() who: any) {
    EventManagementService.assertHolds(who?.permissions, 'community.attendees');
    return this.svc.exportParticipants(c);
  }

  // Reading the submissions themselves. `participants-export` above exports the
  // PEOPLE; these two are what they actually said — a page of one question's
  // written answers, and the whole consultation as a flat table. Without them a
  // consultation that drew hundreds of written submissions showed the newest 50
  // per question and there was no route to the rest.
  @RequirePermission('community.attendees')
  @Get('questions/:id/responses') questionResponses(@Council() c: string, @Param('id') id: string, @Query('limit') limit?: string, @Query('offset') offset?: string) {
    return this.svc.questionResponses(c, id, { limit: Number(limit) || undefined, offset: Number(offset) || undefined });
  }
  @RequirePermission('community.export')
  @Get('projects/:id/responses-export') exportResponses(@Council() c: string, @CurrentUser() who: any, @Param('id') id: string) {
    EventManagementService.assertHolds(who?.permissions, 'community.attendees');
    return this.svc.exportResponses(c, id);
  }

  // comments + moderation
  @Get('comments') comments(@Council() c: string, @Query('projectId') projectId?: string, @Query('status') status?: string) { return this.svc.listComments(c, { projectId, status }); }
  /* How many comments the moderation queue really holds, and how many are still
     waiting on a decision. Pending come first in the list, so at 500 rows the
     queue was showing every comment awaiting moderation and then as many decided
     ones as fitted - which is the right order and the reason the cap was never
     noticed. One contentious consultation passes five hundred comments on its own.
     Separate endpoint, once per screen open; see common/register-cap.ts. */
  @Get('comments/count') commentsCount(@Council() c: string, @Query('projectId') projectId?: string, @Query('status') status?: string) { return this.svc.commentsCount(c, { projectId, status }); }
  @Post('comments') submitComment(@Council() c: string, @Body() b: any) { return this.svc.submitComment(c, b); }
  @Post('comments/:id/moderate') moderate(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.moderateComment(c, u || null, id, b?.status); }

  // subscriptions
  @Post('subscribe') subscribe(@Council() c: string, @Body() b: any) { return this.svc.subscribe(c, b); }
}
