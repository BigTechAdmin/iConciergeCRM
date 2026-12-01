import { BadRequestException, ConflictException, Injectable, NotFoundException, OnApplicationBootstrap } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { ArService } from '../ar/ar.service';
import { NotificationsService } from '../notifications/notifications.service';
import { MaintenanceService } from '../jobs/maintenance.service';
import { VenueService } from './venue.service';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * PROGRAMS: AGE LIMITS, WAITLISTS WITH TIMED OFFERS, ATTENDANCE AND
 * CONVERSION (M18 BR-13; migration 0399)
 *
 * A place is taken by a registration that is registered or offered. When one
 * comes free (a cancellation, a declined or lapsed offer, a bigger capacity),
 * the earliest waitlisted registration is offered it, with the program's time
 * limit to accept. An offer not accepted in time lapses and the place moves on.
 * A resident only ever sees and acts on their own participants and
 * registrations.
 * ========================================================================== */
const D = (d: any) => String(d instanceof Date ? d.toISOString() : d).slice(0, 10);

@Injectable()
export class VenueProgramsService implements OnApplicationBootstrap {
  constructor(private readonly tenant: TenantService, private readonly venue: VenueService, private readonly ar: ArService,
              private readonly notifications: NotificationsService, private readonly maintenance: MaintenanceService) {}

  onApplicationBootstrap(): void {
    this.maintenance.onCouncilTick('venue.program_offers', async (council) => { await this.sweepOffers(council).catch(() => undefined); });
  }

  /* ---- Programs (staff) --------------------------------------------------------------- */
  async programs(council: string, q: any = {}) {
    await this.sweepOffers(council);
    return this.tenant.query(council,
      `SELECT p.id, p.code, p.name, p.description, p.venue_id AS "venueId", v.name AS venue, p.min_age AS "minAge", p.max_age AS "maxAge", p.capacity, p.fee, p.offer_hours AS "offerHours", p.registrations_open AS "registrationsOpen",
              (SELECT min(starts_at) FROM property.venue_program_session s WHERE s.program_id=p.id) AS "firstSession",
              (SELECT count(*)::int FROM property.venue_program_session s WHERE s.program_id=p.id) AS sessions,
              (SELECT count(*)::int FROM property.venue_program_registration r WHERE r.program_id=p.id AND r.status IN ('registered','offered')) AS taken,
              (SELECT count(*)::int FROM property.venue_program_registration r WHERE r.program_id=p.id AND r.status='waitlisted') AS waitlisted
         FROM property.venue_program p LEFT JOIN property.venue v ON v.id=p.venue_id
        WHERE ($1::boolean IS NOT TRUE OR p.registrations_open) ORDER BY "firstSession" NULLS LAST, p.name`, [q.openOnly === true || q.openOnly === 'true' ? true : null]);
  }
  async saveProgram(council: string, user: string | null, dto: any) {
    if (!String(dto.name || '').trim()) throw new BadRequestException('Name the program.');
    const cap = Number(dto.capacity);
    if (!(cap > 0)) throw new BadRequestException('Give the number of places.');
    const n = (v: any) => (v == null || v === '' ? null : Number(v));
    const minA = n(dto.minAge), maxA = n(dto.maxAge);
    if ((minA != null && !(minA >= 0)) || (maxA != null && !(maxA >= 0)) || (minA != null && maxA != null && minA > maxA)) throw new BadRequestException('The youngest age cannot be above the oldest.');
    const sessions: any[] = Array.isArray(dto.sessions) ? dto.sessions : [];
    for (const s of sessions) if (!s.startsAt || !s.endsAt || !(new Date(s.endsAt) > new Date(s.startsAt))) throw new BadRequestException('Each session has a start and a later end.');
    const code = String(dto.code || dto.name).trim().toUpperCase().replace(/[^A-Z0-9]+/g, '-').slice(0, 30);
    const id = await this.tenant.withUser(council, user, async (c) => {
      const vals = [code, String(dto.name).trim(), dto.description || null, dto.venueId || null, minA, maxA, Math.floor(cap), r2(dto.fee || 0), Number(dto.offerHours || 48), dto.registrationsOpen !== false];
      let pid = dto.id;
      if (pid) {
        const r = await c.query(`UPDATE property.venue_program SET code=$2, name=$3, description=$4, venue_id=$5, min_age=$6, max_age=$7, capacity=$8, fee=$9, offer_hours=$10, registrations_open=$11 WHERE id=$1`, [pid, ...vals]);
        if (!r.rowCount) throw new NotFoundException('There is no such program.');
      } else {
        pid = (await c.query(`INSERT INTO property.venue_program (code, name, description, venue_id, min_age, max_age, capacity, fee, offer_hours, registrations_open, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`, [...vals, user]).catch((e: any) => {
          if (e?.code === '23505') throw new ConflictException(`There is already a program with the code ${code}.`); throw e; })).rows[0].id;
      }
      if (Array.isArray(dto.sessions)) {
        await c.query(`DELETE FROM property.venue_program_session WHERE program_id=$1 AND id NOT IN (SELECT session_id FROM property.venue_program_attendance)`, [pid]);
        for (const s of sessions) await c.query(`INSERT INTO property.venue_program_session (program_id, starts_at, ends_at) VALUES ($1,$2,$3)`, [pid, s.startsAt, s.endsAt]);
      }
      return pid;
    });
    await this.offerFreePlaces(council, null, id);
    return { id, code };
  }
  async getProgram(council: string, id: string) {
    await this.sweepOffers(council);
    const [p] = await this.tenant.query<any>(council, `SELECT * FROM property.venue_program WHERE id=$1`, [id]);
    if (!p) throw new NotFoundException('There is no such program.');
    const sessions = await this.tenant.query<any>(council, `SELECT id, starts_at AS "startsAt", ends_at AS "endsAt" FROM property.venue_program_session WHERE program_id=$1 ORDER BY starts_at`, [id]);
    const regs = await this.tenant.query<any>(council,
      `SELECT r.id, r.status, r.waitlisted_at AS "waitlistedAt", r.offer_expires_at AS "offerExpiresAt", r.created_at AS "createdAt", pa.first_name || ' ' || pa.last_name AS participant, pa.date_of_birth AS dob, cu.full_name AS parent, r.fee_invoice_id AS "feeInvoiceId",
              (SELECT count(*)::int FROM property.venue_program_attendance a WHERE a.registration_id=r.id AND a.present) AS attended
         FROM property.venue_program_registration r JOIN property.venue_participant pa ON pa.id=r.participant_id JOIN property.customer cu ON cu.id=r.customer_id
        WHERE r.program_id=$1 ORDER BY CASE r.status WHEN 'registered' THEN 1 WHEN 'offered' THEN 2 WHEN 'waitlisted' THEN 3 ELSE 4 END, COALESCE(r.waitlisted_at, r.created_at)`, [id]);
    const first = sessions[0]?.startsAt || new Date();
    return { id: p.id, code: p.code, name: p.name, description: p.description, venueId: p.venue_id, minAge: p.min_age, maxAge: p.max_age, capacity: p.capacity, fee: Number(p.fee), offerHours: p.offer_hours, registrationsOpen: p.registrations_open,
      sessions, registrations: regs.map((r) => ({ ...r, ageAtStart: this.age(r.dob, first), dob: undefined })) };
  }
  private age(dob: any, at: any) {
    const b = new Date(D(dob) + 'T00:00:00Z'), a = new Date(D(at) + 'T00:00:00Z');
    let y = a.getUTCFullYear() - b.getUTCFullYear();
    if (a.getUTCMonth() < b.getUTCMonth() || (a.getUTCMonth() === b.getUTCMonth() && a.getUTCDate() < b.getUTCDate())) y--;
    return y;
  }

  /* ---- Participants (a parent's own) ------------------------------------------------- */
  participants(council: string, customerId: string) {
    return this.tenant.query(council, `SELECT id, first_name AS "firstName", last_name AS "lastName", date_of_birth::text AS "dateOfBirth", notes FROM property.venue_participant WHERE customer_id=$1 ORDER BY first_name`, [customerId]);
  }
  async saveParticipant(council: string, customerId: string, dto: any) {
    if (!String(dto.firstName || '').trim() || !String(dto.lastName || '').trim()) throw new BadRequestException('Give the participant\'s first and last name.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dto.dateOfBirth || '') || D(dto.dateOfBirth) > new Date().toISOString().slice(0, 10)) throw new BadRequestException('Give the participant\'s date of birth.');
    return this.tenant.withUser(council, null, async (c) => {
      if (dto.id) {
        const r = await c.query(`UPDATE property.venue_participant SET first_name=$3, last_name=$4, date_of_birth=$5, notes=$6 WHERE id=$1 AND customer_id=$2`, [dto.id, customerId, String(dto.firstName).trim(), String(dto.lastName).trim(), dto.dateOfBirth, dto.notes || null]);
        if (!r.rowCount) throw new NotFoundException('That participant is not on your account.');
        return { id: dto.id };
      }
      return { id: (await c.query(`INSERT INTO property.venue_participant (customer_id, first_name, last_name, date_of_birth, notes) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [customerId, String(dto.firstName).trim(), String(dto.lastName).trim(), dto.dateOfBirth, dto.notes || null])).rows[0].id };
    });
  }

  /* ---- Registering, the waitlist and offers ------------------------------------------ */
  private async taken(c: any, programId: string) {
    return Number((await c.query(`SELECT count(*) AS n FROM property.venue_program_registration WHERE program_id=$1 AND status IN ('registered','offered')`, [programId])).rows[0].n);
  }
  /** Registers a participant, refusing one outside the age range with the
   *  reason. A full program puts them on the waitlist. */
  async register(council: string, who: { customerId: string; userId?: string | null }, dto: any) {
    await this.sweepOffers(council);
    const [p] = await this.tenant.query<any>(council, `SELECT * FROM property.venue_program WHERE id=$1`, [dto.programId]);
    if (!p) throw new NotFoundException('There is no such program.');
    if (!p.registrations_open) throw new ConflictException('Registrations for this program are closed.');
    const [pa] = await this.tenant.query<any>(council, `SELECT * FROM property.venue_participant WHERE id=$1 AND customer_id=$2`, [dto.participantId, who.customerId]);
    if (!pa) throw new NotFoundException('That participant is not on this account.');
    const [first] = await this.tenant.query<any>(council, `SELECT min(starts_at) AS s FROM property.venue_program_session WHERE program_id=$1`, [p.id]);
    const age = this.age(pa.date_of_birth, first?.s || new Date());
    if ((p.min_age != null && age < p.min_age) || (p.max_age != null && age > p.max_age)) {
      const range = p.min_age != null && p.max_age != null ? `${p.min_age} to ${p.max_age}` : p.min_age != null ? `${p.min_age} and over` : `up to ${p.max_age}`;
      throw new BadRequestException(`${pa.first_name} will be ${age} when ${p.name} starts. This program is for ages ${range}, so ${pa.first_name} cannot be registered.`);
    }
    const res = await this.tenant.withUser(council, who.userId || null, async (c) => {
      await c.query(`SELECT pg_advisory_xact_lock(hashtext($1)::bigint)`, [`program:${p.id}`]);
      const full = (await this.taken(c, p.id)) >= Number(p.capacity);
      const r = await c.query(`INSERT INTO property.venue_program_registration (program_id, participant_id, customer_id, status, waitlisted_at, was_waitlisted, accepted_at) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [p.id, pa.id, who.customerId, full ? 'waitlisted' : 'registered', full ? new Date() : null, full, full ? null : new Date()]).catch((e: any) => {
          if (e?.code === '23505') throw new ConflictException(`${pa.first_name} is already registered or waiting for this program.`); throw e; });
      return { id: r.rows[0].id, status: full ? 'waitlisted' : 'registered' };
    });
    let invoiceId: string | null = null;
    if (res.status === 'registered') invoiceId = await this.invoice(council, who.userId || null, res.id);
    const position = res.status === 'waitlisted' ? Number((await this.tenant.query<any>(council, `SELECT count(*) AS n FROM property.venue_program_registration WHERE program_id=$1 AND status='waitlisted' AND waitlisted_at <= (SELECT waitlisted_at FROM property.venue_program_registration WHERE id=$2)`, [p.id, res.id]))[0].n) : null;
    return { ...res, position, feeInvoiceId: invoiceId };
  }
  private async invoice(council: string, user: string | null, regId: string): Promise<string | null> {
    const [r] = await this.tenant.query<any>(council, `SELECT r.*, p.fee, p.name, p.code, pa.first_name, pa.last_name FROM property.venue_program_registration r JOIN property.venue_program p ON p.id=r.program_id JOIN property.venue_participant pa ON pa.id=r.participant_id WHERE r.id=$1`, [regId]);
    if (!r || !(Number(r.fee) > 0) || r.fee_invoice_id) return r?.fee_invoice_id || null;
    const inv = await this.ar.createInvoice(council, user, { debtorId: await this.venue.debtorForCustomer(council, user, r.customer_id), description: `${r.name} (${r.code}): ${r.first_name} ${r.last_name}`,
      lines: [{ description: `Program fee: ${r.name} for ${r.first_name}`, quantity: 1, unitPrice: r2(Number(r.fee) / 1.1), taxable: true, revenueAccountCode: '4400' }] });
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.venue_program_registration SET fee_invoice_id=$2 WHERE id=$1`, [regId, inv.id]));
    return inv.id;
  }
  /** Offers every free place to the earliest waiting, telling each by email
   *  (and text where they have it switched on). */
  async offerFreePlaces(council: string, user: string | null, programId: string) {
    const offered = await this.tenant.withUser(council, user, async (c) => {
      await c.query(`SELECT pg_advisory_xact_lock(hashtext($1)::bigint)`, [`program:${programId}`]);
      const p = (await c.query(`SELECT * FROM property.venue_program WHERE id=$1`, [programId])).rows[0];
      if (!p) return [];
      const free = Number(p.capacity) - (await this.taken(c, programId));
      if (free <= 0) return [];
      const next = (await c.query(`SELECT r.id, r.customer_id, pa.first_name FROM property.venue_program_registration r JOIN property.venue_participant pa ON pa.id=r.participant_id WHERE r.program_id=$1 AND r.status='waitlisted' ORDER BY r.waitlisted_at, r.created_at LIMIT $2`, [programId, free])).rows;
      const out: any[] = [];
      for (const n of next) {
        const exp = new Date(Date.now() + Number(p.offer_hours) * 3600000);
        await c.query(`UPDATE property.venue_program_registration SET status='offered', offered_at=now(), offer_expires_at=$2 WHERE id=$1`, [n.id, exp]);
        await c.query(`INSERT INTO property.venue_program_offer (registration_id, expires_at) VALUES ($1,$2)`, [n.id, exp]);
        out.push({ ...n, exp, program: p.name });
      }
      return out;
    });
    for (const o of offered) {
      await this.notifications.notifyCustomer(council, { customerId: o.customer_id, categoryCode: 'service_updates', title: `A place in ${o.program} for ${o.first_name}`,
        body: `A place has come up in ${o.program} for ${o.first_name}. Accept it in the app by ${o.exp.toLocaleString('en-AU')}, or it will be offered to the next person on the waitlist.`, moduleCode: 'venue', sourceRecordId: o.id } as any).catch(() => undefined);
    }
    return offered.length;
  }
  /** Lapses offers not accepted in time and moves each place on. */
  async sweepOffers(council: string) {
    const lapsed = await this.tenant.withUser(council, null, async (c) => {
      const r = await c.query(`UPDATE property.venue_program_registration SET status='lapsed' WHERE status='offered' AND offer_expires_at <= now() RETURNING id, program_id`);
      for (const x of r.rows) await c.query(`UPDATE property.venue_program_offer SET outcome='lapsed', outcome_at=now() WHERE registration_id=$1 AND outcome IS NULL`, [x.id]);
      return r.rows;
    }).catch(() => [] as any[]);
    for (const pid of new Set(lapsed.map((x: any) => x.program_id))) await this.offerFreePlaces(council, null, pid as string);
    return { lapsed: lapsed.length };
  }
  private async ownReg(council: string, customerId: string | null, id: string) {
    const [r] = await this.tenant.query<any>(council, `SELECT * FROM property.venue_program_registration WHERE id=$1 AND ($2::uuid IS NULL OR customer_id=$2)`, [id, customerId]);
    if (!r) throw new NotFoundException('That registration is not on your account.');
    return r;
  }
  async acceptOffer(council: string, customerId: string, id: string) {
    await this.sweepOffers(council);
    const r = await this.ownReg(council, customerId, id);
    if (r.status !== 'offered') throw new ConflictException(r.status === 'lapsed' ? 'This offer has lapsed and the place has gone to the next person.' : 'There is no offer to accept.');
    await this.tenant.withUser(council, null, async (c) => {
      await c.query(`UPDATE property.venue_program_registration SET status='registered', accepted_at=now() WHERE id=$1`, [id]);
      await c.query(`UPDATE property.venue_program_offer SET outcome='accepted', outcome_at=now() WHERE registration_id=$1 AND outcome IS NULL`, [id]);
    });
    return { status: 'registered', feeInvoiceId: await this.invoice(council, null, id) };
  }
  async declineOffer(council: string, customerId: string, id: string) {
    const r = await this.ownReg(council, customerId, id);
    if (r.status !== 'offered') throw new ConflictException('There is no offer to decline.');
    await this.tenant.withUser(council, null, async (c) => {
      await c.query(`UPDATE property.venue_program_registration SET status='declined' WHERE id=$1`, [id]);
      await c.query(`UPDATE property.venue_program_offer SET outcome='declined', outcome_at=now() WHERE registration_id=$1 AND outcome IS NULL`, [id]);
    });
    await this.offerFreePlaces(council, null, r.program_id);
    return { status: 'declined' };
  }
  /** Cancels a registration (the resident's own, or by staff), freeing the
   *  place for the next person waiting. */
  async cancel(council: string, who: { customerId?: string | null; userId?: string | null }, id: string) {
    const r = await this.ownReg(council, who.customerId || null, id);
    if (!['registered', 'waitlisted', 'offered'].includes(r.status)) throw new ConflictException(`This registration is already ${r.status}.`);
    await this.tenant.withUser(council, who.userId || null, (c) => c.query(`UPDATE property.venue_program_registration SET status='cancelled', cancelled_at=now() WHERE id=$1`, [id]));
    if (r.fee_invoice_id) await this.ar.cancelInvoice(council, who.userId || null, r.fee_invoice_id).catch(() => undefined);
    const offered = r.status === 'waitlisted' ? 0 : await this.offerFreePlaces(council, who.userId || null, r.program_id);
    return { status: 'cancelled', offeredTo: offered };
  }
  async myRegistrations(council: string, customerId: string) {
    await this.sweepOffers(council);
    return this.tenant.query(council,
      `SELECT r.id, r.status, r.offer_expires_at AS "offerExpiresAt", p.id AS "programId", p.name AS program, pa.first_name || ' ' || pa.last_name AS participant, p.fee,
              (SELECT min(starts_at) FROM property.venue_program_session s WHERE s.program_id=p.id) AS "firstSession", r.fee_invoice_id AS "feeInvoiceId"
         FROM property.venue_program_registration r JOIN property.venue_program p ON p.id=r.program_id JOIN property.venue_participant pa ON pa.id=r.participant_id
        WHERE r.customer_id=$1 ORDER BY r.created_at DESC`, [customerId]);
  }

  /* ---- Attendance and the conversion report ------------------------------------------ */
  async markAttendance(council: string, user: string | null, sessionId: string, marks: any[]) {
    const [s] = await this.tenant.query<any>(council, `SELECT program_id FROM property.venue_program_session WHERE id=$1`, [sessionId]);
    if (!s) throw new NotFoundException('There is no such session.');
    await this.tenant.withUser(council, user, async (c) => {
      for (const m of Array.isArray(marks) ? marks : []) {
        const ok = (await c.query(`SELECT 1 FROM property.venue_program_registration WHERE id=$1 AND program_id=$2 AND status='registered'`, [m.registrationId, s.program_id])).rowCount;
        if (!ok) throw new BadRequestException('Attendance is marked for registered participants of this program only.');
        await c.query(`INSERT INTO property.venue_program_attendance (registration_id, session_id, present, marked_by) VALUES ($1,$2,$3,$4) ON CONFLICT (registration_id, session_id) DO UPDATE SET present=EXCLUDED.present, marked_by=EXCLUDED.marked_by, marked_at=now()`, [m.registrationId, sessionId, !!m.present, user]);
      }
    });
    return this.tenant.query(council, `SELECT a.registration_id AS "registrationId", a.present FROM property.venue_program_attendance a WHERE a.session_id=$1`, [sessionId]);
  }
  async conversionReport(council: string, q: any = {}) {
    const rows = await this.tenant.query<any>(council,
      `SELECT p.id, p.code, p.name, p.capacity,
              count(r.*) FILTER (WHERE r.status='registered')::int AS registered,
              count(r.*) FILTER (WHERE r.was_waitlisted)::int AS "joinedWaitlist",
              count(r.*) FILTER (WHERE r.status='waitlisted')::int AS "stillWaiting",
              (SELECT count(*)::int FROM property.venue_program_offer o JOIN property.venue_program_registration rr ON rr.id=o.registration_id WHERE rr.program_id=p.id) AS offers,
              (SELECT count(*)::int FROM property.venue_program_offer o JOIN property.venue_program_registration rr ON rr.id=o.registration_id WHERE rr.program_id=p.id AND o.outcome='accepted') AS accepted,
              (SELECT count(*)::int FROM property.venue_program_offer o JOIN property.venue_program_registration rr ON rr.id=o.registration_id WHERE rr.program_id=p.id AND o.outcome='declined') AS declined,
              (SELECT count(*)::int FROM property.venue_program_offer o JOIN property.venue_program_registration rr ON rr.id=o.registration_id WHERE rr.program_id=p.id AND o.outcome='lapsed') AS lapsed,
              (SELECT count(*)::int FROM property.venue_program_attendance a JOIN property.venue_program_registration rr ON rr.id=a.registration_id WHERE rr.program_id=p.id AND a.present) AS attendances
         FROM property.venue_program p LEFT JOIN property.venue_program_registration r ON r.program_id=p.id
        WHERE ($1::uuid IS NULL OR p.id=$1) GROUP BY p.id ORDER BY p.name`, [q.programId || null]);
    return rows.map((r) => ({ ...r, conversionPct: r.joinedWaitlist ? Math.round((r.accepted / r.joinedWaitlist) * 1000) / 10 : null }));
  }
}
