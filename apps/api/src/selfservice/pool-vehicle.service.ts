import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { PlantService } from '../plant/plant.service';
import { FleetService } from '../fleet/fleet.service';

/* =============================================================================
 * POOL VEHICLE BOOKINGS (WP10.22; migration 0433)
 *
 * Any member of staff books a pool vehicle from My Workspace: a time, a
 * purpose and a destination. Two bookings of one vehicle cannot overlap (the
 * database's exclusion constraint, translated here into a sentence). The
 * odometer is recorded at collection and return, and the return reading goes
 * on the vehicle's meter. The fleet officer's view of every booking is served
 * from the plant module.
 * ========================================================================== */
const trim = (v: any) => { const s = v == null ? '' : String(v).trim(); return s || null; };
const iso = (v: any) => (v ? new Date(v instanceof Date ? v : String(v)).toISOString() : null);

@Injectable()
export class PoolVehicleService {
  constructor(private readonly tenant: TenantService, private readonly plant: PlantService, private readonly fleet: FleetService) {}

  private async me(council: string, user: string | null) {
    if (!user) throw new ForbiddenException('Sign in first.');
    const [e] = await this.tenant.query<any>(council, `SELECT id FROM property.employee WHERE app_user_id=$1 AND status <> 'terminated' ORDER BY employee_number LIMIT 1`, [user]);
    return e?.id || null;
  }
  private span(dto: any) {
    const s = Date.parse(String(dto?.startsAt || '')); const e = Date.parse(String(dto?.endsAt || ''));
    if (Number.isNaN(s) || Number.isNaN(e)) throw new BadRequestException('Give when you need the vehicle from and until.');
    if (e <= s) throw new BadRequestException('The booking has to end after it starts.');
    if (e - s > 14 * 86400000) throw new BadRequestException('A pool vehicle is booked for at most fourteen days. Talk to the fleet officer about a longer allocation.');
    if (s < Date.now() - 3600000) throw new BadRequestException('A booking cannot start in the past.');
    return { from: new Date(s).toISOString(), to: new Date(e).toISOString() };
  }

  /** The pool vehicles, each marked free or not for the time asked about. */
  async available(council: string, q: any) {
    const { from, to } = this.span(q);
    const rows = await this.tenant.query<any>(council,
      `SELECT p.id, p.plant_number AS "plantNumber", p.name, p.registration, p.make, p.model, p.depot,
              NOT EXISTS (SELECT 1 FROM property.pool_vehicle_booking b WHERE b.plant_id=p.id AND b.status IN ('booked','out')
                            AND tstzrange(b.starts_at, b.ends_at) && tstzrange($1::timestamptz, $2::timestamptz)) AS free
         FROM property.plant p
        WHERE p.is_pool_vehicle AND p.status NOT IN ('decommissioned','disposed')
        ORDER BY p.depot NULLS LAST, p.plant_number`, [from, to]);
    /* Build 43: a vehicle in the workshop or due for a service is shown, but not
       offered, with the reason; and the person asking is told whether they may
       drive it at all. */
    for (const v of rows) {
      const block = await this.fleet.vehicleBlock(council, v.id, to).catch(() => null);
      if (block) { v.free = false; v.blocked = block; }
    }
    return { from, to, vehicles: rows };
  }

  async book(council: string, user: string | null, dto: any) {
    const { from, to } = this.span(dto);
    const purpose = trim(dto?.purpose);
    if (!purpose) throw new BadRequestException('Say what the vehicle is needed for.');
    const [p] = await this.tenant.query<any>(council, `SELECT id, plant_number, is_pool_vehicle, status FROM property.plant WHERE id=$1`, [dto?.plantId]);
    if (!p || !p.is_pool_vehicle) throw new BadRequestException('That is not a pool vehicle.');
    if (['decommissioned', 'disposed'].includes(p.status)) throw new BadRequestException(`${p.plant_number} is no longer in service.`);
    /* Build 43 (BKG-08): the vehicle must be fit to go, and the driver eligible. */
    const block = await this.fleet.vehicleBlock(council, p.id, to);
    if (block) throw new BadRequestException(`${block} It cannot be booked until it is back in service.`);
    const check = await this.fleet.driverCheck(council, user, p.id, to);
    if (!check.eligible) throw new BadRequestException(`You cannot book ${p.plant_number}: ${check.reasons.join(' ')}`);
    const emp = await this.me(council, user);
    let made: any;
    try {
      made = await this.tenant.withUser(council, user, async (c) => {
        const num = (await c.query(`SELECT meta.next_sequence_value('POOL_BOOKING_NUMBER') AS v`)).rows[0].v;
        const r = await c.query(
          `INSERT INTO property.pool_vehicle_booking (booking_number, plant_id, employee_id, booked_by, starts_at, ends_at, purpose, destination)
           VALUES ($1,$2,$3,$4,$5::timestamptz,$6::timestamptz,$7,$8) RETURNING id`, [num, p.id, emp, user, from, to, purpose, trim(dto?.destination)]);
        return { id: r.rows[0].id, bookingNumber: num, plantNumber: p.plant_number, startsAt: from, endsAt: to };
      });
    } catch (e: any) {
      if (e?.code === '23P01') throw new BadRequestException(`${p.plant_number} is already booked for some of that time. Choose another vehicle or another time.`);
      throw e;
    }
    await this.fleet.afterBooked(council, made.id);
    return made;
  }

  private shape(r: any) {
    return { id: r.id, bookingNumber: r.booking_number, plantId: r.plant_id, plantNumber: r.plant_number, vehicle: r.name, registration: r.registration,
      startsAt: iso(r.starts_at), endsAt: iso(r.ends_at), purpose: r.purpose, destination: r.destination, status: r.status,
      odometerOut: r.odometer_out == null ? null : Number(r.odometer_out), odometerIn: r.odometer_in == null ? null : Number(r.odometer_in),
      kilometres: r.odometer_in != null && r.odometer_out != null ? Number(r.odometer_in) - Number(r.odometer_out) : null, bookedBy: r.booked_by_name || null,
      keyStatus: r.key_status || 'not_issued', keyLate: !!r.key_late, keyError: r.key_error || null, calendarError: r.calendar_error || null, inCalendar: !!r.calendar_event_id };
  }

  async mine(council: string, user: string | null) {
    const rows = await this.tenant.query<any>(council,
      `SELECT b.*, p.plant_number, p.name, p.registration FROM property.pool_vehicle_booking b JOIN property.plant p ON p.id=b.plant_id
        WHERE b.booked_by=$1 ORDER BY b.starts_at DESC LIMIT 100`, [user]);
    return rows.map((r) => this.shape(r));
  }

  private async own(council: string, user: string | null, id: string) {
    const [b] = await this.tenant.query<any>(council, `SELECT * FROM property.pool_vehicle_booking WHERE id=$1`, [id]);
    if (!b || b.booked_by !== user) throw new NotFoundException('That booking is not yours.');
    return b;
  }

  async cancel(council: string, user: string | null, id: string, dto: any) {
    const b = await this.own(council, user, id);
    if (b.status !== 'booked') throw new BadRequestException(`A booking that is ${b.status} cannot be cancelled.`);
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.pool_vehicle_booking SET status='cancelled', cancel_reason=$2 WHERE id=$1`, [id, trim(dto?.reason) || 'Cancelled by the person who booked it']));
    await this.fleet.afterCancelled(council, id);
    return { id, status: 'cancelled' };
  }

  async collect(council: string, user: string | null, id: string, dto: any) {
    const b = await this.own(council, user, id);
    if (b.status !== 'booked') throw new BadRequestException(`A booking that is ${b.status} cannot be collected.`);
    const odo = Number(dto?.odometer);
    if (!(odo >= 0)) throw new BadRequestException('Give the odometer reading as you collect the vehicle.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.pool_vehicle_booking SET status='out', odometer_out=$2, collected_at=now() WHERE id=$1`, [id, odo]));
    return { id, status: 'out' };
  }

  async return(council: string, user: string | null, id: string, dto: any) {
    const b = await this.own(council, user, id);
    if (b.status !== 'out') throw new BadRequestException('Only a vehicle that was collected can be returned.');
    const odo = Number(dto?.odometer);
    if (!(odo >= 0)) throw new BadRequestException('Give the odometer reading as you return the vehicle.');
    if (b.odometer_out != null && odo < Number(b.odometer_out)) throw new BadRequestException(`The reading is below the ${Number(b.odometer_out)} it was collected at.`);
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.pool_vehicle_booking SET status='returned', odometer_in=$2, returned_at=now(), return_note=$3 WHERE id=$1`, [id, odo, trim(dto?.note)]));
    const meter = await this.plant.addMeterReading(council, user, { plantId: b.plant_id, reading: odo, note: `Returned from pool booking ${b.booking_number}` }).then(() => true).catch(() => false);
    return { id, status: 'returned', kilometres: b.odometer_out != null ? odo - Number(b.odometer_out) : null, meterRecorded: meter };
  }

  /** The fleet officer's view. */
  async all(council: string, q: any = {}) {
    const p: any[] = []; const where: string[] = [];
    if (q.plantId) { p.push(q.plantId); where.push(`b.plant_id=$${p.length}`); }
    if (q.status) { p.push(q.status); where.push(`b.status=$${p.length}`); }
    const rows = await this.tenant.query<any>(council,
      `SELECT b.*, p.plant_number, p.name, p.registration, u.display_name AS booked_by_name FROM property.pool_vehicle_booking b JOIN property.plant p ON p.id=b.plant_id
         LEFT JOIN platform.app_user u ON u.id=b.booked_by ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY b.starts_at DESC LIMIT 500`, p);
    return rows.map((r) => this.shape(r));
  }

  async setPool(council: string, user: string | null, plantId: string, dto: any) {
    const r = await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.plant SET is_pool_vehicle=$2 WHERE id=$1 RETURNING plant_number`, [plantId, dto?.isPoolVehicle === true]));
    if (!r.rowCount) throw new NotFoundException('That plant item is not there.');
    return { id: plantId, isPoolVehicle: dto?.isPoolVehicle === true };
  }
}
