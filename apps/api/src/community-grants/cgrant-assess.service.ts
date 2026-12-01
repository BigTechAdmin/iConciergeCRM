import { BadRequestException, ForbiddenException, Injectable, NotFoundException, OnModuleInit, Optional } from '@nestjs/common';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';
import { MaintenanceService } from '../jobs/maintenance.service';
import { EmailService } from '../email/email.service';
import { CgrantService } from './cgrant.service';
import { CgrantFundingService } from './cgrant-funding.service';
import { Actor, APP_STATUS_LABEL, UUID, amount, can, round2, text, uuidOrNull } from './cgrant.shared';

/* =============================================================================
 * COMMUNITY GRANTS: assessment, moderation and approval (build 42; GRT-03)
 *
 * An ASSESSOR is a member of the round's panel given an application, with a due
 * date. They work in My Workspace, Grant Assessments, and need no other
 * permission. Before they can see anything beyond the applicant's name and the
 * project title they declare whether they have a conflict of interest; an
 * assessor who declares one cannot open or score that application, and their
 * assignment is left out of every figure. Each criterion is scored out of the
 * round's maximum with a comment; every score and every change to one is kept.
 *
 * MODERATION: the panel chair (or a grants administrator) sees every assessor's
 * scores side by side. Where the assessors are further apart than the round's
 * spread threshold the application is flagged. The chair can record a moderated
 * score, with a reason. Applications are ranked on the moderated score where
 * there is one and the average otherwise.
 *
 * APPROVAL: the ranked list with its recommendations goes to the delegate (who
 * holds Approve community grants) or to council (recorded against the meeting
 * and the resolution). Approved applications become award offers.
 * ===========================================================================*/

@Injectable()
export class CgrantAssessService implements OnModuleInit {
  constructor(
    private readonly tenant: TenantService,
    private readonly grants: CgrantService,
    private readonly funding: CgrantFundingService,
    @Optional() private readonly maintenance?: MaintenanceService,
    @Optional() private readonly email?: EmailService,
  ) {}

  onModuleInit() {
    this.maintenance?.onCouncilTick('cgrant.reminders', async (council) => { await this.remind(council); });
  }

  // ===========================================================================
  //  The assessor (My Workspace)
  // ===========================================================================
  async mine(council: string, actor: Actor) {
    return this.tenant.query(council,
      `SELECT s.id, s.status, s.due_date AS "dueDate", s.weighted_score AS "weightedScore", s.submitted_at AS "submittedAt",
              a.reference, a.project_title AS "projectTitle", o.name AS organisation, r.name AS round, a.amount_requested AS "amountRequested",
              (s.due_date < current_date AND s.status IN ('assigned','declared')) AS overdue
         FROM property.cgrant_assignment s JOIN property.cgrant_application a ON a.id=s.application_id
         JOIN property.community_organisation o ON o.id=a.organisation_id JOIN property.cgrant_round r ON r.id=a.round_id
        WHERE s.user_id=$1 AND s.status <> 'withdrawn' AND r.status NOT IN ('finalised','cancelled')
        ORDER BY (s.status IN ('assigned','declared')) DESC, s.due_date NULLS LAST`, [actor.id]);
  }

  private async myAssignment(c: PoolClient, actor: Actor, id: string, lock = false) {
    if (!UUID.test(String(id))) throw new NotFoundException('That assessment was not found.');
    const s = (await c.query(`SELECT s.*, a.round_id, a.status AS app_status, r.score_max, r.status AS round_status FROM property.cgrant_assignment s
                                JOIN property.cgrant_application a ON a.id=s.application_id JOIN property.cgrant_round r ON r.id=a.round_id WHERE s.id=$1${lock ? ' FOR UPDATE OF s' : ''}`, [id])).rows[0];
    if (!s || s.user_id !== actor.id) throw new NotFoundException('That assessment was not found.');
    return s;
  }

  async open(council: string, actor: Actor, id: string) {
    const s = await this.tenant.withUser(council, actor.id, (c) => this.myAssignment(c, actor, id));
    const head = (await this.tenant.query<any>(council,
      `SELECT a.reference, a.project_title AS "projectTitle", o.name AS organisation, r.name AS round FROM property.cgrant_application a
         JOIN property.community_organisation o ON o.id=a.organisation_id JOIN property.cgrant_round r ON r.id=a.round_id WHERE a.id=$1`, [s.application_id]))[0];
    const base = { id: s.id, status: s.status, dueDate: s.due_date, conflict: s.conflict, conflictNote: s.conflict_note, scoreMax: s.score_max, ...head };
    // Nothing more until a declaration is made, and nothing at all with a conflict.
    if (s.status === 'assigned' || s.status === 'conflict') return { ...base, application: null, criteria: [], scores: [] };
    const application = await this.grants.application(council, s.application_id, { forAssessor: true });
    const criteria = await this.tenant.query(council, `SELECT id, name, description, weight FROM property.cgrant_criterion WHERE round_id=$1 ORDER BY sort_order, name`, [s.round_id]);
    const scores = await this.tenant.query(council, `SELECT criterion_id AS "criterionId", score, comment FROM property.cgrant_score WHERE assignment_id=$1`, [s.id]);
    return { ...base, overallComment: s.overall_comment, weightedScore: s.weighted_score == null ? null : Number(s.weighted_score), application, criteria, scores };
  }

  /** The declaration comes first. A conflict closes the application to this assessor for good. */
  async declare(council: string, actor: Actor, id: string, dto: any) {
    if (typeof dto?.conflict !== 'boolean') throw new BadRequestException('Say whether you have a conflict of interest.');
    if (dto.conflict && !text(dto?.note)) throw new BadRequestException('Describe the conflict briefly, for the record.');
    await this.tenant.withUser(council, actor.id, async (c) => {
      const s = await this.myAssignment(c, actor, id, true);
      if (s.status !== 'assigned') throw new BadRequestException('You have already made your declaration for this application.');
      await c.query(`UPDATE property.cgrant_assignment SET status=$2, conflict=$3, conflict_note=$4, declared_at=now() WHERE id=$1`,
        [id, dto.conflict ? 'conflict' : 'declared', dto.conflict, text(dto.note, 1000)]);
      await this.grants.event(c, s.application_id, dto.conflict ? 'conflict' : 'declared',
        dto.conflict ? `${actor.displayName || 'An assessor'} declared a conflict of interest and is excluded: ${text(dto.note, 300)}` : `${actor.displayName || 'An assessor'} declared no conflict of interest`, actor.id);
      if (dto.conflict) await this.recompute(c, s.application_id);
    });
    return this.open(council, actor, id);
  }

  /** Save scores as the assessor goes; every change is kept. Submit when every criterion is scored. */
  async score(council: string, actor: Actor, id: string, dto: any) {
    const list: any[] = Array.isArray(dto?.scores) ? dto.scores : [];
    await this.tenant.withUser(council, actor.id, async (c) => {
      const s = await this.myAssignment(c, actor, id, true);
      if (s.status === 'assigned') throw new BadRequestException('Make your conflict of interest declaration first.');
      if (s.status === 'conflict') throw new ForbiddenException('You declared a conflict of interest, so you cannot score this application.');
      if (['decided', 'finalised', 'cancelled'].includes(s.round_status)) throw new BadRequestException('Decisions have been made on this round, so scores are closed.');
      const crit = (await c.query(`SELECT id FROM property.cgrant_criterion WHERE round_id=$1`, [s.round_id])).rows.map((x: any) => x.id);
      for (const x of list) {
        if (!crit.includes(x?.criterionId)) throw new BadRequestException('That criterion is not one of this round\'s.');
        const v = Number(x.score);
        if (!(v >= 0 && v <= s.score_max)) throw new BadRequestException(`A score is from 0 to ${s.score_max}.`);
        const old = (await c.query(`SELECT score FROM property.cgrant_score WHERE assignment_id=$1 AND criterion_id=$2`, [id, x.criterionId])).rows[0];
        await c.query(`INSERT INTO property.cgrant_score (assignment_id, criterion_id, score, comment) VALUES ($1,$2,$3,$4)
                       ON CONFLICT (assignment_id, criterion_id) DO UPDATE SET score=EXCLUDED.score, comment=EXCLUDED.comment, updated_at=now()`, [id, x.criterionId, v, text(x.comment, 2000)]);
        if (!old || Number(old.score) !== v) {
          await c.query(`INSERT INTO property.cgrant_score_history (assignment_id, criterion_id, old_score, new_score, comment, changed_by) VALUES ($1,$2,$3,$4,$5,$6)`,
            [id, x.criterionId, old ? old.score : null, v, text(x.comment, 2000), actor.id]);
        }
      }
      if (dto?.overallComment !== undefined) await c.query(`UPDATE property.cgrant_assignment SET overall_comment=$2 WHERE id=$1`, [id, text(dto.overallComment, 4000)]);
      if (dto?.submit === true) {
        const have = Number((await c.query(`SELECT count(*)::int AS n FROM property.cgrant_score WHERE assignment_id=$1`, [id])).rows[0].n);
        if (have < crit.length) throw new BadRequestException(`Score every criterion before submitting (${have} of ${crit.length} scored).`);
        const w = await this.weighted(c, id, s.score_max);
        const wasScored = s.status === 'scored';
        await c.query(`UPDATE property.cgrant_assignment SET status='scored', weighted_score=$2, submitted_at=now() WHERE id=$1`, [id, w]);
        await this.grants.event(c, s.application_id, 'scored', `${actor.displayName || 'An assessor'} ${wasScored ? 'changed and resubmitted' : 'submitted'} their scores (${w}%)`, actor.id);
        await this.recompute(c, s.application_id);
      } else if (s.status === 'scored') {
        // A change after submitting is recorded and the figures follow it.
        await c.query(`UPDATE property.cgrant_assignment SET weighted_score=$2 WHERE id=$1`, [id, await this.weighted(c, id, s.score_max)]);
        await this.recompute(c, s.application_id);
      }
    });
    return this.open(council, actor, id);
  }

  /** One assessor's weighted score, as a percentage of the most they could give. */
  private async weighted(c: PoolClient, assignmentId: string, max: number): Promise<number> {
    const r = (await c.query(`SELECT COALESCE(sum(s.score / $2::numeric * k.weight),0) AS got, COALESCE(sum(k.weight),0) AS w
                                FROM property.cgrant_score s JOIN property.cgrant_criterion k ON k.id=s.criterion_id WHERE s.assignment_id=$1`, [assignmentId, max])).rows[0];
    return Number(r.w) > 0 ? round2((Number(r.got) / Number(r.w)) * 100) : 0;
  }

  /** The application's average and spread, from the assessors with no conflict who have submitted. */
  private async recompute(c: PoolClient, appId: string) {
    const a = (await c.query(`SELECT a.status, r.spread_flag_pct FROM property.cgrant_application a JOIN property.cgrant_round r ON r.id=a.round_id WHERE a.id=$1`, [appId])).rows[0];
    const s = (await c.query(`SELECT weighted_score FROM property.cgrant_assignment WHERE application_id=$1 AND status='scored'`, [appId])).rows.map((x: any) => Number(x.weighted_score));
    const pending = Number((await c.query(`SELECT count(*)::int AS n FROM property.cgrant_assignment WHERE application_id=$1 AND status IN ('assigned','declared')`, [appId])).rows[0].n);
    const avg = s.length ? round2(s.reduce((x, y) => x + y, 0) / s.length) : null;
    const spread = s.length > 1 ? round2(Math.max(...s) - Math.min(...s)) : s.length ? 0 : null;
    const flagged = spread != null && spread > Number(a.spread_flag_pct);
    const nextStatus = ['in_assessment', 'assessed'].includes(a.status) ? (s.length && !pending ? 'assessed' : 'in_assessment') : a.status;
    await c.query(`UPDATE property.cgrant_application SET average_score=$2, spread=$3, spread_flagged=$4, status=$5 WHERE id=$1`, [appId, avg, spread, flagged, nextStatus]);
  }

  // ===========================================================================
  //  Moderation, ranking and recommendation (the chair)
  // ===========================================================================
  private async assertChair(c: PoolClient, actor: Actor, roundId: string) {
    if (can(actor, 'community.grants')) return;
    const chair = (await c.query(`SELECT 1 FROM property.cgrant_panel_member WHERE round_id=$1 AND user_id=$2 AND role='chair'`, [roundId, actor.id])).rowCount;
    if (!chair) throw new ForbiddenException('Moderation is for the panel chair or a grants administrator.');
  }

  /** Every assessor's scores side by side, the spread flagged, and the ranked list. */
  async moderation(council: string, actor: Actor, roundId: string) {
    const round = await this.grants.round(council, roundId);
    await this.tenant.withUser(council, actor.id, (c) => this.assertChair(c, actor, roundId));
    const apps = await this.tenant.query<any>(council,
      `SELECT a.id, a.reference, a.project_title AS "projectTitle", o.name AS organisation, a.amount_requested AS "amountRequested", c.name AS category, a.category_id AS "categoryId",
              a.status, a.average_score AS "averageScore", a.moderated_score AS "moderatedScore", a.moderation_reason AS "moderationReason", a.spread, a.spread_flagged AS "spreadFlagged",
              a.recommendation, a.recommended_amount AS "recommendedAmount", a.recommendation_note AS "recommendationNote", a.decision, a.rank,
              COALESCE(a.moderated_score, a.average_score) AS final
         FROM property.cgrant_application a JOIN property.community_organisation o ON o.id=a.organisation_id LEFT JOIN property.cgrant_round_category c ON c.id=a.category_id
        WHERE a.round_id=$1 AND a.status IN ('in_assessment','assessed','recommended','not_recommended','approved','declined','awarded','completed')
        ORDER BY COALESCE(a.moderated_score, a.average_score) DESC NULLS LAST, a.submitted_at`, [roundId]);
    const scores = await this.tenant.query<any>(council,
      `SELECT s.application_id AS "applicationId", s.id AS "assignmentId", u.display_name AS assessor, s.status, s.weighted_score AS "weightedScore", s.overall_comment AS "overallComment",
              (SELECT json_agg(json_build_object('criterionId', sc.criterion_id, 'score', sc.score, 'comment', sc.comment)) FROM property.cgrant_score sc WHERE sc.assignment_id=s.id) AS scores
         FROM property.cgrant_assignment s JOIN platform.app_user u ON u.id=s.user_id JOIN property.cgrant_application a ON a.id=s.application_id
        WHERE a.round_id=$1 AND s.status <> 'withdrawn' ORDER BY u.display_name`, [roundId]);
    const recommended = apps.reduce((t: number, a: any) => t + (a.recommendation && a.recommendation !== 'not_fund' ? Number(a.recommendedAmount || 0) : 0), 0);
    return {
      round: { id: round.id, name: round.name, status: round.status, statusLabel: round.statusLabel, totalBudget: round.totalBudget, approvalRoute: round.approvalRoute, scoreMax: round.scoreMax, spreadFlagPct: round.spreadFlagPct, categories: round.categories },
      criteria: round.criteria,
      applications: apps.map((a: any, i: number) => ({ ...a, position: i + 1, statusLabel: APP_STATUS_LABEL[a.status],
        assessors: scores.filter((s: any) => s.applicationId === a.id).map((s: any) => (s.status === 'conflict' ? { assessor: s.assessor, status: 'conflict' } : s)) })),
      budget: { total: round.totalBudget, recommended: round2(recommended), remaining: round2(round.totalBudget - recommended), over: recommended > round.totalBudget + 0.001,
        byCategory: round.categories.map((cat: any) => { const r = apps.filter((a: any) => a.categoryId === cat.id && a.recommendation && a.recommendation !== 'not_fund').reduce((t: number, a: any) => t + Number(a.recommendedAmount || 0), 0); return { id: cat.id, name: cat.name, budget: cat.budget, recommended: round2(r), over: r > cat.budget + 0.001 }; }) },
    };
  }

  async moderate(council: string, actor: Actor, appId: string, dto: any) {
    const score = dto?.moderatedScore === null || dto?.moderatedScore === '' ? null : Number(dto?.moderatedScore);
    if (score !== null && !(score >= 0 && score <= 100)) throw new BadRequestException('A moderated score is a percentage from 0 to 100.');
    if (!text(dto?.reason)) throw new BadRequestException('Give the reason for the moderated score. It is kept with the scores.');
    await this.tenant.withUser(council, actor.id, async (c) => {
      const a = (await c.query(`SELECT * FROM property.cgrant_application WHERE id=$1 FOR UPDATE`, [appId])).rows[0];
      if (!a) throw new NotFoundException('That application was not found.');
      await this.assertChair(c, actor, a.round_id);
      if (!['assessed', 'recommended', 'not_recommended', 'in_assessment'].includes(a.status)) throw new BadRequestException('Moderation is between assessment and the decision.');
      await c.query(`UPDATE property.cgrant_application SET moderated_score=$2, moderation_reason=$3, moderated_by=$4, moderated_at=now() WHERE id=$1`, [appId, score, text(dto.reason, 2000), actor.id]);
      await this.grants.event(c, appId, 'moderated', `Moderated score ${score == null ? 'cleared' : `${score}%`} (average ${a.average_score ?? 'none'}%): ${text(dto.reason, 500)}`, actor.id, { from: a.moderated_score, to: score });
      await this.rank(c, a.round_id);
    });
    return { id: appId };
  }

  private async rank(c: PoolClient, roundId: string) {
    await c.query(`UPDATE property.cgrant_application a SET rank = x.rn FROM (
                     SELECT id, row_number() OVER (ORDER BY COALESCE(moderated_score, average_score) DESC NULLS LAST, submitted_at) AS rn
                       FROM property.cgrant_application WHERE round_id=$1 AND status IN ('assessed','recommended','not_recommended','in_assessment')) x
                   WHERE a.id = x.id`, [roundId]);
  }

  async recommend(council: string, actor: Actor, appId: string, dto: any) {
    const rec = String(dto?.recommendation || '');
    if (!['fund', 'partial', 'not_fund'].includes(rec)) throw new BadRequestException('Recommend funding in full, in part, or not funding.');
    await this.tenant.withUser(council, actor.id, async (c) => {
      const a = (await c.query(`SELECT * FROM property.cgrant_application WHERE id=$1 FOR UPDATE`, [appId])).rows[0];
      if (!a) throw new NotFoundException('That application was not found.');
      await this.assertChair(c, actor, a.round_id);
      if (!['assessed', 'recommended', 'not_recommended'].includes(a.status)) throw new BadRequestException('Recommend once every assessor with no conflict has submitted.');
      let amt: number | null = null;
      if (rec === 'fund') amt = Number(a.amount_requested);
      if (rec === 'partial') {
        amt = amount(dto?.amount, 'The amount recommended');
        if (amt >= Number(a.amount_requested)) throw new BadRequestException('A part funding is less than the amount asked for.');
      }
      if (rec !== 'fund' && !text(dto?.note)) throw new BadRequestException('Say why, for the decision maker and the applicant.');
      await c.query(`UPDATE property.cgrant_application SET recommendation=$2, recommended_amount=$3, recommendation_note=$4, status=$5 WHERE id=$1`,
        [appId, rec, amt, text(dto?.note, 2000), rec === 'not_fund' ? 'not_recommended' : 'recommended']);
      await this.grants.event(c, appId, 'recommended', rec === 'not_fund' ? `Not recommended: ${text(dto?.note, 300)}` : `Recommended for $${Number(amt).toFixed(2)}${dto?.note ? `: ${text(dto.note, 300)}` : ''}`, actor.id);
      await this.rank(c, a.round_id);
    });
    return { id: appId };
  }

  /**
   * The decision on the ranked list: by the delegate (Approve community grants)
   * or by council, recorded against the meeting and the resolution. Every
   * application with a recommendation is decided as recommended unless the
   * decision says otherwise for it; approved ones become award offers.
   */
  async decide(council: string, actor: Actor, roundId: string, dto: any) {
    const round = await this.grants.round(council, roundId);
    const route = dto?.route === 'council' ? 'council' : 'delegate';
    if (route === 'delegate' && !can(actor, 'community.grantapprove')) throw new ForbiddenException('Approving grants as the delegate needs the Approve community grants permission.');
    if (route === 'council' && !can(actor, 'community.grants')) throw new ForbiddenException('Recording council\'s resolution needs the grants administrator permission.');
    const meeting = uuidOrNull(dto?.govMeetingId, 'The meeting');
    if (route === 'council' && (!meeting || !text(dto?.resolutionRef))) throw new BadRequestException('Choose the council meeting and give the resolution number.');
    if (round.status !== 'assessing') throw new BadRequestException('Decisions are made on a round that is being assessed.');
    const overrides = new Map<string, any>((Array.isArray(dto?.decisions) ? dto.decisions : []).filter((d: any) => UUID.test(String(d?.applicationId))).map((d: any) => [d.applicationId, d]));
    const made: string[] = [];
    await this.tenant.withUser(council, actor.id, async (c) => {
      if (meeting && !(await c.query(`SELECT 1 FROM property.gov_meeting WHERE id=$1`, [meeting])).rowCount) throw new BadRequestException('That meeting was not found.');
      const apps = (await c.query(`SELECT * FROM property.cgrant_application WHERE round_id=$1 AND status IN ('assessed','recommended','not_recommended','in_assessment') FOR UPDATE`, [roundId])).rows;
      const undecided = apps.filter((a: any) => !a.recommendation && !overrides.has(a.id));
      if (undecided.length) throw new BadRequestException(`${undecided.map((a: any) => a.reference).join(', ')} ${undecided.length === 1 ? 'has' : 'have'} no recommendation yet.`);
      for (const a of apps) {
        const o = overrides.get(a.id);
        const decision = o?.decision ? (o.decision === 'approved' ? 'approved' : 'declined') : (a.recommendation === 'not_fund' ? 'declined' : 'approved');
        const amt = decision === 'approved' ? (o?.amount != null ? amount(o.amount, `The amount for ${a.reference}`) : Number(a.recommended_amount || a.amount_requested)) : null;
        if (amt != null && amt > Number(a.amount_requested) + 0.001) throw new BadRequestException(`${a.reference}: more than the applicant asked for cannot be approved.`);
        await c.query(`UPDATE property.cgrant_application SET decision=$2, decision_route=$3, decision_by=$4, decision_at=now(), decision_note=$5, gov_meeting_id=$6, resolution_ref=$7, status=$2 WHERE id=$1`,
          [a.id, decision, route, actor.id, text(o?.note ?? dto?.note, 2000), meeting, text(dto?.resolutionRef, 60)]);
        await this.grants.event(c, a.id, 'decided', `${decision === 'approved' ? `Approved for $${Number(amt).toFixed(2)}` : 'Not funded'} ${route === 'council' ? `by council resolution ${text(dto?.resolutionRef, 60)}` : `by ${actor.displayName || 'the delegate'}`}`, actor.id, { route, amount: amt });
        if (decision === 'approved') made.push(a.id);
        (a as any)._amount = amt;
      }
      await c.query(`UPDATE property.cgrant_round SET status='decided' WHERE id=$1`, [roundId]);
      for (const a of apps.filter((x: any) => made.includes(x.id))) await this.funding.offer(c, council, actor, a.id, (a as any)._amount);
    });
    return { decided: true, approved: made.length, round: await this.grants.round(council, roundId) };
  }

  // ===========================================================================
  //  Reminders: an assessment due within two days, or overdue, once a day
  // ===========================================================================
  async remind(council: string) {
    const due = await this.tenant.query<any>(council,
      `SELECT s.id, s.user_id, s.due_date, a.reference, a.project_title, u.email
         FROM property.cgrant_assignment s JOIN property.cgrant_application a ON a.id=s.application_id JOIN property.cgrant_round r ON r.id=a.round_id
         JOIN platform.app_user u ON u.id=s.user_id
        WHERE s.status IN ('assigned','declared') AND s.due_date IS NOT NULL AND s.due_date <= current_date + 2 AND r.status='assessing'
          AND (s.reminded_on IS NULL OR s.reminded_on < current_date)`).catch(() => [] as any[]);
    for (const s of due) {
      const overdue = new Date(String(s.due_date).slice(0, 10)) < new Date(new Date().toISOString().slice(0, 10));
      const title = `${overdue ? 'Overdue' : 'Due soon'}: grant assessment ${s.reference}`;
      const body = `${s.project_title}. ${overdue ? 'Was due' : 'Due'} ${String(s.due_date).slice(0, 10)}. Open My Workspace, Grant Assessments.`;
      await this.tenant.withUser(council, null, async (c) => {
        await c.query(`UPDATE property.cgrant_assignment SET reminded_on=current_date WHERE id=$1`, [s.id]);
        await c.query(`INSERT INTO property.staff_notification (user_id, kind, title, body, link_kind, link_id) VALUES ($1,'cgrant',$2,$3,'cgrant_assignment',$4)`, [s.user_id, title, body, s.id]);
      });
      if (s.email && /@/.test(s.email)) void this.email?.send(council, { to: s.email, subject: title, html: `<p>${body}</p>`, text: body }, { userId: null } as any).catch(() => undefined);
    }
    return { reminded: due.length };
  }

  /** The full audit for one application: every score and every change to it. */
  async scoreHistory(council: string, appId: string) {
    return this.tenant.query(council,
      `SELECT h.changed_at AS "changedAt", u.display_name AS assessor, k.name AS criterion, h.old_score AS "oldScore", h.new_score AS "newScore", h.comment
         FROM property.cgrant_score_history h JOIN property.cgrant_assignment s ON s.id=h.assignment_id JOIN platform.app_user u ON u.id=s.user_id
         LEFT JOIN property.cgrant_criterion k ON k.id=h.criterion_id WHERE s.application_id=$1 ORDER BY h.changed_at, h.id`, [appId]);
  }
}
