import { BadRequestException, ForbiddenException, Injectable, NotFoundException, OnModuleInit, Optional } from '@nestjs/common';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';
import { MaintenanceService } from '../jobs/maintenance.service';
import { LowcodeService } from '../lowcode/lowcode.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { validAbn } from '../ap/ap.service';
import { Actor, APP_STATUS_LABEL, DOC_TYPES, ROUND_STATUS_LABEL, UUID, amount, can, dateOrNull, round2, roundStatus, text, uuidOrNull } from './cgrant.shared';

/* =============================================================================
 * COMMUNITY GRANTS: programs, rounds, eligibility and applications
 * (build 42; GRT-01 and GRT-02)
 *
 * A PROGRAM is the council's standing grant scheme ("Community Grants"); a ROUND
 * is one call for applications in it, with its dates, budget (overall and by
 * category), request limits, eligibility rules, access (public, invited or
 * internal), the Form Builder form applicants fill in, the assessment criteria
 * with their weights, and the panel. A published round opens and closes by its
 * own dates: nobody has to remember to do it.
 *
 * Applicants are ORGANISATIONS, the council's existing stakeholder register
 * (community_organisation). A resident who signs in to the app can create an
 * organisation or be invited to one, and every member can see and work on that
 * organisation's applications, and only those. Nobody sees another
 * organisation's application, and a member is never shown another member's
 * details: the owner sees the email addresses they invited, nothing more.
 * ===========================================================================*/

export type Eligibility = { orgTypes?: string[]; requireAbn?: boolean; requireIncorporation?: boolean; inLgaOnly?: boolean; noOverdueAcquittals?: boolean; requiredDocuments?: string[] };
const ORG_TYPES = ['charity', 'school', 'religious', 'club', 'resident_group', 'community', 'business', 'government', 'other'];

@Injectable()
export class CgrantService implements OnModuleInit {
  constructor(
    private readonly tenant: TenantService,
    private readonly attachments: AttachmentsService,
    @Optional() private readonly lowcode?: LowcodeService,
    @Optional() private readonly maintenance?: MaintenanceService,
  ) {}

  onModuleInit() {
    this.maintenance?.onCouncilTick('cgrant.rounds', async (council) => { await this.tickRounds(council); });
  }

  /** Rounds open and close by their dates. */
  async tickRounds(council: string) {
    return this.tenant.query(council,
      `UPDATE property.cgrant_round SET status = CASE WHEN opens_at IS NOT NULL AND now() < opens_at THEN 'scheduled'
                                                      WHEN closes_at IS NOT NULL AND now() >= closes_at THEN 'closed' ELSE 'open' END
        WHERE status IN ('scheduled','open','closed')
          AND status IS DISTINCT FROM CASE WHEN opens_at IS NOT NULL AND now() < opens_at THEN 'scheduled'
                                           WHEN closes_at IS NOT NULL AND now() >= closes_at THEN 'closed' ELSE 'open' END
      RETURNING id, status`).catch(() => []);
  }

  async event(c: PoolClient, appId: string, kind: string, note: string, user: string | null, detail?: any, byCustomer = false) {
    await c.query(`INSERT INTO property.cgrant_event (application_id, kind, note, detail, by_user, by_customer) VALUES ($1,$2,$3,$4::jsonb,$5,$6)`,
      [appId, kind, note.slice(0, 2000), detail ? JSON.stringify(detail) : null, user, byCustomer]);
  }

  // ===========================================================================
  //  Programs
  // ===========================================================================
  programs(council: string) {
    return this.tenant.query(council,
      `SELECT p.id, p.code, p.name, p.description, p.expense_account_code AS "expenseAccountCode", p.is_active AS "isActive",
              (SELECT count(*)::int FROM property.cgrant_round r WHERE r.program_id=p.id) AS rounds
         FROM property.cgrant_program p ORDER BY p.is_active DESC, p.name`);
  }

  async saveProgram(council: string, user: string | null, dto: any) {
    const name = text(dto?.name, 200);
    if (!name) throw new BadRequestException('A program needs a name.');
    const code = (text(dto?.code, 40) || name).toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
    const acct = text(dto?.expenseAccountCode, 20) || '5600';
    return this.tenant.withUser(council, user, async (c) => {
      try {
        if (dto?.id) {
          const r = await c.query(`UPDATE property.cgrant_program SET name=$2, description=$3, expense_account_code=$4, is_active=COALESCE($5, is_active) WHERE id=$1 RETURNING id`,
            [uuidOrNull(dto.id, 'The program'), name, text(dto.description), acct, dto.isActive == null ? null : dto.isActive === true]);
          if (!r.rowCount) throw new NotFoundException('That program was not found.');
          return { id: dto.id };
        }
        return (await c.query(`INSERT INTO property.cgrant_program (code, name, description, expense_account_code, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id, code`,
          [code, name, text(dto?.description), acct, user])).rows[0];
      } catch (e: any) {
        if (e?.code === '23505') throw new BadRequestException(`A program with the code ${code} already exists.`);
        throw e;
      }
    });
  }

  // ===========================================================================
  //  Rounds
  // ===========================================================================
  async rounds(council: string, q: any = {}) {
    const rows = await this.tenant.query<any>(council,
      `SELECT r.id, r.code, r.name, r.program_id AS "programId", p.name AS program, r.opens_at AS "opensAt", r.closes_at AS "closesAt", r.status, r.opens_at, r.closes_at,
              r.access, r.total_budget AS "totalBudget", r.min_request AS "minRequest", r.max_request AS "maxRequest", r.approval_route AS "approvalRoute",
              r.assessment_due AS "assessmentDue",
              (SELECT count(*)::int FROM property.cgrant_application a WHERE a.round_id=r.id AND a.status <> 'draft') AS applications,
              (SELECT COALESCE(sum(w.amount),0) FROM property.cgrant_award w JOIN property.cgrant_application a ON a.id=w.application_id WHERE a.round_id=r.id AND w.status <> 'cancelled') AS committed
         FROM property.cgrant_round r JOIN property.cgrant_program p ON p.id=r.program_id
        WHERE ($1::uuid IS NULL OR r.program_id=$1) ORDER BY COALESCE(r.opens_at, r.created_at) DESC`, [uuidOrNull(q.programId, 'The program')]);
    return rows.map(({ opens_at, closes_at, ...r }) => { const st = roundStatus({ status: r.status, opens_at, closes_at }); return { ...r, status: st, statusLabel: ROUND_STATUS_LABEL[st], available: round2(Number(r.totalBudget) - Number(r.committed)) }; });
  }

  async round(council: string, id: string) {
    if (!UUID.test(String(id))) throw new NotFoundException('That round was not found.');
    const r = (await this.tenant.query<any>(council,
      `SELECT r.*, p.name AS program_name, p.expense_account_code FROM property.cgrant_round r JOIN property.cgrant_program p ON p.id=r.program_id WHERE r.id=$1`, [id]))[0];
    if (!r) throw new NotFoundException('That round was not found.');
    const [categories, criteria, panel, invites] = await Promise.all([
      this.tenant.query<any>(council, `SELECT c.id, c.name, c.budget, c.sort_order AS "sortOrder",
                                          (SELECT COALESCE(sum(w.amount),0) FROM property.cgrant_award w JOIN property.cgrant_application a ON a.id=w.application_id WHERE a.category_id=c.id AND w.status <> 'cancelled') AS committed
                                     FROM property.cgrant_round_category c WHERE c.round_id=$1 ORDER BY c.sort_order, c.name`, [id]),
      this.tenant.query(council, `SELECT id, name, description, weight, sort_order AS "sortOrder" FROM property.cgrant_criterion WHERE round_id=$1 ORDER BY sort_order, name`, [id]),
      this.tenant.query(council, `SELECT m.id, m.user_id AS "userId", u.display_name AS name, m.role FROM property.cgrant_panel_member m JOIN platform.app_user u ON u.id=m.user_id WHERE m.round_id=$1 ORDER BY m.role DESC, u.display_name`, [id]),
      this.tenant.query(council, `SELECT o.id, o.name FROM property.cgrant_round_invite i JOIN property.community_organisation o ON o.id=i.organisation_id WHERE i.round_id=$1 ORDER BY o.name`, [id]),
    ]);
    const st = roundStatus(r);
    return {
      id: r.id, code: r.code, name: r.name, description: r.description, programId: r.program_id, program: r.program_name,
      opensAt: r.opens_at, closesAt: r.closes_at, status: st, statusLabel: ROUND_STATUS_LABEL[st], storedStatus: r.status, access: r.access,
      totalBudget: Number(r.total_budget), minRequest: r.min_request == null ? null : Number(r.min_request), maxRequest: r.max_request == null ? null : Number(r.max_request),
      formKey: r.form_key, eligibility: r.eligibility || {}, approvalRoute: r.approval_route, scoreMax: r.score_max, spreadFlagPct: Number(r.spread_flag_pct),
      assessmentDue: r.assessment_due, acquittalMonths: r.acquittal_months, agreementTemplateId: r.agreement_template_id, expenseAccountCode: r.expense_account_code,
      categories: categories.map((x: any) => ({ ...x, budget: Number(x.budget), committed: Number(x.committed), available: round2(Number(x.budget) - Number(x.committed)) })),
      criteria, panel, invites,
    };
  }

  private eligibilityOf(dto: any): Eligibility {
    const e = dto || {};
    const out: Eligibility = {};
    if (Array.isArray(e.orgTypes) && e.orgTypes.length) {
      for (const t of e.orgTypes) if (!ORG_TYPES.includes(t)) throw new BadRequestException(`"${t}" is not a kind of organisation.`);
      out.orgTypes = e.orgTypes;
    }
    for (const k of ['requireAbn', 'requireIncorporation', 'inLgaOnly', 'noOverdueAcquittals'] as const) if (e[k] === true) out[k] = true;
    if (Array.isArray(e.requiredDocuments) && e.requiredDocuments.length) {
      for (const d of e.requiredDocuments) if (!DOC_TYPES[d]) throw new BadRequestException(`"${d}" is not a kind of document.`);
      out.requiredDocuments = e.requiredDocuments;
    }
    return out;
  }

  async saveRound(council: string, user: string | null, dto: any) {
    const name = text(dto?.name, 200);
    if (!name) throw new BadRequestException('A round needs a name.');
    const programId = uuidOrNull(dto?.programId, 'The program');
    if (!programId && !dto?.id) throw new BadRequestException('Choose the program the round belongs to.');
    if (dto?.access && !['public', 'invited', 'internal'].includes(dto.access)) throw new BadRequestException('A round is open to the public, by invitation, or internal.');
    if (dto?.approvalRoute && !['delegate', 'council'].includes(dto.approvalRoute)) throw new BadRequestException('Decisions are made by a delegate or by council resolution.');
    const minR = dto?.minRequest === '' || dto?.minRequest == null ? null : amount(dto.minRequest, 'The smallest request', true);
    const maxR = dto?.maxRequest === '' || dto?.maxRequest == null ? null : amount(dto.maxRequest, 'The largest request');
    if (minR != null && maxR != null && minR > maxR) throw new BadRequestException('The smallest request is larger than the largest.');
    const opens = dto?.opensAt ? new Date(dto.opensAt) : null, closes = dto?.closesAt ? new Date(dto.closesAt) : null;
    if ((opens && isNaN(+opens)) || (closes && isNaN(+closes))) throw new BadRequestException('The opening and closing dates must be dates and times.');
    if (opens && closes && closes <= opens) throw new BadRequestException('A round closes after it opens.');
    const vals = [name, text(dto?.description, 4000), opens, closes, dto?.access || 'public', amount(dto?.totalBudget ?? 0, 'The total budget', true), minR, maxR,
      text(dto?.formKey, 80), JSON.stringify(this.eligibilityOf(dto?.eligibility)), dto?.approvalRoute || 'delegate',
      Math.min(100, Math.max(1, Math.round(Number(dto?.scoreMax) || 10))), Math.max(0, Number(dto?.spreadFlagPct ?? 20)),
      dateOrNull(dto?.assessmentDue, 'The assessment due date'), Math.min(60, Math.max(1, Math.round(Number(dto?.acquittalMonths) || 12))),
      uuidOrNull(dto?.agreementTemplateId, 'The agreement template')];
    const id = await this.tenant.withUser(council, user, async (c) => {
      if (vals[8] && !(await c.query(`SELECT 1 FROM meta.screen WHERE key=$1 AND is_active AND resident_facing`, [vals[8]])).rowCount) {
        throw new BadRequestException('The application form must be a Form Builder form that is shown to residents.');
      }
      try {
        if (dto?.id) {
          const cur = (await c.query(`SELECT status FROM property.cgrant_round WHERE id=$1`, [dto.id])).rows[0];
          if (!cur) throw new NotFoundException('That round was not found.');
          await c.query(`UPDATE property.cgrant_round SET name=$2, description=$3, opens_at=$4, closes_at=$5, access=$6, total_budget=$7, min_request=$8, max_request=$9,
                           form_key=$10, eligibility=$11::jsonb, approval_route=$12, score_max=$13, spread_flag_pct=$14, assessment_due=$15, acquittal_months=$16, agreement_template_id=$17 WHERE id=$1`,
            [dto.id, ...vals]);
          return dto.id;
        }
        const code = (text(dto?.code, 40) || name).toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
        return (await c.query(`INSERT INTO property.cgrant_round (program_id, code, name, description, opens_at, closes_at, access, total_budget, min_request, max_request, form_key,
                                 eligibility, approval_route, score_max, spread_flag_pct, assessment_due, acquittal_months, agreement_template_id, created_by)
                               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15,$16,$17,$18,$19) RETURNING id`, [programId, code, ...vals, user])).rows[0].id;
      } catch (e: any) {
        if (e?.code === '23505') throw new BadRequestException('A round with that code already exists.');
        throw e;
      }
    });
    if (Array.isArray(dto?.categories)) await this.setCategories(council, user, id, dto.categories);
    if (Array.isArray(dto?.criteria)) await this.setCriteria(council, user, id, dto.criteria);
    return this.round(council, id);
  }

  private async setCategories(council: string, user: string | null, roundId: string, list: any[]) {
    await this.tenant.withUser(council, user, async (c) => {
      const keep: string[] = [];
      for (const [i, x] of list.entries()) {
        const name = text(x?.name, 120);
        if (!name) throw new BadRequestException('Each category needs a name.');
        const b = amount(x?.budget ?? 0, `The budget for ${name}`, true);
        if (x?.id && UUID.test(String(x.id))) {
          await c.query(`UPDATE property.cgrant_round_category SET name=$3, budget=$4, sort_order=$5 WHERE id=$1 AND round_id=$2`, [x.id, roundId, name, b, i]);
          keep.push(x.id);
        } else keep.push((await c.query(`INSERT INTO property.cgrant_round_category (round_id, name, budget, sort_order) VALUES ($1,$2,$3,$4) RETURNING id`, [roundId, name, b, i])).rows[0].id);
      }
      const gone = (await c.query(`SELECT c.id, c.name, EXISTS (SELECT 1 FROM property.cgrant_application a WHERE a.category_id=c.id) AS used FROM property.cgrant_round_category c WHERE c.round_id=$1 AND NOT (c.id = ANY($2::uuid[]))`, [roundId, keep])).rows;
      for (const g of gone) {
        if (g.used) throw new BadRequestException(`Applications are in the ${g.name} category, so it cannot be taken out.`);
        await c.query(`DELETE FROM property.cgrant_round_category WHERE id=$1`, [g.id]);
      }
    });
  }

  private async setCriteria(council: string, user: string | null, roundId: string, list: any[]) {
    await this.tenant.withUser(council, user, async (c) => {
      const scored = (await c.query(`SELECT 1 FROM property.cgrant_score s JOIN property.cgrant_assignment a ON a.id=s.assignment_id JOIN property.cgrant_application p ON p.id=a.application_id WHERE p.round_id=$1 LIMIT 1`, [roundId])).rowCount;
      const keep: string[] = [];
      for (const [i, x] of list.entries()) {
        const name = text(x?.name, 200);
        if (!name) throw new BadRequestException('Each criterion needs a name.');
        const w = Number(x?.weight);
        if (!(w > 0 && w <= 100)) throw new BadRequestException(`The weight of ${name} must be a number above zero.`);
        if (x?.id && UUID.test(String(x.id))) {
          await c.query(`UPDATE property.cgrant_criterion SET name=$3, description=$4, weight=$5, sort_order=$6 WHERE id=$1 AND round_id=$2`, [x.id, roundId, name, text(x.description, 2000), w, i]);
          keep.push(x.id);
        } else {
          if (scored) throw new BadRequestException('Scoring has started, so criteria cannot be added now.');
          keep.push((await c.query(`INSERT INTO property.cgrant_criterion (round_id, name, description, weight, sort_order) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [roundId, name, text(x.description, 2000), w, i])).rows[0].id);
        }
      }
      const gone = (await c.query(`SELECT id FROM property.cgrant_criterion WHERE round_id=$1 AND NOT (id = ANY($2::uuid[]))`, [roundId, keep])).rows;
      if (gone.length && scored) throw new BadRequestException('Scoring has started, so criteria cannot be taken out now.');
      for (const g of gone) await c.query(`DELETE FROM property.cgrant_criterion WHERE id=$1`, [g.id]);
    });
  }

  /** Move a round on: publish (draft to scheduled, then it opens and closes itself), start assessment, finalise, cancel. */
  async roundAction(council: string, user: string | null, id: string, action: string) {
    const r = await this.round(council, id);
    await this.tenant.withUser(council, user, async (c) => {
      if (action === 'publish') {
        if (r.status !== 'draft') throw new BadRequestException('Only a draft round is published.');
        const missing = [!r.opensAt && 'the opening date', !r.closesAt && 'the closing date', !(r.totalBudget > 0) && 'the budget', !r.criteria.length && 'at least one assessment criterion'].filter(Boolean);
        if (missing.length) throw new BadRequestException(`Before publishing, set ${missing.join(', ')}.`);
        if (r.access !== 'internal' && !r.formKey) throw new BadRequestException('Choose the application form before publishing a round applicants see.');
        await c.query(`UPDATE property.cgrant_round SET status='scheduled' WHERE id=$1`, [id]);
      } else if (action === 'assess') {
        if (r.status !== 'closed') throw new BadRequestException('Assessment starts once the round has closed.');
        if (!r.panel.length) throw new BadRequestException('Add the assessment panel first.');
        await c.query(`UPDATE property.cgrant_round SET status='assessing' WHERE id=$1`, [id]);
      } else if (action === 'finalise') {
        if (r.status !== 'decided') throw new BadRequestException('A round is finalised once its decisions are made.');
        await c.query(`UPDATE property.cgrant_round SET status='finalised' WHERE id=$1`, [id]);
      } else if (action === 'cancel') {
        if (['decided', 'finalised'].includes(r.status)) throw new BadRequestException('A decided round is not cancelled.');
        await c.query(`UPDATE property.cgrant_round SET status='cancelled' WHERE id=$1`, [id]);
      } else throw new BadRequestException('Unknown action.');
    });
    await this.tickRounds(council);
    return this.round(council, id);
  }

  async setPanel(council: string, user: string | null, id: string, dto: any) {
    const members: Array<{ userId: string; role: string }> = (Array.isArray(dto?.members) ? dto.members : []).filter((m: any) => UUID.test(String(m?.userId)));
    if (members.filter((m) => m.role === 'chair').length > 1) throw new BadRequestException('A panel has one chair.');
    await this.tenant.withUser(council, user, async (c) => {
      await this.round(council, id);
      const ids = members.map((m) => m.userId);
      const gone = (await c.query(`SELECT m.user_id FROM property.cgrant_panel_member m WHERE m.round_id=$1 AND NOT (m.user_id = ANY($2::uuid[]))
                                     AND EXISTS (SELECT 1 FROM property.cgrant_assignment a JOIN property.cgrant_application p ON p.id=a.application_id WHERE p.round_id=$1 AND a.user_id=m.user_id AND a.status IN ('scored'))`, [id, ids])).rows;
      if (gone.length) throw new BadRequestException('An assessor who has already scored stays on the panel, so the scores keep their assessor.');
      await c.query(`DELETE FROM property.cgrant_panel_member WHERE round_id=$1 AND NOT (user_id = ANY($2::uuid[]))`, [id, ids]);
      for (const m of members) {
        await c.query(`INSERT INTO property.cgrant_panel_member (round_id, user_id, role) VALUES ($1,$2,$3) ON CONFLICT (round_id, user_id) DO UPDATE SET role=EXCLUDED.role`,
          [id, m.userId, m.role === 'chair' ? 'chair' : 'assessor']);
      }
    });
    return this.round(council, id);
  }

  async setInvites(council: string, user: string | null, id: string, dto: any) {
    const orgs: string[] = (Array.isArray(dto?.organisationIds) ? dto.organisationIds : []).filter((x: any) => UUID.test(String(x)));
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`DELETE FROM property.cgrant_round_invite WHERE round_id=$1 AND NOT (organisation_id = ANY($2::uuid[]))`, [id, orgs]);
      for (const o of orgs) await c.query(`INSERT INTO property.cgrant_round_invite (round_id, organisation_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [id, o]);
    });
    return this.round(council, id);
  }

  // ===========================================================================
  //  Eligibility: told before starting, checked again at submission
  // ===========================================================================
  async eligibility(c: PoolClient, roundId: string, orgId: string): Promise<{ eligible: boolean; reasons: string[] }> {
    const r = (await c.query(`SELECT eligibility, access FROM property.cgrant_round WHERE id=$1`, [roundId])).rows[0];
    const o = (await c.query(`SELECT * FROM property.community_organisation WHERE id=$1`, [orgId])).rows[0];
    if (!r || !o) return { eligible: false, reasons: ['The round or the organisation was not found.'] };
    const e: Eligibility = r.eligibility || {};
    const reasons: string[] = [];
    if (r.access === 'invited' && !(await c.query(`SELECT 1 FROM property.cgrant_round_invite WHERE round_id=$1 AND organisation_id=$2`, [roundId, orgId])).rowCount) {
      reasons.push('This round is by invitation, and this organisation has not been invited.');
    }
    if (e.orgTypes?.length && !e.orgTypes.includes(o.org_type)) reasons.push(`This round is for these kinds of organisation: ${e.orgTypes.map((t) => t.replace('_', ' ')).join(', ')}. This organisation is recorded as ${String(o.org_type || 'not stated').replace('_', ' ')}.`);
    if (e.requireAbn && !(o.abn && validAbn(String(o.abn)))) reasons.push('The organisation needs a valid ABN.');
    if (e.requireIncorporation && !text(o.incorporation_number)) reasons.push('The organisation needs to be incorporated: add its incorporation number.');
    if (e.inLgaOnly && o.in_lga !== true) reasons.push('The organisation needs to be based in the council\'s area.');
    if (e.noOverdueAcquittals) {
      const overdue = (await c.query(
        `SELECT w.reference FROM property.cgrant_award w JOIN property.cgrant_application a ON a.id=w.application_id
          WHERE a.organisation_id=$1 AND w.status IN ('accepted','active') AND w.acquittal_due < current_date
            AND NOT EXISTS (SELECT 1 FROM property.cgrant_report rp WHERE rp.award_id=w.id AND rp.kind='acquittal' AND rp.status <> 'returned')`, [orgId])).rows;
      if (overdue.length) reasons.push(`An acquittal is overdue for an earlier grant (${overdue.map((x: any) => x.reference).join(', ')}). Send it in first.`);
    }
    return { eligible: reasons.length === 0, reasons };
  }

  // ===========================================================================
  //  Staff: applications
  // ===========================================================================
  async applications(council: string, q: any = {}) {
    return this.tenant.query(council,
      `SELECT a.id, a.reference, a.round_id AS "roundId", r.name AS round, a.organisation_id AS "organisationId", o.name AS organisation, a.project_title AS "projectTitle",
              a.amount_requested AS "amountRequested", c.name AS category, a.status, a.channel, a.submitted_at AS "submittedAt", a.average_score AS "averageScore",
              a.moderated_score AS "moderatedScore", a.spread_flagged AS "spreadFlagged", a.rank, a.recommendation, a.recommended_amount AS "recommendedAmount", a.decision,
              (SELECT count(*)::int FROM property.cgrant_assignment s WHERE s.application_id=a.id AND s.status='scored') AS scored,
              (SELECT count(*)::int FROM property.cgrant_assignment s WHERE s.application_id=a.id AND s.status NOT IN ('conflict','withdrawn')) AS assessors
         FROM property.cgrant_application a JOIN property.cgrant_round r ON r.id=a.round_id JOIN property.community_organisation o ON o.id=a.organisation_id
         LEFT JOIN property.cgrant_round_category c ON c.id=a.category_id
        WHERE ($1::uuid IS NULL OR a.round_id=$1) AND ($2::text IS NULL OR a.status=$2) AND (a.status <> 'draft' OR $3::boolean)
        ORDER BY a.submitted_at DESC NULLS LAST, a.created_at DESC LIMIT 2000`,
      [uuidOrNull(q.roundId, 'The round'), text(q.status, 30), q.drafts === 'true']).then((rows: any[]) => rows.map((x) => ({ ...x, statusLabel: APP_STATUS_LABEL[x.status] })));
  }

  async application(council: string, id: string, opts: { forAssessor?: boolean } = {}) {
    if (!UUID.test(String(id))) throw new NotFoundException('That application was not found.');
    const a = (await this.tenant.query<any>(council,
      `SELECT a.*, r.name AS round_name, r.code AS round_code, r.form_key, r.score_max, r.status AS round_status, r.opens_at, r.closes_at, r.eligibility AS round_eligibility,
              o.name AS org_name, o.org_type, o.abn, o.incorporation_number, o.in_lga, c.name AS category_name, p.name AS program_name
         FROM property.cgrant_application a JOIN property.cgrant_round r ON r.id=a.round_id JOIN property.cgrant_program p ON p.id=r.program_id
         JOIN property.community_organisation o ON o.id=a.organisation_id LEFT JOIN property.cgrant_round_category c ON c.id=a.category_id WHERE a.id=$1`, [id]))[0];
    if (!a) throw new NotFoundException('That application was not found.');
    const documents = (await this.attachments.list(council, 'grant_application', id) as any[]).map((d) => ({ ...d, docTypeLabel: DOC_TYPES[d.docType] || d.docType || 'Document' }));
    const out: any = {
      id: a.id, reference: a.reference, roundId: a.round_id, round: a.round_name, roundCode: a.round_code, program: a.program_name, organisationId: a.organisation_id,
      organisation: a.org_name, orgType: a.org_type, abn: a.abn, incorporationNumber: a.incorporation_number, inLga: a.in_lga, category: a.category_name, categoryId: a.category_id,
      projectTitle: a.project_title, summary: a.summary, amountRequested: Number(a.amount_requested), projectStart: a.project_start, projectEnd: a.project_end,
      answers: a.answers || {}, status: a.status, statusLabel: APP_STATUS_LABEL[a.status], channel: a.channel, submittedAt: a.submitted_at, documents, formKey: a.form_key,
      roundStatus: roundStatus({ status: a.round_status, opens_at: a.opens_at, closes_at: a.closes_at }), scoreMax: a.score_max,
    };
    if (opts.forAssessor) return out;
    out.eligibilityNote = a.eligibility_note; out.averageScore = a.average_score == null ? null : Number(a.average_score); out.moderatedScore = a.moderated_score == null ? null : Number(a.moderated_score);
    out.moderationReason = a.moderation_reason; out.spread = a.spread == null ? null : Number(a.spread); out.spreadFlagged = a.spread_flagged; out.rank = a.rank;
    out.recommendation = a.recommendation; out.recommendedAmount = a.recommended_amount == null ? null : Number(a.recommended_amount); out.recommendationNote = a.recommendation_note;
    out.decision = a.decision; out.decisionRoute = a.decision_route; out.decisionAt = a.decision_at; out.decisionNote = a.decision_note; out.resolutionRef = a.resolution_ref; out.govMeetingId = a.gov_meeting_id;
    out.assignments = await this.tenant.query(council,
      `SELECT s.id, s.user_id AS "userId", u.display_name AS assessor, s.status, s.conflict, s.conflict_note AS "conflictNote", s.due_date AS "dueDate", s.weighted_score AS "weightedScore",
              s.submitted_at AS "submittedAt", s.overall_comment AS "overallComment"
         FROM property.cgrant_assignment s JOIN platform.app_user u ON u.id=s.user_id WHERE s.application_id=$1 ORDER BY u.display_name`, [id]);
    out.events = await this.tenant.query(council,
      `SELECT e.id, e.kind, e.note, e.created_at AS "createdAt", CASE WHEN e.by_customer THEN 'The applicant' ELSE u.display_name END AS "by"
         FROM property.cgrant_event e LEFT JOIN platform.app_user u ON u.id=e.by_user WHERE e.application_id=$1 ORDER BY e.created_at, e.id`, [id]);
    out.precheck = await this.tenant.withUser(council, null, (cc) => this.eligibility(cc, a.round_id, a.organisation_id));
    out.award = (await this.tenant.query(council, `SELECT id, reference, amount, status FROM property.cgrant_award WHERE application_id=$1`, [id]))[0] || null;
    return out;
  }

  /** The eligibility stage: an officer confirms the system's check, or overrides it with a reason. */
  async decideEligibility(council: string, actor: Actor, id: string, dto: any) {
    const ok = dto?.eligible === true;
    const note = text(dto?.note, 2000);
    await this.tenant.withUser(council, actor.id, async (c) => {
      const a = (await c.query(`SELECT * FROM property.cgrant_application WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!a) throw new NotFoundException('That application was not found.');
      if (!['submitted', 'eligible', 'ineligible'].includes(a.status)) throw new BadRequestException('Eligibility is decided on a submitted application, before assessment.');
      const pre = await this.eligibility(c, a.round_id, a.organisation_id);
      if (ok && !pre.eligible && !note) throw new BadRequestException(`The system found: ${pre.reasons.join(' ')} Say why it is eligible anyway.`);
      if (!ok && !note) throw new BadRequestException('Say why the application is not eligible. The applicant is told.');
      await c.query(`UPDATE property.cgrant_application SET status=$2, eligibility_note=$3, eligibility_by=$4, eligibility_at=now() WHERE id=$1`, [id, ok ? 'eligible' : 'ineligible', note, actor.id]);
      await this.event(c, id, 'eligibility', `${ok ? 'Eligible' : 'Not eligible'}${note ? `: ${note}` : ''}`, actor.id, { precheck: pre });
    });
    return this.application(council, id);
  }

  /** Give eligible applications to assessors on the panel, with a due date. */
  async assign(council: string, actor: Actor, dto: any) {
    const ids: string[] = (Array.isArray(dto?.applicationIds) ? dto.applicationIds : []).filter((x: any) => UUID.test(String(x)));
    const users: string[] = (Array.isArray(dto?.userIds) ? dto.userIds : []).filter((x: any) => UUID.test(String(x)));
    if (!ids.length || !users.length) throw new BadRequestException('Choose the applications and the assessors.');
    const due = dateOrNull(dto?.dueDate, 'The due date');
    let made = 0;
    await this.tenant.withUser(council, actor.id, async (c) => {
      for (const id of ids) {
        const a = (await c.query(`SELECT a.*, r.assessment_due, r.status AS round_status FROM property.cgrant_application a JOIN property.cgrant_round r ON r.id=a.round_id WHERE a.id=$1 FOR UPDATE OF a`, [id])).rows[0];
        if (!a) throw new NotFoundException('An application was not found.');
        if (!['eligible', 'in_assessment', 'assessed'].includes(a.status)) throw new BadRequestException(`${a.reference} is ${APP_STATUS_LABEL[a.status].toLowerCase()}: only an eligible application is assessed.`);
        const panel = (await c.query(`SELECT user_id FROM property.cgrant_panel_member WHERE round_id=$1`, [a.round_id])).rows.map((x: any) => x.user_id);
        for (const u of users) {
          if (!panel.includes(u)) throw new BadRequestException('Only members of the round\'s panel can be given applications to assess.');
          const r = await c.query(`INSERT INTO property.cgrant_assignment (application_id, user_id, due_date, created_by) VALUES ($1,$2,$3,$4) ON CONFLICT (application_id, user_id) DO NOTHING RETURNING id`,
            [id, u, due || a.assessment_due, actor.id]);
          if (r.rowCount) {
            made++;
            await c.query(`INSERT INTO property.staff_notification (user_id, kind, title, body, link_kind, link_id) VALUES ($1,'cgrant','Grant application to assess',$2,'cgrant_assignment',$3)`,
              [u, `${a.reference} ${a.project_title}. Due ${String(due || a.assessment_due || 'when the panel agrees').slice(0, 10)}. Open My Workspace, Grant Assessments.`, r.rows[0].id]);
          }
        }
        if (a.status === 'eligible') await c.query(`UPDATE property.cgrant_application SET status='in_assessment' WHERE id=$1`, [id]);
        await this.event(c, id, 'assigned', `Given to ${users.length} assessor${users.length === 1 ? '' : 's'}`, actor.id, { users });
      }
    });
    return { assigned: made };
  }

  // ===========================================================================
  //  The resident app: organisations, members, rounds and applications
  // ===========================================================================
  /** The organisations this resident is an active member of. */
  private async myOrgIds(c: PoolClient | null, council: string, customerId: string): Promise<string[]> {
    const sql = `SELECT organisation_id FROM property.cgrant_org_member WHERE customer_id=$1 AND status='active'`;
    const rows = c ? (await c.query(sql, [customerId])).rows : await this.tenant.query<any>(council, sql, [customerId]);
    return rows.map((r: any) => r.organisation_id);
  }

  private async assertMember(c: PoolClient, customerId: string, orgId: string, owner = false) {
    const m = (await c.query(`SELECT role FROM property.cgrant_org_member WHERE customer_id=$1 AND organisation_id=$2 AND status='active'`, [customerId, orgId])).rows[0];
    if (!m) throw new NotFoundException('That organisation was not found.');
    if (owner && m.role !== 'owner') throw new ForbiddenException('Only the person who manages the organisation in the app can do that.');
    return m;
  }

  async portalHome(council: string, customerId: string) {
    await this.tickRounds(council);
    const email = (await this.tenant.query<any>(council, `SELECT lower(email) AS e FROM property.portal_account WHERE customer_id=$1 LIMIT 1`, [customerId]))[0]?.e || null;
    const orgIds = await this.myOrgIds(null, council, customerId);
    const organisations = await this.tenant.query<any>(council,
      `SELECT o.id, o.name, o.org_type AS "orgType", o.abn, o.incorporation_number AS "incorporationNumber", o.in_lga AS "inLga", o.email, o.phone, o.suburb, o.postcode, m.role
         FROM property.cgrant_org_member m JOIN property.community_organisation o ON o.id=m.organisation_id
        WHERE m.customer_id=$1 AND m.status='active' ORDER BY o.name`, [customerId]);
    for (const o of organisations) {
      o.members = o.role === 'owner'
        ? await this.tenant.query(council, `SELECT id, CASE WHEN customer_id=$2 THEN 'You' ELSE COALESCE(invited_email, 'A member') END AS who, role, status FROM property.cgrant_org_member WHERE organisation_id=$1 AND status <> 'removed' ORDER BY created_at`, [o.id, customerId])
        : [];
    }
    const invitations = email ? await this.tenant.query(council,
      `SELECT m.id, o.name AS organisation FROM property.cgrant_org_member m JOIN property.community_organisation o ON o.id=m.organisation_id
        WHERE m.status='pending' AND m.customer_id IS NULL AND lower(m.invited_email)=$1`, [email]) : [];
    const rounds = (await this.tenant.query<any>(council,
      `SELECT r.id, r.name, r.description, p.name AS program, r.opens_at, r.closes_at, r.status, r.access, r.min_request AS "minRequest", r.max_request AS "maxRequest", r.total_budget AS "totalBudget",
              r.eligibility, (SELECT json_agg(json_build_object('id', c.id, 'name', c.name) ORDER BY c.sort_order) FROM property.cgrant_round_category c WHERE c.round_id=r.id) AS categories
         FROM property.cgrant_round r JOIN property.cgrant_program p ON p.id=r.program_id
        WHERE r.status IN ('scheduled','open','closed') AND r.access <> 'internal'
          AND (r.access='public' OR EXISTS (SELECT 1 FROM property.cgrant_round_invite i WHERE i.round_id=r.id AND i.organisation_id = ANY($1::uuid[])))
        ORDER BY r.closes_at`, [orgIds]))
      .map((r) => ({ ...r, status: roundStatus(r), statusLabel: ROUND_STATUS_LABEL[roundStatus(r)], opensAt: r.opens_at, closesAt: r.closes_at, requiredDocuments: (r.eligibility?.requiredDocuments || []).map((d: string) => ({ code: d, label: DOC_TYPES[d] })) }))
      .filter((r) => r.status === 'open' || r.status === 'scheduled');
    const applications = orgIds.length ? await this.tenant.query<any>(council,
      `SELECT a.id, a.reference, a.project_title AS "projectTitle", a.amount_requested AS "amountRequested", a.status, o.name AS organisation, r.name AS round, r.closes_at AS "closesAt",
              w.id AS "awardId", w.status AS "awardStatus", w.amount AS "awardAmount"
         FROM property.cgrant_application a JOIN property.community_organisation o ON o.id=a.organisation_id JOIN property.cgrant_round r ON r.id=a.round_id
         LEFT JOIN property.cgrant_award w ON w.id = (SELECT id FROM property.cgrant_award WHERE application_id=a.id AND status <> 'cancelled' LIMIT 1)
        WHERE a.organisation_id = ANY($1::uuid[]) ORDER BY a.created_at DESC`, [orgIds]) : [];
    return { organisations, invitations, rounds, applications: applications.map((a) => ({ ...a, statusLabel: this.portalStatus(a.status) })), orgTypes: ORG_TYPES, documentTypes: DOC_TYPES };
  }

  /** What an applicant is told. The internal stages of assessment read as one. */
  private portalStatus(s: string) {
    if (['eligible', 'in_assessment', 'assessed', 'recommended', 'not_recommended'].includes(s)) return 'Being assessed';
    return APP_STATUS_LABEL[s];
  }

  async createOrganisation(council: string, customerId: string, dto: any) {
    const name = text(dto?.name, 200);
    if (!name) throw new BadRequestException('Give the organisation\'s name.');
    const abn = text(dto?.abn, 20)?.replace(/\s/g, '') || null;
    if (abn && !validAbn(abn)) throw new BadRequestException('That ABN fails the ATO check. Check it against the ABN Lookup.');
    if (dto?.orgType && !ORG_TYPES.includes(dto.orgType)) throw new BadRequestException('Choose what kind of organisation it is.');
    return this.tenant.withUser(council, null, async (c) => {
      const id = (await c.query(
        `INSERT INTO property.community_organisation (name, org_type, abn, incorporation_number, email, phone, address_line1, suburb, postcode, in_lga, source)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'resident app') RETURNING id`,
        [name, dto?.orgType || 'community', abn, text(dto?.incorporationNumber, 40), text(dto?.email, 200), text(dto?.phone, 40), text(dto?.addressLine1, 200),
          text(dto?.suburb, 80), text(dto?.postcode, 8), dto?.inLga === true ? true : dto?.inLga === false ? false : null])).rows[0].id;
      await c.query(`INSERT INTO property.cgrant_org_member (organisation_id, customer_id, role, status, accepted_at) VALUES ($1,$2,'owner','active',now())`, [id, customerId]);
      return { id, name };
    });
  }

  async updateOrganisation(council: string, customerId: string, orgId: string, dto: any) {
    return this.tenant.withUser(council, null, async (c) => {
      await this.assertMember(c, customerId, orgId, true);
      const abn = dto?.abn !== undefined ? (text(dto.abn, 20)?.replace(/\s/g, '') || null) : undefined;
      if (abn && !validAbn(abn)) throw new BadRequestException('That ABN fails the ATO check. Check it against the ABN Lookup.');
      if (dto?.orgType && !ORG_TYPES.includes(dto.orgType)) throw new BadRequestException('Choose what kind of organisation it is.');
      await c.query(`UPDATE property.community_organisation SET name=COALESCE($2,name), org_type=COALESCE($3,org_type), abn=CASE WHEN $4::boolean THEN $5 ELSE abn END,
                       incorporation_number=CASE WHEN $6::boolean THEN $7 ELSE incorporation_number END, email=COALESCE($8,email), phone=COALESCE($9,phone),
                       suburb=COALESCE($10,suburb), postcode=COALESCE($11,postcode), in_lga=COALESCE($12,in_lga), updated_at=now() WHERE id=$1`,
        [orgId, text(dto?.name, 200), dto?.orgType || null, abn !== undefined, abn ?? null, dto?.incorporationNumber !== undefined, text(dto?.incorporationNumber, 40),
          text(dto?.email, 200), text(dto?.phone, 40), text(dto?.suburb, 80), text(dto?.postcode, 8), typeof dto?.inLga === 'boolean' ? dto.inLga : null]);
      return { id: orgId };
    });
  }

  /** The owner invites another person by the email they sign in to the app with. */
  async inviteMember(council: string, customerId: string, orgId: string, email: string) {
    const e = String(email || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw new BadRequestException('Give the email address the person signs in to the app with.');
    return this.tenant.withUser(council, null, async (c) => {
      await this.assertMember(c, customerId, orgId, true);
      if ((await c.query(`SELECT 1 FROM property.cgrant_org_member WHERE organisation_id=$1 AND lower(invited_email)=$2 AND status <> 'removed'`, [orgId, e])).rowCount) throw new BadRequestException('That person has already been invited.');
      await c.query(`INSERT INTO property.cgrant_org_member (organisation_id, invited_email, role, status, invited_by) VALUES ($1,$2,'member','pending',$3)`, [orgId, e, customerId]);
      return { invited: e };
    });
  }

  async removeMember(council: string, customerId: string, orgId: string, memberId: string) {
    return this.tenant.withUser(council, null, async (c) => {
      await this.assertMember(c, customerId, orgId, true);
      const m = (await c.query(`SELECT * FROM property.cgrant_org_member WHERE id=$1 AND organisation_id=$2`, [memberId, orgId])).rows[0];
      if (!m) throw new NotFoundException('That member was not found.');
      if (m.customer_id === customerId) throw new BadRequestException('You manage this organisation, so you cannot remove yourself.');
      await c.query(`UPDATE property.cgrant_org_member SET status='removed', removed_at=now() WHERE id=$1`, [memberId]);
      return { removed: true };
    });
  }

  async acceptInvitation(council: string, customerId: string, memberId: string) {
    return this.tenant.withUser(council, null, async (c) => {
      const email = (await c.query(`SELECT lower(email) AS e FROM property.portal_account WHERE customer_id=$1 LIMIT 1`, [customerId])).rows[0]?.e;
      const m = (await c.query(`SELECT * FROM property.cgrant_org_member WHERE id=$1 AND status='pending' AND customer_id IS NULL FOR UPDATE`, [memberId])).rows[0];
      if (!m || !email || String(m.invited_email).toLowerCase() !== email) throw new NotFoundException('That invitation was not found.');
      if ((await c.query(`SELECT 1 FROM property.cgrant_org_member WHERE organisation_id=$1 AND customer_id=$2 AND status='active'`, [m.organisation_id, customerId])).rowCount) {
        await c.query(`UPDATE property.cgrant_org_member SET status='removed', removed_at=now() WHERE id=$1`, [memberId]);
      } else {
        await c.query(`UPDATE property.cgrant_org_member SET customer_id=$2, status='active', accepted_at=now() WHERE id=$1`, [memberId, customerId]);
      }
      return { organisationId: m.organisation_id };
    });
  }

  /** Before starting: can this organisation apply to this round, and if not, why not. */
  async portalCheck(council: string, customerId: string, roundId: string, orgId: string) {
    return this.tenant.withUser(council, null, async (c) => {
      await this.assertMember(c, customerId, orgId);
      const r = (await c.query(`SELECT * FROM property.cgrant_round WHERE id=$1`, [uuidOrNull(roundId, 'The round')])).rows[0];
      if (!r || r.access === 'internal') throw new NotFoundException('That round was not found.');
      const st = roundStatus(r);
      const out = await this.eligibility(c, roundId, orgId);
      if (st !== 'open') out.reasons.unshift(st === 'scheduled' ? 'This round has not opened yet.' : 'This round has closed.');
      return { eligible: out.reasons.length === 0, reasons: out.reasons };
    });
  }

  async roundForm(council: string, customerId: string, roundId: string) {
    const r = (await this.tenant.query<any>(council, `SELECT form_key, access FROM property.cgrant_round WHERE id=$1`, [uuidOrNull(roundId, 'The round')]))[0];
    if (!r || r.access === 'internal') throw new NotFoundException('That round was not found.');
    void customerId;
    if (!r.form_key || !this.lowcode) return null;
    return this.lowcode.published(council, r.form_key, { residentOnly: true });
  }

  /** Start an application, as a draft the organisation's members can come back to on any device. */
  async startApplication(council: string, customerId: string, dto: any) {
    const roundId = uuidOrNull(dto?.roundId, 'The round'), orgId = uuidOrNull(dto?.organisationId, 'The organisation');
    if (!roundId || !orgId) throw new BadRequestException('Choose the round and the organisation.');
    const check = await this.portalCheck(council, customerId, roundId, orgId);
    if (!check.eligible) throw new BadRequestException(`This organisation cannot apply: ${check.reasons.join(' ')}`);
    return this.tenant.withUser(council, null, async (c) => {
      const ref = (await c.query(`SELECT meta.next_ref('seq_cgrant_application','CG-',5) AS r`)).rows[0].r;
      const id = (await c.query(
        `INSERT INTO property.cgrant_application (reference, round_id, organisation_id, customer_id, project_title, language, channel) VALUES ($1,$2,$3,$4,$5,$6,'portal') RETURNING id`,
        [ref, roundId, orgId, customerId, text(dto?.projectTitle, 200) || 'New application', text(dto?.language, 12)])).rows[0].id;
      await this.event(c, id, 'started', 'Application started in the app', null, null, true);
      return { id, reference: ref };
    });
  }

  private async myApplication(c: PoolClient, customerId: string, id: string, lock = false) {
    if (!UUID.test(String(id))) throw new NotFoundException('That application was not found.');
    const a = (await c.query(`SELECT a.*, r.status AS round_status, r.opens_at, r.closes_at, r.min_request, r.max_request, r.form_key, r.eligibility AS round_eligibility
                                FROM property.cgrant_application a JOIN property.cgrant_round r ON r.id=a.round_id WHERE a.id=$1${lock ? ' FOR UPDATE OF a' : ''}`, [id])).rows[0];
    if (!a) throw new NotFoundException('That application was not found.');
    await this.assertMember(c, customerId, a.organisation_id);
    return a;
  }

  async portalApplication(council: string, customerId: string, id: string) {
    await this.tenant.withUser(council, null, (c) => this.myApplication(c, customerId, id));
    const a = await this.application(council, id, { forAssessor: true });
    const extra = (await this.tenant.query<any>(council, `SELECT eligibility_note, decision, decision_note FROM property.cgrant_application WHERE id=$1`, [id]))[0];
    const award = (await this.tenant.query<any>(council,
      `SELECT w.id, w.reference, w.amount, w.status, w.conditions, w.agreement_body AS "agreementBody", w.agreement_issued_at AS "agreementIssuedAt", w.agreement_accepted_at AS "agreementAcceptedAt", w.acquittal_due AS "acquittalDue"
         FROM property.cgrant_award w WHERE w.application_id=$1 AND w.status <> 'cancelled'`, [id]))[0] || null;
    if (award) {
      if (!award.agreementIssuedAt) award.agreementBody = null;
      award.milestones = await this.tenant.query(council, `SELECT id, seq, name, due_date AS "dueDate", amount, requires_report AS "requiresReport", status, paid_at AS "paidAt" FROM property.cgrant_milestone WHERE award_id=$1 ORDER BY seq`, [award.id]);
      award.reports = await this.tenant.query(council, `SELECT id, kind, status, amount_spent AS "amountSpent", review_note AS "reviewNote", unspent_amount AS "unspentAmount", refund_invoice_number AS "refundInvoiceNumber", submitted_at AS "submittedAt" FROM property.cgrant_report WHERE award_id=$1 ORDER BY submitted_at`, [award.id]);
    }
    return { ...a, statusLabel: this.portalStatus(a.status), eligibilityNote: a.status === 'ineligible' ? extra.eligibility_note : null,
      decisionNote: ['approved', 'declined', 'awarded'].includes(a.status) ? extra.decision_note : null, award,
      canEdit: a.status === 'draft' && a.roundStatus === 'open', canWithdraw: ['draft', 'submitted'].includes(a.status) && a.roundStatus === 'open' };
  }

  /** Save as they go: the draft keeps every answer given, and an answer left out is kept rather than wiped. */
  async saveDraft(council: string, customerId: string, id: string, dto: any) {
    await this.tenant.withUser(council, null, async (c) => {
      const a = await this.myApplication(c, customerId, id, true);
      if (a.status !== 'draft') throw new BadRequestException('This application has been sent, so it can no longer be changed here.');
      if (roundStatus({ status: a.round_status, opens_at: a.opens_at, closes_at: a.closes_at }) !== 'open') throw new BadRequestException('This round has closed.');
      const answers = dto?.answers && typeof dto.answers === 'object' ? JSON.stringify(dto.answers).length > 200000 ? null : dto.answers : null;
      if (dto?.answers && !answers) throw new BadRequestException('The answers are too long to save.');
      await c.query(`UPDATE property.cgrant_application SET project_title=COALESCE($2, project_title), summary=COALESCE($3, summary), amount_requested=COALESCE($4, amount_requested),
                       category_id=CASE WHEN $5::boolean THEN $6::uuid ELSE category_id END, project_start=COALESCE($7, project_start), project_end=COALESCE($8, project_end),
                       answers = CASE WHEN $9::jsonb IS NULL THEN answers ELSE answers || $9::jsonb END WHERE id=$1`,
        [id, text(dto?.projectTitle, 200), text(dto?.summary, 8000), dto?.amountRequested == null || dto.amountRequested === '' ? null : amount(dto.amountRequested, 'The amount asked for', true),
          dto?.categoryId !== undefined, uuidOrNull(dto?.categoryId, 'The category'), dateOrNull(dto?.projectStart, 'The start date'), dateOrNull(dto?.projectEnd, 'The end date'),
          answers ? JSON.stringify(answers) : null]);
      if (dto?.categoryId && !(await c.query(`SELECT 1 FROM property.cgrant_round_category WHERE id=$1 AND round_id=$2`, [dto.categoryId, a.round_id])).rowCount) {
        throw new BadRequestException('That category is not one of this round\'s.');
      }
    });
    return this.portalApplication(council, customerId, id);
  }

  async addDocument(council: string, customerId: string, id: string, dto: any) {
    const kind = String(dto?.docType || 'other');
    if (!DOC_TYPES[kind]) throw new BadRequestException('Say what the document is.');
    await this.tenant.withUser(council, null, async (c) => {
      const a = await this.myApplication(c, customerId, id);
      const awardOpen = (await c.query(`SELECT 1 FROM property.cgrant_award WHERE application_id=$1 AND status IN ('accepted','active')`, [id])).rowCount;
      if (a.status !== 'draft' && !awardOpen) throw new BadRequestException('Documents are added while the application is a draft, or for a funded project\'s reports.');
    });
    const doc = dto?.document || dto;
    const up = await this.attachments.upload(council, null, { entityCode: 'grant_application', recordId: id, docType: kind, fileName: doc.filename || doc.fileName, contentType: doc.contentType, dataBase64: doc.dataBase64 });
    await this.tenant.withUser(council, null, (c) => this.event(c, id, 'document', `${DOC_TYPES[kind]} added: ${String(doc.filename || doc.fileName || 'file').slice(0, 120)}`, null, null, true));
    return { id: (up as any).id, docType: kind };
  }

  async removeDocument(council: string, customerId: string, id: string, docId: string) {
    await this.tenant.withUser(council, null, async (c) => {
      const a = await this.myApplication(c, customerId, id);
      if (a.status !== 'draft') throw new BadRequestException('A document on a sent application stays with it.');
      const d = (await c.query(`SELECT 1 FROM property.attachment WHERE id=$1 AND entity_code='grant_application' AND record_id=$2`, [docId, id])).rowCount;
      if (!d) throw new NotFoundException('That document was not found.');
    });
    await this.attachments.remove(council, null, docId);
    return { removed: true };
  }

  /** Submit: the round open, eligible, the amount within limits, the form's own rules met, the required documents attached. */
  async submit(council: string, customerId: string, id: string) {
    const a = await this.tenant.withUser(council, null, (c) => this.myApplication(c, customerId, id));
    if (a.status !== 'draft') throw new BadRequestException('This application has already been sent.');
    if (roundStatus({ status: a.round_status, opens_at: a.opens_at, closes_at: a.closes_at }) !== 'open') throw new BadRequestException('This round has closed.');
    const problems: string[] = [];
    if (!text(a.project_title) || a.project_title === 'New application') problems.push('give the project a title');
    const amt = Number(a.amount_requested);
    if (!(amt > 0)) problems.push('say how much you are asking for');
    if (a.min_request != null && amt < Number(a.min_request)) problems.push(`ask for at least $${Number(a.min_request).toFixed(2)}`);
    if (a.max_request != null && amt > Number(a.max_request)) problems.push(`ask for no more than $${Number(a.max_request).toFixed(2)}`);
    const cats = await this.tenant.query<any>(council, `SELECT 1 FROM property.cgrant_round_category WHERE round_id=$1`, [a.round_id]);
    if (cats.length && !a.category_id) problems.push('choose a category');
    const need: string[] = a.round_eligibility?.requiredDocuments || [];
    if (need.length) {
      const have = (await this.attachments.list(council, 'grant_application', id) as any[]).map((d) => d.docType);
      for (const d of need) if (!have.includes(d)) problems.push(`attach the ${DOC_TYPES[d].toLowerCase()}`);
    }
    if (problems.length) throw new BadRequestException(`Before sending: ${problems.join('; ')}.`);
    const elig = await this.tenant.withUser(council, null, (c) => this.eligibility(c, a.round_id, a.organisation_id));
    if (!elig.eligible) throw new BadRequestException(`This organisation cannot apply: ${elig.reasons.join(' ')}`);
    let submissionId: string | null = null;
    if (a.form_key && this.lowcode) submissionId = (await this.lowcode.submit(council, a.form_key, a.answers || {}, { customerId }, { residentOnly: true }) as any).id;
    await this.tenant.withUser(council, null, async (c) => {
      const r = await c.query(`UPDATE property.cgrant_application SET status='submitted', submitted_at=now(), form_submission_id=$2 WHERE id=$1 AND status='draft'`, [id, submissionId]);
      if (!r.rowCount) throw new BadRequestException('This application has already been sent.');
      await this.event(c, id, 'submitted', 'Submitted in the app', null, { submissionId }, true);
    });
    return { reference: a.reference, submittedAt: new Date().toISOString(), message: `Your application ${a.reference} has been received. Keep this reference.` };
  }

  async withdraw(council: string, customerId: string, id: string, reason?: string) {
    await this.tenant.withUser(council, null, async (c) => {
      const a = await this.myApplication(c, customerId, id, true);
      if (!['draft', 'submitted'].includes(a.status)) throw new BadRequestException('Assessment has started, so ask the council to withdraw it.');
      if (roundStatus({ status: a.round_status, opens_at: a.opens_at, closes_at: a.closes_at }) !== 'open') throw new BadRequestException('The round has closed, so ask the council to withdraw it.');
      await c.query(`UPDATE property.cgrant_application SET status='withdrawn', withdrawn_at=now() WHERE id=$1`, [id]);
      await this.event(c, id, 'withdrawn', `Withdrawn by the applicant${text(reason) ? `: ${text(reason, 300)}` : ''}`, null, null, true);
    });
    return this.portalApplication(council, customerId, id);
  }

  async assertMemberOfApplication(council: string, customerId: string, id: string) {
    return this.tenant.withUser(council, null, (c) => this.myApplication(c, customerId, id));
  }

  /** The pick lists the grant screens need, in one call. */
  async lookups(council: string) {
    const Q = (sql: string) => this.tenant.query<any>(council, sql).catch(() => []);
    const [users, meetings, templates, forms, programs] = await Promise.all([
      Q(`SELECT id, display_name AS name FROM platform.app_user WHERE COALESCE(is_active, true) AND username <> 'system' ORDER BY display_name LIMIT 3000`),
      Q(`SELECT id, reference, title, meeting_date AS "meetingDate" FROM property.gov_meeting ORDER BY meeting_date DESC NULLS LAST LIMIT 200`),
      Q(`SELECT id, name FROM property.document_template WHERE is_active ORDER BY (category = 'Community grant') DESC, name`),
      Q(`SELECT key, name FROM meta.screen WHERE is_active AND resident_facing ORDER BY name`),
      Q(`SELECT id, name FROM property.cgrant_program WHERE is_active ORDER BY name`),
    ]);
    return { users, meetings, templates, forms, programs, orgTypes: ORG_TYPES, documentTypes: DOC_TYPES };
  }

  // ===========================================================================
  //  Staff: organisations (the applicant's side of the stakeholder register)
  // ===========================================================================
  organisations(council: string, q?: string) {
    return this.tenant.query(council,
      `SELECT o.id, o.name, o.org_type AS "orgType", o.abn, o.incorporation_number AS "incorporationNumber", o.in_lga AS "inLga",
              (SELECT count(*)::int FROM property.cgrant_org_member m WHERE m.organisation_id=o.id AND m.status='active') AS members,
              (SELECT count(*)::int FROM property.cgrant_application a WHERE a.organisation_id=o.id AND a.status <> 'draft') AS applications
         FROM property.community_organisation o WHERE o.is_active AND ($1::text IS NULL OR o.name ILIKE '%'||$1||'%' OR o.abn ILIKE '%'||$1||'%') ORDER BY o.name LIMIT 500`, [text(q, 80)]);
  }
}
