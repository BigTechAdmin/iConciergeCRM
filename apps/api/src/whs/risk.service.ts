import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

/* =============================================================================
 * THE ORGANISATIONAL AND OPERATIONAL RISK REGISTER (WP09.03; migration 0430)
 *
 * Identify, assess, treat and monitor, as AS ISO 31000 describes. Likelihood
 * and consequence are each 1 to 5; the rating is their product; the band is
 * low (1 to 4), medium (5 to 9), high (10 to 14) or extreme (15 to 25). The
 * matrix and bands are a proposal for the council to confirm against its own
 * framework. The council sets its appetite by category; a risk whose residual
 * band is above that appetite is drawn out. Until the council sets an appetite
 * for a category, nothing in it is called "above appetite".
 * ========================================================================== */
const D = /^\d{4}-\d{2}-\d{2}$/;
export const CATEGORIES = ['strategic', 'operational', 'financial', 'compliance', 'reputational', 'whs', 'environmental', 'technology', 'project', 'service_delivery'];
const BANDS = ['low', 'medium', 'high', 'extreme'];
const EFFECT = ['effective', 'partly_effective', 'ineffective'];
const trim = (v: any) => { const s = v == null ? '' : String(v).trim(); return s || null; };
const day = (v: any) => (v ? String(v instanceof Date ? v.toISOString() : v).slice(0, 10) : null);
export function band(l: number, c: number): string {
  const s = Number(l) * Number(c);
  return s >= 15 ? 'extreme' : s >= 10 ? 'high' : s >= 5 ? 'medium' : 'low';
}
const score = (v: any, what: string) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 5) throw new BadRequestException(`Give the ${what} as a whole number from 1 to 5.`);
  return n;
};
const addMonths = (d: string, m: number) => {
  const x = new Date(d + 'T00:00:00Z'); const dayOf = x.getUTCDate();
  x.setUTCDate(1); x.setUTCMonth(x.getUTCMonth() + m);
  const last = new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 0)).getUTCDate();
  x.setUTCDate(Math.min(dayOf, last));
  return x.toISOString().slice(0, 10);
};
const todayIso = () => new Date().toISOString().slice(0, 10);

@Injectable()
export class RiskService {
  constructor(private readonly tenant: TenantService) {}

  private async appetiteMap(council: string) {
    const rows = await this.tenant.query<any>(council, `SELECT category, max_band FROM property.risk_appetite`);
    return new Map(rows.map((r) => [r.category, r.max_band as string]));
  }
  private shape(r: any, appetite: Map<string, string>) {
    const inherentBand = band(r.inherent_likelihood, r.inherent_consequence);
    const residualBand = band(r.residual_likelihood, r.residual_consequence);
    const app = appetite.get(r.category) || null;
    const t = todayIso();
    return {
      id: r.id, riskNumber: r.risk_number, title: r.title, category: r.category, riskLevel: r.risk_level,
      orgUnitId: r.org_unit_id, orgUnitName: r.org_unit_name || null, ownerUserId: r.owner_user_id, ownerName: r.owner_name || null,
      inherentLikelihood: r.inherent_likelihood, inherentConsequence: r.inherent_consequence,
      inherentRating: r.inherent_likelihood * r.inherent_consequence, inherentBand,
      residualLikelihood: r.residual_likelihood, residualConsequence: r.residual_consequence,
      residualRating: r.residual_likelihood * r.residual_consequence, residualBand,
      targetLikelihood: r.target_likelihood, targetConsequence: r.target_consequence,
      targetBand: r.target_likelihood ? band(r.target_likelihood, r.target_consequence) : null,
      controlEffectiveness: r.control_effectiveness, reviewMonths: r.review_months, nextReviewOn: day(r.next_review_on),
      reviewOverdue: r.status === 'open' && !!r.next_review_on && day(r.next_review_on)! < t,
      appetite: app, aboveAppetite: !!app && BANDS.indexOf(residualBand) > BANDS.indexOf(app),
      openTreatments: Number(r.open_treatments || 0), overdueTreatments: Number(r.overdue_treatments || 0),
      status: r.status,
    };
  }

  private readonly SELECT = `
    SELECT k.*, ou.name AS org_unit_name, u.display_name AS owner_name,
           (SELECT count(*) FROM property.risk_treatment t WHERE t.risk_id=k.id AND t.status IN ('planned','in_progress'))::int AS open_treatments,
           (SELECT count(*) FROM property.risk_treatment t WHERE t.risk_id=k.id AND t.status IN ('planned','in_progress') AND t.due_on < current_date)::int AS overdue_treatments
      FROM property.risk k LEFT JOIN property.org_unit ou ON ou.id=k.org_unit_id LEFT JOIN platform.app_user u ON u.id=k.owner_user_id`;

  /** The staff a risk or a treatment can be given to. */
  owners(council: string) {
    return this.tenant.query(council, `SELECT id, display_name AS "displayName", username FROM platform.app_user WHERE is_active ORDER BY display_name`);
  }

  async list(council: string, q: any = {}) {
    const where: string[] = []; const p: any[] = [];
    if (q.status !== 'all') { p.push(q.status === 'closed' ? 'closed' : 'open'); where.push(`k.status=$${p.length}`); }
    if (q.category) { p.push(q.category); where.push(`k.category=$${p.length}`); }
    if (q.riskLevel) { p.push(q.riskLevel); where.push(`k.risk_level=$${p.length}`); }
    if (q.orgUnitId) { p.push(q.orgUnitId); where.push(`k.org_unit_id=$${p.length}`); }
    const rows = await this.tenant.query<any>(council, `${this.SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY k.residual_likelihood * k.residual_consequence DESC, k.risk_number LIMIT 2000`, p);
    const app = await this.appetiteMap(council);
    let out = rows.map((r) => this.shape(r, app));
    if (q.band) out = out.filter((r) => r.residualBand === q.band);
    if (q.attention === 'true' || q.attention === true) out = out.filter((r) => r.aboveAppetite || r.reviewOverdue || r.overdueTreatments > 0);
    return out;
  }

  async get(council: string, id: string) {
    const [r] = await this.tenant.query<any>(council, `${this.SELECT} WHERE k.id=$1`, [id]);
    if (!r) throw new NotFoundException('That risk is not on the register.');
    const app = await this.appetiteMap(council);
    const treatments = await this.tenant.query<any>(council,
      `SELECT t.id, t.action, t.owner_user_id AS "ownerUserId", u.display_name AS "ownerName", t.due_on AS "dueOn", t.status, t.completed_on AS "completedOn", t.notes
         FROM property.risk_treatment t LEFT JOIN platform.app_user u ON u.id=t.owner_user_id WHERE t.risk_id=$1 ORDER BY t.due_on NULLS LAST, t.created_at`, [id]);
    const reviews = await this.tenant.query<any>(council,
      `SELECT v.id, v.reviewed_on AS "reviewedOn", u.display_name AS "reviewedBy", v.residual_likelihood AS "residualLikelihood", v.residual_consequence AS "residualConsequence",
              v.control_effectiveness AS "controlEffectiveness", v.comment
         FROM property.risk_review v LEFT JOIN platform.app_user u ON u.id=v.reviewed_by WHERE v.risk_id=$1 ORDER BY v.reviewed_on DESC, v.created_at DESC`, [id]);
    const t = todayIso();
    return {
      ...this.shape(r, app), description: r.description, causes: r.causes, consequences: r.consequences,
      existingControls: r.existing_controls, closedReason: r.closed_reason,
      treatments: treatments.map((x) => ({ ...x, dueOn: day(x.dueOn), completedOn: day(x.completedOn), overdue: ['planned', 'in_progress'].includes(x.status) && !!x.dueOn && day(x.dueOn)! < t })),
      reviews: reviews.map((x) => ({ ...x, reviewedOn: day(x.reviewedOn), band: band(x.residualLikelihood, x.residualConsequence), rating: x.residualLikelihood * x.residualConsequence })),
    };
  }

  async save(council: string, user: string | null, dto: any) {
    const title = trim(dto?.title);
    if (!title) throw new BadRequestException('Say what the risk is, in a line.');
    const category = trim(dto?.category);
    if (!category || !CATEGORIES.includes(category)) throw new BadRequestException(`Choose a category: ${CATEGORIES.join(', ').replace(/_/g, ' ')}.`);
    const level = trim(dto?.riskLevel) || 'operational';
    if (!['organisational', 'operational'].includes(level)) throw new BadRequestException('A risk is organisational or operational.');
    const il = score(dto?.inherentLikelihood, 'likelihood before controls');
    const ic = score(dto?.inherentConsequence, 'consequence before controls');
    const rl = dto?.residualLikelihood == null || dto.residualLikelihood === '' ? il : score(dto.residualLikelihood, 'likelihood with the controls in place');
    const rc = dto?.residualConsequence == null || dto.residualConsequence === '' ? ic : score(dto.residualConsequence, 'consequence with the controls in place');
    if (rl * rc > il * ic) throw new BadRequestException('With the controls in place a risk cannot rate higher than it does without them. Check the two ratings.');
    const hasTarget = dto?.targetLikelihood != null && dto.targetLikelihood !== '';
    if (hasTarget !== (dto?.targetConsequence != null && dto.targetConsequence !== '')) throw new BadRequestException('Give both the target likelihood and the target consequence, or neither.');
    const tl = hasTarget ? score(dto.targetLikelihood, 'target likelihood') : null;
    const tc = hasTarget ? score(dto.targetConsequence, 'target consequence') : null;
    const eff = trim(dto?.controlEffectiveness);
    if (eff && !EFFECT.includes(eff)) throw new BadRequestException('Controls are effective, partly effective or ineffective.');
    const months = dto?.reviewMonths == null || dto.reviewMonths === '' ? 6 : Number(dto.reviewMonths);
    if (!Number.isInteger(months) || months < 1 || months > 36) throw new BadRequestException('Review the risk every 1 to 36 months.');
    const next = trim(dto?.nextReviewOn);
    if (next && !D.test(next)) throw new BadRequestException('Give the next review as a date.');
    return this.tenant.withUser(council, user, async (c) => {
      const p = [title, trim(dto?.description), trim(dto?.causes), trim(dto?.consequences), category, level, trim(dto?.orgUnitId), trim(dto?.ownerUserId),
        il, ic, trim(dto?.existingControls), eff, rl, rc, tl, tc, months, next || addMonths(todayIso(), months), user];
      if (dto?.id) {
        const r = await c.query(
          `UPDATE property.risk SET title=$2, description=$3, causes=$4, consequences=$5, category=$6, risk_level=$7, org_unit_id=$8::uuid, owner_user_id=$9::uuid,
                  inherent_likelihood=$10, inherent_consequence=$11, existing_controls=$12, control_effectiveness=$13, residual_likelihood=$14, residual_consequence=$15,
                  target_likelihood=$16, target_consequence=$17, review_months=$18, next_review_on=$19::date, updated_by=$20, updated_at=now()
            WHERE id=$1 RETURNING id, risk_number AS "riskNumber"`, [dto.id, ...p]);
        if (!r.rowCount) throw new NotFoundException('That risk is not on the register.');
        return r.rows[0];
      }
      const num = (await c.query(`SELECT meta.next_sequence_value('RISK_NUMBER') AS v`)).rows[0].v;
      const r = await c.query(
        `INSERT INTO property.risk (risk_number, title, description, causes, consequences, category, risk_level, org_unit_id, owner_user_id,
                                    inherent_likelihood, inherent_consequence, existing_controls, control_effectiveness, residual_likelihood, residual_consequence,
                                    target_likelihood, target_consequence, review_months, next_review_on, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::uuid,$9::uuid,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19::date,$20,$20) RETURNING id, risk_number AS "riskNumber"`, [num, ...p]);
      return r.rows[0];
    });
  }

  async addTreatment(council: string, user: string | null, riskId: string, dto: any) {
    const action = trim(dto?.action);
    if (!action) throw new BadRequestException('Say what will be done to treat the risk.');
    const due = trim(dto?.dueOn);
    if (due && !D.test(due)) throw new BadRequestException('Give the due date as a date.');
    return this.tenant.withUser(council, user, async (c) => {
      const [k] = (await c.query(`SELECT status FROM property.risk WHERE id=$1`, [riskId])).rows;
      if (!k) throw new NotFoundException('That risk is not on the register.');
      if (k.status === 'closed') throw new BadRequestException('That risk is closed. Reopen it to add a treatment.');
      const r = await c.query(`INSERT INTO property.risk_treatment (risk_id, action, owner_user_id, due_on, notes, created_by) VALUES ($1,$2,$3::uuid,$4::date,$5,$6) RETURNING id`,
        [riskId, action, trim(dto?.ownerUserId), due, trim(dto?.notes), user]);
      return { id: r.rows[0].id };
    });
  }

  async updateTreatment(council: string, user: string | null, treatmentId: string, dto: any) {
    const status = trim(dto?.status);
    if (!status || !['planned', 'in_progress', 'done', 'cancelled'].includes(status)) throw new BadRequestException('A treatment is planned, in progress, done or cancelled.');
    const completed = status === 'done' ? (trim(dto?.completedOn) || todayIso()) : null;
    if (completed && !D.test(completed)) throw new BadRequestException('Give the date it was completed as a date.');
    if (status === 'cancelled' && !trim(dto?.notes)) throw new BadRequestException('Say why the treatment is cancelled.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.risk_treatment SET status=$2, completed_on=$3::date, notes=COALESCE($4, notes), updated_at=now() WHERE id=$1 RETURNING id`,
        [treatmentId, status, completed, trim(dto?.notes)]);
      if (!r.rowCount) throw new NotFoundException('That treatment is not on the register.');
      return { id: treatmentId, status };
    });
  }

  /** A review: what the rating is now, and why. Sets the next review a cycle on. */
  async review(council: string, user: string | null, riskId: string, dto: any) {
    const comment = trim(dto?.comment);
    if (!comment) throw new BadRequestException('Say what the review found.');
    const rl = score(dto?.residualLikelihood, 'likelihood found at the review');
    const rc = score(dto?.residualConsequence, 'consequence found at the review');
    const eff = trim(dto?.controlEffectiveness);
    if (eff && !EFFECT.includes(eff)) throw new BadRequestException('Controls are effective, partly effective or ineffective.');
    const on = trim(dto?.reviewedOn) || todayIso();
    if (!D.test(on)) throw new BadRequestException('Give the review date as a date.');
    if (on > todayIso()) throw new BadRequestException('A review cannot be dated in the future.');
    return this.tenant.withUser(council, user, async (c) => {
      const [k] = (await c.query(`SELECT status, review_months, inherent_likelihood, inherent_consequence FROM property.risk WHERE id=$1`, [riskId])).rows;
      if (!k) throw new NotFoundException('That risk is not on the register.');
      if (k.status === 'closed') throw new BadRequestException('That risk is closed. Reopen it to review it.');
      if (rl * rc > k.inherent_likelihood * k.inherent_consequence) throw new BadRequestException('With the controls in place a risk cannot rate higher than it does without them. If it has got worse, change the rating before controls first.');
      await c.query(`INSERT INTO property.risk_review (risk_id, reviewed_on, reviewed_by, residual_likelihood, residual_consequence, control_effectiveness, comment) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [riskId, on, user, rl, rc, eff, comment]);
      const next = addMonths(on, k.review_months);
      await c.query(`UPDATE property.risk SET residual_likelihood=$2, residual_consequence=$3, control_effectiveness=COALESCE($4, control_effectiveness), next_review_on=$5::date, updated_by=$6, updated_at=now() WHERE id=$1`,
        [riskId, rl, rc, eff, next, user]);
      return { id: riskId, residualBand: band(rl, rc), nextReviewOn: next };
    });
  }

  async close(council: string, user: string | null, riskId: string, dto: any) {
    const reason = trim(dto?.reason);
    if (!reason) throw new BadRequestException('Say why the risk is being closed, for example that the activity has ended.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.risk SET status='closed', closed_reason=$2, updated_by=$3, updated_at=now() WHERE id=$1 AND status='open' RETURNING id`, [riskId, reason, user]);
      if (!r.rowCount) throw new BadRequestException('That risk is not open.');
      return { id: riskId, status: 'closed' };
    });
  }

  async reopen(council: string, user: string | null, riskId: string, dto: any) {
    const reason = trim(dto?.reason);
    if (!reason) throw new BadRequestException('Say why the risk is being reopened.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.risk SET status='open', closed_reason=NULL, next_review_on=current_date, updated_by=$2, updated_at=now() WHERE id=$1 AND status='closed' RETURNING id`, [riskId, user]);
      if (!r.rowCount) throw new BadRequestException('That risk is not closed.');
      await c.query(`INSERT INTO property.risk_review (risk_id, reviewed_on, reviewed_by, residual_likelihood, residual_consequence, comment)
                     SELECT id, current_date, $2, residual_likelihood, residual_consequence, $3 FROM property.risk WHERE id=$1`, [riskId, user, `Reopened: ${reason}`]);
      return { id: riskId, status: 'open' };
    });
  }

  /** The heat map: open risks by residual likelihood and consequence. */
  async matrix(council: string, q: any = {}) {
    const risks = await this.list(council, { category: q.category, riskLevel: q.riskLevel });
    const cells: any[] = [];
    for (let l = 5; l >= 1; l--) for (let c = 1; c <= 5; c++) {
      const here = risks.filter((r) => r.residualLikelihood === l && r.residualConsequence === c);
      cells.push({ likelihood: l, consequence: c, band: band(l, c), count: here.length, risks: here.map((r) => ({ id: r.id, riskNumber: r.riskNumber, title: r.title })) });
    }
    const count = (b: string) => risks.filter((r) => r.residualBand === b).length;
    return {
      cells, open: risks.length,
      byBand: { low: count('low'), medium: count('medium'), high: count('high'), extreme: count('extreme') },
      aboveAppetite: risks.filter((r) => r.aboveAppetite).length,
      reviewOverdue: risks.filter((r) => r.reviewOverdue).length,
      overdueTreatments: risks.reduce((t, r) => t + r.overdueTreatments, 0),
    };
  }

  appetite(council: string) {
    return this.tenant.query(council, `SELECT category, max_band AS "maxBand", statement, updated_at AS "updatedAt" FROM property.risk_appetite ORDER BY category`)
      .then((rows: any[]) => CATEGORIES.map((c) => rows.find((r) => r.category === c) || { category: c, maxBand: null, statement: null }));
  }

  async saveAppetite(council: string, user: string | null, dto: any) {
    const category = trim(dto?.category); const max = trim(dto?.maxBand);
    if (!category || !CATEGORIES.includes(category)) throw new BadRequestException('Choose the category the appetite is for.');
    return this.tenant.withUser(council, user, async (c) => {
      if (!max) { await c.query(`DELETE FROM property.risk_appetite WHERE category=$1`, [category]); return { category, maxBand: null }; }
      if (!BANDS.includes(max)) throw new BadRequestException('The appetite is the highest band the council accepts: low, medium, high or extreme.');
      await c.query(`INSERT INTO property.risk_appetite (category, max_band, statement, updated_by) VALUES ($1,$2,$3,$4)
                     ON CONFLICT (category) DO UPDATE SET max_band=EXCLUDED.max_band, statement=EXCLUDED.statement, updated_by=EXCLUDED.updated_by, updated_at=now()`,
        [category, max, trim(dto?.statement), user]);
      return { category, maxBand: max };
    });
  }
}
