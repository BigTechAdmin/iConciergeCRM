import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';
import { VenueService } from '../venue/venue.service';
import { VenueExtrasService } from '../venue/venue-extras.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { zAddDays, zDow, zInstant } from '../venue/venue-time';

/* =============================================================================
 * SPORTSGROUNDS: SEASONAL ALLOCATION (build 43, BKG-09)
 *
 * Each winter and summer the council shares its sportsgrounds between the
 * clubs. This is the round that does it:
 *
 *   SEASON      the dates, when clubs may apply, the grounds in it (how many
 *               teams each takes at once, whether it is lit and until when it
 *               can be used), the seasonal fee category, and the documents
 *               every club must send (insurance and child safety by default).
 *   APPLY       clubs apply in the resident app: their teams, age groups,
 *               preferred grounds, days and start times, training or match, and
 *               the documents.
 *   ALLOCATE    the officer places each team on a FIXTURE GRID (grounds by days
 *               by time slots). A clash is flagged: more teams on a ground than
 *               it takes, a time past the lights (or past dusk on an unlit
 *               ground), or an existing booking of the ground.
 *   ISSUE       each allocation becomes a seasonal venue booking (a weekly
 *               series on the season's dates, at the season's fee category),
 *               approved, which raises its invoice through Venue Hire exactly as
 *               any approved booking does.
 *   WEATHER     closing grounds for wet weather cancels what is booked on them
 *               (no cancellation fee, refunds as Venue Hire's closures do) and
 *               tells every affected club by app, email and SMS (each by the
 *               club contact's own preferences) in one action.
 *   CONDITION   ground inspections and condition records, linked to a Field
 *               Inspections capture where the officer took one in the field.
 * ===========================================================================*/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const txt = (v: any, n = 200): string | null => { const s = v == null ? '' : String(v).trim(); return s ? s.slice(0, n) : null; };
const ymd = (v: any): string | null => (v == null || v === '' ? null : v instanceof Date ? v.toISOString().slice(0, 10) : /^\d{4}-\d{2}-\d{2}/.test(String(v)) ? String(v).slice(0, 10) : null);
const hm = (v: any): string | null => { const m = /^(\d{1,2}):(\d{2})/.exec(String(v || '')); if (!m) return null; const h = Number(m[1]), mi = Number(m[2]); return h < 24 && mi < 60 ? `${String(h).padStart(2, '0')}:${m[2]}` : null; };
const mins = (t: string) => { const [h, m] = String(t).slice(0, 5).split(':').map(Number); return h * 60 + m; };
export const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const SG_DOCS: Record<string, string> = { insurance: 'Public liability insurance', child_safety: 'Child safety (working with children) statement', constitution: 'Club constitution or incorporation', other: 'Other' };
const STATUS_LABEL: Record<string, string> = { draft: 'Draft (not sent)', submitted: 'With the council', allocated: 'Allocated', declined: 'Not allocated', withdrawn: 'Withdrawn' };

@Injectable()
export class SportsgroundsService {
  constructor(private readonly tenant: TenantService, private readonly venue: VenueService, private readonly extras: VenueExtrasService,
              private readonly attachments: AttachmentsService, @Optional() private readonly notifications?: NotificationsService) {}

  // ================================================================ seasons
  async seasons(council: string) {
    return this.tenant.query(council,
      `SELECT s.id, s.code, s.name, s.sport, s.starts_on AS "startsOn", s.ends_on AS "endsOn", s.applications_open AS "applicationsOpen", s.applications_close AS "applicationsClose", s.status,
              (SELECT count(*)::int FROM property.sg_season_ground g WHERE g.season_id=s.id) AS grounds,
              (SELECT count(*)::int FROM property.sg_application a WHERE a.season_id=s.id AND a.status <> 'draft') AS applications,
              (SELECT count(*)::int FROM property.sg_team t JOIN property.sg_application a ON a.id=t.application_id WHERE a.season_id=s.id AND a.status IN ('submitted','allocated')) AS teams,
              (SELECT count(*)::int FROM property.sg_allocation x WHERE x.season_id=s.id AND x.status <> 'cancelled') AS allocations
         FROM property.sg_season s ORDER BY s.starts_on DESC`);
  }
  async season(council: string, id: string) {
    if (!UUID.test(String(id))) throw new NotFoundException('That season was not found.');
    const [s] = await this.tenant.query<any>(council, `SELECT s.*, f.name AS fee_category FROM property.sg_season s LEFT JOIN property.venue_fee_category f ON f.id=s.fee_category_id WHERE s.id=$1`, [id]);
    if (!s) throw new NotFoundException('That season was not found.');
    const grounds = await this.tenant.query(council, `SELECT g.id, g.venue_id AS "venueId", v.name, g.capacity, g.lit, to_char(g.lights_until,'HH24:MI') AS "lightsUntil"
      FROM property.sg_season_ground g JOIN property.venue v ON v.id=g.venue_id WHERE g.season_id=$1 ORDER BY v.name`, [id]);
    return { id: s.id, code: s.code, name: s.name, sport: s.sport, startsOn: ymd(s.starts_on), endsOn: ymd(s.ends_on), applicationsOpen: s.applications_open, applicationsClose: s.applications_close,
      status: s.status, feeCategoryId: s.fee_category_id, feeCategory: s.fee_category, requiredDocuments: s.required_documents || [], slotMinutes: s.slot_minutes,
      dayStart: String(s.day_start).slice(0, 5), dayEnd: String(s.day_end).slice(0, 5), notes: s.notes, grounds, documentTypes: SG_DOCS };
  }
  async saveSeason(council: string, user: string | null, dto: any) {
    const name = txt(dto?.name);
    if (!name) throw new BadRequestException('Give the season a name, such as Winter 2027.');
    const from = ymd(dto?.startsOn), to = ymd(dto?.endsOn);
    if (!from || !to || to <= from) throw new BadRequestException('Give the season\'s first and last day, the last after the first.');
    const docs = (Array.isArray(dto?.requiredDocuments) ? dto.requiredDocuments : ['insurance', 'child_safety']).filter((d: string) => SG_DOCS[d]);
    const slot = [15, 30, 60].includes(Number(dto?.slotMinutes)) ? Number(dto.slotMinutes) : 30;
    const ds = hm(dto?.dayStart) || '06:00', de = hm(dto?.dayEnd) || '22:00';
    if (mins(de) <= mins(ds)) throw new BadRequestException('The day on the grid has to end after it starts.');
    const fee = dto?.feeCategoryId && UUID.test(String(dto.feeCategoryId)) ? dto.feeCategoryId : null;
    const vals = [name, txt(dto?.sport, 60), from, to, dto?.applicationsOpen || null, dto?.applicationsClose || null, fee, docs, slot, ds, de, txt(dto?.notes, 2000)];
    const id = await this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        const r = await c.query(`UPDATE property.sg_season SET name=$2, sport=$3, starts_on=$4, ends_on=$5, applications_open=$6, applications_close=$7, fee_category_id=$8, required_documents=$9,
                                   slot_minutes=$10, day_start=$11, day_end=$12, notes=$13 WHERE id=$1 RETURNING id`, [dto.id, ...vals]);
        if (!r.rowCount) throw new NotFoundException('That season was not found.');
        return dto.id;
      }
      const code = (txt(dto?.code, 30) || name).toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30);
      return (await c.query(`INSERT INTO property.sg_season (code, name, sport, starts_on, ends_on, applications_open, applications_close, fee_category_id, required_documents, slot_minutes, day_start, day_end, notes, created_by)
                             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`, [code, ...vals, user])).rows[0].id;
    }).catch((e: any) => { if (e?.code === '23505') throw new BadRequestException('A season with that code already exists.'); throw e; });
    if (Array.isArray(dto?.grounds)) await this.setGrounds(council, user, id, dto.grounds);
    return this.season(council, id);
  }
  async setGrounds(council: string, user: string | null, id: string, grounds: any[]) {
    await this.tenant.withUser(council, user, async (c) => {
      const keep: string[] = [];
      for (const g of grounds) {
        if (!UUID.test(String(g?.venueId))) continue;
        const cap = Math.max(1, Math.min(20, Math.round(Number(g.capacity) || 1)));
        await c.query(`INSERT INTO property.sg_season_ground (season_id, venue_id, capacity, lit, lights_until) VALUES ($1,$2,$3,$4,$5)
                       ON CONFLICT (season_id, venue_id) DO UPDATE SET capacity=EXCLUDED.capacity, lit=EXCLUDED.lit, lights_until=EXCLUDED.lights_until`,
          [id, g.venueId, cap, g.lit === true, hm(g.lightsUntil) || (g.lit ? '21:00' : '17:30')]);
        keep.push(g.venueId);
      }
      const used = (await c.query(`SELECT DISTINCT venue_id FROM property.sg_allocation WHERE season_id=$1 AND status <> 'cancelled'`, [id])).rows.map((r: any) => r.venue_id);
      const dropping = used.filter((v: string) => !keep.includes(v));
      if (dropping.length) throw new BadRequestException('A ground with teams allocated to it stays in the season. Move those teams first.');
      await c.query(`DELETE FROM property.sg_season_ground WHERE season_id=$1 AND NOT (venue_id = ANY($2::uuid[]))`, [id, keep]);
    });
  }
  async seasonAction(council: string, user: string | null, id: string, action: string) {
    const s = await this.season(council, id);
    const next: Record<string, [string[], string]> = { open: [['draft'], 'open'], allocate: [['open'], 'allocating'], close: [['issued', 'allocating', 'open'], 'closed'], reopen: [['allocating'], 'open'] };
    const rule = next[action];
    if (!rule) throw new BadRequestException('Open the season, start allocating, or close it.');
    if (!rule[0].includes(s.status)) throw new BadRequestException(`A ${s.status} season cannot be ${action === 'allocate' ? 'allocated' : action + 'ed'}.`);
    if (action === 'open' && !s.grounds.length) throw new BadRequestException('Add the grounds in the season before opening it to clubs.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.sg_season SET status=$2 WHERE id=$1`, [id, rule[1]]));
    return this.season(council, id);
  }

  // ================================================================ applications (staff)
  async applications(council: string, seasonId: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT a.id, a.reference, a.club_name AS "clubName", a.contact_name AS "contactName", a.status, a.submitted_at AS "submittedAt", a.channel,
              (SELECT count(*)::int FROM property.sg_team t WHERE t.application_id=a.id) AS teams,
              (SELECT count(*)::int FROM property.sg_allocation x JOIN property.sg_team t ON t.id=x.team_id WHERE t.application_id=a.id AND x.status <> 'cancelled') AS allocated
         FROM property.sg_application a WHERE a.season_id=$1 AND a.status <> 'draft' ORDER BY a.club_name`, [seasonId]);
    return rows.map((r) => ({ ...r, statusLabel: STATUS_LABEL[r.status] }));
  }
  async application(council: string, id: string) {
    if (!UUID.test(String(id))) throw new NotFoundException('That application was not found.');
    const [a] = await this.tenant.query<any>(council, `SELECT a.*, s.name AS season, s.required_documents FROM property.sg_application a JOIN property.sg_season s ON s.id=a.season_id WHERE a.id=$1`, [id]);
    if (!a) throw new NotFoundException('That application was not found.');
    const teams = await this.tenant.query<any>(council,
      `SELECT t.id, t.name, t.age_group AS "ageGroup", t.players, t.need, t.sessions, t.duration_minutes AS "durationMinutes", t.preferred_venue_ids AS "preferredVenueIds",
              t.preferred_days AS "preferredDays", to_char(t.preferred_start,'HH24:MI') AS "preferredStart", t.needs_lights AS "needsLights",
              (SELECT json_agg(json_build_object('id', x.id, 'venue', v.name, 'day', x.day_of_week, 'start', to_char(x.start_time,'HH24:MI'), 'end', to_char(x.end_time,'HH24:MI'), 'status', x.status, 'seriesNumber', x.series_number) ORDER BY x.day_of_week, x.start_time)
                 FROM property.sg_allocation x JOIN property.venue v ON v.id=x.venue_id WHERE x.team_id=t.id AND x.status <> 'cancelled') AS allocations
         FROM property.sg_team t WHERE t.application_id=$1 ORDER BY t.sort_order, t.name`, [id]);
    const documents = (await this.attachments.list(council, 'sg_application', id) as any[]).map((d) => ({ ...d, docTypeLabel: SG_DOCS[d.docType] || d.docType || 'Document' }));
    return { id: a.id, reference: a.reference, seasonId: a.season_id, season: a.season, clubName: a.club_name, contactName: a.contact_name, contactPhone: a.contact_phone, contactEmail: a.contact_email,
      organisationId: a.organisation_id, status: a.status, statusLabel: STATUS_LABEL[a.status], notes: a.notes, decisionNote: a.decision_note, submittedAt: a.submitted_at,
      requiredDocuments: (a.required_documents || []).map((d: string) => ({ code: d, label: SG_DOCS[d] || d })), teams, documents };
  }
  async decline(council: string, user: string | null, id: string, note: string) {
    if (!txt(note)) throw new BadRequestException('Say why the club is not allocated; they are told.');
    const a = await this.application(council, id);
    if (!['submitted'].includes(a.status)) throw new BadRequestException('Only an application with the council can be declined.');
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.sg_application SET status='declined', decision_note=$2 WHERE id=$1`, [id, txt(note, 2000)]));
    const [row] = await this.tenant.query<any>(council, `SELECT customer_id FROM property.sg_application WHERE id=$1`, [id]);
    await this.notifications?.notifyCustomer(council, { customerId: row?.customer_id, title: `Seasonal allocation: ${a.season}`, body: `Your application ${a.reference} was not allocated. ${txt(note, 500)}`, moduleCode: 'venue', sourceRecordId: id }).catch(() => undefined);
    return this.application(council, id);
  }

  // ================================================================ the fixture grid
  async grid(council: string, seasonId: string) {
    const s = await this.season(council, seasonId);
    const allocations = await this.tenant.query<any>(council,
      `SELECT x.id, x.team_id AS "teamId", x.venue_id AS "venueId", x.day_of_week AS day, to_char(x.start_time,'HH24:MI') AS start, to_char(x.end_time,'HH24:MI') AS "end", x.status,
              x.series_number AS "seriesNumber", x.bookings, x.skipped, t.name AS team, t.need, t.age_group AS "ageGroup", t.needs_lights AS "needsLights", a.club_name AS club, a.reference
         FROM property.sg_allocation x JOIN property.sg_team t ON t.id=x.team_id JOIN property.sg_application a ON a.id=t.application_id
        WHERE x.season_id=$1 AND x.status <> 'cancelled' ORDER BY x.day_of_week, x.start_time`, [seasonId]);
    const teams = await this.tenant.query<any>(council,
      `SELECT t.id, t.name, t.age_group AS "ageGroup", t.need, t.sessions, t.duration_minutes AS "durationMinutes", t.preferred_venue_ids AS "preferredVenueIds", t.preferred_days AS "preferredDays",
              to_char(t.preferred_start,'HH24:MI') AS "preferredStart", t.needs_lights AS "needsLights", a.club_name AS club, a.reference, a.id AS "applicationId",
              (SELECT count(*)::int FROM property.sg_allocation x WHERE x.team_id=t.id AND x.status <> 'cancelled') AS placed
         FROM property.sg_team t JOIN property.sg_application a ON a.id=t.application_id WHERE a.season_id=$1 AND a.status IN ('submitted','allocated') ORDER BY a.club_name, t.sort_order`, [seasonId]);
    const clashes = await this.clashes(council, s, allocations);
    const slots: string[] = [];
    for (let m = mins(s.dayStart); m < mins(s.dayEnd); m += s.slotMinutes) slots.push(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
    return { season: s, days: DAYS.map((name, i) => ({ day: i, name })), slots, grounds: s.grounds, allocations: allocations.map((a) => ({ ...a, clashes: clashes.filter((c) => c.allocationIds.includes(a.id)).map((c) => c.message) })),
      teams: teams.map((t) => ({ ...t, unplaced: Math.max(0, t.sessions - t.placed) })), clashes };
  }

  /** Every clash in the season's allocations, each with the allocations it involves. */
  private async clashes(council: string, s: any, allocations: any[]) {
    const out: Array<{ kind: string; message: string; allocationIds: string[] }> = [];
    const ground = new Map<string, any>(s.grounds.map((g: any) => [g.venueId, g]));
    for (const g of s.grounds) {
      for (let d = 0; d < 7; d++) {
        const here = allocations.filter((a) => a.venueId === g.venueId && a.day === d);
        // At every start time, how many teams are on the ground at once.
        for (const a of here) {
          const at = here.filter((b) => mins(b.start) < mins(a.end) && mins(b.end) > mins(a.start));
          if (at.length > g.capacity && !out.some((c) => c.kind === 'capacity' && c.allocationIds.includes(a.id))) {
            out.push({ kind: 'capacity', message: `${g.name} takes ${g.capacity} team${g.capacity === 1 ? '' : 's'} at once; ${at.length} are on it ${DAYS[d]} ${a.start}.`, allocationIds: at.map((b) => b.id) });
          }
        }
      }
    }
    for (const a of allocations) {
      const g = ground.get(a.venueId);
      if (!g) { out.push({ kind: 'ground', message: `${a.team} is on a ground that is no longer in the season.`, allocationIds: [a.id] }); continue; }
      if (mins(a.end) > mins(g.lightsUntil)) out.push({ kind: 'lights', message: g.lit ? `${a.team} runs to ${a.end}; the lights at ${g.name} go off at ${g.lightsUntil}.` : `${a.team} runs to ${a.end}; ${g.name} has no lights and is usable until ${g.lightsUntil}.`, allocationIds: [a.id] });
      if (a.needsLights && !g.lit) out.push({ kind: 'lights', message: `${a.team} asked for a lit ground; ${g.name} is not lit.`, allocationIds: [a.id] });
    }
    // An existing booking of the ground on that weekday and time, within the season (not one this round issued).
    for (const a of allocations.filter((x) => x.status === 'draft')) {
      const [hit] = await this.tenant.query<any>(council,
        `SELECT b.booking_number, b.event_name FROM property.venue_booking b
          WHERE b.venue_id=$1 AND b.status IN ('tentative','requested','approved','confirmed')
            AND (b.start_at AT TIME ZONE 'Australia/Sydney')::date BETWEEN $2::date AND $3::date
            AND extract(dow FROM (b.start_at AT TIME ZONE 'Australia/Sydney'))::int = $4
            AND (b.start_at AT TIME ZONE 'Australia/Sydney')::time < $6::time AND (b.end_at AT TIME ZONE 'Australia/Sydney')::time > $5::time
          LIMIT 1`, [a.venueId, s.startsOn, s.endsOn, a.day, a.start, a.end]);
      if (hit) out.push({ kind: 'booking', message: `${a.team} clashes with booking ${hit.booking_number}${hit.event_name ? ` (${hit.event_name})` : ''} on ${DAYS[a.day]}s in the season.`, allocationIds: [a.id] });
    }
    return out;
  }

  async saveAllocation(council: string, user: string | null, seasonId: string, dto: any) {
    const s = await this.season(council, seasonId);
    if (!['open', 'allocating'].includes(s.status)) throw new BadRequestException('Teams are allocated while the season is open or being allocated.');
    if (!UUID.test(String(dto?.teamId)) || !UUID.test(String(dto?.venueId))) throw new BadRequestException('Choose the team and the ground.');
    if (!s.grounds.some((g: any) => g.venueId === dto.venueId)) throw new BadRequestException('That ground is not in the season.');
    const day = Number(dto?.day);
    if (!(day >= 0 && day <= 6)) throw new BadRequestException('Choose the day.');
    const start = hm(dto?.start);
    if (!start) throw new BadRequestException('Choose the start time.');
    const [team] = await this.tenant.query<any>(council, `SELECT t.duration_minutes FROM property.sg_team t JOIN property.sg_application a ON a.id=t.application_id WHERE t.id=$1 AND a.season_id=$2 AND a.status IN ('submitted','allocated')`, [dto.teamId, seasonId]);
    if (!team) throw new BadRequestException('That team is not in an application for this season.');
    const endM = dto?.end && hm(dto.end) ? mins(hm(dto.end)!) : mins(start) + Number(team.duration_minutes);
    if (endM <= mins(start) || endM > 24 * 60) throw new BadRequestException('The session has to end after it starts, on the same day.');
    if (mins(start) < mins(s.dayStart) || endM > mins(s.dayEnd)) throw new BadRequestException(`Sessions are between ${s.dayStart} and ${s.dayEnd}.`);
    const end = `${String(Math.floor(endM / 60)).padStart(2, '0')}:${String(endM % 60).padStart(2, '0')}`;
    const id = await this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        const r = await c.query(`UPDATE property.sg_allocation SET venue_id=$2, day_of_week=$3, start_time=$4, end_time=$5 WHERE id=$1 AND season_id=$6 AND status='draft' RETURNING id`, [dto.id, dto.venueId, day, start, end, seasonId]);
        if (!r.rowCount) throw new BadRequestException('Only an allocation not yet issued can be moved.');
        return dto.id;
      }
      return (await c.query(`INSERT INTO property.sg_allocation (season_id, team_id, venue_id, day_of_week, start_time, end_time, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [seasonId, dto.teamId, dto.venueId, day, start, end, user])).rows[0].id;
    });
    const g = await this.grid(council, seasonId);
    const mine = g.allocations.find((a: any) => a.id === id);
    return { id, clashes: mine?.clashes || [], grid: g };
  }
  async removeAllocation(council: string, user: string | null, id: string) {
    const r = await this.tenant.withUser(council, user, (c) => c.query(`DELETE FROM property.sg_allocation WHERE id=$1 AND status='draft' RETURNING season_id`, [id]));
    if (!r.rowCount) throw new BadRequestException('Only an allocation not yet issued can be removed. Cancel the seasonal booking in Venue Hire instead.');
    return { removed: true };
  }

  /** Every draft allocation becomes a seasonal venue booking, approved, so each raises its invoice. */
  async issue(council: string, user: string | null, seasonId: string, opts: { allowClashes?: boolean } = {}) {
    const g = await this.grid(council, seasonId);
    const s = g.season;
    if (s.status !== 'allocating') throw new BadRequestException('Start allocating before issuing the allocations.');
    const drafts = g.allocations.filter((a: any) => a.status === 'draft');
    if (!drafts.length) throw new BadRequestException('There is nothing to issue.');
    const blocking = drafts.filter((a: any) => a.clashes.length);
    if (blocking.length && !opts.allowClashes) throw new BadRequestException(`${blocking.length} allocation${blocking.length === 1 ? ' has a clash' : 's have clashes'}: ${blocking[0].clashes[0]} Resolve them, or issue with the clashes accepted.`);
    let bookings = 0, invoices = 0, skippedTotal = 0;
    const results: any[] = [];
    for (const a of drafts) {
      const [app] = await this.tenant.query<any>(council, `SELECT a.id, a.customer_id, a.club_name, a.contact_name, a.contact_phone FROM property.sg_application a JOIN property.sg_team t ON t.application_id=a.id WHERE t.id=$1`, [a.teamId]);
      let first: string = String(s.startsOn); while (zDow(first) !== a.day) first = zAddDays(first, 1);
      if (first > String(s.endsOn)) { results.push({ id: a.id, booked: 0, note: 'That day does not fall in the season.' }); continue; }
      try {
        const r: any = await this.venue.saveRecurringBooking(council, user, {
          venueId: a.venueId, customerId: app.customer_id || null, startAt: zInstant(first, a.start).toISOString(), endAt: zInstant(first, a.end).toISOString(),
          rateBasis: 'hourly', eventName: `${app.club_name}: ${a.team} (${a.need})`.slice(0, 200), purpose: `Seasonal allocation ${s.name}`, contactName: app.contact_name, contactPhone: app.contact_phone,
          feeCategoryId: s.feeCategoryId || null, recurrence: { frequency: 'weekly', daysOfWeek: [a.day], until: s.endsOn }, eventType: null, intakeData: { seasonalAllocation: a.id },
        });
        let approved = 0;
        for (const b of r.booked) { try { const x: any = await this.venue.approve(council, user, b.id); approved++; if (x?.feeInvoiceId || x?.invoiceId) invoices++; } catch { /* leave as requested */ } }
        invoices += 0;
        bookings += r.booked.length; skippedTotal += r.skipped.length;
        await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.sg_allocation SET status='issued', series_id=$2, series_number=$3, bookings=$4, skipped=$5, issued_at=now(), issue_note=$6 WHERE id=$1`,
          [a.id, r.seriesId, r.seriesNumber, r.booked.length, r.skipped.length, r.skipped.length ? `Not booked: ${r.skipped.map((x: any) => `${String(x.startAt).slice(0, 10)} (${x.reason})`).join('; ').slice(0, 900)}` : null]));
        results.push({ id: a.id, team: a.team, booked: r.booked.length, approved, skipped: r.skipped.length, seriesNumber: r.seriesNumber });
      } catch (e: any) {
        await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.sg_allocation SET issue_note=$2 WHERE id=$1`, [a.id, String(e?.message || e).slice(0, 900)]));
        results.push({ id: a.id, team: a.team, booked: 0, note: String(e?.message || e) });
      }
    }
    const inv = await this.tenant.query<any>(council, `SELECT count(DISTINCT b.fee_invoice_id)::int AS n FROM property.venue_booking b JOIN property.sg_allocation x ON x.series_id=b.series_id WHERE x.season_id=$1 AND b.fee_invoice_id IS NOT NULL`, [seasonId]);
    invoices = inv[0]?.n || 0;
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.sg_application a SET status='allocated' WHERE a.season_id=$1 AND a.status='submitted' AND EXISTS (SELECT 1 FROM property.sg_team t JOIN property.sg_allocation x ON x.team_id=t.id WHERE t.application_id=a.id AND x.status='issued')`, [seasonId]);
      if (!(await c.query(`SELECT 1 FROM property.sg_allocation WHERE season_id=$1 AND status='draft'`, [seasonId])).rowCount) await c.query(`UPDATE property.sg_season SET status='issued' WHERE id=$1`, [seasonId]);
    });
    const told = await this.tenant.query<any>(council, `SELECT DISTINCT a.customer_id, a.reference FROM property.sg_application a WHERE a.season_id=$1 AND a.status='allocated' AND a.customer_id IS NOT NULL`, [seasonId]);
    for (const t of told) await this.notifications?.notifyCustomer(council, { customerId: t.customer_id, title: `Seasonal allocation: ${s.name}`, body: `Your grounds for ${s.name} are allocated (${t.reference}). The bookings and the invoice are in the app.`, moduleCode: 'venue' }).catch(() => undefined);
    return { allocations: results.length, bookings, invoices, skipped: skippedTotal, results };
  }

  // ================================================================ wet weather
  async weatherClosure(council: string, user: string | null, dto: any) {
    const venues: string[] = (Array.isArray(dto?.venueIds) ? dto.venueIds : []).filter((v: any) => UUID.test(String(v)));
    if (!venues.length) throw new BadRequestException('Choose the grounds to close.');
    const reason = txt(dto?.reason, 300);
    if (!reason) throw new BadRequestException('Give the reason; every club is told it.');
    const day = ymd(dto?.date);
    if (!day) throw new BadRequestException('Choose the day the grounds are closed.');
    const from = zInstant(day, hm(dto?.from) || '00:00').toISOString();
    const to = dto?.to && hm(dto.to) ? zInstant(day, hm(dto.to)!).toISOString() : zInstant(zAddDays(day, 1), '00:00').toISOString();
    let cancelled = 0; const closures: string[] = []; const customers = new Map<string, string[]>();
    for (const v of venues) {
      const cl: any = await this.extras.saveClosure(council, user, { venueId: v, startsAt: from, endsAt: to, kind: 'reactive', reason: `Wet weather: ${reason}` });
      closures.push(cl.id);
      const applied: any = await this.extras.applyClosure(council, user, cl.id);
      cancelled += applied.cancelled;
      for (const b of applied.bookings) {
        const [row] = await this.tenant.query<any>(council, `SELECT b.customer_id, v.name FROM property.venue_booking b JOIN property.venue v ON v.id=b.venue_id WHERE b.id=$1`, [b.id]);
        if (row?.customer_id) customers.set(row.customer_id, [...(customers.get(row.customer_id) || []), `${row.name} ${String(b.startAt).slice(11, 16)}`]);
      }
    }
    let notified = 0;
    for (const [cust, list] of customers) {
      const r = await this.notifications?.notifyCustomer(council, { customerId: cust, categoryCode: 'service_updates', title: 'Ground closed: wet weather', body: `${list.join(', ')} on ${day} is cancelled. ${reason} There is no charge for the cancelled booking.`, moduleCode: 'venue' }).catch(() => ({ sent: false }));
      if (r?.sent) notified++;
    }
    const id = (await this.tenant.withUser(council, user, (c) => c.query(`INSERT INTO property.sg_weather_closure (closure_id, season_id, venue_ids, reason, clubs, notified, cancelled, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [closures[0], UUID.test(String(dto?.seasonId || '')) ? dto.seasonId : null, venues, reason, customers.size, notified, cancelled, user]))).rows[0].id;
    return { id, closures, cancelled, clubs: customers.size, notified };
  }
  async weatherClosures(council: string) {
    return this.tenant.query(council, `SELECT w.id, w.reason, w.clubs, w.notified, w.cancelled, w.created_at AS "createdAt", u.display_name AS "by",
        (SELECT string_agg(v.name, ', ') FROM property.venue v WHERE v.id = ANY(w.venue_ids)) AS grounds
      FROM property.sg_weather_closure w LEFT JOIN platform.app_user u ON u.id=w.created_by ORDER BY w.created_at DESC LIMIT 200`);
  }

  // ================================================================ ground condition
  async conditions(council: string, venueId?: string) {
    return this.tenant.query(council, `SELECT g.id, g.venue_id AS "venueId", v.name AS ground, g.inspected_on AS "inspectedOn", g.condition, g.notes, g.field_capture_id AS "fieldCaptureId", u.display_name AS "by"
      FROM property.sg_ground_condition g JOIN property.venue v ON v.id=g.venue_id LEFT JOIN platform.app_user u ON u.id=g.inspected_by
      WHERE ($1::uuid IS NULL OR g.venue_id=$1) ORDER BY g.inspected_on DESC, g.created_at DESC LIMIT 500`, [venueId && UUID.test(venueId) ? venueId : null]);
  }
  async saveCondition(council: string, user: string | null, dto: any) {
    if (!UUID.test(String(dto?.venueId))) throw new BadRequestException('Choose the ground.');
    if (!['good', 'fair', 'poor', 'closed'].includes(dto?.condition)) throw new BadRequestException('Record the ground as good, fair, poor or closed.');
    const cap = dto?.fieldCaptureId && UUID.test(String(dto.fieldCaptureId)) ? dto.fieldCaptureId : null;
    if (cap && !(await this.tenant.query(council, `SELECT 1 FROM property.field_capture WHERE id=$1`, [cap]).catch(() => [])).length) throw new BadRequestException('That Field Inspections capture was not found.');
    const id = (await this.tenant.withUser(council, user, (c) => c.query(`INSERT INTO property.sg_ground_condition (venue_id, inspected_on, condition, notes, inspected_by, field_capture_id) VALUES ($1,COALESCE($2::date,current_date),$3,$4,$5,$6) RETURNING id`,
      [dto.venueId, ymd(dto?.inspectedOn), dto.condition, txt(dto?.notes, 2000), user, cap]))).rows[0].id;
    return (await this.conditions(council, dto.venueId)).find((x: any) => x.id === id);
  }
  async lookups(council: string) {
    const venues = await this.tenant.query(council, `SELECT id, name, facility_type AS "facilityType" FROM property.venue WHERE is_active AND COALESCE(is_bookable, true) AND NOT COALESCE(is_internal,false) ORDER BY name`);
    const feeCategories = await this.tenant.query(council, `SELECT id, name FROM property.venue_fee_category WHERE COALESCE(is_active,true) ORDER BY name`).catch(() => []);
    return { venues, feeCategories, documentTypes: Object.entries(SG_DOCS).map(([code, label]) => ({ code, label })), days: DAYS };
  }

  // ================================================================ the resident app
  private async mine(c: PoolClient | null, council: string, customerId: string, id: string, lock = false) {
    if (!UUID.test(String(id))) throw new NotFoundException('That application was not found.');
    const q = `SELECT a.*, s.status AS season_status, s.applications_open, s.applications_close, s.required_documents FROM property.sg_application a JOIN property.sg_season s ON s.id=a.season_id WHERE a.id=$1 AND a.customer_id=$2${lock ? ' FOR UPDATE OF a' : ''}`;
    const r = c ? (await c.query(q, [id, customerId])).rows[0] : (await this.tenant.query<any>(council, q, [id, customerId]))[0];
    if (!r) throw new NotFoundException('That application was not found.');
    return r;
  }
  private seasonOpen(s: any) {
    const now = Date.now();
    return s.status === 'open' && (!s.applications_open || new Date(s.applications_open).getTime() <= now) && (!s.applications_close || new Date(s.applications_close).getTime() > now);
  }
  async portalHome(council: string, customerId: string) {
    const seasons = (await this.tenant.query<any>(council, `SELECT * FROM property.sg_season WHERE status IN ('open','allocating','issued') ORDER BY starts_on`))
      .map((s) => ({ id: s.id, name: s.name, sport: s.sport, startsOn: ymd(s.starts_on), endsOn: ymd(s.ends_on), applicationsClose: s.applications_close, open: this.seasonOpen(s),
        requiredDocuments: (s.required_documents || []).map((d: string) => ({ code: d, label: SG_DOCS[d] || d })) }));
    const grounds = await this.tenant.query(council, `SELECT DISTINCT g.season_id AS "seasonId", v.id, v.name, g.lit FROM property.sg_season_ground g JOIN property.venue v ON v.id=g.venue_id JOIN property.sg_season s ON s.id=g.season_id WHERE s.status IN ('open','allocating','issued') ORDER BY v.name`);
    const applications = (await this.tenant.query<any>(council, `SELECT a.id, a.reference, a.club_name AS "clubName", a.status, s.name AS season FROM property.sg_application a JOIN property.sg_season s ON s.id=a.season_id WHERE a.customer_id=$1 ORDER BY a.created_at DESC`, [customerId]))
      .map((a) => ({ ...a, statusLabel: STATUS_LABEL[a.status] }));
    return { seasons, grounds, applications, documentTypes: SG_DOCS, days: DAYS };
  }
  async portalStart(council: string, customerId: string, dto: any) {
    const [s] = await this.tenant.query<any>(council, `SELECT * FROM property.sg_season WHERE id=$1`, [UUID.test(String(dto?.seasonId)) ? dto.seasonId : null]);
    if (!s) throw new NotFoundException('That season was not found.');
    if (!this.seasonOpen(s)) throw new BadRequestException('Applications for this season are not open.');
    const club = txt(dto?.clubName);
    if (!club) throw new BadRequestException('Give the club\'s name.');
    const [cust] = await this.tenant.query<any>(council, `SELECT full_name, email, phone FROM property.customer WHERE id=$1`, [customerId]);
    const id = await this.tenant.withUser(council, null, async (c) => {
      const ref = (await c.query(`SELECT meta.next_ref('seq_sg_application','SGA-',5) AS r`)).rows[0].r;
      return (await c.query(`INSERT INTO property.sg_application (reference, season_id, customer_id, club_name, contact_name, contact_phone, contact_email, channel) VALUES ($1,$2,$3,$4,$5,$6,$7,'portal') RETURNING id`,
        [ref, s.id, customerId, club, txt(dto?.contactName) || cust?.full_name || null, txt(dto?.contactPhone, 40) || cust?.phone || null, txt(dto?.contactEmail) || cust?.email || null])).rows[0].id;
    });
    if (Array.isArray(dto?.teams)) await this.portalSave(council, customerId, id, { teams: dto.teams });
    return this.portalApplication(council, customerId, id);
  }
  async portalApplication(council: string, customerId: string, id: string) {
    const a = await this.mine(null, council, customerId, id);
    const out: any = await this.application(council, a.id);
    out.canEdit = a.status === 'draft' && this.seasonOpen({ status: a.season_status, applications_open: a.applications_open, applications_close: a.applications_close });
    out.canWithdraw = ['draft', 'submitted'].includes(a.status);
    out.documents = out.documents.map((d: any) => ({ id: d.id, fileName: d.fileName, docType: d.docType, docTypeLabel: d.docTypeLabel }));
    /* A club sees an allocation only once the council has issued it: a draft on the
       officer's grid can still move, and is not an offer. */
    out.teams = out.teams.map((t: any) => ({ ...t, allocations: (t.allocations || []).filter((x: any) => x.status === 'issued') }));
    return out;
  }
  async portalSave(council: string, customerId: string, id: string, dto: any) {
    await this.tenant.withUser(council, null, async (c) => {
      const a = await this.mine(c, council, customerId, id, true);
      if (a.status !== 'draft') throw new BadRequestException('This application has been sent, so it can no longer be changed here.');
      await c.query(`UPDATE property.sg_application SET club_name=COALESCE($2,club_name), contact_name=COALESCE($3,contact_name), contact_phone=COALESCE($4,contact_phone), contact_email=COALESCE($5,contact_email), notes=COALESCE($6,notes) WHERE id=$1`,
        [id, txt(dto?.clubName), txt(dto?.contactName), txt(dto?.contactPhone, 40), txt(dto?.contactEmail), txt(dto?.notes, 2000)]);
      if (Array.isArray(dto?.teams)) {
        if (dto.teams.length > 60) throw new BadRequestException('An application lists at most sixty teams.');
        const grounds = (await c.query(`SELECT venue_id FROM property.sg_season_ground WHERE season_id=$1`, [a.season_id])).rows.map((r: any) => r.venue_id);
        await c.query(`DELETE FROM property.sg_team WHERE application_id=$1`, [id]);
        let n = 0;
        for (const t of dto.teams) {
          const name = txt(t?.name, 120);
          if (!name) throw new BadRequestException('Give every team a name.');
          const pv = (Array.isArray(t?.preferredVenueIds) ? t.preferredVenueIds : []).filter((v: any) => grounds.includes(v));
          const pd = (Array.isArray(t?.preferredDays) ? t.preferredDays : []).map(Number).filter((d: number) => d >= 0 && d <= 6);
          await c.query(`INSERT INTO property.sg_team (application_id, name, age_group, players, need, sessions, duration_minutes, preferred_venue_ids, preferred_days, preferred_start, needs_lights, sort_order) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
            [id, name, txt(t?.ageGroup, 40), Number(t?.players) > 0 ? Math.round(Number(t.players)) : null, t?.need === 'match' ? 'match' : 'training', Math.max(1, Math.min(7, Math.round(Number(t?.sessions) || 1))),
              Math.max(15, Math.min(480, Math.round(Number(t?.durationMinutes) || 90))), pv, pd, hm(t?.preferredStart), t?.needsLights === true, ++n]);
        }
      }
    });
    return this.portalApplication(council, customerId, id);
  }
  async portalAddDocument(council: string, customerId: string, id: string, dto: any) {
    const a = await this.mine(null, council, customerId, id);
    if (a.status !== 'draft') throw new BadRequestException('Documents are added while the application is a draft.');
    const kind = String(dto?.docType || 'other');
    if (!SG_DOCS[kind]) throw new BadRequestException('Say what the document is.');
    const doc = dto?.document || dto;
    await this.attachments.upload(council, null, { entityCode: 'sg_application', recordId: id, docType: kind, fileName: doc.filename || doc.fileName, contentType: doc.contentType, dataBase64: doc.dataBase64 });
    return this.portalApplication(council, customerId, id);
  }
  async portalRemoveDocument(council: string, customerId: string, id: string, docId: string) {
    const a = await this.mine(null, council, customerId, id);
    if (a.status !== 'draft') throw new BadRequestException('A document on a sent application stays with it.');
    if (!(await this.tenant.query(council, `SELECT 1 FROM property.attachment WHERE id=$1 AND entity_code='sg_application' AND record_id=$2`, [docId, id])).length) throw new NotFoundException('That document was not found.');
    await this.attachments.remove(council, null, docId);
    return this.portalApplication(council, customerId, id);
  }
  async portalSubmit(council: string, customerId: string, id: string) {
    const out = await this.portalApplication(council, customerId, id);
    if (!out.canEdit) throw new BadRequestException('This application cannot be sent: it has been sent already, or the season has closed to applications.');
    if (!out.teams.length) throw new BadRequestException('List at least one team.');
    const missing = out.requiredDocuments.filter((d: any) => !out.documents.some((x: any) => x.docType === d.code));
    if (missing.length) throw new BadRequestException(`Add ${missing.map((d: any) => d.label.toLowerCase()).join(' and ')} before sending.`);
    await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.sg_application SET status='submitted', submitted_at=now() WHERE id=$1`, [id]));
    return { ...(await this.portalApplication(council, customerId, id)), message: `Your application ${out.reference} is with the council.` };
  }
  async portalWithdraw(council: string, customerId: string, id: string) {
    const a = await this.mine(null, council, customerId, id);
    if (!['draft', 'submitted'].includes(a.status)) throw new BadRequestException('An allocated application is changed by contacting the council.');
    await this.tenant.withUser(council, null, (c) => c.query(`UPDATE property.sg_application SET status='withdrawn' WHERE id=$1`, [id]));
    return { withdrawn: true };
  }
}
