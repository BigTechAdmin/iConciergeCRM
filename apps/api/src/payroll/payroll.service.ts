import { trackingOf } from '../finance/tracking';
import { Injectable, BadRequestException, ConflictException, NotFoundException, ForbiddenException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { ApprovalAuthorityService } from '../org/approval-authority.service';
import { hasPermission } from '../auth/auth.decorators';
import { TenantService } from '../database/tenant.service';
import { FinanceService } from '../finance/finance.service';

import { round2 as r2 } from '../common/money';
/**
 * PayrollService — interprets timesheets against the NSW Local Government (State)
 * Award 2023 to produce payslip lines, each traced back to the award clause and
 * the timesheet hours that produced it. All penalty/overtime multipliers,
 * allowance amounts and thresholds are read from the maintainable award_rule
 * reference table (see migration 0162 / seed 0066), not hard-coded, so a council
 * can adjust an interpretation or load a new year's rates without a code change.
 *
 * Interpretation, for a day worker (ordinary hours Mon–Fri):
 *   - ordinary hours to 38/week; weekday work beyond that is overtime
 *     (first 2h time-and-a-half, the balance double time);
 *   - Saturday work is overtime — first 2h time-and-a-half, the balance double
 *     time (double after 12 noon); Sunday work is all double time;
 *   - a rostered 7-day worker instead attracts the ordinary-hours weekend
 *     penalties (Saturday +25%, Sunday +50%);
 *   - public holidays at two-and-a-half times;
 *   - first-aid and (unplanned weekday overtime) meal allowances;
 * then PAYG withholding via the ATO Schedule 1 formulas and employer super.
 */
const SCALE_LABEL: Record<number, string> = {
  1: 'Scale 1 — no tax-free threshold',
  2: 'Scale 2 — tax-free threshold',
  3: 'Scale 3 — foreign resident',
  5: 'Scale 5 — full Medicare exemption',
  6: 'Scale 6 — half Medicare exemption',
};

/** The award parameters the engine needs, resolved from award_rule. */
interface AwardRules {
  ordinaryWeeklyHours: number; otTier1Hours: number;
  weekdayOt1: number; weekdayOt2: number;
  satOt1: number; satOt2: number; sunOt: number;
  satPenalty: number; sunPenalty: number; publicHoliday: number;
  firstAid: number; meal: number; mealOtThreshold: number; superRate: number;
  dailyOtHours: number; afternoonPenalty: number; nightPenalty: number; brokenShift: number;
  calloutMin: number; calloutRate: number; standby: number; restBreak: number; rdoDaily: number;
  clause: (code: string) => string;
}

@Injectable()
export class PayrollService {
  constructor(
    private readonly tenant: TenantService,
    /* The ledger. Injected rather than re-implemented so a pay run's journal
       goes through the same balance check, the same closed-period rule and the
       same numbering as every other journal in the product. */
    private readonly finance: FinanceService,
    private readonly authority: ApprovalAuthorityService,
  ) {}

  /**
   * PAY RUN APPROVAL BY DELEGATION (WP04.23). Where the council has switched
   * it on, payroll.approve is no longer enough by itself: the officer must
   * also hold, act in, or have a delegation from the position the 'pay_run'
   * approval path names, exactly as every other approval is decided. The
   * path can name a position, follow the preparer's manager, or go to the
   * first position whose financial delegation covers the run's gross. The
   * preparer of a run cannot approve it. Decided outside the path only with
   * the override permission and a reason.
   */
  private async authorisePayRun(c: PoolClient, council: string, user: string | null, run: any, gross: number, perms: string[], reason: string) {
    const s = await this.authority.settings(council, c);
    if (!s.payRunDelegation) return { via: null as string | null, position: null as string | null };
    if (run.createdBy && user && run.createdBy === user) {
      throw new ForbiddenException('You prepared this pay run, so somebody else has to approve it.');
    }
    const kind = (await c.query(`SELECT route_rule, route_position_id::text AS pos FROM property.approval_kind WHERE code='pay_run'`)).rows[0] || { route_rule: 'manager' };
    const actor = await this.authority.actorEmployee(c, user);
    const seats = actor.id ? await this.authority.positionsFor(c, actor.id, 'pay_run', gross) : [];
    let needed: string | null = null; let what = '';
    if (kind.route_rule === 'position') { needed = kind.pos; what = 'the position the pay run path names'; }
    else if (kind.route_rule === 'manager') {
      const prep = run.createdBy ? (await c.query(
        `SELECT p.reports_to_id::text AS up FROM property.employee e JOIN property.position p ON p.id = e.position_id
          WHERE e.id = property.gov_actor_employee_id($1)`, [run.createdBy])).rows[0] : null;
      needed = prep?.up || null; what = 'the manager of the officer who prepared it';
      if (!needed) throw new BadRequestException('The pay run path follows the preparer\'s manager, and whoever prepared this run has no staff profile or no manager. Set the pay run path to a named position under Approval paths.');
    }
    if (kind.route_rule === 'purchase_limit') {
      const seat = actor.id ? await this.authority.purchaseAuthority(c, actor.id, gross) : null;
      if (seat && seat.limit >= gross) return { via: seat.via, position: seat.title };
      what = `a position whose financial delegation covers the gross of $${gross.toFixed(2)}`;
    } else {
      const seat = seats.find((x) => x.positionId === needed);
      if (seat) return { via: seat.via, position: seat.title };
    }
    if (hasPermission(perms, 'approvals.override')) {
      if (!reason) throw new ForbiddenException(`This pay run is approved by ${what}. You can approve it as an override, but only with a reason, so add one.`);
      return { via: 'override', position: null };
    }
    throw new ForbiddenException(actor.id
      ? `This pay run is approved by ${what}, and you do not hold that position, act in it, or have a delegation from it today.`
      : 'Pay runs here are approved by delegation, and your sign-in is not linked to a staff profile. Ask an administrator to link your account to your employee record (People, Staff).');
  }

  private dow(dateStr: string): number { return new Date(dateStr + 'T00:00:00Z').getUTCDay(); } // 0=Sun..6=Sat

  /** Which weekend days are part of this employee's ordinary roster. */
  private ordinaryWeekend(ordinaryDays?: string): { sat: boolean; sun: boolean } {
    const s = (ordinaryDays || 'mon-fri').toLowerCase();
    return { sat: /sat|sun|7/.test(s), sun: /sun|7/.test(s) };
  }

  /** Load the applicable award rules (latest effective on/before the given date). */
  private async awardRules(council: string, effectiveOn: string, instrument: string | null = null): Promise<AwardRules> {
    /* WP08.04: a named instrument reads its own rule set, where it has one;
       otherwise (and for an employee with no instrument recorded) the rules
       are the set in force as they always were. */
    const named = instrument
      ? Number((await this.tenant.query<any>(council, `SELECT count(*)::int AS n FROM property.award_rule WHERE award = $1`, [instrument]))[0]?.n || 0) > 0
      : false;
    /* THE DEFAULT SET, for hours under no named instrument: the general award,
       which is the instrument the first rule set was loaded under. A set
       created under another name is that instrument's own, and applies only to
       hours worked under it. With one award, as most councils have, this is
       every rule as it always was. */
    const awardsFor = named ? [instrument!] : (await this.tenant.query<any>(council,
      `SELECT award FROM property.award_rule GROUP BY award ORDER BY min(effective_from), count(*) DESC, award LIMIT 1`)).map((r: any) => r.award);
    /* WF-B3: only an APPROVED rule set applies. A set with no approval row
       predates rule-set approval and is in force as it always was. */
    const eff = (await this.tenant.query<any>(council,
      `SELECT max(r.effective_from) AS "d" FROM property.award_rule r
        WHERE r.effective_from <= $1 AND r.award = ANY($2::text[])
          AND NOT EXISTS (SELECT 1 FROM property.award_rule_set s WHERE s.effective_from = r.effective_from AND s.status <> 'approved')`, [effectiveOn, awardsFor]))[0]?.d;
    const rows = eff ? await this.tenant.query<any>(council,
      `SELECT code, value, clause FROM property.award_rule WHERE effective_from = $1 AND award = ANY($2::text[])`, [eff, awardsFor]) : [];
    const v = new Map<string, number>(); const cl = new Map<string, string>();
    for (const r of rows) { v.set(r.code, Number(r.value)); cl.set(r.code, r.clause || 'Award'); }
    const g = (code: string, dflt: number) => (v.has(code) ? v.get(code)! : dflt);
    return {
      ordinaryWeeklyHours: g('ordinary_weekly_hours', 38), otTier1Hours: g('ot_tier1_hours', 2),
      weekdayOt1: g('weekday_ot_1', 1.5), weekdayOt2: g('weekday_ot_2', 2), satOt1: g('sat_ot_1', 1.5),
      satOt2: g('sat_ot_2', 2), sunOt: g('sun_ot', 2), satPenalty: g('sat_penalty', 1.25),
      sunPenalty: g('sun_penalty', 1.5), publicHoliday: g('public_holiday', 2.5),
      firstAid: g('first_aid_allowance', 28.40), meal: g('meal_allowance', 18.30),
      mealOtThreshold: g('meal_ot_threshold', 1.5), superRate: g('super_guarantee', 0.12),
      dailyOtHours: g('daily_ot_hours', 0), afternoonPenalty: g('afternoon_penalty', 0.125), nightPenalty: g('night_penalty', 0.15),
      brokenShift: g('broken_shift_allowance', 17.5), calloutMin: g('callout_min_hours', 3), calloutRate: g('callout_rate', 2),
      standby: g('standby_allowance', 45), restBreak: g('rest_break_hours', 10), rdoDaily: g('rdo_daily_accrual', 0.4),
      clause: (code: string) => cl.get(code) || 'Award',
    };
  }

  /** Interpret one week's entries → rated hour buckets, per the award. The 38h
   *  ordinary cap and each day's overtime tiering are applied per week (a week
   *  has at most one Saturday / Sunday), so these buckets can be summed safely. */
  private week(entries: any[], holidays: Set<string>, ordinaryDays: string, rules: AwardRules) {
    let weekdayPool = 0, satHrs = 0, sunHrs = 0, ph = 0;
    const perDay = new Map<string, number>();
    for (const e of entries) {
      const hrs = Math.max(0, (Number(e.startMin != null ? e.startMin : e.start_min) != null
        ? ((e.endMin ?? e.end_min) - (e.startMin ?? e.start_min) - (e.breakMin ?? e.break_min ?? 0)) / 60 : 0));
      if (!hrs) continue;
      const wd = e.workDate || e.work_date;
      if (holidays.has(wd)) { ph += hrs; continue; }
      const d = this.dow(wd);
      if (d === 0) sunHrs += hrs; else if (d === 6) satHrs += hrs; else { weekdayPool += hrs; perDay.set(wd, (perDay.get(wd) || 0) + hrs); }
    }
    const cap = rules.ordinaryWeeklyHours, tier = rules.otTier1Hours;
    /* WF-B10: OVERTIME BY THE DAY AS WELL AS THE WEEK. Hours past the daily
       limit are overtime even in a week under 38; the larger of the two is
       what is paid, never both. */
    let dailyEx = 0;
    if (rules.dailyOtHours > 0) for (const h of perDay.values()) dailyEx += Math.max(0, h - rules.dailyOtHours);
    const wOt = Math.max(0, weekdayPool - cap, dailyEx);
    const ordinary = weekdayPool - wOt;
    const weekdayOt1 = Math.min(tier, wOt), weekdayOt2 = Math.max(0, wOt - tier);
    const wknd = this.ordinaryWeekend(ordinaryDays);
    let satOt1 = 0, satOt2 = 0, satPen = 0, sunOt = 0, sunPen = 0;
    if (satHrs > 0) { if (wknd.sat) satPen = satHrs; else { satOt1 = Math.min(tier, satHrs); satOt2 = Math.max(0, satHrs - tier); } }
    if (sunHrs > 0) { if (wknd.sun) sunPen = sunHrs; else sunOt = sunHrs; }
    return { ordinary, weekdayOt1, weekdayOt2, weekdayOtTotal: wOt, satOt1, satOt2, satPen, sunOt, sunPen, ph };
  }

  /** Compute a payslip for one employee across the pay period. `computePayg`
   *  turns the taxable gross into the PAYG withholding (ATO Schedule 1). */
  private buildLines(base: number, agg: any, isFirstAider: boolean, rules: AwardRules, taxScale: number, cycleLabel: string, computePayg: (gross: number) => number,
                     extra: { cycle: { weeks: number; label: string }; leave: any[]; deductions: any[]; adjustments?: any[]; extraEarnings?: any[] } = { cycle: { weeks: 1, label: '' }, leave: [], deductions: [] }) {
    const lines: any[] = []; let sort = 0;
    const earn = (description: string, detail: string, hours: number | null, mult: number | null, amount: number, clause: string | null) =>
      lines.push({ category: 'earning', description, detail, hours: hours != null ? r2(hours) : null, rate: mult != null ? r2(base * mult) : null, amount: r2(amount), awardClause: clause, sortOrder: sort++ });

    /* ---- ORDINARY PAY: A SALARY, OR HOURS ---------------------------------
     * Pro-rata'd by the position's FTE and by the length of the period. 52
     * weeks rather than 52.18 is deliberate and is what councils pay on: a
     * fortnightly cycle is 26 pays and a weekly one is 52, and an officer whose
     * annual salary divided by 52.18 left them 0.3% short every pay would be
     * right to ask about it. */
    if (agg.salaryBasis && agg.annualSalary > 0) {
      const periodSalary = (Number(agg.annualSalary) * Number(agg.fte ?? 1) / 52) * extra.cycle.weeks;
      earn('Salary', `${cycleLabel} · $${r2(Number(agg.annualSalary)).toLocaleString()} a year`
        + (Number(agg.fte ?? 1) !== 1 ? ` at ${agg.fte} FTE` : ''), null, null, periodSalary, null);
    }
    if (agg.ordinary > 0) earn('Ordinary hours', 'base rate', agg.ordinary, 1, agg.ordinary * base, `${rules.clause('ordinary_weekly_hours')} — ordinary hours (38h week)`);
    if (agg.weekdayOt1 > 0) earn('Overtime', 'weekday · first 2h ×1.5', agg.weekdayOt1, rules.weekdayOt1, agg.weekdayOt1 * base * rules.weekdayOt1, `${rules.clause('weekday_ot_1')} — overtime`);
    if (agg.weekdayOt2 > 0) earn('Overtime', 'weekday · balance ×2', agg.weekdayOt2, rules.weekdayOt2, agg.weekdayOt2 * base * rules.weekdayOt2, `${rules.clause('weekday_ot_2')} — overtime`);
    if (agg.satOt1 > 0) earn('Saturday overtime', 'first 2h ×1.5', agg.satOt1, rules.satOt1, agg.satOt1 * base * rules.satOt1, `${rules.clause('sat_ot_1')} — Saturday overtime`);
    if (agg.satOt2 > 0) earn('Saturday overtime', 'balance ×2 (double after noon)', agg.satOt2, rules.satOt2, agg.satOt2 * base * rules.satOt2, `${rules.clause('sat_ot_2')} — Saturday overtime`);
    if (agg.satPen > 0) earn('Saturday penalty', 'ordinary hours +25%', agg.satPen, rules.satPenalty, agg.satPen * base * rules.satPenalty, `${rules.clause('sat_penalty')} — Saturday penalty`);
    if (agg.sunOt > 0) earn('Sunday overtime', 'double time', agg.sunOt, rules.sunOt, agg.sunOt * base * rules.sunOt, `${rules.clause('sun_ot')} — Sunday overtime`);
    if (agg.sunPen > 0) earn('Sunday penalty', 'ordinary hours +50%', agg.sunPen, rules.sunPenalty, agg.sunPen * base * rules.sunPenalty, `${rules.clause('sun_penalty')} — Sunday penalty`);
    if (agg.ph > 0) earn('Public holiday', 'two and a half times', agg.ph, rules.publicHoliday, agg.ph * base * rules.publicHoliday, `${rules.clause('public_holiday')} — public holidays`);
    if (isFirstAider) earn('First-aid allowance', 'nominated first-aider', null, null, rules.firstAid, `${rules.clause('first_aid_allowance')} — first-aid allowance`);
    if (agg.weekdayOtTotal > rules.mealOtThreshold) earn('Meal allowance', 'unplanned weekday overtime', 1, null, rules.meal, `${rules.clause('meal_allowance')} — meal allowance`);

    /* ---- PAID LEAVE, at the ordinary rate ---------------------------------
     * An earning like any other. The hours came off the balance when the leave
     * was APPROVED, not here, so paying it twice is not possible by paying the
     * run twice. */
    for (const l of extra.leave) {
      if (!(l.hours > 0)) continue;
      earn(l.leaveTypeName, 'paid leave taken in this period', l.hours, 1, l.hours * base, null);
    }

    /* ---- BACK PAY (WP08.05), worked out from earlier approved payslips and
     * paid in the first run that includes the employee. Taxed with this
     * period's pay; the ATO's Schedule 5 back payment method is a proposal. */
    for (const a of extra.adjustments || []) earn(a.description, 'back pay', null, null, Number(a.amount), null);
    for (const a of extra.extraEarnings || []) earn(a.description, a.detail, a.hours, null, Number(a.amount), a.clause || null);

    const gross = r2(lines.reduce((s, l) => s + l.amount, 0));

    /* ================== WHAT COMES OFF, AND IN WHAT ORDER ==================
     *
     * The order is not cosmetic, it is the tax.
     *
     *   PRE-TAX first. Salary sacrifice reduces the earnings PAYG is calculated
     *     on — that is the whole reason somebody sacrifices into super. Taking
     *     it off AFTER the tax would overwithhold from every affected person in
     *     every pay, and they would not find out until their return.
     *   Then PAYG on what is left, plus any EXTRA TAX the employee asked for,
     *     because extra withholding is tax and goes to the ATO with the rest
     *     rather than sitting beside it as a deduction.
     *   Then POST-TAX, off the net: union fees, social club, child support.
     *
     * A percentage is of GROSS, not of the reduced figure, because that is what
     * an employee means when they say "9% of my salary".
     * ===================================================================== */
    const amountOf = (d: any) => d.amountPerPay != null
      ? r2(Number(d.amountPerPay))
      : r2(gross * (Number(d.percentOfGross) / 100));

    let preTaxTotal = 0;
    for (const d of extra.deductions.filter((x) => x.kind === 'pre_tax')) {
      const amt = Math.min(amountOf(d), r2(gross - preTaxTotal));
      if (amt <= 0) continue;
      preTaxTotal = r2(preTaxTotal + amt);
      /* glAccountCode rides on the line so `approve` can credit each deduction
         to the account it is actually owed to. It is not a payslip_line column
         and is not persisted — the journal is raised from the computed run, in
         the same transaction, before the lines are written. */
      lines.push({ category: 'deduction', description: d.name, detail: 'salary sacrifice — taken before tax', hours: null, rate: null, amount: -amt, awardClause: null, sortOrder: sort++, glAccountCode: d.glAccountCode });
    }

    const taxableGross = r2(gross - preTaxTotal);
    const basePayg = computePayg(taxableGross);     // ATO Schedule 1, whole dollars
    const extraTax = extra.deductions.filter((x) => x.kind === 'extra_tax').reduce((t, d) => t + amountOf(d), 0);
    const payg = r2(basePayg + extraTax);
    lines.push({
      category: 'deduction', description: 'PAYG withholding',
      detail: `${SCALE_LABEL[taxScale] || 'Scale 2'} · ${cycleLabel} · ATO Schedule 1`
        + (preTaxTotal > 0 ? ` · on $${taxableGross.toFixed(2)} after salary sacrifice` : '')
        + (extraTax > 0 ? ` · includes $${r2(extraTax).toFixed(2)} additional tax requested` : ''),
      hours: null, rate: null, amount: -payg, awardClause: null, sortOrder: sort++,
    });

    let postTaxTotal = 0;
    for (const d of extra.deductions.filter((x) => x.kind === 'post_tax')) {
      const amt = amountOf(d);
      if (amt <= 0) continue;
      postTaxTotal = r2(postTaxTotal + amt);
      lines.push({
        category: 'deduction', description: d.name,
        detail: (d.isStatutory ? 'required by notice' : 'after tax') + (d.reference ? ` · ${d.reference}` : ''),
        hours: null, rate: null, amount: -amt, awardClause: null, sortOrder: sort++, glAccountCode: d.glAccountCode,
      });
    }

    /* SUPER IS ON THE ORDINARY TIME EARNINGS the council actually pays, which
       here is the gross after a salary sacrifice has reduced it — sacrificing
       into super does not also earn employer super on the sacrificed amount. */
    const superAmount = r2(taxableGross * rules.superRate);
    lines.push({ category: 'super', description: 'Superannuation', detail: `${r2(rules.superRate * 100)}% employer`, hours: null, rate: null, amount: superAmount, awardClause: null, sortOrder: sort++ });

    const totalDeductions = r2(preTaxTotal + payg + postTaxTotal);
    return {
      gross, deductions: totalDeductions, superAmount,
      net: r2(gross - totalDeductions),
      taxableGross, payg, preTaxTotal, postTaxTotal,
      lines,
    };
  }

  // ---- PAYG withholding engine (ATO Schedule 1 — statement of formulas) ------
  /** Load the applicable coefficient set (latest effective on/before the pay
   *  period end), grouped by scale and ordered by bracket. */
  private async paygScales(council: string, effectiveOn: string) {
    const eff = (await this.tenant.query<any>(council,
      `SELECT max(effective_from) AS "d" FROM property.payg_coefficient WHERE effective_from <= $1`, [effectiveOn]))[0]?.d;
    const rows = eff ? await this.tenant.query<any>(council,
      `SELECT scale, earnings_lt AS "lt", coeff_a AS "a", coeff_b AS "b"
         FROM property.payg_coefficient WHERE effective_from = $1 ORDER BY scale, bracket`, [eff]) : [];
    const byScale = new Map<number, any[]>();
    for (const r of rows) { const s = Number(r.scale); if (!byScale.has(s)) byScale.set(s, []); byScale.get(s)!.push({ lt: Number(r.lt), a: Number(r.a), b: Number(r.b) }); }
    return byScale;
  }
  /** Weekly withholding from weekly-equivalent earnings x (whole dollars + .99). */
  private weeklyWithhold(brackets: any[], x: number): number {
    if (!brackets || !brackets.length) return 0;
    for (const c of brackets) if (x < c.lt) return Math.max(0, c.a * x - c.b);
    const last = brackets[brackets.length - 1];
    return Math.max(0, last.a * x - last.b);
  }
  /** Period withholding: convert the period gross to a weekly equivalent, apply
   *  the weekly formula, scale back to the period, round to the nearest dollar.
   *  weeks = 1 (weekly), 2 (fortnightly), or 13/3 (monthly), per ATO method. */
  private periodWithhold(brackets: any[], gross: number, weeks: number): number {
    if (gross <= 0 || weeks <= 0) return 0;
    const weeklyEquiv = Math.floor(gross / weeks) + 0.99;   // ignore cents, add 99c
    const y = this.weeklyWithhold(brackets, weeklyEquiv);
    return Math.round(y * weeks);                            // whole dollars
  }
  /** How many "weeks" the pay run's period represents, for the ATO conversion. */
  private periodWeeks(periodStart: string, periodEnd: string): { weeks: number; label: string } {
    const days = Math.round((Date.parse(periodEnd + 'T00:00:00Z') - Date.parse(periodStart + 'T00:00:00Z')) / 86400000) + 1;
    if (days <= 10) return { weeks: 1, label: 'weekly' };
    if (days <= 20) return { weeks: 2, label: 'fortnightly' };
    return { weeks: 13 / 3, label: 'monthly' };
  }

  private async ratesAndHolidays(council: string, asAt: string | null = null) {
    const rates = await this.tenant.query<any>(council, `SELECT grade, step, hourly_rate AS "hourlyRate" FROM property.pay_rate`);
    const rateMap = new Map<string, number>();
    for (const r of rates) rateMap.set(`${r.grade}|${r.step}`, Number(r.hourlyRate));
    /* WF-B1: the rates in force at the end of the period, from the approved
       dated schedules, over the rates in force today. A period before a
       schedule's date is paid at the rates before it. */
    if (asAt) {
      const sched = await this.tenant.query<any>(council,
        `SELECT DISTINCT ON (d.grade, d.step) d.grade, d.step, d.hourly_rate AS "hourlyRate"
           FROM property.pay_rate_dated d JOIN property.pay_rate_schedule s ON s.effective_from = d.effective_from
          WHERE s.status IN ('approved','applied') AND d.effective_from <= $1
          ORDER BY d.grade, d.step, d.effective_from DESC`, [asAt]);
      for (const r of sched) rateMap.set(`${r.grade}|${r.step}`, Number(r.hourlyRate));
    }
    /* ---------------------------------------------------------------------
     * WHICH ROWS IN property.public_holiday ARE ACTUALLY PAID AT 2.5x.
     *
     * This used to read every row, which was the only thing it could do: before
     * migration 0202 the table was a bare list of dates and could not say what
     * kind of day a row described. It now can, and three of the four kinds must
     * NOT attract cl. 22:
     *
     *   • holiday_kind = 'bank' — the NSW and ACT August bank holiday, and
     *     Tasmania's Easter Tuesday. Real days, gazetted, and not public holidays
     *     for council staff. Paying them at two and a half times is money out the
     *     door for a day nobody was entitled to.
     *   • holiday_kind = 'part_day' — South Australia's and the Northern
     *     Territory's 7pm Christmas Eve holidays, Queensland's 6pm one. The
     *     award interpreter works in whole days, so counting one here would pay
     *     the whole of Christmas Eve at 2.5x instead of the evening.
     *   • is_observed = false — a day the council has decided it does not
     *     observe, or an imported regional holiday nobody has confirmed applies
     *     here yet. The row is kept so the decision is visible; it is not paid.
     *
     * A 'regional' day that somebody HAS switched on is paid, because that is
     * precisely what switching it on means.
     *
     * Scoped to the council's own jurisdiction, because the register now holds
     * more than one state's holidays and Victoria's Melbourne Cup is not a
     * public holiday in Armidale. `property.council_state_code()` (migration
     * 0202) is what reads that: the Council Identity screen allows free text, so
     * a council may have "New South Wales" in the column rather than "NSW", and
     * a bare string comparison would silently find no holidays at all.
     * ------------------------------------------------------------------- */
    const hols = await this.tenant.query<any>(council,
      `SELECT h.holiday_date AS "d"
         FROM property.public_holiday h
        WHERE h.is_observed
          AND h.holiday_kind IN ('public', 'regional')
          AND h.jurisdiction = property.council_state_code()`);
    return { rateMap, holidays: new Set(hols.map((h) => h.d)) };
  }

  private baseRate(rateMap: Map<string, number>, grade?: string, step?: number): number {
    if (grade && step != null && rateMap.has(`${grade}|${step}`)) return rateMap.get(`${grade}|${step}`)!;
    if (grade) { // fall back to the nearest step for that grade
      for (let s = (step || 4); s >= 1; s--) if (rateMap.has(`${grade}|${s}`)) return rateMap.get(`${grade}|${s}`)!;
    }
    return 40; // safe default
  }

  /** Everybody who is to be paid for the run's period, with a computed payslip. */
  /** The award buckets for one week of entries, as the export names them;
   *  used to price a timesheet correction as the difference it makes. */
  async interpretEntries(council: string, entries: any[], ordinaryDays: string, weekEnding: string): Promise<Record<string, number>> {
    const { holidays } = await this.ratesAndHolidays(council);
    const rules = await this.awardRules(council, weekEnding);
    const a = this.week(entries.filter((e) => !(e.isAbsent ?? e.is_absent)), holidays, ordinaryDays || 'mon-fri', rules);
    return { ORD: r2(a.ordinary), OT15: r2(a.weekdayOt1 + a.satOt1), OT20: r2(a.weekdayOt2 + a.satOt2 + a.sunOt), SAT: r2(a.satPen), SUN: r2(a.sunPen), PH: r2(a.ph) };
  }

  /** WF-A3: the award-interpreted hours for a pay group and period, from
   *  APPROVED timesheets and approved leave, one row per employee, week and
   *  bucket, for a council whose pay is calculated by an external payroll. */
  async interpretedHours(council: string, payGroupId: string | null, from: string, to: string) {
    const { holidays } = await this.ratesAndHolidays(council);
    const rules = await this.awardRules(council, to);
    const sheets = await this.tenant.query<any>(council,
      `SELECT ts.id, ts.employee_id AS "employeeId", ts.week_ending::text AS "weekEnding", e.employee_number AS "employeeNumber", e.ordinary_days AS "ordinaryDays", e.cost_centre_code AS "costCentre"
         FROM property.timesheet ts JOIN property.employee e ON e.id = ts.employee_id
        WHERE ts.week_ending BETWEEN $1 AND $2 AND ts.status = 'approved' AND ($3::uuid IS NULL OR e.pay_group_id = $3::uuid)
        ORDER BY e.employee_number, ts.week_ending`, [from, to, payGroupId]);
    const out: any[] = [];
    for (const s of sheets) {
      const { agg: a, x } = await this.analyseSheet(council, s, holidays, rules);
      const b: Record<string, number> = { ORD: a.ordinary, OT15: a.weekdayOt1 + a.satOt1, OT20: a.weekdayOt2 + a.satOt2 + a.sunOt, SAT: a.satPen, SUN: a.sunPen, PH: a.ph,
        AFT: x.afternoon, NIGHT: x.night, CALLOUT: x.callout, STANDBY: x.standby, BROKEN: x.broken, TOIL_BANK: x.toilBank, RDO_BANK: x.rdoBank, EXCESS: x.excess,
        HD: x.hd.reduce((t: number, h: any) => t + h.weighted, 0) };
      for (const al of x.allowances) b['AL_' + al.code] = (b['AL_' + al.code] || 0) + al.qty;
      for (const [bucket, hours] of Object.entries(b)) if (hours > 0) out.push({ employeeId: s.employeeId, employeeNumber: s.employeeNumber, costCentre: s.costCentre, workDate: s.weekEnding, bucket, hours: r2(hours) });
    }
    const leave = await this.tenant.query<any>(council,
      `SELECT lr.employee_id AS "employeeId", e.employee_number AS "employeeNumber", e.cost_centre_code AS "costCentre", lr.start_date::text AS "workDate", 'LV_' || t.code AS bucket, lr.hours
         FROM property.leave_request lr JOIN property.leave_type t ON t.id = lr.leave_type_id JOIN property.employee e ON e.id = lr.employee_id
        WHERE lr.status IN ('approved','taken') AND lr.start_date BETWEEN $1 AND $2 AND ($3::uuid IS NULL OR e.pay_group_id = $3::uuid)
        ORDER BY e.employee_number, lr.start_date`, [from, to, payGroupId]);
    for (const l of leave) out.push({ ...l, hours: r2(Number(l.hours)) });
    return out;
  }

  /* =========================================================================
   * WHAT A WEEK'S TIMESHEET EARNS BESIDES ITS HOUR BUCKETS (M12 WF-B4 to WF-B11)
   *
   * Call-outs (paid at least the minimum, at the call-out rate) and standby
   * days are taken out before the ordinary interpretation. Afternoon and night
   * penalties and broken shifts are read from the work lines. Overtime is
   * banked as time in lieu when the timesheet says so, and for staff not paid
   * overtime it becomes excess time, treated as the employee's record says.
   * RDO accrues per day worked on a 19 day month. Higher duties approved for
   * the week pay the difference on the hours. Allowances come from claims on
   * the timesheet and from the employee's standing allowances.
   * ========================================================================= */
  private async analyseSheet(council: string, s: any, holidays: Set<string>, rules: AwardRules, filter: { only?: string; exclude?: string[]; instrument?: string | null } = {},
                             override: { entries: any[]; emp: any; sheet: any } | null = null) {
    /* WP08.04: with no filter every line is read; `only` reads one second
       instrument's lines; `exclude` reads every line except those of the
       second instruments, which is the primary instrument's week.
       WF-B14: a scenario passes its lines and settings in `override`, and
       nothing is read from a timesheet. */
    const entries = override ? override.entries : await this.tenant.query<any>(council,
      `SELECT work_date::text AS "workDate", start_min AS "startMin", end_min AS "endMin", break_min AS "breakMin", COALESCE(kind,'work') AS kind, is_absent AS "isAbsent",
              work_type AS "workType", location
         FROM property.timesheet_entry WHERE timesheet_id=$1
          AND ($2::uuid IS NULL OR instrument_id = $2::uuid)
          AND (instrument_id IS NULL OR NOT (instrument_id = ANY($3::uuid[])))`, [s.id, filter.only || null, filter.exclude || []]);
    const [emp] = override ? [override.emp] : await this.tenant.query<any>(council,
      `SELECT COALESCE(overtime_eligible, true) AS ot, excess_time_treatment AS excess, rdo_pattern AS rdo, COALESCE(shift_worker, false) AS shift FROM property.employee WHERE id=$1`, [s.employeeId]);
    const [sheet] = override ? [override.sheet] : await this.tenant.query<any>(council, `SELECT overtime_as_toil AS toil, banked_in_run AS banked FROM property.timesheet WHERE id=$1`, [s.id]);
    const hrsOf = (e: any) => e.startMin == null || e.endMin == null ? 0 : Math.max(0, (e.endMin - e.startMin - (e.breakMin || 0)) / 60);
    const work = entries.filter((e) => e.kind === 'work' && !e.isAbsent);
    const agg: any = this.week(work, holidays, s.ordinaryDays, rules);
    const x: any = { afternoon: 0, night: 0, broken: 0, callout: 0, standby: 0, toilBank: 0, rdoBank: 0, excess: 0, excessPay: 0, hd: [] as any[], allowances: [] as any[], custom: [] as any[] };
    /* WF-B2: the council's own rules, with conditions, approved and in force
       on the line's date. */
    const custom = await this.tenant.query<any>(council,
      `SELECT code, name, conditions, outcome, amount, clause, effective_from::text AS "from", effective_to::text AS "to", instrument
         FROM property.award_custom_rule WHERE status='approved'`);
    if (custom.length) {
      for (const e of entries.filter((e: any) => !e.isAbsent)) {
        const h = hrsOf(e);
        for (const r of custom) {
          if (e.workDate < r.from || (r.to && e.workDate > r.to)) continue;
          if (r.instrument && r.instrument !== (filter.instrument ?? null)) continue;
          if (!PayrollService.ruleMatches(r.conditions || {}, e, h, holidays.has(e.workDate), this.dow(e.workDate))) continue;
          x.custom.push({ code: r.code, name: r.name, clause: r.clause, outcome: r.outcome, amount: Number(r.amount), hours: h });
        }
      }
    }
    for (const e of entries.filter((e) => e.kind === 'callout')) x.callout += Math.max(hrsOf(e), rules.calloutMin);
    x.standby = new Set(entries.filter((e) => e.kind === 'standby').map((e) => e.workDate)).size;
    const byDay = new Map<string, any[]>();
    for (const e of work) {
      const d = this.dow(e.workDate);
      if (d === 0 || d === 6 || holidays.has(e.workDate)) continue;
      const h = hrsOf(e);
      if (emp?.shift) { if (e.startMin != null && e.startMin < 360) x.night += h; else if (e.endMin != null && e.endMin > 1110) x.afternoon += h; }
      if (!byDay.has(e.workDate)) byDay.set(e.workDate, []);
      byDay.get(e.workDate)!.push(e);
    }
    for (const list of emp?.shift ? byDay.values() : []) {
      const sorted = list.filter((e) => e.startMin != null).sort((p: any, q: any) => p.startMin - q.startMin);
      for (let i = 1; i < sorted.length; i++) if (sorted[i].startMin - sorted[i - 1].endMin >= 60) { x.broken++; break; }
    }
    const otWeighted = agg.weekdayOt1 * rules.weekdayOt1 + agg.weekdayOt2 * rules.weekdayOt2 + agg.satOt1 * rules.satOt1 + agg.satOt2 * rules.satOt2 + agg.sunOt * rules.sunOt;
    const otHours = agg.weekdayOt1 + agg.weekdayOt2 + agg.satOt1 + agg.satOt2 + agg.sunOt;
    const zeroOt = () => { agg.weekdayOt1 = 0; agg.weekdayOt2 = 0; agg.satOt1 = 0; agg.satOt2 = 0; agg.sunOt = 0; agg.weekdayOtTotal = 0; };
    if (!emp?.ot && otHours > 0) {
      x.excess = r2(otHours);
      if (emp.excess === 'toil') x.toilBank += otHours; else if (emp.excess === 'pay') x.excessPay = otHours;
      zeroOt();
    } else if (sheet?.toil && otHours > 0) {
      x.toilBank += otWeighted;
      zeroOt();
    }
    if (emp?.rdo) x.rdoBank = r2([...byDay.keys()].length * rules.rdoDaily);
    const weighted = agg.ordinary + agg.weekdayOt1 * rules.weekdayOt1 + agg.weekdayOt2 * rules.weekdayOt2 + agg.satOt1 * rules.satOt1 + agg.satOt2 * rules.satOt2
      + agg.satPen * rules.satPenalty + agg.sunOt * rules.sunOt + agg.sunPen * rules.sunPenalty + agg.ph * rules.publicHoliday;
    const hd = await this.tenant.query<any>(council,
      `SELECT h.id, COALESCE(h.hourly_rate, pr.hourly_rate) AS rate, h.grade, h.step FROM property.higher_duties h LEFT JOIN property.pay_rate pr ON pr.grade=h.grade AND pr.step=h.step
        WHERE h.employee_id=$1 AND h.status='approved' AND h.from_date <= $2::date AND h.to_date >= ($2::date - 6) ORDER BY rate DESC NULLS LAST LIMIT 1`, [s.employeeId, s.weekEnding]);
    if (hd[0]?.rate) x.hd.push({ rate: Number(hd[0].rate), weighted: r2(weighted), label: hd[0].grade ? `grade ${hd[0].grade}${hd[0].step ? ` step ${hd[0].step}` : ''}` : 'higher rate' });
    const workedDays = byDay.size + new Set(work.filter((e) => [0, 6].includes(this.dow(e.workDate)) || holidays.has(e.workDate)).map((e) => e.workDate)).size;
    const workedHours = work.reduce((t, e) => t + hrsOf(e), 0);
    const claims = await this.tenant.query<any>(council,
      `SELECT t.code, t.name, t.rate, t.unit, sum(c.quantity) AS qty FROM property.timesheet_allowance_claim c JOIN property.allowance_type t ON t.id=c.allowance_type_id WHERE c.timesheet_id=$1 GROUP BY t.code, t.name, t.rate, t.unit`, [s.id]);
    for (const c of claims) x.allowances.push({ code: c.code, name: c.name, qty: Number(c.qty), amount: r2(Number(c.qty) * Number(c.rate)), detail: `claimed, ${Number(c.qty)} ${String(c.unit).replace('per_', '').replace('each', '')}`.trim() });
    const standing = await this.tenant.query<any>(council,
      `SELECT t.code, t.name, t.rate, t.unit FROM property.employee_allowance a JOIN property.allowance_type t ON t.id=a.allowance_type_id
        WHERE a.employee_id=$1 AND t.is_active AND a.start_date <= $2::date AND (a.end_date IS NULL OR a.end_date >= ($2::date - 6))`, [s.employeeId, s.weekEnding]);
    for (const t of standing) {
      const qty = t.unit === 'per_day' ? workedDays : t.unit === 'per_hour' ? r2(workedHours) : t.unit === 'per_week' ? (workedHours > 0 ? 1 : 0) : 0;
      if (qty > 0) x.allowances.push({ code: t.code, name: t.name, qty, amount: r2(qty * Number(t.rate)), detail: `standing, ${qty} ${String(t.unit).replace('per_', '')}` });
    }
    return { agg, x, banked: !!sheet?.banked };
  }

  /** WF-B2: whether a timesheet line meets a council rule's conditions. Every
   *  condition given must hold; a condition left out does not restrict. */
  static ruleMatches(c: any, e: any, hours: number, isHoliday: boolean, dow: number): boolean {
    if (Array.isArray(c.days) && c.days.length && !c.days.map(Number).includes(dow)) return false;
    if (c.publicHoliday === true && !isHoliday) return false;
    if (c.publicHoliday === false && isHoliday) return false;
    if (c.kind && (e.kind || 'work') !== c.kind) return false;
    if (c.startBefore != null && !(e.startMin != null && e.startMin < Number(c.startBefore))) return false;
    if (c.endAfter != null && !(e.endMin != null && e.endMin > Number(c.endAfter))) return false;
    if (c.workType && String(e.workType || '').toLowerCase() !== String(c.workType).toLowerCase()) return false;
    if (c.locationContains && !String(e.location || '').toLowerCase().includes(String(c.locationContains).toLowerCase())) return false;
    if (c.minHours != null && !(hours >= Number(c.minHours))) return false;
    return true;
  }

  private static mergeExtras(into: any, x: any) {
    if (!into) return { ...x, hd: [...x.hd], allowances: [...x.allowances], instr: [...(x.instr || [])], custom: [...(x.custom || [])] };
    for (const k of ['afternoon', 'night', 'broken', 'callout', 'standby', 'toilBank', 'rdoBank', 'excess', 'excessPay']) into[k] = r2((into[k] || 0) + (x[k] || 0));
    into.hd.push(...x.hd); into.allowances.push(...x.allowances); (into.instr = into.instr || []).push(...(x.instr || [])); (into.custom = into.custom || []).push(...(x.custom || []));
    return into;
  }

  /** The extra earnings lines for an employee's period, at their base rate. */
  private extraEarnings(x: any, base: number, rules: AwardRules) {
    const out: any[] = [];
    const add = (description: string, detail: string, hours: number | null, amount: number, clause: string) => { if (amount > 0) out.push({ description, detail, hours, amount: r2(amount), clause }); };
    if (!x) return out;
    add('Afternoon shift penalty', `${r2(rules.afternoonPenalty * 100)}% on hours finishing after 6.30pm`, r2(x.afternoon), x.afternoon * base * rules.afternoonPenalty, rules.clause('afternoon_penalty'));
    add('Night shift penalty', `${r2(rules.nightPenalty * 100)}% on hours starting before 6am`, r2(x.night), x.night * base * rules.nightPenalty, rules.clause('night_penalty'));
    add('Broken shift allowance', `${x.broken} broken shift(s)`, null, x.broken * rules.brokenShift, rules.clause('broken_shift_allowance'));
    add('Call-out', `at least ${rules.calloutMin} hours at ${rules.calloutRate} times`, r2(x.callout), x.callout * base * rules.calloutRate, rules.clause('callout_rate'));
    add('Standby allowance', `${x.standby} day(s) on standby`, null, x.standby * rules.standby, rules.clause('standby_allowance'));
    add('Excess time', 'hours over the week paid at the ordinary rate', r2(x.excessPay), x.excessPay * base, 'Council policy on excess time');
    for (const h of x.hd) add('Higher duties', `difference to the ${h.label} rate`, h.weighted, Math.max(0, h.rate - base) * h.weighted, 'Higher duties');
    for (const a of x.allowances) add(a.name, a.detail, null, a.amount, 'Allowance catalogue');
    if (x.toilOverCap > 0) add('Time in lieu over the cap', 'paid instead of banked', r2(x.toilOverCap), x.toilOverCap * base, 'Time in lieu');
    if (x.rdoOverCap > 0) add('RDO over the cap', 'paid instead of banked', r2(x.rdoOverCap), x.rdoOverCap * base, 'Rostered days off');
    for (const l of x.instr || []) add(l.description, l.detail, l.hours, l.amount, l.clause);
    /* WF-B2: the council's own rules, totalled per rule for the period. */
    const byRule = new Map<string, any>();
    for (const c of x.custom || []) {
      const t = byRule.get(c.code) || { ...c, lines: 0, hours: 0, total: 0 };
      t.lines++; t.hours += c.hours;
      t.total += c.outcome === 'per_hour' ? c.hours * c.amount : c.outcome === 'per_line' ? c.amount : c.hours * base * (c.amount / 100);
      byRule.set(c.code, t);
    }
    for (const t of byRule.values()) {
      const detail = t.outcome === 'per_hour' ? `${r2(t.hours)}h at ${r2(t.amount)}` : t.outcome === 'per_line' ? `${t.lines} x ${r2(t.amount)}` : `${r2(t.amount)}% on ${r2(t.hours)}h`;
      add(t.name, detail, t.outcome === 'per_line' ? null : r2(t.hours), t.total, t.clause || 'Council rule');
    }
    return out;
  }

  /** WP08.04: the earnings for hours worked under a second instrument, as
   *  their own lines naming it, under its rules and at its rate. */
  private instrumentLines(agg: any, base: number, rules: AwardRules, name: string) {
    const out: any[] = [];
    const add = (what: string, hours: number, mult: number, code: string) => {
      if (hours > 0) out.push({ description: `${what} (${name})`, detail: `${r2(hours)}h at ${r2(base)} x ${mult}`, hours: r2(hours), amount: r2(hours * base * mult), clause: `${name}: ${rules.clause(code)}` });
    };
    add('Ordinary hours', agg.ordinary, 1, 'ordinary_weekly_hours');
    add('Overtime', agg.weekdayOt1, rules.weekdayOt1, 'weekday_ot_1');
    add('Overtime', agg.weekdayOt2, rules.weekdayOt2, 'weekday_ot_2');
    add('Saturday overtime', agg.satOt1, rules.satOt1, 'sat_ot_1');
    add('Saturday overtime', agg.satOt2, rules.satOt2, 'sat_ot_2');
    add('Saturday penalty', agg.satPen, rules.satPenalty, 'sat_penalty');
    add('Sunday overtime', agg.sunOt, rules.sunOt, 'sun_ot');
    add('Sunday penalty', agg.sunPen, rules.sunPenalty, 'sun_penalty');
    add('Public holiday', agg.ph, rules.publicHoliday, 'public_holiday');
    return out;
  }

  /**
   * WF-B14: work out a scenario: a week of lines and the employee's settings,
   * under the rule set (and instrument) in force on a date, at a base rate,
   * through the same engine a pay run uses, without touching a timesheet.
   * Returns the hour buckets and the earnings lines.
   */
  public async runScenario(council: string, sc: { asAt: string; instrument?: string | null; baseRate: number; ordinaryDays?: string; lines: any[];
                                         overtimeEligible?: boolean; shiftWorker?: boolean; excess?: string; overtimeAsToil?: boolean; isFirstAider?: boolean }) {
    const { holidays } = await this.ratesAndHolidays(council, sc.asAt);
    const rules = await this.awardRules(council, sc.asAt, sc.instrument || null);
    const entries = (sc.lines || []).map((l: any) => ({ workDate: String(l.workDate), startMin: l.startMin == null ? null : Number(l.startMin), endMin: l.endMin == null ? null : Number(l.endMin),
      breakMin: Number(l.breakMin || 0), kind: l.kind || 'work', isAbsent: false, workType: l.workType || null, location: l.location || null }));
    const weekEnding = entries.map((e: any) => e.workDate).sort().pop() || sc.asAt;
    const { agg, x } = await this.analyseSheet(council, { id: null, employeeId: null, weekEnding, ordinaryDays: sc.ordinaryDays || 'mon-fri' }, holidays, rules,
      { instrument: sc.instrument || null },
      { entries, emp: { ot: sc.overtimeEligible !== false, excess: sc.excess || 'toil', rdo: null, shift: !!sc.shiftWorker }, sheet: { toil: !!sc.overtimeAsToil, banked: false } });
    const base = Number(sc.baseRate);
    const calc = this.buildLines(base, agg, !!sc.isFirstAider, rules, 2, 'weekly', () => 0,
      { cycle: { weeks: 1, label: 'weekly' }, leave: [], deductions: [], extraEarnings: this.extraEarnings(x, base, rules) });
    const lines = (calc.lines || []).filter((l: any) => l.category === 'earning').map((l: any) => ({ description: l.description, detail: l.detail, hours: l.hours, amount: Number(l.amount), clause: l.awardClause }));
    return {
      hours: { ordinary: r2(agg.ordinary), overtime: r2(agg.weekdayOt1 + agg.weekdayOt2 + agg.satOt1 + agg.satOt2 + agg.sunOt), saturday: r2(agg.satOt1 + agg.satOt2 + agg.satPen), sunday: r2(agg.sunOt + agg.sunPen), publicHoliday: r2(agg.ph), toilBanked: r2(x.toilBank || 0) },
      lines, total: r2(lines.reduce((t: number, l: any) => t + l.amount, 0)),
    };
  }

  /** WF-F6: an approved run worked out again under the rules and timesheets
   *  as they now stand, earnings only (back pay already paid is left out), per
   *  employee, beside what was paid. */
  async recalcRun(council: string, runId: string) {
    const [run] = await this.tenant.query<any>(council, `SELECT id, reference, period_start::text AS "periodStart", period_end::text AS "periodEnd", pay_group_id AS "payGroupId", status FROM property.pay_run WHERE id=$1`, [runId]);
    if (!run) throw new NotFoundException('Pay run not found');
    const now = await this.computeRun(council, run);
    const paid = await this.tenant.query<any>(council,
      `SELECT ps.employee_id AS "employeeId", COALESCE(sum(pl.amount) FILTER (WHERE pl.category='earning' AND COALESCE(pl.detail,'') <> 'back pay'),0) AS earn
         FROM property.payslip ps LEFT JOIN property.payslip_line pl ON pl.payslip_id=ps.id WHERE ps.pay_run_id=$1 GROUP BY ps.employee_id`, [runId]);
    const paidBy = new Map(paid.map((p) => [p.employeeId, Number(p.earn)]));
    return now.map((p: any) => ({ employeeId: p.employeeId, name: p.name, paid: r2(paidBy.get(p.employeeId) || 0),
      now: r2(p.lines.filter((l: any) => l.category === 'earning' && l.detail !== 'back pay').reduce((t: number, l: any) => t + Number(l.amount), 0)) }))
      .map((x: any) => ({ ...x, difference: r2(x.now - x.paid), run: run.reference }));
  }

  private async computeRun(council: string, run: any) {
    const { rateMap, holidays } = await this.ratesAndHolidays(council, run.periodEnd);
    const scales = await this.paygScales(council, run.periodEnd);
    const rules = await this.awardRules(council, run.periodEnd);
    const cycle = this.periodWeeks(run.periodStart, run.periodEnd);

    /* ============ THE SALARIED STAFF, WHO COULD NOT BE PAID AT ALL ==========
     *
     * This method selected FROM property.timesheet and nothing else, so an
     * employee with no timesheet in the period produced no payslip — and there
     * was no annual salary column in the schema to pay them from. Every
     * director, every planner and most of the office is salaried, so a council
     * could not have run its first pay.
     *
     * A SALARY IS NOT A SECOND KIND OF EMPLOYEE. It says where the ORDINARY pay
     * comes from. A salaried officer who works a public holiday still gets the
     * award penalty for it, out of the same engine, from the timesheet they
     * filled in — so the two are added, not chosen between.
     * ===================================================================== */
    const salaried = await this.tenant.query<any>(council,
      `SELECT e.id AS "employeeId", e.first_name AS "firstName", e.last_name AS "lastName",
              e.is_first_aider AS "isFirstAider", e.tax_scale AS "taxScale", e.ordinary_days AS "ordinaryDays",
              e.annual_salary AS "annualSalary", COALESCE(p.fte, 1.0) AS fte,
              p.grade, p.step, p.title AS "positionTitle", ou.name AS "unit"
         FROM property.employee e
         LEFT JOIN property.position p ON p.id = e.position_id
         LEFT JOIN property.org_unit ou ON ou.id = p.org_unit_id
        WHERE e.pay_basis = 'salary' AND e.status <> 'terminated'
          AND e.annual_salary IS NOT NULL AND e.annual_salary > 0
          AND (e.start_date IS NULL OR e.start_date <= $2)
          AND (e.end_date IS NULL OR e.end_date >= $1)
          AND ($3::uuid IS NULL OR e.pay_group_id = $3::uuid)
        ORDER BY e.last_name`, [run.periodStart, run.periodEnd, run.payGroupId || null]);

    const sheets = await this.tenant.query<any>(council,
      `SELECT ts.id, ts.employee_id AS "employeeId", ts.week_ending AS "weekEnding",
              e.first_name AS "firstName", e.last_name AS "lastName", e.is_first_aider AS "isFirstAider",
              e.tax_scale AS "taxScale", e.ordinary_days AS "ordinaryDays",
              p.grade, p.step, p.title AS "positionTitle", ou.name AS "unit"
         FROM property.timesheet ts
         JOIN property.employee e ON e.id = ts.employee_id
         LEFT JOIN property.position p ON p.id = e.position_id
         LEFT JOIN property.org_unit ou ON ou.id = p.org_unit_id
        WHERE ts.week_ending BETWEEN $1 AND $2 AND (ts.status = 'approved' OR (ts.status = 'submitted' AND NOT EXISTS (SELECT 1 FROM property.approval_kind vk WHERE vk.code='timesheet' AND vk.final_position_id IS NOT NULL)))
          AND ($3::uuid IS NULL OR e.pay_group_id = $3::uuid)
        ORDER BY e.last_name`, [run.periodStart, run.periodEnd, run.payGroupId || null]);

    const BK = () => ({ ordinary: 0, weekdayOt1: 0, weekdayOt2: 0, weekdayOtTotal: 0, satOt1: 0, satOt2: 0, satPen: 0, sunOt: 0, sunPen: 0, ph: 0 });
    const byEmp = new Map<string, any>();
    /* The salaried staff go in FIRST, so that a salaried officer who also filed
       a timesheet lands on the same row and gets both. */
    for (const sal of salaried) {
      byEmp.set(sal.employeeId, { ...sal, ...BK(), salaryBasis: true, fte: Number(sal.fte), annualSalary: Number(sal.annualSalary) });
    }
    /* WP08.04: the instruments covering each employee in the period. The
       primary one decides the rules for the hours on lines naming none; each
       other instrument's hours are interpreted on their own. */
    const instruments = await this.tenant.query<any>(council,
      `SELECT id, employee_id AS "employeeId", instrument, is_primary AS "isPrimary", grade, step, hourly_rate AS "hourlyRate"
         FROM property.employee_instrument
        WHERE from_date <= $2 AND (to_date IS NULL OR to_date >= $1)`, [run.periodStart, run.periodEnd]);
    const instrById = new Map(instruments.map((i: any) => [i.id, i]));
    const primaryOf = new Map<string, any>(); for (const i of instruments) if (i.isPrimary) primaryOf.set(i.employeeId, i);
    const rulesCache = new Map<string, AwardRules>();
    const rulesFor = async (name: string | null) => {
      if (!name) return rules;
      if (!rulesCache.has(name)) rulesCache.set(name, await this.awardRules(council, run.periodEnd, name));
      return rulesCache.get(name)!;
    };
    for (const s of sheets) {
      const sheet = { ...s, weekEnding: String(s.weekEnding instanceof Date ? s.weekEnding.toISOString() : s.weekEnding).slice(0, 10) };
      const primary = primaryOf.get(s.employeeId) || null;
      const others = (await this.tenant.query<any>(council,
        `SELECT DISTINCT instrument_id AS id FROM property.timesheet_entry WHERE timesheet_id=$1 AND instrument_id IS NOT NULL`, [s.id]))
        .map((r: any) => r.id).filter((id: string) => id !== primary?.id && instrById.has(id));
      const primaryRules = await rulesFor(primary?.instrument || null);
      const { agg, x, banked } = await this.analyseSheet(council, sheet, holidays, primaryRules, { exclude: others, instrument: primary?.instrument || null });
      x.instr = x.instr || [];
      for (const id of others) {
        const ins: any = instrById.get(id);
        const r = await rulesFor(ins.instrument);
        const part = await this.analyseSheet(council, sheet, holidays, r, { only: id, instrument: ins.instrument });
        x.custom.push(...(part.x.custom || []));
        const rate = ins.hourlyRate != null ? Number(ins.hourlyRate) : this.baseRate(rateMap, ins.grade || s.grade, ins.step || s.step);
        x.instr.push(...this.instrumentLines(part.agg, rate, r, ins.instrument));
      }
      let emp = byEmp.get(s.employeeId);
      if (!emp) { emp = { ...s, ...BK() }; byEmp.set(s.employeeId, emp); }
      if (primary) emp.instrument = primary.instrument;
      for (const k of Object.keys(BK())) emp[k] += (agg as any)[k];
      /* A sheet already banked in an approved run banks nothing again. */
      if (banked) { x.toilBank = 0; x.rdoBank = 0; }
      emp.extras = PayrollService.mergeExtras(emp.extras, x);
      (emp.sheetIds = emp.sheetIds || []).push(s.id);
    }
    /* THE BANK CAPS (WF-B4, WF-B5): time in lieu or RDO that would take the
       bank past its cap is paid instead of banked. */
    const caps = new Map((await this.tenant.query<any>(council, `SELECT code, id, cap_hours FROM property.leave_type WHERE code IN ('TOIL','RDO')`)).map((t: any) => [t.code, t]));
    for (const emp of byEmp.values()) {
      const x = emp.extras; if (!x) continue;
      for (const [code, key, over] of [['TOIL', 'toilBank', 'toilOverCap'], ['RDO', 'rdoBank', 'rdoOverCap']] as const) {
        const t: any = caps.get(code); if (!t || !(x[key] > 0) || t.cap_hours == null) continue;
        const bal = Number((await this.tenant.query<any>(council, `SELECT COALESCE(balance_hours,0) AS b FROM property.leave_balance WHERE employee_id=$1 AND leave_type_id=$2`, [emp.employeeId, t.id]))[0]?.b || 0);
        const room = Math.max(0, Number(t.cap_hours) - bal);
        if (x[key] > room) { x[over] = r2(x[key] - room); x[key] = r2(room); }
      }
    }

    /* ---- PAID LEAVE, which could not appear on a payslip at all -----------
     * The STP schema has carried a year-to-date paid-leave figure since Phase 2
     * was built, fed from payslip lines the engine never produced — so it
     * reported zero and reconciled perfectly. Now that leave is a quantity
     * (migration 0290) it is an earning like any other, and the hours come off
     * the balance when the leave is approved rather than when it is paid. */
    const leave = await this.tenant.query<any>(council,
      `SELECT lr.employee_id AS "employeeId", t.name AS "leaveTypeName", t.code AS "leaveTypeCode",
              SUM(lr.hours)::numeric AS hours
         FROM property.leave_request lr
         JOIN property.leave_type t ON t.id = lr.leave_type_id
        WHERE lr.status IN ('approved','taken') AND t.paid
          AND lr.start_date BETWEEN $1 AND $2
        GROUP BY lr.employee_id, t.name, t.code
        ORDER BY t.name`, [run.periodStart, run.periodEnd]);
    const leaveByEmp = new Map<string, any[]>();
    for (const l of leave) {
      if (!leaveByEmp.has(l.employeeId)) leaveByEmp.set(l.employeeId, []);
      leaveByEmp.get(l.employeeId)!.push({ ...l, hours: Number(l.hours) });
    }

    /* ---- WHAT COMES OFF, BESIDES PAYG ------------------------------------
     * Loaded once for the whole run rather than per employee: a council of six
     * hundred staff with three deductions each is eighteen hundred round trips
     * the other way. */
    const deductions = await this.tenant.query<any>(council,
      `SELECT d.employee_id AS "employeeId", t.code, t.name, t.kind, t.gl_account_code AS "glAccountCode",
              t.is_statutory AS "isStatutory",
              d.amount_per_pay AS "amountPerPay", d.percent_of_gross AS "percentOfGross", d.reference
         FROM property.employee_deduction d
         JOIN property.payroll_deduction_type t ON t.id = d.deduction_type_id
        WHERE t.is_active AND d.start_date <= $2 AND (d.end_date IS NULL OR d.end_date >= $1)
        ORDER BY t.sort_order, t.name`, [run.periodStart, run.periodEnd]);
    const dedByEmp = new Map<string, any[]>();
    for (const d of deductions) {
      if (!dedByEmp.has(d.employeeId)) dedByEmp.set(d.employeeId, []);
      dedByEmp.get(d.employeeId)!.push(d);
    }
    const adjustments = byEmp.size ? await this.tenant.query<any>(council,
      `SELECT id, employee_id AS "employeeId", description, amount FROM property.pay_adjustment WHERE status='pending' AND employee_id = ANY($1::uuid[]) ORDER BY created_at`, [[...byEmp.keys()]]) : [];
    const adjByEmp = new Map<string, any[]>();
    for (const a of adjustments) { if (!adjByEmp.has(a.employeeId)) adjByEmp.set(a.employeeId, []); adjByEmp.get(a.employeeId)!.push(a); }
    const payslips = [...byEmp.values()].map((emp) => {
      /* THE HOURLY RATE FOR A SALARIED OFFICER comes from their salary, not
         from the award grade table — a director on a contract salary has no
         grade and a step lookup for them would silently return the $40 default
         and pay their overtime at it. Derived the same way the award does the
         arithmetic in reverse: annual over 52 weeks over the ordinary week. */
      const base = (emp.salaryBasis && emp.annualSalary > 0)
        ? r2(Number(emp.annualSalary) / 52 / (rules.ordinaryWeeklyHours || 38))
        : this.baseRate(rateMap, emp.grade, emp.step);
      const scale = Number(emp.taxScale) || 2;
      const brackets = scales.get(scale) || scales.get(2) || [];
      const computePayg = (gross: number) => this.periodWithhold(brackets, gross, cycle.weeks);
      const empRules = (emp.instrument && rulesCache.get(emp.instrument)) || rules;
      const calc = this.buildLines(base, emp, emp.isFirstAider, empRules, scale, cycle.label, computePayg, {
        cycle,
        leave: leaveByEmp.get(emp.employeeId) || [],
        deductions: dedByEmp.get(emp.employeeId) || [],
        adjustments: adjByEmp.get(emp.employeeId) || [],
        extraEarnings: this.extraEarnings(emp.extras, base, empRules),
      });
      const saturday = r2(emp.satOt1 + emp.satOt2 + emp.satPen);
      const sunday = r2(emp.sunOt + emp.sunPen);
      const overtime = r2(emp.weekdayOtTotal);   // weekday overtime; weekend hours shown under penalty
      return {
        employeeId: emp.employeeId,
        name: `${emp.firstName} ${emp.lastName}`,
        position: emp.positionTitle, unit: emp.unit, grade: emp.grade, step: emp.step, baseRate: r2(base),
        taxScale: scale, payCycle: cycle.label,
        payBasis: emp.salaryBasis ? 'salary' : 'timesheet',
        annualSalary: emp.salaryBasis ? r2(Number(emp.annualSalary)) : null,
        hours: { ordinary: r2(emp.ordinary), overtime, saturday, sunday, publicHoliday: r2(emp.ph) },
        adjustmentIds: (adjByEmp.get(emp.employeeId) || []).map((a: any) => a.id),
        banks: emp.extras ? { TOIL: r2(emp.extras.toilBank || 0), RDO: r2(emp.extras.rdoBank || 0), excessHours: r2(emp.extras.excess || 0) } : null,
        sheetIds: emp.sheetIds || [],
        ...calc,
      };
    });
    return this.applySuperRules(council, run, payslips, rules.superRate);
  }

  /* ---- SUPER: THE MAXIMUM CONTRIBUTION BASE AND ABOVE-AWARD (WP08.13) -------
   * The guarantee is not payable on ordinary time earnings above the quarterly
   * maximum super contribution base, counted across every approved payslip in
   * the same quarter; an employer contribution above the guarantee is added on
   * all of this period's ordinary time earnings. Overtime is not ordinary time
   * earnings and is left out of both. */
  private async applySuperRules(council: string, run: any, payslips: any[], rate: number) {
    if (!payslips.length) return payslips;
    const [st] = await this.tenant.query<any>(council, `SELECT super_max_base_quarter AS mcb FROM property.payroll_settings WHERE id=1`).catch(() => [] as any[]);
    const mcb = Number(st?.mcb || 0);
    const pe = new Date(String(run.periodEnd).slice(0, 10) + 'T00:00:00Z');
    const qStart = new Date(Date.UTC(pe.getUTCFullYear(), Math.floor(pe.getUTCMonth() / 3) * 3, 1)).toISOString().slice(0, 10);
    const ids = payslips.map((p) => p.employeeId);
    const extras = new Map((await this.tenant.query<any>(council, `SELECT id::text, COALESCE(employer_super_extra_pct,0) AS x FROM property.employee WHERE id = ANY($1::uuid[])`, [ids]).catch(() => [] as any[])).map((r: any) => [r.id, Number(r.x)]));
    const prior = new Map((await this.tenant.query<any>(council,
      `SELECT ps.employee_id::text AS id, COALESCE(sum(pl.amount),0) AS ote FROM property.payslip_line pl JOIN property.payslip ps ON ps.id=pl.payslip_id JOIN property.pay_run pr ON pr.id=ps.pay_run_id
        WHERE pr.status IN ('approved','paid') AND pr.id <> $1 AND pr.period_end >= $2::date AND pr.period_end < $3::date AND pl.category='earning'
          AND pl.description NOT ILIKE '%overtime%' AND ps.employee_id = ANY($4::uuid[]) GROUP BY ps.employee_id`, [run.id, qStart, String(run.periodEnd).slice(0, 10), ids]).catch(() => [] as any[])).map((r: any) => [r.id, Number(r.ote)]));
    for (const p of payslips) {
      const ote = r2((p.lines || []).filter((l: any) => l.category === 'earning' && !/overtime/i.test(l.description)).reduce((t: number, l: any) => t + Number(l.amount), 0));
      const allowed = mcb > 0 ? Math.max(0, mcb - (prior.get(p.employeeId) || 0)) : ote;
      const base = Math.min(ote, allowed);
      const extraPct = extras.get(p.employeeId) || 0;
      if (base >= ote && !extraPct) continue;   // neither rule bites: the engine's figure stands
      const sg = r2(base * rate), extra = r2(ote * extraPct / 100);
      const line = (p.lines || []).find((l: any) => l.category === 'super');
      if (!line) continue;
      const total = r2(sg + extra);
      if (Math.abs(total - Number(line.amount)) < 0.005) continue;
      line.amount = total;
      line.detail = `${r2(rate * 100)}% guarantee${base < ote ? ` on ${base.toFixed(2)} (quarterly maximum contribution base reached)` : ''}${extra ? ` plus ${extraPct}% employer contribution` : ''}`;
      p.superAmount = total;
    }
    return payslips;
  }

  // ---- API ------------------------------------------------------------------
  /** The award interpretation rules in force — the exact, maintainable rates the
   *  engine applies, each with its award clause. Grouped for display. */
  /** Present-value formatting for an award rule, by kind. */
  private static fmtAwardRule(r: any): string {
    const v = Number(r.value);
    if (r.kind === 'allowance') return '$' + v.toFixed(2);
    if (r.kind === 'rate') return (v * 100).toFixed(2).replace(/\.?0+$/, '') + '%';
    if (r.kind === 'multiplier') return '×' + v.toString().replace(/\.0+$/, '');
    return v.toString().replace(/\.0+$/, '') + (String(r.code).includes('hours') ? 'h' : '');
  }

  async awardRuleList(council: string) {
    const eff = (await this.tenant.query<any>(council,
      `SELECT max(effective_from) AS "d" FROM property.award_rule`))[0]?.d;
    if (!eff) return { effectiveFrom: null, award: null, groups: [] };
    const rows = await this.tenant.query<any>(council,
      `SELECT id, code, label, kind, value, clause, note, sort_order AS "sortOrder" FROM property.award_rule
        WHERE effective_from = $1 ORDER BY sort_order, label`, [eff]);
    const award = (await this.tenant.query<any>(council, `SELECT award FROM property.award_rule WHERE effective_from=$1 LIMIT 1`, [eff]))[0]?.award;
    const setStatus = (await this.tenant.query<any>(council, `SELECT status FROM property.award_rule_set WHERE effective_from=$1`, [eff]))[0]?.status || 'approved';
    const withDisplay = (r: any) => ({ ...r, value: Number(r.value), display: PayrollService.fmtAwardRule(r) });
    const grouped = new Set<string>();
    const pick = (codes: string[]) => rows.filter((r) => codes.includes(r.code)).map((r) => { grouped.add(r.code); return withDisplay(r); });
    const groups: any[] = [
      { title: 'Ordinary hours', rows: pick(['ordinary_weekly_hours', 'ordinary_weekly_hours_35']) },
      { title: 'Overtime', rows: pick(['ot_tier1_hours', 'weekday_ot_1', 'weekday_ot_2', 'sat_ot_1', 'sat_ot_2', 'sun_ot']) },
      { title: 'Weekend & public-holiday penalties', rows: pick(['sat_penalty', 'sun_penalty', 'sat_penalty_special', 'sun_penalty_special', 'public_holiday']) },
      { title: 'Allowances & loadings', rows: pick(['first_aid_allowance', 'meal_allowance', 'meal_ot_threshold', 'casual_loading', 'leave_loading', 'super_guarantee']) },
    ];
    // any council-added rules that aren't in the standard groups still show
    const others = rows.filter((r) => !grouped.has(r.code)).map(withDisplay);
    if (others.length) groups.push({ title: 'Other council rules', rows: others });
    return { award, effectiveFrom: eff, status: setStatus, editable: setStatus === 'draft', groups };
  }

  /** The codes the interpretation engine reads — editable, not deletable, so the
   *  engine always has its inputs (a council can still change the value). */
  private static readonly ENGINE_CODES = new Set([
    'ordinary_weekly_hours', 'ot_tier1_hours', 'weekday_ot_1', 'weekday_ot_2', 'sat_ot_1', 'sat_ot_2',
    'sun_ot', 'sat_penalty', 'sun_penalty', 'public_holiday', 'first_aid_allowance', 'meal_allowance',
    'meal_ot_threshold', 'super_guarantee', 'daily_ot_hours', 'afternoon_penalty', 'night_penalty', 'broken_shift_allowance',
    'callout_min_hours', 'callout_rate', 'standby_allowance', 'rest_break_hours', 'rdo_daily_accrual',
  ]);
  private static readonly AWARD_KINDS = ['multiplier', 'allowance', 'rate', 'threshold'];

  /** Create or update an award rule in the current effective set. A coordinator
   *  maintains the rates here — no code change needed for a new financial year. */
  /** WF-B3: a rule set in force (approved, submitted, or older than set
   *  approval) is never corrected in place. A change is a new dated set,
   *  started under Award Engine, tested and approved by a second officer. */
  private async assertDraftSet(c: PoolClient, effectiveFrom: any) {
    const d = effectiveFrom instanceof Date ? effectiveFrom.toISOString().slice(0, 10) : String(effectiveFrom).slice(0, 10);
    const st = (await c.query(`SELECT status FROM property.award_rule_set WHERE effective_from=$1`, [d])).rows[0]?.status || 'approved';
    if (st !== 'draft') {
      throw new BadRequestException(`The rules from ${d} are ${st === 'submitted' ? 'waiting for approval' : 'in force'}, so they are not changed in place. Start a new set under Award Engine, change it there, and have it approved; the change applies from the new set's date.`);
    }
  }

  async saveAwardRule(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const value = Number(dto?.value);
      if (!Number.isFinite(value)) throw new BadRequestException('A numeric value is required.');
      if (dto?.id) {
        const cur = (await c.query(`SELECT effective_from FROM property.award_rule WHERE id=$1`, [dto.id])).rows[0];
        if (!cur) throw new NotFoundException('Award rule not found');
        await this.assertDraftSet(c, cur.effective_from);
        const kind = dto.kind && PayrollService.AWARD_KINDS.includes(dto.kind) ? dto.kind : null;
        const r = await c.query(
          `UPDATE property.award_rule
              SET label = COALESCE($2, label),
                  kind  = COALESCE($3, kind),
                  value = $4,
                  clause = $5,
                  note   = $6
            WHERE id = $1 RETURNING id`,
          [dto.id, dto.label || null, kind, value, dto.clause || null, dto.note || null]);
        if (!r.rowCount) throw new NotFoundException('Award rule not found');
        return { id: dto.id };
      }
      // new rule — added to the current (latest) effective set
      const eff = (await c.query(`SELECT max(effective_from) AS d FROM property.award_rule`)).rows[0]?.d;
      if (!eff) throw new BadRequestException('There is no award in force to add a rule to.');
      await this.assertDraftSet(c, eff);
      const code = String(dto.code || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
      if (!code) throw new BadRequestException('A short code is required for a new rule.');
      if (!dto.label) throw new BadRequestException('A label is required.');
      const kind = PayrollService.AWARD_KINDS.includes(dto.kind) ? dto.kind : 'allowance';
      const award = (await c.query(`SELECT award FROM property.award_rule WHERE effective_from=$1 LIMIT 1`, [eff])).rows[0]?.award || 'LG State Award 2023';
      const dup = (await c.query(`SELECT id FROM property.award_rule WHERE award=$1 AND effective_from=$2 AND code=$3`, [award, eff, code])).rows[0];
      if (dup) throw new BadRequestException('A rule with that code already exists in the current award — edit it instead.');
      const nextSort = (await c.query(`SELECT COALESCE(max(sort_order),0)+1 AS n FROM property.award_rule WHERE effective_from=$1`, [eff])).rows[0].n;
      const ins = await c.query(
        `INSERT INTO property.award_rule (award, effective_from, code, label, kind, value, clause, note, sort_order, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [award, eff, code, dto.label, kind, value, dto.clause || null, dto.note || null, nextSort, user]);
      return { id: ins.rows[0].id };
    });
  }

  /** Remove a council-added award rule. The core engine codes cannot be deleted
   *  (the interpretation engine relies on them) — their value can still be edited. */
  async deleteAwardRule(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const row = (await c.query(`SELECT code, effective_from FROM property.award_rule WHERE id=$1`, [id])).rows[0];
      if (!row) throw new NotFoundException('Award rule not found');
      if (!PayrollService.ENGINE_CODES.has(row.code)) await this.assertDraftSet(c, row.effective_from);
      if (PayrollService.ENGINE_CODES.has(row.code)) throw new BadRequestException('This is a core interpretation rule — you can change its value, but it cannot be removed.');
      await c.query(`DELETE FROM property.award_rule WHERE id=$1`, [id]);
      return { ok: true };
    });
  }

  async payRuns(council: string) {
    return this.tenant.query(council,
      `SELECT pr.id, pr.reference, pr.period_start AS "periodStart", pr.period_end AS "periodEnd",
              pr.award, pr.status,
              pr.approved_at AS "approvedAt", pr.paid_at AS "paidAt", pr.payment_date AS "paymentDate",
              pr.aba_generated_at AS "abaGeneratedAt",
              (SELECT count(DISTINCT ts.employee_id)::int FROM property.timesheet ts
                WHERE ts.week_ending BETWEEN pr.period_start AND pr.period_end AND (ts.status = 'approved' OR (ts.status = 'submitted' AND NOT EXISTS (SELECT 1 FROM property.approval_kind vk WHERE vk.code='timesheet' AND vk.final_position_id IS NOT NULL)))) AS "employeeCount",
              (SELECT count(*)::int FROM property.payslip ps WHERE ps.pay_run_id=pr.id) AS "payslipCount"
         FROM property.pay_run pr ORDER BY pr.period_end DESC`);
  }

  /** Create a new draft pay run (authorised user). */
  async createRun(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const ext = (await c.query(`SELECT external_payroll, external_system FROM property.payroll_settings WHERE id=1`)).rows[0];
      if (ext?.external_payroll) throw new BadRequestException(`Pay is calculated in ${ext.external_system || 'the external payroll'}, so pay runs are switched off. Send the period's hours from External payroll instead.`);
      if (!dto?.periodStart || !dto?.periodEnd) throw new BadRequestException('A pay period (start and end) is required.');
      if (dto.periodEnd < dto.periodStart) throw new BadRequestException('The period end must be on or after the period start.');
      let ref = (dto.reference || '').trim();
      if (!ref) {
        // PR-YYYY-## keeps its shape: the year still comes from the pay period,
        // only the counter now comes from a sequence. Counting the year's existing
        // runs meant that deleting a draft — which payroll does routinely, see
        // deleteRun — handed the next run a reference already carried by a live
        // one. The counter no longer restarts at 01 each year, because a sequence
        // does not go backwards; the reference is still unique and still reads as
        // the year's Nth run in creation order. The padding is done here rather
        // than by meta.next_ref because Postgres lpad() truncates a value longer
        // than the requested width — at two digits the 100th run would come back
        // as '10' and collide — whereas padStart only ever widens.
        const y = String(dto.periodEnd).slice(0, 4);
        const n = (await c.query(`SELECT nextval('meta.seq_pay_run')::int AS n`)).rows[0].n;
        ref = `PR-${y}-${String(n).padStart(2, '0')}`;
      }
      const dup = (await c.query(`SELECT id FROM property.pay_run WHERE reference=$1`, [ref])).rows[0];
      if (dup) throw new BadRequestException(`A pay run named ${ref} already exists.`);
      // The check above still gives the friendly message for a hand-typed
      // reference, but it cannot cover a run created between that SELECT and this
      // INSERT. Surface that as a conflict rather than a raw 500.
      let r: any;
      try {
        r = await c.query(
          `INSERT INTO property.pay_run (reference, period_start, period_end, award, status, created_by, pay_group_id)
           VALUES ($1,$2,$3,COALESCE($4,'Local Government (State) Award'),'draft',$5,$6) RETURNING id`,
          [ref, dto.periodStart, dto.periodEnd, dto.award || null, user, dto.payGroupId || null]);
      } catch (e: any) {
        if (e?.code === '23505') throw new ConflictException(`A pay run named ${ref} was created a moment ago — try again.`);
        throw e;
      }
      return { id: r.rows[0].id, reference: ref };
    });
  }

  /** Delete a draft pay run (only while draft — approved runs are retained). */
  async deleteRun(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const run = (await c.query(`SELECT status FROM property.pay_run WHERE id=$1`, [id])).rows[0];
      if (!run) throw new NotFoundException('Pay run not found');
      if (run.status !== 'draft') throw new BadRequestException('Only a draft pay run can be deleted. This one has been approved.');
      await c.query(`DELETE FROM property.pay_run WHERE id=$1`, [id]);
      return { ok: true };
    });
  }

  async payRun(council: string, id: string) {
    const run = (await this.tenant.query<any>(council,
      `SELECT id, reference, period_start AS "periodStart", period_end AS "periodEnd", award, status, pay_group_id AS "payGroupId",
              approved_at AS "approvedAt", paid_at AS "paidAt", payment_date AS "paymentDate",
              aba_generated_at AS "abaGeneratedAt", journal_id AS "journalId", payment_journal_id AS "paymentJournalId"
         FROM property.pay_run WHERE id=$1`, [id]))[0];
    if (!run) throw new NotFoundException('Pay run not found');
    const payslips = await this.computeRun(council, run);
    const totals = payslips.reduce((t, p) => ({ gross: t.gross + p.gross, net: t.net + p.net, superAmount: t.superAmount + p.superAmount }), { gross: 0, net: 0, superAmount: 0 });

    /* ===================== WHO COULD NOT BE PAID, BEFORE PAY DAY ============
     * abaFile refuses a file that would leave anybody out, which is right, but
     * it refuses at the moment the money is supposed to move — Thursday
     * afternoon, with the bank cut-off coming. The same question answered on
     * the run screen while it is still a draft is the difference between a
     * five-minute fix and a person not being paid, so it is returned here and
     * the screen says it out loud rather than waiting to be asked.
     * ===================================================================== */
    const ids = payslips.filter((p: any) => Number(p.net) > 0).map((p: any) => p.employeeId);
    const noBank = ids.length ? await this.tenant.query<any>(council,
      `SELECT id, employee_number AS "employeeNumber",
              NULLIF(trim(concat(first_name,' ',last_name)),'') AS name
         FROM property.employee
        WHERE id = ANY($1::uuid[])
          AND (bank_bsb IS NULL OR bank_bsb = '' OR bank_account_number IS NULL OR bank_account_number = '')
        ORDER BY last_name, first_name`, [ids]) : [];

    return {
      run, payslips,
      totals: { gross: r2(totals.gross), net: r2(totals.net), superAmount: r2(totals.superAmount), count: payslips.length },
      readiness: {
        payees: ids.length,
        noBankDetails: noBank,
        note: noBank.length
          ? `${noBank.length} of the ${ids.length} people in this run ${noBank.length === 1 ? 'has' : 'have'} no bank account on file. `
            + 'A bank file cannot be produced until they do — it is refused rather than written without them, because a file '
            + 'that quietly leaves somebody out is how a person finds out on pay day and nobody can say why.'
          : null,
      },
    };
  }

  async payslip(council: string, id: string, employeeId: string) {
    const run = (await this.tenant.query<any>(council,
      `SELECT id, reference, period_start AS "periodStart", period_end AS "periodEnd", award, status, pay_group_id AS "payGroupId" FROM property.pay_run WHERE id=$1`, [id]))[0];
    if (!run) throw new NotFoundException('Pay run not found');
    const slip = (await this.computeRun(council, run)).find((p) => p.employeeId === employeeId);
    if (!slip) throw new NotFoundException('No payslip for that employee in this run');
    return { run, ...slip };
  }

  /** A payslip as a page, for emailing to the employee (WP08.17). */
  async payslipHtml(council: string, id: string, employeeId: string): Promise<string> {
    const p: any = await this.payslip(council, id, employeeId);
    const esc = (v: any) => String(v ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as any)[ch]);
    const rows = (p.lines || []).map((l: any) => `<tr><td>${esc(l.description)}</td><td>${esc(l.detail || '')}</td><td style="text-align:right">${l.hours ?? ''}</td><td style="text-align:right">${Number(l.amount).toFixed(2)}</td></tr>`).join('');
    return `<!doctype html><html><head><meta charset="utf-8"><title>Payslip ${esc(p.run.reference)}</title><style>body{font-family:Arial,sans-serif;font-size:13px;margin:24px}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:5px}</style></head><body>
      <h1 style="font-size:17px">Payslip ${esc(p.run.reference)}</h1><p>${esc(p.name)}, ${esc(p.position || '')}. Period ${esc(String(p.run.periodStart).slice(0, 10))} to ${esc(String(p.run.periodEnd).slice(0, 10))}.</p>
      <table><thead><tr><th>Item</th><th>Detail</th><th>Hours</th><th>Amount</th></tr></thead><tbody>${rows}</tbody></table>
      <p>Gross ${Number(p.gross).toFixed(2)}. Net pay ${Number(p.net).toFixed(2)}. Employer super ${Number(p.superAmount).toFixed(2)}.</p></body></html>`;
  }

  /** Persist the computed payslips and mark the run approved (auditable). */
  async approve(council: string, user: string | null, id: string, perms: string[] = [], body: any = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const run = (await c.query(`SELECT id, reference, period_start AS "periodStart", period_end AS "periodEnd", status, pay_group_id AS "payGroupId", created_by::text AS "createdBy" FROM property.pay_run WHERE id=$1`, [id])).rows[0];
      if (!run) throw new NotFoundException('Pay run not found');
      if (run.status !== 'draft') throw new BadRequestException('This pay run has already been approved.');
      const payslips = await this.computeRun(council, run);
      /* WP08.21: where the council has chosen it, nobody is paid on an
         incomplete payroll record. */
      const blk = (await c.query(`SELECT block_incomplete_records FROM property.payroll_settings WHERE id=1`)).rows[0];
      if (blk?.block_incomplete_records && payslips.length) {
        const inc = (await c.query(
          `SELECT e.first_name || ' ' || e.last_name AS name FROM property.employee e WHERE e.id = ANY($1::uuid[])
              AND (e.pay_group_id IS NULL OR e.bank_bsb IS NULL OR e.bank_account_number IS NULL OR e.tax_scale IS NULL OR e.employment_type IS NULL
                   OR e.cost_centre_code IS NULL OR e.work_location IS NULL OR e.start_date IS NULL OR (e.pay_basis='salary' AND COALESCE(e.annual_salary,0) <= 0))
            ORDER BY e.last_name`, [payslips.map((p: any) => p.employeeId)])).rows;
        if (inc.length) throw new BadRequestException(`The payroll record is not complete for ${inc.map((x: any) => x.name).join(', ')}. Complete it under Pay groups and employee details, or take them out of the run.`);
      }
      const reason = String(body?.reason || '').trim();
      const right = await this.authorisePayRun(c, council, user, run, r2(payslips.reduce((t: number, p: any) => t + Number(p.gross || 0), 0)), perms, reason);
      await c.query(`DELETE FROM property.payslip WHERE pay_run_id=$1`, [id]);
      for (const p of payslips) {
        const ps = (await c.query(
          `INSERT INTO property.payslip (pay_run_id, employee_id, gross, deductions, super_amount, net) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
          [id, p.employeeId, p.gross, p.deductions, p.superAmount, p.net])).rows[0];
        for (const l of p.lines) {
          await c.query(
            `INSERT INTO property.payslip_line (payslip_id, category, description, detail, hours, rate, amount, award_clause, sort_order)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
            [ps.id, l.category, l.description, l.detail, l.hours, l.rate, l.amount, l.awardClause, l.sortOrder]);
        }
      }
      /* ================= THE PAY RUN REACHES THE LEDGER ===================
       *
       * Nothing in this module wrote a journal, and employee costs are the
       * largest line in a council's operating statement. So a council could
       * approve a pay run, pay everybody, and have a general ledger that had
       * never heard of it.
       *
       * ONE JOURNAL, AND IT IS THE OBVIOUS ONE:
       *
       *   Dr 5300 Employee Costs          the gross
       *   Dr 5310 Superannuation          the employer contribution
       *     Cr 2500 PAYG Withholding Payable        what goes to the ATO
       *     Cr 2510 Superannuation Payable          what goes to the funds
       *     Cr <each deduction's account>           union fees, child support …
       *     Cr 2520 Net Wages Payable               what goes to the staff
       *
       * SEPARATE LIABILITY ACCOUNTS rather than one "accruals" line, because
       * each of these is a balance somebody reconciles against an external
       * statement — the ATO portal, the super fund, the bank — and a single
       * credit to Provisions would be a journal no payroll officer could check
       * and no auditor would accept.
       *
       * NET WAGES PAYABLE rather than straight to cash, because approving a pay
       * run and paying it are two acts on two days. The second journal happens
       * when the run is marked paid, and the gap between them is what a bank
       * reconciliation is looking at.
       * =================================================================== */
      const totals = payslips.reduce((t, p) => ({
        gross: t.gross + p.gross,
        payg: t.payg + (p.payg ?? p.deductions),
        superAmount: t.superAmount + p.superAmount,
        net: t.net + p.net,
      }), { gross: 0, payg: 0, superAmount: 0, net: 0 });

      /* The non-PAYG deductions, grouped by the account they are owed to. */
      const byAccount = new Map<string, { amount: number; label: string }>();
      for (const p of payslips) {
        for (const l of p.lines) {
          if (l.category !== 'deduction' || l.description === 'PAYG withholding') continue;
          const code = l.glAccountCode || '2100';
          const cur = byAccount.get(code) || { amount: 0, label: l.description };
          cur.amount = r2(cur.amount + Math.abs(l.amount));
          byAccount.set(code, cur);
        }
      }

      let journal: any = null;
      if (payslips.length) {
        /* WAGES COSTED WHERE THE EMPLOYEE WORKS (WP08.07): gross and employer
           super split by each employee's cost centre and job, where set and
           valid; whatever has neither lands on the plain accounts as before. */
        /* Build 52 (Changes v15): wages are costed by the four-part account number:
           each employee's cost centre and natural account (5300 when blank), with
           the project and sub project when set, or split by percentage, and the
           tracking tags on the employee or the split travel to the ledger lines. */
        const costing = new Map<string, { cc: string | null; job: string | null; acct: string; projectId: string | null; subProjectId: string | null; trackFrom: string | null; gross: number; sup: number }>();
        const empCost = new Map<string, { cc: string | null; job: string | null; acct: string; projectId: string | null; subProjectId: string | null }>(
          (await c.query(`SELECT e.id::text, CASE WHEN EXISTS (SELECT 1 FROM property.gl_cost_centre cc WHERE cc.code=e.cost_centre_code) THEN e.cost_centre_code END AS cc,
                                 CASE WHEN EXISTS (SELECT 1 FROM property.job j WHERE j.id=e.job_id) THEN e.job_id::text END AS job,
                                 COALESCE((SELECT code FROM property.gl_account WHERE id=e.costing_account_id), '5300') AS acct, e.costing_project_id::text AS project, e.costing_sub_project_id::text AS sub
                            FROM property.employee e WHERE e.id = ANY($1::uuid[])`, [payslips.map((p: any) => p.employeeId)])).rows.map((r: any) => [r.id, { cc: r.cc, job: r.job, acct: r.acct, projectId: r.project, subProjectId: r.sub }]));
        const splitRows = (await c.query(`SELECT s.id::text, s.employee_id::text AS emp, cc.code AS cc, COALESCE(a.code, '5300') AS acct, s.project_id::text AS project, s.sub_project_id::text AS sub, s.percent
                                            FROM property.employee_cost_split s JOIN property.gl_cost_centre cc ON cc.id=s.cost_centre_id LEFT JOIN property.gl_account a ON a.id=s.account_id
                                           WHERE s.employee_id = ANY($1::uuid[]) ORDER BY s.sort_order`, [payslips.map((p: any) => p.employeeId)]).catch(() => ({ rows: [] }))).rows;
        const splitsOf = new Map<string, any[]>();
        for (const r of splitRows) { const l = splitsOf.get(r.emp) || []; l.push(r); splitsOf.set(r.emp, l); }
        for (const p of payslips) {
          const ec = empCost.get(p.employeeId) || { cc: null, job: null, acct: '5300', projectId: null, subProjectId: null };
          await c.query(`UPDATE property.payslip SET cost_centre_code=$3, job_id=$4, project_id=$5, sub_project_id=$6 WHERE pay_run_id=$1 AND employee_id=$2`, [id, p.employeeId, ec.cc, ec.job, ec.projectId, ec.subProjectId]);
          if (p.banks && (p.banks.TOIL > 0 || p.banks.RDO > 0)) {
            for (const code of ['TOIL', 'RDO']) {
              const h = Number(p.banks[code] || 0); if (!(h > 0)) continue;
              const lt = (await c.query(`SELECT id FROM property.leave_type WHERE code=$1`, [code])).rows[0]; if (!lt) continue;
              await c.query(`INSERT INTO property.leave_balance (employee_id, leave_type_id, accrued_hours, taken_hours, balance_hours, as_at) VALUES ($1,$2,0,0,0,CURRENT_DATE) ON CONFLICT (employee_id, leave_type_id) DO NOTHING`, [p.employeeId, lt.id]);
              await c.query(`INSERT INTO property.leave_accrual (employee_id, leave_type_id, movement, hours, effective_date, source, created_by) VALUES ($1,$2,'accrual',$3::numeric,$4,$5,$6)`, [p.employeeId, lt.id, h, run.periodEnd, `Pay run ${run.reference}`, user]);
              await c.query(`UPDATE property.leave_balance SET accrued_hours=accrued_hours+$3::numeric, balance_hours=balance_hours+$3::numeric, as_at=CURRENT_DATE, updated_at=now() WHERE employee_id=$1 AND leave_type_id=$2`, [p.employeeId, lt.id, h]);
            }
          }
          if (p.sheetIds?.length) await c.query(`UPDATE property.timesheet SET banked_in_run=$2 WHERE id = ANY($1::uuid[]) AND banked_in_run IS NULL`, [p.sheetIds, id]);
          if (p.adjustmentIds?.length) await c.query(`UPDATE property.pay_adjustment SET status='paid', pay_run_id=$2 WHERE id = ANY($1::uuid[]) AND status='pending'`, [p.adjustmentIds, id]);
          const parts = splitsOf.get(p.employeeId)?.length
            ? splitsOf.get(p.employeeId)!.map((x: any) => ({ cc: x.cc, job: ec.job, acct: x.acct, projectId: x.project, subProjectId: x.sub, trackFrom: x.id, share: Number(x.percent) / 100 }))
            : [{ ...ec, trackFrom: p.employeeId, share: 1 }];
          let gLeft = r2(Number(p.gross)), sLeft = r2(Number(p.superAmount));
          parts.forEach((pt: any, pi: number) => {
            const last = pi === parts.length - 1;
            const g = last ? gLeft : r2(Number(p.gross) * pt.share), su = last ? sLeft : r2(Number(p.superAmount) * pt.share);
            gLeft = r2(gLeft - g); sLeft = r2(sLeft - su);
            const k = `${pt.cc || ''}|${pt.job || ''}|${pt.acct}|${pt.projectId || ''}|${pt.subProjectId || ''}|${pt.trackFrom}`;
            const cur = costing.get(k) || { cc: pt.cc, job: pt.job, acct: pt.acct, projectId: pt.projectId, subProjectId: pt.subProjectId, trackFrom: pt.trackFrom, gross: 0, sup: 0 };
            cur.gross = r2(cur.gross + g); cur.sup = r2(cur.sup + su);
            costing.set(k, cur);
          });
        }
        const lines: any[] = [];
        const tags = await trackingOf(c, 'PAYROLL', [...costing.values()].map((k) => k.trackFrom || '').filter(Boolean));
        for (const k of costing.values()) {
          const tracking = k.trackFrom ? tags.get(k.trackFrom) : undefined;
          const coding = { costCentreCode: k.cc, jobId: k.job, projectId: k.projectId, subProjectId: k.subProjectId, ...(tracking ? { tracking } : {}) };
          if (k.gross) lines.push({ accountCode: k.acct, debit: k.gross, credit: 0, narration: 'Gross wages and salaries', ...coding });
          if (k.sup > 0) lines.push({ accountCode: '5310', debit: k.sup, credit: 0, narration: 'Employer superannuation', ...coding });
        }
        /* PAYG Withholding Payable (2210), the account the remittance to the ATO
           clears. It was credited to Bonds & Deposits Held (2500), which put tax
           owed to the ATO among the bonds held for residents. */
        if (totals.payg > 0) lines.push({ accountCode: '2210', debit: 0, credit: r2(totals.payg), narration: 'PAYG withheld' });
        if (totals.superAmount > 0) lines.push({ accountCode: '2510', debit: 0, credit: r2(totals.superAmount), narration: 'Superannuation payable' });
        for (const [code, d] of byAccount) lines.push({ accountCode: code, debit: 0, credit: d.amount, narration: d.label });
        lines.push({ accountCode: '2520', debit: 0, credit: r2(totals.net), narration: 'Net pay owed to staff' });

        journal = await this.finance.postSubledgerJournal(c, user, {
          date: run.periodEnd,
          narration: `Pay run ${run.reference} — ${payslips.length} payslip(s)`,
          source: 'payroll',
          lines,
        });
      }

      await c.query(
        `UPDATE property.pay_run SET status='approved', approved_at=now(), approved_by=$2, journal_id=$3, updated_at=now(),
                approved_via=$4, approved_position=$5, approval_reason=$6 WHERE id=$1`,
        [id, user, journal?.id ?? null, right.via, right.position, right.via === 'override' ? reason : null]);
      return {
        ok: true, payslips: payslips.length,
        ...(right.via ? { approvedVia: right.via, approvedAs: right.position } : {}),
        journalNumber: journal?.journalNumber ?? null,
        totals: { gross: r2(totals.gross), payg: r2(totals.payg), super: r2(totals.superAmount), net: r2(totals.net) },
      };
    });
  }

  /* =========================================================================
   * MARKING A RUN PAID.
   *
   * `paid` has been in the status check constraint since the module was
   * written and NOTHING EVER SET IT. Every run in the system was approved for
   * ever, so a council could not tell a pay that had gone out from one that was
   * sitting waiting — which is the question the Friday before a pay day.
   *
   * It raises the second journal: net wages payable is cleared to cash at bank,
   * on the date the money actually left. Two journals rather than one because
   * the two events are on two different days and the bank reconciliation
   * depends on the difference.
   * ======================================================================= */
  async markPaid(council: string, user: string | null, id: string, dto: any = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const run = (await c.query(
        `SELECT id, reference, status, period_end AS "periodEnd" FROM property.pay_run WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!run) throw new NotFoundException('Pay run not found');
      if (run.status === 'paid') throw new BadRequestException(`Pay run ${run.reference} is already marked paid. Marking it twice would clear the bank a second time.`);
      if (run.status !== 'approved') throw new BadRequestException('A pay run has to be approved before it can be paid. Approve it first — that is the step that checks the figures.');

      const [tot] = (await c.query(
        `SELECT COALESCE(sum(net),0)::numeric AS net, count(*)::int AS slips FROM property.payslip WHERE pay_run_id=$1`, [id])).rows;
      const net = r2(Number(tot?.net || 0));
      if (net <= 0) throw new BadRequestException('This pay run has nothing to pay.');

      const paymentDate = dto.paymentDate || new Date().toISOString().slice(0, 10);
      const journal = await this.finance.postSubledgerJournal(c, user, {
        date: paymentDate,
        narration: `Pay run ${run.reference} paid — ${tot.slips} payslip(s)`,
        source: 'payroll',
        lines: [
          { accountCode: '2520', debit: net, credit: 0, narration: 'Net wages paid' },
          { accountCode: '1100', debit: 0, credit: net, narration: 'Cash at bank' },
        ],
      });

      await c.query(
        `UPDATE property.pay_run SET status='paid', paid_at=now(), paid_by=$2, payment_date=$3::date,
                payment_journal_id=$4, updated_at=now() WHERE id=$1`,
        [id, user, paymentDate, journal?.id ?? null]);
      return { ok: true, paid: net, paymentDate, journalNumber: journal?.journalNumber ?? null, payslips: Number(tot.slips) };
    });
  }

  /* =========================================================================
   * THE BANK FILE.
   *
   * A direct-entry (ABA) file for an approved run, which is how the money
   * actually moves. There was none, and no bank fields on an employee to build
   * one from.
   *
   * THE ACCOUNT NUMBERS ARE THE REAL ONES. The rates direct-debit file in this
   * product deliberately uses masked numbers and says so, because those come
   * from a payment store the council holds elsewhere. Payroll is different:
   * this IS the council's record of where somebody's pay goes, there is nowhere
   * else to get it from, and a file with masked numbers is a file the bank
   * rejects. So the file carries them, and the API that lists employees does
   * not — only the last three digits travel to a browser.
   *
   * A RUN WITH ANYBODY MISSING BANK DETAILS IS REFUSED, by name. Producing a
   * file that silently leaves two people out is how somebody is not paid, finds
   * out on pay day, and nobody can say why.
   * ======================================================================= */
  async abaFile(council: string, id: string, opts: { paymentDate?: string } = {}): Promise<{ fileName: string; content: string; rows: number; total: number }> {
    const run = (await this.tenant.query<any>(council,
      `SELECT id, reference, status, period_end AS "periodEnd", payment_date AS "paymentDate" FROM property.pay_run WHERE id=$1`, [id]))[0];
    if (!run) throw new NotFoundException('Pay run not found');
    if (run.status === 'draft') throw new BadRequestException('This pay run has not been approved yet. A bank file for a run whose figures nobody has checked is the one mistake that cannot be taken back.');

    const rows = await this.tenant.query<any>(council,
      `SELECT ps.net::numeric, e.id AS "employeeId", e.employee_number AS "employeeNumber",
              NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS name,
              e.bank_bsb AS "bsb", e.bank_account_number AS "account", e.bank_account_name AS "accountName"
         FROM property.payslip ps
         JOIN property.employee e ON e.id = ps.employee_id
        WHERE ps.pay_run_id = $1 AND ps.net > 0
        ORDER BY e.last_name, e.first_name`, [id]);
    if (!rows.length) throw new BadRequestException('There is nothing to pay in this run.');

    const missing = rows.filter((r) => !r.bsb || !r.account);
    if (missing.length) {
      throw new BadRequestException(
        `${missing.length} ${missing.length === 1 ? 'person has' : 'people have'} no bank details, so the file would leave `
        + `${missing.length === 1 ? 'them' : 'them'} out and nobody would know until pay day: `
        + `${missing.slice(0, 8).map((m) => m.name || m.employeeNumber).join(', ')}`
        + `${missing.length > 8 ? `, and ${missing.length - 8} more` : ''}. Add their account on the employee record and try again.`);
    }

    const councilName = (await this.tenant.query<any>(council, `SELECT name FROM platform.council LIMIT 1`))[0]?.name || 'COUNCIL';
    const pad = (v: any, n: number) => String(v ?? '').slice(0, n).padEnd(n, ' ');
    const padNum = (n: number, len: number) => String(Math.round(Math.abs(n) * 100)).slice(-len).padStart(len, '0');
    const bsb = (b: string) => { const d = String(b || '').replace(/\D/g, '').padEnd(6, '0').slice(0, 6); return `${d.slice(0, 3)}-${d.slice(3)}`; };
    const date = (opts.paymentDate || run.paymentDate || run.periodEnd || new Date().toISOString().slice(0, 10));
    const ddmmyy = String(date).slice(8, 10) + String(date).slice(5, 7) + String(date).slice(2, 4);
    const userName = pad(String(councilName).toUpperCase(), 26);

    const out: string[] = [];
    // Descriptive (type 0).
    out.push('0' + pad('', 17) + '01' + userName + '000000' + pad('PAYROLL', 12) + ddmmyy + pad('', 40));
    let cents = 0;
    for (const r of rows) {
      const amount = r2(Number(r.net));
      // Detail (type 1); 50 = general credit.
      out.push('1' + bsb(r.bsb) + String(r.account).replace(/\D/g, '').slice(0, 9).padStart(9, ' ') + ' ' + '50'
        + padNum(amount, 10) + pad(String(r.accountName || r.name || '').toUpperCase(), 32)
        + pad(`PAY ${run.reference}`, 18) + bsb('000000') + pad('', 9) + pad(String(councilName).toUpperCase(), 16) + '00000000');
      cents += Math.round(amount * 100);
    }
    // Total (type 7): net, credit, debit, then the record count.
    out.push('7' + '999-999' + pad('', 12) + String(cents).padStart(10, '0') + String(cents).padStart(10, '0')
      + '0'.repeat(10) + pad('', 24) + String(rows.length).padStart(6, '0') + pad('', 40));

    await this.tenant.withUser(council, null, async (c) => {
      await c.query(`UPDATE property.pay_run SET aba_generated_at = now() WHERE id=$1`, [id]);
    });

    return {
      fileName: `payroll-${String(run.reference || id).replace(/[^A-Za-z0-9-]/g, '')}.aba`,
      content: out.join('\r\n') + '\r\n',
      rows: rows.length,
      total: r2(cents / 100),
    };
  }

  // ---- Deductions -----------------------------------------------------------
  deductionTypes(council: string) {
    return this.tenant.query(council,
      `SELECT id, code, name, kind, gl_account_code AS "glAccountCode", is_statutory AS "isStatutory", sort_order AS "sortOrder"
         FROM property.payroll_deduction_type WHERE is_active ORDER BY sort_order, name`);
  }

  employeeDeductions(council: string, employeeId: string) {
    return this.tenant.query(council,
      `SELECT d.id, d.employee_id AS "employeeId", t.code, t.name, t.kind, t.is_statutory AS "isStatutory",
              d.amount_per_pay AS "amountPerPay", d.percent_of_gross AS "percentOfGross",
              d.start_date AS "startDate", d.end_date AS "endDate", d.reference, d.note
         FROM property.employee_deduction d
         JOIN property.payroll_deduction_type t ON t.id = d.deduction_type_id
        WHERE d.employee_id = $1 ORDER BY t.sort_order, t.name`, [employeeId]);
  }

  async saveDeduction(council: string, user: string | null, dto: any) {
    if (!dto?.employeeId || !dto?.deductionTypeId) throw new BadRequestException('An employee and a deduction type are both needed.');
    const amount = dto.amountPerPay === '' || dto.amountPerPay == null ? null : Number(dto.amountPerPay);
    const percent = dto.percentOfGross === '' || dto.percentOfGross == null ? null : Number(dto.percentOfGross);
    if ((amount == null) === (percent == null)) {
      throw new BadRequestException(
        'A deduction is either a fixed amount each pay or a percentage of gross, not both and not neither — '
        + 'a figure that is somehow both is one nobody can reproduce when the employee asks how it was worked out.');
    }
    if (amount != null && !(amount > 0)) throw new BadRequestException('A deduction amount has to be more than nothing.');
    if (percent != null && !(percent > 0 && percent <= 100)) throw new BadRequestException(`${percent}% is not a share of a pay.`);
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `INSERT INTO property.employee_deduction (employee_id, deduction_type_id, amount_per_pay, percent_of_gross, start_date, end_date, reference, note, created_by)
         VALUES ($1,$2,$3::numeric,$4::numeric,COALESCE($5::date, CURRENT_DATE),$6::date,$7,$8,$9) RETURNING id`,
        [dto.employeeId, dto.deductionTypeId, amount, percent, dto.startDate || null, dto.endDate || null,
         dto.reference || null, dto.note || null, user]);
      return { id: r.rows[0].id };
    });
  }

  /** Ending a deduction, which is not the same as deleting it: the history of
   *  what came off somebody's pay is a record a council has to keep. */
  async endDeduction(council: string, user: string | null, id: string, endDate?: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const d = (await c.query(
        `SELECT d.id, t.is_statutory, t.name FROM property.employee_deduction d
           JOIN property.payroll_deduction_type t ON t.id = d.deduction_type_id WHERE d.id=$1`, [id])).rows[0];
      if (!d) throw new NotFoundException('That deduction is not there.');
      const r = await c.query(
        `UPDATE property.employee_deduction SET end_date = COALESCE($2::date, CURRENT_DATE) WHERE id=$1 RETURNING id`,
        [id, endDate || null]);
      return {
        ok: true, id: r.rows[0].id,
        note: d.is_statutory
          ? `${d.name} is withheld under a notice the council was directed to act on. Ending it here records that it has stopped; make sure the notice itself has been withdrawn.`
          : null,
      };
    });
  }
}
