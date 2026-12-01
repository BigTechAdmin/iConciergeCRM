import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { ArService } from '../ar/ar.service';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * THE MOTOR VEHICLE REGISTRY (build 18a).
 *
 * The second Norfolk Island service built out in full. A vehicle, its number
 * plate from the council's stock, its roadworthy inspections, its periods of
 * registration and who has been its registered operator.
 *
 * THE RULES THIS HOLDS TO
 *   - A registration relies on a passed inspection no older than the number of
 *     days the council sets. A failed inspection never counts.
 *   - A new registration starts the day after the current one ends (so renewing
 *     early loses nothing), or today if it has lapsed.
 *   - A plate comes from the council's stock and is on one vehicle at a time.
 *   - Who operates the vehicle is history: a transfer ends one registered
 *     operator and starts the next, never an edit.
 *   - Every fee, the inspection rule and the refund rule are the council's to
 *     set and confirm; nothing is charged on a figure nobody has confirmed.
 *   - A resident sees and renews only vehicles they are the registered
 *     operator of; the renewal is the same rule as at the counter.
 * ===========================================================================*/

export const VEHICLE_TYPES = ['car', 'motorcycle', 'light_truck', 'heavy_vehicle', 'trailer', 'bus', 'other'] as const;
export const TYPE_LABEL: Record<string, string> = { car: 'Car', motorcycle: 'Motorcycle', light_truck: 'Light truck', heavy_vehicle: 'Heavy vehicle', trailer: 'Trailer', bus: 'Bus', other: 'Other vehicle' };
const TERMS = [3, 6, 12];
const trim = (v: any, max = 200): string | null => { const s = v == null ? '' : String(v).trim(); return s ? s.slice(0, max) : null; };
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const asYmd = (v: any): string | null => (v == null || v === '' ? null : v instanceof Date ? ymd(v) : /^\d{4}-\d{2}-\d{2}/.test(String(v)) ? String(v).slice(0, 10) : null);
const addDays = (iso: string, n: number) => { const [y, m, d] = iso.split('-').map(Number); return ymd(new Date(y, m - 1, d + n)); };
/** The last day of a term that starts on `from` (a 12 month term from 1 March ends on the last day of February). */
const termEnd = (from: string, months: number) => { const [y, m, d] = from.split('-').map(Number); return ymd(new Date(y, m - 1 + months, d - 1)); };
const daysBetween = (a: string, b: string) => { const [y1, m1, d1] = a.split('-').map(Number); const [y2, m2, d2] = b.split('-').map(Number); return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000); };
const cleanVin = (v: any) => (v == null ? '' : String(v).toUpperCase().replace(/[^A-Z0-9]/g, ''));
const cleanPlate = (v: any) => (v == null ? '' : String(v).toUpperCase().replace(/[^A-Z0-9 ]/g, '').replace(/\s+/g, ' ').trim());

@Injectable()
export class MotorVehiclesService {
  constructor(private readonly tenant: TenantService, private readonly ar: ArService) {}

  // ---- fees and rules ---------------------------------------------------------
  async fees(council: string) {
    const rows = await this.tenant.query<any>(council, `SELECT code, label, amount, confirmed_at AS "confirmedAt" FROM property.mv_fee ORDER BY code`);
    return rows.map((r) => ({ ...r, amount: r.amount == null ? null : Number(r.amount), confirmed: !!r.confirmedAt }));
  }
  async saveFee(council: string, user: string | null, code: string, dto: any) {
    const amount = dto?.amount === '' || dto?.amount == null ? null : Number(dto.amount);
    if (amount != null && (!Number.isFinite(amount) || amount < 0)) throw new BadRequestException('The amount is $0 or more.');
    if (code === 'refund' && amount != null && amount !== 0 && amount !== 1) throw new BadRequestException('The refund rule is 1 (refund unused full months) or 0 (no refund).');
    if (code === 'inspection_days' && amount != null && (amount < 1 || amount > 730 || !Number.isInteger(amount))) throw new BadRequestException('The number of days is a whole number from 1 to 730.');
    const r = await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.mv_fee SET amount=$2,
              confirmed_at = CASE WHEN amount IS DISTINCT FROM $2::numeric THEN NULL ELSE confirmed_at END,
              confirmed_by = CASE WHEN amount IS DISTINCT FROM $2::numeric THEN NULL ELSE confirmed_by END, updated_at=now()
        WHERE code=$1 RETURNING code`, [code, amount]));
    if (!r.rowCount) throw new NotFoundException('That is not one of the registry’s fees.');
    return this.fees(council);
  }
  async confirmFee(council: string, user: string | null, code: string) {
    const f = (await this.tenant.query<any>(council, `SELECT amount FROM property.mv_fee WHERE code=$1`, [code]))[0];
    if (!f) throw new NotFoundException('That is not one of the registry’s fees.');
    if (f.amount == null) throw new BadRequestException('Set it before confirming it.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.mv_fee SET confirmed_at=now(), confirmed_by=$2, updated_at=now() WHERE code=$1`, [code, user]));
    return this.fees(council);
  }
  private async rule(council: string, code: string, what: string) {
    const f = (await this.tenant.query<any>(council, `SELECT label, amount, confirmed_at FROM property.mv_fee WHERE code=$1`, [code]))[0];
    if (!f || !f.confirmed_at) throw new BadRequestException(`The council has not confirmed the ${what} yet.`);
    return { label: f.label as string, amount: Number(f.amount) };
  }
  private async invoice(council: string, user: string | null, customerId: string | null, label: string, amount: number, ref: string) {
    if (!customerId || amount <= 0.005) return null;
    let debtor = (await this.tenant.query<any>(council, `SELECT id FROM property.ar_debtor WHERE customer_id=$1 LIMIT 1`, [customerId]))[0]?.id;
    if (!debtor) {
      const cust = (await this.tenant.query<any>(council, `SELECT full_name, email, phone FROM property.customer WHERE id=$1`, [customerId]))[0];
      debtor = (await this.ar.saveDebtor(council, user, { name: cust?.full_name || 'Customer', email: cust?.email || null, phone: cust?.phone || null, customerId })).id;
    }
    // Norfolk Island sits outside the GST zone; a council that charges GST on these sets that in its own AR setup.
    const inv = await this.ar.createInvoice(council, user, { debtorId: debtor, description: `${label} ${ref}`, lines: [{ description: `${label} (${ref})`, quantity: 1, unitPrice: r2(amount), taxable: false }] });
    return inv.id as string;
  }

  // ---- plates -----------------------------------------------------------------
  async plates(council: string, status?: string) {
    return this.tenant.query<any>(council,
      `SELECT pl.id, pl.plate, pl.kind, pl.status, pl.issued_at AS "issuedAt", v.vin, v.id AS "vehicleId"
         FROM property.mv_plate pl LEFT JOIN property.mv_vehicle v ON v.id = pl.vehicle_id
        WHERE ($1::text IS NULL OR pl.status = $1::text) ORDER BY pl.plate LIMIT 1000`, [status && ['in_stock', 'issued', 'returned', 'cancelled'].includes(status) ? status : null]);
  }
  /** Add plates to stock, one per line (or a run such as NI 100 to NI 120). */
  async addPlates(council: string, user: string | null, dto: any) {
    const kind = ['standard', 'personalised', 'trade', 'special'].includes(dto?.kind) ? dto.kind : 'standard';
    const list: string[] = [];
    const from = cleanPlate(dto?.from), to = cleanPlate(dto?.to);
    if (from && to) {
      const m1 = from.match(/^(.*?)(\d+)$/), m2 = to.match(/^(.*?)(\d+)$/);
      if (!m1 || !m2 || m1[1] !== m2[1]) throw new BadRequestException('A run of plates starts and ends with the same letters and a number, such as NI 100 to NI 120.');
      const a = Number(m1[2]), b = Number(m2[2]);
      if (b < a || b - a > 999) throw new BadRequestException('A run is up to 1,000 plates, from the lower number to the higher.');
      for (let n = a; n <= b; n++) list.push(`${m1[1]}${String(n).padStart(m1[2].length, '0')}`);
    } else {
      for (const p of String(dto?.plates || '').split(/[\n,]+/)) { const c = cleanPlate(p); if (c) list.push(c); }
    }
    if (!list.length) throw new BadRequestException('Give the plates to add, one per line, or a run from one plate to another.');
    let added = 0;
    await this.tenant.withUser(council, user, async (c) => {
      for (const p of list) {
        const r = await c.query(`INSERT INTO property.mv_plate (plate, kind) SELECT $1::text, $2 WHERE NOT EXISTS (SELECT 1 FROM property.mv_plate WHERE upper(plate) = upper($1::text))`, [p, kind]);
        added += r.rowCount || 0;
      }
    });
    return { added, alreadyHeld: list.length - added };
  }

  // ---- vehicles ---------------------------------------------------------------
  async listVehicles(council: string, q: { status?: string } = {}) {
    const rows = await this.tenant.query<any>(council,
      `SELECT v.id, v.vin, v.vehicle_type AS "vehicleType", v.make, v.model, v.year_built AS "yearBuilt", v.colour, v.plate, v.status,
              o.name AS operator, o.customer_id AS "operatorCustomerId",
              (SELECT max(r.period_to) FROM property.mv_registration r WHERE r.vehicle_id = v.id AND r.status = 'current') AS "registeredTo",
              (SELECT i.result FROM property.mv_inspection i WHERE i.vehicle_id = v.id ORDER BY i.inspected_on DESC, i.created_at DESC LIMIT 1) AS "lastInspection"
         FROM property.mv_vehicle v LEFT JOIN property.mv_owner o ON o.vehicle_id = v.id AND o.to_date IS NULL
        WHERE ($1::text IS NULL OR v.status = $1::text) ORDER BY v.plate NULLS LAST, v.vin LIMIT 2000`,
      [q.status && ['registered', 'unregistered', 'suspended', 'cancelled', 'written_off'].includes(q.status) ? q.status : null]);
    return rows.map((r) => ({ ...r, registeredTo: asYmd(r.registeredTo), typeLabel: TYPE_LABEL[r.vehicleType] }));
  }

  async getVehicle(council: string, id: string) {
    const v = (await this.tenant.query<any>(council,
      `SELECT v.id, v.vin, v.vehicle_type AS "vehicleType", v.make, v.model, v.year_built AS "yearBuilt", v.colour, v.body_type AS "bodyType",
              v.gvm_kg AS "gvmKg", v.plate, v.status, v.notes FROM property.mv_vehicle v WHERE v.id=$1`, [id]))[0];
    if (!v) throw new NotFoundException('That vehicle is not on the registry.');
    const owners = await this.tenant.query<any>(council,
      `SELECT id, name, customer_id AS "customerId", from_date AS "fromDate", to_date AS "toDate", how FROM property.mv_owner WHERE vehicle_id=$1 ORDER BY from_date DESC, created_at DESC`, [id]);
    const regs = await this.tenant.query<any>(council,
      `SELECT r.id, r.period_from AS "periodFrom", r.period_to AS "periodTo", r.term_months AS "termMonths", r.status, r.fee_amount AS "feeAmount",
              r.refund_amount AS "refundAmount", r.cancelled_on AS "cancelledOn", r.cancel_reason AS "cancelReason", r.renewed_in_app AS "renewedInApp",
              i.invoice_number AS "invoiceNumber", i.balance AS "invoiceBalance", ins.inspected_on AS "inspectedOn"
         FROM property.mv_registration r LEFT JOIN property.ar_invoice i ON i.id = r.fee_invoice_id LEFT JOIN property.mv_inspection ins ON ins.id = r.inspection_id
        WHERE r.vehicle_id=$1 ORDER BY r.period_from DESC`, [id]);
    const inspections = await this.tenant.query<any>(council,
      `SELECT id, inspected_on AS "inspectedOn", inspector, result, defects, odometer_km AS "odometerKm", certificate_number AS "certificateNumber"
         FROM property.mv_inspection WHERE vehicle_id=$1 ORDER BY inspected_on DESC, created_at DESC`, [id]);
    return { ...v, typeLabel: TYPE_LABEL[v.vehicleType],
      owners: owners.map((o) => ({ ...o, fromDate: asYmd(o.fromDate), toDate: asYmd(o.toDate), current: o.toDate == null })),
      registrations: regs.map((r) => ({ ...r, periodFrom: asYmd(r.periodFrom), periodTo: asYmd(r.periodTo), cancelledOn: asYmd(r.cancelledOn), inspectedOn: asYmd(r.inspectedOn),
        feeAmount: Number(r.feeAmount), refundAmount: r.refundAmount == null ? null : Number(r.refundAmount), invoiceBalance: r.invoiceBalance == null ? null : Number(r.invoiceBalance) })),
      inspections: inspections.map((i) => ({ ...i, inspectedOn: asYmd(i.inspectedOn) })) };
  }

  async createVehicle(council: string, user: string | null, dto: any) {
    const vin = cleanVin(dto?.vin);
    if (vin.length < 6 || vin.length > 20) throw new BadRequestException('Give the VIN or chassis number (6 to 20 letters and numbers).');
    const type = (VEHICLE_TYPES as readonly string[]).includes(dto?.vehicleType) ? dto.vehicleType : null;
    if (!type) throw new BadRequestException('Choose the type of vehicle.');
    const make = trim(dto?.make, 60);
    if (!make) throw new BadRequestException('Give the make.');
    const year = dto?.yearBuilt === '' || dto?.yearBuilt == null ? null : Math.round(Number(dto.yearBuilt));
    if (year != null && (!Number.isFinite(year) || year < 1885 || year > new Date().getFullYear() + 1)) throw new BadRequestException('Give the year it was built.');
    const gvm = dto?.gvmKg === '' || dto?.gvmKg == null ? null : Math.round(Number(dto.gvmKg));
    if (gvm != null && (!Number.isFinite(gvm) || gvm <= 0)) throw new BadRequestException('The gross vehicle mass is a number of kilograms.');
    let ownerName = trim(dto?.ownerName, 160);
    if (dto?.ownerCustomerId && !ownerName) ownerName = (await this.tenant.query<any>(council, `SELECT full_name FROM property.customer WHERE id=$1`, [dto.ownerCustomerId]))[0]?.full_name || null;
    if (!ownerName) throw new BadRequestException('Name the registered operator.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `INSERT INTO property.mv_vehicle (vin, vehicle_type, make, model, year_built, colour, body_type, gvm_kg, notes, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [vin, type, make, trim(dto?.model, 60), year, trim(dto?.colour, 40), trim(dto?.bodyType, 40), gvm, trim(dto?.notes, 1000), user]).catch((e: any) => {
        if (String(e?.code) === '23505') throw new BadRequestException(`A vehicle with VIN ${vin} is already on the registry. Open that one rather than adding it twice.`);
        throw e;
      });
      await c.query(`INSERT INTO property.mv_owner (vehicle_id, customer_id, name, from_date, how, created_by) VALUES ($1,$2,$3,COALESCE($4::date, current_date),'first',$5)`,
        [r.rows[0].id, dto?.ownerCustomerId || null, ownerName, asYmd(dto?.fromDate), user]);
      return { id: r.rows[0].id };
    });
  }

  async recordInspection(council: string, user: string | null, vehicleId: string, dto: any) {
    const v = (await this.tenant.query<any>(council, `SELECT id FROM property.mv_vehicle WHERE id=$1`, [vehicleId]))[0];
    if (!v) throw new NotFoundException('That vehicle is not on the registry.');
    const on = asYmd(dto?.inspectedOn);
    if (!on) throw new BadRequestException('Give the date of the inspection.');
    if (on > ymd(new Date())) throw new BadRequestException('An inspection cannot be dated in the future.');
    const result = dto?.result === 'pass' ? 'pass' : dto?.result === 'fail' ? 'fail' : null;
    if (!result) throw new BadRequestException('Record whether it passed or failed.');
    const defects = trim(dto?.defects, 2000);
    if (result === 'fail' && !defects) throw new BadRequestException('A failed inspection lists what has to be fixed.');
    const inspector = trim(dto?.inspector, 120);
    if (!inspector) throw new BadRequestException('Name the inspector or inspection station.');
    const odo = dto?.odometerKm === '' || dto?.odometerKm == null ? null : Math.round(Number(dto.odometerKm));
    if (odo != null && (!Number.isFinite(odo) || odo < 0)) throw new BadRequestException('The odometer reading is a number of kilometres.');
    await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.mv_inspection (vehicle_id, inspected_on, inspector, result, defects, odometer_km, certificate_number, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [vehicleId, on, inspector, result, defects, odo, trim(dto?.certificateNumber, 40), user]));
    return this.getVehicle(council, vehicleId);
  }

  /** What a registration starting on `from` would rely on, or why it cannot. */
  private async readiness(council: string, vehicleId: string, termMonths: number) {
    const v = (await this.tenant.query<any>(council, `SELECT id, vehicle_type, plate, status FROM property.mv_vehicle WHERE id=$1`, [vehicleId]))[0];
    if (!v) throw new NotFoundException('That vehicle is not on the registry.');
    if (['cancelled', 'written_off'].includes(v.status)) throw new BadRequestException(`This vehicle is ${v.status === 'written_off' ? 'written off' : 'cancelled'} and cannot be registered.`);
    if (!TERMS.includes(termMonths)) throw new BadRequestException('Choose a term of 3, 6 or 12 months.');
    const owner = (await this.tenant.query<any>(council, `SELECT customer_id, name FROM property.mv_owner WHERE vehicle_id=$1 AND to_date IS NULL`, [vehicleId]))[0];
    if (!owner) throw new BadRequestException('The vehicle has no registered operator.');
    const cur = (await this.tenant.query<any>(council, `SELECT max(period_to) AS t FROM property.mv_registration WHERE vehicle_id=$1 AND status='current'`, [vehicleId]))[0];
    const today = ymd(new Date());
    const curTo = asYmd(cur?.t);
    const from = curTo && curTo >= today ? addDays(curTo, 1) : today;
    const days = await this.rule(council, 'inspection_days', 'number of days an inspection can be relied on');
    const fee = await this.rule(council, `${v.vehicle_type}:${termMonths}`, `fee for a ${TYPE_LABEL[v.vehicle_type].toLowerCase()} for ${termMonths} months`);
    const insp = (await this.tenant.query<any>(council,
      `SELECT id, inspected_on FROM property.mv_inspection WHERE vehicle_id=$1 AND result='pass' ORDER BY inspected_on DESC LIMIT 1`, [vehicleId]))[0];
    const inspOn = asYmd(insp?.inspected_on);
    const inspectionOk = !!inspOn && daysBetween(inspOn, today) <= days.amount;
    return { v, owner, from, to: termEnd(from, termMonths), fee, inspectionId: inspectionOk ? insp.id : null, inspectionOn: inspOn, inspectionDays: days.amount, inspectionOk };
  }

  async quote(council: string, vehicleId: string, termMonths: number) {
    const r = await this.readiness(council, vehicleId, termMonths);
    return { from: r.from, to: r.to, fee: r.fee.amount, inspectionOk: r.inspectionOk, inspectionOn: r.inspectionOn, inspectionDays: r.inspectionDays, needsPlate: !r.v.plate };
  }

  /** Register or renew. A vehicle with no plate is given one from stock. */
  async register(council: string, user: string | null, vehicleId: string, dto: any, opts: { residentCustomerId?: string } = {}) {
    const term = Math.round(Number(dto?.termMonths));
    const r = await this.readiness(council, vehicleId, term);
    if (opts.residentCustomerId && r.owner.customer_id !== opts.residentCustomerId) throw new ForbiddenException('That vehicle is not one you are the registered operator of.');
    if (!r.inspectionOk) {
      throw new BadRequestException(r.inspectionOn
        ? `The last passed inspection (${r.inspectionOn}) is more than ${r.inspectionDays} days old. The vehicle needs a new inspection before it can be registered.`
        : 'The vehicle has no passed inspection. It needs one before it can be registered.');
    }
    let plateId: string | null = null, plateText: string | null = null, plateFee: { label: string; amount: number } | null = null;
    if (!r.v.plate) {
      if (opts.residentCustomerId) throw new BadRequestException('This vehicle has no number plate yet; plates are issued at the council.');
      const want = cleanPlate(dto?.plate);
      if (!want) throw new BadRequestException('The vehicle has no number plate. Choose one from stock.');
      const p = (await this.tenant.query<any>(council, `SELECT id, plate, kind, status FROM property.mv_plate WHERE upper(plate) = upper($1)`, [want]))[0];
      if (!p) throw new BadRequestException(`Plate ${want} is not in the council’s stock.`);
      if (p.status !== 'in_stock') throw new BadRequestException(`Plate ${p.plate} is ${p.status.replace('_', ' ')}, not in stock.`);
      plateId = p.id; plateText = p.plate;
      plateFee = await this.rule(council, `plate:${p.kind === 'personalised' ? 'personalised' : 'standard'}`, `fee for ${p.kind === 'personalised' ? 'personalised' : 'standard'} number plates`);
    }
    const regId = await this.tenant.withUser(council, user, async (c) => {
      await c.query(`SELECT id FROM property.mv_vehicle WHERE id=$1 FOR UPDATE`, [vehicleId]);
      if (plateId) {
        const took = await c.query(`UPDATE property.mv_plate SET status='issued', vehicle_id=$2, issued_at=now(), updated_at=now() WHERE id=$1 AND status='in_stock'`, [plateId, vehicleId]);
        if (!took.rowCount) throw new BadRequestException(`Plate ${plateText} has just been issued to another vehicle. Choose another.`);
        await c.query(`UPDATE property.mv_vehicle SET plate=$2, updated_at=now() WHERE id=$1`, [vehicleId, plateText]);
      }
      const ins = await c.query(
        `INSERT INTO property.mv_registration (vehicle_id, customer_id, period_from, period_to, term_months, inspection_id, fee_amount, renewed_in_app, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [vehicleId, r.owner.customer_id, r.from, r.to, term, r.inspectionId, r.fee.amount, !!opts.residentCustomerId, user]);
      await c.query(`UPDATE property.mv_vehicle SET status='registered', updated_at=now() WHERE id=$1`, [vehicleId]);
      return ins.rows[0].id;
    });
    const plate = plateText || r.v.plate;
    const total = r.fee.amount + (plateFee?.amount || 0);
    const invId = await this.invoice(council, user, r.owner.customer_id, `Registration ${plate}, ${r.from} to ${r.to}${plateFee ? ' and number plates' : ''}`, total, plate);
    if (invId) await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.mv_registration SET fee_invoice_id=$2, updated_at=now() WHERE id=$1`, [regId, invId]));
    return this.getVehicle(council, vehicleId);
  }

  /** Transfer to a new registered operator from a date; the old one ends the day before. */
  async transfer(council: string, user: string | null, vehicleId: string, dto: any) {
    const on = asYmd(dto?.transferDate) || ymd(new Date());
    const how = ['transfer', 'deceased_estate', 'court_order'].includes(dto?.how) ? dto.how : 'transfer';
    let name = trim(dto?.toName, 160);
    if (dto?.toCustomerId && !name) name = (await this.tenant.query<any>(council, `SELECT full_name FROM property.customer WHERE id=$1`, [dto.toCustomerId]))[0]?.full_name || null;
    if (!name) throw new BadRequestException('Name the new registered operator.');
    const fee = await this.rule(council, 'transfer', 'transfer fee');
    const ownerId = await this.tenant.withUser(council, user, async (c) => {
      const cur = (await c.query(`SELECT id, from_date, customer_id FROM property.mv_owner WHERE vehicle_id=$1 AND to_date IS NULL FOR UPDATE`, [vehicleId])).rows[0];
      if (!cur) throw new NotFoundException('That vehicle has no registered operator to transfer from.');
      if (dto?.toCustomerId && cur.customer_id === dto.toCustomerId) throw new BadRequestException('That is already the registered operator.');
      if (on <= asYmd(cur.from_date)!) throw new BadRequestException(`The transfer date must be after ${asYmd(cur.from_date)}, the day the current operator took it on.`);
      await c.query(`UPDATE property.mv_owner SET to_date=$2::date - 1, updated_at=now() WHERE id=$1`, [cur.id, on]);
      const n = await c.query(`INSERT INTO property.mv_owner (vehicle_id, customer_id, name, from_date, how, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [vehicleId, dto?.toCustomerId || null, name, on, how, user]);
      // The registration goes with the vehicle; renewals are the new operator's.
      await c.query(`UPDATE property.mv_registration SET customer_id=$2, updated_at=now() WHERE vehicle_id=$1 AND status='current'`, [vehicleId, dto?.toCustomerId || null]);
      return n.rows[0].id;
    });
    const plate = (await this.tenant.query<any>(council, `SELECT plate, vin FROM property.mv_vehicle WHERE id=$1`, [vehicleId]))[0];
    const invId = await this.invoice(council, user, dto?.toCustomerId || null, 'Transfer of registration', fee.amount, plate?.plate || plate?.vin);
    if (invId) await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.mv_owner SET fee_invoice_id=$2, updated_at=now() WHERE id=$1`, [ownerId, invId]));
    return this.getVehicle(council, vehicleId);
  }

  /** Cancel a current registration, with any refund the council's rule gives. */
  async cancelRegistration(council: string, user: string | null, regId: string, dto: any) {
    const reg = (await this.tenant.query<any>(council, `SELECT id, vehicle_id, period_from, period_to, term_months, fee_amount, status FROM property.mv_registration WHERE id=$1`, [regId]))[0];
    if (!reg) throw new NotFoundException('That registration is not on the registry.');
    if (reg.status !== 'current') throw new BadRequestException('Only a current registration can be cancelled.');
    const on = asYmd(dto?.cancelledOn) || ymd(new Date());
    const reason = trim(dto?.reason, 500);
    if (!reason) throw new BadRequestException('Say why the registration is cancelled.');
    const refundRule = await this.rule(council, 'refund', 'refund rule');
    const to = asYmd(reg.period_to)!;
    // Unused FULL months after the cancellation date, at the term's monthly rate.
    let months = 0;
    if (on < to) { const [y1, m1] = on.split('-').map(Number); const [y2, m2] = to.split('-').map(Number); months = Math.max(0, (y2 - y1) * 12 + (m2 - m1) - 1); }
    months = Math.min(months, reg.term_months);
    const refund = refundRule.amount === 1 ? r2((Number(reg.fee_amount) / reg.term_months) * months) : 0;
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.mv_registration SET status='cancelled', cancelled_on=$2, refund_amount=$3, cancel_reason=$4, updated_at=now() WHERE id=$1`, [regId, on, refund, reason]);
      await c.query(`UPDATE property.mv_vehicle SET status=$2, updated_at=now() WHERE id=$1`, [reg.vehicle_id, dto?.writtenOff === true ? 'written_off' : 'unregistered']);
      if (dto?.returnPlate === true) {
        await c.query(`UPDATE property.mv_plate SET status='returned', vehicle_id=NULL, updated_at=now() WHERE vehicle_id=$1 AND status='issued'`, [reg.vehicle_id]);
        await c.query(`UPDATE property.mv_vehicle SET plate=NULL, updated_at=now() WHERE id=$1`, [reg.vehicle_id]);
      }
    });
    return { ...(await this.getVehicle(council, reg.vehicle_id)), refund, refundMonths: months };
  }

  /** Registrations whose period has ended become expired, and their vehicles unregistered. */
  async expireLapsed(council: string, user: string | null = null) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.mv_registration SET status='expired', updated_at=now() WHERE status='current' AND period_to < current_date RETURNING vehicle_id`);
      for (const row of r.rows) {
        await c.query(`UPDATE property.mv_vehicle v SET status='unregistered', updated_at=now() WHERE v.id=$1 AND v.status='registered'
                         AND NOT EXISTS (SELECT 1 FROM property.mv_registration x WHERE x.vehicle_id=v.id AND x.status='current')`, [row.vehicle_id]);
      }
      return { expired: r.rowCount || 0 };
    });
  }

  async dashboard(council: string) {
    return (await this.tenant.query<any>(council,
      `SELECT (SELECT count(*)::int FROM property.mv_vehicle WHERE status='registered') AS registered,
              (SELECT count(DISTINCT vehicle_id)::int FROM property.mv_registration WHERE status='current' AND period_to BETWEEN current_date AND current_date + 30) AS "dueIn30",
              (SELECT count(*)::int FROM property.mv_vehicle WHERE status='unregistered') AS unregistered,
              (SELECT count(*)::int FROM property.mv_plate WHERE status='in_stock') AS "platesInStock",
              (SELECT count(*)::int FROM property.mv_fee WHERE confirmed_at IS NULL) AS "unconfirmedFees"`))[0];
  }

  async dueForRenewal(council: string, days = 30) {
    const rows = await this.tenant.query<any>(council,
      `SELECT v.id, v.plate, v.make, v.model, v.vehicle_type AS "vehicleType", r.period_to AS "periodTo", o.name AS operator
         FROM property.mv_registration r JOIN property.mv_vehicle v ON v.id = r.vehicle_id
         LEFT JOIN property.mv_owner o ON o.vehicle_id = v.id AND o.to_date IS NULL
        WHERE r.status='current' AND r.period_to <= current_date + $1::int
          AND NOT EXISTS (SELECT 1 FROM property.mv_registration n WHERE n.vehicle_id = r.vehicle_id AND n.status='current' AND n.period_from > r.period_to)
        ORDER BY r.period_to LIMIT 500`, [Math.max(1, Math.min(365, days))]);
    return rows.map((r) => ({ ...r, periodTo: asYmd(r.periodTo), typeLabel: TYPE_LABEL[r.vehicleType] }));
  }

  // ---- the resident's side ----------------------------------------------------
  async residentVehicles(council: string, customerId: string) {
    const ids = await this.tenant.query<any>(council, `SELECT vehicle_id AS id FROM property.mv_owner WHERE customer_id=$1 AND to_date IS NULL`, [customerId]);
    const out: any[] = [];
    for (const { id } of ids) {
      const v = await this.getVehicle(council, id);
      const cur = v.registrations.find((r: any) => r.status === 'current');
      const lastPass = v.inspections.find((i: any) => i.result === 'pass');
      const days = (await this.tenant.query<any>(council, `SELECT amount, confirmed_at FROM property.mv_fee WHERE code='inspection_days'`))[0];
      const inspectionOk = !!lastPass && !!days?.confirmed_at && daysBetween(lastPass.inspectedOn, ymd(new Date())) <= Number(days.amount);
      out.push({ id: v.id, plate: v.plate, make: v.make, model: v.model, yearBuilt: v.yearBuilt, colour: v.colour, typeLabel: v.typeLabel, status: v.status,
        registeredTo: cur?.periodTo || null, lastInspection: v.inspections[0] ? { on: v.inspections[0].inspectedOn, result: v.inspections[0].result, defects: v.inspections[0].result === 'fail' ? v.inspections[0].defects : null } : null,
        inspectionOk, canRenewInApp: inspectionOk && !!v.plate && !['cancelled', 'written_off'].includes(v.status),
        // Only this operator's own registrations; earlier operators are not shown.
        registrations: v.registrations.filter((r: any) => r.periodFrom >= (v.owners.find((o: any) => o.current)?.fromDate || '0000')).slice(0, 5)
          .map((r: any) => ({ periodFrom: r.periodFrom, periodTo: r.periodTo, status: r.status, invoiceNumber: r.invoiceNumber, invoiceBalance: r.invoiceBalance })) });
    }
    return out;
  }
  async residentQuote(council: string, customerId: string, vehicleId: string, term: number) {
    const own = (await this.tenant.query<any>(council, `SELECT 1 FROM property.mv_owner WHERE vehicle_id=$1 AND customer_id=$2 AND to_date IS NULL`, [vehicleId, customerId]))[0];
    if (!own) throw new NotFoundException('That vehicle is not one you are the registered operator of.');
    return this.quote(council, vehicleId, term);
  }
}
