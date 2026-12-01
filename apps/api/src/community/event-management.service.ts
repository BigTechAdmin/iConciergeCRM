import {
  BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException,
  OnApplicationBootstrap, OnModuleInit,
} from '@nestjs/common';
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'crypto';
import { TenantService } from '../database/tenant.service';
import { RegisterCount } from '../common/register-cap';
import { JobService } from '../jobs/job.service';
import { JobRegistry } from '../jobs/job.registry';
import { MaintenanceService } from '../jobs/maintenance.service';
import { EmailService } from '../email/email.service';
import { NotificationsService } from '../notifications/notifications.service';
import { CommunityService } from './community.service';

/** How many rows one event's send log returns. Failed and skipped rows come first,
 *  which is what an officer opens the screen for, so the cap costs the successful
 *  sends behind them rather than the work list. */
const SEND_LOG_CAP = 1000;
/** How many overdue contacts and organisations the details-refresh register
 *  returns. The totals beside them are counted in the database, because the button
 *  on that screen sends to everyone the predicate matches rather than to the rows
 *  listed - see staleRegister. */
const STALE_REGISTER_CAP = 1000;

/* =============================================================================
 * EventManagementService — the Events half of Community Engagement.
 *
 * Sits beside CommunityService rather than inside it: that file is already the
 * stakeholder register, the campaigns, the reminders and the whole consultation
 * hub, and events with attendees, invitations, RSVPs and a public tokenised
 * response route are enough of a thing to read on their own.
 *
 * It REUSES rather than rebuilds:
 *   • community_event, its default audience and the reminder engine (0176);
 *   • the community register (organisations, contacts, segments, consent);
 *   • NotificationsService, for any attendee who is a resident with an app;
 *   • the platform.job queue, so a 400-invitee send is not one HTTP request;
 *   • MaintenanceService.onCouncilTick, so the automated reminders share the one
 *     timer the product already has rather than starting a second one.
 *
 * ---------------------------------------------------------------------------
 * IS AN EVENT INVITATION A NOTIFICATION OR A CAMPAIGN?
 *
 * Both exist in this product and the answer decides the whole design, so it is
 * written down here.
 *
 * It is a CAMPAIGN-shaped send — a named list, per-recipient — and not a
 * resident notification, for three reasons:
 *
 *  1. THE AUDIENCE IS A LIST, NOT A CONSENT QUERY. A notification's audience is
 *     'subscribers', 'all' or one customer, resolved through
 *     notification_preference. An invitation goes to eleven named people because
 *     an officer put them on a list. Bolting a fourth audience shape onto
 *     `audienceSql` would change the meaning of the one SQL expression that the
 *     notification preview and send deliberately share.
 *
 *  2. THE NOTIFICATION SYSTEM CANNOT REACH MOST INVITEES. `audienceSql` joins
 *     property.portal_account: it can only reach residents who have signed up
 *     for the council's app. A consulate's attaché, a chamber-of-commerce
 *     president and a visiting MP have no portal account, so an invitation sent
 *     that way would report success and reach nobody.
 *
 *  3. EACH INVITATION IS DIFFERENT. Every recipient gets their OWN RSVP link. A
 *     notification message is one body delivered to many.
 *
 * What it is NOT is a parallel notification system. It obeys every rule that
 * module was built around — consent checked at send time, the delivery is what
 * is stored, `skipped` recorded rather than silently dropped, sending through
 * the job queue, and a sender that never throws into the thing that triggered
 * it — and where an attendee IS a resident, the in-app copy is raised through
 * NotificationsService.notifyCustomer, so it lands in the same inbox under the
 * same consent with the same delivery record as every other council notice.
 * ===========================================================================*/

/** Attendee kinds, as the API names them. */
export type AttendeeKind = 'contact' | 'resident' | 'adhoc';

const RSVP_STATUSES = ['not_invited', 'invited', 'accepted', 'declined', 'tentative'];
const ATTENDEE_ROLES = ['attendee', 'speaker', 'guest', 'staff', 'observer'];

/** The ticket lives at most this long, however far away the event is. */
const RSVP_MAX_DAYS = 120;
/** …and always at least this long, so a token minted the day before still works. */
const RSVP_MIN_DAYS = 7;

@Injectable()
export class EventManagementService implements OnModuleInit, OnApplicationBootstrap {
  private readonly log = new Logger(EventManagementService.name);

  constructor(
    private readonly tenant: TenantService,
    private readonly jobs: JobService,
    private readonly registry: JobRegistry,
    private readonly maintenance: MaintenanceService,
    private readonly email: EmailService,
    private readonly notifications: NotificationsService,
    private readonly community: CommunityService,
  ) {}

  onModuleInit(): void {
    // One job per invitation. Same shape as notify.send, for the same reason:
    // a failed address must be a failed row, not a failed send.
    this.registry.register('community.event.send', async ({ council, payload }) => this.deliverOne(council, payload));
  }

  onApplicationBootstrap(): void {
    // The automated half of "Information Update Reminders". It hangs off the
    // maintenance tick rather than a timer of its own — see the comment on
    // onCouncilTick — and takes its own advisory lock so that with four API
    // instances running, the stakeholders are still emailed once.
    this.maintenance.onCouncilTick('community.reminders', async (council) => {
      await this.runDueReminders(council);
    });
  }

  // ===========================================================================
  //  ACCESS — what may this officer actually do?
  // ===========================================================================
  /**
   * The permissions a signed-in officer holds in this module, answered by the
   * server.
   *
   * The staff app is handed one `canEdit` boolean by its shell, which was enough
   * when the module had two permissions and is not enough now that it has five.
   * The alternative — the client deciding for itself from a permission list it
   * keeps its own copy of — is exactly the drift this product has a standing
   * rule against: where the client needs to know a server-side rule, it ASKS.
   * The API refuses regardless; this is only so nobody is shown a button that
   * always answers 403.
   */
  myAccess(permissions: string[] | undefined) {
    const has = (p: string) => EventManagementService.holds(permissions, p);
    return {
      view: has('community.view'),
      edit: has('community.edit'),
      delete: has('community.delete'),
      /** See and manage the attendee register — names, organisations, contact details. */
      attendees: has('community.attendees'),
      /** Send an invitation or a notification to attendees. */
      send: has('community.send'),
      /** Take an attendee list out of the system as a file. */
      export: has('community.export') && has('community.attendees'),
      /**
       * Redefine the EVENT-TYPE CATALOGUE — the schema every event is created
       * from. That is council-wide configuration rather than running events, so
       * it is held to `admin.config` (the role editor's "System configuration"
       * tick), the same bar the field designer in metadata.controller uses. It
       * rides on my-access for the same reason every other flag here does: so the
       * app never draws a button that always 403s.
       */
      config: has('admin.config'),
    };
  }

  /** Wildcard-aware permission test, matching auth.decorators.hasPermission. */
  static holds(permissions: string[] | undefined, required: string): boolean {
    if (!permissions?.length) return false;
    if (permissions.includes('*') || permissions.includes(required)) return true;
    return permissions.includes(`${required.split('.')[0]}.*`);
  }

  // ===========================================================================
  //  EVENT TYPES — the catalogue that replaced the CHECK constraint
  // ===========================================================================
  listEventTypes(council: string, opts: { activeOnly?: boolean } = {}) {
    return this.tenant.query(council,
      `SELECT t.id, t.code, t.name, t.description, t.colour, t.sort_order AS "sortOrder", t.is_active AS "isActive",
              (SELECT count(*)::int FROM property.community_event e WHERE e.event_type_id = t.id) AS "eventCount"
         FROM property.community_event_type t
        ${opts.activeOnly ? 'WHERE t.is_active' : ''}
        ORDER BY t.sort_order, t.name`);
  }

  async saveEventType(council: string, user: string | null, dto: any) {
    const name = String(dto?.name ?? '').trim();
    if (!name) throw new BadRequestException('An event type needs a name');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        // `code` is not updatable, exactly as it is not on a notification
        // category — and here the reason is even more concrete: the code IS the
        // value stored in community_event.category, so renaming it would rewrite
        // the category of every event of that type. The NAME is theirs.
        const r = await c.query(
          `UPDATE property.community_event_type
              SET name=$2, description=$3, colour=$4, sort_order=$5, is_active=$6
            WHERE id=$1 RETURNING id`,
          [dto.id, name, dto.description || null, dto.colour || null,
           Number(dto.sortOrder) || 100, dto.isActive !== false]);
        if (!r.rowCount) throw new NotFoundException('Event type not found');
        return { id: dto.id };
      }
      const code = String(dto.code || name).trim().toLowerCase()
        .replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
      if (!code) throw new BadRequestException('An event type needs a code');
      const clash = (await c.query(`SELECT 1 FROM property.community_event_type WHERE code=$1`, [code])).rowCount;
      if (clash) throw new BadRequestException(`An event type with the code “${code}” already exists.`);
      const ins = await c.query(
        `INSERT INTO property.community_event_type (code, name, description, colour, sort_order, is_active)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [code, name, dto.description || null, dto.colour || null, Number(dto.sortOrder) || 100, dto.isActive !== false]);
      return { id: ins.rows[0].id, code };
    });
  }

  async deleteEventType(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const used = (await c.query(
        `SELECT count(*)::int AS n FROM property.community_event WHERE event_type_id=$1`, [id])).rows[0].n;
      // Refused rather than cascaded. The events would keep their `category`
      // text and lose their type, which is precisely the stranded data the
      // catalogue migration existed to avoid. Switching a type off leaves every
      // past event intact and stops anyone choosing it again.
      if (used) throw new BadRequestException(`${used} event(s) use this type, so it can’t be deleted. Switch it off instead — past events keep it and nobody can choose it again.`);
      const r = await c.query(`DELETE FROM property.community_event_type WHERE id=$1 RETURNING id`, [id]);
      if (!r.rowCount) throw new NotFoundException('Event type not found');
      return { id, deleted: true };
    });
  }

  // ===========================================================================
  //  EVENT SEARCH
  // ===========================================================================
  /**
   * The events SEARCH screen — as opposed to the calendar, which can only show
   * you a month you already know to look at. Searching is how somebody finds
   * "that grants briefing we ran in March" or "everything still awaiting RSVPs".
   */
  async searchEvents(council: string, opts: any = {}) {
    const params: any[] = []; const where: string[] = [];
    const push = (v: any) => { params.push(v); return `$${params.length}`; };
    if (opts.q) {
      const p = push(`%${String(opts.q).trim()}%`);
      where.push(`(e.title ILIKE ${p} OR e.location ILIKE ${p} OR e.description ILIKE ${p} OR o.name ILIKE ${p})`);
    }
    if (opts.from) where.push(`e.start_at >= ${push(opts.from)}::date`);
    if (opts.to) where.push(`e.start_at < (${push(opts.to)}::date + interval '1 day')`);
    if (opts.status) where.push(`e.status = ${push(opts.status)}`);
    const typeCodes: string[] = Array.isArray(opts.typeCodes) ? opts.typeCodes.filter(Boolean) : [];
    const typeIds: string[] = Array.isArray(opts.typeIds) ? opts.typeIds.filter(Boolean) : [];
    if (typeIds.length) where.push(`e.event_type_id = ANY(${push(typeIds)}::uuid[])`);
    if (typeCodes.length) where.push(`t.code = ANY(${push(typeCodes)}::citext[])`);
    if (opts.organisationId) where.push(`e.organisation_id = ${push(opts.organisationId)}`);
    // "Only events I still have people to chase" — the reason a search screen
    // beats a calendar for the person running the invitations.
    if (opts.awaitingRsvp === true || opts.awaitingRsvp === 'true') {
      where.push(`EXISTS (SELECT 1 FROM property.community_event_attendee a
                           WHERE a.event_id = e.id AND a.rsvp_status = 'invited')`);
    }
    if (opts.upcomingOnly === true || opts.upcomingOnly === 'true') where.push(`e.start_at >= now()`);
    const limit = Math.max(1, Math.min(Number(opts.limit) || 200, 1000));
    const offset = Math.max(0, Number(opts.offset) || 0);

    const rows = await this.tenant.query(council,
      `SELECT e.id, e.title, e.category, e.event_type_id AS "eventTypeId",
              t.name AS "eventType", t.colour AS "eventTypeColour",
              e.start_at AS "startAt", e.end_at AS "endAt", e.all_day AS "allDay", e.location,
              e.status, e.capacity, e.rsvp_required AS "rsvpRequired", e.rsvp_due_date AS "rsvpDueDate",
              e.organisation_id AS "organisationId", o.name AS "organisationName",
              (SELECT count(*)::int FROM property.community_event_attendee a WHERE a.event_id = e.id) AS "attendeeCount",
              (SELECT count(*)::int FROM property.community_event_attendee a WHERE a.event_id = e.id AND a.rsvp_status='accepted') AS "acceptedCount",
              (SELECT count(*)::int FROM property.community_event_attendee a WHERE a.event_id = e.id AND a.rsvp_status='declined') AS "declinedCount",
              (SELECT count(*)::int FROM property.community_event_attendee a WHERE a.event_id = e.id AND a.rsvp_status='invited') AS "awaitingCount",
              (SELECT count(*)::int FROM property.community_reminder r WHERE r.event_id = e.id) AS "reminderCount"
         FROM property.community_event e
         LEFT JOIN property.community_event_type t ON t.id = e.event_type_id
         LEFT JOIN property.community_organisation o ON o.id = e.organisation_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        -- The primary key last, always. Without a unique tiebreaker an OFFSET
        -- page can repeat or skip a row when two events start at the same time.
        ORDER BY e.start_at DESC, e.id
        LIMIT ${limit} OFFSET ${offset}`, params);
    const total = (await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n
         FROM property.community_event e
         LEFT JOIN property.community_event_type t ON t.id = e.event_type_id
         LEFT JOIN property.community_organisation o ON o.id = e.organisation_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`, params))[0].n;
    return { total, limit, offset, rows };
  }

  // ===========================================================================
  //  ATTENDEES
  // ===========================================================================
  /**
   * The SELECT every attendee read goes through.
   *
   * Name, email, phone and organisation are resolved LIVE from the linked record
   * — the community contact or the customer — and only fall back to the ad-hoc
   * columns when there is no link. A copy taken at invite time would be a second
   * version of somebody's contact details that nothing ever corrects; the door
   * list would still carry the email address they changed in March.
   */
  private attendeeSelect(extraWhere: string) {
    return `
      SELECT a.id, a.event_id AS "eventId",
             CASE WHEN a.contact_id IS NOT NULL THEN 'contact'
                  WHEN a.customer_id IS NOT NULL THEN 'resident'
                  ELSE 'adhoc' END AS kind,
             a.contact_id AS "contactId", a.customer_id AS "customerId",
             COALESCE(NULLIF(btrim(concat_ws(' ', c.title, c.first_name, c.surname)), ''),
                      cu.full_name, a.person_name) AS name,
             COALESCE(NULLIF(c.first_name,''), cu.first_name, split_part(COALESCE(a.person_name,''),' ',1)) AS "firstName",
             COALESCE(NULLIF(c.email,''), NULLIF(cu.email::text,''), NULLIF(a.person_email,'')) AS email,
             COALESCE(NULLIF(c.mobile,''), NULLIF(c.phone,''), NULLIF(cu.mobile,''), NULLIF(cu.phone,''),
                      NULLIF(a.person_phone,'')) AS phone,
             COALESCE(og.name, co.name, NULLIF(cu.business_name,''), NULLIF(a.person_organisation,'')) AS organisation,
             COALESCE(a.organisation_id, c.organisation_id) AS "organisationId",
             c.position AS "position",
             a.role, a.invited_at AS "invitedAt",
             a.rsvp_status AS "rsvpStatus", a.rsvp_at AS "rsvpAt", a.rsvp_source AS "rsvpSource",
             a.rsvp_note AS "rsvpNote", a.rsvp_guests AS "rsvpGuests", a.attended, a.notes,
             (a.rsvp_token_nonce IS NOT NULL) AS "hasRsvpLink",
             -- Consent, surfaced on the LIST so staff can see who a send will
             -- skip before they press the button rather than afterwards.
             COALESCE(c.unsubscribed, false) AS unsubscribed,
             COALESCE(c.consent_email, true) AS "consentEmail",
             COALESCE(c.consent_sms, true) AS "consentSms",
             -- A resident attendee's own record was erased under the Privacy Act:
             -- the row survives as a headcount and the person does not.
             (cu.id IS NOT NULL AND cu.erased_at IS NOT NULL) AS "recordErased"
        FROM property.community_event_attendee a
        LEFT JOIN property.community_contact c ON c.id = a.contact_id
        LEFT JOIN property.customer cu ON cu.id = a.customer_id
        LEFT JOIN property.community_organisation co ON co.id = c.organisation_id
        LEFT JOIN property.community_organisation og ON og.id = a.organisation_id
       WHERE ${extraWhere}`;
  }

  /** The attendee list for one event, plus the RSVP tally the screen leads with. */
  async listAttendees(council: string, eventId: string) {
    const ev = await this.eventRow(council, eventId);
    const rows = await this.tenant.query<any>(council,
      this.attendeeSelect('a.event_id = $1') +
      // Awaiting a response first: those are the people somebody still has to
      // chase, and they are the reason this screen is open.
      ` ORDER BY (a.rsvp_status = 'invited') DESC, a.rsvp_status, name NULLS LAST, a.id`, [eventId]);
    return { event: ev, summary: this.summarise(rows, ev), attendees: rows };
  }

  /**
   * Accepted / declined / awaiting / not yet invited, as four separate numbers.
   *
   * The owner's words were "easily see who has accepted, declined or not yet
   * responded", and the fourth number matters as much as the other three: an
   * event with forty people on the list and nobody invited yet looks identical
   * to one where forty people ignored the invitation, unless the screen keeps
   * them apart.
   */
  private summarise(rows: any[], ev: any) {
    const count = (s: string) => rows.filter((r) => r.rsvpStatus === s).length;
    const accepted = count('accepted');
    const guests = rows.filter((r) => r.rsvpStatus === 'accepted')
      .reduce((n, r) => n + Number(r.rsvpGuests || 0), 0);
    return {
      total: rows.length,
      accepted, declined: count('declined'), tentative: count('tentative'),
      awaiting: count('invited'), notInvited: count('not_invited'),
      guests, expected: accepted + guests,
      capacity: ev?.capacity ?? null,
      // Reported, never enforced. See setRsvp.
      overCapacity: ev?.capacity != null && accepted + guests > Number(ev.capacity),
      noContactDetails: rows.filter((r) => !r.email && !r.phone).length,
    };
  }

  private async eventRow(council: string, eventId: string) {
    const ev = (await this.tenant.query<any>(council,
      `SELECT e.id, e.title, e.start_at AS "startAt", e.end_at AS "endAt", e.all_day AS "allDay",
              e.location, e.description, e.status, e.capacity,
              e.rsvp_required AS "rsvpRequired", e.rsvp_due_date AS "rsvpDueDate",
              e.category, e.event_type_id AS "eventTypeId", t.name AS "eventType",
              e.organisation_id AS "organisationId", o.name AS "organisationName"
         FROM property.community_event e
         LEFT JOIN property.community_event_type t ON t.id = e.event_type_id
         LEFT JOIN property.community_organisation o ON o.id = e.organisation_id
        WHERE e.id=$1`, [eventId]))[0];
    if (!ev) throw new NotFoundException('Event not found');
    return ev;
  }

  /**
   * Add people to an event.
   *
   * Takes all four ways a council actually builds a list in one call: pick
   * contacts off the register, pick residents, pick whole ORGANISATIONS, and
   * type in the people who exist nowhere.
   *
   * An organisation expands to its active contacts, because an organisation
   * cannot walk through a door and cannot answer an RSVP — a person does. Where
   * an organisation has no contacts at all but does have an office email, it is
   * added as ONE ad-hoc attendee named after the organisation, which is honest
   * about what was actually invited: the office, not a named person.
   */
  async addAttendees(council: string, user: string | null, eventId: string, dto: any) {
    const contactIds: string[] = (dto?.contactIds || []).filter(Boolean);
    const customerIds: string[] = (dto?.customerIds || []).filter(Boolean);
    const organisationIds: string[] = (dto?.organisationIds || []).filter(Boolean);
    const people: any[] = Array.isArray(dto?.people) ? dto.people : [];
    if (!contactIds.length && !customerIds.length && !organisationIds.length && !people.length) {
      throw new BadRequestException('Choose at least one person, resident or organisation to add.');
    }
    const role = ATTENDEE_ROLES.includes(dto?.role) ? dto.role : 'attendee';

    return this.tenant.withUser(council, user, async (c) => {
      await this.assertEvent(c, eventId);
      let added = 0, alreadyThere = 0;
      const fromOrganisations: Array<{ organisation: string; people: number }> = [];

      const insertLinked = async (col: 'contact_id' | 'customer_id', id: string, orgId: string | null) => {
        const r = await c.query(
          `INSERT INTO property.community_event_attendee (event_id, ${col}, organisation_id, role, created_by, updated_by)
           VALUES ($1,$2,$3,$4,$5,$5)
           ON CONFLICT DO NOTHING RETURNING id`, [eventId, id, orgId, role, user]);
        if (r.rowCount) added++; else alreadyThere++;
      };

      for (const id of contactIds) {
        const exists = (await c.query(`SELECT 1 FROM property.community_contact WHERE id=$1`, [id])).rowCount;
        if (!exists) continue;
        await insertLinked('contact_id', id, dto?.organisationId || null);
      }
      for (const id of customerIds) {
        // is_active, deliberately: a merged-away duplicate resident record must
        // not be invited to anything. The merge deactivates the loser and the
        // portal login already refuses it for the same reason.
        const exists = (await c.query(`SELECT 1 FROM property.customer WHERE id=$1 AND is_active`, [id])).rowCount;
        if (!exists) continue;
        await insertLinked('customer_id', id, dto?.organisationId || null);
      }
      for (const orgId of organisationIds) {
        const org = (await c.query(
          `SELECT id, name, email FROM property.community_organisation WHERE id=$1`, [orgId])).rows[0];
        if (!org) continue;
        const contacts = (await c.query(
          `SELECT id FROM property.community_contact WHERE organisation_id=$1 AND is_active`, [orgId])).rows;
        if (contacts.length) {
          for (const row of contacts) await insertLinked('contact_id', row.id, orgId);
          fromOrganisations.push({ organisation: org.name, people: contacts.length });
        } else if (org.email) {
          const r = await c.query(
            `INSERT INTO property.community_event_attendee
               (event_id, person_name, person_email, person_organisation, organisation_id, role, created_by, updated_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$7)
             ON CONFLICT DO NOTHING RETURNING id`,
            [eventId, org.name, org.email, org.name, orgId, role, user]);
          if (r.rowCount) added++; else alreadyThere++;
          fromOrganisations.push({ organisation: org.name, people: 1 });
        } else {
          fromOrganisations.push({ organisation: org.name, people: 0 });
        }
      }
      for (const p of people) {
        const name = String(p?.name ?? '').trim();
        if (!name) continue;
        const r = await c.query(
          `INSERT INTO property.community_event_attendee
             (event_id, person_name, person_email, person_phone, person_organisation, organisation_id, role, notes, created_by, updated_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)
           ON CONFLICT DO NOTHING RETURNING id`,
          [eventId, name, p.email || null, p.phone || null, p.organisation || null,
           p.organisationId || dto?.organisationId || null,
           ATTENDEE_ROLES.includes(p.role) ? p.role : role, p.notes || null, user]);
        if (r.rowCount) added++; else alreadyThere++;
      }
      return { eventId, added, alreadyThere, fromOrganisations };
    });
  }

  /** Edit one attendee: their role, the organisation they are here for, notes,
   *  and — for an ad-hoc guest only — their typed-in details. A linked
   *  attendee's name and email are edited on their own record, not here, because
   *  there is exactly one copy of them and this is not it. */
  async updateAttendee(council: string, user: string | null, eventId: string, attendeeId: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const cur = (await c.query(
        `SELECT id, contact_id, customer_id FROM property.community_event_attendee WHERE id=$1 AND event_id=$2`,
        [attendeeId, eventId])).rows[0];
      if (!cur) throw new NotFoundException('That person is not on this event’s list');
      const isAdhoc = !cur.contact_id && !cur.customer_id;
      await c.query(
        `UPDATE property.community_event_attendee
            SET role = COALESCE($3, role),
                organisation_id = CASE WHEN $4::boolean THEN $5::uuid ELSE organisation_id END,
                notes = CASE WHEN $6::boolean THEN $7 ELSE notes END,
                attended = CASE WHEN $8::boolean THEN $9::boolean ELSE attended END,
                -- Ad-hoc details are only writable on an ad-hoc row. person_name
                -- is NOT NULL-able away either: the CHECK requires exactly one of
                -- contact/customer/person_name, so blanking it would make the row
                -- illegal rather than empty.
                person_name = CASE WHEN $10::boolean THEN COALESCE(NULLIF($11,''), person_name) ELSE person_name END,
                person_email = CASE WHEN $10::boolean AND $12::boolean THEN $13 ELSE person_email END,
                person_phone = CASE WHEN $10::boolean AND $14::boolean THEN $15 ELSE person_phone END,
                person_organisation = CASE WHEN $10::boolean AND $16::boolean THEN $17 ELSE person_organisation END,
                updated_by = $2
          WHERE id=$1`,
        [attendeeId, user,
         ATTENDEE_ROLES.includes(dto?.role) ? dto.role : null,
         'organisationId' in (dto || {}), dto?.organisationId || null,
         'notes' in (dto || {}), dto?.notes ?? null,
         'attended' in (dto || {}), dto?.attended === true,
         isAdhoc, dto?.name ?? '',
         'email' in (dto || {}), dto?.email || null,
         'phone' in (dto || {}), dto?.phone || null,
         'organisation' in (dto || {}), dto?.organisation || null]);
      // Read back on the SAME connection, inside the transaction that just wrote
      // — a pool read here would return the row as it was before the edit.
      return (await c.query(this.attendeeSelect('a.id = $1'), [attendeeId])).rows[0];
    });
  }

  /**
   * Take somebody off the list.
   *
   * The row is DELETED rather than flagged, and that is the right answer here
   * even though this codebase usually prefers a tombstone: an attendee row is
   * not a transaction and not a record of anything that happened — until the
   * event runs it is a list of who is expected. Somebody wrongly added should
   * leave no trace on the door list. The audit trigger still records the removal
   * and who made it, which is the accountability the deletion would otherwise
   * cost.
   *
   * Deleting the row also destroys `rsvp_token_nonce`, so any RSVP link already
   * sitting in that person's inbox stops working immediately rather than at
   * expiry. Removing somebody from a list has to actually remove them.
   */
  async removeAttendee(council: string, user: string | null, eventId: string, attendeeId: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `DELETE FROM property.community_event_attendee WHERE id=$1 AND event_id=$2 RETURNING id`,
        [attendeeId, eventId]);
      if (!r.rowCount) throw new NotFoundException('That person is not on this event’s list');
      return { id: attendeeId, removed: true, linkRevoked: true };
    });
  }

  /**
   * Record an RSVP that arrived some other way — and it always does. The person
   * running an event takes responses on the phone, in the corridor and by reply
   * to an email that never used the link. A system that can only record RSVPs it
   * generated itself is a system whose numbers are wrong.
   */
  async setRsvp(council: string, user: string | null, eventId: string, attendeeId: string, dto: any) {
    const status = String(dto?.status ?? '');
    if (!['accepted', 'declined', 'tentative', 'invited'].includes(status)) {
      throw new BadRequestException('Record the response as accepted, declined, tentative, or back to awaiting.');
    }
    const guests = Math.max(0, Math.min(50, Math.round(Number(dto?.guests) || 0)));
    return this.tenant.withUser(council, user, async (c) => {
      const ev = await this.assertEvent(c, eventId);
      // Over capacity is REPORTED, not refused. An officer taking an RSVP on the
      // phone can see the room; the software cannot. Refusing the forty-first
      // acceptance for a hall the officer knows seats fifty by counting chairs
      // would mean the response simply never gets recorded anywhere.
      const r = await c.query(
        `UPDATE property.community_event_attendee
            SET rsvp_status=$3, rsvp_at=CASE WHEN $3='invited' THEN NULL ELSE now() END,
                rsvp_source=CASE WHEN $3='invited' THEN NULL ELSE 'staff' END,
                rsvp_note=$4, rsvp_guests=$5, updated_by=$2
          WHERE id=$1 AND event_id=$6 RETURNING id`,
        [attendeeId, user, status, dto?.note || null, guests, eventId]);
      if (!r.rowCount) throw new NotFoundException('That person is not on this event’s list');
      // `c.query`, NOT this.tenant.query. The latter runs on the POOL — a
      // different connection — so it would not see the UPDATE this transaction
      // has just made and the screen would be handed the tally as it was BEFORE
      // the response was recorded. The same read-outside-the-transaction shape
      // has cost this codebase a double payment and a payment-run race.
      const rows = (await c.query(this.attendeeSelect('a.event_id = $1'), [eventId])).rows;
      return { id: attendeeId, status, event: { id: ev.id, title: ev.title }, summary: this.summarise(rows, ev) };
    });
  }

  private async assertEvent(c: any, eventId: string) {
    const ev = (await c.query(
      `SELECT id, title, status, start_at, end_at, all_day, location, description, capacity, rsvp_due_date
         FROM property.community_event WHERE id=$1`, [eventId])).rows[0];
    if (!ev) throw new NotFoundException('Event not found');
    return ev;
  }

  // ===========================================================================
  //  ATTENDEE EXPORT
  // ===========================================================================
  /**
   * The attendee list as a flat table, and a record that it left the building.
   *
   * WHAT IS ON IT, and why the list is shorter than "everything we hold":
   *   name, organisation, position, role, email, phone, RSVP, when, guests
   *
   * The contact details are on it because the export exists to be a door list, a
   * catering list and a follow-up mail merge, and every one of those needs a way
   * to reach the person. What is deliberately NOT on it:
   *
   *   • the officer's `notes` about the attendee — internal, frequently candid,
   *     and nobody writes them expecting to hand them to a caterer;
   *   • contact_id / customer_id — internal keys whose only use outside this
   *     system is joining an attendee back into the resident register;
   *   • the RSVP link — it is a working credential;
   *   • the attendee's home address, which this module has never collected and
   *     which an event list has no business becoming a source of.
   *
   * The export is LOGGED. It is a GET, so no audit trigger fires and no row
   * changes; without the log there would be no record anywhere that a
   * spreadsheet of names, emails and phone numbers had been taken out.
   */
  async exportAttendees(council: string, user: string | null, eventId: string) {
    const columns = ['name', 'organisation', 'position', 'role', 'email', 'phone',
      'rsvpStatus', 'rsvpAt', 'rsvpGuests', 'attended'];
    return this.tenant.withUser(council, user, async (c) => {
      const ev = await this.assertEvent(c, eventId);
      const all = (await c.query(
        this.attendeeSelect('a.event_id = $1') + ' ORDER BY name NULLS LAST, a.id', [eventId])).rows;
      const rows = all.map((r: any) => ({
        name: r.name || '', organisation: r.organisation || '', position: r.position || '',
        role: r.role, email: r.email || '', phone: r.phone || '',
        rsvpStatus: r.rsvpStatus, rsvpAt: r.rsvpAt, rsvpGuests: r.rsvpGuests,
        attended: r.attended === null ? '' : (r.attended ? 'Yes' : 'No'),
      }));
      await c.query(
        `INSERT INTO property.community_event_export (event_id, row_count, columns, exported_by)
         VALUES ($1,$2,$3::text[],$4)`, [eventId, rows.length, columns, user]);
      return { event: { id: ev.id, title: ev.title }, columns, rows };
    });
  }

  /** Who has taken this list out of the system, and when. Read by the same
   *  people who can read the list itself. */
  listExports(council: string, eventId: string) {
    return this.tenant.query(council,
      `SELECT x.id, x.row_count AS "rowCount", x.columns, x.exported_at AS "exportedAt",
              u.display_name AS "exportedBy"
         FROM property.community_event_export x
         LEFT JOIN platform.app_user u ON u.id = x.exported_by
        WHERE x.event_id=$1 ORDER BY x.exported_at DESC LIMIT 200`, [eventId]);
  }

  // ===========================================================================
  //  WHO CAN I ADD? — the picker's data source
  // ===========================================================================
  /**
   * Search the three registers an attendee can come from, in one call.
   *
   * The resident half deliberately does NOT go through the customers module.
   * That endpoint needs `customers.view`, which a community engagement officer
   * has no reason to hold, and it returns the full customer record. This returns
   * the four fields needed to pick the right person out of a list of names, and
   * it is gated on `community.attendees` like everything else that reads
   * somebody's contact details here.
   */
  async attendeeSearch(council: string, q: string, eventId?: string) {
    const term = String(q ?? '').trim();
    if (term.length < 2) return { contacts: [], residents: [], organisations: [] };
    const like = `%${term}%`;
    const already = eventId
      ? (await this.tenant.query<any>(council,
          `SELECT contact_id, customer_id FROM property.community_event_attendee WHERE event_id=$1`, [eventId]))
      : [];
    const onList = new Set(already.flatMap((r: any) => [r.contact_id, r.customer_id]).filter(Boolean));

    const contacts = (await this.tenant.query<any>(council,
      `SELECT c.id, btrim(concat_ws(' ', c.title, c.first_name, c.surname)) AS name, c.position,
              c.email, COALESCE(NULLIF(c.mobile,''), c.phone) AS phone,
              o.name AS organisation, c.organisation_id AS "organisationId"
         FROM property.community_contact c
         LEFT JOIN property.community_organisation o ON o.id = c.organisation_id
        WHERE c.is_active AND (c.first_name ILIKE $1 OR c.surname ILIKE $1 OR c.email ILIKE $1 OR o.name ILIKE $1)
        ORDER BY c.surname, c.first_name LIMIT 25`, [like]))
      .map((r: any) => ({ ...r, onList: onList.has(r.id) }));

    const residents = (await this.tenant.query<any>(council,
      `SELECT id, full_name AS name, email::text AS email,
              COALESCE(NULLIF(mobile,''), phone) AS phone, business_name AS organisation
         FROM property.customer
        WHERE is_active AND erased_at IS NULL
          AND (full_name ILIKE $1 OR email::text ILIKE $1 OR customer_number ILIKE $1)
        ORDER BY full_name LIMIT 25`, [like]))
      .map((r: any) => ({ ...r, onList: onList.has(r.id) }));

    const organisations = await this.tenant.query<any>(council,
      `SELECT o.id, o.name, o.org_type AS "orgType", o.email,
              (SELECT count(*)::int FROM property.community_contact c
                WHERE c.organisation_id = o.id AND c.is_active) AS "contactCount"
         FROM property.community_organisation o
        WHERE o.is_active AND o.name ILIKE $1
        ORDER BY o.name LIMIT 25`, [like]);

    return { contacts, residents, organisations };
  }

  // ===========================================================================
  //  RSVP TICKETS
  // ===========================================================================
  /**
   * The signing key. Same fallback chain as the portal's photo tickets: a shared
   * secret if one is configured, otherwise a per-process random value — correct
   * on one machine, but a ticket minted by one instance would fail on another,
   * which is why the environment variable exists.
   */
  private readonly ticketSecret =
    process.env.COMMUNITY_RSVP_TICKET_SECRET || process.env.DOWNLOAD_TICKET_SECRET
    || randomBytes(32).toString('hex');

  /**
   * Mint an RSVP ticket.
   *
   * Built on the same pattern as the portal photo tickets, and for a related
   * reason: the person who has to use it cannot sign in. An invitee is typically
   * a local business owner or a committee chair with no portal account at all,
   * so a login requirement would not secure the RSVP — it would remove the
   * feature.
   *
   * Everything that makes it safe:
   *   • HMAC-SHA256 over a DOMAIN-SEPARATED payload. The `rsvp|` prefix is what
   *     stops a ticket minted here being presented at the photo route, which
   *     signs a structurally identical `COUNCIL|id|id|exp` string. Without the
   *     prefix the only thing keeping them apart would be that two UUIDs from
   *     different tables happen never to be equal, which is an accident rather
   *     than a guarantee.
   *   • It EXPIRES — one day after the event starts, capped at 120 days from
   *     issue so an invitation to next year's ball does not carry a link that
   *     works for a year, and floored at 7 days so a late invitation still works.
   *   • It carries a per-attendee NONCE, so removing the attendee (which drops
   *     the nonce) revokes every outstanding link for that person at once, and a
   *     re-sent reminder can carry the SAME working link rather than quietly
   *     breaking the original invitation.
   *   • THE TICKET IS IDENTITY, NEVER AUTHORITY. The endpoint re-reads the
   *     attendee, re-reads the event, re-checks that the two belong together and
   *     re-checks the event's state. A ticket cannot widen its own scope, and a
   *     ticket for one event cannot be replayed at another.
   *
   * The COUNCIL CODE is in the token itself rather than being taken from the
   * X-Council-Code header, because there is no header: this link is opened from
   * an email, in a browser that has never spoken to this API. In a multi-council
   * deployment `resolveCouncilCode` correctly fails closed on a missing header,
   * which would make every RSVP link a 400. The code is inside what is signed,
   * so a ticket minted for one council cannot be presented against another.
   */
  private mintTicket(council: string, eventId: string, attendeeId: string, nonce: string, startAt: Date | null): string {
    const now = Math.floor(Date.now() / 1000);
    const eventExp = startAt ? Math.floor(startAt.getTime() / 1000) + 86_400 : now + RSVP_MAX_DAYS * 86_400;
    const exp = Math.max(now + RSVP_MIN_DAYS * 86_400, Math.min(eventExp, now + RSVP_MAX_DAYS * 86_400));
    const code = council.toUpperCase();
    const sig = createHmac('sha256', this.ticketSecret)
      .update(`rsvp|${code}|${eventId}|${attendeeId}|${nonce}|${exp}`).digest('base64url');
    return `rsvp.${code}.${exp}.${attendeeId}.${sig}`;
  }

  /**
   * Verify a ticket and return the council, event and attendee it identifies,
   * or null.
   *
   * Deliberately returns null for every kind of failure — forged, expired,
   * revoked, unknown council, cross-event — so the endpoint answers the same way
   * to all of them and a caller cannot use the difference to learn which
   * attendee ids or council codes exist.
   */
  private async verifyTicket(token: string) {
    const parts = String(token || '').split('.');
    if (parts.length !== 5 || parts[0] !== 'rsvp') return null;
    const [, code, expStr, attendeeId, sig] = parts;
    const exp = Number(expStr);
    if (!Number.isFinite(exp) || exp * 1000 < Date.now()) return null;
    if (!/^[0-9a-f-]{36}$/i.test(attendeeId)) return null;
    // Only a council this deployment actually serves. Without this a supplied
    // code would be handed straight to the tenant pool as a connection target.
    const council = this.tenant.councils().find((x) => x.toUpperCase() === code.toUpperCase());
    if (!council) return null;

    // The row is read BEFORE the signature is checked because the nonce is part
    // of what was signed — that is what makes revocation work. A missing row or
    // a cleared nonce is simply "no", with no signature comparison at all.
    const row = (await this.tenant.query<any>(council,
      `SELECT a.id, a.event_id AS "eventId", a.rsvp_token_nonce AS nonce
         FROM property.community_event_attendee a WHERE a.id=$1`, [attendeeId]).catch(() => []))[0];
    if (!row?.nonce) return null;

    const expected = createHmac('sha256', this.ticketSecret)
      .update(`rsvp|${code.toUpperCase()}|${row.eventId}|${row.id}|${row.nonce}|${exp}`).digest('base64url');
    const a = Buffer.from(sig), b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    return { council, attendeeId: row.id as string, eventId: row.eventId as string };
  }

  /**
   * What the invitee sees when they open their link.
   *
   * DELIBERATELY THE SMALLEST PAGE THAT LETS THEM ANSWER: the event, when and
   * where it is, their own first name so they can tell the link is meant for
   * them, and the response currently recorded. It does NOT show the attendee
   * list, who else was invited, how many have accepted, or the invitee's own
   * stored contact details — an invitation email gets forwarded, and whoever
   * opens it next must not be handed the guest list of a council function.
   */
  async rsvpView(token: string) {
    const t = await this.verifyTicket(token);
    if (!t) throw new NotFoundException('This link has expired or is no longer valid. Please contact the council.');
    const council = t.council;
    const row = (await this.tenant.query<any>(council,
      `SELECT e.id AS "eventId", e.title, e.start_at AS "startAt", e.end_at AS "endAt", e.all_day AS "allDay",
              e.location, e.description, e.status, e.rsvp_due_date AS "rsvpDueDate",
              a.rsvp_status AS "rsvpStatus", a.rsvp_guests AS "rsvpGuests", a.rsvp_at AS "rsvpAt",
              COALESCE(NULLIF(c.first_name,''), cu.first_name,
                       split_part(COALESCE(a.person_name,''),' ',1)) AS "firstName"
         FROM property.community_event_attendee a
         JOIN property.community_event e ON e.id = a.event_id
         LEFT JOIN property.community_contact c ON c.id = a.contact_id
         LEFT JOIN property.customer cu ON cu.id = a.customer_id
        WHERE a.id=$1 AND a.event_id=$2`, [t.attendeeId, t.eventId]))[0];
    if (!row) throw new NotFoundException('This link has expired or is no longer valid. Please contact the council.');
    const council_ = (await this.tenant.query<any>(council, `SELECT name FROM platform.council WHERE code=$1`, [council]))[0];
    return {
      council: council_?.name || 'Your council',
      event: {
        title: row.title, startAt: row.startAt, endAt: row.endAt, allDay: row.allDay,
        location: row.location, description: row.description,
        cancelled: row.status === 'cancelled', rsvpDueDate: row.rsvpDueDate,
      },
      invitee: { firstName: row.firstName || null },
      response: { status: row.rsvpStatus, guests: row.rsvpGuests, at: row.rsvpAt },
      canRespond: row.status !== 'cancelled',
    };
  }

  /** Record the response the link was sent for. Every check the view did is done
   *  again here, because the two are separate requests and the state can have
   *  changed between them — the event can be cancelled, or the invitee removed. */
  async rsvpRespond(token: string, dto: any) {
    const status = String(dto?.status ?? '');
    if (!['accepted', 'declined', 'tentative'].includes(status)) {
      throw new BadRequestException('Please choose whether you can attend.');
    }
    const t = await this.verifyTicket(token);
    if (!t) throw new NotFoundException('This link has expired or is no longer valid. Please contact the council.');
    const council = t.council;
    const guests = Math.max(0, Math.min(50, Math.round(Number(dto?.guests) || 0)));
    // The note is the invitee's own words and goes onto the row unbounded-free
    // text is not; 1,000 characters is a message, not a payload.
    const note = String(dto?.note ?? '').slice(0, 1000) || null;

    return this.tenant.withUser(council, null, async (c) => {
      const ev = (await c.query(
        `SELECT id, title, status FROM property.community_event WHERE id=$1`, [t.eventId])).rows[0];
      if (!ev) throw new NotFoundException('This link is no longer valid.');
      if (ev.status === 'cancelled') throw new BadRequestException('This event has been cancelled.');
      const r = await c.query(
        `UPDATE property.community_event_attendee
            SET rsvp_status=$2, rsvp_at=now(), rsvp_source='link', rsvp_guests=$3,
                rsvp_note=COALESCE($4, rsvp_note)
          WHERE id=$1 AND event_id=$5 AND rsvp_token_nonce IS NOT NULL
          RETURNING id`, [t.attendeeId, status, guests, note, t.eventId]);
      if (!r.rowCount) throw new NotFoundException('This link is no longer valid.');
      return { recorded: true, status, guests, event: { title: ev.title } };
    });
  }

  // ===========================================================================
  //  INVITATIONS AND ATTENDEE NOTIFICATIONS
  // ===========================================================================
  /**
   * Invite people to an event.
   *
   * Adds anybody named in the call to the list first (so "invite the Chamber of
   * Commerce" is one action, not two), then sends to whoever is asked for:
   * `attendeeIds` for a named few, or the whole list when none are given.
   */
  async invite(council: string, user: string | null, eventId: string, dto: any) {
    const ev = await this.eventRow(council, eventId);
    if (ev.status === 'cancelled') {
      throw new BadRequestException('This event is cancelled — reinstate it before sending invitations.');
    }
    if (dto?.contactIds?.length || dto?.customerIds?.length || dto?.organisationIds?.length || dto?.people?.length) {
      await this.addAttendees(council, user, eventId, dto);
    }
    const subject = String(dto?.subject ?? '').trim() || `Invitation: ${ev.title}`;
    return this.send(council, user, eventId, {
      purpose: 'invitation',
      subject,
      message: dto?.message || null,
      attendeeIds: dto?.attendeeIds,
      rsvpStatuses: dto?.rsvpStatuses,
      channel: dto?.channel,
      includeRsvpLink: dto?.requestRsvp !== false,
      markInvited: true,
    });
  }

  /**
   * Send a notification to attendees — one person, or the whole group.
   *
   * The "individually or as a group" of the requirement is the same operation
   * with a different recipient set, so it is one code path: a list of attendee
   * ids selects individuals, an RSVP status selects a group ("everyone who
   * accepted, the venue has moved"), and neither selects everybody.
   */
  async notifyAttendees(council: string, user: string | null, eventId: string, dto: any) {
    const subject = String(dto?.subject ?? '').trim();
    if (!subject) throw new BadRequestException('Give the message a subject');
    if (!String(dto?.message ?? '').trim()) throw new BadRequestException('Write the message you want to send');
    return this.send(council, user, eventId, {
      purpose: dto?.purpose === 'reminder' ? 'reminder' : 'notification',
      subject,
      message: dto.message,
      attendeeIds: dto?.attendeeIds,
      rsvpStatuses: dto?.rsvpStatuses,
      channel: dto?.channel,
      includeRsvpLink: dto?.includeRsvpLink === true,
      markInvited: false,
    });
  }

  /**
   * The one send path, shared by invitations, reminders and group notifications.
   *
   * Everything the notification module learned is applied here:
   *  • consent is checked NOW, at send time, per recipient;
   *  • one row is written per recipient BEFORE anything is sent, and that row is
   *    the record of who was contacted and at what address;
   *  • a recipient we cannot reach is written as `skipped` WITH A REASON, never
   *    quietly left out — that list is the one a council works through;
   *  • the actual sending is handed to the job queue, so several hundred
   *    invitations are several hundred jobs and not one HTTP request that times
   *    out halfway with no way to tell how far it got.
   */
  private async send(council: string, user: string | null, eventId: string, opts: {
    purpose: 'invitation' | 'notification' | 'reminder';
    subject: string; message: string | null;
    attendeeIds?: string[]; rsvpStatuses?: string[]; channel?: string;
    includeRsvpLink: boolean; markInvited: boolean;
  }) {
    const channel = ['email', 'sms'].includes(String(opts.channel)) ? String(opts.channel) : 'email';
    const batchId = randomUUID();

    const result = await this.tenant.withUser(council, user, async (c) => {
      const ev = (await c.query(
        `SELECT id, title, start_at, end_at, all_day, location, description, status, rsvp_due_date
           FROM property.community_event WHERE id=$1`, [eventId])).rows[0];
      if (!ev) throw new NotFoundException('Event not found');

      const where: string[] = ['a.event_id = $1']; const params: any[] = [eventId];
      const ids = (opts.attendeeIds || []).filter(Boolean);
      if (ids.length) { params.push(ids); where.push(`a.id = ANY($${params.length}::uuid[])`); }
      const statuses = (opts.rsvpStatuses || []).filter((s) => RSVP_STATUSES.includes(s));
      if (statuses.length) { params.push(statuses); where.push(`a.rsvp_status = ANY($${params.length}::text[])`); }
      const recipients = (await c.query(this.attendeeSelect(where.join(' AND ')) + ' ORDER BY a.id', params)).rows;
      if (!recipients.length) throw new BadRequestException('There is nobody on this event’s list to send to.');

      const queued: string[] = [];
      let skipped = 0;
      for (const r of recipients) {
        // A resident attendee goes through the notification system, which owns
        // consent for residents; everybody else is a community register contact
        // or an ad-hoc guest, whose consent lives on their own row.
        const isResident = r.kind === 'resident';
        let skipReason: string | null = null;
        let toAddress: string | null = null;

        if (!isResident) {
          if (r.unsubscribed) skipReason = 'unsubscribed from council messages';
          else if (channel === 'email') {
            // An ad-hoc guest has no consent record — an officer typed them onto
            // this list for this event, which IS the decision to contact them.
            if (r.kind === 'contact' && r.consentEmail === false) skipReason = 'no email consent';
            else if (!r.email) skipReason = 'no email address';
            else toAddress = r.email;
          } else {
            if (r.kind === 'contact' && r.consentSms === false) skipReason = 'no SMS consent';
            else if (!r.phone) skipReason = 'no mobile number';
            else toAddress = r.phone;
          }
        }

        // The RSVP link. Minted once per attendee and then reused, so a reminder
        // does not break the link in the original invitation.
        let link: string | null = null;
        if (opts.includeRsvpLink) {
          const nonce = (await c.query(
            `UPDATE property.community_event_attendee
                SET rsvp_token_nonce = COALESCE(rsvp_token_nonce, gen_random_uuid())
              WHERE id=$1 RETURNING rsvp_token_nonce AS n`, [r.id])).rows[0].n;
          link = this.rsvpUrl(this.mintTicket(council, eventId, r.id, nonce, ev.start_at ? new Date(ev.start_at) : null));
        }
        const body = this.composeBody(ev, r, opts.subject, opts.message, link, opts.purpose);

        if (isResident) {
          // The existing system, not a second one. notifyCustomer checks the
          // resident's own consent, writes the delivery that IS the record, and
          // fans out to their chosen channels. It never throws.
          const n: any = await this.notifications.notifyCustomer(council, {
            customerId: r.customerId,
            // 'events_alerts', not 'service_updates'. An invitation to a council
            // event is exactly what that category was created for, and a
            // resident who has switched Events & alerts off has said they do not
            // want to hear about council events — which includes this one.
            // Filing it under service updates would route it past a switch they
            // deliberately turned off.
            categoryCode: 'events_alerts',
            title: opts.subject,
            body,
            moduleCode: 'community',
            sourceRecordId: eventId,
          });
          // The notification's own id, looked up rather than returned:
          // notifyCustomer's contract is `{ sent }` and widening it would change
          // a method a dozen other modules call. The lookup is exact — it is
          // this event, this resident, this module, newest first — and it is
          // what lets the staff send log link straight to the notice the
          // resident actually received.
          const nm = n?.sent ? (await c.query(
            `SELECT id FROM property.notification_message
              WHERE customer_id=$1 AND module_code='community' AND source_record_id=$2
              ORDER BY created_at DESC LIMIT 1`, [r.customerId, eventId])).rows[0] : null;
          await c.query(
            `INSERT INTO property.community_event_invitation
               (event_id, attendee_id, batch_id, purpose, channel, subject, body, to_address, status, skip_reason, sent_at, created_by, notification_message_id)
             VALUES ($1,$2,$3,$4,'inapp',$5,$6,$7,$8,$9,$10,$11,$12)`,
            [eventId, r.id, batchId, opts.purpose, opts.subject, body,
             n?.sent ? 'the resident’s council app' : null,
             n?.sent ? 'sent' : 'skipped',
             n?.sent ? null : 'the resident has switched these notifications off',
             n?.sent ? new Date() : null, user, nm?.id || null]);
          if (!n?.sent) skipped++;
          continue;
        }

        const ins = await c.query(
          `INSERT INTO property.community_event_invitation
             (event_id, attendee_id, batch_id, purpose, channel, subject, body, to_address, status, skip_reason, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
          [eventId, r.id, batchId, opts.purpose, channel, opts.subject, body, toAddress,
           skipReason ? 'skipped' : 'queued', skipReason, user]);
        if (skipReason) skipped++; else queued.push(ins.rows[0].id);
      }

      if (opts.markInvited) {
        // Only somebody who has actually been contacted moves off "not invited",
        // and only if they have not already answered — an invitation re-sent to
        // the whole list must not wipe the RSVPs already in.
        await c.query(
          `UPDATE property.community_event_attendee
              SET rsvp_status='invited', invited_at=COALESCE(invited_at, now())
            WHERE event_id=$1 AND rsvp_status='not_invited'
              AND id IN (SELECT attendee_id FROM property.community_event_invitation
                          WHERE batch_id=$2 AND status IN ('queued','sent'))`,
          [eventId, batchId]);
      }
      return { batchId, recipients: recipients.length, queued, skipped };
    });

    // Jobs AFTER the transaction commits, and in a catch of their own. The rows
    // are already written and they are the record; failing the whole send
    // because the queue stumbled would undo the part that worked. Logged at
    // error, not warn — a quiet warning is how exactly this stayed invisible in
    // the notification module the first time.
    let enqueued = 0;
    try {
      for (const id of result.queued) {
        await this.jobs.enqueue(council, 'community.event.send', { invitationId: id }, {
          dedupeKey: `community-invite:${id}`,
          maxAttempts: Number(process.env.NOTIFY_MAX_ATTEMPTS ?? 4),
        });
        enqueued++;
      }
    } catch (e: any) {
      this.log.error(`Could not queue event messages for batch ${result.batchId}: ${e?.message || e}`);
    }
    return {
      batchId: result.batchId, recipients: result.recipients,
      queued: result.queued.length, enqueued, skipped: result.skipped,
    };
  }

  /** The message body. The event's own details are always in it: an invitation
   *  that says only "you are invited" is a support call. */
  private composeBody(ev: any, r: any, subject: string, message: string | null, link: string | null, purpose: string) {
    const lines: string[] = [];
    lines.push(`Hello ${r.firstName || r.name || 'there'},`);
    lines.push('');
    if (message) { lines.push(String(message).trim()); lines.push(''); }
    else if (purpose === 'invitation') { lines.push(`You are invited to ${ev.title}.`); lines.push(''); }
    lines.push(`${ev.title}`);
    lines.push(this.whenWhere(ev));
    if (link) {
      lines.push('');
      lines.push(ev.rsvp_due_date
        ? `Please let us know if you can come by ${new Date(ev.rsvp_due_date).toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric' })}:`
        : 'Please let us know if you can come:');
      lines.push(link);
    }
    return lines.join('\n');
  }

  private whenWhere(ev: any): string {
    if (!ev?.start_at && !ev?.startAt) return '';
    const d = new Date(ev.start_at || ev.startAt);
    const date = d.toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    const allDay = ev.all_day ?? ev.allDay;
    const time = allDay ? 'All day' : d.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' });
    const loc = ev.location ? ` — ${ev.location}` : '';
    return `${date}${allDay ? ', all day' : ', ' + time}${loc}`;
  }

  /**
   * The absolute address of the RSVP page.
   *
   * With no configured public address this falls back to the relative path,
   * which is correct in simulator mode (the message is written to a timeline and
   * never leaves the building) and useless in a real email — so LGERP_PUBLIC_URL
   * needs to be set before a council switches the community gateway to live.
   */
  private rsvpUrl(token: string): string {
    const base = (process.env.LGERP_PUBLIC_URL || process.env.LGERP_API_URL || '').replace(/\/+$/, '');
    return `${base}/api/community/rsvp/${token}`;
  }

  /**
   * How many rows the send log for one event really holds.
   *
   * Bounded by one event, which is what makes it far less dangerous than a
   * register - and not harmless: a row is one message to one attendee, so a public
   * meeting with three thousand invitations plus two reminder batches is nine
   * thousand rows, and the ones an officer opens this screen for are the FAILED and
   * SKIPPED ones. They are ordered first for exactly that reason, so the cap is
   * ordinarily invisible; what it costs is the ability to see the successful sends
   * behind them at all, and to answer "was this person definitely emailed?" about
   * somebody in the far half of a large list.
   */
  async messagesCount(council: string, eventId: string): Promise<RegisterCount & { problems: number }> {
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n,
              count(*) FILTER (WHERE i.status IN ('failed','skipped'))::int AS problems
         FROM property.community_event_invitation i WHERE i.event_id = $1`, [eventId]);
    return { total: Number(r?.n || 0), cap: SEND_LOG_CAP, problems: Number(r?.problems || 0) };
  }

  /** The send log for one event, newest batch first. */
  listMessages(council: string, eventId: string) {
    return this.tenant.query(council,
      `SELECT i.id, i.batch_id AS "batchId", i.purpose, i.channel, i.subject, i.to_address AS "toAddress",
              i.status, i.skip_reason AS "skipReason", i.error, i.sent_at AS "sentAt", i.created_at AS "createdAt",
              i.attendee_id AS "attendeeId",
              COALESCE(NULLIF(btrim(concat_ws(' ', c.title, c.first_name, c.surname)), ''),
                       cu.full_name, a.person_name) AS "attendee"
         FROM property.community_event_invitation i
         LEFT JOIN property.community_event_attendee a ON a.id = i.attendee_id
         LEFT JOIN property.community_contact c ON c.id = a.contact_id
         LEFT JOIN property.customer cu ON cu.id = a.customer_id
        WHERE i.event_id = $1
        -- Problems first: a skipped or failed row is the part somebody has to
        -- act on, and it is the reason this screen gets opened.
        ORDER BY (i.status IN ('failed','skipped')) DESC, i.created_at DESC, i.id
        LIMIT ${SEND_LOG_CAP}`, [eventId]);
  }

  // ===========================================================================
  //  DELIVERY — one queued message, run by the job worker
  // ===========================================================================
  /**
   * Send one invitation.
   *
   * SIMULATOR BY DEFAULT, because that is what the rest of this module does:
   * the message is written to the recipient's communications timeline and
   * nothing leaves the building, so the whole flow is visible and testable
   * without a mail server. `community_settings.gateway_mode = 'live'` is where a
   * real send happens — and live SMS throws rather than pretending, exactly as
   * the notification module's does, because a council that believes it is
   * texting people when it is not is worse off than one that knows.
   */
  private async deliverOne(council: string, payload: any) {
    const id = payload?.invitationId;
    if (!id) return { skipped: true };
    const inv = (await this.tenant.query<any>(council,
      `SELECT i.id, i.status, i.channel, i.subject, i.body, i.to_address AS "toAddress",
              i.attendee_id AS "attendeeId", a.contact_id AS "contactId", a.customer_id AS "customerId",
              i.created_by AS "createdBy"
         FROM property.community_event_invitation i
         LEFT JOIN property.community_event_attendee a ON a.id = i.attendee_id
        WHERE i.id=$1`, [id]))[0];
    if (!inv) return { skipped: true };
    /*
     * Only 'sent' and 'skipped' are terminal. 'failed' deliberately is NOT:
     * a failed attempt writes 'failed' before it rethrows, so treating it as
     * terminal would make the next retry find a non-queued row, report "already
     * handled" and complete the job WITHOUT SENDING ANYTHING. That exact bug sat
     * in the notification module and made every configured retry inert.
     */
    if (inv.status === 'sent' || inv.status === 'skipped') return { alreadyHandled: true, status: inv.status };

    const settings = (await this.tenant.query<any>(council,
      `SELECT gateway_mode AS "mode", email_from_name AS "fromName", sms_sender_id AS "sender"
         FROM property.community_settings WHERE id=1`))[0] || { mode: 'simulator', sender: 'Council' };

    try {
      if (settings.mode === 'live' && inv.channel === 'email') {
        const res: any = await this.email.send(council, {
          to: inv.toAddress,
          subject: inv.subject,
          html: `<pre style="font:15px/1.55 -apple-system,Segoe UI,Roboto,Arial,sans-serif;white-space:pre-wrap">${
            String(inv.body || '').replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' } as any)[ch])}</pre>`,
          text: inv.body || '',
        });
        if (res && res.sent === false) throw new Error(res.reason || 'Email is not set up.');
      } else if (settings.mode === 'live' && inv.channel === 'sms') {
        throw new Error('SMS is set to live mode but no SMS provider is configured. Set Community Engagement → Settings back to simulator, or configure a provider.');
      } else {
        // Simulator: the message goes on the recipient's own communications
        // timeline, against whichever register they belong to.
        const entity = inv.contactId ? 'community_contact' : inv.customerId ? 'customer' : null;
        const record = inv.contactId || inv.customerId || null;
        if (entity && record) {
          await this.tenant.query(council,
            `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, created_by)
             VALUES ($1,$2,$3,'outbound',$4,$5,$6)`,
            [entity, record, inv.channel === 'sms' ? 'sms' : 'email', inv.subject, inv.body, inv.createdBy]);
        }
      }
      await this.tenant.query(council,
        `UPDATE property.community_event_invitation SET status='sent', sent_at=now(), error=NULL WHERE id=$1`, [id]);
      return { delivered: true, channel: inv.channel };
    } catch (e: any) {
      // Written to the row AND rethrown: the row is what staff read; the throw is
      // what makes the queue retry and eventually dead-letter.
      await this.tenant.query(council,
        `UPDATE property.community_event_invitation SET status='failed', error=$2 WHERE id=$1`,
        [id, String(e?.message || e).slice(0, 500)]);
      throw e;
    }
  }

  // ===========================================================================
  //  INFORMATION UPDATE REMINDERS — the automated half
  // ===========================================================================
  /**
   * Run any reminder that has fallen due and is set to send itself.
   *
   * Manual sending has always existed (CommunityService.runReminder, and the
   * "Send now" button beside every reminder); this is the "automated" half of
   * the requirement. It is OPT-IN per reminder (`auto_send`, default false), so
   * a council that upgrades does not discover the software has started emailing
   * its stakeholders on its own.
   *
   * Leader-gated by its own advisory lock: with four API instances all running
   * the maintenance tick, exactly one of them sends.
   */
  async runDueReminders(council: string) {
    await this.tenant.withUser(council, null, async (c) => {
      // A distinct key so this can never collide with the maintenance sweep's.
      const got = await c.query('SELECT pg_try_advisory_xact_lock($1) AS ok', [728_411_942]);
      if (!got.rows[0]?.ok) return;

      const due = (await c.query(
        `SELECT id, kind FROM property.community_reminder
          WHERE is_active AND auto_send AND (
                -- A dated reminder sends ONCE, when it enters its lead window.
                (due_date IS NOT NULL AND last_run_at IS NULL
                 AND (due_date - (lead_days || ' days')::interval)::date <= current_date
                 AND due_date >= current_date)
                OR
                -- A "please review your details" prompt has no date; it repeats
                -- on its own cycle. Repeating is safe because its audience is
                -- narrowed to people whose details are actually stale, so anyone
                -- who has confirmed simply drops out of it.
                (due_date IS NULL AND kind = 'update_details'
                 AND (last_run_at IS NULL
                      OR last_run_at < now() - (COALESCE(repeat_months, 12) || ' months')::interval))
          )
          LIMIT 25`)).rows;
      if (!due.length) return;
      for (const r of due) {
        try {
          await this.community.runReminder(council, null, r.id);
        } catch (e: any) {
          // One reminder failing must not stop the rest, and must never stop the
          // maintenance tick that also prunes sessions and reaps jobs.
          this.log.warn(`Automated community reminder ${r.id} did not run: ${e?.message || e}`);
        }
      }
    });
  }

  /**
   * Everyone the "please review your details" prompt currently applies to —
   * individuals AND organisations.
   *
   * The organisations half is new. Until now only community_contact carried a
   * "when did they last confirm?" clock, so the prompt could only ever reach
   * individuals — while an organisation's office address, its email and who runs
   * it go stale faster than a person's.
   */
  /**
   * ---- WHY THIS LIST NOW CARRIES ITS OWN TOTALS ----------------------------
   *
   * Both halves return at most 1,000 rows, and the screen above them prints how
   * many people and organisations are overdue for a details refresh. Those figures
   * were the lengths of these two arrays, and the button beside them sends the
   * prompt to EVERYONE the predicate matches, not to the rows listed - so a
   * council with 40,000 contacts, of whom four thousand have never confirmed
   * anything, read "1,000 contacts" and then sent four thousand messages. The
   * number on the screen and the number of emails leaving the building were
   * different numbers, and the smaller one was the one being read before pressing
   * Send. On a send there is no un-send.
   *
   * So the totals are counted in the database over the same predicate the lists
   * use, which is why `months` is one expression reused by all four statements.
   */
  async staleRegister(council: string) {
    const months = `(SELECT update_prompt_months FROM property.community_settings WHERE id=1)`;
    const contacts = await this.tenant.query(council,
      `SELECT c.id, btrim(concat_ws(' ', c.title, c.first_name, c.surname)) AS name, c.email,
              o.name AS organisation, c.last_verified_at AS "lastVerifiedAt"
         FROM property.community_contact c
         LEFT JOIN property.community_organisation o ON o.id = c.organisation_id
        WHERE c.is_active AND NOT c.unsubscribed
          AND (c.last_verified_at IS NULL OR c.last_verified_at < now() - (${months} || ' months')::interval)
        ORDER BY c.last_verified_at NULLS FIRST, c.surname LIMIT ${STALE_REGISTER_CAP}`);
    const organisations = await this.tenant.query(council,
      `SELECT o.id, o.name, o.email, o.last_verified_at AS "lastVerifiedAt",
              (SELECT count(*)::int FROM property.community_contact c
                WHERE c.organisation_id=o.id AND c.is_active) AS "contactCount"
         FROM property.community_organisation o
        WHERE o.is_active
          AND (o.last_verified_at IS NULL OR o.last_verified_at < now() - (${months} || ' months')::interval)
        ORDER BY o.last_verified_at NULLS FIRST, o.name LIMIT ${STALE_REGISTER_CAP}`);
    /* Counted over the WHOLE predicate, in one round trip, never over the arrays
       above. These two numbers are what an officer reads before pressing the button
       that emails every one of them. */
    const [tot] = await this.tenant.query<any>(council,
      `SELECT
         (SELECT count(*)::int FROM property.community_contact c
           WHERE c.is_active AND NOT c.unsubscribed
             AND (c.last_verified_at IS NULL OR c.last_verified_at < now() - (${months} || ' months')::interval)) AS contacts,
         (SELECT count(*)::int FROM property.community_organisation o
           WHERE o.is_active
             AND (o.last_verified_at IS NULL OR o.last_verified_at < now() - (${months} || ' months')::interval)) AS organisations`);
    return {
      contacts, organisations,
      totals: { contacts: Number(tot?.contacts || 0), organisations: Number(tot?.organisations || 0) },
      cap: STALE_REGISTER_CAP,
    };
  }

  /** An organisation confirms its details are current — the counterpart of
   *  CommunityService.markVerified for a person. */
  async markOrganisationVerified(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `UPDATE property.community_organisation SET last_verified_at=now() WHERE id=$1 RETURNING id`, [id]);
      if (!r.rowCount) throw new NotFoundException('Organisation not found');
      return { id, lastVerifiedAt: new Date().toISOString() };
    });
  }

  /** Send the "please review your details" prompt now, to whoever is currently
   *  stale. The manual half of the requirement, and the button behind it. */
  async sendUpdateReminders(council: string, user: string | null, dto: any = {}) {
    const audience = dto?.audience && typeof dto.audience === 'object' ? dto.audience : {};
    return this.tenant.withUser(council, user, async (c) => {
      // Reuse the existing reminder if the council has one, so its last_run_at
      // stays meaningful; otherwise raise one so the send is on the record.
      let id = (await c.query(
        `SELECT id FROM property.community_reminder
          WHERE kind='update_details' AND is_active ORDER BY created_at LIMIT 1`)).rows[0]?.id;
      if (!id) {
        id = (await c.query(
          `INSERT INTO property.community_reminder (title, kind, channel, audience, is_active)
           VALUES ('Please review your details','update_details','email',$1::jsonb,true) RETURNING id`,
          [JSON.stringify(audience)])).rows[0].id;
      }
      return id as string;
    }).then((id) => this.community.runReminder(council, user, id));
  }

  // ===========================================================================
  //  ONE EVENT'S RSVP PICTURE, for the dashboard
  // ===========================================================================
  /** Events with outstanding RSVPs, for the module dashboard's work list. */
  awaitingRsvp(council: string) {
    return this.tenant.query(council,
      `SELECT e.id, e.title, e.start_at AS "startAt", e.rsvp_due_date AS "rsvpDueDate",
              count(*) FILTER (WHERE a.rsvp_status='invited')::int AS "awaiting",
              count(*) FILTER (WHERE a.rsvp_status='accepted')::int AS "accepted",
              count(*)::int AS "invitedTotal"
         FROM property.community_event e
         JOIN property.community_event_attendee a ON a.event_id = e.id
        WHERE e.status <> 'cancelled' AND e.start_at >= now()
        GROUP BY e.id
       HAVING count(*) FILTER (WHERE a.rsvp_status='invited') > 0
        ORDER BY e.start_at LIMIT 10`);
  }

  /** Guard helper used by the controller for the routes that need two
   *  permissions at once (the guard only ever checks one). */
  static assertHolds(permissions: string[] | undefined, required: string) {
    if (!EventManagementService.holds(permissions, required)) {
      throw new ForbiddenException(`You don't have permission to do this (${required} required)`);
    }
  }
}
