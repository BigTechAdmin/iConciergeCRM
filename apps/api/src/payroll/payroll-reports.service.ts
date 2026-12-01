import { resolveAccountString } from '../finance/account-string';
import { resolveTracking, saveTracking, trackingOf } from '../finance/tracking';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { EmailService } from '../email/email.service';

import { round2 } from '../common/money';
/* =============================================================================
 * PAYROLL: PAY GROUPS, EMPLOYEE FIELDS, FILES, ELECTED MEMBERS AND REPORTS
 * (M11; migration 0384)
 *
 * Every report reads APPROVED pay runs (approved or paid), by the run's period
 * end, so a draft never appears in a figure somebody reconciles.
 * ========================================================================== */
const D = /^\d{4}-\d{2}-\d{2}$/;
const fyStart = () => { const n = new Date(); return `${n.getUTCMonth() >= 6 ? n.getUTCFullYear() : n.getUTCFullYear() - 1}-07-01`; };
const today = () => new Date().toISOString().slice(0, 10);
const span = (q: any) => ({ from: D.test(q.from || '') ? q.from : fyStart(), to: D.test(q.to || '') ? q.to : today() });
const LIVE = `pr.status IN ('approved','paid')`;
const csvCell = (v: any) => { const s = v == null ? '' : String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

@Injectable()
export class PayrollReportsService {
  constructor(private readonly tenant: TenantService, private readonly email: EmailService) {}

  /* ---- Pay groups (WP08.01) -------------------------------------------------------- */
  groups(council: string) {
    return this.tenant.query(council,
      `SELECT g.id, g.code, g.name, g.frequency, g.is_active AS "isActive", (SELECT count(*)::int FROM property.employee e WHERE e.pay_group_id=g.id AND e.status <> 'terminated') AS employees
         FROM property.pay_group g ORDER BY g.name`);
  }
  async saveGroup(council: string, user: string | null, dto: any) {
    const code = String(dto.code || '').trim().toUpperCase(), name = String(dto.name || '').trim();
    if (!code || !name) throw new BadRequestException('A pay group needs a code and a name.');
    if (!['weekly', 'fortnightly', 'monthly'].includes(dto.frequency)) throw new BadRequestException('A pay group is paid weekly, fortnightly or monthly.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = dto.id
        ? await c.query(`UPDATE property.pay_group SET code=$2, name=$3, frequency=$4, is_active=$5 WHERE id=$1 RETURNING id`, [dto.id, code, name, dto.frequency, dto.isActive !== false])
        : await c.query(`INSERT INTO property.pay_group (code, name, frequency) VALUES ($1,$2,$3) ON CONFLICT (code) DO NOTHING RETURNING id`, [code, name, dto.frequency]);
      if (!r.rowCount) throw new BadRequestException('That pay group could not be saved; the code may already be used.');
      return { id: r.rows[0].id };
    });
  }

  /** The reporting fields on an employee record (WP08.21, WP08.23, WP08.28 to .30). */
  async saveEmployeeDetails(council: string, user: string | null, employeeId: string, dto: any) {
    const g = dto.gender ?? undefined, t = dto.employmentType ?? undefined;
    if (g !== undefined && g !== null && !['female', 'male', 'non_binary', 'not_stated'].includes(g)) throw new BadRequestException('Gender is female, male, non-binary or not stated.');
    if (t !== undefined && t !== null && !['full_time', 'part_time', 'casual', 'fixed_term', 'trainee'].includes(t)) throw new BadRequestException('Employment type is full time, part time, casual, fixed term or trainee.');
    for (const k of ['dateOfBirth', 'lgCommencementDate']) if (dto[k] && !D.test(dto[k])) throw new BadRequestException('Dates are written YYYY-MM-DD.');
    if (dto.dateOfBirth && dto.dateOfBirth > today()) throw new BadRequestException('A date of birth is in the past.');
    if (dto.homeState && !['NSW', 'VIC', 'QLD', 'SA', 'WA', 'TAS', 'NT', 'ACT', 'OTH'].includes(String(dto.homeState).toUpperCase())) throw new BadRequestException('The state is NSW, VIC, QLD, SA, WA, TAS, NT or ACT.');
    if (dto.homeState) dto.homeState = String(dto.homeState).toUpperCase();
    if (dto.homePostcode && !/^\d{4}$/.test(String(dto.homePostcode))) throw new BadRequestException('A postcode is four digits.');
    return this.tenant.withUser(council, user, async (c) => {
      const has = (k: string) => Object.prototype.hasOwnProperty.call(dto, k);
      const sets: string[] = []; const vals: any[] = [employeeId];
      const put = (col: string, v: any) => { vals.push(v); sets.push(`${col}=$${vals.length}`); };
      for (const [k, col] of [['payGroupId', 'pay_group_id'], ['gender', 'gender'], ['dateOfBirth', 'date_of_birth'], ['lgCommencementDate', 'lg_commencement_date'], ['employmentType', 'employment_type'], ['workLocation', 'work_location'], ['costCentreCode', 'cost_centre_code'], ['jobId', 'job_id'],
        ['homeAddressLine1', 'home_address_line1'], ['homeAddressLine2', 'home_address_line2'], ['homeSuburb', 'home_suburb'], ['homeState', 'home_state'], ['homePostcode', 'home_postcode']]) if (has(k)) put(col, dto[k] || null);
      if (has('isKmp')) put('is_kmp', !!dto.isKmp);
      if (!sets.length) throw new BadRequestException('Nothing to save.');
      const r = await c.query(`UPDATE property.employee SET ${sets.join(', ')} WHERE id=$1 RETURNING id`, vals);
      if (!r.rowCount) throw new NotFoundException('There is no such employee.');
      return { id: employeeId };
    });
  }

  /* ---- Build 52 (Changes v15): wages costed by the four-part account number ---------------
     An employee's wages go to a cost centre and natural account (5300 when the
     account is left blank), and optionally a project and sub project, the same
     way a requisition line is coded; or are split by percentage across several,
     each with its own tracking tags. */
  async costing(council: string, employeeId: string) {
    const [e] = await this.tenant.query<any>(council,
      `SELECT e.id, e.cost_centre_code AS "costCentreCode", cc.id AS "costCentreId", a.code AS "accountCode", e.costing_project_id AS "projectId", e.costing_sub_project_id AS "subProjectId",
              CASE WHEN cc.id IS NOT NULL THEN property.gl_account_string(cc.id, COALESCE(e.costing_account_id, (SELECT id FROM property.gl_account WHERE code='5300')), e.costing_project_id, e.costing_sub_project_id) END AS "accountString"
         FROM property.employee e LEFT JOIN property.gl_cost_centre cc ON cc.code=e.cost_centre_code LEFT JOIN property.gl_account a ON a.id=e.costing_account_id WHERE e.id=$1`, [employeeId]);
    if (!e) throw new NotFoundException('There is no such employee.');
    const splits = await this.tenant.query<any>(council,
      `SELECT s.id, s.percent, property.gl_account_string(s.cost_centre_id, COALESCE(s.account_id, (SELECT id FROM property.gl_account WHERE code='5300')), s.project_id, s.sub_project_id) AS "accountString"
         FROM property.employee_cost_split s WHERE s.employee_id=$1 ORDER BY s.sort_order, s.created_at`, [employeeId]);
    const tg = await this.tenant.withUser(council, null, (c) => trackingOf(c, 'PAYROLL', [employeeId, ...splits.map((x) => x.id)]));
    return { ...e, tracking: tg.get(employeeId) || {}, splits: splits.map((x) => ({ ...x, percent: Number(x.percent), tracking: tg.get(x.id) || {} })) };
  }
  async saveCosting(council: string, user: string | null, employeeId: string, dto: any) {
    await this.tenant.withUser(council, user, async (c) => {
      const emp = (await c.query(`SELECT id FROM property.employee WHERE id=$1`, [employeeId])).rows[0];
      if (!emp) throw new NotFoundException('There is no such employee.');
      if (dto.accountString !== undefined) {
        if (!String(dto.accountString || '').trim()) {
          await c.query(`UPDATE property.employee SET cost_centre_code=NULL, costing_account_id=NULL, costing_project_id=NULL, costing_sub_project_id=NULL WHERE id=$1`, [employeeId]);
        } else {
          let r: any; try { r = await resolveAccountString(c, dto.accountString); } catch (e: any) { throw new BadRequestException(`Wage costing: ${e.message}`); }
          const cc = (await c.query(`SELECT code FROM property.gl_cost_centre WHERE id=$1`, [r.costCentreId])).rows[0]?.code || null;
          await c.query(`UPDATE property.employee SET cost_centre_code=$2, costing_account_id=$3, costing_project_id=$4, costing_sub_project_id=$5 WHERE id=$1`, [employeeId, cc, r.accountId, r.projectId, r.subProjectId]);
        }
      }
      if (dto.tracking !== undefined) await saveTracking(c, 'PAYROLL', employeeId, await resolveTracking(c, dto.tracking, 'Wage costing'));
      if (Array.isArray(dto.splits)) {
        const list = dto.splits.filter((x: any) => String(x.accountString || '').trim() || Number(x.percent));
        const total = Math.round(list.reduce((t: number, x: any) => t + Number(x.percent || 0), 0) * 1000) / 1000;
        if (list.length && Math.abs(total - 100) > 0.001) throw new BadRequestException(`A split of wages adds up to 100%; these add up to ${total}%.`);
        const old = (await c.query(`SELECT id FROM property.employee_cost_split WHERE employee_id=$1`, [employeeId])).rows.map((x: any) => x.id);
        if (old.length) await c.query(`DELETE FROM property.transaction_line_tracking WHERE line_type='PAYROLL' AND line_id = ANY($1::uuid[])`, [old]);
        await c.query(`DELETE FROM property.employee_cost_split WHERE employee_id=$1`, [employeeId]);
        let i = 0;
        for (const x of list) {
          if (!(Number(x.percent) > 0 && Number(x.percent) <= 100)) throw new BadRequestException('Each split is a percentage above 0 and up to 100.');
          let r: any; try { r = await resolveAccountString(c, x.accountString); } catch (e: any) { throw new BadRequestException(`Split ${i + 1}: ${e.message}`); }
          const id = (await c.query(`INSERT INTO property.employee_cost_split (employee_id, cost_centre_id, account_id, project_id, sub_project_id, percent, sort_order) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
            [employeeId, r.costCentreId, r.accountId, r.projectId, r.subProjectId, Number(x.percent), i++])).rows[0].id;
          if (x.tracking) await saveTracking(c, 'PAYROLL', id, await resolveTracking(c, x.tracking, `Split ${i}`));
        }
      }
    });
    return this.costing(council, employeeId);
  }

  /** WP08.21: what a payroll record still needs before it can be paid. */
  async incompleteRecords(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT e.id, e.employee_number AS "employeeNumber", e.first_name || ' ' || e.last_name AS name,
              array_remove(ARRAY[
                CASE WHEN e.pay_group_id IS NULL THEN 'pay group' END,
                CASE WHEN e.bank_bsb IS NULL OR e.bank_account_number IS NULL THEN 'bank account' END,
                CASE WHEN e.tax_scale IS NULL THEN 'tax scale' END,
                CASE WHEN e.employment_type IS NULL THEN 'employment type' END,
                CASE WHEN e.cost_centre_code IS NULL THEN 'cost centre' END,
                CASE WHEN e.work_location IS NULL THEN 'work location' END,
                CASE WHEN e.start_date IS NULL THEN 'start date' END,
                CASE WHEN e.pay_basis='salary' AND COALESCE(e.annual_salary,0) <= 0 THEN 'annual salary' END], NULL) AS missing
         FROM property.employee e WHERE e.status <> 'terminated' ORDER BY e.last_name`);
    return rows.filter((r) => r.missing.length);
  }

  /* ---- Files ------------------------------------------------------------------------- */
  async bankFileCsv(council: string, runId: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT e.employee_number, e.first_name || ' ' || e.last_name AS name, e.bank_bsb, e.bank_account_number, e.bank_account_name, ps.net, pr.reference, COALESCE(pr.payment_date, pr.period_end)::text AS d
         FROM property.payslip ps JOIN property.pay_run pr ON pr.id=ps.pay_run_id JOIN property.employee e ON e.id=ps.employee_id
        WHERE pr.id=$1 AND ${LIVE} AND ps.net > 0 ORDER BY e.last_name`, [runId]);
    if (!rows.length) throw new BadRequestException('The pay run is not approved, or has no net pay.');
    const bad = rows.filter((r) => !r.bank_bsb || !r.bank_account_number);
    if (bad.length) throw new BadRequestException(`${bad.map((b) => b.name).join(', ')} ${bad.length === 1 ? 'has' : 'have'} no bank account.`);
    const head = ['Payment date', 'Employee number', 'Account name', 'BSB', 'Account number', 'Amount', 'Reference'];
    const body = rows.map((r) => [r.d, r.employee_number, r.bank_account_name || r.name, String(r.bank_bsb).replace(/\D/g, '').replace(/^(\d{3})(\d{3})$/, '$1-$2'), String(r.bank_account_number).replace(/\D/g, ''), Number(r.net).toFixed(2), `PAY ${r.reference}`]);
    return [head, ...body].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }

  /** WP08.17: email each employee their payslip. */
  async emailPayslips(council: string, user: string | null, runId: string, render: (employeeId: string) => Promise<string>) {
    const rows = await this.tenant.query<any>(council,
      `SELECT ps.id, ps.employee_id, e.email, e.first_name || ' ' || e.last_name AS name, pr.reference FROM property.payslip ps JOIN property.pay_run pr ON pr.id=ps.pay_run_id JOIN property.employee e ON e.id=ps.employee_id WHERE pr.id=$1 AND ${LIVE}`, [runId]);
    if (!rows.length) throw new BadRequestException('Payslips are emailed once the pay run is approved.');
    const sent: string[] = []; const noEmail: string[] = [];
    for (const r of rows) {
      if (!r.email) { noEmail.push(r.name); continue; }
      const html = await render(r.employee_id);
      await this.email.sendQueued(council, { to: r.email, subject: `Your payslip ${r.reference}`, html }, { userId: user, logComms: false, dedupeKey: `payslip:${r.id}` });
      await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.payslip SET emailed_at=now() WHERE id=$1`, [r.id]));
      sent.push(r.name);
    }
    return { sent: sent.length, noEmail };
  }

  /* ---- Elected members and FBT (WP08.32, WP08.34) ------------------------------------ */
  async recordMemberPayment(council: string, user: string | null, dto: any) {
    if (!String(dto.memberName || '').trim()) throw new BadRequestException('Name the elected member.');
    if (!['mayor', 'deputy_mayor', 'councillor'].includes(dto.memberRole)) throw new BadRequestException('The member is the mayor, the deputy mayor or a councillor.');
    if (!['meeting_fee', 'annual_allowance', 'ict_allowance', 'travel', 'childcare', 'other_reimbursement', 'superannuation'].includes(dto.paymentType)) throw new BadRequestException('Choose the type of payment.');
    if (!D.test(dto.paidOn || '') || !(Number(dto.amount) >= 0)) throw new BadRequestException('Give the date paid and the amount.');
    return this.tenant.withUser(council, user, async (c) => {
      const ins = async (type: string, amount: number, note: string | null) => (await c.query(`INSERT INTO property.elected_member_payment (member_name, member_role, payment_type, paid_on, amount, note, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [String(dto.memberName).trim(), dto.memberRole, type, dto.paidOn, round2(amount), note, user])).rows[0].id;
      const id = await ins(dto.paymentType, Number(dto.amount), dto.note || null);
      /* WP08.13: where the council has resolved to pay super to elected
         members, the guarantee rate on fees and the annual allowance is
         recorded with the payment. */
      let superId: string | null = null, superAmount = 0;
      const on = (await c.query(`SELECT elected_member_super FROM property.payroll_settings WHERE id=1`)).rows[0]?.elected_member_super;
      if (on && ['meeting_fee', 'annual_allowance'].includes(dto.paymentType) && Number(dto.amount) > 0) {
        const rate = Number((await c.query(`SELECT value FROM property.award_rule WHERE code='super_guarantee' AND effective_from <= $1 ORDER BY effective_from DESC LIMIT 1`, [dto.paidOn])).rows[0]?.value ?? 0.12);
        superAmount = round2(Number(dto.amount) * rate);
        superId = await ins('superannuation', superAmount, `${round2(rate * 100)}% on ${dto.paymentType.replace('_', ' ')}`);
      }
      return { id, superId, superAmount };
    });
  }
  async memberRemuneration(council: string, q: any) {
    const { from, to } = span(q);
    const rows = await this.tenant.query<any>(council,
      `SELECT member_name AS member, member_role AS role, payment_type AS type, sum(amount) AS amount FROM property.elected_member_payment WHERE paid_on BETWEEN $1::date AND $2::date GROUP BY 1,2,3 ORDER BY 1,3`, [from, to]);
    const members = new Map<string, any>();
    for (const r of rows) { const m = members.get(r.member) || { member: r.member, role: r.role, total: 0, byType: {} as Record<string, number> }; m.byType[r.type] = round2(r.amount); m.total = round2(m.total + Number(r.amount)); members.set(r.member, m); }
    const byRole: Record<string, number> = {};
    for (const m of members.values()) byRole[m.role] = round2((byRole[m.role] || 0) + m.total);
    return { from, to, members: [...members.values()], byRole, total: round2([...members.values()].reduce((t, m) => t + m.total, 0)) };
  }
  async saveFbt(council: string, user: string | null, dto: any) {
    if (!dto.employeeId || !Number.isInteger(Number(dto.fbtYear))) throw new BadRequestException('Choose the employee and the FBT year (the year it ends on 31 March).');
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(`INSERT INTO property.employee_fbt (employee_id, fbt_year, reportable_amount, taxable_value, note) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (employee_id, fbt_year) DO UPDATE SET reportable_amount=EXCLUDED.reportable_amount, taxable_value=EXCLUDED.taxable_value, note=EXCLUDED.note`,
        [dto.employeeId, Number(dto.fbtYear), round2(dto.reportableAmount), round2(dto.taxableValue), dto.note || null]);
      return { employeeId: dto.employeeId, fbtYear: Number(dto.fbtYear) };
    });
  }

  /* ---- Reports -------------------------------------------------------------------------- */
  private lines(council: string, from: string, to: string, extra = '') {
    return this.tenant.query<any>(council,
      `SELECT e.id AS "employeeId", e.employee_number AS "employeeNumber", e.first_name || ' ' || e.last_name AS name, pr.id AS "runId", pr.reference, pr.period_end AS "periodEnd",
              pl.category, pl.description, pl.hours, pl.amount
         FROM property.payslip_line pl JOIN property.payslip ps ON ps.id=pl.payslip_id JOIN property.pay_run pr ON pr.id=ps.pay_run_id JOIN property.employee e ON e.id=ps.employee_id
        WHERE ${LIVE} AND pr.period_end BETWEEN $1::date AND $2::date ${extra}`, [from, to]);
  }

  /** WP08.06: each employee's gross, PAYG, other deductions, super and net for the period. */
  async employeeTrialBalance(council: string, q: any) {
    const { from, to } = span(q);
    const rows = await this.tenant.query<any>(council,
      `SELECT e.employee_number AS "employeeNumber", e.first_name || ' ' || e.last_name AS name, count(DISTINCT pr.id)::int AS runs,
              sum(ps.gross) AS gross, sum(ps.super_amount) AS super, sum(ps.net) AS net,
              COALESCE(sum((SELECT -sum(pl.amount) FROM property.payslip_line pl WHERE pl.payslip_id=ps.id AND pl.description='PAYG withholding')),0) AS payg
         FROM property.payslip ps JOIN property.pay_run pr ON pr.id=ps.pay_run_id JOIN property.employee e ON e.id=ps.employee_id
        WHERE ${LIVE} AND pr.period_end BETWEEN $1::date AND $2::date GROUP BY e.id ORDER BY e.last_name`, [from, to]);
    const out = rows.map((r) => ({ ...r, gross: round2(r.gross), super: round2(r.super), net: round2(r.net), payg: round2(r.payg), otherDeductions: round2(Number(r.gross) - Number(r.net) - Number(r.payg)) }));
    const sum = (k: string) => round2(out.reduce((t: number, r: any) => t + r[k], 0));
    return { from, to, rows: out, totals: { gross: sum('gross'), payg: sum('payg'), otherDeductions: sum('otherDeductions'), super: sum('super'), net: sum('net') } };
  }

  /** WP08.38: from any figure on a payroll report down to the payslip lines
   *  behind it. Narrowed by employee, by line description (a deduction or an
   *  allowance), by category, or by the wages declaration bucket. */
  async drilldown(council: string, q: any) {
    const { from, to } = span(q);
    const p: any[] = [from, to]; const extra: string[] = [];
    if (q.employeeNumber) { p.push(String(q.employeeNumber)); extra.push(`AND e.employee_number=$${p.length}`); }
    if (q.description) { p.push(String(q.description)); extra.push(`AND pl.description=$${p.length}`); }
    if (q.category) { p.push(String(q.category)); extra.push(`AND pl.category=$${p.length}`); }
    if (!q.employeeNumber && !q.description && !q.bucket) throw new BadRequestException('Say what to open: an employee, a line such as a deduction or allowance, or a wages bucket.');
    const rows = await this.tenant.query<any>(council,
      `SELECT e.employee_number AS "employeeNumber", e.first_name || ' ' || e.last_name AS name, pr.reference AS "payRun", pr.period_end AS "periodEnd",
              ps.id AS "payslipId", pl.category, pl.description, pl.hours, pl.amount
         FROM property.payslip_line pl JOIN property.payslip ps ON ps.id=pl.payslip_id JOIN property.pay_run pr ON pr.id=ps.pay_run_id JOIN property.employee e ON e.id=ps.employee_id
        WHERE ${LIVE} AND pr.period_end BETWEEN $1::date AND $2::date ${extra.join(' ')}
        ORDER BY pr.period_end, e.last_name, pl.category, pl.description LIMIT 5000`, p);
    const bucket = (r: any) => r.category === 'super' ? 'Employer superannuation' : r.category !== 'earning' ? null : /overtime/i.test(r.description) ? 'Overtime' : /allowance/i.test(r.description) ? 'Allowances' : /leave/i.test(r.description) ? 'Paid leave' : /penalt|saturday|sunday|public holiday/i.test(r.description) ? 'Penalty rates' : 'Ordinary salary and wages';
    const lines = rows.filter((r) => !q.bucket || bucket(r) === q.bucket)
      .map((r) => ({ ...r, periodEnd: String(r.periodEnd instanceof Date ? r.periodEnd.toISOString() : r.periodEnd).slice(0, 10), hours: r.hours == null ? null : Number(r.hours), amount: round2(r.amount) }));
    return { from, to, filter: { employeeNumber: q.employeeNumber || null, description: q.description || null, category: q.category || null, bucket: q.bucket || null },
      rows: lines, total: round2(lines.reduce((t, r) => t + r.amount, 0)), payslips: new Set(lines.map((r) => r.payslipId)).size };
  }

  /** WP08.06: salaries and wages for the LGIS (workers compensation) declaration. */
  async wagesBreakdown(council: string, q: any) {
    const { from, to } = span(q);
    const rows = await this.lines(council, from, to, `AND pl.category IN ('earning','super')`);
    const by = (f: (r: any) => string) => { const m = new Map<string, number>(); for (const r of rows) m.set(f(r), round2((m.get(f(r)) || 0) + Number(r.amount))); return [...m.entries()].map(([k, v]) => ({ item: k, amount: v })); };
    const kind = (r: any) => r.category === 'super' ? 'Employer superannuation' : /overtime/i.test(r.description) ? 'Overtime' : /allowance/i.test(r.description) ? 'Allowances' : /leave/i.test(r.description) ? 'Paid leave' : /penalt|saturday|sunday|public holiday/i.test(r.description) ? 'Penalty rates' : 'Ordinary salary and wages';
    const items = by(kind);
    return { from, to, items, totalWages: round2(items.filter((i) => i.item !== 'Employer superannuation').reduce((t, i) => t + i.amount, 0)), superannuation: round2(items.find((i) => i.item === 'Employer superannuation')?.amount || 0) };
  }

  /** WP08.22: each approved run against the journal it posted. */
  async glReconciliation(council: string, q: any) {
    const { from, to } = span(q);
    const runs = await this.tenant.query<any>(council,
      `SELECT pr.id, pr.reference, pr.period_end AS "periodEnd", pr.status, j.journal_number AS "journalNumber",
              COALESCE((SELECT sum(gross) FROM property.payslip WHERE pay_run_id=pr.id),0) AS gross,
              COALESCE((SELECT sum(net) FROM property.payslip WHERE pay_run_id=pr.id),0) AS net,
              COALESCE((SELECT sum(super_amount) FROM property.payslip WHERE pay_run_id=pr.id),0) AS super,
              COALESCE((SELECT sum(e.debit) FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id WHERE e.journal_id=pr.journal_id AND a.code='5300'),0) AS "glGross",
              COALESCE((SELECT sum(e.credit) FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id WHERE e.journal_id=pr.journal_id AND a.code='2520'),0) AS "glNet",
              COALESCE((SELECT sum(e.debit) FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id WHERE e.journal_id=pr.journal_id AND a.code='5310'),0) AS "glSuper"
         FROM property.pay_run pr LEFT JOIN property.gl_journal j ON j.id=pr.journal_id
        WHERE ${LIVE} AND pr.period_end BETWEEN $1::date AND $2::date ORDER BY pr.period_end`, [from, to]);
    const out = runs.map((r) => { const o: any = { ...r }; for (const k of ['gross', 'net', 'super', 'glGross', 'glNet', 'glSuper']) o[k] = round2(r[k]); o.agrees = !!r.journalNumber && Math.abs(o.gross - o.glGross) < 0.01 && Math.abs(o.net - o.glNet) < 0.01 && Math.abs(o.super - o.glSuper) < 0.01; return o; });
    return { from, to, runs: out, allAgree: out.every((r) => r.agrees) };
  }

  async deductions(council: string, q: any) {
    const { from, to } = span(q);
    const rows = await this.lines(council, from, to, `AND pl.category='deduction'`);
    const m = new Map<string, any>();
    for (const r of rows) { const k = `${r.employeeId}|${r.description}`; const x = m.get(k) || { employeeNumber: r.employeeNumber, name: r.name, deduction: r.description, amount: 0 }; x.amount = round2(x.amount - Number(r.amount)); m.set(k, x); }
    const out = [...m.values()].filter((x) => !q.type || x.deduction === q.type).sort((a, b) => a.name.localeCompare(b.name) || a.deduction.localeCompare(b.deduction));
    return { from, to, rows: out, total: round2(out.reduce((t, r) => t + r.amount, 0)) };
  }

  async allowances(council: string, q: any) {
    const { from, to } = span(q);
    const rows = (await this.lines(council, from, to, `AND pl.category='earning'`)).filter((r) => /allowance/i.test(r.description));
    const m = new Map<string, any>();
    for (const r of rows) { const k = `${r.employeeId}|${r.description}`; const x = m.get(k) || { employeeNumber: r.employeeNumber, name: r.name, allowance: r.description, amount: 0, units: 0 }; x.amount = round2(x.amount + Number(r.amount)); x.units = round2(x.units + Number(r.hours || 0)); m.set(k, x); }
    return { from, to, rows: [...m.values()], total: round2([...m.values()].reduce((t, r) => t + r.amount, 0)) };
  }

  async novatedLeases(council: string, q: any) {
    const r = await this.deductions(council, q);
    const rows = r.rows.filter((x: any) => /novated/i.test(x.deduction));
    return { from: r.from, to: r.to, rows, total: round2(rows.reduce((t: number, x: any) => t + x.amount, 0)) };
  }

  /** WP08.28, WP08.29, WP08.30: the workforce profile as at a date. */
  async workforceProfile(council: string, q: any) {
    const asAt = D.test(q.asAt || '') ? q.asAt : today();
    const rows = await this.tenant.query<any>(council,
      `SELECT COALESCE(e.gender,'not_stated') AS gender, COALESCE(e.employment_type,'not_set') AS type, COALESCE(p.fte, 1.0) AS fte, e.date_of_birth AS dob
         FROM property.employee e LEFT JOIN property.position p ON p.id=e.position_id
        WHERE (e.start_date IS NULL OR e.start_date <= $1::date) AND (e.end_date IS NULL OR e.end_date >= $1::date) AND e.status <> 'terminated'`, [asAt]);
    const fteByGender: Record<string, number> = {}; const headByGenderType: Record<string, Record<string, number>> = {}; const ageByType: Record<string, Record<string, number>> = {};
    const band = (dob: any) => { if (!dob) return 'Not recorded'; const a = Math.floor((new Date(asAt).getTime() - new Date(dob).getTime()) / (365.25 * 86400000)); return a < 25 ? 'Under 25' : a < 35 ? '25 to 34' : a < 45 ? '35 to 44' : a < 55 ? '45 to 54' : a < 65 ? '55 to 64' : '65 and over'; };
    /* Codes become their words before they are keys, so the report reads as
       the council would say it and no stored code reaches the screen. */
    const word = (c: string) => ({ not_stated: 'Not stated', not_set: 'Not recorded', non_binary: 'Non-binary', full_time: 'Full time', part_time: 'Part time', fixed_term: 'Fixed term' } as Record<string, string>)[c] || (c.charAt(0).toUpperCase() + c.slice(1));
    for (const r0 of rows) {
      const r = { ...r0, gender: word(r0.gender), type: word(r0.type) };
      fteByGender[r.gender] = round2((fteByGender[r.gender] || 0) + Number(r.fte));
      (headByGenderType[r.gender] ||= {})[r.type] = ((headByGenderType[r.gender] || {})[r.type] || 0) + 1;
      (ageByType[r.type] ||= {})[band(r.dob)] = ((ageByType[r.type] || {})[band(r.dob)] || 0) + 1;
    }
    return { asAt, headcount: rows.length, fteByGender, headcountByGenderAndType: headByGenderType, ageRangeByType: ageByType,
      partTimeAndCasualByGender: Object.fromEntries(Object.entries(headByGenderType).map(([g, t]) => [g, { partTime: t['Part time'] || 0, casual: t['Casual'] || 0 }])) };
  }

  /** WP08.24, WP08.23: employees new, existing or terminated in a range, with salary,
   *  start in local government and leave balances. */
  async employeeListing(council: string, q: any) {
    const { from, to } = span(q);
    const rows = await this.tenant.query<any>(council,
      `SELECT e.id, e.employee_number AS "employeeNumber", e.first_name || ' ' || e.last_name AS name, p.title AS position, e.start_date AS "startDate", e.lg_commencement_date AS "lgCommencementDate", e.end_date AS "endDate",
              e.employment_type AS "employmentType", e.annual_salary AS "annualSalary", e.pay_basis AS "payBasis", g.name AS "payGroup",
              CASE WHEN e.start_date BETWEEN $1::date AND $2::date THEN 'new' WHEN e.end_date BETWEEN $1::date AND $2::date THEN 'terminated' ELSE 'existing' END AS movement,
              COALESCE((SELECT json_object_agg(t.code, b.balance_hours) FROM property.leave_balance b JOIN property.leave_type t ON t.id=b.leave_type_id WHERE b.employee_id=e.id), '{}') AS "leaveBalances"
         FROM property.employee e LEFT JOIN property.position p ON p.id=e.position_id LEFT JOIN property.pay_group g ON g.id=e.pay_group_id
        WHERE (e.start_date IS NULL OR e.start_date <= $2::date) AND (e.end_date IS NULL OR e.end_date >= $1::date) ORDER BY e.last_name`, [from, to]);
    const filtered = q.movement ? rows.filter((r) => r.movement === q.movement) : rows;
    return { from, to, rows: filtered, counts: { new: rows.filter((r) => r.movement === 'new').length, existing: rows.filter((r) => r.movement === 'existing').length, terminated: rows.filter((r) => r.movement === 'terminated').length } };
  }

  bankDetails(council: string) {
    return this.tenant.query(council,
      `SELECT e.employee_number AS "employeeNumber", e.first_name || ' ' || e.last_name AS name, e.bank_account_name AS "accountName", e.bank_bsb AS bsb, e.bank_account_number AS "accountNumber", e.updated_at AS "lastChanged"
         FROM property.employee e WHERE e.status <> 'terminated' ORDER BY e.last_name`);
  }

  /** WP08.33: annual and long service leave taken by employee for a period. */
  async leaveTaken(council: string, q: any) {
    const { from, to } = span(q);
    return { from, to, rows: await this.tenant.query(council,
      `SELECT e.employee_number AS "employeeNumber", e.first_name || ' ' || e.last_name AS name, t.name AS "leaveType", sum(lr.hours) AS hours, count(*)::int AS requests
         FROM property.leave_request lr JOIN property.leave_type t ON t.id=lr.leave_type_id JOIN property.employee e ON e.id=lr.employee_id
        WHERE lr.status IN ('approved','taken') AND lr.start_date BETWEEN $1::date AND $2::date AND (t.code ILIKE '%annual%' OR t.code ILIKE '%lsl%' OR t.name ILIKE '%annual%' OR t.name ILIKE '%long service%' OR $3::boolean)
        GROUP BY e.id, t.name ORDER BY e.last_name, t.name`, [from, to, q.allTypes === 'true']) };
  }

  /** WP08.34: key management personnel compensation. */
  async kmp(council: string, q: any) {
    const { from, to } = span(q);
    const fbtYear = Number(to.slice(0, 4)) + (to.slice(5, 7) > '03' ? 1 : 0);
    const rows = await this.tenant.query<any>(council,
      `SELECT e.id, e.first_name || ' ' || e.last_name AS name, p.title AS position, e.annual_salary AS "annualSalary",
              COALESCE((SELECT sum(pl.amount) FROM property.payslip_line pl JOIN property.payslip ps ON ps.id=pl.payslip_id JOIN property.pay_run pr ON pr.id=ps.pay_run_id WHERE ps.employee_id=e.id AND ${LIVE} AND pr.period_end BETWEEN $1::date AND $2::date AND pl.category='earning' AND pl.description NOT ILIKE '%allowance%'),0) AS salary,
              COALESCE((SELECT sum(pl.amount) FROM property.payslip_line pl JOIN property.payslip ps ON ps.id=pl.payslip_id JOIN property.pay_run pr ON pr.id=ps.pay_run_id WHERE ps.employee_id=e.id AND ${LIVE} AND pr.period_end BETWEEN $1::date AND $2::date AND pl.category='earning' AND pl.description ILIKE '%allowance%'),0) AS allowances,
              COALESCE((SELECT sum(ps.super_amount) FROM property.payslip ps JOIN property.pay_run pr ON pr.id=ps.pay_run_id WHERE ps.employee_id=e.id AND ${LIVE} AND pr.period_end BETWEEN $1::date AND $2::date),0) AS super,
              COALESCE((SELECT taxable_value FROM property.employee_fbt f WHERE f.employee_id=e.id AND f.fbt_year=$3),0) AS fbt,
              COALESCE((SELECT sum(b.balance_hours) FROM property.leave_balance b JOIN property.leave_type t ON t.id=b.leave_type_id WHERE b.employee_id=e.id AND (t.code ILIKE '%lsl%' OR t.name ILIKE '%long service%')),0) AS "lslHours"
         FROM property.employee e LEFT JOIN property.position p ON p.id=e.position_id WHERE e.is_kmp ORDER BY e.last_name`, [from, to, fbtYear]);
    const out = rows.map((r) => { const hourly = r.annualSalary ? round2(Number(r.annualSalary) / 52 / 38) : null; return { ...r, salary: round2(r.salary), allowances: round2(r.allowances), super: round2(r.super), fbt: round2(r.fbt), lslHours: round2(r.lslHours), hourlyRate: hourly, lslValue: hourly ? round2(Number(r.lslHours) * hourly) : null, total: round2(Number(r.salary) + Number(r.allowances) + Number(r.super) + Number(r.fbt)) }; });
    return { from, to, fbtYear, rows: out };
  }

  /** WP08.35: one employee-by-employee comparison of two pay runs. */
  async compareRuns(council: string, a: string, b: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT e.employee_number AS "employeeNumber", e.first_name || ' ' || e.last_name AS name,
              max(ps.gross) FILTER (WHERE ps.pay_run_id=$1) AS "grossA", max(ps.gross) FILTER (WHERE ps.pay_run_id=$2) AS "grossB",
              max(ps.net) FILTER (WHERE ps.pay_run_id=$1) AS "netA", max(ps.net) FILTER (WHERE ps.pay_run_id=$2) AS "netB"
         FROM property.payslip ps JOIN property.employee e ON e.id=ps.employee_id WHERE ps.pay_run_id IN ($1,$2) GROUP BY e.id ORDER BY e.last_name`, [a, b]);
    return rows.map((r) => ({ ...r, grossA: r.grossA == null ? null : round2(r.grossA), grossB: r.grossB == null ? null : round2(r.grossB), netA: r.netA == null ? null : round2(r.netA), netB: r.netB == null ? null : round2(r.netB),
      change: round2(Number(r.grossB || 0) - Number(r.grossA || 0)), note: r.grossA == null ? 'Only in the second run' : r.grossB == null ? 'Only in the first run' : '' }));
  }

  /** WP08.16: overtime by department (org unit). */
  async overtimeByUnit(council: string, q: any) {
    const { from, to } = span(q);
    return { from, to, rows: (await this.tenant.query<any>(council,
      `SELECT COALESCE(ou.name, 'No unit') AS unit, sum(pl.hours) AS hours, sum(pl.amount) AS amount, count(DISTINCT ps.employee_id)::int AS employees
         FROM property.payslip_line pl JOIN property.payslip ps ON ps.id=pl.payslip_id JOIN property.pay_run pr ON pr.id=ps.pay_run_id
         JOIN property.employee e ON e.id=ps.employee_id LEFT JOIN property.position p ON p.id=e.position_id LEFT JOIN property.org_unit ou ON ou.id=p.org_unit_id
        WHERE ${LIVE} AND pr.period_end BETWEEN $1::date AND $2::date AND pl.category='earning' AND (pl.description ILIKE '%overtime%' OR pl.description ILIKE '%time and%' OR pl.description ILIKE '%double%')
        GROUP BY 1 ORDER BY 3 DESC`, [from, to])).map((r) => ({ ...r, hours: round2(r.hours), amount: round2(r.amount) })) };
  }

  /* ---- Employment history (WP08.08) ------------------------------------------------ */
  history(council: string, employeeId: string) {
    return this.tenant.query(council,
      `SELECT h.effective_on AS "effectiveOn", h.field, h.from_value AS "fromValue", h.to_value AS "toValue", u.display_name AS "changedBy", h.changed_at AS "changedAt"
         FROM property.employment_history h LEFT JOIN platform.app_user u ON u.id=h.changed_by WHERE h.employee_id=$1 ORDER BY h.changed_at`, [employeeId]);
  }

  /* ---- Settings and super fund details (WP08.13, WP08.15) ----------------------------- */
  async settings(council: string) {
    const [s] = await this.tenant.query<any>(council, `SELECT super_max_base_quarter AS "superMaxBaseQuarter", super_max_base_year AS "superMaxBaseYear", elected_member_super AS "electedMemberSuper", external_payroll AS "externalPayroll", external_system AS "externalSystem", external_payslip_url AS "externalPayslipUrl", block_incomplete_records AS "blockIncompleteRecords" FROM property.payroll_settings WHERE id=1`);
    return { ...s, superMaxBaseQuarter: Number(s?.superMaxBaseQuarter || 0) };
  }
  async saveSettings(council: string, user: string | null, dto: any) {
    const mcb = Number(dto.superMaxBaseQuarter);
    if (!(mcb >= 0)) throw new BadRequestException('The maximum contribution base is an amount.');
    const url = String(dto.externalPayslipUrl || '').trim();
    if (url && !/^https:\/\/[^\s]+$/i.test(url)) throw new BadRequestException('The payslip portal address must start with https://.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.payroll_settings SET super_max_base_quarter=$1, super_max_base_year=$2, elected_member_super=$3, external_payroll=$4, external_system=COALESCE($5, external_system), external_payslip_url=$6, block_incomplete_records=$7, updated_at=now() WHERE id=1`,
      [round2(mcb), String(dto.superMaxBaseYear || '').trim() || '2025-26', !!dto.electedMemberSuper, !!dto.externalPayroll, String(dto.externalSystem || '').trim() || null, url || null, !!dto.blockIncompleteRecords]));
    return this.settings(council);
  }
  async saveSuperDetails(council: string, user: string | null, employeeId: string, dto: any) {
    const extra = Number(dto.employerSuperExtraPct || 0);
    if (!(extra >= 0 && extra <= 20)) throw new BadRequestException('An employer contribution above the guarantee is between 0 and 20 per cent.');
    if (dto.superFundAbn && !/^\d{11}$/.test(String(dto.superFundAbn).replace(/\s/g, ''))) throw new BadRequestException('A fund ABN is eleven digits.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.employee SET super_fund_name=$2, super_fund_abn=$3, super_fund_usi=$4, super_member_number=$5, employer_super_extra_pct=$6 WHERE id=$1 RETURNING id`,
        [employeeId, dto.superFundName || null, dto.superFundAbn ? String(dto.superFundAbn).replace(/\s/g, '') : null, dto.superFundUsi || null, dto.superMemberNumber || null, extra]);
      if (!r.rowCount) throw new NotFoundException('There is no such employee.');
      return { id: employeeId };
    });
  }

  /** WP08.15: the SuperStream contribution file for an approved run, in the
   *  SuperStream Alternative File Format column order (a proposal to confirm
   *  with the council's clearing house). Salary sacrifice is reported as its
   *  own contribution type. */
  async superStreamFile(council: string, runId: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT e.employee_number, e.first_name, e.last_name, e.date_of_birth::text AS dob, e.gender, e.super_fund_name, e.super_fund_abn, e.super_fund_usi, e.super_member_number,
              ps.super_amount, COALESCE((SELECT -sum(pl.amount) FROM property.payslip_line pl WHERE pl.payslip_id=ps.id AND pl.description ILIKE '%sacrifice%super%'),0) AS sacrifice,
              pr.period_start::text AS ps, pr.period_end::text AS pe
         FROM property.payslip ps JOIN property.pay_run pr ON pr.id=ps.pay_run_id JOIN property.employee e ON e.id=ps.employee_id
        WHERE pr.id=$1 AND ${LIVE} AND (ps.super_amount > 0) ORDER BY e.last_name`, [runId]);
    if (!rows.length) throw new BadRequestException('The pay run is not approved, or has no super.');
    const missing = rows.filter((r) => !r.super_fund_usi || !r.super_member_number);
    if (missing.length) throw new BadRequestException(`${missing.map((m) => `${m.first_name} ${m.last_name}`).join(', ')} ${missing.length === 1 ? 'has' : 'have'} no super fund USI or member number.`);
    const [cn] = await this.tenant.query<any>(council, `SELECT name, settings #>> '{rates,notice,abn}' AS abn FROM platform.council ORDER BY created_at LIMIT 1`);
    const g = (x: string) => x === 'female' ? 'F' : x === 'male' ? 'M' : x === 'non_binary' ? 'X' : 'N';
    const head = ['Line', 'Employer ABN', 'Employer name', 'Payroll number', 'Family name', 'Given name', 'Date of birth', 'Gender', 'Fund ABN', 'Fund USI', 'Member number', 'Period start', 'Period end', 'Employer SG', 'Salary sacrifice'];
    const body = rows.map((r, i) => [i + 1, cn?.abn || '', cn?.name || '', r.employee_number, r.last_name, r.first_name, r.dob || '', g(r.gender), r.super_fund_abn || '', r.super_fund_usi, r.super_member_number, r.ps, r.pe, Number(r.super_amount).toFixed(2), Number(r.sacrifice).toFixed(2)]);
    return [head, ...body].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }

  /** WP08.15: what to remit to each third party (union, child support, social
   *  club) for an approved run, one deduction type at a time. */
  async remittance(council: string, runId: string, code: string) {
    const [t] = await this.tenant.query<any>(council, `SELECT code, name FROM property.payroll_deduction_type WHERE code=$1`, [code]);
    if (!t) throw new NotFoundException('There is no such deduction type.');
    const rows = await this.tenant.query<any>(council,
      `SELECT e.employee_number, e.first_name || ' ' || e.last_name AS name, d.reference, -pl.amount AS amount, pr.reference AS run
         FROM property.payslip_line pl JOIN property.payslip ps ON ps.id=pl.payslip_id JOIN property.pay_run pr ON pr.id=ps.pay_run_id JOIN property.employee e ON e.id=ps.employee_id
         LEFT JOIN property.employee_deduction d ON d.employee_id=e.id AND d.deduction_type_id=(SELECT id FROM property.payroll_deduction_type WHERE code=$2)
        WHERE pr.id=$1 AND ${LIVE} AND pl.category='deduction' AND pl.description=$3 ORDER BY e.last_name`, [runId, code, t.name]);
    const head = ['Deduction', 'Pay run', 'Employee number', 'Employee', 'Reference', 'Amount'];
    const body = rows.map((r) => [t.name, r.run, r.employee_number, r.name, r.reference || '', Number(r.amount).toFixed(2)]);
    const total = round2(rows.reduce((x, r) => x + Number(r.amount), 0));
    return [head, ...body, ['Total', '', '', '', '', total.toFixed(2)]].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }

  /* ---- Final pay (WP08.14) ------------------------------------------------------------- */
  /** A termination calculation. The annual leave loading (17.5%), the long
   *  service leave qualifying rule and the redundancy scale (the National
   *  Employment Standards) are defaults to confirm against the council's award
   *  and enterprise agreement; the tax-free part of a genuine redundancy uses
   *  the ATO base and per-year amounts given (or the 2025-26 figures). */
  async finalPay(council: string, user: string | null, employeeId: string, dto: any) {
    const reasons = ['resignation', 'retirement', 'dismissal', 'redundancy', 'end_of_contract', 'death', 'invalidity'];
    if (!reasons.includes(dto.reason)) throw new BadRequestException('Choose why employment is ending.');
    if (!D.test(dto.terminationDate || '')) throw new BadRequestException('Give the last day of employment.');
    const [e] = await this.tenant.query<any>(council,
      `SELECT e.id, e.first_name || ' ' || e.last_name AS name, e.annual_salary, e.pay_basis, COALESCE(e.lg_commencement_date, e.start_date) AS service_from, e.start_date FROM property.employee e WHERE e.id=$1`, [employeeId]);
    if (!e) throw new NotFoundException('There is no such employee.');
    const hourly = dto.hourlyRate ? round2(dto.hourlyRate) : e.annual_salary ? round2(Number(e.annual_salary) / 52 / 38) : 0;
    if (!(hourly > 0)) throw new BadRequestException('There is no salary to work out an hourly rate from; give the hourly rate.');
    const weekly = round2(hourly * 38);
    const bal = async (code: string) => Number((await this.tenant.query<any>(council, `SELECT COALESCE(sum(b.balance_hours),0) AS h FROM property.leave_balance b JOIN property.leave_type t ON t.id=b.leave_type_id WHERE b.employee_id=$1 AND t.code=$2`, [employeeId, code]))[0].h);
    const years = e.service_from ? (new Date(dto.terminationDate).getTime() - new Date(e.service_from).getTime()) / (365.25 * 86400000) : 0;
    const al = Math.max(0, await bal('ANNUAL')), lsl = Math.max(0, await bal('LSL')), toil = Math.max(0, await bal('TOIL'));
    const lslEligible = years >= 10 || (years >= 5 && !['dismissal', 'resignation'].includes(dto.reason)) || ['death', 'invalidity'].includes(dto.reason) && years >= 1;
    const nes = [[1, 0], [2, 4], [3, 6], [4, 7], [5, 8], [6, 10], [7, 11], [8, 13], [9, 14], [10, 16], [Infinity, 12]];
    const redundancyWeeks = dto.reason === 'redundancy' ? (dto.redundancyWeeks != null ? Number(dto.redundancyWeeks) : (nes.find(([y]) => years < y) as number[])[1]) : 0;
    const noticeWeeks = Number(dto.noticeInLieuWeeks || 0);
    const items: any[] = [];
    const add = (item: string, hours: number | null, amount: number, tax: string) => { if (amount > 0) items.push({ item, hours: hours == null ? null : round2(hours), amount: round2(amount), tax }); };
    add('Final period ordinary pay', Number(dto.finalPeriodHours || 0), Number(dto.finalPeriodHours || 0) * hourly, 'ordinary');
    add('Annual leave', al, al * hourly, ['redundancy', 'invalidity'].includes(dto.reason) ? 'unused leave, lump sum A (32%)' : 'unused leave, marginal');
    add('Annual leave loading (17.5%)', null, al * hourly * 0.175, 'unused leave, marginal');
    add('Time off in lieu', toil, toil * hourly, 'ordinary');
    if (lslEligible) add('Long service leave', lsl, lsl * hourly, ['redundancy', 'invalidity'].includes(dto.reason) ? 'unused leave, lump sum A (32%)' : 'unused leave, marginal');
    add('Pay in lieu of notice', noticeWeeks * 38, noticeWeeks * weekly, 'employment termination payment');
    const redundancy = redundancyWeeks * weekly;
    const taxFreeLimit = dto.reason === 'redundancy' ? round2(Number(dto.taxFreeBase ?? 12524) + Number(dto.taxFreePerYear ?? 6264) * Math.floor(years)) : 0;
    add('Redundancy, tax-free part', redundancyWeeks * 38, Math.min(redundancy, taxFreeLimit), 'tax free (genuine redundancy)');
    add('Redundancy above the tax-free limit', null, Math.max(0, redundancy - taxFreeLimit), 'employment termination payment');
    const gross = round2(items.reduce((t, i) => t + i.amount, 0));
    const calc = { employee: e.name, reason: dto.reason, terminationDate: dto.terminationDate, yearsOfService: round2(years), hourlyRate: hourly, lslEligible, redundancyWeeks, noticeWeeks, taxFreeLimit, items, gross,
      etp: round2(items.filter((i) => i.tax === 'employment termination payment').reduce((t, i) => t + i.amount, 0)) };
    const id = await this.tenant.withUser(council, user, async (c) => (await c.query(`INSERT INTO property.final_pay (employee_id, termination_date, reason, calculation, gross, calculated_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [employeeId, dto.terminationDate, dto.reason, JSON.stringify(calc), gross, user])).rows[0].id);
    return { id, ...calc };
  }

  /* ---- WF-G6: the audit closure evidence pack ----------------------------------------
   * One page for internal audit closing the paper-timesheet finding: how much of
   * the period's time came in on paper (none should), what is no longer keyed
   * twice, what the checks and approvals stopped or returned, and whether the
   * figures sent to and paid by payroll reconcile. Every figure is a count from
   * the records themselves, for the period asked. */
  async auditPack(council: string, q: { from?: string; to?: string }) {
    const D = /^\d{4}-\d{2}-\d{2}$/;
    const to = D.test(q.to || '') ? q.to! : new Date().toISOString().slice(0, 10);
    const from = D.test(q.from || '') ? q.from! : new Date(Date.parse(to) - 90 * 86400000).toISOString().slice(0, 10);
    const one = async (sql: string, p: any[] = [from, to]) => (await this.tenant.query<any>(council, sql, p))[0] || {};
    const n = (v: any) => Number(v || 0);
    const ts = await one(`SELECT count(*)::int AS sheets, count(*) FILTER (WHERE submitted_at IS NOT NULL)::int AS online,
                                 count(*) FILTER (WHERE approval_id IS NOT NULL)::int AS routed, count(*) FILTER (WHERE status='approved')::int AS approved
                            FROM property.timesheet WHERE week_ending BETWEEN $1 AND $2`);
    const lines = await one(`SELECT count(*)::int AS lines, count(*) FILTER (WHERE e.crew_entry_id IS NOT NULL)::int AS crew,
                                    count(*) FILTER (WHERE e.note LIKE 'Rostered:%')::int AS rostered
                               FROM property.timesheet_entry e JOIN property.timesheet t ON t.id=e.timesheet_id WHERE t.week_ending BETWEEN $1 AND $2`);
    const docs = await one(`SELECT count(*)::int AS n FROM property.hr_document d JOIN property.timesheet t ON t.id=d.record_id AND d.entity_code='timesheet' WHERE t.week_ending BETWEEN $1 AND $2`);
    const leave = await one(`SELECT count(*)::int AS n, count(*) FILTER (WHERE status IN ('approved','taken','declined','cancelled'))::int AS routed FROM property.leave_request WHERE start_date BETWEEN $1 AND $2`);
    const returned = await one(`SELECT count(DISTINCT ev.approval_id)::int AS n FROM property.approval_event ev JOIN property.approval_request r ON r.id=ev.approval_id
                                 WHERE r.kind='timesheet' AND ev.action ILIKE 'return%' AND ev.at::date BETWEEN $1 AND $2`);
    const imports = await one(`SELECT count(*)::int AS n, count(*) FILTER (WHERE picked_up)::int AS picked, COALESCE(sum(rows_applied),0)::int AS applied FROM property.external_payroll_import WHERE imported_at::date BETWEEN $1 AND $2`);
    const exportsX = await one(`SELECT count(*)::int AS n, COALESCE(sum(line_count),0)::int AS lines, COALESCE(sum(total_hours),0) AS hours,
                                       count(*) FILTER (WHERE status='partly_rejected')::int AS rejected FROM property.external_pay_export WHERE period_end BETWEEN $1 AND $2`);
    const rejectedLines = await one(`SELECT count(*) FILTER (WHERE l.status='rejected')::int AS rejected, count(*) FILTER (WHERE l.status='resent')::int AS resent
                                       FROM property.external_pay_export_line l JOIN property.external_pay_export x ON x.id=l.export_id WHERE x.period_end BETWEEN $1 AND $2`);
    const runs = await one(`SELECT count(*)::int AS n, count(*) FILTER (WHERE status IN ('approved','paid'))::int AS approved,
                                   count(*) FILTER (WHERE status IN ('approved','paid') AND approved_by IS NOT NULL AND created_by IS NOT NULL AND approved_by <> created_by)::int AS separate,
                                   COALESCE((SELECT sum(ps.gross) FROM property.payslip ps JOIN property.pay_run r2 ON r2.id=ps.pay_run_id WHERE r2.period_end BETWEEN $1 AND $2 AND r2.status IN ('approved','paid')),0) AS gross
                              FROM property.pay_run WHERE period_end BETWEEN $1 AND $2`);
    const checks = await this.tenant.query<any>(council, `SELECT label, severity FROM property.timesheet_check WHERE is_active ORDER BY code`).catch(() => [] as any[]);
    const scen = await one(`SELECT count(*)::int AS n, count(*) FILTER (WHERE last_passed)::int AS passed, count(*) FILTER (WHERE last_passed = false)::int AS failed, max(last_run_at) AS last FROM property.award_scenario`, []).catch(() => ({} as any));
    const sets = await one(`SELECT count(*)::int AS n, count(*) FILTER (WHERE status='approved' AND approved_by IS NOT NULL)::int AS approved FROM property.award_rule_set`, []).catch(() => ({} as any));
    const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : null);
    return {
      from, to,
      paper: { timesheets: n(ts.sheets), submittedOnline: n(ts.online), submittedOnlinePct: pct(n(ts.online), n(ts.sheets)), routedForApproval: n(ts.routed), approved: n(ts.approved),
        documentsAttached: n(docs.n), leaveRequests: n(leave.n), leaveRoutedForApproval: n(leave.routed) },
      rekeying: { timesheetLines: n(lines.lines), enteredOnceForACrew: n(lines.crew), filledFromTheRoster: n(lines.rostered),
        employeeFilesLoaded: n(imports.n), employeeFilesPickedUp: n(imports.picked), employeeRecordsUpdated: n(imports.applied),
        hoursSentToPayroll: Math.round(n(exportsX.hours) * 100) / 100, linesSentToPayroll: n(exportsX.lines) },
      validation: { checksInForce: checks.map((c: any) => ({ label: c.label, stops: c.severity === 'block' })), timesheetsReturnedForCorrection: n(returned.n),
        payRunsApprovedBySomeoneElse: n(runs.separate), payRunsApproved: n(runs.approved),
        ruleSetsApprovedBySecondOfficer: n(sets.approved), ruleSets: n(sets.n),
        scenarios: n(scen.n), scenariosPassed: n(scen.passed), scenariosFailed: n(scen.failed), scenariosLastRun: scen.last || null },
      reconciliation: { exportsToPayroll: n(exportsX.n), exportsWithRejectedLines: n(exportsX.rejected), linesRejected: n(rejectedLines.rejected), linesResent: n(rejectedLines.resent),
        rejectedNotYetResent: Math.max(0, n(rejectedLines.rejected)), payRuns: n(runs.n), grossPaid: Math.round(n(runs.gross) * 100) / 100 },
    };
  }
  async auditPackHtml(council: string, q: any) {
    const p = await this.auditPack(council, q);
    const esc = (v: any) => String(v ?? '').replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' } as any)[ch]);
    const rows = (pairs: Array<[string, any]>) => `<table style="border-collapse:collapse;font-size:13px;margin-bottom:8px">${pairs.map(([k, v]) => `<tr><td style="padding:3px 12px 3px 0">${esc(k)}</td><td style="padding:3px 0;text-align:right"><strong>${esc(v)}</strong></td></tr>`).join('')}</table>`;
    return `<!doctype html><html lang="en-AU"><head><meta charset="utf-8"><title>Audit closure evidence pack</title></head><body style="font-family:Arial,sans-serif;max-width:820px;margin:24px auto">`
      + `<h1 style="font-size:20px">Audit closure evidence pack: time, leave and payroll</h1><p>Period ${esc(p.from)} to ${esc(p.to)}. Produced ${esc(new Date().toLocaleString('en-AU'))}.</p>`
      + `<h2 style="font-size:16px">1. Paper eliminated</h2>` + rows([['Timesheets in the period', p.paper.timesheets], ['Submitted online', `${p.paper.submittedOnline}${p.paper.submittedOnlinePct != null ? ` (${p.paper.submittedOnlinePct}%)` : ''}`], ['Routed through the approval engine', p.paper.routedForApproval], ['Approved', p.paper.approved], ['Supporting files attached electronically', p.paper.documentsAttached], ['Leave requests', p.paper.leaveRequests], ['Leave requests decided online', p.paper.leaveRoutedForApproval]])
      + `<h2 style="font-size:16px">2. Re-keying removed</h2>` + rows([['Timesheet lines', p.rekeying.timesheetLines], ['Entered once for a whole crew', p.rekeying.enteredOnceForACrew], ['Filled from the published roster', p.rekeying.filledFromTheRoster], ['Employee files loaded from payroll', p.rekeying.employeeFilesLoaded], ['…of which picked up automatically', p.rekeying.employeeFilesPickedUp], ['Employee records updated from payroll', p.rekeying.employeeRecordsUpdated], ['Lines sent to payroll without re-keying', p.rekeying.linesSentToPayroll], ['Hours sent to payroll', p.rekeying.hoursSentToPayroll]])
      + `<h2 style="font-size:16px">3. Validation</h2>` + rows([['Timesheets returned for correction', p.validation.timesheetsReturnedForCorrection], ['Pay runs approved', p.validation.payRunsApproved], ['…approved by somebody other than the preparer', p.validation.payRunsApprovedBySomeoneElse], ['Award rule sets approved by a second officer', `${p.validation.ruleSetsApprovedBySecondOfficer} of ${p.validation.ruleSets}`], ['Award scenarios passing at their last run', `${p.validation.scenariosPassed} of ${p.validation.scenarios}`]])
      + `<p style="font-size:13px">Timesheet checks in force: ${p.validation.checksInForce.length ? p.validation.checksInForce.map((c: any) => `${esc(c.label)} (${c.stops ? 'stops' : 'warns'})`).join('; ') : 'none'}.</p>`
      + `<h2 style="font-size:16px">4. Reconciliation</h2>` + rows([['Exports to the external payroll', p.reconciliation.exportsToPayroll], ['…with lines the payroll rejected', p.reconciliation.exportsWithRejectedLines], ['Lines rejected', p.reconciliation.linesRejected], ['Lines resent after correction', p.reconciliation.linesResent], ['Pay runs', p.reconciliation.payRuns], ['Gross paid in approved runs', p.reconciliation.grossPaid.toFixed(2)]])
      + `<p style="margin-top:32px">Prepared by: ______________________ &nbsp; Date: ____________</p><p>Reviewed by internal audit: ______________________ &nbsp; Date: ____________</p></body></html>`;
  }
}
