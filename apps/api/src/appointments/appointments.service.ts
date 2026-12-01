import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { CommunicationsService } from '../communications/communications.service';
import { NotificationsService } from '../notifications/notifications.service';
import { RegisterCount } from '../common/register-cap';
import { M365Service } from '../m365/m365.service';

/* The row ceiling the appointment register applies, named once so the list read
   and the count endpoint beside it cannot drift apart. */
const APPOINTMENTS_CAP = 1000;

/**
 * Customer Appointments (Concierge) — staff book an appointment for a customer
 * with a council host (Mayor, Deputy Mayor, GM, a named officer …) at a
 * start/end time with a subject. The lifecycle is Pending Confirmation →
 * Confirmed → Checked in → Checked out, plus Cancelled / No show. A host can't be
 * double-booked (overlap is refused unless the officer explicitly overrides).
 */
// Statuses that still hold the host's slot (block double-booking).
const BLOCKING = ['pending_confirmation', 'confirmed', 'checked_in'];
const ALL_STATUSES = ['pending_confirmation', 'confirmed', 'checked_in', 'checked_out', 'cancelled', 'no_show'];

@Injectable()
export class AppointmentsService {
  // EmailService and BrandService are deliberately gone: this module no longer
  // composes an email of its own. Every message it sends a resident goes through
  // NotificationsService, which is the one path that checks consent, honours the
  // resident's channel choices and applies the council's own wording.
  constructor(private readonly m365: M365Service, private readonly tenant: TenantService, private readonly comms: CommunicationsService,
              private readonly notifications: NotificationsService) {}

  /** An appointment time as a person writes it — "Thursday 12 March 2026, 10:30 am"
   *  in local time. The stored value is a timestamptz; showing a resident the raw
   *  UTC instant would have them turning up an hour out twice a year. */
  private longWhen(v: any): string {
    if (!v) return '';
    const d = new Date(v);
    if (isNaN(d.getTime())) return '';
    try {
      return d.toLocaleString('en-AU', {
        timeZone: 'Australia/Sydney', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
        hour: 'numeric', minute: '2-digit',
      });
    } catch { return String(v); }
  }

  /**
   * Tell the customer that their appointment has changed.
   *
   * Raised AFTER the change has been committed and OUTSIDE its transaction,
   * deliberately: the appointment is the thing that matters, and a failure to
   * notify must never roll back a time the customer has already been given at the
   * counter. (`notifyCustomer` never throws either — it logs and returns.)
   */
  private async notifyAppointment(council: string, a: any, headline: string, body: string,
                                  ev?: { key: string; merge?: Record<string, any>; withInvite?: boolean }) {
    if (!a?.customerId) return;
    await this.notifications.notifyCustomer(council, {
      customerId: a.customerId,
      categoryCode: 'service_updates',
      topicCode: 'appointments',
      title: `${a.appointmentNumber} — ${headline}`,
      body,
      eventKey: ev?.key || null,
      // The values every appointment template can rely on, filled in once here
      // so no call site has to remember them, plus whatever its own event adds.
      merge: ev ? {
        reference: a.appointmentNumber,
        serviceName: a.subject || `appointment with ${a.host || 'the council'}`,
        startsAt: this.longWhen(a.startAt) || '',
        location: a.location || '',
        ...(ev.merge || {}),
      } : null,
      // The calendar invite. It is not wording, so it rides the email whether or
      // not the council has written a template for this event.
      attachments: ev?.withInvite
        ? [{ filename: `appointment-${a.appointmentNumber}.ics`, content: this.buildIcs(a), contentType: 'text/calendar' }]
        : null,
      // The resident app lists appointments on one screen rather than giving each
      // its own route, so the link lands there and takes no parameters.
      linkScreen: 'Appointments',
      linkParams: {},
      moduleCode: 'appointment',
      sourceRecordId: a.id,
    });
  }

  // ---- Hosts (who an appointment can be booked with) ------------------------
  listHosts(council: string, opts: { activeOnly?: boolean } = {}) {
    return this.tenant.query<any>(council,
      `SELECT id, name, title, is_active AS "isActive", sort_order AS "sortOrder",
              available_days AS "availableDays", to_char(available_from,'HH24:MI') AS "availableFrom",
              to_char(available_to,'HH24:MI') AS "availableTo", slot_minutes AS "slotMinutes",
              min_notice_hours AS "minNoticeHours"${opts.activeOnly ? '' : `, calendar_upn AS "calendarUpn"`}
         FROM property.appointment_host ${opts.activeOnly ? 'WHERE is_active' : ''}
        ORDER BY sort_order, name`);
  }

  async saveHost(council: string, user: string | null, dto: any) {
    const name = String(dto.name || '').trim();
    if (!name) throw new BadRequestException('Enter a name for the appointment host');
    // Availability is optional on the way in — an omitted field keeps what the host
    // already has, so a screen that only renames somebody cannot silently make them
    // available seven days a week.
    const days = dto.availableDays !== undefined ? AppointmentsService.normaliseDays(dto.availableDays) : null;
    if (days !== null && !days) throw new BadRequestException('Choose at least one day this host is available');
    const hm = (v: any) => { const s = String(v || '').trim(); return /^\d{1,2}:\d{2}$/.test(s) ? s : null; };
    const from = dto.availableFrom !== undefined ? hm(dto.availableFrom) : null;
    const to = dto.availableTo !== undefined ? hm(dto.availableTo) : null;
    if (from && to && AppointmentsService.hmToMin(to) <= AppointmentsService.hmToMin(from)) {
      throw new BadRequestException('The end of the availability window must be after its start');
    }
    const slot = dto.slotMinutes !== undefined && dto.slotMinutes !== '' ? Math.min(120, Math.max(5, Math.round(Number(dto.slotMinutes) || 30))) : null;
    const notice = dto.minNoticeHours !== undefined && dto.minNoticeHours !== '' ? Math.max(0, Math.round(Number(dto.minNoticeHours) || 0)) : null;
    /* The Microsoft 365 mailbox whose calendar this host's appointments go into
       (WP17.15). Omitted keeps it; an empty string clears it. */
    const upn = dto.calendarUpn === undefined ? undefined : String(dto.calendarUpn || '').trim().toLowerCase();
    if (upn && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(upn)) throw new BadRequestException('Give the calendar as the host\'s Microsoft 365 email address');
    const saved = await this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        await c.query(
          `UPDATE property.appointment_host SET name=$2, title=$3, is_active=$4, sort_order=$5,
             available_days=COALESCE($6, available_days), available_from=COALESCE($7::time, available_from),
             available_to=COALESCE($8::time, available_to), slot_minutes=COALESCE($9, slot_minutes),
             min_notice_hours=COALESCE($10, min_notice_hours)
           WHERE id=$1`,
          [dto.id, name, dto.title || null, dto.isActive !== false, Number(dto.sortOrder) || 100, days, from, to, slot, notice]);
        return { id: dto.id };
      }
      const id = (await c.query(
        `INSERT INTO property.appointment_host (name, title, is_active, sort_order, available_days, available_from, available_to, slot_minutes, min_notice_hours)
         VALUES ($1,$2,$3,$4,COALESCE($5,'1,2,3,4,5'),COALESCE($6::time,'09:00'),COALESCE($7::time,'17:00'),COALESCE($8,30),COALESCE($9,24)) RETURNING id`,
        [name, dto.title || null, dto.isActive !== false, Number(dto.sortOrder) || 100, days, from, to, slot, notice])).rows[0].id;
      return { id };
    });
    if (upn !== undefined) {
      await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.appointment_host SET calendar_upn=$2 WHERE id=$1`, [saved.id, upn || null]));
    }
    return saved;
  }

  // ---- When a host can actually be seen -------------------------------------
  /** '1,2,3' | [1,2,3] | {1:true} → '1,2,3' (ISO weekdays, 1=Mon…7=Sun), or '' when none. */
  private static normaliseDays(v: any): string {
    const raw = Array.isArray(v) ? v : String(v ?? '').split(',');
    const days = Array.from(new Set(raw.map((x) => Number(String(x).trim())).filter((n) => Number.isInteger(n) && n >= 1 && n <= 7))).sort((a, b) => a - b);
    return days.join(',');
  }
  private static hmToMin(t: string) { const [h, m] = String(t).split(':').map(Number); return (h || 0) * 60 + (m || 0); }
  private static minToHm(v: number) { return `${String(Math.floor(v / 60)).padStart(2, '0')}:${String(v % 60).padStart(2, '0')}`; }
  /** JS weekday (0=Sun..6=Sat) → ISO weekday (1=Mon..7=Sun). */
  private static isoDow(d: Date) { return d.getDay() === 0 ? 7 : d.getDay(); }

  /**
   * The times a host can be asked for on a date — the one answer both the resident
   * app's picker and `requestAppointment` are built from.
   *
   * A slot is offered when it is inside the host's availability window on a day they
   * are available, far enough ahead to meet their notice period, and nothing already
   * in their diary overlaps it. Anything this does not offer is refused by the write
   * path, and anything it offers is accepted — that equivalence is the whole point of
   * the endpoint, and `appointmenttest` asserts it slot by slot.
   */
  async availableTimes(council: string, hostId: string, date: string, durationMinutes?: number) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) throw new BadRequestException('A valid date is required');
    const host = (await this.tenant.query<any>(council,
      `SELECT id, name, is_active AS "isActive", available_days AS "days", to_char(available_from,'HH24:MI') AS "from",
              to_char(available_to,'HH24:MI') AS "to", slot_minutes AS "slot", min_notice_hours AS "notice"
         FROM property.appointment_host WHERE id=$1`, [hostId]))[0];
    if (!host) throw new NotFoundException('Unknown appointment host');
    const day = new Date(`${date}T00:00:00`);
    const dur = Math.min(120, Math.max(15, Math.round(Number(durationMinutes) || Number(host.slot) || 30)));
    const step = Math.min(120, Math.max(5, Number(host.slot) || 30));
    const openDays = AppointmentsService.normaliseDays(host.days).split(',').filter(Boolean).map(Number);
    const noticeMs = Math.max(0, Number(host.notice) || 0) * 3600000;
    const earliest = Date.now() + noticeMs;
    const shape = (slots: any[], reason: string | null) => ({
      hostId, host: host.name, date, durationMinutes: dur, slotMinutes: step,
      availableFrom: host.from, availableTo: host.to, availableDays: openDays,
      minNoticeHours: Number(host.notice) || 0, slots, reason,
    });
    if (host.isActive === false) return shape([], `${host.name} is not taking appointments at the moment.`);
    if (!openDays.includes(AppointmentsService.isoDow(day))) {
      return shape([], `${host.name} isn’t available on ${day.toLocaleDateString('en-AU', { weekday: 'long' })}s.`);
    }
    const openMin = AppointmentsService.hmToMin(host.from || '09:00');
    const closeMin = AppointmentsService.hmToMin(host.to || '17:00');
    // One query for the day's diary rather than one per slot.
    const dayStart = new Date(`${date}T00:00:00`).toISOString();
    const dayEnd = new Date(new Date(`${date}T00:00:00`).getTime() + 86400000).toISOString();
    const booked = await this.tenant.query<any>(council,
      `SELECT start_at AS "startAt", end_at AS "endAt" FROM property.appointment
        WHERE host_id=$1 AND status = ANY($4::text[]) AND start_at < $3::timestamptz AND end_at > $2::timestamptz`,
      [hostId, dayStart, dayEnd, BLOCKING]);
    const slots: Array<{ start: string; end: string; startAt: string; endAt: string; taken: boolean }> = [];
    for (let m = openMin; m + dur <= closeMin; m += step) {
      const start = new Date(`${date}T${AppointmentsService.minToHm(m)}:00`);
      if (start.getTime() < earliest) continue;
      const end = new Date(start.getTime() + dur * 60000);
      const taken = booked.some((b) => new Date(b.startAt).getTime() < end.getTime() && new Date(b.endAt).getTime() > start.getTime());
      slots.push({ start: AppointmentsService.minToHm(m), end: AppointmentsService.minToHm(m + dur), startAt: start.toISOString(), endAt: end.toISOString(), taken });
    }
    const free = slots.filter((s) => !s.taken).length;
    let reason: string | null = null;
    if (!slots.length) {
      reason = noticeMs > 0
        ? `${host.name} needs at least ${Math.round(noticeMs / 3600000)} hours’ notice — please choose a later day.`
        : `${host.name} has no times available on that day.`;
    } else if (!free) reason = `${host.name} is fully booked on that day.`;
    return shape(slots, reason);
  }

  /**
   * Is this exact time one the host is available for? Returns the complaint to show
   * the person, or null when the time is fine. Used by the resident path, which must
   * only ever be asked for a time the app was offered.
   */
  async availabilityProblem(council: string, hostId: string, startAt: string, endAt: string): Promise<string | null> {
    const start = new Date(startAt), end = new Date(endAt);
    const date = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}-${String(start.getDate()).padStart(2, '0')}`;
    const dur = Math.round((end.getTime() - start.getTime()) / 60000);
    const offer = await this.availableTimes(council, hostId, date, dur);
    if (!offer.slots.length) return offer.reason || 'That time is not available — please choose another.';
    const match = offer.slots.find((s) => new Date(s.startAt).getTime() === start.getTime() && new Date(s.endAt).getTime() === end.getTime());
    if (!match) {
      return `${offer.host} is available ${offer.availableFrom}–${offer.availableTo} in ${offer.slotMinutes}-minute slots on that day. Please pick one of the offered times.`;
    }
    if (match.taken) return 'Someone else has just taken that time — please choose another.';
    return null;
  }

  /**
   * How long an appointment with this host runs when the caller doesn't say.
   *
   * There is only one sensible answer and it is the host's own slot length, which
   * is what `availableTimes` already falls back to when no duration is asked for.
   * The resident create path used to assume a flat 30 minutes instead, so the two
   * defaults disagreed the moment a council set a host to anything else: a host
   * seen in 15-minute slots offered 08:45–09:00 and then refused it, because the
   * write path was asking whether 08:45–09:15 was available — past the end of the
   * host's day. Reading the length from the same place both sides now use means
   * they cannot drift again.
   */
  async defaultDurationMinutes(council: string, hostId: string): Promise<number> {
    const host = (await this.tenant.query<any>(council,
      `SELECT slot_minutes AS "slot" FROM property.appointment_host WHERE id=$1`, [hostId]))[0];
    return Math.min(120, Math.max(15, Number(host?.slot) || 30));
  }

  async deleteHost(council: string, user: string | null, id: string) {
    // A host with appointments on record must not be hard-deleted — that would
    // orphan (or erase) history. Guide staff to deactivate instead so the host
    // simply stops appearing as bookable while their past appointments remain.
    const n = Number((await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM property.appointment WHERE host_id=$1`, [id]))[0]?.n || 0);
    if (n > 0) throw new BadRequestException(`This host has ${n} appointment${n === 1 ? '' : 's'} on record and can’t be deleted. Un-tick “Available for booking” to retire them instead — their history is kept.`);
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`DELETE FROM property.appointment_host WHERE id=$1`, [id]);
      if (!r.rowCount) throw new NotFoundException('Host not found');
      return { deleted: true };
    });
  }

  // ---- Appointments ---------------------------------------------------------
  private baseSelect() {
    return `SELECT a.id, a.appointment_number AS "appointmentNumber", a.subject, a.notes, a.location,
                   a.start_at AS "startAt", a.end_at AS "endAt", a.status, a.cancel_reason AS "cancelReason",
                   a.customer_id AS "customerId", cu.full_name AS "customer",
                   a.host_id AS "hostId", COALESCE(h.name, a.host_name) AS "host", h.title AS "hostTitle",
                   a.confirmed_at AS "confirmedAt", a.checked_in_at AS "checkedInAt", a.checked_out_at AS "checkedOutAt",
                   a.created_at AS "createdAt"
              FROM property.appointment a
              LEFT JOIN property.customer cu ON cu.id=a.customer_id
              LEFT JOIN property.appointment_host h ON h.id=a.host_id`;
  }

  /**
   * One predicate for the appointment register and the count beside it.
   *
   * Shared rather than copied so the heading can never describe a different set
   * from the rows underneath it. `q` searches the customer's name through the
   * `customer` join, which is why the count below repeats the JOINs rather than
   * counting the bare `appointment` table.
   */
  private listWhere(opts: { from?: string; to?: string; customerId?: string; hostId?: string; status?: string; q?: string }) {
    const where: string[] = []; const params: any[] = [];
    if (opts.from) { params.push(opts.from); where.push(`a.start_at >= $${params.length}`); }
    if (opts.to) { params.push(opts.to); where.push(`a.start_at < $${params.length}`); }
    if (opts.customerId) { params.push(opts.customerId); where.push(`a.customer_id = $${params.length}`); }
    if (opts.hostId) { params.push(opts.hostId); where.push(`a.host_id = $${params.length}`); }
    if (opts.status) { params.push(opts.status); where.push(`a.status = $${params.length}`); }
    if (opts.q) { params.push(`%${opts.q}%`); const i = params.length; where.push(`(a.appointment_number ILIKE $${i} OR a.subject ILIKE $${i} OR cu.full_name ILIKE $${i})`); }
    return { wsql: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
  }

  async list(council: string, opts: { from?: string; to?: string; customerId?: string; hostId?: string; status?: string; q?: string } = {}) {
    const { wsql, params } = this.listWhere(opts);
    return this.tenant.query<any>(council,
      `${this.baseSelect()} ${wsql} ORDER BY a.start_at DESC LIMIT ${APPOINTMENTS_CAP}`, params);
  }

  /**
   * How many appointments the filters really match, against the 1,000 the
   * register shows.
   *
   * A customer service counter that books twenty appointments a day passes a
   * thousand inside three months, and this register defaults to no date range at
   * all: the screen opens on every appointment ever made and takes the most recent
   * thousand BY START DATE DESCENDING, which keeps the furthest future bookings
   * and drops the past. So an officer checking whether a resident attended a
   * meeting last year was shown next month's diary and told there was no such
   * appointment, and a duty officer counting no-shows was counting them out of a
   * window nobody had chosen.
   *
   * No money on this register, so no aggregate to correct - the count is a bare
   * count over the same predicate. The JOINs are repeated because `q` reaches the
   * customer's name through one; without them the count would be a count of a
   * different query, which is precisely the second bug this pattern exists to
   * avoid.
   */
  async listCount(council: string, opts: { from?: string; to?: string; customerId?: string; hostId?: string; status?: string; q?: string } = {}): Promise<RegisterCount> {
    const { wsql, params } = this.listWhere(opts);
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n
         FROM property.appointment a
         LEFT JOIN property.customer cu ON cu.id=a.customer_id
         LEFT JOIN property.appointment_host h ON h.id=a.host_id
        ${wsql}`, params);
    return { total: Number(r?.n || 0), cap: APPOINTMENTS_CAP };
  }

  async get(council: string, id: string) {
    const row = (await this.tenant.query<any>(council, `${this.baseSelect()} WHERE a.id=$1`, [id]))[0];
    if (!row) throw new NotFoundException('Appointment not found');
    return row;
  }

  /** Overlapping scheduled appointments for the same host (double-booking guard). */
  private async hostClashes(council: string, hostId: string, startAt: string, endAt: string, excludeId?: string) {
    if (!hostId) return [] as any[];
    return this.tenant.query<any>(council,
      `SELECT a.id, a.appointment_number AS "appointmentNumber", a.start_at AS "startAt", a.end_at AS "endAt", cu.full_name AS "customer"
         FROM property.appointment a LEFT JOIN property.customer cu ON cu.id=a.customer_id
        WHERE a.host_id=$1 AND a.status = ANY($5::text[]) AND a.id <> COALESCE($4,'00000000-0000-0000-0000-000000000000'::uuid)
          AND a.start_at < $3::timestamptz AND a.end_at > $2::timestamptz
        ORDER BY a.start_at LIMIT 5`, [hostId, startAt, endAt, excludeId || null, BLOCKING]);
  }

  async save(council: string, user: string | null, dto: any) {
    const startAt = dto.startAt, endAt = dto.endAt;
    if (!startAt || !endAt) throw new BadRequestException('Choose a start and end time');
    if (new Date(endAt).getTime() <= new Date(startAt).getTime()) throw new BadRequestException('The end time must be after the start time');
    if (!dto.customerId) throw new BadRequestException('Choose the customer the appointment is for');
    if (!dto.hostId) throw new BadRequestException('Choose who the appointment is with');
    // Snapshot the host name so the record still reads sensibly if the host is renamed/removed.
    const host = (await this.tenant.query<any>(council, `SELECT name FROM property.appointment_host WHERE id=$1`, [dto.hostId]))[0];
    if (!host && !dto.id) throw new BadRequestException('Unknown appointment host');

    // Double-booking guard — a host can't be in two places at once.
    const clashes = await this.hostClashes(council, dto.hostId, startAt, endAt, dto.id);
    if (clashes.length && dto.override !== true) {
      const c0 = clashes[0];
      throw new BadRequestException(`That time clashes with appointment ${c0.appointmentNumber} (${c0.customer || 'another customer'}). Choose another time, or override.`);
    }

    const saved = await this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        // OMITTED MEANS UNCHANGED for the three descriptive fields. An update used
        // to write subject/notes/location unconditionally, so a caller that PATCHed
        // only the time — POST /api/appointments {id, customerId, hostId, startAt,
        // endAt}, which is all a reschedule needs — NULLed all three. The resident's
        // appointment row then lost its title and its venue: their list showed an
        // untitled meeting with nowhere to go, and the confirmation email and .ics
        // invite fell back to "Appointment with the council" with no LOCATION line.
        // The staff web form re-posts the whole record, which hid this; an
        // integration or a bulk reschedule destroyed the resident's detail outright.
        //
        // The flags below distinguish "not supplied" from "supplied as empty", which
        // a plain COALESCE cannot: `dto.subject === undefined` keeps what is stored,
        // while an explicitly supplied '' still clears the column to NULL exactly as
        // it always did. Note the flags are checked before `|| null` collapses '' and
        // undefined into the same value.
        const hasSubject = dto.subject !== undefined, hasNotes = dto.notes !== undefined, hasLocation = dto.location !== undefined;
        // Read the time and status the appointment had BEFORE this update, so the
        // caller can tell a genuine reschedule from a save that only touched the
        // subject. It has to be read here, inside the transaction and before the
        // UPDATE, because afterwards the old time is gone.
        const before = (await c.query(`SELECT start_at, status FROM property.appointment WHERE id=$1`, [dto.id])).rows[0];
        await c.query(
          `UPDATE property.appointment SET customer_id=$2, host_id=$3, host_name=$4,
             subject=CASE WHEN $11::boolean THEN $5 ELSE subject END,
             notes=CASE WHEN $12::boolean THEN $6 ELSE notes END,
             location=CASE WHEN $13::boolean THEN $7 ELSE location END,
             start_at=$8, end_at=$9, updated_by=$10 WHERE id=$1`,
          [dto.id, dto.customerId, dto.hostId, host?.name || dto.hostName || null, dto.subject || null, dto.notes || null, dto.location || null, startAt, endAt, user,
           hasSubject, hasNotes, hasLocation]);
        // A reschedule is a change to the START time on an appointment that already
        // exists — an end time nudged by fifteen minutes, or a re-posted form that
        // changed only the subject, is not something to interrupt anybody about.
        // A cancelled or checked-out appointment is history; moving its row does not
        // put the customer anywhere at any time, so it is not announced either.
        const movedFrom = before && new Date(before.start_at).getTime() !== new Date(startAt).getTime()
          && !['cancelled', 'checked_out', 'no_show'].includes(before.status) ? before.start_at : null;
        return { result: { id: dto.id }, notify: movedFrom ? { kind: 'moved' as const, id: dto.id, from: movedFrom } : null };
      }
      const num = (await c.query(`SELECT meta.next_sequence_value('APPOINTMENT_NUMBER') AS n`)).rows[0].n;
      const id = (await c.query(
        `INSERT INTO property.appointment (appointment_number, customer_id, host_id, host_name, subject, notes, location, start_at, end_at, status, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'pending_confirmation',$10,$10) RETURNING id`,
        [num, dto.customerId, dto.hostId, host?.name || null, dto.subject || null, dto.notes || null, dto.location || null, startAt, endAt, user])).rows[0].id;
      // Who created it decides whether creating it is news. The resident portal books
      // through this same method with `user` null (PortalService.requestAppointment),
      // and somebody who has just pressed "Request appointment" does not need to be
      // told they did — their own screen already says so, and the message that
      // actually matters to them is the confirmation, which setStatus sends. A staff
      // member booking on a customer's behalf at the counter or over the phone is the
      // opposite case: the customer was not the one at the keyboard, so an entry in
      // their diary they never made is exactly what they should be told about.
      return { result: { id, appointmentNumber: num }, notify: user ? { kind: 'booked' as const, id } : null };
    });

    // Outside the transaction, for the reason given on notifyAppointment.
    if (saved.notify) {
      const a = await this.get(council, saved.notify.id).catch(() => null);
      if (a) {
        const when = this.longWhen(a.startAt);
        if (saved.notify.kind === 'moved') {
          const was = this.longWhen((saved.notify as any).from);
          await this.notifyAppointment(council, a, when ? `moved to ${when}` : 'appointment time changed',
            `Your appointment with ${a.host || 'the council'}${a.subject ? ` about ${a.subject}` : ''} has been moved to ${when}`
            + `${was ? ` (it was ${was})` : ''}.${a.location ? ` It is at ${a.location}.` : ''}`,
            { key: 'appointment.changed', merge: { previousStartsAt: was } });
        } else {
          await this.notifyAppointment(council, a, when ? `appointment booked for ${when}` : 'appointment booked',
            `The council has booked you an appointment with ${a.host || 'a council officer'}${a.subject ? ` about ${a.subject}` : ''}`
            + `${when ? ` on ${when}` : ''}.${a.location ? ` It is at ${a.location}.` : ''} We will confirm it shortly.`,
            { key: 'appointment.booked' });
        }
      }
    }
    /* Into the host's Outlook calendar, where the council has turned that on (WP17.15). */
    if (saved.result?.id) await this.m365.syncAppointment(council, saved.result.id);
    return saved.result;
  }

  async setStatus(council: string, user: string | null, id: string, status: string, reason?: string) {
    // Accept the legacy names as aliases so any old links keep working.
    if (status === 'scheduled') status = 'pending_confirmation';
    if (status === 'completed') status = 'checked_out';
    if (!ALL_STATUSES.includes(status)) throw new BadRequestException('Unknown status');
    // Stamp the lifecycle time as the appointment moves through each stage.
    const stampCol = status === 'confirmed' ? 'confirmed_at' : status === 'checked_in' ? 'checked_in_at' : status === 'checked_out' ? 'checked_out_at' : null;
    const r = await this.tenant.withUser(council, user, async (c) =>
      c.query(
        `UPDATE property.appointment SET status=$2,
           cancel_reason=CASE WHEN $2='cancelled' THEN $3 ELSE cancel_reason END,
           ${stampCol ? `${stampCol}=COALESCE(${stampCol}, now()),` : ''}
           updated_by=$4 WHERE id=$1`,
        [id, status, reason || null, user]));
    if (!r.rowCount) throw new NotFoundException('Appointment not found');
    // On confirmation, let the customer know (email with a calendar invite when the
    // council's SMTP is set up; otherwise a note on their Communications). Best-effort.
    const a = await this.get(council, id);
    // Confirmed and cancelled are the two transitions the customer acts on: one
    // tells them to turn up, the other tells them not to. Checked in and checked
    // out are counter events recorded while the person is standing at the desk, and
    // 'no show' is a note staff make about them — announcing any of those to
    // somebody who was there (or deliberately was not) is noise, not service.
    if (status === 'confirmed') {
      const when = this.longWhen(a.startAt);
      await this.notifyAppointment(council, a, 'appointment confirmed',
        `Your appointment with ${a.host || 'the council'}${a.hostTitle ? ` (${a.hostTitle})` : ''}${a.subject ? ` about ${a.subject}` : ''}`
        + `${when ? ` is confirmed for ${when}` : ' is confirmed'}.${a.location ? ` It is at ${a.location}.` : ''}`,
        { key: 'appointment.confirmed', withInvite: true });
      // The record of it on the customer's 360 view. The email path writes its
      // own timeline entry when it sends, so this is only for the resident who
      // has email switched off, or has no address on file: without it the
      // council has no record that it confirmed anything.
      await this.logConfirmed(council, user, a);
    } else if (status === 'cancelled') {
      // The reason travels with it: "cancelled" alone leaves the customer to ring
      // and ask why, which is the call this message exists to save.
      const when = this.longWhen(a.startAt);
      const why = String(reason || '').trim();
      await this.notifyAppointment(council, a, 'appointment cancelled',
        `Your appointment with ${a.host || 'the council'}${when ? ` on ${when}` : ''} has been cancelled.`
        + (why ? ` Reason: ${why}` : '') + ' Please contact the council to rebook.',
        { key: 'appointment.cancelled', merge: { reason: why } });
    }
    await this.m365.syncAppointment(council, id);
    return a;
  }

  async remove(council: string, user: string | null, id: string) {
    return this.setStatus(council, user, id, 'cancelled', 'Cancelled');
  }

  /** The .ics calendar invite for one appointment (used by the resident portal's
   *  "add to calendar"). Fetches the row so the caller need only pass an id. */
  async ics(council: string, id: string): Promise<string> {
    return this.buildIcs(await this.get(council, id));
  }

  /** A minimal, valid iCalendar (.ics) invite for an appointment. */
  private buildIcs(a: any): string {
    const fmt = (v: any) => { const d = new Date(v); return isNaN(d.getTime()) ? '' : d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, ''); };
    const esc = (s: string) => String(s || '').replace(/([,;\\])/g, '\\$1').replace(/\n/g, '\\n');
    const summary = a.subject || `Appointment with ${a.host || 'the council'}`;
    return [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//LGERP//Concierge//EN', 'METHOD:PUBLISH', 'BEGIN:VEVENT',
      `UID:${a.appointmentNumber || a.id}@lgerp`, `DTSTAMP:${fmt(new Date())}`,
      `DTSTART:${fmt(a.startAt)}`, `DTEND:${fmt(a.endAt)}`,
      `SUMMARY:${esc(summary)}`, a.location ? `LOCATION:${esc(a.location)}` : '',
      `DESCRIPTION:${esc(`Appointment with ${a.host || ''}${a.hostTitle ? ' (' + a.hostTitle + ')' : ''}. Reference ${a.appointmentNumber || ''}.`)}`,
      /* Build 39: a reminder the day before, which every calendar honours from an attached invite. */
      'STATUS:CONFIRMED', 'SEQUENCE:0', 'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(summary)}`, 'TRIGGER:-P1D', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR',
    ].filter(Boolean).join('\r\n');
  }

  /**
   * Put the confirmation on the customer's Communications log.
   *
   * ==================== IT USED TO SEND THE EMAIL AS WELL ====================
   *
   * It did, and it was two defects in one, the same pair waste carried.
   *
   * Confirming an appointment sent the resident TWO emails: this one, composed
   * here with the calendar invite attached, and the notification fan-out's one
   * seconds later, worded differently. And this one sent DIRECTLY, so it never
   * asked whether the resident wanted appointment notifications at all - the one
   * send site in the module that did not go through the consent check. A
   * preference only some of the code honours is not a preference.
   *
   * The calendar invite was the part worth keeping, so it moved rather than
   * going: it now travels with the notice itself (see the `attachments` column
   * in migration 0259) and reaches the resident through the same consent check
   * as everything else. What is left here is the thing that was always this
   * function's own - the record on the customer's file - and it is written only
   * where the email did not, because a sent email writes its own timeline entry.
   *
   * Never throws.
   */
  private async logConfirmed(council: string, user: string | null, a: any) {
    try {
      if (!a?.customerId) return;
      const cust = (await this.tenant.query<any>(council,
        `SELECT full_name AS "fullName", email FROM property.customer WHERE id=$1`, [a.customerId]))[0];
      if (cust?.email) return;   // the email path logs its own entry
      const summary = `Appointment ${a.appointmentNumber} confirmed - ${a.subject || 'meeting'} `
        + `with ${a.host || 'the council'}${this.longWhen(a.startAt) ? ` on ${this.longWhen(a.startAt)}` : ''}.`;
      await this.comms.create(council, user, {
        entityCode: 'customer', recordId: a.customerId, kind: 'notice', direction: 'outbound',
        subject: `Appointment ${a.appointmentNumber} confirmed`,
        body: summary + ' (No email address on file.)',
      });
    } catch { /* best-effort */ }
  }
}
