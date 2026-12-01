import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { FinanceService } from '../finance/finance.service';
import { buildXlsx } from '../common/xlsx';

import { round2 } from '../common/money';
const num = (v: any) => (v == null || v === '' ? 0 : Number(v));

/**
 * Restricted reserves register — a subsidiary of the GL restricted-reserve
 * control accounts (3200 external / 3300 internal). Each reserve tracks opening
 * balance, transfers to and from (optionally within a financial year), and
 * closing, and the register reconciles to the control accounts for the GPFS
 * reserves note.
 */
@Injectable()
export class ReservesService {
  constructor(private readonly tenant: TenantService, private readonly finance: FinanceService) {}

  /** Reserves with opening / transfers-to / transfers-from / closing. When a
   *  financial year is given, "opening" rolls movements before the year in, and
   *  transfers are just that year's; otherwise it is all-time. */
  async list(council: string, yearId?: string) {
    let start: string | null = null;
    if (yearId) start = (await this.tenant.query<any>(council, `SELECT start_date FROM property.financial_year WHERE id=$1`, [yearId]))[0]?.start_date || null;
    const rows = await this.tenant.query<any>(council,
      `SELECT r.id, r.code, r.name, r.reserve_type AS "reserveType", r.purpose, r.fund, r.gl_account_code AS "glAccountCode", r.opening_balance AS "openingBalance", r.status,
              COALESCE((SELECT sum(CASE WHEN m.movement_type IN ('transfer_to','interest') THEN m.amount ELSE -m.amount END) FROM property.reserve_movement m WHERE m.reserve_id=r.id AND ($1::date IS NULL OR m.movement_date < $1::date)),0) AS priormov,
              COALESCE((SELECT sum(m.amount) FILTER (WHERE m.movement_type='interest') FROM property.reserve_movement m WHERE m.reserve_id=r.id AND ($1::date IS NULL OR m.movement_date >= $1::date)),0) AS int_year,
              COALESCE((SELECT sum(m.amount) FILTER (WHERE m.movement_type='transfer_to') FROM property.reserve_movement m WHERE m.reserve_id=r.id AND ($1::date IS NULL OR m.movement_date >= $1::date)),0) AS to_year,
              COALESCE((SELECT sum(m.amount) FILTER (WHERE m.movement_type='transfer_from') FROM property.reserve_movement m WHERE m.reserve_id=r.id AND ($1::date IS NULL OR m.movement_date >= $1::date)),0) AS from_year
         FROM property.reserve r ORDER BY r.reserve_type, r.name`, [start]);
    return rows.map((r) => {
      const opening = round2(num(r.openingBalance) + (start ? num(r.priormov) : 0));
      const transfersTo = round2(num(r.to_year));
      const transfersFrom = round2(num(r.from_year));
      const interest = round2(num(r.int_year));
      const closing = round2(opening + transfersTo - transfersFrom + interest);
      return { id: r.id, code: r.code, name: r.name, reserveType: r.reserveType, purpose: r.purpose, fund: r.fund, glAccountCode: r.glAccountCode, status: r.status, opening, transfersTo, transfersFrom, interest, closing };
    });
  }

  async save(council: string, user: string | null, dto: any) {
    if (!dto.name) throw new BadRequestException('Enter the reserve name');
    const rtype = dto.reserveType === 'internal' ? 'internal' : 'external';
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        await c.query(`UPDATE property.reserve SET name=$2, reserve_type=$3, purpose=$4, fund=$5, gl_account_code=$6, opening_balance=$7, status=$8 WHERE id=$1`,
          [dto.id, dto.name, rtype, dto.purpose || null, dto.fund || 'general', dto.glAccountCode || (rtype === 'internal' ? '3300' : '3200'), round2(dto.openingBalance), dto.status || 'active']);
        await this.saveLinks(c, dto.id, dto);
        return { id: dto.id };
      }
      const code = dto.code || String(dto.name).toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30);
      const ins = await c.query(
        `INSERT INTO property.reserve (code, name, reserve_type, purpose, fund, gl_account_code, opening_balance, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [code, dto.name, rtype, dto.purpose || null, dto.fund || 'general', dto.glAccountCode || (rtype === 'internal' ? '3300' : '3200'), round2(dto.openingBalance), user]);
      await this.saveLinks(c, ins.rows[0].id, dto);
      return { id: ins.rows[0].id, code };
    });
  }

  /** Transfer money to or from a reserve (a memo movement in the subsidiary
   *  register; the aggregate reserve balance is appropriated at year-end close). */
  async transfer(council: string, user: string | null, id: string, dto: { movementType: string; amount: number; reason?: string; financialYearId?: string; date?: string; postToGl?: boolean }) {
    const type = dto.movementType === 'transfer_from' ? 'transfer_from' : 'transfer_to';
    const amount = round2(dto.amount);
    if (amount <= 0) throw new BadRequestException('Enter an amount greater than zero');
    return this.tenant.withUser(council, user, async (c) => {
      const r = (await c.query(`SELECT * FROM property.reserve WHERE id=$1`, [id])).rows[0];
      if (!r) throw new NotFoundException('Reserve not found');
      if (type === 'transfer_from' && amount > (await this.balance(c, id)) + 0.001) throw new BadRequestException('A reserve cannot be drawn below nothing.');
      /* The appropriation, and for a cash-backed reserve with its own account the
         cash moved with it (WP02.17, WP02.18). */
      let journalId: string | null = null;
      if (dto.postToGl !== false) {
        const resAcct = r.gl_account_code || (r.reserve_type === 'internal' ? '3300' : '3200');
        const lines: any[] = type === 'transfer_to'
          ? [{ accountCode: '3100', debit: amount, credit: 0 }, { accountCode: resAcct, debit: 0, credit: amount }]
          : [{ accountCode: resAcct, debit: amount, credit: 0 }, { accountCode: '3100', debit: 0, credit: amount }];
        if (r.cash_backed && r.cash_account_code) lines.push(...(type === 'transfer_to'
          ? [{ accountCode: r.cash_account_code, debit: amount, credit: 0 }, { accountCode: '1100', debit: 0, credit: amount }]
          : [{ accountCode: '1100', debit: amount, credit: 0 }, { accountCode: r.cash_account_code, debit: 0, credit: amount }]));
        const jr = await this.finance.postSubledgerJournal(c, user, { date: dto.date || undefined, narration: `${type === 'transfer_to' ? 'Transfer to' : 'Transfer from'} reserve ${r.code}${dto.reason ? `: ${dto.reason}` : ''}`.slice(0, 200), source: 'reserves', fund: r.fund || 'general', lines });
        journalId = jr.id;
      }
      await c.query(`INSERT INTO property.reserve_movement (reserve_id, financial_year_id, movement_type, amount, movement_date, reason, created_by, journal_id) VALUES ($1,$2,$3,$4,COALESCE($5::date,current_date),$6,$7,$8)`,
        [id, dto.financialYearId || null, type, amount, dto.date || null, dto.reason || null, user, journalId]);
      return { id, movementType: type, amount, journalId };
    });
  }

  private async balance(c: any, id: string) {
    return Number((await c.query(
      `SELECT r.opening_balance + COALESCE((SELECT sum(CASE WHEN m.movement_type IN ('transfer_to','interest') THEN m.amount ELSE -m.amount END) FROM property.reserve_movement m WHERE m.reserve_id=r.id),0) AS b
         FROM property.reserve r WHERE r.id=$1`, [id])).rows[0]?.b || 0);
  }

  private async saveLinks(c: any, id: string, dto: any) {
    await c.query(`UPDATE property.reserve SET cash_backed=$2, cash_account_code=$3, budget_account_code=$4, ltfp_reference=$5, job_id=$6, asset_id=$7, grant_id=$8 WHERE id=$1`,
      [id, dto.cashBacked !== false, dto.cashAccountCode || null, dto.budgetAccountCode || null, dto.ltfpReference || null, dto.jobId || null, dto.assetId || null, dto.grantId || null]);
  }

  /** Move money straight from one reserve to another (WP02.17): a pair of
   *  movements with one journal, debiting the source reserve's account and
   *  crediting the destination's, and moving the cash between their accounts
   *  where they are held separately. */
  async transferBetween(council: string, user: string | null, dto: any) {
    const amount = round2(dto.amount);
    if (!dto.fromId || !dto.toId) throw new BadRequestException('Choose the reserve the money comes from and the one it goes to.');
    if (dto.fromId === dto.toId) throw new BadRequestException('The two reserves must be different.');
    if (!(amount > 0)) throw new BadRequestException('Enter an amount greater than zero');
    const reason = String(dto.reason || '').trim();
    if (!reason) throw new BadRequestException('Give the reason, usually the council resolution.');
    return this.tenant.withUser(council, user, async (c) => {
      const [a, b] = await Promise.all([dto.fromId, dto.toId].map(async (x) => (await c.query(`SELECT * FROM property.reserve WHERE id=$1 FOR UPDATE`, [x])).rows[0]));
      if (!a || !b) throw new NotFoundException('Reserve not found');
      if (amount > (await this.balance(c, a.id)) + 0.001) throw new BadRequestException(`${a.name} holds less than that.`);
      const acc = (r: any) => r.gl_account_code || (r.reserve_type === 'internal' ? '3300' : '3200');
      const lines: any[] = [{ accountCode: acc(a), debit: amount, credit: 0, narration: `From ${a.code}` }, { accountCode: acc(b), debit: 0, credit: amount, narration: `To ${b.code}` }];
      const cashA = a.cash_backed && a.cash_account_code ? a.cash_account_code : '1100', cashB = b.cash_backed && b.cash_account_code ? b.cash_account_code : '1100';
      if (cashA !== cashB) lines.push({ accountCode: cashB, debit: amount, credit: 0, narration: `Cash to ${b.code}` }, { accountCode: cashA, debit: 0, credit: amount, narration: `Cash from ${a.code}` });
      const jr = await this.finance.postSubledgerJournal(c, user, { date: dto.date || undefined, narration: `Reserve transfer ${a.code} to ${b.code}: ${reason}`.slice(0, 200), source: 'reserves', lines });
      const grp = (await c.query(`SELECT gen_random_uuid() AS g`)).rows[0].g;
      await c.query(`INSERT INTO property.reserve_movement (reserve_id, movement_type, amount, movement_date, reason, created_by, journal_id, transfer_group, counter_reserve_id) VALUES ($1,'transfer_from',$3,COALESCE($4::date,current_date),$5,$6,$7,$8,$2), ($2,'transfer_to',$3,COALESCE($4::date,current_date),$5,$6,$7,$8,$1)`,
        [a.id, b.id, amount, dto.date || null, reason, user, jr.id, grp]);
      return { from: a.code, to: b.code, amount, journalId: jr.id };
    });
  }

  /** Interest earned on a reserve's cash, allocated to it (WP02.18). */
  async allocateInterest(council: string, user: string | null, id: string, dto: any) {
    const amount = round2(dto.amount);
    if (!(amount > 0)) throw new BadRequestException('Enter the interest to allocate.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = (await c.query(`SELECT * FROM property.reserve WHERE id=$1`, [id])).rows[0];
      if (!r) throw new NotFoundException('Reserve not found');
      const jr = await this.finance.postSubledgerJournal(c, user, { date: dto.date || undefined, narration: `Interest allocated to reserve ${r.code}`, source: 'reserves', fund: r.fund || 'general',
        lines: [{ accountCode: '3100', debit: amount, credit: 0 }, { accountCode: r.gl_account_code || (r.reserve_type === 'internal' ? '3300' : '3200'), debit: 0, credit: amount }] });
      await c.query(`INSERT INTO property.reserve_movement (reserve_id, movement_type, amount, movement_date, reason, created_by, journal_id) VALUES ($1,'interest',$2,COALESCE($3::date,current_date),$4,$5,$6)`,
        [id, amount, dto.date || null, dto.reason || 'Interest earned on reserve cash', user, jr.id]);
      return { id, interest: amount, journalId: jr.id };
    });
  }

  async saveBudget(council: string, user: string | null, dto: any) {
    if (!dto.yearId || !Array.isArray(dto.lines)) throw new BadRequestException('Give the year and each reserve\'s budget.');
    return this.tenant.withUser(council, user, async (c) => {
      for (const l of dto.lines) {
        await c.query(`INSERT INTO property.reserve_budget (reserve_id, financial_year_id, transfers_to, transfers_from, interest) VALUES ($1,$2,$3,$4,$5)
                       ON CONFLICT (reserve_id, financial_year_id) DO UPDATE SET transfers_to=EXCLUDED.transfers_to, transfers_from=EXCLUDED.transfers_from, interest=EXCLUDED.interest`,
          [l.reserveId, dto.yearId, round2(l.transfersTo || 0), round2(l.transfersFrom || 0), round2(l.interest || 0)]);
      }
      return { saved: dto.lines.length };
    });
  }

  /** The WA cash-backed reserves statement for a year (WP02.18): each reserve's
   *  opening balance, transfers to and from and interest, budget against actual,
   *  the closing balance budget against actual, and last year's actual closing. */
  async statement(council: string, yearId?: string) {
    const [fy] = yearId ? await this.tenant.query<any>(council, `SELECT id, code, start_date FROM property.financial_year WHERE id=$1`, [yearId]) : await this.tenant.query<any>(council, `SELECT id, code, start_date FROM property.financial_year WHERE is_current LIMIT 1`);
    if (!fy) throw new BadRequestException('There is no such financial year.');
    const [prior] = await this.tenant.query<any>(council, `SELECT id, code FROM property.financial_year WHERE end_date < $1::date ORDER BY end_date DESC LIMIT 1`, [fy.start_date]);
    const cur = await this.list(council, fy.id);
    const budgets = await this.tenant.query<any>(council, `SELECT reserve_id, transfers_to, transfers_from, interest FROM property.reserve_budget WHERE financial_year_id=$1`, [fy.id]);
    const links = await this.tenant.query<any>(council, `SELECT r.id, r.cash_backed, r.purpose, r.ltfp_reference, j.job_number, a.asset_number, g.reference AS grant_ref FROM property.reserve r LEFT JOIN property.job j ON j.id=r.job_id LEFT JOIN property.asset a ON a.id=r.asset_id LEFT JOIN property.grant_award g ON g.id=r.grant_id`);
    const rows = cur.map((r) => {
      const b = budgets.find((x) => x.reserve_id === r.id) || { transfers_to: 0, transfers_from: 0, interest: 0 };
      const l = links.find((x) => x.id === r.id) || {};
      const priorClosing = r.opening;
      return {
        code: r.code, name: r.name, reserveType: r.reserveType, cashBacked: l.cash_backed !== false, purpose: r.purpose,
        links: [l.ltfp_reference && `LTFP ${l.ltfp_reference}`, l.job_number && `Project ${l.job_number}`, l.asset_number && `Asset ${l.asset_number}`, l.grant_ref && `Grant ${l.grant_ref}`].filter(Boolean).join(', '),
        opening: r.opening,
        budgetTo: round2(b.transfers_to), actualTo: r.transfersTo, budgetFrom: round2(b.transfers_from), actualFrom: r.transfersFrom, budgetInterest: round2(b.interest), actualInterest: r.interest,
        budgetClosing: round2(r.opening + num(b.transfers_to) - num(b.transfers_from) + num(b.interest)), actualClosing: r.closing, priorYearClosing: priorClosing,
      };
    });
    const sum = (k: string) => round2(rows.reduce((t, r: any) => t + num(r[k]), 0));
    return { year: fy.code, priorYear: prior?.code || null, rows, totals: { opening: sum('opening'), budgetTo: sum('budgetTo'), actualTo: sum('actualTo'), budgetFrom: sum('budgetFrom'), actualFrom: sum('actualFrom'), budgetInterest: sum('budgetInterest'), actualInterest: sum('actualInterest'), budgetClosing: sum('budgetClosing'), actualClosing: sum('actualClosing') } };
  }

  async statementXlsx(council: string, yearId?: string) {
    const s = await this.statement(council, yearId);
    const cols = ['Reserve', 'Purpose', 'Links', 'Opening', 'Budget transfers to', 'Actual transfers to', 'Budget transfers from', 'Actual transfers from', 'Budget interest', 'Actual interest', 'Budget closing', 'Actual closing', `Prior year closing (${s.priorYear || 'n/a'})`];
    return buildXlsx([{ name: `Reserves ${s.year}`.replace('/', '-'), columns: cols.map((header) => ({ header })),
      rows: [...s.rows.map((r) => [`${r.code} ${r.name}`, r.purpose, r.links, r.opening, r.budgetTo, r.actualTo, r.budgetFrom, r.actualFrom, r.budgetInterest, r.actualInterest, r.budgetClosing, r.actualClosing, r.priorYearClosing]),
        [], ['Total', null, null, s.totals.opening, s.totals.budgetTo, s.totals.actualTo, s.totals.budgetFrom, s.totals.actualFrom, s.totals.budgetInterest, s.totals.actualInterest, s.totals.budgetClosing, s.totals.actualClosing, null]] }]);
  }

  /** Reconcile the register to the GL control accounts (3200 external / 3300
   *  internal): the sum of each type's closing balances should equal the control. */
  async reconciliation(council: string, yearId?: string) {
    const reserves = await this.list(council, yearId);
    const extClosing = round2(reserves.filter((r) => r.reserveType === 'external').reduce((s, r) => s + r.closing, 0));
    const intClosing = round2(reserves.filter((r) => r.reserveType === 'internal').reduce((s, r) => s + r.closing, 0));
    const glBal = async (code: string) => round2(Number((await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(e.credit - e.debit),0) AS v FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id JOIN property.gl_journal j ON j.id=e.journal_id WHERE a.code=$1 AND j.status<>'draft'`, [code]))[0]?.v || 0));
    const gl3200 = await glBal('3200'), gl3300 = await glBal('3300');
    return {
      external: { registerClosing: extClosing, glControl: gl3200, difference: round2(extClosing - gl3200), reconciled: Math.abs(extClosing - gl3200) < 0.01 },
      internal: { registerClosing: intClosing, glControl: gl3300, difference: round2(intClosing - gl3300), reconciled: Math.abs(intClosing - gl3300) < 0.01 },
      totalRestricted: round2(extClosing + intClosing),
    };
  }
}
