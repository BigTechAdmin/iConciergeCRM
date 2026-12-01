import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { PlanningService } from './planning.service';

/**
 * PlanningController — Building & Planning / Development Assessment.
 * Gated `@PermModule('planning')`: reads need planning.view, writes need
 * planning.edit; determinations additionally need planning.determine.
 */
@PermModule('planning')
@Controller('api/planning')
export class PlanningController {
  constructor(private readonly svc: PlanningService) {}

  // reference
  @Get('statuses') statuses(@Council() c: string) { return this.svc.listStatuses(c); }
  @Get('referral-bodies') referralBodies(@Council() c: string) { return this.svc.listReferralBodies(c); }
  @Get('condition-library') conditionLibrary(@Council() c: string, @Query('category') cat?: string, @Query('all') all?: string) { return this.svc.listConditionLibrary(c, cat, all === 'true'); }
  @Post('condition-library') saveLibraryCondition(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveConditionLibrary(c, u || null, b); }
  @Post('condition-library/:id/remove') removeLibraryCondition(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.removeConditionLibrary(c, u || null, id); }
  @Get('types') types(@Council() c: string) { return this.svc.listTypes(c); }
  /* ---------------------------------------------------------------------------
   * THE APPLICATION-TYPE CATALOGUE IS CONFIGURATION, NOT CASEWORK.
   *
   * The DA / CDC application-type catalogue, with the fee scale and workflow each carries, is the schema other people's records are created FROM: change it and
   * every application in the council — past and future — is affected, along with what
   * residents are offered. That is the same kind of thing `metadata.controller`
   * already gates on `admin.config` (the field designer, lookup sets and grid
   * views), so it is held to the same bar rather than to the `planning.edit` an
   * ordinary officer uses all day to do their casework.
   *
   * The officer keeps everything that IS their job — lodging, assessing and progressing applications — and loses only the
   * ability to redefine the catalogue underneath it. `admin.config` is the role
   * editor's "System configuration" tick, so granting it is one deliberate act by
   * an administrator rather than a side effect of being able to do the work.
   * ------------------------------------------------------------------------- */
  @Post('types') @RequirePermission('admin.config') saveType(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveType(c, u || null, b); }

  // dashboard / register / statistics
  @Get('dashboard') dashboard(@Council() c: string) { return this.svc.dashboard(c); }
  @Get('register') register(@Council() c: string, @Query('year') y?: string, @Query('determination') d?: string, @Query('q') q?: string) { return this.svc.register(c, { year: y, determination: d, q }); }
  /* How many determined applications the same filters really match. The register
     returns the most recent 500 and the grid filters THOSE in the browser, so a
     consent from four years ago was simply not findable from this screen and
     nothing said so. Separate endpoint, issued once per screen open, so the list
     read stays untouched; see common/register-cap.ts. */
  @Get('register/count') registerCount(@Council() c: string, @Query('year') y?: string, @Query('determination') d?: string, @Query('q') q?: string) { return this.svc.registerCount(c, { year: y, determination: d, q }); }
  @Get('statistics') statistics(@Council() c: string) { return this.svc.statistics(c); }

  // portal
  @Get('portal/config') portalConfig(@Council() c: string) { return this.svc.getPortalConfig(c); }
  @Post('portal/config') @RequirePermission('planning.edit') savePortalConfig(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.savePortalConfig(c, u || null, b); }
  /* ---------------------------------------------------------------------------
   * REMOVING the stored Planning Portal key is its own route, not an empty box.
   *
   * `GET portal/config` returns `hasApiKey`, never the key, so the browser has
   * nothing to send back — which means an empty field on save has to mean "keep
   * what is stored", or every unrelated edit would wipe the credential. That
   * leaves no way to say "there is no key any more", so it gets a route of its
   * own. Same shape as POST /api/email/settings/clear-secret, deliberately, so
   * there is one way to retire a credential in this product rather than two.
   * ------------------------------------------------------------------------- */
  @Post('portal/config/clear-key') @RequirePermission('planning.edit') clearPortalKey(@Council() c: string, @ActingUser() u: string | null) { return this.svc.clearPortalApiKey(c, u || null); }
  @Post('portal/ingest') portalIngest(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.portalIngest(c, u || null, b); }

  // applications — register
  @Get('applications') list(@Council() c: string, @Query() q: any) { return this.svc.listApplications(c, q); }
  @Get('by-property/:propertyId') byProperty(@Council() c: string, @Param('propertyId') pid: string) { return this.svc.listByProperty(c, pid); }
  @Get('applications/:id') get(@Council() c: string, @Param('id') id: string) { return this.svc.getApplication(c, id); }
  @Post('applications') lodge(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.lodge(c, u || null, b); }
  @Post('applications/:id/clone') clone(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.cloneApplication(c, u || null, id); }

  // lifecycle
  @Post('applications/:id/accept') accept(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.accept(c, u || null, id); }
  @Post('applications/:id/status') status(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.changeStatus(c, u || null, id, b); }
  @Post('applications/:id/request-info') requestInfo(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.requestInfo(c, u || null, id, b); }
  @Post('applications/:id/info-received') infoReceived(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.infoReceived(c, u || null, id, b); }
  @Post('applications/:id/notify') notify(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.notify(c, u || null, id, b); }
  @Post('applications/:id/assign') assign(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.assignOfficer(c, u || null, id, b); }
  @Post('applications/:id/custom-fields') customFields(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.saveCustomFields(c, u || null, id, b.customData || b); }
  @Post('applications/:id/withdraw') withdraw(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.withdraw(c, u || null, id, b); }
  /* A LAPSE IS RECORDED, NEVER INFERRED. See PlanningService.lapse: LGERP does
   * not know whether works commenced, and a consent whose lapse date has merely
   * passed is not a lapsed consent. `planning.determine`, because recording a
   * lapse closes a consent and moves the file's retention from ten years to
   * five. */
  @Post('applications/:id/lapse') @RequirePermission('planning.determine') lapse(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.lapse(c, u || null, id, b || {}); }
  @Post('applications/:id/determine') @RequirePermission('planning.determine') determine(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.determine(c, u || null, id, b); }

  // referrals
  @Post('applications/:id/referrals') addReferral(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addReferral(c, u || null, id, b); }
  @Post('referrals/:refId/respond') respondReferral(@Council() c: string, @ActingUser() u: string | null, @Param('refId') refId: string, @Body() b: any) { return this.svc.respondReferral(c, u || null, refId, b); }

  // conditions
  @Post('applications/:id/conditions') addCondition(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addCondition(c, u || null, id, b); }
  @Post('conditions/:condId/remove') removeCondition(@Council() c: string, @ActingUser() u: string | null, @Param('condId') condId: string) { return this.svc.removeCondition(c, u || null, condId); }

  // submissions
  @Post('applications/:id/submissions') addSubmission(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addSubmission(c, u || null, id, b); }

  // fees
  @Post('applications/:id/fees') addFee(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addFee(c, u || null, id, b); }
  @Post('fees/:feeId/pay') payFee(@Council() c: string, @ActingUser() u: string | null, @Param('feeId') feeId: string, @Body() b: any) { return this.svc.markFeePaid(c, u || null, feeId, b); }

  // parties
  @Post('applications/:id/parties') addParty(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addParty(c, u || null, id, b); }
  @Post('parties/:partyId') updateParty(@Council() c: string, @ActingUser() u: string | null, @Param('partyId') pid: string, @Body() b: any) { return this.svc.updateParty(c, u || null, pid, b); }
  @Post('parties/:partyId/remove') removeParty(@Council() c: string, @ActingUser() u: string | null, @Param('partyId') pid: string) { return this.svc.removeParty(c, u || null, pid); }
  @Get('applications/:id/notify-recipients') notifyRecipients(@Council() c: string, @Param('id') id: string) { return this.svc.notifyRecipients(c, id); }
  @Post('applications/:id/notify-parties') notifyParties(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.notifyParties(c, u || null, id, b); }

  // properties on the application
  @Post('applications/:id/properties') addProperty(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addApplicationProperty(c, u || null, id, b); }
  @Post('application-properties/:linkId/remove') removeProperty(@Council() c: string, @ActingUser() u: string | null, @Param('linkId') linkId: string) { return this.svc.removeApplicationProperty(c, u || null, linkId); }

  // inspections
  @Post('applications/:id/inspections') addInspection(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addInspection(c, u || null, id, b); }
  @Post('inspections/:inspId/record') recordInspection(@Council() c: string, @ActingUser() u: string | null, @Param('inspId') iid: string, @Body() b: any) { return this.svc.recordInspection(c, u || null, iid, b); }
  @Post('inspections/:inspId/remove') removeInspection(@Council() c: string, @ActingUser() u: string | null, @Param('inspId') iid: string) { return this.svc.removeInspection(c, u || null, iid); }

  // appeals & breaches
  @Post('applications/:id/appeals') addAppeal(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addAppeal(c, u || null, id, b); }
  @Post('appeals/:appealId') updateAppeal(@Council() c: string, @ActingUser() u: string | null, @Param('appealId') aid: string, @Body() b: any) { return this.svc.updateAppeal(c, u || null, aid, b); }
  @Post('applications/:id/breaches') addBreach(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addBreach(c, u || null, id, b); }
  @Post('breaches/:breachId') updateBreach(@Council() c: string, @ActingUser() u: string | null, @Param('breachId') bid: string, @Body() b: any) { return this.svc.updateBreach(c, u || null, bid, b); }

  /* ---------------------------------------------------------------------------
   * NOTICES SERVED ABOUT A BREACH (0231).
   *
   * All of it is `planning.edit` by the class-level @PermModule, which is the
   * right bar: recording that a notice was served is casework, and it is the same
   * officer doing it who lodged the breach. Nothing here is public, and nothing
   * here is reachable by a resident — the portal has no planning routes at all,
   * and a served notice names a person and an address.
   *
   * `issue` is a POST that produces documents. It is not idempotent and is not
   * pretending to be: issuing twice produces two documents, because a council
   * that served a notice twice must be able to show both.
   * ------------------------------------------------------------------------- */
  @Post('breaches/:breachId/notices') addBreachNotice(@Council() c: string, @ActingUser() u: string | null, @Param('breachId') bid: string, @Body() b: any) { return this.svc.addBreachNotice(c, u || null, bid, b); }
  @Post('breach-notices/:noticeId') updateBreachNotice(@Council() c: string, @ActingUser() u: string | null, @Param('noticeId') nid: string, @Body() b: any) { return this.svc.updateBreachNotice(c, u || null, nid, b); }
  @Post('breach-notices/:noticeId/service') recordBreachService(@Council() c: string, @ActingUser() u: string | null, @Param('noticeId') nid: string, @Body() b: any) { return this.svc.recordBreachService(c, u || null, nid, b); }
  @Post('breach-service/:serviceId/remove') removeBreachService(@Council() c: string, @ActingUser() u: string | null, @Param('serviceId') sid: string) { return this.svc.removeBreachService(c, u || null, sid); }
  @Post('breach-notices/:noticeId/issue') issueBreachNotice(@Council() c: string, @ActingUser() u: string | null, @Param('noticeId') nid: string) { return this.svc.issueBreachNotice(c, u || null, nid); }

  // checklist
  @Post('checklist-items/:itemId') setChecklistItem(@Council() c: string, @ActingUser() u: string | null, @Param('itemId') iid: string, @Body() b: any) { return this.svc.setChecklistItem(c, u || null, iid, b); }
  @Post('applications/:id/checklist') addChecklistItem(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addChecklistItem(c, u || null, id, b); }

  // related applications & child certificates
  @Get('applications/:id/related') related(@Council() c: string, @Param('id') id: string) { return this.svc.listRelated(c, id); }
  @Post('applications/:id/certificate') createCertificate(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.createChildCertificate(c, u || null, id, b); }

  /* ---------------------------------------------------------------------------
   * THE MONEY ON AN APPLICATION.
   *
   * `finance` is read by the officer's panel AND, through the portal, by the
   * resident's Pay screen, so the two can never be looking at different numbers.
   * `pay` takes a card at the counter or over the telephone, which planning had
   * no way to do at all; `refund` gives one back, through the same service every
   * other module refunds through.
   * ------------------------------------------------------------------------- */
  @Get('applications/:id/finance') finance(@Council() c: string, @Param('id') id: string) { return this.svc.applicationFinance(c, id); }
  @Post('applications/:id/pay') payByCard(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.takeCardPayment(c, u || null, id, b || {}); }
  @Post('applications/:id/refund') refund(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.refundPayment(c, u || null, id, b || {}); }

  // statutory fee scales + saved quotes
  @Get('fee-scales') feeScales(@Council() c: string) { return this.svc.listFeeScales(c); }
  @Get('fee-scales/:id') feeScale(@Council() c: string, @Param('id') id: string) { return this.svc.getFeeScale(c, id); }
  @Post('fee-scales') saveFeeScale(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveFeeScale(c, u || null, b); }
  @Get('calculate-fee') calcFee(@Council() c: string, @Query('cost') cost: string, @Query('scaleId') scaleId?: string, @Query('category') category?: string) { return this.svc.calculateFee(c, { scaleId, category, cost: Number(cost) }); }
  @Get('applications/:id/quotes') quotes(@Council() c: string, @Param('id') id: string) { return this.svc.listQuotes(c, id); }
  @Post('applications/:id/quote') quote(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.quoteFee(c, u || null, id, b); }
  @Post('quotes/:quoteId/apply') applyQuote(@Council() c: string, @ActingUser() u: string | null, @Param('quoteId') qid: string) { return this.svc.applyQuote(c, u || null, qid); }
}
