import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { FinanceService } from '../finance/finance.service';

import { round2 } from '../common/money';
const num = (v: any) => (v == null || v === '' ? 0 : Number(v));

/**
 * Cash & Investment register (LG Act s625 + the Ministerial Investment Order).
 * Keeps the portfolio of the council's investments, records interest received
 * (optionally receipted to the general ledger), and produces the monthly
 * investment report councils must table — by institution, by credit rating, the
 * maturity profile, the weighted-average yield and the MIO-compliance position.
 */
@Injectable()
export class InvestmentsService {
  constructor(private readonly tenant: TenantService, private readonly finance: FinanceService) {}

  list(council: string, status?: string) {
    const where = status ? `WHERE status=$1` : '';
    return this.tenant.query(council,
      `SELECT id, reference, institution, instrument_type AS "instrumentType", sp_rating AS "spRating", fund,
              principal, interest_rate AS "interestRate", purchase_date AS "purchaseDate", maturity_date AS "maturityDate",
              is_mio_compliant AS "mioCompliant", status, matured_date AS "maturedDate", interest_received AS "interestReceived", notes
         FROM property.investment ${where} ORDER BY status, maturity_date NULLS LAST, institution`,
      status ? [status] : []);
  }

  async get(council: string, id: string) {
    const row = (await this.tenant.query(council,
      `SELECT id, reference, institution, instrument_type AS "instrumentType", sp_rating AS "spRating", fund,
              principal, interest_rate AS "interestRate", purchase_date AS "purchaseDate", maturity_date AS "maturityDate",
              is_mio_compliant AS "mioCompliant", status, matured_date AS "maturedDate", interest_received AS "interestReceived",
              interest_account_code AS "interestAccountCode", gl_account_code AS "glAccountCode", notes
         FROM property.investment WHERE id=$1`, [id]))[0];
    if (!row) throw new NotFoundException('Investment not found');
    return row;
  }

  async save(council: string, user: string | null, dto: any) {
    if (!dto.institution) throw new BadRequestException('Enter the institution');
    if (num(dto.principal) <= 0) throw new BadRequestException('Enter the principal invested');
    if (!dto.purchaseDate) throw new BadRequestException('Enter the purchase date');
    return this.tenant.withUser(council, user, async (c) => {
      const f: Record<string, any> = {
        institution: dto.institution, instrument_type: dto.instrumentType || 'term_deposit', sp_rating: dto.spRating || null,
        fund: dto.fund || 'general', principal: round2(dto.principal), interest_rate: num(dto.interestRate),
        purchase_date: dto.purchaseDate, maturity_date: dto.maturityDate || null,
        is_mio_compliant: dto.mioCompliant !== false, notes: dto.notes || null,
        interest_account_code: dto.interestAccountCode || '4600', gl_account_code: dto.glAccountCode || '1150',
      };
      if (dto.id) {
        /* THE PRINCIPAL IS NOT EDITABLE ONCE IT HAS BEEN POSTED, because the
           money has already moved: the placement journal took it out of cash
           and put it in the investment account. Letting the figure be retyped
           would leave the register saying one thing and the ledger another, and
           a term deposit does not work that way in life either — you redeem it
           and place a new one. Everything else about the row stays editable. */
        const was = (await c.query(
          `SELECT principal, placement_journal_id FROM property.investment WHERE id=$1`, [dto.id])).rows[0];
        if (!was) throw new NotFoundException('Investment not found');
        if (was.placement_journal_id && round2(was.principal) !== round2(f.principal)) {
          throw new BadRequestException(
            `This investment's principal of ${round2(was.principal)} has been posted to the general ledger, so it cannot be changed here. `
            + 'Close it as redeemed and record the new deposit, which is what happens at the bank.');
        }
        const keys = Object.keys(f);
        await c.query(`UPDATE property.investment SET ${keys.map((k, i) => `${k}=$${i + 2}`).join(', ')} WHERE id=$1`, [dto.id, ...keys.map((k) => f[k])]);
        return { id: dto.id };
      }
      const ref = dto.reference || (await c.query(`SELECT meta.next_sequence_value('INVESTMENT_NUMBER') AS n`)).rows[0].n;
      const keys = Object.keys(f);
      const cols = ['reference', 'created_by', ...keys];
      const vals = [ref, user, ...keys.map((k) => f[k])];
      const ins = await c.query(
        `INSERT INTO property.investment (${cols.join(',')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(',')}) RETURNING id`, vals);
      const id = ins.rows[0].id;

      /* ---- AND THE MONEY MOVES IN THE LEDGER TOO -------------------------
       * Placing a term deposit takes cash out of the bank account and puts it
       * into the investment asset account. Until this was written the register
       * recorded the deposit and the ledger knew nothing about it, so a
       * council's balance sheet held whatever the opening journal put in 1150
       * at cutover and never moved again — right on the first day and wrong
       * from the first new deposit. See migration 0286.
       *
       * Same shape as property.borrowing's drawdown, deliberately: one register
       * puts money out and one takes it in, and a reader should be able to diff
       * the two. `postPlacement: false` is for a migration loading a deposit
       * the council already held, whose principal is inside the opening
       * balance already. */
      let placementJournalId: string | null = null;
      if (dto.postPlacement !== false) {
        const jr = await this.finance.postSubledgerJournal(c, user, {
          date: f.purchase_date,
          narration: `Investment placed — ${ref} (${f.institution})`.slice(0, 200),
          source: 'payment', fund: f.fund || 'general',
          lines: [
            { accountCode: f.gl_account_code || '1150', debit: round2(f.principal), credit: 0 },
            { accountCode: '1100', debit: 0, credit: round2(f.principal) },
          ],
        });
        placementJournalId = jr?.id || null;
        await c.query(`UPDATE property.investment SET placement_journal_id=$2 WHERE id=$1`, [id, placementJournalId]);
      }
      return { id, reference: ref, placementJournalId };
    });
  }

  /** Record interest received; optionally receipt it to the GL (Dr Cash / Cr Interest income). */
  async recordInterest(council: string, user: string | null, id: string, dto: { amount: number; date?: string; postToGl?: boolean }) {
    const amount = round2(dto.amount);
    if (amount <= 0) throw new BadRequestException('Enter the interest amount');
    return this.tenant.withUser(council, user, async (c) => {
      const inv = (await c.query(`SELECT reference, institution, fund, interest_account_code, gl_account_code FROM property.investment WHERE id=$1`, [id])).rows[0];
      if (!inv) throw new NotFoundException('Investment not found');
      let journalId: string | null = null;
      if (dto.postToGl !== false) {
        const jr = await this.finance.postSubledgerJournal(c, user, {
          date: dto.date || undefined,
          narration: `Interest received — ${inv.reference} (${inv.institution})`.slice(0, 200),
          source: 'payment', fund: inv.fund || 'general',
          lines: [
            { accountCode: '1100', debit: amount, credit: 0 },
            { accountCode: inv.interest_account_code || '4600', debit: 0, credit: amount },
          ],
        });
        journalId = jr?.id || null;
      }
      await c.query(`UPDATE property.investment SET interest_received = interest_received + $2 WHERE id=$1`, [id, amount]);
      return { id, interestPosted: amount, journalId };
    });
  }

  /**
   * Mature or redeem an investment: the principal comes back to the bank.
   *
   * The doc comment on this method used to say "returns principal to cash if
   * posted" and the method posted nothing at all, so a matured deposit stayed on
   * the balance sheet for ever. It posts now — the exact reverse of the
   * placement — and `postToGl: false` is there for the same reason it is on the
   * borrowings repayment: a correction being made outside the ledger.
   */
  async close(council: string, user: string | null, id: string, dto: { status?: string; date?: string; postToGl?: boolean } = {}) {
    const status = dto.status === 'redeemed' ? 'redeemed' : 'matured';
    return this.tenant.withUser(council, user, async (c) => {
      const inv = (await c.query(
        `SELECT reference, institution, fund, principal, gl_account_code, status FROM property.investment WHERE id=$1`, [id])).rows[0];
      if (!inv) throw new NotFoundException('Investment not found');
      if (inv.status !== 'active') throw new BadRequestException(`This investment is already recorded as ${inv.status}.`);
      await c.query(`UPDATE property.investment SET status=$2, matured_date=COALESCE($3, current_date) WHERE id=$1`,
        [id, status, dto.date || null]);
      /* Posted whether or not there is a placement journal. An investment the
         council already held when it migrated is inside the opening balance in
         1150, so maturing it has to take it out of 1150 just the same — the
         journal is the same journal either way. */
      let closureJournalId: string | null = null;
      if (dto.postToGl !== false) {
        const jr = await this.finance.postSubledgerJournal(c, user, {
          date: dto.date || undefined,
          narration: `Investment ${status} — ${inv.reference} (${inv.institution})`.slice(0, 200),
          source: 'payment', fund: inv.fund || 'general',
          lines: [
            { accountCode: '1100', debit: round2(inv.principal), credit: 0 },
            { accountCode: inv.gl_account_code || '1150', debit: 0, credit: round2(inv.principal) },
          ],
        });
        closureJournalId = jr?.id || null;
        await c.query(`UPDATE property.investment SET closure_journal_id=$2 WHERE id=$1`, [id, closureJournalId]);
      }
      return { id, status, closureJournalId };
    });
  }

  /** The monthly investment report councils table: portfolio as at a date. */
  async report(council: string, asAt?: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT institution, instrument_type AS "instrumentType", sp_rating AS "spRating", fund,
              principal, interest_rate AS "interestRate", maturity_date AS "maturityDate", is_mio_compliant AS "mioCompliant"
         FROM property.investment WHERE status='active' ORDER BY institution`);
    const total = round2(rows.reduce((s, r) => s + num(r.principal), 0));
    const weightedRate = total > 0 ? round2(rows.reduce((s, r) => s + num(r.principal) * num(r.interestRate), 0) / total) : 0;
    const mioTotal = round2(rows.filter((r) => r.mioCompliant).reduce((s, r) => s + num(r.principal), 0));
    const group = (key: string) => {
      const m = new Map<string, number>();
      for (const r of rows) { const k = r[key] || '—'; m.set(k, round2((m.get(k) || 0) + num(r.principal))); }
      return [...m.entries()].map(([k, v]) => ({ key: k, principal: v, percent: total > 0 ? round2((v / total) * 100) : 0 })).sort((a, b) => b.principal - a.principal);
    };
    // Maturity profile buckets from the as-at date.
    const base = asAt ? new Date(asAt) : new Date();
    const days = (d: any) => d == null ? Infinity : Math.round((new Date(d).getTime() - base.getTime()) / 86400000);
    const buckets = [['At call / < 3 months', 90], ['3–12 months', 365], ['1–2 years', 730], ['> 2 years', Infinity]] as const;
    const maturity = buckets.map(([label], idx) => {
      const lo = idx === 0 ? -Infinity : buckets[idx - 1][1];
      const hi = buckets[idx][1];
      const p = round2(rows.filter((r) => { const d = days(r.maturityDate); return d > lo && d <= hi; }).reduce((s, r) => s + num(r.principal), 0));
      return { band: label, principal: p, percent: total > 0 ? round2((p / total) * 100) : 0 };
    });
    return {
      asAt: asAt || new Date().toISOString().slice(0, 10),
      count: rows.length, totalPrincipal: total, weightedAverageRate: weightedRate,
      mioCompliantPrincipal: mioTotal, mioCompliantPercent: total > 0 ? round2((mioTotal / total) * 100) : 100,
      byInstitution: group('institution'), byRating: group('spRating'), byFund: group('fund'), byType: group('instrumentType'),
      maturityProfile: maturity, holdings: rows,
    };
  }

  /** Investments due for redemption within a number of days (M07 WP02.22). The
   *  daily reminder 'investment.maturing' tells finance staff the same thing. */
  async maturing(council: string, days = 30) {
    const d = Math.max(1, Math.min(365, Math.round(Number(days) || 30)));
    const rows = await this.tenant.query<any>(council,
      `SELECT id, reference, institution, instrument_type AS "instrumentType", principal, interest_rate AS "interestRate", maturity_date AS "maturityDate",
              (maturity_date - current_date) AS "daysLeft"
         FROM property.investment WHERE status='active' AND maturity_date IS NOT NULL AND maturity_date <= current_date + $1::int
        ORDER BY maturity_date`, [d]);
    return { days: d, overdue: rows.filter((r) => Number(r.daysLeft) < 0), due: rows.filter((r) => Number(r.daysLeft) >= 0) };
  }
}
