import { Injectable, BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

/**
 * RecruitmentService — the hiring + onboarding module. A job_requisition attracts
 * applicants; each applicant's application moves through a pipeline of stages
 * (applied → screening → interview → offer → hired/rejected). When a new starter
 * accepts, an onboarding_case tracks their induction checklist across three
 * phases (before day one, day one, first week). The careers list + apply form are
 * served PUBLICLY (unauthenticated) so anyone can browse open roles and apply.
 */
@Injectable()
export class RecruitmentService {
  constructor(private readonly tenant: TenantService) {}

  private static readonly STAGES = ['applied', 'screening', 'interview', 'offer', 'hired', 'rejected'];
  private static readonly TASK_STATUS = ['todo', 'doing', 'done'];

  // ---- requisitions --------------------------------------------------------
  requisitions(council: string) {
    return this.tenant.query(council,
      `SELECT r.id, r.reference, r.title, r.grade, r.employment_type AS "employmentType",
              r.salary_min AS "salaryMin", r.salary_max AS "salaryMax", r.summary, r.status,
              r.closes_on AS "closesOn", r.created_at AS "createdAt",
              (SELECT count(*)::int FROM property.application a WHERE a.requisition_id = r.id) AS "applicationCount",
              (SELECT count(*)::int FROM property.application a WHERE a.requisition_id = r.id AND a.stage = 'applied') AS "newCount"
         FROM property.job_requisition r
        ORDER BY r.created_at DESC`);
  }

  async requisition(council: string, id: string) {
    const r = (await this.tenant.query<any>(council,
      `SELECT r.id, r.reference, r.title, r.position_id AS "positionId", r.org_unit_id AS "orgUnitId",
              r.grade, r.employment_type AS "employmentType", r.salary_min AS "salaryMin",
              r.salary_max AS "salaryMax", r.summary, r.about, r.status, r.closes_on AS "closesOn",
              ou.name AS "unit", r.created_at AS "createdAt"
         FROM property.job_requisition r
         LEFT JOIN property.org_unit ou ON ou.id = r.org_unit_id
        WHERE r.id = $1`, [id]))[0];
    if (!r) throw new NotFoundException('Requisition not found');
    r.applications = await this.tenant.query(council,
      `SELECT a.id, a.reference, a.stage, a.rating, a.cover_note AS "coverNote",
              NULLIF(trim(concat(ap.first_name,' ',ap.last_name)),'') AS "name",
              ap.email, ap.phone, ap.right_to_work AS "rightToWork", a.created_at AS "createdAt"
         FROM property.application a
         JOIN property.applicant ap ON ap.id = a.applicant_id
        WHERE a.requisition_id = $1
        ORDER BY a.rating DESC NULLS LAST, a.created_at`, [id]);
    return r;
  }

  async saveRequisition(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!dto?.title) throw new BadRequestException('A job title is required.');
      const status = dto.status || 'draft';
      if (dto.id) {
        await c.query(
          `UPDATE property.job_requisition SET title=$2, grade=$3, employment_type=COALESCE($4, employment_type),
             salary_min=$5, salary_max=$6, summary=$7, about=$8, status=$9, closes_on=$10,
             position_id=$11, org_unit_id=$12, updated_at=now()
           WHERE id=$1`,
          [dto.id, dto.title, dto.grade || null, dto.employmentType || null,
           dto.salaryMin ?? null, dto.salaryMax ?? null, dto.summary || null, dto.about || null,
           status, dto.closesOn || null, dto.positionId || null, dto.orgUnitId || null]);
        return { id: dto.id };
      }
      // JR-#### from a sequence. Requisitions are routinely deleted while still a
      // draft, which walks count(*) backwards and makes the next reference collide
      // with a live one; the reference is advertised on the careers page, so it
      // must not be reused. Format is unchanged.
      const ref = (await c.query(`SELECT meta.next_ref('seq_job_requisition','JR-',4) AS ref`)).rows[0].ref;
      const r = await c.query(
        `INSERT INTO property.job_requisition (reference, title, grade, employment_type, salary_min, salary_max,
            summary, about, status, closes_on, position_id, org_unit_id, created_by)
         VALUES ($1,$2,$3,COALESCE($4,'permanent'),$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
        [ref, dto.title, dto.grade || null, dto.employmentType || null, dto.salaryMin ?? null, dto.salaryMax ?? null,
         dto.summary || null, dto.about || null, status, dto.closesOn || null,
         dto.positionId || null, dto.orgUnitId || null, user]);
      return { id: r.rows[0].id, reference: ref };
    });
  }

  // ---- application pipeline ------------------------------------------------
  async moveStage(council: string, user: string | null, id: string, stage: string) {
    if (!RecruitmentService.STAGES.includes(stage)) throw new BadRequestException('Invalid stage');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `UPDATE property.application SET stage=$2, updated_at=now() WHERE id=$1 RETURNING id`, [id, stage]);
      if (!r.rowCount) throw new NotFoundException('Application not found');
      return { ok: true, stage };
    });
  }

  // ---- onboarding ----------------------------------------------------------
  async onboardingCases(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT c.id, c.starts_on AS "startsOn", c.status,
              NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS "employeeName",
              e.employee_number AS "employeeNumber",
              p.title AS "positionTitle",
              (SELECT count(*)::int FROM property.onboarding_task t WHERE t.case_id = c.id) AS "totalTasks",
              (SELECT count(*)::int FROM property.onboarding_task t WHERE t.case_id = c.id AND t.status = 'done') AS "doneTasks"
         FROM property.onboarding_case c
         LEFT JOIN property.employee e ON e.id = c.employee_id
         LEFT JOIN property.position p ON p.id = e.position_id
        ORDER BY c.starts_on DESC NULLS LAST`);
    for (const r of rows) r.percent = r.totalTasks ? Math.round((r.doneTasks / r.totalTasks) * 100) : 0;
    return rows;
  }

  async onboardingCase(council: string, id: string) {
    const c = (await this.tenant.query<any>(council,
      `SELECT c.id, c.starts_on AS "startsOn", c.status,
              NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS "employeeName",
              e.employee_number AS "employeeNumber", e.email AS "employeeEmail",
              p.title AS "positionTitle"
         FROM property.onboarding_case c
         LEFT JOIN property.employee e ON e.id = c.employee_id
         LEFT JOIN property.position p ON p.id = e.position_id
        WHERE c.id = $1`, [id]))[0];
    if (!c) throw new NotFoundException('Onboarding case not found');
    const tasks = await this.tenant.query<any>(council,
      `SELECT id, phase, title, detail, status, assigned_to AS "assignedTo", sort_order AS "sortOrder",
              completed_at AS "completedAt"
         FROM property.onboarding_task WHERE case_id = $1 ORDER BY sort_order, title`, [id]);
    c.tasks = tasks;
    c.phases = {
      before: tasks.filter((t) => t.phase === 'before'),
      day_one: tasks.filter((t) => t.phase === 'day_one'),
      first_week: tasks.filter((t) => t.phase === 'first_week'),
    };
    c.totalTasks = tasks.length;
    c.doneTasks = tasks.filter((t) => t.status === 'done').length;
    c.percent = c.totalTasks ? Math.round((c.doneTasks / c.totalTasks) * 100) : 0;
    return c;
  }

  async setTask(council: string, user: string | null, id: string, status: string) {
    if (!RecruitmentService.TASK_STATUS.includes(status)) throw new BadRequestException('Invalid status');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `UPDATE property.onboarding_task
            SET status=$2, completed_at = CASE WHEN $2 = 'done' THEN now() ELSE NULL END
          WHERE id=$1 RETURNING id`, [id, status]);
      if (!r.rowCount) throw new NotFoundException('Task not found');
      return { ok: true, status };
    });
  }

  // ---- PUBLIC careers + apply ---------------------------------------------
  careers(council: string) {
    return this.tenant.query(council,
      `SELECT r.reference, r.title, r.grade, r.employment_type AS "employmentType",
              r.salary_min AS "salaryMin", r.salary_max AS "salaryMax", r.summary, r.closes_on AS "closesOn"
         FROM property.job_requisition r
        WHERE r.status = 'open'
        ORDER BY r.created_at DESC`);
  }

  /** Add a candidate to a requisition from inside the system (recruiter entry). */
  async addApplication(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!dto?.requisitionId) throw new BadRequestException('Choose a requisition.');
      if (!dto?.firstName?.trim() || !dto?.lastName?.trim()) throw new BadRequestException('Enter the candidate\'s first and last name.');
      const req = (await c.query(`SELECT id FROM property.job_requisition WHERE id=$1`, [dto.requisitionId])).rows[0];
      if (!req) throw new NotFoundException('Requisition not found');
      const app = (await c.query(
        `INSERT INTO property.applicant (first_name, last_name, email, phone, right_to_work, source)
         VALUES ($1,$2,$3,$4,$5,'internal') RETURNING id`,
        [dto.firstName.trim(), dto.lastName.trim(), dto.email || null, dto.phone || null, dto.rightToWork || null])).rows[0];
      // APP-#### from a sequence, shared with the public apply() path below. A
      // recruiter adding a candidate at the same moment a website application
      // lands both counted the same rows and produced the same reference, and one
      // of the two 500d. Format is unchanged.
      const ref = (await c.query(`SELECT meta.next_ref('seq_application','APP-',4) AS ref`)).rows[0].ref;
      const r = await c.query(
        `INSERT INTO property.application (reference, requisition_id, applicant_id, stage, cover_note)
         VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [ref, dto.requisitionId, app.id, dto.stage || 'applied', dto.coverNote || null]);
      return { id: r.rows[0].id, reference: ref };
    });
  }

  /** Start an onboarding case for a hire, seeding tasks from the templates.
   *  If the starter isn't in the system yet, pass `newStarter: {firstName,
   *  lastName, employeeNumber?, email?, phone?, positionId?, startDate?}` and the
   *  employee record is created first, then onboarded — all in one transaction. */
  async createCase(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      let employeeId: string | undefined = dto?.employeeId;

      // create a brand-new starter when one isn't chosen from the list
      if (!employeeId && dto?.newStarter) {
        const ns = dto.newStarter;
        if (!ns.firstName?.trim() || !ns.lastName?.trim()) throw new BadRequestException('Enter the new starter\'s first and last name.');
        let num = (ns.employeeNumber || '').trim();
        if (num) {
          const clash = (await c.query(`SELECT id FROM property.employee WHERE employee_number=$1`, [num])).rows[0];
          if (clash) throw new BadRequestException('That employee number is already in use.');
        } else {
          // E#### from the employee-number sequence. max(employee_number)+1 read
          // the table outside any lock, so onboarding two starters at once gave
          // both the same number and the second insert 500d on the unique column;
          // it also re-issued a number as soon as the highest employee was
          // deleted. Format is unchanged.
          num = (await c.query(`SELECT meta.next_ref('seq_employee_number','E',4) AS ref`)).rows[0].ref;
        }
        if (ns.positionId) {
          const pos = (await c.query(`SELECT id FROM property.position WHERE id=$1`, [ns.positionId])).rows[0];
          if (!pos) throw new NotFoundException('Position not found');
        }
        // The clash check above is a courtesy for a hand-typed number; it cannot
        // stop a number taken between that SELECT and this INSERT. Translate the
        // unique violation into a clean conflict instead of letting a raw 23505
        // surface as a 500.
        let emp: any;
        try {
          emp = (await c.query(
            `INSERT INTO property.employee (employee_number, first_name, last_name, email, phone, position_id, status, start_date, created_by)
             VALUES ($1,$2,$3,$4,$5,$6,'active',$7,$8) RETURNING id`,
            [num, ns.firstName.trim(), ns.lastName.trim(), ns.email || null, ns.phone || null, ns.positionId || null, ns.startDate || dto.startsOn || null, user])).rows[0];
        } catch (e: any) {
          if (e?.code === '23505') throw new ConflictException(`Employee number ${num} was taken a moment ago — try again.`);
          throw e;
        }
        employeeId = emp.id;
      }

      if (!employeeId) throw new BadRequestException('Choose the new starter, or add a new one.');
      const dup = (await c.query(`SELECT id FROM property.onboarding_case WHERE employee_id=$1 AND status='active'`, [employeeId])).rows[0];
      if (dup) throw new BadRequestException('That employee already has an active onboarding case.');
      const kase = (await c.query(
        `INSERT INTO property.onboarding_case (employee_id, starts_on, status, created_by) VALUES ($1,$2,'active',$3) RETURNING id`,
        [employeeId, dto.startsOn || dto?.newStarter?.startDate || null, user])).rows[0];
      const tpls = await c.query(`SELECT phase, title, detail, sort_order FROM property.onboarding_task_template ORDER BY sort_order, title`);
      for (const t of tpls.rows) {
        await c.query(`INSERT INTO property.onboarding_task (case_id, phase, title, detail, status, sort_order) VALUES ($1,$2,$3,$4,'todo',$5)`,
          [kase.id, t.phase, t.title, t.detail || null, t.sort_order]);
      }
      return { id: kase.id, tasks: tpls.rows.length };
    });
  }

  /* An unauthenticated write, so every field is capped here as well as being
     rate limited at the controller. The body limit above this is 30 MB, and a
     cover note is a cover note: without a cap, one request stores 30 MB of text
     in a column a recruiter has to open. Trimmed to a length rather than refused,
     because somebody pasting a long CV into the wrong box should still have their
     application land. */
  private static readonly PUBLIC_MAX = { name: 120, email: 320, phone: 40, rightToWork: 120, coverNote: 20_000 };

  async apply(council: string, dto: any) {
    const cap = (v: any, n: number) => String(v ?? '').trim().slice(0, n);
    const M = RecruitmentService.PUBLIC_MAX;
    const first = cap(dto?.firstName, M.name);
    const last = cap(dto?.lastName, M.name);
    const email = cap(dto?.email, M.email);
    if (!dto?.requisitionId) throw new BadRequestException('Please choose a role to apply for.');
    if (!first || !last) throw new BadRequestException('Please enter your first and last name.');
    if (!email) throw new BadRequestException('Please enter your email address.');
    return this.tenant.withUser(council, null, async (c) => {
      const req = (await c.query(
        `SELECT id FROM property.job_requisition WHERE id=$1 AND status='open'`, [dto.requisitionId])).rows[0];
      if (!req) throw new BadRequestException('That role is not open for applications.');
      const app = (await c.query(
        `INSERT INTO property.applicant (first_name, last_name, email, phone, right_to_work, source)
         VALUES ($1,$2,$3,$4,$5,'website') RETURNING id`,
        [first, last, email, cap(dto.phone, M.phone) || null, cap(dto.rightToWork, M.rightToWork) || null])).rows[0];
      // APP-#### from the same sequence as the recruiter path. This is the public
      // endpoint, so it is the one that sees a burst of simultaneous applications
      // when a role closes — precisely where count(*)+1 handed two applicants the
      // same reference. Format is unchanged.
      const ref = (await c.query(`SELECT meta.next_ref('seq_application','APP-',4) AS ref`)).rows[0].ref;
      await c.query(
        `INSERT INTO property.application (reference, requisition_id, applicant_id, stage, cover_note)
         VALUES ($1,$2,$3,'applied',$4)`,
        [ref, dto.requisitionId, app.id, cap(dto.coverNote, M.coverNote) || null]);
      return { reference: ref };
    });
  }
}
