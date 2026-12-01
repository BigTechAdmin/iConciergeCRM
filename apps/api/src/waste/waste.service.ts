import { Injectable, BadRequestException, ConflictException, Logger, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { AttachmentStorageService, BlobDelivery } from '../storage/attachment-storage.service';
import { RecordMetadataService } from '../records/record-metadata.service';
import { randomUUID } from 'node:crypto';
import { FinanceService } from '../finance/finance.service';
import { ArService } from '../ar/ar.service';
import { CommunicationsService } from '../communications/communications.service';
import { NotificationsService } from '../notifications/notifications.service';
import { bareContentType, executesInBrowser } from '../common/upload-types';
import { RegisterCount } from '../common/register-cap';

/* The row ceiling the waste booking register applies, named once so the list
   read and the count endpoint beside it cannot drift apart. */
const WASTE_BOOKINGS_CAP = 500;

/**
 * WasteService — waste bookings (bulky/hard-waste kerbside first), fully
 * metadata-driven so each council configures its own booking types + custom
 * intake fields. Includes:
 *   • per-address annual entitlements (e.g. 2 free bulky collections/year) with
 *     over-entitlement fees billed to AR/GL;
 *   • capacity-limited collection slots (real "book me into a day" scheduling);
 *   • an on-device AI intake matcher (no LLM required);
 *   • the iWasteless reuse noticeboard — opt-in, a resident advertises an item
 *     they're throwing out (photo + kerbside address + description + collection
 *     date) so neighbours can claim it before it goes to landfill;
 *   • an A–Z "which bin?" disposal guide.
 */
@Injectable()
export class WasteService {
  private readonly log = new Logger(WasteService.name);
  private static readonly FIELD_TYPES = ['text', 'textarea', 'number', 'date', 'select', 'phone', 'checkbox'];
  private static readonly ATT_MAX = 12 * 1024 * 1024;
  private static readonly STOP = new Set(['the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'on', 'at', 'is', 'it', 'my', 'i', 'we', 'for', 'with', 'there', 'have', 'has', 'some', 'that', 'this', 'please', 'need', 'want', 'would', 'like', 'can', 'you']);

  // EmailService and BrandService are deliberately gone: this module no longer
  // composes an email of its own. Every resident message it sends goes through
  // NotificationsService, which is the one path that checks consent, honours the
  // resident's channel choices and applies the council's own wording.
  constructor(private readonly tenant: TenantService, private readonly finance: FinanceService, private readonly ar: ArService,
              private readonly comms: CommunicationsService, private readonly notifications: NotificationsService,
              private readonly storage: AttachmentStorageService,
              private readonly records: RecordMetadataService) {}

  /** A collection date as a person writes it — "Thursday 12 March 2026". A bare
   *  ISO date in a notification reads like a database row, not like a council
   *  telling somebody when to put their mattress on the kerb. */
  private longDate(d: any): string {
    if (!d) return '';
    const dt = d instanceof Date ? d : new Date(String(d).slice(0, 10) + 'T00:00:00Z');
    if (isNaN(dt.getTime())) return '';
    return dt.toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  }

  /**
   * Tell the resident that something has happened to their booking.
   *
   * Every caller raises this AFTER its own transaction has committed and OUTSIDE
   * it, deliberately. A notification is a courtesy on top of the thing that
   * actually happened; raising it inside the transaction would mean a failure to
   * notify rolls back the collection date the resident has just been given,
   * which is exactly backwards. (`notifyCustomer` never throws either — it logs
   * and returns.) The booking row handed in is the one `getBooking` has already
   * loaded for the caller's return value, so this costs no extra query.
   *
   * A draft booking has not been lodged yet and a booking made at the counter for
   * nobody in particular has no customer to tell, so both are skipped.
   */
  private async notifyBooking(council: string, b: any, headline: string, body: string,
                              ev?: { key: string; merge?: Record<string, any> }) {
    if (!b?.customerId || b.status === 'draft') return;
    await this.notifications.notifyCustomer(council, {
      customerId: b.customerId,
      categoryCode: 'service_updates',
      topicCode: 'waste_collections',
      title: `${b.bookingNumber} — ${headline}`,
      body,
      linkScreen: 'WasteBookingDetail',
      linkParams: { id: b.id, reference: b.bookingNumber },
      moduleCode: 'waste_booking',
      sourceRecordId: b.id,
      eventKey: ev?.key || null,
      // The four values every waste template can rely on, filled in once here so
      // that no call site has to remember them, plus whatever its own event adds.
      merge: ev ? {
        reference: b.bookingNumber,
        typeName: b.type || 'waste collection',
        collectionDate: this.longDate(b.collectionDate) || '',
        address: b.location || '',
        ...(ev.merge || {}),
      } : null,
    });
  }

  /**
   * Record a newly-created waste booking on the customer's Communications log,
   * so it shows on the 360 view. Best-effort: a logging problem never fails the
   * booking.
   *
   * ==================== IT USED TO SEND AN EMAIL AS WELL =====================
   *
   * It did, and that was two defects in one.
   *
   * The first is that `confirmDraft` called this AND `notifyBooking`, so a
   * resident who submitted a saved draft received the booking twice: once from
   * here and once from the notification fan-out, seconds apart, with different
   * wording. Nobody reported it because the two emails look plausible on their
   * own.
   *
   * The second is worse and is the reason the email moved rather than being
   * de-duplicated here. This path sent DIRECTLY, so it never asked whether the
   * resident wanted waste notifications at all: a resident who had switched
   * waste collections off in the app was still emailed, by the one send site in
   * the module that did not go through the consent check. A preference that only
   * some of the code honours is not a preference.
   *
   * So the resident message now goes through `notifyBooking` like every other
   * one in this service - through consent, through the resident's channel
   * choices, and through the council's own wording where it has written some -
   * and this function does only the thing that was always its own: putting the
   * booking on the customer's record.
   */
  private async logBookingCreated(council: string, user: string | null, id: string) {
    try {
      const b = (await this.tenant.query<any>(council,
        `SELECT b.booking_number AS "bookingNumber", to_char(b.collection_date,'DD Mon YYYY') AS "when", b.customer_id AS "customerId",
                b.status, t.name AS "type"
           FROM property.waste_booking b LEFT JOIN property.waste_booking_type t ON t.id=b.type_id
          WHERE b.id=$1`, [id]))[0];
      if (!b || !b.customerId) return;
      const summary = `Waste booking ${b.bookingNumber} — ${b.type || 'collection'}${b.when ? ` on ${b.when}` : ' (collection date to be confirmed)'}.`;
      await this.comms.create(council, user, {
        entityCode: 'customer', recordId: b.customerId, kind: 'notice', direction: 'outbound',
        subject: `Waste booking ${b.bookingNumber}`,
        body: summary + (b.status === 'draft' ? ' Saved as a draft — not yet lodged with the council.' : ''),
      });
    } catch { /* best-effort */ }
  }

  // ---- helpers --------------------------------------------------------------
  private slug(s: string) { return (s || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'field'; }
  private stems(text: string): string[] {
    const out = new Set<string>();
    for (let w of String(text || '').toLowerCase().split(/[^a-z0-9]+/)) {
      if (!w || w.length < 2 || WasteService.STOP.has(w)) continue;
      out.add(w); if (w.length > 3 && w.endsWith('s')) out.add(w.slice(0, -1));
    }
    return [...out];
  }
  /** NSW financial year (1 Jul–30 Jun) bounds for a given date. */
  private fyBounds(d: Date) {
    const y = d.getUTCFullYear(); const m = d.getUTCMonth(); // 0=Jan
    const startYear = m >= 6 ? y : y - 1;                    // Jul = month 6
    return { start: `${startYear}-07-01`, end: `${startYear + 1}-06-30` };
  }

  // ---- booking types + custom fields ---------------------------------------
  async listTypes(council: string, opts: { activeOnly?: boolean } = {}) {
    const where = opts.activeOnly ? 'WHERE t.is_active=true' : '';
    return this.tenant.query(council,
      `SELECT t.id, t.code, t.name, t.description, t.synonyms,
              t.free_per_year AS "freePerYear", t.over_limit_fee AS "overLimitFee", t.over_limit_fee_taxable AS "overLimitFeeTaxable",
              t.lead_days AS "leadDays", t.max_items AS "maxItems", t.iwasteless_enabled AS "iwastelessEnabled", t.unlimited_free AS "unlimitedFree",
              t.is_active AS "isActive", t.sort_order AS "sortOrder",
              (SELECT count(*)::int FROM property.waste_booking_type_field f WHERE f.type_id=t.id) AS "fieldCount",
              /* The counts the booking-type editor needs to say what a delete
               * would take, BEFORE it offers one. The first four refuse it; the
               * custom intake fields above go with the type and are named in the
               * question. They ride on the list the editor already loads so it
               * can never show one type's details beside another's counts. */
              (SELECT count(*)::int FROM property.waste_booking b WHERE b.type_id=t.id) AS "bookingCount",
              (SELECT count(*)::int FROM property.waste_collection_slot s WHERE s.type_id=t.id AND s.is_active) AS "slotCount",
              (SELECT count(*)::int FROM property.waste_collection_slot s WHERE s.type_id=t.id AND NOT s.is_active) AS "retiredSlotCount",
              (SELECT count(*)::int FROM property.waste_disposal_guide g WHERE g.booking_type_id=t.id) AS "guideCount",
              (SELECT count(*)::int FROM disposal.type_sentence ts WHERE ts.entity_code='waste_booking_type' AND ts.type_key=t.code) AS "retentionCount"
         FROM property.waste_booking_type t ${where}
        ORDER BY t.sort_order, t.name`);
  }

  async typeFields(council: string, typeId: string) {
    return this.tenant.query(council,
      `SELECT id, seq, field_key AS "fieldKey", label, field_type AS "fieldType", options,
              is_required AS "isRequired", help_text AS "helpText", show_public AS "showPublic"
         FROM property.waste_booking_type_field WHERE type_id=$1 ORDER BY seq, label`, [typeId]);
  }

  async saveType(council: string, user: string | null, dto: any) {
    if (!dto.name) throw new BadRequestException('A booking type needs a name');
    return this.tenant.withUser(council, user, async (c) => {
      let id = dto.id;
      if (id) {
        await c.query(
          `UPDATE property.waste_booking_type SET name=$2, description=$3, synonyms=$4, free_per_year=$5, over_limit_fee=$6,
             over_limit_fee_taxable=$7, lead_days=$8, max_items=$9, iwasteless_enabled=$10, is_active=$11, sort_order=$12, unlimited_free=$13 WHERE id=$1`,
          [id, dto.name, dto.description || null, dto.synonyms || null, Math.max(0, Number(dto.freePerYear) || 0), Math.max(0, Number(dto.overLimitFee) || 0),
           !!dto.overLimitFeeTaxable, Math.max(0, Number(dto.leadDays) || 0), dto.maxItems != null ? Number(dto.maxItems) : null, dto.iwastelessEnabled !== false, dto.isActive !== false, Number(dto.sortOrder) || 100, !!dto.unlimitedFree]);
      } else {
        const code = dto.code || `WT_${this.slug(dto.name)}_${(await c.query(`SELECT count(*)::int AS n FROM property.waste_booking_type`)).rows[0].n + 1}`;
        id = (await c.query(
          `INSERT INTO property.waste_booking_type (code, name, description, synonyms, free_per_year, over_limit_fee, over_limit_fee_taxable, lead_days, max_items, iwasteless_enabled, is_active, sort_order, unlimited_free)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
          [code, dto.name, dto.description || null, dto.synonyms || null, Math.max(0, Number(dto.freePerYear) || 0), Math.max(0, Number(dto.overLimitFee) || 0),
           !!dto.overLimitFeeTaxable, Math.max(0, Number(dto.leadDays) || 0), dto.maxItems != null ? Number(dto.maxItems) : null, dto.iwastelessEnabled !== false, dto.isActive !== false, Number(dto.sortOrder) || 100, !!dto.unlimitedFree])).rows[0].id;
      }
      if (Array.isArray(dto.fields)) {
        await c.query(`DELETE FROM property.waste_booking_type_field WHERE type_id=$1`, [id]);
        const seen = new Set<string>();
        let seq = 1;
        for (const f of dto.fields) {
          if (!f || !f.label) continue;
          let key = this.slug(f.fieldKey || f.label); while (seen.has(key)) key += '_x'; seen.add(key);
          const ft = WasteService.FIELD_TYPES.includes(f.fieldType) ? f.fieldType : 'text';
          await c.query(
            `INSERT INTO property.waste_booking_type_field (type_id, seq, field_key, label, field_type, options, is_required, help_text, show_public)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
            [id, seq++, key, f.label, ft, f.options || null, !!f.isRequired, f.helpText || null, f.showPublic !== false]);
        }
      }
      return { id };
    });
  }

  /**
   * Records that stand in the way of deleting a booking type. The delete is for
   * a type keyed in error and never used; a service the council has stopped
   * offering has the Active tick instead, which is a different thing and the
   * right answer for it.
   *
   * `waste_booking` is refused by the database as it always was (NO ACTION) and
   * was the only thing the guard looked at. The other three were found by
   * reading every reference to the table rather than the one the guard knew
   * about, and each fails in its own way:
   *
   *   waste_collection_slot   CASCADE. The dated collection days and their
   *                           capacities, which are the officer's roster for
   *                           this service. Deleting the type took the roster
   *                           with it and said nothing. Only the LIVE slots are
   *                           counted, because `deleteSlot` switches a slot off
   *                           rather than removing it: counting the switched-off
   *                           ones as well would leave a type that once had a
   *                           roster with no way out of the list at all, which is
   *                           the defect this work exists to fix. The retired
   *                           ones are named in the confirmation instead.
   *   waste_disposal_guide    SET NULL. The A to Z guide entry survives, which
   *                           is right (the entry is about the ITEM, not about
   *                           the type), but it keeps `is_bookable` with nothing
   *                           to book: a resident is shown "book a collection"
   *                           for a type that no longer exists. So the delete
   *                           refuses until somebody re-points or un-ticks it.
   *   disposal.type_sentence  No foreign key at all: the retention mapping is
   *                           keyed on the type's CODE as text. Deleting the
   *                           type left a records-authority decision pointing at
   *                           a code nothing resolves, which is the kind of
   *                           orphan a disposal run later has to interpret.
   *
   * Not in the list, deliberately: `waste_booking_type_field`, the type's own
   * custom intake questions, which cascade and are named in the confirmation.
   */
  private static readonly DELETE_BLOCKERS: ReadonlyArray<{ sql: string; label: string; plural: string }> = [
    { sql: `SELECT count(*)::int AS n FROM property.waste_booking WHERE type_id=$1`,
      label: 'booking', plural: 'bookings' },
    { sql: `SELECT count(*)::int AS n FROM property.waste_collection_slot WHERE type_id=$1 AND is_active`,
      label: 'collection slot on the calendar', plural: 'collection slots on the calendar' },
    { sql: `SELECT count(*)::int AS n FROM property.waste_disposal_guide WHERE booking_type_id=$1`,
      label: 'A to Z disposal guide entry that books this type', plural: 'A to Z disposal guide entries that book this type' },
    { sql: `SELECT count(*)::int AS n FROM disposal.type_sentence
             WHERE entity_code='waste_booking_type' AND type_key=(SELECT code FROM property.waste_booking_type WHERE id=$1)`,
      label: 'retention sentence (records disposal mapping)', plural: 'retention sentences (records disposal mappings)' },
  ];

  async deleteType(council: string, user: string | null, id: string) {
    const t = (await this.tenant.query<any>(council, `SELECT id, name FROM property.waste_booking_type WHERE id=$1`, [id]))[0];
    if (!t) throw new NotFoundException('Booking type not found');

    const blockers: Array<{ record: string; count: number }> = [];
    for (const b of WasteService.DELETE_BLOCKERS) {
      const n = (await this.tenant.query<any>(council, b.sql, [id]))[0].n as number;
      if (n > 0) blockers.push({ record: `${n} ${n === 1 ? b.label : b.plural}`, count: n });
    }
    if (blockers.length) {
      const single = blockers.length === 1 && blockers[0].count === 1;
      throw new ConflictException({
        message:
          `“${t.name}” cannot be deleted: ${blockers.map((b) => b.record).join(', ')} `
          + `${single ? 'is' : 'are'} recorded against it, and deleting the type would ${single ? 'take it' : 'take them'} too. `
          + `Untick “Active (offered to residents)” instead. The type stops being offered, and its bookings, collection slots `
          + `and retention mapping all stay exactly as they are.`,
        blockers,
      });
    }

    return this.tenant.withUser(council, user, async (c) => {
      /* What goes with it, in full: `waste_booking_type_field`, the type's own
       * custom intake questions, and any collection slot already SWITCHED OFF
       * for it (a live one refuses, above). Both are named in the question the
       * officer answers. Everything else refuses. */
      await c.query(`DELETE FROM property.waste_booking_type WHERE id=$1`, [id]);
      return { ok: true, deleted: id, name: t.name };
    });
  }

  // ---- the property's allowance for the calendar year (9 November) -----------
  /*
   * Each property may have a set number of bookings in a calendar year (three
   * or four, depending on the council), set per year on Annual Parameters. A
   * booking that would take the property past it is refused, on the staff side
   * and in the resident app alike. A booking with enough of one item (two or
   * more mattresses, as the council sets it) is OVERSIZED and uses more than one
   * of the year's bookings. The year is the collection day's year, or today's
   * for a booking with no day yet. Cancelled bookings and unsent drafts use
   * nothing. A year with no allowance set has no limit, which is how every
   * council stood before this.
   */
  private async yearRule(council: string, year: number) {
    return (await this.tenant.query<any>(council,
      `SELECT property_entitlement, oversized_rule, oversized_item, oversized_min_qty, oversized_counts_as
         FROM property.waste_year_config WHERE year=$1`, [year]).catch(() => []))[0] || null;
  }

  /** How many of the year's bookings this booking uses: 1, or the oversized count. */
  entitlementUnits(rule: any, items: Array<{ description?: string; quantity?: number }> | null | undefined): { units: number; oversized: boolean } {
    if (!rule?.oversized_rule || !Array.isArray(items)) return { units: 1, oversized: false };
    const word = String(rule.oversized_item || '').trim().toLowerCase();
    if (!word) return { units: 1, oversized: false };
    const n = items.reduce((t, it) => t + (String(it?.description || '').toLowerCase().includes(word) ? Math.max(1, Number(it?.quantity) || 1) : 0), 0);
    return n >= (Number(rule.oversized_min_qty) || 2)
      ? { units: Math.max(1, Number(rule.oversized_counts_as) || 2), oversized: true }
      : { units: 1, oversized: false };
  }

  /** The property's allowance for a year: how many it has, and how many are used. */
  async propertyAllowance(council: string, propertyId: string | null | undefined, year: number, excludeBookingId?: string | null) {
    const rule = await this.yearRule(council, year);
    const limit = rule?.property_entitlement == null ? null : Number(rule.property_entitlement);
    let used = 0;
    if (propertyId) {
      used = Number((await this.tenant.query<any>(council,
        `SELECT COALESCE(sum(entitlement_units),0)::int AS n FROM property.waste_booking
          WHERE property_id=$1 AND status NOT IN ('cancelled','draft')
            AND EXTRACT(YEAR FROM COALESCE(collection_date, created_at::date))::int = $2
            AND id <> COALESCE($3,'00000000-0000-0000-0000-000000000000'::uuid)`,
        [propertyId, year, excludeBookingId || null]))[0]?.n || 0);
    }
    return { year, limit, used, remaining: limit == null ? null : Math.max(0, limit - used), rule };
  }

  /** Refuse a booking that would take the property past its allowance for the year. */
  private async assertWithinAllowance(council: string, propertyId: string | null | undefined, date: string | null | undefined, units: number, excludeBookingId?: string | null) {
    if (!propertyId) return;
    const year = Number(String(date || new Date().toISOString()).slice(0, 4));
    const a = await this.propertyAllowance(council, propertyId, year, excludeBookingId);
    if (a.limit == null) return;
    if (a.used + units > a.limit) {
      const extra = units > 1 ? ` This booking is oversized and counts as ${units} bookings.` : '';
      throw new BadRequestException(
        a.used >= a.limit
          ? `This property has reached the maximum number of bookings for ${year} (${a.limit}).${extra}`
          : `This property has ${a.limit - a.used} booking${a.limit - a.used === 1 ? '' : 's'} left for ${year}, of ${a.limit}.${extra}`);
    }
  }

  // ---- entitlement ----------------------------------------------------------
  async entitlement(council: string, typeId: string, propertyId?: string, at?: string) {
    const type = (await this.tenant.query<any>(council, `SELECT free_per_year, over_limit_fee, over_limit_fee_taxable, unlimited_free FROM property.waste_booking_type WHERE id=$1`, [typeId]))[0];
    if (!type) throw new NotFoundException('Booking type not found');
    /* UNLIMITED AT NO EXTRA COST (11 November): never charged, never counted. */
    if (type.unlimited_free) {
      const fy0 = this.fyBounds(at ? new Date(at) : new Date());
      const year0 = Number(String(at || new Date().toISOString()).slice(0, 4));
      const a0 = await this.propertyAllowance(council, propertyId || null, year0);
      return { unlimited: true, property: { year: year0, limit: a0.limit, used: a0.used, remaining: a0.remaining, oversizedItem: null, oversizedMinQty: null, oversizedCountsAs: null },
        freePerYear: null, used: 0, remaining: null, willBeChargeable: false, fee: 0, feeTaxable: false,
        financialYear: `${fy0.start.slice(0, 4)}/${(Number(fy0.start.slice(0, 4)) + 1).toString().slice(2)}` };
    }
    const freePerYear = Number(type.free_per_year) || 0;
    const fy = this.fyBounds(at ? new Date(at) : new Date());
    let used = 0;
    if (propertyId) {
      used = (await this.tenant.query<any>(council,
        `SELECT count(*)::int AS n FROM property.waste_booking
          WHERE type_id=$1 AND property_id=$2 AND status <> 'cancelled' AND entitlement_used=true
            AND created_at::date BETWEEN $3 AND $4`, [typeId, propertyId, fy.start, fy.end]))[0].n;
    }
    const remaining = Math.max(0, freePerYear - used);
    const willBeChargeable = remaining <= 0 && Number(type.over_limit_fee) > 0;
    const year = Number(String(at || new Date().toISOString()).slice(0, 4));
    const allowance = await this.propertyAllowance(council, propertyId || null, year);
    return { property: { year, limit: allowance.limit, used: allowance.used, remaining: allowance.remaining,
                         oversizedItem: allowance.rule?.oversized_rule ? allowance.rule.oversized_item : null,
                         oversizedMinQty: allowance.rule?.oversized_rule ? Number(allowance.rule.oversized_min_qty) : null,
                         oversizedCountsAs: allowance.rule?.oversized_rule ? Number(allowance.rule.oversized_counts_as) : null },
      freePerYear, used, remaining, willBeChargeable, fee: Number(type.over_limit_fee) || 0, feeTaxable: !!type.over_limit_fee_taxable, financialYear: `${fy.start.slice(0, 4)}/${(Number(fy.start.slice(0, 4)) + 1).toString().slice(2)}` };
  }

  // ---- collection slots -----------------------------------------------------
  async listSlots(council: string, opts: { typeId?: string; from?: string; to?: string; upcomingOnly?: boolean } = {}) {
    const params: any[] = []; const where: string[] = ['s.is_active=true'];
    if (opts.typeId) { params.push(opts.typeId); where.push(`(s.type_id IS NULL OR s.type_id=$${params.length})`); }
    if (opts.from) { params.push(opts.from); where.push(`s.slot_date >= $${params.length}`); }
    if (opts.to) { params.push(opts.to); where.push(`s.slot_date <= $${params.length}`); }
    if (opts.upcomingOnly) where.push(`s.slot_date >= current_date`);
    return this.tenant.query(council,
      `SELECT s.id, s.slot_date AS "slotDate", s.zone, s.type_id AS "typeId", s.capacity, s.notes,
              (SELECT count(*)::int FROM property.waste_booking b WHERE b.slot_id=s.id AND b.status <> 'cancelled') AS "booked",
              s.capacity - (SELECT count(*)::int FROM property.waste_booking b WHERE b.slot_id=s.id AND b.status <> 'cancelled') AS "remaining"
         FROM property.waste_collection_slot s
        WHERE ${where.join(' AND ')} ORDER BY s.slot_date, s.zone`, params);
  }

  async saveSlot(council: string, user: string | null, dto: any) {
    if (!dto.slotDate) throw new BadRequestException('A slot needs a date');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        await c.query(`UPDATE property.waste_collection_slot SET slot_date=$2, zone=$3, type_id=$4, capacity=$5, notes=$6, is_active=$7 WHERE id=$1`,
          [dto.id, dto.slotDate, dto.zone || null, dto.typeId || null, Math.max(0, Number(dto.capacity) || 0), dto.notes || null, dto.isActive !== false]);
        return { id: dto.id };
      }
      const r = await c.query(`INSERT INTO property.waste_collection_slot (slot_date, zone, type_id, capacity, notes) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [dto.slotDate, dto.zone || null, dto.typeId || null, Math.max(1, Number(dto.capacity) || 20), dto.notes || null]);
      return { id: r.rows[0].id };
    });
  }

  async deleteSlot(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => { const r = await c.query(`UPDATE property.waste_collection_slot SET is_active=false WHERE id=$1`, [id]);
      /* An UPDATE that matched nothing used to answer { ok: true }: the caller
         was told a thing was done that was not done. Same fix as voidVoucher. */
      if (!r.rowCount) throw new NotFoundException('Collection slot not found');
      return { ok: true }; });
  }

  // ---- AI-guided intake (on-device matcher) --------------------------------
  async interpret(council: string, dto: { text?: string }) {
    const text = String(dto.text || '');
    const types = await this.tenant.query<any>(council,
      `SELECT id, code, name, synonyms, description FROM property.waste_booking_type WHERE is_active=true`);
    const st = this.stems(text);
    const has = (hay: string) => { const hs = new Set(this.stems(hay)); return st.filter((s) => hs.has(s)).length; };
    const scored = types.map((t: any) => {
      const score = has(t.synonyms || '') * 3 + has(t.name || '') * 2 + has(t.description || '') * 1;
      return { id: t.id, code: t.code, name: t.name, score, confidence: Math.round((1 - Math.exp(-score / 3)) * 100) / 100 };
    }).filter((x: any) => x.score > 0).sort((a: any, b: any) => b.score - a.score).slice(0, 5);
    // Also surface disposal-guide hints (e.g. "does this even need a booking?").
    const guide = text ? await this.lookupGuide(council, text) : [];
    return { transcript: text, engine: 'builtin', candidates: scored, best: scored[0] || null, guide: guide.slice(0, 3), lowConfidence: !scored[0] || scored[0].confidence < 0.35 };
  }

  // ---- A–Z disposal guide ---------------------------------------------------
  async listGuide(council: string, q?: string) {
    if (q && q.trim()) return this.lookupGuide(council, q);
    return this.tenant.query(council,
      `SELECT id, item_name AS "itemName", synonyms, method, instructions, is_bookable AS "isBookable", booking_type_id AS "bookingTypeId", sort_order AS "sortOrder", is_active AS "isActive"
         FROM property.waste_disposal_guide WHERE is_active=true ORDER BY lower(item_name)`);
  }

  async lookupGuide(council: string, q: string) {
    const term = `%${(q || '').trim().toLowerCase()}%`;
    return this.tenant.query(council,
      `SELECT g.id, g.item_name AS "itemName", g.synonyms, g.method, g.instructions, g.is_bookable AS "isBookable",
              g.booking_type_id AS "bookingTypeId", t.name AS "bookingTypeName"
         FROM property.waste_disposal_guide g
         LEFT JOIN property.waste_booking_type t ON t.id=g.booking_type_id
        WHERE g.is_active=true AND (lower(g.item_name) LIKE $1 OR lower(coalesce(g.synonyms,'')) LIKE $1)
        ORDER BY (lower(g.item_name) LIKE $1) DESC, lower(g.item_name) LIMIT 12`, [term]);
  }

  async saveGuide(council: string, user: string | null, dto: any) {
    if (!dto.itemName || !dto.method) throw new BadRequestException('A guide entry needs an item name and a disposal method');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        await c.query(`UPDATE property.waste_disposal_guide SET item_name=$2, synonyms=$3, method=$4, instructions=$5, is_bookable=$6, booking_type_id=$7, sort_order=$8, is_active=$9 WHERE id=$1`,
          [dto.id, dto.itemName, dto.synonyms || null, dto.method, dto.instructions || null, !!dto.isBookable, dto.bookingTypeId || null, Number(dto.sortOrder) || 100, dto.isActive !== false]);
        return { id: dto.id };
      }
      const r = await c.query(`INSERT INTO property.waste_disposal_guide (item_name, synonyms, method, instructions, is_bookable, booking_type_id, sort_order) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [dto.itemName, dto.synonyms || null, dto.method, dto.instructions || null, !!dto.isBookable, dto.bookingTypeId || null, Number(dto.sortOrder) || 100]);
      return { id: r.rows[0].id };
    });
  }

  async deleteGuide(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => { await c.query(`DELETE FROM property.waste_disposal_guide WHERE id=$1`, [id]); return { ok: true }; });
  }

  // ---- bookings -------------------------------------------------------------
  /**
   * One predicate for the booking register and the count beside it.
   *
   * Shared rather than copied so the heading can never describe a different set
   * from the rows underneath it. `customerId` and `propertyId` are the reason
   * this matters for privacy as well as arithmetic: the resident app reaches this
   * same list through portal.service scoped to the signed-in resident's own
   * customer_id, so a count built on this predicate is scoped exactly as tightly
   * as the rows it counts and cannot become a number that admits the existence of
   * a booking the caller may not read.
   */
  private bookingsWhere(opts: { status?: string; customerId?: string; propertyId?: string; scope?: string }) {
    const params: any[] = []; const where: string[] = [];
    if (opts.status) { params.push(opts.status); where.push(`b.status=$${params.length}`); }
    if (opts.scope === 'open') where.push(`b.status IN ('requested','scheduled')`);
    if (opts.customerId) { params.push(opts.customerId); where.push(`b.customer_id=$${params.length}`); }
    if (opts.propertyId) { params.push(opts.propertyId); where.push(`b.property_id=$${params.length}`); }
    return { wsql: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
  }

  /**
   * How many bulky-waste bookings the filters really match, and the fees raised
   * across all of them, against the 500 the register shows.
   *
   * This is the highest-volume booking register in the product. A council that
   * offers two kerbside clean-ups a year to 20,000 households takes tens of
   * thousands of these, and even a booked-on-demand service runs to a few hundred
   * a month. The register is ordered by creation date descending, so it was
   * showing roughly the last few weeks and calling itself the booking register:
   * a resident ringing about a collection booked last quarter could not be found,
   * and the officer's honest answer from this screen was that no such booking had
   * ever been made.
   *
   * The fee total is summed in the database over the whole filtered set. Waste
   * charges reconcile against AR, and a figure that quietly covers only the most
   * recent 500 bookings will not reconcile against anything.
   */
  async bookingsCount(council: string, opts: { status?: string; customerId?: string; propertyId?: string; scope?: string } = {}): Promise<RegisterCount & { totalFees: number }> {
    const { wsql, params } = this.bookingsWhere(opts);
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n, COALESCE(sum(b.fee_amount),0) AS fees
         FROM property.waste_booking b
        ${wsql}`, params);
    return {
      total: Number(r?.n || 0), cap: WASTE_BOOKINGS_CAP,
      totalFees: Math.round(Number(r?.fees || 0) * 100) / 100,
    };
  }

  async listBookings(council: string, opts: { status?: string; customerId?: string; propertyId?: string; scope?: string } = {}) {
    const { wsql, params } = this.bookingsWhere(opts);
    return this.tenant.query(council,
      `SELECT b.id, b.booking_number AS "bookingNumber", b.status, b.collection_date AS "collectionDate", b.zone,
              COALESCE(p.formatted_address, b.location_text) AS "location", b.description, b.item_count AS "itemCount",
              b.chargeable, b.fee_amount AS "feeAmount", b.iwasteless, b.ar_invoice_id AS "arInvoiceId",
              t.name AS "type", t.id AS "typeId",
              cu.full_name AS "customer", cu.id AS "customerId", b.property_id AS "propertyId",
              b.created_at AS "createdAt"
         FROM property.waste_booking b
         LEFT JOIN property.waste_booking_type t ON t.id=b.type_id
         LEFT JOIN property.customer cu ON cu.id=b.customer_id
         LEFT JOIN property.property p ON p.id=b.property_id
        ${wsql}
        ORDER BY b.created_at DESC LIMIT ${WASTE_BOOKINGS_CAP}`, params);
  }

  async getBooking(council: string, id: string) {
    const b = (await this.tenant.query<any>(council,
      `SELECT b.*, b.booking_number AS "bookingNumber", b.collection_date AS "collectionDate", b.item_count AS "itemCount",
              b.fee_amount AS "feeAmount", b.ar_invoice_id AS "arInvoiceId", b.intake_data AS "intakeData",
              b.contact_name AS "contactName", b.contact_phone AS "contactPhone", b.entitlement_used AS "entitlementUsed",
              t.name AS "type", t.id AS "typeId", t.iwasteless_enabled AS "typeIwasteless",
              cu.full_name AS "customer", cu.id AS "customerId",
              COALESCE(p.formatted_address, b.location_text) AS "location", b.property_id AS "propertyId",
              s.slot_date AS "slotDate"
         FROM property.waste_booking b
         LEFT JOIN property.waste_booking_type t ON t.id=b.type_id
         LEFT JOIN property.customer cu ON cu.id=b.customer_id
         LEFT JOIN property.property p ON p.id=b.property_id
         LEFT JOIN property.waste_collection_slot s ON s.id=b.slot_id
        WHERE b.id=$1`, [id]))[0];
    if (!b) throw new NotFoundException('Booking not found');
    b.items = await this.tenant.query(council, `SELECT id, seq, description, quantity FROM property.waste_booking_item WHERE booking_id=$1 ORDER BY seq`, [id]);
    b.fields = b.typeId ? await this.typeFields(council, b.typeId) : [];
    b.attachments = await this.listAttachments(council, id);
    b.noticeboard = (await this.tenant.query(council,
      `SELECT id, status, display_location AS "displayLocation", description, proposed_collection_date AS "proposedCollectionDate", photo_attachment_id AS "photoAttachmentId"
         FROM property.waste_noticeboard WHERE booking_id=$1`, [id]))[0] || null;
    const m = await this.modifiability(council, b);
    b.canModify = m.canModify; b.changeDeadline = m.deadline;
    return b;
  }

  async saveBooking(council: string, user: string | null, dto: any) {
    if (!dto.id && !dto.typeId) throw new BadRequestException('A booking needs a type');
    // Validate required custom fields against the type definition.
    //
    // On an UPDATE the answers being judged are the ones the booking will END UP
    // with, not the ones this particular call happens to carry. An update writes
    // only what the caller sent, so a partial save that names the type but says
    // nothing about the intake keeps every stored answer — and refusing it over a
    // question the resident answered weeks ago is a rule inventing a problem. Only
    // what the caller actually sends can overwrite a stored answer, so merging the
    // two is exactly what the row will hold once this save lands.
    const typeId = dto.typeId;
    if (typeId) {
      const reqFields = await this.tenant.query<any>(council, `SELECT field_key, label FROM property.waste_booking_type_field WHERE type_id=$1 AND is_required=true`, [typeId]);
      const stored = dto.id && dto.intakeData === undefined
        ? (await this.tenant.query<any>(council, `SELECT intake_data FROM property.waste_booking WHERE id=$1`, [dto.id]))[0]?.intake_data || {}
        : {};
      const data = { ...stored, ...(dto.intakeData || {}) };
      for (const f of reqFields) {
        const v = data[f.field_key];
        if (v == null || String(v).trim() === '') throw new BadRequestException(`"${f.label}" is required`);
      }
    }

    // Compute entitlement / chargeability for a NEW booking.
    let entitlementUsed = false, chargeable = false, feeAmount = 0, feeTaxable = false, typeRow: any = null;
    if (typeId) {
      typeRow = (await this.tenant.query<any>(council, `SELECT * FROM property.waste_booking_type WHERE id=$1`, [typeId]))[0];
      if (!typeRow) throw new NotFoundException('Booking type not found');
      if (typeRow.max_items != null && Array.isArray(dto.items) && dto.items.length > typeRow.max_items)
        throw new BadRequestException(`This booking allows at most ${typeRow.max_items} item${typeRow.max_items === 1 ? '' : 's'}.`);
      if (!dto.id) {
        const ent: any = await this.entitlement(council, typeId, dto.propertyId, dto.collectionDate);
        if (ent.unlimited) { /* unlimited at no extra cost: nothing used, nothing charged */ }
        else if (ent.remaining > 0) { entitlementUsed = true; }
        else if (Number(typeRow.over_limit_fee) > 0) { chargeable = true; feeAmount = Number(typeRow.over_limit_fee); feeTaxable = !!typeRow.over_limit_fee_taxable; }
      }
    }

    // Slot capacity check.
    if (dto.slotId) {
      const slot = (await this.tenant.query<any>(council,
        `SELECT s.capacity, s.slot_date, (SELECT count(*)::int FROM property.waste_booking b WHERE b.slot_id=s.id AND b.status<>'cancelled' AND b.id <> COALESCE($2,'00000000-0000-0000-0000-000000000000'::uuid)) AS booked
           FROM property.waste_collection_slot s WHERE s.id=$1`, [dto.slotId, dto.id || null]))[0];
      if (!slot) throw new NotFoundException('Collection slot not found');
      if (slot.booked >= slot.capacity) throw new BadRequestException('That collection day is full — please choose another.');
    } else if (dto.collectionDate) {
      // Day capacity from the annual parameters (which weekdays run + max pickups),
      // via the same verdict the availability endpoints publish — so a day a
      // client offered can never be refused here. Only enforced for years that
      // have parameters configured; otherwise unrestricted. Lead days are a
      // resident-facing minimum-notice rule and are applied by the portal, not
      // here: staff take same-day bookings at the counter.
      const day = await this.dayAvailability(council, dto.collectionDate, { excludeBookingId: dto.id || null });
      if (!day.bookable) throw new BadRequestException(day.reason!);
    }

    /* The property's allowance for the year, and whether this is oversized.
       Checked for a new booking that is not a draft, and again on an edit that
       changes the items, the day or the property of a live booking. */
    let units: { units: number; oversized: boolean } | null = null;
    {
      const prior = dto.id ? (await this.tenant.query<any>(council,
        `SELECT b.status, b.property_id, b.collection_date, b.created_at,
                (SELECT COALESCE(json_agg(json_build_object('description', i.description, 'quantity', i.quantity)), '[]'::json) FROM property.waste_booking_item i WHERE i.booking_id=b.id) AS items
           FROM property.waste_booking b WHERE b.id=$1`, [dto.id]))[0] : null;
      const finalStatus = dto.status || (prior ? prior.status : (dto.asDraft ? 'draft' : 'requested'));
      const finalProperty = dto.propertyId !== undefined ? (dto.propertyId || null) : (prior?.property_id ?? null);
      const finalDate = dto.collectionDate !== undefined ? (dto.collectionDate || null) : (prior?.collection_date ?? null);
      const finalItems = Array.isArray(dto.items) ? dto.items : (prior?.items ?? []);
      const year = Number(String(finalDate || new Date().toISOString()).slice(0, 4));
      const finalType = typeId || (dto.id ? (await this.tenant.query<any>(council, `SELECT type_id FROM property.waste_booking WHERE id=$1`, [dto.id]))[0]?.type_id : null);
      const unlimited = finalType ? !!(await this.tenant.query<any>(council, `SELECT unlimited_free FROM property.waste_booking_type WHERE id=$1`, [finalType]))[0]?.unlimited_free : false;
      /* A type with unlimited bookings at no extra cost uses none of the
         property's yearly allowance: it counts as 0 and is never refused. */
      units = unlimited ? { units: 0, oversized: false } : this.entitlementUnits(await this.yearRule(council, year), finalItems);
      const touches = !prior || dto.items !== undefined || dto.collectionDate !== undefined || dto.propertyId !== undefined || (prior.status === 'draft' && finalStatus !== 'draft');
      if (touches && units.units > 0 && !['draft', 'cancelled'].includes(finalStatus)) {
        await this.assertWithinAllowance(council, finalProperty, finalDate, units.units, dto.id || null);
      }
    }

    const bookingId = await this.tenant.withUser(council, user, async (c) => {
      let id = dto.id;
      const itemCount = Array.isArray(dto.items) ? dto.items.reduce((s: number, it: any) => s + (Number(it.quantity) || 1), 0) : (Number(dto.itemCount) || 0);
      const slotDate = dto.slotId ? (await c.query(`SELECT slot_date FROM property.waste_collection_slot WHERE id=$1`, [dto.slotId])).rows[0]?.slot_date : null;
      const collectionDate = dto.collectionDate || slotDate || null;
      if (id) {
        // OMITTED MEANS UNCHANGED, for every column — an update writes only what
        // the caller actually sent.
        //
        // Most of what is stored here belongs to the RESIDENT, not to whoever
        // happens to be saving: `intake_data` holds the answers they typed,
        // `iwasteless` is their opt-in to advertise the item, and the description,
        // items and collection day are the booking itself. The update used to
        // write every column unconditionally, so a partial save — POST
        // /api/waste/bookings {id, collectionDate} to move a pickup a day, or the
        // portal re-listing an item on the noticeboard — blanked the description,
        // the collection date, the item count and the contact details, and
        // detached the collection slot. The listing then fell back to "Household
        // items" with no date, and the resident's booking lost the answers they
        // had given. The staff web form happens to re-post the whole record,
        // which masked it; every other caller destroyed data.
        //
        // The distinction being preserved is between ABSENT and EMPTY: a key the
        // caller never sent keeps its stored value, while a key sent as null, ''
        // or `{}` is a deliberate clear and is written. That is why this builds
        // the SET list rather than COALESCE-ing everything — COALESCE cannot tell
        // "I didn't mention the description" from "delete the description".
        const sent = (k: string) => dto[k] !== undefined;
        const sets: string[] = ['status=COALESCE($2,status)'];
        const vals: any[] = [id, dto.status || null];
        const put = (col: string, v: any, cast = '') => { vals.push(v); sets.push(`${col}=$${vals.length}${cast}`); };
        if (sent('slotId')) put('slot_id', dto.slotId || null);
        // The collection date moves when either the date or the slot is given,
        // because a slot carries its own date.
        if (sent('collectionDate') || sent('slotId')) put('collection_date', collectionDate);
        if (sent('zone')) put('zone', dto.zone || null);
        // Where the collection actually happens. This column was missing from the
        // SET list entirely, so moving a booking to a different address answered
        // 200 and changed nothing: the row kept its old property, and `getBooking`
        // reads the property's address in preference to the typed one, so the app
        // showed the address the resident had just replaced. Both halves of the
        // location are written together for that reason — clearing the property is
        // the only way a typed address becomes the one the crew is given.
        if (sent('propertyId')) put('property_id', dto.propertyId || null);
        if (sent('locationText')) put('location_text', dto.locationText || null);
        if (sent('description')) put('description', dto.description || null);
        // The tally and the item rows are one fact, so they move together — a
        // count written without the rows it counts is worse than no count at all.
        if (sent('items') || sent('itemCount')) put('item_count', itemCount);
        if (sent('intakeData')) put('intake_data', JSON.stringify(dto.intakeData || {}), '::jsonb');
        if (sent('iwasteless')) put('iwasteless', !!dto.iwasteless, '::boolean');
        if (sent('contactName')) put('contact_name', dto.contactName || null);
        if (sent('contactPhone')) put('contact_phone', dto.contactPhone || null);
        await c.query(`UPDATE property.waste_booking SET ${sets.join(', ')} WHERE id=$1`, vals);
      } else {
        const num = (await c.query(`SELECT meta.next_sequence_value('WASTE_BOOKING_NUMBER') AS n`)).rows[0].n;
        id = (await c.query(
          `INSERT INTO property.waste_booking (booking_number, type_id, customer_id, property_id, status, slot_id, collection_date, zone, location_text, description,
             item_count, intake_data, chargeable, fee_amount, entitlement_used, iwasteless, contact_name, contact_phone, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15,$16,$17,$18,$19) RETURNING id`,
          [num, typeId, dto.customerId || null, dto.propertyId || null, dto.status || (dto.asDraft ? 'draft' : 'requested'), dto.slotId || null, collectionDate, dto.zone || null,
           dto.locationText || null, dto.description || null, itemCount, JSON.stringify(dto.intakeData || {}), chargeable, feeAmount, entitlementUsed, !!dto.iwasteless, dto.contactName || null, dto.contactPhone || null, user])).rows[0].id;
      }
      // Rebuild items.
      if (Array.isArray(dto.items)) {
        await c.query(`DELETE FROM property.waste_booking_item WHERE booking_id=$1`, [id]);
        let seq = 1;
        for (const it of dto.items) { if (!it || !it.description) continue; await c.query(`INSERT INTO property.waste_booking_item (booking_id, seq, description, quantity) VALUES ($1,$2,$3,$4)`, [id, seq++, it.description, Math.max(1, Number(it.quantity) || 1)]); }
      }
      if (dto.oversized != null) await c.query(`UPDATE property.waste_booking SET oversized=$2 WHERE id=$1`, [id, !!dto.oversized]);
      if (units != null) {
        await c.query(`UPDATE property.waste_booking SET entitlement_units=$2 WHERE id=$1`, [id, units.units]);
        // The council's oversized rule marks it for the crew too; it never
        // clears a flag an officer set by hand.
        if (units.oversized) await c.query(`UPDATE property.waste_booking SET oversized=true WHERE id=$1`, [id]);
      }
      return id;
    });

    // Bill the over-entitlement fee to AR/GL (separate transaction; keeps GL atomic within AR).
    if (!dto.id && chargeable && feeAmount > 0 && dto.customerId) {
      try {
        const debtorId = await this.debtorForCustomer(council, user, dto.customerId);
        const num = (await this.tenant.query<any>(council, `SELECT booking_number FROM property.waste_booking WHERE id=$1`, [bookingId]))[0]?.booking_number;
        const inv = await this.ar.createInvoice(council, user, {
          debtorId, description: `Waste booking ${num} — ${typeRow?.name || ''}`.trim(),
          lines: [{ description: `${typeRow?.name || 'Waste collection'} (over annual entitlement)`, quantity: 1, unitPrice: feeAmount, taxable: feeTaxable, revenueAccountCode: '4400' }],
        });
        try {
          await this.tenant.withUser(council, user, async (c) => { await c.query(`UPDATE property.waste_booking SET ar_invoice_id=$2 WHERE id=$1`, [bookingId, inv.id]); });
        } catch (linkErr: any) {
          /* THE INVOICE EXISTS AND THE BOOKING DOES NOT KNOW ABOUT IT, which is
             the worse of the two failures here and used to be silent. The
             invoice and its GL journal are already committed on their own
             connection, so the resident's debtor account carries a charge, the
             booking reads "not billed", and there is no way to reach one from
             the other — an officer seeing an unbilled chargeable booking raises
             a SECOND invoice. So the invoice is cancelled: it was raised
             seconds ago and cannot have been receipted, and an uncharged
             booking that says so is recoverable while a duplicate charge to a
             resident is not. The venue module reached the same conclusion; see
             cancelUnpaidBookingInvoices there. */
          await this.ar.cancelInvoice(council, user, inv.id).catch((undoErr: any) => {
            this.log.error(`Waste booking ${bookingId}: could not link AR invoice ${inv.id} to the booking AND could not cancel it (${undoErr?.message}). This invoice is on the debtor with nothing pointing at it.`);
          });
          this.log.error(`Waste booking ${bookingId}: AR invoice ${inv.id} was raised but could not be linked (${linkErr?.message}); it has been cancelled. The booking is still flagged chargeable.`);
        }
      } catch (e: any) {
        /* The booking is never failed because billing hiccupped: the collection
           is the thing the resident asked for. But this used to bind `e` and
           discard it with no logger on the class, so a council simply never
           charged for the pickup and nothing anywhere said so. The comment
           promised "flagged for follow-up" and there was no follow-up: no
           screen, report or watchdog looks for a chargeable booking with no
           invoice. It is said out loud now, with the booking number in it. */
        this.log.error(`Waste booking ${bookingId}: the over-entitlement fee of ${feeAmount} could not be billed (${e?.message}). The booking stands and is still flagged chargeable — raise the invoice by hand.`);
      }
    }

    // Maintain the iWasteless noticeboard listing.
    await this.syncNoticeboard(council, user, bookingId);
    if (!dto.id) await this.logBookingEvent(council, user, bookingId, 'created', dto.oversized ? 'Booking created (oversized)' : 'Booking created');
    else await this.logBookingEvent(council, user, bookingId, 'updated', 'Booking details updated');
    if (!dto.id) await this.logBookingCreated(council, user, bookingId);
    const saved = await this.getBooking(council, bookingId);
    // A NEW booking that is not a draft has been lodged with the council here
    // and now, so this is its acknowledgement. `notifyBooking` skips a draft, so
    // a resident part-way through the wizard is not told their bin is booked.
    if (!dto.id) {
      const lodgedWhen = this.longDate(saved.collectionDate);
      await this.notifyBooking(council, saved, 'booking lodged',
        `Your ${saved.type || 'waste collection'} booking has been lodged with the council`
        + `${lodgedWhen ? ` for ${lodgedWhen}` : ' — we will confirm a collection date shortly'}.`,
        { key: 'waste_booking.lodged' });
    }
    return saved;
  }

  private async debtorForCustomer(council: string, user: string | null, customerId: string): Promise<string> {
    const existing = (await this.tenant.query<any>(council, `SELECT id FROM property.ar_debtor WHERE customer_id=$1 LIMIT 1`, [customerId]))[0];
    if (existing) return existing.id;
    const cust = (await this.tenant.query<any>(council, `SELECT full_name, email, phone FROM property.customer WHERE id=$1`, [customerId]))[0];
    const d = await this.ar.saveDebtor(council, user, { name: cust?.full_name || 'Resident', email: cust?.email || null, phone: cust?.phone || null, customerId });
    return d.id;
  }

  /** Create / refresh / retire the reuse noticeboard listing for a booking. */
  private async syncNoticeboard(council: string, user: string | null, bookingId: string) {
    const b = (await this.tenant.query<any>(council,
      `SELECT b.iwasteless, b.status, b.description, b.collection_date, b.property_id, b.location_text,
              COALESCE(p.formatted_address, b.location_text) AS display_location,
              (SELECT id FROM property.waste_attachment a WHERE a.booking_id=b.id AND a.is_public=true AND a.content_type LIKE 'image/%' ORDER BY a.created_at DESC LIMIT 1) AS photo_id
         FROM property.waste_booking b LEFT JOIN property.property p ON p.id=b.property_id WHERE b.id=$1`, [bookingId]))[0];
    if (!b) return;
    await this.tenant.withUser(council, user, async (c) => {
      const existing = (await c.query(`SELECT id, status FROM property.waste_noticeboard WHERE booking_id=$1`, [bookingId])).rows[0];
      /* THE ITEMS, NEVER THE NOTES (build 26, staff testing 16 November: "Please
         park in the laneway" was the public title of a listing). The booking's
         notes are written for the crew and were published first. The board now
         describes what is being given away and nothing else; migration 0490
         corrected the listings already up. */
      const itemsDesc = (await c.query(`SELECT string_agg(quantity || '× ' || description, ', ' ORDER BY description) AS d FROM property.waste_booking_item WHERE booking_id=$1`, [bookingId])).rows[0]?.d || 'Household items';
      if (b.iwasteless && ['requested', 'scheduled', 'draft'].includes(b.status)) {
        if (existing) {
          await c.query(`UPDATE property.waste_noticeboard SET display_location=$2, description=$3, proposed_collection_date=$4, photo_attachment_id=$5, status=CASE WHEN status IN ('withdrawn','expired') THEN 'active' ELSE status END WHERE booking_id=$1`,
            [bookingId, b.display_location, itemsDesc, b.collection_date, b.photo_id || null]);
        } else {
          await c.query(`INSERT INTO property.waste_noticeboard (booking_id, property_id, display_location, description, proposed_collection_date, photo_attachment_id, status) VALUES ($1,$2,$3,$4,$5,$6,'active')`,
            [bookingId, b.property_id || null, b.display_location, itemsDesc, b.collection_date, b.photo_id || null]);
        }
      } else if (existing && existing.status === 'active') {
        // Opted out / no longer open — retire the listing.
        await c.query(`UPDATE property.waste_noticeboard SET status='withdrawn' WHERE booking_id=$1`, [bookingId]);
      }
    });
  }

  async schedule(council: string, user: string | null, id: string, dto: { slotId?: string; collectionDate?: string; zone?: string }) {
    if (dto.slotId) {
      const slot = (await this.tenant.query<any>(council,
        `SELECT s.capacity, (SELECT count(*)::int FROM property.waste_booking b WHERE b.slot_id=s.id AND b.status<>'cancelled' AND b.id<>$2) AS booked FROM property.waste_collection_slot s WHERE s.id=$1`, [dto.slotId, id]))[0];
      if (!slot) throw new NotFoundException('Collection slot not found');
      if (slot.booked >= slot.capacity) throw new BadRequestException('That collection day is full — please choose another.');
    }
    await this.tenant.withUser(council, user, async (c) => {
      const slotDate = dto.slotId ? (await c.query(`SELECT slot_date FROM property.waste_collection_slot WHERE id=$1`, [dto.slotId])).rows[0]?.slot_date : null;
      await c.query(`UPDATE property.waste_booking SET status='scheduled', slot_id=$2, collection_date=COALESCE($3,$4,collection_date), zone=COALESCE($5,zone) WHERE id=$1`,
        [id, dto.slotId || null, dto.collectionDate || null, slotDate || null, dto.zone || null]);
    });
    await this.syncNoticeboard(council, user, id);
    const booking = await this.getBooking(council, id);
    // The collection date is the whole point of the booking, so this is the one
    // update the resident most needs: it tells them which night to put the items out.
    const when = this.longDate(booking.collectionDate);
    await this.notifyBooking(council, booking, when ? `collection booked for ${when}` : 'collection booked',
      `Your ${booking.type || 'waste collection'} booking is scheduled${when ? ` for ${when}` : ''}. Please have the items out by the kerb the night before.`,
      { key: 'waste_booking.confirmed' });
    return booking;
  }

  /** Append an entry to a booking's activity/history trail. Best-effort: an audit
   *  hiccup must never fail the booking action it records. */
  private async logBookingEvent(council: string, user: string | null, bookingId: string, eventType: string, detail?: string | null, isInternal = true) {
    try {
      await this.tenant.withUser(council, user, async (c) => {
        const me = user ? (await c.query(`SELECT display_name FROM platform.app_user WHERE id=$1`, [user])).rows[0] : null;
        await c.query(
          `INSERT INTO property.waste_booking_event (booking_id, event_type, detail, is_internal, actor_user_id, actor_name)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [bookingId, eventType, detail ? String(detail).slice(0, 2000) : null, isInternal, user, me?.display_name || null]);
      });
    } catch { /* audit logging is best-effort */ }
  }

  /** The activity/history timeline for a booking (newest first). */
  async bookingHistory(council: string, id: string) {
    return this.tenant.query<any>(council,
      `SELECT id, event_type AS "eventType", detail, is_internal AS "isInternal", actor_name AS "actor", created_at AS "at"
         FROM property.waste_booking_event WHERE booking_id=$1 ORDER BY created_at DESC, id DESC`, [id]);
  }

  /** Add a staff comment to a booking; showCustomer=true shares it with the resident. */
  async addComment(council: string, user: string | null, id: string, dto: { body?: string; showCustomer?: boolean } = {}) {
    const body = String(dto.body || '').trim();
    if (!body) throw new BadRequestException('Enter a comment');
    const exists = (await this.tenant.query<any>(council, `SELECT 1 FROM property.waste_booking WHERE id=$1`, [id]))[0];
    if (!exists) throw new NotFoundException('Booking not found');
    await this.logBookingEvent(council, user, id, 'comment', body, dto.showCustomer !== true);
    return { ok: true };
  }

  /** Communications logged against a booking (reuses the shared communication table). */
  async listCommunications(council: string, id: string) {
    return this.tenant.query<any>(council,
      `SELECT kind, direction, subject, body, occurred_at AS "occurredAt" FROM property.communication
        WHERE entity_code='waste_booking' AND record_id=$1 ORDER BY occurred_at DESC`, [id]);
  }
  async addCommunication(council: string, user: string | null, id: string, dto: any = {}) {
    const exists = (await this.tenant.query<any>(council, `SELECT 1 FROM property.waste_booking WHERE id=$1`, [id]))[0];
    if (!exists) throw new NotFoundException('Booking not found');
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, occurred_at, created_by)
         VALUES ('waste_booking',$1,$2,$3,$4,$5, now(), $6)`,
        [id, dto.kind || 'note', dto.direction || 'outbound', dto.subject || null, dto.body || null, user]);
    });
    return { ok: true };
  }

  async collect(council: string, user: string | null, id: string) {
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.waste_booking SET status='collected' WHERE id=$1`, [id]);
      await c.query(`UPDATE property.waste_noticeboard SET status='collected' WHERE booking_id=$1 AND status IN ('active','claimed')`, [id]);
    });
    await this.logBookingEvent(council, user, id, 'collected', 'Marked collected');
    const booking = await this.getBooking(council, id);
    await this.notifyBooking(council, booking, 'collected',
      `Your ${booking.type || 'waste collection'} has been collected. Thank you for booking it in.`,
      { key: 'waste_booking.collected' });
    return booking;
  }

  async cancel(council: string, user: string | null, id: string, dto: { reason?: string; override?: boolean } = {}) {
    const b = (await this.tenant.query<any>(council, `SELECT status, collection_date FROM property.waste_booking WHERE id=$1`, [id]))[0];
    if (!b) throw new NotFoundException('Booking not found');
    if (['collected', 'cancelled'].includes(b.status)) throw new BadRequestException(`A ${b.status} booking can’t be cancelled.`);
    // A draft has not been lodged with the council, so there is no collection to
    // be too late to call off and no cut-off to be past. `modifiability` only
    // counts 'requested' and 'scheduled' as pending, so it reported every draft
    // as unchangeable and the resident app's own "Cancel booking" button — which
    // it shows on drafts — failed with a cut-off message about a collection that
    // was never booked. A draft is always the resident's to abandon.
    if (!dto.override && b.status !== 'draft') {
      const m = await this.modifiability(council, b);
      if (!m.canModify) throw new BadRequestException('Changes for this booking have closed (past the cut-off before collection).');
    }
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.waste_booking SET status='cancelled', cancel_reason=$2 WHERE id=$1`, [id, dto.reason || null]);
      await c.query(`UPDATE property.waste_noticeboard SET status='withdrawn' WHERE booking_id=$1 AND status IN ('active','claimed')`, [id]);
    });
    await this.logBookingEvent(council, user, id, 'cancelled', dto.reason || null);
    const booking = await this.getBooking(council, id);
    // The reason travels with the message. Somebody who finds their collection
    // cancelled and is told only "cancelled" has to ring the council to learn why,
    // which is the phone call this notification exists to save.
    const reason = String(dto.reason || '').trim();
    await this.notifyBooking(council, booking, 'collection cancelled',
      `Your ${booking.type || 'waste collection'} booking has been cancelled.${reason ? ` Reason: ${reason}` : ''}`,
      { key: 'waste_booking.cancelled', merge: { reason } });
    return booking;
  }

  /** Confirm a draft booking — moves it from 'draft' to 'requested' so the council
   *  will action it. Only a draft can be confirmed; anything else is left as-is. */
  async confirmDraft(council: string, user: string | null, id: string) {
    const b = (await this.tenant.query<any>(council, `SELECT status FROM property.waste_booking WHERE id=$1`, [id]))[0];
    if (!b) throw new NotFoundException('Booking not found');
    if (b.status !== 'draft') throw new BadRequestException(`Only a draft booking can be confirmed (this one is ${b.status}).`);
    {
      const d = (await this.tenant.query<any>(council, `SELECT property_id, collection_date, entitlement_units FROM property.waste_booking WHERE id=$1`, [id]))[0];
      const u = d?.entitlement_units == null ? 1 : Number(d.entitlement_units);
      if (u > 0) await this.assertWithinAllowance(council, d?.property_id, d?.collection_date, u, id);
    }
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.waste_booking SET status='requested' WHERE id=$1`, [id]);
    });
    await this.syncNoticeboard(council, user, id);
    await this.logBookingEvent(council, user, id, 'confirmed', 'Draft confirmed');
    const booking = await this.getBooking(council, id);
    // The booking has only just stopped being a draft, so this is the first point
    // at which the resident has something lodged that the council will act on.
    const when = this.longDate(booking.collectionDate);
    await this.notifyBooking(council, booking, 'booking lodged',
      `Your ${booking.type || 'waste collection'} booking has been lodged with the council${when ? ` for ${when}` : ' — we will confirm a collection date shortly'}.`,
      { key: 'waste_booking.lodged' });
    return booking;
  }

  /** Change a pending booking's collection date/slot (staff or resident), within
   *  the change cut-off and the day/slot capacity. */
  async reschedule(council: string, user: string | null, id: string, dto: { collectionDate?: string; slotId?: string; override?: boolean } = {}) {
    const b = (await this.tenant.query<any>(council, `SELECT status, collection_date FROM property.waste_booking WHERE id=$1`, [id]))[0];
    if (!b) throw new NotFoundException('Booking not found');
    if (['collected', 'cancelled'].includes(b.status)) throw new BadRequestException(`A ${b.status} booking can’t be rescheduled.`);
    if (!dto.override) {
      const m = await this.modifiability(council, b);
      if (!m.canModify) throw new BadRequestException('Changes for this booking have closed (past the cut-off before collection).');
    }
    const newDate = dto.collectionDate || null;
    if (!newDate && !dto.slotId) throw new BadRequestException('Choose a new collection day.');
    // Capacity: honour the slot capacity, or the day’s annual-parameter maximum.
    if (dto.slotId) {
      const slot = (await this.tenant.query<any>(council,
        `SELECT s.capacity, (SELECT count(*)::int FROM property.waste_booking b WHERE b.slot_id=s.id AND b.status<>'cancelled' AND b.id<>$2) AS booked FROM property.waste_collection_slot s WHERE s.id=$1`, [dto.slotId, id]))[0];
      if (!slot) throw new NotFoundException('Collection slot not found');
      if (slot.booked >= slot.capacity) throw new BadRequestException('That collection day is full — please choose another.');
    } else if (newDate) {
      // Same shared verdict as saveBooking and the availability endpoints, so a
      // day a "change my collection day" picker offers is always accepted here.
      const day = await this.dayAvailability(council, newDate, { excludeBookingId: id });
      if (!day.bookable) throw new BadRequestException(day.reason!);
    }
    await this.tenant.withUser(council, user, async (c) => {
      const slotDate = dto.slotId ? (await c.query(`SELECT slot_date FROM property.waste_collection_slot WHERE id=$1`, [dto.slotId])).rows[0]?.slot_date : null;
      await c.query(`UPDATE property.waste_booking SET slot_id=$2, collection_date=COALESCE($3,$4,collection_date) WHERE id=$1`, [id, dto.slotId || null, newDate, slotDate || null]);
    });
    await this.syncNoticeboard(council, user, id);
    await this.logBookingEvent(council, user, id, 'rescheduled', newDate ? `Collection date changed to ${String(newDate).slice(0, 10)}` : 'Collection slot changed');
    const booking = await this.getBooking(council, id);
    // `b.collection_date` was read before the update, so it still holds the day the
    // resident had in their diary. Naming both dates is what makes the message
    // actionable — "moved to Thursday" is only useful if they know what it moved from.
    const was = this.longDate(b.collection_date);
    const now = this.longDate(booking.collectionDate);
    await this.notifyBooking(council, booking, now ? `moved to ${now}` : 'collection day changed',
      `Your ${booking.type || 'waste collection'} has been rescheduled${now ? ` to ${now}` : ''}${was && was !== now ? ` (it was ${was})` : ''}. Please have the items out by the kerb the night before.`,
      { key: 'waste_booking.date_changed', merge: { previousDate: was } });
    return booking;
  }

  // ---- attachments / photos -------------------------------------------------
  /**
   * `image/*` is not a safe rule on its own: `image/svg+xml` is an XML document
   * that can carry <script>, and a booking's public photo is served back inline
   * — to every signed-in resident, through the iWasteless noticeboard — with the
   * content type it was stored under. So the active-content types a browser
   * would execute are refused outright, matching AttachmentsService and the
   * resident photo path in PortalService. Parameters and casing are stripped
   * first so `IMAGE/SVG+XML; charset=utf-8` cannot walk past the comparison.
   */
  private attachmentAllowed(ct: string) {
    const c = bareContentType(ct);
    if (executesInBrowser(c)) return false;
    // Narrower than the shared list on purpose: a resident booking attachment is
    // a photo or a certificate of currency, never a spreadsheet.
    return /^image\//.test(c) || /^(application\/pdf|text\/plain|application\/octet-stream)$/.test(c);
  }

  async addAttachment(council: string, user: string | null, bookingId: string, dto: any) {
    const exists = (await this.tenant.query<any>(council, `SELECT id FROM property.waste_booking WHERE id=$1`, [bookingId]))[0];
    if (!exists) throw new NotFoundException('Booking not found');
    const raw = String(dto.dataBase64 || dto.data || '').replace(/^data:[^;]+;base64,/, '');
    const buf = Buffer.from(raw, 'base64');
    if (!buf.length) throw new BadRequestException('The file is empty');
    if (buf.length > WasteService.ATT_MAX) throw new BadRequestException('The file is too large (max 12 MB)');
    const ct = dto.contentType || 'application/octet-stream';
    if (!this.attachmentAllowed(ct)) throw new BadRequestException('That file type is not allowed');
    // A resident's photograph of the mattress on their nature strip, taken at
    // their own address: as personal as anything on a service request, and now
    // stored the same way in every sense. It used to call sealBlob directly,
    // which meant it landed in the database whatever ATTACHMENT_STORAGE said —
    // so a council that configured a file share for "resident photos" got the
    // service-request ones on the share and the waste ones in the database, with
    // nothing anywhere saying so. The id is minted here so the ciphertext is
    // bound to the row (storage/blob-crypto.ts).
    const attId = randomUUID();
    const placed = await this.storage.put(
      { council, table: 'property.waste_attachment', column: 'data', rowKey: attId }, 'waste', buf, ct);
    const id = await this.tenant.withUser(council, user, async (c) => {
      const name = (await c.query(`SELECT display_name FROM platform.app_user WHERE id=$1`, [user]).catch(() => ({ rows: [] as any[] }))).rows[0]?.display_name || null;
      const r = await c.query(
        `INSERT INTO property.waste_attachment (id, booking_id, filename, content_type, byte_size, data, storage, storage_key, storage_sealed, is_public, uploaded_by, uploaded_name)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [attId, bookingId, dto.filename || 'photo', ct, buf.length,
         placed.inline, placed.storage, placed.key, placed.sealedKeyId,
         /* `=== true`, matching this table's own DEFAULT false and both sibling
            attachment tables (sr_attachment, kb_attachment). It was `!== false`,
            which made the effective default PUBLIC and left the schema's default
            as dead code. Two things followed from an omitted flag: the file
            became the iWasteless noticeboard image for that booking, visible
            with the kerbside address to every signed-in resident, and
            record_metadata described it as a PUBLIC record and exported it to the
            council's EDRMS that way.
            Nothing shipped was affected, because the two staff callers and the
            resident noticeboard caller all send isPublic: true. That is the
            point: the callers that mean to publish already say so, so the default
            never had to mean it. Three tables deciding the same thing two
            different ways is how the next caller guesses wrong. */
         dto.isPublic === true, user, name]);
      // Describe it as a RECORD. A waste photo MAY appear on the iWasteless
      // noticeboard, which every signed-in resident can see, so the marking
      // follows is_public rather than assuming 'council' - a photo the council
      // publishes must not be filed as internal.
      await this.records.capture(council, {
        blobTable: 'property.waste_attachment', blobColumn: 'data', rowId: attId,
        registeredBy: user, metadataSource: 'captured', client: c,
      });
      return r.rows[0].id;
    });
    // A public photo may become the noticeboard image.
    await this.syncNoticeboard(council, user, bookingId);
    return { id };
  }

  async listAttachments(council: string, bookingId: string) {
    return this.tenant.query(council,
      `SELECT id, filename, content_type AS "contentType", byte_size AS "byteSize", is_public AS "isPublic",
              (content_type LIKE 'image/%') AS "isImage", '/api/waste/attachments/' || id AS url, created_at AS "createdAt"
         FROM property.waste_attachment WHERE booking_id=$1 ORDER BY created_at DESC`, [bookingId]);
  }

  /**
   * Open a booking attachment FOR DOWNLOAD.
   *
   * The row is read WITHOUT its `data` column and the bytes come from `body()`,
   * which the caller invokes once it has decided the requester may see them. That
   * matters more than the staff route makes it look: `PortalService.
   * wasteBookingPhoto` calls this method after re-checking against the database
   * that the booking really belongs to the signed-in resident, and on that path
   * the check is the privacy boundary, so nothing may be read before it.
   *
   * `body()` streams a photo on the share or in the bucket and returns a bounded
   * buffer for one in a `bytea` or an encrypted envelope — see
   * `AttachmentStorageService.openStored`.
   */
  async openAttachment(council: string, id: string): Promise<{
    filename: string; contentType: string; byteSize: number; body: () => Promise<BlobDelivery>;
  }> {
    const a = (await this.tenant.query<any>(council,
      `SELECT filename, content_type AS "contentType", byte_size AS "byteSize", storage, storage_key AS "storageKey"
         FROM property.waste_attachment WHERE id=$1`, [id]))[0];
    if (!a) throw new NotFoundException('Attachment not found');
    // Follow the ROW: where the bytes are, and whether they are sealed.
    const ref = { council, table: 'property.waste_attachment', column: 'data', rowKey: id };
    return {
      filename: a.filename, contentType: a.contentType, byteSize: Number(a.byteSize || 0),
      body: () => this.storage.openStored(ref, a.storage, a.storageKey, Number(a.byteSize || 0),
        async () => (await this.tenant.query<any>(council,
          `SELECT data FROM property.waste_attachment WHERE id=$1`, [id]))[0]?.data ?? null),
    };
  }

  // ---- iWasteless noticeboard ----------------------------------------------
  async noticeboard(council: string, opts: { status?: string } = {}) {
    const status = opts.status || 'active';
    return this.tenant.query(council,
      // `bookingId` / `ownerCustomerId` identify whose listing this is. They are
      // for the caller's own use — the resident portal uses them ONLY to decide
      // whether to show the owner their own "Remove my listing" button — and are
      // never forwarded to another resident: the board deliberately shows the
      // kerbside address and nothing about the person.
      `SELECT nb.id, nb.status, nb.display_location AS "displayLocation", nb.description, nb.proposed_collection_date AS "proposedCollectionDate",
              nb.photo_attachment_id AS "photoAttachmentId", nb.booking_id AS "bookingId", b.customer_id AS "ownerCustomerId",
              CASE WHEN nb.photo_attachment_id IS NOT NULL THEN '/api/waste/attachments/' || nb.photo_attachment_id END AS "photoUrl",
              t.name AS "type", nb.created_at AS "createdAt"
         FROM property.waste_noticeboard nb
         LEFT JOIN property.waste_booking b ON b.id=nb.booking_id
         LEFT JOIN property.waste_booking_type t ON t.id=b.type_id
        WHERE nb.status=$1 AND (nb.proposed_collection_date IS NULL OR nb.proposed_collection_date >= current_date - 1)
        ORDER BY nb.proposed_collection_date NULLS LAST, nb.created_at DESC`, [status]);
  }

  async claimNotice(council: string, user: string | null, id: string, dto: { note?: string } = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.waste_noticeboard SET status='claimed', claim_note=$2 WHERE id=$1 AND status='active' RETURNING id`, [id, dto.note || null]);
      if (!r.rows[0]) throw new BadRequestException('That listing is no longer available');
      return { ok: true };
    });
  }

  /**
   * Take a listing off the board.
   *
   * The booking's `iwasteless` opt-in is cleared at the same time, and that is
   * the important half. Withdrawing only the listing left the booking still
   * flagged as "advertise this", so the very next save of that booking — a staff
   * date change, a resident edit — ran `syncNoticeboard`, which re-activates a
   * withdrawn listing, and the item the resident had deliberately taken down
   * reappeared on the public board with nobody having asked for it.
   */
  async withdrawNotice(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      /* Neither rowCount was read, so withdrawing a listing that is not there
         answered "done". The resident route resolves and ownership-checks the
         listing first and was safe; the STAFF route goes straight here, and an
         officer acting on a stale grid row (somebody claimed or withdrew it
         while the page was open) was told it had been taken down while it was
         still on the board every signed-in resident sees. The staff screen
         already has a catch ready to show a refusal; there was no refusal to
         show. Ordered so the booking flag is cleared only once the listing
         itself has been. */
      const r = await c.query(`UPDATE property.waste_noticeboard SET status='withdrawn' WHERE id=$1 AND status <> 'withdrawn' RETURNING booking_id`, [id]);
      // `AND status <> 'withdrawn'` matters as much as the rowCount check: without
      // it an already-withdrawn listing still matched its own row, so the SECOND
      // press answered "done" exactly as a missing listing used to. An officer
      // pressing twice on a stale grid learns nothing either way.
      if (!r.rowCount) throw new NotFoundException('That listing is no longer on the noticeboard.');
      await c.query(`UPDATE property.waste_booking SET iwasteless=false WHERE id=$1`, [r.rows[0].booking_id]);
      return { ok: true };
    });
  }

  // ---- dashboard ------------------------------------------------------------
  // ---- annual parameters (configurable capacity) ---------------------------
  private round2 = (n: number) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  private static readonly DOW = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  private static readonly DOW_NAME = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  /** Monday=0 … Sunday=6 for a yyyy-mm-dd date (UTC-safe). */
  private dowIndex(date: string) { const d = new Date(date + 'T00:00:00Z'); return (d.getUTCDay() + 6) % 7; }

  async yearConfigs(council: string) {
    return this.tenant.query(council,
      `SELECT year, mon_on AS "monOn", mon_max AS "monMax", tue_on AS "tueOn", tue_max AS "tueMax",
              wed_on AS "wedOn", wed_max AS "wedMax", thu_on AS "thuOn", thu_max AS "thuMax",
              fri_on AS "friOn", fri_max AS "friMax", sat_on AS "satOn", sat_max AS "satMax",
              sun_on AS "sunOn", sun_max AS "sunMax",
              property_entitlement AS "propertyEntitlement",
              oversized_rule AS "oversizedRule", oversized_item AS "oversizedItem",
              oversized_min_qty AS "oversizedMinQty", oversized_counts_as AS "oversizedCountsAs",
              cleanups_per_year AS "cleanupsPerYear"
         FROM property.waste_year_config ORDER BY year DESC`);
  }

  async saveYearConfig(council: string, user: string | null, dto: any) {
    const year = Number(dto.year);
    if (!year || year < 2000 || year > 3000) throw new BadRequestException('Enter a valid calendar year');
    const b = (k: string, d = false) => dto[k] != null ? !!dto[k] : d;
    const m = (k: string, d = 0) => dto[k] != null && dto[k] !== '' ? Math.max(0, Number(dto[k])) : d;
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `INSERT INTO property.waste_year_config
           (year, mon_on, mon_max, tue_on, tue_max, wed_on, wed_max, thu_on, thu_max, fri_on, fri_max, sat_on, sat_max, sun_on, sun_max, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15, now())
         ON CONFLICT (year) DO UPDATE SET
           mon_on=EXCLUDED.mon_on, mon_max=EXCLUDED.mon_max, tue_on=EXCLUDED.tue_on, tue_max=EXCLUDED.tue_max,
           wed_on=EXCLUDED.wed_on, wed_max=EXCLUDED.wed_max, thu_on=EXCLUDED.thu_on, thu_max=EXCLUDED.thu_max,
           fri_on=EXCLUDED.fri_on, fri_max=EXCLUDED.fri_max, sat_on=EXCLUDED.sat_on, sat_max=EXCLUDED.sat_max,
           sun_on=EXCLUDED.sun_on, sun_max=EXCLUDED.sun_max, updated_at=now()`,
        [year, b('monOn', true), m('monMax', 100), b('tueOn', true), m('tueMax', 70), b('wedOn'), m('wedMax'),
         b('thuOn'), m('thuMax'), b('friOn'), m('friMax'), b('satOn'), m('satMax'), b('sunOn'), m('sunMax')]);
      /* THE PROPERTY'S ALLOWANCE AND THE OVERSIZED RULE (9 November). Written
         only when sent, so an older screen saving the weekdays leaves them as
         they were. A blank allowance means no limit for the year. */
      if (dto.propertyEntitlement !== undefined) {
        const n = dto.propertyEntitlement === null || dto.propertyEntitlement === '' ? null : Math.floor(Number(dto.propertyEntitlement));
        if (n !== null && (!Number.isFinite(n) || n < 0 || n > 365)) throw new BadRequestException('Bookings per property must be a whole number from 0 to 365, or blank for no limit.');
        await c.query(`UPDATE property.waste_year_config SET property_entitlement=$2 WHERE year=$1`, [year, n]);
      }
      if (dto.oversizedRule !== undefined || dto.oversizedItem !== undefined || dto.oversizedMinQty !== undefined || dto.oversizedCountsAs !== undefined) {
        const item = String(dto.oversizedItem ?? '').trim().slice(0, 60);
        const minQty = Math.floor(Number(dto.oversizedMinQty));
        const countsAs = Math.floor(Number(dto.oversizedCountsAs));
        if (dto.oversizedRule && !item) throw new BadRequestException('Name the item that makes a booking oversized (for example Mattress).');
        if (dto.oversizedMinQty !== undefined && (!Number.isFinite(minQty) || minQty < 1 || minQty > 50)) throw new BadRequestException('The number of items that makes a booking oversized must be from 1 to 50.');
        if (dto.oversizedCountsAs !== undefined && (!Number.isFinite(countsAs) || countsAs < 1 || countsAs > 10)) throw new BadRequestException('An oversized booking must count as 1 to 10 bookings.');
        await c.query(
          `UPDATE property.waste_year_config SET oversized_rule=COALESCE($2, oversized_rule), oversized_item=COALESCE(NULLIF($3,''), oversized_item),
                  oversized_min_qty=COALESCE($4, oversized_min_qty), oversized_counts_as=COALESCE($5, oversized_counts_as) WHERE year=$1`,
          [year, dto.oversizedRule === undefined ? null : !!dto.oversizedRule, item,
           dto.oversizedMinQty === undefined ? null : minQty, dto.oversizedCountsAs === undefined ? null : countsAs]);
      }
      /* Build 36: how many scheduled kerbside clean-ups each property has in the year. */
      if (dto.cleanupsPerYear !== undefined && dto.cleanupsPerYear !== null && dto.cleanupsPerYear !== '') {
        const n = Math.floor(Number(dto.cleanupsPerYear));
        if (!Number.isFinite(n) || n < 1 || n > 12) throw new BadRequestException('Scheduled clean-ups a year must be a whole number from 1 to 12.');
        await c.query(`UPDATE property.waste_year_config SET cleanups_per_year=$2 WHERE year=$1`, [year, n]);
      }
      return { year };
    });
  }

  async addYear(council: string, user: string | null, year?: number) {
    const y = year || (new Date().getUTCFullYear());
    // Default a new year off the most recent existing year, else sensible defaults.
    const prev = (await this.tenant.query<any>(council, `SELECT * FROM property.waste_year_config ORDER BY year DESC LIMIT 1`))[0];
    return this.tenant.withUser(council, user, async (c) => {
      if (prev) {
        await c.query(
          /* The allowance and the oversized rule carry forward with the
             weekdays; a council changes them for a year rather than setting
             them again every year. */
          `INSERT INTO property.waste_year_config (year, mon_on, mon_max, tue_on, tue_max, wed_on, wed_max, thu_on, thu_max, fri_on, fri_max, sat_on, sat_max, sun_on, sun_max,
             property_entitlement, oversized_rule, oversized_item, oversized_min_qty, oversized_counts_as)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) ON CONFLICT (year) DO NOTHING`,
          [y, prev.mon_on, prev.mon_max, prev.tue_on, prev.tue_max, prev.wed_on, prev.wed_max, prev.thu_on, prev.thu_max, prev.fri_on, prev.fri_max, prev.sat_on, prev.sat_max, prev.sun_on, prev.sun_max,
           prev.property_entitlement ?? null, !!prev.oversized_rule, prev.oversized_item || 'Mattress', prev.oversized_min_qty || 2, prev.oversized_counts_as || 2]);
      } else {
        await c.query(`INSERT INTO property.waste_year_config (year) VALUES ($1) ON CONFLICT DO NOTHING`, [y]);
      }
      return { year: y };
    });
  }

  /** The collection rule for a specific date (from its year's parameters). */
  async dayCapacity(council: string, date: string) {
    // `date` is required, and a missing one used to reach `date.slice(...)` and
    // come back as a 500 — the only param-free staff GET in the whole surface
    // that answered "something has gone wrong on the server" to what is simply
    // a request with a field left out. An omitted or malformed date is the
    // caller's mistake, so say so, and say what the format is.
    const iso = String(date ?? '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
      throw new BadRequestException('A date is required, in the form YYYY-MM-DD (for example ?date=2026-07-01).');
    }
    date = iso;
    const year = Number(date.slice(0, 4));
    const cfg = (await this.tenant.query<any>(council, `SELECT * FROM property.waste_year_config WHERE year=$1`, [year]))[0];
    const dow = this.dowIndex(date); const code = WasteService.DOW[dow];
    const on = cfg ? !!cfg[`${code}_on`] : false;
    const max = cfg ? Number(cfg[`${code}_max`]) : 0;
    return { date, dow, dayName: WasteService.DOW_NAME[dow], on, max, hasConfig: !!cfg };
  }

  /** yyyy-mm-dd, `n` days after `iso`. Deliberately arithmetic on a UTC instant
   *  rather than a local Date, so a server west of UTC doesn't shift the day. */
  private addDays(iso: string, n: number) {
    return new Date(new Date(iso + 'T00:00:00Z').getTime() + n * 86400000).toISOString().slice(0, 10);
  }

  /**
   * The ONE rule that decides whether a collection may be placed on a given day.
   *
   * It exists as a separate pure function because two callers must never be able
   * to disagree: `saveBooking`/`reschedule`, which REFUSE a bad day at submit
   * time, and `dayAvailability`/`bookableDays`, which tell a client which days to
   * OFFER. When those two were written independently, the resident app showed an
   * open calendar and the server rejected most of what it offered — the booking
   * could not be completed at all. Routing both through this one verdict makes
   * "offered" and "accepted" the same set by construction, not by coincidence.
   *
   * `hasConfig=false` means the council has not set that year's annual
   * parameters, and the historical behaviour is that anything goes. That is
   * preserved here deliberately: an unconfigured year must not become unbookable.
   */
  private dayVerdict(d: { iso: string; dayName: string; hasConfig: boolean; on: boolean; max: number; booked: number; earliest?: string | null }): { bookable: boolean; reason: string | null } {
    if (d.hasConfig) {
      if (!d.on) return { bookable: false, reason: `Collections don’t run on ${d.dayName}s. Please choose an available collection day.` };
      if (d.booked >= d.max) return { bookable: false, reason: `${d.dayName} ${d.iso} is full (${d.booked}/${d.max}). Please choose another collection day.` };
    }
    if (d.earliest && d.iso < d.earliest) {
      return { bookable: false, reason: `The earliest collection we can book is ${this.longDate(d.earliest)}. Please choose a later day.` };
    }
    return { bookable: true, reason: null };
  }

  /**
   * Whether one specific day can take a booking, and if not, why not in words a
   * resident can act on. `excludeBookingId` leaves the booking being edited out
   * of the day's tally, so moving a booking back onto its own (full) day is not
   * refused by the booking itself. `leadDays` is the type's minimum notice: pass
   * it on the resident path, leave it null for staff, who take same-day bookings
   * over the counter.
   */
  async dayAvailability(council: string, date: string, opts: { excludeBookingId?: string | null; leadDays?: number | null; from?: string } = {}) {
    const iso = String(date || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) throw new BadRequestException('Enter a collection date as YYYY-MM-DD.');
    const cap = await this.dayCapacity(council, iso);
    const booked = Number((await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM property.waste_booking
        WHERE collection_date=$1 AND status<>'cancelled'
          AND id <> COALESCE($2,'00000000-0000-0000-0000-000000000000'::uuid)`,
      [iso, opts.excludeBookingId || null]))[0].n);
    const earliest = opts.leadDays == null ? null : this.addDays(opts.from || new Date().toISOString().slice(0, 10), Math.max(0, Number(opts.leadDays) || 0));
    const v = this.dayVerdict({ iso, dayName: cap.dayName, hasConfig: cap.hasConfig, on: cap.on, max: cap.max, booked, earliest });
    return {
      date: iso, day: cap.dayName, dow: cap.dow, configured: cap.hasConfig, on: cap.on,
      max: cap.max, booked, available: cap.hasConfig ? Math.max(0, cap.max - booked) : null,
      bookable: v.bookable, reason: v.reason,
    };
  }

  /**
   * Every day in a window with a verdict on each — the list a booking calendar
   * needs so it can grey out what the server would refuse. Returns ALL days, not
   * just the good ones, because "Wednesday is disabled because collections don't
   * run on Wednesdays" is a far better screen than a calendar with holes in it.
   */
  async bookableDays(council: string, opts: { from?: string; to?: string; leadDays?: number | null; excludeBookingId?: string | null } = {}) {
    const today = new Date().toISOString().slice(0, 10);
    const from = (opts.from || today).slice(0, 10);
    let to = (opts.to || this.addDays(from, 90)).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) throw new BadRequestException('Enter the window as YYYY-MM-DD dates.');
    // A window is a convenience for the caller, not an invitation to walk a
    // decade a day at a time; 400 days covers any calendar a person can page to.
    if (to < from) to = from;
    if (to > this.addDays(from, 400)) to = this.addDays(from, 400);
    const leadDays = opts.leadDays == null ? null : Math.max(0, Number(opts.leadDays) || 0);
    const earliest = leadDays == null ? null : this.addDays(today, leadDays);

    const cfgs = (await this.yearConfigs(council)) as any[];
    const byYear = new Map<number, any>(); for (const c of cfgs) byYear.set(c.year, c);
    const counts = new Map<string, number>();
    (await this.tenant.query<any>(council,
      `SELECT to_char(collection_date,'YYYY-MM-DD') AS d, count(*)::int AS n
         FROM property.waste_booking
        WHERE collection_date BETWEEN $1 AND $2 AND status<>'cancelled'
          AND id <> COALESCE($3,'00000000-0000-0000-0000-000000000000'::uuid)
        GROUP BY 1`, [from, to, opts.excludeBookingId || null])).forEach((r) => counts.set(r.d, Number(r.n)));

    const days: any[] = [];
    const start = new Date(from + 'T00:00:00Z'), end = new Date(to + 'T00:00:00Z');
    for (let t = start.getTime(); t <= end.getTime(); t += 86400000) {
      const d = new Date(t); const iso = d.toISOString().slice(0, 10);
      const cfg = byYear.get(d.getUTCFullYear());
      const dow = (d.getUTCDay() + 6) % 7; const code = WasteService.DOW[dow]; const dayName = WasteService.DOW_NAME[dow];
      const on = cfg ? !!cfg[`${code}On`] : false;
      const max = cfg ? Number(cfg[`${code}Max`]) || 0 : 0;
      const booked = counts.get(iso) || 0;
      const v = this.dayVerdict({ iso, dayName, hasConfig: !!cfg, on, max, booked, earliest });
      days.push({ date: iso, day: dayName, configured: !!cfg, on, max, booked, available: cfg ? Math.max(0, max - booked) : null, bookable: v.bookable, reason: v.reason });
    }
    return { from, to, leadDays, earliest, days };
  }

  /** The booking calendar: every collection day in the window with current vs
   *  available bookings, derived from the annual parameters + ad-hoc slots.
   *  `excludeBookingId` leaves the booking being edited out of the tally, so its
   *  own day never shows as full to the person moving it. */
  async calendar(council: string, opts: { from?: string; to?: string; excludeBookingId?: string | null } = {}) {
    const from = opts.from || new Date().toISOString().slice(0, 10);
    const to = opts.to || new Date(Date.now() + 120 * 86400000).toISOString().slice(0, 10);
    const cfgs = (await this.yearConfigs(council)) as any[];
    const byYear = new Map<number, any>(); for (const c of cfgs) byYear.set(c.year, c);
    // Count bookings per date once.
    const counts = new Map<string, number>();
    (await this.tenant.query<any>(council,
      `SELECT to_char(collection_date,'YYYY-MM-DD') AS d, count(*)::int AS n
         FROM property.waste_booking
        WHERE collection_date BETWEEN $1 AND $2 AND status<>'cancelled'
          AND id <> COALESCE($3,'00000000-0000-0000-0000-000000000000'::uuid)
        GROUP BY 1`, [from, to, opts.excludeBookingId || null])).forEach((r) => counts.set(r.d, Number(r.n)));
    const days: any[] = [];
    const start = new Date(from + 'T00:00:00Z'), end = new Date(to + 'T00:00:00Z');
    for (let t = start.getTime(); t <= end.getTime(); t += 86400000) {
      const d = new Date(t); const iso = d.toISOString().slice(0, 10);
      const cfg = byYear.get(d.getUTCFullYear()); if (!cfg) continue;
      const dow = (d.getUTCDay() + 6) % 7; const code = WasteService.DOW[dow];
      if (!cfg[`${code}On`]) continue;
      const max = Number(cfg[`${code}Max`]) || 0; const current = counts.get(iso) || 0;
      days.push({ date: iso, day: WasteService.DOW_NAME[dow], max, current, available: Math.max(0, max - current) });
    }
    return { from, to, days };
  }

  async settings(council: string) {
    const s = (await this.tenant.query<any>(council,
      `SELECT depot_name AS "depotName", depot_lat AS "depotLat", depot_lng AS "depotLng", change_cutoff_hours AS "changeCutoffHours" FROM property.waste_settings WHERE id=1`))[0];
    return s || { depotName: 'Council Depot', depotLat: -30.515, depotLng: 151.665, changeCutoffHours: 0 };
  }
  async saveSettings(council: string, user: string | null, dto: any) {
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.waste_settings SET depot_name=COALESCE($1,depot_name), depot_lat=COALESCE($2,depot_lat), depot_lng=COALESCE($3,depot_lng), change_cutoff_hours=COALESCE($4,change_cutoff_hours), updated_at=now() WHERE id=1`,
        [dto.depotName || null, dto.depotLat != null && dto.depotLat !== '' ? Number(dto.depotLat) : null, dto.depotLng != null && dto.depotLng !== '' ? Number(dto.depotLng) : null,
         dto.changeCutoffHours != null && dto.changeCutoffHours !== '' ? Math.max(0, Number(dto.changeCutoffHours)) : null]);
    });
    return this.settings(council);
  }

  /** The moment after which a booking for `collectionDate` can no longer be
   *  changed/cancelled: the start of the collection day, less the council's
   *  configured cut-off hours. Returns null when there's no collection date. */
  private async changeDeadline(council: string, collectionDate: any): Promise<Date | null> {
    if (!collectionDate) return null;
    // collectionDate is a 'yyyy-mm-dd' string (DATE columns and DTOs) or a Date.
    // Derive the calendar day WITHOUT going through a UTC parse + local getters,
    // which would shift a day on a server west of UTC. Use the string's own digits.
    const iso = collectionDate instanceof Date
      ? `${collectionDate.getFullYear()}-${String(collectionDate.getMonth() + 1).padStart(2, '0')}-${String(collectionDate.getDate()).padStart(2, '0')}`
      : String(collectionDate).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
    const s = await this.settings(council);
    const dayStart = new Date(iso + 'T00:00:00Z').getTime();
    return new Date(dayStart - Number(s.changeCutoffHours || 0) * 3600000);
  }
  /** Whether a booking may still be modified: it's pending collection and we're
   *  before the change deadline (unless a staff override is passed). */
  async modifiability(council: string, booking: any) {
    const deadline = await this.changeDeadline(council, booking.collection_date || booking.collectionDate);
    const pending = ['requested', 'scheduled'].includes(booking.status);
    const open = pending && (!deadline || Date.now() < deadline.getTime());
    return { pending, deadline: deadline ? deadline.toISOString() : null, canModify: open };
  }

  // ---- today's collections + navigation plan --------------------------------
  /** Stable pseudo-coordinates around the depot for an address that has no
   *  geocode yet — so the run sheet and map always render. Deterministic. */
  private syntheticCoord(seed: string, depotLat: number, depotLng: number) {
    let h = 0; for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
    const dLat = (((h & 0xffff) / 0xffff) - 0.5) * 0.09;         // ~±5 km
    const dLng = ((((h >> 16) & 0xffff) / 0xffff) - 0.5) * 0.09;
    return { lat: Number(depotLat) + dLat, lng: Number(depotLng) + dLng };
  }
  private async collectionRows(council: string, date: string) {
    const dep = await this.settings(council);
    const rows = await this.tenant.query<any>(council,
      `SELECT b.id, b.booking_number AS "referenceNumber", b.status, b.oversized,
              COALESCE(p.formatted_address, b.location_text, 'Address on file') AS "address",
              b.zone AS "location", b.description, t.name AS "type",
              (SELECT string_agg(i.description || CASE WHEN i.quantity>1 THEN ' ×'||i.quantity ELSE '' END, ', ') FROM property.waste_booking_item i WHERE i.booking_id=b.id) AS "items",
              p.geometry AS "geometry", (b.status='collected') AS "finalised"
         FROM property.waste_booking b
         LEFT JOIN property.waste_booking_type t ON t.id=b.type_id
         LEFT JOIN property.property p ON p.id=b.property_id
        WHERE b.collection_date=$1 AND b.status IN ('requested','scheduled','collected')
        ORDER BY b.booking_number`, [date]);
    return rows.map((r: any) => this.mapCollectionRow(r, dep));
  }
  private mapCollectionRow(r: any, dep: any) {
    let lat: number | null = null, lng: number | null = null;
    const g = r.geometry;
    const coords = g && g.type === 'Point' ? g.coordinates : null;
    if (Array.isArray(coords) && coords.length >= 2) { lng = Number(coords[0]); lat = Number(coords[1]); }
    if (lat == null || lng == null || !isFinite(lat) || !isFinite(lng)) { const s = this.syntheticCoord(r.address || r.referenceNumber || r.id, dep.depotLat, dep.depotLng); lat = s.lat; lng = s.lng; }
    const { geometry, ...rest } = r;
    return { ...rest, lat, lng, additionalDetails: r.items || '' };
  }
  async collections(council: string, opts: { date?: string } = {}) {
    const date = opts.date || new Date().toISOString().slice(0, 10);
    return { date, rows: await this.collectionRows(council, date) };
  }

  /** All pending (not-yet-collected) collections from today forward — the field
   *  crew's forward run list, grouped by day on the client. */
  async upcomingCollections(council: string) {
    const dep = await this.settings(council);
    const rows = await this.tenant.query<any>(council,
      `SELECT b.id, b.booking_number AS "referenceNumber", b.status, b.oversized,
              b.collection_date AS "collectionDate",
              COALESCE(p.formatted_address, b.location_text, 'Address on file') AS "address",
              b.zone AS "location", b.description, t.name AS "type",
              (SELECT string_agg(i.description || CASE WHEN i.quantity>1 THEN ' ×'||i.quantity ELSE '' END, ', ') FROM property.waste_booking_item i WHERE i.booking_id=b.id) AS "items",
              p.geometry AS "geometry", false AS "finalised"
         FROM property.waste_booking b
         LEFT JOIN property.waste_booking_type t ON t.id=b.type_id
         LEFT JOIN property.property p ON p.id=b.property_id
        WHERE b.status IN ('requested','scheduled')
          AND (b.collection_date IS NULL OR b.collection_date >= current_date)
        ORDER BY b.collection_date NULLS LAST, b.booking_number`);
    return { rows: rows.map((r: any) => this.mapCollectionRow(r, dep)) };
  }

  /** Optimise the collection route for a day (nearest-neighbour from the depot,
   *  round-trip). Returns the ordered stops + total straight-line distance (km). */
  async navigationPlan(council: string, opts: { date?: string } = {}) {
    const date = opts.date || new Date().toISOString().slice(0, 10);
    const dep = await this.settings(council);
    const stops = (await this.collectionRows(council, date)).filter((r) => r.status !== 'collected');
    const depot = { lat: Number(dep.depotLat), lng: Number(dep.depotLng), name: dep.depotName };
    const km = (a: any, b: any) => { const R = 6371, toR = (x: number) => x * Math.PI / 180; const dLat = toR(b.lat - a.lat), dLng = toR(b.lng - a.lng); const s = Math.sin(dLat / 2) ** 2 + Math.cos(toR(a.lat)) * Math.cos(toR(b.lat)) * Math.sin(dLng / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(s)); };
    const remaining = [...stops]; const ordered: any[] = []; let cur = depot; let total = 0;
    while (remaining.length) {
      let bi = 0, bd = Infinity;
      for (let i = 0; i < remaining.length; i++) { const d = km(cur, remaining[i]); if (d < bd) { bd = d; bi = i; } }
      total += bd; const next = remaining.splice(bi, 1)[0]; ordered.push({ ...next, seq: ordered.length + 1, legKm: this.round2(bd) }); cur = next;
    }
    if (ordered.length) total += km(cur, depot);   // return to depot
    return { date, depot, stops: ordered, totalKm: this.round2(total), count: ordered.length };
  }

  async bulkComplete(council: string, user: string | null, ids: string[]) {
    if (!Array.isArray(ids) || !ids.length) throw new BadRequestException('Select at least one collection');
    let done = 0;
    for (const id of ids) { try { await this.collect(council, user, id); done++; } catch { /* skip already-collected / invalid */ } }
    return { completed: done };
  }

  async summary(council: string) {
    const s = (await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE status IN ('requested','scheduled'))::int AS open,
              count(*) FILTER (WHERE status='scheduled')::int AS scheduled,
              count(*) FILTER (WHERE status='collected')::int AS collected,
              count(*) FILTER (WHERE chargeable=true)::int AS chargeable,
              count(*)::int AS total FROM property.waste_booking`))[0];
    const nb = (await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE status='active')::int AS active, count(*) FILTER (WHERE status='claimed')::int AS claimed, count(*)::int AS total FROM property.waste_noticeboard`))[0];
    return { bookings: s, noticeboard: nb };
  }

  /** iConcierge-style waste dashboard: KPI banners, lodged-by + type donuts,
   *  and a weekly bookings trend. Optionally scoped to one waste type. */
  async dashboard(council: string, opts: { from?: string; to?: string; typeId?: string } = {}) {
    const from = opts.from || null, to = opts.to || null, tid = opts.typeId || null;
    const inRange = `($1::date IS NULL OR b.created_at::date >= $1) AND ($2::date IS NULL OR b.created_at::date <= $2)`;
    const forType = `($3::uuid IS NULL OR b.type_id = $3)`;
    const p = [from, to, tid];
    const k = (await this.tenant.query<any>(council,
      `SELECT
         count(*) FILTER (WHERE ${inRange} AND ${forType})::int AS received,
         count(*) FILTER (WHERE b.status IN ('requested','scheduled') AND ${forType})::int AS pending,
         count(*) FILTER (WHERE b.created_by IS NULL AND ${inRange} AND ${forType})::int AS lodged_customer,
         count(*) FILTER (WHERE b.iwasteless=true AND ${forType})::int AS iwasteless,
         count(*) FILTER (WHERE b.status='collected' AND ${forType})::int AS collected
       FROM property.waste_booking b`, p))[0];
    const lodged = (await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE b.created_by IS NULL)::int AS customer, count(*) FILTER (WHERE b.created_by IS NOT NULL)::int AS staff
         FROM property.waste_booking b WHERE ${inRange} AND ${forType}`, p))[0];
    const byType = await this.tenant.query<any>(council,
      `SELECT t.id, t.name AS "label", count(*)::int AS "value"
         FROM property.waste_booking b JOIN property.waste_booking_type t ON t.id=b.type_id
        WHERE ${inRange} AND ${forType}
        GROUP BY t.id, t.name ORDER BY count(*) DESC LIMIT 7`, p);
    const forTypeW = `($1::uuid IS NULL OR b.type_id = $1)`;
    const weekly = await this.tenant.query<any>(council,
      `WITH wks AS (SELECT date_trunc('week', generate_series(date_trunc('week', now()) - interval '11 weeks', date_trunc('week', now()), interval '1 week')) AS w)
       SELECT to_char(w,'DD Mon') AS "label",
         (SELECT count(*) FROM property.waste_booking b WHERE date_trunc('week',b.created_at)=w AND ${forTypeW}) AS "bookings"
       FROM wks ORDER BY w`, [tid]);
    return {
      kpis: {
        received: Number(k.received), pending: Number(k.pending), lodgedByCustomer: Number(k.lodged_customer),
        iwasteless: Number(k.iwasteless), collected: Number(k.collected),
      },
      lodgedBy: { customer: Number(lodged.customer), staff: Number(lodged.staff) },
      byType: byType.map((r) => ({ id: r.id, label: r.label, value: Number(r.value) })),
      weekly: weekly.map((w) => ({ label: w.label, bookings: Number(w.bookings) })),
    };
  }
}
