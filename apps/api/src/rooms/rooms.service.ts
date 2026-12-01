import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit, Optional } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { TenantService } from '../database/tenant.service';
import { MaintenanceService } from '../jobs/maintenance.service';
import { EmailService } from '../email/email.service';
import { outboundGateFor, recordWithheld } from '../common/outbound-guard';

/* =============================================================================
 * INTERNAL ROOMS: OUTLOOK, ROOM PANELS AND CHECK-IN (build 43, BKG-10)
 *
 * The council's own meeting rooms are venues marked internal. Staff book them
 * from My Workspace (or Outlook), never residents.
 *
 *   EXCHANGE    each room maps to its room resource mailbox. A booking made
 *               here is written to the room's Outlook calendar; a booking made
 *               in Outlook is read from the room's calendar every minute and
 *               appears here. One room, one time: the database refuses an
 *               overlap whichever side it came from, and an Outlook booking that
 *               would overlap is recorded as a conflict rather than taken.
 *   PANELS      a read-only, token-protected feed of the room's current and next
 *               bookings, and a full-screen page any tablet or room panel that
 *               shows a web page can display ("Available until 2:00 pm").
 *               Check-in from the panel; a booking nobody checks in to is
 *               released after the room's set minutes, so the room is free again.
 *   ROOMS       layouts and equipment per room, chosen at booking; occupancy
 *               reporting of booked against checked in.
 *
 * The Exchange connection uses the council's Microsoft Graph app registration
 * (Email settings) and the Microsoft 365 calendar switch; until that is on, the
 * room calendar here is the only one and the screen says so.
 * ===========================================================================*/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const txt = (v: any, n = 200): string | null => { const s = v == null ? '' : String(v).trim(); return s ? s.slice(0, n) : null; };
const LIVE = `('booked','checked_in')`;
const fmtTime = (d: Date) => d.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: process.env.VENUE_TZ || 'Australia/Sydney' }).replace(/\s?([ap])\.?m\.?/i, ' $1m').toLowerCase();

@Injectable()
export class RoomsService implements OnModuleInit {
  private readonly log = new Logger('Rooms');
  constructor(private readonly tenant: TenantService, private readonly email: EmailService, @Optional() private readonly maintenance?: MaintenanceService) {}

  onModuleInit() {
    this.maintenance?.onCouncilTick('rooms.sync', async (council) => {
      await this.releaseNoShows(council).catch(() => undefined);
      await this.pullAll(council).catch((e) => this.log.warn(`pull ${council}: ${e?.message || e}`));
    });
  }

  private async calendarOn(council: string) {
    const [s] = await this.tenant.query<any>(council, `SELECT calendar_enabled FROM property.m365_settings WHERE id=1`).catch(() => [] as any[]);
    return !!s?.calendar_enabled;
  }

  // ================================================================ rooms
  async rooms(council: string) {
    const on = await this.calendarOn(council);
    const rows = await this.tenant.query<any>(council,
      `SELECT v.id, v.code, v.name, v.capacity, v.location_text AS location, v.room_mailbox AS "roomMailbox", v.panel_token IS NOT NULL AS "hasPanel", v.checkin_required AS "checkinRequired",
              v.checkin_release_minutes AS "checkinReleaseMinutes", v.layouts, v.equipment, s.last_pulled_at AS "lastPulledAt", s.last_error AS "lastError"
         FROM property.venue v LEFT JOIN property.room_sync_state s ON s.venue_id=v.id WHERE v.is_internal AND v.is_active ORDER BY v.name`);
    return rows.map((r) => ({ ...r, outlook: !r.roomMailbox ? 'Not linked to an Outlook room' : on ? 'Two-way with Outlook' : 'Outlook room set, but the Microsoft 365 calendar connection is off' }));
  }
  async saveRoom(council: string, user: string | null, dto: any) {
    const name = txt(dto?.name, 120);
    if (!name) throw new BadRequestException('Give the room a name.');
    const mb = txt(dto?.roomMailbox, 200);
    if (mb && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mb)) throw new BadRequestException('Give the room mailbox as an email address, such as room.council@council.nsw.gov.au.');
    const list = (v: any) => (Array.isArray(v) ? v : String(v || '').split(/[\n,]+/)).map((x: any) => String(x).trim()).filter(Boolean).slice(0, 30);
    const rel = Math.max(5, Math.min(120, Math.round(Number(dto?.checkinReleaseMinutes) || 15)));
    const vals = [name, Number(dto?.capacity) > 0 ? Math.round(Number(dto.capacity)) : null, txt(dto?.location, 200), mb, dto?.checkinRequired !== false, rel, list(dto?.layouts), list(dto?.equipment)];
    const id = await this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        const r = await c.query(`UPDATE property.venue SET name=$2, capacity=$3, location_text=$4, room_mailbox=$5, checkin_required=$6, checkin_release_minutes=$7, layouts=$8, equipment=$9 WHERE id=$1 AND is_internal RETURNING id`, [dto.id, ...vals]);
        if (!r.rowCount) throw new NotFoundException('That room was not found.');
        return dto.id;
      }
      const code = `ROOM_${name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30)}`;
      return (await c.query(`INSERT INTO property.venue (code, name, capacity, location_text, room_mailbox, checkin_required, checkin_release_minutes, layouts, equipment, is_internal, requires_approval, show_publicly, is_bookable)
                             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,true,false,false,true) RETURNING id`, [code, ...vals])).rows[0].id;
    }).catch((e: any) => { if (e?.code === '23505') throw new BadRequestException('A venue with that name already exists.'); throw e; });
    return (await this.rooms(council)).find((r) => r.id === id);
  }
  /** A new panel token for the room. The old one stops working at once. */
  async panelToken(council: string, user: string | null, id: string) {
    const token = randomBytes(24).toString('base64url');
    const r = await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.venue SET panel_token=$2 WHERE id=$1 AND is_internal RETURNING id`, [id, token]));
    if (!r.rowCount) throw new NotFoundException('That room was not found.');
    return { token, feed: `/api/public/room-panel/${council.toUpperCase()}/${token}`, page: `/api/public/room-panel/${council.toUpperCase()}/${token}/page` };
  }

  // ================================================================ bookings
  private shape(r: any) {
    return { id: r.id, reference: r.reference, roomId: r.venue_id, room: r.room, subject: r.subject, organiser: r.organiser, startAt: r.start_at, endAt: r.end_at, attendees: r.attendees,
      layout: r.layout, equipment: r.equipment || [], status: r.status, source: r.source, inOutlook: !!r.outlook_event_id, syncError: r.sync_error, checkedInAt: r.checked_in_at, releasedAt: r.released_at,
      bookedBy: r.booked_by_name || null, mine: undefined as boolean | undefined };
  }
  async bookings(council: string, q: any = {}) {
    const from = q.from ? new Date(q.from) : new Date(Date.now() - 86400000), to = q.to ? new Date(q.to) : new Date(Date.now() + 14 * 86400000);
    const rows = await this.tenant.query<any>(council,
      `SELECT b.*, v.name AS room, u.display_name AS booked_by_name FROM property.room_booking b JOIN property.venue v ON v.id=b.venue_id LEFT JOIN platform.app_user u ON u.id=b.booked_by
        WHERE b.start_at < $2 AND b.end_at > $1 AND ($3::uuid IS NULL OR b.venue_id=$3) ORDER BY b.start_at LIMIT 1000`,
      [from.toISOString(), to.toISOString(), q.roomId && UUID.test(q.roomId) ? q.roomId : null]);
    return rows.map((r) => this.shape(r));
  }
  async mine(council: string, user: string | null) {
    const rows = await this.tenant.query<any>(council, `SELECT b.*, v.name AS room FROM property.room_booking b JOIN property.venue v ON v.id=b.venue_id WHERE b.booked_by=$1 AND b.end_at > now() - interval '7 days' ORDER BY b.start_at LIMIT 200`, [user]);
    return rows.map((r) => this.shape(r));
  }
  /** The internal rooms free for a time, with their layouts and equipment. */
  async available(council: string, q: any) {
    const s = Date.parse(String(q?.startAt || '')), e = Date.parse(String(q?.endAt || ''));
    if (Number.isNaN(s) || Number.isNaN(e) || e <= s) throw new BadRequestException('Give when you need the room from and until.');
    return this.tenant.query(council,
      `SELECT v.id, v.name, v.capacity, v.location_text AS location, v.layouts, v.equipment,
              NOT EXISTS (SELECT 1 FROM property.room_booking b WHERE b.venue_id=v.id AND b.status IN ${LIVE} AND tstzrange(b.start_at,b.end_at) && tstzrange($1::timestamptz,$2::timestamptz)) AS free
         FROM property.venue v WHERE v.is_internal AND v.is_active AND ($3::int IS NULL OR COALESCE(v.capacity, 999) >= $3) ORDER BY v.name`,
      [new Date(s).toISOString(), new Date(e).toISOString(), Number(q?.attendees) > 0 ? Math.round(Number(q.attendees)) : null]);
  }
  async book(council: string, user: string | null, dto: any) {
    if (!user) throw new BadRequestException('Sign in to book a room.');
    const s = Date.parse(String(dto?.startAt || '')), e = Date.parse(String(dto?.endAt || ''));
    if (Number.isNaN(s) || Number.isNaN(e) || e <= s) throw new BadRequestException('Give when you need the room from and until.');
    if (e - s > 12 * 3600000) throw new BadRequestException('A room is booked for at most twelve hours at a time.');
    if (s < Date.now() - 15 * 60000) throw new BadRequestException('A booking cannot start in the past.');
    const [v] = await this.tenant.query<any>(council, `SELECT * FROM property.venue WHERE id=$1 AND is_internal AND is_active`, [UUID.test(String(dto?.roomId)) ? dto.roomId : null]);
    if (!v) throw new NotFoundException('That room was not found.');
    const subject = txt(dto?.subject, 200) || 'Meeting';
    const layout = txt(dto?.layout, 60);
    if (layout && !(v.layouts || []).includes(layout)) throw new BadRequestException(`${v.name} is set out as ${(v.layouts || []).join(', ') || 'it is'}.`);
    const equipment = (Array.isArray(dto?.equipment) ? dto.equipment : []).map((x: any) => String(x)).filter((x: string) => (v.equipment || []).includes(x));
    if (Number(dto?.attendees) > 0 && v.capacity && Number(dto.attendees) > v.capacity) throw new BadRequestException(`${v.name} seats ${v.capacity}.`);
    const [u] = await this.tenant.query<any>(council, `SELECT display_name, email FROM platform.app_user WHERE id=$1`, [user]);
    let id: string;
    try {
      id = await this.tenant.withUser(council, user, async (c) => {
        const ref = (await c.query(`SELECT meta.next_ref('seq_room_booking','RB-',5) AS r`)).rows[0].r;
        return (await c.query(`INSERT INTO property.room_booking (reference, venue_id, booked_by, organiser, subject, start_at, end_at, attendees, layout, equipment) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
          [ref, v.id, user, u?.email || u?.display_name || null, subject, new Date(s).toISOString(), new Date(e).toISOString(), Number(dto?.attendees) > 0 ? Math.round(Number(dto.attendees)) : null, layout, equipment])).rows[0].id;
      });
    } catch (err: any) {
      if (err?.code === '23P01') throw new BadRequestException(`${v.name} is already booked for some of that time. Choose another room or time.`);
      throw err;
    }
    await this.push(council, id).catch((err) => this.log.warn(`push ${id}: ${err?.message || err}`));
    return this.one(council, id);
  }
  private async one(council: string, id: string) {
    const [r] = await this.tenant.query<any>(council, `SELECT b.*, v.name AS room, v.room_mailbox, v.checkin_release_minutes, u.display_name AS booked_by_name FROM property.room_booking b JOIN property.venue v ON v.id=b.venue_id LEFT JOIN platform.app_user u ON u.id=b.booked_by WHERE b.id=$1`, [id]);
    if (!r) throw new NotFoundException('That booking was not found.');
    return { ...this.shape(r), roomMailbox: r.room_mailbox };
  }
  async cancel(council: string, user: string | null, id: string, opts: { staff?: boolean; reason?: string } = {}) {
    const b = await this.one(council, id);
    if (!opts.staff && (await this.tenant.query<any>(council, `SELECT booked_by FROM property.room_booking WHERE id=$1`, [id]))[0]?.booked_by !== user) throw new NotFoundException('That booking is not yours.');
    if (!['booked', 'checked_in'].includes(b.status)) throw new BadRequestException(`A booking that is ${b.status} cannot be cancelled.`);
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.room_booking SET status='cancelled', cancel_reason=$2 WHERE id=$1`, [id, txt(opts.reason, 300) || 'Cancelled']));
    await this.push(council, id).catch(() => undefined);
    return this.one(council, id);
  }

  // ================================================================ Exchange: push and pull
  /** Write (or remove) the booking in the room's Outlook calendar. */
  async push(council: string, id: string) {
    const b = await this.one(council, id);
    if (!b.roomMailbox || b.source === 'outlook' || !(await this.calendarOn(council))) return;
    const gate = await outboundGateFor(council, 'm365', b.roomMailbox);
    if (!gate.allowed) { await recordWithheld(council, gate, { target: b.roomMailbox, summary: `room booking ${b.reference}` }); await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.room_booking SET sync_error=$2 WHERE id=$1`, [id, `Not sent: ${gate.reason}`])); return; }
    const base = `/users/${encodeURIComponent(b.roomMailbox)}/events`;
    const [row] = await this.tenant.query<any>(council, `SELECT outlook_event_id FROM property.room_booking WHERE id=$1`, [id]);
    const current: string | null = row?.outlook_event_id || null;
    if (!['booked', 'checked_in'].includes(b.status)) {
      if (current) {
        const r = await this.email.graphFetch(council, 'DELETE', `${base}/${encodeURIComponent(current)}`);
        await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.room_booking SET sync_error=$2, synced_at=now() WHERE id=$1`, [id, r.status < 300 || r.status === 404 ? null : `Outlook answered ${r.status}`]));
      }
      return;
    }
    const event = { subject: `${b.subject} (${b.reference})`.slice(0, 250), start: { dateTime: new Date(b.startAt).toISOString().replace('Z', ''), timeZone: 'UTC' },
      end: { dateTime: new Date(b.endAt).toISOString().replace('Z', ''), timeZone: 'UTC' }, location: { displayName: b.room }, showAs: 'busy',
      body: { contentType: 'text', content: `Booked in iConciergeCRM by ${b.bookedBy || b.organiser || 'staff'}${b.layout ? `. Layout: ${b.layout}` : ''}${b.equipment.length ? `. Equipment: ${b.equipment.join(', ')}` : ''}.` },
      singleValueExtendedProperties: [{ id: 'String {66f5a359-4659-4830-9070-00047ec6ac6e} Name iconciergeRef', value: b.reference }] };
    const r = current ? await this.email.graphFetch(council, 'PATCH', `${base}/${encodeURIComponent(current)}`, event) : await this.email.graphFetch(council, 'POST', base, event);
    if (r.status < 300) await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.room_booking SET outlook_event_id=COALESCE($2, outlook_event_id), sync_error=NULL, synced_at=now() WHERE id=$1`, [id, r.json?.id || null]));
    else await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.room_booking SET sync_error=$2 WHERE id=$1`, [id, `Outlook answered ${r.status}`]));
  }

  async pullAll(council: string) {
    if (!(await this.calendarOn(council))) return { rooms: 0 };
    const rooms = await this.tenant.query<any>(council, `SELECT id FROM property.venue WHERE is_internal AND is_active AND room_mailbox IS NOT NULL`);
    let n = 0;
    for (const r of rooms) { await this.pull(council, r.id).catch(() => undefined); n++; }
    return { rooms: n };
  }

  /** Read the room's Outlook calendar for the next 60 days: bookings made in Outlook arrive here; ones deleted there go. */
  async pull(council: string, roomId: string) {
    const [v] = await this.tenant.query<any>(council, `SELECT id, name, room_mailbox FROM property.venue WHERE id=$1 AND is_internal`, [roomId]);
    if (!v?.room_mailbox) throw new BadRequestException('The room has no Outlook room mailbox.');
    if (!(await this.calendarOn(council))) throw new BadRequestException('The Microsoft 365 calendar connection is off, so there is nothing to read from Outlook.');
    const gate = await outboundGateFor(council, 'm365', v.room_mailbox);
    if (!gate.allowed) return { added: 0, updated: 0, removed: 0, conflicts: 0, withheld: gate.reason };
    const from = new Date(Date.now() - 3600000).toISOString(), to = new Date(Date.now() + 60 * 86400000).toISOString();
    const r = await this.email.graphFetch(council, 'GET', `/users/${encodeURIComponent(v.room_mailbox)}/calendarView?startDateTime=${encodeURIComponent(from)}&endDateTime=${encodeURIComponent(to)}&$top=500&$select=id,subject,start,end,organizer,isCancelled,showAs`);
    if (r.status >= 300) {
      await this.tenant.query(council, `INSERT INTO property.room_sync_state (venue_id, last_pulled_at, last_error) VALUES ($1, now(), $2) ON CONFLICT (venue_id) DO UPDATE SET last_pulled_at=now(), last_error=EXCLUDED.last_error`, [roomId, `Outlook answered ${r.status}`]);
      return { added: 0, updated: 0, removed: 0, conflicts: 0, error: `Outlook answered ${r.status}` };
    }
    const events: any[] = (r.json?.value || []).filter((e: any) => !e.isCancelled && e.showAs !== 'free');
    const seen = new Set<string>(); let added = 0, updated = 0, removed = 0, conflicts = 0;
    const asIso = (x: any) => { const t = String(x?.dateTime || ''); const tz = String(x?.timeZone || 'UTC'); return new Date(/Z$|[+-]\d\d:\d\d$/.test(t) || tz !== 'UTC' ? t : `${t}Z`).toISOString(); };
    for (const ev of events) {
      seen.add(ev.id);
      const [mine] = await this.tenant.query<any>(council, `SELECT id, source, start_at, end_at, status FROM property.room_booking WHERE venue_id=$1 AND outlook_event_id=$2`, [roomId, ev.id]);
      const start = asIso(ev.start), end = asIso(ev.end);
      if (mine) {
        if (mine.source === 'outlook' && (new Date(mine.start_at).toISOString() !== start || new Date(mine.end_at).toISOString() !== end)) {
          await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.room_booking SET start_at=$2, end_at=$3, subject=$4, synced_at=now() WHERE id=$1`, [mine.id, start, end, String(ev.subject || 'Outlook booking').slice(0, 200)])).then(() => updated++).catch(() => conflicts++);
        }
        continue;
      }
      try {
        await this.tenant.withUser(council, null, async (c) => {
          const ref = (await c.query(`SELECT meta.next_ref('seq_room_booking','RB-',5) AS r`)).rows[0].r;
          await c.query(`INSERT INTO property.room_booking (reference, venue_id, organiser, subject, start_at, end_at, source, outlook_event_id, synced_at) VALUES ($1,$2,$3,$4,$5,$6,'outlook',$7,now())`,
            [ref, roomId, String(ev.organizer?.emailAddress?.address || ev.organizer?.emailAddress?.name || '').slice(0, 200) || null, String(ev.subject || 'Outlook booking').slice(0, 200), start, end, ev.id]);
        });
        added++;
      } catch (e: any) { if (e?.code === '23P01') conflicts++; else throw e; }
    }
    // A booking made in Outlook that is no longer there was cancelled in Outlook.
    const ours = await this.tenant.query<any>(council, `SELECT id, outlook_event_id FROM property.room_booking WHERE venue_id=$1 AND source='outlook' AND status IN ${LIVE} AND start_at < $3 AND end_at > $2`, [roomId, from, to]);
    for (const o of ours) if (!seen.has(o.outlook_event_id)) { await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.room_booking SET status='cancelled', cancel_reason='Cancelled in Outlook' WHERE id=$1`, [o.id])); removed++; }
    await this.tenant.query(council, `INSERT INTO property.room_sync_state (venue_id, last_pulled_at, last_error, pulled) VALUES ($1, now(), $2, $3) ON CONFLICT (venue_id) DO UPDATE SET last_pulled_at=now(), last_error=EXCLUDED.last_error, pulled=EXCLUDED.pulled`,
      [roomId, conflicts ? `${conflicts} Outlook booking${conflicts === 1 ? '' : 's'} overlap a booking already made here, and were not taken` : null, events.length]);
    return { added, updated, removed, conflicts };
  }

  // ================================================================ check-in and release
  async checkIn(council: string, user: string | null, id: string) {
    const b = await this.one(council, id);
    if (b.status !== 'booked') throw new BadRequestException(b.status === 'checked_in' ? 'Already checked in.' : `A booking that is ${b.status} cannot be checked in to.`);
    if (Date.now() < new Date(b.startAt).getTime() - 15 * 60000) throw new BadRequestException('Check in from fifteen minutes before the booking starts.');
    if (Date.now() > new Date(b.endAt).getTime()) throw new BadRequestException('The booking has ended.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.room_booking SET status='checked_in', checked_in_at=now() WHERE id=$1`, [id]));
    return this.one(council, id);
  }
  /** Bookings nobody checked in to, past the room's release time, give the room back. */
  async releaseNoShows(council: string): Promise<number> {
    const rel = await this.tenant.withUser(council, null, async (c) => (await c.query(
      `UPDATE property.room_booking b SET status='released', released_at=now()
         FROM property.venue v WHERE v.id=b.venue_id AND v.checkin_required AND b.status='booked'
          AND b.start_at + make_interval(mins => v.checkin_release_minutes) < now() AND b.end_at > b.start_at
       RETURNING b.id, b.booked_by, b.reference, v.name`)).rows as any[]);
    for (const b of rel) {
      await this.push(council, b.id).catch(() => undefined);
      if (b.booked_by) await this.tenant.query(council, `INSERT INTO property.staff_notification (user_id, kind, title, body, link_kind, link_id) VALUES ($1,'rooms','Room released',$2,'room_booking',$3)`,
        [b.booked_by, `${b.reference}: nobody checked in to ${b.name}, so the room was released for others.`, b.id]).catch(() => undefined);
    }
    return rel.length;
  }

  // ================================================================ the panel (public, token protected)
  private async byToken(council: string, token: string) {
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(String(token || ''))) throw new NotFoundException('Not found.');
    const [v] = await this.tenant.query<any>(council, `SELECT id, name, capacity, checkin_required, checkin_release_minutes FROM property.venue WHERE panel_token=$1 AND is_internal AND is_active`, [token]);
    if (!v) throw new NotFoundException('Not found.');
    return v;
  }
  /** What a room panel shows. Subjects are shown; organisers are not. */
  async panel(council: string, token: string) {
    const v = await this.byToken(council, token);
    const rows = await this.tenant.query<any>(council, `SELECT id, subject, start_at, end_at, status FROM property.room_booking WHERE venue_id=$1 AND status IN ${LIVE} AND end_at > now() AND start_at < now() + interval '1 day' ORDER BY start_at LIMIT 8`, [v.id]);
    const now = Date.now();
    const current = rows.find((r) => new Date(r.start_at).getTime() <= now && new Date(r.end_at).getTime() > now) || null;
    const next = rows.filter((r) => new Date(r.start_at).getTime() > now);
    const endOfDay = new Date(); endOfDay.setHours(23, 59, 0, 0);
    let status: string;
    if (current) status = `In use until ${fmtTime(new Date(current.end_at))}`;
    else if (next[0] && new Date(next[0].start_at).getTime() < endOfDay.getTime()) status = `Available until ${fmtTime(new Date(next[0].start_at))}`;
    else status = 'Available for the rest of the day';
    const canCheckIn = (r: any) => v.checkin_required && r.status === 'booked' && new Date(r.start_at).getTime() - 15 * 60000 <= now && new Date(r.end_at).getTime() > now;
    const checkInFor = rows.find((r) => canCheckIn(r));
    return { room: v.name, capacity: v.capacity, status, available: !current, now: new Date().toISOString(),
      current: current ? { id: current.id, subject: current.subject, startAt: current.start_at, endAt: current.end_at, checkedIn: current.status === 'checked_in' } : null,
      next: next.slice(0, 4).map((r) => ({ id: r.id, subject: r.subject, startAt: r.start_at, endAt: r.end_at })),
      checkIn: checkInFor ? { id: checkInFor.id, subject: checkInFor.subject, releaseAt: new Date(new Date(checkInFor.start_at).getTime() + v.checkin_release_minutes * 60000).toISOString() } : null };
  }
  async panelCheckIn(council: string, token: string, bookingId: string) {
    const v = await this.byToken(council, token);
    const [b] = await this.tenant.query<any>(council, `SELECT id FROM property.room_booking WHERE id=$1 AND venue_id=$2`, [UUID.test(String(bookingId)) ? bookingId : null, v.id]);
    if (!b) throw new NotFoundException('Not found.');
    await this.checkIn(council, null, b.id);
    return this.panel(council, token);
  }

  // ================================================================ occupancy
  async occupancy(council: string, q: any = {}) {
    const from = q.from || new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10), to = q.to || new Date().toISOString().slice(0, 10);
    return this.tenant.query(council,
      `SELECT v.id, v.name AS room,
              count(b.*) FILTER (WHERE b.status <> 'cancelled')::int AS booked,
              count(b.*) FILTER (WHERE b.status = 'checked_in' OR b.checked_in_at IS NOT NULL)::int AS "checkedIn",
              count(b.*) FILTER (WHERE b.status = 'released')::int AS released,
              round(COALESCE(sum(extract(epoch FROM (b.end_at - b.start_at)) / 3600) FILTER (WHERE b.status <> 'cancelled'), 0)::numeric, 1) AS "bookedHours",
              round(COALESCE(sum(extract(epoch FROM (b.end_at - b.start_at)) / 3600) FILTER (WHERE b.checked_in_at IS NOT NULL), 0)::numeric, 1) AS "usedHours"
         FROM property.venue v LEFT JOIN property.room_booking b ON b.venue_id=v.id AND b.start_at >= $1::date AND b.start_at < ($2::date + 1)
        WHERE v.is_internal GROUP BY v.id, v.name ORDER BY v.name`, [from, to]);
  }
}
