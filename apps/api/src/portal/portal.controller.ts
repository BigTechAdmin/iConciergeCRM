import { CouncilServicesService } from '../council-services/council-services.service';
import { ResidentApplicationsService, APP_KINDS, KIND_MODULE, type AppKind } from '../resident-applications/resident-applications.service';
import { LandTitlesService } from '../land-titles/land-titles.service';
import { MotorVehiclesService } from '../motor-vehicles/motor-vehicles.service';
import { DriverLicencesService } from '../driver-licences/driver-licences.service';
import { RegistersBlService } from '../registers-bl/registers-bl.service';
import { WorkersCompService } from '../workers-comp/workers-comp.service';
import { EnterpriseSalesService } from '../enterprise-sales/enterprise-sales.service';
import { EnterpriseServicesService } from '../enterprise-services/enterprise-services.service';
import { PermitReviewsService } from '../permit-reviews/permit-reviews.service';
import { PropertyInfoService } from '../property-info/property-info.service';
import { ResidentDealingsService } from '../resident-dealings/resident-dealings.service';
import { ResidentServicesService } from '../resident-services/resident-services.service';
import { CouncilFormsService } from '../council-forms/council-forms.service';
import { I18nService } from '../i18n/i18n.service';
import { AssistantService } from './assistant.service';
import { PrivacyNoticeService } from '../privacy/privacy-notice.service';
import { KbCommunityService } from '../kb/kb-community.service';
import { sendFileStream as sendKbStream } from '../common/file-response';
import { ComplaintsService } from '../complaints/complaints.service';
import { PasswordLinkService } from '../portal-password/password-link.service';
import { ConcessionClaimsService } from '../customers/concession-claims.service';
import { Body, Controller, Get, Post, Patch, Delete, Param, Query, Req, Res, UseGuards, Header, HttpCode, ForbiddenException, BadRequestException, NotFoundException } from '@nestjs/common';
import { Response } from 'express';
import { Council } from '../common/council.decorator';
import { Public } from '../auth/auth.decorators';
import { PortalPhoto, PortalService } from './portal.service';
import { PortalIdentityService } from './portal-identity.service';
import { sendFileStream } from '../common/file-response';
import { PortalAuthGuard } from './portal.guard';
import { PortalPublic, PortalTicketAllowed, PortalUser } from './portal.decorators';
import { RateLimit } from '../common/rate-limit.guard';
import { TicketingService } from '../ticketing/ticketing.service';

function bearer(req: any): string {
  const a = req.headers['authorization'] as string | undefined;
  return a?.startsWith('Bearer ') ? a.slice(7).trim() : '';
}

/**
 * Limits for the resident surfaces that cost real money or real database CPU.
 *
 * `register` and `login` both run a bcrypt operation inside PostgreSQL, so an
 * automated run against them attacks database capacity directly — and adding API
 * instances does not help. Neither route was limited at all.
 *
 * The AI routes are worse: each calls an external language model billed per
 * token, and `ai-create` makes TWO such calls in sequence. Unlimited, one
 * signed-in resident can loop it and run up an unbounded bill. SCALING.md named
 * these endpoints as needing protection; it had never been added. They are
 * scoped per session rather than per IP because a whole council can share one
 * public address.
 */
const REGISTER_RATE = { limit: Number(process.env.PORTAL_REGISTER_RATE_LIMIT ?? 20), windowMs: 60_000, scope: 'ip' as const };
const PORTAL_LOGIN_RATE = { limit: Number(process.env.PORTAL_LOGIN_RATE_LIMIT ?? 60), windowMs: 60_000, scope: 'ip' as const };
const AI_RATE = { limit: Number(process.env.PORTAL_AI_RATE_LIMIT ?? 20), windowMs: 60_000, scope: 'user' as const };

/**
 * Limits for the rest of the resident surface that costs something real.
 *
 * Each of these was unlimited. The shape of the risk differs by route, so the
 * numbers do too:
 *
 *   CARD_RATE     — reaches a card gateway. An unthrottled endpoint that charges
 *                   cards is a card-testing tool for whoever finds it, which is
 *                   why `rates-payments` was already limited; paying for a venue
 *                   booking does exactly the same thing and was not.
 *   UPLOAD_RATE   — accepts a multi-megabyte base64 image, decodes it in memory
 *                   and writes it to the database. A loop here is a disk-filling
 *                   and memory-pressure tool, and it needs no cleverness.
 *   WRITE_RATE    — raises a record a person then has to deal with: an invoice, a
 *                   mandate, a hardship application, a claim in an officer's
 *                   review queue. The cost is somebody's afternoon.
 *   QUERY_RATE    — runs an expensive read (the duplicate proximity search, the
 *                   address typeahead). Set high enough that a resident typing
 *                   quickly is never affected, low enough to bound a script.
 *
 * All are scoped per session rather than per IP because a whole council can share
 * one public address, and all are best-effort per instance — see SCALING.md.
 */
const CARD_RATE = { limit: Number(process.env.PORTAL_CARD_RATE_LIMIT ?? 10), windowMs: 60_000, scope: 'user' as const };
const UPLOAD_RATE = { limit: Number(process.env.PORTAL_UPLOAD_RATE_LIMIT ?? 20), windowMs: 60_000, scope: 'user' as const };
const WRITE_RATE = { limit: Number(process.env.PORTAL_WRITE_RATE_LIMIT ?? 30), windowMs: 60_000, scope: 'user' as const };
const QUERY_RATE = { limit: Number(process.env.PORTAL_QUERY_RATE_LIMIT ?? 240), windowMs: 60_000, scope: 'user' as const };
// Lodging a request is the one write a resident does in bulk legitimately — the
// wizard regression loop walks every public type against every location kind it
// accepts — so this is deliberately loose. It still bounds the case that matters:
// a script posting an 8 MB photo on every request, forever.
const LODGE_RATE = { limit: Number(process.env.PORTAL_LODGE_RATE_LIMIT ?? 120), windowMs: 60_000, scope: 'user' as const };

/**
 * Resident self-service API — the backend the native app / PWA sits on.
 *
 * The whole controller is `@Public()` so the GLOBAL staff guard steps aside
 * (residents are not staff); the controller-scoped PortalAuthGuard then enforces
 * a resident session for everything except register / login (which are
 * `@PortalPublic()`). Every data route is scoped to the signed-in resident's own
 * customer — see PortalService.
 */
@Public()
@UseGuards(PortalAuthGuard)
@Controller('api/portal')
export class PortalController {
  constructor(
    private readonly portal: PortalService,
    private readonly identity: PortalIdentityService,
    private readonly tickets: TicketingService,
    private readonly passwordLinks: PasswordLinkService,
    private readonly complaints: ComplaintsService,
    private readonly help: KbCommunityService,
    private readonly notices: PrivacyNoticeService,
    private readonly assistant: AssistantService,
    private readonly concessions: ConcessionClaimsService,
    private readonly councilServices: CouncilServicesService,
    private readonly residentApps: ResidentApplicationsService,
    private readonly landTitles: LandTitlesService,
    private readonly vehicles: MotorVehiclesService,
    private readonly licences: DriverLicencesService,
    private readonly registersBl: RegistersBlService,
    private readonly workersComp: WorkersCompService,
    private readonly enterprise: EnterpriseSalesService,
    private readonly entServices: EnterpriseServicesService,
    private readonly reviews: PermitReviewsService,
    private readonly propInfo: PropertyInfoService,
    private readonly dealings: ResidentDealingsService,
    private readonly resServices: ResidentServicesService,
    private readonly councilForms: CouncilFormsService,
    private readonly i18n: I18nService,
  ) {}

  /* ---- Help and Information (CRM-04) -------------------------------------
   * Public: no sign-in, so a council can link to an article from its own
   * website. Only published articles marked for the community are reachable,
   * and only their external body and public attachments; see
   * kb/kb-community.service.ts, which is the one place that rule lives. */
  /* The collection notice for where the resident is about to give us
     something (CRM-12): the council's own words, or its state's default. */
  @PortalPublic() @Get('privacy-notice') privacyNotice(@Council() c: string, @Query('context') ctx?: string) { return this.notices.forResident(c, String(ctx || 'request')); }
  @PortalPublic() @Get('help/categories') helpCategories(@Council() c: string) { return this.help.categories(c); }
  @PortalPublic() @Get('help/articles') helpArticles(@Council() c: string, @Query('q') q?: string, @Query('categoryId') cat?: string) { return this.help.articles(c, { q, categoryId: cat }); }
  @PortalPublic() @Get('help/suggest') helpSuggest(@Council() c: string, @Query('typeId') typeId?: string, @Query('text') text?: string) { return this.help.suggest(c, { typeId, text }); }
  @PortalPublic() @Get('help/articles/:id') helpArticle(@Council() c: string, @Param('id') id: string) { return this.help.article(c, id); }
  @PortalPublic() @Get('help/articles/:id/attachments/:attachmentId') async helpAttachment(@Council() c: string, @Param('id') id: string, @Param('attachmentId') att: string, @Res() res: any) {
    const a = await this.help.attachment(c, id, att);
    const ct = String(a.contentType || '').toLowerCase();
    const previewable = (/^image\//.test(ct) && !/^image\/svg/.test(ct)) || ct.startsWith('application/pdf');
    const headers = { 'Content-Type': a.contentType, 'Content-Disposition': `${previewable ? 'inline' : 'attachment'}; filename="${encodeURIComponent(a.filename)}"`,
      'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'public, max-age=60' };
    const body = await a.body();
    if (body.kind === 'stream') { await sendKbStream(res, headers, body.stream, `help attachment ${att}`, body.size); return; }
    res.set(headers); res.send(body.data);
  }
  @PortalPublic() @RateLimit(REGISTER_RATE) @HttpCode(200) @Post('help/articles/:id/feedback') helpFeedback(@Council() c: string, @Param('id') id: string, @Body() b: any) {
    return this.help.feedback(c, id, b, { customerId: null, channel: b?.channel === 'web' ? 'web' : 'app' });
  }

  /* ---- Council services (14 November, Changes for Claude v4) ---------------
   * The licences, accounts, bookings and memberships the council runs that are
   * not modules of their own. Only confirmed services offered online are
   * listed; every read and write is the signed-in resident's own, the customer
   * id coming from the session and never from the body. Fees go to the
   * resident's own account and are paid in My Invoices. */
  /* ---- Applying from Animals, My pool, My premises and Fire safety (16 November).
     The customer is always the signed-in resident; each kind is offered only
     where the council has switched its module on for residents. */
  /* ---- My land titles (17a). Under the Utilities, Registry & Enterprises
     switch. Only titles the council's records link the resident to; lodging
     only on those; a search certificate shown only for their own title. */
  /* ---- My vehicles (18a). The vehicles the resident is the registered
     operator of; a renewal follows the counter's rule. */
  /* ---- My licence (18b). The resident's own licence and photo card only. */
  private async myLicenceId(c: string, me: string) {
    const l = await this.licences.residentLicence(c, me);
    if (!l.licence) throw new NotFoundException('There is no driver licence recorded for you.');
    return l.licence.id as string;
  }
  @Get('licence') myLicence(@Council() c: string, @PortalUser() u: any) { const me = this.appsCustomer(u); return this.ltOn(c).then(() => this.licences.residentLicence(c, me)); }
  @Get('licence/quote') myLicenceQuote(@Council() c: string, @PortalUser() u: any, @Query('years') years?: string) { const me = this.appsCustomer(u); return this.ltOn(c).then(() => this.myLicenceId(c, me)).then((id) => this.licences.quoteRenewal(c, id, Number(years) || 5, me)); }
  @RateLimit(LODGE_RATE) @Post('licence/renew') renewMyLicence(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    const me = this.appsCustomer(u);
    return this.ltOn(c).then(() => this.myLicenceId(c, me)).then((id) => this.licences.renew(c, null, id, { termYears: b?.termYears }, { residentCustomerId: me })).then((r: any) => ({ renewedTo: r.renewedTo }));
  }

  /* ---- My business (19a). Business names the resident holds, and liquor
     licences they hold. A name check says yes or no, never who holds it. An
     application from the app waits for an officer. */
  @Get('business') myBusiness(@Council() c: string, @PortalUser() u: any) { const me = this.appsCustomer(u); return this.ltOn(c).then(() => this.registersBl.residentMine(c, me)); }
  @Get('business/name-available') myNameAvailable(@Council() c: string, @PortalUser() u: any, @Query('name') name: string) { this.appsCustomer(u); return this.ltOn(c).then(() => this.registersBl.nameAvailable(c, name)); }
  @RateLimit(LODGE_RATE) @Post('business/names') applyMyName(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    const me = this.appsCustomer(u);
    return this.ltOn(c).then(() => this.registersBl.applyName(c, null, { name: b?.name, entityType: b?.entityType, abn: b?.abn, activity: b?.activity, termYears: b?.termYears }, { residentCustomerId: me }))
      .then((r: any) => ({ id: r.id, regNumber: r.regNumber, name: r.name, status: r.status }));
  }
  @RateLimit(LODGE_RATE) @Post('business/names/:id/renew') renewMyName(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) {
    const me = this.appsCustomer(u);
    return this.ltOn(c).then(() => this.registersBl.renewName(c, null, id, { termYears: b?.termYears }, { residentCustomerId: me })).then((r: any) => ({ renewedTo: r.renewedTo }));
  }
  @RateLimit(LODGE_RATE) @Post('business/licences/:id/renew') renewMyLiquor(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) {
    const me = this.appsCustomer(u);
    return this.ltOn(c).then(() => this.registersBl.renewLicence(c, null, id, { residentCustomerId: me })).then((r: any) => ({ renewedTo: r.renewedTo }));
  }

  /* ---- Workers compensation (19b). An employer sees their own registration
     and policies and declares wages; a worker sees and lodges their own claims.
     A worker names the employer by ABN or scheme number; employers are never listed. */
  @Get('workers-comp') myWorkersComp(@Council() c: string, @PortalUser() u: any) { const me = this.appsCustomer(u); return this.ltOn(c).then(() => this.workersComp.residentMine(c, me)); }
  @RateLimit(LODGE_RATE) @Post('workers-comp/policies/:id/declare') declareMyWages(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) {
    const me = this.appsCustomer(u);
    return this.ltOn(c).then(() => this.workersComp.declareWages(c, null, id, { declaredWages: b?.declaredWages, declaredWorkers: b?.declaredWorkers }, { residentCustomerId: me }))
      .then((p: any) => ({ policyYear: p.policyYear, finalPremium: p.finalPremium, adjustment: p.adjustment }));
  }
  @RateLimit(LODGE_RATE) @Post('workers-comp/claims') lodgeMyClaim(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    const me = this.appsCustomer(u);
    return this.ltOn(c).then(() => this.workersComp.lodgeClaim(c, null, { employerRef: b?.employerRef, injuryDate: b?.injuryDate, injury: b?.injury, lateReason: b?.lateReason }, { residentCustomerId: me }))
      .then((r: any) => ({ id: r.id, claimNumber: r.claimNumber, status: r.status }));
  }

  /* ---- Council enterprises (20a). The resident's own trade accounts, sales,
     statements and orders; the catalogue shows in stock or not, never how many. */
  @Get('enterprises') myEnterprises(@Council() c: string, @PortalUser() u: any) { const me = this.appsCustomer(u); return this.ltOn(c).then(() => this.enterprise.residentMine(c, me)); }
  @Get('enterprises/:outlet/catalogue') entCatalogue(@Council() c: string, @PortalUser() u: any, @Param('outlet') outlet: string) { const me = this.appsCustomer(u); return this.ltOn(c).then(() => this.enterprise.residentCatalogue(c, outlet, me)); }
  @RateLimit(LODGE_RATE) @Post('enterprises/accounts') applyTradeAccount(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    const me = this.appsCustomer(u);
    return this.ltOn(c).then(() => this.enterprise.openAccount(c, null, { outletCode: b?.outletCode, businessName: b?.businessName, liqLicenceId: b?.liqLicenceId }, { residentCustomerId: me }))
      .then((a: any) => ({ id: a.id, accountNumber: a.accountNumber, status: a.status }));
  }
  @RateLimit(LODGE_RATE) @Post('enterprises/orders') placeMyOrder(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    const me = this.appsCustomer(u);
    return this.ltOn(c).then(() => this.enterprise.placeOrder(c, null, { outletCode: b?.outletCode, tradeAccountId: b?.tradeAccountId, lines: b?.lines, wantedBy: b?.wantedBy, note: b?.note }, { residentCustomerId: me }))
      .then((o: any) => ({ id: o.id, orderNumber: o.orderNumber, status: o.status, estimate: o.estimate }));
  }
  @RateLimit(LODGE_RATE) @Post('enterprises/orders/:id/cancel') cancelMyOrder(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) {
    const me = this.appsCustomer(u);
    return this.ltOn(c).then(() => this.enterprise.cancelOrder(c, null, id, {}, { residentCustomerId: me })).then((o: any) => ({ status: o.status }));
  }

  /* ---- Cargo, landings and radio (20b). The resident's own consignments,
     landings and radio bookings; open ship calls show the vessel and day only. */
  @Get('enterprise-services') myEntServices(@Council() c: string, @PortalUser() u: any) { const me = this.appsCustomer(u); return this.ltOn(c).then(() => this.entServices.residentMine(c, me)); }
  @Get('enterprise-services/calls') openShipCalls(@Council() c: string, @PortalUser() u: any) { this.appsCustomer(u); return this.ltOn(c).then(() => this.entServices.residentCalls(c)); }
  @RateLimit(LODGE_RATE) @Post('enterprise-services/calls/:id/consignments') bookMyCargo(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) {
    const me = this.appsCustomer(u);
    return this.ltOn(c).then(() => this.entServices.addConsignment(c, null, id, { description: b?.description, tonnes: b?.tonnes, cubicMetres: b?.cubicMetres, dangerous: b?.dangerous === true }, { residentCustomerId: me })).then(() => ({ ok: true }));
  }
  @RateLimit(LODGE_RATE) @Post('enterprise-services/consignments/:id/cancel') cancelMyCargo(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) {
    const me = this.appsCustomer(u);
    return this.ltOn(c).then(() => this.entServices.setConsignment(c, null, id, {}, { residentCustomerId: me })).then(() => ({ ok: true }));
  }
  @Post('enterprise-services/radio/quote') quoteMyAd(@Council() c: string, @PortalUser() u: any, @Body() b: any) { this.appsCustomer(u); return this.ltOn(c).then(() => this.entServices.quoteBooking(c, b)); }
  @RateLimit(LODGE_RATE) @Post('enterprise-services/radio') bookMyAd(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    const me = this.appsCustomer(u);
    return this.ltOn(c).then(() => this.entServices.requestBooking(c, null, { slot: b?.slot, spotsPerDay: b?.spotsPerDay, startDate: b?.startDate, endDate: b?.endDate, script: b?.script, advertiser: b?.advertiser }, { residentCustomerId: me }))
      .then((r: any) => ({ id: r.id, bookingNumber: r.bookingNumber, status: r.status, charge: r.charge }));
  }
  @RateLimit(LODGE_RATE) @Post('enterprise-services/radio/:id/cancel') cancelMyAd(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) {
    const me = this.appsCustomer(u);
    return this.ltOn(c).then(() => this.entServices.cancelBooking(c, null, id, {}, { residentCustomerId: me })).then((r: any) => ({ status: r.status }));
  }

  /* ---- Reviews of determination and bond refund claims (21a). Only the
     resident's own approvals, reviews, bonds and claims. No bank details are
     taken in the app: the council confirms the account by calling back. */
  @Get('permits/:id/review') myPermitReview(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { const me = this.appsCustomer(u); return this.portal.assertResidentModule(c, 'permits', 'Permits').then(() => this.reviews.residentReviewable(c, me, id)); }
  @RateLimit(LODGE_RATE) @Post('permits/:id/review') askForReview(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) {
    const me = this.appsCustomer(u);
    return this.portal.assertResidentModule(c, 'permits', 'Permits').then(() => this.reviews.requestReview(c, null, id, { grounds: b?.grounds }, { residentCustomerId: me }))
      .then((r: any) => ({ id: r.id, reviewNumber: r.reviewNumber, status: r.status, invoiceNumber: r.invoiceNumber }));
  }
  @RateLimit(LODGE_RATE) @Post('permit-reviews/:id/withdraw') withdrawMyReview(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) {
    const me = this.appsCustomer(u);
    return this.portal.assertResidentModule(c, 'permits', 'Permits').then(() => this.reviews.withdrawReview(c, null, id, { residentCustomerId: me })).then((r: any) => ({ status: r.status }));
  }
  @Get('bonds') myBonds(@Council() c: string, @PortalUser() u: any) { const me = this.appsCustomer(u); return this.portal.assertResidentModule(c, 'invoices', 'Invoices and Accounts').then(() => this.reviews.residentMine(c, me)).then((m: any) => ({ bonds: m.bonds, claims: m.claims })); }
  @RateLimit(LODGE_RATE) @Post('bonds/:id/claim') claimMyBond(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) {
    const me = this.appsCustomer(u);
    return this.portal.assertResidentModule(c, 'invoices', 'Invoices and Accounts').then(() => this.reviews.lodgeClaim(c, null, id, { worksCompletedOn: b?.worksCompletedOn, note: b?.note }, { residentCustomerId: me }))
      .then((r: any) => ({ id: r.id, claimNumber: r.claimNumber, status: r.status }));
  }
  @RateLimit(LODGE_RATE) @Post('bond-claims/:id/withdraw') withdrawMyBondClaim(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) {
    const me = this.appsCustomer(u);
    return this.portal.assertResidentModule(c, 'invoices', 'Invoices and Accounts').then(() => this.reviews.withdrawClaim(c, null, id, { residentCustomerId: me })).then((r: any) => ({ status: r.status }));
  }

  /* ---- Certificates, maps, street numbering and information access (21b).
     Only the resident's own orders, requests and applications, and only for a
     property linked to their own account. Certificates, maps and numbering sit
     in My Properties; an information access application is a right that does
     not depend on a module switch, and sits in My Account. */
  @Get('property-info/certificates') myCertificateOrders(@Council() c: string, @PortalUser() u: any) { const me = this.appsCustomer(u); return this.portal.assertResidentModule(c, 'properties', 'My Properties').then(() => this.propInfo.residentCertificates(c, me)); }
  @RateLimit(LODGE_RATE) @Post('property-info/certificates') orderCertificate(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    const me = this.appsCustomer(u);
    return this.portal.assertResidentModule(c, 'properties', 'My Properties')
      .then(() => this.propInfo.placeOrder(c, null, { kind: b?.kind, propertyId: b?.propertyId, typeCode: b?.typeCode, purpose: b?.purpose, extractDetail: b?.extractDetail }, { residentCustomerId: me }))
      .then((o: any) => ({ id: o.id, orderNumber: o.orderNumber, status: o.status, fee: o.fee, invoiceNumber: o.invoiceNumber, certificateNumber: o.certificateNumber }));
  }
  @RateLimit(LODGE_RATE) @Post('property-info/certificates/:id/cancel') cancelMyCertificateOrder(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) {
    const me = this.appsCustomer(u);
    return this.portal.assertResidentModule(c, 'properties', 'My Properties').then(() => this.propInfo.cancelOrder(c, null, id, {}, { residentCustomerId: me })).then((o: any) => ({ status: o.status }));
  }
  @Get('property-info/certificates/:id/document') async myCertificateDocument(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Res() res: Response) {
    const me = this.appsCustomer(u);
    await this.portal.assertResidentModule(c, 'properties', 'My Properties');
    const d = await this.propInfo.orderDocument(c, me, id);
    res.set({ 'Content-Type': d.contentType, 'Content-Disposition': `inline; filename="${encodeURIComponent(d.fileName)}"`, 'Cache-Control': 'private, no-store' });
    res.send(d.data);
  }
  @Get('property-info/numbering') myNumberingRequests(@Council() c: string, @PortalUser() u: any) { const me = this.appsCustomer(u); return this.portal.assertResidentModule(c, 'properties', 'My Properties').then(() => this.propInfo.residentAddress(c, me)); }
  @RateLimit(LODGE_RATE) @Post('property-info/numbering') askForNumbering(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    const me = this.appsCustomer(u);
    return this.portal.assertResidentModule(c, 'properties', 'My Properties')
      .then(() => this.propInfo.lodgeAddress(c, null, { kind: b?.kind, propertyId: b?.propertyId, consentNumber: b?.consentNumber, dwellings: b?.dwellings, proposed: b?.proposed, reason: b?.reason }, { residentCustomerId: me }))
      .then((a: any) => ({ id: a.id, requestNumber: a.requestNumber, status: a.status, invoiceNumber: a.invoiceNumber }));
  }
  @RateLimit(LODGE_RATE) @Post('property-info/numbering/:id/withdraw') withdrawMyNumbering(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) {
    const me = this.appsCustomer(u);
    return this.portal.assertResidentModule(c, 'properties', 'My Properties').then(() => this.propInfo.withdrawAddress(c, null, id, { residentCustomerId: me })).then((a: any) => ({ status: a.status }));
  }
  @Get('information-access') myInformationAccess(@Council() c: string, @PortalUser() u: any) { return this.propInfo.residentGipa(c, this.appsCustomer(u)); }
  @RateLimit(LODGE_RATE) @Post('information-access') lodgeInformationAccess(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    const me = this.appsCustomer(u);
    return this.propInfo.lodgeGipa(c, null, { kind: b?.kind, informationSought: b?.informationSought, aboutSelf: b?.aboutSelf === true, preferredFormat: b?.preferredFormat }, { residentCustomerId: me })
      .then((g: any) => ({ id: g.id, applicationNumber: g.applicationNumber, status: g.status, dueBy: g.dueBy, invoiceNumber: g.invoiceNumber }));
  }
  @RateLimit(LODGE_RATE) @Post('information-access/:id/review') reviewInformationAccess(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) {
    const me = this.appsCustomer(u);
    return this.propInfo.askForReview(c, null, id, { grounds: b?.grounds }, { residentCustomerId: me }).then((g: any) => ({ id: g.id, applicationNumber: g.applicationNumber, status: g.status, dueBy: g.dueBy, invoiceNumber: g.invoiceNumber }));
  }
  @RateLimit(LODGE_RATE) @Post('information-access/:id/withdraw') withdrawInformationAccess(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) {
    const me = this.appsCustomer(u);
    return this.propInfo.withdrawGipa(c, null, id, { residentCustomerId: me }).then((g: any) => ({ status: g.status }));
  }

  /* ---- Having your say and dealing with the council (21c). Only the resident's
     own registrations, claims, applications, nominations, impounded property and
     surrenders. Speaking, volunteering and plaques sit in Have Your Say; impounded
     property and surrendering a vehicle in Orders & notices; a claim against the
     council is a right, not behind a module switch, and sits in My Account. No
     resident ever sees who else registered to speak. */
  private sayOn(c: string) { return this.portal.assertResidentModule(c, 'consultations', 'Community Consultations'); }
  private ordersOn(c: string) { return this.portal.assertResidentModule(c, 'orders', 'Orders & notices'); }
  @Get('speak') mySpeaking(@Council() c: string, @PortalUser() u: any) { const me = this.appsCustomer(u); return this.sayOn(c).then(() => this.dealings.residentSpeaking(c, me)); }
  @RateLimit(LODGE_RATE) @Post('speak') registerToSpeak(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    const me = this.appsCustomer(u);
    return this.sayOn(c).then(() => this.dealings.register(c, null, { meetingId: b?.meetingId, agendaItemId: b?.agendaItemId, position: b?.position, summary: b?.summary, organisation: b?.organisation, attendOnline: b?.attendOnline === true }, { residentCustomerId: me }))
      .then((s: any) => ({ id: s.id, speakerNumber: s.speakerNumber, status: s.status, item: s.item }));
  }
  @RateLimit(LODGE_RATE) @Post('speak/:id/withdraw') withdrawSpeaking(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { const me = this.appsCustomer(u); return this.sayOn(c).then(() => this.dealings.withdrawSpeaker(c, null, id, { residentCustomerId: me })).then((s: any) => ({ status: s.status })); }
  @Get('get-involved') myGetInvolved(@Council() c: string, @PortalUser() u: any) { const me = this.appsCustomer(u); return this.sayOn(c).then(() => this.dealings.residentGetInvolved(c, me)); }
  @RateLimit(LODGE_RATE) @Post('get-involved/volunteer') applyToVolunteer(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    const me = this.appsCustomer(u);
    return this.sayOn(c).then(() => this.dealings.applyToVolunteer(c, null, { programId: b?.programId, availability: b?.availability, experience: b?.experience, checksHeld: b?.checksHeld }, { residentCustomerId: me }))
      .then((a: any) => ({ id: a.id, applicationNumber: a.applicationNumber, status: a.status, program: a.program }));
  }
  @RateLimit(LODGE_RATE) @Post('get-involved/volunteer/:id/withdraw') withdrawVolunteering(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { const me = this.appsCustomer(u); return this.sayOn(c).then(() => this.dealings.withdrawVolunteerApp(c, null, id, { residentCustomerId: me })).then((a: any) => ({ status: a.status })); }
  @RateLimit(LODGE_RATE) @Post('get-involved/plaque') nominatePlaque(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    const me = this.appsCustomer(u);
    return this.sayOn(c).then(() => this.dealings.nominatePlaque(c, null, { kind: b?.kind, honouring: b?.honouring, proposedLocation: b?.proposedLocation, citation: b?.citation, connection: b?.connection }, { residentCustomerId: me }))
      .then((n: any) => ({ id: n.id, nominationNumber: n.nominationNumber, status: n.status }));
  }
  @RateLimit(LODGE_RATE) @Post('get-involved/plaque/:id/withdraw') withdrawPlaque(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { const me = this.appsCustomer(u); return this.sayOn(c).then(() => this.dealings.withdrawPlaque(c, null, id, { residentCustomerId: me })).then((n: any) => ({ status: n.status })); }
  @Get('impounded') myImpounded(@Council() c: string, @PortalUser() u: any) { const me = this.appsCustomer(u); return this.ordersOn(c).then(() => this.dealings.residentImpound(c, me)); }
  @RateLimit(LODGE_RATE) @Post('impounded/:id/claim') claimImpounded(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) {
    const me = this.appsCustomer(u);
    return this.ordersOn(c).then(() => this.dealings.claimImpound(c, null, id, { detail: b?.detail }, { residentCustomerId: me })).then((i: any) => ({ status: i.status }));
  }
  @RateLimit(LODGE_RATE) @Post('vehicle-surrenders') surrenderMyVehicle(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    const me = this.appsCustomer(u);
    return this.ordersOn(c).then(() => this.dealings.surrenderVehicle(c, null, { registration: b?.registration, makeModel: b?.makeModel, vin: b?.vin, location: b?.location, isRegisteredOwner: b?.isRegisteredOwner === true, notes: b?.notes }, { residentCustomerId: me }))
      .then((v: any) => ({ id: v.id, surrenderNumber: v.surrenderNumber, status: v.status }));
  }
  @RateLimit(LODGE_RATE) @Post('vehicle-surrenders/:id/withdraw') withdrawMySurrender(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { const me = this.appsCustomer(u); return this.ordersOn(c).then(() => this.dealings.withdrawSurrender(c, null, id, { residentCustomerId: me })).then((v: any) => ({ status: v.status })); }
  @Get('claims') myCouncilClaims(@Council() c: string, @PortalUser() u: any) { return this.dealings.residentClaims(c, this.appsCustomer(u)); }
  @RateLimit(LODGE_RATE) @Post('claims') lodgeMyCouncilClaim(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    const me = this.appsCustomer(u);
    return this.dealings.lodgeClaim(c, null, { kind: b?.kind, incidentOn: b?.incidentOn, location: b?.location, description: b?.description, amountClaimed: b?.amountClaimed }, { residentCustomerId: me })
      .then((k: any) => ({ id: k.id, claimNumber: k.claimNumber, status: k.status }));
  }
  @RateLimit(LODGE_RATE) @Post('claims/:id/withdraw') withdrawMyCouncilClaim(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { const me = this.appsCustomer(u); return this.dealings.withdrawClaim(c, null, id, { residentCustomerId: me }).then((k: any) => ({ status: k.status })); }

  /* ---- Animals and other services (21d). Only the resident's own animals and
     services. A transfer offered to a resident shows the animal, never the
     current owner's name or address. */
  private animalsOn(c: string) { return this.portal.assertResidentModule(c, 'animals', 'Animals'); }
  @Get('animal-requests') myAnimalRequests(@Council() c: string, @PortalUser() u: any) { const me = this.appsCustomer(u); return this.animalsOn(c).then(() => this.resServices.residentAnimalRequests(c, me)); }
  @RateLimit(LODGE_RATE) @Post('animals/:id/requests') askAnimalChange(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) {
    const me = this.appsCustomer(u);
    return this.animalsOn(c).then(() => this.resServices.lodgeRequest(c, null, id, { kind: b?.kind, newOwnerEmail: b?.newOwnerEmail, newPropertyId: b?.newPropertyId, newAddress: b?.newAddress, microchipNumber: b?.microchipNumber, microchipImplanter: b?.microchipImplanter, microchipImplantedOn: b?.microchipImplantedOn, note: b?.note }, { residentCustomerId: me }))
      .then((q: any) => ({ id: q.id, requestNumber: q.requestNumber, kind: q.kind, status: q.status }));
  }
  @RateLimit(LODGE_RATE) @Post('animal-requests/:id/withdraw') withdrawAnimalChange(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { const me = this.appsCustomer(u); return this.animalsOn(c).then(() => this.resServices.withdrawRequest(c, null, id, { residentCustomerId: me })).then((q: any) => ({ status: q.status })); }
  @RateLimit(LODGE_RATE) @Post('animal-requests/:id/accept') acceptAnimalTransfer(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) { const me = this.appsCustomer(u); return this.animalsOn(c).then(() => this.resServices.acceptTransfer(c, me, id, { propertyId: b?.propertyId })); }
  @RateLimit(LODGE_RATE) @Post('animal-requests/:id/decline') declineAnimalTransfer(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { const me = this.appsCustomer(u); return this.animalsOn(c).then(() => this.resServices.declineTransfer(c, me, id)); }
  @Get('animals/:id/permit-renewal') myPermitRenewal(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { const me = this.appsCustomer(u); return this.animalsOn(c).then(() => this.resServices.permitRenewal(c, me, id)); }
  @RateLimit(LODGE_RATE) @Post('animals/:id/permit-renewal') renewMyPermit(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { const me = this.appsCustomer(u); return this.animalsOn(c).then(() => this.resServices.renewPermit(c, me, id)); }
  private wasteOn(c: string) { return this.portal.assertResidentModule(c, 'waste_bookings', 'Waste Bookings'); }
  @Get('assisted-bins') myAssistedBins(@Council() c: string, @PortalUser() u: any) { const me = this.appsCustomer(u); return this.wasteOn(c).then(() => this.resServices.residentAssisted(c, me)); }
  @RateLimit(LODGE_RATE) @Post('assisted-bins') askAssistedBins(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    const me = this.appsCustomer(u);
    return this.wasteOn(c).then(() => this.resServices.requestAssisted(c, null, { propertyId: b?.propertyId, reason: b?.reason, noOneElse: b?.noOneElse === true, binLocation: b?.binLocation }, { residentCustomerId: me }))
      .then((s: any) => ({ id: s.id, requestNumber: s.requestNumber, status: s.status }));
  }
  @RateLimit(LODGE_RATE) @Post('assisted-bins/:id/withdraw') withdrawAssistedBins(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { const me = this.appsCustomer(u); return this.wasteOn(c).then(() => this.resServices.withdrawAssisted(c, null, id, { residentCustomerId: me })).then((s: any) => ({ status: s.status })); }

  /* ---- The resident's language (22). Their own account only. */
  @Get('language') myLanguage(@Council() c: string, @PortalUser() u: any) { return this.i18n.residentPreference(c, this.appsCustomer(u)); }
  @RateLimit(WRITE_RATE) @Post('language') setMyLanguage(@Council() c: string, @PortalUser() u: any, @Body() b: any) { return this.i18n.setResidentPreference(c, this.appsCustomer(u), b?.language); }

  /* ---- The rest of the council's forms (24). Only the resident's own requests,
     buildings, permits, assessments and properties. */
  @Get('personal-info') myPersonalInfo(@Council() c: string, @PortalUser() u: any) { const me = this.appsCustomer(u); return this.councilForms.residentPersonalInfo(c, me); }
  @RateLimit(LODGE_RATE) @Post('personal-info') askPersonalInfo(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    const me = this.appsCustomer(u);
    return this.councilForms.lodgePersonalInfo(c, null, { kind: b?.kind, detail: b?.detail, wantedChange: b?.wantedChange, registers: b?.registers }, { residentCustomerId: me }).then((r: any) => ({ id: r.id, requestNumber: r.requestNumber, status: r.status, dueOn: r.dueOn }));
  }
  @RateLimit(LODGE_RATE) @Post('personal-info/:id/withdraw') withdrawPersonalInfo(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { const me = this.appsCustomer(u); return this.councilForms.withdrawPersonalInfo(c, null, id, { residentCustomerId: me }).then((r: any) => ({ status: r.status })); }
  private fireOn(c: string) { return this.portal.assertResidentModule(c, 'fire_safety', 'Fire safety'); }
  @Get('fire-safety/:id/time-requests') myFireTime(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { const me = this.appsCustomer(u); return this.fireOn(c).then(() => this.councilForms.residentFireTime(c, me, id)); }
  @RateLimit(LODGE_RATE) @Post('fire-safety/:id/time-requests') askFireTime(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) {
    const me = this.appsCustomer(u);
    return this.fireOn(c).then(() => this.councilForms.lodgeFireTime(c, null, { buildingId: id, kind: b?.kind, infringementId: b?.infringementId, reason: b?.reason, works: b?.works, untilDate: b?.untilDate }, { residentCustomerId: me }))
      .then((t: any) => ({ id: t.id, requestNumber: t.requestNumber, status: t.status }));
  }
  @RateLimit(LODGE_RATE) @Post('fire-time/:id/withdraw') withdrawFireTime(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { const me = this.appsCustomer(u); return this.fireOn(c).then(() => this.councilForms.withdrawFireTime(c, null, id, { residentCustomerId: me })).then((t: any) => ({ status: t.status })); }
  private permitsOn(c: string) { return this.portal.assertResidentModule(c, 'permits', 'Permits'); }
  @Get('permits/:id/inspections') myInspections(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { const me = this.appsCustomer(u); return this.permitsOn(c).then(() => this.councilForms.residentInspections(c, me, id)); }
  @RateLimit(LODGE_RATE) @Post('permits/:id/final-inspection') askFinalInspection(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) {
    const me = this.appsCustomer(u);
    return this.permitsOn(c).then(() => this.councilForms.askInspection(c, null, id, { preferredDate: b?.preferredDate, note: b?.note }, { residentCustomerId: me })).then((i: any) => ({ id: i.id, state: i.state }));
  }
  @Get('permit-inspections/:id/certificate') myCertificate(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { const me = this.appsCustomer(u); return this.permitsOn(c).then(() => this.councilForms.certificate(c, id, { residentCustomerId: me })); }
  private ratesOn(c: string) { return this.portal.assertResidentModule(c, 'rates', 'My Rates'); }
  @Get('rating-category') myRatingCategory(@Council() c: string, @PortalUser() u: any) { const me = this.appsCustomer(u); return this.ratesOn(c).then(() => this.councilForms.residentCategory(c, me)); }
  @RateLimit(LODGE_RATE) @Post('rating-category') askRatingCategory(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    const me = this.appsCustomer(u);
    return this.ratesOn(c).then(() => this.councilForms.lodgeCategoryApp(c, null, { assessmentId: b?.assessmentId, requestedCategoryId: b?.requestedCategoryId, reasons: b?.reasons }, { residentCustomerId: me }))
      .then((d: any) => ({ id: d.id, referenceNumber: d.referenceNumber, status: d.status, dueOn: d.dueOn }));
  }
  @RateLimit(LODGE_RATE) @Post('rating-category/:id/withdraw') withdrawRatingCategory(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { const me = this.appsCustomer(u); return this.ratesOn(c).then(() => this.councilForms.withdrawCategoryApp(c, null, id, { residentCustomerId: me })).then((d: any) => ({ status: d.status })); }
  @Get('rate-rebates') myRateRebates(@Council() c: string, @PortalUser() u: any) { const me = this.appsCustomer(u); return this.ratesOn(c).then(() => this.councilForms.residentRebates(c, me)); }
  @RateLimit(LODGE_RATE) @Post('rate-rebates') askRateRebate(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    const me = this.appsCustomer(u);
    return this.ratesOn(c).then(() => this.councilForms.lodgeRebateApp(c, null, { rebateId: b?.rebateId, assessmentId: b?.assessmentId, cardNumber: b?.cardNumber, cardExpiry: b?.cardExpiry, organisationName: b?.organisationName, organisationAbn: b?.organisationAbn, organisationPurpose: b?.organisationPurpose, declared: b?.declared === true }, { residentCustomerId: me }))
      .then((x: any) => ({ id: x.id, applicationNumber: x.applicationNumber, status: x.status }));
  }
  @RateLimit(LODGE_RATE) @Post('rate-rebates/:id/withdraw') withdrawRateRebate(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { const me = this.appsCustomer(u); return this.ratesOn(c).then(() => this.councilForms.withdrawRebateApp(c, null, id, { residentCustomerId: me })).then((x: any) => ({ status: x.status })); }
  private binsOn(c: string) { return this.portal.assertResidentModule(c, 'waste_bookings', 'Waste Bookings'); }
  @Get('bin-requests') myBinRequests(@Council() c: string, @PortalUser() u: any) { const me = this.appsCustomer(u); return this.binsOn(c).then(() => this.councilForms.residentBins(c, me)); }
  @RateLimit(LODGE_RATE) @Post('bin-requests') askBinRequest(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    const me = this.appsCustomer(u);
    return this.binsOn(c).then(() => this.councilForms.lodgeBinRequest(c, null, { propertyId: b?.propertyId, kind: b?.kind, binTypeId: b?.binTypeId, sizeLitres: b?.sizeLitres, quantity: b?.quantity, reason: b?.reason }, { residentCustomerId: me }))
      .then((r: any) => ({ id: r.id, requestNumber: r.requestNumber, status: r.status }));
  }
  @RateLimit(LODGE_RATE) @Post('bin-requests/:id/withdraw') withdrawBinRequest(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { const me = this.appsCustomer(u); return this.binsOn(c).then(() => this.councilForms.withdrawBinRequest(c, null, id, { residentCustomerId: me })).then((r: any) => ({ status: r.status })); }
  private propsOn(c: string) { return this.portal.assertResidentModule(c, 'properties', 'My Properties'); }
  @Get('nature-strip') myNatureStrip(@Council() c: string, @PortalUser() u: any) { const me = this.appsCustomer(u); return this.propsOn(c).then(() => this.councilForms.residentNatureStrip(c, me)); }
  @RateLimit(LODGE_RATE) @Post('nature-strip') askNatureStrip(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    const me = this.appsCustomer(u);
    return this.propsOn(c).then(() => this.councilForms.lodgeNatureStrip(c, null, { propertyId: b?.propertyId, reason: b?.reason, livesThere: b?.livesThere === true }, { residentCustomerId: me }))
      .then((n: any) => ({ id: n.id, requestNumber: n.requestNumber, status: n.status }));
  }
  @RateLimit(LODGE_RATE) @Post('nature-strip/:id/withdraw') withdrawNatureStrip(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { const me = this.appsCustomer(u); return this.propsOn(c).then(() => this.councilForms.withdrawNatureStrip(c, null, id, { residentCustomerId: me })).then((n: any) => ({ status: n.status })); }

  @Get('vehicles') myVehicles(@Council() c: string, @PortalUser() u: any) { const me = this.appsCustomer(u); return this.ltOn(c).then(() => this.vehicles.residentVehicles(c, me)); }
  @Get('vehicles/:id/quote') myVehicleQuote(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Query('term') term?: string) { const me = this.appsCustomer(u); return this.ltOn(c).then(() => this.vehicles.residentQuote(c, me, id, Number(term) || 12)); }
  @RateLimit(LODGE_RATE) @Post('vehicles/:id/renew') renewMyVehicle(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) {
    const me = this.appsCustomer(u);
    return this.ltOn(c).then(() => this.vehicles.register(c, null, id, { termMonths: b?.termMonths }, { residentCustomerId: me })).then(() => ({ ok: true }));
  }

  private ltOn(c: string) { return this.portal.assertResidentModule(c, 'council_services', 'Land titles'); }
  @Get('land-titles/mine') myLandTitles(@Council() c: string, @PortalUser() u: any) { const me = this.appsCustomer(u); return this.ltOn(c).then(() => this.landTitles.residentTitles(c, me)); }
  @Get('land-titles/fees') landTitleFees(@Council() c: string, @PortalUser() u: any) { this.appsCustomer(u); return this.ltOn(c).then(() => this.landTitles.residentFees(c)); }
  @Get('land-titles/dealings') myLandDealings(@Council() c: string, @PortalUser() u: any) { const me = this.appsCustomer(u); return this.ltOn(c).then(() => this.landTitles.residentDealings(c, me)); }
  @RateLimit(LODGE_RATE) @Post('land-titles/dealings') lodgeLandDealing(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    const me = this.appsCustomer(u);
    return this.ltOn(c).then(() => this.landTitles.lodge(c, null, { ...b, lodgedByCustomerId: me, lodgerName: null }, { residentCustomerId: me }));
  }
  @Post('land-titles/dealings/:id/withdraw') withdrawLandDealing(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { const me = this.appsCustomer(u); return this.ltOn(c).then(() => this.landTitles.withdraw(c, null, id, { residentCustomerId: me })); }
  @Get('land-titles/searches') myLandSearches(@Council() c: string, @PortalUser() u: any) { const me = this.appsCustomer(u); return this.ltOn(c).then(() => this.landTitles.residentSearches(c, me)); }
  @RateLimit(LODGE_RATE) @Post('land-titles/searches') requestLandSearch(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    const me = this.appsCustomer(u);
    return this.ltOn(c).then(() => this.landTitles.requestSearch(c, null, { titleRef: b?.titleRef, purpose: b?.purpose }, { residentCustomerId: me }))
      // The resident is told it was sent; what the register says waits for an officer.
      .then((s: any) => ({ id: s.id, searchNumber: s.searchNumber, status: s.status }));
  }

  private appsCustomer(u: any): string { if (!u?.customerId) throw new ForbiddenException('Sign in to apply.'); return u.customerId; }
  private appKinds(raw?: string): AppKind[] { return String(raw || '').split(',').map((k) => k.trim()).filter((k): k is AppKind => (APP_KINDS as readonly string[]).includes(k)); }
  @Get('resident-applications/options') residentApplicationOptions(@Council() c: string, @PortalUser() u: any) { return this.residentApps.residentOptions(c, this.appsCustomer(u)); }
  @Get('resident-applications') residentApplicationsMine(@Council() c: string, @PortalUser() u: any, @Query('kinds') kinds?: string) {
    const me = this.appsCustomer(u); const ks = this.appKinds(kinds);
    return Promise.all([...new Set(ks.map((k) => KIND_MODULE[k].key))].map((m) => this.portal.assertResidentModule(c, m, m))).then(() => this.residentApps.residentMine(c, me, ks));
  }
  @RateLimit(LODGE_RATE) @Post('resident-applications') residentApply(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    const me = this.appsCustomer(u); const k = this.appKinds(b?.kind)[0];
    if (!k) throw new BadRequestException('Choose what you are applying for.');
    return this.portal.assertResidentModule(c, KIND_MODULE[k].key, KIND_MODULE[k].label).then(() => this.residentApps.residentSubmit(c, me, b));
  }
  @Post('resident-applications/:id/withdraw') residentWithdraw(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.residentApps.residentWithdraw(c, this.appsCustomer(u), id); }

  private servicesCustomer(u: any): string { if (!u?.customerId) throw new ForbiddenException('Sign in to apply for a council service.'); return u.customerId; }
  @Get('council-services/types') councilServiceTypes(@Council() c: string) { return this.portal.assertResidentModule(c, 'council_services', 'Council services').then(() => this.councilServices.residentTypes(c)); }
  @Get('council-services/types/:id/availability') councilServiceAvailability(@Council() c: string, @Param('id') id: string) { return this.portal.assertResidentModule(c, 'council_services', 'Council services').then(() => this.councilServices.residentAvailability(c, id)); }
  @Get('council-services/mine') councilServicesMine(@Council() c: string, @PortalUser() u: any) { const me = this.servicesCustomer(u); return this.portal.assertResidentModule(c, 'council_services', 'Council services').then(() => this.councilServices.residentMine(c, me)); }
  @RateLimit(LODGE_RATE) @Post('council-services/apply') councilServiceApply(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    const me = this.servicesCustomer(u);
    return this.portal.assertResidentModule(c, 'council_services', 'Council services')
      .then(() => this.councilServices.createRecord(c, null, { typeId: b?.typeId, propertyId: b?.propertyId, details: b?.details, bookedFor: b?.bookedFor, quantity: b?.quantity }, { residentCustomerId: me }));
  }

  /* ---- Complaints, compliments and suggestions (CRM-02) -------------------
   * Its own option, not a request type. Every read and write is the signed-in
   * resident's own: the customer id comes from the session, never the body. */
  private feedbackCustomer(u: any): string { if (!u?.customerId) throw new ForbiddenException('Sign in to send feedback to the council.'); return u.customerId; }
  @Get('complaints/categories') feedbackCategories(@Council() c: string, @Query('kind') kind?: string) { return this.complaints.publicCategories(c, kind); }
  @Get('complaints') feedbackList(@Council() c: string, @PortalUser() u: any) { return this.complaints.portalList(c, this.feedbackCustomer(u)); }
  @Get('complaints/:id') feedbackGet(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.complaints.portalGet(c, this.feedbackCustomer(u), id); }
  @RateLimit(LODGE_RATE) @Post('complaints') feedbackCreate(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    const me = this.feedbackCustomer(u);
    return this.complaints.create(c, null, { kind: b?.kind, categoryId: b?.categoryId, subject: b?.subject, description: b?.description, expectedResult: b?.expectedResult, serviceRequestId: b?.serviceRequestId },
      { lodgedBy: 'customer', channel: b?.channel === 'portal' ? 'portal' : 'app', customerId: me });
  }
  @RateLimit(LODGE_RATE) @HttpCode(200) @Post('complaints/:id/info') feedbackInfo(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) { return this.complaints.portalAddInfo(c, this.feedbackCustomer(u), id, b); }

  /* ---- Event tickets (BR-T1 to BR-T9), scoped to the signed-in resident ---------
   * A resident sees the events on sale, and only their OWN orders, tickets,
   * credits and passes: every read and write below is filtered on their
   * customer id, never on an id they send. */
  private async tix(c: string, u: any) { await this.portal.assertTicketsEnabled(c); return this.tickets.assertCustomer(u); }
  @Get('ticket-events') async ticketEvents(@Council() c: string, @PortalUser() u: any) { await this.tix(c, u); return this.tickets.residentEvents(c); }
  @Get('ticket-events/:id') async ticketEvent(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { await this.tix(c, u); return this.tickets.getEvent(c, id, { resident: true }); }
  @Get('ticket-seasons') async ticketSeasons(@Council() c: string, @PortalUser() u: any) { await this.tix(c, u); return (await this.tickets.seasons(c)).filter((x: any) => x.isActive).map((x: any) => ({ id: x.id, name: x.name, description: x.description, kind: x.kind, price: Number(x.price), maxEvents: x.maxEvents })); }
  @RateLimit(WRITE_RATE) @HttpCode(200) @Post('ticket-orders') async createTicketOrder(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    const me = await this.tix(c, u);
    return this.tickets.createOrder(c, null, { eventId: b?.eventId, seasonId: b?.seasonId, items: b?.items, holderName: b?.holderName }, { channel: 'app', customerId: me });
  }
  @Get('ticket-orders') async myTicketOrders(@Council() c: string, @PortalUser() u: any) { const me = await this.tix(c, u); return this.tickets.residentOrders(c, me); }
  @Get('ticket-orders/:id') async myTicketOrder(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { const me = await this.tix(c, u); return this.tickets.order(c, id, { customerId: me }); }
  @RateLimit(CARD_RATE) @HttpCode(200) @Post('ticket-orders/:id/pay') async payTicketOrder(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) { const me = await this.tix(c, u); return this.tickets.payAsResident(c, me, id, b || {}); }
  @HttpCode(200) @Post('ticket-orders/:id/cancel') async cancelTicketOrder(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { const me = await this.tix(c, u); return this.tickets.cancelHeld(c, null, id, { customerId: me }); }
  @Get('ticket-credits') async myTicketCredits(@Council() c: string, @PortalUser() u: any) { const me = await this.tix(c, u); return this.tickets.credits(c, me); }
  @HttpCode(200) @Post('ticket-refund-quote') async myRefundQuote(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    const me = await this.tix(c, u); const q = await this.tickets.refundQuote(c, b?.ticketIds || [], { customerId: me });
    return { daysBefore: q.daysBefore, pct: q.pct, gross: q.gross, adminFee: q.adminFee, refund: q.refund, credit: q.credit, allowCredit: q.allowCredit };
  }
  @RateLimit(WRITE_RATE) @HttpCode(200) @Post('ticket-refunds') async myRefund(@Council() c: string, @PortalUser() u: any, @Body() b: any) { const me = await this.tix(c, u); return this.tickets.refund(c, null, { ticketIds: b?.ticketIds, mode: b?.mode, reason: 'Returned by the ticket holder in the app' }, { customerId: me }); }
  @Get('tickets/:id/apple-wallet') async myApplePass(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { const me = await this.tix(c, u); return this.tickets.applePass(c, id, me); }
  @Get('tickets/:id/google-wallet') async myGoogleLink(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { const me = await this.tix(c, u); return this.tickets.googleLink(c, id, me); }
  @RateLimit(WRITE_RATE) @HttpCode(200) @Post('season-passes/:id/redeem') async redeemMyPass(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) { const me = await this.tix(c, u); return this.tickets.redeemPass(c, null, id, { eventId: b?.eventId, seatId: b?.seatId }, { customerId: me }); }

  /* ---- The four photo routes' one delivery -----------------------------------
   *
   * `service-requests/:id/photo`, `councillor-requests/:id/photo`,
   * `waste-bookings/:id/photo` and `waste-noticeboard/:id/photo` each wrote the
   * same three response headers out by hand, and each then read the whole
   * photograph into memory before sending it. On a Monday after a storm these are
   * the busiest byte-serving routes in the product — every resident's app fetching
   * every photo on every request they have open — so a 4 MB phone photograph held
   * in the heap for the length of each response is where an out-of-memory kill of
   * the API comes from, and it takes the staff app down with it.
   *
   * The headers are UNCHANGED, byte for byte, including `inline` and the
   * `encodeURIComponent` filename. They are not `inertFileHeaders` and must not
   * become them: the resident app renders these in an `<Image>`, which an
   * `attachment` disposition cannot display at all, and the five minutes of
   * private caching is what stops a scrolling list re-fetching every thumbnail.
   * What has changed is only how the bytes reach the socket — a stream when the
   * photo is on the share or in the bucket, a bounded buffer when it is a `bytea`
   * or an encrypted envelope, and a destroyed response rather than a truncated
   * image if the read fails once the headers are away.
   *
   * `body()` is called HERE, after the service method has returned, which is after
   * every ownership and scoping check it makes. That is the privacy boundary on
   * all four routes and it is the reason the bytes are a thunk. */
  private async sendPhoto(res: Response, a: PortalPhoto, describe: string): Promise<void> {
    const headers = {
      'Content-Type': a.contentType,
      'Content-Disposition': `inline; filename="${encodeURIComponent(a.filename)}"`,
      'Cache-Control': 'private, max-age=300',
    };
    const body = await a.body();
    if (body.kind === 'stream') {
      /* `body.size` is the length the STORE reported, not `a.byteSize`, which is a
         number the row remembers from upload time. A wrong Content-Length is worse
         than none — too large and the browser waits for bytes that never come, too
         small and it truncates an image that arrived intact. */
      await sendFileStream(res, headers, body.stream, describe, body.size);
      return;
    }
    res.set(headers);
    res.send(body.data);
  }

  // ---- Auth ----
  @PortalPublic() @RateLimit(REGISTER_RATE) @Post('register')
  register(@Council() c: string, @Body() b: any, @Req() req: any) {
    return this.portal.register(c, b, req.headers['user-agent']);
  }
  /* ---- CONFIRMING THE ADDRESS BEFORE THE FIRST SESSION (crm-2026-11-05c) --
     Public, because there is no session yet when the council requires the
     address to be confirmed first. What authorises them is the signed ticket
     register / login handed back, which names one account and expires. */
  @PortalPublic() @RateLimit({ limit: 10, windowMs: 600_000, scope: 'ip' }) @Post('register/verify')
  registerVerify(@Council() c: string, @Body() b: any, @Req() req: any) {
    return this.portal.confirmSignUpEmail(c, b?.ticket, b?.code, req.headers['user-agent'], { ip: req.ip });
  }
  @PortalPublic() @RateLimit({ limit: 5, windowMs: 600_000, scope: 'ip' }) @Post('register/resend')
  registerResend(@Council() c: string, @Body() b: any) { return this.portal.resendSignUpEmail(c, b?.ticket); }
  /* The address list while somebody is signing up (crm-2026-11-05c). Only the
     formatted street addresses the signed-in search already offers, never an
     owner, and limited per address so the register cannot be walked. */
  @PortalPublic() @RateLimit({ limit: 40, windowMs: 60_000, scope: 'ip' }) @Get('signup/address-search')
  signupAddressSearch(@Council() c: string, @Query('q') q?: string) { return this.portal.addressSearch(c, q || ''); }
  @PortalPublic() @RateLimit(PORTAL_LOGIN_RATE) @Post('login')
  login(@Council() c: string, @Body() b: any, @Req() req: any) {
    return this.portal.login(c, b?.email, b?.password, req.headers['user-agent'], { ip: req.ip });
  }

  /* ---- THE SECOND HALF OF A SIGN-IN THAT NEEDED A CODE -------------------
     Public, like `login`, because there is no session yet: that is the whole
     point. What authorises it is the short-lived challenge `login` returned,
     which is an HMAC over the council, the account and an expiry and which can
     do exactly one thing. Rate limited the same way the sign-in is. */
  /* ---- A ONE-TIME LINK AN OFFICER EMAILED, TO CHOOSE A PASSWORD ----------
     Public, like `login`, because the resident has no password yet, or has
     lost it. What authorises it is the 32-byte token in the link, which works
     once and expires. Rate limited by address like a sign-in. @HttpCode(200)
     because nothing is created that the caller could fetch. */
  @PortalPublic() @RateLimit(PORTAL_LOGIN_RATE) @HttpCode(200) @Post('password-link/check')
  checkPasswordLink(@Council() c: string, @Body() b: any) { return this.passwordLinks.check(c, b?.token); }
  @PortalPublic() @RateLimit(PORTAL_LOGIN_RATE) @HttpCode(200) @Post('password-link/use')
  usePasswordLink(@Council() c: string, @Body() b: any, @Req() req: any) {
    return this.passwordLinks.use(c, b?.token, b?.password, { ip: req.ip, userAgent: req.headers['user-agent'] });
  }

  @PortalPublic() @RateLimit(PORTAL_LOGIN_RATE) @Post('login/mfa')
  loginMfa(@Council() c: string, @Body() b: any, @Req() req: any) {
    return this.portal.loginMfa(c, b?.challenge, b?.code, req.headers['user-agent'], { ip: req.ip });
  }

  /* ---- PROVING THE ADDRESS ---------------------------------------------- */
  @RateLimit({ limit: 5, scope: 'user' }) @Post('email/verify/start')
  startVerify(@Council() c: string, @PortalUser() u: any, @Body() b: any, @Req() req: any) {
    return this.identity.startVerification(c, u, b?.newEmail, { ip: req.ip, userAgent: req.headers['user-agent'], sessionId: u?.sessionId });
  }
  @RateLimit({ limit: 10, scope: 'user' }) @Post('email/verify/confirm')
  confirmVerify(@Council() c: string, @PortalUser() u: any, @Body() b: any, @Req() req: any) {
    return this.identity.confirmVerification(c, u, b?.code, { ip: req.ip, userAgent: req.headers['user-agent'] });
  }

  /* ---- THE SECOND FACTOR, WHICH IS THE RESIDENT'S TO TURN ON ------------- */
  @Get('mfa') mfaStatus(@Council() c: string, @PortalUser() u: any) { return this.identity.status(c, u); }
  @RateLimit(WRITE_RATE) @Post('mfa/enrol')
  mfaEnrol(@Council() c: string, @PortalUser() u: any) { return this.identity.beginEnrolment(c, u); }
  @RateLimit({ limit: 10, scope: 'user' }) @Post('mfa/enrol/confirm')
  mfaEnrolConfirm(@Council() c: string, @PortalUser() u: any, @Body() b: any, @Req() req: any) {
    return this.identity.completeEnrolment(c, u, b?.code, { ip: req.ip, userAgent: req.headers['user-agent'] });
  }
  @RateLimit({ limit: 10, scope: 'user' }) @Post('mfa/disable')
  mfaDisable(@Council() c: string, @PortalUser() u: any, @Body() b: any, @Req() req: any) {
    return this.identity.disable(c, u, b?.password, { ip: req.ip, userAgent: req.headers['user-agent'] });
  }

  /* ---- THE STEP-UP ------------------------------------------------------- */
  @Get('step-up') stepUpState(@Council() c: string, @PortalUser() u: any) {
    return this.identity.stepUpState(c, u, u?.sessionId);
  }
  @RateLimit({ limit: 10, scope: 'user' }) @Post('step-up')
  stepUp(@Council() c: string, @PortalUser() u: any, @Body() b: any, @Req() req: any) {
    return this.identity.stepUp(c, u, u?.sessionId, b, { ip: req.ip, userAgent: req.headers['user-agent'] });
  }

  /** What this account has done, for the resident themselves. The same list a
   *  council is asked about after the fact, shown to the person it is about. */
  @Get('security-history') securityHistory(@Council() c: string, @PortalUser() u: any) {
    return this.identity.history(c, u);
  }

  @Post('logout') logout(@Council() c: string, @Req() req: any) {
    return this.portal.logout(c, bearer(req), { ip: req.ip, userAgent: req.headers['user-agent'] });
  }
  @Get('me') me(@PortalUser() u: any) { return u; }
  @Post('change-password') changePassword(@Council() c: string, @PortalUser() u: any, @Body() b: any, @Req() req: any) {
    return this.portal.changePassword(c, u, b?.oldPassword, b?.newPassword,
      { ip: req.ip, userAgent: req.headers['user-agent'] });
  }

  // ---- Home summary ----
  @Get('summary') summary(@Council() c: string, @PortalUser() u: any) { return this.portal.summary(c, u); }

  // ---- Resident-app configuration (which modules appear) ----
  @Get('app-config') appConfig(@Council() c: string) { return this.portal.appConfig(c); }
  /* The council's own additions to, and renamings of, the resident menu.
     Not @PortalPublic: a menu names the things THIS council offers its
     residents, including its own published forms, so it is read with a session
     like everything else here. Not gated on a module switch either — see the
     long note on PortalService.residentNav: this is the app's own shell, and a
     council that had switched Council Forms off would otherwise lose their
     relabelling of Rates along with it. */
  @Get('nav') nav(@Council() c: string) { return this.portal.residentNav(c); }
  // The resident's own custom account fields (label/type/options), for the Account screen.
  @Get('account/fields') accountFields(@Council() c: string) { return this.portal.accountFields(c); }

  // ---- Metadata-driven screens (low-code runtime) ----
  @Get('screens') screens(@Council() c: string) { return this.portal.runtimeScreens(c); }
  @Get('screens/:key') screen(@Council() c: string, @Param('key') key: string) { return this.portal.runtimeScreen(c, key); }
  @RateLimit(WRITE_RATE) @Post('screens/:key/submit') submitScreen(@Council() c: string, @PortalUser() u: any, @Param('key') key: string, @Body() b: any, @Query('session') session: string, @Req() req: any) { return this.portal.submitScreen(c, u, key, b, { ip: req?.ip || req?.socket?.remoteAddress || null, ua: req?.headers?.['user-agent'] || null, sessionId: session || null }); }

  // ---- App feedback (About screen) ----
  @RateLimit(WRITE_RATE) @Post('feedback') submitFeedback(@Council() c: string, @PortalUser() u: any, @Body() b: any) { return this.portal.submitFeedback(c, u, b); }

  // ---- My Account ----
  @Get('account') account(@Council() c: string, @PortalUser() u: any) { return this.portal.account(c, u); }
  @Patch('account') updateAccount(@Council() c: string, @PortalUser() u: any, @Body() b: any) { return this.portal.updateAccount(c, u, b); }
  /* The pensioner concession (0453). The resident sends their card; staff check
     it. Always the signed-in resident's own claim, never anyone else's. */
  @Get('concession') concession(@Council() c: string, @PortalUser() u: any) { return this.concessions.forResident(c, u?.customerId); }
  @RateLimit(LODGE_RATE) @Post('concession') submitConcession(@Council() c: string, @PortalUser() u: any, @Body() b: any) { return this.concessions.submit(c, u?.customerId, b); }
  @Delete('concession/:id') withdrawConcession(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.concessions.withdraw(c, u?.customerId, id); }

  // ---- My Properties ----
  @Get('properties') properties(@Council() c: string, @PortalUser() u: any) { return this.portal.properties(c, u); }
  @Get('property-claims') propertyClaims(@Council() c: string, @PortalUser() u: any) { return this.portal.propertyClaims(c, u); }
  @RateLimit(WRITE_RATE) @Post('property-claims') submitPropertyClaim(@Council() c: string, @PortalUser() u: any, @Body() b: any) { return this.portal.submitPropertyClaim(c, u, b); }
  // Linking a property yourself (0325): the property now, the rates account on proof.
  @Get('property-links') propertyLinks(@Council() c: string, @PortalUser() u: any) { return this.portal.myPropertyLinks(c, u); }
  @RateLimit(WRITE_RATE) @Post('property-links') addProperty(@Council() c: string, @PortalUser() u: any, @Body() b: any) { return this.portal.addProperty(c, u, b); }
  // Ten an hour per resident on top of the per-link lock: the lock stops guessing at
  // one property, this stops walking the register one property at a time.
  @RateLimit({ limit: 10, windowMs: 3_600_000, scope: 'user' }) @Post('property-links/:propertyId/verify-rates')
  verifyPropertyRates(@Council() c: string, @PortalUser() u: any, @Param('propertyId') pid: string, @Body() b: any) { return this.portal.verifyPropertyRates(c, u, pid, b); }
  @RateLimit(WRITE_RATE) @Patch('property-links/:propertyId') changePropertyRelationship(@Council() c: string, @PortalUser() u: any, @Param('propertyId') pid: string, @Body() b: any) { return this.portal.changePropertyRelationship(c, u, pid, b); }
  @RateLimit(WRITE_RATE) @Delete('property-links/:propertyId') unlinkProperty(@Council() c: string, @PortalUser() u: any, @Param('propertyId') pid: string) { return this.portal.unlinkProperty(c, u, pid); }
  // Live address typeahead as the resident types (e.g. on "Add a Property").
  @RateLimit(QUERY_RATE) @Get('address-search') addressSearch(@Council() c: string, @Query('q') q?: string) { return this.portal.addressSearch(c, q || ''); }
  /**
   * What the council's own register calls this position.
   *
   * The resident presses "use my location", or attaches a photograph their phone
   * geotagged, and this turns the coordinate into a real property so the report
   * lands on a parcel rather than on a line of text. Deliberately NOT a third
   * party geocoder: see SrService.reverseGeocode for why the register is both
   * the offline answer and the more accurate one.
   *
   * Rate limited on the same budget as the address typeahead. It reads nothing
   * about any person, only the council's own address register, which is on every
   * letterbox in the area, but a probe-the-register endpoint should still not be
   * free to hammer.
   */
  @RateLimit(QUERY_RATE) @Get('where') where(@Council() c: string, @Query('lat') lat?: string, @Query('lng') lng?: string, @Query('accuracy') accuracy?: string) {
    return this.portal.whereIsThis(c, lat, lng, accuracy);
  }
  @Get('properties/:id') property(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.portal.property(c, u, id); }
  /** Which bin goes out, and when. The question the app is opened for. */
  @Get('properties/:id/collections')
  propertyCollections(@Council() c: string, @PortalUser() u: any, @Param('id') id: string,
                      @Query('from') from?: string, @Query('to') to?: string) {
    return this.portal.propertyCollections(c, u, id, from, to);
  }

  // ---- Notifications ----
  @Get('notifications') notifications(@Council() c: string, @PortalUser() u: any, @Query('unreadOnly') unread?: string) {
    return this.portal.myNotifications(c, u, unread === '1' || unread === 'true');
  }
  @Get('notifications/count') notificationCount(@Council() c: string, @PortalUser() u: any) { return this.portal.myNotificationCount(c, u); }
  @Get('notification-preferences') notificationPreferences(@Council() c: string, @PortalUser() u: any) { return this.portal.myNotificationPreferences(c, u); }
  @RateLimit(WRITE_RATE) @Post('notification-preferences') setNotificationPreference(@Council() c: string, @PortalUser() u: any, @Body() b: any) { return this.portal.setMyNotificationPreference(c, u, b); }
  // How they want to be told, as opposed to whether. Separate endpoint because
  // they are separate questions and the app asks them with separate controls.
  @RateLimit(WRITE_RATE) @Post('notification-channels') setNotificationChannel(@Council() c: string, @PortalUser() u: any, @Body() b: any) { return this.portal.setMyNotificationChannel(c, u, b); }
  @Post('notifications/read-all') readAllNotifications(@Council() c: string, @PortalUser() u: any) { return this.portal.markAllNotificationsRead(c, u); }
  @Post('notifications/:id/read') readNotification(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.portal.markNotificationRead(c, u, id); }
  @Delete('notifications/:id') deleteNotification(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.portal.deleteNotification(c, u, id); }

  // ---- My Rates: assessments, direct debit, hardship ----
  @Get('assessments') assessments(@Council() c: string, @PortalUser() u: any) { return this.portal.myAssessments(c, u); }
  // Paying rates. The pay route is rate limited per session: it reaches a card
  // gateway, and an unthrottled endpoint that charges cards is a card-testing
  // tool for whoever finds it.
  @Get('rates-payment-options') ratesPaymentOptions(@Council() c: string, @PortalUser() u: any) { return this.portal.ratesPaymentOptions(c, u); }
  @RateLimit({ limit: 10, scope: 'user' }) @Post('rates-payments')
  async payRates(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    await this.identity.assertSteppedUp(c, u, u?.sessionId, 'payment');
    return this.portal.payRates(c, u, b);
  }
  /* The payment history is a PAGE, and the true number of payments is its own
     call. See portal.service.myRateReceipts for why, and rates.service for the
     measured cost of each. `limit` and `offset` are clamped in the service, not
     trusted from here.

     'rates-receipts/count' IS DECLARED BEFORE 'rates-receipts/:id'. Nest matches
     routes in declaration order, so the other way round the :id route swallows
     the word "count" as a receipt id and the count comes back as
     "That receipt is not on your account". The AP bills register has the same
     note above the same ordering; this is the second place it matters. */
  @Get('rates-receipts') rateReceipts(@Council() c: string, @PortalUser() u: any,
    @Query('limit') limit?: string, @Query('offset') offset?: string) {
    return this.portal.myRateReceipts(c, u, { limit: limit == null ? undefined : Number(limit), offset: offset == null ? undefined : Number(offset) });
  }
  @Get('rates-receipts/count') rateReceiptsCount(@Council() c: string, @PortalUser() u: any) { return this.portal.myRateReceiptsCount(c, u); }
  @Get('rates-receipts/:id') rateReceipt(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.portal.myRateReceipt(c, u, id); }
  /* Rates notices the council's notice supplier produced (M06 WP01.27). Every
     one is scoped to the resident's own assessments in PortalService; the
     document route answers "not found" alike for a notice that does not exist
     and one that is somebody else's. */
  @Get('assessments/:id/notices') rateNotices(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.portal.myRateNotices(c, u, id); }
  @Get('rate-notices/:id/document') async rateNoticeDocument(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Res() res: Response) {
    const d = await this.portal.myRateNoticeDocument(c, u, id);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${encodeURIComponent(d.fileName)}"`, 'Cache-Control': 'private, no-store' });
    res.send(d.data);
  }
  @Get('rates-notice-delivery') noticeDelivery(@Council() c: string, @PortalUser() u: any) { return this.portal.myNoticeDelivery(c, u); }
  @RateLimit(WRITE_RATE) @Post('rates-notice-delivery') setNoticeDelivery(@Council() c: string, @PortalUser() u: any, @Body() b: any) { return this.portal.setMyNoticeDelivery(c, u, b); }
  @Get('assessments/:id/ledger') ratesLedger(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.portal.myRatesLedger(c, u, id); }
  @Get('direct-debits') directDebits(@Council() c: string, @PortalUser() u: any) { return this.portal.directDebits(c, u); }
  /* ---- THE THREE ACTS THAT ASK AGAIN -------------------------------------
     A session lasts a fortnight on a resident's own device, which is right for
     reading your rates balance and reporting a pothole and is not right for
     these three. Each one asks for the password, or a code where the resident
     has a second factor, and the elevation lasts ten minutes so somebody doing
     two of them in a row is not asked twice. See portal-identity.service.ts. */
  @RateLimit(WRITE_RATE) @Post('direct-debits')
  async addDirectDebit(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    await this.identity.assertSteppedUp(c, u, u?.sessionId, 'direct-debit');
    return this.portal.addDirectDebit(c, u, b);
  }
  @Delete('direct-debits/:id') cancelDirectDebit(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.portal.cancelDirectDebit(c, u, id); }
  @Get('hardship-options') hardshipOptions() { return this.portal.hardshipOptions(); }
  @Get('hardship') hardship(@Council() c: string, @PortalUser() u: any) { return this.portal.myHardship(c, u); }
  @RateLimit(WRITE_RATE) @Post('hardship') lodgeHardship(@Council() c: string, @PortalUser() u: any, @Body() b: any) { return this.portal.lodgeHardship(c, u, b); }

  // ---- My Service Requests ----
  @Get('service-requests') serviceRequests(@Council() c: string, @PortalUser() u: any, @Query('scope') scope?: string) { return this.portal.serviceRequests(c, u, scope); }
  @Get('service-requests/drafts') drafts(@Council() c: string, @PortalUser() u: any) { return this.portal.serviceRequestDrafts(c, u); }
  @Get('service-request-types') types(@Council() c: string, @Query('q') q?: string) { return this.portal.serviceRequestTypes(c, q); }
  @Get('service-request-types/:id/fields') typeFields(@Council() c: string, @Param('id') id: string) { return this.portal.serviceRequestTypeFields(c, id); }
  /* Who looks after a problem this council does not take. Signed-in like the
     rest of the catalogue, and it answers only for a type the council has
     deliberately opted in — see serviceRequestTypeAuthorities for why that
     check is about the confidential half of the catalogue rather than about the
     phone numbers, which are published on the side of a van. */
  @Get('service-request-types/:id/authorities') typeAuthorities(@Council() c: string, @Param('id') id: string) { return this.portal.serviceRequestTypeAuthorities(c, id); }
  // The location choices THIS type accepts. The wizard asks rather than
  // offering the council's whole list and finding out the type's rule when the
  // completed form is refused.
  @Get('service-request-types/:id/location-types') typeLocations(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.portal.serviceRequestTypeLocations(c, u, id); }
  @Get('location-types') locationTypes(@Council() c: string) { return this.portal.locationTypes(c); }
  @RateLimit(AI_RATE) @Post('service-requests/ai-extract') aiExtract(@Council() c: string, @PortalUser() u: any, @Body() b: any) { return this.portal.aiExtract(c, u, b); }
  // AI-first: classify the type + extract location/fields from a free-text description.
  /* The assistant (CRM-15): signed in only, so bin days come from the
     resident's own properties and a request is lodged in their name. */
  @RateLimit(AI_RATE) @Post('assistant') assistantChat(@Council() c: string, @PortalUser() u: any, @Body() b: any) { return this.assistant.chat(c, u, b); }
  @Get('assistant/:id') assistantHistory(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.assistant.history(c, u, id); }
  @RateLimit(AI_RATE) @Post('service-requests/ai-create') aiCreate(@Council() c: string, @PortalUser() u: any, @Body() b: any) { return this.portal.aiCreateRequest(c, u, b); }
  /* Build 27: a report read from the resident's photo. Only the types a resident may lodge are offered; nothing is lodged. */
  @RateLimit(AI_RATE) @Post('service-requests/photo-read') photoRead(@Council() c: string, @PortalUser() u: any, @Body() b: any) { return this.portal.photoRead(c, u, b); }
  @RateLimit(QUERY_RATE) @Post('service-requests/check-duplicates') checkDuplicates(@Council() c: string, @PortalUser() u: any, @Body() b: any) { return this.portal.checkServiceRequestDuplicates(c, u, b); }
  @PortalTicketAllowed()
  /**
   * One of the request's photographs. `n` chooses which, zero-based.
   *
   * `n` is NOT part of the signed ticket, and that is the right place to draw
   * the line: the ticket's claim is that this resident may see this request's
   * photographs, which the handler proves against the database as it always
   * did, and the index only picks one of them. An out-of-range index is clamped
   * rather than refused, because the usual cause is a cached app asking for the
   * fifth photograph of a report that now has three.
   */
  @Get('service-requests/:id/photo') async requestPhoto(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Query('n') n: string | undefined, @Res() res: Response) {
    await this.sendPhoto(res, await this.portal.requestPhoto(c, u, id, 'service', Number(n) || 0), `service request photo ${id}`);
  }
  @Post('service-requests/:id/corroborate') corroborate(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) { return this.portal.corroborateServiceRequest(c, u, id, b); }
  @Get('service-requests/:id') serviceRequest(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.portal.serviceRequest(c, u, id); }
  @RateLimit(LODGE_RATE) @Post('service-requests') createServiceRequest(@Council() c: string, @PortalUser() u: any, @Body() b: any) { return this.portal.createServiceRequest(c, u, b); }
  @RateLimit(UPLOAD_RATE) @Post('service-requests/:id/comments') comment(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) { return this.portal.addComment(c, u, id, b); }
  @Post('service-requests/:id/feedback') feedback(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) { return this.portal.feedbackServiceRequest(c, u, id, b); }
  @Delete('service-requests/:id') deleteDraft(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.portal.deleteDraftServiceRequest(c, u, id); }

  // ---- Councillor Requests (elected members only) ----
  // Every one of these refuses a caller whose customer record is not flagged as
  // a councillor. The app hides the section from everyone else, but that is
  // presentation — the authority check is in PortalService, on each method.
  @Get('councillor-request-types') crTypes(@Council() c: string, @PortalUser() u: any, @Query('q') q?: string) { return this.portal.councillorRequestTypes(c, u, q); }
  @Get('councillor-request-types/:id/fields') crTypeFields(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.portal.councillorRequestTypeFields(c, u, id); }
  @Get('councillor-requests') crList(@Council() c: string, @PortalUser() u: any, @Query('scope') scope?: string) { return this.portal.councillorRequests(c, u, scope); }
  /**
   * The photo on a councillor's own request.
   *
   * Its own route rather than a flag on the service-request one, because the
   * ownership lookup behind each is scoped to the request KIND — a councillor
   * request offered to the resident route is simply not found. Reachable with
   * the signed ticket the detail response embeds, for the usual reason: the
   * detail screen renders it in an <Image>, and an <Image> cannot carry an
   * Authorization header. The handler re-checks, against the database, both that
   * the caller owns the request and that they are still an elected member.
   */
  @PortalTicketAllowed()
  @Get('councillor-requests/:id/photo') async crPhoto(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Res() res: Response) {
    await this.sendPhoto(res, await this.portal.requestPhoto(c, u, id, 'councillor'), `councillor request photo ${id}`);
  }
  @Get('councillor-requests/:id') crDetail(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.portal.councillorRequest(c, u, id); }
  @RateLimit(LODGE_RATE) @Post('councillor-requests') crCreate(@Council() c: string, @PortalUser() u: any, @Body() b: any) { return this.portal.createCouncillorRequest(c, u, b); }
  @Delete('councillor-requests/:id') crDeleteDraft(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.portal.deleteDraftServiceRequest(c, u, id, 'councillor'); }
  @RateLimit(UPLOAD_RATE) @Post('councillor-requests/:id/comments') crComment(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) { return this.portal.councillorRequestComment(c, u, id, b); }

  // ---- Venue booking (resident self-service) ----
  @Get('card-entry') cardEntry(@Council() c: string, @PortalUser() _u: any) { return this.portal.cardEntry(c); }
  @Get('venue-lookups') venueLookups(@Council() c: string) { return this.portal.venueLookups(c); }
  @Get('venues') venues(@Council() c: string, @Query('venueType') venueType?: string, @Query('facilityType') facilityType?: string, @Query('eventType') eventType?: string, @Query('attendees') attendees?: string) { return this.portal.venuesForResident(c, { venueType, facilityType, eventType, attendees }); }
  @Get('venues/:id/calendar') venueCalendar(@Council() c: string, @Param('id') id: string, @Query('from') from?: string, @Query('to') to?: string) { return this.portal.venueCalendar(c, id, from, to); }
  @Get('venues/:id/times') venueTimes(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Query('date') date: string, @Query('duration') duration?: string, @Query('excludeId') excludeId?: string, @Query('recurrence') recurrence?: string) {
    let rule: any; try { rule = recurrence ? JSON.parse(recurrence) : undefined; } catch { rule = undefined; }
    return this.portal.venueTimes(c, u, id, date, Number(duration) || 60, excludeId, rule && typeof rule === 'object' ? rule : undefined);
  }
  // Which dates the venue can be booked on (open days, notice period, dates gone),
  // so the app's date step never offers a date the booking itself would refuse.
  @Get('venues/:id/openings') venueOpenings(@Council() c: string, @Param('id') id: string, @Query('from') from?: string, @Query('to') to?: string) { return this.portal.venueOpenings(c, id, from, to); }
  @Get('venues/:id') venue(@Council() c: string, @Param('id') id: string) { return this.portal.venueForResident(c, id); }
  @Post('venue-availability') venueAvailability(@Council() c: string, @Body() b: any) { return this.portal.venueAvailability(c, b); }
  @Post('venue-quote') venueQuote(@Council() c: string, @Body() b: any) { return this.portal.venueQuote(c, b); }
  @Post('venue-costs') venueCosts(@Council() c: string, @Body() b: any) { return this.portal.venueCosts(c, b); }
  @Get('venue-fee-categories') venueFeeCategories(@Council() c: string) { return this.portal.venueFeeCategories(c); }
  @Get('appointments') appointments(@Council() c: string, @PortalUser() u: any) { return this.portal.myAppointments(c, u); }
  @Get('appointment-hosts') appointmentHosts(@Council() c: string) { return this.portal.appointmentHosts(c); }
  // The times this host is free on a date — the app's time picker is built from
  // this rather than from a fixed list of half hours it invents for itself.
  @Get('appointment-hosts/:id/times') appointmentHostTimes(@Council() c: string, @Param('id') id: string, @Query('date') date: string, @Query('duration') duration?: string) { return this.portal.appointmentHostTimes(c, id, date, Number(duration) || undefined); }
  @RateLimit(WRITE_RATE) @Post('appointments') requestAppointment(@Council() c: string, @PortalUser() u: any, @Body() b: any) { return this.portal.requestAppointment(c, u, b); }
  @Post('appointments/:id/cancel') cancelAppointment(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) { return this.portal.cancelMyAppointment(c, u, id, b?.reason); }
  @Get('appointments/:id/ics') appointmentIcs(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.portal.myAppointmentIcs(c, u, id); }
  @Get('venue-bookings') venueBookings(@Council() c: string, @PortalUser() u: any) { return this.portal.myVenueBookings(c, u); }
  @Get('venue-bookings/:id') venueBooking(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.portal.venueBookingDetail(c, u, id); }
  @Get('venue-bookings/:id/fees') venueBookingFees(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.portal.venueBookingFees(c, u, id); }
  /* BR-21: several spaces in one booking, the resident's own. */
  @Get('venue-carts') venueCarts(@Council() c: string, @PortalUser() u: any) { return this.portal.myVenueCarts(c, u); }
  @Get('venue-carts/:id') venueCart(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.portal.myVenueCart(c, u, id); }
  @RateLimit(WRITE_RATE) @Post('venue-carts') createVenueCart(@Council() c: string, @PortalUser() u: any, @Body() b: any, @Req() req: any) { return this.portal.createVenueCart(c, u, b, req?.ip || null); }
  @RateLimit(WRITE_RATE) @Post('venue-bookings') createVenueBooking(@Council() c: string, @PortalUser() u: any, @Body() b: any, @Req() req: any) { return this.portal.createVenueBooking(c, u, b, req?.ip || null); }
  @Get('programs') programs(@Council() c: string) { return this.portal.programCatalogue(c); }
  @Get('program-participants') myParticipants(@Council() c: string, @PortalUser() u: any) { return this.portal.myParticipants(c, u); }
  @RateLimit(WRITE_RATE) @Post('program-participants') saveParticipant(@Council() c: string, @PortalUser() u: any, @Body() b: any) { return this.portal.saveMyParticipant(c, u, b); }
  @Get('program-registrations') myProgramRegistrations(@Council() c: string, @PortalUser() u: any) { return this.portal.myProgramRegistrations(c, u); }
  @RateLimit(WRITE_RATE) @Post('program-registrations') registerForProgram(@Council() c: string, @PortalUser() u: any, @Body() b: any) { return this.portal.registerForProgram(c, u, b); }
  @Post('program-registrations/:id/accept') acceptProgramOffer(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.portal.acceptProgramOffer(c, u, id); }
  @Post('program-registrations/:id/decline') declineProgramOffer(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.portal.declineProgramOffer(c, u, id); }
  @Post('program-registrations/:id/cancel') cancelProgramRegistration(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.portal.cancelProgramRegistration(c, u, id); }
  @Get('venues/:id/booking-terms') venueBookingTerms(@Council() c: string, @Param('id') id: string, @Query('feeCategoryId') fc?: string) { return this.portal.venueBookingTerms(c, id, fc); }
  @RateLimit(WRITE_RATE) @Post('venue-bookings/:id/changes') requestVenueChange(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) { return this.portal.requestVenueChange(c, u, id, b); }
  @Get('venue-bookings/:id/changes') myVenueChanges(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.portal.myVenueChanges(c, u, id); }
  @Get('venue-bookings/:id/terms') myVenueTerms(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.portal.myVenueTerms(c, u, id); }
  @RateLimit(CARD_RATE) @Post('venue-bookings/:id/pay') payVenueBooking(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) { return this.portal.payVenueBooking(c, u, id, b); }
  @Post('venue-bookings/:id/edit') editVenueBooking(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) { return this.portal.editVenueBooking(c, u, id, b); }
  @Post('venue-bookings/:id/confirm-hold') confirmVenueHold(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.portal.confirmMyVenueHold(c, u, id); }
  @Post('venue-bookings/:id/cancel') cancelVenueBooking(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.portal.cancelVenueBooking(c, u, id); }

  // ---- Permits (resident applies for + views their own) ----
  /* ---- PARKING PERMITS ----------------------------------------------------
   *
   * A path of its own rather than the generic permit form, because a parking
   * application is assessed as it is filled in, names a vehicle, has to say
   * which area, and carries a residency proof that for most applicants is the
   * council's own rates record and therefore no upload at all. See
   * portal.service.ts for why that did not fit the custom-field form.
   *
   * `assess` and `apply` are POSTs: both take the applicant's property, their
   * declared off-street spaces and a registration number, and none of those
   * belong in a query string where every proxy between the phone and the server
   * writes them down. `assess` writes nothing. */
  /* `propertyId` narrows the list to the permits THAT address could hold, and
     is checked against the resident's own account in the service: without that
     check this becomes a way to ask which parking scheme covers any address in
     the council. */
  @Get('parking/types') parkingTypes(@Council() c: string, @PortalUser() u: any, @Query('propertyId') propertyId?: string) {
    return this.portal.parkingTypes(c, u, propertyId || null);
  }
  @Get('parking/document-kinds') parkingDocKinds(@Council() c: string, @Query('typeId') typeId?: string) {
    return this.portal.parkingDocumentKinds(c, typeId);
  }
  @Get('parking/permits') myParking(@Council() c: string, @PortalUser() u: any) { return this.portal.myParkingPermits(c, u); }
  @Get('parking/properties/:id/area') myParkingArea(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) {
    return this.portal.myParkingArea(c, u, id);
  }
  @RateLimit(QUERY_RATE) @Post('parking/assess') assessParking(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    return this.portal.assessParking(c, u, b || {});
  }
  @RateLimit(LODGE_RATE) @Post('parking/apply') applyParking(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    return this.portal.applyForParking(c, u, b || {});
  }
  @RateLimit(UPLOAD_RATE) @Post('parking/verifications/:id/evidence')
  parkingEvidence(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) {
    return this.portal.addParkingEvidence(c, u, id, b || {});
  }
  /* The posted code, rate-limited HARDER than an ordinary write and on the user
     rather than the IP. The service counts attempts per verification and stops
     at five, so this is the second fence rather than the only one: it stops a
     client spending those five attempts in a second and moving on to the next
     application. */
  @RateLimit({ limit: 10, scope: 'user' }) @Post('parking/verifications/:id/code')
  parkingCode(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) {
    return this.portal.confirmParkingCode(c, u, id, String(b?.code || ''));
  }
  @Get('parking/properties/:id/visitor-passes') myVisitorPasses(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) {
    return this.portal.myVisitorPasses(c, u, id);
  }
  @RateLimit(WRITE_RATE) @Post('parking/visitor-passes') activateVisitorPass(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    return this.portal.activateVisitorPass(c, u, b || {});
  }
  @RateLimit(WRITE_RATE) @Post('parking/visitor-passes/:id/cancel') cancelVisitorPass(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) {
    return this.portal.cancelVisitorPass(c, u, id);
  }
  @RateLimit(WRITE_RATE) @Post('parking/permits/:id/vehicle') changeParkingVehicle(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) {
    return this.portal.changeMyParkingVehicle(c, u, id, b || {});
  }
  /* The applicant takes their own application back. Allowed up to the moment
     the council ISSUES the permit, and refused after it with a sentence saying
     who to ask instead: a holder of a current permit may have paid for it and
     may be owed money back, and that is a decision only the council can make. */
  @RateLimit(WRITE_RATE) @Post('parking/permits/:id/withdraw') withdrawParking(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) {
    return this.portal.withdrawMyParkingPermit(c, u, id, b || {});
  }
  /* ---- THEY LOST IT -----------------------------------------------------
     The quote is a read and costs nothing, so the ordinary query rate. The
     replacement is rate-limited as a write because it raises a fee: a route
     that could be driven in a loop would be a way to run a bill up on a
     resident's own permit. */
  @RateLimit(QUERY_RATE) @Get('parking/permits/:id/replacement')
  myParkingReplacementQuote(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Query('reason') reason?: string) {
    return this.portal.myReplacementQuote(c, u, id, String(reason || 'lost'));
  }
  @RateLimit(WRITE_RATE) @Post('parking/permits/:id/replace')
  replaceMyParking(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) {
    return this.portal.replaceMyParkingPermit(c, u, id, b || {});
  }
  /* ---- PROVING WHO THEY ARE ---------------------------------------------
     `offer` is a read of the council's own configuration and costs nothing.
     The check itself is rate-limited hard: every live one costs the council
     money, and a route that could be driven in a loop would be a way to spend
     a council's identity budget. Ten an hour is far more than any honest
     applicant needs and far less than an attack. */
  @Get('parking/identity') parkingIdentityOffer(@Council() c: string, @PortalUser() u: any) {
    return this.portal.parkingIdentityOffer(c, u);
  }
  @RateLimit({ limit: 10, scope: 'user' }) @Post('parking/identity/check')
  checkMyIdentity(@Council() c: string, @PortalUser() u: any, @Body() b: any) {
    return this.portal.checkMyIdentity(c, u, b || {});
  }
  /* The book sizes a council sells, for a resident choosing one. */
  @Get('parking/types/:id/books') parkingBooks(@Council() c: string, @Param('id') id: string, @Query('concession') con?: string) {
    return this.portal.parkingBookOptions(c, id, con === 'true' || con === '1');
  }

  @Get('permit-types') permitTypes(@Council() c: string) { return this.portal.permitTypesForResident(c); }
  @Get('permits') permits(@Council() c: string, @PortalUser() u: any) { return this.portal.myPermits(c, u); }
  @Get('permits/:id') permit(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.portal.myPermit(c, u, id); }
  // LODGE_RATE for the same reason as the other lodgement routes: the suite that
  // proves every permit type can actually be applied for walks the whole
  // catalogue in one go, which is legitimate traffic of that shape.
  @RateLimit(LODGE_RATE) @Post('permits') applyForPermit(@Council() c: string, @PortalUser() u: any, @Body() b: any) { return this.portal.applyForPermit(c, u, b); }
  /* The applicant corrects their own application. LODGE_RATE rather than the
     default because it is the same form being posted again, and a resident who
     mistypes an address twice should not be told to come back later. The window
     it is allowed in is decided in one place, in permits.service. */
  @RateLimit(LODGE_RATE) @Post('permits/:id') editPermit(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) { return this.portal.editMyPermit(c, u, id, b || {}); }
  /* The applicant takes their own application back. Declared BEFORE the edit
     route would matter if the two could collide; they cannot, because this one
     carries a second path segment. */
  @RateLimit(LODGE_RATE) @Post('permits/:id/withdraw') withdrawPermit(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) { return this.portal.withdrawMyPermit(c, u, id, b || {}); }
  /* ---- MY ANIMALS --------------------------------------------------------
     The answer to "is my dog registered", which a council otherwise gives on
     the telephone. Reads and one payment. The incident register and the pound
     are deliberately not reachable from here at all: an attack report names an
     injured person, and an animal in a pound is a conversation rather than a
     row. See the note on PortalService.myAnimals. */
  @Get('animals') myAnimals(@Council() c: string, @PortalUser() u: any) {
    return this.portal.myAnimals(c, u);
  }

  @Get('animals/:id') myAnimal(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) {
    return this.portal.myAnimal(c, u, id);
  }

  @Get('animals/:id/fees') myAnimalFees(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) {
    return this.portal.myAnimalFees(c, u, id);
  }

  @RateLimit(CARD_RATE) @Post('animals/:id/pay') payAnimal(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) {
    return this.portal.payAnimal(c, u, id, b);
  }

  /* ---- PENALTY NOTICES ---------------------------------------------------
     A resident reads the notices issued to them and what is left to pay. There
     is one write and it is a payment. A REVIEW is deliberately not a form here:
     it is a submission with a statutory decision attached, and a product that
     accepted one into a database nobody watches would have taken away the
     person's right without anybody deciding anything. The screen gives them the
     council's own wording for how to ask. */
  @Get('infringements') myInfringements(@Council() c: string, @PortalUser() u: any) {
    return this.portal.myInfringements(c, u);
  }

  @Get('infringements/:id') myInfringement(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) {
    return this.portal.myInfringement(c, u, id);
  }

  @Get('infringements/:id/fees') myInfringementFees(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) {
    return this.portal.myInfringementFees(c, u, id);
  }

  /* CARD_RATE, the same limit the permit, venue and rates card routes carry: a
     route that takes a card is a route somebody will try card numbers against,
     and the limit is what makes that expensive rather than free. */
  @RateLimit(CARD_RATE) @Post('infringements/:id/pay') payInfringement(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) {
    return this.portal.payInfringement(c, u, id, b);
  }

  /* ---- Regulatory orders and notices ------------------------------------
     TWO WRITES HERE AND THEY ARE DIFFERENT IN KIND. The payment is the one
     every module has. The REPRESENTATION is not: it is the person answering a
     notice of intention inside the period the Act gives them, which is a step
     in a statutory process rather than a message to the council. It lands in
     the register as a representation, the council has to consider it before it
     decides, and the suite proves that the decision is refused while it sits
     unconsidered. A product that took it as an enquiry into a mailbox would
     have quietly removed the person's one chance to be heard.

     THERE IS NO APPEAL FORM, deliberately, and for the reason there is no
     review form on a penalty notice: an appeal against an order is lodged in
     the Land and Environment Court and not with the council, so a form here
     would look like one and do nothing. The screen gives them the council's own
     wording and the period. */
  @Get('orders') myOrders(@Council() c: string, @PortalUser() u: any) {
    return this.portal.myOrders(c, u);
  }

  @Get('orders/:id') myOrder(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) {
    return this.portal.myOrder(c, u, id);
  }

  @Get('orders/:id/fees') myOrderFees(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) {
    return this.portal.myOrderFees(c, u, id);
  }

  @Post('orders/:id/representations') addOrderRepresentation(
    @Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) {
    return this.portal.addOrderRepresentation(c, u, id, b);
  }

  /* CARD_RATE, the same limit every other card route here carries. */
  @RateLimit(CARD_RATE) @Post('orders/:id/pay') payOrder(
    @Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) {
    return this.portal.payOrder(c, u, id, b);
  }

  /* ---- Regulated premises ------------------------------------------------
     THE ONE WRITE THAT IS NOT A PAYMENT is the request to review a score, and
     it is the reason this surface exists: the window is seven days, and a
     business that spends two of them finding the right form has lost two. It is
     handed straight to the health module, so the window, the four grounds, the
     refusal of a second open review and the warning that a review can LOWER the
     rating are decided in one place rather than twice.

     THERE IS NO FORM FOR THE CONSENT TO PUBLISH, deliberately. Whether a council
     may put a rating on its website is an agreement the proprietor gives the
     council and an officer records; a toggle in an app would be an opt-out that
     gets switched off in the week a premises scores badly, which is not the same
     thing at all. The screen shows them what the council currently holds. */
  @Get('premises') myPremises(@Council() c: string, @PortalUser() u: any) {
    return this.portal.myPremises(c, u);
  }

  @Get('premises/:id') myPremisesDetail(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) {
    return this.portal.myPremisesDetail(c, u, id);
  }

  @Get('premises/:id/fees') premisesFees(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) {
    return this.portal.myPremisesFees(c, u, id);
  }

  @Post('premises/:id/review') requestPremisesReview(
    @Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) {
    return this.portal.requestPremisesReview(c, u, id, b);
  }

  /* CARD_RATE, the same limit every other card route here carries. */
  @RateLimit(CARD_RATE) @Post('premises/:id/pay') payPremises(
    @Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) {
    return this.portal.payPremises(c, u, id, b);
  }

  /* ---- Swimming pools and fire safety -------------------------------------
     THE POOLS HALF IS READ ONLY, and that is not an omission. A resident makes
     no write against a pool: they cannot certify their own barrier, they cannot
     exempt it, and recording that the gate has been fixed is a statement the
     council takes from an inspection rather than from a form. What they get is
     the answer to the question they ring up with, which is when it is next due
     and what the council found last time.

     THE ONE WRITE IS LODGING A FIRE SAFETY STATEMENT, and it is OFF unless the
     council turns it on. The reason is in the module: a statement is a signed
     instrument carrying a practitioner's accreditation, and a form without the
     document behind it is a record of a form. Where it is on, it is handed
     straight to the module, so the window, the self-signing check and the rule
     that the due date does not move until the council accepts it are decided
     once rather than twice. */
  @Get('pools') myPools(@Council() c: string, @PortalUser() u: any) {
    return this.portal.myPools(c, u);
  }

  @Get('pools/:id') myPoolDetail(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) {
    return this.portal.myPoolDetail(c, u, id);
  }

  @Get('fire-safety') myFireBuildings(@Council() c: string, @PortalUser() u: any) {
    return this.portal.myFireBuildings(c, u);
  }

  @Get('fire-safety/:id') myFireBuildingDetail(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) {
    return this.portal.myFireBuildingDetail(c, u, id);
  }

  @Post('fire-safety/:id/statements') lodgeFireStatement(
    @Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) {
    return this.portal.lodgeFireStatement(c, u, id, b);
  }

  /* ---- Sundry invoices and the debtor's own account ------------------------
     THE TWO WRITES ARE THE POINT. A question about an invoice stops the council
     chasing that invoice, and an arrangement asked for takes the debtor out of
     the recovery run while somebody decides it. Both are handed straight to the
     collections module so the window, the smallest instalment this council
     accepts and the one-live-arrangement rule are decided once.

     THE STATEMENT IS RENDERED BY THE LEDGER, so the figures on the one a debtor
     prints and the one an officer prints cannot differ. `?format=pdf` works on
     it like every other printed document here. */
  @Get('invoices') myInvoices(@Council() c: string, @PortalUser() u: any) {
    return this.portal.myInvoices(c, u);
  }

  @Get('invoices/accounts/:debtorId/fees') myInvoiceFees(
    @Council() c: string, @PortalUser() u: any, @Param('debtorId') id: string) {
    return this.portal.myInvoiceFees(c, u, id);
  }

  @Get('invoices/accounts/:debtorId/statement') @Header('Content-Type', 'text/html; charset=utf-8')
  myStatement(@Council() c: string, @PortalUser() u: any, @Param('debtorId') id: string) {
    return this.portal.myStatementHtml(c, u, id);
  }

  @Post('invoices/accounts/:debtorId/arrangement') askForArrangement(
    @Council() c: string, @PortalUser() u: any, @Param('debtorId') id: string, @Body() b: any) {
    return this.portal.askForArrangement(c, u, id, b);
  }

  /* CARD_RATE, the same limit every other card route here carries. */
  @RateLimit(CARD_RATE) @Post('invoices/accounts/:debtorId/pay') payMyInvoices(
    @Council() c: string, @PortalUser() u: any, @Param('debtorId') id: string, @Body() b: any) {
    return this.portal.payMyInvoices(c, u, id, b);
  }

  @Get('invoices/:id') myInvoice(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) {
    return this.portal.myInvoice(c, u, id);
  }

  @Post('invoices/:id/query') queryMyInvoice(
    @Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) {
    return this.portal.queryMyInvoice(c, u, id, b);
  }

  @Get('permits/:id/fees') permitFees(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.portal.myPermitFees(c, u, id); }
  /* CARD_RATE, the same limit the venue and rates card routes carry. A route that
     takes a card is a route somebody will try card numbers against, and the
     limit is what makes that expensive rather than free. */
  @RateLimit(CARD_RATE) @Post('permits/:id/pay') payPermit(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) { return this.portal.payPermit(c, u, id, b); }

  /* ---- Development applications (the resident WATCHES, the state LODGES) ----
     There is no POST that creates an application and there will not be one: a DA
     or a CDC is lodged on the NSW Planning Portal, and a second front door would
     be a lodgement the state never receives. `lodgement` is how the app knows
     where to send them. */
  @Get('planning/lodgement') planningLodgement(@Council() c: string) { return this.portal.planningLodgement(c); }
  @Get('development-applications') developmentApplications(@Council() c: string, @PortalUser() u: any) { return this.portal.myDevelopmentApplications(c, u); }
  @Get('development-applications/:id') developmentApplication(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.portal.myDevelopmentApplication(c, u, id); }
  @Get('development-applications/:id/fees') developmentApplicationFees(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.portal.myDevelopmentApplicationFees(c, u, id); }
  /* WHAT THE CONTRIBUTION PAID FOR. An applicant could see the amount and
     nothing else, and the two questions they ring up with are the other two:
     why the figure on the consent is not the figure payable today (indexation,
     which this product has always done and never explained), and what the money
     is for (the works schedule of the plan it was levied under, which the
     council adopted after exhibiting it publicly). The plan's own POSITION is
     withheld: whether a plan can fund its schedule is the council's to answer
     for. */
  @Get('development-applications/:id/contributions') developmentApplicationContributions(
    @Council() c: string, @PortalUser() u: any, @Param('id') id: string) {
    return this.portal.myApplicationContributions(c, u, id);
  }
  /* CARD_RATE, the same limit every card route in this controller carries: a
     route that takes a card is a route somebody will try card numbers against. */
  @RateLimit(CARD_RATE) @Post('development-applications/:id/pay') payDevelopmentApplication(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) { return this.portal.payDevelopmentApplication(c, u, id, b); }
  /* Connecting an application lodged on the Planning Portal to the resident's
     account. WRITE_RATE rather than LODGE_RATE, and the limit matters more here
     than on most routes: this is the one place a reference typed by a resident
     is looked up, so it is the one place somebody would try typing a thousand of
     them. It answers the same sentence whatever the reason, so there is nothing
     to learn from doing so, and the limit makes it slow as well as useless. */
  @RateLimit(WRITE_RATE) @Post('development-applications/track') trackDevelopmentApplication(@Council() c: string, @PortalUser() u: any, @Body() b: any) { return this.portal.trackDevelopmentApplication(c, u, b || {}); }
  /* And taking it back off. It removes only the party row the app itself
     created, so a resident cannot delete themselves out of an application an
     officer deliberately named them on — that is a record of who the council
     told what, and it is not theirs to edit. */
  @RateLimit(WRITE_RATE) @Post('development-applications/:id/untrack') untrackDevelopmentApplication(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.portal.untrackDevelopmentApplication(c, u, id); }

  // ---- Waste bookings (resident books, edits, cancels, confirms their own) ----
  @Get('waste-types') wasteTypes(@Council() c: string) { return this.portal.wasteTypesForResident(c); }
  /**
   * Which days the app's booking calendar may offer. Without this the app had no
   * way to know which weekdays run, which are full, or how much notice the type
   * needs, so it offered every day and the server rejected nearly all of them.
   */
  @Get('waste-bookable-days') wasteBookableDays(@Council() c: string, @PortalUser() u: any, @Query('typeId') typeId?: string, @Query('bookingId') bookingId?: string, @Query('from') from?: string, @Query('to') to?: string) {
    return this.portal.wasteBookableDays(c, u, { typeId, bookingId, from, to });
  }
  @Get('waste-allowance') wasteAllowance(@Council() c: string, @PortalUser() u: any, @Query('propertyId') propertyId: string, @Query('date') date?: string) { return this.portal.wasteAllowance(c, u, propertyId, date); }
  @Get('waste-noticeboard') wasteNoticeboard(@Council() c: string, @PortalUser() u: any) { return this.portal.wasteNoticeboard(c, u); }
  @Post('waste-noticeboard/:id/withdraw') withdrawNotice(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.portal.withdrawMyNoticeboardListing(c, u, id); }
  /**
   * A listing's photo. Reachable with the signed ticket the list response
   * embedded, because a browser <img> cannot carry an Authorization header —
   * the resident app previously pointed at the STAFF attachment route, which no
   * resident could ever load.
   */
  @PortalTicketAllowed()
  @Get('waste-noticeboard/:id/photo') async noticeboardPhoto(@Council() c: string, @Param('id') id: string, @Res() res: Response) {
    await this.sendPhoto(res, await this.portal.noticeboardPhoto(c, id), `noticeboard photo ${id}`);
  }
  @Get('waste-bookings') wasteBookings(@Council() c: string, @PortalUser() u: any) { return this.portal.myWasteBookings(c, u); }
  @Get('waste-bookings/:id') wasteBooking(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.portal.myWasteBooking(c, u, id); }
  // LODGE_RATE, not WRITE_RATE: booking a collection is walked in bulk by the
  // suite that proves the calendar offers exactly the days the booking accepts —
  // one request per day of the window — which is legitimate traffic of the same
  // shape as the service-request wizard loop.
  @RateLimit(LODGE_RATE) @Post('waste-bookings') createWasteBooking(@Council() c: string, @PortalUser() u: any, @Body() b: any) { return this.portal.createWasteBooking(c, u, b); }
  @Post('waste-bookings/:id/edit') editWasteBooking(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) { return this.portal.editWasteBooking(c, u, id, b); }
  @Post('waste-bookings/:id/cancel') cancelWasteBooking(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) { return this.portal.cancelWasteBooking(c, u, id, b?.reason); }
  @Post('waste-bookings/:id/confirm') confirmWasteDraft(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.portal.confirmWasteDraft(c, u, id); }
  @RateLimit(UPLOAD_RATE) @Post('waste-bookings/:id/photo') addWastePhoto(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) { return this.portal.addWasteBookingPhoto(c, u, id, b); }
  /** The photo on the resident's own booking, via the signed ticket in the
   *  booking detail — the ticket proves identity, the handler re-checks that the
   *  booking really is theirs before it returns a byte. */
  @PortalTicketAllowed()
  @Get('waste-bookings/:id/photo') async wastePhoto(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Query('n') n: string | undefined, @Res() res: Response) {
    const idx = n === undefined || n === '' ? undefined : Number(n);
    await this.sendPhoto(res, await this.portal.wasteBookingPhoto(c, u, id, idx), `waste booking photo ${id}`);
  }

  // ---- Consultations (public engagement hub) ----
  // Browsing is open to everyone; participating requires a signed-in resident.
  // Rate-limited per client IP (public) or per resident (participation) so the
  // unauthenticated surface can't be used to spam registrations, inflate view
  // counts or flood the moderation queue.
  @PortalPublic() @RateLimit({ limit: 120 }) @Get('consultations') consultations(@Council() c: string) { return this.portal.publicConsultations(c); }
  // Public to read, but the resident is passed through when one is signed in so
  // the page can also report their own subscription and survey history.
  @PortalPublic() @RateLimit({ limit: 120 }) @Get('consultations/:idOrSlug') consultation(@Council() c: string, @PortalUser() u: any, @Param('idOrSlug') idOrSlug: string) { return this.portal.publicConsultation(c, idOrSlug, u); }
  @PortalPublic() @RateLimit({ limit: 60 }) @Post('consultations/:id/view') consultationView(@Council() c: string, @Param('id') id: string) { return this.portal.recordConsultationView(c, id); }
  @RateLimit({ limit: 30, scope: 'user' }) @Post('consultations/:id/subscribe') consultationSubscribe(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) { return this.portal.subscribeConsultation(c, u, id, b?.subscribe !== false); }
  @RateLimit({ limit: 20, scope: 'user' }) @Post('consultations/:id/comments') consultationComment(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) { return this.portal.commentOnConsultation(c, u, id, b?.body); }
  @RateLimit({ limit: 30, scope: 'user' }) @Post('surveys/:id/respond') surveyRespond(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) { return this.portal.respondToConsultation(c, u, id, b); }

  /* ---- How the app is being run: installed, or in a browser tab -------------
   * Deliberately NOT public, and deliberately takes no identifier. The resident
   * must be signed in — which costs nothing, because push (the only reason this
   * number exists) is a signed-in feature — and the handler then writes a bare
   * counter with no reference back to them. See 0210_resident_app_reach.sql for
   * why the table cannot hold anything about a person, and InstallPrompt.tsx for
   * why the app reports at most once a day.
   *
   * `@PortalUser()` is taken and never passed on: it is here so the guard runs,
   * not so the caller is recorded. */
  @RateLimit({ limit: 5, scope: 'user' }) @Post('app-reach')
  appReach(@Council() c: string, @PortalUser() _u: any, @Body() b: any) {
    return this.portal.recordAppReach(c, b?.platform, b?.displayMode);
  }
}
