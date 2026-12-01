import { Injectable, BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

import { round2 as r2 } from '../common/money';
/**
 * RangeService — Hudson Park Driving Range (staff/admin Phase-1 core).
 *
 *   • Bays          — individually-numbered hitting positions with attributes.
 *   • Products      — ball buckets, prepaid value cards, club hire, kids club.
 *   • Ball credit   — a per-customer balance backed by an IMMUTABLE ledger; a
 *                     value card credits balls, a dispense deducts them, and
 *                     every movement is written with a running balance so the
 *                     prepaid liability is always auditable.
 *   • Bookings      — a bay reserved for a period, peak/off-peak band, with
 *                     check-in / no-show / complete / move and buy-more-balls.
 *   • Bay board     — today's live view of every bay for the front counter.
 *   • Config/hours  — trading hours, peak bands and the booking rules.
 */
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Everything that points at a bay. A bay is only ever deletable when all six are
 * zero, which in practice means one keyed in error and never used for anything.
 */
interface BayUsage {
  bookings: number; ballMovements: number; closures: number;
  lessons: number; coachWindows: number; devices: number;
}

/**
 * Why this bay cannot be deleted, or null when it can be. Said in two places,
 * so written in one: the bay list carries it, so the editor can refuse with the
 * reason in front of the officer, and `deleteBay` says it again for anything
 * that reaches the route another way.
 *
 * The wording points at "Out of service" because that is the right answer for
 * almost every bay. Delete is only for one keyed in error, which is the only
 * case where nothing at all refers to it.
 */
function bayBlockedBy(u: BayUsage): string | null {
  const parts: string[] = [];
  if (u.bookings) parts.push(plural(u.bookings, 'booking', 'bookings'));
  if (u.lessons) parts.push(plural(u.lessons, 'lesson', 'lessons'));
  if (u.ballMovements) parts.push(plural(u.ballMovements, 'ball ledger movement', 'ball ledger movements'));
  if (u.closures) parts.push(plural(u.closures, 'recorded closure', 'recorded closures'));
  if (u.coachWindows) parts.push(plural(u.coachWindows, 'coach availability window', 'coach availability windows'));
  if (u.devices) parts.push(plural(u.devices, 'device', 'devices'));
  if (!parts.length) return null;
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
  return `This bay has ${list} against it. Set its status to "Out of service" instead, which takes it off the board and stops it being booked while the history it is named in stays readable.`;
}

const BAY_USAGE_SQL = `
  (SELECT count(*)::int FROM property.range_booking WHERE bay_id = b.id) AS "bookings",
  (SELECT count(*)::int FROM property.range_ball_movement WHERE bay_id = b.id) AS "ballMovements",
  (SELECT count(*)::int FROM property.range_closure WHERE bay_id = b.id) AS "closures",
  (SELECT count(*)::int FROM property.range_lesson WHERE bay_id = b.id) AS "lessons",
  (SELECT count(*)::int FROM property.range_coach_availability WHERE bay_id = b.id) AS "coachWindows",
  (SELECT count(*)::int FROM property.range_device WHERE bay_id = b.id) AS "devices"`;

@Injectable()
export class RangeService {
  constructor(private readonly tenant: TenantService) {}

  // ============================ Bays ========================================
  async listBays(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT b.id, b.bay_number AS "bayNumber", b.position_label AS "positionLabel", b.covered, b.floodlit, b.accessible,
              b.coaching_bay AS "coachingBay", b.left_handed AS "leftHanded", b.target_orientation AS "targetOrientation",
              b.status, b.dispenser_id AS "dispenserId", b.sort_order AS "sortOrder",
              ${BAY_USAGE_SQL}
         FROM property.range_bay b ORDER BY b.bay_number`);
    for (const b of rows) b.deleteBlockedBy = bayBlockedBy(b as BayUsage);
    return rows;
  }
  saveBay(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const num = Number(dto.bayNumber);
      if (!Number.isInteger(num) || num <= 0) throw new BadRequestException('A bay number is required.');
      const status = ['in_service', 'out_of_service', 'maintenance'].includes(dto.status) ? dto.status : 'in_service';
      if (dto.id) {
        await c.query(
          `UPDATE property.range_bay SET bay_number=$2, position_label=$3, covered=$4, floodlit=$5, accessible=$6,
                  coaching_bay=$7, left_handed=$8, target_orientation=$9, status=$10, dispenser_id=$11, sort_order=$12 WHERE id=$1`,
          [dto.id, num, dto.positionLabel || null, !!dto.covered, !!dto.floodlit, !!dto.accessible, !!dto.coachingBay,
           !!dto.leftHanded, dto.targetOrientation || null, status, dto.dispenserId || null, Number(dto.sortOrder) || num * 10]);
        return { id: dto.id };
      }
      const dup = (await c.query(`SELECT 1 FROM property.range_bay WHERE bay_number=$1`, [num])).rowCount;
      if (dup) throw new BadRequestException(`Bay ${num} already exists.`);
      const r = await c.query(
        `INSERT INTO property.range_bay (bay_number, position_label, covered, floodlit, accessible, coaching_bay, left_handed, target_orientation, status, dispenser_id, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [num, dto.positionLabel || null, !!dto.covered, !!dto.floodlit, !!dto.accessible, !!dto.coachingBay,
         !!dto.leftHanded, dto.targetOrientation || null, status, dto.dispenserId || null, Number(dto.sortOrder) || num * 10]);
      return { id: r.rows[0].id };
    });
  }
  setBayStatus(council: string, user: string | null, id: string, status: string) {
    if (!['in_service', 'out_of_service', 'maintenance'].includes(status)) throw new BadRequestException('Invalid status.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.range_bay SET status=$2 WHERE id=$1`, [id, status]);
      if (!r.rowCount) throw new NotFoundException('Bay not found');
      return { ok: true };
    });
  }
  /**
   * Deleting a bay is for one keyed in error, e.g. bay 21 typed for bay 12. For
   * every other case the answer is the Status select's "Out of service", which
   * takes the bay off the board and refuses new bookings while leaving the
   * history that names it readable.
   *
   * The guard counts ALL SIX tables that point at a bay, not just bookings,
   * because the other five were each written to give way to the delete and each
   * loses something when they do. `range_closure` was ON DELETE CASCADE, so the
   * record of when the bay was shut, why, and how customers were refunded went
   * with it. `range_lesson`, `range_coach_availability` and `range_device` were
   * ON DELETE SET NULL and would be quietly detached. `range_ball_movement` is
   * the worst of them: it is the prepaid ball ledger, it is append-only, and
   * `trg_range_ledger_immutable` fires BEFORE UPDATE, so the SET NULL does not
   * detach the row, it raises the ledger's own immutability error out of a
   * DELETE on a completely different table, in front of the officer, months
   * later. 0247 makes all six RESTRICT; this is the readable refusal.
   */
  deleteBay(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const u = (await c.query<BayUsage>(
        `SELECT ${BAY_USAGE_SQL} FROM property.range_bay b WHERE b.id=$1`, [id])).rows[0];
      if (!u) throw new NotFoundException('Bay not found');
      const blocked = bayBlockedBy(u);
      if (blocked) throw new BadRequestException(blocked);
      await c.query(`DELETE FROM property.range_bay WHERE id=$1`, [id]);
      return { ok: true };
    });
  }

  // ============================ Products ====================================
  listProducts(council: string) {
    return this.tenant.query(council,
      `SELECT id, code, name, product_type AS "productType", balls, price, gst_treatment AS "gstTreatment",
              description, is_active AS "isActive", sort_order AS "sortOrder"
         FROM property.range_product ORDER BY sort_order, name`);
  }
  saveProduct(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!dto.name?.trim()) throw new BadRequestException('A product name is required.');
      const type = ['bucket', 'value_card', 'hire', 'kids_club', 'package'].includes(dto.productType) ? dto.productType : 'bucket';
      const gst = dto.gstTreatment === 'gst' ? 'gst' : 'gst_free';
      if (dto.id) {
        await c.query(`UPDATE property.range_product SET name=$2, product_type=$3, balls=$4, price=$5, gst_treatment=$6, description=$7, is_active=$8, sort_order=$9 WHERE id=$1`,
          [dto.id, dto.name.trim(), type, Number(dto.balls) || 0, Number(dto.price) || 0, gst, dto.description || null, dto.isActive !== false, Number(dto.sortOrder) || 100]);
        return { id: dto.id };
      }
      const code = String(dto.code || dto.name).trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
      const dup = (await c.query(`SELECT 1 FROM property.range_product WHERE code=$1`, [code])).rowCount;
      if (dup) throw new BadRequestException(`A product with code "${code}" already exists.`);
      const r = await c.query(`INSERT INTO property.range_product (code, name, product_type, balls, price, gst_treatment, description, sort_order) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [code, dto.name.trim(), type, Number(dto.balls) || 0, Number(dto.price) || 0, gst, dto.description || null, Number(dto.sortOrder) || 100]);
      return { id: r.rows[0].id };
    });
  }
  /*
   * There is no deleteProduct, and DELETE /api/range/products/:id is gone with
   * it. It never deleted anything: it set is_active=false, which is exactly what
   * the product editor's Active tick box does through saveProduct. Two ways to
   * do one thing, and the one wearing the DELETE verb said something it did not
   * mean, which is how a real delete gets written into it later by somebody
   * taking the route name at its word. A product that has been sold is named by
   * `range_booking` and `range_voucher`, and is retired with the Active tick.
   */

  // ============================ Config + hours ==============================
  async config(council: string) {
    const cfg = (await this.tenant.query<any>(council,
      `SELECT booking_window_days AS "bookingWindowDays", min_lead_min AS "minLeadMin", durations, checkout_hold_min AS "checkoutHoldMin",
              early_checkin_min AS "earlyCheckinMin", no_show_grace_min AS "noShowGraceMin", max_concurrent AS "maxConcurrent",
              max_bays_per_txn AS "maxBaysPerTxn", walkup_hold_pct AS "walkupHoldPct", last_sale_min AS "lastSaleMin",
              ref_prefix AS "refPrefix", peak_surcharge_pct AS "peakSurchargePct", value_card_expiry_months AS "valueCardExpiryMonths"
         FROM property.range_config WHERE id='default'`))[0] || {};
    const hours = await this.tenant.query(council,
      `SELECT weekday, closed, open_min AS "openMin", close_min AS "closeMin", peak_start_min AS "peakStartMin", peak_end_min AS "peakEndMin",
              maint_start_min AS "maintStartMin", maint_end_min AS "maintEndMin" FROM property.range_hours ORDER BY CASE WHEN weekday=0 THEN 7 ELSE weekday END`);
    return { config: cfg, hours };
  }
  saveConfig(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const n = (v: any, d: number) => (v === undefined || v === null || v === '' ? d : Number(v));
      await c.query(`INSERT INTO property.range_config (id) VALUES ('default') ON CONFLICT (id) DO NOTHING`);
      await c.query(
        `UPDATE property.range_config SET booking_window_days=$1, min_lead_min=$2, checkout_hold_min=$3, early_checkin_min=$4,
                no_show_grace_min=$5, max_concurrent=$6, max_bays_per_txn=$7, walkup_hold_pct=$8, last_sale_min=$9,
                ref_prefix=$10, peak_surcharge_pct=$11, value_card_expiry_months=$12, durations=$13, updated_at=now() WHERE id='default'`,
        [n(dto.bookingWindowDays, 14), n(dto.minLeadMin, 15), n(dto.checkoutHoldMin, 10), n(dto.earlyCheckinMin, 15),
         n(dto.noShowGraceMin, 15), n(dto.maxConcurrent, 3), n(dto.maxBaysPerTxn, 4), n(dto.walkupHoldPct, 30), n(dto.lastSaleMin, 1440),
         (dto.refPrefix || 'HP').slice(0, 6), n(dto.peakSurchargePct, 0), n(dto.valueCardExpiryMonths, 24),
         Array.isArray(dto.durations) && dto.durations.length ? dto.durations.map((x: any) => Number(x)).filter(Boolean) : [30, 60, 90]]);
      return { ok: true };
    });
  }
  saveHours(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const wd = Number(dto.weekday);
      if (!Number.isInteger(wd) || wd < 0 || wd > 6) throw new BadRequestException('weekday must be 0..6');
      const n = (v: any) => (v === undefined || v === null || v === '' ? null : Number(v));
      await c.query(
        `INSERT INTO property.range_hours (weekday, closed, open_min, close_min, peak_start_min, peak_end_min, maint_start_min, maint_end_min)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (weekday) DO UPDATE SET closed=EXCLUDED.closed, open_min=EXCLUDED.open_min, close_min=EXCLUDED.close_min,
           peak_start_min=EXCLUDED.peak_start_min, peak_end_min=EXCLUDED.peak_end_min, maint_start_min=EXCLUDED.maint_start_min, maint_end_min=EXCLUDED.maint_end_min`,
        [wd, !!dto.closed, n(dto.openMin), n(dto.closeMin), n(dto.peakStartMin), n(dto.peakEndMin), n(dto.maintStartMin), n(dto.maintEndMin)]);
      return { ok: true };
    });
  }

  /** peak / off_peak for a date + start time, from the weekday's peak band. */
  private async bandFor(council: string, dateStr: string, startMin: number): Promise<'peak' | 'off_peak'> {
    const wd = new Date(dateStr + 'T00:00:00Z').getUTCDay();
    const h = (await this.tenant.query<any>(council, `SELECT peak_start_min AS "ps", peak_end_min AS "pe" FROM property.range_hours WHERE weekday=$1`, [wd]))[0];
    if (h && h.ps != null && h.pe != null && startMin >= h.ps && startMin < h.pe) return 'peak';
    return 'off_peak';
  }

  // ============================ Ball credit ledger ==========================
  /** Apply a ball movement atomically: upsert the balance and append an
   *  immutable ledger row carrying the running balance. Returns the new balance. */
  private async applyMovement(c: any, customerId: string, quantity: number, reason: string, opts: { detail?: string; channel?: string; bayId?: string; bookingId?: string; operator?: string | null; expiresOn?: string } = {}) {
    const bal = (await c.query(`SELECT balance FROM property.range_ball_balance WHERE customer_id=$1 FOR UPDATE`, [customerId])).rows[0];
    let current = bal ? Number(bal.balance) : 0;
    if (!bal) { await c.query(`INSERT INTO property.range_ball_balance (customer_id, balance) VALUES ($1,0)`, [customerId]); }
    const next = current + Number(quantity);
    if (next < 0) throw new BadRequestException('Not enough ball credit for this dispense.');
    await c.query(`UPDATE property.range_ball_balance SET balance=$2, expires_on=COALESCE($3, expires_on) WHERE customer_id=$1`, [customerId, next, opts.expiresOn || null]);
    await c.query(
      `INSERT INTO property.range_ball_movement (customer_id, quantity, reason, detail, channel, bay_id, booking_id, operator, balance_after)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [customerId, Number(quantity), reason, opts.detail || null, opts.channel || 'counter', opts.bayId || null, opts.bookingId || null, opts.operator || null, next]);
    return next;
  }

  ballAccounts(council: string, q?: string) {
    const params: any[] = []; let where = '';
    if (q) { params.push(`%${q}%`); where = `AND (cu.full_name ILIKE $1 OR cu.email ILIKE $1)`; }
    return this.tenant.query(council,
      `SELECT b.customer_id AS "customerId", cu.full_name AS "customerName", cu.email, b.balance, b.expires_on::text AS "expiresOn"
         FROM property.range_ball_balance b JOIN property.customer cu ON cu.id=b.customer_id
        WHERE true ${where} ORDER BY cu.full_name`, params);
  }
  async ballAccount(council: string, customerId: string) {
    const cust = (await this.tenant.query<any>(council, `SELECT id, full_name AS "fullName", email, phone FROM property.customer WHERE id=$1`, [customerId]))[0];
    if (!cust) throw new NotFoundException('Customer not found');
    const bal = (await this.tenant.query<any>(council, `SELECT balance, expires_on::text AS "expiresOn" FROM property.range_ball_balance WHERE customer_id=$1`, [customerId]))[0] || { balance: 0, expiresOn: null };
    const movements = await this.tenant.query(council,
      `SELECT m.quantity, m.reason, m.detail, m.channel, m.balance_after AS "balanceAfter", m.created_at::text AS "createdAt", bk.reference AS "bookingRef"
         FROM property.range_ball_movement m LEFT JOIN property.range_booking bk ON bk.id=m.booking_id
        WHERE m.customer_id=$1 ORDER BY m.created_at DESC`, [customerId]);
    return { customer: cust, balance: bal.balance, expiresOn: bal.expiresOn, movements };
  }
  /** Buy a value card → credit balls to the customer's balance (ledger). */
  async purchaseValueCard(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!dto?.customerId) throw new BadRequestException('Choose a customer.');
      const p = (await c.query(`SELECT id, name, balls, product_type FROM property.range_product WHERE id=$1 AND is_active`, [dto.productId])).rows[0];
      if (!p) throw new NotFoundException('Product not found');
      if (Number(p.balls) <= 0) throw new BadRequestException('That product does not grant ball credit.');
      const months = (await c.query(`SELECT value_card_expiry_months AS m FROM property.range_config WHERE id='default'`)).rows[0]?.m || 24;
      const expires = new Date(); expires.setMonth(expires.getMonth() + Number(months));
      const balance = await this.applyMovement(c, dto.customerId, Number(p.balls), 'value_card', { detail: p.name, channel: dto.channel || 'counter', operator: user, expiresOn: expires.toISOString().slice(0, 10) });
      return { ok: true, balance };
    });
  }
  /** Staff adjustment (± balls) with a mandatory reason. */
  async adjustBalance(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!dto?.customerId) throw new BadRequestException('Choose a customer.');
      const qty = Number(dto.quantity);
      if (!Number.isFinite(qty) || qty === 0) throw new BadRequestException('Enter a non-zero adjustment.');
      if (!dto.detail?.trim()) throw new BadRequestException('A reason is required for a balance adjustment.');
      const balance = await this.applyMovement(c, dto.customerId, qty, 'adjustment', { detail: dto.detail.trim(), channel: 'counter', operator: user });
      return { ok: true, balance };
    });
  }
  /** Outstanding prepaid liability: total balls, valued at the current large-bucket unit price. */
  async liability(council: string) {
    const totals = (await this.tenant.query<any>(council, `SELECT COALESCE(sum(balance),0)::int AS balls, count(*)::int AS accounts FROM property.range_ball_balance WHERE balance > 0`))[0];
    const lb = (await this.tenant.query<any>(council, `SELECT balls, price FROM property.range_product WHERE code='large_bucket'`))[0];
    const unit = lb && Number(lb.balls) > 0 ? Number(lb.price) / Number(lb.balls) : 0;
    return { balls: totals.balls, accounts: totals.accounts, unitValue: r2(unit), estimatedValue: r2(totals.balls * unit) };
  }

  // ============================ Bookings + bay board ========================
  private async cfg(c: any) { return (await c.query(`SELECT * FROM property.range_config WHERE id='default'`)).rows[0] || {}; }

  /** Live board for a day: every bay + its bookings, and a summary. */
  async bayBoard(council: string, dateStr?: string) {
    const date = dateStr || new Date().toISOString().slice(0, 10);
    const bays = await this.tenant.query<any>(council,
      `SELECT id, bay_number AS "bayNumber", position_label AS "positionLabel", covered, floodlit, accessible, coaching_bay AS "coachingBay", status FROM property.range_bay ORDER BY bay_number`);
    const bookings = await this.tenant.query<any>(council,
      `SELECT bk.id, bk.reference, bk.bay_id AS "bayId", bk.start_min AS "startMin", bk.end_min AS "endMin", bk.status, bk.band, bk.balls, bk.assistance,
              cu.full_name AS "customerName"
         FROM property.range_booking bk LEFT JOIN property.customer cu ON cu.id=bk.customer_id
        WHERE bk.booking_date=$1 AND bk.status <> 'cancelled' ORDER BY bk.start_min`, [date]);
    const byBay = new Map<string, any[]>();
    for (const b of bookings) { if (!b.bayId) continue; if (!byBay.has(b.bayId)) byBay.set(b.bayId, []); byBay.get(b.bayId)!.push(b); }
    const rows = bays.map((bay) => ({ ...bay, bookings: byBay.get(bay.id) || [] }));
    const summary = {
      date, bays: bays.length, inService: bays.filter((b) => b.status === 'in_service').length,
      booked: bookings.filter((b) => b.status === 'booked').length,
      checkedIn: bookings.filter((b) => b.status === 'checked_in').length,
      noShow: bookings.filter((b) => b.status === 'no_show').length,
      completed: bookings.filter((b) => b.status === 'completed').length,
    };
    return { date, bays: rows, summary };
  }

  async bookings(council: string, q: { date?: string; status?: string; q?: string } = {}) {
    const params: any[] = []; const where: string[] = [];
    if (q.date) { params.push(q.date); where.push(`bk.booking_date=$${params.length}`); }
    if (q.status) { params.push(q.status); where.push(`bk.status=$${params.length}`); }
    if (q.q) { params.push(`%${q.q}%`); where.push(`(bk.reference ILIKE $${params.length} OR cu.full_name ILIKE $${params.length})`); }
    return this.tenant.query(council,
      `SELECT bk.id, bk.reference, bk.booking_date::text AS "bookingDate", bk.start_min AS "startMin", bk.end_min AS "endMin",
              bk.duration_min AS "durationMin", bk.band, bk.balls, bk.from_balance AS "fromBalance", bk.price, bk.status, bk.channel,
              cu.full_name AS "customerName", ba.bay_number AS "bayNumber", p.name AS "productName"
         FROM property.range_booking bk
         LEFT JOIN property.customer cu ON cu.id=bk.customer_id
         LEFT JOIN property.range_bay ba ON ba.id=bk.bay_id
         LEFT JOIN property.range_product p ON p.id=bk.product_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY bk.booking_date DESC, bk.start_min`, params);
  }

  private overlaps(c: any, bayId: string, date: string, startMin: number, endMin: number, excludeId?: string) {
    const params: any[] = [bayId, date, startMin, endMin];
    let ex = '';
    if (excludeId) { params.push(excludeId); ex = ` AND id <> $${params.length}`; }
    return c.query(
      `SELECT count(*)::int n FROM property.range_booking
        WHERE bay_id=$1 AND booking_date=$2 AND status IN ('booked','checked_in') AND start_min < $4 AND end_min > $3${ex}`, params);
  }

  async createBooking(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!dto?.bookingDate) throw new BadRequestException('A booking date is required.');
      const startMin = Number(dto.startMin), durationMin = Number(dto.durationMin) || 60;
      const endMin = dto.endMin != null ? Number(dto.endMin) : startMin + durationMin;
      if (!(endMin > startMin)) throw new BadRequestException('The finish time must be after the start time.');
      if (!dto.bayId) throw new BadRequestException('Choose a bay.');
      const bay = (await c.query(`SELECT status FROM property.range_bay WHERE id=$1`, [dto.bayId])).rows[0];
      if (!bay) throw new NotFoundException('Bay not found');
      if (bay.status !== 'in_service') throw new BadRequestException('That bay is not in service.');
      const clash = (await this.overlaps(c, dto.bayId, dto.bookingDate, startMin, endMin)).rows[0].n;
      if (clash > 0) throw new BadRequestException('That bay is already booked for an overlapping time.');
      // concurrent-future-booking limit
      const cfg = await this.cfg(c);
      if (dto.customerId) {
        const future = (await c.query(`SELECT count(*)::int n FROM property.range_booking WHERE customer_id=$1 AND status IN ('booked','checked_in') AND booking_date >= CURRENT_DATE`, [dto.customerId])).rows[0].n;
        if (future >= (cfg.max_concurrent || 3)) throw new BadRequestException(`This customer already has the maximum ${cfg.max_concurrent || 3} upcoming bookings.`);
      }
      // price from the product; balls from the product (or an override); band from time
      let balls = Number(dto.balls) || 0, price = 0, gst = 0, productId = dto.productId || null;
      if (productId) {
        const p = (await c.query(`SELECT balls, price, gst_treatment FROM property.range_product WHERE id=$1`, [productId])).rows[0];
        if (p) { if (!dto.balls) balls = Number(p.balls); price = Number(p.price); gst = p.gst_treatment === 'gst' ? r2(price - price / 1.1) : 0; }
      }
      const band = await this.bandFor(council, dto.bookingDate, startMin);
      if (band === 'peak' && Number(cfg.peak_surcharge_pct) > 0) { price = r2(price * (1 + Number(cfg.peak_surcharge_pct) / 100)); gst = productId ? r2(price - price / 1.1) : gst; }
      const prefix = cfg.ref_prefix || 'HP';
      // HP###### from a sequence, still the configured prefix plus six digits.
      // Bookings are the highest-volume thing in the module and cancellations are
      // constant, so count(*)+1 both duplicated under two simultaneous bookings
      // and, after any cancellation removed a row, re-issued a reference that a
      // customer is already holding as their session token.
      const reference = (await c.query(`SELECT meta.next_ref('seq_range_ref',$1,6) AS ref`, [prefix])).rows[0].ref;
      const token = 'TKN' + reference;
      const r = await c.query(
        `INSERT INTO property.range_booking (reference, customer_id, bay_id, booking_date, start_min, end_min, duration_min, band, balls, from_balance, product_id, price, gst_amount, status, channel, token, assistance, note, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'booked',$14,$15,$16,$17,$18) RETURNING id`,
        [reference, dto.customerId || null, dto.bayId, dto.bookingDate, startMin, endMin, endMin - startMin, band, balls, !!dto.fromBalance,
         productId, r2(price), r2(gst), dto.channel || 'counter', token, !!dto.assistance, dto.note || null, user]);
      return { id: r.rows[0].id, reference, band, price: r2(price) };
    });
  }

  private async getBooking(c: any, id: string) {
    const b = (await c.query(`SELECT * FROM property.range_booking WHERE id=$1`, [id])).rows[0];
    if (!b) throw new NotFoundException('Booking not found');
    return b;
  }

  async checkIn(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const b = await this.getBooking(c, id);
      if (b.status === 'checked_in') return { ok: true };
      if (!['booked', 'no_show'].includes(b.status)) throw new BadRequestException(`A ${b.status} booking can't be checked in.`);
      // if the balls are drawn from the customer's prepaid balance, dispense now
      if (b.from_balance && Number(b.balls) > 0 && b.customer_id) {
        await this.applyMovement(c, b.customer_id, -Number(b.balls), 'dispense', { detail: 'Session ' + b.reference, channel: 'bay', bayId: b.bay_id, bookingId: b.id, operator: user });
      }
      await c.query(`UPDATE property.range_booking SET status='checked_in', checked_in_at=now() WHERE id=$1`, [id]);
      return { ok: true };
    });
  }
  async noShow(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const b = await this.getBooking(c, id);
      if (b.status !== 'booked') throw new BadRequestException(`Only a booked session can be marked a no-show.`);
      await c.query(`UPDATE property.range_booking SET status='no_show' WHERE id=$1`, [id]);
      return { ok: true };
    });
  }
  async complete(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const b = await this.getBooking(c, id);
      if (b.status !== 'checked_in') throw new BadRequestException('Only a checked-in session can be completed.');
      await c.query(`UPDATE property.range_booking SET status='completed', checked_out_at=now() WHERE id=$1`, [id]);
      return { ok: true };
    });
  }
  async cancel(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const b = await this.getBooking(c, id);
      if (['completed'].includes(b.status)) throw new BadRequestException('A completed session can\'t be cancelled.');
      await c.query(`UPDATE property.range_booking SET status='cancelled' WHERE id=$1`, [id]);
      return { ok: true };
    });
  }
  async moveBay(council: string, user: string | null, id: string, newBayId: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const b = await this.getBooking(c, id);
      if (!['booked', 'checked_in'].includes(b.status)) throw new BadRequestException('Only an active session can be moved.');
      const bay = (await c.query(`SELECT status FROM property.range_bay WHERE id=$1`, [newBayId])).rows[0];
      if (!bay) throw new NotFoundException('Bay not found');
      if (bay.status !== 'in_service') throw new BadRequestException('That bay is not in service.');
      const clash = (await this.overlaps(c, newBayId, b.booking_date, b.start_min, b.end_min, id)).rows[0].n;
      if (clash > 0) throw new BadRequestException('That bay is already booked for an overlapping time.');
      await c.query(`UPDATE property.range_booking SET bay_id=$2 WHERE id=$1`, [id, newBayId]);
      return { ok: true };   // the customer's ball entitlement follows them (it's on the booking)
    });
  }
  /** Buy more balls mid-session (a fresh bucket, or drawn from prepaid balance). */
  async buyMoreBalls(council: string, user: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const b = await this.getBooking(c, id);
      if (b.status !== 'checked_in') throw new BadRequestException('Balls can only be added to a checked-in session.');
      const balls = Number(dto.balls) || 0;
      if (balls <= 0) throw new BadRequestException('Enter how many balls to add.');
      if (dto.fromBalance && b.customer_id) {
        await this.applyMovement(c, b.customer_id, -balls, 'dispense', { detail: 'Top-up ' + b.reference, channel: 'bay', bayId: b.bay_id, bookingId: b.id, operator: user });
      }
      await c.query(`UPDATE property.range_booking SET balls = balls + $2 WHERE id=$1`, [id, balls]);
      return { ok: true, balls: Number(b.balls) + balls };
    });
  }

  // =========================================================================
  // ===================  PHASE 2  ===========================================
  // =========================================================================

  /**
   * Next reference in a series (PREFIX + zero-padded number).
   *
   * Every series in this module — LS lessons, EN enrolments, GIFT- vouchers, OR
   * orders — draws from the one meta.seq_range_ref sequence. They stay unique
   * because the prefix differs; sharing one sequence only means each series skips
   * numbers, which nobody notices and nothing depends on.
   *
   * This used to be count(*)+1 on the named table, which had the two failure modes
   * a counted reference always has: two concurrent creates got the same number and
   * one 500d on the unique reference, and cancelling or deleting any row wound the
   * count back onto a number already issued. The table name is no longer needed —
   * only the prefix and width, which are unchanged for every caller.
   */
  private async nextRef(c: any, prefix: string, width = 6) {
    return (await c.query(`SELECT meta.next_ref('seq_range_ref',$1,$2) AS ref`, [prefix, width])).rows[0].ref;
  }
  private ageFrom(dob?: string | null): number | null {
    if (!dob) return null;
    const d = new Date(dob + 'T00:00:00Z'); if (isNaN(d.getTime())) return null;
    const now = new Date(); let a = now.getUTCFullYear() - d.getUTCFullYear();
    const m = now.getUTCMonth() - d.getUTCMonth();
    if (m < 0 || (m === 0 && now.getUTCDate() < d.getUTCDate())) a--;
    return a;
  }

  // ---------------------- Household members --------------------------------
  listMembers(council: string, customerId: string) {
    return this.tenant.query(council,
      `SELECT id, customer_id AS "customerId", full_name AS "fullName", date_of_birth::text AS "dateOfBirth",
              emergency_contact AS "emergencyContact", medical_notes AS "medicalNotes"
         FROM property.range_household_member WHERE customer_id=$1 ORDER BY full_name`, [customerId]);
  }
  saveMember(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!dto?.customerId) throw new BadRequestException('Choose a customer.');
      if (!dto?.fullName?.trim()) throw new BadRequestException('A name is required.');
      if (dto.id) {
        await c.query(`UPDATE property.range_household_member SET full_name=$2, date_of_birth=$3, emergency_contact=$4, medical_notes=$5 WHERE id=$1`,
          [dto.id, dto.fullName.trim(), dto.dateOfBirth || null, dto.emergencyContact || null, dto.medicalNotes || null]);
        return { id: dto.id };
      }
      const r = await c.query(`INSERT INTO property.range_household_member (customer_id, full_name, date_of_birth, emergency_contact, medical_notes) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [dto.customerId, dto.fullName.trim(), dto.dateOfBirth || null, dto.emergencyContact || null, dto.medicalNotes || null]);
      return { id: r.rows[0].id };
    });
  }
  /* =========================================================================
   * SIX WRITES THAT REPORTED SUCCESS FOR A ROW THAT WAS NOT THERE
   *
   * Found by covering this module's routes rather than by reading the code,
   * which is the same way the properties cluster's four were found. Five
   * DELETEs and one status change ran their statement, ignored how many rows
   * it touched, and answered `{ ok: true }`. An officer clearing a duplicate
   * off a screen somebody else had already tidied was told it worked; so was
   * an officer who had the wrong record open.
   *
   * The module already had the right shape in four places. `deleteBay` checks
   * the row exists AND refuses while anything refers to it, with a sentence
   * naming what; `setCoachStatus`, `setProgramStatus` and `cancelOrder` all
   * read before they write. These six simply missed it, which is why the fix
   * is to bring them into line rather than to invent a convention.
   *
   * Two of them get a referential guard as well, for the same reason
   * `deleteBay` has one: a delete that succeeds and leaves something behind
   * pointing at nothing is worse than a refusal, because nobody is told.
   * ====================================================================== */
  deleteMember(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const m = (await c.query(`SELECT full_name FROM property.range_household_member WHERE id=$1`, [id])).rows[0];
      if (!m) throw new NotFoundException('Household member not found');
      /* A LIVE ENROLMENT HOLDS THE DEPENDANT'S RECORD OPEN.
         `range_enrolment.member_id` is ON DELETE SET NULL, so the enrolment
         survives and the roll still reads correctly: `enrol` copies the name
         into `participant_name` when the enrolment is made. What goes is the
         link to the person, and with it their date of birth, which is the only
         thing the program's age band is ever validated against. A junior
         enrolled in an under-12 clinic would then be un-checkable. Refused
         while they are enrolled or waitlisted, in the words deleteBay uses, so
         the officer is told which program rather than left guessing. */
      const live = (await c.query(
        `SELECT count(*)::int AS n, min(p.name) AS "first"
           FROM property.range_enrolment e JOIN property.range_program p ON p.id=e.program_id
          WHERE e.member_id=$1 AND e.status IN ('enrolled','waitlisted')`, [id])).rows[0];
      if (Number(live.n) > 0) {
        throw new BadRequestException(
          `${m.full_name} is enrolled in ${live.n === 1 ? `"${live.first}"` : `${live.n} programs`} and cannot be removed while that stands. `
          + `Cancel the enrolment first, or leave the member in place.`);
      }
      await c.query(`DELETE FROM property.range_household_member WHERE id=$1`, [id]);
      return { ok: true };
    });
  }

  // ---------------------- Coaches + availability ---------------------------
  listCoaches(council: string) {
    return this.tenant.query(council,
      `SELECT co.id, co.full_name AS "fullName", co.email, co.phone, co.bio, co.permit_number AS "permitNumber",
              co.permit_expiry::text AS "permitExpiry", co.credentials, co.fee_arrangement AS "feeArrangement", co.status,
              (co.permit_expiry IS NOT NULL AND co.permit_expiry < CURRENT_DATE) AS "permitExpired",
              (SELECT count(*)::int FROM property.range_lesson l WHERE l.coach_id=co.id AND l.status IN ('booked','completed')) AS "lessonCount"
         FROM property.range_coach co ORDER BY co.full_name`);
  }
  saveCoach(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!dto?.fullName?.trim()) throw new BadRequestException('A coach name is required.');
      const status = ['active', 'suspended', 'retired'].includes(dto.status) ? dto.status : 'active';
      if (dto.id) {
        await c.query(`UPDATE property.range_coach SET full_name=$2, email=$3, phone=$4, bio=$5, permit_number=$6, permit_expiry=$7, credentials=$8, fee_arrangement=$9, status=$10 WHERE id=$1`,
          [dto.id, dto.fullName.trim(), dto.email || null, dto.phone || null, dto.bio || null, dto.permitNumber || null, dto.permitExpiry || null, dto.credentials || null, dto.feeArrangement || null, status]);
        return { id: dto.id };
      }
      const r = await c.query(`INSERT INTO property.range_coach (full_name, email, phone, bio, permit_number, permit_expiry, credentials, fee_arrangement, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [dto.fullName.trim(), dto.email || null, dto.phone || null, dto.bio || null, dto.permitNumber || null, dto.permitExpiry || null, dto.credentials || null, dto.feeArrangement || null, status]);
      return { id: r.rows[0].id };
    });
  }
  setCoachStatus(council: string, user: string | null, id: string, status: string) {
    if (!['active', 'suspended', 'retired'].includes(status)) throw new BadRequestException('Invalid status.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.range_coach SET status=$2 WHERE id=$1`, [id, status]);
      if (!r.rowCount) throw new NotFoundException('Coach not found');
      return { ok: true };
    });
  }
  listAvailability(council: string, coachId: string) {
    return this.tenant.query(council,
      `SELECT a.id, a.coach_id AS "coachId", a.weekday, a.start_min AS "startMin", a.end_min AS "endMin",
              a.bay_id AS "bayId", b.bay_number AS "bayNumber"
         FROM property.range_coach_availability a LEFT JOIN property.range_bay b ON b.id=a.bay_id
        WHERE a.coach_id=$1 ORDER BY CASE WHEN a.weekday=0 THEN 7 ELSE a.weekday END, a.start_min`, [coachId]);
  }
  saveAvailability(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!dto?.coachId) throw new BadRequestException('Choose a coach.');
      const wd = Number(dto.weekday), s = Number(dto.startMin), e = Number(dto.endMin);
      if (!Number.isInteger(wd) || wd < 0 || wd > 6) throw new BadRequestException('weekday must be 0..6');
      if (!(e > s)) throw new BadRequestException('The finish must be after the start.');
      const r = await c.query(`INSERT INTO property.range_coach_availability (coach_id, weekday, start_min, end_min, bay_id) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [dto.coachId, wd, s, e, dto.bayId || null]);
      return { id: r.rows[0].id };
    });
  }
  deleteAvailability(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      /* Existence only, deliberately, and not a referential guard. A lesson
         carries its own date, start time and coach, so removing the roster
         window it was booked inside orphans nothing: the lesson still happens
         and still says who is taking it. An availability row is a template for
         what the coach is OFFERING next, and a coach who has stopped working
         Tuesdays should be able to say so without first cancelling the Tuesday
         they have already agreed to. */
      const r = await c.query(`DELETE FROM property.range_coach_availability WHERE id=$1`, [id]);
      if (!r.rowCount) throw new NotFoundException('That availability window was not found');
      return { ok: true };
    });
  }

  // ---------------------- Lessons ------------------------------------------
  listLessons(council: string, q: { date?: string; coachId?: string; status?: string } = {}) {
    const params: any[] = []; const where: string[] = [];
    if (q.date) { params.push(q.date); where.push(`l.lesson_date=$${params.length}`); }
    if (q.coachId) { params.push(q.coachId); where.push(`l.coach_id=$${params.length}`); }
    if (q.status) { params.push(q.status); where.push(`l.status=$${params.length}`); }
    return this.tenant.query(council,
      `SELECT l.id, l.reference, l.lesson_type AS "lessonType", l.lesson_date::text AS "lessonDate", l.start_min AS "startMin",
              l.duration_min AS "durationMin", l.price, l.status, l.attendance, l.note,
              co.full_name AS "coachName", cu.full_name AS "customerName", b.bay_number AS "bayNumber"
         FROM property.range_lesson l
         LEFT JOIN property.range_coach co ON co.id=l.coach_id
         LEFT JOIN property.customer cu ON cu.id=l.customer_id
         LEFT JOIN property.range_bay b ON b.id=l.bay_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY l.lesson_date DESC, l.start_min`, params);
  }
  /** true if the bay already has a booking or lesson overlapping this window. */
  private async bayBusy(c: any, bayId: string, date: string, startMin: number, endMin: number, excludeLessonId?: string) {
    const bk = (await c.query(`SELECT count(*)::int n FROM property.range_booking WHERE bay_id=$1 AND booking_date=$2 AND status IN ('booked','checked_in') AND start_min<$4 AND end_min>$3`, [bayId, date, startMin, endMin])).rows[0].n;
    const params: any[] = [bayId, date, startMin, endMin]; let ex = '';
    if (excludeLessonId) { params.push(excludeLessonId); ex = ` AND id<>$${params.length}`; }
    const ls = (await c.query(`SELECT count(*)::int n FROM property.range_lesson WHERE bay_id=$1 AND lesson_date=$2 AND status IN ('booked') AND start_min<$4 AND (start_min+duration_min)>$3${ex}`, params)).rows[0].n;
    return bk + ls > 0;
  }
  async createLesson(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!dto?.coachId) throw new BadRequestException('Choose a coach.');
      if (!dto?.lessonDate) throw new BadRequestException('A lesson date is required.');
      const startMin = Number(dto.startMin), duration = Number(dto.durationMin) || 60;
      const endMin = startMin + duration;
      const coach = (await c.query(`SELECT status FROM property.range_coach WHERE id=$1`, [dto.coachId])).rows[0];
      if (!coach) throw new NotFoundException('Coach not found');
      if (coach.status !== 'active') throw new BadRequestException('That coach is not active.');
      const type = ['individual', 'group', 'clinic'].includes(dto.lessonType) ? dto.lessonType : 'individual';
      // coach must be available for this weekday/time (if any availability is on file)
      const wd = new Date(dto.lessonDate + 'T00:00:00Z').getUTCDay();
      const avail = await c.query(`SELECT start_min, end_min, bay_id FROM property.range_coach_availability WHERE coach_id=$1 AND weekday=$2`, [dto.coachId, wd]);
      if ((avail.rowCount || 0) > 0 && !dto.ignoreAvailability) {
        const within = avail.rows.some((a: any) => startMin >= a.start_min && endMin <= a.end_min);
        if (!within) throw new BadRequestException('The coach is not available at that time on that day.');
      }
      // coach can't take two lessons at once
      const coachClash = (await c.query(`SELECT count(*)::int n FROM property.range_lesson WHERE coach_id=$1 AND lesson_date=$2 AND status='booked' AND start_min<$4 AND (start_min+duration_min)>$3`, [dto.coachId, dto.lessonDate, startMin, endMin])).rows[0].n;
      if (coachClash > 0) throw new BadRequestException('The coach already has a lesson at that time.');
      // pick a bay: given, else the coach's availability bay for that weekday
      let bayId = dto.bayId || (avail.rows.find((a: any) => a.bay_id)?.bay_id) || null;
      if (bayId) {
        const bay = (await c.query(`SELECT status FROM property.range_bay WHERE id=$1`, [bayId])).rows[0];
        if (!bay) throw new NotFoundException('Bay not found');
        if (bay.status !== 'in_service') throw new BadRequestException('That bay is not in service.');
        if (await this.bayBusy(c, bayId, dto.lessonDate, startMin, endMin)) throw new BadRequestException('That bay is already in use at that time.');
      }
      const reference = await this.nextRef(c, 'LS');
      const r = await c.query(
        `INSERT INTO property.range_lesson (reference, coach_id, customer_id, bay_id, lesson_type, lesson_date, start_min, duration_min, price, status, note, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'booked',$10,$11) RETURNING id`,
        [reference, dto.coachId, dto.customerId || null, bayId, type, dto.lessonDate, startMin, duration, r2(Number(dto.price) || 0), dto.note || null, user]);
      return { id: r.rows[0].id, reference };
    });
  }
  setLessonOutcome(council: string, user: string | null, id: string, action: 'complete' | 'cancel' | 'no_show', attendance?: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const l = (await c.query(`SELECT status FROM property.range_lesson WHERE id=$1`, [id])).rows[0];
      if (!l) throw new NotFoundException('Lesson not found');
      if (l.status !== 'booked') throw new BadRequestException(`A ${l.status} lesson can't be updated.`);
      const map: any = { complete: 'completed', cancel: 'cancelled', no_show: 'no_show' };
      const att = action === 'complete' ? (attendance || 'attended') : action === 'no_show' ? 'absent' : null;
      await c.query(`UPDATE property.range_lesson SET status=$2, attendance=$3 WHERE id=$1`, [id, map[action], att]);
      return { ok: true };
    });
  }

  // ---------------------- Programs + enrolments ----------------------------
  listPrograms(council: string) {
    return this.tenant.query(council,
      `SELECT p.id, p.name, p.program_type AS "programType", p.age_min AS "ageMin", p.age_max AS "ageMax", p.capacity, p.price,
              p.inclusions, p.status,
              (SELECT count(*)::int FROM property.range_enrolment e WHERE e.program_id=p.id AND e.status='enrolled') AS "enrolled",
              (SELECT count(*)::int FROM property.range_enrolment e WHERE e.program_id=p.id AND e.status='waitlisted') AS "waitlisted",
              (SELECT count(*)::int FROM property.range_program_session s WHERE s.program_id=p.id) AS "sessions"
         FROM property.range_program p ORDER BY p.status, p.name`);
  }
  async program(council: string, id: string) {
    const p = (await this.tenant.query<any>(council,
      `SELECT id, name, program_type AS "programType", age_min AS "ageMin", age_max AS "ageMax", capacity, price, inclusions, status FROM property.range_program WHERE id=$1`, [id]))[0];
    if (!p) throw new NotFoundException('Program not found');
    const sessions = await this.tenant.query(council,
      `SELECT id, session_date::text AS "sessionDate", start_min AS "startMin", end_min AS "endMin", sort_order AS "sortOrder"
         FROM property.range_program_session WHERE program_id=$1 ORDER BY sort_order, session_date`, [id]);
    const enrolments = await this.tenant.query(council,
      `SELECT e.id, e.reference, e.participant_name AS "participantName", e.status, e.waiver_version AS "waiverVersion",
              cu.full_name AS "customerName", m.full_name AS "memberName", m.date_of_birth::text AS "memberDob"
         FROM property.range_enrolment e
         LEFT JOIN property.customer cu ON cu.id=e.customer_id
         LEFT JOIN property.range_household_member m ON m.id=e.member_id
        WHERE e.program_id=$1 ORDER BY e.created_at`, [id]);
    return { program: p, sessions, enrolments };
  }
  saveProgram(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!dto?.name?.trim()) throw new BadRequestException('A program name is required.');
      const type = ['kids_club', 'clinic', 'camp', 'league'].includes(dto.programType) ? dto.programType : 'kids_club';
      const status = ['open', 'closed', 'archived'].includes(dto.status) ? dto.status : 'open';
      const nn = (v: any) => (v === undefined || v === null || v === '' ? null : Number(v));
      if (dto.id) {
        await c.query(`UPDATE property.range_program SET name=$2, program_type=$3, age_min=$4, age_max=$5, capacity=$6, price=$7, inclusions=$8, status=$9 WHERE id=$1`,
          [dto.id, dto.name.trim(), type, nn(dto.ageMin), nn(dto.ageMax), Number(dto.capacity) || 12, r2(Number(dto.price) || 0), dto.inclusions || null, status]);
        return { id: dto.id };
      }
      const r = await c.query(`INSERT INTO property.range_program (name, program_type, age_min, age_max, capacity, price, inclusions, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [dto.name.trim(), type, nn(dto.ageMin), nn(dto.ageMax), Number(dto.capacity) || 12, r2(Number(dto.price) || 0), dto.inclusions || null, status]);
      return { id: r.rows[0].id };
    });
  }
  setProgramStatus(council: string, user: string | null, id: string, status: string) {
    if (!['open', 'closed', 'archived'].includes(status)) throw new BadRequestException('Invalid status.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.range_program SET status=$2 WHERE id=$1`, [id, status]);
      if (!r.rowCount) throw new NotFoundException('Program not found');
      return { ok: true };
    });
  }
  saveSession(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!dto?.programId) throw new BadRequestException('Program is required.');
      if (!dto?.sessionDate) throw new BadRequestException('A session date is required.');
      const nn = (v: any) => (v === undefined || v === null || v === '' ? null : Number(v));
      if (dto.id) {
        await c.query(`UPDATE property.range_program_session SET session_date=$2, start_min=$3, end_min=$4, sort_order=$5 WHERE id=$1`,
          [dto.id, dto.sessionDate, nn(dto.startMin), nn(dto.endMin), Number(dto.sortOrder) || 100]);
        return { id: dto.id };
      }
      const r = await c.query(`INSERT INTO property.range_program_session (program_id, session_date, start_min, end_min, sort_order) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [dto.programId, dto.sessionDate, nn(dto.startMin), nn(dto.endMin), Number(dto.sortOrder) || 100]);
      return { id: r.rows[0].id };
    });
  }
  deleteSession(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const se = (await c.query(
        `SELECT session_date::text AS "sessionDate", (session_date < CURRENT_DATE) AS past
           FROM property.range_program_session WHERE id=$1`, [id])).rows[0];
      if (!se) throw new NotFoundException('Session not found');
      /* A SESSION THAT HAS ALREADY RUN IS A RECORD, NOT A PLAN. The sessions
         of a program are its dated occurrences: a six-week clinic has six.
         Deleting a future one is rescheduling, which is an officer's job.
         Deleting last Tuesday's is rewriting what the council ran, on a
         program parents have been invoiced for, and there is no way back.
         Refused by name, so the answer is to add the correction rather than to
         remove the history. */
      if (se.past) {
        throw new BadRequestException(
          `The session on ${se.sessionDate} has already run and cannot be deleted. `
          + `A session that took place is part of the program's record.`);
      }
      await c.query(`DELETE FROM property.range_program_session WHERE id=$1`, [id]);
      return { ok: true };
    });
  }
  /** Enrol a participant: capacity → enrolled, else waitlisted. Junior age is
   *  validated against the program's age band when a dependant is named. */
  async enrol(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const p = (await c.query(`SELECT id, capacity, age_min, age_max, status FROM property.range_program WHERE id=$1`, [dto.programId])).rows[0];
      if (!p) throw new NotFoundException('Program not found');
      if (p.status !== 'open') throw new BadRequestException('This program is not open for enrolment.');
      let name = dto.participantName?.trim() || null, dob: string | null = null;
      if (dto.memberId) {
        const m = (await c.query(`SELECT full_name, date_of_birth::text dob FROM property.range_household_member WHERE id=$1`, [dto.memberId])).rows[0];
        if (!m) throw new NotFoundException('Household member not found');
        name = name || m.full_name; dob = m.dob;
      }
      if (!name) throw new BadRequestException('A participant name is required.');
      const age = this.ageFrom(dob);
      if (age != null) {
        if (p.age_min != null && age < p.age_min) throw new BadRequestException(`Participant is under the minimum age (${p.age_min}).`);
        if (p.age_max != null && age > p.age_max) throw new BadRequestException(`Participant is over the maximum age (${p.age_max}).`);
      }
      const enrolled = (await c.query(`SELECT count(*)::int n FROM property.range_enrolment WHERE program_id=$1 AND status='enrolled'`, [dto.programId])).rows[0].n;
      const status = enrolled >= Number(p.capacity) ? 'waitlisted' : 'enrolled';
      const reference = await this.nextRef(c, 'EN');
      const r = await c.query(`INSERT INTO property.range_enrolment (reference, program_id, customer_id, member_id, participant_name, status, waiver_version, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [reference, dto.programId, dto.customerId || null, dto.memberId || null, name, status, dto.waiverVersion || 'v1', user]);
      return { id: r.rows[0].id, reference, status };
    });
  }
  setEnrolmentStatus(council: string, user: string | null, id: string, status: string) {
    if (!['enrolled', 'waitlisted', 'cancelled', 'completed'].includes(status)) throw new BadRequestException('Invalid status.');
    return this.tenant.withUser(council, user, async (c) => {
      const e = (await c.query(`SELECT program_id, status FROM property.range_enrolment WHERE id=$1`, [id])).rows[0];
      if (!e) throw new NotFoundException('Enrolment not found');
      // promoting a waitlisted enrolment respects capacity
      if (status === 'enrolled' && e.status !== 'enrolled') {
        const p = (await c.query(`SELECT capacity FROM property.range_program WHERE id=$1`, [e.program_id])).rows[0];
        const enrolled = (await c.query(`SELECT count(*)::int n FROM property.range_enrolment WHERE program_id=$1 AND status='enrolled'`, [e.program_id])).rows[0].n;
        if (enrolled >= Number(p.capacity)) throw new BadRequestException('The program is full — cannot promote from the waitlist.');
      }
      await c.query(`UPDATE property.range_enrolment SET status=$2 WHERE id=$1`, [id, status]);
      return { ok: true };
    });
  }

  // ---------------------- Vouchers -----------------------------------------
  listVouchers(council: string, q?: string) {
    const params: any[] = []; let where = '';
    if (q) { params.push(`%${q}%`); where = `WHERE v.code ILIKE $1 OR v.recipient_name ILIKE $1`; }
    return this.tenant.query(council,
      `SELECT v.id, v.code, v.voucher_type AS "voucherType", v.value, v.remaining, v.recipient_name AS "recipientName",
              v.expires_on::text AS "expiresOn", v.status, p.name AS "productName",
              (v.expires_on IS NOT NULL AND v.expires_on < CURRENT_DATE) AS "expired"
         FROM property.range_voucher v LEFT JOIN property.range_product p ON p.id=v.product_id
         ${where} ORDER BY v.created_at DESC`, params);
  }
  /** Issue a gift voucher (dollar or product). ACL minimum 3-year expiry. */
  async issueVoucher(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const type = dto.voucherType === 'product' ? 'product' : 'dollar';
      const value = Number(dto.value);
      if (!Number.isFinite(value) || value <= 0) throw new BadRequestException('Enter a voucher value.');
      let code = (dto.code || '').trim().toUpperCase();
      if (!code) code = 'GIFT-' + (await this.nextRef(c, '', 5));
      const dup = (await c.query(`SELECT 1 FROM property.range_voucher WHERE code=$1`, [code])).rowCount;
      if (dup) throw new BadRequestException(`Voucher code "${code}" already exists.`);
      // ACL: gift cards must not expire in under 3 years
      const minExpiry = new Date(); minExpiry.setFullYear(minExpiry.getFullYear() + 3);
      let expires = dto.expiresOn ? new Date(dto.expiresOn + 'T00:00:00Z') : minExpiry;
      if (expires < minExpiry) expires = minExpiry;
      // The dup check above keeps the friendly message for a code typed in at the
      // counter, but it runs before this insert and cannot cover a code claimed in
      // between. Turn the unique violation into a conflict rather than a raw 500.
      let r: any;
      try {
        r = await c.query(`INSERT INTO property.range_voucher (code, voucher_type, value, remaining, product_id, purchaser_id, recipient_name, expires_on, status) VALUES ($1,$2,$3,$3,$4,$5,$6,$7,'active') RETURNING id`,
          [code, type, value, type === 'product' ? (dto.productId || null) : null, dto.purchaserId || null, dto.recipientName || null, expires.toISOString().slice(0, 10)]);
      } catch (e: any) {
        if (e?.code === '23505') throw new ConflictException(`Voucher code "${code}" was taken a moment ago — try again.`);
        throw e;
      }
      return { id: r.rows[0].id, code };
    });
  }
  /** Redeem against a voucher; dollar vouchers deduct an amount, product
   *  vouchers deduct a count. Rejects expired / spent vouchers. */
  async redeemVoucher(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, (c) => this.redeemVoucherOn(c, dto));
  }

  /* THE REDEMPTION AND THE PAYMENT STAND OR FALL TOGETHER.
   *
   * `takePayment` used to call the public `redeemVoucher` from INSIDE its own
   * transaction, which opens a second pooled connection and a second transaction
   * that commits on its own (see TenantService.withUser). Two things followed.
   *
   * The money one: the redemption committed, control returned to the outer
   * transaction, and if anything after that point failed - the payment INSERT,
   * the order UPDATE, the COMMIT, a statement timeout, an idle-in-transaction
   * kill - the outer work rolled back, the order still read unpaid, and the
   * resident's gift voucher had been permanently spent. It is the mirror of the
   * voidVoucher defect above: there a voucher stayed live when it should have
   * been cancelled, here it is spent when it should not have been.
   *
   * The availability one: the inner connect() waits on the same pool the outer
   * transaction is holding a connection from while sitting idle in transaction.
   * This codebase says in terms that nesting one withUser inside another is the
   * one thing it never does, and both ar.service.ts and meeting.service.ts carry
   * the note explaining why.
   *
   * So the work moves to an `-On` form that takes the caller's open client, the
   * public method stays a thin wrapper for its own endpoint, and takePayment
   * calls the `-On` form. Same pattern as finance.reverseJournalOn and
   * records.capture. */
  private async redeemVoucherOn(c: any, dto: any) {
    {
      const v = (await c.query(`SELECT * FROM property.range_voucher WHERE code=$1 FOR UPDATE`, [(dto.code || '').trim().toUpperCase()])).rows[0];
      if (!v) throw new NotFoundException('Voucher not found');
      if (v.status === 'cancelled') throw new BadRequestException('This voucher has been cancelled.');
      if (v.expires_on && new Date(v.expires_on) < new Date(new Date().toISOString().slice(0, 10))) {
        await c.query(`UPDATE property.range_voucher SET status='expired' WHERE id=$1`, [v.id]);
        throw new BadRequestException('This voucher has expired.');
      }
      const amount = Number(dto.amount);
      if (!Number.isFinite(amount) || amount <= 0) throw new BadRequestException('Enter an amount to redeem.');
      if (amount > Number(v.remaining)) throw new BadRequestException(`Only ${v.remaining} remaining on this voucher.`);
      const remaining = r2(Number(v.remaining) - amount);
      const status = remaining <= 0 ? 'redeemed' : 'active';
      await c.query(`UPDATE property.range_voucher SET remaining=$2, status=$3 WHERE id=$1`, [v.id, remaining, status]);
      return { ok: true, remaining, status };
    }
  }
  /* Voiding a voucher that does not exist used to answer 201 { ok: true }: the
     UPDATE matched no row, nobody read rowCount, and the caller was told the
     money had been cancelled. This one carries a balance, and every sibling
     action in this service already raises NotFoundException, so it was the odd
     one out as well as the wrong answer. An officer told "done" has no reason to
     look again, and a voucher still worth its face value stays live. */
  voidVoucher(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.range_voucher SET status='cancelled' WHERE id=$1`, [id]);
      if (!r.rowCount) throw new NotFoundException('Voucher not found');
      return { ok: true };
    });
  }

  // ---------------------- Promotions ---------------------------------------
  listPromotions(council: string) {
    return this.tenant.query(council,
      `SELECT id, code, name, discount_type AS "discountType", discount_value AS "discountValue", starts_on::text AS "startsOn",
              ends_on::text AS "endsOn", max_uses AS "maxUses", uses, is_active AS "isActive"
         FROM property.range_promotion ORDER BY created_at DESC`);
  }
  savePromotion(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const code = (dto.code || '').trim().toUpperCase();
      if (!code) throw new BadRequestException('A promo code is required.');
      if (!dto?.name?.trim()) throw new BadRequestException('A name is required.');
      const dtype = dto.discountType === 'amount' ? 'amount' : 'percent';
      const nn = (v: any) => (v === undefined || v === null || v === '' ? null : Number(v));
      if (dto.id) {
        await c.query(`UPDATE property.range_promotion SET code=$2, name=$3, discount_type=$4, discount_value=$5, starts_on=$6, ends_on=$7, max_uses=$8, is_active=$9 WHERE id=$1`,
          [dto.id, code, dto.name.trim(), dtype, Number(dto.discountValue) || 0, dto.startsOn || null, dto.endsOn || null, nn(dto.maxUses), dto.isActive !== false]);
        return { id: dto.id };
      }
      const dup = (await c.query(`SELECT 1 FROM property.range_promotion WHERE code=$1`, [code])).rowCount;
      if (dup) throw new BadRequestException(`Promo code "${code}" already exists.`);
      const r = await c.query(`INSERT INTO property.range_promotion (code, name, discount_type, discount_value, starts_on, ends_on, max_uses, is_active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [code, dto.name.trim(), dtype, Number(dto.discountValue) || 0, dto.startsOn || null, dto.endsOn || null, nn(dto.maxUses), dto.isActive !== false]);
      return { id: r.rows[0].id };
    });
  }
  togglePromotion(council: string, user: string | null, id: string, active: boolean) {
    return this.tenant.withUser(council, user, async (c) => { await c.query(`UPDATE property.range_promotion SET is_active=$2 WHERE id=$1`, [id, !!active]); return { ok: true }; });
  }
  /** Validate a promo code against a subtotal and return the discounted price. */
  async applyPromotion(council: string, code: string, subtotal: number) {
    const p = (await this.tenant.query<any>(council, `SELECT * FROM property.range_promotion WHERE code=$1`, [(code || '').trim().toUpperCase()]))[0];
    if (!p) throw new NotFoundException('Promo code not found');
    const today = new Date().toISOString().slice(0, 10);
    if (!p.is_active) throw new BadRequestException('This promotion is not active.');
    if (p.starts_on && today < p.starts_on.toISOString?.().slice(0, 10)) throw new BadRequestException('This promotion has not started.');
    if (p.ends_on && today > new Date(p.ends_on).toISOString().slice(0, 10)) throw new BadRequestException('This promotion has ended.');
    if (p.max_uses != null && Number(p.uses) >= Number(p.max_uses)) throw new BadRequestException('This promotion has reached its usage limit.');
    const sub = Number(subtotal) || 0;
    const discount = p.discount_type === 'percent' ? r2(sub * Number(p.discount_value) / 100) : Math.min(sub, r2(Number(p.discount_value)));
    return { code: p.code, discount, total: r2(sub - discount) };
  }

  // ---------------------- Closures + waitlist ------------------------------
  listClosures(council: string) {
    return this.tenant.query(council,
      `SELECT cl.id, cl.scope, cl.bay_id AS "bayId", b.bay_number AS "bayNumber", cl.starts_at::text AS "startsAt",
              cl.ends_at::text AS "endsAt", cl.reason, cl.public_message AS "publicMessage", cl.refund_treatment AS "refundTreatment",
              (cl.ends_at >= now()) AS "active"
         FROM property.range_closure cl LEFT JOIN property.range_bay b ON b.id=cl.bay_id ORDER BY cl.starts_at DESC`);
  }
  /** Record a closure and cancel the bookings it covers, applying the chosen
   *  refund treatment (a full refund credits prepaid balls back). */
  async createClosure(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const scope = dto.scope === 'bay' ? 'bay' : 'range';
      if (!dto?.startsAt || !dto?.endsAt) throw new BadRequestException('A closure needs a start and end.');
      if (!dto?.reason?.trim()) throw new BadRequestException('A reason is required.');
      if (scope === 'bay' && !dto.bayId) throw new BadRequestException('Choose a bay for a bay closure.');
      const refund = ['full_refund', 'credit', 'none'].includes(dto.refundTreatment) ? dto.refundTreatment : 'full_refund';
      const r = await c.query(`INSERT INTO property.range_closure (scope, bay_id, starts_at, ends_at, reason, public_message, refund_treatment, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [scope, scope === 'bay' ? dto.bayId : null, dto.startsAt, dto.endsAt, dto.reason.trim(), dto.publicMessage || null, refund, user]);
      // affected bookings: those whose date falls inside the window (day granularity)
      const startDate = String(dto.startsAt).slice(0, 10), endDate = String(dto.endsAt).slice(0, 10);
      const params: any[] = [startDate, endDate]; let bayFilter = '';
      if (scope === 'bay') { params.push(dto.bayId); bayFilter = ` AND bay_id=$3`; }
      const affected = (await c.query(`SELECT id, customer_id, balls, from_balance, reference, bay_id FROM property.range_booking WHERE booking_date BETWEEN $1 AND $2 AND status IN ('booked','checked_in')${bayFilter}`, params)).rows;
      let cancelled = 0, refundedBalls = 0;
      for (const bk of affected) {
        await c.query(`UPDATE property.range_booking SET status='cancelled' WHERE id=$1`, [bk.id]);
        cancelled++;
        // a full refund puts prepaid balls back for sessions that had drawn from balance
        if (refund === 'full_refund' && bk.from_balance && Number(bk.balls) > 0 && bk.customer_id) {
          // only refund if they were actually dispensed (checked in)
          const dispensed = (await c.query(`SELECT count(*)::int n FROM property.range_ball_movement WHERE booking_id=$1 AND reason='dispense'`, [bk.id])).rows[0].n;
          if (dispensed > 0) { await this.applyMovement(c, bk.customer_id, Number(bk.balls), 'refund', { detail: 'Closure — ' + bk.reference, channel: 'counter', bookingId: bk.id, operator: user }); refundedBalls += Number(bk.balls); }
        }
      }
      return { id: r.rows[0].id, cancelled, refundedBalls };
    });
  }
  deleteClosure(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      /* Existence only. Removing a closure REOPENS a day, which is the whole
         point of the control and is always allowed: a closure cancelled by the
         weather changing its mind is the ordinary case. */
      const r = await c.query(`DELETE FROM property.range_closure WHERE id=$1`, [id]);
      if (!r.rowCount) throw new NotFoundException('Closure not found');
      return { ok: true };
    });
  }
  listWaitlist(council: string, date?: string) {
    const params: any[] = []; let where = '';
    if (date) { params.push(date); where = `WHERE w.wait_date=$1`; }
    return this.tenant.query(council,
      `SELECT w.id, w.customer_id AS "customerId", cu.full_name AS "customerName", w.wait_date::text AS "waitDate",
              w.start_min AS "startMin", w.status, w.offered_at::text AS "offeredAt", w.claim_by::text AS "claimBy"
         FROM property.range_waitlist w LEFT JOIN property.customer cu ON cu.id=w.customer_id
         ${where} ORDER BY w.created_at`, params);
  }
  joinWaitlist(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (!dto?.customerId) throw new BadRequestException('Choose a customer.');
      if (!dto?.waitDate) throw new BadRequestException('A date is required.');
      const r = await c.query(`INSERT INTO property.range_waitlist (customer_id, wait_date, start_min, status) VALUES ($1,$2,$3,'waiting') RETURNING id`,
        [dto.customerId, dto.waitDate, dto.startMin != null ? Number(dto.startMin) : null]);
      return { id: r.rows[0].id };
    });
  }
  /** Offer a waitlist slot; the customer has a window (hours) to claim it. */
  offerWaitlist(council: string, user: string | null, id: string, hours = 4) {
    return this.tenant.withUser(council, user, async (c) => {
      const w = (await c.query(`SELECT status FROM property.range_waitlist WHERE id=$1`, [id])).rows[0];
      if (!w) throw new NotFoundException('Waitlist entry not found');
      if (w.status !== 'waiting') throw new BadRequestException('Only a waiting entry can be offered.');
      await c.query(`UPDATE property.range_waitlist SET status='offered', offered_at=now(), claim_by=now() + ($2 || ' hours')::interval WHERE id=$1`, [id, String(Number(hours) || 4)]);
      return { ok: true };
    });
  }
  setWaitlistStatus(council: string, user: string | null, id: string, status: string) {
    if (!['waiting', 'offered', 'claimed', 'expired', 'cancelled'].includes(status)) throw new BadRequestException('Invalid status.');
    return this.tenant.withUser(council, user, async (c) => {
      /* The one non-DELETE of the six. "I have offered that bay to the next
         person on the list" was a sentence about nothing when the id was
         wrong, and the officer then waited for a claim that could never come. */
      const r = await c.query(`UPDATE property.range_waitlist SET status=$2 WHERE id=$1`, [id, status]);
      if (!r.rowCount) throw new NotFoundException('That waitlist entry was not found');
      return { ok: true };
    });
  }

  // ---------------------- Devices ------------------------------------------
  listDevices(council: string) {
    return this.tenant.query(council,
      `SELECT d.id, d.identifier, d.device_type AS "deviceType", d.bay_id AS "bayId", b.bay_number AS "bayNumber",
              d.status, d.firmware, d.last_seen::text AS "lastSeen", d.health,
              (d.last_seen IS NULL OR d.last_seen < now() - INTERVAL '10 minutes') AS "stale"
         FROM property.range_device d LEFT JOIN property.range_bay b ON b.id=d.bay_id ORDER BY d.device_type, d.identifier`);
  }
  saveDevice(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const ident = (dto.identifier || '').trim();
      if (!ident) throw new BadRequestException('A device identifier is required.');
      const type = ['dispenser', 'kiosk', 'terminal'].includes(dto.deviceType) ? dto.deviceType : 'dispenser';
      if (dto.id) {
        await c.query(`UPDATE property.range_device SET identifier=$2, device_type=$3, bay_id=$4, firmware=$5 WHERE id=$1`,
          [dto.id, ident, type, dto.bayId || null, dto.firmware || null]);
        return { id: dto.id };
      }
      const dup = (await c.query(`SELECT 1 FROM property.range_device WHERE identifier=$1`, [ident])).rowCount;
      if (dup) throw new BadRequestException(`Device "${ident}" already exists.`);
      const r = await c.query(`INSERT INTO property.range_device (identifier, device_type, bay_id, firmware, status, last_seen) VALUES ($1,$2,$3,$4,'offline',NULL) RETURNING id`,
        [ident, type, dto.bayId || null, dto.firmware || null]);
      return { id: r.rows[0].id };
    });
  }
  /** A device check-in: updates status/health and stamps last_seen. */
  heartbeat(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const ident = (dto.identifier || '').trim();
      const status = ['online', 'offline', 'fault'].includes(dto.status) ? dto.status : 'online';
      const r = await c.query(`UPDATE property.range_device SET status=$2, health=COALESCE($3,health), firmware=COALESCE($4,firmware), last_seen=now() WHERE identifier=$1 RETURNING id`,
        [ident, status, dto.health || null, dto.firmware || null]);
      if (!r.rowCount) throw new NotFoundException('Device not found');
      return { ok: true };
    });
  }
  deleteDevice(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      /* Existence only. A device is a ball dispenser or a bay sensor that has
         been unplugged; nothing in the register depends on the row, and a
         council replacing one should not have to argue with the software. */
      const r = await c.query(`DELETE FROM property.range_device WHERE id=$1`, [id]);
      if (!r.rowCount) throw new NotFoundException('Device not found');
      return { ok: true };
    });
  }

  // ---------------------- Notifications ------------------------------------
  listTemplates(council: string) {
    return this.tenant.query(council,
      `SELECT id, code, name, channel, subject, body, is_active AS "isActive" FROM property.range_notification_template ORDER BY code`);
  }
  saveTemplate(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const code = (dto.code || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_');
      if (!code) throw new BadRequestException('A template code is required.');
      const channel = ['email', 'sms', 'push'].includes(dto.channel) ? dto.channel : 'email';
      if (dto.id) {
        await c.query(`UPDATE property.range_notification_template SET name=$2, channel=$3, subject=$4, body=$5, is_active=$6 WHERE id=$1`,
          [dto.id, dto.name || code, channel, dto.subject || null, dto.body || null, dto.isActive !== false]);
        return { id: dto.id };
      }
      const r = await c.query(`INSERT INTO property.range_notification_template (code, name, channel, subject, body, is_active) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name, channel=EXCLUDED.channel, subject=EXCLUDED.subject, body=EXCLUDED.body, is_active=EXCLUDED.is_active RETURNING id`,
        [code, dto.name || code, channel, dto.subject || null, dto.body || null, dto.isActive !== false]);
      return { id: r.rows[0].id };
    });
  }
  listNotifications(council: string, limit = 100) {
    return this.tenant.query(council,
      `SELECT n.id, n.template_code AS "templateCode", n.channel, n.recipient, n.subject, n.body, n.status,
              n.related_kind AS "relatedKind", n.created_at::text AS "createdAt", n.sent_at::text AS "sentAt", cu.full_name AS "customerName"
         FROM property.range_notification n LEFT JOIN property.customer cu ON cu.id=n.customer_id
        ORDER BY n.created_at DESC LIMIT $1`, [Math.min(Number(limit) || 100, 500)]);
  }
  /** Render a template with {vars} and record an outbound notification. In this
   *  offline-first build we mark it 'sent' immediately (no external gateway). */
  async sendNotification(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const tpl = (await c.query(`SELECT * FROM property.range_notification_template WHERE code=$1`, [(dto.templateCode || '').trim().toLowerCase()])).rows[0];
      let channel = dto.channel, subject = dto.subject, body = dto.body, code = dto.templateCode || null;
      if (tpl) { channel = channel || tpl.channel; subject = subject ?? tpl.subject; body = body ?? tpl.body; code = tpl.code; }
      channel = ['email', 'sms', 'push'].includes(channel) ? channel : 'email';
      const vars = dto.vars || {};
      const fill = (s: string | null) => (s || '').replace(/\{(\w+)\}/g, (_m, k) => (vars[k] != null ? String(vars[k]) : `{${k}}`));
      let recipient = dto.recipient || null;
      if (!recipient && dto.customerId) recipient = (await c.query(`SELECT email FROM property.customer WHERE id=$1`, [dto.customerId])).rows[0]?.email || null;
      const r = await c.query(`INSERT INTO property.range_notification (template_code, channel, recipient, customer_id, related_kind, related_id, subject, body, status, sent_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'sent',now()) RETURNING id`,
        [code, channel, recipient, dto.customerId || null, dto.relatedKind || null, dto.relatedId || null, fill(subject), fill(body)]);
      return { id: r.rows[0].id, status: 'sent' };
    });
  }

  // ---------------------- Orders + payments --------------------------------
  listOrders(council: string, q: { status?: string; q?: string } = {}) {
    const params: any[] = []; const where: string[] = [];
    if (q.status) { params.push(q.status); where.push(`o.status=$${params.length}`); }
    if (q.q) { params.push(`%${q.q}%`); where.push(`(o.reference ILIKE $${params.length} OR cu.full_name ILIKE $${params.length})`); }
    return this.tenant.query(council,
      `SELECT o.id, o.reference, o.description, o.total, o.gst_amount AS "gstAmount", o.amount_paid AS "amountPaid",
              (o.total - o.amount_paid) AS "balanceDue", o.status, o.channel, o.created_at::text AS "createdAt",
              cu.full_name AS "customerName", bk.reference AS "bookingRef"
         FROM property.range_order o
         LEFT JOIN property.customer cu ON cu.id=o.customer_id
         LEFT JOIN property.range_booking bk ON bk.id=o.booking_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY o.created_at DESC`, params);
  }
  async order(council: string, id: string) {
    const o = (await this.tenant.query<any>(council,
      `SELECT o.id, o.reference, o.description, o.total, o.gst_amount AS "gstAmount", o.amount_paid AS "amountPaid",
              (o.total - o.amount_paid) AS "balanceDue", o.status, o.channel, cu.full_name AS "customerName"
         FROM property.range_order o LEFT JOIN property.customer cu ON cu.id=o.customer_id WHERE o.id=$1`, [id]))[0];
    if (!o) throw new NotFoundException('Order not found');
    const payments = await this.tenant.query(council,
      `SELECT id, amount, method, gateway_ref AS "gatewayRef", status, created_at::text AS "createdAt" FROM property.range_payment WHERE order_id=$1 ORDER BY created_at`, [id]);
    return { order: o, payments };
  }
  async createOrder(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const total = r2(Number(dto.total) || 0);
      if (total <= 0) throw new BadRequestException('An order total is required.');
      const gst = dto.gstAmount != null ? r2(Number(dto.gstAmount)) : 0;
      const reference = await this.nextRef(c, 'OR');
      const r = await c.query(`INSERT INTO property.range_order (reference, customer_id, booking_id, description, total, gst_amount, amount_paid, status, channel, created_by) VALUES ($1,$2,$3,$4,$5,$6,0,'unpaid',$7,$8) RETURNING id`,
        [reference, dto.customerId || null, dto.bookingId || null, dto.description || null, total, gst, dto.channel || 'counter', user]);
      return { id: r.rows[0].id, reference };
    });
  }
  /** Take a payment against an order and roll the order's status forward. A
   *  voucher payment redeems the named voucher for the same amount. */
  async takePayment(council: string, user: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const o = (await c.query(`SELECT * FROM property.range_order WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!o) throw new NotFoundException('Order not found');
      if (['cancelled', 'refunded'].includes(o.status)) throw new BadRequestException(`A ${o.status} order can't take a payment.`);
      const amount = r2(Number(dto.amount));
      if (!Number.isFinite(amount) || amount <= 0) throw new BadRequestException('Enter a payment amount.');
      const due = r2(Number(o.total) - Number(o.amount_paid));
      if (amount > due + 0.001) throw new BadRequestException(`That is more than the balance due (${due.toFixed(2)}).`);
      const method = ['card', 'cash', 'eftpos', 'voucher', 'online'].includes(dto.method) ? dto.method : 'card';
      if (method === 'voucher') {
        if (!dto.voucherCode) throw new BadRequestException('A voucher code is required for a voucher payment.');
        // On the CALLER'S client, so the redemption is part of this transaction.
        await this.redeemVoucherOn(c, { code: dto.voucherCode, amount });
      }
      await c.query(`INSERT INTO property.range_payment (order_id, amount, method, gateway_ref, status, operator) VALUES ($1,$2,$3,$4,'captured',$5)`,
        [id, amount, method, dto.gatewayRef || (method === 'voucher' ? String(dto.voucherCode).toUpperCase() : null), user]);
      const paid = r2(Number(o.amount_paid) + amount);
      const status = paid >= Number(o.total) - 0.001 ? 'paid' : 'part_paid';
      await c.query(`UPDATE property.range_order SET amount_paid=$2, status=$3 WHERE id=$1`, [id, paid, status]);
      return { ok: true, amountPaid: paid, status };
    });
  }
  /** Refund an order: reverse captured payments and mark it refunded. */
  async refundOrder(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const o = (await c.query(`SELECT * FROM property.range_order WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!o) throw new NotFoundException('Order not found');
      if (o.status === 'refunded') return { ok: true };
      if (Number(o.amount_paid) <= 0) { await c.query(`UPDATE property.range_order SET status='cancelled' WHERE id=$1`, [id]); return { ok: true, status: 'cancelled' }; }
      const pays = (await c.query(`SELECT id, amount FROM property.range_payment WHERE order_id=$1 AND status='captured'`, [id])).rows;
      for (const p of pays) {
        await c.query(`UPDATE property.range_payment SET status='refunded' WHERE id=$1`, [p.id]);
        await c.query(`INSERT INTO property.range_payment (order_id, amount, method, status, operator) VALUES ($1,$2,'card','refunded',$3)`, [id, -Number(p.amount), user]);
      }
      await c.query(`UPDATE property.range_order SET amount_paid=0, status='refunded' WHERE id=$1`, [id]);
      return { ok: true, status: 'refunded' };
    });
  }
  cancelOrder(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const o = (await c.query(`SELECT amount_paid, status FROM property.range_order WHERE id=$1`, [id])).rows[0];
      if (!o) throw new NotFoundException('Order not found');
      if (Number(o.amount_paid) > 0) throw new BadRequestException('This order has payments — refund it instead of cancelling.');
      await c.query(`UPDATE property.range_order SET status='cancelled' WHERE id=$1`, [id]);
      return { ok: true };
    });
  }

  /** Phase-2 dashboard rollups for the range overview. */
  async phase2Summary(council: string) {
    const q = (sql: string) => this.tenant.query<any>(council, sql).then((r) => r[0] || {});
    const coaches = await q(`SELECT count(*)::int total, count(*) FILTER (WHERE status='active')::int active, count(*) FILTER (WHERE permit_expiry IS NOT NULL AND permit_expiry < CURRENT_DATE)::int "permitExpired" FROM property.range_coach`);
    const lessons = await q(`SELECT count(*) FILTER (WHERE status='booked' AND lesson_date>=CURRENT_DATE)::int upcoming FROM property.range_lesson`);
    const programs = await q(`SELECT count(*) FILTER (WHERE status='open')::int open FROM property.range_program`);
    const vouchers = await q(`SELECT count(*) FILTER (WHERE status='active')::int active, COALESCE(sum(remaining) FILTER (WHERE status='active' AND voucher_type='dollar'),0)::numeric "dollarsOutstanding" FROM property.range_voucher`);
    const devices = await q(`SELECT count(*)::int total, count(*) FILTER (WHERE status='fault')::int fault, count(*) FILTER (WHERE status='offline')::int offline FROM property.range_device`);
    const orders = await q(`SELECT COALESCE(sum(total-amount_paid) FILTER (WHERE status IN ('unpaid','part_paid')),0)::numeric outstanding FROM property.range_order`);
    return { coaches, lessons, programs, vouchers, devices, orders };
  }
}
