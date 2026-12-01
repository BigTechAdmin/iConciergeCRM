import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';
import { FinanceService } from '../finance/finance.service';
import { EmailService } from '../email/email.service';
import { csvCell } from '../migration/csv';

import { round2 } from '../common/money';
/* =============================================================================
 * PLANT MANAGEMENT.
 *
 * ============================== WHAT WAS THERE ===============================
 *
 * Nothing: 0 met, 0 partial, 27 absent. `property.asset` holds a grader as a
 * depreciable asset and knows nothing about what a plant officer does with it.
 *
 * ========================= THE FOUR IDEAS IN HERE ===========================
 *
 * 1. PLANT IS ITS OWN REGISTER, linked to a fixed asset where there is one. The
 *    argument is in migration 0302 and it is requirement F232: hired plant has a
 *    plant number, a charge-out rate and a service regime, and must never be a
 *    fixed asset.
 *
 * 2. THE COST OF A MACHINE IS THE GENERAL LEDGER. Every plant item gets a
 *    maintenance job when it is created, so a repair, a part or a tank of fuel
 *    is an expense coded to that job and "what has this machine cost us" is the
 *    job costing module's own answer. The alternative was a plant cost ledger,
 *    which drifts.
 *
 * 3. UTILISATION COMES OFF THE TIMESHEET (F233), and a clocking can be split
 *    across several jobs and machines (F234), because the costing lines are a
 *    child table of the timesheet entry rather than columns on it.
 *
 * 4. NOTHING IS RECOVERED AT A GUESSED RATE. A machine with no effective rate on
 *    the day it was used is REPORTED by name and left unposted. The same rule
 *    the water billing run follows about an unconfirmed tariff, for the same
 *    reason: a plausible wrong number is worse than a refusal.
 *
 * ========================= WHAT IT REFUSES, AND WHY ========================
 *
 *   * A CHARGE-OUT ON A DECOMMISSIONED MACHINE (F243). Decommissioning really
 *     stops the charge-outs and the service triggers, rather than only stopping
 *     the screen offering them.
 *   * A PLANT RECORD BEING DELETED (F246). There is no delete in this file.
 *   * A SECOND RECOVERY FOR ONE TIMESHEET LINE, by unique index.
 *   * A METER READING THAT GOES BACKWARDS, unless it is declared a replacement
 *     meter or a correction: an hour meter that falls is either a fault or a new
 *     meter, and both need a person.
 *   * A FUEL TAX CREDIT CLAIM WITH NO RATE. The ATO's rate changes twice a year
 *     and is the council's own figure to enter; a claim computed at a rate this
 *     product invented would go on a business activity statement.
 * ===========================================================================*/

const PLANT_CAP = 500;
const num = (v: any) => (v == null ? 0 : Number(v));
const round3 = (v: any) => Math.round((Number(v) || 0) * 1000) / 1000;

@Injectable()
export class PlantService {
  private readonly log = new Logger('PlantService');

  constructor(
    private readonly tenant: TenantService,
    private readonly finance: FinanceService,
    private readonly email: EmailService,
  ) {}

  /* =========================================================================
   * 1. GROUPS, FUEL TAX CREDIT CODES AND RATES
   * ===================================================================== */

  listGroups(council: string) {
    return this.tenant.query<any>(council,
      `SELECT g.id, g.code, g.name, g.description, g.default_basis AS "defaultBasis",
              g.default_element_code_id AS "defaultElementCodeId", jc.code AS "elementCode",
              g.recovery_account_id AS "recoveryAccountId", ra.code AS "recoveryAccountCode",
              g.expense_account_id AS "expenseAccountId", ea.code AS "expenseAccountCode",
              g.is_active AS "isActive", g.sort_order AS "sortOrder",
              (SELECT count(*)::int FROM property.plant p WHERE p.group_id = g.id AND p.status <> 'disposed') AS plant
         FROM property.plant_group g
         LEFT JOIN property.job_code jc ON jc.id = g.default_element_code_id
         LEFT JOIN property.gl_account ra ON ra.id = g.recovery_account_id
         LEFT JOIN property.gl_account ea ON ea.id = g.expense_account_id
        ORDER BY g.is_active DESC, g.sort_order, g.name`);
  }

  async saveGroup(council: string, user: string | null, dto: any) {
    const code = String(dto?.code || '').trim();
    const name = String(dto?.name || '').trim();
    if (!code) throw new BadRequestException('A plant group needs a code.');
    if (!name) throw new BadRequestException('A plant group needs a name.');
    const basis = dto?.defaultBasis === 'kilometres' ? 'kilometres' : 'hours';
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        await c.query(
          `UPDATE property.plant_group
              SET code=$2, name=$3, description=$4, default_element_code_id=$5, recovery_account_id=$6,
                  expense_account_id=$7, default_basis=$8, is_active=$9, sort_order=$10
            WHERE id=$1`,
          [dto.id, code, name, dto.description || null, dto.defaultElementCodeId || null,
            dto.recoveryAccountId || null, dto.expenseAccountId || null, basis,
            dto.isActive !== false, Number(dto.sortOrder ?? 100)]);
        return { id: dto.id };
      }
      const r = await c.query<any>(
        `INSERT INTO property.plant_group
           (code, name, description, default_element_code_id, recovery_account_id, expense_account_id,
            default_basis, is_active, sort_order, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [code, name, dto.description || null, dto.defaultElementCodeId || null, dto.recoveryAccountId || null,
          dto.expenseAccountId || null, basis, dto.isActive !== false, Number(dto.sortOrder ?? 100), user]);
      return { id: r.rows[0].id };
    });
  }

  listFtcCodes(council: string) {
    return this.tenant.query<any>(council,
      `SELECT f.id, f.code, f.name, f.description, f.is_eligible AS "isEligible", f.is_active AS "isActive",
              (SELECT count(*)::int FROM property.plant p WHERE p.ftc_code_id = f.id) AS plant,
              COALESCE((SELECT json_agg(json_build_object('id', r.id, 'effectiveFrom', r.effective_from,
                                                          'effectiveTo', r.effective_to,
                                                          'centsPerLitre', r.cents_per_litre, 'note', r.note)
                                ORDER BY r.effective_from DESC)
                          FROM property.plant_ftc_rate r WHERE r.ftc_code_id = f.id), '[]'::json) AS rates
         FROM property.plant_ftc_code f ORDER BY f.is_active DESC, f.code`);
  }

  async saveFtcCode(council: string, user: string | null, dto: any) {
    const code = String(dto?.code || '').trim();
    const name = String(dto?.name || '').trim();
    if (!code) throw new BadRequestException('A fuel tax credit code needs a code.');
    if (!name) throw new BadRequestException('A fuel tax credit code needs a name, in the words the ATO uses for it.');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        await c.query(
          `UPDATE property.plant_ftc_code SET code=$2, name=$3, description=$4, is_eligible=$5, is_active=$6 WHERE id=$1`,
          [dto.id, code, name, dto.description || null, dto.isEligible !== false, dto.isActive !== false]);
        return { id: dto.id };
      }
      const r = await c.query<any>(
        `INSERT INTO property.plant_ftc_code (code, name, description, is_eligible, is_active, created_by)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [code, name, dto.description || null, dto.isEligible !== false, dto.isActive !== false, user]);
      return { id: r.rows[0].id };
    });
  }

  /**
   * A new fuel tax credit rate, which CLOSES the open one the day before.
   *
   * The ATO changes the rate in February and August, and a claim for last
   * quarter has to stay computed at last quarter's rate. So a new rate is a new
   * row and the old one gets an end date, rather than an update that silently
   * restates every claim nobody has lodged yet.
   */
  async saveFtcRate(council: string, user: string | null, dto: any) {
    if (!dto?.ftcCodeId) throw new BadRequestException('Which fuel tax credit code?');
    const from = String(dto?.effectiveFrom || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) throw new BadRequestException('A rate needs the date it takes effect.');
    const cents = num(dto?.centsPerLitre);
    if (!(cents >= 0)) throw new BadRequestException('A rate is cents per litre, and cannot be negative.');
    return this.tenant.withUser(council, user, async (c) => {
      const [open] = (await c.query<any>(
        `SELECT id, effective_from FROM property.plant_ftc_rate
          WHERE ftc_code_id=$1 AND effective_to IS NULL`, [dto.ftcCodeId])).rows;
      if (open) {
        if (from <= String(open.effective_from).slice(0, 10)) {
          throw new BadRequestException(
            `The current rate for this code starts on ${String(open.effective_from).slice(0, 10)}. A new rate has `
            + 'to start after it, because two rates covering one day is a question about which applied that '
            + 'nobody can answer and the answer would go on a business activity statement.');
        }
        await c.query(
          `UPDATE property.plant_ftc_rate SET effective_to = ($2::date - interval '1 day')::date WHERE id=$1`,
          [open.id, from]);
      }
      const r = await c.query<any>(
        `INSERT INTO property.plant_ftc_rate (ftc_code_id, effective_from, cents_per_litre, note, created_by)
         VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [dto.ftcCodeId, from, round3(cents), dto.note || null, user]);
      return { id: r.rows[0].id, closedPrevious: !!open };
    });
  }

  /* =========================================================================
   * 2. THE PLANT MASTER RECORD
   * ===================================================================== */

  async listPlant(council: string, opts: { q?: string; groupId?: string; status?: string; hiredOnly?: boolean; basis?: string } = {}) {
    const params: any[] = [];
    const where: string[] = [];
    if (opts.groupId) { params.push(opts.groupId); where.push(`p.group_id = $${params.length}`); }
    if (opts.status) { params.push(opts.status); where.push(`p.status = $${params.length}`); }
    if (opts.basis) { params.push(opts.basis); where.push(`p.charging_basis = $${params.length}`); }
    if (opts.hiredOnly) where.push(`p.is_hired`);
    if (opts.q) {
      params.push(`%${opts.q}%`);
      where.push(`(p.plant_number ILIKE $${params.length} OR p.name ILIKE $${params.length}
                   OR COALESCE(p.registration,'') ILIKE $${params.length}
                   OR COALESCE(p.make,'') ILIKE $${params.length} OR COALESCE(p.model,'') ILIKE $${params.length})`);
    }
    return this.tenant.query<any>(council,
      `SELECT p.id, p.plant_number AS "plantNumber", p.name, p.registration, p.make, p.model,
              p.charging_basis AS "chargingBasis", p.status, p.is_hired AS "isHired", p.depot,
              g.code AS "groupCode", g.name AS "groupName",
              a.asset_number AS "assetNumber", f.code AS "ftcCode",
              (SELECT r.rate_per_unit FROM property.plant_rate r
                WHERE r.plant_id = p.id AND r.effective_from <= current_date
                  AND (r.effective_to IS NULL OR r.effective_to >= current_date)
                ORDER BY r.effective_from DESC LIMIT 1) AS "rate",
              (SELECT m.reading FROM property.plant_meter_reading m
                WHERE m.plant_id = p.id ORDER BY m.reading_date DESC LIMIT 1) AS "meter",
              (SELECT m.reading_date FROM property.plant_meter_reading m
                WHERE m.plant_id = p.id ORDER BY m.reading_date DESC LIMIT 1) AS "meterDate"
         FROM property.plant p
         LEFT JOIN property.plant_group g ON g.id = p.group_id
         LEFT JOIN property.asset a ON a.id = p.asset_id
         LEFT JOIN property.plant_ftc_code f ON f.id = p.ftc_code_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY p.plant_number
        LIMIT ${PLANT_CAP}`, params);
  }

  async plantCount(council: string, opts: { groupId?: string; status?: string } = {}) {
    const params: any[] = [];
    const where: string[] = [];
    if (opts.groupId) { params.push(opts.groupId); where.push(`group_id = $${params.length}`); }
    if (opts.status) { params.push(opts.status); where.push(`status = $${params.length}`); }
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS total,
              COALESCE(sum(CASE WHEN is_hired THEN 1 ELSE 0 END),0)::int AS hired,
              COALESCE(sum(CASE WHEN status='active' THEN 1 ELSE 0 END),0)::int AS active,
              COALESCE(sum(CASE WHEN asset_id IS NULL AND NOT is_hired THEN 1 ELSE 0 END),0)::int AS "withoutAsset"
         FROM property.plant ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`, params);
    return { ...r, cap: PLANT_CAP };
  }

  async getPlant(council: string, id: string) {
    const [p] = await this.tenant.query<any>(council,
      `SELECT p.id, p.plant_number AS "plantNumber", p.name, p.description, p.group_id AS "groupId",
              g.code AS "groupCode", g.name AS "groupName", g.recovery_account_id AS "groupRecoveryAccountId",
              p.charging_basis AS "chargingBasis", p.registration, p.make, p.model, p.year_built AS "yearBuilt",
              p.serial_number AS "serialNumber", p.fuel_type AS "fuelType", p.depot,
              p.responsible_officer AS "responsibleOfficer",
              p.cost_centre_id AS "costCentreId", cc.code AS "costCentreCode",
              p.asset_id AS "assetId", a.asset_number AS "assetNumber", a.name AS "assetName",
              a.acquisition_cost AS "assetCost", a.accumulated_depreciation AS "assetDepreciation",
              (a.acquisition_cost - a.accumulated_depreciation - a.impairment_total) AS "writtenDownValue",
              a.status AS "assetStatus",
              p.acquisition_cost AS "acquisitionCost", p.acquisition_date::text AS "acquisitionDate",
              (SELECT po.po_number FROM property.purchase_order_line pl JOIN property.purchase_order po ON po.id=pl.po_id WHERE pl.id=p.purchase_order_line_id) AS "purchaseOrderNumber",
              p.is_hired AS "isHired", p.is_pool_vehicle AS "isPoolVehicle", p.hire_supplier AS "hireSupplier", p.hire_agreement_ref AS "hireAgreementRef",
              p.hire_rate AS "hireRate", p.hire_from AS "hireFrom", p.hire_to AS "hireTo",
              p.maintenance_job_id AS "maintenanceJobId", j.job_number AS "maintenanceJobNumber",
              p.ftc_code_id AS "ftcCodeId", f.code AS "ftcCode", f.name AS "ftcName", f.is_eligible AS "ftcEligible",
              p.operator_classification AS "operatorClassification",
              p.status, p.commissioned_date AS "commissionedDate", p.decommissioned_date AS "decommissionedDate",
              p.notes
         FROM property.plant p
         LEFT JOIN property.plant_group g ON g.id = p.group_id
         LEFT JOIN property.gl_cost_centre cc ON cc.id = p.cost_centre_id
         LEFT JOIN property.asset a ON a.id = p.asset_id
         LEFT JOIN property.job j ON j.id = p.maintenance_job_id
         LEFT JOIN property.plant_ftc_code f ON f.id = p.ftc_code_id
        WHERE p.id = $1`, [id]);
    if (!p) throw new NotFoundException('That plant item is not there.');
    const rates = await this.tenant.query<any>(council,
      `SELECT r.id, r.effective_from AS "effectiveFrom", r.effective_to AS "effectiveTo",
              r.rate_per_unit AS "ratePerUnit", r.standing_per_day AS "standingPerDay",
              r.recovery_account_id AS "recoveryAccountId", ga.code AS "recoveryAccountCode", r.note
         FROM property.plant_rate r
         LEFT JOIN property.gl_account ga ON ga.id = r.recovery_account_id
        WHERE r.plant_id=$1 ORDER BY r.effective_from DESC`, [id]);
    const meters = await this.tenant.query<any>(council,
      `SELECT id, reading_date AS "readingDate", reading, source, note
         FROM property.plant_meter_reading WHERE plant_id=$1 ORDER BY reading_date DESC LIMIT 30`, [id]);
    const usage = await this.tenant.query<any>(council,
      `SELECT u.id, u.usage_date AS "usageDate", u.units, u.basis, u.rate_per_unit AS "ratePerUnit",
              u.amount, u.state, u.batch, j.job_number AS "jobNumber", j.name AS "jobName",
              (SELECT e.first_name || ' ' || e.last_name FROM property.employee e WHERE e.id = u.employee_id) AS operator
         FROM property.plant_usage u
         LEFT JOIN property.job j ON j.id = u.job_id
        WHERE u.plant_id=$1 ORDER BY u.usage_date DESC, u.created_at DESC LIMIT 60`, [id]);
    const fuel = await this.tenant.query<any>(council,
      `SELECT id, issue_date AS "issueDate", litres, fuel_type AS "fuelType", cost_amount AS "costAmount",
              source, docket_ref AS "docketRef", meter_reading AS "meterReading"
         FROM property.plant_fuel WHERE plant_id=$1 ORDER BY issue_date DESC LIMIT 40`, [id]);
    const tools = await this.tenant.query<any>(council,
      `SELECT id, name, serial_number AS "serialNumber", quantity, status,
              last_audited_date AS "lastAuditedDate", last_audited_by AS "lastAuditedBy", note
         FROM property.plant_tool WHERE plant_id=$1 ORDER BY status, name`, [id]);
    const regimes = await this.tenant.query<any>(council,
      `SELECT id, name, interval_days AS "intervalDays", interval_units AS "intervalUnits",
              last_service_date AS "lastServiceDate", last_service_reading AS "lastServiceReading",
              lead_days AS "leadDays", lead_units AS "leadUnits", is_active AS "isActive", note
         FROM property.plant_service_regime WHERE plant_id=$1 ORDER BY name`, [id]);
    const tasks = await this.tenant.query<any>(council,
      `SELECT id, seq, task, is_done AS "isDone", done_at AS "doneAt", note,
              (SELECT u.display_name FROM platform.app_user u WHERE u.id = t.done_by) AS "doneBy"
         FROM property.plant_decommission_task t WHERE plant_id=$1 ORDER BY seq`, [id]);
    const disposal = await this.tenant.query<any>(council,
      `SELECT id, method, disposal_date AS "disposalDate", sale_price AS "salePrice", purchaser, reference,
              asset_action AS "assetAction", asset_actioned_at AS "assetActionedAt", note
         FROM property.plant_disposal WHERE plant_id=$1 ORDER BY disposal_date DESC`, [id]);
    const lifetime = await this.lifetime(council, id);
    const due = await this.serviceDueFor(council, id);
    return { ...p, rates, meters, usage, fuel, tools, regimes, tasks, disposal, lifetime, serviceDue: due };
  }

  /**
   * Create or amend a plant item.
   *
   * A NEW plant item gets a MAINTENANCE JOB of its own, which is the decision
   * that makes the whole cost side of this module work: a repair is coded to that
   * job through the ordinary bill path, so the machine's lifetime cost is the
   * general ledger's answer rather than a figure this module keeps.
   *
   * The job is created with the plant number in its name so a works officer
   * picking a job from a list can see which machine it is, and it is a 'job'
   * level record so costs can be coded straight to it.
   */
  async savePlant(council: string, user: string | null, dto: any) {
    const name = String(dto?.name || '').trim();
    if (!name) throw new BadRequestException('A plant item needs a name, which is what a works officer looks for it by.');
    const basis = dto?.chargingBasis === 'kilometres' ? 'kilometres' : 'hours';
    const isHired = dto?.isHired === true;
    if (isHired && dto?.assetId) {
      throw new BadRequestException(
        'Hired plant is not a fixed asset: it has no acquisition cost and no written-down value, and an asset '
        + 'record for it would appear in the asset register and in Special Schedule 7. Clear the asset link, or '
        + 'clear the hired flag if the council owns this machine.');
    }
    const status = ['commissioning', 'active', 'workshop', 'decommissioned', 'disposed'].includes(dto?.status) ? dto.status : 'active';
    const result = await this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        /* The status is NOT changed here: decommissioning and disposal are their
           own acts, with a checklist and a record behind them (F243, F247, F248),
           and a dropdown on an edit form would skip both. */
        await c.query(
          `UPDATE property.plant
              SET name=$2, description=$3, group_id=$4, charging_basis=$5, registration=$6, make=$7, model=$8,
                  year_built=$9, serial_number=$10, fuel_type=$11, depot=$12, responsible_officer=$13,
                  cost_centre_id=$14, asset_id=$15, is_hired=$16, hire_supplier=$17, hire_agreement_ref=$18,
                  hire_rate=$19, hire_from=$20, hire_to=$21, ftc_code_id=$22, operator_classification=$23,
                  notes=$24, updated_by=$25
            WHERE id=$1`,
          [dto.id, name, dto.description || null, dto.groupId || null, basis, dto.registration || null,
            dto.make || null, dto.model || null, dto.yearBuilt ?? null, dto.serialNumber || null,
            dto.fuelType || null, dto.depot || null, dto.responsibleOfficer || null, dto.costCentreId || null,
            dto.assetId || null, isHired, dto.hireSupplier || null, dto.hireAgreementRef || null,
            dto.hireRate ?? null, dto.hireFrom || null, dto.hireTo || null, dto.ftcCodeId || null,
            dto.operatorClassification || null, dto.notes || null, user]);
        return { id: dto.id, created: false, plantNumber: null as string | null };
      }
      const number = (await c.query<any>(`SELECT meta.next_sequence_value('PLANT_NUMBER') AS v`)).rows[0].v;
      /* The machine's own job. The job type seeded as PLANT exists for this; a
         council that has deleted it gets a job with no type, which still costs
         correctly and simply offers every activity code. */
      const [jobType] = (await c.query<any>(
        `SELECT id, default_account_id, default_cost_centre_id FROM property.job_type WHERE lower(code)='plant'`)).rows;
      const jobNumber = (await c.query<any>(`SELECT meta.next_sequence_value('JOB_NUMBER') AS v`)).rows[0].v;
      const job = await c.query<any>(
        `INSERT INTO property.job
           (job_number, name, description, level, job_type_id, status, account_id, cost_centre_id, created_by, updated_by)
         VALUES ($1,$2,$3,'job',$4,'open',$5,$6,$7,$7) RETURNING id`,
        [jobNumber, `${number} ${name}`.slice(0, 200),
          `Costs of operating and maintaining plant item ${number}. Created with the plant record.`,
          jobType?.id || null, jobType?.default_account_id || null,
          dto.costCentreId || jobType?.default_cost_centre_id || null, user]);
      const r = await c.query<any>(
        `INSERT INTO property.plant
           (plant_number, name, description, group_id, charging_basis, registration, make, model, year_built,
            serial_number, fuel_type, depot, responsible_officer, cost_centre_id, asset_id, is_hired,
            hire_supplier, hire_agreement_ref, hire_rate, hire_from, hire_to, maintenance_job_id, ftc_code_id,
            operator_classification, status, commissioned_date, notes, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$28)
         RETURNING id`,
        [number, name, dto.description || null, dto.groupId || null, basis, dto.registration || null,
          dto.make || null, dto.model || null, dto.yearBuilt ?? null, dto.serialNumber || null,
          dto.fuelType || null, dto.depot || null, dto.responsibleOfficer || null, dto.costCentreId || null,
          dto.assetId || null, isHired, dto.hireSupplier || null, dto.hireAgreementRef || null,
          dto.hireRate ?? null, dto.hireFrom || null, dto.hireTo || null, job.rows[0].id, dto.ftcCodeId || null,
          dto.operatorClassification || null, status,
          dto.commissionedDate || new Date().toISOString().slice(0, 10), dto.notes || null, user]);
      /* An opening meter reading, where one was given. A machine commissioned
         with 1,240 hours on it needs that recorded or its first service interval
         is computed from zero. */
      if (dto?.openingMeter != null && Number.isFinite(Number(dto.openingMeter))) {
        await c.query(
          `INSERT INTO property.plant_meter_reading (plant_id, reading_date, reading, source, note, created_by)
           VALUES ($1,$2,$3,'manual','Opening reading, recorded when the plant item was created.',$4)`,
          [r.rows[0].id, dto.commissionedDate || new Date().toISOString().slice(0, 10), round3(dto.openingMeter), user]);
      }
      return { id: r.rows[0].id, created: true, plantNumber: number as string, jobId: job.rows[0].id, jobNumber };
    });
    /* F231: tell procurement and stores, so the fuel card, the toll tag and the
       roadside assistance are arranged. Outside the transaction and swallowed on
       failure, because a mail server being down must not undo a plant record. */
    if (result.created) await this.notifyCommissioning(council, result.id).catch(() => undefined);
    /* WP10.10: the driver the machine is assigned to. */
    if (dto.assignedDriver !== undefined) await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.plant SET assigned_driver=$2 WHERE id=$1`, [result.id, String(dto.assignedDriver || '').trim() || null]));
    return result;
  }

  /**
   * WP10.18: START A MACHINE FROM THE PURCHASE ORDER LINE THAT BOUGHT IT. The
   * machine is commissioning, named and described from the line, with its
   * cost, the order date as its acquisition date, and the line's cost centre;
   * the line then points at the machine so the bill is costed to it. Once per
   * line.
   */
  async fromPurchaseOrder(council: string, user: string | null, lineId: string, dto: any = {}) {
    const [ln] = await this.tenant.query<any>(council,
      `SELECT l.id, l.description, l.quantity, l.line_total, l.cost_centre_id, l.plant_id, po.po_number, po.order_date::text AS order_date, po.status, cr.name AS supplier
         FROM property.purchase_order_line l JOIN property.purchase_order po ON po.id=l.po_id LEFT JOIN property.ap_creditor cr ON cr.id=po.creditor_id WHERE l.id=$1`, [lineId]);
    if (!ln) throw new NotFoundException('That purchase order line is not there.');
    if (['draft', 'cancelled'].includes(ln.status)) throw new BadRequestException(`${ln.po_number} is ${ln.status}. A machine is started from an order that has been approved.`);
    if (ln.plant_id) throw new BadRequestException('A machine has already been started from this line.');
    if (Number(ln.quantity) !== 1 && !dto.allowQuantity) throw new BadRequestException(`The line is for ${Number(ln.quantity)} items. Start each machine from a line of one, or say this line is one machine.`);
    const made: any = await this.savePlant(council, user, {
      name: String(dto.name || ln.description).slice(0, 120), description: `${ln.description}. Bought on ${ln.po_number}${ln.supplier ? ` from ${ln.supplier}` : ''}.`,
      registration: dto.registration || null, make: dto.make || null, model: dto.model || null, serialNumber: dto.serialNumber || null, groupId: dto.groupId || null,
      chargingBasis: dto.chargingBasis, costCentreId: ln.cost_centre_id || null, status: 'commissioning', commissionedDate: dto.commissionedDate || ln.order_date,
    });
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.plant SET purchase_order_line_id=$2, acquisition_cost=$3, acquisition_date=$4::date WHERE id=$1`, [made.id, ln.id, round2(ln.line_total), ln.order_date]);
      await c.query(`UPDATE property.purchase_order_line SET plant_id=$2 WHERE id=$1`, [ln.id, made.id]);
    });
    return { ...made, acquisitionCost: round2(ln.line_total), acquisitionDate: ln.order_date, purchaseOrder: ln.po_number };
  }

  /** The commissioning notice (F231). Sent to an address the council types. */
  private async notifyCommissioning(council: string, plantId: string) {
    const [s] = await this.tenant.query<any>(council,
      `SELECT commissioning_notify_email FROM property.plant_settings WHERE id=1`);
    const to = String(s?.commissioning_notify_email || '').trim();
    /* NO ADDRESS MEANS NO NOTICE, which is the honest default: a product that
       invented an address would send a council's mail to nobody and report that
       it had told them. */
    if (!to) return;
    const [p] = await this.tenant.query<any>(council,
      `SELECT p.plant_number, p.name, p.registration, p.make, p.model, p.is_hired, p.depot, p.fuel_type,
              g.name AS group_name
         FROM property.plant p LEFT JOIN property.plant_group g ON g.id = p.group_id WHERE p.id=$1`, [plantId]);
    if (!p) return;
    const lines = [
      `${p.plant_number} ${p.name} has been added to the plant register and needs setting up.`,
      '',
      `What it is: ${[p.make, p.model].filter(Boolean).join(' ') || 'not recorded'}`,
      `Registration: ${p.registration || 'not recorded'}`,
      `Group: ${p.group_name || 'not set'}`,
      `Depot: ${p.depot || 'not recorded'}`,
      `Fuel: ${p.fuel_type || 'not recorded'}`,
      p.is_hired ? 'This is HIRED plant, so it is not going on the fixed asset register.' : '',
      '',
      'Still to arrange:',
      '  a fuel card or bowser toggle, and the fuel tax credit code against the plant record',
      '  roadside assistance',
      '  a toll tag, if it leaves the area',
      '  insurance, and the schedule it goes on',
      '  tools and equipment, recorded against the plant record so they can be audited',
    ].filter((l) => l !== '');
    await this.email.send(council, {
      to, subject: `Plant commissioned: ${p.plant_number} ${p.name}`,
      text: lines.join('\n'),
    } as any);
  }

  /* =========================================================================
   * 3. RATES, METERS AND TOOLS
   * ===================================================================== */

  /** A new charge-out rate, which closes the open one the day before. */
  async saveRate(council: string, user: string | null, dto: any) {
    if (!dto?.plantId) throw new BadRequestException('Which plant item?');
    const from = String(dto?.effectiveFrom || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) throw new BadRequestException('A rate needs the date it takes effect.');
    const rate = num(dto?.ratePerUnit);
    if (!(rate >= 0)) throw new BadRequestException('A rate cannot be negative.');
    return this.tenant.withUser(council, user, async (c) => {
      const [open] = (await c.query<any>(
        `SELECT id, effective_from FROM property.plant_rate WHERE plant_id=$1 AND effective_to IS NULL`, [dto.plantId])).rows;
      if (open) {
        if (from <= String(open.effective_from).slice(0, 10)) {
          throw new BadRequestException(
            `This machine's current rate starts on ${String(open.effective_from).slice(0, 10)}. A new rate starts `
            + 'after it: a recovery posted last quarter has to stay explainable at the rate it was charged, '
            + 'which is why rates are a history rather than a column.');
        }
        await c.query(
          `UPDATE property.plant_rate SET effective_to = ($2::date - interval '1 day')::date WHERE id=$1`,
          [open.id, from]);
      }
      const r = await c.query<any>(
        `INSERT INTO property.plant_rate
           (plant_id, effective_from, rate_per_unit, standing_per_day, recovery_account_id, note, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [dto.plantId, from, round3(rate), round2(dto.standingPerDay), dto.recoveryAccountId || null,
          dto.note || null, user]);
      return { id: r.rows[0].id, closedPrevious: !!open };
    });
  }

  /**
   * Record a meter reading.
   *
   * A reading that goes BACKWARDS is refused unless it is declared a correction
   * or a replaced meter: an hour meter that falls is either a fault or a new
   * meter, and both need a person rather than a silently accepted number that
   * makes the next service interval nonsense.
   */
  async addMeterReading(council: string, user: string | null, dto: any) {
    if (!dto?.plantId) throw new BadRequestException('Which plant item?');
    const reading = num(dto?.reading);
    if (!(reading >= 0) || dto?.reading == null) throw new BadRequestException('What did the meter read?');
    const date = String(dto?.readingDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
    return this.tenant.withUser(council, user, async (c) => {
      const [prev] = (await c.query<any>(
        `SELECT reading, reading_date FROM property.plant_meter_reading
          WHERE plant_id=$1 AND reading_date <= $2::date ORDER BY reading_date DESC LIMIT 1`,
        [dto.plantId, date])).rows;
      if (prev && reading < num(prev.reading) - 0.0001 && dto?.allowDecrease !== true) {
        throw new BadRequestException(
          `${reading} is below the ${prev.reading} recorded on ${String(prev.reading_date).slice(0, 10)}. An hour `
          + 'meter or an odometer that falls is either a fault or a replacement meter, and both need to be said '
          + 'rather than accepted: the service intervals are computed from these numbers. Record it as a '
          + 'correction if that is what it is.');
      }
      const r = await c.query<any>(
        `INSERT INTO property.plant_meter_reading (plant_id, reading_date, reading, source, note, created_by)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (plant_id, reading_date) DO UPDATE
            SET reading = EXCLUDED.reading, source = EXCLUDED.source, note = EXCLUDED.note
         RETURNING id`,
        [dto.plantId, date, round3(reading),
          ['manual', 'service', 'fuel', 'timesheet', 'import'].includes(dto?.source) ? dto.source : 'manual',
          dto.note || null, user]);
      return { id: r.rows[0].id };
    });
  }

  async saveTool(council: string, user: string | null, dto: any) {
    if (!dto?.plantId) throw new BadRequestException('Which plant item?');
    const name = String(dto?.name || '').trim();
    if (!name) throw new BadRequestException('What is the tool?');
    const status = ['present', 'missing', 'damaged', 'retired'].includes(dto?.status) ? dto.status : 'present';
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        await c.query(
          `UPDATE property.plant_tool
              SET name=$2, serial_number=$3, quantity=$4, status=$5, last_audited_date=$6, last_audited_by=$7, note=$8
            WHERE id=$1`,
          [dto.id, name, dto.serialNumber || null, num(dto.quantity) || 1, status,
            dto.lastAuditedDate || null, dto.lastAuditedBy || null, dto.note || null]);
        return { id: dto.id };
      }
      const r = await c.query<any>(
        `INSERT INTO property.plant_tool (plant_id, name, serial_number, quantity, status, note, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [dto.plantId, name, dto.serialNumber || null, num(dto.quantity) || 1, status, dto.note || null, user]);
      return { id: r.rows[0].id };
    });
  }

  /** The periodic audit the tools registry exists for (F226). */
  async auditTools(council: string, user: string | null, plantId: string, dto: any) {
    const auditedBy = String(dto?.auditedBy || '').trim();
    if (!auditedBy) throw new BadRequestException('Who did the audit? A tools audit with nobody\'s name on it is not an audit.');
    const date = String(dto?.auditedDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
    const found: Array<{ id: string; status?: string; note?: string }> = Array.isArray(dto?.tools) ? dto.tools : [];
    return this.tenant.withUser(council, user, async (c) => {
      let checked = 0; let missing = 0;
      for (const t of found) {
        const status = ['present', 'missing', 'damaged', 'retired'].includes(t.status as string) ? t.status : 'present';
        const r = await c.query(
          `UPDATE property.plant_tool
              SET status=$2, last_audited_date=$3, last_audited_by=$4, note = COALESCE($5, note)
            WHERE id=$1 AND plant_id=$6`,
          [t.id, status, date, auditedBy, t.note || null, plantId]);
        checked += r.rowCount || 0;
        if (status === 'missing' || status === 'damaged') missing++;
      }
      return { checked, missingOrDamaged: missing, auditedDate: date, auditedBy };
    });
  }

  /* =========================================================================
   * 4. SERVICE REGIMES (F230, F243)
   * ===================================================================== */

  async saveRegime(council: string, user: string | null, dto: any) {
    if (!dto?.plantId) throw new BadRequestException('Which plant item?');
    const name = String(dto?.name || '').trim();
    if (!name) throw new BadRequestException('A service regime needs a name, such as "250 hour service".');
    const days = dto?.intervalDays == null || dto.intervalDays === '' ? null : Number(dto.intervalDays);
    const units = dto?.intervalUnits == null || dto.intervalUnits === '' ? null : Number(dto.intervalUnits);
    if (!(days && days > 0) && !(units && units > 0)) {
      throw new BadRequestException(
        'A regime needs an interval: so many days, so many hours or kilometres, or both. One that measures '
        + 'nothing can never fall due, which would be a line on a screen quietly doing nothing for years.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        await c.query(
          `UPDATE property.plant_service_regime
              SET name=$2, interval_days=$3, interval_units=$4, last_service_date=$5, last_service_reading=$6,
                  lead_days=$7, lead_units=$8, is_active=$9, note=$10
            WHERE id=$1`,
          [dto.id, name, days, units, dto.lastServiceDate || null, dto.lastServiceReading ?? null,
            Number(dto.leadDays ?? 14), num(dto.leadUnits ?? 25), dto.isActive !== false, dto.note || null]);
        return { id: dto.id };
      }
      const r = await c.query<any>(
        `INSERT INTO property.plant_service_regime
           (plant_id, name, interval_days, interval_units, last_service_date, last_service_reading,
            lead_days, lead_units, is_active, note, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [dto.plantId, name, days, units, dto.lastServiceDate || null, dto.lastServiceReading ?? null,
          Number(dto.leadDays ?? 14), num(dto.leadUnits ?? 25), dto.isActive !== false, dto.note || null, user]);
      return { id: r.rows[0].id };
    });
  }

  /** Record that a service was done, which resets the regime from today's meter. */
  async recordService(council: string, user: string | null, regimeId: string, dto: any = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const [rg] = (await c.query<any>(
        `SELECT r.id, r.plant_id, r.name FROM property.plant_service_regime r WHERE r.id=$1`, [regimeId])).rows;
      if (!rg) throw new NotFoundException('That service regime is not there.');
      const date = String(dto?.serviceDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
      let reading = dto?.reading == null ? null : round3(dto.reading);
      if (reading == null) {
        const [m] = (await c.query<any>(
          `SELECT reading FROM property.plant_meter_reading WHERE plant_id=$1 ORDER BY reading_date DESC LIMIT 1`,
          [rg.plant_id])).rows;
        reading = m ? round3(m.reading) : null;
      }
      await c.query(
        `UPDATE property.plant_service_regime SET last_service_date=$2, last_service_reading=$3 WHERE id=$1`,
        [regimeId, date, reading]);
      /* WP10.14: and every service is kept, not only the last one. */
      await c.query(
        `INSERT INTO property.plant_service_record (plant_id, regime_id, service_date, reading, description, cost, job_id, performed_by, created_by)
         VALUES ($1,$2,$3::date,$4,$5,$6,$7,$8,$9)`,
        [rg.plant_id, regimeId, date, reading, dto?.description || rg.name, dto?.cost == null || dto.cost === '' ? null : Math.round(Number(dto.cost) * 100) / 100, dto?.jobId || null, dto?.performedBy || null, user]);
      return { id: regimeId, serviceDate: date, reading };
    });
  }

  /**
   * What is due, and why.
   *
   * The due date and the due reading are computed here rather than stored,
   * because a stored "next due" is wrong the moment the machine is used again.
   * A DECOMMISSIONED OR DISPOSED machine is excluded (F243): decommissioning
   * really stops the triggers rather than only stopping the screen offering them.
   */
  async serviceDue(council: string, opts: { leadDays?: number; plantId?: string } = {}) {
    const [s] = await this.tenant.query<any>(council, `SELECT service_due_lead_days FROM property.plant_settings WHERE id=1`);
    const lead = Math.max(0, Number(opts.leadDays ?? s?.service_due_lead_days ?? 14));
    const rows = await this.tenant.query<any>(council,
      `SELECT r.id, r.name, r.interval_days AS "intervalDays", r.interval_units AS "intervalUnits",
              r.last_service_date AS "lastServiceDate", r.last_service_reading AS "lastServiceReading",
              r.lead_days AS "leadDays", r.lead_units AS "leadUnits",
              p.id AS "plantId", p.plant_number AS "plantNumber", p.name AS "plantName",
              p.charging_basis AS "basis", p.status,
              (SELECT m.reading FROM property.plant_meter_reading m WHERE m.plant_id = p.id
                ORDER BY m.reading_date DESC LIMIT 1) AS "meter",
              (SELECT m.reading_date FROM property.plant_meter_reading m WHERE m.plant_id = p.id
                ORDER BY m.reading_date DESC LIMIT 1) AS "meterDate"
         FROM property.plant_service_regime r
         JOIN property.plant p ON p.id = r.plant_id
        WHERE r.is_active
          AND p.status NOT IN ('decommissioned','disposed')
          AND ($1::uuid IS NULL OR p.id = $1)
        ORDER BY p.plant_number, r.name`, [opts.plantId || null]);
    const today = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z').getTime();
    const out = rows.map((r) => {
      let dueDate: string | null = null;
      let daysToGo: number | null = null;
      if (r.intervalDays && r.lastServiceDate) {
        const d = new Date(String(r.lastServiceDate).slice(0, 10) + 'T00:00:00Z');
        d.setUTCDate(d.getUTCDate() + Number(r.intervalDays));
        dueDate = d.toISOString().slice(0, 10);
        daysToGo = Math.round((d.getTime() - today) / 86400000);
      }
      let dueReading: number | null = null;
      let unitsToGo: number | null = null;
      if (r.intervalUnits && r.lastServiceReading != null) {
        dueReading = round3(num(r.lastServiceReading) + num(r.intervalUnits));
        if (r.meter != null) unitsToGo = round3(dueReading - num(r.meter));
      }
      /* DUE ON EITHER MEASURE, which is how a manufacturer writes it: every 250
         hours or every six months, whichever comes first. */
      const dueByDate = daysToGo != null && daysToGo <= Number(r.leadDays ?? lead);
      const dueByUnits = unitsToGo != null && unitsToGo <= num(r.leadUnits ?? 0);
      const overdue = (daysToGo != null && daysToGo < 0) || (unitsToGo != null && unitsToGo < 0);
      /* A REGIME THAT HAS NEVER BEEN SERVICED cannot be computed, and is said so
         rather than reported as not due: "no last service recorded" is a thing a
         plant officer has to fix, not a machine that is fine. */
      const unknown = (!r.lastServiceDate && !!r.intervalDays) || (r.lastServiceReading == null && !!r.intervalUnits);
      return { ...r, dueDate, daysToGo, dueReading, unitsToGo, due: dueByDate || dueByUnits, overdue, unknown };
    });
    return { leadDays: lead, regimes: out, due: out.filter((r) => r.due || r.overdue), unknown: out.filter((r) => r.unknown) };
  }

  private async serviceDueFor(council: string, plantId: string) {
    const r = await this.serviceDue(council, { plantId });
    return r.regimes;
  }

  /* =========================================================================
   * 5. TIMESHEET COSTING AND THE RECOVERY (F233 to F236)
   * ===================================================================== */

  /**
   * The timesheets a plant officer has to work through.
   *
   * Served from this controller rather than from the time module, because plant
   * does not depend on the people module being switched on: a council can run
   * its fleet with payroll off, enter hours against jobs here, and the recovery
   * still has to be reachable. The list leads with the ones that have costing
   * lines on them and nothing recovered yet, because that is the work.
   */
  recoverableTimesheets(council: string, opts: { weeks?: number } = {}) {
    const weeks = Math.max(1, Math.min(52, Number(opts.weeks ?? 8)));
    return this.tenant.query<any>(council,
      `SELECT t.id, t.week_ending AS "weekEnding", t.status,
              e.employee_number AS "employeeNumber", e.first_name || ' ' || e.last_name AS "employeeName",
              (SELECT count(*)::int FROM property.timesheet_cost tc
                 JOIN property.timesheet_entry en ON en.id = tc.timesheet_entry_id
                WHERE en.timesheet_id = t.id) AS "costLines",
              (SELECT count(*)::int FROM property.timesheet_cost tc
                 JOIN property.timesheet_entry en ON en.id = tc.timesheet_entry_id
                WHERE en.timesheet_id = t.id AND tc.plant_id IS NOT NULL) AS "plantLines",
              (SELECT count(*)::int FROM property.timesheet_cost tc
                 JOIN property.timesheet_entry en ON en.id = tc.timesheet_entry_id
                WHERE en.timesheet_id = t.id
                  AND (tc.labour_journal_id IS NOT NULL
                       OR EXISTS (SELECT 1 FROM property.plant_usage u
                                   WHERE u.timesheet_cost_id = tc.id AND u.state = 'posted'))) AS "recoveredLines"
         FROM property.timesheet t
         JOIN property.employee e ON e.id = t.employee_id
        WHERE t.week_ending >= current_date - ($1 || ' weeks')::interval
        ORDER BY t.week_ending DESC, e.employee_number
        LIMIT 200`, [weeks]);
  }

  /** The cost lines on one timesheet, and whether they add up to the clockings. */
  async timesheetCosts(council: string, timesheetId: string) {
    const [ts] = await this.tenant.query<any>(council,
      `SELECT t.id, t.week_ending AS "weekEnding", t.status, t.employee_id AS "employeeId",
              e.employee_number AS "employeeNumber", e.first_name || ' ' || e.last_name AS "employeeName",
              pos.grade, pos.step
         FROM property.timesheet t
         JOIN property.employee e ON e.id = t.employee_id
         LEFT JOIN property."position" pos ON pos.id = e.position_id
        WHERE t.id=$1`, [timesheetId]);
    if (!ts) throw new NotFoundException('That timesheet is not there.');
    const entries = await this.tenant.query<any>(council,
      `SELECT en.id, en.work_date AS "workDate", en.start_min AS "startMin", en.end_min AS "endMin",
              en.break_min AS "breakMin", en.is_absent AS "isAbsent", en.note,
              COALESCE((SELECT json_agg(json_build_object(
                          'id', tc.id, 'jobId', tc.job_id, 'jobNumber', j.job_number, 'jobName', j.name,
                          'activityCodeId', tc.activity_code_id, 'activityCode', jc.code,
                          'hours', tc.hours, 'plantId', tc.plant_id, 'plantNumber', p.plant_number,
                          'plantName', p.name, 'plantUnits', tc.plant_units, 'basis', p.charging_basis,
                          'operatorClassification', tc.operator_classification, 'note', tc.note,
                          'labourCosted', tc.labour_journal_id IS NOT NULL,
                          'recovered', (tc.labour_journal_id IS NOT NULL
                                        OR EXISTS (SELECT 1 FROM property.plant_usage u WHERE u.timesheet_cost_id = tc.id)))
                        ORDER BY tc.created_at)
                         FROM property.timesheet_cost tc
                         LEFT JOIN property.job j ON j.id = tc.job_id
                         LEFT JOIN property.job_code jc ON jc.id = tc.activity_code_id
                         LEFT JOIN property.plant p ON p.id = tc.plant_id
                        WHERE tc.timesheet_entry_id = en.id), '[]'::json) AS costs
         FROM property.timesheet_entry en
        WHERE en.timesheet_id = $1 ORDER BY en.work_date, en.start_min`, [timesheetId]);
    /* THE DIFFERENCE IS REPORTED RATHER THAN REFUSED. An operator who worked
       eight hours and ran the grader for six has six plant hours and eight
       labour hours, and a product that insisted the two match would be wrong
       about one of them. What is worth saying is when the COSTED hours do not
       add up to the clocked ones, because that is work nobody has coded. */
    let clocked = 0; let costed = 0;
    for (const en of entries) {
      if (!en.isAbsent && en.startMin != null && en.endMin != null) {
        clocked = round2(clocked + Math.max(0, (num(en.endMin) - num(en.startMin) - num(en.breakMin)) / 60));
      }
      for (const cst of (en.costs || [])) costed = round2(costed + num(cst.hours));
    }
    return {
      ...ts, entries,
      hours: { clocked, costed, difference: round2(clocked - costed) },
    };
  }

  async saveTimesheetCost(council: string, user: string | null, dto: any) {
    if (!dto?.timesheetEntryId) throw new BadRequestException('Which day of the timesheet?');
    const hours = num(dto?.hours);
    const units = num(dto?.plantUnits);
    if (!(hours > 0) && !(units > 0)) {
      throw new BadRequestException('A cost line books either hours or plant use to a job. This one books neither.');
    }
    if (units > 0 && !dto?.plantId) throw new BadRequestException('Which plant item ran for those units?');
    return this.tenant.withUser(council, user, async (c) => {
      /* THE MACHINE'S REQUIRED CLASSIFICATION IS CAPTURED AT THE TIME (F236), so
         a higher-duties calculation stays explainable after the plant record is
         edited. */
      let classification: string | null = dto?.operatorClassification || null;
      if (!classification && dto?.plantId) {
        const [p] = (await c.query<any>(
          `SELECT operator_classification, status, plant_number FROM property.plant WHERE id=$1`, [dto.plantId])).rows;
        if (!p) throw new NotFoundException('That plant item is not there.');
        if (['decommissioned', 'disposed'].includes(p.status)) {
          throw new BadRequestException(
            `${p.plant_number} is ${p.status} and cannot be booked to a job. If it is back in service, `
            + 'reactivate it on the plant record first.');
        }
        classification = p.operator_classification || null;
      }
      if (dto?.id) {
        /* A line a recovery has already been posted from is not edited, because
           the recovery was computed from it. */
        const [posted] = (await c.query<any>(
          `SELECT 1 FROM property.timesheet_cost tc
            WHERE tc.id=$1
              AND (tc.labour_journal_id IS NOT NULL
                   OR EXISTS (SELECT 1 FROM property.plant_usage u
                               WHERE u.timesheet_cost_id = tc.id AND u.state='posted'))`, [dto.id])).rows;
        if (posted) {
          throw new BadRequestException(
            'A plant recovery has already been posted from this line, so changing it would leave the recovery '
            + 'explaining something that is no longer there. Cancel the recovery first.');
        }
        await c.query(
          `UPDATE property.timesheet_cost
              SET job_id=$2, activity_code_id=$3, hours=$4, plant_id=$5, plant_units=$6,
                  operator_classification=$7, note=$8
            WHERE id=$1`,
          [dto.id, dto.jobId || null, dto.activityCodeId || null, round2(hours), dto.plantId || null,
            round2(units), classification, dto.note || null]);
        return { id: dto.id };
      }
      const r = await c.query<any>(
        `INSERT INTO property.timesheet_cost
           (timesheet_entry_id, job_id, activity_code_id, hours, plant_id, plant_units, operator_classification, note, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [dto.timesheetEntryId, dto.jobId || null, dto.activityCodeId || null, round2(hours),
          dto.plantId || null, round2(units), classification, dto.note || null, user]);
      return { id: r.rows[0].id };
    });
  }

  async deleteTimesheetCost(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const [posted] = (await c.query<any>(
        `SELECT 1 FROM property.timesheet_cost tc
          WHERE tc.id=$1
            AND (tc.labour_journal_id IS NOT NULL
                 OR EXISTS (SELECT 1 FROM property.plant_usage u
                             WHERE u.timesheet_cost_id = tc.id AND u.state='posted'))`, [id])).rows;
      if (posted) {
        throw new BadRequestException(
          'A recovery has been posted from this line. Cancel the recovery first: deleting the line would leave a '
          + 'charge on a job with nothing behind it.');
      }
      const r = await c.query(`DELETE FROM property.timesheet_cost WHERE id=$1`, [id]);
      if (!r.rowCount) throw new NotFoundException('That cost line is not there.');
      return { id, deleted: true };
    });
  }

  /**
   * Turn a timesheet's plant lines into recoveries, and its labour lines into
   * job costs (F233, F235).
   *
   * `preview` computes everything and writes nothing, which is the same contract
   * the water billing run follows: the refusals, and what the charge would be,
   * are met before anything is posted.
   *
   * WHAT IS REFUSED, per line, and reported by name rather than failing the run:
   *   * a line with no job: there is nothing to charge it to;
   *   * a machine with no effective rate on the day: nothing is recovered at a
   *     guessed rate;
   *   * a machine that is decommissioned;
   *   * a line already recovered (the unique index also guarantees it).
   */
  async recoverTimesheet(council: string, user: string | null, timesheetId: string, preview = false) {
    const [cfg] = await this.tenant.query<any>(council,
      `SELECT labour_recovery_account_id, labour_oncost_percent FROM property.job_settings WHERE id=1`);
    return this.tenant.withUser(council, user, async (c) => {
      const [ts] = (await c.query<any>(
        `SELECT t.id, t.week_ending, t.status, t.employee_id, e.employee_number,
                pos.grade, pos.step
           FROM property.timesheet t
           JOIN property.employee e ON e.id = t.employee_id
           LEFT JOIN property."position" pos ON pos.id = e.position_id
          WHERE t.id=$1`, [timesheetId])).rows;
      if (!ts) throw new NotFoundException('That timesheet is not there.');
      /* A REJECTED TIMESHEET IS NOT COSTED TO ANYBODY'S JOB. A draft or a
         submitted one is: coding the work is a works officer's job and does not
         wait on payroll's decision, which is the ordinary order of events on a
         Monday morning. A timesheet a manager has REFUSED is a different thing,
         and charging its hours to a road would put a cost on a works report that
         the council has decided it is not paying. */
      if (ts.status === 'rejected') {
        throw new BadRequestException(
          'That timesheet was not approved, so nothing on it is costed to a job. If the hours are right, the '
          + 'timesheet has to be resubmitted and approved first.');
      }

      const lines = (await c.query<any>(
        `SELECT tc.id, tc.job_id, tc.hours, tc.plant_id, tc.plant_units, tc.operator_classification,
                tc.labour_journal_id,
                en.work_date, p.plant_number, p.name AS plant_name, property.plant_basis_on(p.id, en.work_date) AS charging_basis, p.status AS plant_status,
                p.maintenance_job_id, g.recovery_account_id AS group_recovery_account_id,
                j.job_number, j.account_id AS job_account_id, j.cost_centre_id AS job_cost_centre_id,
                EXISTS (SELECT 1 FROM property.plant_usage u WHERE u.timesheet_cost_id = tc.id AND u.state <> 'cancelled') AS already
           FROM property.timesheet_cost tc
           JOIN property.timesheet_entry en ON en.id = tc.timesheet_entry_id
           LEFT JOIN property.plant p ON p.id = tc.plant_id
           LEFT JOIN property.plant_group g ON g.id = p.group_id
           LEFT JOIN property.job j ON j.id = tc.job_id
          WHERE en.timesheet_id = $1
          ORDER BY en.work_date, tc.created_at`, [timesheetId])).rows;

      /* The labour rate is the award rate for the employee's grade and step,
         which is the figure payroll pays them at. A second rate kept in this
         module would be a second answer to "what does an hour of this person
         cost". */
      const [award] = ts.grade && ts.step != null ? (await c.query<any>(
        `SELECT hourly_rate FROM property.pay_rate WHERE grade=$1 AND step=$2 LIMIT 1`, [ts.grade, ts.step])).rows : [null];
      const onCost = 1 + num(cfg?.labour_oncost_percent) / 100;
      const labourRate = award ? round3(num(award.hourly_rate) * onCost) : null;

      const plantRecoveries: any[] = [];
      const labourCosts: any[] = [];
      const skipped: Array<{ what: string; why: string }> = [];

      for (const l of lines) {
        // ---- the plant half ------------------------------------------------
        if (num(l.plant_units) > 0 && l.plant_id) {
          if (l.already) {
            skipped.push({ what: `${l.plant_number} on ${String(l.work_date).slice(0, 10)}`, why: 'a recovery has already been posted from this line' });
          } else if (['decommissioned', 'disposed'].includes(l.plant_status)) {
            skipped.push({ what: `${l.plant_number}`, why: `the machine is ${l.plant_status}, so nothing is charged out for it` });
          } else if (!l.job_id) {
            skipped.push({ what: `${l.plant_number} on ${String(l.work_date).slice(0, 10)}`, why: 'the line names no job, so there is nothing to charge' });
          } else {
            const [rate] = (await c.query<any>(
              `SELECT id, rate_per_unit, standing_per_day, recovery_account_id FROM property.plant_rate
                WHERE plant_id=$1 AND effective_from <= $2::date AND (effective_to IS NULL OR effective_to >= $2::date)
                ORDER BY effective_from DESC LIMIT 1`, [l.plant_id, String(l.work_date).slice(0, 10)])).rows;
            if (!rate) {
              skipped.push({
                what: `${l.plant_number} ${l.plant_name}`,
                why: `no charge-out rate was in effect on ${String(l.work_date).slice(0, 10)}, and nothing is recovered at a guessed rate`,
              });
            } else {
              const recoveryAccount = rate.recovery_account_id || l.group_recovery_account_id || null;
              if (!recoveryAccount) {
                skipped.push({
                  what: `${l.plant_number} ${l.plant_name}`,
                  why: 'neither the rate nor the plant group names the income account the recovery credits',
                });
              } else if (!l.job_account_id) {
                skipped.push({
                  what: `${l.job_number || 'the job'}`,
                  why: 'the job names no expense account, so the recovery has nowhere to debit',
                });
              } else {
                const amount = round2(num(l.plant_units) * num(rate.rate_per_unit) + num(rate.standing_per_day));
                plantRecoveries.push({
                  timesheetCostId: l.id, plantId: l.plant_id, plantNumber: l.plant_number, jobId: l.job_id,
                  jobNumber: l.job_number, usageDate: String(l.work_date).slice(0, 10), units: round2(l.plant_units),
                  basis: l.charging_basis, rateId: rate.id, ratePerUnit: num(rate.rate_per_unit),
                  standingAmount: num(rate.standing_per_day), amount,
                  debitAccountId: l.job_account_id, creditAccountId: recoveryAccount,
                  costCentreId: l.job_cost_centre_id,
                });
              }
            }
          }
        }
        // ---- the labour half -----------------------------------------------
        if (num(l.hours) > 0) {
          /* ALREADY COSTED. The plant half is guarded by plant_usage's unique
             index; labour has no such row, so the line itself carries the
             journal that costed it (migration 0302). Without this, recovering
             one timesheet twice posted the labour again onto the same job and
             both journals looked ordinary. */
          if (l.labour_journal_id) {
            skipped.push({
              what: `${num(l.hours)} hours on ${String(l.work_date).slice(0, 10)}`,
              why: 'the labour on this line has already been costed to a job',
            });
          } else if (!l.job_id) {
            skipped.push({ what: `${num(l.hours)} hours on ${String(l.work_date).slice(0, 10)}`, why: 'the line names no job' });
          } else if (labourRate == null) {
            skipped.push({
              what: `${num(l.hours)} hours on ${String(l.work_date).slice(0, 10)}`,
              why: `no award rate is on file for grade ${ts.grade || '?'} step ${ts.step ?? '?'}, so the hours cannot be costed`,
            });
          } else if (!cfg?.labour_recovery_account_id) {
            skipped.push({
              what: 'labour',
              why: 'the labour recovery account is not set in Job Costing settings, so the cost has nowhere to credit',
            });
          } else if (!l.job_account_id) {
            skipped.push({ what: `${l.job_number || 'the job'}`, why: 'the job names no expense account' });
          } else {
            labourCosts.push({
              timesheetCostId: l.id, jobId: l.job_id, jobNumber: l.job_number,
              workDate: String(l.work_date).slice(0, 10), hours: round2(l.hours), rate: labourRate,
              amount: round2(num(l.hours) * labourRate),
              debitAccountId: l.job_account_id, creditAccountId: cfg.labour_recovery_account_id,
              costCentreId: l.job_cost_centre_id,
            });
          }
        }
      }

      const totals = {
        plant: round2(plantRecoveries.reduce((t, r) => t + r.amount, 0)),
        labour: round2(labourCosts.reduce((t, r) => t + r.amount, 0)),
      };
      if (preview) {
        return {
          preview: true, timesheetId, weekEnding: ts.week_ending, status: ts.status,
          labourRate, onCostPercent: num(cfg?.labour_oncost_percent),
          plantRecoveries, labourCosts, skipped, totals,
        };
      }
      if (!plantRecoveries.length && !labourCosts.length) {
        throw new BadRequestException(
          skipped.length
            ? `Nothing on this timesheet can be costed yet. ${skipped.slice(0, 4).map((s) => `${s.what}: ${s.why}`).join('; ')}.`
            : 'There are no costing lines on this timesheet. Code the day to a job first.');
      }

      const batch = (await c.query<any>(`SELECT meta.next_sequence_value('PLANT_USAGE_BATCH') AS v`)).rows[0].v;
      /* ONE JOURNAL for the whole timesheet, with a line per job and account
         pair on each side. A journal per recovery would be forty lines a week
         per crew and a general ledger nobody can read. */
      const glLines: any[] = [];
      for (const r of plantRecoveries) {
        glLines.push({ accountId: r.debitAccountId, debit: r.amount, credit: 0, jobId: r.jobId, costCentreId: r.costCentreId, narration: `Plant hire ${r.plantNumber}` });
        glLines.push({ accountId: r.creditAccountId, debit: 0, credit: r.amount, narration: `Plant recovery ${r.plantNumber}` });
      }
      for (const l of labourCosts) {
        glLines.push({ accountId: l.debitAccountId, debit: l.amount, credit: 0, jobId: l.jobId, costCentreId: l.costCentreId, narration: `Labour ${ts.employee_number}` });
        glLines.push({ accountId: l.creditAccountId, debit: 0, credit: l.amount, narration: `Labour recovery ${ts.employee_number}` });
      }
      /* TWO JOURNALS, NOT ONE, because the SOURCE is what tells a job report
         whether a cost is plant or labour (see JobCostingService COST_TYPE_SQL),
         and one journal cannot be both. */
      let plantJournal: any = null;
      let labourJournal: any = null;
      if (plantRecoveries.length) {
        plantJournal = await this.finance.postSubledgerJournal(c, user, {
          date: String(ts.week_ending).slice(0, 10),
          narration: `Plant recovery, timesheet ${ts.employee_number} week ending ${String(ts.week_ending).slice(0, 10)}`,
          source: 'plant',
          lines: glLines.filter((l) => /Plant/.test(l.narration)),
        });
      }
      if (labourCosts.length) {
        labourJournal = await this.finance.postSubledgerJournal(c, user, {
          date: String(ts.week_ending).slice(0, 10),
          narration: `Labour, timesheet ${ts.employee_number} week ending ${String(ts.week_ending).slice(0, 10)}`,
          source: 'labour',
          lines: glLines.filter((l) => /Labour/.test(l.narration)),
        });
      }
      for (const r of plantRecoveries) {
        await c.query(
          `INSERT INTO property.plant_usage
             (plant_id, job_id, usage_date, units, basis, rate_id, rate_per_unit, standing_amount, amount,
              timesheet_cost_id, employee_id, state, batch, gl_journal_id, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'posted',$12,$13,$14)`,
          [r.plantId, r.jobId, r.usageDate, r.units, r.basis, r.rateId, r.ratePerUnit, r.standingAmount,
            r.amount, r.timesheetCostId, ts.employee_id, batch, plantJournal.id, user]);
      }
      /* And the labour half's own record of itself. The plant half has
         plant_usage; this is the line saying which journal costed its hours, and
         it is what makes a second run refuse the labour by name instead of
         posting it again. */
      if (labourJournal) {
        for (const l of labourCosts) {
          await c.query(
            `UPDATE property.timesheet_cost SET labour_journal_id=$2 WHERE id=$1`, [l.timesheetCostId, labourJournal.id]);
        }
      }
      return {
        batch, timesheetId, plantJournalNumber: plantJournal?.journalNumber || null,
        labourJournalNumber: labourJournal?.journalNumber || null,
        recoveries: plantRecoveries.length, labourLines: labourCosts.length, totals, skipped,
      };
    });
  }

  /** Record plant use directly, for a machine that ran without a timesheet behind it. */
  async addUsage(council: string, user: string | null, dto: any) {
    if (!dto?.plantId) throw new BadRequestException('Which plant item?');
    if (!dto?.jobId) throw new BadRequestException('Which job is it being charged to?');
    const units = num(dto?.units);
    if (!(units > 0)) throw new BadRequestException('How many hours or kilometres?');
    const date = String(dto?.usageDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
    return this.tenant.withUser(council, user, async (c) => {
      const [p] = (await c.query<any>(
        `SELECT p.id, p.plant_number, property.plant_basis_on(p.id, $2::date) AS charging_basis, p.status FROM property.plant p WHERE p.id=$1`, [dto.plantId, date])).rows;
      if (!p) throw new NotFoundException('That plant item is not there.');
      if (['decommissioned', 'disposed'].includes(p.status)) {
        throw new BadRequestException(`${p.plant_number} is ${p.status}, so nothing is charged out for it.`);
      }
      const [rate] = (await c.query<any>(
        `SELECT id, rate_per_unit, standing_per_day FROM property.plant_rate
          WHERE plant_id=$1 AND effective_from <= $2::date AND (effective_to IS NULL OR effective_to >= $2::date)
          ORDER BY effective_from DESC LIMIT 1`, [dto.plantId, date])).rows;
      if (!rate) {
        throw new BadRequestException(
          `${p.plant_number} had no charge-out rate in effect on ${date}. Set the rate first: nothing is `
          + 'recovered at a guessed rate.');
      }
      const amount = round2(units * num(rate.rate_per_unit) + num(rate.standing_per_day));
      const r = await c.query<any>(
        `INSERT INTO property.plant_usage
           (plant_id, job_id, usage_date, units, basis, rate_id, rate_per_unit, standing_amount, amount,
            employee_id, state, note, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'recorded',$11,$12) RETURNING id`,
        [dto.plantId, dto.jobId, date, round2(units), p.charging_basis, rate.id, num(rate.rate_per_unit),
          num(rate.standing_per_day), amount, dto.employeeId || null, dto.note || null, user]);
      return { id: r.rows[0].id, amount, state: 'recorded' };
    });
  }

  listUsage(council: string, opts: { plantId?: string; jobId?: string; state?: string; from?: string; to?: string } = {}) {
    const params: any[] = [];
    const where: string[] = [];
    if (opts.plantId) { params.push(opts.plantId); where.push(`u.plant_id = $${params.length}`); }
    if (opts.jobId) { params.push(opts.jobId); where.push(`u.job_id = $${params.length}`); }
    if (opts.state) { params.push(opts.state); where.push(`u.state = $${params.length}`); }
    if (opts.from) { params.push(opts.from); where.push(`u.usage_date >= $${params.length}::date`); }
    if (opts.to) { params.push(opts.to); where.push(`u.usage_date <= $${params.length}::date`); }
    return this.tenant.query<any>(council,
      `SELECT u.id, u.usage_date AS "usageDate", u.units, u.basis, u.rate_per_unit AS "ratePerUnit",
              u.standing_amount AS "standingAmount", u.amount, u.state, u.batch,
              p.plant_number AS "plantNumber", p.name AS "plantName",
              j.job_number AS "jobNumber", j.name AS "jobName",
              gj.journal_number AS "journalNumber",
              (SELECT e.first_name || ' ' || e.last_name FROM property.employee e WHERE e.id = u.employee_id) AS operator
         FROM property.plant_usage u
         JOIN property.plant p ON p.id = u.plant_id
         LEFT JOIN property.job j ON j.id = u.job_id
         LEFT JOIN property.gl_journal gj ON gj.id = u.gl_journal_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY u.usage_date DESC, u.created_at DESC LIMIT 500`, params);
  }

  /** Post the recorded (hand-entered) recoveries: one journal for the batch. */
  async postUsage(council: string, user: string | null, dto: any = {}) {
    const ids: string[] = Array.isArray(dto?.ids) ? dto.ids.filter(Boolean) : [];
    return this.tenant.withUser(council, user, async (c) => {
      const rows = (await c.query<any>(
        `SELECT u.id, u.plant_id, u.job_id, u.amount, u.usage_date, p.plant_number, p.status AS plant_status,
                r.recovery_account_id AS rate_recovery_account_id,
                g.recovery_account_id AS group_recovery_account_id,
                j.account_id AS job_account_id, j.cost_centre_id AS job_cost_centre_id, j.job_number
           FROM property.plant_usage u
           JOIN property.plant p ON p.id = u.plant_id
           LEFT JOIN property.plant_rate r ON r.id = u.rate_id
           LEFT JOIN property.plant_group g ON g.id = p.group_id
           LEFT JOIN property.job j ON j.id = u.job_id
          WHERE u.state = 'recorded' ${ids.length ? 'AND u.id = ANY($1::uuid[])' : ''}
          ORDER BY u.usage_date`, ids.length ? [ids] : [])).rows;
      if (!rows.length) throw new BadRequestException('There are no recorded recoveries waiting to be posted.');
      const skipped: Array<{ what: string; why: string }> = [];
      const postable = rows.filter((r) => {
        const credit = r.rate_recovery_account_id || r.group_recovery_account_id;
        if (['decommissioned', 'disposed'].includes(r.plant_status)) {
          skipped.push({ what: r.plant_number, why: `the machine is ${r.plant_status}` }); return false;
        }
        if (!credit) { skipped.push({ what: r.plant_number, why: 'no income account on the rate or the plant group' }); return false; }
        if (!r.job_account_id) { skipped.push({ what: r.job_number || 'the job', why: 'the job names no expense account' }); return false; }
        return true;
      });
      if (!postable.length) {
        throw new BadRequestException(`None of these can be posted. ${skipped.map((s) => `${s.what}: ${s.why}`).join('; ')}.`);
      }
      const batch = (await c.query<any>(`SELECT meta.next_sequence_value('PLANT_USAGE_BATCH') AS v`)).rows[0].v;
      const glLines: any[] = [];
      for (const r of postable) {
        const credit = r.rate_recovery_account_id || r.group_recovery_account_id;
        glLines.push({ accountId: r.job_account_id, debit: round2(r.amount), credit: 0, jobId: r.job_id, costCentreId: r.job_cost_centre_id, narration: `Plant hire ${r.plant_number}` });
        glLines.push({ accountId: credit, debit: 0, credit: round2(r.amount), narration: `Plant recovery ${r.plant_number}` });
      }
      const jr = await this.finance.postSubledgerJournal(c, user, {
        date: dto?.date || new Date().toISOString().slice(0, 10),
        narration: `Plant recovery batch ${batch}`,
        source: 'plant',
        lines: glLines,
      });
      for (const r of postable) {
        await c.query(
          `UPDATE property.plant_usage SET state='posted', batch=$2, gl_journal_id=$3 WHERE id=$1`,
          [r.id, batch, jr.id]);
      }
      return {
        batch, journalNumber: jr.journalNumber, posted: postable.length,
        amount: round2(postable.reduce((t, r) => t + num(r.amount), 0)), skipped,
      };
    });
  }

  /** Cancel a recovery, reversing its journal if it was posted. */
  async cancelUsage(council: string, user: string | null, id: string, dto: any = {}) {
    const reason = String(dto?.reason || '').trim();
    if (!reason) throw new BadRequestException('A cancelled recovery needs a reason.');
    return this.tenant.withUser(council, user, async (c) => {
      const [u] = (await c.query<any>(
        `SELECT id, state, gl_journal_id, amount FROM property.plant_usage WHERE id=$1`, [id])).rows;
      if (!u) throw new NotFoundException('That recovery is not there.');
      if (u.state === 'cancelled') throw new BadRequestException('That recovery is already cancelled.');
      let reversal: any = null;
      if (u.state === 'posted' && u.gl_journal_id) {
        /* REVERSED RATHER THAN DELETED. The recovery charged a job and credited
           an income account, and both have to be taken back the way the ledger
           takes anything back. The reversal carries the job on its lines, so the
           job's cost comes down too (see FinanceService.reverseJournalBody). */
        reversal = await this.finance.reverseJournalOn(c, user, u.gl_journal_id);
      }
      await c.query(
        `UPDATE property.plant_usage SET state='cancelled', note = COALESCE(note || ' | ','') || $2 WHERE id=$1`,
        [id, `Cancelled: ${reason}`]);
      return { id, cancelled: true, reversalJournal: reversal?.journalNumber || null };
    });
  }

  /* =========================================================================
   * 6. FUEL AND THE FUEL TAX CREDIT (F240 to F242)
   * ===================================================================== */

  async addFuel(council: string, user: string | null, dto: any) {
    if (!dto?.plantId) throw new BadRequestException('Which plant item?');
    const litres = num(dto?.litres);
    if (!(litres > 0)) throw new BadRequestException('How many litres?');
    const date = String(dto?.issueDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
    return this.tenant.withUser(council, user, async (c) => {
      const [p] = (await c.query<any>(
        `SELECT id, plant_number, fuel_type, ftc_code_id, status FROM property.plant WHERE id=$1`, [dto.plantId])).rows;
      if (!p) throw new NotFoundException('That plant item is not there.');
      if (p.status === 'disposed') {
        throw new BadRequestException(`${p.plant_number} has been disposed of. Fuel cannot be issued to it.`);
      }
      const r = await c.query<any>(
        `INSERT INTO property.plant_fuel
           (plant_id, issue_date, litres, fuel_type, cost_amount, source, docket_ref, meter_reading,
            ftc_code_id, ap_invoice_id, note, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [dto.plantId, date, round3(litres), dto.fuelType || p.fuel_type || null, round2(dto.costAmount),
          ['bowser', 'card', 'supplier', 'stores', 'transfer'].includes(dto?.source) ? dto.source : 'bowser',
          dto.docketRef || null, dto.meterReading ?? null,
          /* The eligibility that applied to THIS issue, captured now: a
             machine's code can change and a claim already lodged has to stay
             explainable. */
          dto.ftcCodeId || p.ftc_code_id || null, dto.apInvoiceId || null, dto.note || null, user]);
      /* A fill is also a meter reading, which is the cheapest reading a council
         ever collects: somebody is standing at the machine writing a number down
         anyway. Recorded through the same path so the backwards-reading refusal
         applies, and swallowed if it is refused, because a wrong odometer on a
         fuel docket must not lose the litres. */
      if (dto?.meterReading != null && Number.isFinite(Number(dto.meterReading))) {
        try {
          await c.query(
            `INSERT INTO property.plant_meter_reading (plant_id, reading_date, reading, source, note, created_by)
             VALUES ($1,$2,$3,'fuel',$4,$5)
             ON CONFLICT (plant_id, reading_date) DO NOTHING`,
            [dto.plantId, date, round3(dto.meterReading), `From fuel docket ${dto.docketRef || ''}`.trim(), user]);
        } catch { /* the litres are the point of this call */ }
      }
      return { id: r.rows[0].id };
    });
  }

  listFuel(council: string, opts: { plantId?: string; from?: string; to?: string } = {}) {
    const params: any[] = [];
    const where: string[] = [];
    if (opts.plantId) { params.push(opts.plantId); where.push(`f.plant_id = $${params.length}`); }
    if (opts.from) { params.push(opts.from); where.push(`f.issue_date >= $${params.length}::date`); }
    if (opts.to) { params.push(opts.to); where.push(`f.issue_date <= $${params.length}::date`); }
    return this.tenant.query<any>(council,
      `SELECT f.id, f.issue_date AS "issueDate", f.litres, f.fuel_type AS "fuelType",
              f.cost_amount AS "costAmount", f.source, f.docket_ref AS "docketRef",
              f.meter_reading AS "meterReading", p.plant_number AS "plantNumber", p.name AS "plantName",
              fc.code AS "ftcCode", fc.is_eligible AS "ftcEligible"
         FROM property.plant_fuel f
         JOIN property.plant p ON p.id = f.plant_id
         LEFT JOIN property.plant_ftc_code fc ON fc.id = f.ftc_code_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY f.issue_date DESC, f.created_at DESC LIMIT 500`, params);
  }

  /**
   * THE FUEL TAX CREDIT ENTITLEMENT FOR A PERIOD (F241).
   *
   * Litres by machine by eligibility code, each at the rate that applied on the
   * day it was issued, which is the whole reason the rate is effective-dated: a
   * quarter that straddles a rate change is claimed at both rates, and that is
   * the ordinary case every February and August rather than an exception.
   *
   * An ISSUE WITH NO CODE IS REPORTED RATHER THAN DROPPED, and an eligible code
   * with no rate on the day is reported too. Requirement N54 asks for 100%
   * accuracy on this, and the only way a figure is accurate is if what it cannot
   * account for is named instead of silently excluded.
   */
  async ftcPreview(council: string, opts: { from: string; to: string }) {
    const from = String(opts.from || '').slice(0, 10);
    const to = String(opts.to || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
      throw new BadRequestException('A fuel tax credit claim needs the period it covers, from and to.');
    }
    if (to < from) throw new BadRequestException('The period ends before it starts.');
    const rows = await this.tenant.query<any>(council,
      `SELECT f.id, f.issue_date AS "issueDate", f.litres, p.plant_number AS "plantNumber", p.name AS "plantName",
              fc.id AS "ftcCodeId", fc.code AS "ftcCode", fc.name AS "ftcName", fc.is_eligible AS "isEligible",
              (SELECT r.cents_per_litre FROM property.plant_ftc_rate r
                WHERE r.ftc_code_id = fc.id AND r.effective_from <= f.issue_date
                  AND (r.effective_to IS NULL OR r.effective_to >= f.issue_date)
                ORDER BY r.effective_from DESC LIMIT 1) AS "centsPerLitre"
         FROM property.plant_fuel f
         JOIN property.plant p ON p.id = f.plant_id
         LEFT JOIN property.plant_ftc_code fc ON fc.id = f.ftc_code_id
        WHERE f.issue_date BETWEEN $1::date AND $2::date
        ORDER BY p.plant_number, f.issue_date`, [from, to]);
    const byPlant = new Map<string, any>();
    let totalLitres = 0; let eligibleLitres = 0; let claim = 0;
    const unclassified: any[] = [];
    const noRate: any[] = [];
    for (const r of rows) {
      totalLitres = round3(totalLitres + num(r.litres));
      if (!r.ftcCodeId) { unclassified.push(r); continue; }
      if (!r.isEligible) continue;
      if (r.centsPerLitre == null) { noRate.push(r); continue; }
      eligibleLitres = round3(eligibleLitres + num(r.litres));
      const amount = round2((num(r.litres) * num(r.centsPerLitre)) / 100);
      claim = round2(claim + amount);
      const key = `${r.plantNumber}|${r.ftcCode}|${r.centsPerLitre}`;
      const at = byPlant.get(key);
      byPlant.set(key, {
        plantNumber: r.plantNumber, plantName: r.plantName, ftcCode: r.ftcCode, ftcName: r.ftcName,
        centsPerLitre: num(r.centsPerLitre),
        litres: round3((at?.litres || 0) + num(r.litres)),
        amount: round2((at?.amount || 0) + amount),
        issues: (at?.issues || 0) + 1,
      });
    }
    return {
      periodFrom: from, periodTo: to,
      lines: [...byPlant.values()].sort((a, b) => a.plantNumber.localeCompare(b.plantNumber)),
      totalLitres, eligibleLitres, claimAmount: claim,
      /* NAMED, NOT DROPPED. These are the two things that make a claim wrong,
         and both are a council's own setup rather than a defect. */
      unclassified: unclassified.map((u) => ({ plantNumber: u.plantNumber, issueDate: u.issueDate, litres: num(u.litres) })),
      unclassifiedLitres: round3(unclassified.reduce((t, u) => t + num(u.litres), 0)),
      withoutRate: noRate.map((u) => ({ plantNumber: u.plantNumber, ftcCode: u.ftcCode, issueDate: u.issueDate, litres: num(u.litres) })),
      withoutRateLitres: round3(noRate.reduce((t, u) => t + num(u.litres), 0)),
    };
  }

  /** Lock the claim as lodged, with its working kept (F242). */
  async saveFtcClaim(council: string, user: string | null, dto: any) {
    const pre = await this.ftcPreview(council, { from: dto?.periodFrom, to: dto?.periodTo });
    return this.tenant.withUser(council, user, async (c) => {
      const [dup] = (await c.query<any>(
        `SELECT id FROM property.plant_ftc_claim
          WHERE state <> 'cancelled' AND period_from=$1::date AND period_to=$2::date
            AND ($3::uuid IS NULL OR id <> $3)`, [pre.periodFrom, pre.periodTo, dto?.id || null])).rows;
      if (dup) throw new BadRequestException('A claim already covers that period.');
      if (dto?.id) {
        const [ex] = (await c.query<any>(`SELECT state FROM property.plant_ftc_claim WHERE id=$1`, [dto.id])).rows;
        if (!ex) throw new NotFoundException('That claim is not there.');
        if (ex.state !== 'draft') throw new BadRequestException('A lodged claim is what went on the business activity statement and is not edited.');
        await c.query(
          `UPDATE property.plant_ftc_claim
              SET period_from=$2, period_to=$3, total_litres=$4, eligible_litres=$5, claim_amount=$6,
                  detail=$7, note=$8
            WHERE id=$1`,
          [dto.id, pre.periodFrom, pre.periodTo, pre.totalLitres, pre.eligibleLitres, pre.claimAmount,
            JSON.stringify(pre.lines), dto.note || null]);
        return { id: dto.id, ...pre };
      }
      const r = await c.query<any>(
        `INSERT INTO property.plant_ftc_claim
           (period_from, period_to, state, total_litres, eligible_litres, claim_amount, detail, note, created_by)
         VALUES ($1,$2,'draft',$3,$4,$5,$6,$7,$8) RETURNING id`,
        [pre.periodFrom, pre.periodTo, pre.totalLitres, pre.eligibleLitres, pre.claimAmount,
          JSON.stringify(pre.lines), dto?.note || null, user]);
      return { id: r.rows[0].id, ...pre };
    });
  }

  async lodgeFtcClaim(council: string, user: string | null, id: string, dto: any = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const [cl] = (await c.query<any>(`SELECT id, state, claim_amount FROM property.plant_ftc_claim WHERE id=$1`, [id])).rows;
      if (!cl) throw new NotFoundException('That claim is not there.');
      if (cl.state !== 'draft') throw new BadRequestException('That claim has already been lodged.');
      if (round2(cl.claim_amount) <= 0) throw new BadRequestException('There is nothing to claim for that period.');
      await c.query(
        `UPDATE property.plant_ftc_claim
            SET state='lodged', lodged_at=now(), lodged_by=$2, bas_reference=$3 WHERE id=$1`,
        [id, user, dto?.basReference || null]);
      return { id, lodged: true };
    });
  }

  listFtcClaims(council: string) {
    return this.tenant.query<any>(council,
      `SELECT c.id, c.period_from AS "periodFrom", c.period_to AS "periodTo", c.state,
              c.total_litres AS "totalLitres", c.eligible_litres AS "eligibleLitres",
              c.claim_amount AS "claimAmount", c.lodged_at AS "lodgedAt", c.bas_reference AS "basReference",
              (SELECT u.display_name FROM platform.app_user u WHERE u.id = c.lodged_by) AS "lodgedBy"
         FROM property.plant_ftc_claim c ORDER BY c.period_to DESC LIMIT 100`);
  }

  /** The claim as a CSV, for the file a council keeps with its business activity statement. */
  async ftcClaimCsv(council: string, id: string): Promise<string> {
    const [cl] = await this.tenant.query<any>(council,
      `SELECT period_from AS "periodFrom", period_to AS "periodTo", state, total_litres AS "totalLitres",
              eligible_litres AS "eligibleLitres", claim_amount AS "claimAmount", detail,
              bas_reference AS "basReference"
         FROM property.plant_ftc_claim WHERE id=$1`, [id]);
    if (!cl) throw new NotFoundException('That claim is not there.');
    const rows = [['Plant', 'Description', 'Eligibility code', 'Code name', 'Litres', 'Cents per litre', 'Credit']
      .map(csvCell).join(',')];
    for (const l of (cl.detail || [])) {
      rows.push([l.plantNumber, l.plantName, l.ftcCode, l.ftcName, l.litres, l.centsPerLitre, l.amount]
        .map(csvCell).join(','));
    }
    rows.push(['', '', '', 'Total litres', cl.totalLitres, '', ''].map(csvCell).join(','));
    rows.push(['', '', '', 'Eligible litres', cl.eligibleLitres, '', ''].map(csvCell).join(','));
    rows.push(['', '', '', 'Credit claimed', '', '', cl.claimAmount].map(csvCell).join(','));
    return rows.join('\n') + '\n';
  }

  /* =========================================================================
   * 7. THE LIFETIME REPORT (F238)
   * ===================================================================== */

  /**
   * Recovery against cost, lifetime and for a period.
   *
   * The two figures come from two places on purpose, and the header of this file
   * says why: COST is the general ledger on the machine's maintenance job, and
   * RECOVERY is the plant_usage register. Fuel appears as litres here and as
   * money in the ledger, once, so nothing is counted twice.
   */
  async lifetime(council: string, plantId: string, opts: { from?: string; to?: string } = {}) {
    const [r] = await this.tenant.query<any>(council,
      `WITH RECURSIVE tree AS (
         SELECT j.id, j.parent_id, 0 AS depth FROM property.job j
          WHERE j.id = (SELECT maintenance_job_id FROM property.plant WHERE id = $1)
         UNION ALL
         SELECT ch.id, ch.parent_id, t.depth + 1 FROM property.job ch JOIN tree t ON ch.parent_id = t.id WHERE t.depth < 10
       )
       SELECT
         (SELECT COALESCE(sum(e.debit - e.credit),0) FROM property.gl_entry e
            JOIN property.gl_journal gj ON gj.id = e.journal_id
           WHERE e.job_id IN (SELECT id FROM tree) AND gj.status <> 'draft') AS "lifetimeCost",
         (SELECT COALESCE(sum(e.debit - e.credit),0) FROM property.gl_entry e
            JOIN property.gl_journal gj ON gj.id = e.journal_id
           WHERE e.job_id IN (SELECT id FROM tree) AND gj.status <> 'draft'
             AND ($2::date IS NULL OR gj.journal_date >= $2::date)
             AND ($3::date IS NULL OR gj.journal_date <= $3::date)) AS "periodCost",
         (SELECT COALESCE(sum(u.amount),0) FROM property.plant_usage u
           WHERE u.plant_id = $1 AND u.state = 'posted') AS "lifetimeRecovery",
         (SELECT COALESCE(sum(u.amount),0) FROM property.plant_usage u
           WHERE u.plant_id = $1 AND u.state = 'posted'
             AND ($2::date IS NULL OR u.usage_date >= $2::date)
             AND ($3::date IS NULL OR u.usage_date <= $3::date)) AS "periodRecovery",
         (SELECT COALESCE(sum(u.units),0) FROM property.plant_usage u
           WHERE u.plant_id = $1 AND u.state = 'posted') AS "lifetimeUnits",
         (SELECT COALESCE(sum(f.litres),0) FROM property.plant_fuel f WHERE f.plant_id = $1) AS "lifetimeLitres",
         (SELECT COALESCE(sum(f.litres),0) FROM property.plant_fuel f WHERE f.plant_id = $1
            AND ($2::date IS NULL OR f.issue_date >= $2::date)
            AND ($3::date IS NULL OR f.issue_date <= $3::date)) AS "periodLitres"`,
      [plantId, opts.from || null, opts.to || null]);
    const lifetimeCost = round2(r?.lifetimeCost);
    const lifetimeRecovery = round2(r?.lifetimeRecovery);
    const units = round2(r?.lifetimeUnits);
    const litres = round3(r?.lifetimeLitres);
    return {
      lifetimeCost, lifetimeRecovery, lifetimeUnits: units, lifetimeLitres: litres,
      lifetimeNet: round2(lifetimeRecovery - lifetimeCost),
      periodCost: round2(r?.periodCost), periodRecovery: round2(r?.periodRecovery),
      periodLitres: round3(r?.periodLitres),
      /* The two figures a plant officer actually argues about: what an hour of
         this machine costs the council, and what it is charged out at. */
      costPerUnit: units > 0 ? round2(lifetimeCost / units) : null,
      recoveryPerUnit: units > 0 ? round2(lifetimeRecovery / units) : null,
      litresPerUnit: units > 0 && litres > 0 ? round3(litres / units) : null,
    };
  }

  /**
   * WP10.20: THE TRANSACTIONS BEHIND A MACHINE'S FIGURES. Every ledger line on
   * its maintenance job and the jobs under it (the cost), every posted usage
   * line (the recovery) and every fuel issue, for a period, so a figure on the
   * performance or lifetime report can be followed to what made it.
   */
  async transactions(council: string, plantId: string, opts: { from?: string; to?: string; kind?: string } = {}) {
    const [p] = await this.tenant.query<any>(council, `SELECT id, plant_number AS "plantNumber", name FROM property.plant WHERE id=$1`, [plantId]);
    if (!p) throw new NotFoundException('That machine is not on the register.');
    const from = opts.from || null, to = opts.to || null;
    const cost = opts.kind && opts.kind !== 'cost' ? [] : await this.tenant.query<any>(council,
      `WITH RECURSIVE tree AS (
         SELECT j.id, j.parent_id, 0 AS depth FROM property.job j WHERE j.id = (SELECT maintenance_job_id FROM property.plant WHERE id = $1)
         UNION ALL SELECT ch.id, ch.parent_id, t.depth + 1 FROM property.job ch JOIN tree t ON ch.parent_id = t.id WHERE t.depth < 10)
       SELECT e.id, gj.journal_date::text AS date, gj.journal_number AS reference, gj.source, COALESCE(e.narration, gj.narration) AS description,
              a.code AS account, jb.job_number AS job, (e.debit - e.credit) AS amount
         FROM property.gl_entry e JOIN property.gl_journal gj ON gj.id = e.journal_id
         LEFT JOIN property.gl_account a ON a.id = e.account_id LEFT JOIN property.job jb ON jb.id = e.job_id
        WHERE e.job_id IN (SELECT id FROM tree) AND gj.status <> 'draft'
          AND ($2::date IS NULL OR gj.journal_date >= $2::date) AND ($3::date IS NULL OR gj.journal_date <= $3::date)
        ORDER BY gj.journal_date, gj.journal_number LIMIT 2000`, [plantId, from, to]);
    const recovery = opts.kind && opts.kind !== 'recovery' ? [] : await this.tenant.query<any>(council,
      `SELECT u.id, u.usage_date::text AS date, u.units, u.basis, u.rate_per_unit AS rate, u.amount, jb.job_number AS job, gj.journal_number AS reference,
              (e.first_name || ' ' || e.last_name) AS employee
         FROM property.plant_usage u LEFT JOIN property.job jb ON jb.id = u.job_id LEFT JOIN property.gl_journal gj ON gj.id = u.gl_journal_id LEFT JOIN property.employee e ON e.id = u.employee_id
        WHERE u.plant_id = $1 AND u.state = 'posted' AND ($2::date IS NULL OR u.usage_date >= $2::date) AND ($3::date IS NULL OR u.usage_date <= $3::date)
        ORDER BY u.usage_date LIMIT 2000`, [plantId, from, to]);
    const fuel = opts.kind && opts.kind !== 'fuel' ? [] : await this.tenant.query<any>(council,
      `SELECT f.id, f.issue_date::text AS date, f.litres FROM property.plant_fuel f
        WHERE f.plant_id = $1 AND ($2::date IS NULL OR f.issue_date >= $2::date) AND ($3::date IS NULL OR f.issue_date <= $3::date) ORDER BY f.issue_date LIMIT 2000`, [plantId, from, to]);
    const sum = (rows: any[], k: string) => round2(rows.reduce((t, r) => t + Number(r[k] || 0), 0));
    return {
      plant: p, from, to,
      cost: cost.map((r: any) => ({ ...r, amount: round2(r.amount) })), costTotal: sum(cost, 'amount'),
      recovery: recovery.map((r: any) => ({ ...r, units: Number(r.units), rate: Number(r.rate), amount: round2(r.amount) })), recoveryTotal: sum(recovery, 'amount'),
      fuel: fuel.map((r: any) => ({ ...r, litres: round3(r.litres) })), litresTotal: round3(fuel.reduce((t: number, r: any) => t + Number(r.litres || 0), 0)),
    };
  }

  /** The same comparison across the fleet, which is where a council looks first. */
  async fleetPerformance(council: string, opts: { from?: string; to?: string; groupId?: string } = {}) {
    const rows = await this.tenant.query<any>(council,
      `SELECT p.id, p.plant_number AS "plantNumber", p.name, p.charging_basis AS "basis", p.status,
              g.name AS "groupName",
              COALESCE((SELECT sum(e.debit - e.credit) FROM property.gl_entry e
                          JOIN property.gl_journal gj ON gj.id = e.journal_id
                         WHERE e.job_id = p.maintenance_job_id AND gj.status <> 'draft'
                           AND ($1::date IS NULL OR gj.journal_date >= $1::date)
                           AND ($2::date IS NULL OR gj.journal_date <= $2::date)), 0) AS cost,
              COALESCE((SELECT sum(u.amount) FROM property.plant_usage u
                         WHERE u.plant_id = p.id AND u.state='posted'
                           AND ($1::date IS NULL OR u.usage_date >= $1::date)
                           AND ($2::date IS NULL OR u.usage_date <= $2::date)), 0) AS recovery,
              COALESCE((SELECT sum(u.units) FROM property.plant_usage u
                         WHERE u.plant_id = p.id AND u.state='posted'
                           AND ($1::date IS NULL OR u.usage_date >= $1::date)
                           AND ($2::date IS NULL OR u.usage_date <= $2::date)), 0) AS units,
              COALESCE((SELECT sum(f.litres) FROM property.plant_fuel f
                         WHERE f.plant_id = p.id
                           AND ($1::date IS NULL OR f.issue_date >= $1::date)
                           AND ($2::date IS NULL OR f.issue_date <= $2::date)), 0) AS litres
         FROM property.plant p
         LEFT JOIN property.plant_group g ON g.id = p.group_id
        WHERE p.status <> 'disposed' AND ($3::uuid IS NULL OR p.group_id = $3)
        ORDER BY p.plant_number LIMIT ${PLANT_CAP}`,
      [opts.from || null, opts.to || null, opts.groupId || null]);
    return rows.map((r) => {
      const cost = round2(r.cost); const recovery = round2(r.recovery); const units = round2(r.units);
      return {
        ...r, cost, recovery, units, litres: round3(r.litres),
        net: round2(recovery - cost),
        recoveryRate: cost > 0 ? round2((recovery / cost) * 100) : null,
        costPerUnit: units > 0 ? round2(cost / units) : null,
        litresPerUnit: units > 0 && num(r.litres) > 0 ? round3(num(r.litres) / units) : null,
      };
    });
  }

  /* =========================================================================
   * 8. DECOMMISSIONING AND DISPOSAL (F243 to F248)
   * ===================================================================== */

  /** Start the decommissioning: the machine stops being charged out, and the checklist appears. */
  async startDecommission(council: string, user: string | null, plantId: string, dto: any = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const [p] = (await c.query<any>(`SELECT id, plant_number, status FROM property.plant WHERE id=$1`, [plantId])).rows;
      if (!p) throw new NotFoundException('That plant item is not there.');
      if (p.status === 'disposed') throw new BadRequestException(`${p.plant_number} has already been disposed of.`);
      const [s] = (await c.query<any>(`SELECT decommission_checklist FROM property.plant_settings WHERE id=1`)).rows;
      const tasks: string[] = Array.isArray(dto?.tasks) && dto.tasks.length
        ? dto.tasks.map((t: any) => String(t).slice(0, 300))
        : (s?.decommission_checklist || []);
      await c.query(
        `UPDATE property.plant
            SET status='decommissioned', decommissioned_date=$2, updated_by=$3 WHERE id=$1`,
        [plantId, dto?.decommissionedDate || new Date().toISOString().slice(0, 10), user]);
      /* The checklist is created ONCE. Starting it again on a machine that has
         one would duplicate every line and lose which ones were done. */
      const [{ n }] = (await c.query<any>(
        `SELECT count(*)::int AS n FROM property.plant_decommission_task WHERE plant_id=$1`, [plantId])).rows;
      let created = 0;
      if (!num(n)) {
        let seq = 0;
        for (const t of tasks) {
          seq++;
          await c.query(
            `INSERT INTO property.plant_decommission_task (plant_id, seq, task) VALUES ($1,$2,$3)`,
            [plantId, seq, t]);
          created++;
        }
      }
      /* Any recovery still sitting unposted against it is cancelled rather than
         left: the machine is off the road, and an unposted charge for it would
         either be posted later by mistake or sit on a list for ever. */
      const cancelled = await c.query(
        `UPDATE property.plant_usage SET state='cancelled',
                note = COALESCE(note || ' | ','') || 'Cancelled: the plant item was decommissioned.'
          WHERE plant_id=$1 AND state='recorded'`, [plantId]);
      return { id: plantId, status: 'decommissioned', tasksCreated: created, unpostedCancelled: cancelled.rowCount || 0 };
    });
  }

  /** Reactivate a decommissioned machine (F244). */
  async reactivate(council: string, user: string | null, plantId: string, dto: any = {}) {
    const reason = String(dto?.reason || '').trim();
    if (!reason) throw new BadRequestException('Why is it coming back into service? A machine that went off the road and came back needs the reason on the record.');
    return this.tenant.withUser(council, user, async (c) => {
      const [p] = (await c.query<any>(`SELECT id, plant_number, status FROM property.plant WHERE id=$1`, [plantId])).rows;
      if (!p) throw new NotFoundException('That plant item is not there.');
      if (p.status === 'disposed') {
        throw new BadRequestException(
          `${p.plant_number} has been disposed of and cannot be reactivated. A machine the council no longer `
          + 'owns is a new plant record if it somehow comes back.');
      }
      if (p.status !== 'decommissioned') throw new BadRequestException(`${p.plant_number} is ${p.status}, not decommissioned.`);
      await c.query(
        `UPDATE property.plant
            SET status='active', decommissioned_date=NULL,
                notes = COALESCE(notes || E'\\n','') || $2, updated_by=$3
          WHERE id=$1`,
        [plantId, `Reactivated ${new Date().toISOString().slice(0, 10)}: ${reason}`, user]);
      return { id: plantId, status: 'active' };
    });
  }

  async completeTask(council: string, user: string | null, taskId: string, dto: any = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `UPDATE property.plant_decommission_task
            SET is_done=$2, done_at = CASE WHEN $2 THEN now() ELSE NULL END,
                done_by = CASE WHEN $2 THEN $3::uuid ELSE NULL END,
                note = COALESCE($4, note)
          WHERE id=$1`, [taskId, dto?.isDone !== false, user, dto?.note || null]);
      if (!r.rowCount) throw new NotFoundException('That task is not there.');
      return { id: taskId, isDone: dto?.isDone !== false };
    });
  }

  /**
   * Record the disposal (F248), and hand off to the asset register.
   *
   * The hand-off is a STATE on the disposal row rather than an assumption that
   * somebody did it, and where the machine has a fixed asset behind it the state
   * starts as `pending`. On hired plant and on a machine with no asset it starts
   * as `not_applicable`, which is a different thing from "nobody has done it
   * yet" and is exactly the distinction a finance officer working a list needs.
   */
  async recordDisposal(council: string, user: string | null, plantId: string, dto: any) {
    const method = String(dto?.method || '').trim();
    const allowed = ['auction', 'tender', 'trade_in', 'private_sale', 'scrap', 'transfer', 'written_off'];
    if (!allowed.includes(method)) throw new BadRequestException(`How was it disposed of? One of: ${allowed.join(', ')}.`);
    const date = String(dto?.disposalDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
    const price = round2(dto?.salePrice);
    if (price < 0) throw new BadRequestException('A sale price cannot be negative.');
    if (price > 0 && ['scrap', 'written_off'].includes(method) && !String(dto?.note || '').trim()) {
      throw new BadRequestException(
        'A machine recorded as scrapped or written off with money against it needs a note explaining the '
        + 'proceeds, because the two statements disagree on the face of it.');
    }
    return this.tenant.withUser(council, user, async (c) => {
      const [p] = (await c.query<any>(
        `SELECT id, plant_number, status, asset_id, is_hired FROM property.plant WHERE id=$1`, [plantId])).rows;
      if (!p) throw new NotFoundException('That plant item is not there.');
      if (p.status === 'disposed') throw new BadRequestException(`${p.plant_number} has already been disposed of.`);
      const outstanding = (await c.query<any>(
        `SELECT count(*)::int AS n FROM property.plant_decommission_task WHERE plant_id=$1 AND NOT is_done`, [plantId])).rows[0];
      const r = await c.query<any>(
        `INSERT INTO property.plant_disposal
           (plant_id, method, disposal_date, sale_price, purchaser, reference, asset_action, note, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [plantId, method, date, price, dto.purchaser || null, dto.reference || null,
          p.asset_id ? 'pending' : 'not_applicable', dto.note || null, user]);
      await c.query(
        `UPDATE property.plant SET status='disposed', decommissioned_date = COALESCE(decommissioned_date, $2),
                updated_by=$3 WHERE id=$1`,
        [plantId, date, user]);
      /* Everything that would otherwise keep running on a machine the council no
         longer owns: the service regimes, and any unposted recovery. */
      await c.query(`UPDATE property.plant_service_regime SET is_active=false WHERE plant_id=$1`, [plantId]);
      await c.query(
        `UPDATE property.plant_usage SET state='cancelled',
                note = COALESCE(note || ' | ','') || 'Cancelled: the plant item was disposed of.'
          WHERE plant_id=$1 AND state='recorded'`, [plantId]);
      return {
        id: r.rows[0].id, plantId, status: 'disposed',
        assetAction: p.asset_id ? 'pending' : 'not_applicable',
        assetId: p.asset_id,
        /* Said rather than enforced: a council that has sold a machine before
           the plates came off should record the sale, not be refused. The
           outstanding tasks stay on the record and on this answer. */
        outstandingTasks: num(outstanding?.n),
      };
    });
  }

  /** Mark the fixed asset register side of a disposal as done (F248). */
  async markAssetActioned(council: string, user: string | null, disposalId: string, dto: any = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const [d] = (await c.query<any>(
        `SELECT d.id, d.asset_action, p.asset_id, p.plant_number
           FROM property.plant_disposal d JOIN property.plant p ON p.id = d.plant_id WHERE d.id=$1`, [disposalId])).rows;
      if (!d) throw new NotFoundException('That disposal is not there.');
      if (d.asset_action === 'done') throw new BadRequestException('That has already been marked done.');
      if (!d.asset_id) {
        throw new BadRequestException(
          `${d.plant_number} has no fixed asset behind it, so there is nothing for the asset register to do. `
          + 'That is what "not applicable" on the disposal means.');
      }
      /* WHAT THIS DOES NOT DO is dispose of the asset itself. The asset module
         owns that: it posts the gain or loss on disposal, writes the ledger
         entries and keeps Special Schedule 7 right, and doing it from here would
         be a second implementation of a journal that already exists. This marks
         the hand-off complete, and the asset screen is where the disposal is
         actually recorded. */
      await c.query(
        `UPDATE property.plant_disposal
            SET asset_action='done', asset_actioned_at=now(), asset_actioned_by=$2,
                note = COALESCE(note || ' | ','') || $3
          WHERE id=$1`,
        [disposalId, user, `Asset register updated${dto?.note ? `: ${dto.note}` : ''}`]);
      return { id: disposalId, assetAction: 'done', assetId: d.asset_id };
    });
  }

  /** What is waiting on the asset register (F248), which is a finance officer's list. */
  pendingAssetActions(council: string) {
    return this.tenant.query<any>(council,
      `SELECT d.id, d.disposal_date AS "disposalDate", d.method, d.sale_price AS "salePrice",
              p.plant_number AS "plantNumber", p.name AS "plantName",
              a.asset_number AS "assetNumber", a.name AS "assetName", a.status AS "assetStatus",
              (a.acquisition_cost - a.accumulated_depreciation - a.impairment_total) AS "writtenDownValue"
         FROM property.plant_disposal d
         JOIN property.plant p ON p.id = d.plant_id
         LEFT JOIN property.asset a ON a.id = p.asset_id
        WHERE d.asset_action = 'pending'
        ORDER BY d.disposal_date`);
  }

  /* =========================================================================
   * 9. SETTINGS AND THE DASHBOARD
   * ===================================================================== */

  async settings(council: string) {
    const [s] = await this.tenant.query<any>(council,
      `SELECT commissioning_notify_email AS "commissioningNotifyEmail",
              decommission_checklist AS "decommissionChecklist",
              service_due_lead_days AS "serviceDueLeadDays",
              fuel_watch_litres_per_hour AS "fuelWatchLitresPerHour", updated_at AS "updatedAt"
         FROM property.plant_settings WHERE id=1`);
    return s || {};
  }

  async saveSettings(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `UPDATE property.plant_settings
            SET commissioning_notify_email = COALESCE($1, commissioning_notify_email),
                decommission_checklist = COALESCE($2, decommission_checklist),
                service_due_lead_days = COALESCE($3, service_due_lead_days),
                fuel_watch_litres_per_hour = COALESCE($4, fuel_watch_litres_per_hour),
                updated_by = $5
          WHERE id = 1`,
        [dto?.commissioningNotifyEmail ?? null,
          Array.isArray(dto?.decommissionChecklist) ? dto.decommissionChecklist.map((t: any) => String(t).slice(0, 300)) : null,
          dto?.serviceDueLeadDays ?? null, dto?.fuelWatchLitresPerHour ?? null, user]);
      const [saved] = (await c.query<any>(
        `SELECT commissioning_notify_email AS "commissioningNotifyEmail",
                decommission_checklist AS "decommissionChecklist",
                service_due_lead_days AS "serviceDueLeadDays",
                fuel_watch_litres_per_hour AS "fuelWatchLitresPerHour", updated_at AS "updatedAt"
           FROM property.plant_settings WHERE id=1`)).rows;
      return saved || {};
    });
  }

  async dashboard(council: string) {
    const [counts] = await this.tenant.query<any>(council,
      `SELECT (SELECT count(*)::int FROM property.plant WHERE status='active') AS active,
              (SELECT count(*)::int FROM property.plant WHERE status='workshop') AS workshop,
              (SELECT count(*)::int FROM property.plant WHERE status='decommissioned') AS decommissioned,
              (SELECT count(*)::int FROM property.plant WHERE is_hired AND status <> 'disposed') AS hired,
              (SELECT count(*)::int FROM property.plant WHERE status <> 'disposed' AND asset_id IS NULL AND NOT is_hired) AS "ownedWithoutAsset",
              (SELECT count(*)::int FROM property.plant p WHERE p.status='active'
                 AND NOT EXISTS (SELECT 1 FROM property.plant_rate r WHERE r.plant_id=p.id
                                   AND r.effective_from <= current_date
                                   AND (r.effective_to IS NULL OR r.effective_to >= current_date))) AS "withoutRate",
              (SELECT count(*)::int FROM property.plant_usage WHERE state='recorded') AS "unpostedRecoveries",
              (SELECT COALESCE(sum(amount),0) FROM property.plant_usage WHERE state='recorded') AS "unpostedAmount",
              (SELECT count(*)::int FROM property.plant_disposal WHERE asset_action='pending') AS "assetActionsPending",
              (SELECT count(*)::int FROM property.plant_fuel WHERE ftc_code_id IS NULL) AS "fuelWithoutFtcCode"`);
    const due = await this.serviceDue(council, {});
    const perf = await this.fleetPerformance(council, {});
    const [ftc] = await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(litres),0) AS litres FROM property.plant_fuel
        WHERE issue_date >= date_trunc('year', current_date)`);
    return {
      ...counts, unpostedAmount: round2(counts?.unpostedAmount),
      serviceDue: due.due.length, serviceUnknown: due.unknown.length,
      litresThisYear: round3(ftc?.litres),
      /* The fleet comparison, trimmed to the machines where the two figures are
         furthest apart, which is where a plant officer looks first. */
      worstRecovery: perf.filter((p) => p.cost > 0).sort((a, b) => num(a.recoveryRate) - num(b.recoveryRate)).slice(0, 10),
    };
  }

  /* ---- Build 46 (demo P6): the charging basis, overridden per plant item from a date. ---- */
  basisHistory(council: string, plantId: string) {
    return this.tenant.query(council,
      `SELECT h.id, h.basis, h.effective_from::text AS "effectiveFrom", h.note, h.created_at AS "createdAt", u.display_name AS "by"
         FROM property.plant_basis_history h LEFT JOIN platform.app_user u ON u.id=h.created_by WHERE h.plant_id=$1 ORDER BY h.effective_from DESC`, [plantId]);
  }
  async addBasis(council: string, user: string | null, plantId: string, dto: any) {
    const basis = dto?.basis === 'kilometres' ? 'kilometres' : dto?.basis === 'hours' ? 'hours' : null;
    if (!basis) throw new BadRequestException('A plant item is charged by hours or by kilometres.');
    const from = String(dto?.effectiveFrom || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) throw new BadRequestException('Give the date the basis applies from.');
    await this.tenant.withUser(council, user, async (c) => {
      if (!(await c.query(`SELECT 1 FROM property.plant WHERE id=$1`, [plantId])).rowCount) throw new NotFoundException('That plant item is not there.');
      await c.query(`INSERT INTO property.plant_basis_history (plant_id, basis, effective_from, note, created_by) VALUES ($1,$2,$3,$4,$5)
                     ON CONFLICT (plant_id, effective_from) DO UPDATE SET basis=EXCLUDED.basis, note=EXCLUDED.note, created_by=EXCLUDED.created_by, created_at=now()`,
        [plantId, basis, from, dto?.note ? String(dto.note).slice(0, 300) : null, user]);
    });
    return this.basisHistory(council, plantId);
  }
}
