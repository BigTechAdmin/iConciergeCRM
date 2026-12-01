import { BadRequestException, Injectable, Logger, NotFoundException, OnApplicationBootstrap, OnModuleInit } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { JobService } from '../jobs/job.service';
import { JobRegistry } from '../jobs/job.registry';
import { MaintenanceService } from '../jobs/maintenance.service';
import { NotificationsService } from '../notifications/notifications.service';
import { VenueService } from './venue.service';

import { round2 } from '../common/money';
/* =============================================================================
 * DEBTOR RULES ON FUTURE BOOKINGS (M08 BR-05; migration 0379)
 *
 * Once a day (and whenever an officer presses Run), every hirer with a future
 * booking, or already held or warned, is looked at: if their oldest unpaid
 * invoice is more than the threshold number of days past due and the overdue
 * amount is at least the smallest amount, the council's action is taken.
 *
 *   flag    the hirer is listed for review; nothing else changes.
 *   hold    no new booking can be made for them until they are clear or an
 *           officer overrides.
 *   cancel  they are warned first; when the warning period has run and they
 *           are still overdue, their future bookings are cancelled. They are
 *           also held from booking again.
 *
 * A hirer who pays is cleared on the next run. An override (reason and expiry,
 * audited) means the hirer is skipped until it expires. Every run is kept with
 * what it did to whom, which is the report the acceptance asks for.
 * ========================================================================== */
const QUEUE = 'venue.debtor_rules';

@Injectable()
export class HirerDebtRulesService implements OnModuleInit, OnApplicationBootstrap {
  private readonly log = new Logger(HirerDebtRulesService.name);
  private readonly queued = new Map<string, string>();
  constructor(private readonly tenant: TenantService, private readonly venue: VenueService, private readonly notifications: NotificationsService,
              private readonly jobs: JobService, private readonly registry: JobRegistry, private readonly maintenance: MaintenanceService) {}

  onModuleInit(): void {
    this.registry.register(QUEUE, async ({ council, payload }) => this.run(council, null, { asAt: payload?.asAt, trigger: 'scheduled' }));
  }

  onApplicationBootstrap(): void {
    /* Once a day per council, and only when the council has switched the rules
       on. The day is checked against the job table as well as in memory, for
       the reason public-holidays.service explains: a dedupe key frees itself
       the moment a job finishes. */
    this.maintenance.onCouncilTick(QUEUE, async (council) => {
      const today = new Date().toISOString().slice(0, 10);
      if (this.queued.get(council) === today) return;
      const [s] = await this.tenant.query<any>(council, `SELECT enabled FROM property.venue_debtor_rule_settings WHERE id=1`).catch(() => [] as any[]);
      if (!s?.enabled) return;
      const key = `${QUEUE}:${council}:${today}`;
      const already = await this.tenant.query(council, `SELECT 1 FROM platform.job WHERE queue=$1 AND dedupe_key=$2 LIMIT 1`, [QUEUE, key]).catch(() => [] as any[]);
      if (!already.length) await this.jobs.enqueue(council, QUEUE, { asAt: today }, { dedupeKey: key, maxAttempts: 3, priority: 200 });
      this.queued.set(council, today);
    });
  }

  async settings(council: string) {
    const [s] = await this.tenant.query<any>(council,
      `SELECT enabled, overdue_days AS "overdueDays", min_amount AS "minAmount", action, warning_days AS "warningDays" FROM property.venue_debtor_rule_settings WHERE id=1`);
    return { ...s, minAmount: Number(s?.minAmount || 0) };
  }

  async saveSettings(council: string, user: string | null, dto: any) {
    const days = Number(dto.overdueDays), min = Number(dto.minAmount ?? 0), warn = Number(dto.warningDays ?? 14);
    if (!Number.isInteger(days) || days < 1) throw new BadRequestException('The number of days overdue is a whole number of at least one.');
    if (!(min >= 0)) throw new BadRequestException('The smallest amount cannot be negative.');
    if (!Number.isInteger(warn) || warn < 0) throw new BadRequestException('The warning period is a whole number of days.');
    if (!['flag', 'hold', 'cancel'].includes(dto.action)) throw new BadRequestException('Choose what happens: flag for review, hold new bookings, or cancel future bookings after a warning.');
    await this.tenant.withUser(council, user, (c) => c.query(
      `UPDATE property.venue_debtor_rule_settings SET enabled=$1, overdue_days=$2, min_amount=$3, action=$4, warning_days=$5, updated_at=now() WHERE id=1`, [!!dto.enabled, days, round2(min), dto.action, warn]));
    return this.settings(council);
  }

  hirers(council: string) {
    return this.tenant.query(council,
      `SELECT s.customer_id AS "customerId", c.full_name AS hirer, s.state, s.since, s.overdue, s.oldest_days AS "oldestDays", s.warned_at AS "warnedAt", s.cancel_after AS "cancelAfter",
              (SELECT json_build_object('id', o.id, 'reason', o.reason, 'expiresOn', o.expires_on) FROM property.venue_hirer_override o WHERE o.customer_id=s.customer_id AND o.revoked_at IS NULL AND o.expires_on >= current_date ORDER BY o.expires_on DESC LIMIT 1) AS override,
              (SELECT count(*)::int FROM property.venue_booking b WHERE b.customer_id=s.customer_id AND b.status NOT IN ('cancelled','declined','completed') AND b.start_at > now()) AS "futureBookings"
         FROM property.venue_hirer_debt_status s JOIN property.customer c ON c.id=s.customer_id ORDER BY s.oldest_days DESC`);
  }

  async override(council: string, user: string | null, dto: any) {
    const reason = String(dto.reason || '').trim();
    if (!dto.customerId) throw new BadRequestException('Choose the hirer.');
    if (!reason) throw new BadRequestException('Give the reason this hirer may book despite overdue invoices.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dto.expiresOn || ''))) throw new BadRequestException('Give the date the override expires.');
    const today = new Date().toISOString().slice(0, 10);
    if (dto.expiresOn < today) throw new BadRequestException('The override expires today or later.');
    return this.tenant.withUser(council, user, async (c) => {
      const cust = (await c.query(`SELECT 1 FROM property.customer WHERE id=$1`, [dto.customerId])).rows[0];
      if (!cust) throw new NotFoundException('That hirer is not on the customer register.');
      const id = (await c.query(`INSERT INTO property.venue_hirer_override (customer_id, reason, expires_on, created_by) VALUES ($1,$2,$3,$4) RETURNING id`, [dto.customerId, reason, dto.expiresOn, user])).rows[0].id;
      return { id, expiresOn: dto.expiresOn };
    });
  }

  async revokeOverride(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.venue_hirer_override SET revoked_at=now(), revoked_by=$2 WHERE id=$1 AND revoked_at IS NULL RETURNING id`, [id, user]);
      if (!r.rowCount) throw new BadRequestException('That override is not in force.');
      return { id, revoked: true };
    });
  }

  runs(council: string) {
    return this.tenant.query(council,
      `SELECT r.id, r.as_at AS "asAt", r.trigger, r.hirers, r.bookings_cancelled AS "bookingsCancelled", r.settings, r.run_at AS "runAt", u.display_name AS "runBy"
         FROM property.venue_debtor_run r LEFT JOIN platform.app_user u ON u.id=r.run_by ORDER BY r.run_at DESC LIMIT 100`);
  }

  runItems(council: string, id: string) {
    return this.tenant.query(council,
      `SELECT i.outcome, c.full_name AS hirer, i.customer_id AS "customerId", i.overdue, i.oldest_days AS "oldestDays", b.booking_number AS "bookingNumber", i.detail
         FROM property.venue_debtor_run_item i LEFT JOIN property.customer c ON c.id=i.customer_id LEFT JOIN property.venue_booking b ON b.id=i.booking_id
        WHERE i.run_id=$1 ORDER BY c.full_name, i.outcome`, [id]);
  }

  async run(council: string, user: string | null, dto: any = {}) {
    const asAt = /^\d{4}-\d{2}-\d{2}$/.test(String(dto.asAt || '')) ? String(dto.asAt) : new Date().toISOString().slice(0, 10);
    const s = await this.settings(council);
    const rows = await this.tenant.query<any>(council,
      `WITH h AS (
         SELECT DISTINCT customer_id FROM property.venue_booking WHERE customer_id IS NOT NULL AND status NOT IN ('cancelled','declined','completed') AND start_at > now()
         UNION SELECT customer_id FROM property.venue_hirer_debt_status)
       SELECT h.customer_id, c.full_name AS name,
              COALESCE(sum(i.balance) FILTER (WHERE $1::date - i.due_date > 0),0) AS overdue,
              COALESCE(max($1::date - i.due_date),0) AS oldest,
              st.state, st.cancel_after::text AS cancel_after,
              EXISTS (SELECT 1 FROM property.venue_hirer_override o WHERE o.customer_id=h.customer_id AND o.revoked_at IS NULL AND o.expires_on >= $1::date) AS overridden
         FROM h JOIN property.customer c ON c.id=h.customer_id
         LEFT JOIN property.ar_debtor d ON d.customer_id=h.customer_id
         LEFT JOIN property.ar_invoice i ON i.debtor_id=d.id AND i.balance > 0.005 AND i.status <> 'cancelled' AND i.due_date <= $1::date
         LEFT JOIN property.venue_hirer_debt_status st ON st.customer_id=h.customer_id
        GROUP BY h.customer_id, c.full_name, st.state, st.cancel_after`, [asAt]);
    const runId = (await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.venue_debtor_run (as_at, settings, trigger, run_by) VALUES ($1,$2,$3,$4) RETURNING id`, [asAt, JSON.stringify(s), dto.trigger || 'manual', user]))).rows[0].id;
    const items: any[] = []; let cancelled = 0;
    const item = (customerId: string, outcome: string, r: any, detail: string, bookingId: string | null = null) => items.push({ customerId, outcome, overdue: round2(r.overdue), oldest: Number(r.oldest), detail, bookingId });
    for (const r of rows) {
      const qualifies = Number(r.oldest) > s.overdueDays && Number(r.overdue) > 0.005 && Number(r.overdue) >= s.minAmount;
      if (!qualifies) {
        if (r.state) { await this.tenant.withUser(council, user, (c) => c.query(`DELETE FROM property.venue_hirer_debt_status WHERE customer_id=$1`, [r.customer_id])); item(r.customer_id, 'cleared', r, 'No longer overdue beyond the threshold.'); }
        continue;
      }
      if (r.overridden) { item(r.customer_id, 'skipped', r, 'Override in force.'); continue; }
      const set = (state: string, extra = '') => this.tenant.withUser(council, user, (c) => c.query(
        `INSERT INTO property.venue_hirer_debt_status (customer_id, state, since, overdue, oldest_days${extra ? ', warned_at, cancel_after' : ''})
         VALUES ($1,$2,$3,$4,$5${extra ? ', now(), $6' : ''})
         ON CONFLICT (customer_id) DO UPDATE SET state=EXCLUDED.state, overdue=EXCLUDED.overdue, oldest_days=EXCLUDED.oldest_days, updated_at=now()${extra ? ', warned_at=EXCLUDED.warned_at, cancel_after=EXCLUDED.cancel_after' : ''}`,
        extra ? [r.customer_id, state, asAt, round2(r.overdue), Number(r.oldest), extra] : [r.customer_id, state, asAt, round2(r.overdue), Number(r.oldest)]));
      if (s.action === 'flag') { await set('flagged'); item(r.customer_id, 'flagged', r, `Oldest invoice ${r.oldest} days overdue.`); continue; }
      if (s.action === 'hold') { await set('held'); item(r.customer_id, 'held', r, 'New bookings held.'); continue; }
      /* cancel: warn first, cancel when the warning period has run. */
      const warnedAndDue = (r.state === 'warned' && r.cancel_after && asAt >= r.cancel_after) || r.state === 'cancelled';
      if (!warnedAndDue && r.state !== 'warned' && s.warningDays > 0) {
        const after = new Date(asAt + 'T00:00:00Z'); after.setUTCDate(after.getUTCDate() + s.warningDays);
        const cancelAfter = after.toISOString().slice(0, 10);
        await set('warned', cancelAfter);
        await this.notifications.notifyCustomer(council, {
          customerId: r.customer_id, categoryCode: 'service_updates', topicCode: 'venue_bookings', moduleCode: 'venue_booking',
          title: 'Your future bookings will be cancelled unless your account is paid',
          body: `You have $${round2(r.overdue).toFixed(2)} in invoices more than ${s.overdueDays} days overdue. Unless the account is paid or an arrangement is agreed by ${cancelAfter}, your future bookings will be cancelled. Please contact the council if you have paid or need to talk about it.`,
        } as any).catch((e: any) => this.log.warn(`debtor warning not sent: ${e?.message || e}`));
        item(r.customer_id, 'warned', r, `Warned; future bookings to be cancelled on or after ${cancelAfter}.`);
        continue;
      }
      if (!warnedAndDue && r.state === 'warned') { item(r.customer_id, 'waiting', r, `Warned; cancellation on or after ${r.cancel_after}.`); continue; }
      const future = await this.tenant.query<any>(council, `SELECT id, booking_number FROM property.venue_booking WHERE customer_id=$1 AND status NOT IN ('cancelled','declined','completed') AND start_at > now() ORDER BY start_at`, [r.customer_id]);
      await set('cancelled');
      if (!future.length) item(r.customer_id, 'held', r, 'No future bookings to cancel; new bookings held.');
      for (const b of future) {
        try {
          await this.venue.cancel(council, user, b.id, { reason: `Cancelled under the council's debtor rules: invoices more than ${s.overdueDays} days overdue` });
          cancelled++; item(r.customer_id, 'booking_cancelled', r, `Booking ${b.booking_number} cancelled.`, b.id);
        } catch (e: any) { item(r.customer_id, 'cancel_failed', r, `Booking ${b.booking_number}: ${e?.message || e}`, b.id); }
      }
    }
    await this.tenant.withUser(council, user, async (c) => {
      for (const it of items) await c.query(`INSERT INTO property.venue_debtor_run_item (run_id, customer_id, outcome, overdue, oldest_days, booking_id, detail) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [runId, it.customerId, it.outcome, it.overdue, it.oldest, it.bookingId, it.detail]);
      await c.query(`UPDATE property.venue_debtor_run SET hirers=$2, bookings_cancelled=$3 WHERE id=$1`, [runId, new Set(items.filter((i) => i.outcome !== 'cleared').map((i) => i.customerId)).size, cancelled]);
    });
    return { id: runId, asAt, action: s.action, items: items.map(({ customerId, ...i }) => ({ customerId, ...i })), bookingsCancelled: cancelled };
  }
}
