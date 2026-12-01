import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { FinanceService } from '../finance/finance.service';
import { BrandService } from '../brand/brand.service';
import { printTheme, printButton } from '../common/print-theme';
import { round2, ymd, todayYmd, isUuid, isYmd, fyBounds, indexFactorBetween, money, esc, words, addDays } from './dc-common';

/* =============================================================================
 * PLANNING AGREEMENTS, THEIR OBLIGATIONS, AND THE SECURITIES HELD AGAINST THEM
 * (BTC-SPEC-DC-01: DC-01, DC-02, DC-03, DC-04).
 *
 * A planning agreement is the council and a developer agreeing, in writing and
 * after public exhibition, that the developer will pay money, dedicate land or
 * build works. It is the instrument a council is most often asked about and the
 * one it most often cannot answer for, because the answer was in a Word document
 * and a spreadsheet beside it.
 *
 * THREE RULES THIS FILE KEEPS:
 *
 *   1. MONEY UNDER AN AGREEMENT GOES THROUGH THE SAME DOOR AS A LEVY. Receipting a
 *      monetary obligation posts Dr cash, Cr the income account exactly as a levy
 *      does, carries a payment reference a TechnologyOne receipt can be matched
 *      on, and lands in the same export.
 *
 *   2. A DECISION NOT TO COLLECT IS NOT A DATA ENTRY. Accepting land or works in
 *      place of money, waiving an obligation, and releasing or calling a security
 *      are on planning.wik, the permission the council already gives to whoever
 *      may agree a work in kind, and each records who decided and why.
 *
 *   3. A STATUS MOVES WITH THE DATE THAT MADE IT TRUE. "Executed" with no
 *      execution date is a claim, so each status asks for its own date and the
 *      history keeps every move.
 * ===========================================================================*/

const STATUS_ORDER = ['draft', 'on_exhibition', 'executed', 'registered', 'partly_delivered', 'delivered', 'discharged'];
/** The date each status needs, and the column it lands in. */
const STATUS_DATE: Record<string, string | null> = {
  draft: null, on_exhibition: 'exhibition_start', executed: 'executed_date', registered: 'registered_date',
  partly_delivered: null, delivered: null, discharged: 'discharged_date', terminated: 'terminated_date',
};
const LIVE_EXECUTED = ['executed', 'registered', 'partly_delivered', 'delivered', 'discharged'];

@Injectable()
export class DcAgreementsService {
  constructor(
    private readonly tenant: TenantService,
    private readonly finance: FinanceService,
    private readonly brand: BrandService,
  ) {}

  private q<T = any>(council: string, sql: string, p: any[] = []) { return this.tenant.query<T>(council, sql, p); }

  // ===========================================================================
  // THE REGISTER
  // ===========================================================================
  /** The register, filtered by any column, and found by any linked application,
   *  property, parcel or party. */
  async list(council: string, f: any = {}) {
    const where: string[] = []; const p: any[] = [];
    const add = (sql: string, v: any) => { p.push(v); where.push(sql.replace(/\$\?/g, `$${p.length}`)); };
    if (f.status) add(`a.status = $?`, String(f.status));
    if (f.type) add(`a.agreement_type = $?`, String(f.type));
    if (f.q) add(`(a.reference ILIKE $? OR a.title ILIKE $? OR a.description ILIKE $?)`, `%${f.q}%`);
    if (f.applicationId && isUuid(f.applicationId)) add(`EXISTS (SELECT 1 FROM property.planning_agreement_application x WHERE x.agreement_id=a.id AND x.application_id=$?)`, f.applicationId);
    if (f.application) add(`EXISTS (SELECT 1 FROM property.planning_agreement_application x JOIN property.da_application d ON d.id=x.application_id WHERE x.agreement_id=a.id AND d.application_number ILIKE $?)`, `%${f.application}%`);
    if (f.propertyId && isUuid(f.propertyId)) add(`EXISTS (SELECT 1 FROM property.planning_agreement_land x WHERE x.agreement_id=a.id AND x.property_id=$?)`, f.propertyId);
    if (f.property) add(`EXISTS (SELECT 1 FROM property.planning_agreement_land x LEFT JOIN property.property pp ON pp.id=x.property_id LEFT JOIN property.parcel pc ON pc.id=x.parcel_id
                              WHERE x.agreement_id=a.id AND (pp.formatted_address ILIKE $? OR pc.formatted_title ILIKE $?))`, `%${f.property}%`);
    if (f.parcelId && isUuid(f.parcelId)) add(`EXISTS (SELECT 1 FROM property.planning_agreement_land x WHERE x.agreement_id=a.id AND x.parcel_id=$?)`, f.parcelId);
    if (f.party) add(`EXISTS (SELECT 1 FROM property.planning_agreement_party x WHERE x.agreement_id=a.id AND x.party_name ILIKE $?)`, `%${f.party}%`);
    if (f.customerId && isUuid(f.customerId)) add(`EXISTS (SELECT 1 FROM property.planning_agreement_party x WHERE x.agreement_id=a.id AND x.customer_id=$?)`, f.customerId);
    if (f.planId && isUuid(f.planId)) add(`EXISTS (SELECT 1 FROM property.planning_agreement_plan x WHERE x.agreement_id=a.id AND x.plan_id=$?)`, f.planId);
    const rows = await this.q<any>(council,
      `SELECT a.id, a.reference, a.title, a.agreement_type AS "agreementType", a.status,
              a.executed_date AS "executedDate", a.registered_date AS "registeredDate", a.total_value AS "totalValue",
              u.display_name AS "responsibleOfficer",
              (SELECT string_agg(x.party_name, '; ' ORDER BY x.party_name) FROM property.planning_agreement_party x WHERE x.agreement_id=a.id AND x.role='developer') AS developers,
              (SELECT string_agg(d.application_number, ', ' ORDER BY d.application_number) FROM property.planning_agreement_application x JOIN property.da_application d ON d.id=x.application_id WHERE x.agreement_id=a.id) AS applications,
              (SELECT count(*)::int FROM property.planning_agreement_land x WHERE x.agreement_id=a.id) AS "landCount",
              (SELECT count(*)::int FROM property.planning_agreement_obligation o WHERE o.agreement_id=a.id) AS obligations,
              (SELECT count(*)::int FROM property.planning_agreement_obligation o WHERE o.agreement_id=a.id
                  AND o.status IN ('due','overdue') AND o.due_date < current_date) AS overdue,
              (SELECT COALESCE(sum(o.received_amount),0) FROM property.planning_agreement_obligation o WHERE o.agreement_id=a.id) AS received
         FROM property.planning_agreement a LEFT JOIN platform.app_user u ON u.id=a.responsible_officer_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY a.reference DESC LIMIT 1000`, p);
    return rows.map((r) => ({ ...r, totalValue: round2(r.totalValue), received: round2(r.received) }));
  }

  async get(council: string, id: string) {
    if (!isUuid(id)) throw new NotFoundException('That planning agreement does not exist.');
    const [a] = await this.q<any>(council,
      `SELECT a.*, a.agreement_type AS "agreementType", a.exhibition_start AS "exhibitionStart", a.exhibition_end AS "exhibitionEnd",
              a.resolution_date AS "resolutionDate", a.resolution_ref AS "resolutionRef", a.executed_date AS "executedDate",
              a.registered_date AS "registeredDate", a.registration_dealing AS "registrationDealing",
              a.discharged_date AS "dischargedDate", a.terminated_date AS "terminatedDate", a.terminated_reason AS "terminatedReason",
              a.total_value AS "totalValue", a.income_account_code AS "incomeAccountCode", a.public_summary AS "publicSummary",
              a.responsible_officer_id AS "responsibleOfficerId", u.display_name AS "responsibleOfficer"
         FROM property.planning_agreement a LEFT JOIN platform.app_user u ON u.id=a.responsible_officer_id WHERE a.id=$1`, [id]);
    if (!a) throw new NotFoundException('That planning agreement does not exist.');
    const [parties, applications, land, plans, events, obligations, securities] = await Promise.all([
      this.q(council, `SELECT p.id, p.role, p.customer_id AS "customerId", p.party_name AS "partyName", p.abn, c.customer_number AS "customerNumber"
                         FROM property.planning_agreement_party p LEFT JOIN property.customer c ON c.id=p.customer_id
                        WHERE p.agreement_id=$1 ORDER BY CASE p.role WHEN 'developer' THEN 0 WHEN 'council' THEN 1 ELSE 2 END, p.party_name`, [id]),
      this.q(council, `SELECT x.id, d.id AS "applicationId", d.application_number AS "applicationNumber", d.description, d.determination,
                              d.determination_date AS "determinationDate"
                         FROM property.planning_agreement_application x JOIN property.da_application d ON d.id=x.application_id
                        WHERE x.agreement_id=$1 ORDER BY d.application_number`, [id]),
      this.q(council, `SELECT x.id, x.property_id AS "propertyId", x.parcel_id AS "parcelId", pp.formatted_address AS address,
                              pp.property_number AS "propertyNumber", pc.formatted_title AS title, pc.parcel_number AS "parcelNumber"
                         FROM property.planning_agreement_land x LEFT JOIN property.property pp ON pp.id=x.property_id
                         LEFT JOIN property.parcel pc ON pc.id=x.parcel_id WHERE x.agreement_id=$1 ORDER BY pc.formatted_title NULLS LAST, pp.formatted_address`, [id]),
      this.q(council, `SELECT x.id, x.plan_id AS "planId", x.treatment, x.notes, p.code, p.name, p.plan_type AS "planType"
                         FROM property.planning_agreement_plan x JOIN property.contribution_plan p ON p.id=x.plan_id
                        WHERE x.agreement_id=$1 ORDER BY p.code`, [id]),
      this.q(council, `SELECT id, from_status AS "fromStatus", to_status AS "toStatus", event_date AS "eventDate", detail, officer_name AS "officerName", created_at AS "createdAt"
                         FROM property.planning_agreement_event WHERE agreement_id=$1 ORDER BY created_at`, [id]),
      this.obligations(council, id),
      this.securities(council, { agreementId: id }),
    ]);
    return { ...a, parties, applications, land, plans, events, obligations, securities, balance: await this.balance(council, id) };
  }

  /** What the agreement has brought in and what it still owes. */
  async balance(council: string, id: string) {
    const [b] = await this.q<any>(council,
      `SELECT COALESCE(sum(o.value) FILTER (WHERE o.obligation_type='monetary'),0) AS monetary,
              COALESCE(sum(o.received_amount),0) AS received,
              COALESCE(sum(o.accepted_value) FILTER (WHERE o.status='accepted'),0) AS delivered,
              COALESCE(sum(o.value) FILTER (WHERE o.status NOT IN ('paid','accepted','waived')),0) AS outstanding,
              COALESCE(sum(o.value) FILTER (WHERE o.status='waived'),0) AS waived
         FROM property.planning_agreement_obligation o WHERE o.agreement_id=$1`, [id]);
    const refunds = Number((await this.q<any>(council,
      `SELECT COALESCE(sum(r.amount),0) v FROM property.contribution_refund r JOIN property.planning_agreement_obligation o ON o.id=r.obligation_id WHERE o.agreement_id=$1`, [id]))[0]?.v || 0);
    const drawn = Number((await this.q<any>(council,
      `SELECT COALESCE(sum(amount),0) v FROM property.infrastructure_project_spend_line WHERE agreement_id=$1`, [id]))[0]?.v || 0);
    const received = round2(Number(b.received) - refunds);
    return {
      monetaryValue: round2(b.monetary), received, refunded: round2(refunds), drawnOnProjects: round2(drawn),
      held: round2(received - drawn), deliveredInKind: round2(b.delivered),
      outstandingValue: round2(b.outstanding), waived: round2(b.waived),
    };
  }

  async save(council: string, user: string | null, officerName: string | null, dto: any) {
    const title = String(dto?.title || '').trim();
    if (!title) throw new BadRequestException('Give the agreement a title.');
    const type = String(dto?.agreementType || 'vpa');
    if (!['vpa', 'works_agreement', 'land_dedication'].includes(type)) throw new BadRequestException('An agreement is a voluntary planning agreement, a works agreement or a land dedication.');
    const value = Number(dto?.totalValue || 0);
    if (!(value >= 0)) throw new BadRequestException('The total value is an amount of $0 or more.');
    const d = (k: string) => (isYmd(dto?.[k]) ? dto[k] : null);
    if (d('exhibitionStart') && d('exhibitionEnd') && d('exhibitionEnd')! < d('exhibitionStart')!) throw new BadRequestException('The exhibition cannot end before it starts.');
    const officer = isUuid(dto?.responsibleOfficerId) ? dto.responsibleOfficerId : null;
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        const r = await c.query(
          `UPDATE property.planning_agreement SET title=$2, agreement_type=$3, total_value=$4, description=$5, public_summary=$6, notes=$7,
                  exhibition_start=$8, exhibition_end=$9, resolution_date=$10, resolution_ref=$11, registration_dealing=$12,
                  income_account_code=COALESCE(NULLIF($13,''), income_account_code), responsible_officer_id=$14, updated_by=$15
            WHERE id=$1 RETURNING id`,
          [dto.id, title, type, value, dto.description || null, dto.publicSummary || null, dto.notes || null,
           d('exhibitionStart'), d('exhibitionEnd'), d('resolutionDate'), dto.resolutionRef || null, dto.registrationDealing || null,
           String(dto.incomeAccountCode || ''), officer, user]);
        if (!r.rowCount) throw new NotFoundException('That planning agreement does not exist.');
        return { id: dto.id };
      }
      const ref = String(dto?.reference || '').trim() || (await c.query(`SELECT meta.next_sequence_value('PLANNING_AGREEMENT_NUMBER') AS v`)).rows[0].v;
      const r = await c.query(
        `INSERT INTO property.planning_agreement (reference, title, agreement_type, total_value, description, public_summary, notes,
                exhibition_start, exhibition_end, resolution_date, resolution_ref, income_account_code, responsible_officer_id, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,COALESCE(NULLIF($12,''),'4500'),$13,$14,$14) RETURNING id, reference`,
        [ref, title, type, value, dto.description || null, dto.publicSummary || null, dto.notes || null,
         d('exhibitionStart'), d('exhibitionEnd'), d('resolutionDate'), dto.resolutionRef || null, String(dto.incomeAccountCode || ''), officer, user]);
      await c.query(`INSERT INTO property.planning_agreement_event (agreement_id, from_status, to_status, event_date, detail, officer_id, officer_name)
                     VALUES ($1, NULL, 'draft', current_date, 'Agreement recorded', $2, $3)`, [r.rows[0].id, user, officerName]);
      return { id: r.rows[0].id, reference: r.rows[0].reference };
    });
  }

  /**
   * Move an agreement on. Each status asks for the date that makes it true, and
   * the move is written to the history with the officer who made it.
   */
  async setStatus(council: string, user: string | null, officerName: string | null, id: string, dto: any) {
    const to = String(dto?.status || '');
    if (!(to in STATUS_DATE)) throw new BadRequestException('That is not a planning agreement status.');
    const date = isYmd(dto?.date) ? dto.date : null;
    return this.tenant.withUser(council, user, async (c) => {
      const [a] = (await c.query(`SELECT id, status FROM property.planning_agreement WHERE id=$1 FOR UPDATE`, [id])).rows;
      if (!a) throw new NotFoundException('That planning agreement does not exist.');
      if (a.status === to) throw new BadRequestException(`The agreement is already ${words(to).toLowerCase()}.`);
      if (a.status === 'terminated' || a.status === 'discharged') throw new BadRequestException(`A ${a.status} agreement does not move again.`);
      if (to !== 'terminated' && STATUS_ORDER.indexOf(to) < STATUS_ORDER.indexOf(a.status)) {
        throw new BadRequestException(`An agreement does not go back from ${words(a.status).toLowerCase()} to ${words(to).toLowerCase()}. If it was recorded wrongly, say so in the notes and move it on.`);
      }
      const col = STATUS_DATE[to];
      if (col && !date) throw new BadRequestException(`Give the date the agreement became ${words(to).toLowerCase()}.`);
      if (to === 'terminated' && !String(dto?.reason || '').trim()) throw new BadRequestException('Say why the agreement was terminated.');
      if (to === 'on_exhibition' && isYmd(dto?.endDate) && dto.endDate < date!) throw new BadRequestException('The exhibition cannot end before it starts.');
      const sets: string[] = ['status=$2', 'updated_by=$3']; const p: any[] = [id, to, user];
      if (col) { p.push(date); sets.push(`${col}=$${p.length}`); }
      if (to === 'on_exhibition' && isYmd(dto?.endDate)) { p.push(dto.endDate); sets.push(`exhibition_end=$${p.length}`); }
      if (to === 'executed' && isYmd(dto?.resolutionDate)) { p.push(dto.resolutionDate); sets.push(`resolution_date=$${p.length}`); }
      if (to === 'registered' && dto?.dealing) { p.push(String(dto.dealing)); sets.push(`registration_dealing=$${p.length}`); }
      if (to === 'terminated') { p.push(String(dto.reason).trim()); sets.push(`terminated_reason=$${p.length}`); }
      await c.query(`UPDATE property.planning_agreement SET ${sets.join(', ')} WHERE id=$1`, p);
      await c.query(`INSERT INTO property.planning_agreement_event (agreement_id, from_status, to_status, event_date, detail, officer_id, officer_name)
                     VALUES ($1,$2,$3,COALESCE($4::date,current_date),$5,$6,$7)`,
        [id, a.status, to, date, String(dto?.reason || dto?.detail || '').trim() || null, user, officerName]);
      /* An obligation that falls due on execution falls due now. */
      if (to === 'executed') {
        await c.query(`UPDATE property.planning_agreement_obligation SET status='due', triggered_date=$2, due_date=COALESCE(due_date,$2), updated_by=$3
                        WHERE agreement_id=$1 AND trigger_type='on_execution' AND status='not_triggered'`, [id, date, user]);
      }
      return { id, status: to };
    });
  }

  // ---- links ----------------------------------------------------------------
  async addParty(council: string, user: string | null, id: string, dto: any) {
    const role = String(dto?.role || 'developer');
    if (!['developer', 'council', 'public_authority', 'landowner', 'other'].includes(role)) throw new BadRequestException('A party is a developer, the council, a public authority, a landowner or other.');
    return this.tenant.withUser(council, user, async (c) => {
      let name = String(dto?.partyName || '').trim();
      let customerId: string | null = null;
      if (isUuid(dto?.customerId)) {
        const [cu] = (await c.query(`SELECT id, full_name FROM property.customer WHERE id=$1`, [dto.customerId])).rows;
        if (!cu) throw new NotFoundException('That customer is not on the register.');
        customerId = cu.id; if (!name) name = cu.full_name;
      }
      if (!name) throw new BadRequestException('Name the party, or choose them from the customer register.');
      await this.mustExist(c, id);
      const r = await c.query(`INSERT INTO property.planning_agreement_party (agreement_id, role, customer_id, party_name, abn) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [id, role, customerId, name, String(dto?.abn || '').replace(/\s+/g, '') || null]);
      return { id: r.rows[0].id };
    });
  }
  async removeParty(council: string, user: string | null, id: string, partyId: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`DELETE FROM property.planning_agreement_party WHERE id=$1 AND agreement_id=$2`, [partyId, id]);
      if (!r.rowCount) throw new NotFoundException('That party is not on this agreement.');
      return { removed: partyId };
    });
  }
  async addApplication(council: string, user: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      await this.mustExist(c, id);
      const [app] = (await c.query(`SELECT id FROM property.da_application WHERE ${isUuid(dto?.applicationId) ? 'id=$1' : 'application_number=$1'}`,
        [isUuid(dto?.applicationId) ? dto.applicationId : String(dto?.applicationNumber || '').trim()])).rows;
      if (!app) throw new NotFoundException('That development application is not on the register.');
      await c.query(`INSERT INTO property.planning_agreement_application (agreement_id, application_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [id, app.id]);
      return { applicationId: app.id };
    });
  }
  async removeApplication(council: string, user: string | null, id: string, applicationId: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`DELETE FROM property.planning_agreement_application WHERE agreement_id=$1 AND application_id=$2`, [id, applicationId]);
      if (!r.rowCount) throw new NotFoundException('That application is not linked to this agreement.');
      return { removed: applicationId };
    });
  }
  async addLand(council: string, user: string | null, id: string, dto: any) {
    const propertyId = isUuid(dto?.propertyId) ? dto.propertyId : null;
    let parcelId = isUuid(dto?.parcelId) ? dto.parcelId : null;
    return this.tenant.withUser(council, user, async (c) => {
      await this.mustExist(c, id);
      if (!parcelId && dto?.title) {
        parcelId = (await c.query(`SELECT id FROM property.parcel WHERE formatted_title ILIKE $1 LIMIT 1`, [String(dto.title).trim()])).rows[0]?.id || null;
        if (!parcelId) throw new NotFoundException(`No parcel on the register is titled "${dto.title}".`);
      }
      if (!propertyId && !parcelId) throw new BadRequestException('Choose a property or a parcel.');
      const r = await c.query(`INSERT INTO property.planning_agreement_land (agreement_id, property_id, parcel_id) VALUES ($1,$2,$3) RETURNING id`, [id, propertyId, parcelId]);
      return { id: r.rows[0].id };
    });
  }
  async removeLand(council: string, user: string | null, id: string, landId: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`DELETE FROM property.planning_agreement_land WHERE id=$1 AND agreement_id=$2`, [landId, id]);
      if (!r.rowCount) throw new NotFoundException('That land is not on this agreement.');
      return { removed: landId };
    });
  }
  async setPlan(council: string, user: string | null, id: string, dto: any) {
    const treatment = String(dto?.treatment || 'additional');
    if (!['excluded', 'offset', 'additional'].includes(treatment)) throw new BadRequestException('A plan is excluded, offset or additional under an agreement.');
    if (!isUuid(dto?.planId)) throw new BadRequestException('Choose the contribution plan.');
    return this.tenant.withUser(council, user, async (c) => {
      await this.mustExist(c, id);
      await c.query(`INSERT INTO property.planning_agreement_plan (agreement_id, plan_id, treatment, notes) VALUES ($1,$2,$3,$4)
                     ON CONFLICT (agreement_id, plan_id) DO UPDATE SET treatment=EXCLUDED.treatment, notes=EXCLUDED.notes`,
        [id, dto.planId, treatment, dto.notes || null]);
      return { planId: dto.planId, treatment };
    });
  }
  async removePlan(council: string, user: string | null, id: string, planId: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`DELETE FROM property.planning_agreement_plan WHERE agreement_id=$1 AND plan_id=$2`, [id, planId]);
      if (!r.rowCount) throw new NotFoundException('That plan is not linked to this agreement.');
      return { removed: planId };
    });
  }
  private async mustExist(c: any, id: string) {
    if (!isUuid(id) || !(await c.query(`SELECT 1 FROM property.planning_agreement WHERE id=$1`, [id])).rowCount) {
      throw new NotFoundException('That planning agreement does not exist.');
    }
  }

  // ===========================================================================
  // OBLIGATIONS (DC-02)
  // ===========================================================================
  async obligations(council: string, agreementId?: string, f: any = {}) {
    const where: string[] = []; const p: any[] = [];
    if (agreementId) { p.push(agreementId); where.push(`o.agreement_id=$${p.length}`); }
    if (f.status === 'open') where.push(`o.status IN ('not_triggered','due','overdue','delivered')`);
    if (f.dueWithin) { p.push(Number(f.dueWithin)); where.push(`o.status IN ('not_triggered','due','overdue') AND o.due_date IS NOT NULL AND o.due_date <= current_date + ($${p.length} || ' days')::interval`); }
    const rows = await this.q<any>(council,
      `SELECT o.id, o.agreement_id AS "agreementId", a.reference AS "agreementReference", a.title AS "agreementTitle",
              o.seq, o.reference, o.obligation_type AS "obligationType", o.description, o.value,
              o.indexation_basis AS "indexationBasis", o.index_base_date AS "indexBaseDate",
              o.trigger_type AS "triggerType", o.trigger_detail AS "triggerDetail", o.trigger_lots AS "triggerLots",
              o.due_date AS "dueDate", o.expected_date AS "expectedDate", o.triggered_date AS "triggeredDate",
              CASE WHEN o.status IN ('due','not_triggered') AND o.due_date IS NOT NULL AND o.due_date < current_date THEN 'overdue' ELSE o.status END AS status,
              o.status AS "storedStatus", o.plan_id AS "planId", pl.code AS "planCode",
              o.project_id AS "projectId", pr.code AS "projectCode", pr.name AS "projectName",
              o.parcel_id AS "parcelId", pc.formatted_title AS "parcelTitle",
              o.application_id AS "applicationId", d.application_number AS "applicationNumber",
              o.pay_reference AS "payReference", o.received_amount AS "receivedAmount", o.received_date AS "receivedDate",
              o.index_factor AS "indexFactor", o.t1_receipt_number AS "t1ReceiptNumber", o.t1_reference AS "t1Reference",
              o.delivered_date AS "deliveredDate", o.inspected_date AS "inspectedDate", o.inspection_notes AS "inspectionNotes",
              o.accepted_date AS "acceptedDate", o.accepted_value AS "acceptedValue", o.accepted_by_name AS "acceptedByName",
              o.handover_date AS "handoverDate", o.waived_reason AS "waivedReason",
              COALESCE(o.responsible_officer_id, a.responsible_officer_id) AS "responsibleOfficerId",
              COALESCE(ou.display_name, au.display_name) AS "responsibleOfficer"
         FROM property.planning_agreement_obligation o
         JOIN property.planning_agreement a ON a.id=o.agreement_id
         LEFT JOIN property.contribution_plan pl ON pl.id=o.plan_id
         LEFT JOIN property.infrastructure_project pr ON pr.id=o.project_id
         LEFT JOIN property.parcel pc ON pc.id=o.parcel_id
         LEFT JOIN property.da_application d ON d.id=o.application_id
         LEFT JOIN platform.app_user ou ON ou.id=o.responsible_officer_id
         LEFT JOIN platform.app_user au ON au.id=a.responsible_officer_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY a.reference, o.seq`, p);
    return rows.map((r) => ({ ...r, value: round2(r.value), receivedAmount: round2(r.receivedAmount) }));
  }

  async saveObligation(council: string, user: string | null, agreementId: string, dto: any) {
    const type = String(dto?.obligationType || '');
    if (!['monetary', 'land', 'works', 'other'].includes(type)) throw new BadRequestException('An obligation is a monetary contribution, a land dedication, works or another public benefit.');
    const desc = String(dto?.description || '').trim();
    if (!desc) throw new BadRequestException('Describe the obligation.');
    const value = Number(dto?.value || 0);
    if (!(value >= 0)) throw new BadRequestException('The value is an amount of $0 or more.');
    const trig = String(dto?.triggerType || 'by_date');
    if (!['construction_certificate', 'occupation_certificate', 'subdivision_certificate', 'by_date', 'lots_released', 'on_execution', 'other'].includes(trig)) {
      throw new BadRequestException('Choose what triggers the obligation.');
    }
    if (trig === 'by_date' && !isYmd(dto?.dueDate)) throw new BadRequestException('An obligation due by a date needs that date.');
    if (trig === 'lots_released' && !(Number(dto?.triggerLots) > 0)) throw new BadRequestException('Say how many lots trigger the obligation.');
    const ib = String(dto?.indexationBasis || 'none');
    if (!['none', 'cpi', 'fixed_pct'].includes(ib)) throw new BadRequestException('Indexation is none, CPI or a fixed percentage.');
    const uuidOr = (v: any) => (isUuid(v) ? v : null);
    return this.tenant.withUser(council, user, async (c) => {
      const [a] = (await c.query(`SELECT id, reference, executed_date FROM property.planning_agreement WHERE id=$1`, [agreementId])).rows;
      if (!a) throw new NotFoundException('That planning agreement does not exist.');
      if (dto?.id) {
        const r = await c.query(
          `UPDATE property.planning_agreement_obligation SET obligation_type=$3, description=$4, value=$5, indexation_basis=$6, index_base_date=$7,
                  trigger_type=$8, trigger_detail=$9, trigger_lots=$10, due_date=$11, expected_date=$12, plan_id=$13, project_id=$14, parcel_id=$15,
                  application_id=$16, responsible_officer_id=$17, updated_by=$18
            WHERE id=$1 AND agreement_id=$2 RETURNING id`,
          [dto.id, agreementId, type, desc, value, ib, isYmd(dto.indexBaseDate) ? dto.indexBaseDate : null, trig, dto.triggerDetail || null,
           Number(dto.triggerLots) || null, isYmd(dto.dueDate) ? dto.dueDate : null, isYmd(dto.expectedDate) ? dto.expectedDate : null,
           uuidOr(dto.planId), uuidOr(dto.projectId), uuidOr(dto.parcelId), uuidOr(dto.applicationId), uuidOr(dto.responsibleOfficerId), user]);
        if (!r.rowCount) throw new NotFoundException('That obligation is not on this agreement.');
        return { id: dto.id };
      }
      const seq = Number((await c.query(`SELECT COALESCE(max(seq),0)+1 AS n FROM property.planning_agreement_obligation WHERE agreement_id=$1`, [agreementId])).rows[0].n);
      const ref = `${a.reference}-${String(seq).padStart(2, '0')}`;
      /* A trigger by date is due from that date. Everything else waits for its event. */
      const status = trig === 'by_date' ? 'due' : 'not_triggered';
      const r = await c.query(
        `INSERT INTO property.planning_agreement_obligation (agreement_id, seq, reference, obligation_type, description, value, indexation_basis,
                index_base_date, trigger_type, trigger_detail, trigger_lots, due_date, expected_date, status, plan_id, project_id, parcel_id,
                application_id, pay_reference, responsible_officer_id, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$21) RETURNING id`,
        [agreementId, seq, ref, type, desc, value, ib, isYmd(dto.indexBaseDate) ? dto.indexBaseDate : (a.executed_date ? ymd(a.executed_date) : null),
         trig, dto.triggerDetail || null, Number(dto.triggerLots) || null, isYmd(dto.dueDate) ? dto.dueDate : null,
         isYmd(dto.expectedDate) ? dto.expectedDate : null, status, uuidOr(dto.planId), uuidOr(dto.projectId), uuidOr(dto.parcelId),
         uuidOr(dto.applicationId), type === 'monetary' ? ref : null, uuidOr(dto.responsibleOfficerId), user]);
      return { id: r.rows[0].id, reference: ref };
    });
  }

  /** The event that makes an obligation due has happened. */
  async triggerObligation(council: string, user: string | null, id: string, dto: any) {
    const date = isYmd(dto?.date) ? dto.date : todayYmd();
    return this.tenant.withUser(council, user, async (c) => {
      const [o] = (await c.query(`SELECT status FROM property.planning_agreement_obligation WHERE id=$1 FOR UPDATE`, [id])).rows;
      if (!o) throw new NotFoundException('That obligation does not exist.');
      if (o.status !== 'not_triggered') throw new BadRequestException('Only an obligation that has not been triggered can be triggered.');
      const due = isYmd(dto?.dueDate) ? dto.dueDate : date;
      await c.query(`UPDATE property.planning_agreement_obligation SET status='due', triggered_date=$2, due_date=$3, updated_by=$4 WHERE id=$1`, [id, date, due, user]);
      return { id, status: 'due', dueDate: due };
    });
  }

  /** What a monetary obligation is worth today, indexed from its base date. */
  async payable(council: string, id: string, asAt?: string) {
    const [o] = await this.q<any>(council, `SELECT value, received_amount, indexation_basis, index_base_date, obligation_type FROM property.planning_agreement_obligation WHERE id=$1`, [id]);
    if (!o) throw new NotFoundException('That obligation does not exist.');
    const to = isYmd(asAt) ? asAt! : todayYmd();
    const factor = o.indexation_basis === 'cpi' && o.index_base_date
      ? await indexFactorBetween((s, p) => this.q(council, s, p), ymd(o.index_base_date), to) : 1;
    const indexed = round2(Number(o.value) * factor);
    return { base: round2(o.value), indexFactor: factor, indexed, received: round2(o.received_amount), payable: round2(Math.max(0, indexed - Number(o.received_amount))), asAt: to };
  }

  /**
   * Receipt money under a monetary obligation. The same path as a levy: Dr cash,
   * Cr the income account (the plan's, where the obligation is credited to a plan,
   * otherwise the agreement's), with the payment reference on the narration.
   * Used by the counter and by a TechnologyOne receipt match.
   */
  async receiptObligation(council: string, user: string | null, id: string, dto: any, client?: any) {
    const run = async (c: any) => {
      const [o] = (await c.query(
        `SELECT o.*, a.income_account_code AS agreement_account, a.reference AS agreement_ref, p.income_account_code AS plan_account, p.code AS plan_code
           FROM property.planning_agreement_obligation o JOIN property.planning_agreement a ON a.id=o.agreement_id
           LEFT JOIN property.contribution_plan p ON p.id=o.plan_id WHERE o.id=$1 FOR UPDATE OF o`, [id])).rows;
      if (!o) throw new NotFoundException('That obligation does not exist.');
      if (o.obligation_type !== 'monetary') throw new BadRequestException('Only a monetary obligation is receipted. Land and works are delivered and accepted.');
      if (['paid', 'waived'].includes(o.status)) throw new BadRequestException(`This obligation is already ${o.status}.`);
      const paidDate = isYmd(dto?.paidDate) ? dto.paidDate : todayYmd();
      const factor = o.indexation_basis === 'cpi' && o.index_base_date
        ? await indexFactorBetween(async (s, p) => (await c.query(s, p)).rows, ymd(o.index_base_date), paidDate) : 1;
      const indexed = round2(Number(o.value) * factor);
      const owing = round2(indexed - Number(o.received_amount));
      const amount = dto?.amount != null && dto.amount !== '' ? round2(dto.amount) : owing;
      if (!(amount > 0)) throw new BadRequestException('Nothing is owing on this obligation.');
      const t1 = (await c.query(`SELECT cash_account_code FROM property.contribution_t1_settings WHERE id=1`)).rows[0];
      const j = await this.finance.postSubledgerJournal(c, user, {
        date: paidDate, source: 'contributions',
        narration: `Planning agreement ${o.agreement_ref}, ${o.reference}: ${o.description}`.slice(0, 200),
        lines: [
          { accountCode: t1?.cash_account_code || '1100', debit: amount, credit: 0 },
          { accountCode: o.plan_account || o.agreement_account || '4500', debit: 0, credit: amount },
        ],
      });
      const received = round2(Number(o.received_amount) + amount);
      const done = received + 0.005 >= indexed;
      await c.query(
        `UPDATE property.planning_agreement_obligation SET received_amount=$2, received_date=$3, index_factor=$4, journal_id=$5,
                t1_receipt_number=COALESCE($6, t1_receipt_number), status=CASE WHEN $7 THEN 'paid' ELSE status END,
                triggered_date=COALESCE(triggered_date,$3), updated_by=$8 WHERE id=$1`,
        [id, received, paidDate, factor, j?.id || null, dto?.t1ReceiptNumber || null, done, user]);
      await this.syncAgreementDelivery(c, o.agreement_id, user);
      return { id, received, indexed, paid: done, journalId: j?.id || null };
    };
    return client ? run(client) : this.tenant.withUser(council, user, run);
  }

  /** Land or works handed over and inspected. */
  async deliverObligation(council: string, user: string | null, id: string, dto: any) {
    if (!isYmd(dto?.deliveredDate)) throw new BadRequestException('Give the date it was delivered.');
    return this.tenant.withUser(council, user, async (c) => {
      const [o] = (await c.query(`SELECT obligation_type, status FROM property.planning_agreement_obligation WHERE id=$1 FOR UPDATE`, [id])).rows;
      if (!o) throw new NotFoundException('That obligation does not exist.');
      if (o.obligation_type === 'monetary') throw new BadRequestException('A monetary obligation is receipted, not delivered.');
      if (['accepted', 'waived'].includes(o.status)) throw new BadRequestException(`This obligation is already ${o.status}.`);
      await c.query(`UPDATE property.planning_agreement_obligation SET status='delivered', delivered_date=$2, inspected_date=$3, inspection_notes=$4, updated_by=$5 WHERE id=$1`,
        [id, dto.deliveredDate, isYmd(dto.inspectedDate) ? dto.inspectedDate : null, dto.inspectionNotes || null, user]);
      return { id, status: 'delivered' };
    });
  }

  /** The council accepts the land or works in satisfaction of the obligation. */
  async acceptObligation(council: string, user: string | null, officerName: string | null, id: string, dto: any) {
    const value = Number(dto?.acceptedValue);
    if (!(value >= 0) || dto?.acceptedValue === '' || dto?.acceptedValue == null) throw new BadRequestException('Give the value the council accepts it at.');
    const by = String(dto?.acceptedByName || officerName || '').trim();
    if (!by) throw new BadRequestException('Name who accepted it for the council.');
    return this.tenant.withUser(council, user, async (c) => {
      const [o] = (await c.query(`SELECT obligation_type, status, agreement_id, delivered_date FROM property.planning_agreement_obligation WHERE id=$1 FOR UPDATE`, [id])).rows;
      if (!o) throw new NotFoundException('That obligation does not exist.');
      if (o.obligation_type === 'monetary') throw new BadRequestException('A monetary obligation is receipted, not accepted.');
      if (o.status !== 'delivered') throw new BadRequestException('Record the delivery and inspection first; the council accepts what has been handed over.');
      const accepted = isYmd(dto?.acceptedDate) ? dto.acceptedDate : todayYmd();
      await c.query(`UPDATE property.planning_agreement_obligation SET status='accepted', accepted_date=$2, accepted_value=$3, accepted_by_name=$4,
                            handover_date=COALESCE($5::date, handover_date, $2::date), updated_by=$6 WHERE id=$1`,
        [id, accepted, round2(value), by, isYmd(dto?.handoverDate) ? dto.handoverDate : null, user]);
      await this.syncAgreementDelivery(c, o.agreement_id, user);
      return { id, status: 'accepted', acceptedValue: round2(value) };
    });
  }

  async waiveObligation(council: string, user: string | null, id: string, dto: any) {
    const reason = String(dto?.reason || '').trim();
    if (!reason) throw new BadRequestException('Say why the obligation is waived. Waiving is a decision not to collect, and it is recorded.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.planning_agreement_obligation SET status='waived', waived_reason=$2, updated_by=$3
                                WHERE id=$1 AND status NOT IN ('paid','accepted','waived') RETURNING agreement_id`, [id, reason, user]);
      if (!r.rowCount) throw new BadRequestException('Only an obligation that is still open can be waived.');
      await this.syncAgreementDelivery(c, r.rows[0].agreement_id, user);
      return { id, status: 'waived' };
    });
  }

  /** An executed agreement with some obligations met is partly delivered, and
   *  with all of them met is delivered. Moved here so the register never says
   *  "executed" about an agreement whose roundabout was accepted last year. */
  private async syncAgreementDelivery(c: any, agreementId: string, user: string | null) {
    const [s] = (await c.query(
      `SELECT a.status, count(o.id)::int AS n, count(o.id) FILTER (WHERE o.status IN ('paid','accepted','waived'))::int AS met
         FROM property.planning_agreement a LEFT JOIN property.planning_agreement_obligation o ON o.agreement_id=a.id
        WHERE a.id=$1 GROUP BY a.status`, [agreementId])).rows;
    if (!s || !['executed', 'registered', 'partly_delivered'].includes(s.status) || !s.n) return;
    const to = s.met === 0 ? null : s.met < s.n ? 'partly_delivered' : 'delivered';
    if (!to || to === s.status) return;
    await c.query(`UPDATE property.planning_agreement SET status=$2, updated_by=$3 WHERE id=$1`, [agreementId, to, user]);
    await c.query(`INSERT INTO property.planning_agreement_event (agreement_id, from_status, to_status, event_date, detail, officer_id)
                   VALUES ($1,$2,$3,current_date,$4,$5)`, [agreementId, s.status, to, `${s.met} of ${s.n} obligations met`, user]);
  }

  // ===========================================================================
  // SECURITIES (DC-03)
  // ===========================================================================
  async securities(council: string, f: any = {}) {
    const where: string[] = []; const p: any[] = [];
    if (f.agreementId) { p.push(f.agreementId); where.push(`s.agreement_id=$${p.length}`); }
    if (f.status) { p.push(f.status); where.push(`s.status=$${p.length}`); }
    if (f.live === 'true' || f.live === true) where.push(`s.status IN ('held','partly_released')`);
    if (f.expiringDays != null && f.expiringDays !== '') {
      p.push(Number(f.expiringDays));
      where.push(`s.status IN ('held','partly_released') AND s.expiry_date IS NOT NULL AND s.expiry_date <= current_date + ($${p.length} || ' days')::interval`);
    }
    const rows = await this.q<any>(council,
      `SELECT s.id, s.security_number AS "securityNumber", s.security_type AS "securityType", s.issuer, s.issuer_reference AS "issuerReference",
              s.original_amount AS "originalAmount", s.held_amount AS "heldAmount", s.received_date AS "receivedDate", s.expiry_date AS "expiryDate",
              (s.expiry_date - current_date) AS "daysToExpiry", s.held_location AS "heldLocation", s.status, s.purpose, s.notes,
              s.agreement_id AS "agreementId", a.reference AS "agreementReference", s.obligation_id AS "obligationId", o.reference AS "obligationReference",
              s.wik_id AS "wikId", k.wik_number AS "wikNumber",
              COALESCE(s.responsible_officer_id, a.responsible_officer_id) AS "responsibleOfficerId", u.display_name AS "responsibleOfficer"
         FROM property.contribution_security s
         LEFT JOIN property.planning_agreement a ON a.id=s.agreement_id
         LEFT JOIN property.planning_agreement_obligation o ON o.id=s.obligation_id
         LEFT JOIN property.contribution_wik k ON k.id=s.wik_id
         LEFT JOIN platform.app_user u ON u.id=COALESCE(s.responsible_officer_id, a.responsible_officer_id)
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY s.expiry_date NULLS LAST, s.security_number`, p);
    return rows.map((r) => ({ ...r, originalAmount: round2(r.originalAmount), heldAmount: round2(r.heldAmount), daysToExpiry: r.daysToExpiry == null ? null : Number(r.daysToExpiry) }));
  }

  async security(council: string, id: string) {
    const [s] = (await this.securities(council, {})).filter((x: any) => x.id === id);
    if (!s) throw new NotFoundException('That security does not exist.');
    const events = await this.q(council,
      `SELECT id, kind, amount, event_date AS "eventDate", held_after AS "heldAfter", approver_name AS "approverName", reason, created_at AS "createdAt"
         FROM property.contribution_security_event WHERE security_id=$1 ORDER BY created_at`, [id]);
    return { ...s, events };
  }

  async saveSecurity(council: string, user: string | null, officerName: string | null, dto: any) {
    const type = String(dto?.securityType || 'bank_guarantee');
    if (!['bank_guarantee', 'bond', 'insurance_bond', 'cash'].includes(type)) throw new BadRequestException('A security is a bank guarantee, a bond, an insurance bond or cash.');
    const uuidOr = (v: any) => (isUuid(v) ? v : null);
    if (!uuidOr(dto?.agreementId) && !uuidOr(dto?.wikId) && !uuidOr(dto?.obligationId)) throw new BadRequestException('A security is held against a planning agreement, an obligation or a work in kind. Choose which.');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        const r = await c.query(
          `UPDATE property.contribution_security SET security_type=$2, issuer=$3, issuer_reference=$4, held_location=$5, purpose=$6, notes=$7,
                  agreement_id=$8, obligation_id=$9, wik_id=$10, responsible_officer_id=$11, updated_by=$12 WHERE id=$1 RETURNING id`,
          [dto.id, type, dto.issuer || null, dto.issuerReference || null, dto.heldLocation || null, dto.purpose || null, dto.notes || null,
           uuidOr(dto.agreementId), uuidOr(dto.obligationId), uuidOr(dto.wikId), uuidOr(dto.responsibleOfficerId), user]);
        if (!r.rowCount) throw new NotFoundException('That security does not exist.');
        return { id: dto.id };
      }
      const amount = round2(dto?.amount);
      if (!(amount > 0)) throw new BadRequestException('Give the amount of the security.');
      if (type !== 'cash' && !isYmd(dto?.expiryDate) && dto?.noExpiry !== true) throw new BadRequestException('Give the expiry date, or say the guarantee has none.');
      const num = (await c.query(`SELECT meta.next_sequence_value('CONTRIB_SECURITY_NUMBER') AS v`)).rows[0].v;
      const received = isYmd(dto?.receivedDate) ? dto.receivedDate : todayYmd();
      const r = await c.query(
        `INSERT INTO property.contribution_security (security_number, security_type, issuer, issuer_reference, original_amount, held_amount, received_date,
                expiry_date, held_location, status, agreement_id, obligation_id, wik_id, purpose, notes, responsible_officer_id, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$5,$6,$7,$8,'held',$9,$10,$11,$12,$13,$14,$15,$15) RETURNING id`,
        [num, type, dto.issuer || null, dto.issuerReference || null, amount, received, isYmd(dto.expiryDate) ? dto.expiryDate : null,
         dto.heldLocation || null, uuidOr(dto.agreementId), uuidOr(dto.obligationId), uuidOr(dto.wikId), dto.purpose || null, dto.notes || null,
         uuidOr(dto.responsibleOfficerId), user]);
      await c.query(`INSERT INTO property.contribution_security_event (security_id, kind, amount, event_date, held_after, approver_id, approver_name, reason)
                     VALUES ($1,'lodged',$2,$3,$2,$4,$5,'Security received')`, [r.rows[0].id, amount, received, user, officerName]);
      return { id: r.rows[0].id, securityNumber: num };
    });
  }

  /**
   * Release some or all of a security, or call on it. Both are decisions the
   * council makes about a developer's money, so the approver and the reason are
   * required and the history keeps the amount left after each one.
   */
  async moveSecurity(council: string, user: string | null, officerName: string | null, id: string, kind: 'release' | 'call', dto: any) {
    const reason = String(dto?.reason || '').trim();
    if (!reason) throw new BadRequestException(kind === 'call' ? 'Say why the security is being called.' : 'Say why the security is being released.');
    const approver = String(dto?.approverName || officerName || '').trim();
    if (!approver) throw new BadRequestException('Name who approved it.');
    const date = isYmd(dto?.date) ? dto.date : todayYmd();
    return this.tenant.withUser(council, user, async (c) => {
      const [s] = (await c.query(`SELECT held_amount, status FROM property.contribution_security WHERE id=$1 FOR UPDATE`, [id])).rows;
      if (!s) throw new NotFoundException('That security does not exist.');
      if (!['held', 'partly_released'].includes(s.status)) throw new BadRequestException(`This security is ${words(s.status).toLowerCase()} and nothing is left to ${kind}.`);
      const held = round2(s.held_amount);
      const amount = dto?.amount == null || dto.amount === '' ? held : round2(dto.amount);
      if (!(amount > 0) || amount > held + 0.001) throw new BadRequestException(`The amount must be more than $0 and no more than the ${money(held)} still held.`);
      const after = round2(held - amount);
      const status = kind === 'call' ? 'called' : after === 0 ? 'released' : 'partly_released';
      const ev = kind === 'call' ? 'call' : after === 0 ? 'release' : 'partial_release';
      await c.query(`UPDATE property.contribution_security SET held_amount=$2, status=$3, updated_by=$4 WHERE id=$1`, [id, after, status, user]);
      await c.query(`INSERT INTO property.contribution_security_event (security_id, kind, amount, event_date, held_after, approver_id, approver_name, reason)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [id, ev, amount, date, after, user, approver, reason]);
      return { id, status, heldAmount: after };
    });
  }

  async extendSecurity(council: string, user: string | null, officerName: string | null, id: string, dto: any) {
    if (!isYmd(dto?.expiryDate)) throw new BadRequestException('Give the new expiry date.');
    return this.tenant.withUser(council, user, async (c) => {
      const [s] = (await c.query(`SELECT held_amount, expiry_date FROM property.contribution_security WHERE id=$1 FOR UPDATE`, [id])).rows;
      if (!s) throw new NotFoundException('That security does not exist.');
      await c.query(`UPDATE property.contribution_security SET expiry_date=$2, updated_by=$3 WHERE id=$1`, [id, dto.expiryDate, user]);
      await c.query(`INSERT INTO property.contribution_security_event (security_id, kind, amount, event_date, held_after, approver_id, approver_name, reason)
                     VALUES ($1,'expiry_extended',0,current_date,$2,$3,$4,$5)`,
        [id, s.held_amount, user, officerName, `Expiry moved from ${s.expiry_date ? ymd(s.expiry_date) : 'none'} to ${dto.expiryDate}. ${dto.reason || ''}`.trim()]);
      return { id, expiryDate: dto.expiryDate };
    });
  }

  // ===========================================================================
  // REFUNDS (DC-09): money given back, through the same ledger it came in by
  // ===========================================================================
  /**
   * Refund money received on a levy or an agreement obligation. The reverse of
   * the receipt, through the same ledger: Dr the income account, Cr cash. The
   * plan's received figure, its held balance and the annual statement all take
   * it off.
   */
  async refund(council: string, user: string | null, dto: any) {
    const reason = String(dto?.reason || '').trim();
    if (!reason) throw new BadRequestException('Say why the money is being refunded.');
    const amount = round2(Number(dto?.amount));
    if (!(amount > 0)) throw new BadRequestException('Give the amount to refund.');
    const date = isYmd(dto?.refundDate) ? dto.refundDate : todayYmd();
    return this.tenant.withUser(council, user, async (c) => {
      let planId: string | null = null; let account = '4500'; let received = 0; let label = '';
      let levyId: string | null = null; let obligationId: string | null = null;
      if (isUuid(dto?.levyId)) {
        const [l] = (await c.query(`SELECT l.*, p.income_account_code FROM property.contribution_levy l JOIN property.contribution_plan p ON p.id=l.plan_id WHERE l.id=$1`, [dto.levyId])).rows;
        if (!l) throw new NotFoundException('Levy not found');
        if (l.status !== 'paid') throw new BadRequestException('Only a contribution that has been paid can be refunded.');
        levyId = l.id; planId = l.plan_id; account = l.income_account_code || '4500'; received = Number(l.paid_amount ?? l.amount); label = l.levy_number || l.description;
      } else if (isUuid(dto?.obligationId)) {
        const [o] = (await c.query(`SELECT o.*, a.income_account_code AS ac, p.income_account_code AS pc FROM property.planning_agreement_obligation o
                                      JOIN property.planning_agreement a ON a.id=o.agreement_id LEFT JOIN property.contribution_plan p ON p.id=o.plan_id WHERE o.id=$1`, [dto.obligationId])).rows;
        if (!o) throw new NotFoundException('That obligation does not exist.');
        obligationId = o.id; planId = o.plan_id; account = o.pc || o.ac || '4500'; received = Number(o.received_amount); label = o.reference;
      } else throw new BadRequestException('Say which levy or obligation the refund is on.');
      const already = Number((await c.query(`SELECT COALESCE(sum(amount),0) v FROM property.contribution_refund WHERE levy_id IS NOT DISTINCT FROM $1 AND obligation_id IS NOT DISTINCT FROM $2`, [levyId, obligationId])).rows[0].v);
      if (amount > round2(received - already) + 0.001) throw new BadRequestException(`No more than ${money(received - already)} can be refunded on ${label}.`);
      const cash = (await c.query(`SELECT cash_account_code FROM property.contribution_t1_settings WHERE id=1`)).rows[0]?.cash_account_code || '1100';
      const j = await this.finance.postSubledgerJournal(c, user, {
        date, source: 'contributions', narration: `Contribution refund ${label}: ${reason}`.slice(0, 200),
        lines: [{ accountCode: account, debit: amount, credit: 0 }, { accountCode: cash, debit: 0, credit: amount }],
      });
      const r = await c.query(`INSERT INTO property.contribution_refund (levy_id, obligation_id, plan_id, amount, refund_date, reason, journal_id, created_by)
                               VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, [levyId, obligationId, planId, amount, date, reason, j?.id || null, user]);
      return { id: r.rows[0].id, amount, journalId: j?.id || null };
    });
  }

  // ===========================================================================
  // THE STATUTORY REGISTER AND THE ANNUAL STATEMENT SECTION (DC-04)
  // ===========================================================================
  /** Every agreement that has been entered into, in the form a council publishes. */
  async publicRegister(council: string) {
    const rows = await this.q<any>(council,
      `SELECT a.id, a.reference, a.title, a.agreement_type AS "agreementType", a.status, a.executed_date AS "executedDate",
              a.registered_date AS "registeredDate", a.discharged_date AS "dischargedDate", a.total_value AS "totalValue",
              COALESCE(a.public_summary, a.description) AS summary,
              (SELECT string_agg(x.party_name, '; ' ORDER BY x.role, x.party_name) FROM property.planning_agreement_party x WHERE x.agreement_id=a.id) AS parties,
              (SELECT string_agg(COALESCE(pc.formatted_title, pp.formatted_address), '; ') FROM property.planning_agreement_land x
                 LEFT JOIN property.parcel pc ON pc.id=x.parcel_id LEFT JOIN property.property pp ON pp.id=x.property_id WHERE x.agreement_id=a.id) AS land,
              (SELECT string_agg(d.application_number, ', ') FROM property.planning_agreement_application x JOIN property.da_application d ON d.id=x.application_id WHERE x.agreement_id=a.id) AS applications,
              (SELECT string_agg(p.code || ' ' || x.treatment, ', ') FROM property.planning_agreement_plan x JOIN property.contribution_plan p ON p.id=x.plan_id WHERE x.agreement_id=a.id) AS plans
         FROM property.planning_agreement a WHERE a.status = ANY($1) ORDER BY a.executed_date NULLS LAST, a.reference`, [LIVE_EXECUTED]);
    return rows.map((r) => ({ ...r, totalValue: round2(r.totalValue) }));
  }

  async publicRegisterHtml(council: string): Promise<string> {
    const rows = await this.publicRegister(council);
    const councilName = (await this.q<any>(council, `SELECT name FROM platform.council LIMIT 1`))[0]?.name || 'Council';
    const T = printTheme(await this.brand.tokens(council));
    const body = rows.map((r) => `<tr><td>${esc(r.reference)}</td><td><b>${esc(r.title)}</b><div class="m">${esc(r.summary || '')}</div></td>
      <td>${esc(r.parties || '')}</td><td>${esc(r.land || '')}</td><td>${esc(r.applications || '')}</td><td>${esc(r.plans || '')}</td>
      <td>${esc(r.executedDate ? ymd(r.executedDate) : '')}</td><td>${esc(words(r.status))}</td><td class="r">${money(r.totalValue)}</td></tr>`).join('');
    return `<!doctype html><html><head><meta charset="utf-8"><title>Planning Agreements Register</title><style>
      body{font-family:Arial,sans-serif;color:#222;margin:28px;font-size:12px} h1{color:${T.brand};font-size:19px;margin:0 0 4px}
      .sub{color:#666;margin-bottom:14px} table{width:100%;border-collapse:collapse} th{text-align:left;font-size:10.5px;color:#555;border-bottom:2px solid ${T.edge};padding:6px}
      td{padding:6px;border-bottom:1px solid ${T.edge};vertical-align:top} .r{text-align:right} .m{color:#666;font-size:11px;margin-top:2px}
      @media print{body{margin:0}}</style></head><body>
      <h1>${esc(councilName)}: Planning Agreements Register</h1>
      <div class="sub">Planning agreements entered into by the council (Environmental Planning and Assessment Act 1979, Part 7 Division 7.1). As at ${esc(todayYmd())}.</div>
      <table><thead><tr><th>Reference</th><th>Agreement</th><th>Parties</th><th>Land</th><th>Applications</th><th>Plans</th><th>Executed</th><th>Status</th><th class="r">Value</th></tr></thead>
      <tbody>${body || '<tr><td colspan="9">No planning agreements have been entered into.</td></tr>'}</tbody></table>
      ${printButton(T)}</body></html>`;
  }

  /** The planning agreements section of the Annual Statement of Contributions:
   *  for each executed agreement, what came in during the year, what was
   *  delivered, and what is still owed. */
  async statementSection(council: string, financialYear?: string) {
    const fy = fyBounds(financialYear);
    const rows = await this.q<any>(council,
      `SELECT a.id, a.reference, a.title, a.status, a.total_value AS "totalValue",
              COALESCE((SELECT sum(o.received_amount) FROM property.planning_agreement_obligation o
                         WHERE o.agreement_id=a.id AND o.received_date BETWEEN $2 AND $3),0)
                - COALESCE((SELECT sum(r.amount) FROM property.contribution_refund r JOIN property.planning_agreement_obligation o ON o.id=r.obligation_id
                         WHERE o.agreement_id=a.id AND r.refund_date BETWEEN $2 AND $3),0) AS "monetaryReceived",
              COALESCE((SELECT sum(o.accepted_value) FROM property.planning_agreement_obligation o
                         WHERE o.agreement_id=a.id AND o.obligation_type='land' AND o.status='accepted' AND o.accepted_date BETWEEN $2 AND $3),0) AS "landDelivered",
              COALESCE((SELECT sum(o.accepted_value) FROM property.planning_agreement_obligation o
                         WHERE o.agreement_id=a.id AND o.obligation_type IN ('works','other') AND o.status='accepted' AND o.accepted_date BETWEEN $2 AND $3),0) AS "worksDelivered",
              COALESCE((SELECT sum(GREATEST(o.value - o.received_amount, 0)) FROM property.planning_agreement_obligation o
                         WHERE o.agreement_id=a.id AND o.status NOT IN ('paid','accepted','waived')),0) AS "outstandingValue"
         FROM property.planning_agreement a
        WHERE a.status = ANY($1) AND (a.executed_date IS NULL OR a.executed_date <= $3)
        ORDER BY a.reference`, [LIVE_EXECUTED, fy.start, fy.end]);
    const out = rows.map((r) => ({ ...r, totalValue: round2(r.totalValue), monetaryReceived: round2(r.monetaryReceived), landDelivered: round2(r.landDelivered), worksDelivered: round2(r.worksDelivered), outstandingValue: round2(r.outstandingValue) }));
    const tot = (k: string) => round2(out.reduce((t, r: any) => t + Number(r[k] || 0), 0));
    return {
      financialYear: fy.label, agreements: out,
      totals: { monetaryReceived: tot('monetaryReceived'), landDelivered: tot('landDelivered'), worksDelivered: tot('worksDelivered'), outstandingValue: tot('outstandingValue') },
    };
  }

  /** What is linked to an application, for the application's own screen. */
  forApplication(council: string, applicationId: string) {
    return this.list(council, { applicationId });
  }

  /** The days before expiry a security appears on the expiring list. */
  async expiringDays(council: string) {
    return Number((await this.q<any>(council, `SELECT lead_days FROM property.contribution_alert_setting WHERE alert_key='security_expiring'`))[0]?.lead_days ?? 60);
  }
  dueSoon(days: number) { return addDays(todayYmd(), days); }
}
