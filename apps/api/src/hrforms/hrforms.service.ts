import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { TenantService } from '../database/tenant.service';

/**
 * HrFormsService — the self-service HR form catalogue and submissions. Each form
 * type routes to a downstream team; when an employee submits a form we raise a
 * companion approval_request routed to the submitter's manager (their position's
 * reports-to) so it lands in that manager's approvals inbox, and stash its id on
 * the submission. See ApprovalsService.create() for the reference + routing style.
 */
@Injectable()
export class HrFormsService {
  constructor(private readonly tenant: TenantService) {}

  /** The signed-in user's own linked employee id, or null when the account has
   *  no employee record. Never falls back to an arbitrary employee — a form must
   *  only ever be submitted as the person actually signed in. */
  private async myEmployeeId(c: any, user: string | null): Promise<string | null> {
    if (!user) return null;
    const r = (await c.query(
      `SELECT id FROM property.employee WHERE app_user_id=$1 AND status <> 'terminated' LIMIT 1`, [user])).rows[0];
    return r?.id || null;
  }

  /** Active form catalogue, ordered — including each form's field definition. */
  types(council: string) {
    return this.tenant.query(council,
      `SELECT id, code, name, description, category, routes_to AS "routesTo", sort_order AS "sortOrder", fields
         FROM property.hr_form_type WHERE is_active ORDER BY sort_order, name`);
  }

  private static readonly FIELD_TYPES = ['text', 'textarea', 'date', 'number', 'select'];
  private cleanFields(fields: any): any[] {
    if (!Array.isArray(fields)) return [];
    return fields.filter((f) => f && f.label).map((f, i) => ({
      key: String(f.key || f.label).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || `field_${i + 1}`,
      label: String(f.label).slice(0, 120),
      type: HrFormsService.FIELD_TYPES.includes(f.type) ? f.type : 'text',
      required: f.required === true,
      options: Array.isArray(f.options) ? f.options.map((o: any) => String(o)).filter(Boolean) : undefined,
    }));
  }

  /** Create or update a form type, including its editable field list. */
  async saveType(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!dto?.name?.trim()) throw new BadRequestException('A form name is required.');
      const routes = ['manager', 'payroll', 'hr', 'fleet', 'ld'].includes(dto.routesTo) ? dto.routesTo : 'manager';
      const fields = JSON.stringify(this.cleanFields(dto.fields));
      if (dto.id) {
        await c.query(
          `UPDATE property.hr_form_type SET name=$2, description=$3, category=$4, routes_to=$5, fields=$6::jsonb WHERE id=$1`,
          [dto.id, dto.name.trim(), dto.description || null, dto.category || null, routes, fields]);
        return { id: dto.id };
      }
      // This is a slug uniquifier, not a reference number: nobody quotes a form
      // type's code, it only has to be unique so two forms with the same name can
      // coexist. So it does not take a sequence — but the old suffix was the last
      // four digits of Date.now(), which repeats every ten seconds and is
      // identical for two forms saved in the same tick, breaching the unique code.
      // A random suffix has neither problem.
      const code = (dto.code || dto.name).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) + '_' + randomBytes(3).toString('hex');
      const sort = (await c.query(`SELECT COALESCE(max(sort_order),0)+1 AS n FROM property.hr_form_type`)).rows[0].n;
      const r = await c.query(
        `INSERT INTO property.hr_form_type (code, name, description, category, routes_to, sort_order, is_active, fields)
         VALUES ($1,$2,$3,$4,$5,$6,true,$7::jsonb) RETURNING id`,
        [code, dto.name.trim(), dto.description || null, dto.category || null, routes, sort, fields]);
      return { id: r.rows[0].id };
    });
  }

  /** Retire a form type (kept if it has submissions; hidden from the catalogue). */
  async deleteType(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const used = (await c.query(`SELECT count(*)::int n FROM property.hr_form_submission WHERE form_type_id=$1`, [id])).rows[0].n;
      if (used > 0) { await c.query(`UPDATE property.hr_form_type SET is_active=false WHERE id=$1`, [id]); return { ok: true, retired: true }; }
      const r = await c.query(`DELETE FROM property.hr_form_type WHERE id=$1`, [id]);
      if (!r.rowCount) throw new NotFoundException('Form not found');
      return { ok: true };
    });
  }

  /** Submissions list (mine = raised by the acting user's employee). */
  async submissions(council: string, user: string | null, opts: { scope?: string } = {}) {
    const params: any[] = [];
    const where: string[] = [];
    if (opts.scope === 'mine') {
      const empId = await this.tenant.withUser(council, user, (c) => this.myEmployeeId(c, user));
      if (!empId) return [];
      params.push(empId);
      where.push(`s.employee_id = $${params.length}`);
    }
    return this.tenant.query(council,
      `SELECT s.id, s.reference, s.status, s.data, s.created_at AS "createdAt",
              t.name AS "formName", t.code AS "formCode", t.routes_to AS "routesTo",
              a.reference AS "approvalReference"
         FROM property.hr_form_submission s
         LEFT JOIN property.hr_form_type t ON t.id = s.form_type_id
         LEFT JOIN property.approval_request a ON a.id = s.approval_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY s.created_at DESC`, params);
  }

  async submission(council: string, id: string) {
    const s = (await this.tenant.query<any>(council,
      `SELECT s.id, s.reference, s.status, s.data, s.approval_id AS "approvalId", s.created_at AS "createdAt",
              t.name AS "formName", t.code AS "formCode", t.routes_to AS "routesTo",
              a.reference AS "approvalReference", a.title AS "approvalTitle"
         FROM property.hr_form_submission s
         LEFT JOIN property.hr_form_type t ON t.id = s.form_type_id
         LEFT JOIN property.approval_request a ON a.id = s.approval_id
        WHERE s.id = $1`, [id]))[0];
    if (!s) throw new NotFoundException('Form submission not found');
    return s;
  }

  /** Submit a form: raise a companion approval routed to the submitter's manager. */
  async submit(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!dto?.formTypeId) throw new BadRequestException('A form type is required.');
      const type = (await c.query(
        `SELECT id, name, routes_to FROM property.hr_form_type WHERE id=$1 AND is_active`, [dto.formTypeId])).rows[0];
      if (!type) throw new BadRequestException('Unknown form type.');

      const employeeId = await this.myEmployeeId(c, user);
      if (!employeeId) throw new BadRequestException('No employee record to submit against.');
      const data = dto.data && typeof dto.data === 'object' ? dto.data : {};

      // route to the submitter's manager (their position's reports-to)
      const up = (await c.query(
        `SELECT pos.reports_to_id FROM property.employee e
           JOIN property.position pos ON pos.id = e.position_id WHERE e.id=$1`, [employeeId])).rows[0];
      const approverPositionId = up?.reports_to_id || null;

      const detail = Object.entries(data)
        .filter(([, v]) => v != null && String(v).trim() !== '' && String(v).length < 400)
        .map(([k, v]) => `${k}: ${v}`).join(' · ') || type.name;

      // Both references come from sequences. count(*)+1 on approval_request and
      // hr_form_submission gave two staff submitting a form at the same moment the
      // same reference — one of them 500d on the unique column — and any deletion
      // wound the count back onto a number already issued. Formats are unchanged:
      // APR-#### and HRF-####.
      const apRef = (await c.query(`SELECT meta.next_ref('seq_approval_request','APR-',4) AS ref`)).rows[0].ref;
      const ap = await c.query(
        `INSERT INTO property.approval_request (reference, kind, title, detail, requester_employee_id, approver_position_id, status, due_at, created_by)
         VALUES ($1,'other',$2,$3,$4,$5,'pending', now() + interval '3 days', $6) RETURNING id`,
        [apRef, type.name, detail, employeeId, approverPositionId, user]);
      const approvalId = ap.rows[0].id;

      const ref = (await c.query(`SELECT meta.next_ref('seq_hr_form_submission','HRF-',4) AS ref`)).rows[0].ref;
      const r = await c.query(
        `INSERT INTO property.hr_form_submission (reference, form_type_id, employee_id, data, status, approval_id, created_by)
         VALUES ($1,$2,$3,$4,'submitted',$5,$6) RETURNING id`,
        [ref, type.id, employeeId, JSON.stringify(data), approvalId, user]);
      return { id: r.rows[0].id, reference: ref };
    });
  }
}
