import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { InfringementsService } from '../infringements/infringements.service';
import { RatesService } from '../rates/rates.service';

/* =============================================================================
 * RANGER SERVICES (WP13.13 to WP13.19; migration 0412)
 *
 *   Licensed premises and their inspection cycle (WP13.13, WP13.14).
 *   The firebreak program for a season (WP13.15, WP13.16).
 *   Compliance cases: an alleged breach worked from report to outcome (WP13.17),
 *   with the deadline in any notice watched (WP13.18).
 *   Work carried out under an order recovered on the rates (WP13.19).
 *
 * An inspection or a case can raise a penalty notice (a draft, through the
 * infringements module, so it is reviewed and issued the way every other
 * notice is) and can be linked to an order, so the ranger's file and the
 * order register tell the same story.
 * ========================================================================== */
const D = /^\d{4}-\d{2}-\d{2}$/;
const day = (v: any) => (v ? String(v instanceof Date ? v.toISOString() : v).slice(0, 10) : null);
const trim = (v: any) => { const s = v == null ? '' : String(v).trim(); return s || null; };
const PREMISES_TYPES = ['kennel', 'cattery', 'boarding', 'pet_shop', 'animal_establishment', 'other'];
const CATEGORIES = ['noise', 'property_maintenance', 'abandoned_vehicle', 'illegal_dumping', 'fire_hazard', 'animal_nuisance', 'other'];
const CASE_STATUS = ['open', 'investigating', 'notice_issued', 'resolved', 'closed_no_action', 'escalated'];
const CLOSED = ['resolved', 'closed_no_action'];
const RESULTS = ['compliant', 'non_compliant', 'not_inspected'];

function addMonths(d: string, m: number): string {
  const [y, mo, da] = d.split('-').map(Number);
  const t = new Date(Date.UTC(y, mo - 1 + m, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(da, last));
  return t.toISOString().slice(0, 10);
}

@Injectable()
export class RangerService {
  constructor(private readonly tenant: TenantService,
              private readonly infringements: InfringementsService,
              private readonly rates: RatesService) {}

  private today() { return new Date().toISOString().slice(0, 10); }

  // ===========================================================================
  // LICENSED PREMISES (WP13.13, WP13.14)
  // ===========================================================================
  async premises(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT r.id, r.name, r.premises_type AS "premisesType", r.licence_number AS "licenceNumber",
              r.property_id AS "propertyId", p.formatted_address AS address, r.customer_id AS "customerId",
              c.full_name AS "holderName", r.cycle_months AS "cycleMonths", r.next_due_on AS "nextDueOn",
              r.is_active AS "isActive", r.notes,
              (SELECT max(i.conducted_at) FROM property.ranger_inspection i WHERE i.premises_id=r.id AND i.conducted_at IS NOT NULL) AS "lastInspectedAt"
         FROM property.ranger_premises r
         LEFT JOIN property.property p ON p.id=r.property_id
         LEFT JOIN property.customer c ON c.id=r.customer_id
        ORDER BY r.next_due_on NULLS LAST, r.name`);
    const t = this.today();
    return rows.map((r) => ({ ...r, nextDueOn: day(r.nextDueOn), overdue: !!(r.isActive && r.nextDueOn && day(r.nextDueOn)! < t) }));
  }

  async savePremises(council: string, user: string | null, dto: any) {
    const name = trim(dto?.name);
    if (!name) throw new BadRequestException('Give the premises a name.');
    const type = trim(dto?.premisesType) || 'kennel';
    if (!PREMISES_TYPES.includes(type)) throw new BadRequestException(`The type of premises is one of ${PREMISES_TYPES.join(', ')}.`);
    const cycle = dto?.cycleMonths == null || dto.cycleMonths === '' ? 12 : Number(dto.cycleMonths);
    if (!Number.isInteger(cycle) || cycle < 1 || cycle > 60) throw new BadRequestException('The inspection cycle is a whole number of months, from 1 to 60.');
    const due = trim(dto?.nextDueOn);
    if (due && !D.test(due)) throw new BadRequestException('Give the next inspection date as a date.');
    return this.tenant.withUser(council, user, async (c) => {
      const p = [name, type, trim(dto?.licenceNumber), dto?.propertyId || null, dto?.customerId || null, cycle, due, dto?.isActive !== false, trim(dto?.notes)];
      if (dto?.id) {
        const r = await c.query(
          `UPDATE property.ranger_premises SET name=$2, premises_type=$3, licence_number=$4, property_id=$5, customer_id=$6,
                  cycle_months=$7, next_due_on=COALESCE($8::date, next_due_on), is_active=$9, notes=$10, updated_at=now()
            WHERE id=$1 RETURNING id`, [dto.id, ...p]);
        if (!r.rowCount) throw new NotFoundException('Those premises are not on the register.');
        return { id: dto.id };
      }
      const r = await c.query(
        `INSERT INTO property.ranger_premises (name, premises_type, licence_number, property_id, customer_id, cycle_months, next_due_on, is_active, notes)
         VALUES ($1,$2,$3,$4,$5,$6,COALESCE($7::date, current_date),$8,$9) RETURNING id`, p);
      return { id: r.rows[0].id };
    });
  }

  // ===========================================================================
  // INSPECTIONS (WP13.14, WP13.15, WP13.16)
  // ===========================================================================
  private inspectionSelect = `
    SELECT i.id, i.inspection_number AS "inspectionNumber", i.kind, i.premises_id AS "premisesId", r.name AS "premisesName",
           i.property_id AS "propertyId", p.formatted_address AS address, i.customer_id AS "customerId",
           c.full_name AS "ownerName", i.season, i.scheduled_for AS "scheduledFor", i.conducted_at AS "conductedAt",
           u.display_name AS officer, i.result, i.findings, i.comply_by AS "complyBy", i.reinspection_of AS "reinspectionOf",
           i.infringement_id AS "infringementId", inf.notice_number AS "noticeNumber",
           i.order_id AS "orderId", o.order_number AS "orderNumber", i.case_id AS "caseId", cc.case_number AS "caseNumber"
      FROM property.ranger_inspection i
      LEFT JOIN property.ranger_premises r ON r.id=i.premises_id
      LEFT JOIN property.property p ON p.id=i.property_id
      LEFT JOIN property.customer c ON c.id=i.customer_id
      LEFT JOIN platform.app_user u ON u.id=i.officer_id
      LEFT JOIN property.infringement inf ON inf.id=i.infringement_id
      LEFT JOIN property.regulatory_order o ON o.id=i.order_id
      LEFT JOIN property.compliance_case cc ON cc.id=i.case_id`;

  private shapeInspection(r: any, t = this.today()) {
    return { ...r, scheduledFor: day(r.scheduledFor), complyBy: day(r.complyBy),
      overdue: !r.conductedAt && !!r.scheduledFor && day(r.scheduledFor)! < t };
  }

  async inspections(council: string, q: any = {}) {
    const where: string[] = []; const p: any[] = [];
    if (q.kind) { p.push(q.kind); where.push(`i.kind=$${p.length}`); }
    if (q.season) { p.push(q.season); where.push(`i.season=$${p.length}`); }
    if (q.premisesId) { p.push(q.premisesId); where.push(`i.premises_id=$${p.length}`); }
    if (q.status === 'due') where.push(`i.conducted_at IS NULL`);
    if (q.status === 'overdue') where.push(`i.conducted_at IS NULL AND i.scheduled_for < current_date`);
    if (q.status === 'done') where.push(`i.conducted_at IS NOT NULL`);
    const rows = await this.tenant.query<any>(council,
      `${this.inspectionSelect} ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY i.conducted_at IS NOT NULL, i.scheduled_for NULLS LAST, i.inspection_number LIMIT 1000`, p);
    const t = this.today();
    return rows.map((r) => this.shapeInspection(r, t));
  }

  async inspection(council: string, id: string) {
    const [r] = await this.tenant.query<any>(council, `${this.inspectionSelect} WHERE i.id=$1`, [id]);
    if (!r) throw new NotFoundException('That inspection is not on the register.');
    return this.shapeInspection(r);
  }

  /** Schedule one inspection: of licensed premises, a firebreak, or ad hoc. */
  async schedule(council: string, user: string | null, dto: any) {
    const kind = trim(dto?.kind);
    if (!['licensed_premises', 'firebreak', 'ad_hoc'].includes(kind || '')) throw new BadRequestException('Say what kind of inspection it is: licensed premises, firebreak or ad hoc.');
    const when = trim(dto?.scheduledFor);
    if (!when || !D.test(when)) throw new BadRequestException('Give the date the inspection is scheduled for.');
    return this.tenant.withUser(council, user, async (c) => {
      let propertyId = dto?.propertyId || null; let customerId = dto?.customerId || null;
      if (kind === 'licensed_premises') {
        if (!dto?.premisesId) throw new BadRequestException('Choose the premises to inspect.');
        const [pr] = (await c.query(`SELECT property_id, customer_id FROM property.ranger_premises WHERE id=$1`, [dto.premisesId])).rows;
        if (!pr) throw new NotFoundException('Those premises are not on the register.');
        propertyId = propertyId || pr.property_id; customerId = customerId || pr.customer_id;
      }
      if (kind === 'firebreak') {
        if (!propertyId) throw new BadRequestException('A firebreak inspection is of a property. Choose it.');
        if (!trim(dto?.season)) throw new BadRequestException('Give the fire season, for example 2026/27.');
      }
      return this.insertInspection(c, user, { ...dto, kind, propertyId, customerId, scheduledFor: when });
    });
  }

  private async insertInspection(c: any, user: string | null, d: any) {
    const num = (await c.query(`SELECT meta.next_sequence_value('RANGER_INSPECTION_NUMBER') AS v`)).rows[0].v;
    try {
      const r = await c.query(
        `INSERT INTO property.ranger_inspection (inspection_number, kind, premises_id, property_id, customer_id, season, scheduled_for, officer_id, reinspection_of, case_id, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7::date,$8,$9,$10,$11) RETURNING id, inspection_number AS "inspectionNumber"`,
        [num, d.kind, d.premisesId || null, d.propertyId || null, d.customerId || null, trim(d.season), d.scheduledFor,
         d.officerId || null, d.reinspectionOf || null, d.caseId || null, user]);
      return r.rows[0];
    } catch (e: any) {
      if (e?.code === '23505') throw new ConflictException('That property is already on the firebreak program for this season.');
      throw e;
    }
  }

  /**
   * Put every property in a list (or every rateable property in a locality) on
   * a season's firebreak program, skipping those already on it.
   */
  async firebreakProgram(council: string, user: string | null, dto: any) {
    const season = trim(dto?.season);
    if (!season) throw new BadRequestException('Give the fire season, for example 2026/27.');
    const when = trim(dto?.scheduledFor);
    if (!when || !D.test(when)) throw new BadRequestException('Give the date the inspections are due by, the date in the council\'s fire break order.');
    const ids: string[] = Array.isArray(dto?.propertyIds) ? dto.propertyIds.filter(Boolean) : [];
    const locality = trim(dto?.locality);
    if (!ids.length && !locality) throw new BadRequestException('Choose the properties, or a locality, to put on the program.');
    return this.tenant.withUser(council, user, async (c) => {
      let props: any[];
      if (ids.length) {
        props = (await c.query(
          `SELECT p.id, (SELECT ra.ratepayer_customer_id FROM property.rate_assessment ra WHERE ra.property_id=p.id LIMIT 1) AS customer_id
             FROM property.property p WHERE p.id = ANY($1::uuid[])`, [ids])).rows;
      } else {
        props = (await c.query(
          `SELECT p.id, (SELECT ra.ratepayer_customer_id FROM property.rate_assessment ra WHERE ra.property_id=p.id LIMIT 1) AS customer_id
             FROM property.property p WHERE upper(p.formatted_address) LIKE '%' || upper($1) || '%' LIMIT 5000`, [locality])).rows;
      }
      let added = 0; let skipped = 0;
      for (const p of props) {
        const exists = (await c.query(
          `SELECT 1 FROM property.ranger_inspection WHERE kind='firebreak' AND property_id=$1 AND season=$2 AND reinspection_of IS NULL`, [p.id, season])).rowCount;
        if (exists) { skipped++; continue; }
        await this.insertInspection(c, user, { kind: 'firebreak', propertyId: p.id, customerId: p.customer_id, season, scheduledFor: when });
        added++;
      }
      return { season, added, skipped };
    });
  }

  /** Record what was found. A compliant licensed premises inspection moves the next one on by the cycle. */
  async record(council: string, user: string | null, id: string, dto: any) {
    const result = trim(dto?.result);
    if (!result || !RESULTS.includes(result)) throw new BadRequestException('Record the result: compliant, non compliant, or not inspected.');
    const comply = trim(dto?.complyBy);
    if (comply && !D.test(comply)) throw new BadRequestException('Give the comply by date as a date.');
    if (result === 'non_compliant' && !trim(dto?.findings)) throw new BadRequestException('Say what was found. A non compliant result with nothing written down cannot be followed up or defended.');
    return this.tenant.withUser(council, user, async (c) => {
      const [i] = (await c.query(`SELECT * FROM property.ranger_inspection WHERE id=$1 FOR UPDATE`, [id])).rows;
      if (!i) throw new NotFoundException('That inspection is not on the register.');
      if (i.conducted_at) throw new ConflictException(`${i.inspection_number} has already been recorded. Schedule a reinspection to record another visit.`);
      const conducted = trim(dto?.conductedAt) || new Date().toISOString();
      await c.query(
        `UPDATE property.ranger_inspection SET conducted_at=$2::timestamptz, officer_id=COALESCE(officer_id,$3), result=$4, findings=$5, comply_by=$6::date, updated_at=now() WHERE id=$1`,
        [id, conducted, user, result, trim(dto?.findings), comply]);
      let nextDueOn: string | null = null;
      if (i.premises_id && result !== 'not_inspected') {
        const [pr] = (await c.query(`SELECT cycle_months FROM property.ranger_premises WHERE id=$1`, [i.premises_id])).rows;
        nextDueOn = addMonths(conducted.slice(0, 10), Number(pr?.cycle_months || 12));
        await c.query(`UPDATE property.ranger_premises SET next_due_on=$2::date, updated_at=now() WHERE id=$1`, [i.premises_id, nextDueOn]);
      }
      let reinspection: any = null;
      if (result === 'non_compliant' && comply) {
        reinspection = await this.insertInspection(c, user, {
          kind: i.kind, premisesId: i.premises_id, propertyId: i.property_id, customerId: i.customer_id, season: i.season,
          scheduledFor: comply, reinspectionOf: i.id, caseId: i.case_id });
      }
      return { ok: true, nextDueOn, reinspection };
    });
  }

  /** A notice to the owner from a failed firebreak inspection: plain HTML to print or send. */
  async firebreakNotice(council: string, id: string) {
    const i = await this.inspection(council, id);
    if (i.kind !== 'firebreak') throw new BadRequestException('Only a firebreak inspection produces a firebreak notice.');
    if (i.result !== 'non_compliant') throw new ConflictException('A notice goes only where the firebreak was found not to comply.');
    const esc = (s: any) => String(s ?? '').replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' } as any)[ch]);
    return `<!doctype html><html lang="en-AU"><head><meta charset="utf-8"><title>Firebreak notice ${esc(i.inspectionNumber)}</title></head>`
      + `<body style="font-family:Arial,sans-serif;max-width:720px;margin:24px auto">`
      + `<h1 style="font-size:20px">Notice: firebreak and fuel hazard requirements not met</h1>`
      + `<p>Owner: ${esc(i.ownerName || 'The owner')}<br>Property: ${esc(i.address || '')}<br>Inspection: ${esc(i.inspectionNumber)} (${esc(i.season || '')} season)</p>`
      + `<p>An inspection of the property found that it does not meet the council's fire break order:</p>`
      + `<p style="white-space:pre-wrap;border-left:3px solid #999;padding-left:10px">${esc(i.findings || '')}</p>`
      + `<p>The work must be completed by <strong>${esc(i.complyBy || 'the date in the order')}</strong>. The property will be inspected again after that date. `
      + `If the work is not done the council may issue a penalty notice and may carry out the work itself and recover the cost.</p>`
      + `</body></html>`;
  }

  /** Raise a draft penalty notice from an inspection or a case, linking it back. */
  async raiseInfringement(council: string, user: string | null, officerName: string | null, from: 'inspection' | 'case', id: string, dto: any) {
    if (!dto?.offenceId) throw new BadRequestException('Choose the offence.');
    const table = from === 'inspection' ? 'ranger_inspection' : 'compliance_case';
    const [row] = await this.tenant.query<any>(council,
      `SELECT x.*, p.formatted_address AS address FROM property.${table} x LEFT JOIN property.property p ON p.id=x.property_id WHERE x.id=$1`, [id]);
    if (!row) throw new NotFoundException(from === 'inspection' ? 'That inspection is not on the register.' : 'That case is not on the register.');
    if (row.infringement_id) throw new ConflictException('A penalty notice has already been raised from this record.');
    if (from === 'inspection' && row.result !== 'non_compliant') throw new ConflictException('A penalty notice is raised only from an inspection that found the premises not to comply.');
    const notice = await this.infringements.create(council, user, officerName, {
      offenceId: dto.offenceId,
      offenceAt: trim(dto.offenceAt) || (row.conducted_at ? new Date(row.conducted_at).toISOString() : new Date().toISOString()),
      locationText: row.address || row.location_text || null,
      propertyId: row.property_id || null,
      customerId: row.customer_id || null,
      recipientName: trim(dto.recipientName) || row.subject_name || null,
      notes: `Raised from ${from === 'inspection' ? 'inspection ' + row.inspection_number : 'compliance case ' + row.case_number}.`,
    });
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.${table} SET infringement_id=$2, updated_at=now() WHERE id=$1`, [id, notice.id]);
      if (from === 'case') await this.caseEvent(c, id, 'infringement', `Penalty notice ${notice.noticeNumber} raised (draft).`, user);
    });
    return notice;
  }

  // ===========================================================================
  // COMPLIANCE CASES (WP13.17, WP13.18)
  // ===========================================================================
  private async caseEvent(c: any, caseId: string, kind: string, detail: string | null, user: string | null) {
    await c.query(`INSERT INTO property.compliance_case_event (case_id, kind, detail, officer_id) VALUES ($1,$2,$3,$4)`, [caseId, kind, detail, user]);
  }

  async cases(council: string, q: any = {}) {
    const where: string[] = []; const p: any[] = [];
    if (q.status === 'open') where.push(`k.status NOT IN ('resolved','closed_no_action')`);
    else if (q.status) { p.push(q.status); where.push(`k.status=$${p.length}`); }
    if (q.category) { p.push(q.category); where.push(`k.category=$${p.length}`); }
    if (q.search) { p.push('%' + String(q.search).trim() + '%'); where.push(`(k.case_number ILIKE $${p.length} OR k.description ILIKE $${p.length} OR p.formatted_address ILIKE $${p.length} OR k.location_text ILIKE $${p.length})`); }
    const rows = await this.tenant.query<any>(council,
      `SELECT k.id, k.case_number AS "caseNumber", k.category, k.status, k.received_at AS "receivedAt",
              COALESCE(p.formatted_address, k.location_text) AS location, k.subject_name AS "subjectName",
              u.display_name AS officer, k.comply_by AS "complyBy", k.notice_issued_on AS "noticeIssuedOn", LEFT(k.description, 140) AS summary
         FROM property.compliance_case k
         LEFT JOIN property.property p ON p.id=k.property_id
         LEFT JOIN platform.app_user u ON u.id=k.officer_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY k.received_at DESC LIMIT 1000`, p);
    const t = this.today();
    return rows.map((r) => ({ ...r, complyBy: day(r.complyBy), noticeIssuedOn: day(r.noticeIssuedOn),
      deadlinePassed: !!r.complyBy && day(r.complyBy)! < t && !CLOSED.includes(r.status) }));
  }

  async getCase(council: string, id: string) {
    const [k] = await this.tenant.query<any>(council,
      `SELECT k.id, k.case_number AS "caseNumber", k.category, k.status, k.received_at AS "receivedAt",
              k.property_id AS "propertyId", p.formatted_address AS address, k.location_text AS "locationText",
              k.customer_id AS "customerId", c.full_name AS "customerName", k.subject_name AS "subjectName",
              k.complainant_customer_id AS "complainantCustomerId", cc.full_name AS "complainantName",
              k.description, k.officer_id AS "officerId", u.display_name AS officer,
              k.notice_issued_on AS "noticeIssuedOn", k.comply_by AS "complyBy", k.outcome, k.closed_at AS "closedAt",
              k.order_id AS "orderId", o.order_number AS "orderNumber", k.infringement_id AS "infringementId", inf.notice_number AS "noticeNumber",
              k.service_request_id AS "serviceRequestId"
         FROM property.compliance_case k
         LEFT JOIN property.property p ON p.id=k.property_id
         LEFT JOIN property.customer c ON c.id=k.customer_id
         LEFT JOIN property.customer cc ON cc.id=k.complainant_customer_id
         LEFT JOIN platform.app_user u ON u.id=k.officer_id
         LEFT JOIN property.regulatory_order o ON o.id=k.order_id
         LEFT JOIN property.infringement inf ON inf.id=k.infringement_id
        WHERE k.id=$1`, [id]);
    if (!k) throw new NotFoundException('That case is not on the register.');
    const events = await this.tenant.query<any>(council,
      `SELECT e.kind, e.detail, e.at, u.display_name AS officer FROM property.compliance_case_event e
         LEFT JOIN platform.app_user u ON u.id=e.officer_id WHERE e.case_id=$1 ORDER BY e.at, e.id`, [id]);
    const inspections = await this.tenant.query<any>(council,
      `SELECT id, inspection_number AS "inspectionNumber", scheduled_for AS "scheduledFor", conducted_at AS "conductedAt", result
         FROM property.ranger_inspection WHERE case_id=$1 ORDER BY scheduled_for`, [id]);
    return { ...k, noticeIssuedOn: day(k.noticeIssuedOn), complyBy: day(k.complyBy), events,
      inspections: inspections.map((i) => ({ ...i, scheduledFor: day(i.scheduledFor) })) };
  }

  async openCase(council: string, user: string | null, dto: any) {
    const category = trim(dto?.category);
    if (!category || !CATEGORIES.includes(category)) throw new BadRequestException(`Choose the kind of breach: ${CATEGORIES.join(', ').replace(/_/g, ' ')}.`);
    const description = trim(dto?.description);
    if (!description) throw new BadRequestException('Describe what is alleged.');
    if (!dto?.propertyId && !trim(dto?.locationText)) throw new BadRequestException('Say where: choose the property, or describe the location.');
    return this.tenant.withUser(council, user, async (c) => {
      const num = (await c.query(`SELECT meta.next_sequence_value('COMPLIANCE_CASE_NUMBER') AS v`)).rows[0].v;
      const r = await c.query(
        `INSERT INTO property.compliance_case (case_number, category, property_id, location_text, customer_id, subject_name, complainant_customer_id,
                                               description, officer_id, service_request_id, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,COALESCE($9::uuid,$11::uuid),$10,$11::uuid) RETURNING id, case_number AS "caseNumber"`,
        [num, category, dto.propertyId || null, trim(dto.locationText), dto.customerId || null, trim(dto.subjectName),
         dto.complainantCustomerId || null, description, dto.officerId || null, dto.serviceRequestId || null, user]);
      await this.caseEvent(c, r.rows[0].id, 'opened', description.slice(0, 500), user);
      return r.rows[0];
    });
  }

  /** Move a case on: investigating, a notice issued with its deadline, escalated, or closed with an outcome. */
  async updateCase(council: string, user: string | null, id: string, dto: any) {
    const status = trim(dto?.status);
    if (status && !CASE_STATUS.includes(status)) throw new BadRequestException('That is not a status a case can have.');
    const comply = trim(dto?.complyBy);
    if (comply && !D.test(comply)) throw new BadRequestException('Give the comply by date as a date.');
    if (status === 'notice_issued' && !comply) throw new BadRequestException('A notice gives the person a date to comply by. Enter it.');
    if (status && CLOSED.includes(status) && !trim(dto?.outcome)) throw new BadRequestException('Say how the case ended before closing it.');
    return this.tenant.withUser(council, user, async (c) => {
      const [k] = (await c.query(`SELECT * FROM property.compliance_case WHERE id=$1 FOR UPDATE`, [id])).rows;
      if (!k) throw new NotFoundException('That case is not on the register.');
      if (CLOSED.includes(k.status) && status && !CLOSED.includes(status) && !trim(dto?.reason)) {
        throw new BadRequestException('The case is closed. Say why it is being reopened.');
      }
      await c.query(
        `UPDATE property.compliance_case SET
           status = COALESCE($2, status),
           notice_issued_on = CASE WHEN $2 = 'notice_issued' THEN COALESCE($3::date, current_date) ELSE notice_issued_on END,
           comply_by = COALESCE($4::date, comply_by),
           outcome = COALESCE($5, outcome),
           closed_at = CASE WHEN $2 IN ('resolved','closed_no_action') THEN now() WHEN $2 IS NOT NULL THEN NULL ELSE closed_at END,
           officer_id = COALESCE($6, officer_id),
           order_id = COALESCE($7, order_id),
           updated_at = now()
         WHERE id=$1`,
        [id, status, trim(dto?.noticeIssuedOn), comply, trim(dto?.outcome), dto?.officerId || null, dto?.orderId || null]);
      const detail = [status ? `Status ${status.replace(/_/g, ' ')}` : null, comply ? `comply by ${comply}` : null,
        trim(dto?.outcome), trim(dto?.reason), trim(dto?.note)].filter(Boolean).join('. ');
      await this.caseEvent(c, id, status || 'note', detail || null, user);
      return { ok: true };
    });
  }

  async addCaseNote(council: string, user: string | null, id: string, dto: any) {
    const note = trim(dto?.note);
    if (!note) throw new BadRequestException('Write the note.');
    const kind = ['note', 'evidence', 'contact', 'site_visit'].includes(dto?.kind) ? dto.kind : 'note';
    return this.tenant.withUser(council, user, async (c) => {
      const [k] = (await c.query(`SELECT 1 FROM property.compliance_case WHERE id=$1`, [id])).rows;
      if (!k) throw new NotFoundException('That case is not on the register.');
      await this.caseEvent(c, id, kind, note, user);
      return { ok: true };
    });
  }

  /** Schedule a site inspection as part of a case. */
  async caseInspection(council: string, user: string | null, id: string, dto: any) {
    const when = trim(dto?.scheduledFor);
    if (!when || !D.test(when)) throw new BadRequestException('Give the date of the inspection.');
    return this.tenant.withUser(council, user, async (c) => {
      const [k] = (await c.query(`SELECT * FROM property.compliance_case WHERE id=$1`, [id])).rows;
      if (!k) throw new NotFoundException('That case is not on the register.');
      const r = await this.insertInspection(c, user, { kind: 'ad_hoc', propertyId: k.property_id, customerId: k.customer_id, scheduledFor: when, caseId: id });
      await c.query(`UPDATE property.ranger_inspection SET case_id=$2 WHERE id=$1`, [r.id, id]);
      await this.caseEvent(c, id, 'site_visit', `Inspection ${r.inspectionNumber} scheduled for ${when}.`, user);
      return r;
    });
  }

  /** Cases and orders whose deadline has passed or is coming, for the ranger's worklist (WP13.18). */
  async deadlines(council: string, q: any = {}) {
    const days = Math.max(0, Math.min(365, Number(q.days ?? 14) || 14));
    const cases = await this.tenant.query<any>(council,
      `SELECT 'case' AS kind, k.id, k.case_number AS reference, k.comply_by AS "dueDate", k.category AS detail
         FROM property.compliance_case k
        WHERE k.comply_by IS NOT NULL AND k.status NOT IN ('resolved','closed_no_action')
          AND k.comply_by <= (current_date + ($1 || ' days')::interval)::date`, [String(days)]);
    const orders = await this.tenant.query<any>(council,
      `SELECT 'order' AS kind, o.id, o.order_number AS reference, COALESCE(o.extended_to, o.comply_by) AS "dueDate", o.stage AS detail
         FROM property.regulatory_order o
        WHERE COALESCE(o.extended_to, o.comply_by) IS NOT NULL AND o.stage = 'given' AND o.compliance IS NULL
          AND COALESCE(o.extended_to, o.comply_by) <= (current_date + ($1 || ' days')::interval)::date`, [String(days)]);
    const reins = await this.tenant.query<any>(council,
      `SELECT 'inspection' AS kind, i.id, i.inspection_number AS reference, i.scheduled_for AS "dueDate", i.kind AS detail
         FROM property.ranger_inspection i
        WHERE i.conducted_at IS NULL AND i.scheduled_for <= (current_date + ($1 || ' days')::interval)::date`, [String(days)]);
    const t = this.today();
    return [...cases, ...orders, ...reins]
      .map((r) => ({ ...r, dueDate: day(r.dueDate), passed: day(r.dueDate)! < t }))
      .sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)));
  }

  // ===========================================================================
  // WORK UNDER AN ORDER, ON THE RATES (WP13.19)
  // ===========================================================================
  /**
   * Put the cost of work the council carried out onto the rate assessment of
   * the property the order is about, as a land charge. The alternative to
   * charging the person; never both, because either one alone recovers it.
   */
  async workToRates(council: string, user: string | null, officerName: string | null, workId: string, dto: any = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const [w] = (await c.query(
        `SELECT w.id, w.order_id, w.cost, w.fee_charge_id, w.assessment_txn_id, o.order_number, o.property_id
           FROM property.order_work w JOIN property.regulatory_order o ON o.id=w.order_id WHERE w.id=$1 FOR UPDATE OF w`, [workId])).rows;
      if (!w) throw new NotFoundException('That work record is not on the register.');
      if (w.fee_charge_id) throw new ConflictException('This work has already been charged to the person. Putting it on the rates as well would recover it twice.');
      if (w.assessment_txn_id) throw new ConflictException('This work is already on the rates.');
      const cost = Math.round(Number(w.cost) * 100) / 100;
      if (!(cost > 0)) throw new BadRequestException('The work is recorded as costing nothing, so there is nothing to recover.');
      if (!w.property_id) throw new ConflictException('The order is not linked to a property, so there is no assessment to put the charge on.');
      const assessments = (await c.query(
        `SELECT id, assessment_number FROM property.rate_assessment WHERE property_id=$1 ORDER BY assessment_number`, [w.property_id])).rows;
      let a = assessments[0];
      if (dto?.assessmentId) a = assessments.find((x: any) => x.id === dto.assessmentId);
      if (!a) throw new ConflictException('There is no rate assessment for the property the order is about.');
      if (assessments.length > 1 && !dto?.assessmentId) throw new ConflictException(`The property has ${assessments.length} assessments. Choose which one the charge goes on.`);
      const [t] = (await c.query(`SELECT id, code FROM property.land_charge_type WHERE code='ORD_WORKS'`)).rows;
      if (!t) throw new ConflictException('The land charge type ORD_WORKS is not set up.');
      const [fy] = (await c.query(`SELECT id FROM property.financial_year WHERE is_current LIMIT 1`)).rows;
      const txn = (await c.query(
        `INSERT INTO property.assessment_transaction (assessment_id, financial_year_id, txn_type, amount, reference, reason, effective_date, created_by, land_charge_type_id)
         VALUES ($1,$2,'land_charge',$3,$4,$5,current_date,$6,$7) RETURNING id`,
        [a.id, fy?.id || null, cost, w.order_number, `Works carried out under order ${w.order_number}`, user, t.id])).rows[0].id;
      await this.rates.recalcBalance(c, a.id);
      await c.query(`UPDATE property.order_work SET assessment_txn_id=$2, updated_at=now() WHERE id=$1`, [w.id, txn]);
      await c.query(
        `INSERT INTO property.order_event (order_id, kind, detail, officer_id, officer_name) VALUES ($1,'charged',$2,$3,$4)`,
        [w.order_id, `The cost of the work, $${cost.toFixed(2)}, was put on rate assessment ${a.assessment_number} as a land charge.`, user, officerName]);
      return { ok: true, assessmentNumber: a.assessment_number, amount: cost, transactionId: txn };
    });
  }
}
