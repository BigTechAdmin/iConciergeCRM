import { Body, Controller, Get, Header, NotFoundException, Param, Post, Query, Res, UseGuards } from '@nestjs/common';
import { Response } from 'express';
import { Council } from '../common/council.decorator';
import { CurrentUser, PermModule, Public, RequirePermission } from '../auth/auth.decorators';
import { PortalAuthGuard } from '../portal/portal.guard';
import { PortalUser } from '../portal/portal.decorators';
import { RateLimit } from '../common/rate-limit.guard';
import { PortalService } from '../portal/portal.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { sendInertFileStream } from '../common/file-response';
import { inertFileHeaders } from '../common/upload-types';
import { TenantService } from '../database/tenant.service';
import { CgrantService } from './cgrant.service';
import { CgrantAssessService } from './cgrant-assess.service';
import { CgrantFundingService } from './cgrant-funding.service';
import { Actor } from './cgrant.shared';

const actor = (u: any): Actor => ({ id: u?.id || null, permissions: u?.permissions || [], displayName: u?.displayName || null });

/**
 * Community grants for staff (build 42), part of Community Engagement:
 * @PermModule('community') gives reads on community.view and writes on
 * community.edit. Configuring programs, rounds and panels and recording a
 * council resolution need community.grants; deciding as the delegate needs
 * community.grantapprove; paying milestones and raising refunds needs
 * community.grantpay. Moderation is for the panel chair or community.grants,
 * checked in the service.
 */
@PermModule('community')
@Controller('api/community-grants')
export class CgrantController {
  constructor(private readonly svc: CgrantService, private readonly assess: CgrantAssessService, private readonly funding: CgrantFundingService) {}

  @Get('lookups') lookups(@Council() c: string) { return this.svc.lookups(c); }
  @Get('programs') programs(@Council() c: string) { return this.svc.programs(c); }
  @Post('programs') @RequirePermission('community.grants') saveProgram(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.svc.saveProgram(c, u?.id || null, b || {}); }
  @Get('rounds') rounds(@Council() c: string, @Query() q: any) { return this.svc.rounds(c, q || {}); }
  @Post('rounds') @RequirePermission('community.grants') saveRound(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.svc.saveRound(c, u?.id || null, b || {}); }
  @Get('rounds/:id') round(@Council() c: string, @Param('id') id: string) { return this.svc.round(c, id); }
  @Post('rounds/:id/action') @RequirePermission('community.grants') roundAction(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.svc.roundAction(c, u?.id || null, id, String(b?.action || '')); }
  @Post('rounds/:id/panel') @RequirePermission('community.grants') panel(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.svc.setPanel(c, u?.id || null, id, b || {}); }
  @Post('rounds/:id/invites') @RequirePermission('community.grants') invites(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.svc.setInvites(c, u?.id || null, id, b || {}); }
  @Get('rounds/:id/moderation') moderation(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string) { return this.assess.moderation(c, actor(u), id); }
  /* The decision on the ranked list, by the delegate or by council resolution. Two routes so each carries its own permission. */
  @Post('rounds/:id/approve') @RequirePermission('community.grantapprove') approve(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.assess.decide(c, actor(u), id, { ...(b || {}), route: 'delegate' }); }
  @Post('rounds/:id/resolution') @RequirePermission('community.grants') resolution(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.assess.decide(c, actor(u), id, { ...(b || {}), route: 'council' }); }
  @Get('rounds/:id/budget') budget(@Council() c: string, @Param('id') id: string) { return this.funding.budget(c, id); }
  @Get('journal') @Header('Content-Type', 'text/csv; charset=utf-8') @Header('Content-Disposition', 'attachment; filename="community-grants-journal.csv"') journal(@Council() c: string, @Query('roundId') r?: string) { return this.funding.journal(c, r); }
  @Get('organisations') organisations(@Council() c: string, @Query('q') q?: string) { return this.svc.organisations(c, q); }
  @Get('applications') applications(@Council() c: string, @Query() q: any) { return this.svc.applications(c, q || {}); }
  @Post('applications/assign') assign(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.svc.assign(c, actor(u), b || {}); }
  @Get('applications/:id') application(@Council() c: string, @Param('id') id: string) { return this.svc.application(c, id); }
  @Get('applications/:id/score-history') history(@Council() c: string, @Param('id') id: string) { return this.assess.scoreHistory(c, id); }
  @Post('applications/:id/eligibility') eligibility(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.svc.decideEligibility(c, actor(u), id, b || {}); }
  @Post('applications/:id/moderate') moderate(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.assess.moderate(c, actor(u), id, b || {}); }
  @Post('applications/:id/recommend') recommend(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.assess.recommend(c, actor(u), id, b || {}); }
  @Get('awards') awards(@Council() c: string, @Query() q: any) { return this.funding.awards(c, q || {}); }
  @Get('awards/:id') award(@Council() c: string, @Param('id') id: string) { return this.funding.award(c, id); }
  @Get('awards/:id/agreement') @Header('Content-Type', 'text/html; charset=utf-8') agreement(@Council() c: string, @Param('id') id: string) { return this.funding.agreementHtml(c, id); }
  @Post('awards/:id/terms') terms(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.funding.setTerms(c, actor(u), id, b || {}); }
  @Post('awards/:id/issue') issue(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string) { return this.funding.issueAgreement(c, actor(u), id); }
  @Post('awards/:id/cancel') @RequirePermission('community.grants') cancel(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.funding.cancel(c, actor(u), id, b?.reason); }
  @Post('milestones/:id/pay') @RequirePermission('community.grantpay') pay(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string) { return this.funding.pay(c, actor(u), id); }
  @Post('reports/:id/review') review(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.funding.review(c, actor(u), id, b || {}); }
  @Post('reminders/run') @RequirePermission('community.grants') remind(@Council() c: string) { return this.assess.remind(c); }
}

/**
 * Grant assessments in My Workspace (build 42). Anybody signed in, and every
 * route is the signed-in person's own assignment: no PermModule, because
 * nothing here reaches an application that was not given to them, and nothing
 * at all once they declare a conflict.
 */
@Controller('api/me/grant-assessments')
export class MyGrantAssessmentsController {
  constructor(private readonly assess: CgrantAssessService, private readonly attachments: AttachmentsService, private readonly tenant: TenantService) {}
  @Get() mine(@Council() c: string, @CurrentUser() u: any) { return this.assess.mine(c, actor(u)); }
  @Get(':id') open(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string) { return this.assess.open(c, actor(u), id); }
  @Post(':id/declare') declare(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.assess.declare(c, actor(u), id, b || {}); }
  @Post(':id/scores') score(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.assess.score(c, actor(u), id, b || {}); }
  /** A supporting document of an application given to this assessor, who has declared no conflict. */
  @Get(':id/documents/:docId') async doc(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Param('docId') docId: string, @Res() res: Response) {
    const a = await this.assess.open(c, actor(u), id);
    if (!a.application) throw new NotFoundException('That document was not found.');
    const f = await this.attachments.open(c, docId);
    if (f.entityCode !== 'grant_application' || f.recordId !== a.application.id) throw new NotFoundException('That document was not found.');
    const body = await f.body();
    if (body.kind === 'stream') { await sendInertFileStream(res, f.contentType, f.fileName, body.stream, `grant document ${docId}`, body.size); return; }
    res.set(inertFileHeaders(f.contentType, f.fileName)); res.send(body.data);
    void this.tenant;
  }
}

/**
 * Community grants in the resident app (build 42), under Have Your Say: the
 * council's 'consultations' resident module switch governs it. Every route is
 * scoped to organisations the signed-in resident is an active member of.
 */
const WRITE = { limit: Number(process.env.PORTAL_WRITE_RATE_LIMIT ?? 30), windowMs: 60_000, scope: 'user' as const };
const UPLOAD = { limit: Number(process.env.PORTAL_UPLOAD_RATE_LIMIT ?? 20), windowMs: 60_000, scope: 'user' as const };

@Public()
@UseGuards(PortalAuthGuard)
@Controller('api/portal/grants')
export class PortalGrantsController {
  constructor(private readonly svc: CgrantService, private readonly funding: CgrantFundingService, private readonly portal: PortalService) {}
  private me(u: any): string { if (!u?.customerId) throw new NotFoundException('Sign in to apply for a grant.'); return u.customerId; }
  private on(c: string) { return this.portal.assertResidentModule(c, 'consultations', 'Community Consultations'); }

  @Get() home(@Council() c: string, @PortalUser() u: any) { const me = this.me(u); return this.on(c).then(() => this.svc.portalHome(c, me)); }
  @RateLimit(WRITE) @Post('organisations') createOrg(@Council() c: string, @PortalUser() u: any, @Body() b: any) { const me = this.me(u); return this.on(c).then(() => this.svc.createOrganisation(c, me, b || {})); }
  @RateLimit(WRITE) @Post('organisations/:id') updateOrg(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) { const me = this.me(u); return this.on(c).then(() => this.svc.updateOrganisation(c, me, id, b || {})); }
  @RateLimit(WRITE) @Post('organisations/:id/members') invite(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) { const me = this.me(u); return this.on(c).then(() => this.svc.inviteMember(c, me, id, b?.email)); }
  @RateLimit(WRITE) @Post('organisations/:id/members/:memberId/remove') removeMember(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Param('memberId') m: string) { const me = this.me(u); return this.on(c).then(() => this.svc.removeMember(c, me, id, m)); }
  @RateLimit(WRITE) @Post('invitations/:id/accept') acceptInvite(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { const me = this.me(u); return this.on(c).then(() => this.svc.acceptInvitation(c, me, id)); }
  @Get('rounds/:id/check') check(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Query('organisationId') o: string) { const me = this.me(u); return this.on(c).then(() => this.svc.portalCheck(c, me, id, o)); }
  @Get('rounds/:id/form') form(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { const me = this.me(u); return this.on(c).then(() => this.svc.roundForm(c, me, id)); }
  @RateLimit(WRITE) @Post('applications') start(@Council() c: string, @PortalUser() u: any, @Body() b: any) { const me = this.me(u); return this.on(c).then(() => this.svc.startApplication(c, me, b || {})); }
  @Get('applications/:id') application(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { const me = this.me(u); return this.on(c).then(() => this.svc.portalApplication(c, me, id)); }
  @RateLimit(WRITE) @Post('applications/:id') save(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) { const me = this.me(u); return this.on(c).then(() => this.svc.saveDraft(c, me, id, b || {})); }
  @RateLimit(UPLOAD) @Post('applications/:id/documents') addDoc(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) { const me = this.me(u); return this.on(c).then(() => this.svc.addDocument(c, me, id, b || {})); }
  @RateLimit(WRITE) @Post('applications/:id/documents/:docId/remove') removeDoc(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Param('docId') d: string) { const me = this.me(u); return this.on(c).then(() => this.svc.removeDocument(c, me, id, d)); }
  @RateLimit(WRITE) @Post('applications/:id/submit') submit(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { const me = this.me(u); return this.on(c).then(() => this.svc.submit(c, me, id)); }
  @RateLimit(WRITE) @Post('applications/:id/withdraw') withdraw(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) { const me = this.me(u); return this.on(c).then(() => this.svc.withdraw(c, me, id, b?.reason)); }
  @RateLimit(WRITE) @Post('awards/:id/accept') accept(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { const me = this.me(u); return this.on(c).then(() => this.funding.accept(c, me, id)); }
  @RateLimit(WRITE) @Post('awards/:id/reports') report(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) { const me = this.me(u); return this.on(c).then(() => this.funding.submitReport(c, me, id, b || {})); }
}
