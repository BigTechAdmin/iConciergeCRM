import { zAddDays, zDayDiff, zInstant, zParts } from './venue-time';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { ArService } from '../ar/ar.service';
import { VenueService } from './venue.service';
import { VenuePricingService } from './venue-pricing.service';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * VENUE HIRE: TERMS, PRICING RULES, RESOURCES, CLOSURES, CHANGES AND DIRECT
 * CONFIRMATION (M18 BR-01 to BR-04, BR-06, BR-07, BR-17; migration 0397)
 * ========================================================================== */
const LIVE = `('requested','approved','confirmed','tentative')`;

@Injectable()
export class VenueExtrasService {
  constructor(private readonly tenant: TenantService, private readonly venue: VenueService, private readonly pricing: VenuePricingService, private readonly ar: ArService) {}

  /* ---- BR-20: copy a booking to new dates ------------------------------------------- */
  /** The same venue, times, hirer, details and resources on each new date,
   *  priced at today's rates and through the same clash, closure and approval
   *  checks a new booking goes through. A date that cannot be booked is listed
   *  with the reason and the rest are still made. */
  async copyBooking(council: string, user: string | null, id: string, dto: any) {
    const dates: string[] = Array.isArray(dto?.dates) ? dto.dates.map(String).filter((d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d)) : [];
    if (!dates.length) throw new BadRequestException('Give the new date or dates to copy the booking to.');
    if (dates.length > 52) throw new BadRequestException('Copy to at most 52 dates at once.');
    const [b] = await this.tenant.query<any>(council,
      `SELECT b.* FROM property.venue_booking b WHERE b.id::text=$1 OR lower(b.booking_number)=lower($1) LIMIT 1`, [String(id || '').trim()]);
    if (!b) throw new NotFoundException('That booking does not exist.');
    id = b.id;
    const res = await this.tenant.query<any>(council, `SELECT resource_id AS "resourceId", quantity FROM property.venue_booking_resource WHERE booking_id=$1`, [id]);
    const made: any[] = [], refused: any[] = [];
    for (const d of [...new Set(dates)].sort()) {
      // The same council-clock times on the new date (venue-time.ts): the
      // database's and the server's time zones play no part in it.
      const zs = zParts(b.start_at), ze = zParts(b.end_at);
      const endDate = zAddDays(d, zDayDiff(zs.ymd, ze.ymd));
      const payload: any = {
        venueId: b.venue_id, customerId: b.customer_id, feeCategoryId: b.fee_category_id, startAt: zInstant(d, zs.minutes).toISOString(), endAt: zInstant(endDate, ze.minutes).toISOString(),
        attendees: b.attendees, eventName: b.event_name, eventDescription: b.event_description, purpose: b.purpose, eventType: b.event_type,
        rateBasis: b.rate_basis, intakeData: b.intake_data || {}, contactName: b.contact_name, contactPhone: b.contact_phone, conditions: b.conditions,
        propertyId: b.property_id, resources: res,
      };
      try {
        const r: any = await this.venue.saveBooking(council, user, payload);
        const newId = r?.id;
        if (newId && res.length) await this.setBookingResources(council, user, newId, res).catch((e: any) => refused.push({ date: d, why: `Booked, but its resources could not be added: ${e?.message || e}` }));
        made.push({ date: d, id: newId, bookingNumber: r?.bookingNumber || null, status: r?.status || null });
      } catch (e: any) { refused.push({ date: d, why: e?.message || String(e) }); }
    }
    if (made.length) await this.venue.logBookingEvent(council, user, id, 'copied', `Copied to ${made.map((m) => m.date).join(', ')}`).catch(() => undefined);
    return { from: b.booking_number, made, refused };
  }

  /* ---- BR-01 and BR-06: terms --------------------------------------------------------- */
  terms(council: string, q: any = {}) {
    return this.tenant.query(council,
      `SELECT t.id, t.venue_id AS "venueId", v.name AS venue, t.fee_category_id AS "feeCategoryId", fc.name AS "hirerType", t.title, t.body, t.version, t.is_current AS "isCurrent", t.effective_from::text AS "effectiveFrom", t.created_at AS "createdAt"
         FROM property.venue_terms t LEFT JOIN property.venue v ON v.id=t.venue_id LEFT JOIN property.venue_fee_category fc ON fc.id=t.fee_category_id
        WHERE ($1::boolean IS NOT TRUE OR t.is_current) ORDER BY v.name NULLS FIRST, fc.name NULLS FIRST, t.version DESC`, [q.current === 'true' ? true : null]);
  }
  /** A new version of the terms for a venue and hirer type (either may be
   *  empty for every venue or every hirer type). The previous version stays on
   *  record, and on every booking that accepted it. */
  async saveTerms(council: string, user: string | null, dto: any) {
    if (!String(dto.title || '').trim() || !String(dto.body || '').trim()) throw new BadRequestException('Give the terms a title and their wording.');
    return this.tenant.withUser(council, user, async (c) => {
      const prev = (await c.query(`SELECT max(version) AS v FROM property.venue_terms WHERE venue_id IS NOT DISTINCT FROM $1 AND fee_category_id IS NOT DISTINCT FROM $2`, [dto.venueId || null, dto.feeCategoryId || null])).rows[0];
      await c.query(`UPDATE property.venue_terms SET is_current=false WHERE venue_id IS NOT DISTINCT FROM $1 AND fee_category_id IS NOT DISTINCT FROM $2 AND is_current`, [dto.venueId || null, dto.feeCategoryId || null]);
      const v = Number(prev?.v || 0) + 1;
      const id = (await c.query(`INSERT INTO property.venue_terms (venue_id, fee_category_id, title, body, version, effective_from, created_by) VALUES ($1,$2,$3,$4,$5,COALESCE($6::date, current_date),$7) RETURNING id`,
        [dto.venueId || null, dto.feeCategoryId || null, String(dto.title).trim(), String(dto.body).trim(), v, dto.effectiveFrom || null, user])).rows[0].id;
      return { id, version: v };
    });
  }
  /** The terms a hirer of this type booking this venue is shown: the venue
   *  and hirer type's own, else the venue's, else the hirer type's for every
   *  venue, else the council's. */
  async termsFor(council: string, venueId: string, feeCategoryId: string | null) {
    const [t] = await this.tenant.query<any>(council,
      `SELECT id, title, body, version, venue_id AS "venueId", fee_category_id AS "feeCategoryId" FROM property.venue_terms
        WHERE is_current AND (venue_id=$1 OR venue_id IS NULL) AND (fee_category_id=$2 OR fee_category_id IS NULL)
        ORDER BY (venue_id IS NULL), (fee_category_id IS NULL) LIMIT 1`, [venueId, feeCategoryId || null]);
    return t || null;
  }
  /** Records that a booking's hirer accepted the current terms. A version that
   *  is not the current one for this venue and hirer type is refused. */
  async acceptTerms(council: string, bookingId: string, termsId: string, who: { userId?: string | null; customerId?: string | null; ip?: string | null }) {
    const [b] = await this.tenant.query<any>(council, `SELECT id, venue_id, fee_category_id FROM property.venue_booking WHERE id=$1`, [bookingId]);
    if (!b) throw new NotFoundException('There is no such booking.');
    const cur = await this.termsFor(council, b.venue_id, b.fee_category_id);
    if (!cur) return { accepted: false, reason: 'No terms apply to this booking.' };
    if (cur.id !== termsId) throw new BadRequestException('Those are not the current terms for this venue. Read the current terms and accept them.');
    await this.tenant.withUser(council, who.userId || null, (c) => c.query(
      `INSERT INTO property.venue_booking_terms (booking_id, terms_id, version, title, accepted_by_user, accepted_by_customer, accepted_ip) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (booking_id, terms_id) DO NOTHING`,
      [bookingId, cur.id, cur.version, cur.title, who.userId || null, who.customerId || null, who.ip || null]));
    return { accepted: true, version: cur.version };
  }
  bookingTerms(council: string, bookingId: string) {
    return this.tenant.query(council, `SELECT bt.terms_id AS "termsId", bt.version, bt.title, bt.accepted_at AS "acceptedAt", bt.accepted_ip AS "acceptedIp", u.display_name AS "acceptedByStaff", cu.full_name AS "acceptedByHirer", t.body
      FROM property.venue_booking_terms bt JOIN property.venue_terms t ON t.id=bt.terms_id LEFT JOIN platform.app_user u ON u.id=bt.accepted_by_user LEFT JOIN property.customer cu ON cu.id=bt.accepted_by_customer WHERE bt.booking_id=$1 ORDER BY bt.accepted_at`, [bookingId]);
  }

  /* ---- BR-02: pricing rules ------------------------------------------------------------ */
  pricingRules(council: string) {
    return this.tenant.query(council,
      `SELECT r.id, r.venue_id AS "venueId", v.name AS venue, r.fee_category_id AS "feeCategoryId", fc.name AS "hirerType", r.name, r.kind, r.days_of_week AS "daysOfWeek",
              to_char(r.time_from,'HH24:MI') AS "timeFrom", to_char(r.time_to,'HH24:MI') AS "timeTo", r.date_from::text AS "dateFrom", r.date_to::text AS "dateTo", r.percent, r.amount, r.hours, r.is_active AS "isActive", r.sort_order AS "sortOrder"
         FROM property.venue_pricing_rule r LEFT JOIN property.venue v ON v.id=r.venue_id LEFT JOIN property.venue_fee_category fc ON fc.id=r.fee_category_id ORDER BY r.sort_order, r.name`);
  }
  async savePricingRule(council: string, user: string | null, dto: any) {
    const kind = dto.kind;
    if (!['surcharge', 'discount', 'minimum', 'package'].includes(kind)) throw new BadRequestException('A pricing rule is a surcharge, a discount, a minimum hire or a package.');
    if (!String(dto.name || '').trim()) throw new BadRequestException('Name the rule; the name is the reason shown on the quote.');
    const n = (v: any): number => (v == null || v === "" ? NaN : Number(v));
    const nv = (v: any): number | null => (v == null || v === "" ? null : Number(v));
    const days = Array.isArray(dto.daysOfWeek) ? dto.daysOfWeek.map(Number).filter((d: number) => d >= 0 && d <= 6) : null;
    const tm = (t: any) => (t && /^\d{1,2}:\d{2}$/.test(t) ? t : null);
    if (kind === 'surcharge' && !(n(dto.percent) || 0)) throw new BadRequestException('A surcharge is a percentage on the hours in its window.');
    if (kind === 'surcharge' && !days?.length && !tm(dto.timeFrom) && !tm(dto.timeTo) && !dto.dateFrom && !dto.dateTo) throw new BadRequestException('Say when the surcharge applies: days, a time of day or a date range.');
    if (kind === 'discount' && !(n(dto.percent) > 0) && !(n(dto.amount) > 0)) throw new BadRequestException('A discount is a percentage or an amount off.');
    if (kind === 'discount' && !dto.feeCategoryId) throw new BadRequestException('A discount is for a hirer type.');
    if (kind === 'minimum' && !(n(dto.hours) > 0)) throw new BadRequestException('A minimum hire is a number of hours.');
    if (kind === 'package' && (!(n(dto.hours) > 0) || !(n(dto.amount) > 0))) throw new BadRequestException('A package is a price for a number of hours or more.');
    return this.tenant.withUser(council, user, async (c) => {
      const vals = [dto.venueId || null, dto.feeCategoryId || null, String(dto.name).trim(), kind, days?.length ? days : null, tm(dto.timeFrom), tm(dto.timeTo), dto.dateFrom || null, dto.dateTo || null, nv(dto.percent), nv(dto.amount), nv(dto.hours), dto.isActive !== false, Number(dto.sortOrder || 100)];
      if (dto.id) {
        const r = await c.query(`UPDATE property.venue_pricing_rule SET venue_id=$2, fee_category_id=$3, name=$4, kind=$5, days_of_week=$6, time_from=$7, time_to=$8, date_from=$9, date_to=$10, percent=$11, amount=$12, hours=$13, is_active=$14, sort_order=$15 WHERE id=$1`, [dto.id, ...vals]);
        if (!r.rowCount) throw new NotFoundException('There is no such rule.');
        return { id: dto.id };
      }
      return { id: (await c.query(`INSERT INTO property.venue_pricing_rule (venue_id, fee_category_id, name, kind, days_of_week, time_from, time_to, date_from, date_to, percent, amount, hours, is_active, sort_order) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`, vals)).rows[0].id };
    });
  }

  /* ---- BR-03: resources ------------------------------------------------------------- */
  resources(council: string, q: any = {}) {
    return this.tenant.query(council,
      `SELECT r.id, r.venue_id AS "venueId", v.name AS venue, r.name, r.category, r.quantity, r.unit_price AS "unitPrice", r.price_basis AS "priceBasis", r.taxable,
              r.setup_minutes AS "setupMinutes", r.packdown_minutes AS "packdownMinutes", r.staff_only AS "staffOnly", r.is_active AS "isActive"
         FROM property.venue_resource r LEFT JOIN property.venue v ON v.id=r.venue_id
        WHERE ($1::uuid IS NULL OR r.venue_id=$1 OR r.venue_id IS NULL) AND ($2::boolean IS NOT TRUE OR (NOT r.staff_only AND r.is_active)) ORDER BY v.name NULLS FIRST, r.category, r.name`,
      [q.venueId || null, q.forHirer === true || q.forHirer === 'true' ? true : null]);
  }
  async saveResource(council: string, user: string | null, dto: any) {
    if (!String(dto.name || '').trim()) throw new BadRequestException('Name the resource.');
    const qty = Number(dto.quantity ?? 1), price = Number(dto.unitPrice ?? 0);
    if (!(qty >= 0) || !(price >= 0)) throw new BadRequestException('The quantity and price are numbers, neither below nothing.');
    if (dto.priceBasis && !['booking', 'hour', 'day'].includes(dto.priceBasis)) throw new BadRequestException('A resource is priced per booking, per hour or per day.');
    return this.tenant.withUser(council, user, async (c) => {
      const vals = [dto.venueId || null, String(dto.name).trim(), dto.category || 'equipment', Math.floor(qty), r2(price), dto.priceBasis || 'booking', dto.taxable !== false, Number(dto.setupMinutes || 0), Number(dto.packdownMinutes || 0), !!dto.staffOnly, dto.isActive !== false];
      if (dto.id) {
        const r = await c.query(`UPDATE property.venue_resource SET venue_id=$2, name=$3, category=$4, quantity=$5, unit_price=$6, price_basis=$7, taxable=$8, setup_minutes=$9, packdown_minutes=$10, staff_only=$11, is_active=$12 WHERE id=$1`, [dto.id, ...vals]);
        if (!r.rowCount) throw new NotFoundException('There is no such resource.');
        return { id: dto.id };
      }
      return { id: (await c.query(`INSERT INTO property.venue_resource (venue_id, name, category, quantity, unit_price, price_basis, taxable, setup_minutes, packdown_minutes, staff_only, is_active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`, vals).catch((e: any) => {
        if (e?.code === '23514') throw new BadRequestException('That category is not one of equipment, furniture, AV, catering equipment, marquee, staff or other.'); throw e; })).rows[0].id };
    });
  }
  bookingResources(council: string, bookingId: string) {
    return this.tenant.query(council, `SELECT br.resource_id AS "resourceId", r.name, r.category, br.quantity, br.note, r.unit_price AS "unitPrice", r.price_basis AS "priceBasis"
      FROM property.venue_booking_resource br JOIN property.venue_resource r ON r.id=br.resource_id WHERE br.booking_id=$1 ORDER BY r.name`, [bookingId]);
  }
  /** Sets what a booking has (replacing what it had). Refused when more are
   *  asked for than are free across the bookings that overlap it; a resource
   *  only staff may book is refused for a hirer. A booking already invoiced has
   *  any change in cost raised as an adjustment. */
  async setBookingResources(council: string, user: string | null, bookingId: string, items: any[], opts: { byHirer?: boolean } = {}) {
    const clean = (Array.isArray(items) ? items : []).filter((i) => i?.resourceId && Number(i.quantity) > 0).map((i) => ({ resourceId: i.resourceId, quantity: Math.floor(Number(i.quantity)), note: i.note || null }));
    const [b] = await this.tenant.query<any>(council, `SELECT * FROM property.venue_booking WHERE id=$1`, [bookingId]);
    if (!b) throw new NotFoundException('There is no such booking.');
    if (['cancelled', 'declined', 'completed', 'lapsed'].includes(b.status)) throw new ConflictException(`A ${b.status} booking cannot change its resources.`);
    if (opts.byHirer && clean.length) {
      const so = await this.tenant.query<any>(council, `SELECT name FROM property.venue_resource WHERE id = ANY($1::uuid[]) AND (staff_only OR NOT is_active)`, [clean.map((i) => i.resourceId)]);
      if (so.length) throw new ForbiddenException(`${so.map((x) => x.name).join(', ')} can be arranged only by council staff.`);
    }
    const before = await this.pricing.resourceLines(council, { bookingId, startAt: b.start_at, endAt: b.end_at });
    await this.tenant.withUser(council, user, async (c) => {
      await this.pricing.assertAvailable(council, c, { bookingId, items: clean, startAt: b.start_at, endAt: b.end_at });
      await c.query(`DELETE FROM property.venue_booking_resource WHERE booking_id=$1`, [bookingId]);
      for (const i of clean) await c.query(`INSERT INTO property.venue_booking_resource (booking_id, resource_id, quantity, note) VALUES ($1,$2,$3,$4)`, [bookingId, i.resourceId, i.quantity, i.note]);
    });
    const after = await this.pricing.resourceLines(council, { bookingId, startAt: b.start_at, endAt: b.end_at });
    const delta = r2(after.reduce((t, l) => t + l.amount, 0) - before.reduce((t, l) => t + l.amount, 0));
    let invoiceId: string | null = null;
    if (b.fee_invoice_id && delta > 0.005 && b.customer_id) {
      const inv = await this.ar.createInvoice(council, user, { debtorId: await this.venue.debtorForCustomer(council, user, b.customer_id), description: `Venue hire ${b.booking_number}: resources added`,
        lines: [{ description: `Resources added to booking ${b.booking_number}`, quantity: 1, unitPrice: r2(delta / 1.1), taxable: true, revenueAccountCode: '4400' }] });
      invoiceId = inv.id;
    }
    return { resources: await this.bookingResources(council, bookingId), resourceFee: r2(after.reduce((t, l) => t + l.amount, 0)), adjustmentInvoiceId: invoiceId };
  }
  /** What is booked of each resource on a day, for the events team. */
  async resourceSchedule(council: string, q: any) {
    const from = q.from || new Date().toISOString().slice(0, 10), to = q.to || from;
    return this.tenant.query(council,
      `SELECT r.name AS resource, r.quantity AS "held", br.quantity, b.booking_number AS "bookingNumber", v.name AS venue, b.start_at AS "startAt", b.end_at AS "endAt", r.setup_minutes AS "setupMinutes", r.packdown_minutes AS "packdownMinutes", b.status
         FROM property.venue_booking_resource br JOIN property.venue_resource r ON r.id=br.resource_id JOIN property.venue_booking b ON b.id=br.booking_id JOIN property.venue v ON v.id=b.venue_id
        WHERE b.status IN ${LIVE} AND b.start_at < ($2::date + 1) AND b.end_at > $1::date ORDER BY b.start_at, r.name`, [from, to]);
  }

  /* ---- BR-04: closures ---------------------------------------------------------------- */
  closures(council: string) {
    return this.tenant.query(council,
      `SELECT cl.id, cl.venue_id AS "venueId", v.name AS venue, cl.starts_at AS "startsAt", cl.ends_at AS "endsAt", cl.kind, cl.reason, cl.applied_at AS "appliedAt",
              (SELECT count(*)::int FROM property.venue_closure_booking cb WHERE cb.closure_id=cl.id) AS "bookingsCancelled"
         FROM property.venue_closure cl LEFT JOIN property.venue v ON v.id=cl.venue_id ORDER BY cl.starts_at DESC`);
  }
  async saveClosure(council: string, user: string | null, dto: any) {
    if (!dto.startsAt || !dto.endsAt || !(new Date(dto.endsAt) > new Date(dto.startsAt))) throw new BadRequestException('Give when the closure starts and ends.');
    if (!String(dto.reason || '').trim()) throw new BadRequestException('Give the reason; hirers are told it.');
    return this.tenant.withUser(council, user, async (c) => ({ id: (await c.query(`INSERT INTO property.venue_closure (venue_id, starts_at, ends_at, kind, reason, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [dto.venueId || null, dto.startsAt, dto.endsAt, dto.kind === 'reactive' ? 'reactive' : 'planned', String(dto.reason).trim(), user])).rows[0].id }));
  }
  private affected(council: string, cl: any) {
    return this.tenant.query<any>(council,
      `SELECT b.id, b.booking_number AS "bookingNumber", v.name AS venue, b.start_at AS "startAt", b.end_at AS "endAt", b.status, cu.full_name AS hirer
         FROM property.venue_booking b JOIN property.venue v ON v.id=b.venue_id LEFT JOIN property.customer cu ON cu.id=b.customer_id
        WHERE b.status IN ${LIVE} AND ($1::uuid IS NULL OR b.venue_id=$1 OR v.parent_id=$1) AND b.start_at < $3 AND b.end_at > $2 ORDER BY b.start_at`,
      [cl.venue_id, cl.starts_at, cl.ends_at]).catch(() => this.tenant.query<any>(council,
      `SELECT b.id, b.booking_number AS "bookingNumber", v.name AS venue, b.start_at AS "startAt", b.end_at AS "endAt", b.status, cu.full_name AS hirer
         FROM property.venue_booking b JOIN property.venue v ON v.id=b.venue_id LEFT JOIN property.customer cu ON cu.id=b.customer_id
        WHERE b.status IN ${LIVE} AND ($1::uuid IS NULL OR b.venue_id=$1) AND b.start_at < $3 AND b.end_at > $2 ORDER BY b.start_at`, [cl.venue_id, cl.starts_at, cl.ends_at]));
  }
  async closurePreview(council: string, id: string) {
    const [cl] = await this.tenant.query<any>(council, `SELECT * FROM property.venue_closure WHERE id=$1`, [id]);
    if (!cl) throw new NotFoundException('There is no such closure.');
    return { closureId: id, applied: !!cl.applied_at, bookings: await this.affected(council, cl) };
  }
  /** Cancels every booking the closure touches: no cancellation fee, what was
   *  paid refunded, the bond released, each hirer told why. */
  async applyClosure(council: string, user: string | null, id: string) {
    const [cl] = await this.tenant.query<any>(council, `SELECT * FROM property.venue_closure WHERE id=$1`, [id]);
    if (!cl) throw new NotFoundException('There is no such closure.');
    const list = await this.affected(council, cl);
    const out: any[] = [];
    for (const b of list) {
      let outcome = 'cancelled', refunded = 0;
      try {
        const r: any = await this.venue.cancel(council, user, b.id, { reason: `Venue closed: ${cl.reason}`, refundHireFee: true, cancellationFeePct: 0 });
        refunded = r2(r.refundedFee || 0);
      } catch (e: any) { outcome = `not cancelled: ${String(e?.message || e).slice(0, 120)}`; }
      await this.tenant.withUser(council, user, (c) => c.query(`INSERT INTO property.venue_closure_booking (closure_id, booking_id, outcome, refunded) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [id, b.id, outcome, refunded]));
      out.push({ ...b, outcome, refunded });
    }
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.venue_closure SET applied_at=now(), applied_by=$2 WHERE id=$1`, [id, user]));
    return { closureId: id, cancelled: out.filter((x) => x.outcome === 'cancelled').length, refunded: r2(out.reduce((t, x) => t + x.refunded, 0)), bookings: out };
  }
  /** Whether a closure covers a time, so a new booking for it is refused. */
  async assertNotClosed(council: string, venueId: string, startAt: string, endAt: string) {
    const [cl] = await this.tenant.query<any>(council, `SELECT reason FROM property.venue_closure WHERE (venue_id IS NULL OR venue_id=$1) AND starts_at < $3 AND ends_at > $2 LIMIT 1`, [venueId, startAt, endAt]);
    if (cl) throw new ConflictException(`The venue is closed then: ${cl.reason}.`);
  }

  /* ---- BR-07: change rules and change requests ---------------------------------------- */
  changeRules(council: string) {
    return this.tenant.query(council, `SELECT cr.id, cr.venue_id AS "venueId", v.name AS venue, cr.change_type AS "changeType", cr.fee_amount AS "feeAmount", cr.min_notice_days AS "minNoticeDays", cr.auto_approve AS "autoApprove", cr.is_active AS "isActive"
      FROM property.venue_change_rule cr LEFT JOIN property.venue v ON v.id=cr.venue_id ORDER BY v.name NULLS FIRST, cr.change_type`);
  }
  async saveChangeRule(council: string, user: string | null, dto: any) {
    if (!['date_time', 'venue', 'attendees', 'details'].includes(dto.changeType)) throw new BadRequestException('A change is to the date and time, the venue, the number of people or the details.');
    const fee = Number(dto.feeAmount || 0), notice = Number(dto.minNoticeDays || 0);
    if (!(fee >= 0) || !(notice >= 0)) throw new BadRequestException('The fee and the notice are numbers, neither below nothing.');
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(`DELETE FROM property.venue_change_rule WHERE venue_id IS NOT DISTINCT FROM $1 AND change_type=$2`, [dto.venueId || null, dto.changeType]);
      return { id: (await c.query(`INSERT INTO property.venue_change_rule (venue_id, change_type, fee_amount, min_notice_days, auto_approve, is_active) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [dto.venueId || null, dto.changeType, r2(fee), Math.floor(notice), !!dto.autoApprove, dto.isActive !== false])).rows[0].id };
    });
  }
  private async ruleFor(council: string, venueId: string, type: string) {
    const [r] = await this.tenant.query<any>(council, `SELECT * FROM property.venue_change_rule WHERE is_active AND change_type=$2 AND (venue_id=$1 OR venue_id IS NULL) ORDER BY (venue_id IS NULL) LIMIT 1`, [venueId, type]);
    return r || null;
  }
  /** A hirer (or staff for them) asks for a change. The venue's rule decides
   *  whether there is enough notice, what it costs, and whether it is applied
   *  at once or waits for staff. The fee is raised as its own invoice line. */
  async requestChange(council: string, who: { userId?: string | null; customerId?: string | null }, bookingId: string, dto: any) {
    const type = dto.changeType;
    if (!['date_time', 'venue', 'attendees', 'details'].includes(type)) throw new BadRequestException('Say what is to change: the date and time, the venue, the number of people or the details.');
    const [b] = await this.tenant.query<any>(council, `SELECT * FROM property.venue_booking WHERE id=$1`, [bookingId]);
    if (!b) throw new NotFoundException('There is no such booking.');
    if (who.customerId && b.customer_id !== who.customerId) throw new NotFoundException('That booking is not on your account.');
    if (!['requested', 'approved', 'confirmed'].includes(b.status)) throw new ConflictException(`A ${b.status} booking cannot be changed.`);
    const requested: any = {};
    if (type === 'date_time') { if (!dto.startAt || !dto.endAt) throw new BadRequestException('Give the new start and end.'); requested.startAt = dto.startAt; requested.endAt = dto.endAt; }
    if (type === 'venue') { if (!dto.venueId) throw new BadRequestException('Choose the venue to move to.'); requested.venueId = dto.venueId; }
    if (type === 'attendees') { if (!(Number(dto.attendees) > 0)) throw new BadRequestException('Give the new number of people.'); requested.attendees = Number(dto.attendees); }
    if (type === 'details') { requested.eventName = dto.eventName ?? undefined; requested.purpose = dto.purpose ?? undefined; requested.contactName = dto.contactName ?? undefined; requested.contactPhone = dto.contactPhone ?? undefined; }
    const rule = await this.ruleFor(council, b.venue_id, type);
    const daysOut = (new Date(b.start_at).getTime() - Date.now()) / 86400000;
    if (rule && who.customerId && daysOut < Number(rule.min_notice_days)) throw new ConflictException(`This change needs ${rule.min_notice_days} days' notice. Contact the council to ask for it.`);
    const fee = rule ? r2(rule.fee_amount) : 0;
    const auto = !!rule?.auto_approve || !!who.userId;
    const id = (await this.tenant.withUser(council, who.userId || null, (c) => c.query(
      `INSERT INTO property.venue_change_request (booking_id, change_type, requested, fee_amount, requested_by_customer, requested_by_user) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [bookingId, type, requested, fee, who.customerId || null, who.userId || null]))).rows[0].id;
    if (auto) return this.applyChange(council, who.userId || null, id);
    return { id, status: 'pending', feeAmount: fee };
  }
  changeRequests(council: string, q: any = {}) {
    return this.tenant.query(council,
      `SELECT cr.id, cr.booking_id AS "bookingId", b.booking_number AS "bookingNumber", v.name AS venue, cr.change_type AS "changeType", cr.requested, cr.fee_amount AS "feeAmount", cr.status, cr.requested_at AS "requestedAt", cr.decision_note AS "decisionNote", cu.full_name AS hirer
         FROM property.venue_change_request cr JOIN property.venue_booking b ON b.id=cr.booking_id JOIN property.venue v ON v.id=b.venue_id LEFT JOIN property.customer cu ON cu.id=b.customer_id
        WHERE ($1::text IS NULL OR cr.status=$1) AND ($2::uuid IS NULL OR cr.booking_id=$2) AND ($3::uuid IS NULL OR b.customer_id=$3) ORDER BY cr.requested_at DESC`, [q.status || null, q.bookingId || null, q.customerId || null]);
  }
  async applyChange(council: string, user: string | null, id: string) {
    const [cr] = await this.tenant.query<any>(council, `SELECT cr.*, b.booking_number, b.customer_id, b.fee_invoice_id FROM property.venue_change_request cr JOIN property.venue_booking b ON b.id=cr.booking_id WHERE cr.id=$1`, [id]);
    if (!cr) throw new NotFoundException('There is no such change request.');
    if (cr.status !== 'pending') throw new ConflictException(`That change has already been ${cr.status}.`);
    const q = cr.requested || {};
    const patch: any = { id: cr.booking_id };
    for (const k of ['startAt', 'endAt', 'venueId', 'attendees', 'eventName', 'purpose', 'contactName', 'contactPhone']) if (q[k] !== undefined && q[k] !== null) patch[k] = q[k];
    await this.venue.updateBooking(council, user, patch);
    let invoiceId: string | null = null;
    if (Number(cr.fee_amount) > 0 && cr.customer_id) {
      const inv = await this.ar.createInvoice(council, user, { debtorId: await this.venue.debtorForCustomer(council, user, cr.customer_id), description: `Venue hire ${cr.booking_number}: change fee`,
        lines: [{ description: `Change fee (${String(cr.change_type).replace('_', ' and ')}) for booking ${cr.booking_number}`, quantity: 1, unitPrice: r2(Number(cr.fee_amount) / 1.1), taxable: true, revenueAccountCode: '4400' }] });
      invoiceId = inv.id;
    }
    await this.tenant.withUser(council, user, (c) => c.query(`UPDATE property.venue_change_request SET status='applied', decided_by=$2, decided_at=now(), fee_invoice_id=$3 WHERE id=$1`, [id, user, invoiceId]));
    return { id, status: 'applied', feeAmount: Number(cr.fee_amount), feeInvoiceId: invoiceId };
  }
  async declineChange(council: string, user: string | null, id: string, dto: any) {
    if (!String(dto.note || '').trim()) throw new BadRequestException('Say why the change cannot be made; the hirer is told.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.venue_change_request SET status='declined', decided_by=$2, decided_at=now(), decision_note=$3 WHERE id=$1 AND status='pending' RETURNING id`, [id, user, String(dto.note).trim()]);
      if (!r.rowCount) throw new ConflictException('There is no pending change to decline.');
      return { id, status: 'declined' };
    });
  }

  /* ---- BR-16: what the public view shows --------------------------------------------- */
  publicSettings(council: string) {
    return this.tenant.query(council, `SELECT id, name, show_publicly AS "showPublicly", public_details AS "publicDetails" FROM property.venue WHERE is_active ORDER BY name`);
  }
  async savePublic(council: string, user: string | null, venueId: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.venue SET show_publicly=COALESCE($2, show_publicly), public_details=COALESCE($3, public_details) WHERE id=$1`, [venueId, dto.showPublicly == null ? null : !!dto.showPublicly, dto.publicDetails == null ? null : !!dto.publicDetails]);
      if (!r.rowCount) throw new NotFoundException('There is no such venue.');
      return { id: venueId };
    });
  }

  /* ---- BR-17: direct confirmation rules ----------------------------------------------- */
  approvalRules(council: string) {
    return this.tenant.query(council, `SELECT ar.id, ar.venue_id AS "venueId", v.name AS venue, ar.fee_category_id AS "feeCategoryId", fc.name AS "hirerType", ar.event_type AS "eventType", ar.max_attendees AS "maxAttendees", ar.note, ar.is_active AS "isActive"
      FROM property.venue_approval_rule ar LEFT JOIN property.venue v ON v.id=ar.venue_id LEFT JOIN property.venue_fee_category fc ON fc.id=ar.fee_category_id ORDER BY v.name NULLS FIRST, fc.name NULLS FIRST`);
  }
  async saveApprovalRule(council: string, user: string | null, dto: any) {
    if (!dto.venueId && !dto.feeCategoryId && !dto.eventType && dto.maxAttendees == null) throw new BadRequestException('A direct confirmation rule names at least one of: the venue, the hirer type, the kind of event, the most people.');
    const max = dto.maxAttendees == null || dto.maxAttendees === '' ? null : Number(dto.maxAttendees);
    if (max != null && !(max > 0)) throw new BadRequestException('The most people is a number.');
    return this.tenant.withUser(council, user, async (c) => {
      const vals = [dto.venueId || null, dto.feeCategoryId || null, dto.eventType || null, max, dto.note || null, dto.isActive !== false];
      if (dto.id) { await c.query(`UPDATE property.venue_approval_rule SET venue_id=$2, fee_category_id=$3, event_type=$4, max_attendees=$5, note=$6, is_active=$7 WHERE id=$1`, [dto.id, ...vals]); return { id: dto.id }; }
      return { id: (await c.query(`INSERT INTO property.venue_approval_rule (venue_id, fee_category_id, event_type, max_attendees, note, is_active) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, vals)).rows[0].id };
    });
  }
}
