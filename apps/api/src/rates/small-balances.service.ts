import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { RatesService } from './rates.service';

import { round2 } from '../common/money';
/* =============================================================================
 * SMALL BALANCE WRITE-OFFS AND PREPAID RATES (M06 WP01.29; migration 0368)
 *
 * A batch of small balances is proposed by one officer and approved by
 * another with the write-off permission. Approval writes off each balance
 * that is still exactly what it was when proposed; a balance that has moved
 * (a payment came in, interest was charged) is left alone with the reason.
 *
 * Posting prepaid rates moves the total of credit balances on the day from
 * the rates debtors control to the liability the 'prepaid' posting rule
 * names, reversing the previous posting in the same transaction so only one
 * is ever live.
 * ========================================================================== */

@Injectable()
export class SmallBalancesService {
  constructor(private readonly tenant: TenantService, private readonly rates: RatesService) {}

  batches(council: string) {
    return this.tenant.query(council,
      `SELECT b.id, b.batch_number AS "batchNumber", b.threshold, b.reason, b.status, b.assessments, b.total,
              b.proposed_at AS "proposedAt", pu.display_name AS "proposedBy", b.approved_at AS "approvedAt", au.display_name AS "approvedBy",
              b.written_off AS "writtenOff", b.written_total AS "writtenTotal", b.decline_reason AS "declineReason"
         FROM property.rate_small_balance_batch b
         LEFT JOIN platform.app_user pu ON pu.id=b.proposed_by LEFT JOIN platform.app_user au ON au.id=b.approved_by
        ORDER BY b.proposed_at DESC LIMIT 100`);
  }

  lines(council: string, id: string) {
    return this.tenant.query(council,
      `SELECT l.assessment_id AS "assessmentId", ra.assessment_number AS "assessmentNumber", p.formatted_address AS address, l.balance,
              l.transaction_id IS NOT NULL AS "writtenOff", l.skipped_reason AS "skippedReason"
         FROM property.rate_small_balance_line l JOIN property.rate_assessment ra ON ra.id=l.assessment_id
         LEFT JOIN property.property p ON p.id=ra.property_id
        WHERE l.batch_id=$1 ORDER BY ra.assessment_number`, [id]);
  }

  async propose(council: string, user: string | null, dto: any) {
    const threshold = round2(dto.threshold);
    if (!(threshold > 0) || threshold > 100) throw new BadRequestException('The threshold is more than nothing and no more than $100.');
    return this.tenant.withUser(council, user, async (c) => {
      const rows = (await c.query(
        `SELECT id, balance FROM property.rate_assessment WHERE status='active' AND balance > 0 AND balance <= $1
            AND NOT EXISTS (SELECT 1 FROM property.rate_small_balance_line l JOIN property.rate_small_balance_batch b ON b.id=l.batch_id AND b.status='proposed' WHERE l.assessment_id=rate_assessment.id)
          ORDER BY assessment_number`, [threshold])).rows;
      if (!rows.length) throw new BadRequestException(`No assessment owes $${threshold.toFixed(2)} or less that is not already in a batch waiting for approval.`);
      const no = (await c.query(`SELECT meta.next_sequence_value('RATE_SMALL_WRITEOFF') AS n`)).rows[0].n;
      const total = round2(rows.reduce((t: number, r: any) => t + Number(r.balance), 0));
      const id = (await c.query(
        `INSERT INTO property.rate_small_balance_batch (batch_number, threshold, reason, assessments, total, proposed_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [no, threshold, dto.reason || 'Small balance', rows.length, total, user])).rows[0].id;
      for (const r of rows) await c.query(`INSERT INTO property.rate_small_balance_line (batch_id, assessment_id, balance) VALUES ($1,$2,$3)`, [id, r.id, r.balance]);
      return { id, batchNumber: no, assessments: rows.length, total };
    });
  }

  async approve(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const b = (await c.query(`SELECT * FROM property.rate_small_balance_batch WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!b) throw new NotFoundException('There is no such batch.');
      if (b.status !== 'proposed') throw new BadRequestException('Only a batch waiting for approval can be approved.');
      if (user && b.proposed_by === user) throw new ForbiddenException('A small balance write-off is approved by somebody other than the person who proposed it.');
      const fy = (await c.query(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0];
      const lines = (await c.query(`SELECT l.id, l.assessment_id, l.balance FROM property.rate_small_balance_line l WHERE l.batch_id=$1`, [id])).rows;
      let n = 0, total = 0;
      for (const l of lines) {
        const now = Number((await c.query(`SELECT balance FROM property.rate_assessment WHERE id=$1 FOR NO KEY UPDATE`, [l.assessment_id])).rows[0]?.balance);
        if (Math.abs(now - Number(l.balance)) > 0.004) { await c.query(`UPDATE property.rate_small_balance_line SET skipped_reason=$2 WHERE id=$1`, [l.id, `The balance moved to ${now.toFixed(2)} after the batch was proposed`]); continue; }
        const t = (await c.query(
          `INSERT INTO property.assessment_transaction (assessment_id, financial_year_id, txn_type, amount, reason, reference, effective_date, created_by)
           VALUES ($1,$2,'writeoff',$3,$4,$5,current_date,$6) RETURNING id`,
          [l.assessment_id, fy?.id || null, -Math.abs(Number(l.balance)), `Small balance write-off ${b.batch_number}: ${b.reason || 'small balance'}`, b.batch_number, user])).rows[0].id;
        await this.rates.recalcBalance(c, l.assessment_id);
        await c.query(`UPDATE property.rate_small_balance_line SET transaction_id=$2 WHERE id=$1`, [l.id, t]);
        n++; total = round2(total + Number(l.balance));
      }
      await c.query(`UPDATE property.rate_small_balance_batch SET status='approved', approved_by=$2, approved_at=now(), written_off=$3, written_total=$4 WHERE id=$1`, [id, user, n, total]);
      return { id, writtenOff: n, writtenTotal: total, skipped: lines.length - n };
    });
  }

  async decline(council: string, user: string | null, id: string, dto: any) {
    const why = String(dto.reason || '').trim();
    if (!why) throw new BadRequestException('Say why the batch is declined.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.rate_small_balance_batch SET status='declined', declined_by=$2, declined_at=now(), decline_reason=$3 WHERE id=$1 AND status='proposed' RETURNING id`, [id, user, why]);
      if (!r.rowCount) throw new BadRequestException('Only a batch waiting for approval can be declined.');
      return { id, status: 'declined' };
    });
  }

  /* ---- Prepaid rates -------------------------------------------------------- */
  async prepaid(council: string) {
    const [now] = await this.tenant.query<any>(council, `SELECT COALESCE(sum(-balance),0) AS amount, count(*)::int AS n FROM property.rate_assessment WHERE status='active' AND balance < 0`);
    const history = await this.tenant.query(council,
      `SELECT p.id, p.as_at AS "asAt", p.amount, p.assessments, j.journal_number AS "journalNumber", p.reversed_at AS "reversedAt", u.display_name AS "postedBy"
         FROM property.rate_prepaid_posting p LEFT JOIN property.gl_journal j ON j.id=p.journal_id LEFT JOIN platform.app_user u ON u.id=p.posted_by
        ORDER BY p.posted_at DESC LIMIT 50`);
    const [rule] = await this.tenant.query<any>(council,
      `SELECT dr.code||' '||dr.name AS dr, cr.code||' '||cr.name AS cr FROM property.gl_posting_rule r JOIN property.gl_account dr ON dr.id=r.debit_account_id JOIN property.gl_account cr ON cr.id=r.credit_account_id WHERE r.event_code='prepaid' AND r.is_active`);
    return { creditBalances: round2(now.amount), assessments: now.n, rule: rule || null, history };
  }

  async postPrepaid(council: string, user: string | null) {
    return this.tenant.withUser(council, user, async (c) => {
      const rule = (await c.query(`SELECT debit_account_id AS dr, credit_account_id AS cr FROM property.gl_posting_rule WHERE event_code='prepaid' AND is_active`)).rows[0];
      if (!rule?.dr || !rule?.cr) throw new BadRequestException('Set the prepaid posting rule (the debtors control and the liability account) under the general ledger rules first.');
      await c.query(`SELECT pg_advisory_xact_lock(hashtext('rate_prepaid_posting'))`);
      const fy = (await c.query(`SELECT id, code FROM property.financial_year WHERE is_current LIMIT 1`)).rows[0];
      const post = async (narr: string, entries: Array<{ a: string; dr: number; cr: number }>) => {
        const num = (await c.query(`SELECT meta.next_sequence_value('GL_JOURNAL_NUMBER') AS v`)).rows[0].v;
        const tot = round2(entries.reduce((t, e) => t + e.dr, 0));
        const j = (await c.query(
          `INSERT INTO property.gl_journal (journal_number, financial_year_id, period_code, source, narration, total_debit, total_credit, posted_by, fund)
           VALUES ($1,$2,$3,'rates',$4,$5,$5,$6,'general') RETURNING id`, [num, fy?.id || null, fy?.code || null, narr, tot, user])).rows[0].id;
        for (const e of entries) await c.query(`INSERT INTO property.gl_entry (journal_id, account_id, debit, credit, narration) VALUES ($1,$2,$3,$4,$5)`, [j, e.a, e.dr, e.cr, narr]);
        return { id: j, number: num };
      };
      const live = (await c.query(`SELECT * FROM property.rate_prepaid_posting WHERE reversed_at IS NULL ORDER BY posted_at DESC LIMIT 1`)).rows[0];
      let reversed: string | null = null;
      if (live && Number(live.amount) > 0) {
        const r = await post(`Reverse prepaid rates as at ${String(live.as_at).slice(0, 10)}`, [{ a: rule.cr, dr: Number(live.amount), cr: 0 }, { a: rule.dr, dr: 0, cr: Number(live.amount) }]);
        await c.query(`UPDATE property.rate_prepaid_posting SET reversal_journal_id=$2, reversed_at=now() WHERE id=$1`, [live.id, r.id]);
        reversed = r.number;
      } else if (live) await c.query(`UPDATE property.rate_prepaid_posting SET reversed_at=now() WHERE id=$1`, [live.id]);
      const now = (await c.query(`SELECT COALESCE(sum(-balance),0) AS amount, count(*)::int AS n, current_date::text AS d FROM property.rate_assessment WHERE status='active' AND balance < 0`)).rows[0];
      const amount = round2(now.amount);
      const j = amount > 0 ? await post(`Prepaid rates as at ${now.d}: credit balances held for ratepayers`, [{ a: rule.dr, dr: amount, cr: 0 }, { a: rule.cr, dr: 0, cr: amount }]) : null;
      const id = (await c.query(`INSERT INTO property.rate_prepaid_posting (as_at, amount, assessments, journal_id, posted_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [now.d, amount, now.n, j?.id || null, user])).rows[0].id;
      return { id, asAt: now.d, amount, assessments: now.n, journalNumber: j?.number || null, reversedJournal: reversed };
    });
  }
}
