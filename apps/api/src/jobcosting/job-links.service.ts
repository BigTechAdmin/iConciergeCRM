import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { JobCostingService } from './jobcosting.service';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * JOBS, REQUESTS, CAR SYSTEMS AND THE FIELD (M16 WP12.01 to WP12.05;
 * migration 0394)
 *
 * A job's cost is everything the general ledger holds against it and the
 * work orders and activities under it. A request's cost is the cost of the
 * jobs raised from it.
 * ========================================================================== */
const D = /^\d{4}-\d{2}-\d{2}$/;
const TREE_COST = `(WITH RECURSIVE t AS (SELECT j2.id FROM property.job j2 WHERE j2.id = j.id UNION ALL SELECT ch.id FROM property.job ch JOIN t ON ch.parent_id = t.id)
   SELECT COALESCE(sum(e.debit - e.credit),0) FROM property.gl_entry e JOIN property.gl_journal gj ON gj.id=e.journal_id
    WHERE e.job_id IN (SELECT id FROM t) AND gj.status <> 'draft' AND ($1::date IS NULL OR gj.journal_date >= $1::date) AND ($2::date IS NULL OR gj.journal_date <= $2::date))`;

@Injectable()
export class JobLinksService {
  constructor(private readonly tenant: TenantService, private readonly jobs: JobCostingService) {}

  /** WP12.01: the request type and responsible officer on a job. */
  async saveLinks(council: string, user: string | null, jobId: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.job SET request_type_id=COALESCE($2, request_type_id), responsible_officer=COALESCE($3, responsible_officer), service_request_id=COALESCE($4, service_request_id) WHERE id=$1 RETURNING id`,
        [jobId, dto.requestTypeId || null, dto.responsibleOfficer ? String(dto.responsibleOfficer).trim() : null, dto.serviceRequestId || null]);
      if (!r.rowCount) throw new NotFoundException('There is no such job.');
      return { id: jobId };
    });
  }

  /* ---- WP12.10: coding suggested from the request's type, asset or locality ---------- */
  codingRules(council: string) {
    return this.tenant.query(council,
      `SELECT r.id, r.name, r.priority, r.request_type_id AS "requestTypeId", rt.name AS "requestType", r.asset_class_id AS "assetClassId", ac.name AS "assetClass", r.locality,
              r.job_type_id AS "jobTypeId", jt.name AS "jobType", r.activity_code_id AS "activityCodeId", r.cost_centre_id AS "costCentreId", cc.code AS "costCentre",
              r.account_id AS "accountId", r.parent_job_id AS "parentJobId", pj.job_number AS "parentJobNumber", r.is_active AS "isActive"
         FROM property.job_coding_rule r LEFT JOIN property.sr_request_type rt ON rt.id=r.request_type_id LEFT JOIN property.asset_class ac ON ac.id=r.asset_class_id
         LEFT JOIN property.job_type jt ON jt.id=r.job_type_id LEFT JOIN property.gl_cost_centre cc ON cc.id=r.cost_centre_id LEFT JOIN property.job pj ON pj.id=r.parent_job_id
        ORDER BY r.is_active DESC, r.priority, r.name`);
  }
  async saveCodingRule(council: string, user: string | null, dto: any) {
    const name = String(dto.name || '').trim();
    if (!name) throw new BadRequestException('Give the rule a name.');
    if (!dto.requestTypeId && !dto.assetClassId && !String(dto.locality || '').trim()) throw new BadRequestException('Say when the rule applies: a request type, an asset class or a locality.');
    if (!dto.jobTypeId && !dto.activityCodeId && !dto.costCentreId && !dto.accountId && !dto.parentJobId) throw new BadRequestException('Say what it codes the job to.');
    return this.tenant.withUser(council, user, async (c) => {
      const p = [name, Number(dto.priority) || 100, dto.requestTypeId || null, dto.assetClassId || null, String(dto.locality || '').trim() || null, dto.jobTypeId || null, dto.activityCodeId || null,
        dto.costCentreId || null, dto.accountId || null, dto.parentJobId || null, dto.isActive !== false];
      if (dto.id) {
        const r = await c.query(`UPDATE property.job_coding_rule SET name=$2, priority=$3, request_type_id=$4, asset_class_id=$5, locality=$6, job_type_id=$7, activity_code_id=$8, cost_centre_id=$9, account_id=$10, parent_job_id=$11, is_active=$12, updated_at=now() WHERE id=$1 RETURNING id`, [dto.id, ...p]);
        if (!r.rowCount) throw new NotFoundException('There is no such rule.');
        return { id: dto.id };
      }
      return { id: (await c.query(`INSERT INTO property.job_coding_rule (name, priority, request_type_id, asset_class_id, locality, job_type_id, activity_code_id, cost_centre_id, account_id, parent_job_id, is_active, created_by)
                                   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`, [...p, user])).rows[0].id };
    });
  }
  /** The most specific active rule whose every condition matches: the more
   *  conditions it names the better, then the lower priority number. */
  async suggestCoding(council: string, q: { serviceRequestId?: string; requestTypeId?: string; assetId?: string; propertyId?: string; location?: string }) {
    let requestTypeId = q.requestTypeId || null, assetId = q.assetId || null, propertyId = q.propertyId || null, location = q.location || null;
    if (q.serviceRequestId) {
      const [sr] = await this.tenant.query<any>(council, `SELECT type_id, property_id, location_text FROM property.service_request WHERE id=$1`, [q.serviceRequestId]);
      if (!sr) throw new NotFoundException('There is no such request.');
      requestTypeId = requestTypeId || sr.type_id; propertyId = propertyId || sr.property_id; location = location || sr.location_text;
    }
    const assetClassId = assetId ? (await this.tenant.query<any>(council, `SELECT class_id FROM property.asset WHERE id=$1`, [assetId]))[0]?.class_id || null : null;
    const address = propertyId ? (await this.tenant.query<any>(council, `SELECT formatted_address FROM property.property WHERE id=$1`, [propertyId]))[0]?.formatted_address || '' : '';
    const where = `${address} ${location || ''}`.toUpperCase();
    const rules = await this.tenant.query<any>(council, `SELECT * FROM property.job_coding_rule WHERE is_active ORDER BY priority, name`);
    let best: any = null; let bestScore = -1;
    for (const r of rules) {
      let score = 0;
      if (r.request_type_id) { if (r.request_type_id !== requestTypeId) continue; score++; }
      if (r.asset_class_id) { if (r.asset_class_id !== assetClassId) continue; score++; }
      if (r.locality) { if (!where.includes(String(r.locality).toUpperCase())) continue; score++; }
      if (score > bestScore) { best = r; bestScore = score; }
    }
    if (!best) return { matched: false };
    return { matched: true, ruleId: best.id, rule: best.name, jobTypeId: best.job_type_id, activityCodeId: best.activity_code_id, costCentreId: best.cost_centre_id, accountId: best.account_id, parentJobId: best.parent_job_id };
  }

  /** WP12.04: a job raised from a customer request, carrying its type,
   *  property and officer, and listed inside the request. */
  async raiseFromRequest(council: string, user: string | null, requestId: string, dto: any) {
    const [sr] = await this.tenant.query<any>(council,
      `SELECT sr.id, sr.reference_number, sr.type_id, sr.property_id, sr.description, sr.officer_name, t.name AS type FROM property.service_request sr LEFT JOIN property.sr_request_type t ON t.id=sr.type_id WHERE sr.id=$1`, [requestId]);
    if (!sr) throw new NotFoundException('There is no such request.');
    /* WP12.10: coding the officer did not give comes from the council's rules. */
    const hint: any = (!dto.jobTypeId && !dto.costCentreId && !dto.accountId) ? await this.suggestCoding(council, { serviceRequestId: sr.id, assetId: dto.assetId }) : { matched: false };
    const job: any = await this.jobs.saveJob(council, user, { name: dto.name || `${sr.type || 'Request'} ${sr.reference_number}`, description: dto.description || sr.description,
      jobTypeId: dto.jobTypeId || hint.jobTypeId || null, costCentreId: dto.costCentreId || hint.costCentreId || null, accountId: dto.accountId || hint.accountId || null,
      activityCodeId: hint.activityCodeId || null, assetId: dto.assetId || null,
      ...(hint.parentJobId ? { level: 'work_order', parentId: hint.parentJobId } : {}) });
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.job SET service_request_id=$2, request_type_id=$3, property_id=COALESCE(property_id,$4), responsible_officer=COALESCE($5, $6) WHERE id=$1`,
      [job.id, sr.id, sr.type_id, sr.property_id, dto.responsibleOfficer || null, sr.officer_name]));
    return { ...job, serviceRequestId: sr.id, reference: sr.reference_number, codedBy: hint.matched ? hint.rule : null };
  }
  async jobsForRequest(council: string, requestId: string) {
    const jobs = await this.tenant.query<any>(council,
      `SELECT j.id, j.job_number AS "jobNumber", j.name, j.status, j.responsible_officer AS "responsibleOfficer", j.waits_for_action AS "waitsForAction", ${TREE_COST} AS cost
         FROM property.job j WHERE j.service_request_id=$3 ORDER BY j.created_at`, [null, null, requestId]);
    const out = jobs.map((j) => ({ ...j, cost: r2(j.cost) }));
    return { jobs: out, totalCost: r2(out.reduce((t, j) => t + j.cost, 0)) };
  }

  /** WP12.01 and WP12.02: what jobs cost, summarised by the request they came
   *  from, the request type, the asset, or the responsible officer. */
  async costReport(council: string, q: any) {
    const by = ['request', 'request_type', 'asset', 'officer'].includes(q.by) ? q.by : 'request_type';
    const from = D.test(q.from || '') ? q.from : null, to = D.test(q.to || '') ? q.to : null;
    const rows = await this.tenant.query<any>(council,
      `SELECT j.id, j.job_number, sr.reference_number AS request, COALESCE(rt.name, srt.name) AS request_type, a.asset_number || ' ' || a.name AS asset, j.responsible_officer AS officer, ${TREE_COST} AS cost
         FROM property.job j LEFT JOIN property.service_request sr ON sr.id=j.service_request_id LEFT JOIN property.sr_request_type rt ON rt.id=j.request_type_id
         LEFT JOIN property.sr_request_type srt ON srt.id=sr.type_id LEFT JOIN property.asset a ON a.id=j.asset_id
        WHERE j.level='job'`, [from, to]);
    const key = (r: any) => (by === 'request' ? r.request : by === 'request_type' ? r.request_type : by === 'asset' ? r.asset : r.officer) || 'Not recorded';
    const groups = new Map<string, any>();
    for (const r of rows) { const k = key(r); const g = groups.get(k) || { group: k, jobs: 0, cost: 0, jobNumbers: [] as string[] }; g.jobs++; g.cost = r2(g.cost + Number(r.cost)); if (g.jobNumbers.length < 20) g.jobNumbers.push(r.job_number); groups.set(k, g); }
    const out = [...groups.values()].filter((g) => g.cost !== 0 || g.group !== 'Not recorded').sort((x, y) => y.cost - x.cost);
    return { by, from, to, rows: out, total: r2(out.reduce((t, g) => t + g.cost, 0)) };
  }

  /* ---- WP12.05: an external customer action request (CAR) system --------------------- */
  /** Raises the job for a CAR, or returns the one already raised for it, so an
   *  external system can send the same request twice without two jobs. */
  async carJob(council: string, user: string | null, dto: any) {
    const system = String(dto.system || '').trim(), ref = String(dto.carNumber || dto.reference || '').trim();
    if (!system || !ref) throw new BadRequestException('Give the CAR system and its request number.');
    if (!String(dto.title || dto.description || '').trim()) throw new BadRequestException('Give what the request is for.');
    const [have] = await this.tenant.query<any>(council, `SELECT id, job_number FROM property.job WHERE external_system=$1 AND external_ref=$2`, [system, ref]);
    if (have) return { id: have.id, jobNumber: have.job_number, created: false };
    let typeId: string | null = null;
    if (dto.requestType) typeId = (await this.tenant.query<any>(council, `SELECT id FROM property.sr_request_type WHERE lower(name)=lower($1) LIMIT 1`, [dto.requestType]))[0]?.id || null;
    const hint: any = !dto.jobTypeId ? await this.suggestCoding(council, { requestTypeId: typeId || undefined, location: dto.location || undefined }) : { matched: false };
    const job: any = await this.jobs.saveJob(council, user, { name: String(dto.title || dto.description).slice(0, 120), description: dto.description || null,
      jobTypeId: dto.jobTypeId || hint.jobTypeId || null, costCentreId: hint.costCentreId || null, accountId: hint.accountId || null, activityCodeId: hint.activityCodeId || null,
      ...(hint.parentJobId ? { level: 'work_order', parentId: hint.parentJobId } : {}) });
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.job SET external_system=$2, external_ref=$3, request_type_id=$4, responsible_officer=$5, notes=COALESCE(notes,$6) WHERE id=$1`,
      [job.id, system, ref, typeId, dto.responsibleOfficer || null, dto.location ? `Location: ${dto.location}` : null]));
    return { id: job.id, jobNumber: job.jobNumber, created: true };
  }
  async carStatus(council: string, system: string, ref: string) {
    const [j] = await this.tenant.query<any>(council,
      `SELECT j.id, j.job_number AS "jobNumber", j.name, j.status, j.completed_date::text AS "completedDate", ${TREE_COST} AS cost FROM property.job j WHERE j.external_system=$3 AND j.external_ref=$4`, [null, null, system, ref]);
    if (!j) throw new NotFoundException('No job has been raised for that request.');
    return { ...j, cost: r2(j.cost), system, carNumber: ref };
  }

  /* ---- WP12.03: field records ---------------------------------------------------------- */
  async addFieldRecord(council: string, user: string | null, jobId: string, dto: any) {
    const kind = dto.kind === 'note' ? 'note' : 'photo';
    if (kind === 'photo' && !dto.attachmentId) throw new BadRequestException('Attach the photograph first.');
    if (kind === 'note' && !String(dto.caption || '').trim()) throw new BadRequestException('Write the note.');
    const lat = dto.latitude == null || dto.latitude === '' ? null : Number(dto.latitude), lng = dto.longitude == null || dto.longitude === '' ? null : Number(dto.longitude);
    if ((lat != null && !(lat >= -90 && lat <= 90)) || (lng != null && !(lng >= -180 && lng <= 180))) throw new BadRequestException('The location is not a valid latitude and longitude.');
    return this.tenant.withUser(council, user, async (c) => {
      if (!(await c.query(`SELECT 1 FROM property.job WHERE id=$1`, [jobId])).rowCount) throw new NotFoundException('There is no such job.');
      if (dto.attachmentId && !(await c.query(`SELECT 1 FROM property.attachment WHERE id=$1 AND entity_code='job' AND record_id=$2`, [dto.attachmentId, jobId])).rowCount) throw new BadRequestException('That photograph is not on this job\'s file.');
      const id = (await c.query(`INSERT INTO property.job_field_record (job_id, kind, attachment_id, caption, latitude, longitude, accuracy_m, taken_at, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,COALESCE($8::timestamptz, now()),$9) RETURNING id`,
        [jobId, kind, dto.attachmentId || null, dto.caption || null, lat, lng, dto.accuracy == null || dto.accuracy === '' ? null : Number(dto.accuracy), dto.takenAt || null, user])).rows[0].id;
      return { id };
    });
  }
  fieldRecords(council: string, jobId: string) {
    return this.tenant.query(council,
      `SELECT f.id, f.kind, f.caption, f.latitude, f.longitude, f.accuracy_m AS accuracy, f.taken_at AS "takenAt", f.attachment_id AS "attachmentId", a.file_name AS "fileName", u.display_name AS "recordedBy"
         FROM property.job_field_record f LEFT JOIN property.attachment a ON a.id=f.attachment_id LEFT JOIN platform.app_user u ON u.id=f.recorded_by WHERE f.job_id=$1 ORDER BY f.taken_at DESC`, [jobId]);
  }
  /** The crew's own list: open jobs, newest first, with how many records each has. */
  fieldJobs(council: string) {
    return this.tenant.query(council,
      `SELECT j.id, j.job_number AS "jobNumber", j.name, j.status, (SELECT count(*)::int FROM property.job_field_record f WHERE f.job_id=j.id) AS records
         FROM property.job j WHERE j.status IN ('open','planning','on_hold') AND j.archived_at IS NULL ORDER BY j.created_at DESC LIMIT 100`);
  }
}
