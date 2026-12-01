import { Body, Controller, Get, Header, Param, Post } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, Public, RequirePermission } from '../auth/auth.decorators';
import { RateLimit } from '../common/rate-limit.guard';
import { RecruitmentService } from './recruitment.service';
import { NewStarterService } from './new-starter.service';

@PermModule('people')
@Controller('api/recruitment')
export class RecruitmentController {
  constructor(private readonly svc: RecruitmentService, private readonly ns: NewStarterService) {}

  // ---- offer and contract letters (WP09.02) ----
  @Get('letter-templates') letterTemplates(@Council() c: string) { return this.ns.templates(c); }
  @Post('letter-templates') saveLetterTemplate(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.ns.saveTemplate(c, u || null, b || {}); }
  @Get('applications/:id/letters') letters(@Council() c: string, @Param('id') id: string) { return this.ns.letters(c, id); }
  @Post('applications/:id/letters') generateLetter(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.ns.generate(c, u || null, id, b || {}); }
  @Get('letters/:id/print') @Header('Content-Type', 'text/html; charset=utf-8') letterHtml(@Council() c: string, @Param('id') id: string) { return this.ns.letterHtml(c, id); }
  @Post('letters/:id/send') sendLetter(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.ns.send(c, u || null, id, b || {}); }
  @Post('letters/:id/response') letterResponse(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.ns.respond(c, u || null, id, b || {}); }

  // ---- the new starter's own details (WP09.02) ----
  @Post('onboarding/:id/new-starter-invite') inviteNewStarter(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.ns.invite(c, u || null, id, b || {}); }
  @Get('onboarding/:id/new-starter') newStarterEntry(@Council() c: string, @Param('id') id: string) { return this.ns.entry(c, id); }
  @Post('onboarding/:id/new-starter/apply') @RequirePermission('payroll.bank_details')
  applyNewStarter(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.ns.apply(c, u || null, id); }

  // ---- requisitions ----
  @Get('requisitions') requisitions(@Council() c: string) { return this.svc.requisitions(c); }
  @Get('requisitions/:id') requisition(@Council() c: string, @Param('id') id: string) { return this.svc.requisition(c, id); }
  @Post('requisitions') saveRequisition(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveRequisition(c, u || null, b);
  }

  // ---- application pipeline ----
  @Post('applications') addApplication(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.addApplication(c, u || null, b);
  }
  @Post('applications/:id/stage') moveStage(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any = {}) {
    return this.svc.moveStage(c, u || null, id, b?.stage);
  }

  // ---- onboarding ----
  @Get('onboarding') onboarding(@Council() c: string) { return this.svc.onboardingCases(c); }
  @Post('onboarding') createCase(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.createCase(c, u || null, b); }
  @Get('onboarding/:id') onboardingCase(@Council() c: string, @Param('id') id: string) { return this.svc.onboardingCase(c, id); }
  @Post('onboarding/tasks/:id') setTask(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any = {}) {
    return this.svc.setTask(c, u || null, id, b?.status);
  }
}

/**
 * PublicRecruitmentController — the unauthenticated careers surface. Marked
 * @Public() so the global staff AuthGuard steps aside: anyone can browse open
 * roles and submit an application without a login.
 */
@Public()
@Controller('api/public')
export class PublicRecruitmentController {
  constructor(private readonly svc: RecruitmentService, private readonly ns: NewStarterService) {}

  /* The new starter's form (WP09.02): a signed, single-use, expiring link from
     an email, served as a plain page. Rate limited like every public route. */
  @RateLimit({ limit: 30, windowMs: 60_000 })
  @Get('new-starter/:token') @Header('Content-Type', 'text/html; charset=utf-8') @Header('Cache-Control', 'no-store')
  newStarterForm(@Param('token') token: string) { return this.ns.publicForm(token); }
  @RateLimit({ limit: 10, windowMs: 60_000 })
  @Post('new-starter/:token') @Header('Content-Type', 'text/html; charset=utf-8') @Header('Cache-Control', 'no-store')
  newStarterSubmit(@Param('token') token: string, @Body() b: any) { return this.ns.publicSubmit(token, b || {}); }

  @RateLimit({ limit: 30, windowMs: 60_000 })
  @Get('careers') careers(@Council() c: string) { return this.svc.careers(c); }

  /* The only public WRITE in this product that carried no rate limit. Every
     other one has had one since it was written - sign-in, the RSVP link, the
     brand endpoints, every portal write - and this one inserts an applicant and
     an application row and bumps a sequence, unauthenticated, with a 30 MB body
     limit above it. A loop is unbounded growth in the applicant table and a spam
     channel straight into the recruiter's queue. Five a minute is more than a
     person applying for a job needs and far less than a script wants. */
  @RateLimit({ limit: 5, windowMs: 60_000 })
  @Post('apply') apply(@Council() c: string, @Body() b: any) { return this.svc.apply(c, b); }
}
