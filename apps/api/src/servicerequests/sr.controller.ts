import { Body, Controller, Delete, Get, Param, Post, Query, Req, Res } from '@nestjs/common';
import { RecordViewsService } from '../record-views/record-views.service';
import type { Response } from 'express';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CurrentUser, PermModule, RequirePermission } from '../auth/auth.decorators';
import { SrService } from './sr.service';
import { ReferralService } from './referral.service';
import { SrRelatedService } from './sr-related.service';
import { SrAssignmentService } from './sr-assignment.service';
import { inertFileHeaders } from '../common/upload-types';
import { sendInertFileStream } from '../common/file-response';

/**
 * SrController — Service Requests / CRM API. Gated `@PermModule('requests')`:
 * reads need requests.view, ordinary writes need requests.edit.
 *
 * BUT the request-TYPE catalogue, the workflow graph, the action-group routing
 * table and the SR categories are COUNCIL-WIDE CONFIGURATION, not day-to-day
 * casework. A front-line officer who may raise, comment on and progress requests
 * (requests.edit) must not be able to rewrite the catalogue every resident lodges
 * against — rename a type, flip it public, reset its fee or SLA window, point its
 * responsible/actioning officer at a mailbox of their choosing, or tear down a
 * workflow. Those carry an explicit @RequirePermission('requests.admin'), the
 * same tier the AI-config route already used and the same tier the staff web app
 * hides them behind. Without it the server half was open: the derived
 * write→requests.edit rule gated them, and the client hiding the buttons was the
 * only thing standing between an "add & edit" officer and the catalogue (proven
 * with one curl in db/pentest.js §1). Deleting a TYPE/WORKFLOW is admin too, not
 * requests.delete — that tier is for deleting a stray service REQUEST, and
 * conflating the two would let a spam-cleanup role delete the catalogue itself.
 */
@PermModule('requests')
@Controller('api/sr')
export class SrController {
  constructor(
    private readonly svc: SrService,
    private readonly ref: ReferralService,
    private readonly views: RecordViewsService,
    private readonly assignment: SrAssignmentService,
    private readonly related: SrRelatedService,
  ) {}

  /* ---- Build 32: CRM compliance pack, parts 1 and 2 ----------------------- */
  // 5. Workflow versions.
  @Post('workflow/:id/publish') @RequirePermission('requests.admin') publishWorkflow(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.publishWorkflow(c, u || null, id); }
  @Post('workflow/:id/discard') @RequirePermission('requests.admin') discardWorkflow(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.discardWorkflowDraft(c, u || null, id); }
  @Get('workflows/compare') compareWorkflows(@Council() c: string, @Query('a') a: string, @Query('b') b: string) { return this.svc.compareWorkflows(c, a, b); }
  @Post('workflows/move-requests') @RequirePermission('requests.admin') moveRequests(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.moveRequestsToVersion(c, u || null, b); }
  // 1, 4 and 6 on a request.
  @Get('requests/:id/workflow') requestWorkflow(@Council() c: string, @Param('id') id: string) { return this.svc.requestWorkflow(c, id); }
  @Post('requests/:id/actions/:key') setAction(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Param('key') key: string, @Body() b: any) { return this.svc.setRequestAction(c, u || null, id, key, b?.done !== false); }
  @Post('requests/:id/branches/:branchId') updateBranch(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Param('branchId') branchId: string, @Body() b: any) { return this.svc.updateBranch(c, u || null, id, branchId, b); }
  @Post('requests/:id/jobs/:jobId/waits-for') jobWaitsFor(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Param('jobId') jobId: string, @Body() b: any) { return this.svc.setJobWaitsFor(c, u || null, id, jobId, b?.actionKey || null); }
  @Post('requests/:id/finish-stage') finishStage(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.finishStage(c, u || null, id, b || {}); }
  // 7. Team assignment, members and leader.
  @Get('action-groups/:id/assignment') teamSettings(@Council() c: string, @Param('id') id: string) { return this.assignment.teamSettings(c, id); }
  @Post('action-groups/:id/assignment') @RequirePermission('requests.admin') saveTeamSettings(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.assignment.saveTeamSettings(c, u || null, id, b); }
  @Post('action-groups/:id/sync-structure') @RequirePermission('requests.admin') syncTeam(@Council() c: string, @Param('id') id: string) { return this.assignment.syncFromStructure(c, id).then(() => this.assignment.teamSettings(c, id)); }
  // 8. Rejecting an assignment.
  @Get('rejection-reasons') rejectionReasons(@Council() c: string, @Query('all') all?: string) { return this.assignment.rejectionReasons(c, all === '1'); }
  @Post('rejection-reasons') @RequirePermission('requests.admin') saveRejectionReason(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.assignment.saveRejectionReason(c, u || null, b); }
  @Post('requests/:id/reject-assignment') rejectAssignment(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.assignment.rejectAssignment(c, u || null, id, b); }
  @Get('reports/rejections') rejectionReport(@Council() c: string, @Query('from') from?: string, @Query('to') to?: string) { return this.assignment.rejectionReport(c, { from, to }); }
  // 9. Zones and routing.
  @Get('zone-layers') zoneLayers(@Council() c: string) { return this.assignment.layers(c); }
  @Get('zone-layers/:id/zones') zones(@Council() c: string, @Param('id') id: string) { return this.assignment.zones(c, id); }
  @Post('zone-layers') @RequirePermission('requests.admin') loadZoneLayer(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.assignment.loadLayer(c, u || null, b); }
  @Get('types/:id/routing') routing(@Council() c: string, @Param('id') id: string) { return this.assignment.rules(c, id); }
  @Post('types/:id/routing') @RequirePermission('requests.admin') saveRouting(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.assignment.saveRules(c, u || null, id, b?.rules); }
  // Staff in-app notifications.
  @Get('my/notifications') myNotifications(@Council() c: string, @ActingUser() u: string | null) { return this.assignment.myNotifications(c, u || null); }
  @Post('my/notifications/:id/read') markRead(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.assignment.markRead(c, u || null, id); }
  /* Build 33: links (10), parent and children (11), mentions (13), automated
     messages (14) and breach reasons (15). Reads need requests.view, writes
     requests.edit (the module gate); the breach reason list needs requests.admin. */
  @Get('requests/:id/links') links(@Council() c: string, @Param('id') id: string) { return this.related.links(c, id); }
  @Get('requests/:id/link-search') linkSearch(@Council() c: string, @Param('id') id: string, @Query('q') q: string) { return this.related.searchForLink(c, id, q); }
  @Post('requests/:id/links') addLink(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.related.link(c, u || null, id, b || {}); }
  @Post('requests/:id/links/:linkId/remove') removeLink(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Param('linkId') l: string, @Body() b: any) { return this.related.unlink(c, u || null, id, l, b || {}); }
  @Get('requests/:id/family') family(@Council() c: string, @Param('id') id: string) { return this.related.family(c, id); }
  @Post('requests/:id/children') addChildren(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.related.addChildren(c, u || null, id, b || {}); }
  @Post('requests/:id/children/:childId/remove') removeChild(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Param('childId') ch: string, @Body() b: any) { return this.related.removeChild(c, u || null, id, ch, b || {}); }
  @Get('mentionable') mentionable(@Council() c: string, @Query('q') q: string) { return this.related.mentionable(c, q); }
  @Get('requests/:id/auto-messages') autoMessages(@Council() c: string, @Param('id') id: string) { return this.related.autoMessages(c, id); }
  @Post('requests/:id/auto-messages') setAutoMessages(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.related.setAutoMessages(c, u || null, id, b || {}); }
  @Get('requests/:id/breach') breach(@Council() c: string, @Param('id') id: string) { return this.related.breach(c, id); }
  @Post('requests/:id/breach') setBreach(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.related.setBreachReason(c, u || null, id, b || {}); }
  @Get('breach-reasons') breachReasons(@Council() c: string, @Query('all') all?: string) { return this.related.breachReasons(c, all === 'true'); }
  @RequirePermission('requests.admin') @Post('breach-reasons') saveBreachReason(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.related.saveBreachReason(c, u || null, b || {}); }

  // reference data
  @Get('statuses') statuses(@Council() c: string) { return this.svc.listStatuses(c); }
  @Get('categories') categories(@Council() c: string) { return this.svc.listCategories(c); }
  @Get('org-units') orgUnits(@Council() c: string) { return this.svc.listOrgUnits(c); }
  @Get('action-groups') actionGroups(@Council() c: string) { return this.svc.listActionGroups(c); }
  @Post('action-groups') @RequirePermission('requests.admin') saveActionGroup(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveActionGroup(c, u || null, b); }
  @Post('action-groups/:id/delete') @RequirePermission('requests.admin') deleteActionGroup(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteActionGroup(c, u || null, id); }
  @Get('vendors') vendors(@Council() c: string) { return this.svc.listVendors(c); }
  @Get('workflows') workflows(@Council() c: string) { return this.svc.listWorkflows(c); }
  @Get('workflows/:id/steps') steps(@Council() c: string, @Param('id') id: string) { return this.svc.workflowSteps(c, id); }
  @Get('officers') officers(@Council() c: string) { return this.svc.listOfficers(c); }

  // workflow builder (full graph: stages + checklists + transitions)
  @Get('workflow/:id') getWorkflow(@Council() c: string, @Param('id') id: string) { return this.svc.getWorkflow(c, id); }
  @Post('workflow') @RequirePermission('requests.admin') saveWorkflow(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveWorkflow(c, u || null, b); }
  @Delete('workflow/:id') @RequirePermission('requests.admin') deleteWorkflow(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteWorkflow(c, u || null, id); }

  // AI intake (built-in matcher; optional LLM refinement)
  @Post('ai/interpret') interpret(@Council() c: string, @Body() b: any) { return this.svc.interpret(c, b); }
  /* Build 27: read a report from a photo (type, description, urgency, address). Nothing is lodged. */
  @Post('ai/photo-read') photoRead(@Council() c: string, @Body() b: any) { return this.svc.photoRead(c, b, { publicOnly: false }); }
  @Get('ai/config') aiConfig(@Council() c: string) { return this.svc.aiConfig(c); }
  /* Build 39: the organisation structure Division, Department, Section and Team come from. */
  @Get('structure') structure(@Council() c: string) { return this.svc.structureSetting(c); }
  /** Build 46: the staff in the module's structure, for a request type's Responsible Officer. */
  @Get('structure/officers') structureOfficers(@Council() c: string, @Query('q') q?: string) { return this.svc.structureOfficers(c, q); }
  @Post('structure') @RequirePermission('requests.admin') saveStructure(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveStructureSetting(c, u || null, b); }
  /* Build 39: the models offered in the Model list (the provider's own list where it answers). */
  @Get('ai/models') @RequirePermission('requests.admin') aiModels(@Council() c: string) { return this.svc.aiModels(c); }
  /* Build 28: test the AI settings, a sentence and a photo, each answered in words. */
  @Post('ai/test') @RequirePermission('requests.admin') aiTest(@Council() c: string) { return this.svc.aiTest(c); }
  @Post('ai/config') @RequirePermission('requests.admin') saveAiConfig(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveAiConfig(c, u || null, b); }

  // request types
  @Get('types') types(@Council() c: string, @Query('q') q?: string, @Query('selectable') selectable?: string, @Query('public') pub?: string, @Query('kind') kind?: string) { return this.svc.listTypes(c, q, { selectable: selectable === '1' || selectable === 'true', publicOnly: pub === '1' || pub === 'true', kind: kind === 'councillor' || kind === 'service' ? kind : undefined }); }
  @Post('types') @RequirePermission('requests.admin') saveType(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveType(c, u || null, b); }
  /* Set ONE named field on many types at once, for the bulk bar on Manage
   * Request Types. `requests.admin` like every other catalogue write beside it:
   * a bulk change to what residents can lodge is the most consequential edit
   * this screen offers, not the least. `preview: true` answers with exactly what
   * would change and writes nothing, so the confirmation an officer reads and
   * the work the server does are computed by the same code. */
  @Post('types/bulk') @RequirePermission('requests.admin') bulkTypes(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.bulkUpdateTypes(c, u || null, b || {}); }
  @Post('types/:id/duplicate') @RequirePermission('requests.admin') cloneType(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.cloneType(c, u || null, id); }
  @Get('types/:id/fields') typeFields(@Council() c: string, @Param('id') id: string) { return this.svc.typeFields(c, id); }
  @Post('types/:id/fee') typeFee(@Council() c: string, @Param('id') id: string, @Body() b: any) { return this.svc.typeFee(c, id, b?.drivers || {}, b?.financialYearId); }
  @Get('location-search') locationSearch(@Council() c: string, @Query('q') q: string, @Query('kind') kind?: string) { return this.svc.searchLocations(c, q, kind || 'address'); }
  @Delete('types/:id') @RequirePermission('requests.admin') deleteType(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteType(c, u || null, id); }
  @Post('categories') @RequirePermission('requests.admin') saveCategory(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveCategory(c, u || null, b); }

  /* ---- Other authorities: the register, the mappings, and the referral -------
   *
   * The REGISTER and the MAPPINGS are catalogue configuration, so they carry
   * `requests.admin` exactly as the request-type catalogue beside them does, and
   * for the same reason: a front-line officer who may work requests must not be
   * able to change the phone number a resident standing in front of a burst main
   * is given, or point "Water main leak" at the wrong water authority.
   *
   * READING the register is NOT admin, because an officer referring a request
   * needs the list to choose from, and that is ordinary casework.
   *
   * RECORDING A REFERRAL is ordinary casework too (requests.edit, the derived
   * write rule). It is a note about something the officer did, like a comment or
   * a communication, and gating it behind admin would mean the person who rang
   * Essential Energy cannot write down that they rang Essential Energy. */
  @Get('authorities') authorities(@Council() c: string, @Query('q') q?: string, @Query('active') active?: string) {
    return this.ref.listAuthorities(c, { q, activeOnly: active === '1' || active === 'true' });
  }
  @Get('authorities/summary') authoritySummary(@Council() c: string, @Query('from') from?: string, @Query('to') to?: string) {
    return this.ref.referralSummary(c, { from, to });
  }
  /* The referral types that have been left with no answer to give, because every
     authority behind them is switched off. Read by the register screen so a
     council that correctly switches Sydney Water off is TOLD which resident
     answers that just removed, rather than finding out from a complaint. */
  @Get('authorities/silenced') silenced(@Council() c: string) { return this.ref.silencedReferralTypes(c); }
  /* Which authorities can actually be emailed a request, read by the register
     screen so a council learns it has mapped a type to an authority with no
     address BEFORE an officer tries to send to one.
     DECLARED ABOVE `authorities/:id`, and that is not stylistic: Nest matches in
     declaration order, so a literal path that sits below a sibling carrying a
     :param is never reached — the param route answers first with id='sendable'
     and the route looks broken in a way that is hard to see. */
  @Get('authorities/sendable') sendableAuthorities(@Council() c: string) { return this.ref.sendableAuthorities(c); }
  @Get('authorities/:id') authority(@Council() c: string, @Param('id') id: string) { return this.ref.getAuthority(c, id); }
  @Post('authorities') @RequirePermission('requests.admin') saveAuthority(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.ref.saveAuthority(c, u || null, b); }
  @Delete('authorities/:id') @RequirePermission('requests.admin') deleteAuthority(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.ref.deleteAuthority(c, u || null, id); }

  @Get('types/:id/referrals') typeReferrals(@Council() c: string, @Param('id') id: string) { return this.ref.typeReferrals(c, id); }
  @Post('types/:id/referrals') @RequirePermission('requests.admin') saveTypeReferrals(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.ref.saveTypeReferrals(c, u || null, id, b?.authorities || []);
  }
  @Post('types/:id/show-as-referral') @RequirePermission('requests.admin') showAsReferral(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.ref.setShowAsReferral(c, u || null, id, b?.show !== false);
  }

  @Post('requests/:id/refer') refer(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.ref.refer(c, u || null, id, b || {}); }
  @Post('requests/:id/refer/clear') clearReferral(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.ref.clearReferral(c, u || null, id); }

  /* ---- SENDING THE REQUEST ON -----------------------------------------------
   *
   * A POST that writes NOTHING, which is unusual enough to say why: composing
   * the email is a read, but it takes the three disclosure choices and the list
   * of photographs, and those do not belong in a query string. The preview an
   * officer reads and the email that is sent are built by the same method from
   * the same arguments, so the thing they approved is the thing that goes.
   *
   * Both are ordinary casework (requests.edit via the derived write rule) rather
   * than admin. Sending a report on to the organisation that owns the asset is
   * the job; it is the REGISTER behind it that is configuration. */
  @Post('requests/:id/refer/preview') previewSend(@Council() c: string, @Param('id') id: string, @Body() b: any) {
    return this.ref.composeSend(c, id, b || {});
  }
  @Post('requests/:id/refer/send') sendOn(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.ref.sendOn(c, u || null, id, b || {});
  }
  @Get('requests/:id/refer/sends') referralSends(@Council() c: string, @Param('id') id: string) { return this.ref.sendsFor(c, id); }

  // dashboard + reporting
  /* The board's filters. Officer, type and kind were here; category, team and
     division were added with the rebuilt dashboard, which filters on all six.
     Every one is optional and an absent one means "do not filter on this". */
  @Get('dashboard') dashboard(@Council() c: string, @CurrentUser() cu: any, @Query('scope') scope: string | undefined, @Query('from') from?: string, @Query('to') to?: string, @Query('officerId') officerId?: string, @Query('typeId') typeId?: string, @Query('kind') kind?: string, @Query('categoryId') categoryId?: string, @Query('teamId') teamId?: string, @Query('divisionId') divisionId?: string, @Query('unitId') unitId?: string) { return this.svc.dashboard(c, { from, to, officerId, typeId, categoryId, teamId, divisionId, unitId, viewer: SrController.viewer(cu), scope, kind: kind === 'councillor' || kind === 'service' ? kind : undefined }); }
  /* ---- `kind` ON ALL FOUR BOARDS -----------------------------------------
     A councillor request is a service_request whose type carries
     kind='councillor', and these four queries had no kind filter, so an
     elected member's request appeared on the general staff board, in both of
     its breakdowns and in the service-standards report. The parameter is
     validated to the two real values rather than passed through: `kind` on a
     query string arrives from a browser, and an unrecognised value would
     silently return an empty board rather than refusing. */
  /** Build 46: who is asking, so the structure can decide what they see. */
  static viewer(cu: any): { userId: string | null; perms: string[] } | null { return cu?.id ? { userId: String(cu.id), perms: Array.isArray(cu.permissions) ? cu.permissions : [] } : null; }
  private static reg(k?: string): 'service' | 'councillor' {
    return k === 'councillor' ? 'councillor' : 'service';
  }

  @Get('kanban') kanban(@Council() c: string, @CurrentUser() cu: any, @Query('kind') kind?: string, @Query('scope') scope?: string) { return this.svc.kanban(c, SrController.reg(kind), SrController.viewer(cu), scope); }
  @Get('breakdown') breakdown(@Council() c: string, @CurrentUser() cu: any, @Query('by') by: any, @Query('from') from?: string, @Query('to') to?: string, @Query('kind') kind?: string) { return this.svc.breakdown(c, by || 'department', { from, to, kind: SrController.reg(kind), viewer: SrController.viewer(cu) }); }
  @Get('ratings') ratings(@Council() c: string) { return this.svc.ratings(c); }
  @Post('app-feedback/:id/reviewed') feedbackReviewed(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setFeedbackReviewed(c, u || null, id, b?.reviewed !== false); }
  @Get('service-standards') serviceStandards(@Council() c: string, @Query('from') from?: string, @Query('to') to?: string, @Query('kind') kind?: string) { return this.svc.serviceStandards(c, { from, to, kind: SrController.reg(kind) }); }

  // requests
  @Get('requests') list(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() cu: any, @Query('scope') scope?: string, @Query('q') q?: string, @Query('customerId') customerId?: string, @Query('propertyId') propertyId?: string, @Query('deidentify') deidentify?: string, @Query('kind') kind?: string, @Query('unitId') unitId?: string) {
    // `deidentify=1` returns a customer-safe view: requests the customer only
    // corroborated are stripped of the original reporter's identity + private
    // content. Intended for a resident "my requests" surface.
    // `kind` scopes to service vs councillor requests (a request's kind is
    // inherited from its type); omitted returns both.
    return this.svc.list(c, { scope, q, customerId, propertyId, userId: u || undefined, viewer: SrController.viewer(cu), deidentifyForeign: deidentify === '1' || deidentify === 'true', kind: kind === 'councillor' || kind === 'service' ? kind : undefined, unitId: unitId || undefined });
  }
  /** How many the current filters really match, so the register can say when it
   *  is showing fewer than there are. Declared BEFORE `requests/:id` because
   *  Nest matches routes in order and `count` would otherwise be read as an id. */
  @Get('requests/count') listCount(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() cu: any, @Query('scope') scope?: string, @Query('q') q?: string, @Query('customerId') customerId?: string, @Query('propertyId') propertyId?: string, @Query('kind') kind?: string, @Query('unitId') unitId?: string) {
    return this.svc.listCount(c, { scope, q, customerId, propertyId, userId: u || undefined, viewer: SrController.viewer(cu), kind: kind === 'councillor' || kind === 'service' ? kind : undefined, unitId: unitId || undefined });
  }
  @Get('requests/:id') async get(@Council() c: string, @Param('id') id: string, @Req() req: any) {
    const out = await this.svc.getRequest(c, id);
    void this.views.record(c, req, 'service_request', id);
    return out;
  }
  @Get('requests/:id/history') history(@Council() c: string, @Param('id') id: string) { return this.svc.history(c, id); }
  @Get('requests/:id/fee') requestFee(@Council() c: string, @Param('id') id: string) { return this.svc.requestFee(c, id); }
  @Get('requests/:id/comments') comments(@Council() c: string, @Param('id') id: string) { return this.svc.comments(c, id); }
  @Post('requests') save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.saveRequest(c, u || null, b); }
  @Post('check-duplicates') checkDuplicates(@Council() c: string, @Body() b: any) { return this.svc.checkDuplicates(c, b || {}); }
  @Post('requests/:id/corroborate') corroborate(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.corroborate(c, u || null, id, b || {}); }
  // The "moved automatically" fields are the server's own: a client cannot claim a rule moved a request.
  @Post('requests/:id/status') changeStatus(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { const { auto, autoWhy, autoDetail, toSeq, ...dto } = b || {}; void auto; void autoWhy; void autoDetail; void toSeq; return this.svc.changeStatus(c, u || null, id, dto); }
  @Post('requests/:id/stage') moveStage(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.moveToStage(c, u || null, id, b?.stage, { comment: b?.comment, commentPublic: b?.commentPublic === true, override: b?.override === true, overrideReason: b?.overrideReason, reopenReason: b?.reopenReason }); }
  @Get('breakdown/requests') breakdownRequests(@Council() c: string, @CurrentUser() cu: any, @Query('by') by: any, @Query('value') value: string, @Query('from') from?: string, @Query('to') to?: string, @Query('kind') kind?: string) { return this.svc.breakdownRequests(c, by, value, { from, to, kind: SrController.reg(kind), viewer: SrController.viewer(cu) }); }
  @Post('requests/:id/finalise') finalise(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.finalise(c, u || null, id, b); }
  @Post('requests/:id/assign-to-me') assign(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.assignToMe(c, u || null, id); }
  @Post('requests/:id/reallocate') reallocate(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.reallocate(c, u || null, id, b); }
  @Post('requests/:id/sla') @RequirePermission('requests.sla') overrideSla(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.overrideSla(c, u || null, id, b); }
  @Post('requests/:id/comment') comment(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addComment(c, u || null, id, b); }
  @Post('requests/:id/communication') communication(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addCommunication(c, u || null, id, b); }
  @Post('requests/:id/rate') rate(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.rate(c, u || null, id, b); }
  @Delete('requests/:id') del(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteRequest(c, u || null, id); }

  // attachments (photos / documents)
  @Get('requests/:id/attachments') attachments(@Council() c: string, @Param('id') id: string) { return this.svc.listAttachments(c, id); }
  @Post('requests/:id/attachments') addAttachment(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.addAttachment(c, u || null, id, b); }
  /* Share an already-uploaded file with the customer, or stop showing it to
   * them. Ordinary casework, so the derived write rule (`requests.edit`) is the
   * right tier and there is no @RequirePermission here: deciding that the photo
   * an officer took of a pothole should be on the resident's own request is the
   * same day-to-day judgement as writing them a comment about it, not a change
   * to the council's configuration. The service refuses a body that is neither
   * a yes nor a no rather than reading anything unrecognised as "make private" —
   * see the long note on `setAttachmentVisibility`. */
  @Post('attachments/:id/visibility') setAttachmentVisibility(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) {
    return this.svc.setAttachmentVisibility(c, u || null, id, b?.isPublic);
  }
  @Delete('attachments/:id') delAttachment(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.deleteAttachment(c, u || null, id); }
  @Get('attachments/:id') async attachment(@Council() c: string, @Param('id') id: string, @Res() res: Response) {
    /* Metadata first, WITHOUT the bytes. `@PermModule('requests')` has already
       decided this caller may read casework by the time the handler runs, so the
       ordering buys less here than it does on the four portal routes — but this is
       the same service method those call, and the value of "nothing is read until
       the caller is cleared" is that it holds where it matters BECAUSE it holds
       everywhere. */
    const a = await this.svc.openAttachment(c, id);
    const body = await a.body();
    /* `attachment`, nosniff and a CSP of its own, exactly as the general
       attachment service does. This served `inline` with the stored content type
       and no CSP, and the staff app opens the bytes with `URL.createObjectURL`,
       which runs the document at the staff app's own origin - so the application
       CSP does not reach it and the session token is in reach of anything that
       does run. The upload gate now refuses the executable types too; this is the
       second of the two defences, and neither is sufficient alone.

       Byte for byte the same five headers on both branches: `sendInertFileStream`
       sets them from the same `inertFileHeaders`, so a saved file keeps its name
       and its disposition and only the route the bytes take to the socket has
       changed. */
    if (body.kind === 'stream') {
      /* `body.size` is what the STORE reported — stat() on the share, or the
         bucket's own Content-Length — never `a.byteSize`, which is a number the
         row remembers from upload time and would be a length nobody measured. */
      await sendInertFileStream(res, a.contentType, a.filename, body.stream, `service request attachment ${id}`, body.size);
      return;
    }
    res.set(inertFileHeaders(a.contentType, a.filename));
    res.send(body.data);
  }
}
