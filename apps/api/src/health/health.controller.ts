import { Body, Controller, Delete, Get, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CurrentUser, PermModule, RequirePermission } from '../auth/auth.decorators';
import { HealthPremisesService } from './health-premises.service';

/**
 * Regulated premises, their inspections, and the rating a council puts on a
 * window. Gated `@PermModule('health')`, its own module switch.
 *
 * =============================================================================
 * THE LADDER PLUS TWO, AND BOTH OF THE TWO ARE SEPARATIONS
 * =============================================================================
 *   health.view / .edit / .delete   DERIVED from @PermModule for every route
 *                                   that is an ordinary read or write: the
 *                                   register, adding a premises, recording an
 *                                   inspection and its findings, issuing and
 *                                   taking back the certificate, linking the
 *                                   order or the penalty notice that followed,
 *                                   raising the re-inspection charge, and
 *                                   taking a review request at the counter.
 *
 *   health.review  DECIDE a review of a score. Separate from .edit because the
 *                  officer who awarded the score must not be the person who
 *                  decides the review of it. The permission is the first half
 *                  of that; the service refuses the inspecting officer BY NAME
 *                  and by user id, which is the half that still works when a
 *                  small council gives one person both permissions.
 *
 *   health.config  The risk classes, the bands and the settings. Separate
 *                  because the band thresholds decide what every rating in the
 *                  area means, and moving one is a decision of the council
 *                  rather than a day's work by an officer.
 *
 * An environmental health officer holds view and edit and can do a full day:
 * inspect, score, issue the certificate, charge the re-inspection, raise the
 * improvement notice in Orders & Notices and take a proprietor's review
 * request over the counter. They cannot decide that review, and they cannot
 * move the line between four stars and three.
 */
@Controller('api/health')
@PermModule('health')
export class HealthController {
  constructor(private readonly svc: HealthPremisesService) {}

  private who(me: any): string | null {
    return me?.displayName || me?.username || null;
  }

  // ---- The register -------------------------------------------------------
  @Get()
  list(@Council() c: string, @Query() q: any) { return this.svc.list(c, q); }

  @Get('summary')
  summary(@Council() c: string) { return this.svc.summary(c); }

  @Get('worklist')
  worklist(@Council() c: string) { return this.svc.worklist(c); }

  /** The figures a Food Regulation Partnership return is built from. Prepared,
   *  never lodged: nothing in this product talks to another agency. */
  @Get('annual-return')
  annualReturn(@Council() c: string, @Query('year') year?: string) { return this.svc.annualReturn(c, year); }

  /** What the council COULD publish, if it chose to. Prepared and not
   *  published: only premises whose proprietor has agreed and that hold a
   *  current certificate, and nothing here reaches outside the council. */
  @Get('published')
  published(@Council() c: string) { return this.svc.publishedList(c); }

  // ---- The settings and the bands ----------------------------------------
  @Get('settings')
  settings(@Council() c: string) { return this.svc.settings(c); }

  @Put('settings') @RequirePermission('health.config')
  saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveSettings(c, u, b);
  }

  // ---- The risk classes ---------------------------------------------------
  // Declared BEFORE `:id`, or `/risk-classes` would be read as a premises id.
  @Get('risk-classes')
  riskClasses(@Council() c: string, @Query() q: any) { return this.svc.riskClasses(c, q); }

  @Post('risk-classes') @RequirePermission('health.config')
  saveRiskClass(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Body() b: any) {
    return this.svc.saveRiskClass(c, u, this.who(me), b);
  }

  // ---- An inspection, addressed by its own id -----------------------------
  @Get('inspections/:id')
  inspection(@Council() c: string, @Param('id') id: string) { return this.svc.inspection(c, id); }

  @Post('inspections/:id/items')
  addItem(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
          @Param('id') id: string, @Body() b: any) {
    return this.svc.addItem(c, u, this.who(me), id, b);
  }

  @Post('inspections/:id/certificate')
  issueCertificate(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
                   @Param('id') id: string) {
    return this.svc.issueCertificate(c, u, this.who(me), id);
  }

  @Delete('inspections/:id/certificate')
  returnCertificate(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
                    @Param('id') id: string) {
    return this.svc.returnCertificate(c, u, this.who(me), id);
  }

  /** The improvement notice or prohibition order that followed, recorded by
   *  its number. Given in Orders & Notices, never from here. */
  @Post('inspections/:id/order')
  linkOrder(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
            @Param('id') id: string, @Body() b: any) {
    return this.svc.linkOrder(c, u, this.who(me), id, b);
  }

  /** The penalty notice that followed. Issued in Penalty Notices. */
  @Post('inspections/:id/penalty-notice')
  linkNotice(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
             @Param('id') id: string, @Body() b: any) {
    return this.svc.linkNotice(c, u, this.who(me), id, b);
  }

  @Post('inspections/:id/charge')
  chargeInspection(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
                   @Param('id') id: string, @Body() b: any) {
    return this.svc.chargeInspection(c, u, this.who(me), id, b);
  }

  /** A review request taken at the counter or over the phone. An officer may
   *  record one; deciding it is health.review and a different person. */
  @Post('inspections/:id/review')
  requestReview(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
                @Param('id') id: string, @Body() b: any) {
    return this.svc.requestReview(c, u, this.who(me), id, b);
  }

  // ---- A finding, addressed by its own id ---------------------------------
  @Delete('items/:id')
  removeItem(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
             @Param('id') id: string) {
    return this.svc.removeItem(c, u, this.who(me), id);
  }

  /** Marking a finding as put right. It deliberately does NOT change the
   *  score: the score records what the officer found on the day, and a
   *  proprietor who fixes it earns a better score at the NEXT inspection
   *  rather than a quiet edit to the last one. */
  @Post('items/:id/rectify')
  rectifyItem(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
              @Param('id') id: string, @Body() b: any) {
    return this.svc.rectifyItem(c, u, this.who(me), id, b);
  }

  // ---- A review, addressed by its own id ---------------------------------
  @Post('reviews/:id/decide') @RequirePermission('health.review')
  decideReview(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
               @Param('id') id: string, @Body() b: any) {
    return this.svc.decideReview(c, u, this.who(me), id, b);
  }

  @Get('for-property/:propertyId')
  forProperty(@Council() c: string, @Param('propertyId') p: string) { return this.svc.forProperty(c, p); }

  // ---- One premises -------------------------------------------------------
  @Post()
  create(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Body() b: any) {
    return this.svc.create(c, u, this.who(me), b);
  }

  /* A bare `:id` GET is last among the reads, and every write below names its
     own sub-path, so nothing here can swallow a word like "settings". */
  @Get(':id')
  get(@Council() c: string, @Param('id') id: string) { return this.svc.get(c, id); }

  @Put(':id')
  update(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
         @Param('id') id: string, @Body() b: any) {
    return this.svc.update(c, u, this.who(me), id, b);
  }

  @Post(':id/inspections')
  inspect(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
          @Param('id') id: string, @Body() b: any) {
    return this.svc.inspect(c, u, this.who(me), id, b);
  }

  /** The charge for a rating review inspection, which the proprietor pays
   *  BEFORE the visit and which buys a re-score rather than a better one. */
  @Post(':id/rating-review-charge')
  chargeRatingReview(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any,
                     @Param('id') id: string) {
    return this.svc.chargeRatingReview(c, u, this.who(me), id);
  }
}
