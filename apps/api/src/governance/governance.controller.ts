import { Body, Controller, Delete, Get, Header, Param, Patch, Post, Query, ForbiddenException } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CurrentUser, PermModule, RequirePermission, hasPermission } from '../auth/auth.decorators';
import { ComplianceService } from './compliance.service';
import { StaffAuthorityService, Actor } from './staff-authority.service';
import { ReportService } from './report.service';
import { MeetingService } from './meeting.service';
import { ConductService } from './conduct.service';
import { MinutesService } from './minutes.service';
import { PublishingService } from './publishing.service';
import { CommitteeService } from './committee.service';

/**
 * Council Meeting Management — the staff API.
 *
 * Gated `@PermModule('governance')`, so a read needs governance.view, an
 * ordinary write governance.edit and a delete governance.delete, and then the
 * routes that are NOT ordinary carry their own:
 *
 *   governance.review        record a review decision on somebody else's report
 *   governance.authorise     the final sign-off, which LOCKS the report
 *   governance.lateitem      sign a late-item exception. Note that this is only
 *                            half the gate — the signer's POSITION must also
 *                            carry approves_late_items on the org chart. A
 *                            permission says which button you may press; a
 *                            delegation says whose signature the Act accepts,
 *                            and an administrator holding '*' is still not the
 *                            General Manager.
 *   governance.meeting       run the live meeting: running sheet, resolutions,
 *                            votes, interests, minutes
 *   governance.publish       publish to the public. There is no un-publish that
 *                            anybody outside will fail to notice.
 *   governance.confidential  read the CONTENT of a confidential report, the
 *                            confidential business paper, or the confidential
 *                            minutes. The sharpest permission in the module.
 *
 * Every route that returns report or item content applies section-level and
 * confidentiality rules on top of the permission — see ReportService.accessFor.
 * The permission decides whether you may ask; the access rules decide what comes
 * back.
 */
@PermModule('governance')
@Controller('api/governance')
export class GovernanceController {
  constructor(
    private readonly compliance: ComplianceService,
    private readonly authority: StaffAuthorityService,
    private readonly reports: ReportService,
    private readonly meetings: MeetingService,
    private readonly conduct: ConductService,
    private readonly minutes: MinutesService,
    private readonly publishing: PublishingService,
    private readonly committeeReg: CommitteeService,
  ) {}

  /** The signed-in officer as a STAFF PROFILE — §5's "a real staff profile
   *  already known to the platform", resolved once per request. */
  private actor(council: string, user: any, userId: string | null): Promise<Actor> {
    return this.authority.actor(council, userId, user?.permissions || []);
  }

  private mayReadConfidential(user: any): boolean {
    const p = user?.permissions || [];
    return p.includes('*') || hasPermission(p, 'governance.confidential');
  }

  private requireConfidential(user: any): void {
    if (!this.mayReadConfidential(user)) {
      throw new ForbiddenException('Reading confidential meeting papers needs the governance.confidential permission.');
    }
  }

  // ---- What may this officer do, and what are the rules here? --------------
  @Get('my-access')
  myAccess(@CurrentUser() u: any) {
    const p = u?.permissions || [];
    const has = (k: string) => p.includes('*') || hasPermission(p, k);
    return {
      view: has('governance.view'), edit: has('governance.edit'), delete: has('governance.delete'),
      review: has('governance.review'), authorise: has('governance.authorise'),
      lateItem: has('governance.lateitem'), meeting: has('governance.meeting'),
      publish: has('governance.publish'), confidential: has('governance.confidential'),
      plan: has('governance.plan'),
    };
  }

  @Get('me')
  async me(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null) {
    return this.actor(c, u, uid);
  }

  @Get('ruleset')
  ruleset(@Council() c: string) { return this.compliance.ruleset(c); }

  @Get('closure-grounds')
  closureGrounds(@Council() c: string) { return this.compliance.closureGrounds(c); }

  @Get('settings')
  settings(@Council() c: string) { return this.compliance.settings(c); }

  // ---- Templates -----------------------------------------------------------
  @Get('report-templates')
  templates(@Council() c: string) { return this.reports.listTemplates(c); }

  @Get('report-templates/:id')
  template(@Council() c: string, @Param('id') id: string) { return this.reports.template(c, id); }

  @Post('report-templates/:id/sections') @RequirePermission('admin.config')
  saveTemplateSection(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.reports.saveTemplateSection(c, u, id, b);
  }

  // ---- Reports -------------------------------------------------------------
  @Get('reports')
  async listReports(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Query() q: any) {
    return this.reports.list(c, await this.actor(c, u, uid), q);
  }

  /* How many reports the same filters really match. The register above returns 500
     ordered by `updated_at DESC` and the grid filters THOSE in the browser, so a
     report nobody has touched since it went to a meeting two years ago had sunk
     out of the register - and that is exactly the report somebody is looking for
     when they ask what the council resolved and why. Counted through the same
     actor so "mine" means the same thing on both calls. Separate endpoint, called
     once per screen open; see common/register-cap.ts.
     DECLARED BEFORE 'reports/:id', which would otherwise swallow "count" as an id
     and answer this with a 404 about a report nobody asked for. */
  @Get('reports/count')
  async countReports(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Query() q: any) {
    return this.reports.listCount(c, await this.actor(c, u, uid), q);
  }

  @Post('reports')
  async createReport(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Body() b: any) {
    return this.reports.create(c, await this.actor(c, u, uid), b);
  }

  @Get('reports/:id')
  async getReport(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string) {
    return this.reports.get(c, await this.actor(c, u, uid), id);
  }

  @Patch('reports/:id')
  async updateReport(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string, @Body() b: any) {
    return this.reports.update(c, await this.actor(c, u, uid), id, b);
  }

  @Post('reports/:id/links')
  async linkReport(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string, @Body() b: any) {
    return this.reports.addLink(c, await this.actor(c, u, uid), id, b);
  }

  // ---- Sections, locks and versions (§6.2) ---------------------------------
  @Post('reports/:id/contributors')
  async addContributor(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string, @Body() b: any) {
    return this.reports.addContributor(c, await this.actor(c, u, uid), id, b);
  }

  @Delete('reports/:id/contributors/:contributorId')
  async removeContributor(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null,
                          @Param('id') id: string, @Param('contributorId') cid: string) {
    return this.reports.removeContributor(c, await this.actor(c, u, uid), id, cid);
  }

  @Post('sections/:id/lock')
  async lockSection(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string, @Body() b: any) {
    return this.reports.lockSection(c, await this.actor(c, u, uid), id, b?.minutes);
  }

  @Post('sections/:id/unlock')
  async unlockSection(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string) {
    return this.reports.unlockSection(c, await this.actor(c, u, uid), id);
  }

  @Patch('sections/:id')
  async saveSection(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string, @Body() b: any) {
    return this.reports.saveSection(c, await this.actor(c, u, uid), id, b);
  }

  @Get('reports/:id/versions')
  async versions(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string) {
    return this.reports.versions(c, await this.actor(c, u, uid), id);
  }

  /** The diff between any two versions — §6.2. */
  @Get('reports/:id/diff')
  async diff(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null,
             @Param('id') id: string, @Query('from') from: string, @Query('to') to: string) {
    return this.reports.diff(c, await this.actor(c, u, uid), id, Number(from), Number(to));
  }

  // ---- Comments ------------------------------------------------------------
  @Get('reports/:id/comments')
  async comments(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string) {
    return this.reports.comments(c, await this.actor(c, u, uid), id);
  }

  /**
   * Commenting is gated at `governance.view`, not `governance.edit`, on purpose.
   * The whole point of §6.2's threaded change requests is that REVIEWERS use
   * them, and a reviewer is exactly the person a council does not want holding
   * governance.edit — they must be able to say "which options were considered?"
   * without being able to rewrite the report to answer their own question. The
   * substantive check is not the permission anyway: ReportService.addComment
   * refuses a comment on a section the commenter cannot read.
   */
  @Post('reports/:id/comments') @RequirePermission('governance.view')
  async addComment(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string, @Body() b: any) {
    return this.reports.addComment(c, await this.actor(c, u, uid), id, b);
  }

  @Post('comments/:id/resolve') @RequirePermission('governance.view')
  async resolveComment(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string) {
    return this.reports.resolveComment(c, await this.actor(c, u, uid), id);
  }

  // ---- The workflow (§6.3) -------------------------------------------------
  @Post('reports/:id/submit')
  async submit(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string) {
    return this.reports.submit(c, await this.actor(c, u, uid), id);
  }

  /**
   * One route for both stages. It is gated at `governance.view` at the door and
   * decided inside, because the permission that actually applies depends on the
   * STEP: a review step needs governance.review, an authorisation step needs
   * governance.authorise, and the route cannot know which it is until it has
   * read the row. ReportService.decide checks the right one — and before either,
   * it refuses the report's own author whatever they hold, because somebody has
   * to have read the report who did not write it.
   */
  @Post('approvals/:id/decide') @RequirePermission('governance.view')
  async decide(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string, @Body() b: any) {
    return this.reports.decide(c, await this.actor(c, u, uid), id, b);
  }

  @Post('reports/:id/withdraw')
  async withdraw(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string, @Body() b: any) {
    return this.reports.withdraw(c, await this.actor(c, u, uid), id, b);
  }

  @Post('reports/:id/ready')
  async ready(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string) {
    return this.reports.markReadyForAgenda(c, await this.actor(c, u, uid), id);
  }

  /** The late-item exception (§3.7, §6.3). */
  @Post('late-exceptions') @RequirePermission('governance.lateitem')
  async lateException(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Body() b: any) {
    return this.reports.signLateException(c, await this.actor(c, u, uid), b);
  }

  @Get('meetings/:id/late-exceptions')
  lateExceptions(@Council() c: string, @Param('id') id: string) { return this.reports.lateExceptions(c, id); }

  // ---- Meetings ------------------------------------------------------------
  @Get('meeting-types')
  meetingTypes(@Council() c: string) { return this.meetings.meetingTypes(c); }

  @Get('running-order')
  runningOrder(@Council() c: string, @Query('meetingTypeId') t?: string) { return this.meetings.runningOrder(c, t || null); }

  @Get('meetings')
  listMeetings(@Council() c: string, @Query() q: any) { return this.meetings.list(c, q); }

  /* How many meetings the same filters really match. The register above returns 300
     ordered by meeting date DESC, which is seven or eight years - two council terms -
     so the cap is unreachable in a pilot and unavoidable in a long-lived
     deployment, and by then this register IS the council's meeting history.
     Separate endpoint, called once per screen open; see common/register-cap.ts.
     DECLARED BEFORE 'meetings/:id', which would otherwise swallow "count" as an id
     and answer this with a 404 about a meeting nobody asked for. */
  @Get('meetings/count')
  countMeetings(@Council() c: string, @Query() q: any) { return this.meetings.listCount(c, q); }

  @Post('meetings')
  async createMeeting(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Body() b: any) {
    return this.meetings.create(c, await this.actor(c, u, uid), b);
  }

  @Get('meetings/:id')
  async getMeeting(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string) {
    return this.meetings.get(c, await this.actor(c, u, uid), id);
  }

  @Patch('meetings/:id')
  async updateMeeting(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string, @Body() b: any) {
    return this.meetings.update(c, await this.actor(c, u, uid), id, b);
  }

  @Post('meetings/:id/compile') @RequirePermission('governance.meeting')
  async compile(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string) {
    return this.meetings.compile(c, await this.actor(c, u, uid), id);
  }

  @Post('meetings/:id/items') @RequirePermission('governance.meeting')
  async addItem(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string, @Body() b: any) {
    return this.meetings.addItem(c, await this.actor(c, u, uid), id, b);
  }

  /**
   * The running order (§7), and taking an item out of order in the chamber (§8).
   *
   * Gated at governance.meeting rather than governance.publish even though a
   * reorder after publication writes a publication row: the person who has to be
   * able to do this at 7pm is the officer running the meeting, and requiring the
   * publishing permission would refuse the very act it exists to record. What
   * makes it safe is not a scarcer permission but that it cannot be done
   * quietly — see MeetingService.reorderItems.
   */
  @Post('meetings/:id/agenda-order') @RequirePermission('governance.meeting')
  async reorderItems(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string, @Body() b: any) {
    return this.meetings.reorderItems(c, await this.actor(c, u, uid), id, b);
  }

  @Delete('items/:id') @RequirePermission('governance.meeting')
  async removeItem(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string, @Query('reason') reason?: string) {
    return this.meetings.removeItem(c, await this.actor(c, u, uid), id, reason);
  }

  @Post('meetings/:id/notice') @RequirePermission('governance.meeting')
  async notice(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string) {
    return this.meetings.giveNotice(c, await this.actor(c, u, uid), id);
  }

  @Post('meetings/:id/attendance') @RequirePermission('governance.meeting')
  async attendance(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string, @Body() b: any) {
    return this.meetings.setAttendance(c, await this.actor(c, u, uid), id, b);
  }

  @Post('meetings/:id/open') @RequirePermission('governance.meeting')
  async openMeeting(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string) {
    return this.meetings.open(c, await this.actor(c, u, uid), id);
  }

  @Post('meetings/:id/close') @RequirePermission('governance.meeting')
  async closeMeeting(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string) {
    return this.meetings.close(c, await this.actor(c, u, uid), id);
  }

  // ---- The running sheet and the chamber (§8) ------------------------------
  @Post('items/:id/status') @RequirePermission('governance.meeting')
  async itemStatus(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string, @Body() b: any) {
    return this.meetings.setItemStatus(c, await this.actor(c, u, uid), id, b);
  }

  @Post('items/:id/recording-mark') @RequirePermission('governance.meeting')
  async mark(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string, @Body() b: any) {
    return this.meetings.markRecording(c, await this.actor(c, u, uid), id, Number(b?.offsetSeconds));
  }

  @Post('items/:id/resolution') @RequirePermission('governance.meeting')
  async resolution(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string, @Body() b: any) {
    return this.conduct.recordResolution(c, await this.actor(c, u, uid), id, b);
  }

  @Get('meetings/:id/resolutions')
  resolutions(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string) {
    return this.conduct.resolutionsFor(c, id, this.mayReadConfidential(u));
  }

  @Post('interests') @RequirePermission('governance.meeting')
  async declareInterest(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Body() b: any) {
    return this.conduct.declareInterest(c, await this.actor(c, u, uid), b);
  }

  @Get('interest-register')
  interestRegister(@Council() c: string, @Query() q: any) { return this.conduct.interestRegister(c, q); }

  /* How many declarations the same filters really match. The register above returns
     1,000 ordered by meeting date DESC and the grid filters THOSE in the browser,
     so what fell off was the OLDEST - and the question asked of an interest
     register is almost always historical, whether a councillor declared an interest
     in a matter that has come back years later. Answering "there is no declaration"
     from the thousandth most recent is how a council tells an investigator
     something untrue in good faith. Separate endpoint, called once per screen open;
     see common/register-cap.ts. */
  @Get('interest-register/count')
  interestRegisterCount(@Council() c: string, @Query() q: any) { return this.conduct.interestRegisterCount(c, q); }

  // ---- Committees, and who sits on them ------------------------------------
  /**
   * The committee register and its membership (migration 0269).
   *
   * Reads derive governance.view like every other read in the module. Writes
   * derive governance.edit, and the two kinds of write that decide who may read a
   * closed session (any membership change, and turning mayor_ex_officio on or
   * off) need governance.confidential ON TOP of it, checked inside
   * CommitteeService. The reasoning is in that file's header: you should not be
   * able to hand out access to papers you are not allowed to read yourself.
   *
   * There is no DELETE here. An appointment is ENDED by setting its end date, or
   * by clearing isCurrent, because the question a council has to answer
   * afterwards is who was entitled to read this on the night, and a deleted row
   * cannot answer it.
   */
  @Get('committees')
  committees(@Council() c: string, @Query('all') all?: string) { return this.committeeReg.list(c, all === '1'); }

  @Get('committees/:id')
  committee(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string) {
    /* The permissions go in so the SERVER answers "may this officer record the
       composition", which is an OR across two modules and is not a question a
       screen should be re-deriving from a permission list. */
    return this.committeeReg.get(c, id, u?.permissions || []);
  }

  @Post('committees')
  async createCommittee(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Body() b: any) {
    return this.committeeReg.save(c, await this.actor(c, u, uid), this.mayReadConfidential(u), b);
  }

  @Patch('committees/:id')
  async updateCommittee(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string, @Body() b: any) {
    /* The permissions go in because this PATCH also accepts the committee's
       COMPOSITION, which carries its own permission rule (see the route below and
       committee.service.ts). Everything else on it is governance.edit, which the
       module gate has already required by the time this runs. */
    return this.committeeReg.save(c, await this.actor(c, u, uid), this.mayReadConfidential(u), b, id, u?.permissions || []);
  }

  /**
   * WHETHER THIS BODY IS COMPRISED OF COUNCILLORS ONLY, AND WHAT KIND OF BODY IT
   * IS WHERE IT IS NOT (migration 0277).
   *
   * `@RequirePermission('governance.view')` rather than the module's derived
   * governance.edit, because the write is allowed to EITHER a governance officer
   * (governance.edit) or a records manager (admin.config) and the guard takes one
   * permission. The OR is applied in CommitteeService, which refuses with a
   * sentence naming both, in the same shape RecordDisposalController.authoriseRead
   * uses for the same reason: one route, two legitimate audiences, neither of whom
   * holds the other's permissions.
   *
   * THE COMMITTEE PATCH ABOVE ACCEPTS THE SAME THREE FIELDS, and that is not a
   * second implementation: both go through
   * CommitteeService.compositionAssignments, which is the one statement of what
   * they mean and of what is refused. The PATCH is what the governance officer's
   * own screen already calls, so she records the composition where she is already
   * working; THIS route is how a records manager holding admin.config and no
   * governance.edit records it, because the module gate would refuse them that
   * PATCH before the handler ran.
   *
   * governance.view is the floor, not the rule: it is permission to ASK about this
   * committee at all. It grants nobody access to any papers, which is why this is
   * the one committee write that does NOT need governance.confidential.
   */
  @Patch('committees/:id/composition') @RequirePermission('governance.view')
  async recordCommitteeComposition(@Council() c: string, @CurrentUser() u: any,
                                   @ActingUser() uid: string | null, @Param('id') id: string, @Body() b: any) {
    return this.committeeReg.saveComposition(c, await this.actor(c, u, uid), u?.permissions || [], id, b);
  }

  @Get('committees/:id/members')
  committeeMembers(@Council() c: string, @Param('id') id: string, @Query('all') all?: string) {
    return this.committeeReg.members(c, id, all === '1');
  }

  @Post('committees/:id/members')
  async addCommitteeMember(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string, @Body() b: any) {
    return this.committeeReg.addMember(c, await this.actor(c, u, uid), this.mayReadConfidential(u), id, b);
  }

  @Patch('committee-members/:id')
  async updateCommitteeMember(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string, @Body() b: any) {
    return this.committeeReg.updateMember(c, await this.actor(c, u, uid), this.mayReadConfidential(u), id, b);
  }

  // ---- Councillors ---------------------------------------------------------
  @Get('councillors')
  councillors(@Council() c: string, @Query('all') all?: string) { return this.meetings.councillors(c, all === '1'); }

  @Post('councillors')
  async createCouncillor(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Body() b: any) {
    return this.meetings.saveCouncillor(c, await this.actor(c, u, uid), b);
  }

  @Patch('councillors/:id')
  async updateCouncillor(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string, @Body() b: any) {
    return this.meetings.saveCouncillor(c, await this.actor(c, u, uid), b, id);
  }

  // ---- Actions arising (§9) ------------------------------------------------
  @Get('actions')
  actions(@Council() c: string, @Query() q: any) { return this.conduct.actions(c, q); }

  /* How many actions the same filters really match, and how many are OVERDUE. The
     register above returns 500 with open work first, so the completed history was
     what fell off - the better half to lose, but it still stopped the register being
     able to answer "what did we resolve to do and did we do it". The overdue figure
     is counted over the whole set because it is what gets reported to the council,
     and an overdue count taken from the visible 500 can only understate it.
     Separate endpoint, called once per screen open; see common/register-cap.ts. */
  @Get('actions/count')
  actionsCount(@Council() c: string, @Query() q: any) { return this.conduct.actionsCount(c, q); }

  /** An officer's own outstanding actions, beside the rest of their workload. */
  @Get('my-actions')
  async myActions(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Query() q: any) {
    const a = await this.actor(c, u, uid);
    if (!a.employeeId) return [];
    return this.conduct.actions(c, { ...q, employeeId: a.employeeId });
  }

  /* The count for the list above, and it has to be its own route rather than
     'actions/count' with a parameter. 'my-actions' resolves the officer's employee
     id from the SIGNED-IN user and never from the query, so a screen showing "only
     mine" cannot ask the general count endpoint the same question: it would get a
     number for every officer's actions beside a list of one officer's, which is the
     exact "heading means something different from the rows" failure this pattern is
     here to prevent. The empty-employee case answers zero for the same reason the
     list answers an empty array. */
  @Get('my-actions/count')
  async myActionsCount(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Query() q: any) {
    const a = await this.actor(c, u, uid);
    if (!a.employeeId) return { total: 0, cap: 0, overdue: 0 };
    return this.conduct.actionsCount(c, { ...q, employeeId: a.employeeId });
  }

  @Patch('actions/:id')
  async updateAction(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string, @Body() b: any) {
    return this.conduct.updateAction(c, await this.actor(c, u, uid), id, b);
  }

  @Post('actions/:id/links')
  async linkAction(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string, @Body() b: any) {
    return this.conduct.linkAction(c, await this.actor(c, u, uid), id, b);
  }

  // ---- Minutes (§9) --------------------------------------------------------
  @Post('meetings/:id/minutes/prepopulate') @RequirePermission('governance.meeting')
  async prepopulate(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string) {
    return this.minutes.prepopulate(c, await this.actor(c, u, uid), id);
  }

  @Get('meetings/:id/minutes')
  async getMinutes(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string) {
    return this.minutes.get(c, await this.actor(c, u, uid), id, this.mayReadConfidential(u));
  }

  @Get('meetings/:id/minutes/versions')
  minuteVersions(@Council() c: string, @Param('id') id: string) { return this.minutes.versions(c, id); }

  /** Every correction made to these minutes after they were published: the
   *  previous wording, the new wording, the officer, the reason, and whether the
   *  public has seen it yet. */
  @Get('meetings/:id/minutes/amendments')
  minuteAmendments(@Council() c: string, @Param('id') id: string) { return this.minutes.amendments(c, id); }

  @Patch('minute-items/:id') @RequirePermission('governance.meeting')
  async saveMinuteItem(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string, @Body() b: any) {
    return this.minutes.saveItem(c, await this.actor(c, u, uid), id, b);
  }

  @Post('minute-items/:id/confirm-draft') @RequirePermission('governance.meeting')
  async confirmDraft(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string, @Body() b: any) {
    return this.minutes.confirmAiDraft(c, await this.actor(c, u, uid), id, b);
  }

  @Post('meetings/:id/minutes/confirm') @RequirePermission('governance.meeting')
  async confirmMinutes(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string, @Body() b: any) {
    return this.minutes.confirm(c, await this.actor(c, u, uid), id, b);
  }

  // ---- §8.1 — transcripts and AI drafting ----------------------------------
  @Post('meetings/:id/transcript') @RequirePermission('governance.meeting')
  async ingestTranscript(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string, @Body() b: any) {
    return this.minutes.ingestTranscript(c, await this.actor(c, u, uid), id, b);
  }

  /** The seam. Says plainly when there is no provider rather than doing nothing. */
  @Post('meetings/:id/transcript/request') @RequirePermission('governance.meeting')
  async requestTranscription(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string, @Body() b: any) {
    return this.minutes.requestTranscription(c, await this.actor(c, u, uid), id, b);
  }

  /** ML-05: ask the transcription service whether the transcript is ready. */
  @Post('transcripts/:id/collect') @RequirePermission('governance.meeting')
  collectTranscript(@Council() c: string, @Param('id') id: string) { return this.minutes.collect(c, id); }

  @Get('meetings/:id/transcripts')
  transcripts(@Council() c: string, @Param('id') id: string) { return this.minutes.transcripts(c, id); }

  /**
   * A transcript is the VERBATIM record of a whole meeting, closed session and
   * all, so it carries the confidentiality of the most confidential thing said
   * in it. See MinutesService.searchTranscript for why the check is made at the
   * MEETING rather than per segment: aligning a segment to an agenda item
   * depends on somebody having typed the item number into the transcript, so
   * filtering only the aligned segments would leak exactly the untidy ones.
   */
  @Get('transcripts/:id/search')
  searchTranscript(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Query('q') q: string) {
    return this.minutes.searchTranscript(c, id, q, this.mayReadConfidential(u));
  }

  @Post('meetings/:id/minutes/ai-draft') @RequirePermission('governance.meeting')
  async aiDraft(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string, @Body() b: any) {
    return this.minutes.draftFromTranscript(c, await this.actor(c, u, uid), id, b);
  }

  // ---- Publishing (§7, §9) -------------------------------------------------
  @Post('meetings/:id/publish-agenda') @RequirePermission('governance.publish')
  async publishAgenda(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string) {
    return this.publishing.publishAgenda(c, await this.actor(c, u, uid), id);
  }

  @Post('meetings/:id/publish-minutes') @RequirePermission('governance.publish')
  async publishMinutes(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Param('id') id: string) {
    return this.publishing.publishMinutes(c, await this.actor(c, u, uid), id);
  }

  @Get('meetings/:id/publications')
  publications(@Council() c: string, @Param('id') id: string) { return this.publishing.publications(c, id); }

  /**
   * The business paper. The PUBLIC variant is the same document the website
   * gets; the CONFIDENTIAL variant is the councillors' full paper and needs
   * governance.confidential. `variant=public` is the default, deliberately —
   * a mistyped parameter produces the safe document, never the other one.
   */
  @Get('meetings/:id/business-paper')
  @Header('Content-Type', 'text/html; charset=utf-8')
  businessPaper(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Query('variant') v?: string) {
    const variant = v === 'confidential' ? 'confidential' : 'public';
    if (variant === 'confidential') this.requireConfidential(u);
    return this.publishing.businessPaper(c, id, variant, 'Business Paper');
  }

  @Get('meetings/:id/agenda-print')
  @Header('Content-Type', 'text/html; charset=utf-8')
  agendaPrint(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Query('variant') v?: string) {
    const variant = v === 'confidential' ? 'confidential' : 'public';
    if (variant === 'confidential') this.requireConfidential(u);
    return this.publishing.businessPaper(c, id, variant, 'Agenda');
  }

  @Get('meetings/:id/minutes-print')
  @Header('Content-Type', 'text/html; charset=utf-8')
  minutesPrint(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Query('variant') v?: string) {
    const variant = v === 'confidential' ? 'confidential' : 'public';
    if (variant === 'confidential') this.requireConfidential(u);
    return this.publishing.businessPaper(c, id, variant, 'Minutes');
  }

  // ---- §10 — recordkeeping capture ----------------------------------------
  @Get('records/config') @RequirePermission('governance.publish')
  recordsConfig(@Council() c: string) { return this.publishing.recordsConfig(c); }

  @Post('records/config') @RequirePermission('admin.config')
  async saveRecordsConfig(@Council() c: string, @CurrentUser() u: any, @ActingUser() uid: string | null, @Body() b: any) {
    return this.publishing.saveRecordsConfig(c, await this.actor(c, u, uid), b);
  }

  @Get('records/queue') @RequirePermission('governance.publish')
  recordsQueue(@Council() c: string, @Query() q: any) { return this.publishing.captureQueue(c, q); }
}
