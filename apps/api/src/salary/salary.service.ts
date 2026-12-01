import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

/**
 * SalaryService — the annual salary review. A round holds a budget pool and a
 * line per employee proposing an award-step or merit uplift (or none, where the
 * incumbent is already at the top of their band). Budget used is the sum of the
 * proposed increases; a round is prepared as a draft and then submitted for
 * approval.
 */
@Injectable()
export class SalaryService {
  constructor(private readonly tenant: TenantService) {}

  /** Create a new salary review round and seed a proposal line per active
   *  employee (current salary derived from the award pay rate). */
  async createRound(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!dto?.name?.trim()) throw new BadRequestException('A round name is required.');
      const round = (await c.query(
        `INSERT INTO property.salary_round (name, effective_on, budget_pool, org_unit_id, status, created_by)
         VALUES ($1,$2,$3,$4,'draft',$5) RETURNING id`,
        [dto.name.trim(), dto.effectiveOn || null, Number(dto.budgetPool) || 0, dto.orgUnitId || null, user])).rows[0];
      await c.query(
        `INSERT INTO property.salary_line (round_id, employee_id, current_salary, current_step, proposed_step, increase, reason)
         SELECT $1, e.id, ROUND(COALESCE(pr.hourly_rate,0) * 38 * 52), p.step, p.step, 0, 'none'
           FROM property.employee e
           JOIN property.position p ON p.id = e.position_id
           LEFT JOIN property.pay_rate pr ON pr.grade = p.grade AND pr.step = p.step
          WHERE e.status = 'active' AND ($2::uuid IS NULL OR p.org_unit_id = $2)`,
        [round.id, dto.orgUnitId || null]);
      return { id: round.id };
    });
  }

  /** Salary review rounds (list grid). */
  async rounds(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT r.id, r.name, r.effective_on AS "effectiveOn", r.budget_pool AS "budgetPool", r.status,
              (SELECT count(*) FROM property.salary_line l WHERE l.round_id = r.id) AS "lineCount",
              (SELECT COALESCE(sum(l.increase), 0) FROM property.salary_line l WHERE l.round_id = r.id) AS "budgetUsed"
         FROM property.salary_round r
        ORDER BY r.effective_on DESC NULLS LAST, r.created_at DESC`);
    for (const r of rows) { r.lineCount = Number(r.lineCount); r.budgetUsed = Number(r.budgetUsed); r.budgetPool = Number(r.budgetPool); }
    return rows;
  }

  /** Round detail — the round, its lines (with employee + position), and budget totals. */
  async round(council: string, id: string) {
    const r = (await this.tenant.query<any>(council,
      `SELECT r.id, r.name, r.effective_on AS "effectiveOn", r.budget_pool AS "budgetPool",
              r.status, r.org_unit_id AS "orgUnitId", ou.name AS "orgUnitName"
         FROM property.salary_round r
         LEFT JOIN property.org_unit ou ON ou.id = r.org_unit_id
        WHERE r.id = $1`, [id]))[0];
    if (!r) throw new NotFoundException('Salary round not found');
    const lines = await this.tenant.query<any>(council,
      `SELECT l.id, l.employee_id AS "employeeId",
              NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS "employeeName",
              e.employee_number AS "employeeNumber",
              p.title AS "positionTitle", p.grade AS "grade",
              l.current_salary AS "currentSalary", l.current_step AS "currentStep",
              l.proposed_step AS "proposedStep", l.proposed_salary AS "proposedSalary",
              l.increase, l.reason, l.note, l.business_case_doc_id AS "businessCaseDocId"
         FROM property.salary_line l
         LEFT JOIN property.employee e ON e.id = l.employee_id
         LEFT JOIN property.position p ON p.id = e.position_id
        WHERE l.round_id = $1
        ORDER BY e.employee_number`, [id]);
    for (const l of lines) {
      l.currentSalary = l.currentSalary == null ? null : Number(l.currentSalary);
      l.proposedSalary = l.proposedSalary == null ? null : Number(l.proposedSalary);
      l.increase = l.increase == null ? 0 : Number(l.increase);
    }
    r.budgetPool = Number(r.budgetPool);
    r.budgetUsed = lines.reduce((s, l) => s + (Number(l.increase) || 0), 0);
    r.remaining = r.budgetPool - r.budgetUsed;
    const uplifts = lines.filter((l) => Number(l.currentSalary) > 0).map((l) => (Number(l.increase) || 0) / Number(l.currentSalary) * 100);
    r.avgUpliftPct = uplifts.length ? uplifts.reduce((s, u) => s + u, 0) / uplifts.length : 0;
    r.lineCount = lines.length;
    r.lines = lines;
    return r;
  }

  /** Update a line — proposed step/salary, increase, reason, note. */
  async saveLine(council: string, user: string | null, roundId: string, lineId: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `UPDATE property.salary_line SET
            proposed_step = COALESCE($3, proposed_step),
            proposed_salary = COALESCE($4, proposed_salary),
            increase = COALESCE($5, increase),
            reason = COALESCE($6, reason),
            note = COALESCE($7, note)
          WHERE id = $1 AND round_id = $2`,
        [lineId, roundId,
         dto?.proposedStep ?? null, dto?.proposedSalary ?? null, dto?.increase ?? null,
         dto?.reason ?? null, dto?.note ?? null]);
      if (!r.rowCount) throw new NotFoundException('Salary line not found');
      return { id: lineId };
    });
  }

  /** Submit a round for approval (only from draft). */
  async submit(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const cur = (await c.query(`SELECT status FROM property.salary_round WHERE id=$1`, [id])).rows[0];
      if (!cur) throw new NotFoundException('Salary round not found');
      if (cur.status !== 'draft') throw new BadRequestException('Only a draft round can be submitted for approval.');
      await c.query(`UPDATE property.salary_round SET status='submitted', updated_at=now() WHERE id=$1`, [id]);
      return { id, status: 'submitted' };
    });
  }
}
