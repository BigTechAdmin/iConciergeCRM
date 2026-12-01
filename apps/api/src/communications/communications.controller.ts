import { Body, Controller, Delete, ForbiddenException, Get, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CurrentUser, hasPermission } from '../auth/auth.decorators';
import { inertFileHeaders } from '../common/upload-types';
import { CommunicationsService } from './communications.service';
import { SentMessageService } from './sent-message.service';

/* =============================================================================
 * Communications. A shared timeline, and therefore a route with no single module
 * of its own.
 *
 * `property.communication` is one polymorphic table keyed by
 * (entity_code, record_id), and it is written by SEVERAL modules. A single fixed
 * `@PermModule` would lock one of them out, so each request is gated by the
 * permission module of the ENTITY it concerns.
 *
 * ========================= WHY THIS MAP FAILS CLOSED =========================
 *
 * It used to end `return ENTITY_MODULE[entity] || 'customers';`. An entity code
 * this file had never heard of was therefore readable, writable and DELETABLE by
 * anybody holding `customers.view` / `customers.edit`, and the customers module
 * had no business in it whatever.
 *
 * That was not hypothetical, and the delete route is where it bit. `remove` asks
 * the SERVICE which entity a row belongs to and gates on that, which is right.
 * But `property.communication` holds far more than the two codes this timeline
 * serves. Every one of these is written into it by another module today:
 *
 *     service_request        servicerequests/sr.service.ts
 *     da_application         planning/planning.service.ts
 *     waste_booking          waste/waste.service.ts
 *     community_contact      community/community.service.ts
 *     community_organisation community/community.service.ts
 *     engagement_participant community/community.service.ts
 *
 * With a `|| 'customers'` default, an officer holding `customers.edit` and
 * nothing else could DELETE a community engagement participant's contact note or
 * a development application's correspondence row: a record of what the council
 * said to somebody, gone, from a module that does not own it and on a screen that
 * never offered it. Reading was the same shape of wrong and simply had less to
 * disclose, because the two codes that reach the list are governed by their
 * module permission alone.
 *
 * So an entity code with no entry here is REFUSED, which is the direction
 * `/api/attachments` has always failed: `entityAccess()` returns null for an
 * unmapped code and the route answers 403, precisely so that a new entity cannot
 * be wired up without somebody making an access decision about it. A default is
 * not a decision. It is the absence of one, wearing the clothes of a decision
 * that happens to name a real module.
 *
 * ---- Why the entries carry a REASON ----------------------------------------
 *
 * Copied from `ENTITY_ACCESS` in attachments/attachments.controller.ts, which was
 * rebuilt to hold, per entity, the owning module and a written reason, so that
 * "the module permission is the whole rule here" is a decision somebody wrote
 * down rather than a blank. The same argument applies to the same table's
 * timeline: the three codes below are governed by their module's permission
 * BECAUSE those modules have no record-level read rule, and that is a fact about
 * each module that a later reader has to be able to check rather than infer from
 * a map with nothing in it but a module name.
 * ===========================================================================*/

type EntityTimeline = {
  /** `<module>.view` to read this timeline, `<module>.edit` to write it. */
  module: string;
  /** Why that module's permission is the whole of the rule for this entity. */
  reason: string;
};

const ENTITY_MODULE: Record<string, EntityTimeline> = {
  /* A customer's own timeline, and the one `logOutboundEmail` writes into. The
   * customers module has no record-level read rule to ask: `customers.view`
   * alone opens GET /api/customers/:id, so the timeline beside it is exactly as
   * strong as the record it hangs off, which is the property this map has to
   * hold. (The sharper rule in that module gates SETTING `is_councillor` on a
   * customer, a write to a flag, not a read of one.) */
  customer: { module: 'customers', reason: 'customers.view alone opens the customer record this timeline hangs off; there is no record-level read rule in that module to ask.' },

  /* A property file's timeline. `property.view` alone opens
   * GET /api/properties/:id and nothing in the module restricts one property
   * against another; the rating record is public in NSW to the extent the rate
   * book is. */
  property: { module: 'property', reason: 'property.view alone opens the property record; nothing in the module restricts one property against another.' },

  /* A service request's timeline. Written by sr.service.ts and read back on the
   * request's own screen; the list and create paths of this controller do not
   * serve it today (CommunicationsService.ENTITIES is customer and property), so
   * what this entry actually governs is the DELETE of a row somebody else wrote.
   * It is the requests module's business either way, and naming it here is what
   * stops that delete falling to the customers module.
   *
   * A service request is de-identified for RESIDENTS (SrService has the
   * corroborated-request rules) and never for staff, which is a different axis
   * from this one: no portal route reaches this controller at all. */
  service_request: { module: 'requests', reason: 'requests.view alone opens the service request; the resident de-identification rules are a portal concern and no portal route reaches this controller.' },
};

/* ---------------------------------------------------------------------------
 * THE CODES DELIBERATELY NOT HERE, so the omission is a decision and not a gap
 * somebody has to notice.
 *
 * `da_application`, `waste_booking`, `community_contact`,
 * `community_organisation` and `engagement_participant` rows exist in
 * `property.communication` and are read and written by the modules that own
 * them, on their own screens, under their own permissions. None of them is
 * served by this route: no screen asks this controller for one, and
 * `CommunicationsService` refuses them on the list and create paths already.
 *
 * Adding one here is a small change and a real decision: it would mean this
 * generic route may delete that module's timeline rows on that module's `.edit`,
 * so the question to answer first is whether the owning module has a
 * record-level rule that `<module>.edit` does not already carry. Governance does
 * (property.gov_report_may_read); the five above do not, today.
 * ------------------------------------------------------------------------- */
const NOT_SERVED_HERE = ['da_application', 'waste_booking', 'community_contact',
                         'community_organisation', 'engagement_participant'];

/** The owning module, or null to refuse. Never a default. */
function moduleFor(entity: string): string | null {
  const k = String(entity ?? '').trim().toLowerCase();
  return ENTITY_MODULE[k]?.module ?? null;
}

@Controller('api/communications')
export class CommunicationsController {
  constructor(
    private readonly svc: CommunicationsService,
    private readonly sent: SentMessageService,
  ) {}

  private assert(user: any, entity: string, write: boolean) {
    const mod = moduleFor(entity);
    if (!mod) {
      /* A REFUSAL THAT SAYS WHICH QUESTION WAS NOT ANSWERED.
       *
       * An officer who reaches this holds a real permission and has just been
       * told no, and the conclusion they will otherwise draw is that the notes
       * panel is broken. So it says what this route serves, says that the other
       * timelines live on their own screens, and says plainly that the refusal is
       * about the KIND of record rather than about them: there is no access
       * decision recorded for this entity code, and this route refuses rather
       * than guessing one out of a module name. */
      const code = String(entity ?? '').trim().toLowerCase();
      const named = NOT_SERVED_HERE.includes(code);
      throw new ForbiddenException(
        `This notes and communications timeline is not available for this kind of record${code ? ` (${code})` : ''}. `
        + 'It serves the customer and property timelines, and a service request\'s. '
        + (named
          ? 'This kind of record keeps its own timeline on its own screen, under its own module\'s permission, and this route does not reach it. '
          : 'No access decision has been recorded for this kind of record, so the request is refused rather than answered under whichever module happens to be the default. ')
        + 'This is not about your permissions. If this timeline should be available here, it needs an entry in '
        + 'ENTITY_MODULE in the communications controller, naming the module whose permission governs it.');
    }
    const required = `${mod}.${write ? 'edit' : 'view'}`;
    if (!hasPermission(user?.permissions, required)) {
      throw new ForbiddenException(`You don't have permission to do this (${required} required)`);
    }
  }

  @Get()
  list(@Council() c: string, @CurrentUser() user: any, @Query('entity') entity: string, @Query('id') id: string) {
    this.assert(user, entity, false);
    /* THE READER GOES DOWN WITH THE QUERY, and this is the second gate rather
       than a repeat of the first. `assert` answers "may you open this timeline";
       the service answers "and may you read the WORDS of each entry on it",
       which is not the same question since a notice marked under
       notifications/message-sensitivity.ts carries a resident's financial
       circumstances in its body while the fact that the council wrote to them is
       ordinary. See communications/body-marking.ts. */
    return this.svc.list(c, entity, id, user);
  }

  @Post()
  create(@Council() c: string, @CurrentUser() user: any, @ActingUser() u: string | null, @Body() body: any) {
    this.assert(user, String(body?.entityCode || ''), true);
    return this.svc.create(c, u || null, body);
  }

  /* ===========================================================================
   * THE SENT COPY.
   *
   * Both routes below are gated by `assert` on the OWNING ROW's entity, exactly
   * like the delete below them and for a stronger version of the same reason. A
   * stored email body is the most disclosing thing on this timeline: it carries
   * the resident's name, their address, what they asked about and what the
   * council told them, in full sentences. So the permission that opens it has to
   * be the permission of the module that owns the record — and a code with no
   * entry in ENTITY_MODULE is REFUSED here for free, because these routes ask the
   * same question the list and the delete ask. There is no separate map to keep in
   * step and no place for a catch-all default to reappear.
   *
   * There is deliberately NO resident-facing route. Nothing in
   * apps/api/src/portal reaches this controller; a resident's own correspondence
   * in their own app would be a new decision about what they may re-read and a
   * new surface to scope to `customer_id`, and nobody asked for it. That is also
   * why the marking below takes nothing away from the resident: they read the
   * decision in full through their own inbox, on their own customer_id.
   *
   * ---- AND THE MODULE PERMISSION IS NOT ALWAYS THE WHOLE RULE ---------------
   *
   * `assert` opens the timeline. It does not decide whether every entry ON that
   * timeline may be READ, and for one kind of entry it must not: the body of a
   * rates hardship decision notice is the household's financial circumstances in
   * the officer's own words, and both delivery channels write that sentence into
   * `property.communication.body`. `customers.view` carries no rates permission,
   * so the same disclosure `rates.hardship_read` governs in the rates module, and
   * that migration 0278 closed on the notice register, was open here.
   *
   * So the reader is passed down to the service and the SERVICE withholds the
   * wording of a marked entry — the words, and nothing else about it. The
   * reasoning, and why the marking lives where it does, is in
   * communications/body-marking.ts. This map is unchanged by it: which module's
   * permission opens which timeline is still the whole of the question this file
   * answers.
   * ========================================================================= */

  /** The message as the resident received it, with its delivery outcome. */
  @Get(':id/message')
  async message(@Council() c: string, @CurrentUser() user: any, @Param('id') id: string) {
    this.assert(user, await this.svc.entityOf(c, id), false);
    return this.sent.forCommunication(c, id, user);
  }

  /**
   * One attachment of that message, as a download.
   *
   * `inertFileHeaders` — the same five headers the uploaded-file route has always
   * set, from the same one definition of them. `Content-Disposition: attachment`
   * so the browser saves it rather than making it a page at this origin,
   * `nosniff` so a mislabelled file is not re-identified as something
   * executable, and a CSP of `default-src 'none'; sandbox` on the response
   * itself, because the application's own policy does not travel with a `blob:`
   * navigation and that is exactly how a staff app opens a file.
   *
   * These bytes are the council's own generated statement or certificate rather
   * than something a resident uploaded, which is safer — but a database column is
   * not a promise, and an attachment archived by a future sender could be
   * anything at all. The headers cost nothing and they are already written down.
   */
  @Get(':id/message/attachments/:attachmentId')
  async attachment(
    @Council() c: string, @CurrentUser() user: any,
    @Param('id') id: string, @Param('attachmentId') attachmentId: string,
    @Res() res: Response,
  ) {
    this.assert(user, await this.svc.entityOf(c, id), false);
    const a = await this.sent.attachment(c, id, attachmentId, user);
    res.set(inertFileHeaders(a.contentType, a.filename));
    res.send(a.content);
  }

  @Delete(':id')
  async remove(@Council() c: string, @CurrentUser() user: any, @ActingUser() u: string | null, @Param('id') id: string) {
    /* The OWNING ROW's entity, not one the caller sends. A row that does not
     * exist resolves to an empty entity code, which has no entry and is
     * therefore refused, which is the same answer an unmapped kind of record gets, and
     * the right one: this route will not delete a row it cannot say who owns. */
    this.assert(user, await this.svc.entityOf(c, id), true);
    return this.svc.remove(c, u || null, id);
  }
}
