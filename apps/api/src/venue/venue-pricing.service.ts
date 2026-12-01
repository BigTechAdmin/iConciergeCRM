import { zParts } from './venue-time';
import { ConflictException, Injectable } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

import { round2 as r2 } from '../common/money';
/* =============================================================================
 * PRICING RULES AND BOOKABLE RESOURCES ON A QUOTE (M18 BR-02, BR-03;
 * migration 0397)
 *
 * Kept apart from VenueService so the quote can use it and the screens that
 * configure it can use it, without the two services needing each other.
 *
 * Pricing rules run in this order, each on what the ones before left:
 *   1. a minimum hire tops the hours up to the minimum;
 *   2. surcharges add a percentage on the hours that fall in their window
 *      (days of the week, a time of day, a peak date range);
 *   3. a package price replaces the hire when the booking is long enough and
 *      the package is cheaper;
 *   4. a discount for the hirer type takes a percentage or an amount off.
 * Every adjustment is its own line with the rule's name as its reason.
 * ========================================================================== */
export interface PriceLine { label: string; qty: number; amount: number; note?: string; kind: 'pricing' | 'resource'; taxable?: boolean }

@Injectable()
export class VenuePricingService {
  constructor(private readonly tenant: TenantService) {}

  /** The local day of the week (0 Sunday), date and minutes past midnight of
   *  an instant, in the server's local time: the same clock the opening hours
   *  are checked against, so a rule and the hours never disagree. */
  private local(d: Date) {
    // On the council's clock, the same one the opening hours are checked
    // against (venue-time.ts), whatever the server's own time zone.
    const z = zParts(d);
    return { dow: z.wd, date: z.ymd, minutes: z.minutes };
  }
  private toMin(t: any): number | null { if (t == null) return null; const [h, m] = String(t).split(':').map(Number); return h * 60 + (m || 0); }

  /** How many of the booking's hours fall inside a rule's window, in quarter
   *  hours. */
  private hoursIn(rule: any, startAt: string, endAt: string) {
    const from = this.toMin(rule.time_from), to = this.toMin(rule.time_to);
    const days: number[] | null = rule.days_of_week && rule.days_of_week.length ? rule.days_of_week.map(Number) : null;
    const df = rule.date_from ? String(rule.date_from instanceof Date ? rule.date_from.toISOString() : rule.date_from).slice(0, 10) : null;
    const dt = rule.date_to ? String(rule.date_to instanceof Date ? rule.date_to.toISOString() : rule.date_to).slice(0, 10) : null;
    let q = 0;
    for (let t = new Date(startAt).getTime(); t < new Date(endAt).getTime(); t += 15 * 60000) {
      const l = this.local(new Date(t));
      if (days && !days.includes(l.dow)) continue;
      if (df && l.date < df) continue;
      if (dt && l.date > dt) continue;
      if (from != null && to != null) {
        const inside = from <= to ? l.minutes >= from && l.minutes < to : l.minutes >= from || l.minutes < to;
        if (!inside) continue;
      } else if (from != null && l.minutes < from) continue;
      else if (to != null && l.minutes >= to) continue;
      q++;
    }
    return q / 4;
  }

  rules(council: string, venueId: string | null, feeCategoryId: string | null) {
    return this.tenant.query<any>(council,
      `SELECT * FROM property.venue_pricing_rule WHERE is_active AND (venue_id IS NULL OR venue_id=$1) AND (fee_category_id IS NULL OR fee_category_id=$2) ORDER BY sort_order, name`,
      [venueId, feeCategoryId]);
  }

  /** The adjustment lines the pricing rules add to a hire of `hours` at
   *  `rate` an hour, and the hire they leave. */
  async apply(council: string, o: { venueId: string; feeCategoryId: string | null; startAt: string; endAt: string; hours: number; rate: number; hire: number }) {
    const rules = await this.rules(council, o.venueId, o.feeCategoryId);
    const lines: PriceLine[] = [];
    if (!rules.length || !(o.rate > 0)) return { lines, hire: r2(o.hire) };
    let hire = o.hire;
    for (const r of rules.filter((x) => x.kind === 'minimum')) {
      const min = Number(r.hours || 0);
      if (min > o.hours) { const a = r2((min - o.hours) * o.rate); hire += a; lines.push({ label: r.name, qty: r2(min - o.hours), amount: a, note: `Minimum hire of ${min} hours; ${o.hours} booked`, kind: 'pricing' }); }
    }
    for (const r of rules.filter((x) => x.kind === 'surcharge')) {
      const h = this.hoursIn(r, o.startAt, o.endAt);
      if (h > 0 && Number(r.percent)) { const a = r2(h * o.rate * Number(r.percent) / 100); hire += a; lines.push({ label: r.name, qty: h, amount: a, note: `${Number(r.percent) > 0 ? '+' : ''}${Number(r.percent)}% on ${h} hours`, kind: 'pricing' }); }
    }
    const pkgs = rules.filter((x) => x.kind === 'package' && Number(r2(x.amount)) > 0 && o.hours >= Number(x.hours || 0)).sort((a, b) => Number(a.amount) - Number(b.amount));
    if (pkgs.length && Number(pkgs[0].amount) < hire) {
      const p = pkgs[0]; const a = r2(Number(p.amount) - hire); hire += a;
      lines.push({ label: p.name, qty: 1, amount: a, note: `Package price ${Number(p.amount).toFixed(2)} for ${Number(p.hours)} hours or more`, kind: 'pricing' });
    }
    for (const r of rules.filter((x) => x.kind === 'discount')) {
      const a = r.percent != null && Number(r.percent) ? r2(hire * Number(r.percent) / 100) : r2(Number(r.amount || 0));
      if (a > 0) { const take = Math.min(a, hire); hire -= take; lines.push({ label: r.name, qty: 1, amount: -r2(take), note: r.percent != null && Number(r.percent) ? `${Number(r.percent)}% off for this hirer type` : 'Discount for this hirer type', kind: 'pricing' }); }
    }
    return { lines, hire: r2(hire) };
  }

  /* ---- Resources -------------------------------------------------------------------- */
  /** What each resource asked for costs on this booking. */
  async resourceLines(council: string, o: { bookingId?: string | null; items?: Array<{ resourceId: string; quantity: number }> | null; startAt: string; endAt: string }) {
    let items = o.items || null;
    if (!items && o.bookingId) items = (await this.tenant.query<any>(council, `SELECT resource_id AS "resourceId", quantity FROM property.venue_booking_resource WHERE booking_id=$1`, [o.bookingId]));
    if (!items || !items.length) return [] as PriceLine[];
    const res = await this.tenant.query<any>(council, `SELECT * FROM property.venue_resource WHERE id = ANY($1::uuid[])`, [items.map((i) => i.resourceId)]);
    const hours = Math.max(0, (new Date(o.endAt).getTime() - new Date(o.startAt).getTime()) / 3600000);
    const days = Math.max(1, Math.ceil(hours / 24));
    return items.map((i) => {
      const r = res.find((x) => x.id === i.resourceId); if (!r) return null;
      const units = r.price_basis === 'hour' ? r2(hours) : r.price_basis === 'day' ? days : 1;
      const amount = r2(Number(r.unit_price) * Number(i.quantity) * units);
      return { label: `${r.name} x ${i.quantity}`, qty: Number(i.quantity), amount, taxable: r.taxable !== false, note: r.price_basis === 'booking' ? 'Per booking' : `${units} ${r.price_basis}${units === 1 ? '' : 's'}`, kind: 'resource' as const };
    }).filter((x): x is any => !!x && x.amount !== 0);
  }

  /** Refuses quantities more than are free across the bookings that overlap
   *  this one, allowing for each resource's set-up and pack-down time. */
  async assertAvailable(council: string, c: any, o: { bookingId?: string | null; items: Array<{ resourceId: string; quantity: number }>; startAt: string; endAt: string }) {
    const q = c ? (sql: string, p: any[]) => c.query(sql, p).then((r: any) => r.rows) : (sql: string, p: any[]) => this.tenant.query<any>(council, sql, p);
    const clashes: string[] = [];
    for (const i of o.items) {
      const [r] = await q(`SELECT * FROM property.venue_resource WHERE id=$1`, [i.resourceId]);
      if (!r || !r.is_active) throw new ConflictException('That resource is not available to book.');
      const pad = `${Number(r.setup_minutes) + Number(r.packdown_minutes)} minutes`;
      const [u] = await q(
        `SELECT COALESCE(sum(br.quantity),0)::int AS used FROM property.venue_booking_resource br JOIN property.venue_booking b ON b.id=br.booking_id
          WHERE br.resource_id=$1 AND b.status NOT IN ('cancelled','declined','expired','lapsed') AND ($2::uuid IS NULL OR b.id<>$2)
            AND b.start_at < ($4::timestamptz + $5::interval) AND b.end_at > ($3::timestamptz - $5::interval)`,
        [i.resourceId, o.bookingId || null, o.startAt, o.endAt, pad]);
      const free = Number(r.quantity) - Number(u.used);
      if (Number(i.quantity) > free) clashes.push(`${r.name}: ${i.quantity} asked for, ${Math.max(0, free)} of ${r.quantity} free at that time`);
    }
    if (clashes.length) throw new ConflictException(`Not enough resources for that time. ${clashes.join('; ')}.`);
  }
}
