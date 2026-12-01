import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CurrentUser } from '../auth/auth.decorators';
import { RequirePermission, PermModule } from '../auth/auth.decorators';
import { InfringementsService } from './infringements.service';

/**
 * Penalty notices. Gated `@PermModule('infringements')`, its own module switch,
 * because a council that contracts its parking enforcement out still runs the
 * register and a council with no rangers at all runs neither.
 *
 * =============================================================================
 * THREE PERMISSIONS, AND THE SPLIT BETWEEN THEM IS THE POINT
 * =============================================================================
 *   infringements.view     read the register. DERIVED from @PermModule for
 *                          every GET below, so no read route names it.
 *   infringements.edit     write a notice, correct a draft, issue it, record
 *                          its service, take a review request over the counter,
 *                          record a nomination, mark a reminder sent. DERIVED
 *                          for every write that is not one of the decisions.
 *   infringements.decide   withdraw one, give a caution instead, record a court
 *                          election, decide a review, decide a nomination, refer
 *                          one for enforcement. NAMED on each of those routes,
 *                          because the module's own `.edit` is the wrong
 *                          question there.
 *
 * An officer at the kerb issues; they do not withdraw their own notice, and they
 * do not decide the review of it. Every council policy requires that separation
 * and an auditor tests it first, so it is in the route decorators rather than in
 * a screen that remembers to hide a button.
 *
 * Configuration — the offence catalogue and the settings — is `admin.config`,
 * like every other catalogue other people's records are created from. The
 * penalty amounts live in the fee schedule, which is where a council's finance
 * team already maintains "the figure that applies this year".
 */
@Controller('api/infringements')
@PermModule('infringements')
export class InfringementsController {
  constructor(private readonly svc: InfringementsService) {}

  // ---- The register. Every GET here derives `infringements.view`. ---------
  @Get()
  list(@Council() c: string, @Query() q: any) { return this.svc.list(c, q); }

  @Get('summary')
  summary(@Council() c: string) { return this.svc.summary(c); }

  @Get('settings')
  settings(@Council() c: string) { return this.svc.settings(c); }

  @Put('settings') @RequirePermission('admin.config')
  saveSettings(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveSettings(c, u, b);
  }

  // ---- The offence catalogue ---------------------------------------------
  @Get('offences')
  offences(@Council() c: string, @Query() q: any) { return this.svc.listOffences(c, q); }

  @Post('offences') @RequirePermission('admin.config')
  saveOffence(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.saveOffence(c, u, b);
  }

  /** What a notice for this offence would be, for the year the offence is in. */
  @Get('quote')
  quote(@Council() c: string, @Query() q: any) {
    return this.svc.quote(c, q.offenceId, q.offenceAt, q.isCompany === 'true');
  }

  // ---- Enforcement and reminders, read first -----------------------------
  /* THE OVERDUE LIST IS PART OF DECIDING, not part of reading, which is why it
     is the one GET in this file that names a permission. An officer who may
     write notices has no business with a worklist whose only purpose is to pick
     which residents are escalated to an enforcement agency. */
  @Get('enforcement-due') @RequirePermission('infringements.decide')
  enforcementDue(@Council() c: string) { return this.svc.enforcementDue(c); }

  @Get('reminders-due')
  remindersDue(@Council() c: string) { return this.svc.remindersDue(c); }

  @Post('reminders-sent')
  markReminded(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) {
    return this.svc.markReminded(c, u, b?.ids || []);
  }

  // ---- One notice ---------------------------------------------------------
  @Get(':id')
  get(@Council() c: string, @Param('id') id: string) { return this.svc.get(c, id); }

  @Post()
  create(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Body() b: any) {
    return this.svc.create(c, u, me?.displayName || me?.username || null, b);
  }

  @Put(':id')
  amend(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) {
    return this.svc.amend(c, u, me?.displayName || me?.username || null, id, b);
  }

  @Post(':id/issue')
  issue(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) {
    return this.svc.issue(c, u, me?.displayName || me?.username || null, id, b);
  }

  @Post(':id/serve')
  serve(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) {
    return this.svc.serve(c, u, me?.displayName || me?.username || null, id, b);
  }

  // ---- The decisions an officer at the kerb does not make -----------------
  @Post(':id/withdraw') @RequirePermission('infringements.decide')
  withdraw(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) {
    return this.svc.withdraw(c, u, me?.displayName || me?.username || null, id, b);
  }

  @Post(':id/caution') @RequirePermission('infringements.decide')
  caution(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) {
    return this.svc.caution(c, u, me?.displayName || me?.username || null, id, b);
  }

  @Post(':id/court-election') @RequirePermission('infringements.decide')
  electCourt(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) {
    return this.svc.electCourt(c, u, me?.displayName || me?.username || null, id, b);
  }

  @Post(':id/refer') @RequirePermission('infringements.decide')
  refer(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) {
    return this.svc.refer(c, u, me?.displayName || me?.username || null, id, b);
  }

  // ---- Review and nomination ---------------------------------------------
  /* Requesting a review is an ordinary write: a counter officer takes the
     request over the telephone and types what the person said. DECIDING it is
     the other permission. */
  @Post(':id/reviews')
  requestReview(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) {
    return this.svc.requestReview(c, u, me?.displayName || me?.username || null, id, b);
  }

  @Post('reviews/:reviewId/decision') @RequirePermission('infringements.decide')
  decideReview(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('reviewId') rid: string, @Body() b: any) {
    return this.svc.decideReview(c, u, me?.displayName || me?.username || null, rid, b);
  }

  @Post(':id/nominations')
  nominate(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) {
    return this.svc.nominate(c, u, me?.displayName || me?.username || null, id, b);
  }

  @Post('nominations/:nominationId/decision') @RequirePermission('infringements.decide')
  decideNomination(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('nominationId') nid: string, @Body() b: any) {
    return this.svc.decideNomination(c, u, me?.displayName || me?.username || null, nid, b);
  }
}
