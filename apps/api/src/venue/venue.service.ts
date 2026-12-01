import { Injectable, BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { zAddDays, zDayDiff, zDow, zInstant, zParts, zShortDate, zToday, zWeekdayName } from './venue-time';
import { VenuePricingService } from './venue-pricing.service';
import { hostedFrom } from '../payments/hosted';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';
import { AttachmentStorageService } from '../storage/attachment-storage.service';
import { RecordMetadataService } from '../records/record-metadata.service';
import { randomUUID } from 'node:crypto';
import { FinanceService } from '../finance/finance.service';
import { ArService } from '../ar/ar.service';
import { FeesService } from '../fees/fees.service';
import { PaymentsService } from '../payments/payments.service';
import { GatewayService } from '../payments/gateway.service';
import { CommunicationsService } from '../communications/communications.service';
import { NotificationsService } from '../notifications/notifications.service';
import { RegisterCount } from '../common/register-cap';

/* The row ceiling the booking register applies, named once so the list read and
   the count endpoint beside it cannot drift apart. */
const BOOKINGS_CAP = 500;

/**
 * VenueService — venue hire / bookings. Metadata-driven: each council configures
 * its own bookable venues (with hire rates + bond + per-venue custom fields).
 * Provides availability with double-booking prevention, a request → approve /
 * decline → confirm → complete workflow, and money that ties to the GL — the
 * hire fee raises an AR invoice, the refundable bond is held as a liability in
 * account 2500 and reversed on refund.
 */
@Injectable()
export class VenueService {
  private static readonly FIELD_TYPES = ['text', 'textarea', 'number', 'date', 'select', 'phone', 'checkbox', 'yesno'];
  private static readonly BOND = '2500';      // Bonds & Deposits Held (liability)
  private static readonly CASH = '1100';      // Cash at Bank
  // Statuses that hold a slot. A 'tentative' hold blocks too, but only while it
  // hasn't expired (the conflict query drops expired holds so the slot frees up).
  private static readonly BLOCKING = ['tentative', 'requested', 'approved', 'confirmed'];
  private static readonly TZ = process.env.VENUE_TZ || 'Australia/Sydney';   // used to classify day-of-week / business hours
  private static readonly BUS_START = Number(process.env.VENUE_BUSINESS_START || 8);
  private static readonly BUS_END = Number(process.env.VENUE_BUSINESS_END || 18);
  private static readonly DOW_CODE: Record<number, string> = { 0: 'HIRE_SUNDAY', 6: 'HIRE_SATURDAY' };
  // Ceiling + allowed types for the public-liability certificate attached to a
  // booking. A certificate of currency is a PDF or a photo of one; nothing else
  // is accepted, and nothing bigger than the cap is decoded.
  private static readonly DOC_MAX = Number(process.env.VENUE_MAX_DOC_BYTES ?? 10 * 1024 * 1024);
  private static docAllowed(ct: string): boolean {
    const c = (ct || '').toLowerCase();
    return c.startsWith('image/') || c === 'application/pdf';
  }

  // EmailService, BrandService and LetterheadService are deliberately gone, as
  // they are in waste and in appointments: this module no longer composes an
  // email of its own. Every hirer message it sends goes through
  // NotificationsService, which is the one path that checks consent, honours the
  // hirer's channel choices and applies the council's own wording. Keeping the
  // injection would leave the bypass one line away from coming back.
  constructor(private readonly tenant: TenantService, private readonly finance: FinanceService, private readonly ar: ArService, private readonly fees: FeesService, private readonly payments: PaymentsService, private readonly gateway: GatewayService, private readonly comms: CommunicationsService, private readonly notifications: NotificationsService,
              private readonly storage: AttachmentStorageService,
              private readonly records: RecordMetadataService,
              private readonly pricing: VenuePricingService) {}

  /** A booking's start as a person writes it — "Saturday 12 March 2026, 2:00 pm"
   *  in the venue's own timezone, because a hirer reading "2026-03-12T03:00:00Z"
   *  has to do arithmetic to find out when their hall is booked. */
  private longWhen(v: any): string {
    if (!v) return '';
    const d = new Date(v);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleString('en-AU', {
      timeZone: VenueService.TZ, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
      hour: 'numeric', minute: '2-digit',
    });
  }

  /**
   * Tell the hirer that a decision has been made on their booking.
   *
   * Every caller raises this AFTER its own transaction has committed and OUTSIDE
   * it, deliberately. A notification is a courtesy on top of the thing that
   * actually happened; raising it inside would mean a failure to notify rolls
   * back the approval itself, which is exactly backwards. (`notifyCustomer` never
   * throws either — it logs and returns.) The booking passed in is the row
   * `getBooking` has already loaded for the caller's return value.
   *
   * A tentative hold has not been requested yet and a booking with no customer on
   * it — a council-run event blocked out in the diary — has nobody to tell, so
   * both are skipped.
   */
  private async notifyHirer(council: string, b: any, headline: string, body: string,
                            ev?: { key: string; merge?: Record<string, any> }) {
    if (!b?.customerId || b.status === 'tentative') return;
    await this.notifications.notifyCustomer(council, {
      customerId: b.customerId,
      categoryCode: 'service_updates',
      topicCode: 'venue_bookings',
      title: `${b.bookingNumber} — ${headline}`,
      body,
      linkScreen: 'VenueBookingDetail',
      linkParams: { id: b.id, reference: b.bookingNumber },
      moduleCode: 'venue_booking',
      sourceRecordId: b.id,
      eventKey: ev?.key || null,
      // The values every venue template can rely on, filled in once here so no
      // call site has to remember them, plus whatever its own event adds.
      merge: ev ? {
        reference: b.bookingNumber,
        venueName: b.venue || 'the venue',
        startsAt: this.longWhen(b.startAt) || '',
        endsAt: this.longWhen(b.endAt) || '',
        ...(ev.merge || {}),
      } : null,
    });
  }

  /**
   * ============ WHY THIS NO LONGER SENDS THE EMAIL ITSELF =====================
   *
   * It did, and that was the same two defects the waste module and the
   * appointments module were each fixed for. Venue was missed.
   *
   * The first is a double send: a hirer whose booking was created and then
   * approved could receive two confirmations seconds apart, from here and from
   * the notification fan-out, with different wording.
   *
   * The second is worse and is why the email MOVED rather than being
   * de-duplicated here. This path called `email.send` directly, so it never
   * asked whether the hirer wanted venue notifications at all: somebody who had
   * switched venue bookings off in the app was still emailed, by the one send
   * site in this service that did not go through the consent check. A
   * preference that only some of the code honours is not a preference. It also
   * meant the wording was written into this file, where no council could reach
   * it - which is why `venue_booking.lodged` did not exist in the catalogue
   * until now.
   *
   * So the hirer's message goes through `notifyHirer` like every other one in
   * this service: through consent, through their channel choices, and through
   * the council's own wording where it has written some. This function does
   * only the thing that was always its own - putting the booking on the
   * customer's record, so the 360 view shows it even when nothing was sent.
   */
  private async notifyBookingCreated(council: string, user: string | null, id: string) {
    try {
      const b = await this.getBooking(council, id);
      if (!b.customerId) return;
      const fmt = (v: any) => { try { return new Date(v).toLocaleString('en-AU', { timeZone: VenueService.TZ, day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch { return String(v || ''); } };
      const statusWord = b.status === 'tentative' ? 'held (tentative)' : b.status === 'requested' ? 'received and awaiting approval' : b.status;
      const summary = `Venue booking ${b.bookingNumber} — ${b.venue}${b.eventName ? ` (${b.eventName})` : ''}, ${fmt(b.startAt)} to ${fmt(b.endAt)}. Status: ${statusWord}.`;

      await this.comms.create(council, user, {
        entityCode: 'customer', recordId: b.customerId, kind: 'notice', direction: 'outbound',
        subject: `Venue booking ${b.bookingNumber}`,
        body: summary,
      });

      /* 'booking received' unconditionally. The other arm of this used to read
         'booking held', for a tentative hold - which `notifyHirer` skips, by
         design and with the reason written on it: a hold is not a request yet,
         so there is nothing to tell the hirer about. So the branch could never
         be reached, and it read as though tentative holds were notified with
         different wording. The communication written above still records the
         hold against the customer either way, which is what the 360 view needs.
         The summary above keeps `statusWord`, because that one is displayed. */
      await this.notifyHirer(council, b,
        'booking received',
        `Your booking of ${b.venue}${b.eventName ? ` for ${b.eventName}` : ''} has been ${statusWord}.`,
        {
          key: 'venue_booking.lodged',
          /* Only what this event adds. `reference`, `venueName`, `startsAt` and
             `endsAt` are filled in by notifyHirer for every venue event, and
             this one used to spell three of them `venue`, `startAt` and `endAt`
             - its own names, on the one venue event a council is most likely to
             write first. Somebody who then copied that wording onto the approval
             or the cancellation would have got blanks, and would have had no way
             to see why, because both spellings look equally reasonable. One
             event with its own vocabulary is worse than none. */
          merge: {
            eventName: b.eventName || '',
            status: statusWord,
          },
        });
    } catch { /* notification is best-effort */ }
  }

  private slug(s: string) { return (s || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'field'; }
  private round2(n: number) { return Math.round((Number(n) || 0) * 100) / 100; }

  /** Resolve a venue's effective hire rates + bond from the Fees module (adopted
   *  amount for the current financial year), falling back to the venue's own
   *  numeric rate where no fee item is linked. GST treatment comes from the fee. */
  private async effectiveRates(council: string, v: any) {
    const ids = [v.hourly_fee_id, v.daily_fee_id, v.session_fee_id, v.bond_fee_id].filter(Boolean);
    const map: Record<string, { amount: number | null; taxable: boolean; name: string }> = {};
    if (ids.length) {
      const rows = await this.tenant.query<any>(council,
        `SELECT f.id, f.name, f.gst_treatment, sch.amount
           FROM property.fee f
           LEFT JOIN property.fee_schedule sch ON sch.fee_id=f.id AND sch.financial_year_id=(SELECT id FROM property.financial_year WHERE is_current LIMIT 1)
          WHERE f.id = ANY($1::uuid[])`, [ids]);
      for (const r of rows) map[r.id] = { amount: r.amount == null ? null : Number(r.amount), taxable: r.gst_treatment === 'gst', name: r.name };
    }
    const pick = (feeId: string | null, fallback: number, fallbackTaxable: boolean) => {
      const m = feeId ? map[feeId] : null;
      return m && m.amount != null ? { rate: m.amount, taxable: m.taxable, feeName: m.name, fromFee: true } : { rate: Number(fallback) || 0, taxable: fallbackTaxable, feeName: null as string | null, fromFee: false };
    };
    const ft = v.fee_taxable !== false;
    return {
      hourly: pick(v.hourly_fee_id, v.hourly_rate, ft),
      daily: pick(v.daily_fee_id, v.daily_rate, ft),
      session: pick(v.session_fee_id, v.session_rate, ft),
      bond: pick(v.bond_fee_id, v.bond_amount, false),
    };
  }

  // ---- venues + custom fields ----------------------------------------------
  async listVenues(council: string, opts: { activeOnly?: boolean } = {}) {
    const where = opts.activeOnly ? 'WHERE v.is_active=true' : '';
    const rows = await this.tenant.query<any>(council,
      `SELECT v.*, v.location_text AS "locationText", v.hourly_rate AS "hourlyRateManual", v.daily_rate AS "dailyRateManual",
              v.session_rate AS "sessionRateManual", v.bond_amount AS "bondAmountManual", v.fee_taxable AS "feeTaxable",
              v.revenue_account AS "revenueAccount", v.requires_approval AS "requiresApproval", v.min_hours AS "minHours",
              v.is_active AS "isActive", v.sort_order AS "sortOrder", v.hero_image AS "heroImage",
              v.hourly_fee_id AS "hourlyFeeId", v.daily_fee_id AS "dailyFeeId", v.session_fee_id AS "sessionFeeId", v.bond_fee_id AS "bondFeeId",
              v.hire_conditions AS "hireConditions", v.access_notes AS "accessNotes", v.contact_name AS "contactName", v.contact_phone AS "contactPhone", v.contact_email AS "contactEmail",
              v.parent_id AS "parentId", v.is_bookable AS "isBookable", v.facility_type AS "facilityType",
              v.tentative_enabled AS "tentativeEnabled", v.tentative_hold_hours AS "tentativeHoldHours",
              v.min_public_liability AS "minPublicLiability", v.insurance_fee AS "insuranceFee", v.application_fee AS "applicationFee",
              v.min_notice_days AS "minNoticeDays", v.parking_notes AS "parkingNotes",
              to_char(v.business_hours_from, 'HH24:MI') AS "businessHoursFrom", to_char(v.business_hours_to, 'HH24:MI') AS "businessHoursTo",
              to_char(v.after_hours_from, 'HH24:MI') AS "afterHoursFrom", to_char(v.after_hours_to, 'HH24:MI') AS "afterHoursTo",
              v.business_hours_by_day AS "businessHoursByDay",
              v.duration_step_minutes AS "durationStepMinutes",
              v.after_hours_rate AS "afterHoursRate",
              v.event_types AS "eventTypes",
              v.available_public_holidays AS "availablePublicHolidays",
              /* Build 43: internal rooms and library pricing, under their API names. The panel token is
                 taken off below: it is shown only to venue.config, by its own route. */
              v.is_internal AS "isInternal", v.room_mailbox AS "roomMailbox", v.panel_token AS "panelToken", v.checkin_required AS "checkinRequired",
              v.checkin_release_minutes AS "checkinReleaseMinutes", v.library_rates AS "libraryRates",
              v.created_at AS "createdAt", v.updated_at AS "updatedAt",
              (SELECT name FROM property.venue p WHERE p.id=v.parent_id) AS "parentName",
              (SELECT count(*)::int FROM property.venue ch WHERE ch.parent_id=v.id) AS "childCount",
              (SELECT count(*)::int FROM property.venue_field f WHERE f.venue_id=v.id) AS "fieldCount",
              (SELECT count(*)::int FROM property.venue_booking b WHERE b.venue_id=v.id AND b.start_at::date = current_date AND b.status NOT IN ('cancelled','declined')) AS "bookingsToday",
              /* The counts the venue editor needs to tell an officer what a
               * delete would take, BEFORE it offers one. childCount, bookingCount
               * and exclusionCount refuse it; hoursCount, fieldCount and
               * feeValueCount go with the venue and are named in the question.
               * They ride on the list the editor already loads rather than a
               * check of their own, so the editor is never showing a venue's
               * details with somebody else's counts beside them. */
              (SELECT count(*)::int FROM property.venue_booking b WHERE b.venue_id=v.id) AS "bookingCount",
              (SELECT count(DISTINCT CASE WHEN x.venue_id=v.id THEN x.excludes_venue_id ELSE x.venue_id END)::int
                 FROM property.venue_exclusion x WHERE x.venue_id=v.id OR x.excludes_venue_id=v.id) AS "exclusionCount",
              (SELECT count(*)::int FROM property.venue_hours h WHERE h.venue_id=v.id) AS "hoursCount",
              (SELECT count(*)::int FROM property.venue_fee_value fv WHERE fv.venue_id=v.id) AS "feeValueCount"
         FROM property.venue v ${where} ORDER BY v.sort_order, v.name`);
    /* Build 39 (Changes for Claude version 9): "From $X/hr" on Browse Venues comes from the Fees
       module for the current financial year: the lowest hourly hire a booking can be charged, of
       the venue's own hourly fee and the active fee categories' hire fees. */
    const cats = await this.tenant.query<any>(council, `SELECT hire_fee_id, hourly_rate FROM property.venue_fee_category WHERE is_active`);
    const catFees = await this.resolveFeeAmounts(council, cats.map((c: any) => c.hire_fee_id));
    const catRates = cats.map((c: any) => { const m = c.hire_fee_id ? catFees[c.hire_fee_id] : null; return m && m.amount != null ? m.amount : Number(c.hourly_rate) || 0; }).filter((n: number) => n > 0);
    // Overlay the effective (Fees-module-driven) rates so cards + editors show live pricing.
    for (const v of rows) {
      const r = await this.effectiveRates(council, v);
      v.hourlyRate = r.hourly.rate; v.dailyRate = r.daily.rate; v.sessionRate = r.session.rate; v.bondAmount = r.bond.rate;
      const fromList = [...(r.hourly.rate > 0 ? [r.hourly.rate] : []), ...catRates];
      v.fromHourly = fromList.length ? Math.min(...fromList) : null;
      v.pricedFromFees = r.hourly.fromFee || r.daily.fromFee || r.session.fromFee || r.bond.fromFee;
      v.amenities = Array.isArray(v.amenities) ? v.amenities : [];
      /* BR-16 (migration 0399): the public view settings, under their API names. */
      v.showPublicly = v.show_publicly; v.publicDetails = v.public_details; delete v.show_publicly; delete v.public_details;
      delete v.panelToken; delete v.panel_token;
    }
    return rows;
  }

  /** Fee catalogue items available to link as venue hire charges — venue-related
   *  modules only (fees are always module-specific). */
  private static readonly VENUE_FEE_MODULES = ['venue', 'bookings'];
  async feeOptions(council: string) {
    const list = (await this.fees.listFees(council, { activeOnly: '1' })) as any[];
    return list.filter((f) => VenueService.VENUE_FEE_MODULES.includes(f.moduleCode))
      .map((f) => ({ id: f.id, name: f.name, feeCode: f.feeCode, feeKind: f.feeKind, unitLabel: f.unitLabel, gstTreatment: f.gstTreatment, amount: f.amount == null ? null : Number(f.amount), moduleCode: f.moduleCode }));
  }

  async venueFields(council: string, venueId: string) {
    return this.tenant.query(council,
      `SELECT id, seq, field_key AS "fieldKey", label, field_type AS "fieldType", options,
              is_required AS "isRequired", help_text AS "helpText", show_public AS "showPublic"
         FROM property.venue_field WHERE venue_id=$1 ORDER BY seq, label`, [venueId]);
  }

  async saveVenue(council: string, user: string | null, dto: any) {
    if (!dto.name) throw new BadRequestException('A venue needs a name');
    return this.tenant.withUser(council, user, async (c) => {
      let id = dto.id;
      const amen = JSON.stringify(Array.isArray(dto.amenities) ? dto.amenities : []);
      const detailCols = [dto.category || null, dto.tags || null, dto.heroImage || null, amen,
        dto.hireConditions || null, dto.accessNotes || null, dto.contactName || null, dto.contactPhone || null, dto.contactEmail || null,
        dto.hourlyFeeId || null, dto.dailyFeeId || null, dto.sessionFeeId || null, dto.bondFeeId || null,
        dto.parentId || null, dto.isBookable !== false, dto.facilityType || null,
        dto.latitude === '' || dto.latitude == null ? null : Number(dto.latitude), dto.longitude === '' || dto.longitude == null ? null : Number(dto.longitude),
        dto.tentativeEnabled == null || dto.tentativeEnabled === '' ? null : !!dto.tentativeEnabled,
        dto.tentativeHoldHours == null || dto.tentativeHoldHours === '' ? null : Number(dto.tentativeHoldHours),
        dto.minPublicLiability == null || dto.minPublicLiability === '' ? null : Number(dto.minPublicLiability),
        dto.insuranceFee == null || dto.insuranceFee === '' ? 0 : Number(dto.insuranceFee),
        dto.applicationFee == null || dto.applicationFee === '' ? 0 : Number(dto.applicationFee),
        dto.minNoticeDays == null || dto.minNoticeDays === '' ? 0 : Math.max(0, Math.round(Number(dto.minNoticeDays)) || 0),
        dto.parkingNotes || null];
      if (id) {
        if (dto.parentId && dto.parentId === id) throw new BadRequestException('A venue cannot be its own parent');
        await c.query(
          `UPDATE property.venue SET name=$2, description=$3, location_text=$4, capacity=$5, hourly_rate=$6, daily_rate=$7, session_rate=$8,
             bond_amount=$9, fee_taxable=$10, revenue_account=$11, requires_approval=$12, min_hours=$13, is_active=$14, sort_order=$15,
             category=$16, tags=$17, hero_image=$18, amenities=$19::jsonb, hire_conditions=$20, access_notes=$21,
             contact_name=$22, contact_phone=$23, contact_email=$24, hourly_fee_id=$25, daily_fee_id=$26, session_fee_id=$27, bond_fee_id=$28,
             parent_id=$29, is_bookable=$30, facility_type=$31, latitude=$32, longitude=$33,
             tentative_enabled=$34, tentative_hold_hours=$35,
             min_public_liability=$36, insurance_fee=$37, application_fee=$38, min_notice_days=$39, parking_notes=$40 WHERE id=$1`,
          [id, dto.name, dto.description || null, dto.locationText || null, dto.capacity != null ? Number(dto.capacity) : null, this.round2(dto.hourlyRate), this.round2(dto.dailyRate), this.round2(dto.sessionRate),
           this.round2(dto.bondAmount), dto.feeTaxable !== false, dto.revenueAccount || '4400', VenueService.approvalOverride(dto.requiresApproval), Number(dto.minHours) || 1, dto.isActive !== false, Number(dto.sortOrder) || 100,
           ...detailCols]);
      } else {
        const code = dto.code || `VEN_${this.slug(dto.name)}_${(await c.query(`SELECT count(*)::int AS n FROM property.venue`)).rows[0].n + 1}`;
        id = (await c.query(
          `INSERT INTO property.venue (code, name, description, location_text, capacity, hourly_rate, daily_rate, session_rate, bond_amount, fee_taxable, revenue_account, requires_approval, min_hours, is_active, sort_order,
             category, tags, hero_image, amenities, hire_conditions, access_notes, contact_name, contact_phone, contact_email, hourly_fee_id, daily_fee_id, session_fee_id, bond_fee_id, parent_id, is_bookable, facility_type, latitude, longitude, tentative_enabled, tentative_hold_hours,
             min_public_liability, insurance_fee, application_fee, min_notice_days, parking_notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19::jsonb,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38,$39,$40) RETURNING id`,
          [code, dto.name, dto.description || null, dto.locationText || null, dto.capacity != null ? Number(dto.capacity) : null, this.round2(dto.hourlyRate), this.round2(dto.dailyRate), this.round2(dto.sessionRate),
           this.round2(dto.bondAmount), dto.feeTaxable !== false, dto.revenueAccount || '4400', VenueService.approvalOverride(dto.requiresApproval), Number(dto.minHours) || 1, dto.isActive !== false, Number(dto.sortOrder) || 100,
           ...detailCols])).rows[0].id;
      }
      /* A venue's own business-hours and after-hours bands, and the step its
         durations and start times are offered in (crm-2026-11-05d). Written only
         when the form sent them, so an older client saving a venue cannot blank
         them. */
      const hm = (v: any, label: string) => {
        if (v == null || String(v).trim() === '') return null;
        const m = String(v).trim().match(/^(\d{1,2}):(\d{2})/);
        if (!m || Number(m[1]) > 24 || Number(m[2]) > 59) throw new BadRequestException(`${label} should be a time such as 08:00.`);
        return `${m[1].padStart(2, '0')}:${m[2]}`;
      };
      /* The venue's own after-hours rate (crm-2026-11-06a). Blank = its hourly rate. */
      if ('afterHoursRate' in dto) {
        const r = dto.afterHoursRate == null || String(dto.afterHoursRate).trim() === '' ? null : Number(dto.afterHoursRate);
        if (r != null && (!Number.isFinite(r) || r < 0)) throw new BadRequestException('The after-hours rate should be an amount of $0 or more.');
        await c.query(`UPDATE property.venue SET after_hours_rate=$2 WHERE id=$1`, [id, r]);
      }
      /* Build 39: whether the venue can be booked on a public holiday. */
      if (typeof dto.availablePublicHolidays === 'boolean') {
        await c.query(`UPDATE property.venue SET available_public_holidays=$2 WHERE id=$1`, [id, dto.availablePublicHolidays]);
      }
      if (Array.isArray(dto.eventTypes)) {
        const list = [...new Set(dto.eventTypes.map((x: any) => String(x || '').trim()).filter(Boolean))].slice(0, 100);
        await c.query(`UPDATE property.venue SET event_types=$2::jsonb WHERE id=$1`, [id, JSON.stringify(list)]);
      }
      if (['businessHoursFrom', 'businessHoursTo', 'afterHoursFrom', 'afterHoursTo', 'durationStepMinutes'].some((k) => k in dto)) {
        const bf = hm(dto.businessHoursFrom, 'Business hours from'), bt = hm(dto.businessHoursTo, 'Business hours to');
        const af = hm(dto.afterHoursFrom, 'After hours from'), at = hm(dto.afterHoursTo, 'After hours to');
        if ((bf && !bt) || (!bf && bt)) throw new BadRequestException('Give business hours both a From and a To time, or leave both blank.');
        if (bf && bt && bf >= bt) throw new BadRequestException('Business hours must finish after they start.');
        if ((af && !at) || (!af && at)) throw new BadRequestException('Give after hours both a From and a To time, or leave both blank.');
        if (af && at && af >= at) throw new BadRequestException('After hours must finish after they start (use 24:00 for midnight).');
        const step = dto.durationStepMinutes == null || dto.durationStepMinutes === '' ? null : Math.round(Number(dto.durationStepMinutes));
        if (step != null && (!Number.isFinite(step) || step < 5 || step > 240)) throw new BadRequestException('The booking interval should be between 5 and 240 minutes.');
        const minMin = Math.round((Number(dto.minHours) || 1) * 60);
        if (step != null && minMin % step !== 0) throw new BadRequestException(`The minimum event duration (${minMin} minutes) should be a whole number of ${step}-minute intervals.`);
        await c.query(
          `UPDATE property.venue SET business_hours_from=$2::time, business_hours_to=$3::time, after_hours_from=$4::time, after_hours_to=$5::time, duration_step_minutes=$6 WHERE id=$1`,
          [id, bf, bt === '24:00' ? '23:59:59' : bt, af, at === '24:00' ? '23:59:59' : at, step]);
      }
      /* BUSINESS AND AFTER HOURS BY DAY (0462). Each day either keeps the venue's
         default, has its own bands, or has no business hours at all. */
      if (dto.businessHoursByDay && typeof dto.businessHoursByDay === 'object') {
        const DAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
        const out: Record<string, any> = {};
        for (const [k, v] of Object.entries<any>(dto.businessHoursByDay)) {
          const d = Number(k);
          if (!(d >= 0 && d <= 6) || !v || v.mode === 'default') continue;
          if (v.none || v.mode === 'none' || (!String(v.from || '').trim() && !String(v.to || '').trim())) {
            /* Build 39: a day with no business hours may still have after hours. */
            const af0 = hm(v.afterFrom, `${DAY[d]} after hours from`), at0 = hm(v.afterTo, `${DAY[d]} after hours to`);
            if ((af0 && !at0) || (!af0 && at0)) throw new BadRequestException(`Give ${DAY[d]}'s after hours both a From and a To time, or leave both blank.`);
            if (af0 && at0 && af0 >= at0) throw new BadRequestException(`${DAY[d]}'s after hours must finish after they start (use 24:00 for midnight).`);
            out[String(d)] = af0 ? { none: true, afterFrom: af0, afterTo: at0 } : { none: true };
            continue;
          }
          const bf = hm(v.from, `${DAY[d]} business hours from`), bt = hm(v.to, `${DAY[d]} business hours to`);
          if (!bf || !bt) throw new BadRequestException(`Give ${DAY[d]}'s business hours a From and a To time, or set the day to use the default.`);
          if (bf >= bt) throw new BadRequestException(`${DAY[d]}'s business hours must finish after they start.`);
          const af = hm(v.afterFrom, `${DAY[d]} after hours from`), at = hm(v.afterTo, `${DAY[d]} after hours to`);
          if ((af && !at) || (!af && at)) throw new BadRequestException(`Give ${DAY[d]}'s after hours both a From and a To time, or leave both blank.`);
          if (af && at && af >= at) throw new BadRequestException(`${DAY[d]}'s after hours must finish after they start (use 24:00 for midnight).`);
          out[String(d)] = { from: bf, to: bt, ...(af ? { afterFrom: af, afterTo: at } : {}) };
        }
        /* Written only when it changes: a save of an unrelated field is not a
           change to the hours, and an UPDATE that rewrites the row for nothing
           also reorders the table under anything that reads it without an ORDER BY. */
        await c.query(`UPDATE property.venue SET business_hours_by_day=$2::jsonb WHERE id=$1 AND business_hours_by_day IS DISTINCT FROM $2::jsonb`, [id, JSON.stringify(out)]);
      }
      if (Array.isArray(dto.fields)) {
        await c.query(`DELETE FROM property.venue_field WHERE venue_id=$1`, [id]);
        const seen = new Set<string>(); let seq = 1;
        for (const f of dto.fields) {
          if (!f || !f.label) continue;
          let key = this.slug(f.fieldKey || f.label); while (seen.has(key)) key += '_x'; seen.add(key);
          const ft = VenueService.FIELD_TYPES.includes(f.fieldType) ? f.fieldType : 'text';
          await c.query(`INSERT INTO property.venue_field (venue_id, seq, field_key, label, field_type, options, is_required, help_text, show_public) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
            [id, seq++, key, f.label, ft, f.options || null, !!f.isRequired, f.helpText || null, f.showPublic !== false]);
        }
      }
      return { id };
    });
  }

  /**
   * Records that stand in the way of deleting a venue, in the order an officer
   * wants to read them: the hire history first, then the configuration whose
   * loss would otherwise go unnoticed.
   *
   * The delete exists for one case, a venue keyed in error. Every entry below is
   * a way of saying "this is not that venue", and a council that simply stopped
   * hiring a hall out has the Active tick for that instead.
   *
   * Where each refusal actually comes from:
   *   venue_booking     The database has always refused this one (NO ACTION),
   *                     and the count is taken here so the officer reads "3
   *                     bookings are recorded against it" rather than a raw
   *                     23503 naming a constraint.
   *   venue.parent_id   The database refuses it from migration 0248. It was
   *                     SET NULL, so deleting a hall silently promoted its
   *                     meeting rooms to top-level venues, with nothing on any
   *                     screen to say the hierarchy had changed.
   *   venue_exclusion   The one entry the database still CASCADEs, deliberately:
   *                     an exclusion row is a link between two venues and holds
   *                     nothing else, so once a venue has legitimately gone the
   *                     row is unreadable rather than valuable, and RESTRICT
   *                     would only force the service to delete the same rows by
   *                     hand a line earlier. What is not acceptable is losing it
   *                     SILENTLY: these rules are what stop a room being booked
   *                     while the hall around it is booked, so the delete
   *                     refuses until an officer clears the ticks on the
   *                     Availability tab themselves.
   *
   * Not in the list, deliberately: `venue_hours`, `venue_field` and
   * `venue_fee_value`, which cascade. Each is the venue's own settings, kept in
   * its own row only because a venue can have several, and none of them means
   * anything without the venue. They are named in the confirmation instead, so
   * what goes is stated before the officer answers rather than discovered after.
   */
  private static readonly DELETE_BLOCKERS: ReadonlyArray<{ sql: string; label: string; plural: string }> = [
    { sql: `SELECT count(*)::int AS n FROM property.venue_booking WHERE venue_id=$1`,
      label: 'booking', plural: 'bookings' },
    { sql: `SELECT count(*)::int AS n FROM property.venue WHERE parent_id=$1`,
      label: 'sub-venue (a room or field inside it)', plural: 'sub-venues (the rooms or fields inside it)' },
    { sql: `SELECT count(DISTINCT CASE WHEN venue_id=$1 THEN excludes_venue_id ELSE venue_id END)::int AS n
              FROM property.venue_exclusion WHERE venue_id=$1 OR excludes_venue_id=$1`,
      label: 'space that shares its availability', plural: 'spaces that share its availability' },
  ];

  async deleteVenue(council: string, user: string | null, id: string) {
    const v = (await this.tenant.query<any>(council, `SELECT id, name FROM property.venue WHERE id=$1`, [id]))[0];
    if (!v) throw new NotFoundException('Venue not found');

    const blockers: Array<{ record: string; count: number }> = [];
    for (const b of VenueService.DELETE_BLOCKERS) {
      const n = (await this.tenant.query<any>(council, b.sql, [id]))[0].n as number;
      if (n > 0) blockers.push({ record: `${n} ${n === 1 ? b.label : b.plural}`, count: n });
    }
    if (blockers.length) {
      const single = blockers.length === 1 && blockers[0].count === 1;
      throw new ConflictException({
        message:
          `“${v.name}” cannot be deleted: ${blockers.map((b) => b.record).join(', ')} `
          + `${single ? 'is' : 'are'} recorded against it, and deleting the venue would ${single ? 'take it' : 'take them'} too. `
          + `Untick “Active (offered for hire)” instead. The venue stops being offered, and its bookings, sub-venues and `
          + `shared-availability rules all stay exactly as they are.`,
        blockers,
      });
    }

    return this.tenant.withUser(council, user, async (c) => {
      /* What goes with it, in full, because a comment that lists only some of it
       * is how a delete comes to destroy something nobody expected: its opening
       * hours (venue_hours), its custom booking fields (venue_field) and its
       * fee-schedule values (venue_fee_value). All three are named in the
       * question the officer answers. Everything else refuses, above. */
      await c.query(`DELETE FROM property.venue WHERE id=$1`, [id]);
      return { ok: true, deleted: id, name: v.name };
    });
  }

  // ---- availability & shared-use exclusions --------------------------------
  /**
   * Run a read either on the council's pool or, when a transaction client is
   * supplied, inside that transaction. An availability check that is going to be
   * followed by a write MUST use the writing transaction's own client: a check
   * run on the pool is a different connection with its own snapshot, so whatever
   * it saw can be stale by the time the write lands.
   */
  private async run<T = any>(council: string, client: PoolClient | undefined, text: string, params: any[] = []): Promise<T[]> {
    if (!client) return this.tenant.query<T>(council, text, params);
    const res = await client.query(text, params);
    return res.rows as T[];
  }

  /** Every venue whose availability is shared with `venueId`: itself, its
   *  ancestors (whole venue) and descendants (sub-spaces) — booking any of them
   *  ties up the others — plus any explicitly-configured mutual exclusions. */
  private async exclusionSet(council: string, venueId: string, client?: PoolClient): Promise<string[]> {
    const rows = await this.run<any>(council, client,
      `WITH RECURSIVE up AS (
         SELECT id, parent_id FROM property.venue WHERE id=$1
         UNION ALL SELECT v.id, v.parent_id FROM property.venue v JOIN up ON v.id=up.parent_id
       ), down AS (
         SELECT id, parent_id FROM property.venue WHERE id=$1
         UNION ALL SELECT v.id, v.parent_id FROM property.venue v JOIN down ON v.parent_id=down.id
       )
       SELECT DISTINCT id FROM (
         SELECT id FROM up
         UNION SELECT id FROM down
         UNION SELECT excludes_venue_id AS id FROM property.venue_exclusion WHERE venue_id=$1
         UNION SELECT venue_id AS id FROM property.venue_exclusion WHERE excludes_venue_id=$1
       ) s`, [venueId]);
    const ids = rows.map((r: any) => r.id);
    return ids.length ? ids : [venueId];
  }

  /**
   * The live bookings that clash with a proposed slot. `client` is optional: pass
   * nothing to preview conflicts (the availability screen, the slot picker), or
   * pass the client of the transaction that is about to write so the check and
   * the write see the same snapshot and cannot be separated in time.
   */
  async conflicts(council: string, venueId: string, startAt: string, endAt: string, excludeId?: string, client?: PoolClient) {
    const ids = await this.exclusionSet(council, venueId, client);
    return this.run(council, client,
      `SELECT b.id, b.booking_number AS "bookingNumber", b.event_name AS "eventName", b.start_at AS "startAt", b.end_at AS "endAt", b.status,
              b.venue_id AS "venueId", v.name AS "venueName"
         FROM property.venue_booking b JOIN property.venue v ON v.id=b.venue_id
        WHERE b.venue_id = ANY($1::uuid[]) AND b.status = ANY($2) AND b.id <> COALESCE($5,'00000000-0000-0000-0000-000000000000'::uuid)
          AND (b.status <> 'tentative' OR b.hold_expires_at IS NULL OR b.hold_expires_at > now())
          AND b.start_at < $4 AND b.end_at > $3
        ORDER BY b.start_at`, [ids, VenueService.BLOCKING, startAt, endAt, excludeId || null]);
  }

  /** How a clashing booking is named in the messages below — "booking VH0007", or
   *  "booking VH0007 on Court 2" when the clash is on a space that shares this one. */
  private clashRef(clash: any, venueId: string) {
    const where = clash.venueId !== venueId ? ` on ${clash.venueName}` : '';
    return `booking ${clash.bookingNumber}${where}`;
  }

  /**
   * Serialise every booking write that touches this space against the other
   * writes that could overlap it.
   *
   * Checking availability and then inserting is only safe if nothing can slip in
   * between, and inside one READ COMMITTED transaction that is still not true —
   * two transactions can both run the check, both see a free slot, and both
   * commit. So each writer first takes a transaction-scoped advisory lock on
   * every space in the exclusion set; the second writer waits, and by the time it
   * runs its check the first booking is committed and visible. The locks are
   * taken in a fixed (sorted) order so two writers over an overlapping set of
   * spaces can never deadlock, and the commit or rollback releases them.
   *
   * This covers what the database cannot: `venue_booking_no_overlap` (migration
   * 0179) compares a row only against other rows on the SAME venue_id, whereas a
   * council's shared spaces (a hall and its two halves, or a pair of courts
   * configured to block each other) clash across different venue_ids.
   */
  private async lockVenueFamily(council: string, c: PoolClient, venueId: string) {
    const ids = await this.exclusionSet(council, venueId, c);
    for (const id of [...ids].sort()) {
      await c.query(`SELECT pg_advisory_xact_lock(hashtext($1)::bigint)`, [String(id)]);
    }
  }

  /** The overlap rejection raised by the venue_booking_no_overlap EXCLUDE
   *  constraint (23P01 = exclusion_violation). */
  private isOverlapViolation(e: any) {
    return e?.code === '23P01' && (!e?.constraint || e.constraint === 'venue_booking_no_overlap');
  }

  /**
   * Run a booking write with its availability check inside the same transaction.
   *
   * Two layers, deliberately, because neither alone is enough:
   *
   *  1. The application check (locked and in-transaction, above). It is the
   *     primary path and the only one that understands the council's rules —
   *     shared/excluded spaces, and a tentative hold that has already expired and
   *     therefore no longer blocks.
   *  2. `venue_booking_no_overlap`. Migration 0179 adds it only where a council's
   *     existing rows contain no overlaps, so it may not be present at all; where
   *     it is, it is the last word and it rejects the INSERT/UPDATE outright.
   *     Left uncaught that surfaces as a 500 to whoever loses the race, so it is
   *     translated here into the same sentence the application check produces —
   *     re-reading the conflicts after the rollback so the message can still name
   *     the booking that won.
   */
  private async withSlotGuard<T>(
    council: string,
    user: string | null,
    slot: { venueId: string; startAt: any; endAt: any; excludeId?: string | null; message: (ref: string) => string },
    fn: (c: PoolClient) => Promise<T>,
  ): Promise<T> {
    const excludeId = slot.excludeId || undefined;
    try {
      return await this.tenant.withUser(council, user, async (c) => {
        await this.lockVenueFamily(council, c, slot.venueId);
        /* A CLOSURE (M18 BR-04) is a time the venue cannot be booked at all,
           whatever is or is not already in it. */
        const closed = (await c.query(`SELECT reason FROM property.venue_closure WHERE (venue_id IS NULL OR venue_id=$1 OR venue_id=(SELECT parent_id FROM property.venue WHERE id=$1)) AND starts_at < $3 AND ends_at > $2 LIMIT 1`, [slot.venueId, slot.startAt, slot.endAt])).rows[0];
        if (closed) throw new BadRequestException(`The venue is closed at that time: ${closed.reason}.`);
        const clashes = await this.conflicts(council, slot.venueId, slot.startAt, slot.endAt, excludeId, c) as any[];
        if (clashes.length) throw new BadRequestException(slot.message(this.clashRef(clashes[0], slot.venueId)));
        return await fn(c);
      });
    } catch (e: any) {
      if (!this.isOverlapViolation(e)) throw e;
      const clashes = await this.conflicts(council, slot.venueId, slot.startAt, slot.endAt, excludeId).catch(() => []) as any[];
      throw new BadRequestException(slot.message(clashes.length ? this.clashRef(clashes[0], slot.venueId) : 'another booking'));
    }
  }

  /** Candidate spaces that can be set to mutually block this one (its family,
   *  minus the ancestors/descendants that already block automatically), plus the
   *  ones currently configured. */
  async venueExclusions(council: string, venueId: string) {
    const anc = (await this.tenant.query<any>(council, `WITH RECURSIVE up AS (SELECT id, parent_id FROM property.venue WHERE id=$1 UNION ALL SELECT v.id, v.parent_id FROM property.venue v JOIN up ON v.id=up.parent_id) SELECT id, parent_id FROM up`, [venueId]));
    const rootId = (anc.find((r: any) => !r.parent_id) || anc[anc.length - 1] || { id: venueId }).id;
    const desc = (await this.tenant.query<any>(council, `WITH RECURSIVE d AS (SELECT id FROM property.venue WHERE id=$1 UNION ALL SELECT v.id FROM property.venue v JOIN d ON v.parent_id=d.id) SELECT id FROM d`, [venueId])).map((r: any) => r.id);
    const auto = new Set<string>([...anc.map((r: any) => r.id), ...desc]);
    const family = await this.tenant.query<any>(council, `WITH RECURSIVE f AS (SELECT id, name, facility_type, parent_id FROM property.venue WHERE id=$1 UNION ALL SELECT v.id, v.name, v.facility_type, v.parent_id FROM property.venue v JOIN f ON v.parent_id=f.id) SELECT id, name, facility_type AS "facilityType" FROM f`, [rootId]);
    const candidates = family.filter((v: any) => !auto.has(v.id));
    const excluded = (await this.tenant.query<any>(council, `SELECT excludes_venue_id AS id FROM property.venue_exclusion WHERE venue_id=$1`, [venueId])).map((r: any) => r.id);
    return { candidates, excluded };
  }

  async saveExclusions(council: string, user: string | null, venueId: string, excludedIds: string[]) {
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(`DELETE FROM property.venue_exclusion WHERE venue_id=$1 OR excludes_venue_id=$1`, [venueId]);
      const seen = new Set<string>();
      for (const e of (excludedIds || [])) {
        if (!e || e === venueId || seen.has(e)) continue; seen.add(e);
        await c.query(`INSERT INTO property.venue_exclusion (venue_id, excludes_venue_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [venueId, e]);
        await c.query(`INSERT INTO property.venue_exclusion (venue_id, excludes_venue_id) VALUES ($2,$1) ON CONFLICT DO NOTHING`, [venueId, e]);
      }
      return { saved: seen.size };
    });
  }

  async availability(council: string, venueId: string, startAt: string, endAt: string, excludeId?: string) {
    if (!venueId || !startAt || !endAt) throw new BadRequestException('Venue, start and end are required');
    if (new Date(endAt) <= new Date(startAt)) throw new BadRequestException('The end time must be after the start time');
    const clashes = await this.conflicts(council, venueId, startAt, endAt, excludeId);
    return { available: clashes.length === 0, conflicts: clashes };
  }

  /**
   * A venue's configured operating hours, keyed by weekday (venue_hours day_of_week
   * is 0=Mon..6=Sun).
   *
   * `configured` is the important part. A venue with NO hours rows at all has not
   * had its hours set up, and is therefore not restricted by them: the 06:00–22:00
   * window below is only a sensible span to offer start times across. Once a
   * council HAS set hours, they mean what they say — a weekday with no row is a day
   * the venue does not open, which is how "open Monday to Friday" is expressed.
   */
  private async operatingHours(council: string, venueId: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT day_of_week AS dow, open_time AS "open", close_time AS "close", is_closed AS "isClosed"
         FROM property.venue_hours WHERE venue_id=$1`, [venueId]);
    const byDow = new Map<number, { openMin: number; closeMin: number; closed: boolean }>();
    for (const r of rows) {
      byDow.set(Number(r.dow), {
        openMin: r.open ? this.hmToMin(r.open) : VenueService.DEFAULT_OPEN_MIN,
        closeMin: r.close ? this.hmToMin(r.close) : VenueService.DEFAULT_CLOSE_MIN,
        closed: r.isClosed === true,
      });
    }
    /* Build 39 (Changes for Claude version 9): a venue not available on public holidays is
       closed on every observed public holiday in the council's state, for staff and residents
       alike, through the same window everything else reads. */
    const holidays = new Map<string, string>();
    const flag = (await this.tenant.query<any>(council,
      `SELECT available_public_holidays AS ok FROM property.venue WHERE id=$1`, [venueId]))[0];
    if (flag && flag.ok === false) {
      const hs = await this.tenant.query<any>(council,
        `SELECT holiday_date::text AS d, name FROM property.public_holiday
          WHERE is_observed AND holiday_kind IN ('public','part_day')
            AND jurisdiction = COALESCE((SELECT upper(jurisdiction) FROM platform.council ORDER BY created_at LIMIT 1), 'NSW')
            AND holiday_date >= current_date - 1`);
      for (const h of hs) holidays.set(String(h.d).slice(0, 10), h.name);
    }
    return { configured: rows.length > 0, byDow, holidays };
  }
  /** Refusals that mean "not this date/time" rather than "this booking is wrong" —
   *  the ones a recurring series skips a date over instead of failing whole. */
  private static readonly TIME_REFUSAL = /clash|already booked|is closed on|operating hours|already passed|notice/i;
  private static readonly DEFAULT_OPEN_MIN = 6 * 60;
  private static readonly DEFAULT_CLOSE_MIN = 22 * 60;
  /** JS weekday (0=Sun..6=Sat) → venue_hours weekday (0=Mon..6=Sun). */
  private static venueDow(d: Date | string) { return ((typeof d === 'string' ? zDow(d) : zParts(d).wd) + 6) % 7; }

  /** The window a venue is open on one local date — the single rule that both the
   *  "what times can I pick" answer and the booking write path are derived from, so
   *  the two can never drift apart. */
  private dayWindow(hours: { configured: boolean; byDow: Map<number, { openMin: number; closeMin: number; closed: boolean }>; holidays?: Map<string, string> }, date: Date | string): { closed: boolean; openMin: number; closeMin: number; restricted: boolean; holiday?: string } {
    const holiday = hours.holidays?.size ? hours.holidays.get(typeof date === 'string' ? date.slice(0, 10) : zParts(date).ymd) : undefined;
    if (holiday) return { closed: true, openMin: 0, closeMin: 0, restricted: true, holiday };
    if (!hours.configured) return { closed: false, openMin: VenueService.DEFAULT_OPEN_MIN, closeMin: VenueService.DEFAULT_CLOSE_MIN, restricted: false };
    const row = hours.byDow.get(VenueService.venueDow(date));
    if (!row || row.closed) return { closed: true, openMin: 0, closeMin: 0, restricted: true };
    return { closed: false, openMin: row.openMin, closeMin: row.closeMin, restricted: true };
  }

  /** The earliest instant a booking may start, given the venue's minimum-notice
   *  rule. Returned to the app so its date picker can say WHY a near date is out,
   *  rather than letting the resident fill in a form that is refused at submit. */
  private noticeCutoff(venue: any): { days: number; earliest: Date } {
    const days = venue ? Math.max(0, Number(venue.min_notice_days) || 0) : 0;
    return { days, earliest: new Date(Date.now() + days * 86400000) };
  }

  /**
   * The available booking-time slots for a venue on a date, for a chosen duration —
   * the "Venue Booking Time" step. Slots start on 30-minute increments across the
   * venue's operating hours (defaulting 06:00–22:00), each the length of the
   * duration, and any slot that clashes with an existing booking is omitted.
   *
   * Everything this offers is something `saveBooking` will accept: a day the venue
   * is closed, a start that has already passed, and a start inside the minimum-notice
   * window all yield no slots and a `reason` the app shows instead. It used to offer
   * all of them, so a resident could pick a Saturday at a Monday-to-Friday field,
   * fill in the whole wizard, and be refused at the last step with nothing to go on.
   *
   * `excludeId` is the booking being edited: its own slot (and the slots that overlap
   * only itself) must be offered back, because the write path excludes it too.
   */
  async availableTimes(council: string, venueId: string, date: string, durationMinutes: number, excludeId?: string, recurrence?: any) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) throw new BadRequestException('A valid date is required');
    const venue = (await this.tenant.query<any>(council, `SELECT name, min_notice_days, min_hours, duration_step_minutes FROM property.venue WHERE id=$1`, [venueId]))[0];
    /* The venue's own interval and minimum (crm-2026-11-05d): start times come
       on the same step as the durations, and a duration shorter than the
       minimum or off the step is rounded up to the next one it allows. */
    const stepMin = VenueService.durationStep(venue);
    const minDur = Math.max(stepMin, Math.round((Number(venue?.min_hours) || 0) * 60));
    const asked = Math.max(minDur, Math.round(Number(durationMinutes) || 60));
    const dur = Math.ceil(asked / stepMin) * stepMin;
    const hours = await this.operatingHours(council, venueId);
    const win = this.dayWindow(hours, date);
    const empty = (reason: string | null) => ({ slots: [], allSlots: [], closed: win.closed, reason, openTime: win.closed ? null : this.minToHm(win.openMin), closeTime: win.closed ? null : this.minToHm(win.closeMin) });
    if (win.closed) return empty(win.holiday ? `${venue?.name || 'This venue'} is closed on public holidays (${win.holiday}).` : `${venue?.name || 'This venue'} is closed on ${zWeekdayName(date)}s.`);
    const notice = this.noticeCutoff(venue);
    /* Build 39: a closure (Venue closures) takes its times out of the offer, as it does at save. */
    const dayClosures = (await this.tenant.query<any>(council,
      `SELECT starts_at, ends_at FROM property.venue_closure WHERE (venue_id IS NULL OR venue_id=$1 OR venue_id=(SELECT parent_id FROM property.venue WHERE id=$1)) AND starts_at < $3 AND ends_at > $2`,
      [venueId, zInstant(date, 0).toISOString(), zInstant(zAddDays(date, 1), 0).toISOString()]))
      .map((r: any) => [new Date(r.starts_at).getTime(), new Date(r.ends_at).getTime()]);
    const series = recurrence && recurrence.frequency && recurrence.frequency !== 'none'
      ? await this.seriesBlocker(council, venueId, date, dur, recurrence, hours, excludeId) : null;
    const slots: Array<{ start: string; end: string; startAt: string; endAt: string }> = [];
    const allSlots: Array<{ start: string; end: string; startAt: string; endAt: string; taken: boolean }> = [];
    for (let s = Math.ceil(win.openMin / stepMin) * stepMin; s + dur <= win.closeMin && allSlots.length < 120; s += stepMin) {
      const start = zInstant(date, s);
      // A start that has already gone, or that falls inside the notice period, is not
      // bookable — so it is not offered.
      if (start.getTime() <= Date.now() || start.getTime() < notice.earliest.getTime()) continue;
      const startAt = start.toISOString();
      const endAt = zInstant(date, s + dur).toISOString();
      const clashes = await this.conflicts(council, venueId, startAt, endAt, excludeId);
      let taken = clashes.length > 0 || dayClosures.some(([x, y]: number[]) => x < zInstant(date, s + dur).getTime() && y > start.getTime());
      const slot: any = { start: this.minToHm(s), end: this.minToHm(s + dur), startAt, endAt };
      /* A REPEAT BOOKING NEEDS THE TIME ON EVERY DATE (crm-2026-11-05d). A
         start time used to be offered when the first date was free, so a
         series went on to clash, or skip, on the dates after it. Now a time is
         offered only when it is free on every date of the series, and the
         dates that stop it are named. */
      if (!taken && series) {
        const clashDates = series.clashDatesFor(s, dur);
        if (clashDates.length) { taken = true; slot.clashDates = clashDates; }
      }
      allSlots.push({ ...slot, taken });
      if (!taken) slots.push(slot);
    }
    let reason: string | null = null;
    if (!allSlots.length) {
      reason = notice.days > 0 && zInstant(zAddDays(date, 1), 0).getTime() - 1000 < notice.earliest.getTime()
        ? `${venue?.name || 'This venue'} needs at least ${notice.days} day${notice.days === 1 ? '' : 's'}' notice, so the earliest date you can book is ${zShortDate(notice.earliest)}.`
        : `No start times are available on that date for a ${dur / 60}-hour booking.`;
    }
    // `slots` = free only (back-compat); `allSlots` also lists taken slots so the
    // app can grey them out and show "N available".
    return { slots, allSlots, closed: false, reason, openTime: this.minToHm(win.openMin), closeTime: this.minToHm(win.closeMin), durationMinutes: dur, stepMinutes: stepMin };
  }

  /** More people than the venue holds is refused (crm-2026-11-05d). A resident
   *  cannot go past it; an officer can, for a genuine reason, by saying so. */
  static checkCapacity(venue: any, attendees: any, dto: any) {
    const cap = venue?.capacity != null ? Number(venue.capacity) : null;
    const n = attendees == null || attendees === '' ? null : Number(attendees);
    if (cap == null || !(cap > 0) || n == null || !Number.isFinite(n) || n <= cap) return;
    const msg = `${venue.name} holds up to ${cap} people, and this booking is for ${n}.`;
    if (dto?.byCustomer) throw new BadRequestException(`${msg} Please lower the number of attendees or choose a larger venue.`);
    if (dto?.overrideCapacity !== true) throw new BadRequestException(`${msg} Lower the number, choose a larger venue, or tick "allow more than the venue's capacity".`);
  }

  /** For a repeat booking: every later date of the series, with what already
   *  stands in the way on each, read once so each start time can be checked
   *  against all of them without a query per date. */
  private async seriesBlocker(council: string, venueId: string, date: string, dur: number, recurrence: any, hours: any, excludeId?: string) {
    const occ = this.expandOccurrences(zInstant(date, 12 * 60).toISOString(), zInstant(date, 13 * 60).toISOString(), recurrence)
      .map((o) => zParts(o.startAt).ymd).filter((d) => d !== date);
    if (!occ.length) return null;
    const ids = await this.exclusionSet(council, venueId);
    const from = zInstant(occ[0], 0).toISOString(), to = zInstant(zAddDays(occ[occ.length - 1], 1), 0).toISOString();
    const busy = await this.tenant.query<any>(council,
      `SELECT b.start_at, b.end_at FROM property.venue_booking b
        WHERE b.venue_id = ANY($1::uuid[]) AND b.status = ANY($2) AND b.id <> COALESCE($5,'00000000-0000-0000-0000-000000000000'::uuid)
          AND (b.status <> 'tentative' OR b.hold_expires_at IS NULL OR b.hold_expires_at > now())
          AND b.start_at < $4 AND b.end_at > $3`, [ids, VenueService.BLOCKING, from, to, excludeId || null]);
    const closures = await this.tenant.query<any>(council,
      `SELECT starts_at, ends_at FROM property.venue_closure WHERE (venue_id IS NULL OR venue_id=$1 OR venue_id=(SELECT parent_id FROM property.venue WHERE id=$1)) AND starts_at < $3 AND ends_at > $2`, [venueId, from, to]);
    const spans = [...busy.map((r: any) => [new Date(r.start_at).getTime(), new Date(r.end_at).getTime()]), ...closures.map((r: any) => [new Date(r.starts_at).getTime(), new Date(r.ends_at).getTime()])];
    return {
      dates: occ,
      clashDatesFor: (startMin: number, d: number) => occ.filter((ymd) => {
        const win = this.dayWindow(hours, ymd);
        if (win.closed || startMin < win.openMin || startMin + d > win.closeMin) return true;
        const a = zInstant(ymd, startMin).getTime(), b = zInstant(ymd, startMin + d).getTime();
        return spans.some(([x, y]) => x < b && y > a);
      }),
    };
  }

  /** The step a venue's durations and start times come in (30 minutes unless the venue says). */
  static durationStep(venue: any): number {
    const n = Math.round(Number(venue?.duration_step_minutes ?? venue?.durationStepMinutes) || 0);
    return n >= 5 && n <= 240 ? n : 30;
  }

  /**
   * Which DATES a venue can be booked on across a range, and why not when it can't.
   * The date step of the booking wizard asks this instead of showing a free calendar:
   * the rules (operating days, minimum notice, dates already gone) live here, beside
   * the write path that enforces them, and the app renders the answer.
   */
  async openings(council: string, venueId: string, from?: string, to?: string) {
    const venue = (await this.tenant.query<any>(council, `SELECT id, name, min_notice_days, min_hours, duration_step_minutes FROM property.venue WHERE id=$1`, [venueId]))[0];
    if (!venue) throw new NotFoundException('Venue not found');
    const hours = await this.operatingHours(council, venueId);
    const notice = this.noticeCutoff(venue);
    // Council-time dates throughout: a date is a YYYY-MM-DD on the council's
    // clock, and the instants that bound it come from zInstant.
    const ok = (v: any) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
    const startDay = ok(from) ? String(from) : zToday();
    const endDay = ok(to) ? String(to) : zAddDays(startDay, 120);
    const days: Array<{ date: string; weekday: string; bookable: boolean; reason: string | null; openTime: string | null; closeTime: string | null }> = [];
    const earliestDay = zParts(notice.earliest).ymd;
    /* Build 39: a closure that covers a day's whole bookable window closes that day. */
    const closures = await this.tenant.query<any>(council,
      `SELECT starts_at, ends_at, reason FROM property.venue_closure WHERE (venue_id IS NULL OR venue_id=$1 OR venue_id=(SELECT parent_id FROM property.venue WHERE id=$1)) AND starts_at < $3 AND ends_at > $2`,
      [venueId, zInstant(startDay, 0).toISOString(), zInstant(zAddDays(endDay, 1), 0).toISOString()]);
    for (let d = startDay; d <= endDay && days.length < 400; d = zAddDays(d, 1)) {
      const win = this.dayWindow(hours, d);
      const dayEnd = zInstant(zAddDays(d, 1), 0).getTime() - 1000;
      const shut = win.closed ? null : closures.find((c: any) => new Date(c.starts_at).getTime() <= zInstant(d, win.openMin).getTime() && new Date(c.ends_at).getTime() >= zInstant(d, win.closeMin).getTime());
      let reason: string | null = null;
      if (dayEnd < Date.now()) reason = 'That date has already passed.';
      else if (win.holiday) reason = `${venue.name} is closed on public holidays (${win.holiday}).`;
      else if (win.closed) reason = `${venue.name} is closed on ${zWeekdayName(d)}s.`;
      else if (shut) reason = `${venue.name} is closed that day${shut.reason ? `: ${shut.reason}` : ''}.`;
      else if (dayEnd < notice.earliest.getTime()) reason = `${venue.name} needs at least ${notice.days} day${notice.days === 1 ? '' : 's'}' notice, so the earliest date you can book is ${zShortDate(notice.earliest)}.`;
      days.push({
        date: d, weekday: zWeekdayName(d),
        bookable: !reason, reason,
        openTime: win.closed ? null : this.minToHm(win.openMin), closeTime: win.closed ? null : this.minToHm(win.closeMin),
      });
    }
    return {
      venueId, minNoticeDays: notice.days, minHours: venue.min_hours != null ? Number(venue.min_hours) : null,
      durationStepMinutes: VenueService.durationStep(venue),
      earliestDate: earliestDay, hoursConfigured: hours.configured, days,
    };
  }
  private hmToMin(t: string) { const [h, m] = String(t).split(':').map(Number); return (h || 0) * 60 + (m || 0); }
  private minToHm(v: number) { return `${String(Math.floor(v / 60)).padStart(2, '0')}:${String(v % 60).padStart(2, '0')}`; }

  /** GST component of a GST-inclusive amount (1/11th), or 0 when GST doesn't apply. */
  private gstOf(gross: number, applies: boolean) { return applies ? this.round2(Number(gross) - Number(gross) / 1.1) : 0; }

  /** Resolve fee-item ids to their adopted amount (current financial year) + GST
   *  treatment, so a Fee Category rate can be driven from the Fees & Charges module. */
  private async resolveFeeAmounts(council: string, ids: (string | null | undefined)[]): Promise<Record<string, { amount: number | null; taxable: boolean; name: string }>> {
    const list = Array.from(new Set(ids.filter(Boolean) as string[]));
    const map: Record<string, { amount: number | null; taxable: boolean; name: string }> = {};
    if (!list.length) return map;
    const rows = await this.tenant.query<any>(council,
      `SELECT f.id, f.name, f.gst_treatment, sch.amount
         FROM property.fee f
         LEFT JOIN property.fee_schedule sch ON sch.fee_id=f.id AND sch.financial_year_id=(SELECT id FROM property.financial_year WHERE is_current LIMIT 1)
        WHERE f.id = ANY($1::uuid[])`, [list]);
    for (const r of rows) map[r.id] = { amount: r.amount == null ? null : Number(r.amount), taxable: r.gst_treatment === 'gst', name: r.name };
    return map;
  }

  /**
   * The full cost breakdown for a booking, itemised the way iConcierge shows it:
   * Venue Hire Fee (per hour) + optional Supervision Fee (per hour) from the chosen
   * Fee Category, the one-off Application Fee (unless already paid), the Public
   * Liability Insurance Fee (waived when cover meets the minimum), and the Bond
   * (refundable, GST does not apply). Every amount is GST-inclusive; each line also
   * reports its GST component. `total` is the payable fees (excludes the refundable
   * bond); `grandTotal` includes the bond to match the iConcierge "Total Fee".
   */
  /** Does a booking on the venue's default rate get split into business hours
   *  and after hours? Only an hourly hire priced from the venue's own rates (not
   *  a framework or linked fee schedule), at a venue that names its business
   *  hours or has an after-hours rate. */
  private venueBands(venue: any, basis: string, q: any): boolean {
    if (basis !== 'hourly' || q?.pricedFrom !== 'rates' || !(Number(q?.hours) > 0)) return false;
    return !!(venue?.business_hours_from && venue?.business_hours_to) || (venue?.after_hours_rate != null && venue.after_hours_rate !== '')
      || Object.keys(venue?.business_hours_by_day || {}).length > 0;
  }

  /** Split a booking window into Business-Hours vs After-Hours portions (in hours).
   *  Business hours = weekdays (Mon–Fri), local time, within the council window.
   *  Sampled in 15-minute steps so a booking that straddles the boundary is split. */
  private async splitHourBands(council: string, startAt: string, endAt: string, venue?: any): Promise<{ biz: number; after: number }> {
    const s = await this.getSettings(council);
    /* A venue's own business hours win over the council's (crm-2026-11-05d).
       Minutes count, so 08:00 to 17:00 and 08:30 to 17:30 are both possible. */
    const vf = venue?.business_hours_from ? this.hmToMin(String(venue.business_hours_from)) : null;
    const vt = venue?.business_hours_to ? this.hmToMin(String(venue.business_hours_to)) : null;
    const bizStart = vf != null && vt != null ? vf : Number(s.businessStartHour ?? 8) * 60;
    const bizEnd = vf != null && vt != null ? (vt >= 1439 ? 1440 : vt) : Number(s.businessEndHour ?? 18) * 60;
    const byDay: Record<string, any> = venue?.business_hours_by_day || {};
    const start = new Date(startAt).getTime(), end = new Date(endAt).getTime();
    // Five-minute steps so a band edge on any interval a venue can set is honoured.
    const stepMs = 5 * 60000; let biz = 0, after = 0;
    for (let t = start; t < end; t += stepMs) {
      const { wd, hh, mi } = this.localParts(new Date(t + stepMs / 2));  // classify the step's midpoint
      const m = hh * 60 + mi;
      /* A day with hours of its own (0462) uses them, weekend days included; a
         day without keeps the default weekday band. */
      const day = byDay[String(wd)];
      const isBiz = day
        ? !day.none && m >= this.hmToMin(String(day.from)) && m < Math.min(1440, this.hmToMin(String(day.to)) >= 1439 ? 1440 : this.hmToMin(String(day.to)))
        : wd >= 1 && wd <= 5 && m >= bizStart && m < bizEnd;
      if (isBiz) biz += stepMs / 3600000; else after += stepMs / 3600000;
    }
    return { biz: this.round2(biz), after: this.round2(after) };
  }

  /**
   * The full, itemised cost breakdown for a booking — the single source of truth
   * used both to quote and to store a booking. Itemised the way iConcierge shows it:
   * Venue Hire Fee and Supervision Fee (per hour, banded into Business Hours /
   * After Hours when the Fee Category has an after-hours rate), the Application Fee
   * (unless already paid), the Public Liability Insurance Fee (waived when cover
   * meets the minimum), and the refundable Bond (no GST). Application + insurance
   * fees come from the Fee Category when it sets them, else from the venue.
   */
  async computeFeeBreakdown(council: string, venue: any, dto: { rateBasis?: string; startAt: string; endAt: string; applicationFeePaid?: boolean; insuranceMeets?: boolean; feeCategoryId?: string; excludeOneOffFees?: boolean; concessionPct?: any; hireFeeOverride?: any; discountReason?: string; bookingId?: string | null; resources?: Array<{ resourceId: string; quantity: number }> | null }) {
    const q = await this.computeQuote(council, venue, dto.rateBasis || 'hourly', dto.startAt, dto.endAt);
    // Later occurrences of a recurring series pay hire + supervision only — the
    // one-off fees (application, insurance, bond) sit on the first occurrence.
    const oneOff = !dto.excludeOneOffFees;
    const hours = this.round2(Number(q.hours));
    const cat = dto.feeCategoryId
      ? (await this.tenant.query<any>(council, `SELECT * FROM property.venue_fee_category WHERE id=$1 AND is_active`, [dto.feeCategoryId]))[0]
      : null;
    // Resolve any linked Fees & Charges items to their adopted amount (current FY);
    // a linked item overrides the category's manual rate + drives its GST treatment.
    const feeMap = cat ? await this.resolveFeeAmounts(council, [cat.hire_fee_id, cat.after_hours_fee_id, cat.supervision_fee_id, cat.after_hours_supervision_fee_id, cat.application_fee_id, cat.insurance_fee_id]) : {};
    const rateFrom = (feeId: string | null, manual: any) => { const m = feeId ? feeMap[feeId] : null; return (m && m.amount != null) ? m.amount : (Number(manual) || 0); };
    const taxFrom = (feeId: string | null, fallback: boolean) => { const m = feeId ? feeMap[feeId] : null; return m ? m.taxable : fallback; };

    const catTaxable = cat ? cat.taxable !== false : q.feeTaxable !== false;
    const hireTaxable = cat ? taxFrom(cat.hire_fee_id, catTaxable) : q.feeTaxable !== false;
    const hourlyRate = cat ? rateFrom(cat.hire_fee_id, cat.hourly_rate) : 0;
    const afterHourlyRate = cat ? rateFrom(cat.after_hours_fee_id, cat.after_hours_rate) : 0;
    const supRate = cat ? rateFrom(cat.supervision_fee_id, cat.supervision_rate) : 0;
    const afterSupRate = cat ? rateFrom(cat.after_hours_supervision_fee_id, cat.after_hours_supervision_rate) : 0;

    const lines: Array<{ label: string; qty: number; amount: number; gst: number; gstApplies: boolean; note?: string }> = [];
    const pushFee = (label: string, qty: number, amount: number, taxable: boolean, note?: string) =>
      lines.push({ label, qty: this.round2(qty), amount: this.round2(amount), gst: this.gstOf(this.round2(amount), taxable), gstApplies: taxable, note });

    let hireFee = 0, supervisionFee = 0;
    if (cat && hourlyRate > 0) {
      const banded = afterHourlyRate > 0 || afterSupRate > 0;
      if (banded) {
        const { biz, after } = await this.splitHourBands(council, dto.startAt, dto.endAt, venue);
        const afterRate = afterHourlyRate > 0 ? afterHourlyRate : hourlyRate;
        if (biz > 0) { const a = biz * hourlyRate; hireFee += a; pushFee('Venue Hire Fee - Business Hours', biz, a, hireTaxable); }
        if (after > 0) { const a = after * afterRate; hireFee += a; pushFee('Venue Hire Fee - After Hours', after, a, hireTaxable); }
        const supAfter = afterSupRate > 0 ? afterSupRate : supRate;
        if (supRate > 0 && biz > 0) { const a = biz * supRate; supervisionFee += a; pushFee('Supervision Fee - Business Hours', biz, a, hireTaxable); }
        if (supAfter > 0 && after > 0) { const a = after * supAfter; supervisionFee += a; pushFee('Supervision Fee - After Hours', after, a, hireTaxable); }
      } else {
        hireFee = hours * hourlyRate;
        pushFee('Venue Hire Fee', hours, hireFee, hireTaxable);
        if (supRate > 0) { supervisionFee = hours * supRate; pushFee('Supervision Fee', hours, supervisionFee, hireTaxable); }
      }
    } else if (this.venueBands(venue, dto.rateBasis || 'hourly', q)) {
      /* The venue's default rate, split into its own business hours and after
         hours (crm-2026-11-06a), so the quantities in each show. The hourly
         rate is what the quote charged per hour (minimum hire included); the
         after-hours part uses the venue's after-hours rate when it has one. */
      const { biz: b0, after: a0 } = await this.splitHourBands(council, dto.startAt, dto.endAt, venue);
      const span = b0 + a0;
      const scale = span > 0 ? hours / span : 1;   // a minimum hire stretches both bands alike
      const biz = this.round2(b0 * scale), after = this.round2(hours - this.round2(b0 * scale));
      const rate = hours > 0 ? Number(q.hireFee) / hours : 0;
      const ahr = venue.after_hours_rate != null && venue.after_hours_rate !== '' ? Number(venue.after_hours_rate) : rate;
      if (biz > 0) { const a = biz * rate; hireFee += a; pushFee('Venue Hire Fee - Business Hours', biz, a, hireTaxable); }
      if (after > 0) { const a = after * ahr; hireFee += a; pushFee('Venue Hire Fee - After Hours', after, a, hireTaxable); }
    } else {
      hireFee = Number(q.hireFee);
      pushFee('Venue Hire Fee', hours, hireFee, hireTaxable);
    }
    hireFee = this.round2(hireFee); supervisionFee = this.round2(supervisionFee);

    /* PRICING RULES (M18 BR-02): minimum hire, day, time and peak surcharges,
       packages and hirer-type discounts, each its own line with its reason,
       before any concession or manual adjustment below. */
    {
      const rate = cat && hourlyRate > 0 ? hourlyRate : (hours > 0 ? Number(q.hireFee) / hours : 0);
      const pr = await this.pricing.apply(council, { venueId: venue.id, feeCategoryId: cat?.id || null, startAt: dto.startAt, endAt: dto.endAt, hours, rate, hire: hireFee });
      for (const l of pr.lines) pushFee(l.label, l.qty, l.amount, hireTaxable, l.note);
      hireFee = this.round2(pr.hire);
    }

    // Concession (%) or manual override applied to the discretionary charges
    // (hire + supervision). Shown as its own line so the invoice/receipt is clear.
    let discountAmount = 0; let discountLabel = '';
    const discretionary = this.round2(hireFee + supervisionFee);
    if (dto.hireFeeOverride != null && String(dto.hireFeeOverride) !== '') {
      discountAmount = this.round2(discretionary - this.round2(Number(dto.hireFeeOverride)));
      discountLabel = 'Manual fee adjustment';
    } else if (dto.concessionPct != null && String(dto.concessionPct) !== '' && Number(dto.concessionPct) > 0) {
      const pct = Math.max(0, Math.min(100, Number(dto.concessionPct)));
      discountAmount = this.round2(discretionary * pct / 100);
      discountLabel = `Concession (${pct}%)`;
    }
    if (Math.abs(discountAmount) > 0.005) {
      pushFee(dto.discountReason ? `${discountLabel} — ${dto.discountReason}` : discountLabel, 1, -discountAmount, hireTaxable);
    }

    // Application + insurance fees: a linked fee item wins, then the category's own
    // amount, then the venue's. Skipped entirely for later series occurrences.
    const appConfigured = oneOff ? this.round2(cat ? rateFrom(cat.application_fee_id, Number(cat.application_fee) > 0 ? cat.application_fee : venue.application_fee) : (Number(venue.application_fee) || 0)) : 0;
    const insConfigured = oneOff ? this.round2(cat ? rateFrom(cat.insurance_fee_id, Number(cat.insurance_fee) > 0 ? cat.insurance_fee : venue.insurance_fee) : (Number(venue.insurance_fee) || 0)) : 0;
    const appTaxable = cat ? taxFrom(cat.application_fee_id, true) : true;
    const insTaxable = cat ? taxFrom(cat.insurance_fee_id, true) : true;
    const applicationFee = dto.applicationFeePaid ? 0 : appConfigured;
    const insuranceFee = dto.insuranceMeets ? 0 : insConfigured;
    const bondAmount = oneOff ? this.round2(Number(q.bondAmount)) : 0;
    const minPublicLiability = oneOff && venue.min_public_liability != null ? Number(venue.min_public_liability) : null;

    if (appConfigured > 0) pushFee('Application Fee', dto.applicationFeePaid ? 0 : 1, applicationFee, appTaxable);
    if (minPublicLiability != null || insConfigured > 0) {
      const insNote = minPublicLiability != null ? `Waived if cover of ${this.money(minPublicLiability)} is provided on confirmation` : undefined;
      pushFee('Public Liability Insurance Fee', dto.insuranceMeets ? 0 : 1, insuranceFee, insTaxable, insNote);
    }
    if (bondAmount > 0) lines.push({ label: 'Bond', qty: 1, amount: bondAmount, gst: 0, gstApplies: false, note: 'Refundable — held on confirmation, GST does not apply' });

    /* RESOURCES (M18 BR-03): equipment, furniture and staff booked with the
       space, priced per booking, hour or day. */
    const resLines = await this.pricing.resourceLines(council, { bookingId: dto.bookingId || null, items: dto.resources || null, startAt: dto.startAt, endAt: dto.endAt });
    for (const l of resLines) pushFee(l.label, l.qty, l.amount, l.taxable !== false, l.note);
    const resourceFee = this.round2(resLines.reduce((t, l) => t + l.amount, 0));
    const total = this.round2(hireFee + supervisionFee + applicationFee + insuranceFee - discountAmount + resourceFee);
    const grandTotal = this.round2(total + bondAmount);
    const totalGst = this.round2(lines.reduce((s, l) => s + l.gst, 0));
    return {
      hireFee, supervisionFee, bondAmount, feeTaxable: hireTaxable, discountAmount, resourceFee,
      applicationFee, insuranceFee, total, grandTotal, totalGst, hours, minPublicLiability,
      feeCategoryId: cat?.id || null, feeCategoryName: cat?.name || null, lines,
    };
  }

  /** Quote a booking's costs (thin wrapper over the shared breakdown). With a
   *  recurrence it quotes the whole series (see seriesQuote). */
  async bookingCosts(council: string, venueOrId: any, dto: { rateBasis?: string; startAt: string; endAt: string; applicationFeePaid?: boolean; insuranceMeets?: boolean; feeCategoryId?: string; resources?: Array<{ resourceId: string; quantity: number }> | null; recurrence?: any; concessionPct?: any; hireFeeOverride?: any; discountReason?: string; excludeId?: string }) {
    const venue = typeof venueOrId === 'string' ? (await this.tenant.query<any>(council, `SELECT * FROM property.venue WHERE id=$1`, [venueOrId]))[0] : venueOrId;
    if (!venue) throw new NotFoundException('Venue not found');
    if (dto?.recurrence && dto.recurrence.frequency && dto.recurrence.frequency !== 'none') return this.seriesQuote(council, venue, dto);
    return this.computeFeeBreakdown(council, venue, dto);
  }

  /**
   * THE WHOLE SERIES, PRICED (crm-2026-11-05d).
   *
   * A repeat booking was quoted, and shown, as its first occurrence only: one
   * date, one quantity of hours and one fee, for what was really eight
   * Tuesdays. This prices every date the series would book, says which dates
   * are taken or closed, and adds them up: the hours are the number of dates
   * times the hours of each, and each fee line is the sum over the dates. The
   * one-off fees (application, insurance, bond) sit on the first date only, as
   * they do when the series is booked.
   */
  async seriesQuote(council: string, venue: any, dto: any) {
    const occ = this.expandOccurrences(dto.startAt, dto.endAt, dto.recurrence || {});
    const occurrences: any[] = [];
    let firstAvailable = true;
    for (const o of occ) {
      const reason = await this.whyNotFree(council, venue, o.startAt, o.endAt, dto.excludeId, !!dto.byCustomer);
      const bd = await this.computeFeeBreakdown(council, venue, { ...dto, startAt: o.startAt, endAt: o.endAt, excludeOneOffFees: !(reason == null && firstAvailable) });
      if (reason == null) firstAvailable = false;
      occurrences.push({ seq: occurrences.length + 1, startAt: o.startAt, endAt: o.endAt, hours: bd.hours, total: bd.total, grandTotal: bd.grandTotal, available: reason == null, reason, lines: bd.lines });
    }
    return VenueService.sumSeries(occurrences.filter((o) => o.available), occurrences);
  }

  /** The one-off fees on a date's lines: the application and insurance fees. */
  static oneOffOf(lines: any[] | undefined): number {
    return Math.round((lines || []).filter((l: any) => /^(Application Fee|Public Liability Insurance Fee)$/.test(String(l.label))).reduce((t: number, l: any) => t + Number(l.amount || 0), 0) * 100) / 100;
  }

  /** Add up a series: one line per fee label with the quantities and amounts
   *  summed over the dates that are being booked. */
  static sumSeries(counted: any[], all: any[]) {
    const r2 = (n: number) => Math.round(n * 100) / 100;
    const byLabel = new Map<string, any>();
    for (const o of counted) for (const l of (o.lines || [])) {
      const k = `${l.label}|${l.gstApplies ? 1 : 0}`;
      const cur = byLabel.get(k) || { label: l.label, qty: 0, amount: 0, gst: 0, gstApplies: l.gstApplies, note: l.note };
      cur.qty = r2(cur.qty + Number(l.qty || 0)); cur.amount = r2(cur.amount + Number(l.amount || 0)); cur.gst = r2(cur.gst + Number(l.gst || 0));
      byLabel.set(k, cur);
    }
    const lines = [...byLabel.values()];
    const bondAmount = r2(lines.filter((l) => l.label === 'Bond').reduce((t, l) => t + l.amount, 0));
    const grandTotal = r2(lines.reduce((t, l) => t + l.amount, 0));
    return {
      series: true, count: counted.length, requested: all.length,
      hours: r2(counted.reduce((t, o) => t + Number(o.hours || 0), 0)),
      hoursEach: counted.length ? Number(counted[0].hours || 0) : 0,
      total: r2(grandTotal - bondAmount), grandTotal, bondAmount,
      totalGst: r2(lines.reduce((t, l) => t + l.gst, 0)),
      lines,
      /* 26 November testing: each date's own fee is the same for every date,
         and the one-off fees (application, insurance) are said once, apart. */
      oneOffFees: r2(counted.reduce((t, o) => t + VenueService.oneOffOf(o.lines), 0)),
      occurrences: all.map(({ lines: _l, ...o }: any) => ({ ...o, dateFee: r2(Number(o.total || 0) - VenueService.oneOffOf(_l)) })),
    };
  }

  /** Why a slot cannot be booked, in the venue's words, or null when it can:
   *  a closure, the opening hours, the notice period, or another booking. */
  private async whyNotFree(council: string, venue: any, startAt: string, endAt: string, excludeId?: string, byCustomer = true): Promise<string | null> {
    if (new Date(startAt).getTime() <= Date.now()) return 'That time has already passed.';
    const closed = (await this.tenant.query<any>(council, `SELECT reason FROM property.venue_closure WHERE (venue_id IS NULL OR venue_id=$1 OR venue_id=(SELECT parent_id FROM property.venue WHERE id=$1)) AND starts_at < $3 AND ends_at > $2 LIMIT 1`, [venue.id, startAt, endAt]))[0];
    if (closed) return `The venue is closed then: ${closed.reason}.`;
    // The opening hours, for staff as well: a booking officer can override
    // them on a single booking, but a date the save will refuse is not free.
    try { await this.checkOperatingWindow(council, venue, { startAt, endAt, byCustomer: true }); }
    catch (e: any) { return String(e?.message || 'Outside the opening hours.').replace(/ Please choose another time\.$/, ''); }
    const days = Math.max(0, Number(venue.min_notice_days) || 0);
    if (byCustomer && days > 0 && new Date(startAt).getTime() < Date.now() + days * 86400000) return `Inside the ${days}-day notice period.`;
    const clash = (await this.conflicts(council, venue.id, startAt, endAt, excludeId) as any[])[0];
    if (clash) return `Already booked (${this.clashRef(clash, venue.id)}).`;
    return null;
  }

  /**
   * One series, as the hirer and the officer need to see it: every date with
   * its time, hours, fee and what is still owed, and the series added up.
   */
  async seriesSummary(council: string, id: string) {
    const b = (await this.tenant.query<any>(council, `SELECT id, series_id FROM property.venue_booking WHERE id=$1`, [id]))[0];
    if (!b) throw new NotFoundException('Booking not found');
    if (!b.series_id) return null;
    const rows = await this.tenant.query<any>(council,
      `SELECT id, booking_number AS "bookingNumber", series_number AS "seriesNumber", series_seq AS "seriesSeq", status,
              start_at AS "startAt", end_at AS "endAt", venue_id AS "venueId"
         FROM property.venue_booking WHERE series_id=$1 ORDER BY start_at`, [b.series_id]);
    const occurrences: any[] = [];
    // Dates booked together with other spaces share one invoice, so what is
    // owed is counted once per invoice, not once per date.
    const seenInvoices = new Set<string>();
    for (const r of rows) {
      const live = !['cancelled', 'declined'].includes(r.status);
      const bd = live ? await this.bookingBreakdown(council, r.id) : null;
      const fin: any = live ? await this.bookingFinance(council, r.id).catch(() => null) : null;
      const invKey = [fin?.invoice?.id, fin?.extraInvoice?.id].filter(Boolean).join('|');
      const dup = !!invKey && seenInvoices.has(invKey);
      if (invKey) seenInvoices.add(invKey);
      occurrences.push({ ...r, live, hours: bd ? bd.hours : 0, total: bd ? bd.total : 0, grandTotal: bd ? bd.grandTotal : 0,
        outstanding: fin && !dup ? fin.outstanding : 0, canPay: !!fin?.canTake && !dup, lines: bd ? bd.lines : [] });
    }
    const sum = VenueService.sumSeries(occurrences.filter((o) => o.live), occurrences);
    return { ...sum, seriesId: b.series_id, seriesNumber: rows[0]?.seriesNumber || rows[0]?.bookingNumber || null,
      outstanding: this.round2(occurrences.reduce((t, o) => t + Number(o.outstanding || 0), 0)),
      canPay: occurrences.some((o) => o.canPay) };
  }

  /**
   * MOVE DATES IN A SERIES, ONE AT A TIME OR BY WEEKDAY (crm-2026-11-05d).
   *
   *   { changes: [{ id, date?, start, end }] }   chosen dates, each its own time
   *   { weekday, start, end }                    every live date on that weekday
   *
   * Nothing moves until every new time has been checked: against the venue's
   * other bookings, its closures, and the series' own other dates in their new
   * places. One that would clash refuses the lot, naming the dates, so a
   * series is never left half moved or double booked. Each date is then
   * re-priced by the ordinary edit, so the hours and fees follow the new times.
   */
  async rescheduleSeries(council: string, user: string | null, id: string, dto: any) {
    const anchor = (await this.tenant.query<any>(council, `SELECT id, series_id, venue_id FROM property.venue_booking WHERE id=$1`, [id]))[0];
    if (!anchor) throw new NotFoundException('Booking not found');
    const rows = anchor.series_id
      ? await this.tenant.query<any>(council, `SELECT id, booking_number, start_at, end_at, status, venue_id FROM property.venue_booking WHERE series_id=$1 AND status NOT IN ('cancelled','declined','completed') ORDER BY start_at`, [anchor.series_id])
      : await this.tenant.query<any>(council, `SELECT id, booking_number, start_at, end_at, status, venue_id FROM property.venue_booking WHERE id=$1`, [id]);
    const hm = (v: any) => { const m = String(v || '').match(/^(\d{1,2}):(\d{2})$/); if (!m) return null; const n = Number(m[1]) * 60 + Number(m[2]); return n >= 0 && n <= 1440 ? n : null; };
    const targets: Array<{ row: any; startAt: string; endAt: string }> = [];
    if (Array.isArray(dto?.changes)) {
      for (const ch of dto.changes) {
        const row = rows.find((r: any) => r.id === ch?.id);
        if (!row) throw new BadRequestException('One of those dates is not a live date in this series.');
        const day = /^\d{4}-\d{2}-\d{2}$/.test(String(ch.date || '')) ? String(ch.date) : zParts(row.start_at).ymd;
        const a = hm(ch.start), b = hm(ch.end);
        if (a == null || b == null || b <= a) throw new BadRequestException(`Give ${row.booking_number} a start and a finish time, with the finish after the start.`);
        targets.push({ row, startAt: zInstant(day, a).toISOString(), endAt: zInstant(day, b).toISOString() });
      }
    } else if (dto?.weekday != null) {
      const wd = Number(dto.weekday);
      const a = hm(dto.start), b = hm(dto.end);
      if (!(wd >= 0 && wd <= 6)) throw new BadRequestException('Choose the day of the week to change.');
      if (a == null || b == null || b <= a) throw new BadRequestException('Give a start and a finish time, with the finish after the start.');
      for (const row of rows) {
        const z = zParts(row.start_at);
        if (z.wd !== wd || new Date(row.start_at).getTime() < Date.now()) continue;
        targets.push({ row, startAt: zInstant(z.ymd, a).toISOString(), endAt: zInstant(z.ymd, b).toISOString() });
      }
      if (!targets.length) throw new BadRequestException(`There are no dates still to come on ${zWeekdayName(zAddDays('2026-11-01', wd))}s in this series.`);
    } else throw new BadRequestException('Say which dates to change.');

    // Check everything first.
    const moving = new Set(targets.map((t) => t.row.id));
    const venue = (await this.tenant.query<any>(council, `SELECT * FROM property.venue WHERE id=$1`, [anchor.venue_id]))[0];
    const problems: string[] = [];
    for (const t of targets) {
      const when = `${zShortDate(t.startAt)} (${t.row.booking_number})`;
      const closed = (await this.tenant.query<any>(council, `SELECT reason FROM property.venue_closure WHERE (venue_id IS NULL OR venue_id=$1 OR venue_id=(SELECT parent_id FROM property.venue WHERE id=$1)) AND starts_at < $3 AND ends_at > $2 LIMIT 1`, [t.row.venue_id, t.startAt, t.endAt]))[0];
      if (closed) { problems.push(`${when}: the venue is closed then (${closed.reason})`); continue; }
      const clash = (await this.conflicts(council, t.row.venue_id, t.startAt, t.endAt, t.row.id) as any[]).find((c) => !moving.has(c.id));
      if (clash) { problems.push(`${when}: clashes with ${this.clashRef(clash, t.row.venue_id)}`); continue; }
      const sibling = targets.find((o) => o !== t && o.row.venue_id === t.row.venue_id && new Date(o.startAt) < new Date(t.endAt) && new Date(o.endAt) > new Date(t.startAt));
      if (sibling) problems.push(`${when}: overlaps ${sibling.row.booking_number} in its new time`);
    }
    if (problems.length) throw new BadRequestException(`Nothing was changed, because ${problems.length === 1 ? 'one date' : `${problems.length} dates`} would clash. ${problems.join('; ')}.`);
    void venue;

    // Then move them. A date moving into a time a sibling is about to leave can
    // only go once the sibling has gone, so it is retried after the others.
    let pending = targets.slice(); const failed: string[] = [];
    for (let pass = 0; pass < 3 && pending.length; pass++) {
      const next: typeof pending = [];
      for (const t of pending) {
        try {
          await this.updateBooking(council, user, { id: t.row.id, startAt: t.startAt, endAt: t.endAt, overrideHours: dto.overrideHours === true, overrideReason: dto.overrideReason });
          await this.logBookingEvent(council, user, t.row.id, 'Moved within the series', `${zShortDate(t.startAt)} ${zParts(t.startAt).hh.toString().padStart(2, '0')}:${zParts(t.startAt).mi.toString().padStart(2, '0')}`);
        } catch (e: any) {
          if (pass < 2 && /clash/i.test(String(e?.message))) next.push(t);
          else failed.push(`${t.row.booking_number}: ${e?.message || e}`);
        }
      }
      pending = next;
    }
    return { moved: targets.length - failed.length - pending.length, failed, series: await this.seriesSummary(council, id) };
  }

  /**
   * Pay every date in a series at once (crm-2026-11-05d). The card is charged
   * ONCE, for everything still owed across the series, and the money is then
   * receipted against each date's own invoice, so each date still shows as
   * paid on its own. A decline takes nothing from any of them.
   */
  async takeSeriesPayment(council: string, user: string | null, id: string, dto: any = {}) {
    const sum = await this.seriesSummary(council, id);
    if (!sum) return this.takeBookingPayment(council, user, id, dto);
    const owing = (sum.occurrences as any[]).filter((o) => o.canPay && Number(o.outstanding) > 0.005);
    if (!owing.length) throw new BadRequestException('There is nothing to pay on this series right now.');
    const method = dto.method || 'card';
    const total = this.round2(owing.reduce((t, o) => t + Number(o.outstanding), 0));
    const pct = method === 'card' ? Number((await this.getSettings(council)).cardSurchargePct || 0) : 0;
    const surchargeTotal = pct > 0 ? this.round2(total * pct / 100) : 0;
    let gw: any = null;
    if (method === 'card' && (dto.cardNumber || dto.hosted === true || dto.hostedReference)) {
      const first = owing[0];
      gw = await this.gateway.authoriseCard(council, {
        gatewayCode: dto.gateway || dto.gatewayCode || undefined,
        amount: this.round2(total + surchargeTotal),
        cardNumber: dto.cardNumber, ...hostedFrom(dto), cvn: dto.cvn || dto.cardCvn,
        expiryMonth: dto.expiryMonth, expiryYear: dto.expiryYear,
        cardHolder: dto.cardHolder || null,
        crn: sum.seriesNumber || first.bookingNumber, reference: sum.seriesNumber || first.bookingNumber,
      });
      if (!gw.approved) {
        await this.takeBookingPayment(council, user, first.id, { ...dto, amount: total, preAuthorised: gw, status: 'declined' }).catch(() => undefined);
        throw new BadRequestException(gw.responseText || 'The card was declined.');
      }
    }
    // The surcharge is spread over the dates in proportion, with any rounding
    // left on the last so the parts add up to what the card was charged.
    let spread = 0;
    const results: any[] = [];
    for (let i = 0; i < owing.length; i++) {
      const o = owing[i];
      const part = i === owing.length - 1 ? this.round2(surchargeTotal - spread) : this.round2(surchargeTotal * Number(o.outstanding) / total);
      spread = this.round2(spread + part);
      const { cardNumber: _c, cvn: _v, cardCvn: _v2, hosted: _h, hostedReference: _hr, ...rest } = dto;
      results.push(await this.takeBookingPayment(council, user, o.id, {
        ...rest, method, amount: Number(o.outstanding), surchargeAmount: part,
        preAuthorised: gw, quiet: true,
      }));
    }
    const booking = await this.getBooking(council, id);
    const paid = this.money(this.round2(total + surchargeTotal));
    await this.notifyHirer(council, booking, `payment of ${paid} received`,
      `We have received ${paid} for ${owing.length} dates of your series ${sum.seriesNumber || booking.bookingNumber} at ${booking.venue || 'the venue'}.`,
      { key: 'venue_booking.payment_received', merge: { amount: paid, balance: this.money(0), receipt: '' } });
    return { paid: owing.length, total, surcharge: surchargeTotal, charged: this.round2(total + surchargeTotal), payments: results.map((r) => r.payment), series: await this.seriesSummary(council, id), booking };
  }

  /** The itemised breakdown for an existing booking, recomputed from its stored
   *  inputs (used by the staff booking drawer so it shows the same banded lines
   *  the resident saw). */
  async bookingBreakdown(council: string, id: string) {
    const b = (await this.tenant.query<any>(council, `SELECT * FROM property.venue_booking WHERE id=$1`, [id]))[0];
    if (!b) throw new NotFoundException('Booking not found');
    const venue = (await this.tenant.query<any>(council, `SELECT * FROM property.venue WHERE id=$1`, [b.venue_id]))[0];
    if (!venue) throw new NotFoundException('Venue not found');
    return this.computeFeeBreakdown(council, venue, {
      rateBasis: b.rate_basis, startAt: b.start_at, endAt: b.end_at, feeCategoryId: b.fee_category_id,
      applicationFeePaid: b.application_fee_paid, insuranceMeets: b.insurance_meets, excludeOneOffFees: b.exclude_one_off,
      concessionPct: b.concession_pct, hireFeeOverride: b.fee_override, discountReason: b.discount_reason, bookingId: b.id,
    });
  }

  /** Everything needed to render a "Booking Confirmed" document (the iConcierge
   *  confirmation PDF): hirer + debtor, reference, venue, times, the itemised fee
   *  table (plus any card surcharge that was charged), and the payment state. */
  async bookingConfirmation(council: string, id: string) {
    const booking = await this.getBooking(council, id);
    const bd = await this.bookingBreakdown(council, id);
    const finance = await this.bookingFinance(council, id);
    const debtor = booking.customerId
      ? (await this.tenant.query<any>(council, `SELECT debtor_number AS "debtorNumber" FROM property.ar_debtor WHERE customer_id=$1 LIMIT 1`, [booking.customerId]))[0]
      : null;
    // Fold any card surcharge that was actually charged into the displayed lines.
    const payments: any[] = finance.payments || [];
    const surcharge = this.round2(payments.reduce((s, p) => s + (Number(p.surchargeAmount) || 0), 0));
    const lines = [...bd.lines];
    if (surcharge > 0) {
      const s = await this.getSettings(council);
      lines.splice(lines.findIndex((l: any) => l.label === 'Bond') === -1 ? lines.length : lines.findIndex((l: any) => l.label === 'Bond'), 0,
        { label: `Credit Card Surcharge (${Number(s.cardSurchargePct)}%)`, qty: 1, amount: surcharge, gst: 0, gstApplies: false });
    }
    const grandTotal = this.round2(bd.grandTotal + surcharge);
    return {
      booking, venue: booking.venue, customer: booking.customer, debtorNumber: debtor?.debtorNumber || null,
      reference: booking.bookingNumber, startAt: booking.startAt, endAt: booking.endAt,
      feeCategoryName: booking.feeCategoryName || null, lines, surcharge, grandTotal,
      totalGst: this.round2(bd.totalGst), invoice: finance.invoice, payments, status: booking.status,
    };
  }

  /** Format a number as AUD currency (for embedded fee-line notes). */
  private money(n: number) { return '$' + Number(n).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }

  // ---- fee categories (named hire tiers) -----------------------------------
  async listFeeCategories(council: string, opts: { activeOnly?: boolean } = {}) {
    const rows = await this.tenant.query<any>(council,
      `SELECT id, code, name, hourly_rate AS "hourlyRate", supervision_rate AS "supervisionRate",
              after_hours_rate AS "afterHoursRate", after_hours_supervision_rate AS "afterHoursSupervisionRate",
              application_fee AS "applicationFee", insurance_fee AS "insuranceFee",
              hire_fee_id AS "hireFeeId", after_hours_fee_id AS "afterHoursFeeId", supervision_fee_id AS "supervisionFeeId",
              after_hours_supervision_fee_id AS "afterHoursSupervisionFeeId", application_fee_id AS "applicationFeeId", insurance_fee_id AS "insuranceFeeId",
              taxable, sort_order AS "sortOrder", is_active AS "isActive"
         FROM property.venue_fee_category ${opts.activeOnly ? 'WHERE is_active' : ''} ORDER BY sort_order, name`);
    // Attach the effective (fee-schedule-resolved) rate for each linked item so the
    // admin + booking form can show the live adopted amount.
    const allIds = rows.flatMap((r) => [r.hireFeeId, r.afterHoursFeeId, r.supervisionFeeId, r.afterHoursSupervisionFeeId, r.applicationFeeId, r.insuranceFeeId]);
    const feeMap = await this.resolveFeeAmounts(council, allIds);
    const eff = (id: string | null, manual: any) => { const m = id ? feeMap[id] : null; return (m && m.amount != null) ? m.amount : (Number(manual) || 0); };
    for (const r of rows) {
      r.effHourlyRate = eff(r.hireFeeId, r.hourlyRate);
      r.effAfterHoursRate = eff(r.afterHoursFeeId, r.afterHoursRate);
      r.effSupervisionRate = eff(r.supervisionFeeId, r.supervisionRate);
      r.effAfterHoursSupervisionRate = eff(r.afterHoursSupervisionFeeId, r.afterHoursSupervisionRate);
      r.effApplicationFee = eff(r.applicationFeeId, r.applicationFee);
      r.effInsuranceFee = eff(r.insuranceFeeId, r.insuranceFee);
    }
    return rows;
  }

  async saveFeeCategory(council: string, user: string | null, dto: any) {
    if (!dto.name) throw new BadRequestException('A fee category needs a name');
    const num = (v: any) => this.round2(v == null || v === '' ? 0 : Number(v));
    const fid = (v: any) => v || null;
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        await c.query(`UPDATE property.venue_fee_category SET name=$2, hourly_rate=$3, supervision_rate=$4, taxable=$5, sort_order=$6, is_active=$7,
              after_hours_rate=$8, after_hours_supervision_rate=$9, application_fee=$10, insurance_fee=$11,
              hire_fee_id=$12, after_hours_fee_id=$13, supervision_fee_id=$14, after_hours_supervision_fee_id=$15, application_fee_id=$16, insurance_fee_id=$17, updated_at=now() WHERE id=$1`,
          [dto.id, dto.name, num(dto.hourlyRate), num(dto.supervisionRate), dto.taxable !== false, Number(dto.sortOrder) || 100, dto.isActive !== false,
           num(dto.afterHoursRate), num(dto.afterHoursSupervisionRate), num(dto.applicationFee), num(dto.insuranceFee),
           fid(dto.hireFeeId), fid(dto.afterHoursFeeId), fid(dto.supervisionFeeId), fid(dto.afterHoursSupervisionFeeId), fid(dto.applicationFeeId), fid(dto.insuranceFeeId)]);
        return { id: dto.id };
      }
      const code = dto.code || `FC_${this.slug(dto.name)}_${(await c.query(`SELECT count(*)::int AS n FROM property.venue_fee_category`)).rows[0].n + 1}`;
      const r = await c.query(`INSERT INTO property.venue_fee_category (code, name, hourly_rate, supervision_rate, taxable, sort_order, after_hours_rate, after_hours_supervision_rate, application_fee, insurance_fee,
             hire_fee_id, after_hours_fee_id, supervision_fee_id, after_hours_supervision_fee_id, application_fee_id, insurance_fee_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
        [code, dto.name, num(dto.hourlyRate), num(dto.supervisionRate), dto.taxable !== false, Number(dto.sortOrder) || 100,
         num(dto.afterHoursRate), num(dto.afterHoursSupervisionRate), num(dto.applicationFee), num(dto.insuranceFee),
         fid(dto.hireFeeId), fid(dto.afterHoursFeeId), fid(dto.supervisionFeeId), fid(dto.afterHoursSupervisionFeeId), fid(dto.applicationFeeId), fid(dto.insuranceFeeId)]);
      return { id: r.rows[0].id };
    });
  }

  // ---- council settings + tentative-hold policy ----------------------------
  async getSettings(council: string) {
    const s = (await this.tenant.query<any>(council,
      `SELECT tentative_enabled AS "tentativeEnabled", tentative_hold_hours AS "tentativeHoldHours",
              tentative_customer_enabled AS "tentativeCustomerEnabled",
              business_start_hour AS "businessStartHour", business_end_hour AS "businessEndHour",
              card_surcharge_pct AS "cardSurchargePct", cancellation_fee_pct AS "cancellationFeePct",
              bookings_require_approval AS "bookingsRequireApproval"
         FROM property.venue_settings WHERE id=1`))[0];
    return s || { tentativeEnabled: true, tentativeHoldHours: 48, tentativeCustomerEnabled: true, businessStartHour: 8, businessEndHour: 18, cardSurchargePct: 0.7, cancellationFeePct: 0, bookingsRequireApproval: false };
  }

  async saveSettings(council: string, user: string | null, dto: any) {
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `UPDATE property.venue_settings
            SET tentative_enabled = COALESCE($1, tentative_enabled),
                tentative_hold_hours = COALESCE($2, tentative_hold_hours),
                tentative_customer_enabled = COALESCE($3, tentative_customer_enabled),
                business_start_hour = COALESCE($4, business_start_hour),
                business_end_hour = COALESCE($5, business_end_hour),
                card_surcharge_pct = COALESCE($6, card_surcharge_pct),
                cancellation_fee_pct = COALESCE($7, cancellation_fee_pct),
                bookings_require_approval = COALESCE($8, bookings_require_approval),
                updated_at = now()
          WHERE id=1`,
        [dto.tentativeEnabled != null ? !!dto.tentativeEnabled : null,
         dto.tentativeHoldHours != null && dto.tentativeHoldHours !== '' ? Number(dto.tentativeHoldHours) : null,
         dto.tentativeCustomerEnabled != null ? !!dto.tentativeCustomerEnabled : null,
         dto.businessStartHour != null && dto.businessStartHour !== '' ? Number(dto.businessStartHour) : null,
         dto.businessEndHour != null && dto.businessEndHour !== '' ? Number(dto.businessEndHour) : null,
         dto.cardSurchargePct != null && dto.cardSurchargePct !== '' ? Number(dto.cardSurchargePct) : null,
         dto.cancellationFeePct != null && dto.cancellationFeePct !== '' ? Number(dto.cancellationFeePct) : null,
         dto.bookingsRequireApproval != null ? !!dto.bookingsRequireApproval : null]);
    });
    // Read after the transaction commits (a separate connection would otherwise see stale data).
    return this.getSettings(council);
  }

  /** Effective tentative rule for a venue: the venue's own override, else the
   *  council-wide default. `forCustomer` also requires customer self-service on. */
  /* =========================================================================
   *  DOES THIS VENUE'S HIRE HAVE TO BE APPROVED BEFORE IT CAN BE PAID FOR?
   *
   *  TWO PROCESSES, and a council runs whichever suits it:
   *
   *    PAY NOW (the shipped default, `bookings_require_approval` false). A
   *    resident books the hall and pays for it in one sitting. The booking is
   *    approved on the spot, which is what raises the hire-fee invoice, and the
   *    card follows immediately. No officer is in the middle of it.
   *
   *    APPROVE FIRST (`bookings_require_approval` true). The booking is lodged
   *    as a request and waits. No invoice is raised, so there is nothing to pay
   *    and nothing to refund if it is declined, and the resident is told that in
   *    those words rather than shown a screen with the Pay button missing. The
   *    approval notification is what brings them back to pay.
   *
   *  The shape is the one tentative holds already use: a council-wide setting,
   *  and a NULLABLE column on the venue meaning "inherit it". So a council that
   *  is pay-now everywhere sets nothing, and a council with one hall that its
   *  committee must approve ticks that hall.
   *
   *  ONE method answers it, and every caller asks this rather than reading
   *  either column. The reason is the defect this replaces: `requires_approval`
   *  has existed since migration 0113 and the resident booking path simply did
   *  not consult it, approving every booking regardless, so a council that
   *  ticked the box got pay-now anyway and had no way to tell.
   * =======================================================================*/
  /**
   * The rule itself, as one expression: the venue's override when it has one,
   * otherwise the council's default.
   *
   * Static and parameterised so that a list of sixty halls can resolve all sixty
   * from one settings read without a second copy of the rule being written
   * inline at the call site. `approvalPolicy` below is the same rule with the
   * two values fetched; the read paths in portal.service use this one.
   */
  static resolveApproval(venueValue: boolean | null | undefined, councilDefault: boolean): boolean {
    return venueValue == null ? !!councilDefault : !!venueValue;
  }

  /**
   * What a venue save means to store in the override column.
   *
   * null and undefined both mean "inherit the council default" and are stored as
   * NULL. Anything else is an explicit override. This used to read
   * `dto.requiresApproval !== false`, which turned every absent value into TRUE
   * — so a caller that did not mention approval at all set the venue to require
   * it, and the three-way control could never store "inherit".
   */
  static approvalOverride(v: any): boolean | null {
    if (v === null || v === undefined || v === '') return null;
    return !!v;
  }

  async approvalPolicy(council: string, venueId: string | null, ctx: { feeCategoryId?: string | null; eventType?: string | null; attendees?: any } = {}): Promise<{ requiresApproval: boolean; source: 'venue' | 'council' | 'rule'; rule?: string }> {
    /* DIRECT CONFIRMATION (M18 BR-17): a rule naming the venue, the hirer type,
       the kind of event and the most people under which a booking is
       confirmed without an officer. Every condition a rule names must hold;
       a number of people the hirer did not give never meets a limit. */
    const rules = await this.tenant.query<any>(council,
      `SELECT * FROM property.venue_approval_rule WHERE is_active AND confirm_directly AND (venue_id IS NULL OR venue_id=$1) AND (fee_category_id IS NULL OR fee_category_id=$2)
        ORDER BY (venue_id IS NULL), (fee_category_id IS NULL), created_at`, [venueId, ctx.feeCategoryId || null]).catch(() => [] as any[]);
    const people = ctx.attendees == null || ctx.attendees === '' ? null : Number(ctx.attendees);
    const hit = rules.find((r: any) => (!r.event_type || String(r.event_type).toLowerCase() === String(ctx.eventType || '').toLowerCase())
      && (r.max_attendees == null || (people != null && people <= Number(r.max_attendees))));
    if (hit) return { requiresApproval: false, source: 'rule', rule: hit.note || 'Direct confirmation rule' };
    const s = await this.getSettings(council);
    const v = venueId ? (await this.tenant.query<any>(council,
      `SELECT requires_approval AS ra FROM property.venue WHERE id=$1`, [venueId]))[0] : null;
    return {
      requiresApproval: VenueService.resolveApproval(v?.ra, !!s.bookingsRequireApproval),
      source: v && v.ra != null ? 'venue' : 'council',
    };
  }

  async tentativePolicy(council: string, venueId: string, forCustomer = false) {
    const s = await this.getSettings(council);
    const v = venueId ? (await this.tenant.query<any>(council,
      `SELECT tentative_enabled AS te, tentative_hold_hours AS th FROM property.venue WHERE id=$1`, [venueId]))[0] : null;
    const enabled = (v && v.te != null ? !!v.te : !!s.tentativeEnabled) && (!forCustomer || !!s.tentativeCustomerEnabled);
    const holdHours = v && v.th != null ? Number(v.th) : Number(s.tentativeHoldHours);
    return { enabled, holdHours, source: v && (v.te != null || v.th != null) ? 'venue' : 'council' };
  }

  /** Lapse tentative holds whose time is up (housekeeping; also a schedulable sweep). */
  async expireHolds(council: string, user: string | null = null) {
    const lapsedIds = await this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.venue_booking SET status='lapsed' WHERE status='tentative' AND hold_expires_at IS NOT NULL AND hold_expires_at <= now() RETURNING id`);
      return r.rows.map((x: any) => x.id);
    });
    for (const bid of lapsedIds) await this.logBookingEvent(council, user, bid, 'Hold lapsed', 'Tentative hold expired');
    return { lapsed: lapsedIds.length };
  }

  /** "Pay within 2 hours to confirm": cancel approved-but-unpaid bookings whose
   *  pay-by deadline has passed and release the slot (also refunds the held bond,
   *  though normally nothing has been taken yet). Housekeeping / schedulable sweep. */
  async expirePendingPayments(council: string, user: string | null = null) {
    const due = await this.tenant.query<any>(council,
      `SELECT b.id FROM property.venue_booking b
        WHERE b.payment_option='within_2h' AND b.pay_by IS NOT NULL AND b.pay_by <= now()
          AND b.status IN ('requested','approved')
          AND (b.fee_invoice_id IS NULL OR EXISTS (
                SELECT 1 FROM property.ar_invoice i WHERE i.id=b.fee_invoice_id AND i.balance >= i.total - 0.005))`);
    let cancelled = 0;
    for (const row of due) {
      try { await this.cancel(council, user, row.id, { reason: 'Payment not received within 2 hours — hold lapsed' }); cancelled++; }
      catch { /* already settled/cancelled by a racing call — ignore */ }
    }
    return { cancelled };
  }

  /** Confirm a tentative hold → it becomes a firm request (then follows the
   *  normal approve → confirm → complete workflow). */
  /** Append an entry to a booking's activity/history trail. Resilient: an audit
   *  hiccup must never fail the booking action it is recording. */
  async logBookingEvent(council: string, user: string | null, bookingId: string, eventType: string, detail?: string | null) {
    try {
      await this.tenant.withUser(council, user, async (c) => {
        const me = user ? (await c.query(`SELECT display_name FROM platform.app_user WHERE id=$1`, [user])).rows[0] : null;
        await c.query(
          `INSERT INTO property.venue_booking_event (booking_id, event_type, detail, actor_user_id, actor_name)
           VALUES ($1,$2,$3,$4,$5)`,
          [bookingId, eventType, detail ? String(detail).slice(0, 2000) : null, user, me?.display_name || null]);
      });
    } catch { /* audit logging is best-effort */ }
  }

  /** The activity/history timeline for a booking (newest first). */
  async bookingHistory(council: string, id: string) {
    return this.tenant.query<any>(council,
      `SELECT id, event_type AS "eventType", detail, actor_name AS "actor", created_at AS "at"
         FROM property.venue_booking_event WHERE booking_id=$1 ORDER BY created_at DESC, id DESC`, [id]);
  }

  async confirmHold(council: string, user: string | null, id: string) {
    const b = (await this.tenant.query<any>(council, `SELECT * FROM property.venue_booking WHERE id=$1`, [id]))[0];
    if (!b) throw new NotFoundException('Booking not found');
    if (b.status !== 'tentative') throw new BadRequestException('Only a tentative hold can be confirmed.');
    if (b.hold_expires_at && new Date(b.hold_expires_at).getTime() <= Date.now()) throw new BadRequestException('This hold has already lapsed — please make a fresh booking.');
    // Make sure the slot is still free against firm bookings + other live holds —
    // in the same transaction as the update, so nothing can take the slot between
    // the check and the hold becoming firm.
    await this.withSlotGuard(council, user,
      { venueId: b.venue_id, startAt: b.start_at, endAt: b.end_at, excludeId: id,
        message: (ref) => `That time now clashes with ${ref} — the hold can't be confirmed.` },
      async (c) => {
        await c.query(`UPDATE property.venue_booking SET status='requested', hold_expires_at=NULL WHERE id=$1`, [id]);
      });
    await this.logBookingEvent(council, user, id, 'Hold confirmed', 'Tentative hold confirmed to a request');
    return this.getBooking(council, id);
  }

  // ---- bookings calendar (resource timeline across all spaces) --------------
  /** Everything the calendar needs: the bookable spaces (optionally filtered),
   *  their operating hours (for availability shading) and every live booking in
   *  the window. Expired holds are lapsed first so the picture is accurate. */
  async calendar(council: string, opts: { from?: string; to?: string; facilityType?: string; masterId?: string; venueId?: string } = {}) {
    await this.expireHolds(council);
    const from = opts.from || new Date().toISOString().slice(0, 10);
    const to = opts.to || from;
    const vWhere: string[] = [`v.is_active`]; const vParams: any[] = [];
    // Only bookable spaces appear as rows (a master isn't itself bookable).
    vWhere.push(`COALESCE(v.is_bookable, true)`);
    if (opts.facilityType) { vParams.push(opts.facilityType); vWhere.push(`v.facility_type = $${vParams.length}`); }
    if (opts.masterId) { vParams.push(opts.masterId); vWhere.push(`(v.id = $${vParams.length} OR v.parent_id = $${vParams.length})`); }
    if (opts.venueId) { vParams.push(opts.venueId); vWhere.push(`v.id = $${vParams.length}`); }
    const venues = await this.tenant.query<any>(council,
      `SELECT v.id, v.name, v.facility_type AS "facilityType", v.category, v.capacity, v.parent_id AS "parentId",
              p.name AS "masterName"
         FROM property.venue v LEFT JOIN property.venue p ON p.id=v.parent_id
        WHERE ${vWhere.join(' AND ')}
        ORDER BY COALESCE(p.sort_order, v.sort_order), p.name NULLS FIRST, v.sort_order, v.name`, vParams);
    if (!venues.length) return { from, to, tz: VenueService.TZ, venues: [] };
    const ids = venues.map((v) => v.id);
    const hours = await this.tenant.query<any>(council,
      `SELECT venue_id AS "venueId", day_of_week AS "dayOfWeek", open_time AS "openTime", close_time AS "closeTime", is_closed AS "isClosed"
         FROM property.venue_hours WHERE venue_id = ANY($1::uuid[])`, [ids]);
    const bookings = await this.tenant.query<any>(council,
      `SELECT b.id, b.venue_id AS "venueId", b.booking_number AS "bookingNumber", b.event_name AS "eventName",
              b.status, b.start_at AS "startAt", b.end_at AS "endAt", b.hold_expires_at AS "holdExpiresAt",
              b.event_type AS "eventType", cu.full_name AS "customer",
              /* NOT PAID YET, so the calendar can draw it as tentative: a booking
                 with something to pay and either no invoice raised yet or an
                 invoice with a balance. A booking brought across from the old
                 system as paid, or one that costs nothing, is not tentative. */
              (COALESCE(b.legacy_paid, 0) <= 0 AND (
                 (fi.id IS NULL AND COALESCE(b.hire_fee,0) + COALESCE(b.application_fee_amount,0) + COALESCE(b.insurance_fee_amount,0)
                    + COALESCE(b.supervision_fee_amount,0) + COALESCE(b.bond_amount,0) > 0.005)
                 OR (fi.id IS NOT NULL AND fi.status <> 'cancelled' AND fi.balance > 0.005)
                 OR (xi.id IS NOT NULL AND xi.status <> 'cancelled' AND xi.balance > 0.005))) AS "unpaid"
         FROM property.venue_booking b LEFT JOIN property.customer cu ON cu.id=b.customer_id
         LEFT JOIN property.ar_invoice fi ON fi.id=b.fee_invoice_id
         LEFT JOIN property.ar_invoice xi ON xi.id=b.extra_invoice_id
        WHERE b.venue_id = ANY($1::uuid[])
          AND b.status IN ('tentative','requested','approved','confirmed','completed')
          AND b.start_at < $3::timestamptz AND b.end_at > $2::timestamptz
        ORDER BY b.start_at`, [ids, from, to]);
    const byVenue = new Map<string, any>();
    for (const v of venues) byVenue.set(v.id, { ...v, hours: [], bookings: [] });
    for (const h of hours) byVenue.get(h.venueId)?.hours.push(h);
    for (const b of bookings) byVenue.get(b.venueId)?.bookings.push(b);
    return { from, to, tz: VenueService.TZ, venues: Array.from(byVenue.values()) };
  }

  private quote(venue: any, rates: any, basis: string, startAt: string, endAt: string, bondOverride?: number) {
    const hours = (new Date(endAt).getTime() - new Date(startAt).getTime()) / 3600000;
    let fee = 0; let taxable = rates.hourly.taxable;
    if (basis === 'daily') { const days = Math.max(1, Math.ceil(hours / 24)); fee = days * rates.daily.rate; taxable = rates.daily.taxable; }
    else if (basis === 'session') { fee = rates.session.rate; taxable = rates.session.taxable; }
    else { fee = Math.max(Number(venue.min_hours || 1), hours) * rates.hourly.rate; taxable = rates.hourly.taxable; }
    const bond = bondOverride != null ? Number(bondOverride) : rates.bond.rate;
    return { hours: this.round2(hours), hireFee: this.round2(fee), bondAmount: this.round2(bond), feeTaxable: taxable, pricedFromFees: (rates.hourly.fromFee || rates.daily.fromFee || rates.session.fromFee) };
  }

  /** Local weekday (0=Sun..6=Sat) + hour for a moment, in the council timezone. */
  private localParts(d: Date) {
    const z = zParts(d, VenueService.TZ);
    return { wd: z.wd, hh: z.hh, mi: z.mi };
  }

  /** Price a booking from the configurable fee framework's day/time components
   *  (Weekday / Saturday / Sunday × business/after hours), resolved per venue+FY
   *  with master inheritance. Returns null if the venue has no framework day-rates. */
  private async frameworkHire(council: string, venueId: string, startAt: string, endAt: string, fyId?: string) {
    const sched = await this.venueFeeSchedule(council, venueId, fyId);
    const comps: any[] = sched.sections.flatMap((s: any) => s.components);
    const byCode = (code: string) => comps.find((c) => c.code === code);
    const wk = byCode('HIRE_WEEKDAY'), sat = byCode('HIRE_SATURDAY'), sun = byCode('HIRE_SUNDAY');
    const dayComps: any = { 0: sun, 6: sat };   // else weekday
    const hasDay = [wk, sat, sun].some((c) => c && (c.amount != null || c.amountAfter != null));
    if (!hasDay) return null;
    const start = new Date(startAt).getTime(), end = new Date(endAt).getTime();
    if (!(end > start)) return null;
    const stepMin = 15; let fee = 0;
    for (let t = start; t < end; t += stepMin * 60000) {
      const { wd, hh } = this.localParts(new Date(t));
      const comp = dayComps[wd] || wk;
      if (!comp) continue;
      const business = hh >= VenueService.BUS_START && hh < VenueService.BUS_END;
      let rate = business ? comp.amount : comp.amountAfter;
      if (rate == null) rate = comp.amount != null ? comp.amount : comp.amountAfter;   // fall back to whichever is set
      fee += (Number(rate) || 0) * (stepMin / 60);
    }
    const bondComp = byCode('HIRE_BOND');
    return { hireFee: this.round2(fee), bondAmount: bondComp && bondComp.amount != null ? Number(bondComp.amount) : null, feeTaxable: true };
  }

  /** The definitive booking quote: framework day/time pricing when configured,
   *  otherwise the venue's hourly/daily/session rate. */
  async computeQuote(council: string, venue: any, basis: string, startAt: string, endAt: string, bondOverride?: number) {
    const rates = await this.effectiveRates(council, venue);
    const base = this.quote(venue, rates, basis, startAt, endAt, bondOverride);
    const fw = await this.frameworkHire(council, venue.id, startAt, endAt);
    if (fw) {
      const bond = bondOverride != null ? Number(bondOverride) : (fw.bondAmount != null ? fw.bondAmount : base.bondAmount);
      return { hours: base.hours, hireFee: fw.hireFee, bondAmount: this.round2(bond), feeTaxable: fw.feeTaxable, pricedFromFees: true, pricedFrom: 'framework' };
    }
    return { ...base, pricedFrom: 'rates' };
  }

  async quoteBooking(council: string, dto: { venueId: string; rateBasis?: string; startAt: string; endAt: string; bondAmount?: number }) {
    const venue = (await this.tenant.query<any>(council, `SELECT * FROM property.venue WHERE id=$1`, [dto.venueId]))[0];
    if (!venue) throw new NotFoundException('Venue not found');
    return this.computeQuote(council, venue, dto.rateBasis || 'hourly', dto.startAt, dto.endAt, dto.bondAmount);
  }

  // ---- bookings -------------------------------------------------------------
  /**
   * One predicate for the booking register and the count beside it.
   *
   * Shared rather than copied because the two must never be able to disagree
   * about what they are describing: a heading that counts a slightly different
   * set from the rows underneath it is a second bug, and a quieter one, because
   * nothing on the screen looks wrong.
   *
   * `customerId` matters here beyond tidiness. The resident app reaches this same
   * list through portal.service, always scoped to the signed-in resident's own
   * customer_id, so any count built on this predicate is scoped exactly as
   * tightly as the rows it counts and cannot become a number that admits a
   * booking the caller is not allowed to read.
   */
  private bookingsWhere(opts: { status?: string; venueId?: string; customerId?: string; scope?: string; from?: string; to?: string }) {
    const params: any[] = []; const where: string[] = [];
    if (opts.status) { params.push(opts.status); where.push(`b.status=$${params.length}`); }
    if (opts.scope === 'open') where.push(`b.status IN ('requested','approved','confirmed')`);
    if (opts.venueId) { params.push(opts.venueId); where.push(`b.venue_id=$${params.length}`); }
    if (opts.customerId) { params.push(opts.customerId); where.push(`b.customer_id=$${params.length}`); }
    if (opts.from) { params.push(opts.from); where.push(`b.start_at >= $${params.length}`); }
    if (opts.to) { params.push(opts.to); where.push(`b.start_at <= $${params.length}`); }
    return { wsql: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
  }

  /**
   * How many hire bookings the filters really match, and the hire income across
   * all of them, against the 500 the register shows.
   *
   * A community hall that is booked most evenings and both days of the weekend
   * carries around 400 bookings a year on its own, so a council with a dozen
   * halls, sportsgrounds and meeting rooms passes 500 in the first few months
   * and never comes back under it. The register is ordered by start date
   * descending, which made the cap worse than a random cut: it kept the most
   * distant FUTURE bookings and dropped everything behind them, so an officer
   * looking for last Saturday's booking to settle a bond dispute was shown a
   * register of next year's and told the booking did not exist.
   *
   * The fee total is summed in the database across the whole filtered set for the
   * same reason it is in AP and AR. Hire income read off a screen that silently
   * added up 500 of 1,400 bookings is not a rough figure, it is a wrong one, and
   * it goes into a report about whether the halls pay for themselves.
   */
  async bookingsCount(council: string, opts: { status?: string; venueId?: string; customerId?: string; scope?: string; from?: string; to?: string } = {}): Promise<RegisterCount & { totalFees: number }> {
    const { wsql, params } = this.bookingsWhere(opts);
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n,
              COALESCE(sum(COALESCE(b.hire_fee,0) + COALESCE(b.supervision_fee_amount,0) + COALESCE(b.application_fee_amount,0) + COALESCE(b.insurance_fee_amount,0) - COALESCE(b.discount_amount,0)),0) AS fees
         FROM property.venue_booking b
        ${wsql}`, params);
    return { total: Number(r?.n || 0), cap: BOOKINGS_CAP, totalFees: this.round2(Number(r?.fees || 0)) };
  }

  async listBookings(council: string, opts: { status?: string; venueId?: string; customerId?: string; scope?: string; from?: string; to?: string } = {}) {
    const { wsql, params } = this.bookingsWhere(opts);
    return this.tenant.query(council,
      `SELECT b.id, b.booking_number AS "bookingNumber", b.status, b.event_name AS "eventName",
              b.start_at AS "startAt", b.end_at AS "endAt", b.attendees, b.rate_basis AS "rateBasis",
              b.hire_fee AS "hireFee", b.bond_amount AS "bondAmount", b.bond_status AS "bondStatus",
              b.fee_invoice_id AS "feeInvoiceId", b.hold_expires_at AS "holdExpiresAt", b.series_id AS "seriesId",
              (b.series_id IS NOT NULL) AS "recurring", b.series_seq AS "seriesSeq", b.series_number AS "seriesNumber", b.fee_category_name AS "feeCategoryName",
              (COALESCE(b.hire_fee,0) + COALESCE(b.supervision_fee_amount,0) + COALESCE(b.application_fee_amount,0) + COALESCE(b.insurance_fee_amount,0) - COALESCE(b.discount_amount,0)) AS "total",
              v.name AS "venue", v.id AS "venueId",
              cu.full_name AS "customer", cu.id AS "customerId", b.created_at AS "createdAt"
         FROM property.venue_booking b
         LEFT JOIN property.venue v ON v.id=b.venue_id
         LEFT JOIN property.customer cu ON cu.id=b.customer_id
        ${wsql}
        ORDER BY (b.end_at < now()) ASC, CASE WHEN b.end_at >= now() THEN b.start_at END ASC, b.start_at DESC LIMIT ${BOOKINGS_CAP}`, params);
    /* The next booking first (13 November testing, both apps): bookings still to
       come run from the soonest to the furthest away, and past bookings follow,
       most recent first. Furthest-in-the-future first put next week's hire below
       a page of bookings for next year. */
  }

  /**
   * One booking, with everything the staff drawer and the resident app read.
   *
   * The column list is written out rather than `b.*` for one reason: the table
   * carries the hirer's public-liability certificate in `insurance_doc bytea`.
   * `b.*` pulled that document out of the database, through Node and into the
   * JSON response on EVERY booking-detail fetch — for a 5 MB PDF that is 5 MB
   * read, ~6.7 MB base64-encoded and buffered, on a request that only ever wanted
   * to know whether a certificate exists. Nothing reads the bytes here (there is
   * no download endpoint for them yet), so the file name, its content type and a
   * `hasInsuranceDoc` flag are all the UI needs. Every other column is listed so
   * the response shape is otherwise byte-for-byte what `b.*` returned.
   */
  async getBooking(council: string, id: string) {
    const b = (await this.tenant.query<any>(council,
      `SELECT b.id, b.booking_number, b.venue_id, b.customer_id, b.property_id, b.status, b.event_name, b.purpose,
              b.start_at, b.end_at, b.attendees, b.rate_basis, b.hire_fee, b.fee_taxable, b.bond_amount, b.bond_status,
              b.bond_journal_id, b.refund_journal_id, b.fee_invoice_id, b.intake_data, b.conditions, b.decision_notes,
              b.approved_by, b.approved_at, b.contact_name, b.contact_phone, b.cancel_reason, b.created_by,
              b.created_at, b.updated_at, b.event_type, b.hold_expires_at, b.series_id, b.duration_minutes,
              b.setup_time_allowed, b.special_event, b.application_fee_paid, b.insurance_meets,
              b.insurance_doc_name, b.insurance_doc_type, b.application_fee_amount, b.insurance_fee_amount,
              b.payment_option, b.pay_by, b.fee_category_id, b.fee_category_name, b.supervision_fee_amount,
              b.series_seq, b.series_number, b.exclude_one_off, b.concession_pct, b.fee_override,
              b.discount_amount, b.discount_reason, b.extra_invoice_id,
              -- "is there a certificate?" stopped being "is the column
              -- populated?" once the bytes could live on a share: an externally
              -- stored certificate leaves insurance_doc NULL and the key set.
              (b.insurance_doc IS NOT NULL OR b.insurance_storage_key IS NOT NULL) AS "hasInsuranceDoc",
              b.booking_number AS "bookingNumber", b.event_name AS "eventName", b.start_at AS "startAt", b.end_at AS "endAt",
              b.rate_basis AS "rateBasis", b.hire_fee AS "hireFee", b.bond_amount AS "bondAmount", b.bond_status AS "bondStatus",
              b.fee_invoice_id AS "feeInvoiceId", b.intake_data AS "intakeData", b.decision_notes AS "decisionNotes",
              b.hold_expires_at AS "holdExpiresAt", b.contact_name AS "contactName", b.contact_phone AS "contactPhone",
              b.duration_minutes AS "durationMinutes", b.setup_time_allowed AS "setupTimeAllowed", b.special_event AS "specialEvent",
              b.application_fee_paid AS "applicationFeePaid", b.insurance_meets AS "insuranceMeets",
              b.insurance_doc_name AS "insuranceDocName", b.insurance_doc_type AS "insuranceDocType",
              b.application_fee_amount AS "applicationFeeAmount", b.insurance_fee_amount AS "insuranceFeeAmount",
              b.fee_category_id AS "feeCategoryId", b.fee_category_name AS "feeCategoryName", b.supervision_fee_amount AS "supervisionFeeAmount",
              b.series_id AS "seriesId", b.series_seq AS "seriesSeq", b.series_number AS "seriesNumber", b.exclude_one_off AS "excludeOneOff",
              b.concession_pct AS "concessionPct", b.fee_override AS "feeOverride", b.discount_amount AS "discountAmount", b.discount_reason AS "discountReason",
              b.payment_option AS "paymentOption", b.pay_by AS "payBy", b.event_type AS "eventType",
              -- The camelCase aliases the clients read. cancel_reason and conditions
              -- were only ever returned in snake_case, so the resident app (and the
              -- staff detail panel) rendered nothing where a declined or cancelled
              -- booking should explain itself. A decision the hirer can't see is the
              -- same as no decision at all.
              b.cancel_reason AS "cancelReason", b.conditions AS "conditions",
              b.extra_invoice_id AS "extraInvoiceId", b.approved_at AS "approvedAt",
              v.name AS "venue", v.id AS "venueId", cu.full_name AS "customer", cu.id AS "customerId"
         FROM property.venue_booking b
         LEFT JOIN property.venue v ON v.id=b.venue_id
         LEFT JOIN property.customer cu ON cu.id=b.customer_id
        WHERE b.id=$1`, [id]))[0];
    if (!b) throw new NotFoundException('Booking not found');
    b.fields = b.venueId ? await this.venueFields(council, b.venueId) : [];
    return b;
  }

  async saveBooking(council: string, user: string | null, dto: any) {
    // Editing an existing booking → the full-featured update path (venue, hirer,
    // fee category, times, details — with re-pricing). Series scope routes there.
    if (dto.id) {
      if (dto.applyTo === 'following' || dto.applyTo === 'all') return this.editSeries(council, user, dto, dto.applyTo);
      return this.updateBooking(council, user, dto);
    }
    if (!dto.venueId) throw new BadRequestException('A booking needs a venue');
    if (!dto.startAt || !dto.endAt) throw new BadRequestException('A booking needs a start and end time');
    if (new Date(dto.endAt) <= new Date(dto.startAt)) throw new BadRequestException('The end time must be after the start time');
    const venue = dto.venueId ? (await this.tenant.query<any>(council, `SELECT * FROM property.venue WHERE id=$1`, [dto.venueId]))[0] : null;
    if (dto.venueId && !venue) throw new NotFoundException('Venue not found');
    if (venue && venue.is_bookable === false) throw new BadRequestException('This is a master venue — please book one of its sub-venues/fields.');

    /* DEBTOR RULES (BR-05): a hirer held, or whose bookings were cancelled, for
       overdue invoices cannot be booked again until they are clear or an
       officer records an override with a reason and an expiry. */
    if (dto.customerId) {
      const held = (await this.tenant.query<any>(council,
        `SELECT 1 FROM property.venue_hirer_debt_status s WHERE s.customer_id=$1 AND s.state IN ('held','cancelled')
            AND NOT EXISTS (SELECT 1 FROM property.venue_hirer_override o WHERE o.customer_id=s.customer_id AND o.revoked_at IS NULL AND o.expires_on >= current_date)`, [dto.customerId]))[0];
      if (held) throw new BadRequestException('New bookings for this hirer are on hold because of overdue invoices. Once the account is paid the hold lifts on the next daily check; an officer can also record an override with a reason.');
    }

    VenueService.checkCapacity(venue, dto.attendees, dto);
    /* "Have you allowed set-up and pack-down time in the booking?" is a yes
       before a resident may go on (crm-2026-11-05d): a No means the times they
       chose are not the times they need. */
    if (dto.byCustomer && dto.setupTimeAllowed === false) {
      throw new BadRequestException('Please include your set-up and pack-down time in the booking duration, then answer Yes to that question.');
    }

    // Required custom fields.
    if (dto.venueId) {
      const reqFields = await this.tenant.query<any>(council, `SELECT field_key, label FROM property.venue_field WHERE venue_id=$1 AND is_required=true`, [dto.venueId]);
      const data = dto.intakeData || {};
      for (const f of reqFields) { const v = data[f.field_key]; if (v == null || String(v).trim() === '') throw new BadRequestException(`"${f.label}" is required`); }
    }

    // Double-booking prevention happens in the same transaction as the INSERT,
    // down at withSlotGuard. It used to run here, on the pool: everything between
    // this point and the INSERT — the fee breakdown, the quote, decoding the
    // insurance document — is hundreds of milliseconds during which the checked
    // slot was not actually reserved, so two people booking the same hall for the
    // same evening could both pass the check and both be written.

    // Minimum booking notice (lead time). Many venues require N days' notice for
    // insurance, setup or key handover. The rule is enforced here, not merely
    // stored: a resident-portal booking is blocked; staff may waive it by passing
    // overrideNotice (with an optional reason that is logged on the booking).
    let noticeWaived: string | null = null;
    const noticeDays = venue ? Number(venue.min_notice_days) || 0 : 0;
    if (noticeDays > 0) {
      const cutoff = Date.now() + noticeDays * 86400000;
      if (new Date(dto.startAt).getTime() < cutoff) {
        const earliest = zShortDate(cutoff);
        const need = `${venue.name} requires at least ${noticeDays} day${noticeDays === 1 ? '' : 's'}' notice — the earliest start is ${earliest}.`;
        if (dto.byCustomer) throw new BadRequestException(need);
        if (dto.overrideNotice !== true) throw new BadRequestException(`${need} Tick “waive the notice period” to override.`);
        noticeWaived = `Notice period waived (min ${noticeDays} day${noticeDays === 1 ? '' : 's'})${dto.overrideReason ? ` — ${String(dto.overrideReason).slice(0, 200)}` : ''}`;
      }
    }

    // Operating hours and times that have already gone. Both are rules the app's
    // time picker now asks about (availableTimes / openings), and both are enforced
    // here so the answer it gives is the truth rather than a second copy of it. A
    // resident is blocked outright; staff can book outside hours for a genuine
    // out-of-hours hire, but must say so, and it is written to the booking's history.
    const hoursWaived = await this.checkOperatingWindow(council, venue, dto);

    const q = venue ? await this.computeQuote(council, venue, dto.rateBasis || 'hourly', dto.startAt, dto.endAt, dto.bondAmount) : null;

    // Tentative ("provisional hold") bookings: allowed by the council/venue policy,
    // hold the slot, and carry an expiry after which the hold lapses if unconfirmed.
    const wantTentative = !dto.id && (dto.tentative === true || dto.status === 'tentative');
    let status = 'requested'; let holdExpiresAt: string | null = null;
    if (wantTentative) {
      const pol = await this.tentativePolicy(council, dto.venueId, !!dto.byCustomer);
      // A proposal's holds (M18 BR-09) are staff holding spaces for a quote, whatever the venue's own hold setting.
      if (!pol.enabled && !(dto.proposalHold && !dto.byCustomer)) throw new BadRequestException('Tentative holds are not available for this venue.');
      status = 'tentative';
      holdExpiresAt = new Date(Date.now() + Math.max(0.25, Number(pol.holdHours) || 0) * 3600000).toISOString();
    }
    // "Pay within 2 hours to confirm" — a short pay-by deadline; if unpaid by then
    // an expiry pass cancels it and releases the slot.
    const payBy = (!wantTentative && dto.paymentOption === 'within_2h') ? new Date(Date.now() + 2 * 3600000).toISOString() : null;
    // Optional public-liability insurance document. Size and type are checked
    // before the base64 is decoded, the same way every other attachment writer in
    // the system does it (sr.service, waste.service, the portal photo upload).
    // This path is reachable from the resident portal, and without a ceiling a
    // single request could hand us an arbitrarily large body to decode into a
    // Buffer and then store — memory the process has to find, and tenant database
    // storage nobody set a bound on, from any resident with an account.
    let insBuf: Buffer | null = null;
    if (dto.insuranceDoc?.dataBase64) {
      const b64 = String(dto.insuranceDoc.dataBase64).replace(/^data:[^;]+;base64,/, '');
      if (b64) {
        const ct = String(dto.insuranceDoc.contentType || 'application/octet-stream');
        if (!VenueService.docAllowed(ct)) throw new BadRequestException('The insurance certificate must be a PDF or an image.');
        // A base64 string is 4 characters per 3 bytes, so the decoded size is known
        // from the length — check it before decoding rather than after.
        if (Math.floor(b64.length * 3 / 4) > VenueService.DOC_MAX) {
          throw new BadRequestException(`That insurance certificate is too large (max ${Math.round(VenueService.DOC_MAX / (1024 * 1024))} MB).`);
        }
        insBuf = Buffer.from(b64, 'base64');
        if (!insBuf.length) throw new BadRequestException('That insurance certificate could not be read — please try another file.');
        if (insBuf.length > VenueService.DOC_MAX) throw new BadRequestException(`That insurance certificate is too large (max ${Math.round(VenueService.DOC_MAX / (1024 * 1024))} MB).`);
      }
    }
    const eventName = dto.eventName || dto.eventDescription || null;
    const dur = dto.durationMinutes != null ? Math.round(Number(dto.durationMinutes)) : null;

    // Fee Category + banded breakdown → the stored hire fee, supervision fee and GST flag.
    const excludeOneOff = dto.excludeOneOffFees === true;
    let bd: any = null;
    if (venue && dto.startAt && dto.endAt) bd = await this.computeFeeBreakdown(council, venue, {
      rateBasis: dto.rateBasis, startAt: dto.startAt, endAt: dto.endAt, feeCategoryId: dto.feeCategoryId,
      applicationFeePaid: dto.applicationFeePaid, insuranceMeets: dto.insuranceMeets, excludeOneOffFees: excludeOneOff,
      concessionPct: dto.concessionPct, hireFeeOverride: dto.hireFeeOverride, discountReason: dto.discountReason,
    });
    const hireFeeVal = bd ? bd.hireFee : (q ? q.hireFee : 0);
    const hireTaxableVal = bd ? bd.feeTaxable : (q ? q.feeTaxable !== false : true);
    const supervisionVal = bd && bd.supervisionFee > 0 ? bd.supervisionFee : null;
    const feeCatId = bd ? bd.feeCategoryId : null;
    const feeCatName = bd ? bd.feeCategoryName : null;
    const bondVal = excludeOneOff ? 0 : (q ? q.bondAmount : 0);

    // Minted before the insert rather than defaulted by the database: the
    // hirer's public-liability certificate is sealed against this id.
    const bookingId = randomUUID();
    // The certificate goes through AttachmentStorageService like every other
    // uploaded file now — it used to seal straight into the column, so a council
    // that had configured a file share still got every certificate of currency in
    // the database. Placed BEFORE the slot guard's transaction rather than inside
    // it: writing a file to a share is not transactional, and doing it inside a
    // transaction that can be rolled back by a slot clash would leave an object
    // on the share that no row ever pointed at. A booking that fails the clash
    // check leaves at worst one orphan the consistency check reports; a booking
    // that succeeds has its file already verified as written.
    const insPlaced = insBuf
      ? await this.storage.put(
          { council, table: 'property.venue_booking', column: 'insurance_doc', rowKey: bookingId }, 'venue', insBuf,
          String(dto.insuranceDoc?.contentType || 'application/octet-stream'))
      : { storage: 'database' as const, key: null, inline: null, sealedKeyId: null };
    const id = await this.withSlotGuard(council, user,
      { venueId: dto.venueId, startAt: dto.startAt, endAt: dto.endAt, excludeId: dto.id,
        message: (ref) => `That time clashes with ${ref}. Please choose another slot.` },
      async (c) => {
        const num = (await c.query(`SELECT meta.next_sequence_value('VENUE_BOOKING_NUMBER') AS n`)).rows[0].n;
        const r = await c.query(
          `INSERT INTO property.venue_booking (booking_number, venue_id, customer_id, property_id, status, event_name, purpose, start_at, end_at, attendees,
             rate_basis, hire_fee, fee_taxable, bond_amount, conditions, contact_name, contact_phone, created_by, event_type, hold_expires_at, series_id,
             duration_minutes, setup_time_allowed, special_event, application_fee_paid, insurance_meets, insurance_doc, insurance_storage, insurance_storage_key, insurance_storage_sealed, insurance_doc_name, insurance_doc_type, payment_option, pay_by,
             fee_category_id, fee_category_name, supervision_fee_amount, intake_data,
             series_seq, series_number, exclude_one_off, application_fee_amount, insurance_fee_amount,
             concession_pct, fee_override, discount_amount, discount_reason,
             -- id last, so adding it did not renumber forty-four placeholders.
             -- It is supplied rather than defaulted because the hirer's
             -- certificate of currency is bound to this row's id when attachment
             -- encryption is on (storage/blob-crypto.ts).
             id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38::jsonb,$39,$40,$41,$42,$43,$44,$45,$46,$47,$48) RETURNING id`,
          [num, dto.venueId, dto.customerId || null, dto.propertyId || null, status, eventName, dto.purpose || null, dto.startAt, dto.endAt, dto.attendees != null ? Number(dto.attendees) : null,
           dto.rateBasis || 'hourly', hireFeeVal, hireTaxableVal, bondVal, dto.conditions || null, dto.contactName || null, dto.contactPhone || null, user, dto.eventType || null, holdExpiresAt, dto.seriesId || null,
           dur, dto.setupTimeAllowed == null ? null : !!dto.setupTimeAllowed, dto.specialEvent == null ? null : !!dto.specialEvent,
           dto.applicationFeePaid == null ? null : !!dto.applicationFeePaid, dto.insuranceMeets == null ? null : !!dto.insuranceMeets,
           insPlaced.inline, insPlaced.storage, insPlaced.key, insPlaced.sealedKeyId,
           insBuf ? String(dto.insuranceDoc.filename || 'insurance').slice(0, 200) : null, insBuf ? String(dto.insuranceDoc.contentType || 'application/octet-stream') : null,
           dto.paymentOption || null, payBy, feeCatId, feeCatName, supervisionVal, JSON.stringify(dto.intakeData || {}),
           dto.seriesSeq != null ? Number(dto.seriesSeq) : null, dto.seriesNumber || null, excludeOneOff,
           bd ? bd.applicationFee : null, bd ? bd.insuranceFee : null,
           dto.concessionPct != null && String(dto.concessionPct) !== '' ? Number(dto.concessionPct) : null,
           dto.hireFeeOverride != null && String(dto.hireFeeOverride) !== '' ? Number(dto.hireFeeOverride) : null,
           bd ? bd.discountAmount : 0, dto.discountReason || null, bookingId]);
        // Describe the CERTIFICATE as a record — and only when there is one.
        // This is the single blob column whose row is not an attachment row:
        // every hire is a row in venue_booking and only a minority carry a
        // certificate of currency, so describing the row unconditionally would
        // put thousands of empty records in front of a records officer. The
        // same test lives in the column's `presentSql` for the backfill.
        //
        // The certificate is the hirer's insurer's document, not the council's
        // authorship, so `author` stays blank rather than being guessed at.
        if (insBuf) {
          await this.records.capture(council, {
            blobTable: 'property.venue_booking', blobColumn: 'insurance_doc', rowId: bookingId,
            documentType: 'Certificate of currency', registeredBy: user, metadataSource: 'captured', client: c,
          });
        }
        return r.rows[0].id;
      });
    await this.logBookingEvent(council, user, id, 'Booking created', status === 'tentative' ? 'Tentative hold placed' : null);
    if (noticeWaived) await this.logBookingEvent(council, user, id, 'Notice period waived', noticeWaived);
    if (hoursWaived) await this.logBookingEvent(council, user, id, 'Booked outside operating hours', hoursWaived);
    await this.notifyBookingCreated(council, user, id);
    return this.getBooking(council, id);
  }

  /**
   * Enforce the two time rules the app's picker is built from: the booking must sit
   * inside the venue's operating hours on that day, and (for a resident) must not
   * have already started. Returns a note to log when staff deliberately override the
   * hours, or null when nothing was overridden.
   *
   * A venue with no hours configured is unrestricted — see `operatingHours`. Staff
   * booking an out-of-hours hire pass `overrideHours`; a resident cannot, because
   * their app only ever offers times this check accepts, so a refusal there would be
   * a bug rather than a decision.
   */
  private async checkOperatingWindow(council: string, venue: any, dto: any): Promise<string | null> {
    if (!venue || !dto?.startAt || !dto?.endAt) return null;
    const start = new Date(dto.startAt), end = new Date(dto.endAt);
    if (dto.byCustomer && start.getTime() < Date.now()) {
      throw new BadRequestException('That time has already passed — please choose a later time.');
    }
    const hours = await this.operatingHours(council, venue.id);
    if (!hours.configured && !hours.holidays.size) return null;
    const zs = zParts(start), ze = zParts(end);
    const win = this.dayWindow(hours, zs.ymd);
    const startMin = zs.minutes;
    // Both ends are measured in WALL-CLOCK minutes read off the local date, never
    // by subtracting two instants. On the two Sundays a year the clocks move,
    // elapsed time and clock time differ by an hour, so measured from local
    // midnight a booking that finishes at 5pm looks like 6pm in April and 4pm in
    // October. That put the last hires of the April Sunday outside the window —
    // `availableTimes` offered 15:00–17:00 and this refused it, so the end of that
    // day could not be booked at all — while in October it let a 16:00–18:00 hire
    // through an hour after closing. Adding a whole day for each calendar day the
    // booking runs over keeps overnight hires measured correctly.
    const endMin = ze.minutes + 1440 * zDayDiff(zs.ymd, ze.ymd);
    const inside = !win.closed && startMin >= win.openMin && endMin <= win.closeMin;
    if (inside) return null;
    const dayName = zWeekdayName(zs.ymd);
    const need = win.holiday
      ? `${venue.name} is closed on public holidays (${win.holiday}).`
      : win.closed
      ? `${venue.name} is closed on ${dayName}s.`
      : `${venue.name} is open ${this.minToHm(win.openMin)}–${this.minToHm(win.closeMin)} on ${dayName}s — that booking falls outside those hours.`;
    if (dto.byCustomer) throw new BadRequestException(`${need} Please choose another time.`);
    if (dto.overrideHours !== true) throw new BadRequestException(`${need} Tick “book outside operating hours” to override.`);
    return `Booked outside operating hours (${win.holiday ? `public holiday, ${win.holiday}` : win.closed ? `closed on ${dayName}s` : `${this.minToHm(win.openMin)}–${this.minToHm(win.closeMin)}`})${dto.overrideReason ? ` — ${String(dto.overrideReason).slice(0, 200)}` : ''}`;
  }

  /** Build the AR invoice lines for a booking from a fee breakdown (the Bond is a
   *  GL hold, not an AR line). Prices are GST-inclusive; AR re-derives GST from the
   *  net so the invoice total matches the quote. */
  private hireInvoiceLines(venue: any, bd: any) {
    const net = (gross: number, taxable: boolean) => taxable ? this.round2(gross / 1.1) : this.round2(gross);
    const revenueAccountCode = venue?.revenue_account || '4400';
    return (bd.lines || [])
      .filter((l: any) => l.label !== 'Bond' && Math.abs(l.amount) > 0.005)
      .map((l: any) => ({ description: `${l.label} — ${venue?.name || 'venue'}`, quantity: 1, unitPrice: net(l.amount, l.gstApplies), taxable: l.gstApplies, revenueAccountCode }));
  }

  /**
   * Full edit of an existing booking — venue, hirer, fee category, times and every
   * detail. Recomputes the fee breakdown and keeps the money straight:
   *   • no invoice yet (requested/tentative) → just restore the new stored fees;
   *   • an unpaid invoice whose price changed → cancel it and raise a fresh one;
   *   • a part/fully-paid invoice whose price would change → blocked (refund or
   *     cancel & rebook), so we never silently move money the hirer has paid;
   *   • a held bond that changed → the difference is posted to the bond GL hold.
   */
  async updateBooking(council: string, user: string | null, dto: any) {
    const ex = (await this.tenant.query<any>(council, `SELECT * FROM property.venue_booking WHERE id=$1`, [dto.id]))[0];
    if (!ex) throw new NotFoundException('Booking not found');
    if (['cancelled', 'completed', 'declined'].includes(ex.status)) throw new BadRequestException(`A ${ex.status} booking can’t be edited.`);

    const venueId = dto.venueId || ex.venue_id;
    const venue = (await this.tenant.query<any>(council, `SELECT * FROM property.venue WHERE id=$1`, [venueId]))[0];
    if (!venue) throw new NotFoundException('Venue not found');
    if (venue.is_bookable === false) throw new BadRequestException('That is a master venue — pick a bookable sub-venue/field.');
    const customerId = dto.customerId !== undefined ? (dto.customerId || null) : ex.customer_id;
    if (dto.attendees !== undefined || String(venueId) !== String(ex.venue_id)) {
      VenueService.checkCapacity(venue, dto.attendees !== undefined ? dto.attendees : ex.attendees, dto);
    }
    const startAt = dto.startAt || ex.start_at;
    const endAt = dto.endAt || ex.end_at;
    if (new Date(endAt) <= new Date(startAt)) throw new BadRequestException('The end time must be after the start time');

    // Moving a booking — to another time, or to another space with its own hours —
    // is as much a claim on that space as making the booking was, so the same
    // operating-hours / already-gone rules apply. Only when something actually
    // moved, though: re-saving the details of a booking that is already under way
    // (staff correcting a subject at the counter) must not be refused over a time
    // nobody is changing.
    const moved = new Date(startAt).getTime() !== new Date(ex.start_at).getTime()
      || new Date(endAt).getTime() !== new Date(ex.end_at).getTime()
      || String(venueId) !== String(ex.venue_id);
    const hoursWaived = moved ? await this.checkOperatingWindow(council, venue, { ...dto, startAt, endAt }) : null;

    // Required custom fields on the (possibly new) venue.
    const intake = dto.intakeData !== undefined ? (dto.intakeData || {}) : (ex.intake_data || {});
    const reqFields = await this.tenant.query<any>(council, `SELECT field_key, label FROM property.venue_field WHERE venue_id=$1 AND is_required=true`, [venueId]);
    for (const f of reqFields) { const v = intake[f.field_key]; if (v == null || String(v).trim() === '') throw new BadRequestException(`"${f.label}" is required`); }

    // Availability (excluding this booking itself) is checked in the same
    // transaction as the UPDATE, further down — moving the booking to a new venue
    // or time is as much a claim on a slot as creating one, and the invoice
    // reconciliation in between takes long enough for someone else to take it.

    const rateBasis = dto.rateBasis || ex.rate_basis || 'hourly';
    const feeCategoryId = dto.feeCategoryId !== undefined ? (dto.feeCategoryId || null) : ex.fee_category_id;
    const applicationFeePaid = dto.applicationFeePaid !== undefined ? dto.applicationFeePaid : ex.application_fee_paid;
    const insuranceMeets = dto.insuranceMeets !== undefined ? dto.insuranceMeets : ex.insurance_meets;
    const excludeOneOff = ex.exclude_one_off === true;  // preserve the series one-off flag
    const concessionPct = dto.concessionPct !== undefined ? (dto.concessionPct === '' || dto.concessionPct == null ? null : Number(dto.concessionPct)) : ex.concession_pct;
    const hireFeeOverride = dto.hireFeeOverride !== undefined ? (dto.hireFeeOverride === '' || dto.hireFeeOverride == null ? null : Number(dto.hireFeeOverride)) : ex.fee_override;
    const discountReason = dto.discountReason !== undefined ? (dto.discountReason || null) : ex.discount_reason;

    const bd = await this.computeFeeBreakdown(council, venue, { rateBasis, startAt, endAt, feeCategoryId, applicationFeePaid, insuranceMeets, excludeOneOffFees: excludeOneOff, concessionPct, hireFeeOverride, discountReason, bookingId: dto.id });
    const newBond = excludeOneOff ? 0 : this.round2(bd.bondAmount || 0);
    // The invoice total these lines would produce — computed the same way AR does
    // (net per line, GST rounded per line) so the comparison has no rounding drift.
    const newLines = this.hireInvoiceLines(venue, bd);
    let newInvoiceTotal = 0; { let sub = 0, gst = 0; for (const l of newLines) { const amt = this.round2(l.unitPrice); sub = this.round2(sub + amt); if (l.taxable !== false) gst = this.round2(gst + this.round2(amt * 0.1)); } newInvoiceTotal = this.round2(sub + gst); }

    // Reconcile the invoice, if there is one.
    let feeInvoiceId = ex.fee_invoice_id;
    let extraInvoiceId = ex.extra_invoice_id;
    let autoRefund = 0;            // difference to refund when a paid booking's price drops
    let supplementaryDelta = 0;   // extra to invoice when a paid booking's price rises
    if (ex.fee_invoice_id) {
      const inv = (await this.tenant.query<any>(council, `SELECT id, total, balance, status FROM property.ar_invoice WHERE id=$1`, [ex.fee_invoice_id]))[0];
      if (inv && inv.status !== 'cancelled') {
        const paidSoFar = this.round2(Number(inv.total) - Number(inv.balance));
        const feeChanged = Math.abs(Number(inv.total) - newInvoiceTotal) > 0.005;
        const hirerChanged = String(customerId || '') !== String(ex.customer_id || '');
        if (paidSoFar > 0.005 && hirerChanged) {
          throw new BadRequestException(`This booking already has a payment. Refund it, or cancel and rebook, before changing the hirer.`);
        }
        if (paidSoFar > 0.005 && feeChanged) {
          // Can't re-issue a paid invoice. A price drop credit-notes the reduction
          // (so the invoice balance reflects the new price) and refunds only a genuine
          // overpayment; a price rise raises a supplementary invoice for the extra.
          if (newInvoiceTotal < Number(inv.total) - 0.005) {
            const drop = this.round2(Number(inv.total) - newInvoiceTotal);
            // Credit-note the part of the drop that reduces what is still owed, so the
            // invoice balance falls to the new price (max(0, newTotal - paid)) and the
            // revenue/GST are reversed. The remainder — money already paid beyond the
            // new total — is the genuine overpayment, refunded as cash below.
            const creditToBalance = this.round2(Math.min(drop, Number(inv.balance)));
            if (creditToBalance > 0.005) {
              await this.ar.createCreditNote(council, user, {
                debtorId: await this.debtorForCustomer(council, user, ex.customer_id),
                invoiceId: ex.fee_invoice_id, amount: creditToBalance, taxable: true,
                revenueAccountCode: venue?.revenue_account || '4400',
                reason: `Venue hire ${ex.booking_number} — amendment (price reduced)`,
              }).catch(() => {});
            }
            autoRefund = this.round2(Math.max(0, paidSoFar - newInvoiceTotal));
          } else {
            supplementaryDelta = this.round2(newInvoiceTotal - Number(inv.total));
          }
        } else if (feeChanged || hirerChanged) {
          // Unpaid invoice → cancel it and raise a fresh one at the new price/hirer.
          await this.ar.cancelInvoice(council, user, ex.fee_invoice_id).catch(() => {});
          feeInvoiceId = null;
          const lines = newLines;
          if (lines.length && customerId) {
            const created = await this.ar.createInvoice(council, user, {
              debtorId: await this.debtorForCustomer(council, user, customerId),
              description: `Venue hire ${ex.booking_number} — ${venue?.name || ''}`.trim(), lines,
            });
            feeInvoiceId = created.id;
          }
        }
      }
    }
    if (autoRefund > 0.005) await this.refundFeeAmount(council, user, dto.id, autoRefund, 'Refund of the difference after a booking amendment').catch(() => {});
    if (supplementaryDelta > 0.005 && customerId) {
      const net = this.round2(supplementaryDelta / 1.1);
      const extra = await this.ar.createInvoice(council, user, {
        debtorId: await this.debtorForCustomer(council, user, customerId),
        description: `Venue hire ${ex.booking_number} — amendment (additional charge)`,
        lines: [{ description: `Booking amendment — additional hire — ${venue?.name || 'venue'}`, quantity: 1, unitPrice: net, taxable: true, revenueAccountCode: venue?.revenue_account || '4400' }],
      });
      extraInvoiceId = extra.id;
    }

    /* WHAT THE BOOKING IS CALLED, FROM EITHER NAME THE CALLER USES FOR IT.
     *
     * One column, `event_name`, and two keys that write to it: `eventName` and
     * `eventDescription`. The create path already accepts either
     * (`eventName: dto.eventName || dto.eventDescription`), and the resident app
     * has only ever had one field for it, labelled "Event description".
     *
     * This read `dto.eventName !== undefined ? (…) : ex.event_name`, so an edit
     * that carried `eventDescription` and no `eventName` fell to the else branch
     * and kept the old value. The resident app's edit sends exactly that. So a
     * hirer who corrected what their booking was for was told it had saved, and
     * nothing had changed — while the other field they edited in the same breath
     * did change, which is the worst shape for this: a save that half works
     * reads as a save that worked.
     *
     * Either key now counts as the caller having named it, and the absent case
     * still preserves what is stored, which is the rule the rest of this method
     * is built on. */
    const nameGiven = dto.eventName !== undefined || dto.eventDescription !== undefined;
    const eventName = nameGiven ? (dto.eventName || dto.eventDescription || null) : ex.event_name;
    const dur = dto.durationMinutes != null ? Math.round(Number(dto.durationMinutes)) : ex.duration_minutes;

    await this.withSlotGuard(council, user,
      { venueId, startAt, endAt, excludeId: dto.id,
        message: (ref) => `That time clashes with ${ref}. Please choose another slot.` },
      async (c) => {
        // Adjust a held bond by the difference (money already in the bank stays put).
        let bondStatus = ex.bond_status; let bondJournalId = ex.bond_journal_id;
        const oldBond = Number(ex.bond_amount || 0);
        if (bondStatus === 'held' && Math.abs(newBond - oldBond) > 0.005) {
          const delta = this.round2(newBond - oldBond);
          const lines = delta > 0
            ? [{ accountCode: VenueService.CASH, debit: delta, credit: 0 }, { accountCode: VenueService.BOND, debit: 0, credit: delta }]
            : [{ accountCode: VenueService.BOND, debit: -delta, credit: 0 }, { accountCode: VenueService.CASH, debit: 0, credit: -delta }];
          const j = await this.finance.postSubledgerJournal(c, user, { narration: `Bond adjusted — venue hire ${ex.booking_number}`, source: 'venue-bond', lines });
          bondJournalId = j.id;
        }
        await c.query(
          `UPDATE property.venue_booking SET
             venue_id=$2, customer_id=$3, fee_category_id=$4, fee_category_name=$5,
             event_name=$6, purpose=$7, event_type=$8, start_at=$9, end_at=$10, attendees=$11,
             rate_basis=$12, hire_fee=$13, fee_taxable=$14, supervision_fee_amount=$15, bond_amount=$16,
             application_fee_amount=$17, insurance_fee_amount=$18, application_fee_paid=$19, insurance_meets=$20,
             special_event=$21, setup_time_allowed=$22, duration_minutes=$23, intake_data=$24::jsonb,
             conditions=$25, contact_name=$26, contact_phone=$27, fee_invoice_id=$28, bond_status=$29, bond_journal_id=$30,
             concession_pct=$31, fee_override=$32, discount_amount=$33, discount_reason=$34, extra_invoice_id=$35
           WHERE id=$1`,
          [dto.id, venueId, customerId, feeCategoryId, bd.feeCategoryName,
           eventName, dto.purpose !== undefined ? (dto.purpose || null) : ex.purpose, dto.eventType !== undefined ? (dto.eventType || null) : ex.event_type,
           startAt, endAt, dto.attendees !== undefined ? (dto.attendees != null ? Number(dto.attendees) : null) : ex.attendees,
           rateBasis, bd.hireFee, bd.feeTaxable, bd.supervisionFee > 0 ? bd.supervisionFee : null, newBond,
           bd.applicationFee, bd.insuranceFee, applicationFeePaid == null ? null : !!applicationFeePaid, insuranceMeets == null ? null : !!insuranceMeets,
           dto.specialEvent !== undefined ? (dto.specialEvent == null ? null : !!dto.specialEvent) : ex.special_event,
           dto.setupTimeAllowed !== undefined ? (dto.setupTimeAllowed == null ? null : !!dto.setupTimeAllowed) : ex.setup_time_allowed,
           dur, JSON.stringify(intake),
           dto.conditions !== undefined ? (dto.conditions || null) : ex.conditions,
           dto.contactName !== undefined ? (dto.contactName || null) : ex.contact_name,
           dto.contactPhone !== undefined ? (dto.contactPhone || null) : ex.contact_phone,
           feeInvoiceId, bondStatus, bondJournalId,
           concessionPct, hireFeeOverride, bd.discountAmount, discountReason, extraInvoiceId]);
      });
    await this.logBookingEvent(council, user, dto.id, 'Booking edited', 'Booking details updated');
    if (hoursWaived) await this.logBookingEvent(council, user, dto.id, 'Booked outside operating hours', hoursWaived);
    return this.getBooking(council, dto.id);
  }

  /**
   * Edit a recurring series with a calendar-style scope:
   *   • 'following' — this occurrence and every later one in the series;
   *   • 'all'       — every occurrence in the series.
   * Shared fields (venue, hirer, fee category, event, attendees, custom fields,
   * contact) apply to each; the new time-of-day + duration are applied to each
   * occurrence keeping its own date. Occurrences that can't change (e.g. already
   * paid and the price would move, or a clash) are skipped and reported.
   */
  async editSeries(council: string, user: string | null, dto: any, scope: 'following' | 'all') {
    const anchor = (await this.tenant.query<any>(council, `SELECT * FROM property.venue_booking WHERE id=$1`, [dto.id]))[0];
    if (!anchor) throw new NotFoundException('Booking not found');
    if (!anchor.series_id) return { seriesId: null, scope: 'this', updated: 1, skipped: [], booking: await this.updateBooking(council, user, dto) };

    const nStart = dto.startAt ? new Date(dto.startAt) : new Date(anchor.start_at);
    const nEnd = dto.endAt ? new Date(dto.endAt) : new Date(anchor.end_at);
    // The new time of day on the council's clock, applied to each occurrence's
    // own council-time date.
    const newMin = zParts(nStart).minutes;
    const durMs = nEnd.getTime() - nStart.getTime();

    const params: any[] = [anchor.series_id];
    let where = `series_id=$1 AND status NOT IN ('cancelled','declined','completed')`;
    if (scope === 'following') { params.push(anchor.start_at); where += ` AND start_at >= $2`; }
    const occ = await this.tenant.query<any>(council, `SELECT id, start_at FROM property.venue_booking WHERE ${where} ORDER BY start_at`, params);

    const updated: string[] = []; const skipped: Array<{ id: string; reference?: string; reason: string }> = [];
    for (const o of occ) {
      const d = zInstant(zParts(o.start_at).ymd, newMin);
      const s = d.toISOString(); const e = new Date(d.getTime() + durMs).toISOString();
      // Per occurrence: shared fields from dto, but its own date carries the new time.
      const patch = { ...dto, id: o.id, startAt: s, endAt: e, applyTo: undefined, seriesId: undefined };
      try { await this.updateBooking(council, user, patch); updated.push(o.id); }
      catch (err: any) { skipped.push({ id: o.id, reason: err?.message || 'Could not update' }); }
    }
    return { seriesId: anchor.series_id, scope, updated: updated.length, skipped, booking: await this.getBooking(council, dto.id) };
  }

  /**
   * Expand a recurrence rule into concrete {startAt,endAt} occurrences (incl. the
   * first), the way Outlook does. Supports:
   *   - frequency: 'daily' | 'weekly' | 'fortnightly' | 'monthly'
   *   - interval: repeat every N units (default 1; fortnightly = weekly interval 2)
   *   - daysOfWeek: for weekly, a set of 0(Sun)..6(Sat) — one occurrence per chosen
   *     day within each recurring week (e.g. every Mon + Wed)
   *   - ends by `count` occurrences OR an `until` date (inclusive)
   * Time-of-day is preserved from the first booking. Capped at 60 occurrences.
   */
  /**
   * Build 39 (Changes for Claude version 9): the dates a repeat rule gives, then varied by
   * hand. `removeDates` takes dates out of the series and `addDates` puts dates in (at the
   * series' time of day), so an officer or resident can drop a school-holiday week or add
   * an extra date, and the price is worked out on the dates finally chosen. Every caller
   * (quote, available times, save) reads the series through here, so they cannot disagree.
   */
  expandOccurrences(startAt: string, endAt: string, rule: any): Array<{ startAt: string; endAt: string }> {
    const base = this.expandRule(startAt, endAt, rule);
    const ymdOk = (v: any) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '').slice(0, 10));
    const removes = new Set<string>((Array.isArray(rule?.removeDates) ? rule.removeDates : []).filter(ymdOk).map((d: any) => String(d).slice(0, 10)));
    const adds: string[] = (Array.isArray(rule?.addDates) ? rule.addDates : []).filter(ymdOk).map((d: any) => String(d).slice(0, 10));
    if (!removes.size && !adds.length) return base;
    const s0 = new Date(startAt), durMs = new Date(endAt).getTime() - s0.getTime();
    const mins = zParts(s0).minutes;
    const byDay = new Map<string, { startAt: string; endAt: string }>();
    for (const o of base) { const d = zParts(o.startAt).ymd; if (!removes.has(d)) byDay.set(d, o); }
    for (const d of adds) {
      if (removes.has(d) || byDay.has(d)) continue;
      const st = zInstant(d, mins);
      byDay.set(d, { startAt: st.toISOString(), endAt: new Date(st.getTime() + durMs).toISOString() });
    }
    return Array.from(byDay.values()).sort((x, y) => new Date(x.startAt).getTime() - new Date(y.startAt).getTime()).slice(0, 60);
  }

  private expandRule(startAt: string, endAt: string, rule: any): Array<{ startAt: string; endAt: string }> {
    const CAP = 60;
    // Wall-clock on the council's clock: the series keeps the first booking's
    // time of day on each of its dates, whatever the server's time zone, and
    // across a daylight-saving change.
    const s0 = new Date(startAt), e0 = new Date(endAt);
    const durMs = e0.getTime() - s0.getTime();
    const z0 = zParts(s0);
    const at = (ymd: string) => zInstant(ymd, z0.minutes);
    const untilYmd = rule?.until ? String(rule.until).slice(0, 10) : null;
    const count = Number(rule?.count) > 0 ? Math.min(Number(rule.count), CAP) : null;
    const maxCount = count ?? (untilYmd ? CAP : 1);
    let freq = String(rule?.frequency || 'weekly');
    let interval = Math.max(1, Math.round(Number(rule?.interval) || 1));
    if (freq === 'fortnightly') { freq = 'weekly'; interval = 2; }
    const days: number[] = Array.isArray(rule?.daysOfWeek)
      ? Array.from(new Set<number>(rule.daysOfWeek.map((d: any) => Number(d)).filter((d: number) => d >= 0 && d <= 6))).sort((a, b) => a - b)
      : [];

    const out: Array<{ startAt: string; endAt: string }> = [];
    const push = (ymd: string) => { const s = at(ymd); out.push({ startAt: s.toISOString(), endAt: new Date(s.getTime() + durMs).toISOString() }); };
    const capped = () => out.length >= maxCount;

    if (freq === 'weekly' && days.length) {
      // Week-by-week: from the Sunday of the first booking's week, step `interval`
      // weeks; within each week include each chosen day that isn't before the start.
      const weekStart = zAddDays(z0.ymd, -z0.wd);
      for (let w = 0; w < 520 && !capped(); w += interval) {
        for (const dow of days) {
          const d = zAddDays(weekStart, w * 7 + dow);
          if (d < z0.ymd) continue;                                  // don't book before the start
          if (untilYmd != null && d > untilYmd) return out;          // past the end date
          push(d);
          if (capped()) return out;
        }
      }
      return out;
    }

    // daily / weekly(no days) / monthly — a simple stride from the first booking.
    for (let i = 0; i < CAP && !capped(); i++) {
      let d: string;
      if (freq === 'monthly') {
        const m = new Date(Date.UTC(z0.y, z0.mo - 1 + interval * i, 1));
        const last = new Date(Date.UTC(m.getUTCFullYear(), m.getUTCMonth() + 1, 0)).getUTCDate();
        d = `${m.getUTCFullYear()}-${String(m.getUTCMonth() + 1).padStart(2, '0')}-${String(Math.min(z0.d, last)).padStart(2, '0')}`;
      } else if (freq === 'daily') d = zAddDays(z0.ymd, interval * i);
      else d = zAddDays(z0.ymd, interval * 7 * i);   // weekly, no specific days
      if (untilYmd != null && d > untilYmd) break;
      push(d);
    }
    return out;
  }

  async saveRecurringBooking(council: string, user: string | null, dto: any) {
    if (!dto.venueId || !dto.startAt || !dto.endAt) throw new BadRequestException('A booking needs a venue, start and end time');
    // In date order, always: each occurrence takes the next reference number as
    // it is made, so this is what makes the numbers run in the order the dates
    // fall (crm-2026-11-05d).
    const occurrences = this.expandOccurrences(dto.startAt, dto.endAt, dto.recurrence || {})
      .sort((a, b) => new Date(a.startAt).getTime() - new Date(b.startAt).getTime());
    const seriesId = (await this.tenant.query<any>(council, `SELECT gen_random_uuid() AS id`))[0].id;
    const booked: any[] = []; const skipped: Array<{ startAt: string; endAt: string; reason: string }> = [];
    // The whole series shares ONE reference number (the first booked occurrence's)
    // and each occurrence is numbered 1..N. Only the first occurrence carries the
    // one-off fees (bond, application, insurance); the rest are hire + supervision.
    let seriesNumber: string | null = null;
    for (const occ of occurrences) {
      try {
        const isFirst = seriesNumber === null;
        const b = await this.saveBooking(council, user, {
          ...dto, id: undefined, recurrence: undefined, startAt: occ.startAt, endAt: occ.endAt,
          seriesId, seriesSeq: booked.length + 1, excludeOneOffFees: !isFirst, seriesNumber,
        });
        if (isFirst) {
          seriesNumber = b.bookingNumber;
          await this.tenant.withUser(council, user, async (c) => { await c.query(`UPDATE property.venue_booking SET series_number=$2, series_seq=1 WHERE id=$1`, [b.id, seriesNumber]); });
          b.seriesNumber = seriesNumber; b.seriesSeq = 1;
        }
        booked.push(b);
      } catch (e: any) {
        // Some dates in a series simply can't be taken — the slot is already booked,
        // the venue is closed that day, the time is outside its hours, or the date is
        // inside its notice period. Those are expected, so they are skipped and
        // reported back date by date. A weekly class at a Monday-to-Friday hall that
        // happened to start on a public-holiday weekend would otherwise fail whole,
        // with nothing booked and one line of explanation for six good dates.
        // Anything else (a missing required field, a bad venue) is a real error and
        // still surfaces.
        if (e instanceof BadRequestException && VenueService.TIME_REFUSAL.test(String(e.message))) {
          skipped.push({ startAt: occ.startAt, endAt: occ.endAt, reason: e.message });
        } else { throw e; }
      }
    }
    // Say WHY nothing could be booked, in the venue's own words, rather than blaming
    // clashes for a series that fell entirely on days the venue is shut.
    if (!booked.length) throw new BadRequestException(`None of the ${occurrences.length} dates could be booked. ${skipped[0]?.reason || 'They all clash with existing bookings.'}`);
    return { seriesId, seriesNumber, requested: occurrences.length, booked, skipped };
  }

  async debtorForCustomer(council: string, user: string | null, customerId: string): Promise<string> {
    const existing = (await this.tenant.query<any>(council, `SELECT id FROM property.ar_debtor WHERE customer_id=$1 LIMIT 1`, [customerId]))[0];
    if (existing) return existing.id;
    const cust = (await this.tenant.query<any>(council, `SELECT full_name, email, phone FROM property.customer WHERE id=$1`, [customerId]))[0];
    const d = await this.ar.saveDebtor(council, user, { name: cust?.full_name || 'Hirer', email: cust?.email || null, phone: cust?.phone || null, customerId });
    return d.id;
  }

  /** Approve a booking: raise the hire fee as an AR invoice and hold the bond as a GL liability. */
  /* ===========================================================================
   * BR-21: SEVERAL SPACES IN ONE BOOKING
   * ======================================================================== */
  async listCarts(council: string, q: any = {}) {
    return this.tenant.query<any>(council,
      `SELECT k.id, k.cart_number AS "cartNumber", k.status, k.event_name AS "eventName", cu.full_name AS customer, k.created_at AS "createdAt",
              (SELECT count(*)::int FROM property.venue_booking b WHERE b.cart_id=k.id) AS spaces, i.invoice_number AS "invoiceNumber", i.total, i.balance
         FROM property.venue_booking_cart k LEFT JOIN property.customer cu ON cu.id=k.customer_id LEFT JOIN property.ar_invoice i ON i.id=k.invoice_id
        WHERE ($1::uuid IS NULL OR k.customer_id=$1::uuid) ORDER BY k.created_at DESC LIMIT 300`, [q.customerId || null])
      .then((rows) => rows.map((r: any) => ({ ...r, total: r.total == null ? null : Number(r.total), balance: r.balance == null ? null : Number(r.balance) })));
  }
  async getCart(council: string, id: string) {
    const [k] = await this.tenant.query<any>(council,
      `SELECT k.id, k.cart_number AS "cartNumber", k.status, k.event_name AS "eventName", k.customer_id AS "customerId", cu.full_name AS customer,
              k.invoice_id AS "invoiceId", i.invoice_number AS "invoiceNumber", i.total, i.balance, i.status AS "invoiceStatus", k.approved_at AS "approvedAt"
         FROM property.venue_booking_cart k LEFT JOIN property.customer cu ON cu.id=k.customer_id LEFT JOIN property.ar_invoice i ON i.id=k.invoice_id WHERE k.id=$1`, [id]);
    if (!k) throw new NotFoundException('That booking is not there.');
    const spaces = await this.tenant.query<any>(council,
      `SELECT b.id, b.booking_number AS "bookingNumber", b.status, v.name AS venue, b.start_at AS "startAt", b.end_at AS "endAt", b.cart_share AS share, b.hire_fee AS "hireFee"
         FROM property.venue_booking b LEFT JOIN property.venue v ON v.id=b.venue_id WHERE b.cart_id=$1 ORDER BY b.start_at`, [id]);
    return { ...k, total: k.total == null ? null : Number(k.total), balance: k.balance == null ? null : Number(k.balance),
      spaces: spaces.map((x: any) => ({ ...x, share: x.share == null ? null : Number(x.share), hireFee: Number(x.hireFee || 0) })) };
  }
  /** Book several spaces as one: each space is a booking with its own times and
   *  clash check; together they are one reference. All or nothing: a space that
   *  cannot be booked releases the ones already taken. */
  async createCart(council: string, user: string | null, dto: any) {
    const items: any[] = Array.isArray(dto?.items) ? dto.items : [];
    const repeat = dto?.recurrence && dto.recurrence.frequency && dto.recurrence.frequency !== 'none' ? dto.recurrence : null;
    if (items.length < (repeat ? 1 : 2)) throw new BadRequestException('A multi-space booking has at least two spaces. Book a single space as an ordinary booking.');
    if (!dto.customerId) throw new BadRequestException('Choose the hirer. One booking of several spaces is one invoice, to one hirer.');
    /* SEASONAL: SEVERAL SPACES, EVERY WEEK (crm-2026-11-05d). With a repeat
       rule every space is booked on every date of the season, each as its own
       series under the one booking. Every booking is made in date order, so
       the reference numbers run in the order the dates fall. A date a space
       cannot take is skipped and reported, as a single series does; anything
       else wrong releases everything already taken. */
    /* CHECK EVERY SPACE BEFORE BOOKING ANY (13 November resident testing). A
       second space that could not be taken used to be found only after the
       first had been booked, which was then cancelled, so the hirer met an
       error they could not see beside the button and later a "cancelled"
       booking they never made in My Venue Bookings. The quote asks the same
       questions of every space first, and a space that cannot be booked stops
       the whole booking before anything is written. */
    if (!repeat) {
      for (const it of items) {
        if (!it?.venueId) continue;
        const vv = (await this.tenant.query<any>(council, `SELECT name, is_bookable AS "isBookable" FROM property.venue WHERE id=$1`, [it.venueId]))[0];
        if (vv && vv.isBookable === false) throw new BadRequestException(`${vv.name} is a whole ground or centre. Please choose one of its spaces or fields instead. Nothing has been booked.`);
      }
      const pre: any = await this.quoteCart(council, dto).catch(() => null);
      for (const sp of pre?.spaces || []) {
        const bad = (sp.occurrences || []).find((o: any) => !o.available);
        if (bad) throw new BadRequestException(`${sp.venue} can\u2019t be booked at that time: ${bad.reason || 'it is not available'}. Nothing has been booked.`);
      }
    }
    const plan: any[] = [];
    for (const it of items) {
      if (!it?.venueId || !it?.startAt || !it?.endAt) throw new BadRequestException(`Space ${items.indexOf(it) + 1} needs a venue, a date and a time.`);
      const occ = repeat ? this.expandOccurrences(it.startAt, it.endAt, repeat) : [{ startAt: it.startAt, endAt: it.endAt }];
      const seriesId = repeat && occ.length > 1 ? (await this.tenant.query<any>(council, `SELECT gen_random_uuid() AS id`))[0].id : null;
      occ.forEach((o, i) => plan.push({ it, startAt: o.startAt, endAt: o.endAt, seriesId, firstOfSpace: i === 0 }));
    }
    plan.sort((a, b) => new Date(a.startAt).getTime() - new Date(b.startAt).getTime() || String(a.it.venueId).localeCompare(String(b.it.venueId)));
    const num = (await this.tenant.query<any>(council, `SELECT meta.next_sequence_value('VENUE_CART_NUMBER') AS v`))[0].v;
    const cartId = await this.tenant.withUser(council, user, async (c) => (await c.query(
      `INSERT INTO property.venue_booking_cart (cart_number, customer_id, event_name, created_by) VALUES ($1,$2,$3,$4) RETURNING id`,
      [num, dto.customerId, dto.eventName || null, user])).rows[0].id);
    const made: string[] = [];
    const skipped: Array<{ venueId: string; startAt: string; endAt: string; reason: string }> = [];
    const seriesFirst = new Map<string, { number: string; seq: number }>();
    try {
      for (const pl of plan) {
        const it = pl.it;
        const sf = pl.seriesId ? seriesFirst.get(pl.seriesId) : null;
        let bk: any;
        try {
          bk = await this.saveBooking(council, user, {
            ...it, startAt: pl.startAt, endAt: pl.endAt, customerId: dto.customerId,
            eventName: it.eventName || dto.eventName, contactName: it.contactName || dto.contactName, contactPhone: it.contactPhone || dto.contactPhone,
            byCustomer: dto.byCustomer === true, attendees: it.attendees ?? dto.attendees, feeCategoryId: it.feeCategoryId || dto.feeCategoryId,
            seriesId: pl.seriesId || undefined, seriesSeq: pl.seriesId ? (sf ? sf.seq + 1 : 1) : undefined,
            seriesNumber: sf ? sf.number : undefined, excludeOneOffFees: !!sf,
          });
        } catch (e: any) {
          if (repeat && e instanceof BadRequestException && VenueService.TIME_REFUSAL.test(String(e.message))) {
            skipped.push({ venueId: it.venueId, startAt: pl.startAt, endAt: pl.endAt, reason: e.message }); continue;
          }
          throw e;
        }
        made.push(bk.id);
        if (pl.seriesId) {
          if (!sf) seriesFirst.set(pl.seriesId, { number: bk.bookingNumber, seq: 1 });
          else sf.seq += 1;
        }
        await this.tenant.withUser(council, user, (c) => c.query(
          `UPDATE property.venue_booking SET cart_id=$2, series_number=COALESCE(series_number, CASE WHEN series_id IS NOT NULL THEN booking_number END) WHERE id=$1`, [bk.id, cartId]));
      }
      if (!made.length) throw new BadRequestException(`None of the dates could be booked. ${skipped[0]?.reason || ''}`.trim());
    } catch (e: any) {
      for (const bid of made) await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.venue_booking SET status='cancelled', cancel_reason=$2 WHERE id=$1`, [bid, `The multi-space booking ${num} could not be completed`])).catch(() => undefined);
      await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.venue_booking_cart SET status='cancelled' WHERE id=$1`, [cartId]));
      throw new BadRequestException(repeat ? `The season could not be booked, so nothing was: ${e?.message || e}` : `Space ${made.length + 1} could not be booked, so none of the spaces were: ${e?.message || e}`);
    }
    return { ...(await this.getCart(council, cartId)), skipped, requested: plan.length };
  }

  /** Price a booking of several spaces before it is made: each space on each
   *  date, which dates are free, and the whole added up. */
  async quoteCart(council: string, dto: any) {
    const items: any[] = Array.isArray(dto?.items) ? dto.items : [];
    const repeat = dto?.recurrence && dto.recurrence.frequency && dto.recurrence.frequency !== 'none' ? dto.recurrence : null;
    const spaces: any[] = [];
    for (const it of items) {
      if (!it?.venueId || !it?.startAt || !it?.endAt) continue;
      const venue = (await this.tenant.query<any>(council, `SELECT * FROM property.venue WHERE id=$1`, [it.venueId]))[0];
      if (!venue) continue;
      const q: any = await this.seriesQuote(council, venue, { ...it, feeCategoryId: it.feeCategoryId || dto.feeCategoryId, recurrence: repeat || { frequency: 'daily', count: 1 }, byCustomer: dto.byCustomer === true });
      /* Two spaces in the same booking can block each other (a field and the
         ground it is part of, or two courts set to share). Each date already
         taken by an earlier space in THIS booking is marked, so the quote says
         what the booking will really do. */
      const family = new Set(await this.exclusionSet(council, venue.id));
      const earlier = spaces.filter((x) => family.has(x.venueId));
      let changed = false;
      for (const o of q.occurrences) {
        if (!o.available) continue;
        const hit = earlier.find((x) => x.occurrences.some((e: any) => e.available && new Date(e.startAt) < new Date(o.endAt) && new Date(e.endAt) > new Date(o.startAt)));
        if (hit) { o.available = false; o.reason = `Shares its space with ${hit.venue}, booked at the same time in this booking.`; changed = true; }
      }
      const fixed: any = changed ? {} : q;
      if (changed) {
        // Re-price only the dates still being booked.
        const keep = q.occurrences.filter((o: any) => o.available);
        const priced: any[] = [];
        for (const o of keep) priced.push({ ...o, lines: (await this.computeFeeBreakdown(council, venue, { ...it, feeCategoryId: it.feeCategoryId || dto.feeCategoryId, startAt: o.startAt, endAt: o.endAt, excludeOneOffFees: priced.length > 0 })).lines });
        Object.assign(fixed, VenueService.sumSeries(priced, q.occurrences));
      }
      spaces.push({ venueId: venue.id, venue: venue.name, ...fixed });
    }
    const r2 = (n: number) => Math.round(n * 100) / 100;
    return {
      spaces,
      dates: spaces.reduce((t, x) => t + x.count, 0),
      unavailable: spaces.reduce((t, x) => t + (x.requested - x.count), 0),
      hours: r2(spaces.reduce((t, x) => t + x.hours, 0)),
      total: r2(spaces.reduce((t, x) => t + x.total, 0)),
      bondAmount: r2(spaces.reduce((t, x) => t + x.bondAmount, 0)),
      grandTotal: r2(spaces.reduce((t, x) => t + x.grandTotal, 0)),
    };
  }

  /** Approve every space, then raise ONE invoice for them all, a line per fee
   *  per space, and record each space's share of it. */
  async approveCart(council: string, user: string | null, cartId: string, dto: any = {}) {
    const [k] = await this.tenant.query<any>(council, `SELECT * FROM property.venue_booking_cart WHERE id=$1`, [cartId]);
    if (!k) throw new NotFoundException('That booking is not there.');
    if (k.status === 'cancelled') throw new BadRequestException('This booking has been cancelled.');
    const spaces = await this.tenant.query<any>(council, `SELECT * FROM property.venue_booking WHERE cart_id=$1 AND status NOT IN ('cancelled','declined') ORDER BY start_at`, [cartId]);
    for (const b of spaces) if (b.status === 'requested') await this.approve(council, user, b.id, dto);
    if (k.invoice_id) return this.getCart(council, cartId);
    const net = (gross: number, taxable: boolean) => taxable ? this.round2(gross / 1.1) : this.round2(gross);
    const lines: any[] = []; const shares: Array<[string, number]> = [];
    for (const b of spaces) {
      const venue = (await this.tenant.query<any>(council, `SELECT * FROM property.venue WHERE id=$1`, [b.venue_id]))[0];
      const bd = await this.computeFeeBreakdown(council, venue, {
        rateBasis: b.rate_basis, startAt: b.start_at, endAt: b.end_at, feeCategoryId: b.fee_category_id,
        applicationFeePaid: b.application_fee_paid, insuranceMeets: b.insurance_meets, excludeOneOffFees: b.exclude_one_off,
        concessionPct: b.concession_pct, hireFeeOverride: b.fee_override, discountReason: b.discount_reason, bookingId: b.id,
      });
      const when = new Date(b.start_at).toLocaleString('en-AU', { timeZone: 'Australia/Sydney', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
      let share = 0;
      for (const l of bd.lines.filter((x: any) => x.label !== 'Bond' && Math.abs(x.amount) > 0.005)) {
        lines.push({ description: `${l.label}, ${venue?.name || 'venue'} ${when} (${b.booking_number})`, quantity: 1, unitPrice: net(l.amount, l.gstApplies), taxable: l.gstApplies, revenueAccountCode: venue?.revenue_account || '4400' });
        share += Number(l.amount);
      }
      shares.push([b.id, this.round2(share)]);
    }
    if (!lines.length) return this.getCart(council, cartId);
    const inv = await this.ar.createInvoice(council, user, {
      debtorId: await this.debtorForCustomer(council, user, k.customer_id),
      description: `Venue hire ${k.cart_number}: ${spaces.length} spaces${k.event_name ? `, ${k.event_name}` : ''}`, lines,
    });
    await this.tenant.withUser(council, user, async (c) => {
      for (const [bid, share] of shares) await c.query(`UPDATE property.venue_booking SET fee_invoice_id=$2, cart_share=$3 WHERE id=$1`, [bid, inv.id, share]);
      await c.query(`UPDATE property.venue_booking_cart SET status='approved', invoice_id=$2, approved_at=now() WHERE id=$1`, [cartId, inv.id]);
    });
    for (const [bid] of shares) await this.logBookingEvent(council, user, bid, 'Invoiced with the other spaces', `${k.cart_number}`);
    return this.getCart(council, cartId);
  }

  async approve(council: string, user: string | null, id: string, dto: { notes?: string; conditions?: string } = {}) {
    const b = (await this.tenant.query<any>(council, `SELECT * FROM property.venue_booking WHERE id=$1`, [id]))[0];
    if (!b) throw new NotFoundException('Booking not found');
    if (!['requested', 'approved'].includes(b.status)) throw new BadRequestException(`A ${b.status} booking cannot be approved.`);
    // The slot is re-checked in the same transaction as the status change, below —
    // approving is what turns a request into a firm claim on the hall, and raising
    // the AR invoice in between leaves ample room for a second approval to slip in.
    const venue = (await this.tenant.query<any>(council, `SELECT * FROM property.venue WHERE id=$1`, [b.venue_id]))[0];

    // Recompute the exact itemised breakdown from the booking's stored inputs so the
    // invoice ties precisely to what the hirer was quoted (banded hire + supervision,
    // application + insurance from the fee category or the venue).
    const bd = await this.computeFeeBreakdown(council, venue, {
      rateBasis: b.rate_basis, startAt: b.start_at, endAt: b.end_at, feeCategoryId: b.fee_category_id,
      applicationFeePaid: b.application_fee_paid, insuranceMeets: b.insurance_meets, excludeOneOffFees: b.exclude_one_off,
      concessionPct: b.concession_pct, hireFeeOverride: b.fee_override, discountReason: b.discount_reason, bookingId: b.id,
    });
    const applicationFeeAmt = this.round2(bd.applicationFee);
    const insuranceFeeAmt = this.round2(bd.insuranceFee);

    // Raise the fees to AR (its own transaction) if not already invoiced.
    let feeInvoiceId = b.fee_invoice_id;
    // Remember whether THIS call raised the invoice, so the unwind below can tell an
    // invoice it is responsible for from one that was already on the booking before
    // we started (approve is re-entrant on an already-approved booking).
    let invoiceRaisedHere: string | null = null;
    /* BR-21: a space in a multi-space booking is invoiced with the others, once,
       when the whole booking is approved (approveCart). */
    if (!feeInvoiceId && b.customer_id && !b.cart_id) {
      // All these prices are GST-INCLUSIVE (Fees-module convention). AR adds GST
      // on top of a net unit price, so hand it the net and let it re-derive GST —
      // the invoice total then equals the quoted price the hirer was given.
      const net = (gross: number, taxable: boolean) => taxable ? this.round2(gross / 1.1) : this.round2(gross);
      const revenueAccountCode = venue?.revenue_account || '4400';
      // One invoice line per fee line (the refundable Bond is a GL hold, not an AR charge).
      const lines: any[] = bd.lines
        .filter((l: any) => l.label !== 'Bond' && Math.abs(l.amount) > 0.005)
        .map((l: any) => ({ description: `${l.label} — ${venue?.name || 'venue'}`, quantity: 1, unitPrice: net(l.amount, l.gstApplies), taxable: l.gstApplies, revenueAccountCode }));
      if (lines.length) {
        const inv = await this.ar.createInvoice(council, user, {
          debtorId: await this.debtorForCustomer(council, user, b.customer_id),
          description: `Venue hire ${b.booking_number} — ${venue?.name || ''}`.trim(), lines,
        });
        feeInvoiceId = inv.id;
        invoiceRaisedHere = inv.id;
      }
    }

    // Approval is two writes that must stand or fall together, and they cannot share
    // a transaction: ar.createInvoice above has already committed on its own connection
    // by the time the status change below begins.
    //
    // The bond journal and the UPDATE are safe — both run on the one connection inside
    // withSlotGuard, so a clash detected there rolls the pair back together and the
    // booking keeps its previous status with no orphan journal. The gap is the invoice.
    // Without this unwind, a slot taken between the invoice being raised and the status
    // change landing (or any other failure inside the guard) left a committed AR invoice
    // on the hirer's debtor account for a booking still sitting at 'requested' with
    // fee_invoice_id NULL — a charge with nothing pointing at it, unfindable from the
    // booking and unexplainable to the resident. That matters most on the resident path,
    // where portal.service calls approve() inside a try/catch and returns 200 regardless,
    // so nobody is told the approval failed at all.
    //
    // The invoice was created seconds ago and cannot have been receipted, so
    // cancelUnpaidBookingInvoices will always take it; it reverses the GL journal and
    // the debtor balance, leaving the ledger exactly as it was before this call. Only
    // an invoice raised by this call is unwound — never one the booking already had.
    // The original error is then rethrown untouched so the caller still sees the clash.
    const approvalFailure = await this.withSlotGuard(council, user,
      { venueId: b.venue_id, startAt: b.start_at, endAt: b.end_at, excludeId: id,
        message: (ref) => `That time now clashes with ${ref} — cannot approve.` },
      async (c) => {
        let bondJournalId = b.bond_journal_id;
        let bondStatus = b.bond_status;
        if (bondStatus !== 'held' && Number(b.bond_amount) > 0) {
          const j = await this.finance.postSubledgerJournal(c, user, {
            narration: `Bond held — venue hire ${b.booking_number}`, source: 'venue-bond',
            lines: [{ accountCode: VenueService.CASH, debit: Number(b.bond_amount), credit: 0 }, { accountCode: VenueService.BOND, debit: 0, credit: Number(b.bond_amount) }],
          });
          bondJournalId = j.id; bondStatus = 'held';
        }
        await c.query(
          `UPDATE property.venue_booking SET status='approved', approved_by=$2, approved_at=now(), decision_notes=COALESCE($3,decision_notes),
             conditions=COALESCE($4,conditions), fee_invoice_id=$5, bond_journal_id=$6, bond_status=$7,
             application_fee_amount=$8, insurance_fee_amount=$9 WHERE id=$1`,
          [id, user, dto.notes || null, dto.conditions || null, feeInvoiceId || null, bondJournalId || null, bondStatus, applicationFeeAmt, insuranceFeeAmt]);
      }).then(() => null as any, (e: any) => e || new Error('Approval failed'));
    if (approvalFailure) {
      if (invoiceRaisedHere) await this.cancelUnpaidBookingInvoices(council, user, [invoiceRaisedHere]);
      throw approvalFailure;
    }
    await this.logBookingEvent(council, user, id, 'Approved', dto.notes || null);
    const booking = await this.getBooking(council, id);
    // The conditions of hire are what the hirer has to actually do — keys, cleaning,
    // noise, insurance — so when this approval set them, say so and send them to the
    // booking where the full text is. Saying only "approved" leaves the obligations
    // sitting in a field nobody was told to look at.
    const when = this.longWhen(booking.startAt);
    /* …and whether there is now money to pay, which is the whole point of the
       message on an approve-first council. Approval is what raises the hire-fee
       invoice, so until this moment the hirer had nothing payable and a Pay
       button that was correctly absent. A notice that says only "approved" leaves
       them to work out for themselves that the app will now take their card. The
       amount is read AFTER the approval above, so it is the real balance. */
    const owing = await this.bookingFinance(council, id).then((f) => Number(f.outstanding || 0)).catch(() => 0);
    await this.notifyHirer(council, booking, 'booking approved',
      `Your booking of ${booking.venue || 'the venue'}${when ? ` on ${when}` : ''} has been approved.`
      + (owing > 0.005 ? ` The hire fee of ${this.money(owing)} can now be paid in the app.` : '')
      + (dto.conditions ? ' Conditions of hire apply — please open the booking to read them before your event.' : ''),
      { key: 'venue_booking.approved', merge: { outstanding: owing > 0.005 ? this.money(owing) : '' } });
    return booking;
  }

  /**
   * Cancel the AR invoice(s) behind a booking that is being refused or called off,
   * but only where nothing has ever been received against them.
   *
   * A resident booking is auto-approved the moment it is made, and approval raises
   * the hire fee as a real AR invoice against the hirer's debtor account. Staff who
   * then declined or cancelled the booking were only moving its status: the invoice
   * stayed open. The hirer kept a balance for a hall the council refused, could
   * neither see nor pay it from the app (the portal's canPay gates on
   * approved/confirmed), and it aged quietly into the debtors report until somebody
   * chased them for money they never owed.
   *
   * "Nothing received" is decided from total vs balance rather than from the payment
   * register, and that comparison is exact for this purpose: an AR receipt writes the
   * invoice balance down, and refunding that receipt does NOT write it back up
   * (PaymentsService.refund reverses the cash and the revenue and leaves the invoice
   * settled). So total === balance holds only for an invoice that has never been
   * receipted against. It is deliberately conservative in one direction — an invoice
   * part-settled by a credit note also reads as touched and is left alone — because
   * cancelling an invoice that carries a settlement would strand a receipt against a
   * cancelled document and break the debtors-control tie-out that financetest.js and
   * artest.js assert. Where money HAS been taken, the refund path in cancel() is the
   * correct instrument, not cancellation. ar.cancelInvoice re-checks the same rule
   * and refuses a part-paid invoice, so this is belt and braces.
   *
   * This cannot be folded into the caller's status-change transaction: ar.cancelInvoice
   * opens its OWN transaction on its OWN pooled connection (TenantService.withUser),
   * which is exactly how updateBooking's amendment path calls it. Nesting it inside an
   * open venue transaction would hold two connections at once and let a booking wait on
   * an invoice row its own transaction may already be blocking. The callers therefore
   * commit the decision FIRST and tidy the ledger immediately after: if this step fails,
   * the booking is still correctly declined or cancelled and the invoice is still sitting
   * in AR to be cancelled by hand — the recoverable way round. Doing it the other way
   * would risk a live booking whose charge had already been reversed. Failures are
   * swallowed for the same reason updateBooking swallows them: an AR hiccup must never
   * turn a decision that has already been recorded into a 500 for the staff member.
   */
  private async cancelUnpaidBookingInvoices(council: string, user: string | null, invoiceIds: Array<string | null | undefined>): Promise<number> {
    let cancelled = 0;
    for (const invId of invoiceIds) {
      if (!invId) continue;
      const inv = (await this.tenant.query<any>(council,
        `SELECT id, total, balance, status FROM property.ar_invoice WHERE id=$1`, [invId]).catch(() => [] as any[]))[0];
      if (!inv || inv.status === 'cancelled') continue;
      // Anything applied to the invoice makes this a refund problem, not a cancellation one.
      if (Math.abs(Number(inv.total) - Number(inv.balance)) > 0.005) continue;
      const done = await this.ar.cancelInvoice(council, user, invId).then(() => true).catch(() => false);
      if (done) cancelled++;
    }
    return cancelled;
  }

  async decline(council: string, user: string | null, id: string, dto: { notes?: string } = {}) {
    const b = (await this.tenant.query<any>(council, `SELECT status, fee_invoice_id, extra_invoice_id FROM property.venue_booking WHERE id=$1`, [id]))[0];
    if (!b) throw new NotFoundException('Booking not found');
    if (!['requested', 'approved'].includes(b.status)) throw new BadRequestException(`A ${b.status} booking cannot be declined.`);
    // The UPDATE is guarded on the status, so a booking that a racing call moved on
    // (confirmed, cancelled) between the read above and here matches nothing and the
    // decline quietly does nothing. Take the row count so the invoice cancellation
    // below is tied to a decline that actually happened — cancelling the invoice of a
    // booking that is now confirmed and about to be paid would be worse than the bug
    // this is fixing.
    const declined = await this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.venue_booking SET status='declined', decision_notes=$2, approved_by=$3, approved_at=now() WHERE id=$1 AND status IN ('requested','approved')`, [id, dto.notes || null, user]);
      return (r.rowCount || 0) > 0;
    });
    // A declined booking must not leave a charge behind it. Resident bookings are
    // auto-approved at creation, so by the time staff have one in front of them to
    // decline the hire fee has ALWAYS been invoiced — declining used to leave the
    // hirer owing money for a booking the council had just refused, with no way for
    // them to see or pay it. See cancelUnpaidBookingInvoices for why an invoice with
    // a payment against it is left for the refund path, and why this runs after the
    // status change rather than inside its transaction.
    const invoicesCancelled = declined ? await this.cancelUnpaidBookingInvoices(council, user, [b.fee_invoice_id, b.extra_invoice_id]) : 0;
    await this.logBookingEvent(council, user, id, 'Declined',
      [dto.notes || null, invoicesCancelled ? 'Unpaid hire-fee invoice cancelled' : null].filter(Boolean).join(' · ') || null);
    const booking = await this.getBooking(council, id);
    // Only notify where the decline actually landed. A racing call may have moved
    // the booking on (confirmed, cancelled) between the read and the guarded UPDATE,
    // in which case nothing was declined and telling the hirer it was would be a lie.
    //
    // The reason goes in the body. A decision the hirer cannot read is the same as
    // no decision at all — they would simply ring to ask why, which is the call this
    // message exists to save.
    if (declined) {
      const reason = String(dto.notes || '').trim();
      const when = this.longWhen(booking.startAt);
      await this.notifyHirer(council, booking, 'booking declined',
        `Your booking request for ${booking.venue || 'the venue'}${when ? ` on ${when}` : ''} has not been approved.`
        + (reason ? ` Reason: ${reason}` : ' Please contact the council if you would like to discuss it.')
        + (invoicesCancelled ? ' Any hire fee raised for it has been cancelled.' : ''),
        { key: 'venue_booking.declined', merge: { reason } });
    }
    return booking;
  }

  async confirm(council: string, user: string | null, id: string) {
    const b = (await this.tenant.query<any>(council, `SELECT status FROM property.venue_booking WHERE id=$1`, [id]))[0];
    if (!b) throw new NotFoundException('Booking not found');
    if (b.status !== 'approved') throw new BadRequestException('Only an approved booking can be confirmed.');
    await this.tenant.withUser(council, user, async (c) => { await c.query(`UPDATE property.venue_booking SET status='confirmed' WHERE id=$1`, [id]); });
    await this.logBookingEvent(council, user, id, 'Confirmed');
    const booking = await this.getBooking(council, id);
    const when = this.longWhen(booking.startAt);
    await this.notifyHirer(council, booking, 'booking confirmed',
      `Your booking of ${booking.venue || 'the venue'}${when ? ` on ${when}` : ''} is now confirmed. The hall is held for you.`,
      { key: 'venue_booking.confirmed' });
    return booking;
  }

  /** Complete a booking and settle the bond (refund by default, or forfeit to income). */
  async complete(council: string, user: string | null, id: string, dto: { forfeitBond?: boolean; forfeitReason?: string } = {}) {
    const b = (await this.tenant.query<any>(council, `SELECT * FROM property.venue_booking WHERE id=$1`, [id]))[0];
    if (!b) throw new NotFoundException('Booking not found');
    if (!['approved', 'confirmed'].includes(b.status)) throw new BadRequestException(`A ${b.status} booking cannot be completed.`);
    await this.tenant.withUser(council, user, async (c) => {
      let refundJournalId = b.refund_journal_id; let bondStatus = b.bond_status;
      if (b.bond_status === 'held' && Number(b.bond_amount) > 0) {
        if (dto.forfeitBond) {
          const j = await this.finance.postSubledgerJournal(c, user, {
            narration: `Bond forfeited — venue hire ${b.booking_number}`, source: 'venue-bond-forfeit',
            lines: [{ accountCode: VenueService.BOND, debit: Number(b.bond_amount), credit: 0 }, { accountCode: '4400', debit: 0, credit: Number(b.bond_amount) }],
          });
          refundJournalId = j.id; bondStatus = 'forfeited';
        } else {
          const j = await this.finance.postSubledgerJournal(c, user, {
            narration: `Bond refunded — venue hire ${b.booking_number}`, source: 'venue-bond-refund',
            lines: [{ accountCode: VenueService.BOND, debit: Number(b.bond_amount), credit: 0 }, { accountCode: VenueService.CASH, debit: 0, credit: Number(b.bond_amount) }],
          });
          refundJournalId = j.id; bondStatus = 'refunded';
        }
      }
      await c.query(`UPDATE property.venue_booking SET status='completed', refund_journal_id=$2, bond_status=$3 WHERE id=$1`, [id, refundJournalId || null, bondStatus]);
    });
    await this.logBookingEvent(council, user, id, 'Completed',
      Number(b.bond_amount) > 0 ? (dto.forfeitBond ? `Bond forfeited (${this.money(Number(b.bond_amount))})` : `Bond refunded (${this.money(Number(b.bond_amount))})`) : null);
    const booking = await this.getBooking(council, id);
    // What the hirer wants to know on completion is what happened to their bond —
    // it is their money, and whether it is coming back is the whole question.
    const bond = Number(b.bond_amount) || 0;
    await this.notifyHirer(council, booking, 'hire completed',
      `Your hire of ${booking.venue || 'the venue'} is complete. Thank you.`
      + (bond > 0 ? (dto.forfeitBond
        ? ` The ${this.money(bond)} bond has been retained${dto.forfeitReason ? `: ${dto.forfeitReason}` : '.'}`
        : ` Your ${this.money(bond)} bond is being refunded.`) : ''),
      { key: 'venue_booking.completed' });
    return booking;
  }

  async cancel(council: string, user: string | null, id: string, dto: { reason?: string; refundHireFee?: boolean; cancellationFeePct?: number; refundAmount?: number } = {}) {
    const b = (await this.tenant.query<any>(council, `SELECT * FROM property.venue_booking WHERE id=$1`, [id]))[0];
    if (!b) throw new NotFoundException('Booking not found');
    if (['completed', 'cancelled', 'declined'].includes(b.status)) throw new BadRequestException(`A ${b.status} booking cannot be cancelled.`);

    // Refund the hire fee (less any cancellation fee retained) if asked — before we
    // flip the status, while the booking still owns its payments.
    let refundedFee = 0; const refundReceipts: string[] = [];
    if (dto.refundHireFee) {
      const fin = await this.bookingFinance(council, id);
      if (fin.refundableFee > 0.005) {
        const pct = dto.cancellationFeePct != null ? Number(dto.cancellationFeePct) : Number((await this.getSettings(council)).cancellationFeePct || 0);
        const retain = this.round2(Math.max(0, Math.min(100, pct)) / 100 * Number(fin.netPaidFee));
        let want = dto.refundAmount != null && String(dto.refundAmount) !== '' ? this.round2(Number(dto.refundAmount)) : this.round2(Math.max(0, fin.refundableFee - retain));
        /* BR-21: one space of a multi-space booking refunds no more than its share. */
        if (b.cart_id && b.cart_share != null) want = this.round2(Math.min(want, Number(b.cart_share) * (1 - Math.max(0, Math.min(100, pct)) / 100)));
        if (want > 0.005) {
          const done = await this.refundFeeAmount(council, user, id, want, `Cancellation refund — ${dto.reason || 'booking cancelled'}`);
          refundedFee = this.round2(done.reduce((s, r) => s + Number(r.refunded || 0), 0));
          refundReceipts.push(...done.map((r) => r.councilReceipt));
        }
      }
    }

    await this.tenant.withUser(council, user, async (c) => {
      let refundJournalId = b.refund_journal_id; let bondStatus = b.bond_status;
      if (b.bond_status === 'held' && Number(b.bond_amount) > 0) {
        const j = await this.finance.postSubledgerJournal(c, user, {
          narration: `Bond refunded on cancellation — venue hire ${b.booking_number}`, source: 'venue-bond-refund',
          lines: [{ accountCode: VenueService.BOND, debit: Number(b.bond_amount), credit: 0 }, { accountCode: VenueService.CASH, debit: 0, credit: Number(b.bond_amount) }],
        });
        refundJournalId = j.id; bondStatus = 'refunded';
      }
      await c.query(`UPDATE property.venue_booking SET status='cancelled', cancel_reason=$2, refund_journal_id=$3, bond_status=$4 WHERE id=$1`, [id, dto.reason || null, refundJournalId || null, bondStatus]);
    });
    // A cancelled booking with an untouched invoice is the same debt-for-nothing as a
    // declined one — and the commonest way in is the pay-within-2h sweep
    // (expirePendingPayments), which cancels approved-but-unpaid bookings wholesale.
    // Every one of those used to leave its hire-fee invoice open on the hirer's
    // account for a hall they no longer have, invisible to them in the app because
    // canPay gates on approved/confirmed.
    //
    // Only an invoice with nothing received against it is cancelled here. Where a
    // payment was taken, the refund block above is the correct instrument and the
    // invoice stays — cancelling it underneath a receipt would break the
    // debtors-control tie-out. Note that a refund does not restore the invoice
    // balance, so a booking cancelled WITH a refund still reads as settled at this
    // point and is correctly left alone.
    /* BR-21: ONE SPACE OF A MULTI-SPACE BOOKING shares its invoice with the
       others. While another space is still booked the invoice stays, and this
       space's share is credited off it; the last space cancelled cancels the
       invoice as for any booking. */
    let invoicesCancelled = 0; let cartCredited = 0;
    const others = b.cart_id ? Number((await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM property.venue_booking WHERE cart_id=$1 AND id<>$2 AND status NOT IN ('cancelled','declined')`, [b.cart_id, id]))[0]?.n || 0) : 0;
    const invOpen = b.fee_invoice_id ? (await this.tenant.query<any>(council, `SELECT total, balance FROM property.ar_invoice WHERE id=$1 AND status <> 'cancelled'`, [b.fee_invoice_id]))[0] : null;
    const cartInvoiceTouched = !!invOpen && Math.abs(Number(invOpen.total) - Number(invOpen.balance)) > 0.005;
    if (b.cart_id && b.fee_invoice_id && (others > 0 || cartInvoiceTouched)) {
      const inv = (await this.tenant.query<any>(council, `SELECT id, balance, debtor_id FROM property.ar_invoice WHERE id=$1 AND status <> 'cancelled'`, [b.fee_invoice_id]))[0];
      const share = this.round2(Number(b.cart_share || 0));
      const credit = inv ? this.round2(Math.min(share, Number(inv.balance))) : 0;
      if (inv && credit > 0.005) {
        await this.ar.createCreditNote(council, user, { debtorId: inv.debtor_id, invoiceId: inv.id, amount: credit, reason: `Space cancelled from multi-space booking: ${b.booking_number}`, revenueAccountCode: (await this.tenant.query<any>(council, `SELECT revenue_account FROM property.venue WHERE id=$1`, [b.venue_id]))[0]?.revenue_account || '4400' });
        cartCredited = credit;
      }
      invoicesCancelled = await this.cancelUnpaidBookingInvoices(council, user, [b.extra_invoice_id]);
      if (others === 0) await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.venue_booking_cart SET status='cancelled' WHERE id=$1`, [b.cart_id]));
    } else {
      invoicesCancelled = await this.cancelUnpaidBookingInvoices(council, user, [b.fee_invoice_id, b.extra_invoice_id]);
      if (b.cart_id) await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.venue_booking_cart SET status='cancelled' WHERE id=$1`, [b.cart_id]));
    }
    if (cartCredited) await this.logBookingEvent(council, user, id, 'Space credited off the booking invoice', this.money(cartCredited));
    await this.logBookingEvent(council, user, id, 'Cancelled',
      [dto.reason || null,
       refundedFee > 0.005 ? `Hire fee refunded ${this.money(refundedFee)}` : null,
       invoicesCancelled ? 'Unpaid hire-fee invoice cancelled' : null].filter(Boolean).join(' · ') || null);
    const booking = await this.getBooking(council, id);
    // A cancellation is the message a hirer most needs and least expects, so it
    // carries the reason, and the money — a refund taken or a bond released is the
    // hirer's own money moving and they should not have to discover it on a statement.
    const reason = String(dto.reason || '').trim();
    const when = this.longWhen(booking.startAt);
    const bondReleased = b.bond_status === 'held' && Number(b.bond_amount) > 0 ? Number(b.bond_amount) : 0;
    await this.notifyHirer(council, booking, 'booking cancelled',
      `Your booking of ${booking.venue || 'the venue'}${when ? ` on ${when}` : ''} has been cancelled.`
      + (reason ? ` Reason: ${reason}` : '')
      + (refundedFee > 0.005 ? ` A refund of ${this.money(refundedFee)} is being processed.` : '')
      + (bondReleased ? ` Your ${this.money(bondReleased)} bond is being refunded.` : ''),
      { key: 'venue_booking.cancelled', merge: { reason } });
    return { ...booking, refundedFee, refundReceipts };
  }

  // ---- staff take-payment ---------------------------------------------------
  /** The hire-fee invoice status + payments already taken for a booking (for the take-payment panel). */
  async bookingFinance(council: string, id: string) {
    const b = (await this.tenant.query<any>(council,
      `SELECT id, booking_number AS "bookingNumber", status, fee_invoice_id AS "feeInvoiceId", extra_invoice_id AS "extraInvoiceId", hire_fee AS "hireFee",
              bond_amount AS "bondAmount", bond_status AS "bondStatus", customer_id AS "customerId", contact_name AS "contactName",
              application_fee_amount AS "applicationFeeAmount", insurance_fee_amount AS "insuranceFeeAmount",
              payment_option AS "paymentOption", pay_by AS "payBy"
         FROM property.venue_booking WHERE id=$1`, [id]))[0];
    if (!b) throw new NotFoundException('Booking not found');
    const loadInv = async (invId: string) => (await this.tenant.query<any>(council,
      `SELECT id, invoice_number AS "invoiceNumber", total, balance, status, (total - balance) AS "paid" FROM property.ar_invoice WHERE id=$1`, [invId]))[0] || null;
    let invoice: any = b.feeInvoiceId ? await loadInv(b.feeInvoiceId) : null;
    // A supplementary "amendment" invoice (raised when a paid booking's price rose).
    const extraInvoice: any = b.extraInvoiceId ? await loadInv(b.extraInvoiceId) : null;
    const payments = await this.tenant.query<any>(council,
      `SELECT t.id, t.council_receipt AS "councilReceipt", t.action, t.status, t.amount, t.surcharge_amount AS "surchargeAmount",
              t.method, t.gateway_code AS "gateway", t.card_type AS "cardType", t.card_last4 AS "cardLast4", t.is_bond AS "isBond",
              t.refunded_amount AS "refundedAmount", (t.amount - t.refunded_amount) AS "refundable", t.processed_on AS "processedOn", t.notes
         FROM property.payment_transaction t
        WHERE t.module_code='venue' AND t.source_record_id=$1
        ORDER BY t.processed_on DESC`, [id]);
    const outstanding = this.round2((invoice && invoice.status !== 'cancelled' ? Number(invoice.balance) : 0) + (extraInvoice && extraInvoice.status !== 'cancelled' ? Number(extraInvoice.balance) : 0));
    // 'completed' is in the list deliberately. Completing a booking settles the bond,
    // it does not write off the hire fee — a hall that was used and never paid for is
    // exactly the debt a council most wants to collect. Leaving it out made the
    // invoice unpayable by anyone the moment staff marked the hire finished: the
    // Take payment button vanished from the booking, and the resident's canPay (which
    // portal.service derives from this flag) went false, while the invoice stayed open
    // on the debtor's account. The outstanding > 0.005 test still does the real work —
    // a completed booking with nothing owing offers nothing to pay, as before.
    const canTake = ['approved', 'confirmed', 'completed'].includes(b.status) && outstanding > 0.005;
    // Net cash the hirer is currently out of pocket on the hire fee (payments − refunds, excl. bond).
    const netPaidFee = this.round2(payments.filter((p) => !p.isBond).reduce((s, p) => s + Number(p.amount), 0));
    const netPaidBond = this.round2(payments.filter((p) => p.isBond).reduce((s, p) => s + Number(p.amount), 0));
    const refundableFee = this.round2(payments.filter((p) => p.action === 'payment' && p.status === 'approved' && !p.isBond).reduce((s, p) => s + Math.max(0, Number(p.refundable)), 0));
    return { booking: b, invoice, extraInvoice, outstanding, payments, canTake, netPaidFee, netPaidBond, refundableFee, canRefund: refundableFee > 0.005 };
  }

  /** Refund across the booking's approved hire-fee payments (most recent first),
   *  up to `amount` (or the full refundable sum if amount is omitted). Reuses the
   *  payments engine so the GL reversal + register entry are consistent. */
  private async refundFeeAmount(council: string, user: string | null, id: string, amount: number | null, reason?: string) {
    const fin = await this.bookingFinance(council, id);
    const pays = (fin.payments || []).filter((p: any) => p.action === 'payment' && p.status === 'approved' && !p.isBond && Number(p.refundable) > 0.005);
    let want = amount == null ? this.round2(fin.refundableFee) : this.round2(Number(amount));
    if (want <= 0) throw new BadRequestException('Enter a refund amount greater than zero.');
    if (want > this.round2(fin.refundableFee) + 0.0001) throw new BadRequestException(`Refund can’t exceed the ${this.money(fin.refundableFee)} still refundable on this booking.`);
    const done: any[] = [];
    for (const p of pays) {
      if (want <= 0.005) break;
      const take = Math.min(want, this.round2(Number(p.refundable)));
      const r = await this.payments.refund(council, user, p.id, { amount: take, reason });
      done.push(r); want = this.round2(want - take);
    }
    return done;
  }

  /** Refund a booking's hire-fee payment from the booking screen: full, partial or
   *  a custom amount, or a specific transaction (incl. a bond payment). */
  async refundBookingPayment(council: string, user: string | null, id: string, dto: any = {}) {
    const b = (await this.tenant.query<any>(council, `SELECT booking_number FROM property.venue_booking WHERE id=$1`, [id]))[0];
    if (!b) throw new NotFoundException('Booking not found');
    if (dto.transactionId) {
      const refund = await this.payments.refund(council, user, dto.transactionId, { amount: dto.amount, reason: dto.reason });
      await this.logBookingEvent(council, user, id, 'Refund issued', `${this.money(Number(refund?.refunded ?? dto.amount ?? 0))}${dto.reason ? ` · ${dto.reason}` : ''}`);
      return { refunds: [refund], finance: await this.bookingFinance(council, id), booking: await this.getBooking(council, id) };
    }
    const refunds = await this.refundFeeAmount(council, user, id, dto.amount != null && dto.amount !== '' ? Number(dto.amount) : null, dto.reason);
    const refundedTotal = (refunds || []).reduce((s: number, r: any) => s + Number(r?.refunded || 0), 0);
    await this.logBookingEvent(council, user, id, 'Refund issued', `${this.money(refundedTotal)}${dto.reason ? ` · ${dto.reason}` : ''}`);
    return { refunds, finance: await this.bookingFinance(council, id), booking: await this.getBooking(council, id) };
  }

  /** A staff member takes a payment from the hirer against the booking's hire-fee invoice. */
  async takeBookingPayment(council: string, user: string | null, id: string, dto: any = {}) {
    const b = (await this.tenant.query<any>(council, `SELECT * FROM property.venue_booking WHERE id=$1`, [id]))[0];
    if (!b) throw new NotFoundException('Booking not found');
    // Matches bookingFinance's canTake: a completed booking can still be paid, because
    // the debt for a hire that has already happened outlives the hire. Without
    // 'completed' here the finance panel would offer a Take payment button (and the
    // resident app a Pay button) that this method then refused with "Approve the
    // booking before taking a payment" on a booking that was approved long ago.
    // 'declined' and 'cancelled' stay out: their invoices are cancelled, so there is
    // nothing to collect.
    if (!['approved', 'confirmed', 'completed'].includes(b.status)) throw new BadRequestException('Approve the booking before taking a payment.');
    if (!b.fee_invoice_id) throw new BadRequestException('There is no hire-fee invoice to pay on this booking yet.');
    const venue = (await this.tenant.query<any>(council, `SELECT name FROM property.venue WHERE id=$1`, [b.venue_id]))[0];
    const method = dto.method || 'card';
    // Pay whichever invoice still has a balance — the primary hire invoice, or a
    // supplementary "amendment" invoice raised when the booking's price rose.
    const primaryInv = (await this.tenant.query<any>(council, `SELECT id, balance FROM property.ar_invoice WHERE id=$1`, [b.fee_invoice_id]))[0];
    const extraInv = b.extra_invoice_id ? (await this.tenant.query<any>(council, `SELECT id, balance, status FROM property.ar_invoice WHERE id=$1`, [b.extra_invoice_id]))[0] : null;
    const targetInv = (primaryInv && Number(primaryInv.balance) > 0.005) ? primaryInv : (extraInv && extraInv.status !== 'cancelled' && Number(extraInv.balance) > 0.005 ? extraInv : primaryInv);
    const targetInvoiceId = targetInv?.id || b.fee_invoice_id;
    // Card payments attract the council's card surcharge (unless one was passed in
    // explicitly). It's computed on the amount being paid.
    const payAmt = dto.amount != null && dto.amount !== '' ? Number(dto.amount) : Number(targetInv?.balance || 0);
    let surchargeAmount = dto.surchargeAmount;
    if (surchargeAmount == null && method === 'card') {
      const pct = Number((await this.getSettings(council)).cardSurchargePct || 0);
      if (pct > 0 && payAmt > 0) surchargeAmount = this.round2(payAmt * pct / 100);
    }

    // If this is a card payment and a full card number was supplied, run it
    // through the payment gateway (BPOINT) first. The PAN/CVN reach the bank in
    // memory only — we keep just the card type + last 4. A decline is recorded
    // in the register (status 'declined') and is NOT posted to the ledger.
    // A series payment authorises the card once for every date and hands the
    // result in here, so the bank is never asked twice for the same money.
    let gw: any = dto.preAuthorised || null;
    if (!gw && method === 'card' && (dto.cardNumber || dto.hosted === true || dto.hostedReference)) {
      const charge = this.round2(payAmt + (Number(surchargeAmount) || 0));
      const auth = await this.gateway.authoriseCard(council, {
        gatewayCode: dto.gateway || dto.gatewayCode || undefined,
        amount: charge,
        cardNumber: dto.cardNumber, ...hostedFrom(dto), cvn: dto.cvn || dto.cardCvn,
        expiryMonth: dto.expiryMonth, expiryYear: dto.expiryYear,
        cardHolder: dto.cardHolder || b.contact_name || null,
        crn: b.booking_number, reference: b.booking_number,
      });
      gw = auth;
      if (!auth.approved) {
        // Record the declined attempt for the audit trail, then surface it.
        await this.payments.takePayment(council, user, {
          arInvoiceId: targetInvoiceId, amount: payAmt, customerId: b.customer_id,
          cardHolder: dto.cardHolder || b.contact_name || null, method,
          gateway: auth.gatewayCode, cardType: auth.cardType, cardLast4: auth.cardLast4,
          responseCode: auth.responseCode, responseText: auth.responseText,
          surchargeAmount, status: 'declined',
          moduleCode: 'venue', sourceRecordId: id,
          paymentFor: `Venue hire ${b.booking_number} — ${venue?.name || ''}`.trim(),
          regarding: venue?.name || null, notes: dto.notes || null,
        });
        throw new BadRequestException(auth.responseText || 'The card was declined.');
      }
    }

    const res = await this.payments.takePayment(council, user, {
      arInvoiceId: targetInvoiceId,
      amount: dto.amount,
      customerId: b.customer_id,
      cardHolder: dto.cardHolder || b.contact_name || null,
      method,
      gateway: gw?.gatewayCode || dto.gateway || dto.gatewayCode || null,
      cardType: gw?.cardType || dto.cardType || null, cardLast4: gw?.cardLast4 || dto.cardLast4 || null,
      authCode: gw?.authCode || dto.authCode || null,
      bankReceipt: gw?.bankReceipt || dto.bankReceipt || null, bankTransNo: gw?.bankTransNo || dto.bankTransNo || null,
      responseCode: gw?.responseCode || dto.responseCode || null, responseText: gw?.responseText || dto.responseText || null,
      surchargeAmount, status: dto.status,
      moduleCode: 'venue', sourceRecordId: id,
      paymentFor: `Venue hire ${b.booking_number} — ${venue?.name || ''}`.trim(),
      regarding: venue?.name || null,
      notes: dto.notes || null,
    });
    if (dto.status === 'declined') return { payment: res, finance: null, booking: null };
    if (res?.status !== 'declined') await this.logBookingEvent(council, user, id, 'Payment taken', `${this.money(Number(res?.amount ?? payAmt))} · ${method}`);
    const finance = await this.bookingFinance(council, id);
    const booking = await this.getBooking(council, id);
    // A receipt line for money the hirer has just handed over. Raised after the
    // payment is recorded and outside its transaction for the same reason as every
    // other notification here: the receipt is the thing that matters, and a failure
    // to tell them about it must not unwind the payment.
    //
    // A declined card is not a receipt — the money never moved — so nothing is sent
    // for it. (Card declines already throw above; this also covers a caller passing
    // status:'declined' straight through to the register.)
    if (res?.status !== 'declined' && dto.quiet !== true) {
      const paid = this.money(Number(res?.amount ?? payAmt));
      const outstanding = Number((finance as any)?.outstanding ?? NaN);
      await this.notifyHirer(council, booking, `payment of ${paid} received`,
        `We have received ${paid} towards your hire of ${booking.venue || 'the venue'} (booking ${booking.bookingNumber}).`
        + (Number.isFinite(outstanding) && outstanding > 0.005 ? ` ${this.money(outstanding)} remains outstanding.` : '')
        + (res?.councilReceipt ? ` Receipt ${res.councilReceipt}.` : ''),
        { key: 'venue_booking.payment_received', merge: {
          amount: paid,
          // Blank rather than a guessed zero when the finance summary could not
          // be read: a template that prints "Balance: $0.00" to somebody who
          // still owes money has told them something untrue.
          balance: Number.isFinite(outstanding) ? this.money(Math.max(outstanding, 0)) : '',
          receipt: res?.councilReceipt || '',
        } });
    }
    return { payment: res, finance, booking };
  }

  // ---- reconciliation + dashboard ------------------------------------------
  /** Prove the bonds we say we're holding tie to the GL 2500 liability balance. */
  async reconcileBonds(council: string) {
    const held = Number((await this.tenant.query<any>(council, `SELECT COALESCE(sum(bond_amount),0) AS s FROM property.venue_booking WHERE bond_status='held'`))[0].s);
    const gl = Number((await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(e.credit - e.debit),0) AS bal FROM property.gl_entry e JOIN property.gl_account a ON a.id=e.account_id WHERE a.code=$1`, [VenueService.BOND]))[0].bal);
    return { heldByBookings: this.round2(held), glLiability: this.round2(gl), balanced: Math.abs(held - gl) < 0.01 };
  }

  // ---- master / sub hierarchy ----------------------------------------------
  async masters(council: string) {
    const all = await this.listVenues(council) as any[];
    const roots = all.filter((v) => !v.parentId);
    return roots.map((m) => ({ ...m, children: all.filter((v) => v.parentId === m.id) }));
  }

  async financialYears(council: string) {
    return this.tenant.query(council, `SELECT id, code, label, is_current AS "isCurrent" FROM property.financial_year ORDER BY start_date DESC`);
  }

  // ---- configurable fee framework ------------------------------------------
  async feeSections(council: string) {
    const sections = await this.tenant.query<any>(council, `SELECT id, code, name, sort_order AS "sortOrder" FROM property.venue_fee_section WHERE is_active ORDER BY sort_order`);
    const comps = await this.tenant.query<any>(council, `SELECT id, section_id AS "sectionId", code, name, group_label AS "groupLabel", value_type AS "valueType", split_hours AS "splitHours", gst_inc AS "gstInc", sort_order AS "sortOrder" FROM property.venue_fee_component WHERE is_active ORDER BY sort_order`);
    return sections.map((s) => ({ ...s, components: comps.filter((c) => c.sectionId === s.id) }));
  }

  async saveFeeComponent(council: string, user: string | null, dto: any) {
    if (!dto.name || !dto.sectionId) throw new BadRequestException('A fee component needs a name and a section');
    return this.tenant.withUser(council, user, async (c) => {
      const vt = ['amount', 'bond', 'percentage'].includes(dto.valueType) ? dto.valueType : 'amount';
      if (dto.id) {
        await c.query(`UPDATE property.venue_fee_component SET name=$2, group_label=$3, value_type=$4, split_hours=$5, sort_order=$6, is_active=$7 WHERE id=$1`,
          [dto.id, dto.name, dto.groupLabel || null, vt, !!dto.splitHours, Number(dto.sortOrder) || 100, dto.isActive !== false]);
        return { id: dto.id };
      }
      const code = dto.code || `VC_${this.slug(dto.name)}_${(await c.query(`SELECT count(*)::int AS n FROM property.venue_fee_component`)).rows[0].n + 1}`;
      const r = await c.query(`INSERT INTO property.venue_fee_component (section_id, code, name, group_label, value_type, split_hours, sort_order) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [dto.sectionId, code, dto.name, dto.groupLabel || null, vt, !!dto.splitHours, Number(dto.sortOrder) || 100]);
      return { id: r.rows[0].id };
    });
  }

  async deleteFeeComponent(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => { const r = await c.query(`UPDATE property.venue_fee_component SET is_active=false WHERE id=$1`, [id]);
      /* An UPDATE that matched nothing used to answer { ok: true }: the caller
         was told a thing was done that was not done. Same fix as voidVoucher. */
      if (!r.rowCount) throw new NotFoundException('Fee component not found');
      return { ok: true }; });
  }

  /** Create or rename a venue fee SECTION (the grouping a fee line belongs to). */
  async saveFeeSection(council: string, user: string | null, dto: any) {
    if (!dto?.name?.trim()) throw new BadRequestException('A section needs a name');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        await c.query(`UPDATE property.venue_fee_section SET name=$2, sort_order=$3, is_active=$4 WHERE id=$1`,
          [dto.id, dto.name.trim(), Number(dto.sortOrder) || 100, dto.isActive !== false]);
        return { id: dto.id };
      }
      const code = dto.code || `VS_${this.slug(dto.name)}_${(await c.query(`SELECT count(*)::int AS n FROM property.venue_fee_section`)).rows[0].n + 1}`;
      const sort = Number(dto.sortOrder) || ((await c.query(`SELECT COALESCE(max(sort_order),0)+10 AS n FROM property.venue_fee_section`)).rows[0].n);
      const r = await c.query(`INSERT INTO property.venue_fee_section (code, name, sort_order) VALUES ($1,$2,$3) RETURNING id`, [code, dto.name.trim(), sort]);
      return { id: r.rows[0].id };
    });
  }
  async deleteFeeSection(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const used = (await c.query(`SELECT count(*)::int n FROM property.venue_fee_component WHERE section_id=$1 AND is_active`, [id])).rows[0].n;
      if (used > 0) throw new BadRequestException(`This section still has ${used} fee line(s) — remove them first.`);
      await c.query(`UPDATE property.venue_fee_section SET is_active=false WHERE id=$1`, [id]);
      return { ok: true };
    });
  }

  /** Resolve a venue's full fee schedule for a financial year, inheriting a
   *  parent (master) venue's value for any component the venue hasn't set. */
  async venueFeeSchedule(council: string, venueId: string, financialYearId?: string) {
    const fyId = financialYearId || (await this.tenant.query<any>(council, `SELECT id FROM property.financial_year WHERE is_current LIMIT 1`))[0]?.id;
    const chain: string[] = []; const nameById: Record<string, string> = {};
    let cur: string | null = venueId;
    for (let i = 0; i < 12 && cur; i++) {
      const row = (await this.tenant.query<any>(council, `SELECT id, parent_id, name FROM property.venue WHERE id=$1`, [cur]))[0];
      if (!row) break; chain.push(row.id); nameById[row.id] = row.name; cur = row.parent_id;
    }
    const vals = (fyId && chain.length) ? await this.tenant.query<any>(council,
      `SELECT venue_id AS "venueId", component_id AS "componentId", amount, amount_after AS "amountAfter"
         FROM property.venue_fee_value WHERE financial_year_id=$1 AND venue_id = ANY($2::uuid[])`, [fyId, chain]) : [];
    const sections = await this.feeSections(council);
    const resolve = (componentId: string) => {
      for (const vid of chain) {
        const v = vals.find((x: any) => x.venueId === vid && x.componentId === componentId);
        if (v && (v.amount != null || v.amountAfter != null)) return { amount: v.amount == null ? null : Number(v.amount), amountAfter: v.amountAfter == null ? null : Number(v.amountAfter), inherited: vid !== venueId, inheritedFrom: vid !== venueId ? nameById[vid] : null };
      }
      return { amount: null, amountAfter: null, inherited: false, inheritedFrom: null };
    };
    return { financialYearId: fyId, sections: sections.map((s) => ({ ...s, components: s.components.map((c: any) => ({ ...c, ...resolve(c.id) })) })) };
  }

  async saveVenueFees(council: string, user: string | null, venueId: string, financialYearId: string | undefined, values: any[]) {
    const fyId = financialYearId || (await this.tenant.query<any>(council, `SELECT id FROM property.financial_year WHERE is_current LIMIT 1`))[0]?.id;
    if (!fyId) throw new BadRequestException('No financial year is set');
    return this.tenant.withUser(council, user, async (c) => {
      for (const v of (values || [])) {
        if (!v.componentId) continue;
        const amt = (v.amount === '' || v.amount == null) ? null : Number(v.amount);
        const aft = (v.amountAfter === '' || v.amountAfter == null) ? null : Number(v.amountAfter);
        if (amt == null && aft == null) {
          await c.query(`DELETE FROM property.venue_fee_value WHERE venue_id=$1 AND financial_year_id=$2 AND component_id=$3`, [venueId, fyId, v.componentId]);
        } else {
          await c.query(
            `INSERT INTO property.venue_fee_value (venue_id, financial_year_id, component_id, amount, amount_after, created_by)
             VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (venue_id, financial_year_id, component_id) DO UPDATE SET amount=$4, amount_after=$5`,
            [venueId, fyId, v.componentId, amt, aft, user]);
        }
      }
      return { ok: true };
    });
  }

  /** All fields under the same master as `venueId` (or the master's children if it is one), excluding itself. */
  private async siblingFields(council: string, venueId: string): Promise<string[]> {
    const v = (await this.tenant.query<any>(council, `SELECT id, parent_id FROM property.venue WHERE id=$1`, [venueId]))[0];
    if (!v) return [];
    const masterId = v.parent_id || v.id;
    const rows = await this.tenant.query<any>(council, `SELECT id FROM property.venue WHERE (parent_id=$1 OR id=$1) AND id<>$2`, [masterId, venueId]);
    return rows.map((r: any) => r.id);
  }

  /** Copy one venue's fee values (for a FY) onto another, replacing the target's own values. */
  async copyFeesFrom(council: string, user: string | null, toVenueId: string, fromVenueId: string, financialYearId?: string) {
    const fyId = financialYearId || (await this.tenant.query<any>(council, `SELECT id FROM property.financial_year WHERE is_current LIMIT 1`))[0]?.id;
    if (!fyId) throw new BadRequestException('No financial year is set');
    if (!fromVenueId || fromVenueId === toVenueId) throw new BadRequestException('Choose a different venue to copy from');
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(`DELETE FROM property.venue_fee_value WHERE venue_id=$1 AND financial_year_id=$2`, [toVenueId, fyId]);
      const r = await c.query(
        `INSERT INTO property.venue_fee_value (venue_id, financial_year_id, component_id, amount, amount_after, created_by)
         SELECT $1, $2, component_id, amount, amount_after, $4 FROM property.venue_fee_value WHERE venue_id=$3 AND financial_year_id=$2`,
        [toVenueId, fyId, fromVenueId, user]);
      return { copied: r.rowCount };
    });
  }

  /** Push a venue's fee values (for a FY) to every other field under the same master. */
  async applyFeesToFields(council: string, user: string | null, venueId: string, financialYearId?: string) {
    const fyId = financialYearId || (await this.tenant.query<any>(council, `SELECT id FROM property.financial_year WHERE is_current LIMIT 1`))[0]?.id;
    if (!fyId) throw new BadRequestException('No financial year is set');
    const targets = await this.siblingFields(council, venueId);
    return this.tenant.withUser(council, user, async (c) => {
      for (const t of targets) {
        await c.query(`DELETE FROM property.venue_fee_value WHERE venue_id=$1 AND financial_year_id=$2`, [t, fyId]);
        await c.query(
          `INSERT INTO property.venue_fee_value (venue_id, financial_year_id, component_id, amount, amount_after, created_by)
           SELECT $1, $2, component_id, amount, amount_after, $4 FROM property.venue_fee_value WHERE venue_id=$3 AND financial_year_id=$2`,
          [t, fyId, venueId, user]);
      }
      return { applied: targets.length };
    });
  }

  // ---- operating hours ------------------------------------------------------
  async venueHours(council: string, venueId: string) {
    return this.tenant.query(council, `SELECT day_of_week AS "dayOfWeek", open_time AS "openTime", close_time AS "closeTime", is_closed AS "isClosed" FROM property.venue_hours WHERE venue_id=$1 ORDER BY day_of_week`, [venueId]);
  }
  async saveVenueHours(council: string, user: string | null, venueId: string, hours: any[]) {
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(`DELETE FROM property.venue_hours WHERE venue_id=$1`, [venueId]);
      for (const h of (hours || [])) {
        if (h.dayOfWeek == null) continue;
        await c.query(`INSERT INTO property.venue_hours (venue_id, day_of_week, open_time, close_time, is_closed) VALUES ($1,$2,$3,$4,$5)`,
          [venueId, Number(h.dayOfWeek), h.isClosed ? null : (h.openTime || null), h.isClosed ? null : (h.closeTime || null), !!h.isClosed]);
      }
      return { ok: true };
    });
  }

  /**
   * Copy a week of opening hours from one venue onto another.
   *
   * ---- WHY THE SOURCE IS CHECKED BEFORE ANYTHING IS DELETED --------------
   * This used to delete the target's hours and then insert whatever the source
   * had. With a source that has none — a venue nobody has given hours to, one
   * somebody retired, or an id that is simply wrong — that is a DELETE followed
   * by an insert of nothing, and the officer who picked the wrong row in a
   * dropdown has silently lost the week the venue already had. There is no undo
   * on that screen and nothing on it says the week has gone: the table reads
   * empty, and a venue with no hours takes no bookings at all.
   *
   * So the source is read FIRST and the refusal says which of the two things is
   * wrong. Found by covering the route: it was reachable and untested, and the
   * assertion that caught it is the one checking that a bad source leaves the
   * existing week alone.
   */
  async copyHoursFrom(council: string, user: string | null, toVenueId: string, fromVenueId: string) {
    if (!fromVenueId || fromVenueId === toVenueId) throw new BadRequestException('Choose a different venue to copy from');
    return this.tenant.withUser(council, user, async (c) => {
      const src = (await c.query(`SELECT name FROM property.venue WHERE id=$1`, [fromVenueId])).rows[0];
      if (!src) throw new NotFoundException('The venue you are copying from no longer exists. Nothing has been changed.');
      const have = Number((await c.query(
        `SELECT count(*)::int AS n FROM property.venue_hours WHERE venue_id=$1`, [fromVenueId])).rows[0].n);
      if (!have) {
        throw new BadRequestException(
          `${src.name} has no opening hours of its own, so there is nothing to copy. `
          + 'Set its week first, or set this venue\'s hours directly. Nothing has been changed.');
      }
      await c.query(`DELETE FROM property.venue_hours WHERE venue_id=$1`, [toVenueId]);
      const r = await c.query(
        `INSERT INTO property.venue_hours (venue_id, day_of_week, open_time, close_time, is_closed)
         SELECT $1, day_of_week, open_time, close_time, is_closed FROM property.venue_hours WHERE venue_id=$2`, [toVenueId, fromVenueId]);
      return { copied: r.rowCount };
    });
  }

  async applyHoursToFields(council: string, user: string | null, venueId: string) {
    const targets = await this.siblingFields(council, venueId);
    return this.tenant.withUser(council, user, async (c) => {
      for (const t of targets) {
        await c.query(`DELETE FROM property.venue_hours WHERE venue_id=$1`, [t]);
        await c.query(
          `INSERT INTO property.venue_hours (venue_id, day_of_week, open_time, close_time, is_closed)
           SELECT $1, day_of_week, open_time, close_time, is_closed FROM property.venue_hours WHERE venue_id=$2`, [t, venueId]);
      }
      return { applied: targets.length };
    });
  }

  // ---- worklists ------------------------------------------------------------
  /** Bookable venues/fields missing operating hours or a fee schedule for the current FY. */
  async incomplete(council: string) {
    const fyId = (await this.tenant.query<any>(council, `SELECT id FROM property.financial_year WHERE is_current LIMIT 1`))[0]?.id;
    const rows = await this.tenant.query<any>(council,
      `SELECT v.id, v.name, v.facility_type AS "facilityType", (SELECT name FROM property.venue p WHERE p.id=v.parent_id) AS "parentName",
              (SELECT count(*)::int FROM property.venue_hours h WHERE h.venue_id=v.id) AS "hoursCount"
         FROM property.venue v WHERE v.is_active AND v.is_bookable ORDER BY v.name`);
    const out: any[] = [];
    for (const v of rows) {
      const sched = await this.venueFeeSchedule(council, v.id, fyId);
      const hasFee = sched.sections.some((s: any) => s.components.some((c: any) => c.amount != null || c.amountAfter != null));
      const missingHours = v.hoursCount === 0;
      const missingFees = !hasFee;
      if (missingHours || missingFees) out.push({ id: v.id, name: v.name, facilityType: v.facilityType, parentName: v.parentName, missingHours, missingFees });
    }
    return out;
  }

  /** Booking + revenue breakdown per venue / field (grouped by master). */
  async breakdown(council: string) {
    return this.tenant.query(council,
      `SELECT v.id, v.name, v.facility_type AS "facilityType", v.is_bookable AS "isBookable",
              (SELECT name FROM property.venue p WHERE p.id=v.parent_id) AS "parentName",
              (SELECT count(*)::int FROM property.venue_booking b WHERE b.venue_id=v.id AND b.status NOT IN ('cancelled','declined')) AS "bookings",
              (SELECT COALESCE(sum(hire_fee),0) FROM property.venue_booking b WHERE b.venue_id=v.id AND b.status IN ('approved','confirmed','completed')) AS "feeValue",
              (SELECT COALESCE(sum(bond_amount),0) FROM property.venue_booking b WHERE b.venue_id=v.id AND b.bond_status='held') AS "bondsHeld"
         FROM property.venue v WHERE v.is_active
        ORDER BY COALESCE((SELECT name FROM property.venue p WHERE p.id=v.parent_id), v.name), v.parent_id NULLS FIRST, v.name`);
  }

  // ---- configurable types (Facility / Event) + map -------------------------
  private typeTable(kind: 'facility' | 'event' | 'venue') { return kind === 'event' ? 'property.venue_event_type' : kind === 'venue' ? 'property.venue_type' : 'property.venue_facility_type'; }
  // Facility/Event/Venue lookups now carry a description (all three) and, for
  // event types, a sports season. Each row also reports how many live records
  // use it, so staff don't retire a type that's in service unawares.
  async listFacilityTypes(council: string) {
    return this.tenant.query(council,
      `SELECT t.id, t.name, t.description, t.sort_order AS "sortOrder", t.is_active AS "isActive",
              (SELECT count(*)::int FROM property.venue v WHERE v.facility_type=t.name AND v.is_active) AS "usageCount"
         FROM property.venue_facility_type t WHERE t.is_active ORDER BY t.sort_order, t.name`); }
  async listEventTypes(council: string) {
    return this.tenant.query(council,
      `SELECT t.id, t.name, t.description, t.sports_season AS "sportsSeason", t.sort_order AS "sortOrder", t.is_active AS "isActive",
              (SELECT count(*)::int FROM property.venue_booking b WHERE b.event_type=t.name AND b.status NOT IN ('cancelled','declined')) AS "usageCount"
         FROM property.venue_event_type t WHERE t.is_active ORDER BY t.sort_order, t.name`); }
  async listVenueTypes(council: string) {
    return this.tenant.query(council,
      `SELECT id, name, description, sort_order AS "sortOrder", is_active AS "isActive", 0 AS "usageCount"
         FROM property.venue_type WHERE is_active ORDER BY sort_order, name`); }
  async saveType(council: string, user: string | null, kind: 'facility' | 'event' | 'venue', dto: any) {
    const table = this.typeTable(kind);
    if (!dto.name) throw new BadRequestException('A type needs a name');
    const desc = dto.description ? String(dto.description).trim() || null : null;
    const season = kind === 'event' ? (dto.sportsSeason ? String(dto.sportsSeason).trim() || null : null) : null;
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        if (kind === 'event') await c.query(`UPDATE ${table} SET name=$2, description=$3, sports_season=$4, sort_order=$5, is_active=$6 WHERE id=$1`, [dto.id, dto.name, desc, season, Number(dto.sortOrder) || 100, dto.isActive !== false]);
        else await c.query(`UPDATE ${table} SET name=$2, description=$3, sort_order=$4, is_active=$5 WHERE id=$1`, [dto.id, dto.name, desc, Number(dto.sortOrder) || 100, dto.isActive !== false]);
        return { id: dto.id };
      }
      if (kind === 'event') {
        const r = await c.query(`INSERT INTO ${table} (name, description, sports_season, sort_order) VALUES ($1,$2,$3,$4) ON CONFLICT (name) DO UPDATE SET is_active=true, description=EXCLUDED.description, sports_season=EXCLUDED.sports_season RETURNING id`, [dto.name, desc, season, Number(dto.sortOrder) || 100]);
        return { id: r.rows[0].id };
      }
      const r = await c.query(`INSERT INTO ${table} (name, description, sort_order) VALUES ($1,$2,$3) ON CONFLICT (name) DO UPDATE SET is_active=true, description=EXCLUDED.description RETURNING id`, [dto.name, desc, Number(dto.sortOrder) || 100]);
      return { id: r.rows[0].id };
    });
  }
  async deleteType(council: string, user: string | null, kind: 'facility' | 'event' | 'venue', id: string) {
    const table = this.typeTable(kind);
    return this.tenant.withUser(council, user, async (c) => { const r = await c.query(`UPDATE ${table} SET is_active=false WHERE id=$1`, [id]);
      /* An UPDATE that matched nothing used to answer { ok: true }: the caller
         was told a thing was done that was not done. Same fix as voidVoucher. */
      if (!r.rowCount) throw new NotFoundException('Type not found');
      return { ok: true }; });
  }
  /** Venues with coordinates, for the map. */
  async mapVenues(council: string) {
    return this.tenant.query(council,
      `SELECT id, name, facility_type AS "facilityType", category, location_text AS "locationText", latitude, longitude, is_bookable AS "isBookable",
              (SELECT name FROM property.venue p WHERE p.id=v.parent_id) AS "parentName"
         FROM property.venue v WHERE is_active AND latitude IS NOT NULL AND longitude IS NOT NULL ORDER BY name`);
  }

  async summary(council: string) {
    await this.expireHolds(council).catch(() => {});
    const s = (await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE status='requested')::int AS requested,
              count(*) FILTER (WHERE status IN ('approved','confirmed'))::int AS confirmed,
              count(*) FILTER (WHERE status='tentative' AND (hold_expires_at IS NULL OR hold_expires_at > now()))::int AS tentative,
              count(*) FILTER (WHERE status='completed')::int AS completed,
              count(*)::int AS total,
              COALESCE(sum(hire_fee) FILTER (WHERE status IN ('approved','confirmed','completed')),0) AS "feeValue",
              COALESCE(sum(bond_amount) FILTER (WHERE bond_status='held'),0) AS "bondsHeld"
         FROM property.venue_booking`))[0];
    return s;
  }

  /** iConcierge-style bookings dashboard: KPI banners, lodged-by + breakdown
   *  donuts, and a monthly confirmed-bookings trend. Optionally scoped to one venue. */
  async dashboard(council: string, opts: { from?: string; to?: string; venueId?: string } = {}) {
    await this.expireHolds(council).catch(() => {});
    const from = opts.from || null, to = opts.to || null, vid = opts.venueId || null;
    const inRange = `($1::date IS NULL OR b.created_at::date >= $1) AND ($2::date IS NULL OR b.created_at::date <= $2)`;
    const forVenue = `($3::uuid IS NULL OR b.venue_id = $3)`;
    const p = [from, to, vid];
    const k = (await this.tenant.query<any>(council,
      `SELECT
         count(*) FILTER (WHERE ${inRange} AND ${forVenue})::int AS received,
         count(*) FILTER (WHERE b.status IN ('approved','confirmed','completed') AND ${forVenue})::int AS confirmed,
         count(*) FILTER (WHERE b.status='tentative' AND (b.hold_expires_at IS NULL OR b.hold_expires_at > now()) AND ${forVenue})::int AS tentative
       FROM property.venue_booking b`, p))[0];
    // Venue population counts (halls & community centres vs parks & sportsfields).
    const vc = (await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE COALESCE(is_bookable,true))::int AS all_venues,
              count(*) FILTER (WHERE COALESCE(is_bookable,true) AND (facility_type ~* 'hall|room|centre|community|meeting' OR category ~* 'hall|room|centre|community|meeting'))::int AS halls,
              count(*) FILTER (WHERE COALESCE(is_bookable,true) AND (facility_type ~* 'park|sport|field|oval|ground|reserve|pavilion' OR category ~* 'park|sport|field|oval|ground|reserve|pavilion'))::int AS parks
         FROM property.venue WHERE is_active`))[0];
    const lodged = (await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE b.created_by IS NULL)::int AS customer, count(*) FILTER (WHERE b.created_by IS NOT NULL)::int AS staff
         FROM property.venue_booking b WHERE ${inRange} AND ${forVenue}`, p))[0];
    const breakdown = await this.tenant.query<any>(council,
      `SELECT v.id, v.name AS "label", count(*)::int AS "value"
         FROM property.venue_booking b JOIN property.venue v ON v.id=b.venue_id
        WHERE ${inRange} AND ${forVenue}
        GROUP BY v.id, v.name ORDER BY count(*) DESC LIMIT 7`, p);
    const forVenueM = `($1::uuid IS NULL OR b.venue_id = $1)`;
    /* One bounded scan grouped by month with filtered counts, rather than
       eighteen correlated aggregate passes. Same rewrite and same reason as the
       service request and customer dashboards. */
    const monthRows = await this.tenant.query<any>(council,
      `SELECT to_char(date_trunc('month', b.created_at),'YYYY-MM') AS ym,
              count(*)::int AS received,
              count(*) FILTER (WHERE b.status IN ('approved','confirmed','completed'))::int AS confirmed,
              count(*) FILTER (WHERE b.status = 'tentative')::int AS tentative
         FROM property.venue_booking b
        WHERE b.created_at >= date_trunc('month', now()) - interval '5 months' AND ${forVenueM}
        GROUP BY 1`, [vid]);
    const byYm = new Map(monthRows.map((r: any) => [r.ym, r]));
    const MONTH_LABEL = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const nowD = new Date();
    const monthly = Array.from({ length: 6 }, (_v, i) => {
      const dt = new Date(nowD.getFullYear(), nowD.getMonth() - (5 - i), 1);
      const ym = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
      const r: any = byYm.get(ym);
      return { label: MONTH_LABEL[dt.getMonth()], received: Number(r?.received || 0), confirmed: Number(r?.confirmed || 0), tentative: Number(r?.tentative || 0) };
    });
    return {
      kpis: {
        received: Number(k.received), confirmed: Number(k.confirmed), tentative: Number(k.tentative),
        allVenues: Number(vc.all_venues), halls: Number(vc.halls), parks: Number(vc.parks),
      },
      lodgedBy: { customer: Number(lodged.customer), staff: Number(lodged.staff) },
      breakdown: breakdown.map((r) => ({ id: r.id, label: r.label, value: Number(r.value) })),
      monthly: monthly.map((m) => ({ label: m.label, received: Number(m.received), confirmed: Number(m.confirmed), tentative: Number(m.tentative) })),
    };
  }
}
