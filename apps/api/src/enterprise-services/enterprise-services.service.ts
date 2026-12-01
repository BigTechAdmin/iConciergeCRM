import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { ArService } from '../ar/ar.service';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * COUNCIL ENTERPRISE SERVICES (build 20b): ship-to-shore cargo handling
 * (lighterage), airport landing and parking charges, and community radio
 * advertising.
 *
 * THE RULES THIS HOLDS TO
 *   - Lighterage is charged by the freight tonne: the greater of the weight in
 *     tonnes and the measurement in cubic metres, with the council's minimum
 *     for a consignment and its loading on dangerous goods. Consignments are
 *     charged when the ship call is completed; cargo not handled is marked
 *     short shipped and not charged.
 *   - A landing is charged on the aircraft's maximum take-off weight, in tonnes,
 *     with the council's minimum; parking is charged for each day on the
 *     ground beyond the council's free days. Both are charged on departure.
 *   - A radio booking is charged for every spot: spots a day times the days,
 *     at the slot's rate. The council reads the script and approves it (the
 *     charge is raised then) or declines it with the reason.
 *   - Every rate and rule is the council's to set and confirm.
 *   - A resident sees only their own consignments, landings and bookings; a
 *     ship's manifest is never shown to anybody but staff.
 * ===========================================================================*/

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const trim = (v: any, max = 200): string | null => { const s = v == null ? '' : String(v).trim(); return s ? s.slice(0, max) : null; };
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const asYmd = (v: any): string | null => (v == null || v === '' ? null : v instanceof Date ? ymd(v) : /^\d{4}-\d{2}-\d{2}/.test(String(v)) ? String(v).slice(0, 10) : null);
const daysBetween = (a: string, b: string) => Math.round((Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10)) - Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10))) / 86400000);
const num = (v: any) => (v == null ? null : Number(v));
export const SLOTS: Record<string, string> = { breakfast: 'Breakfast (6am to 9am)', daytime: 'Daytime (9am to 3pm)', drive: 'Drive (3pm to 6pm)' };

@Injectable()
export class EnterpriseServicesService {
  constructor(private readonly tenant: TenantService, private readonly ar: ArService) {}

  // ---- rates ------------------------------------------------------------------
  async rates(council: string) {
    const rows = await this.tenant.query<any>(council, `SELECT code, label, amount, confirmed_at AS "confirmedAt" FROM property.ent_rate ORDER BY code`);
    return rows.map((r) => ({ ...r, amount: num(r.amount), confirmed: !!r.confirmedAt }));
  }
  async saveRate(council: string, user: string | null, code: string, dto: any) {
    const amount = dto?.amount === '' || dto?.amount == null ? null : Number(dto.amount);
    if (amount != null && (!Number.isFinite(amount) || amount < 0)) throw new BadRequestException('The amount is 0 or more.');
    if (/(_days|_max_days)$/.test(code) && amount != null && !Number.isInteger(amount)) throw new BadRequestException('A number of days is a whole number.');
    if (code === 'ltr_dg_loading' && amount != null && amount > 200) throw new BadRequestException('A loading is a percentage, 0 to 200.');
    const r = await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.ent_rate SET amount=$2,
              confirmed_at = CASE WHEN amount IS DISTINCT FROM $2::numeric THEN NULL ELSE confirmed_at END,
              confirmed_by = CASE WHEN amount IS DISTINCT FROM $2::numeric THEN NULL ELSE confirmed_by END, updated_at=now()
        WHERE code=$1 RETURNING code`, [code, amount]));
    if (!r.rowCount) throw new NotFoundException('That is not one of these rates.');
    return this.rates(council);
  }
  async confirmRate(council: string, user: string | null, code: string) {
    const r = await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.ent_rate SET confirmed_at=now(), confirmed_by=$2, updated_at=now() WHERE code=$1 AND amount IS NOT NULL RETURNING code`, [code, user]));
    if (!r.rowCount) throw new BadRequestException('Set it before confirming it.');
    return this.rates(council);
  }
  private async rate(council: string, code: string) {
    const r = (await this.tenant.query<any>(council, `SELECT label, amount, confirmed_at FROM property.ent_rate WHERE code=$1`, [code]))[0];
    if (!r || !r.confirmed_at) throw new BadRequestException(`The council has not confirmed the ${String(r?.label || code).replace(/^[^,]+, /, '').toLowerCase()} yet.`);
    return Number(r.amount);
  }
  private async charge(council: string, user: string | null, customerId: string | null, name: string, description: string, lines: Array<{ description: string; quantity: number; unitPrice: number }>) {
    if (!customerId) return null;
    const amount = lines.reduce((t, l) => t + l.quantity * l.unitPrice, 0);
    if (amount <= 0.005) return null;
    let debtor = (await this.tenant.query<any>(council, `SELECT id FROM property.ar_debtor WHERE customer_id=$1 LIMIT 1`, [customerId]))[0]?.id;
    if (!debtor) {
      const cust = (await this.tenant.query<any>(council, `SELECT full_name, email, phone FROM property.customer WHERE id=$1`, [customerId]))[0];
      debtor = (await this.ar.saveDebtor(council, user, { name: cust?.full_name || name, email: cust?.email || null, phone: cust?.phone || null, customerId })).id;
    }
    const inv = await this.ar.createInvoice(council, user, { debtorId: debtor, description, lines: lines.map((l) => ({ ...l, unitPrice: r2(l.unitPrice), taxable: true })) });
    return inv.id as string;
  }
  private async customerName(council: string, customerId: string | null) {
    return customerId ? ((await this.tenant.query<any>(council, `SELECT full_name FROM property.customer WHERE id=$1`, [customerId]))[0]?.full_name || null) : null;
  }

  // ---- lighterage -------------------------------------------------------------
  async listCalls(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT c.id, c.call_number AS "callNumber", c.vessel, c.call_date AS "callDate", c.landing_place AS "landingPlace", c.status,
              (SELECT count(*)::int FROM property.ltr_consignment x WHERE x.call_id=c.id AND x.status<>'cancelled') AS consignments,
              (SELECT coalesce(sum(freight_tonnes),0)::float FROM property.ltr_consignment x WHERE x.call_id=c.id AND x.status IN ('booked','handled')) AS "freightTonnes"
         FROM property.ltr_ship_call c ORDER BY c.call_date DESC LIMIT 1000`);
    return rows.map((r) => ({ ...r, callDate: asYmd(r.callDate) }));
  }
  async getCall(council: string, id: string) {
    const c = (await this.tenant.query<any>(council, `SELECT id, call_number AS "callNumber", vessel, call_date AS "callDate", landing_place AS "landingPlace", status, status_note AS "statusNote" FROM property.ltr_ship_call WHERE id=$1`, [id]))[0];
    if (!c) throw new NotFoundException('That ship call is not there.');
    const cons = await this.tenant.query<any>(council,
      `SELECT x.id, x.consignment_number AS "consignmentNumber", x.direction, x.customer_id AS "customerId", x.consignee_name AS "consigneeName", x.description, x.tonnes, x.cubic_metres AS "cubicMetres",
              x.freight_tonnes AS "freightTonnes", x.dangerous, x.status, x.charge, x.booked_in_app AS "bookedInApp", i.invoice_number AS "invoiceNumber"
         FROM property.ltr_consignment x LEFT JOIN property.ar_invoice i ON i.id=x.invoice_id WHERE x.call_id=$1 ORDER BY x.direction, x.consignee_name`, [id]);
    return { ...c, callDate: asYmd(c.callDate), consignments: cons.map((x: any) => ({ ...x, tonnes: Number(x.tonnes), cubicMetres: Number(x.cubicMetres), freightTonnes: Number(x.freightTonnes), charge: num(x.charge) })) };
  }
  async scheduleCall(council: string, user: string | null, dto: any) {
    const vessel = trim(dto?.vessel, 120);
    if (!vessel) throw new BadRequestException('Name the vessel.');
    const on = asYmd(dto?.callDate);
    if (!on) throw new BadRequestException('Give the day the ship is to be worked.');
    const id = await this.tenant.withUser(council, user, async (c) => {
      const n = (await c.query(`SELECT meta.next_sequence_value('LTR_CALL') AS v`)).rows[0].v;
      return (await c.query(`INSERT INTO property.ltr_ship_call (call_number, vessel, call_date, landing_place, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [n, vessel, on, trim(dto?.landingPlace, 80), user])).rows[0].id;
    });
    return this.getCall(council, id);
  }
  async addConsignment(council: string, user: string | null, callId: string, dto: any, opts: { residentCustomerId?: string } = {}) {
    const call = await this.getCall(council, callId);
    if (call.status !== 'scheduled' && !(call.status === 'working' && !opts.residentCustomerId)) throw new BadRequestException(`Cargo is not booked on a ship call that is ${call.status}.`);
    if (opts.residentCustomerId && call.callDate! <= ymd(new Date())) throw new BadRequestException('Bookings for this ship call have closed. Please call the council.');
    const direction = opts.residentCustomerId ? 'outbound' : dto?.direction === 'outbound' ? 'outbound' : dto?.direction === 'inbound' ? 'inbound' : null;
    if (!direction) throw new BadRequestException('Say whether the cargo is coming in or going out.');
    const description = trim(dto?.description, 300);
    if (!description) throw new BadRequestException('Describe the cargo.');
    const t = Number(dto?.tonnes), m = Number(dto?.cubicMetres);
    if (!Number.isFinite(t) || t < 0 || !Number.isFinite(m) || m < 0 || (t === 0 && m === 0)) throw new BadRequestException('Give the weight in tonnes and the measurement in cubic metres.');
    const customerId = opts.residentCustomerId || dto?.customerId || null;
    const name = (opts.residentCustomerId ? null : trim(dto?.consigneeName, 160)) || (await this.customerName(council, customerId));
    if (!name) throw new BadRequestException('Name the consignee.');
    await this.tenant.withUser(council, user, async (c) => {
      const n = (await c.query(`SELECT meta.next_sequence_value('LTR_CONSIGNMENT') AS v`)).rows[0].v;
      await c.query(`INSERT INTO property.ltr_consignment (consignment_number, call_id, direction, customer_id, consignee_name, description, tonnes, cubic_metres, freight_tonnes, dangerous, booked_in_app, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`, [n, callId, direction, customerId, name, description, r3(t), r3(m), Math.max(r3(t), r3(m)), dto?.dangerous === true, !!opts.residentCustomerId, user]);
    });
    return this.getCall(council, callId);
  }
  async setConsignment(council: string, user: string | null, consignmentId: string, dto: any, opts: { residentCustomerId?: string } = {}) {
    const x = (await this.tenant.query<any>(council, `SELECT x.call_id, x.customer_id, x.status, c.status AS call_status FROM property.ltr_consignment x JOIN property.ltr_ship_call c ON c.id=x.call_id WHERE x.id=$1`, [consignmentId]))[0];
    if (!x) throw new NotFoundException('That consignment is not there.');
    if (opts.residentCustomerId && x.customer_id !== opts.residentCustomerId) throw new ForbiddenException('That consignment is not yours.');
    const status = opts.residentCustomerId ? 'cancelled' : (['short_shipped', 'cancelled', 'booked'].includes(dto?.status) ? dto.status : null);
    if (!status) throw new BadRequestException('Choose short shipped, cancelled or booked.');
    if (x.status === 'handled' || x.call_status === 'completed') throw new BadRequestException('The ship call is completed, so its cargo is not changed.');
    if (opts.residentCustomerId && x.call_status !== 'scheduled') throw new BadRequestException('The ship is being worked. Please call the council.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.ltr_consignment SET status=$2, updated_at=now() WHERE id=$1`, [consignmentId, status]));
    return this.getCall(council, x.call_id);
  }
  async setCallStatus(council: string, user: string | null, id: string, dto: any) {
    const call = await this.getCall(council, id);
    const status = ['working', 'cancelled'].includes(dto?.status) ? dto.status : null;
    if (!status) throw new BadRequestException('Choose working or cancelled. A call is completed with Complete.');
    if (call.status !== 'scheduled') throw new BadRequestException(`This ship call is ${call.status}.`);
    const note = trim(dto?.note, 500);
    if (status === 'cancelled' && !note) throw new BadRequestException('Say why the call is cancelled. The consignees are told.');
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.ltr_ship_call SET status=$2, status_note=$3, updated_at=now() WHERE id=$1`, [id, status, note]);
      if (status === 'cancelled') await c.query(`UPDATE property.ltr_consignment SET status='cancelled', updated_at=now() WHERE call_id=$1 AND status='booked'`, [id]);
    });
    return this.getCall(council, id);
  }
  /** The ship is worked: every consignment still booked is handled and charged. */
  async completeCall(council: string, user: string | null, id: string) {
    const call = await this.getCall(council, id);
    if (!['scheduled', 'working'].includes(call.status)) throw new BadRequestException(`This ship call is ${call.status}.`);
    const perFt = await this.rate(council, 'ltr_per_ft'), min = await this.rate(council, 'ltr_min');
    const booked = call.consignments.filter((x: any) => x.status === 'booked');
    const dg = booked.some((x: any) => x.dangerous) ? await this.rate(council, 'ltr_dg_loading') : 0;
    for (const x of booked) {
      const base = r2(Math.max(min, x.freightTonnes * perFt));
      const loading = x.dangerous ? r2((base * dg) / 100) : 0;
      const lines = [{ description: `${x.direction === 'inbound' ? 'Landed' : 'Shipped'} ${x.description}, ${x.freightTonnes} freight tonnes (${call.vessel}, ${call.callDate})`, quantity: 1, unitPrice: base }];
      if (loading) lines.push({ description: 'Dangerous goods loading', quantity: 1, unitPrice: loading });
      const inv = await this.charge(council, user, x.customerId, x.consigneeName, `Lighterage ${x.consignmentNumber}`, lines);
      await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.ltr_consignment SET status='handled', charge=$2, invoice_id=$3, updated_at=now() WHERE id=$1`, [x.id, r2(base + loading), inv]));
    }
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.ltr_ship_call SET status='completed', updated_at=now() WHERE id=$1`, [id]));
    return this.getCall(council, id);
  }

  // ---- airport ----------------------------------------------------------------
  private static airCols = `m.id, m.movement_number AS "movementNumber", m.registration, m.aircraft_type AS "aircraftType", m.customer_id AS "customerId", m.operator_name AS "operatorName",
    m.landed_on AS "landedOn", m.departed_on AS "departedOn", m.mtow_kg AS "mtowKg", m.landing_charge AS "landingCharge", m.parking_days AS "parkingDays", m.parking_charge AS "parkingCharge", m.status, i.invoice_number AS "invoiceNumber"`;
  private static airShape(r: any) { return { ...r, landedOn: asYmd(r.landedOn), departedOn: asYmd(r.departedOn), landingCharge: num(r.landingCharge), parkingCharge: num(r.parkingCharge) }; }
  async listMovements(council: string) {
    const rows = await this.tenant.query<any>(council, `SELECT ${EnterpriseServicesService.airCols} FROM property.air_movement m LEFT JOIN property.ar_invoice i ON i.id=m.invoice_id ORDER BY (m.status='on_ground') DESC, m.landed_on DESC LIMIT 2000`);
    return rows.map(EnterpriseServicesService.airShape);
  }
  async getMovement(council: string, id: string) {
    const r = (await this.tenant.query<any>(council, `SELECT ${EnterpriseServicesService.airCols} FROM property.air_movement m LEFT JOIN property.ar_invoice i ON i.id=m.invoice_id WHERE m.id=$1`, [id]))[0];
    if (!r) throw new NotFoundException('That aircraft movement is not there.');
    return EnterpriseServicesService.airShape(r);
  }
  async recordLanding(council: string, user: string | null, dto: any) {
    const reg = trim(dto?.registration, 12)?.toUpperCase().replace(/\s+/g, '') || null;
    if (!reg || !/^[A-Z0-9-]{3,10}$/.test(reg)) throw new BadRequestException('Give the aircraft registration, for example VH-ABC.');
    const on = asYmd(dto?.landedOn) || ymd(new Date());
    if (on > ymd(new Date())) throw new BadRequestException('A landing is not recorded before it happens.');
    const mtow = Math.round(Number(dto?.mtowKg));
    if (!Number.isFinite(mtow) || mtow <= 0 || mtow > 600000) throw new BadRequestException('Give the maximum take-off weight in kilograms.');
    const name = trim(dto?.operatorName, 160) || (await this.customerName(council, dto?.customerId || null));
    if (!name) throw new BadRequestException('Name the operator to charge.');
    const onGround = (await this.tenant.query<any>(council, `SELECT 1 FROM property.air_movement WHERE registration=$1 AND status='on_ground'`, [reg]))[0];
    if (onGround) throw new BadRequestException(`${reg} is already on the ground. Record its departure first.`);
    const id = await this.tenant.withUser(council, user, async (c) => {
      const n = (await c.query(`SELECT meta.next_sequence_value('AIR_MOVEMENT') AS v`)).rows[0].v;
      return (await c.query(`INSERT INTO property.air_movement (movement_number, registration, aircraft_type, customer_id, operator_name, landed_on, mtow_kg, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [n, reg, trim(dto?.aircraftType, 60), dto?.customerId || null, name, on, mtow, user])).rows[0].id;
    });
    return this.getMovement(council, id);
  }
  /** Departure: the landing and any parking beyond the free days are charged. */
  async recordDeparture(council: string, user: string | null, id: string, dto: any) {
    const m = await this.getMovement(council, id);
    if (m.status !== 'on_ground') throw new BadRequestException('This aircraft has already departed.');
    const on = asYmd(dto?.departedOn) || ymd(new Date());
    if (on < m.landedOn!) throw new BadRequestException('An aircraft does not depart before it lands.');
    if (on > ymd(new Date())) throw new BadRequestException('A departure is not recorded before it happens.');
    const perT = await this.rate(council, 'air_per_tonne'), min = await this.rate(council, 'air_min');
    const days = daysBetween(m.landedOn!, on);
    const landing = r2(Math.max(min, (m.mtowKg / 1000) * perT));
    let parkDays = 0, parking = 0;
    if (days > 0) {
      const free = await this.rate(council, 'air_free_days'), perDay = await this.rate(council, 'air_park_day');
      parkDays = Math.max(0, days - free); parking = r2(parkDays * perDay);
    }
    const lines = [{ description: `Landing, ${m.registration} on ${m.landedOn}, ${(m.mtowKg / 1000).toFixed(1)} tonnes`, quantity: 1, unitPrice: landing }];
    if (parking > 0) lines.push({ description: `Parking, ${parkDays} day${parkDays === 1 ? '' : 's'} beyond the free period`, quantity: parkDays, unitPrice: r2(parking / parkDays) });
    const inv = await this.charge(council, user, m.customerId, m.operatorName, `Airport charges ${m.movementNumber}`, lines);
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.air_movement SET departed_on=$2, landing_charge=$3, parking_days=$4, parking_charge=$5, invoice_id=$6, status=$7, updated_at=now() WHERE id=$1`,
      [id, on, landing, parkDays, parking, inv, inv ? 'charged' : 'departed']));
    return this.getMovement(council, id);
  }

  // ---- radio advertising ------------------------------------------------------
  private static radCols = `b.id, b.booking_number AS "bookingNumber", b.customer_id AS "customerId", b.advertiser, b.script, b.slot, b.spots_per_day AS "spotsPerDay", b.start_date AS "startDate", b.end_date AS "endDate",
    b.total_spots AS "totalSpots", b.rate, b.charge, b.status, b.status_note AS "statusNote", b.booked_in_app AS "bookedInApp", i.invoice_number AS "invoiceNumber"`;
  private static radShape(r: any) { return { ...r, startDate: asYmd(r.startDate), endDate: asYmd(r.endDate), rate: num(r.rate), charge: num(r.charge), slotLabel: SLOTS[r.slot] }; }
  async listBookings(council: string, status?: string) {
    const rows = await this.tenant.query<any>(council, `SELECT ${EnterpriseServicesService.radCols} FROM property.radio_booking b LEFT JOIN property.ar_invoice i ON i.id=b.invoice_id
      WHERE ($1::text IS NULL OR b.status=$1::text) ORDER BY (b.status='requested') DESC, b.start_date DESC LIMIT 2000`, [status && ['requested', 'approved', 'declined', 'cancelled'].includes(status) ? status : null]);
    return rows.map(EnterpriseServicesService.radShape);
  }
  async getBooking(council: string, id: string) {
    const r = (await this.tenant.query<any>(council, `SELECT ${EnterpriseServicesService.radCols} FROM property.radio_booking b LEFT JOIN property.ar_invoice i ON i.id=b.invoice_id WHERE b.id=$1`, [id]))[0];
    if (!r) throw new NotFoundException('That radio booking is not there.');
    return EnterpriseServicesService.radShape(r);
  }
  /** What a booking would cost, at the slot's confirmed rate. */
  async quoteBooking(council: string, dto: any) {
    const slot = SLOTS[dto?.slot] ? dto.slot : null;
    if (!slot) throw new BadRequestException('Choose the time slot: breakfast, daytime or drive.');
    const spots = Math.round(Number(dto?.spotsPerDay));
    if (!Number.isFinite(spots) || spots < 1 || spots > 12) throw new BadRequestException('Spots a day are 1 to 12.');
    const from = asYmd(dto?.startDate), to = asYmd(dto?.endDate);
    if (!from || !to || to < from) throw new BadRequestException('Give the first and last days the advertisement runs.');
    if (from < ymd(new Date())) throw new BadRequestException('A booking starts today or later.');
    const days = daysBetween(from, to) + 1;
    const maxDays = await this.rate(council, 'radio_max_days');
    if (days > maxDays) throw new BadRequestException(`A booking runs for at most ${maxDays} days.`);
    const rate = await this.rate(council, `radio:${slot}`);
    return { slot, spotsPerDay: spots, startDate: from, endDate: to, days, totalSpots: spots * days, rate, charge: r2(spots * days * rate) };
  }
  async requestBooking(council: string, user: string | null, dto: any, opts: { residentCustomerId?: string } = {}) {
    const q = await this.quoteBooking(council, dto);
    const script = trim(dto?.script, 2000);
    if (!script) throw new BadRequestException('Write the advertisement as it is to be read.');
    const customerId = opts.residentCustomerId || dto?.customerId || null;
    const advertiser = trim(dto?.advertiser, 160) || (await this.customerName(council, customerId));
    if (!advertiser || !customerId) throw new BadRequestException('Choose the advertiser to charge.');
    const id = await this.tenant.withUser(council, user, async (c) => {
      const n = (await c.query(`SELECT meta.next_sequence_value('RADIO_BOOKING') AS v`)).rows[0].v;
      return (await c.query(`INSERT INTO property.radio_booking (booking_number, customer_id, advertiser, script, slot, spots_per_day, start_date, end_date, total_spots, rate, charge, booked_in_app, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`, [n, customerId, advertiser, script, q.slot, q.spotsPerDay, q.startDate, q.endDate, q.totalSpots, q.rate, q.charge, !!opts.residentCustomerId, user])).rows[0].id;
    });
    return this.getBooking(council, id);
  }
  async decideBooking(council: string, user: string | null, id: string, dto: any) {
    const b = await this.getBooking(council, id);
    if (b.status !== 'requested') throw new BadRequestException('This booking has already been decided.');
    if (dto?.decision === 'decline') {
      const note = trim(dto?.note, 500);
      if (!note) throw new BadRequestException('Say why the advertisement is declined. The advertiser is told.');
      await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.radio_booking SET status='declined', status_note=$2, updated_at=now() WHERE id=$1`, [id, note]));
      return this.getBooking(council, id);
    }
    if (dto?.decision !== 'approve') throw new BadRequestException('Approve or decline the advertisement.');
    if (b.endDate! < ymd(new Date())) throw new BadRequestException('The dates of this booking have passed.');
    const inv = await this.charge(council, user, b.customerId, b.advertiser, `Radio advertising ${b.bookingNumber}`,
      [{ description: `${b.totalSpots} spots, ${SLOTS[b.slot]}, ${b.startDate} to ${b.endDate}`, quantity: b.totalSpots, unitPrice: Number(b.rate) }]);
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.radio_booking SET status='approved', status_note=$2, invoice_id=$3, updated_at=now() WHERE id=$1`, [id, trim(dto?.note, 500), inv]));
    return this.getBooking(council, id);
  }
  async cancelBooking(council: string, user: string | null, id: string, dto: any, opts: { residentCustomerId?: string } = {}) {
    const b = await this.getBooking(council, id);
    if (opts.residentCustomerId && b.customerId !== opts.residentCustomerId) throw new ForbiddenException('That booking is not yours.');
    if (b.status !== 'requested') throw new BadRequestException(opts.residentCustomerId ? 'The council has decided this booking. Please call the station to change it.' : `A ${b.status} booking is not cancelled here.`);
    const note = opts.residentCustomerId ? 'Cancelled by the advertiser in the app' : trim(dto?.note, 500);
    if (!note) throw new BadRequestException('Say why the booking is cancelled.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.radio_booking SET status='cancelled', status_note=$2, updated_at=now() WHERE id=$1`, [id, note]));
    return this.getBooking(council, id);
  }
  /** The spots to be read on a day, across approved bookings. */
  async schedule(council: string, day: string) {
    const d = asYmd(day) || ymd(new Date());
    const rows = await this.tenant.query<any>(council, `SELECT booking_number AS "bookingNumber", advertiser, script, slot, spots_per_day AS "spotsPerDay" FROM property.radio_booking WHERE status='approved' AND $1::date BETWEEN start_date AND end_date ORDER BY slot, advertiser`, [d]);
    return { day: d, slots: Object.keys(SLOTS).map((s) => ({ slot: s, label: SLOTS[s], spots: rows.filter((r: any) => r.slot === s) })) };
  }

  async dashboard(council: string) {
    return (await this.tenant.query<any>(council,
      `SELECT (SELECT count(*)::int FROM property.ltr_ship_call WHERE status IN ('scheduled','working')) AS "callsAhead",
              (SELECT count(*)::int FROM property.air_movement WHERE status='on_ground') AS "aircraftOnGround",
              (SELECT count(*)::int FROM property.radio_booking WHERE status='requested') AS "radioWaiting",
              (SELECT count(*)::int FROM property.ent_rate WHERE confirmed_at IS NULL) AS "unconfirmedRates"`))[0];
  }

  // ---- the resident's side ----------------------------------------------------
  /** Ship calls still open for booking outbound cargo: the vessel and the day only. */
  async residentCalls(council: string) {
    const rows = await this.tenant.query<any>(council, `SELECT id, vessel, call_date AS "callDate" FROM property.ltr_ship_call WHERE status='scheduled' AND call_date > current_date ORDER BY call_date`);
    return rows.map((r) => ({ ...r, callDate: asYmd(r.callDate) }));
  }
  async residentMine(council: string, customerId: string) {
    const cons = await this.tenant.query<any>(council,
      `SELECT x.id, x.consignment_number AS "consignmentNumber", x.direction, x.description, x.freight_tonnes AS "freightTonnes", x.status, x.charge, c.vessel, c.call_date AS "callDate", c.status AS "callStatus", c.status_note AS "callNote"
         FROM property.ltr_consignment x JOIN property.ltr_ship_call c ON c.id=x.call_id WHERE x.customer_id=$1 ORDER BY c.call_date DESC LIMIT 100`, [customerId]);
    const air = await this.tenant.query<any>(council,
      `SELECT movement_number AS "movementNumber", registration, landed_on AS "landedOn", departed_on AS "departedOn", landing_charge AS "landingCharge", parking_days AS "parkingDays", parking_charge AS "parkingCharge", status
         FROM property.air_movement WHERE customer_id=$1 ORDER BY landed_on DESC LIMIT 100`, [customerId]);
    const radio = await this.tenant.query<any>(council,
      `SELECT id, booking_number AS "bookingNumber", script, slot, spots_per_day AS "spotsPerDay", start_date AS "startDate", end_date AS "endDate", total_spots AS "totalSpots", charge, status, status_note AS "statusNote"
         FROM property.radio_booking WHERE customer_id=$1 ORDER BY start_date DESC LIMIT 100`, [customerId]);
    return {
      consignments: cons.map((x: any) => ({ ...x, freightTonnes: Number(x.freightTonnes), charge: num(x.charge), callDate: asYmd(x.callDate), callNote: x.callStatus === 'cancelled' ? x.callNote : null })),
      landings: air.map((m: any) => ({ ...m, landedOn: asYmd(m.landedOn), departedOn: asYmd(m.departedOn), landingCharge: num(m.landingCharge), parkingCharge: num(m.parkingCharge) })),
      radio: radio.map((b: any) => ({ ...b, startDate: asYmd(b.startDate), endDate: asYmd(b.endDate), charge: num(b.charge), slotLabel: SLOTS[b.slot] })),
    };
  }
}
