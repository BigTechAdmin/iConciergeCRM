import { resolveAccountString } from '../finance/account-string';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { FinanceService } from '../finance/finance.service';
import { splitCsv } from '../finance/statement-parsers';
import { PayrollService } from './payroll.service';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * BACK PAY, CORRECTING JOURNALS, THE WAGES ACCRUAL AND COSTING BY
 * CLASSIFICATION (M11 WP08.05, WP08.07, WP08.36, WP08.37; migration 0387)
 * ========================================================================== */
const D = /^\d{4}-\d{2}-\d{2}$/;
const LIVE = `pr.status IN ('approved','paid')`;
const days = (a: string, b: string) => Math.round((new Date(b + 'T00:00:00Z').getTime() - new Date(a + 'T00:00:00Z').getTime()) / 86400000);
const nextDay = (d: string) => new Date(new Date(d + 'T00:00:00Z').getTime() + 86400000).toISOString().slice(0, 10);

@Injectable()
export class PayrollAdjustmentsService {
  constructor(private readonly tenant: TenantService, private readonly finance: FinanceService, private readonly payroll: PayrollService) {}

  /* ---- WP08.05: back pay -------------------------------------------------------------- */
  /** A pay increase of `increasePct` backdated to `effectiveFrom`, applied to
   *  the ordinary earnings (salary, hours, overtime, penalties and paid leave,
   *  not allowances) on every approved payslip since. Without `commit` it is a
   *  preview; with it, each employee's back pay is held as an adjustment for
   *  their next pay run. */
  async backPay(council: string, user: string | null, dto: any) {
    if (!D.test(dto.effectiveFrom || '')) throw new BadRequestException('Give the date the increase took effect.');
    const pct = Number(dto.increasePct);
    if (!(pct > 0 && pct <= 50)) throw new BadRequestException('Give the increase as a percentage, more than 0 and at most 50.');
    const ids: string[] | null = Array.isArray(dto.employeeIds) && dto.employeeIds.length ? dto.employeeIds : null;
    if (!ids && !dto.payGroupId) throw new BadRequestException('Choose the employees or the pay group the increase applies to.');
    const rows = await this.tenant.query<any>(council,
      `SELECT ps.employee_id AS "employeeId", e.employee_number AS "employeeNumber", e.first_name || ' ' || e.last_name AS name, pr.reference, pr.period_end::text AS "periodEnd",
              COALESCE(sum(pl.amount),0) AS base
         FROM property.payslip ps JOIN property.pay_run pr ON pr.id=ps.pay_run_id JOIN property.employee e ON e.id=ps.employee_id
         JOIN property.payslip_line pl ON pl.payslip_id=ps.id AND pl.category='earning' AND pl.description NOT ILIKE '%allowance%' AND COALESCE(pl.detail,'') <> 'back pay'
        WHERE ${LIVE} AND pr.period_end >= $1 AND ($2::uuid[] IS NULL OR ps.employee_id = ANY($2::uuid[])) AND ($3::uuid IS NULL OR e.pay_group_id = $3::uuid)
        GROUP BY ps.employee_id, e.employee_number, e.first_name, e.last_name, pr.reference, pr.period_end ORDER BY e.employee_number, pr.period_end`,
      [dto.effectiveFrom, ids, dto.payGroupId || null]);
    const byEmp = new Map<string, any>();
    for (const r of rows) {
      const cur = byEmp.get(r.employeeId) || { employeeId: r.employeeId, employeeNumber: r.employeeNumber, name: r.name, runs: [] as any[], amount: 0 };
      const amt = r2(Number(r.base) * pct / 100);
      cur.runs.push({ reference: r.reference, periodEnd: r.periodEnd, paid: r2(r.base), backPay: amt });
      cur.amount = r2(cur.amount + amt);
      byEmp.set(r.employeeId, cur);
    }
    const employees = [...byEmp.values()].filter((e) => e.amount > 0);
    const result: any = { effectiveFrom: dto.effectiveFrom, increasePct: pct, employees, total: r2(employees.reduce((t, e) => t + e.amount, 0)) };
    if (!dto.commit) return result;
    if (!employees.length) throw new BadRequestException('There are no approved payslips since that date to back pay.');
    return this.tenant.withUser(council, user, async (c) => {
      const dup = (await c.query(`SELECT e.first_name || ' ' || e.last_name AS name FROM property.pay_adjustment a JOIN property.employee e ON e.id=a.employee_id
                                   WHERE a.status='pending' AND a.effective_from=$1 AND a.employee_id = ANY($2::uuid[])`, [dto.effectiveFrom, employees.map((e) => e.employeeId)])).rows;
      if (dup.length) throw new BadRequestException(`Back pay from ${dto.effectiveFrom} is already waiting for ${dup.map((d: any) => d.name).join(', ')}.`);
      for (const e of employees) {
        e.adjustmentId = (await c.query(`INSERT INTO property.pay_adjustment (employee_id, description, amount, effective_from, increase_pct, breakdown, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
          [e.employeeId, `Back pay from ${dto.effectiveFrom} (${pct}%)`, e.amount, dto.effectiveFrom, pct, JSON.stringify(e.runs), user])).rows[0].id;
      }
      return { ...result, committed: true };
    });
  }
  adjustments(council: string, status?: string) {
    return this.tenant.query(council,
      `SELECT a.id, a.employee_id AS "employeeId", e.employee_number AS "employeeNumber", e.first_name || ' ' || e.last_name AS name, a.description, a.amount, a.effective_from::text AS "effectiveFrom",
              a.status, pr.reference AS "paidIn", a.breakdown, a.created_at AS "createdAt"
         FROM property.pay_adjustment a JOIN property.employee e ON e.id=a.employee_id LEFT JOIN property.pay_run pr ON pr.id=a.pay_run_id
        WHERE ($1::text IS NULL OR a.status=$1) ORDER BY a.created_at DESC`, [status || null]);
  }
  async cancelAdjustment(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.pay_adjustment SET status='cancelled' WHERE id=$1 AND status='pending' RETURNING id`, [id]);
      if (!r.rowCount) throw new BadRequestException('Only back pay that has not been paid can be cancelled.');
      return { id, status: 'cancelled' };
    });
  }

  /* ---- WP08.36: a correcting journal from the affected pay runs --------------------- */
  /** Moves an employee's gross and employer super, for every approved payslip
   *  in the span not already costed there, to the right cost centre and job. */
  async correction(council: string, user: string | null, dto: any) {
    if (!dto.employeeId) throw new BadRequestException('Choose the employee.');
    if (!D.test(dto.from || '') || !D.test(dto.to || '') || dto.to < dto.from) throw new BadRequestException('Give the span of pay runs, from and to.');
    /* Build 52: the destination may be the four-part account number, its project
       and sub project optional, the same as a requisition line. */
    let cc = String(dto.costCentreCode || '').trim() || null; const job = dto.jobId || null;
    let toProject: string | null = null, toSub: string | null = null;
    if (String(dto.accountString || '').trim()) {
      const r = await this.tenant.withUser(council, user, async (c) => { try { return await resolveAccountString(c, dto.accountString); } catch (e: any) { throw new BadRequestException(e.message); } });
      cc = (await this.tenant.query<any>(council, `SELECT code FROM property.gl_cost_centre WHERE id=$1`, [r.costCentreId]))[0]?.code || null;
      toProject = r.projectId; toSub = r.subProjectId;
    }
    if (!cc && !job) throw new BadRequestException('Give the cost centre or job the wages belong to.');
    if (cc && !(await this.tenant.query(council, `SELECT 1 FROM property.gl_cost_centre WHERE code=$1 OR legacy_code=$1 ORDER BY (code=$1) DESC LIMIT 1`, [cc])).length) throw new BadRequestException(`There is no cost centre ${cc}.`);
    if (job && !(await this.tenant.query(council, `SELECT 1 FROM property.job WHERE id=$1`, [job])).length) throw new BadRequestException('There is no such job.');
    const slips = await this.tenant.query<any>(council,
      `SELECT ps.id, pr.reference, pr.period_end::text AS "periodEnd", ps.gross, ps.super_amount AS super, ps.cost_centre_code AS "fromCostCentre", ps.job_id AS "fromJob",
              ps.project_id AS "fromProject", ps.sub_project_id AS "fromSub"
         FROM property.payslip ps JOIN property.pay_run pr ON pr.id=ps.pay_run_id
        WHERE ${LIVE} AND ps.employee_id=$1 AND pr.period_end BETWEEN $2 AND $3
          AND (ps.cost_centre_code IS DISTINCT FROM $4 OR ps.job_id IS DISTINCT FROM $5::uuid OR ps.project_id IS DISTINCT FROM $6::uuid OR ps.sub_project_id IS DISTINCT FROM $7::uuid) ORDER BY pr.period_end`, [dto.employeeId, dto.from, dto.to, cc, job, toProject, toSub]);
    const gross = r2(slips.reduce((t, s) => t + Number(s.gross), 0)), sup = r2(slips.reduce((t, s) => t + Number(s.super), 0));
    const result: any = { runs: slips.map((s) => ({ reference: s.reference, periodEnd: s.periodEnd, gross: r2(s.gross), super: r2(s.super), fromCostCentre: s.fromCostCentre, fromJob: s.fromJob })), gross, super: sup, toCostCentre: cc, toJob: job };
    if (!dto.post) return result;
    if (!slips.length) throw new BadRequestException('Every payslip in that span is already costed there.');
    const reason = String(dto.reason || '').trim();
    if (!reason) throw new BadRequestException('Say why the wages are being moved.');
    return this.tenant.withUser(council, user, async (c) => {
      const lines: any[] = [];
      for (const s of slips) {
        const to = { costCentreCode: cc, jobId: job, projectId: toProject, subProjectId: toSub };
        const from = { costCentreCode: s.fromCostCentre, jobId: s.fromJob, projectId: s.fromProject || null, subProjectId: s.fromSub || null };
        lines.push({ accountCode: '5300', debit: r2(s.gross), credit: 0, narration: `Wages ${s.reference} moved in`, ...to });
        lines.push({ accountCode: '5300', debit: 0, credit: r2(s.gross), narration: `Wages ${s.reference} moved out`, ...from });
        if (Number(s.super) > 0) {
          lines.push({ accountCode: '5310', debit: r2(s.super), credit: 0, narration: `Super ${s.reference} moved in`, ...to });
          lines.push({ accountCode: '5310', debit: 0, credit: r2(s.super), narration: `Super ${s.reference} moved out`, ...from });
        }
      }
      const j = await this.finance.postSubledgerJournal(c, user, { date: dto.postDate && D.test(dto.postDate) ? dto.postDate : new Date().toISOString().slice(0, 10), narration: `Payroll costing correction: ${reason}`, source: 'payroll', lines });
      await c.query(`UPDATE property.payslip SET cost_centre_code=$2, job_id=$3, project_id=$4, sub_project_id=$5 WHERE id = ANY($1::uuid[])`, [slips.map((s) => s.id), cc, job, toProject, toSub]);
      await c.query(`INSERT INTO property.payroll_journal (kind, employee_id, period_from, period_to, amount, detail, journal_id, journal_number, reason, posted_by) VALUES ('correction',$1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [dto.employeeId, dto.from, dto.to, r2(gross + sup), JSON.stringify(result), j?.id || null, j?.journalNumber || null, reason, user]);
      return { ...result, journalNumber: j?.journalNumber || null };
    });
  }

  /* ---- WP08.07: the month-end wages accrual ----------------------------------------- */
  /** For each pay group, the days from the last approved run's period end to
   *  month end, at that run's daily gross and super, accrued to 2530 and
   *  reversed on the first of the next month. */
  async accrual(council: string, user: string | null, dto: any) {
    if (!D.test(dto.monthEnd || '')) throw new BadRequestException('Give the month end.');
    const groups = await this.tenant.query<any>(council,
      `SELECT DISTINCT ON (COALESCE(pr.pay_group_id::text,'')) pr.pay_group_id AS "payGroupId", COALESCE(g.name,'All staff') AS "payGroup", pr.reference, pr.period_start::text AS ps, pr.period_end::text AS pe,
              (SELECT COALESCE(sum(gross),0) FROM property.payslip WHERE pay_run_id=pr.id) AS gross, (SELECT COALESCE(sum(super_amount),0) FROM property.payslip WHERE pay_run_id=pr.id) AS super
         FROM property.pay_run pr LEFT JOIN property.pay_group g ON g.id=pr.pay_group_id
        WHERE ${LIVE} AND pr.period_end <= $1 ORDER BY COALESCE(pr.pay_group_id::text,''), pr.period_end DESC`, [dto.monthEnd]);
    const rows = groups.map((g) => {
      const runDays = days(g.ps, g.pe) + 1, unpaid = Math.max(0, days(g.pe, dto.monthEnd));
      return { payGroup: g.payGroup, lastRun: g.reference, lastPeriodEnd: g.pe, unpaidDays: unpaid, gross: r2(Number(g.gross) / runDays * unpaid), super: r2(Number(g.super) / runDays * unpaid) };
    }).filter((r) => r.unpaidDays > 0);
    const gross = r2(rows.reduce((t, r) => t + r.gross, 0)), sup = r2(rows.reduce((t, r) => t + r.super, 0));
    const result: any = { monthEnd: dto.monthEnd, reversesOn: nextDay(dto.monthEnd), groups: rows, gross, super: sup, total: r2(gross + sup) };
    if (!dto.post) return result;
    if (!(result.total > 0)) throw new BadRequestException('There are no unpaid days to accrue at that month end.');
    return this.tenant.withUser(council, user, async (c) => {
      if ((await c.query(`SELECT 1 FROM property.payroll_journal WHERE kind='accrual' AND period_to=$1`, [dto.monthEnd])).rowCount) throw new BadRequestException(`Wages are already accrued at ${dto.monthEnd}.`);
      const lines = (rev: boolean) => {
        const l: any[] = [];
        const add = (code: string, amt: number, narration: string) => { if (amt > 0) l.push({ accountCode: code, debit: rev ? 0 : amt, credit: rev ? amt : 0, narration }); };
        add('5300', gross, 'Wages earned, not yet paid'); add('5310', sup, 'Employer super on accrued wages');
        l.push({ accountCode: '2530', debit: rev ? result.total : 0, credit: rev ? 0 : result.total, narration: 'Accrued wages' });
        return l;
      };
      const j = await this.finance.postSubledgerJournal(c, user, { date: dto.monthEnd, narration: `Wages accrual at ${dto.monthEnd}`, source: 'payroll', lines: lines(false) });
      const rv = await this.finance.postSubledgerJournal(c, user, { date: result.reversesOn, narration: `Reversal of wages accrual at ${dto.monthEnd}`, source: 'payroll', lines: lines(true) });
      await c.query(`INSERT INTO property.payroll_journal (kind, period_to, amount, detail, journal_id, journal_number, posted_by) VALUES ('accrual',$1,$2,$3,$4,$5,$6)`, [dto.monthEnd, result.total, JSON.stringify(result), j?.id || null, j?.journalNumber || null, user]);
      await c.query(`INSERT INTO property.payroll_journal (kind, period_to, amount, detail, journal_id, journal_number, posted_by) VALUES ('accrual_reversal',$1,$2,$3,$4,$5,$6)`, [result.reversesOn, result.total, JSON.stringify({ reverses: j?.journalNumber }), rv?.id || null, rv?.journalNumber || null, user]);
      return { ...result, journalNumber: j?.journalNumber || null, reversalNumber: rv?.journalNumber || null };
    });
  }
  journals(council: string) {
    return this.tenant.query(council,
      `SELECT pj.id, pj.kind, e.first_name || ' ' || e.last_name AS employee, pj.period_from::text AS "periodFrom", pj.period_to::text AS "periodTo", pj.amount, pj.journal_number AS "journalNumber", pj.reason,
              u.display_name AS "postedBy", pj.posted_at AS "postedAt"
         FROM property.payroll_journal pj LEFT JOIN property.employee e ON e.id=pj.employee_id LEFT JOIN platform.app_user u ON u.id=pj.posted_by ORDER BY pj.posted_at DESC`);
  }

  /* ---- WP08.37: costing by award and classification ---------------------------------- */
  async costingByClassification(council: string, q: any) {
    const from = D.test(q.from || '') ? q.from : '1900-01-01', to = D.test(q.to || '') ? q.to : '2999-12-31';
    const rows = await this.tenant.query<any>(council,
      `SELECT pr.award, COALESCE(p.grade,'No grade') AS grade, p.step, count(DISTINCT ps.employee_id)::int AS employees, count(*)::int AS payslips,
              COALESCE(sum(ps.gross),0) AS gross, COALESCE(sum(ps.super_amount),0) AS super,
              COALESCE(sum((SELECT sum(pl.hours) FROM property.payslip_line pl WHERE pl.payslip_id=ps.id AND pl.category='earning')),0) AS hours
         FROM property.payslip ps JOIN property.pay_run pr ON pr.id=ps.pay_run_id JOIN property.employee e ON e.id=ps.employee_id LEFT JOIN property.position p ON p.id=e.position_id
        WHERE ${LIVE} AND pr.period_end BETWEEN $1 AND $2
        GROUP BY pr.award, p.grade, p.step ORDER BY pr.award, p.grade NULLS LAST, p.step NULLS LAST`, [from, to]);
    const out = rows.map((r) => ({ award: r.award, grade: r.grade, step: r.step, employees: r.employees, payslips: r.payslips, hours: r2(r.hours), gross: r2(r.gross), super: r2(r.super), cost: r2(Number(r.gross) + Number(r.super)) }));
    return { rows: out, totals: { gross: r2(out.reduce((t, r) => t + r.gross, 0)), super: r2(out.reduce((t, r) => t + r.super, 0)), cost: r2(out.reduce((t, r) => t + r.cost, 0)) } };
  }

  /* ---- WP08.09: the yearly ATO update --------------------------------------------- */
  taxTables(council: string) {
    return this.tenant.query(council,
      `SELECT effective_from::text AS "effectiveFrom", count(DISTINCT scale)::int AS scales, count(*)::int AS brackets, max(updated_at) AS "loadedAt"
         FROM property.payg_coefficient GROUP BY effective_from ORDER BY effective_from DESC`);
  }
  /** Loads the ATO Schedule 1 coefficients for a new financial year (scale,
   *  bracket, weekly earnings less than, a, b) and, if given, the super
   *  guarantee rate from the same date. The award rules are dated as a set,
   *  so the rate is written into a copy of the set in force, not on its own. */
  async loadTaxTables(council: string, user: string | null, dto: any) {
    if (!D.test(dto.effectiveFrom || '')) throw new BadRequestException('Give the date the tables apply from, usually 1 July.');
    const lines = String(dto.csv || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
    const head = lines.length ? splitCsv(lines[0]).map((h) => h.trim().toLowerCase().replace(/[^a-z]+/g, '_').replace(/^_|_$/g, '')) : [];
    const col = (names: string[]) => head.findIndex((h) => names.includes(h));
    const ix = { scale: col(['scale']), bracket: col(['bracket']), lt: col(['earnings_lt', 'earnings_less_than', 'weekly_earnings_less_than', 'less_than']), a: col(['a', 'coeff_a']), b: col(['b', 'coeff_b']) };
    if (Object.values(ix).some((v) => v < 0)) throw new BadRequestException('The file needs the columns Scale, Bracket, Earnings less than, A and B.');
    const rows = lines.slice(1).map((l) => { const c = splitCsv(l); return { scale: Number(c[ix.scale]), bracket: Number(c[ix.bracket]), lt: Number(c[ix.lt]), a: Number(c[ix.a]), b: Number(c[ix.b]) }; });
    const bad = rows.findIndex((r) => ![1, 2, 3, 5, 6].includes(r.scale) || !(r.bracket >= 1) || !(r.lt > 0) || !Number.isFinite(r.a) || !Number.isFinite(r.b));
    if (bad >= 0) throw new BadRequestException(`Line ${bad + 2} is not a valid bracket.`);
    const byScale = new Map<number, any[]>();
    for (const r of rows) { if (!byScale.has(r.scale)) byScale.set(r.scale, []); byScale.get(r.scale)!.push(r); }
    if (!byScale.has(2)) throw new BadRequestException('Scale 2, the tax-free threshold scale, must be in the file.');
    for (const [sc, rs] of byScale) {
      rs.sort((x, y) => x.bracket - y.bracket);
      for (let k = 1; k < rs.length; k++) if (rs[k].lt <= rs[k - 1].lt) throw new BadRequestException(`Scale ${sc}: each bracket must start above the one before.`);
    }
    const sg = dto.superGuarantee != null && dto.superGuarantee !== '' ? Number(dto.superGuarantee) : null;
    if (sg != null && !(sg > 0 && sg < 0.3)) throw new BadRequestException('Give the super guarantee as a fraction, for example 0.12.');
    return this.tenant.withUser(council, user, async (c) => {
      const exists = Number((await c.query(`SELECT count(*) AS n FROM property.payg_coefficient WHERE effective_from=$1`, [dto.effectiveFrom])).rows[0].n);
      if (exists && !dto.replace) throw new BadRequestException(`Tables from ${dto.effectiveFrom} are already loaded. Tick replace to load over them.`);
      await c.query(`DELETE FROM property.payg_coefficient WHERE effective_from=$1`, [dto.effectiveFrom]);
      for (const r of rows) await c.query(`INSERT INTO property.payg_coefficient (effective_from, scale, bracket, earnings_lt, coeff_a, coeff_b, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [dto.effectiveFrom, r.scale, r.bracket, r.lt, r.a, r.b, user]);
      if (sg != null) {
        const have = Number((await c.query(`SELECT count(*) AS n FROM property.award_rule WHERE effective_from=$1`, [dto.effectiveFrom])).rows[0].n);
        if (!have) {
          await c.query(`INSERT INTO property.award_rule (award, effective_from, code, label, kind, value, clause, note, sort_order, created_by)
                         SELECT award, $1, code, label, kind, value, clause, note, sort_order, $2 FROM property.award_rule
                          WHERE effective_from = (SELECT max(effective_from) FROM property.award_rule WHERE effective_from <= $1)`, [dto.effectiveFrom, user]);
        }
        const up = await c.query(`UPDATE property.award_rule SET value=$2 WHERE effective_from=$1 AND code='super_guarantee'`, [dto.effectiveFrom, sg]);
        if (!up.rowCount) await c.query(`INSERT INTO property.award_rule (effective_from, code, label, kind, value, clause, created_by) VALUES ($1,'super_guarantee','Superannuation guarantee','rate',$2,'Superannuation Guarantee (Administration) Act 1992',$3)`, [dto.effectiveFrom, sg, user]);
      }
      return { effectiveFrom: dto.effectiveFrom, scales: byScale.size, brackets: rows.length, superGuarantee: sg };
    });
  }

  /* ---- WF-F6: recalculating prior periods after a rule or rate change -------------- */
  /** Every approved run whose period ends in the span is worked out again under
   *  the approved rules for its dates and the timesheets as they now stand.
   *  A difference per employee is held as an adjustment for their next run. */
  async recalculate(council: string, user: string | null, dto: any) {
    if (!D.test(dto.from || '') || !D.test(dto.to || '') || dto.to < dto.from) throw new BadRequestException('Give the span of pay runs, from and to.');
    const runs = await this.tenant.query<any>(council,
      `SELECT pr.id FROM property.pay_run pr WHERE ${LIVE} AND pr.period_end BETWEEN $1 AND $2 AND ($3::uuid IS NULL OR pr.pay_group_id=$3::uuid) ORDER BY pr.period_end`, [dto.from, dto.to, dto.payGroupId || null]);
    const rows: any[] = [];
    for (const r of runs) rows.push(...(await this.payroll.recalcRun(council, r.id)).filter((x: any) => Math.abs(x.difference) >= 0.01));
    const byEmp = new Map<string, any>();
    for (const x of rows) { const e = byEmp.get(x.employeeId) || { employeeId: x.employeeId, name: x.name, runs: [] as any[], amount: 0 }; e.runs.push({ reference: x.run, paid: x.paid, now: x.now, difference: x.difference }); e.amount = r2(e.amount + x.difference); byEmp.set(x.employeeId, e); }
    const employees = [...byEmp.values()];
    const result: any = { from: dto.from, to: dto.to, runs: runs.length, employees, total: r2(employees.reduce((t, e) => t + e.amount, 0)) };
    if (!dto.commit) return result;
    const owing = employees.filter((e) => e.amount > 0);
    if (!owing.length) throw new BadRequestException('Nobody is owed anything on recalculation.');
    return this.tenant.withUser(council, user, async (c) => {
      for (const e of owing) {
        e.adjustmentId = (await c.query(`INSERT INTO property.pay_adjustment (employee_id, description, amount, effective_from, breakdown, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
          [e.employeeId, `Recalculated pay ${dto.from} to ${dto.to}`, e.amount, dto.from, JSON.stringify(e.runs), user])).rows[0].id;
      }
      const over = employees.filter((e) => e.amount < 0).map((e) => ({ name: e.name, amount: e.amount }));
      return { ...result, committed: true, overpaid: over, note: over.length ? 'Overpayments are listed for the council to recover under its own policy; nothing is deducted automatically.' : undefined };
    });
  }
}
