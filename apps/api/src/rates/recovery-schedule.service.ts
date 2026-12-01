import { BadRequestException, Injectable } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { MaintenanceService } from '../jobs/maintenance.service';
import { RatesService } from './rates.service';
import { writeRecoveryLetter } from './recovery-letters';

import { round2 } from '../common/money';
/* =============================================================================
 * DEBT RECOVERY ON A SCHEDULE (M06 WP01.02; migration 0356)
 *
 * WHEN A DEBT IS OVERDUE. From the oldest unpaid due date: the oldest arrears
 * carried forward, or the first instalment of the current year that payments
 * this year have not covered and whose due date has passed. An assessment with
 * neither is not overdue, whatever its balance.
 *
 * WHICH STAGE IS NEXT. Stages are counted from the start of THIS debt: actions
 * before the debt became overdue, or before the last "resolved", belong to an
 * earlier debt and do not count. The next stage is the first enabled stage not
 * yet taken. It is taken when the debt has been overdue for its days, it has
 * been its gap since the previous stage, and the balance is at least its
 * minimum. One stage per assessment per run.
 *
 * WHO IS LEFT ALONE. An assessment on an active payment arrangement, or with a
 * hardship application waiting for a decision, or approved for a payment plan
 * or extension. A defaulted arrangement is not a pause: recovery resumes.
 * ========================================================================== */
const STAGES = ['reminder', 'overdue_notice', 'final_notice', 'legal_referral'] as const;
const LABEL: Record<string, string> = { reminder: 'Reminder', overdue_notice: 'Overdue notice', final_notice: 'Final notice', legal_referral: 'Legal referral' };
const isDate = (s: any) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);

@Injectable()
export class RecoveryScheduleService {
  constructor(private readonly tenant: TenantService, private readonly rates: RatesService, maintenance: MaintenanceService) {
    /* Once a day, for a council that has turned it on. The tick is more often
       than daily; the date guard is what makes it daily. */
    maintenance.onCouncilTick('rates.recoverySchedule', async (council) => { await this.autoRun(council); });
  }

  async rules(council: string) {
    const rules = await this.tenant.query<any>(council,
      `SELECT stage, sort_order AS "sortOrder", enabled, days_overdue AS "daysOverdue", days_after_previous AS "daysAfterPrevious",
              min_balance AS "minBalance", fee_amount AS "feeAmount", generate_notice AS "generateNotice"
         FROM property.recovery_stage_rule ORDER BY sort_order`);
    const [s] = await this.tenant.query<any>(council, `SELECT recovery_automatic AS "automatic", recovery_last_auto_on AS "lastAutoOn" FROM property.rates_settings WHERE id=1`);
    return { rules: rules.map((r) => ({ ...r, label: LABEL[r.stage], minBalance: Number(r.minBalance), feeAmount: Number(r.feeAmount) })), automatic: !!s?.automatic, lastAutoOn: s?.lastAutoOn || null };
  }

  async saveRules(council: string, user: string | null, dto: any) {
    const list = Array.isArray(dto.rules) ? dto.rules : [];
    for (const r of list) {
      if (!STAGES.includes(r.stage)) throw new BadRequestException(`"${r.stage}" is not a recovery stage.`);
      for (const k of ['daysOverdue', 'daysAfterPrevious']) if (r[k] != null && (!Number.isInteger(Number(r[k])) || Number(r[k]) < 0 || Number(r[k]) > 3650)) throw new BadRequestException(`${LABEL[r.stage]}: days must be a whole number from 0 to 3650.`);
      for (const k of ['minBalance', 'feeAmount']) if (r[k] != null && (isNaN(Number(r[k])) || Number(r[k]) < 0)) throw new BadRequestException(`${LABEL[r.stage]}: amounts cannot be negative.`);
    }
    /* Each stage must come later than the one before it, or "next stage" stops
       meaning anything. Checked on the rules as they will stand after the save. */
    const cur = (await this.rules(council)).rules;
    const merged = cur.map((c: any) => ({ ...c, ...(list.find((x: any) => x.stage === c.stage) || {}) }));
    const on = merged.filter((m: any) => m.enabled !== false);
    for (let i = 1; i < on.length; i++) {
      if (Number(on[i].daysOverdue) < Number(on[i - 1].daysOverdue)) throw new BadRequestException(`${LABEL[on[i].stage]} is set at fewer days overdue than ${LABEL[on[i - 1].stage]}, which comes before it.`);
    }
    await this.tenant.withUser(council, user, async (c) => {
      for (const r of list) {
        await c.query(
          `UPDATE property.recovery_stage_rule SET enabled=COALESCE($2, enabled), days_overdue=COALESCE($3, days_overdue), days_after_previous=COALESCE($4, days_after_previous),
                  min_balance=COALESCE($5, min_balance), fee_amount=COALESCE($6, fee_amount), generate_notice=COALESCE($7, generate_notice), updated_at=now()
            WHERE stage=$1`,
          [r.stage, r.enabled == null ? null : !!r.enabled, r.daysOverdue == null ? null : Number(r.daysOverdue), r.daysAfterPrevious == null ? null : Number(r.daysAfterPrevious),
           r.minBalance == null ? null : round2(r.minBalance), r.feeAmount == null ? null : round2(r.feeAmount), r.generateNotice == null ? null : !!r.generateNotice]);
      }
      if (dto.automatic != null) await c.query(`UPDATE property.rates_settings SET recovery_automatic=$1, updated_at=now() WHERE id=1`, [!!dto.automatic]);
    });
    return this.rules(council);
  }

  /** Who is due for which stage on `asAt`, and who is left alone and why. */
  async due(council: string, asAt?: string) {
    const day = isDate(asAt) ? asAt! : new Date().toISOString().slice(0, 10);
    const { rules } = await this.rules(council);
    const enabled = rules.filter((r: any) => r.enabled);
    const [cy] = await this.tenant.query<any>(council, `SELECT id FROM property.financial_year WHERE is_current LIMIT 1`);
    const rows = await this.tenant.query<any>(council,
      `WITH paid AS (
         SELECT assessment_id, GREATEST(0, COALESCE(-sum(amount), 0)) AS p
           FROM property.assessment_transaction
          WHERE financial_year_id=$2 AND txn_type IN ('payment','writeoff','adjustment','refund')
          GROUP BY assessment_id),
       inst AS (
         SELECT i.assessment_id, i.due_date, sum(i.amount) OVER (PARTITION BY i.assessment_id ORDER BY i.seq) AS cum
           FROM property.assessment_instalment i WHERE i.financial_year_id=$2),
       inst_over AS (
         SELECT inst.assessment_id, min(inst.due_date) AS d FROM inst LEFT JOIN paid ON paid.assessment_id=inst.assessment_id
          WHERE inst.cum > COALESCE(paid.p, 0) + 0.005 AND inst.due_date < $1::date GROUP BY inst.assessment_id),
       arr AS (SELECT assessment_id, min(due_date) AS d FROM property.assessment_arrears WHERE amount > 0 AND due_date < $1::date GROUP BY assessment_id)
       SELECT ra.id, ra.assessment_number AS "assessmentNumber", ra.balance, cust.full_name AS ratepayer,
              to_char(LEAST(arr.d, inst_over.d), 'YYYY-MM-DD') AS "overdueSince",
              EXISTS (SELECT 1 FROM property.payment_arrangement pa WHERE pa.assessment_id=ra.id AND pa.status='active') AS "onArrangement",
              EXISTS (SELECT 1 FROM property.hardship_application h WHERE h.assessment_id=ra.id
                        AND (h.status='applied' OR (h.status='approved' AND h.relief_type IN ('payment_plan','extension')))) AS "hardship"
         FROM property.rate_assessment ra
         LEFT JOIN arr ON arr.assessment_id=ra.id
         LEFT JOIN inst_over ON inst_over.assessment_id=ra.id
         LEFT JOIN property.customer cust ON cust.id=ra.ratepayer_customer_id
        WHERE ra.status='active' AND ra.balance > 0 AND (arr.d IS NOT NULL OR inst_over.d IS NOT NULL)
        ORDER BY ra.assessment_number`, [day, cy?.id || null]);
    const ids = rows.map((r) => r.id);
    const actions = ids.length ? await this.tenant.query<any>(council,
      `SELECT assessment_id AS id, stage, to_char(action_date, 'YYYY-MM-DD') AS d FROM property.recovery_action
        WHERE assessment_id = ANY($1::uuid[]) ORDER BY action_date, created_at`, [ids]) : [];
    const byAsmt = new Map<string, any[]>();
    for (const a of actions) { if (!byAsmt.has(a.id)) byAsmt.set(a.id, []); byAsmt.get(a.id)!.push(a); }
    const due: any[] = []; const skipped: Record<string, number> = { arrangement: 0, hardship: 0, notYet: 0, belowMinimum: 0, allStagesTaken: 0 };
    const waiting: any[] = [];
    for (const r of rows) {
      if (r.onArrangement) { skipped.arrangement++; continue; }
      if (r.hardship) { skipped.hardship++; continue; }
      const hist = byAsmt.get(r.id) || [];
      const lastResolved = [...hist].reverse().find((h) => h.stage === 'resolved')?.d || null;
      const since = lastResolved && lastResolved > r.overdueSince ? lastResolved : r.overdueSince;
      const taken = hist.filter((h) => h.d >= since && STAGES.includes(h.stage));
      const takenStages = new Set(taken.map((t) => t.stage));
      const next = enabled.find((s: any) => !takenStages.has(s.stage));
      if (!next) { skipped.allStagesTaken++; continue; }
      const overdueDays = daysBetween(r.overdueSince, day);
      const last = taken.length ? taken[taken.length - 1].d : null;
      const sinceLast = last ? daysBetween(last, day) : null;
      const balance = round2(r.balance);
      if (balance < Number(next.minBalance)) { skipped.belowMinimum++; continue; }
      if (overdueDays < Number(next.daysOverdue) || (sinceLast != null && sinceLast < Number(next.daysAfterPrevious))) {
        skipped.notYet++;
        waiting.push({ assessmentId: r.id, assessmentNumber: r.assessmentNumber, nextStage: next.stage, overdueDays });
        continue;
      }
      due.push({ assessmentId: r.id, assessmentNumber: r.assessmentNumber, ratepayer: r.ratepayer, balance, overdueSince: r.overdueSince, overdueDays,
        stage: next.stage, stageLabel: LABEL[next.stage], fee: Number(next.feeAmount), generateNotice: !!next.generateNotice, previousStage: taken.length ? taken[taken.length - 1].stage : null });
    }
    return { asAt: day, considered: rows.length, due, skipped, waitingCount: waiting.length };
  }

  /** Take the due stage on every assessment that is due for one. */
  async run(council: string, user: string | null, dto: { asAt?: string; automatic?: boolean } = {}) {
    const plan = await this.due(council, dto.asAt);
    const runId = await this.tenant.withUser(council, user, async (c) => (await c.query(
      `INSERT INTO property.recovery_run (run_by, automatic, as_at, considered) VALUES ($1,$2,$3,$4) RETURNING id`,
      [user, !!dto.automatic, plan.asAt, plan.considered])).rows[0].id);
    let advanced = 0, fees = 0; const failed: string[] = [];
    for (const d of plan.due) {
      try {
        const act = await this.rates.recordRecoveryAction(council, user, {
          assessmentId: d.assessmentId, stage: d.stage, actionDate: plan.asAt, generateNotice: d.generateNotice,
          notes: `${d.stageLabel}, ${d.overdueDays} days overdue${dto.automatic ? ' (scheduled run)' : ''}`,
        });
        let feeTxn: string | null = null;
        if (d.fee > 0) {
          feeTxn = (await this.rates.postTransaction(council, user, d.assessmentId, { type: 'legal_fee', amount: d.fee, reason: `${d.stageLabel} fee`, reference: `REC-${String(runId).slice(0, 8)}`, date: plan.asAt })).id;
          fees += d.fee;
        }
        await this.tenant.withUser(council, user, async (c) => {
          await c.query(`UPDATE property.recovery_action SET run_id=$2, fee_txn_id=$3 WHERE id=$1`, [act.id, runId, feeTxn]);
          /* With the fee posted, the letter is written again so it names the fee and the balance that includes it. */
          if (d.fee > 0) await writeRecoveryLetter(c, act.id, { fee: d.fee });
        });
        advanced++;
      } catch (e: any) { failed.push(`${d.assessmentNumber}: ${e?.message || e}`); }
    }
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.recovery_run SET advanced=$2, fees_total=$3, skipped=$4::jsonb, failed=$5::jsonb WHERE id=$1`,
      [runId, advanced, round2(fees), JSON.stringify(plan.skipped), JSON.stringify(failed)]));
    return { runId, asAt: plan.asAt, considered: plan.considered, advanced, feesTotal: round2(fees), skipped: plan.skipped, failed,
      byStage: STAGES.map((s) => ({ stage: s, label: LABEL[s], count: plan.due.filter((d) => d.stage === s).length })).filter((x) => x.count) };
  }

  async runs(council: string) {
    return this.tenant.query<any>(council,
      `SELECT r.id, r.run_at AS "runAt", u.display_name AS "runBy", r.automatic, r.as_at AS "asAt", r.considered, r.advanced, r.fees_total AS "feesTotal", r.skipped, r.failed
         FROM property.recovery_run r LEFT JOIN platform.app_user u ON u.id=r.run_by ORDER BY r.run_at DESC LIMIT 60`);
  }

  /** The daily scheduled run. At most once a calendar day, and only when on. */
  async autoRun(council: string) {
    const today = new Date().toISOString().slice(0, 10);
    const claimed = await this.tenant.withUser(council, null, async (c) => (await c.query(
      `UPDATE property.rates_settings SET recovery_last_auto_on=$1::date
        WHERE id=1 AND recovery_automatic AND (recovery_last_auto_on IS NULL OR recovery_last_auto_on < $1::date) RETURNING id`, [today])).rowCount);
    if (!claimed) return null;
    return this.run(council, null, { asAt: today, automatic: true });
  }
}
