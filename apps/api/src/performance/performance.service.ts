import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

/**
 * PerformanceService — mid-year / annual performance reviews. A review belongs
 * to a cycle and an employee, carries goals and capability ratings, and moves
 * draft → self → manager → signed as each party signs off.
 */
@Injectable()
export class PerformanceService {
  constructor(private readonly tenant: TenantService) {}

  private static readonly DEFAULT_CAPABILITIES = ['Service & community focus', 'Teamwork & collaboration', 'Accountability & safety', 'Communication', 'Continuous improvement'];

  /** Review cycles (for the picker / new-review form). */
  cycles(council: string) {
    return this.tenant.query(council,
      `SELECT id, name, kind, status, opens_on AS "opensOn", closes_on AS "closesOn" FROM property.perf_cycle ORDER BY opens_on DESC NULLS LAST, name`);
  }

  /** Create a review cycle (councils configure their own periods). */
  async createCycle(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!dto?.name?.trim()) throw new BadRequestException('A cycle name is required.');
      const kind = ['mid_year', 'annual', 'probation'].includes(dto.kind) ? dto.kind : 'annual';
      const r = await c.query(
        `INSERT INTO property.perf_cycle (name, kind, status, opens_on, closes_on) VALUES ($1,$2,'open',$3,$4) RETURNING id`,
        [dto.name.trim(), kind, dto.opensOn || null, dto.closesOn || null]);
      return { id: r.rows[0].id };
    });
  }

  /** Start a performance review for an employee in a cycle (seeds capabilities). */
  async createReview(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!dto?.employeeId) throw new BadRequestException('Choose an employee to review.');
      let cycleId = dto.cycleId;
      if (!cycleId) {
        cycleId = (await c.query(`SELECT id FROM property.perf_cycle ORDER BY opens_on DESC NULLS LAST LIMIT 1`)).rows[0]?.id;
        if (!cycleId) cycleId = (await c.query(`INSERT INTO property.perf_cycle (name, kind, status) VALUES ('Review', 'annual', 'open') RETURNING id`)).rows[0].id;
      }
      const dup = (await c.query(`SELECT id FROM property.perf_review WHERE cycle_id=$1 AND employee_id=$2`, [cycleId, dto.employeeId])).rows[0];
      if (dup) throw new BadRequestException('That employee already has a review in this cycle.');
      const reviewer = (await c.query(
        `SELECT pos.reports_to_id AS r FROM property.employee e LEFT JOIN property.position pos ON pos.id=e.position_id WHERE e.id=$1`, [dto.employeeId])).rows[0]?.r || null;
      const rev = (await c.query(
        `INSERT INTO property.perf_review (cycle_id, employee_id, reviewer_position_id, status, created_by) VALUES ($1,$2,$3,'draft',$4) RETURNING id`,
        [cycleId, dto.employeeId, reviewer, user])).rows[0];
      let i = 0;
      for (const name of PerformanceService.DEFAULT_CAPABILITIES) {
        await c.query(`INSERT INTO property.perf_capability (review_id, name, sort_order) VALUES ($1,$2,$3)`, [rev.id, name, i++]);
      }
      return { id: rev.id };
    });
  }

  /** Update a capability rating. */
  async saveCapability(council: string, user: string | null, reviewId: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        await c.query(`UPDATE property.perf_capability SET name=COALESCE($3,name), rating=$4 WHERE id=$1 AND review_id=$2`,
          [dto.id, reviewId, dto.name || null, dto.rating == null || dto.rating === '' ? null : Number(dto.rating)]);
        return { id: dto.id };
      }
      const ord = (await c.query(`SELECT COALESCE(MAX(sort_order),0)+1 AS n FROM property.perf_capability WHERE review_id=$1`, [reviewId])).rows[0].n;
      const r = await c.query(`INSERT INTO property.perf_capability (review_id, name, rating, sort_order) VALUES ($1,$2,$3,$4) RETURNING id`,
        [reviewId, dto.name || 'Capability', dto.rating == null || dto.rating === '' ? null : Number(dto.rating), ord]);
      return { id: r.rows[0].id };
    });
  }

  /** List of reviews for the review picker. */
  reviews(council: string) {
    return this.tenant.query(council,
      `SELECT r.id,
              NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS "employeeName",
              e.employee_number AS "employeeNumber",
              p.title AS "positionTitle",
              cy.name AS "cycleName",
              r.status, r.overall_rating AS "overallRating"
         FROM property.perf_review r
         LEFT JOIN property.employee e   ON e.id = r.employee_id
         LEFT JOIN property.position p   ON p.id = e.position_id
         LEFT JOIN property.perf_cycle cy ON cy.id = r.cycle_id
        ORDER BY cy.opens_on DESC NULLS LAST, e.last_name, e.first_name`);
  }

  /** Full review — header, employee, reviewer, ordered goals + capabilities. */
  async review(council: string, id: string) {
    const r = (await this.tenant.query<any>(council,
      `SELECT r.id, r.cycle_id AS "cycleId", r.employee_id AS "employeeId",
              r.status, r.overall_rating AS "overallRating",
              r.manager_comment AS "managerComment", r.self_comment AS "selfComment",
              r.employee_signed_at AS "employeeSignedAt", r.manager_signed_at AS "managerSignedAt",
              NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS "employeeName",
              e.employee_number AS "employeeNumber",
              ep.title AS "positionTitle",
              rp.title AS "reviewerTitle",
              cy.name AS "cycleName"
         FROM property.perf_review r
         LEFT JOIN property.employee e   ON e.id = r.employee_id
         LEFT JOIN property.position ep  ON ep.id = e.position_id
         LEFT JOIN property.position rp  ON rp.id = r.reviewer_position_id
         LEFT JOIN property.perf_cycle cy ON cy.id = r.cycle_id
        WHERE r.id = $1`, [id]))[0];
    if (!r) throw new NotFoundException('Review not found');
    r.goals = await this.tenant.query(council,
      `SELECT id, title, detail, progress, rating, sort_order AS "sortOrder"
         FROM property.perf_goal WHERE review_id = $1 ORDER BY sort_order, title`, [id]);
    r.capabilities = await this.tenant.query(council,
      `SELECT id, name, rating, sort_order AS "sortOrder"
         FROM property.perf_capability WHERE review_id = $1 ORDER BY sort_order, name`, [id]);
    return r;
  }

  /** Update the free-text comments and/or overall rating. */
  async saveReview(council: string, user: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const ex = (await c.query(`SELECT id FROM property.perf_review WHERE id=$1`, [id])).rows[0];
      if (!ex) throw new NotFoundException('Review not found');
      await c.query(
        `UPDATE property.perf_review
            SET manager_comment = COALESCE($2, manager_comment),
                self_comment    = COALESCE($3, self_comment),
                overall_rating  = COALESCE($4, overall_rating)
          WHERE id = $1`,
        [id, dto?.managerComment ?? null, dto?.selfComment ?? null,
         dto?.overallRating == null || dto.overallRating === '' ? null : Number(dto.overallRating)]);
      return { id };
    });
  }

  /** Upsert a single goal on a review. */
  async saveGoal(council: string, user: string | null, reviewId: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!dto?.title) throw new BadRequestException('A goal title is required.');
      const rev = (await c.query(`SELECT id FROM property.perf_review WHERE id=$1`, [reviewId])).rows[0];
      if (!rev) throw new NotFoundException('Review not found');
      if (dto.id) {
        await c.query(
          `UPDATE property.perf_goal SET title=$2, detail=$3, progress=$4, rating=$5
            WHERE id=$1 AND review_id=$6`,
          [dto.id, dto.title, dto.detail || null, Number(dto.progress || 0), dto.rating ?? null, reviewId]);
        return { id: dto.id };
      }
      const ord = (await c.query(
        `SELECT COALESCE(MAX(sort_order),0)+1 AS n FROM property.perf_goal WHERE review_id=$1`, [reviewId])).rows[0].n;
      const r = await c.query(
        `INSERT INTO property.perf_goal (review_id, title, detail, progress, rating, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [reviewId, dto.title, dto.detail || null, Number(dto.progress || 0), dto.rating ?? null, ord]);
      return { id: r.rows[0].id };
    });
  }

  /** Record a sign-off. Employee signing advances the review to 'signed'. */
  async sign(council: string, user: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const rev = (await c.query(`SELECT id, status FROM property.perf_review WHERE id=$1`, [id])).rows[0];
      if (!rev) throw new NotFoundException('Review not found');
      const who = dto?.who;
      if (who === 'manager') {
        await c.query(
          `UPDATE property.perf_review
              SET manager_signed_at = now(),
                  status = CASE WHEN status IN ('draft','self') THEN 'manager' ELSE status END
            WHERE id = $1`, [id]);
      } else if (who === 'employee') {
        await c.query(
          `UPDATE property.perf_review SET employee_signed_at = now(), status = 'signed' WHERE id = $1`, [id]);
      } else {
        throw new BadRequestException("who must be 'manager' or 'employee'");
      }
      return { id };
    });
  }
}
