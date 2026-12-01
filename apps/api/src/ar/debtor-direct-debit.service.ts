import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { ArService } from './ar.service';
import { CollectionsService } from './collections.service';

import { round2 } from '../common/money';
/* =============================================================================
 * DEBTOR DIRECT DEBIT PLANS (M08 WP07.14; migration 0378)
 *
 * CALCULATED INSTALMENTS. Give the frequency and either the number of
 * instalments or the date the debt is to be paid off by; the system divides
 * what the debtor owes into equal instalments rounded up to the cent, with the
 * last one taking up the difference so the plan adds up exactly.
 *
 * THE PLAN is an ordinary arrangement to pay (it goes through the same request
 * and approval, and the same limits in Collections Settings), with its
 * calculation recorded and, when it is paid by direct debit, the debtor's
 * authority on it.
 *
 * THE RUN takes every approved direct debit plan with an instalment due,
 * debits no more than the debtor still owes, receipts each one in its own
 * transaction (a failure is named and the run carries on), and keeps a
 * snapshot from which the ABA file is written.
 * ========================================================================== */
const STEP: Record<string, { days?: number; months?: number }> = { weekly: { days: 7 }, fortnightly: { days: 14 }, monthly: { months: 1 } };
const addStep = (iso: string, freq: string, k: number) => {
  const d = new Date(iso + 'T00:00:00Z'); const s = STEP[freq];
  if (s.days) d.setUTCDate(d.getUTCDate() + s.days * k);
  else { const day = d.getUTCDate(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + k); const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate(); d.setUTCDate(Math.min(day, last)); }
  return d.toISOString().slice(0, 10);
};
const mask = (acct: string | null) => acct ? `${'*'.repeat(Math.max(0, String(acct).length - 3))}${String(acct).slice(-3)}` : null;

@Injectable()
export class DebtorDirectDebitService {
  constructor(private readonly tenant: TenantService, private readonly ar: ArService, private readonly collections: CollectionsService) {}

  /** The schedule a plan would have, without saving anything. */
  async calculate(council: string, debtorId: string, q: any) {
    const freq = String(q.frequency || '');
    if (!STEP[freq]) throw new BadRequestException('A direct debit plan is weekly, fortnightly or monthly.');
    const first = /^\d{4}-\d{2}-\d{2}$/.test(String(q.firstDueOn || '')) ? String(q.firstDueOn) : null;
    if (!first) throw new BadRequestException('Give the date of the first instalment.');
    const [d] = await this.tenant.query<any>(council,
      `SELECT d.id, d.debtor_number AS "debtorNumber", COALESCE((SELECT sum(balance) FROM property.ar_invoice WHERE debtor_id=d.id AND balance>0.005 AND status<>'cancelled'),0) AS owing
         FROM property.ar_debtor d WHERE d.id=$1`, [debtorId]);
    if (!d) throw new NotFoundException('That debtor is not on the register.');
    const owing = q.amount != null && q.amount !== '' ? round2(q.amount) : round2(d.owing);
    if (!(owing > 0)) throw new BadRequestException('This debtor owes nothing to make a plan for.');
    let n = Number(q.instalments || 0);
    if (!n && q.payOffBy) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(q.payOffBy)) || q.payOffBy < first) throw new BadRequestException('The pay off date is on or after the first instalment.');
      n = 1; while (addStep(first, freq, n) <= q.payOffBy && n < 520) n++;
    }
    if (!(n >= 1) || n > 520 || !Number.isInteger(n)) throw new BadRequestException('Give the number of instalments, or the date the debt is to be paid off by.');
    const each = Math.ceil((owing / n) * 100 - 1e-9) / 100;
    const schedule = Array.from({ length: n }, (_, k) => ({ number: k + 1, dueOn: addStep(first, freq, k), amount: k < n - 1 ? each : round2(owing - each * (n - 1)) }));
    /* Rounding up can leave nothing for the last instalment on a short plan:
       fewer instalments are needed, and the schedule says so. */
    const live = schedule.filter((s) => s.amount > 0);
    return { debtorId, debtorNumber: d.debtorNumber, owing, frequency: freq, instalments: live.length, instalmentAmount: each, lastAmount: live[live.length - 1].amount, payOffOn: live[live.length - 1].dueOn, schedule: live };
  }

  /** Make the plan: an arrangement to pay at the calculated instalment, paid by
   *  direct debit when the authority is given. */
  async createPlan(council: string, user: string | null, officerName: string | null, debtorId: string, dto: any) {
    const calc = await this.calculate(council, debtorId, dto);
    const dd = dto.paymentMethod === 'direct_debit';
    const bsb = String(dto.bsb || '').replace(/\D/g, ''), acct = String(dto.accountNumber || '').replace(/\D/g, '');
    if (dd) {
      if (bsb.length !== 6) throw new BadRequestException('A BSB is six digits.');
      if (acct.length < 5 || acct.length > 9) throw new BadRequestException('An account number is five to nine digits.');
      if (!String(dto.accountName || '').trim()) throw new BadRequestException('Give the name on the account.');
      if (!String(dto.authorityRef || '').trim()) throw new BadRequestException('Give the reference of the signed direct debit request, which is the council\'s authority to debit.');
    }
    const made: any = await this.collections.requestArrangement(council, user, officerName, debtorId,
      { instalmentAmount: calc.instalmentAmount, frequency: calc.frequency, firstDueOn: calc.schedule[0].dueOn, source: dto.source || 'counter', requestedNote: dto.requestedNote });
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.ar_arrangement SET instalments=$2, calculated=true, total_at_start=$3, payment_method=$4, dd_account_name=$5, dd_bsb=$6, dd_account=$7, dd_authority_ref=$8 WHERE id=$1`,
      [made.id, calc.instalments, calc.owing, dd ? 'direct_debit' : 'manual', dd ? String(dto.accountName).trim() : null, dd ? `${bsb.slice(0, 3)}-${bsb.slice(3)}` : null, dd ? acct : null, dd ? String(dto.authorityRef).trim() : null]));
    return { ...made, totalAtStart: calc.owing, paymentMethod: dd ? 'direct_debit' : 'manual', accountMasked: dd ? mask(acct) : null, schedule: calc.schedule };
  }

  plans(council: string) {
    return this.tenant.query<any>(council,
      `SELECT a.id, a.arrangement_number AS "arrangementNumber", d.debtor_number AS "debtorNumber", d.name AS debtor, a.status, a.frequency,
              a.instalment_amount AS "instalmentAmount", a.instalments, a.next_due_on AS "nextDueOn", a.total_at_start AS "totalAtStart", a.paid_since_start AS "paidSinceStart",
              a.dd_account_name AS "accountName", a.dd_bsb AS bsb, a.dd_account AS acct, a.dd_authority_ref AS "authorityRef"
         FROM property.ar_arrangement a JOIN property.ar_debtor d ON d.id=a.debtor_id
        WHERE a.payment_method='direct_debit' ORDER BY a.next_due_on NULLS LAST`).then((rows) => rows.map(({ acct, ...r }) => ({ ...r, accountMasked: mask(acct) })));
  }

  private async due(council: string, asAt: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT a.id AS "arrangementId", a.arrangement_number AS "arrangementNumber", a.debtor_id AS "debtorId", d.debtor_number AS "debtorNumber",
              a.instalment_amount AS instalment, a.next_due_on::text AS "dueOn", a.dd_account_name AS "accountName", a.dd_bsb AS bsb, a.dd_account AS acct,
              COALESCE((SELECT sum(balance) FROM property.ar_invoice WHERE debtor_id=a.debtor_id AND balance>0.005 AND status<>'cancelled'),0) AS owing
         FROM property.ar_arrangement a JOIN property.ar_debtor d ON d.id=a.debtor_id
        WHERE a.payment_method='direct_debit' AND a.status='active' AND a.next_due_on <= $1::date ORDER BY d.debtor_number`, [asAt]);
    return rows.map((r) => ({ ...r, debit: round2(Math.min(Number(r.instalment), Number(r.owing))) })).filter((r) => r.debit > 0);
  }

  async run(council: string, user: string | null, dto: any) {
    const asAt = /^\d{4}-\d{2}-\d{2}$/.test(String(dto.asAt || '')) ? String(dto.asAt) : new Date().toISOString().slice(0, 10);
    const items = await this.due(council, asAt);
    const total = round2(items.reduce((t, i) => t + i.debit, 0));
    if (dto.preview) return { asAt, preview: true, count: items.length, total, items: items.map(({ acct, ...i }) => ({ ...i, accountMasked: mask(acct) })) };
    if (!items.length) throw new BadRequestException(`No direct debit instalment is due on or before ${asAt}.`);
    const run = await this.tenant.withUser(council, user, async (c) => {
      const num = (await c.query(`SELECT meta.next_sequence_value('AR_DD_RUN_NUMBER') AS v`)).rows[0].v;
      const id = (await c.query(`INSERT INTO property.ar_direct_debit_run (run_number, run_date, created_by) VALUES ($1,$2,$3) RETURNING id`, [num, asAt, user])).rows[0].id;
      return { id, runNumber: num as string };
    });
    const done: any[] = []; const failed: any[] = [];
    for (const it of items) {
      try {
        const r: any = await this.ar.createReceipt(council, user, { debtorId: it.debtorId, amount: it.debit, method: 'direct_debit', reference: `${run.runNumber} ${it.arrangementNumber}`, date: asAt });
        done.push({ ...it, receiptNumber: r.receiptNumber });
      } catch (e: any) { failed.push({ debtorNumber: it.debtorNumber, arrangementNumber: it.arrangementNumber, reason: String(e?.message || e) }); }
    }
    const debited = round2(done.reduce((t, i) => t + i.debit, 0));
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.ar_direct_debit_run SET item_count=$2, total_amount=$3, items=$4, failed=$5 WHERE id=$1`,
      [run.id, done.length, debited, JSON.stringify(done), JSON.stringify(failed)]));
    return { id: run.id, runNumber: run.runNumber, asAt, processed: done.length, total: debited, failed };
  }

  runs(council: string) {
    return this.tenant.query(council,
      `SELECT r.id, r.run_number AS "runNumber", r.run_date AS "runDate", r.item_count AS "itemCount", r.total_amount AS "totalAmount", jsonb_array_length(r.failed) AS failed, u.display_name AS "createdBy"
         FROM property.ar_direct_debit_run r LEFT JOIN platform.app_user u ON u.id=r.created_by ORDER BY r.created_at DESC LIMIT 100`);
  }

  /** The bank's ABA file for a run: debits (transaction code 13) from each
   *  debtor's account to the council's direct debit account. */
  async aba(council: string, runId: string): Promise<string> {
    const [run] = await this.tenant.query<any>(council, `SELECT run_date::text AS d, items FROM property.ar_direct_debit_run WHERE id=$1`, [runId]);
    if (!run) throw new NotFoundException('There is no such run.');
    const [st] = await this.tenant.query<any>(council, `SELECT name, settings->'rates'->'payment' AS p FROM platform.council WHERE code=$1`, [council]);
    const s = st?.p || {};
    const pad = (v: any, n: number) => String(v ?? '').slice(0, n).padEnd(n, ' ');
    const cents = (n: number, len: number) => String(Math.round(Math.abs(n) * 100)).padStart(len, '0').slice(-len);
    const bsbF = (b: string) => { const d = String(b || '').replace(/\D/g, '').padEnd(6, '0').slice(0, 6); return `${d.slice(0, 3)}-${d.slice(3)}`; };
    const name = String(st?.name || 'COUNCIL').toUpperCase();
    const [y, m, dd] = run.d.split('-');
    const lines = ['0' + pad('', 17) + '01' + pad(String(s.directDebitBankCode || '').toUpperCase().replace(/[^A-Z]/g, ''), 3) + pad('', 7) + pad(name, 26)
      + String(s.directDebitUserId || '').replace(/\D/g, '').padStart(6, '0').slice(-6) + pad('DEBTORS', 12) + dd + m + y.slice(2) + pad('', 40)];
    let total = 0;
    for (const it of run.items || []) {
      lines.push('1' + bsbF(it.bsb) + pad(String(it.acct || '').padStart(9, ' '), 9) + ' ' + '13' + cents(it.debit, 10) + pad(String(it.accountName || '').toUpperCase(), 32)
        + pad(`${it.debtorNumber} ${it.arrangementNumber}`, 18) + bsbF(s.directDebitBsb || '') + pad(String(s.directDebitAccount || '').replace(/\D/g, '').padStart(9, ' '), 9) + pad(name, 16) + '00000000');
      total += Math.round(Number(it.debit) * 100);
    }
    lines.push('7' + '999-999' + pad('', 12) + cents(total / 100, 10) + cents(0, 10) + cents(total / 100, 10) + pad('', 24) + String((run.items || []).length).padStart(6, '0') + pad('', 40));
    return lines.join('\r\n') + '\r\n';
  }
}
