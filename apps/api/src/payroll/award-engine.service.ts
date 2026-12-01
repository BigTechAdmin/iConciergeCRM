import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { PayrollService } from './payroll.service';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * THE AWARD ENGINE'S SETTINGS (M12 WF-B1 to WF-B11; migration 0390)
 *
 * Dated rule sets with an owner, test evidence and approval; the allowance
 * catalogue, standing allowances and claims; higher duties; the TOIL and RDO
 * banks' expiry and payout; and the timesheet's choice to take overtime as
 * time in lieu.
 * ========================================================================== */
const D = /^\d{4}-\d{2}-\d{2}$/;
@Injectable()
export class AwardEngineService {
  constructor(private readonly tenant: TenantService, private readonly payroll: PayrollService) {}

  /* ---- WF-B1 and WF-B3: rule sets ------------------------------------------------- */
  sets(council: string) {
    return this.tenant.query(council,
      `SELECT d.effective_from::text AS "effectiveFrom", COALESCE(s.status,'approved') AS status, s.title, s.test_evidence AS "testEvidence",
              ou.display_name AS owner, su.display_name AS "submittedBy", s.submitted_at AS "submittedAt", au.display_name AS "approvedBy", s.approved_at AS "approvedAt",
              (SELECT count(*)::int FROM property.award_rule r WHERE r.effective_from=d.effective_from) AS rules
         FROM (SELECT DISTINCT effective_from FROM property.award_rule) d LEFT JOIN property.award_rule_set s ON s.effective_from=d.effective_from
         LEFT JOIN platform.app_user ou ON ou.id=s.owner_user LEFT JOIN platform.app_user su ON su.id=s.submitted_by LEFT JOIN platform.app_user au ON au.id=s.approved_by
        ORDER BY d.effective_from DESC`);
  }
  setRules(council: string, effectiveFrom: string) {
    return this.tenant.query(council,
      `SELECT id, code, label, kind, value, clause, note FROM property.award_rule WHERE effective_from=$1 ORDER BY sort_order, code`, [effectiveFrom]);
  }
  /** A new dated version of the rules, copied from the set in force on that
   *  date and changed as given. It is a draft, and applies to nothing, until
   *  it is approved. */
  async createSet(council: string, user: string | null, dto: any) {
    if (!D.test(dto.effectiveFrom || '')) throw new BadRequestException('Give the date the new rules take effect.');
    const changes: Array<{ code: string; value: number }> = Array.isArray(dto.changes) ? dto.changes : [];
    return this.tenant.withUser(council, user, async (c) => {
      if ((await c.query(`SELECT 1 FROM property.award_rule WHERE effective_from=$1`, [dto.effectiveFrom])).rowCount) throw new BadRequestException(`There is already a set of rules from ${dto.effectiveFrom}.`);
      /* WP08.04: a set is copied from the same instrument's latest earlier set;
         a new instrument, and the general award, start from the general
         award's. */
      const general = (await c.query(`SELECT award FROM property.award_rule GROUP BY award ORDER BY min(effective_from), count(*) DESC, award LIMIT 1`)).rows[0]?.award;
      const named = dto.award ? String(dto.award).trim() : null;
      const source = named && (await c.query(`SELECT 1 FROM property.award_rule WHERE award=$1 AND effective_from < $2`, [named, dto.effectiveFrom])).rowCount ? named : general;
      const from = (await c.query(`SELECT max(effective_from) AS d FROM property.award_rule WHERE effective_from < $1 AND award = $2`, [dto.effectiveFrom, source])).rows[0]?.d;
      if (!from) throw new BadRequestException('There is no earlier set of rules to start from.');
      await c.query(`INSERT INTO property.award_rule (award, effective_from, code, label, kind, value, clause, note, sort_order, created_by)
                     SELECT $3, $1, code, label, kind, value, clause, note, sort_order, $2 FROM property.award_rule WHERE effective_from=$4 AND award=$5`, [dto.effectiveFrom, user, named || general, from, source]);
      for (const ch of changes) {
        const v = Number(ch.value);
        if (!Number.isFinite(v)) throw new BadRequestException(`The new value for ${ch.code} is not a number.`);
        const r = await c.query(`UPDATE property.award_rule SET value=$3 WHERE effective_from=$1 AND code=$2`, [dto.effectiveFrom, ch.code, v]);
        if (!r.rowCount) throw new BadRequestException(`There is no rule ${ch.code} to change.`);
      }
      await c.query(`INSERT INTO property.award_rule_set (effective_from, status, title, owner_user, note) VALUES ($1,'draft',$2,$3,$4)`, [dto.effectiveFrom, dto.title || null, user, dto.note || null]);
      return { effectiveFrom: dto.effectiveFrom, status: 'draft', copiedFrom: from instanceof Date ? from.toISOString().slice(0, 10) : String(from).slice(0, 10) };
    });
  }
  async editSetRule(council: string, user: string | null, effectiveFrom: string, dto: any) {
    const v = Number(dto.value);
    if (!Number.isFinite(v)) throw new BadRequestException('Give the new value.');
    return this.tenant.withUser(council, user, async (c) => {
      const st = (await c.query(`SELECT status FROM property.award_rule_set WHERE effective_from=$1`, [effectiveFrom])).rows[0]?.status || 'approved';
      if (st !== 'draft') throw new BadRequestException('Only a draft set of rules is changed. Approved rules are changed by a new dated set.');
      const r = await c.query(`UPDATE property.award_rule SET value=$3 WHERE effective_from=$1 AND code=$2`, [effectiveFrom, dto.code, v]);
      if (!r.rowCount) throw new NotFoundException('There is no such rule in that set.');
      return { effectiveFrom, code: dto.code, value: v };
    });
  }
  async submitSet(council: string, user: string | null, effectiveFrom: string, dto: any) {
    const ev = String(dto.testEvidence || '').trim();
    if (ev.length < 10) throw new BadRequestException('Describe the testing done: the scenarios run and what they showed.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.award_rule_set SET status='submitted', test_evidence=$2, submitted_by=$3, submitted_at=now() WHERE effective_from=$1 AND status='draft' RETURNING effective_from`, [effectiveFrom, ev, user]);
      if (!r.rowCount) throw new BadRequestException('Only a draft set of rules is submitted.');
      return { effectiveFrom, status: 'submitted' };
    });
  }
  async approveSet(council: string, user: string | null, effectiveFrom: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const s = (await c.query(`SELECT status, submitted_by FROM property.award_rule_set WHERE effective_from=$1 FOR UPDATE`, [effectiveFrom])).rows[0];
      if (!s) throw new NotFoundException('There is no such set of rules.');
      if (dto.approve === false) {
        if (s.status === 'approved') throw new BadRequestException('An approved set is replaced by a new dated set, not withdrawn.');
        await c.query(`UPDATE property.award_rule_set SET status='draft', note=$2 WHERE effective_from=$1`, [effectiveFrom, dto.note || 'Returned for changes']);
        return { effectiveFrom, status: 'draft' };
      }
      if (s.status !== 'submitted') throw new BadRequestException('Only a submitted set of rules, with its test evidence, is approved.');
      if (s.submitted_by && s.submitted_by === user) throw new ForbiddenException('Somebody other than the officer who submitted the rules has to approve them.');
      await c.query(`UPDATE property.award_rule_set SET status='approved', approved_by=$2, approved_at=now() WHERE effective_from=$1`, [effectiveFrom, user]);
      return { effectiveFrom, status: 'approved' };
    });
  }

  /* ---- WF-B11: allowances ------------------------------------------------------------ */
  allowanceTypes(council: string) {
    return this.tenant.query(council, `SELECT id, code, name, unit, rate, evidence_required AS "evidenceRequired", clause, is_active AS "isActive" FROM property.allowance_type ORDER BY name`);
  }
  async saveAllowanceType(council: string, user: string | null, dto: any) {
    const code = String(dto.code || '').trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9_]{1,19}$/.test(code)) throw new BadRequestException('Give the allowance a short code of letters.');
    if (!String(dto.name || '').trim()) throw new BadRequestException('Give the allowance a name.');
    if (!['per_day', 'per_hour', 'per_km', 'per_week', 'each'].includes(dto.unit)) throw new BadRequestException('An allowance is per day, per hour, per kilometre, per week or each.');
    const rate = Number(dto.rate);
    if (!(rate >= 0)) throw new BadRequestException('The rate is an amount.');
    return this.tenant.withUser(council, user, async (c) => ({
      id: (await c.query(`INSERT INTO property.allowance_type (code, name, unit, rate, evidence_required, clause, is_active) VALUES ($1,$2,$3,$4,$5,$6,$7)
                          ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name, unit=EXCLUDED.unit, rate=EXCLUDED.rate, evidence_required=EXCLUDED.evidence_required, clause=EXCLUDED.clause, is_active=EXCLUDED.is_active RETURNING id`,
        [code, String(dto.name).trim(), dto.unit, rate, !!dto.evidenceRequired, dto.clause || null, dto.isActive !== false])).rows[0].id, code }));
  }
  employeeAllowances(council: string, employeeId: string) {
    return this.tenant.query(council,
      `SELECT a.id, t.code, t.name, t.unit, t.rate, a.start_date::text AS "startDate", a.end_date::text AS "endDate" FROM property.employee_allowance a JOIN property.allowance_type t ON t.id=a.allowance_type_id WHERE a.employee_id=$1 ORDER BY a.start_date DESC`, [employeeId]);
  }
  async addEmployeeAllowance(council: string, user: string | null, dto: any) {
    if (!dto.employeeId || !dto.allowanceTypeId) throw new BadRequestException('Choose the employee and the allowance.');
    if (dto.startDate && !D.test(dto.startDate)) throw new BadRequestException('The start date is a date.');
    return this.tenant.withUser(council, user, async (c) => ({
      id: (await c.query(`INSERT INTO property.employee_allowance (employee_id, allowance_type_id, start_date, end_date, created_by) VALUES ($1,$2,COALESCE($3::date,current_date),$4,$5) RETURNING id`,
        [dto.employeeId, dto.allowanceTypeId, dto.startDate || null, dto.endDate || null, user])).rows[0].id }));
  }
  /* ---- WF-B14: the scenario library ---------------------------------------------------- */
  scenarios(council: string) {
    return this.tenant.query(council,
      `SELECT id, name, description, rule_code AS "ruleCode", as_at::text AS "asAt", instrument, base_rate AS "baseRate", settings, lines, expected,
              last_run_at AS "lastRunAt", last_passed AS "lastPassed" FROM property.award_scenario ORDER BY rule_code NULLS LAST, name`)
      .then((rows: any[]) => rows.map((r) => ({ ...r, baseRate: Number(r.baseRate) })));
  }
  async saveScenario(council: string, user: string | null, dto: any) {
    const name = String(dto.name || '').trim();
    if (!name) throw new BadRequestException('Give the scenario a name.');
    if (!D.test(dto.asAt || '')) throw new BadRequestException('Give the date whose rules the scenario is run under.');
    const base = Number(dto.baseRate);
    if (!(base > 0)) throw new BadRequestException('Give the base rate the scenario is paid at.');
    const lines = Array.isArray(dto.lines) ? dto.lines : [];
    if (!lines.length) throw new BadRequestException('A scenario needs at least one timesheet line.');
    for (const l of lines) {
      if (!D.test(String(l.workDate || ''))) throw new BadRequestException('Each line has a date.');
      if (l.kind !== 'standby' && !(Number(l.endMin) > Number(l.startMin))) throw new BadRequestException(`The line on ${l.workDate} needs a start before its finish.`);
    }
    const exp = dto.expected || {};
    if (!(exp.lines?.length || (exp.hours && Object.keys(exp.hours).length) || exp.total != null)) throw new BadRequestException('Say what the scenario expects: hours, payslip lines or a total.');
    return this.tenant.withUser(council, user, async (c) => {
      const p = [name, dto.description || null, dto.ruleCode || null, dto.asAt, dto.instrument || null, base, JSON.stringify(dto.settings || {}), JSON.stringify(lines), JSON.stringify(exp), user];
      const r = dto.id
        ? await c.query(`UPDATE property.award_scenario SET name=$2, description=$3, rule_code=$4, as_at=$5, instrument=$6, base_rate=$7, settings=$8, lines=$9, expected=$10, updated_at=now() WHERE id=$1 RETURNING id`, [dto.id, ...p.slice(0, 9)])
        : await c.query(`INSERT INTO property.award_scenario (name, description, rule_code, as_at, instrument, base_rate, settings, lines, expected, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`, p).catch((e: any) => {
            if (e?.code === '23505') throw new BadRequestException('There is already a scenario with that name.'); throw e; });
      if (!r.rowCount) throw new NotFoundException('There is no such scenario.');
      return { id: r.rows[0].id };
    });
  }
  /** Run one scenario and compare with what it expects. */
  async runScenario(council: string, user: string | null, id: string) {
    const [sc] = await this.tenant.query<any>(council, `SELECT * FROM property.award_scenario WHERE id=$1`, [id]);
    if (!sc) throw new NotFoundException('There is no such scenario.');
    const set = sc.settings || {};
    const got = await this.payroll.runScenario(council, {
      asAt: String(sc.as_at instanceof Date ? sc.as_at.toISOString() : sc.as_at).slice(0, 10), instrument: sc.instrument, baseRate: Number(sc.base_rate), lines: sc.lines,
      ordinaryDays: set.ordinaryDays, overtimeEligible: set.overtimeEligible, shiftWorker: set.shiftWorker, excess: set.excess, overtimeAsToil: set.overtimeAsToil, isFirstAider: set.isFirstAider,
    });
    const exp = sc.expected || {};
    const checks: any[] = [];
    const close = (a: any, b: any) => Math.abs(Number(a) - Number(b)) < 0.015;
    for (const [k, v] of Object.entries(exp.hours || {})) checks.push({ check: `${k} hours`, expected: Number(v), actual: (got.hours as any)[k] ?? 0, ok: close((got.hours as any)[k] ?? 0, v) });
    for (const l of exp.lines || []) {
      const amt = got.lines.filter((x: any) => x.description === l.description).reduce((t: number, x: any) => t + x.amount, 0);
      checks.push({ check: l.description, expected: Number(l.amount), actual: Math.round(amt * 100) / 100, ok: close(amt, l.amount) });
    }
    if (exp.total != null) checks.push({ check: 'Total earnings', expected: Number(exp.total), actual: got.total, ok: close(got.total, exp.total) });
    const passed = checks.every((x) => x.ok);
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.award_scenario SET last_run_at=now(), last_passed=$2, last_result=$3 WHERE id=$1`, [id, passed, JSON.stringify({ checks, got })]));
    return { id, name: sc.name, ruleCode: sc.rule_code, passed, checks, result: got };
  }
  async runAllScenarios(council: string, user: string | null) {
    const all = await this.tenant.query<any>(council, `SELECT id FROM property.award_scenario ORDER BY rule_code NULLS LAST, name`);
    const results: any[] = [];
    for (const s of all) results.push(await this.runScenario(council, user, s.id));
    return { ran: results.length, passed: results.filter((r) => r.passed).length, failed: results.filter((r) => !r.passed).length, results };
  }
  /** The results as a page to print and sign: each scenario, its checks and whether it passed. */
  async scenarioReport(council: string, user: string | null) {
    const r = await this.runAllScenarios(council, user);
    const esc = (v: any) => String(v ?? '').replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' } as any)[ch]);
    const rows = r.results.map((x: any) => `<h2 style="font-size:15px;margin:18px 0 4px">${esc(x.name)}${x.ruleCode ? ` (${esc(x.ruleCode)})` : ''}: ${x.passed ? 'PASSED' : 'FAILED'}</h2>`
      + `<table style="border-collapse:collapse;font-size:13px"><tr><th style="text-align:left;padding:3px 8px">Check</th><th style="text-align:right;padding:3px 8px">Expected</th><th style="text-align:right;padding:3px 8px">Actual</th><th style="padding:3px 8px">Result</th></tr>`
      + x.checks.map((k: any) => `<tr><td style="padding:3px 8px">${esc(k.check)}</td><td style="text-align:right;padding:3px 8px">${Number(k.expected).toFixed(2)}</td><td style="text-align:right;padding:3px 8px">${Number(k.actual).toFixed(2)}</td><td style="padding:3px 8px">${k.ok ? 'Pass' : 'Fail'}</td></tr>`).join('')
      + `</table>`).join('');
    return `<!doctype html><html lang="en-AU"><head><meta charset="utf-8"><title>Award scenario results</title></head><body style="font-family:Arial,sans-serif;max-width:820px;margin:24px auto">`
      + `<h1 style="font-size:20px">Award engine scenario results</h1><p>Run ${esc(new Date().toLocaleString('en-AU'))}. ${r.ran} scenario(s): ${r.passed} passed, ${r.failed} failed.</p>${rows}`
      + `<p style="margin-top:32px">Checked by: ______________________ &nbsp; Date: ____________</p><p>Approved by: ______________________ &nbsp; Date: ____________</p></body></html>`;
  }

  /* ---- WF-B2: rules the council defines, with conditions ----------------------------- */
  customRules(council: string) {
    return this.tenant.query(council,
      `SELECT r.id, r.code, r.name, r.instrument, r.conditions, r.outcome, r.amount, r.clause, r.effective_from::text AS "effectiveFrom", r.effective_to::text AS "effectiveTo",
              r.status, cu.display_name AS "createdBy", au.display_name AS "approvedBy", r.approved_at AS "approvedAt"
         FROM property.award_custom_rule r LEFT JOIN platform.app_user cu ON cu.id=r.created_by LEFT JOIN platform.app_user au ON au.id=r.approved_by
        ORDER BY r.status, r.name`);
  }
  async saveCustomRule(council: string, user: string | null, dto: any) {
    const code = String(dto.code || '').trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9_]{1,29}$/.test(code)) throw new BadRequestException('Give the rule a short code of letters, numbers and underscores.');
    if (!String(dto.name || '').trim()) throw new BadRequestException('Give the rule a name, as it will appear on the payslip.');
    if (!['per_hour', 'per_line', 'loading'].includes(dto.outcome)) throw new BadRequestException('A rule pays an amount per hour, an amount per line, or a loading on the base rate.');
    const amount = Number(dto.amount);
    if (!(amount > 0)) throw new BadRequestException('The amount is greater than zero.');
    if (dto.outcome === 'loading' && amount > 300) throw new BadRequestException('A loading is a percentage of the base rate, for example 15.');
    const c0 = dto.conditions || {};
    const cond: any = {};
    if (Array.isArray(c0.days) && c0.days.length) { if (!c0.days.every((d: any) => Number.isInteger(Number(d)) && Number(d) >= 0 && Number(d) <= 6)) throw new BadRequestException('Days are 0 (Sunday) to 6 (Saturday).'); cond.days = c0.days.map(Number); }
    if (c0.publicHoliday === true || c0.publicHoliday === false) cond.publicHoliday = c0.publicHoliday;
    if (c0.kind) { if (!['work', 'callout', 'standby'].includes(c0.kind)) throw new BadRequestException('A line is work, a call-out or standby.'); cond.kind = c0.kind; }
    for (const k of ['startBefore', 'endAfter']) if (c0[k] != null && c0[k] !== '') { const m = Number(c0[k]); if (!(m >= 0 && m <= 1440)) throw new BadRequestException('Times are minutes after midnight.'); cond[k] = m; }
    if (c0.workType) cond.workType = String(c0.workType).trim();
    if (c0.locationContains) cond.locationContains = String(c0.locationContains).trim();
    if (c0.minHours != null && c0.minHours !== '') { const m = Number(c0.minHours); if (!(m > 0 && m <= 24)) throw new BadRequestException('The minimum hours on a line is between 0 and 24.'); cond.minHours = m; }
    if (!Object.keys(cond).length) throw new BadRequestException('Give at least one condition, or the rule would pay on every line anybody works.');
    if (dto.effectiveFrom && !D.test(dto.effectiveFrom)) throw new BadRequestException('The start is a date.');
    if (dto.effectiveTo && !D.test(dto.effectiveTo)) throw new BadRequestException('The end is a date.');
    return this.tenant.withUser(council, user, async (c) => {
      const cur = (await c.query(`SELECT id, status FROM property.award_custom_rule WHERE code=$1`, [code])).rows[0];
      if (cur && cur.status !== 'draft') throw new BadRequestException(`${code} is ${cur.status}. An approved rule is not changed in place: retire it and make a new one from the date the change applies.`);
      const r = await c.query(
        `INSERT INTO property.award_custom_rule (code, name, instrument, conditions, outcome, amount, clause, effective_from, effective_to, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,COALESCE($8::date,current_date),$9::date,$10)
         ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name, instrument=EXCLUDED.instrument, conditions=EXCLUDED.conditions, outcome=EXCLUDED.outcome, amount=EXCLUDED.amount,
               clause=EXCLUDED.clause, effective_from=EXCLUDED.effective_from, effective_to=EXCLUDED.effective_to, created_by=EXCLUDED.created_by, updated_at=now()
         RETURNING id`,
        [code, String(dto.name).trim(), dto.instrument ? String(dto.instrument).trim() : null, JSON.stringify(cond), dto.outcome, amount, dto.clause || null, dto.effectiveFrom || null, dto.effectiveTo || null, user]);
      return { id: r.rows[0].id, code, status: 'draft', conditions: cond };
    });
  }
  async decideCustomRule(council: string, user: string | null, id: string, dto: any) {
    const action = dto.action === 'retire' ? 'retire' : 'approve';
    return this.tenant.withUser(council, user, async (c) => {
      const r = (await c.query(`SELECT status, created_by FROM property.award_custom_rule WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!r) throw new NotFoundException('There is no such rule.');
      if (action === 'approve') {
        if (r.status !== 'draft') throw new BadRequestException(`This rule is already ${r.status}.`);
        if (r.created_by && r.created_by === user) throw new ForbiddenException('Somebody other than the officer who wrote the rule has to approve it.');
        await c.query(`UPDATE property.award_custom_rule SET status='approved', approved_by=$2, approved_at=now(), updated_at=now() WHERE id=$1`, [id, user]);
        return { id, status: 'approved' };
      }
      if (r.status === 'retired') throw new BadRequestException('This rule is already retired.');
      await c.query(`UPDATE property.award_custom_rule SET status='retired', effective_to=COALESCE(effective_to, current_date), updated_at=now() WHERE id=$1`, [id]);
      return { id, status: 'retired' };
    });
  }

  /* ---- WF-B1: dated schedules of grade and step rates ------------------------------ */
  async rateSchedules(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT s.effective_from::text AS "effectiveFrom", s.title, s.basis, s.percent, s.status, cu.display_name AS "createdBy", au.display_name AS "approvedBy", s.approved_at AS "approvedAt",
              (SELECT count(*)::int FROM property.pay_rate_dated d WHERE d.effective_from = s.effective_from) AS rates
         FROM property.pay_rate_schedule s LEFT JOIN platform.app_user cu ON cu.id=s.created_by LEFT JOIN platform.app_user au ON au.id=s.approved_by
        ORDER BY s.effective_from DESC`);
    return rows.map((r: any) => ({ ...r, percent: r.percent == null ? null : Number(r.percent) }));
  }
  async scheduleRates(council: string, effectiveFrom: string) {
    return (await this.tenant.query<any>(council,
      `SELECT d.grade, d.step, d.hourly_rate AS "hourlyRate", p.hourly_rate AS "currentRate"
         FROM property.pay_rate_dated d LEFT JOIN property.pay_rate p ON p.award=d.award AND p.grade=d.grade AND p.step=d.step
        WHERE d.effective_from=$1 ORDER BY d.grade, d.step`, [effectiveFrom])).map((r: any) => ({ ...r, hourlyRate: Number(r.hourlyRate), currentRate: r.currentRate == null ? null : Number(r.currentRate) }));
  }
  /** A new schedule from a date: a percentage on the rates in force, or the
   *  figures themselves. The rates before it are kept as the first schedule,
   *  so a period before the date is still paid at them. */
  async createRateSchedule(council: string, user: string | null, dto: any) {
    if (!D.test(dto.effectiveFrom || '')) throw new BadRequestException('Give the date the new rates apply from.');
    const pct = dto.percent == null || dto.percent === '' ? null : Number(dto.percent);
    const figures: any[] = Array.isArray(dto.rates) ? dto.rates : [];
    if (pct == null && !figures.length) throw new BadRequestException('Give a percentage increase, or the rates for each grade and step.');
    if (pct != null && !(pct > -50 && pct < 100)) throw new BadRequestException('The increase is a percentage, for example 3.5.');
    return this.tenant.withUser(council, user, async (c) => {
      if ((await c.query(`SELECT 1 FROM property.pay_rate_schedule WHERE effective_from=$1`, [dto.effectiveFrom])).rowCount) throw new BadRequestException(`There is already a schedule of rates from ${dto.effectiveFrom}.`);
      if (!(await c.query(`SELECT 1 FROM property.pay_rate_schedule`)).rowCount) {
        await c.query(`INSERT INTO property.pay_rate_schedule (effective_from, title, basis, status, created_by, applied_at) VALUES ('2000-01-01','Rates in force before dated schedules','figures','applied',$1,now())`, [user]);
        await c.query(`INSERT INTO property.pay_rate_dated (effective_from, award, grade, step, hourly_rate) SELECT '2000-01-01', award, grade, step, hourly_rate FROM property.pay_rate`);
      }
      await c.query(`INSERT INTO property.pay_rate_schedule (effective_from, title, basis, percent, status, created_by) VALUES ($1,$2,$3,$4,'draft',$5)`,
        [dto.effectiveFrom, dto.title || null, pct != null ? 'percent' : 'figures', pct, user]);
      if (pct != null) {
        const round = dto.roundTo === 0.01 || dto.roundTo == null ? 2 : Number(dto.roundTo) === 0.1 ? 1 : 2;
        await c.query(
          `INSERT INTO property.pay_rate_dated (effective_from, award, grade, step, hourly_rate)
           SELECT $1, d.award, d.grade, d.step, round(d.hourly_rate * (1 + $2::numeric / 100), $3)
             FROM (SELECT DISTINCT ON (award, grade, step) award, grade, step, hourly_rate FROM property.pay_rate_dated d
                    JOIN property.pay_rate_schedule s USING (effective_from) WHERE s.effective_from < $1 AND s.status IN ('approved','applied')
                    ORDER BY award, grade, step, effective_from DESC) d`, [dto.effectiveFrom, pct, round]);
      }
      for (const f of figures) {
        const rate = Number(f.hourlyRate);
        if (!f.grade || !(Number(f.step) >= 1) || !(rate > 0)) throw new BadRequestException(`Each rate needs a grade, a step and an hourly rate (${JSON.stringify(f)}).`);
        await c.query(
          `INSERT INTO property.pay_rate_dated (effective_from, award, grade, step, hourly_rate) VALUES ($1, COALESCE($5,'Local Government (State) Award'), $2, $3, $4)
           ON CONFLICT (effective_from, award, grade, step) DO UPDATE SET hourly_rate = EXCLUDED.hourly_rate`, [dto.effectiveFrom, String(f.grade), Number(f.step), rate, f.award || null]);
      }
      const n = Number((await c.query(`SELECT count(*)::int AS n FROM property.pay_rate_dated WHERE effective_from=$1`, [dto.effectiveFrom])).rows[0].n);
      return { effectiveFrom: dto.effectiveFrom, status: 'draft', rates: n };
    });
  }
  /** Approved by somebody other than the officer who loaded it. A schedule
   *  whose date has come is applied to the rates in force straight away. */
  async approveRateSchedule(council: string, user: string | null, effectiveFrom: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const s = (await c.query(`SELECT status, created_by FROM property.pay_rate_schedule WHERE effective_from=$1 FOR UPDATE`, [effectiveFrom])).rows[0];
      if (!s) throw new NotFoundException('There is no schedule of rates from that date.');
      if (s.status !== 'draft') throw new BadRequestException(`This schedule is already ${s.status}.`);
      if (s.created_by && s.created_by === user) throw new ForbiddenException('Somebody other than the officer who loaded the rates has to approve them.');
      await c.query(`UPDATE property.pay_rate_schedule SET status='approved', approved_by=$2, approved_at=now() WHERE effective_from=$1`, [effectiveFrom, user]);
      const applied = await this.applyDueRates(c);
      return { effectiveFrom, status: applied.includes(effectiveFrom) ? 'applied' : 'approved' };
    });
  }
  /** Bring the rates in force today up to the latest approved schedule whose
   *  date has come. Run on approval and on the nightly pass. */
  async applyDueRates(c: any): Promise<string[]> {
    const due = (await c.query(`SELECT effective_from::text AS d FROM property.pay_rate_schedule WHERE status='approved' AND effective_from <= current_date ORDER BY effective_from`)).rows.map((r: any) => r.d);
    for (const d of due) {
      await c.query(
        `INSERT INTO property.pay_rate (award, grade, step, hourly_rate) SELECT award, grade, step, hourly_rate FROM property.pay_rate_dated WHERE effective_from=$1
         ON CONFLICT (award, grade, step) DO UPDATE SET hourly_rate = EXCLUDED.hourly_rate`, [d]);
      await c.query(`UPDATE property.pay_rate_schedule SET status='applied', applied_at=now() WHERE effective_from=$1`, [d]);
    }
    return due;
  }

  /* ---- WP08.04: the instruments covering an employee ------------------------------- */
  /** The instruments the council has rule sets for, to choose from. */
  async instrumentNames(council: string) {
    return (await this.tenant.query<any>(council,
      `SELECT award AS name, max(effective_from)::text AS "latestFrom", count(DISTINCT effective_from)::int AS sets FROM property.award_rule GROUP BY award ORDER BY award`));
  }
  employeeInstruments(council: string, employeeId: string) {
    return this.tenant.query(council,
      `SELECT id, instrument, role_title AS "roleTitle", is_primary AS "isPrimary", from_date::text AS "fromDate", to_date::text AS "toDate",
              grade, step, hourly_rate AS "hourlyRate", note,
              EXISTS (SELECT 1 FROM property.award_rule r WHERE r.award = i.instrument) AS "hasRules"
         FROM property.employee_instrument i WHERE employee_id=$1 ORDER BY is_primary DESC, from_date DESC`, [employeeId]);
  }
  /** Add an instrument to an employee, change it, or end it. Only one primary
   *  instrument is in force on any day; making one primary ends the primary
   *  status of the others. */
  async saveEmployeeInstrument(council: string, user: string | null, dto: any) {
    const name = String(dto.instrument || '').trim();
    if (!dto.employeeId && !dto.id) throw new BadRequestException('Choose the employee.');
    if (!dto.id && !name) throw new BadRequestException('Name the instrument: the award or enterprise agreement.');
    for (const k of ['fromDate', 'toDate']) if (dto[k] && !D.test(dto[k])) throw new BadRequestException('Give the dates as dates.');
    if (dto.fromDate && dto.toDate && dto.toDate < dto.fromDate) throw new BadRequestException('An instrument cannot end before it starts.');
    const rate = dto.hourlyRate == null || dto.hourlyRate === '' ? null : Number(dto.hourlyRate);
    if (rate != null && !(rate > 0)) throw new BadRequestException('The hourly rate is an amount greater than zero.');
    return this.tenant.withUser(council, user, async (c) => {
      let id = dto.id; let employeeId = dto.employeeId;
      if (id) {
        const cur = (await c.query(`SELECT employee_id FROM property.employee_instrument WHERE id=$1`, [id])).rows[0];
        if (!cur) throw new NotFoundException('There is no such instrument on the employee.');
        employeeId = cur.employee_id;
        await c.query(
          `UPDATE property.employee_instrument SET instrument=COALESCE(NULLIF($2,''), instrument), role_title=COALESCE($3, role_title), is_primary=COALESCE($4, is_primary),
                  from_date=COALESCE($5::date, from_date), to_date=CASE WHEN $6::boolean THEN $7::date ELSE to_date END,
                  grade=COALESCE($8, grade), step=COALESCE($9, step), hourly_rate=CASE WHEN $10::boolean THEN $11::numeric ELSE hourly_rate END, note=COALESCE($12, note), updated_at=now()
            WHERE id=$1`,
          [id, name, dto.roleTitle ?? null, dto.isPrimary == null ? null : !!dto.isPrimary, dto.fromDate || null, 'toDate' in dto, dto.toDate || null,
           dto.grade ?? null, dto.step == null || dto.step === '' ? null : Number(dto.step), 'hourlyRate' in dto, rate, dto.note ?? null]);
      } else {
        if (!(await c.query(`SELECT 1 FROM property.employee WHERE id=$1`, [employeeId])).rowCount) throw new NotFoundException('There is no such employee.');
        const first = !(await c.query(`SELECT 1 FROM property.employee_instrument WHERE employee_id=$1 AND (to_date IS NULL OR to_date >= current_date)`, [employeeId])).rowCount;
        id = (await c.query(
          `INSERT INTO property.employee_instrument (employee_id, instrument, role_title, is_primary, from_date, to_date, grade, step, hourly_rate, note, created_by)
           VALUES ($1,$2,$3,$4,COALESCE($5::date,current_date),$6::date,$7,$8,$9,$10,$11) RETURNING id`,
          [employeeId, name, dto.roleTitle || null, dto.isPrimary == null ? first : !!dto.isPrimary, dto.fromDate || null, dto.toDate || null,
           dto.grade || null, dto.step == null || dto.step === '' ? null : Number(dto.step), rate, dto.note || null, user])).rows[0].id;
      }
      if (dto.isPrimary === true) await c.query(`UPDATE property.employee_instrument SET is_primary=false, updated_at=now() WHERE employee_id=$1 AND id<>$2 AND is_primary`, [employeeId, id]);
      const hasRules = (await c.query(`SELECT 1 FROM property.award_rule r JOIN property.employee_instrument i ON i.instrument=r.award WHERE i.id=$1 LIMIT 1`, [id])).rowCount! > 0;
      return { id, hasRules, warning: hasRules ? null : 'There is no award rule set under this name yet, so the hours under it are interpreted under the rules in force until a set is created for it.' };
    });
  }

  claims(council: string, timesheetId: string) {
    return this.tenant.query(council,
      `SELECT c.id, c.work_date::text AS "workDate", t.code, t.name, t.unit, t.rate, c.quantity, round(c.quantity*t.rate,2) AS amount, c.note, c.evidence_document_id AS "evidenceDocumentId", t.evidence_required AS "evidenceRequired"
         FROM property.timesheet_allowance_claim c JOIN property.allowance_type t ON t.id=c.allowance_type_id WHERE c.timesheet_id=$1 ORDER BY c.work_date`, [timesheetId]);
  }
  /** A claim on a timesheet line. One that needs evidence cannot be made
   *  without it, and a timesheet already approved is corrected, not claimed on. */
  async addClaim(council: string, user: string | null, dto: any) {
    const qty = Number(dto.quantity);
    if (!dto.timesheetId || !dto.allowanceTypeId || !D.test(dto.workDate || '') || !(qty > 0)) throw new BadRequestException('Give the timesheet, allowance, date and quantity.');
    return this.tenant.withUser(council, user, async (c) => {
      const t = (await c.query(`SELECT status, week_ending::text AS we FROM property.timesheet WHERE id=$1`, [dto.timesheetId])).rows[0];
      if (!t) throw new NotFoundException('There is no such timesheet.');
      if (t.status !== 'draft') throw new BadRequestException('Allowances are claimed while the timesheet is a draft.');
      if (dto.workDate > t.we || dto.workDate < new Date(new Date(t.we + 'T00:00:00Z').getTime() - 6 * 86400000).toISOString().slice(0, 10)) throw new BadRequestException(`${dto.workDate} is not in the week ending ${t.we}.`);
      const at = (await c.query(`SELECT name, evidence_required FROM property.allowance_type WHERE id=$1 AND is_active`, [dto.allowanceTypeId])).rows[0];
      if (!at) throw new NotFoundException('There is no such allowance.');
      if (at.evidence_required && !dto.evidenceDocumentId) throw new BadRequestException(`${at.name} needs evidence: attach the receipt, log or licence first.`);
      return { id: (await c.query(`INSERT INTO property.timesheet_allowance_claim (timesheet_id, work_date, allowance_type_id, quantity, note, evidence_document_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [dto.timesheetId, dto.workDate, dto.allowanceTypeId, qty, dto.note || null, dto.evidenceDocumentId || null, user])).rows[0].id };
    });
  }

  /* ---- WF-B7: higher duties ---------------------------------------------------------- */
  higherDuties(council: string, q: any) {
    return this.tenant.query(council,
      `SELECT h.id, h.employee_id AS "employeeId", e.employee_number AS "employeeNumber", e.first_name || ' ' || e.last_name AS name, h.from_date::text AS "fromDate", h.to_date::text AS "toDate",
              h.grade, h.step, COALESCE(h.hourly_rate, pr.hourly_rate) AS "hourlyRate", h.plant_id AS "plantId", h.reason, h.status, ru.display_name AS "requestedBy", du.display_name AS "decidedBy", h.decided_at AS "decidedAt"
         FROM property.higher_duties h JOIN property.employee e ON e.id=h.employee_id LEFT JOIN property.pay_rate pr ON pr.grade=h.grade AND pr.step=h.step
         LEFT JOIN platform.app_user ru ON ru.id=h.requested_by LEFT JOIN platform.app_user du ON du.id=h.decided_by
        WHERE ($1::text IS NULL OR h.status=$1) ORDER BY h.from_date DESC LIMIT 300`, [q.status || null]);
  }
  /** A period at a higher classification (grade and step), or at the rate for
   *  a machine, which is how the operator classification on a plant line is
   *  paid. */
  async requestHigherDuties(council: string, user: string | null, dto: any) {
    if (!dto.employeeId) throw new BadRequestException('Choose the employee.');
    if (!D.test(dto.fromDate || '') || !D.test(dto.toDate || '') || dto.toDate < dto.fromDate) throw new BadRequestException('Give the period, from and to.');
    if (!String(dto.reason || '').trim()) throw new BadRequestException('Say why: whose position, or which machine.');
    const rate = dto.hourlyRate != null && dto.hourlyRate !== '' ? Number(dto.hourlyRate) : null;
    if (!dto.grade && !(rate! > 0)) throw new BadRequestException('Give the higher classification (grade and step) or the hourly rate.');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.grade && rate == null && !(await c.query(`SELECT 1 FROM property.pay_rate WHERE grade=$1 AND step=$2`, [dto.grade, Number(dto.step || 1)])).rowCount) throw new BadRequestException(`There is no rate for grade ${dto.grade} step ${dto.step || 1}.`);
      return { id: (await c.query(`INSERT INTO property.higher_duties (employee_id, from_date, to_date, grade, step, hourly_rate, plant_id, reason, requested_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [dto.employeeId, dto.fromDate, dto.toDate, dto.grade || null, dto.grade ? Number(dto.step || 1) : null, rate, dto.plantId || null, String(dto.reason).trim(), user])).rows[0].id, status: 'submitted' };
    });
  }
  async decideHigherDuties(council: string, user: string | null, id: string, dto: any) {
    const approve = dto.approve === true;
    if (!approve && !String(dto.note || '').trim()) throw new BadRequestException('Declining higher duties needs a reason.');
    return this.tenant.withUser(council, user, async (c) => {
      const h = (await c.query(`SELECT status, requested_by FROM property.higher_duties WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!h) throw new NotFoundException('There is no such higher duties request.');
      if (h.status !== 'submitted') throw new BadRequestException(`This request is already ${h.status}.`);
      if (approve && h.requested_by && h.requested_by === user) throw new ForbiddenException('Somebody other than the officer who asked has to approve higher duties.');
      await c.query(`UPDATE property.higher_duties SET status=$2, decided_by=$3, decided_at=now(), decision_note=$4 WHERE id=$1`, [id, approve ? 'approved' : 'declined', user, dto.note || null]);
      return { id, status: approve ? 'approved' : 'declined' };
    });
  }

  /* ---- WF-B4, WF-B5, WF-B8: the employee's settings and the banks ----------------------- */
  async saveWorkPattern(council: string, user: string | null, employeeId: string, dto: any) {
    if (dto.rdoPattern && !['19_day_month', '9_day_fortnight'].includes(dto.rdoPattern)) throw new BadRequestException('The RDO pattern is a 19 day month or a 9 day fortnight.');
    if (dto.excessTimeTreatment && !['toil', 'pay', 'record'].includes(dto.excessTimeTreatment)) throw new BadRequestException('Excess time is banked, paid or recorded only.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.employee SET rdo_pattern=$2, overtime_eligible=COALESCE($3, overtime_eligible), excess_time_treatment=COALESCE($4, excess_time_treatment), shift_worker=COALESCE($5, shift_worker) WHERE id=$1 RETURNING id`,
        [employeeId, dto.rdoPattern || null, dto.overtimeEligible == null ? null : !!dto.overtimeEligible, dto.excessTimeTreatment || null, dto.shiftWorker == null ? null : !!dto.shiftWorker]);
      if (!r.rowCount) throw new NotFoundException('There is no such employee.');
      return { id: employeeId };
    });
  }
  async setOvertimeAsToil(council: string, user: string | null, timesheetId: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const t = (await c.query(`SELECT status FROM property.timesheet WHERE id=$1`, [timesheetId])).rows[0];
      if (!t) throw new NotFoundException('There is no such timesheet.');
      if (t.status !== 'draft') throw new BadRequestException('The choice is made while the timesheet is a draft.');
      await c.query(`UPDATE property.timesheet SET overtime_as_toil=$2 WHERE id=$1`, [timesheetId, !!dto.overtimeAsToil]);
      return { id: timesheetId, overtimeAsToil: !!dto.overtimeAsToil };
    });
  }
  /** Time in lieu older than the type's expiry is forfeited: whatever the
   *  balance holds beyond what was banked within the expiry period. */
  async expireBanks(council: string, user: string | null, dto: any) {
    const asAt = D.test(dto.asAt || '') ? dto.asAt : new Date().toISOString().slice(0, 10);
    return this.tenant.withUser(council, user, async (c) => {
      const types = (await c.query(`SELECT id, code, expiry_months FROM property.leave_type WHERE expiry_months IS NOT NULL AND expiry_months > 0`)).rows;
      const out: any[] = [];
      for (const t of types) {
        const rows = (await c.query(
          `SELECT b.employee_id, b.balance_hours, COALESCE((SELECT sum(a.hours) FROM property.leave_accrual a WHERE a.employee_id=b.employee_id AND a.leave_type_id=b.leave_type_id AND a.movement='accrual'
                    AND a.effective_date > ($2::date - make_interval(months => $3::int))),0) AS recent
             FROM property.leave_balance b WHERE b.leave_type_id=$1 AND b.balance_hours > 0`, [t.id, asAt, t.expiry_months])).rows;
        for (const r of rows) {
          const exp = r2(Number(r.balance_hours) - Number(r.recent));
          if (exp <= 0) continue;
          await c.query(`INSERT INTO property.leave_accrual (employee_id, leave_type_id, movement, hours, effective_date, source, note, created_by) VALUES ($1,$2,'forfeited',$3::numeric,$4,'Expiry',$5,$6)`,
            [r.employee_id, t.id, -exp, asAt, `Older than ${t.expiry_months} months`, user]);
          await c.query(`UPDATE property.leave_balance SET taken_hours=taken_hours+$3::numeric, balance_hours=balance_hours-$3::numeric, as_at=CURRENT_DATE, updated_at=now() WHERE employee_id=$1 AND leave_type_id=$2`, [r.employee_id, t.id, exp]);
          out.push({ employeeId: r.employee_id, leaveType: t.code, forfeited: exp });
        }
      }
      return { asAt, forfeited: out };
    });
  }
  /** Paying out TOIL or RDO: the hours come off the bank and are paid in the
   *  next pay run at the employee's ordinary rate. */
  async payoutBank(council: string, user: string | null, dto: any) {
    if (!['TOIL', 'RDO'].includes(dto.leaveCode)) throw new BadRequestException('Only time in lieu or RDO is paid out here.');
    const hours = Number(dto.hours);
    if (!dto.employeeId || !(hours > 0)) throw new BadRequestException('Give the employee and the hours.');
    return this.tenant.withUser(council, user, async (c) => {
      const t = (await c.query(`SELECT id, name FROM property.leave_type WHERE code=$1`, [dto.leaveCode])).rows[0];
      const b = (await c.query(`SELECT balance_hours FROM property.leave_balance WHERE employee_id=$1 AND leave_type_id=$2 FOR UPDATE`, [dto.employeeId, t.id])).rows[0];
      if (!b || Number(b.balance_hours) < hours) throw new BadRequestException(`The ${t.name} balance is ${r2(b?.balance_hours || 0)} hours.`);
      const e = (await c.query(`SELECT COALESCE(external_base_rate, CASE WHEN pay_basis='salary' AND annual_salary > 0 THEN annual_salary/52/38 END, pr.hourly_rate, 0) AS rate
                                  FROM property.employee em LEFT JOIN property.position p ON p.id=em.position_id LEFT JOIN property.pay_rate pr ON pr.grade=p.grade AND pr.step=p.step WHERE em.id=$1`, [dto.employeeId])).rows[0];
      const rate = dto.hourlyRate ? Number(dto.hourlyRate) : Number(e?.rate || 0);
      if (!(rate > 0)) throw new BadRequestException('There is no hourly rate to pay it at; give one.');
      await c.query(`INSERT INTO property.leave_accrual (employee_id, leave_type_id, movement, hours, effective_date, source, created_by) VALUES ($1,$2,'cashed_out',$3::numeric,CURRENT_DATE,'Paid out',$4)`, [dto.employeeId, t.id, -hours, user]);
      await c.query(`UPDATE property.leave_balance SET taken_hours=taken_hours+$3::numeric, balance_hours=balance_hours-$3::numeric, as_at=CURRENT_DATE, updated_at=now() WHERE employee_id=$1 AND leave_type_id=$2`, [dto.employeeId, t.id, hours]);
      const amount = r2(hours * rate);
      const id = (await c.query(`INSERT INTO property.pay_adjustment (employee_id, kind, description, amount, created_by) VALUES ($1,'bank_payout',$2,$3,$4) RETURNING id`, [dto.employeeId, `${t.name} paid out (${hours} hours)`, amount, user])).rows[0].id;
      return { id, hours, amount };
    });
  }
}
