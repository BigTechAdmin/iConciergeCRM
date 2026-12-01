import { Body, Controller, Get, Header, NotFoundException, Param, Post, Query, Res, UseGuards } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, Public, RequirePermission } from '../auth/auth.decorators';
import { RateLimit } from '../common/rate-limit.guard';
import { PortalAuthGuard } from '../portal/portal.guard';
import { PortalUser } from '../portal/portal.decorators';
import { SurveysService } from './surveys.service';
import { SurveyRuntimeService } from './survey-runtime.service';
import { SurveyReportService } from './survey-report.service';
import { SURVEY_JS, surveyPage } from './survey-page';

/** Surveys for the officers who build, send and report on them (build 44), under Community Engagement.
 *  Reading needs the module; designing needs community.surveys; sending invitations needs community.send. */
@PermModule('community')
@Controller('api/surveys')
export class SurveysController {
  constructor(private readonly svc: SurveysService, private readonly report: SurveyReportService) {}
  @Get() list(@Council() c: string, @ActingUser() u: string | null, @Query() q: any) { return this.svc.list(c, u || null, q || {}); }
  @Get('settings') settings(@Council() c: string) { return this.svc.settings(c); }
  @Post('settings') @RequirePermission('community.surveys') saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveSettings(c, u || null, b || {}); }
  @Get('library') library(@Council() c: string, @ActingUser() u: string | null) { return this.svc.library(c, u || null); }
  @Post('library') @RequirePermission('community.surveys') saveLibrary(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveLibrary(c, u || null, b || {}); }
  @Get('trigger-choices') choices(@Council() c: string) { return this.svc.triggerChoices(c); }
  @Get('across') across(@Council() c: string, @ActingUser() u: string | null, @Query() q: any) { return this.report.across(c, u || null, q || {}); }
  @Post('run-triggers') @RequirePermission('community.send') runTriggers(@Council() c: string) { return this.svc.runTriggers(c); }
  @Post('send-reminders') @RequirePermission('community.send') reminders(@Council() c: string) { return this.svc.sendReminders(c); }
  @Post() @RequirePermission('community.surveys') save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.save(c, u || null, b || {}); }
  @Get(':id') get(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.get(c, u || null, id); }
  @Post(':id/structure') @RequirePermission('community.surveys') structure(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.saveStructure(c, u || null, id, b || {}); }
  @Post(':id/status') @RequirePermission('community.surveys') status(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setStatus(c, u || null, id, String(b?.action || '')); }
  @Post(':id/copy') @RequirePermission('community.surveys') copy(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.copy(c, u || null, id); }
  @Get(':id/distribution') distribution(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.distribution(c, u || null, id); }
  @Get(':id/qr') qr(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Query('format') f: string) { return this.svc.qr(c, u || null, id, f === 'svg' ? 'svg' : 'png'); }
  @Get(':id/invitations') invitations(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.invitations(c, u || null, id); }
  @Post(':id/invite') @RequirePermission('community.send') invite(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.invite(c, u || null, id, b || {}); }
  @Get(':id/triggers') triggers(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.triggers(c, u || null, id); }
  @Post(':id/triggers') @RequirePermission('community.surveys') saveTrigger(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.saveTrigger(c, u || null, id, b || {}); }
  @Get(':id/dashboard') dashboard(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Query() q: any) { return this.report.dashboard(c, u || null, id, q || {}); }
  @Get(':id/responses') responses(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Query() q: any) { return this.report.responses(c, u || null, id, q || {}); }
  @Get(':id/responses/:rid') response(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Param('rid') rid: string) { return this.report.responseDetail(c, u || null, id, rid); }
  @Get(':id/files/:aid') file(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Param('aid') aid: string) { return this.report.file(c, u || null, id, aid); }
  @Get(':id/text/:qid') text(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Param('qid') qid: string, @Query() q: any) { return this.report.textAnswers(c, u || null, id, qid, q || {}); }
  @Post(':id/analyse') @RequirePermission('community.surveys') analyse(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.report.analyse(c, u || null, id); }
  @Get(':id/export') @RequirePermission('community.surveys') exportResponses(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Query() q: any) { return this.report.exportResponses(c, u || null, id, q || {}); }
}

/** The public survey: link, QR code and invitations. No sign in; the token is the key. */
@Controller('api/public/surveys')
export class PublicSurveyController {
  constructor(private readonly run: SurveyRuntimeService) {}
  @Public() @Get('survey.js') @Header('Content-Type', 'text/javascript; charset=utf-8') @Header('Cache-Control', 'public, max-age=300') js() { return SURVEY_JS; }
  @Public() @RateLimit({ limit: 60, windowMs: 60_000 }) @Get(':council/i/:token/data') invData(@Param('council') c: string, @Param('token') t: string, @Query('lang') l: string) { return this.run.openInvitation(c, t, l); }
  @Public() @RateLimit({ limit: 30, windowMs: 60_000 }) @Get(':council/i/:token') @Header('Content-Type', 'text/html; charset=utf-8') invPage(@Param('council') c: string, @Param('token') t: string) { return this.run.openInvitation(c, t).then((d) => surveyPage(c, 'invite', t, d.survey.title, d.survey.language)); }
  @Public() @RateLimit({ limit: 20, windowMs: 60_000 }) @Post(':council/i/:token/start') invStart(@Param('council') c: string, @Param('token') t: string, @Body() b: any) { return this.run.start(c, { invitationToken: t }, { lang: b?.lang }); }
  @Public() @RateLimit({ limit: 120, windowMs: 60_000 }) @Get(':council/r/:resume') state(@Param('council') c: string, @Param('resume') r: string, @Query('lang') l: string) { return this.run.state(c, r, { lang: l }); }
  @Public() @RateLimit({ limit: 120, windowMs: 60_000 }) @Post(':council/r/:resume/page') page(@Param('council') c: string, @Param('resume') r: string, @Body() b: any) { return this.run.savePage(c, r, b || {}, {}); }
  @Public() @RateLimit({ limit: 60, windowMs: 60_000 }) @Get(':council/:token/logo') async logo(@Param('council') c: string, @Param('token') t: string, @Res() res: any) {
    const l = await this.run.logo(c, t);
    res.setHeader('Content-Type', l.contentType); res.setHeader('Cache-Control', 'public, max-age=3600');
    if (l.contentType === 'image/svg+xml') res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
    res.end(l.data);
  }
  @Public() @RateLimit({ limit: 30, windowMs: 60_000 }) @Get(':council/:token/page') @Header('Content-Type', 'text/html; charset=utf-8') publicPage(@Param('council') c: string, @Param('token') t: string, @Query('c') ch: string) { return this.run.openPublic(c, t).then((d) => surveyPage(c, 'public', t, d.survey.title, d.survey.language, ch === 'qr' ? 'qr' : 'link')); }
  @Public() @RateLimit({ limit: 20, windowMs: 60_000 }) @Post(':council/:token/start') start(@Param('council') c: string, @Param('token') t: string, @Body() b: any) { return this.run.start(c, { publicToken: t }, { lang: b?.lang, channel: b?.channel === 'qr' ? 'qr' : 'link' }); }
  @Public() @RateLimit({ limit: 60, windowMs: 60_000 }) @Get(':council/:token') open(@Param('council') c: string, @Param('token') t: string, @Query('lang') l: string) { return this.run.openPublic(c, t, l); }
}

const WRITE = { limit: Number(process.env.PORTAL_WRITE_RATE_LIMIT ?? 30), windowMs: 60_000, scope: 'user' as const };

/** Surveys in the portal and the resident app. A response on an authenticated survey is the signed-in resident's own. */
@Public()
@UseGuards(PortalAuthGuard)
@Controller('api/portal/surveys')
export class PortalSurveysController {
  constructor(private readonly run: SurveyRuntimeService) {}
  private me(u: any): string { if (!u?.customerId) throw new NotFoundException('Sign in first.'); return u.customerId; }
  @Get() list(@Council() c: string, @PortalUser() u: any) { return this.run.portalList(c, this.me(u)); }
  @RateLimit(WRITE) @Post(':id/start') start(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Body() b: any) { return this.run.start(c, { surveyId: id }, { customerId: this.me(u), lang: b?.lang, channel: b?.channel === 'portal' ? 'portal' : 'app' }); }
  @RateLimit(WRITE) @Post('invitations/:token/start') startInvitation(@Council() c: string, @PortalUser() u: any, @Param('token') t: string, @Body() b: any) { return this.run.start(c, { invitationToken: t }, { customerId: this.me(u), lang: b?.lang }); }
  @Get('responses/:resume') state(@Council() c: string, @PortalUser() u: any, @Param('resume') r: string, @Query('lang') l: string) { return this.run.state(c, r, { customerId: this.me(u), lang: l }); }
  @RateLimit(WRITE) @Post('responses/:resume/page') page(@Council() c: string, @PortalUser() u: any, @Param('resume') r: string, @Body() b: any) { return this.run.savePage(c, r, b || {}, { customerId: this.me(u) }); }
}
