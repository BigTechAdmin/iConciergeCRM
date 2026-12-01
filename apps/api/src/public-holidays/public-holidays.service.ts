import {
  BadRequestException, Injectable, Logger, NotFoundException,
  OnApplicationBootstrap, OnModuleInit,
} from '@nestjs/common';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';
import { JobService } from '../jobs/job.service';
import { JobRegistry } from '../jobs/job.registry';
import { MaintenanceService } from '../jobs/maintenance.service';
import {
  ComputedHoliday, STATES, STATE_NAMES, StateCode,
  holidaysFor, toStateCode, yearWindow, YEARS_AHEAD, YEARS_BACK,
} from './holiday-rules';

/* =============================================================================
 * PublicHolidaysService — the public-holiday register, and the thing that keeps
 * it current without anybody remembering to.
 *
 * ---- What "automatically sync" means here -----------------------------------
 * It means COMPUTE, not DOWNLOAD. The rules live in holiday-rules.ts and the
 * long comment at the top of that file explains why: a council installs LGERP
 * from a zip onto its own machine and may have no route out to the internet, so
 * a feature whose correctness depends on reaching somebody's API is a feature
 * that fails silently on exactly the councils that need it. Everything the award
 * interpreter depends on is generated locally from the statutes.
 *
 * The optional import (public-holiday-sync.service.ts) sits beside this for the
 * days no rule can produce — a show day, a grand-final Friday, a royal funeral.
 * It is off by default and nothing here needs it to be right.
 *
 * ---- Three rules this service is built around -------------------------------
 *
 *  1. THE COUNCIL'S STATE COMES FROM ITS IDENTITY. platform.council.jurisdiction
 *     is already set on the Council Identity screen. Asking again on a second
 *     screen would create two answers that can disagree, and the one that decides
 *     a pay run would be whichever screen was opened last.
 *
 *  2. A HAND-ENTERED OR HAND-EDITED ROW IS NEVER OVERWRITTEN. Enforced by the
 *     trigger in migration 0202 rather than by remembering to check here, and
 *     re-stated below: the recompute skips any rule a person has taken ownership
 *     of, and touches no row that is not both source='computed' and untouched.
 *
 *  3. RECOMPUTING IS IDEMPOTENT. It runs on a schedule, so it will run thousands
 *     of times over a council's life and must produce the same register every
 *     time. The two partial unique indexes in 0202 are what make ON CONFLICT
 *     able to find the row it wrote last time.
 * ===========================================================================*/

/** Queue name for the scheduled recompute. */
const QUEUE = 'holidays.recompute';

/** How a row comes back to a client. */
export interface HolidayRow {
  id: string;
  jurisdiction: StateCode;
  holidayDate: string;
  name: string;
  holidayKind: string;
  source: string;
  ruleCode: string | null;
  region: string | null;
  startsAtTime: string | null;
  isObserved: boolean;
  needsConfirmation: boolean;
  manuallyEdited: boolean;
  note: string | null;
}

@Injectable()
export class PublicHolidaysService implements OnModuleInit, OnApplicationBootstrap {
  private readonly log = new Logger(PublicHolidaysService.name);

  /** Distinct constant so this lock can never collide with another feature's. */
  private static readonly LOCK_KEY = 728_411_942;

  /** council -> the YYYY-MM-DD this process has already queued a recompute for.
   *  One entry per council, so it is bounded by the tenancy, not by time. */
  private readonly recomputeEnqueued = new Map<string, string>();

  constructor(
    private readonly tenant: TenantService,
    private readonly jobs: JobService,
    private readonly registry: JobRegistry,
    private readonly maintenance: MaintenanceService,
  ) {}

  onModuleInit(): void {
    this.registry.register(QUEUE, async ({ council, payload }) =>
      this.recompute(council, null, { jurisdiction: payload?.jurisdiction, reason: payload?.reason ?? 'scheduled' }));
  }

  onApplicationBootstrap(): void {
    /* ---------------------------------------------------------------------
     * KEEPING IT CURRENT, on the timer the product already has.
     *
     * Hung off MaintenanceService.onCouncilTick rather than a timer of its own —
     * the same reasoning as the community reminders and the ops watchdog. The
     * work itself goes on platform.job rather than being done inline, because
     * five API instances all ticking must produce one recompute, and because a
     * recompute that fails should retry with backoff like every other job rather
     * than disappearing into a caught exception on a background timer.
     *
     * The dedupe key is what makes "on a schedule" cheap: enqueueing
     * `holidays.recompute:<COUNCIL>:<YYYY-MM-DD>` again while one is still queued
     * or running is a no-op (the partial unique index on platform.job), so a tick
     * every 60 seconds still produces at most one recompute per day. The advisory
     * lock in recompute() is belt to the same braces.
     *
     * Why daily at all, when the rules do not change: because the YEAR does. A
     * council that installs in 2026 and is still running in 2030 must not have to
     * be told to press a button; the window slides forward on its own.
     * ------------------------------------------------------------------- */
    this.maintenance.onCouncilTick('holidays.recompute', async (council) => {
      const today = new Date().toISOString().slice(0, 10);
      const key = `${QUEUE}:${council}:${today}`;
      /* AND THE DEDUPE KEY IS NOT ENOUGH ON ITS OWN, which is the whole reason
       * this block is longer than the enqueue it guards.
       *
       * `dedupeKey` is enforced by a PARTIAL unique index — `WHERE dedupe_key IS
       * NOT NULL AND status IN ('queued','running')` (migration 0179). That is
       * exactly right for "don't queue this twice while it is pending", and it is
       * NOT what "at most one recompute per day" needs: the moment the job
       * finishes it leaves the index, the key is free again, and the next
       * sixty-second tick enqueues an identical one.
       *
       * Measured, not theorised: a five-minute idle run of this API produced five
       * completed `holidays.recompute` jobs, one a minute, each logging "66
       * refreshed". Left alone that is ~1,400 jobs and ~95,000 no-op upserts a day
       * per council — dead tuples on a 66-row table, WAL, and a job table that is
       * almost entirely its own noise — for work whose answer changes once a year.
       *
       * So the day is asked about directly. `platform.job` is small once this is
       * fixed (it is only large BECAUSE of this), the query is once a minute, and
       * the in-process memo means a healthy instance does not even ask.
       */
      if (this.recomputeEnqueued.get(council) === today) return;
      const already = await this.tenant.query<{ one: number }>(council,
        `SELECT 1 AS one FROM platform.job WHERE queue=$1 AND dedupe_key=$2 LIMIT 1`, [QUEUE, key])
        .catch(() => [] as Array<{ one: number }>);
      if (already.length) { this.recomputeEnqueued.set(council, today); return; }
      await this.jobs.enqueue(council, QUEUE, { reason: 'scheduled' },
        { dedupeKey: key, maxAttempts: 3, priority: 200 });
      this.recomputeEnqueued.set(council, today);
    });
  }

  // ===========================================================================
  //  THE COUNCIL'S OWN STATE
  // ===========================================================================
  /**
   * The jurisdiction to work in, taken from the council's identity.
   *
   * Falls back to NSW rather than throwing: the product ships configured for a
   * NSW council, and a register that refuses to load because somebody blanked a
   * field on another screen is worse than one that shows NSW and says so.
   */
  async jurisdictionOf(council: string): Promise<StateCode> {
    const rows = await this.tenant.query<{ jurisdiction: string | null }>(council,
      `SELECT jurisdiction FROM platform.council ORDER BY created_at LIMIT 1`);
    return toStateCode(rows[0]?.jurisdiction) ?? 'NSW';
  }

  // ===========================================================================
  //  READING
  // ===========================================================================
  /**
   * The register for one year in one jurisdiction, plus everything the screen
   * needs to describe itself — which years have data, which state the council is,
   * and how the rows break down by where they came from.
   */
  async list(council: string, q: { year?: string | number; jurisdiction?: string } = {}) {
    const own = await this.jurisdictionOf(council);
    const jurisdiction = toStateCode(q.jurisdiction) ?? own;
    const year = Number(q.year) || new Date().getFullYear();

    const rows = await this.tenant.query<HolidayRow>(council,
      `SELECT id, jurisdiction, holiday_date::text AS "holidayDate", name,
              holiday_kind AS "holidayKind", source, rule_code AS "ruleCode", region,
              to_char(starts_at_time, 'HH24:MI') AS "startsAtTime",
              is_observed AS "isObserved", needs_confirmation AS "needsConfirmation",
              manually_edited AS "manuallyEdited", note
         FROM property.public_holiday
        WHERE jurisdiction = $1 AND date_part('year', holiday_date) = $2
        ORDER BY holiday_date, name`, [jurisdiction, year]);

    const years = (await this.tenant.query<{ y: number; n: number }>(council,
      `SELECT date_part('year', holiday_date)::int AS y, count(*)::int AS n
         FROM property.public_holiday WHERE jurisdiction = $1
        GROUP BY 1 ORDER BY 1`, [jurisdiction])).map((r) => ({ year: Number(r.y), count: Number(r.n) }));

    return {
      jurisdiction,
      jurisdictionName: STATE_NAMES[jurisdiction],
      councilJurisdiction: own,
      councilJurisdictionName: STATE_NAMES[own],
      year,
      years,
      jurisdictions: STATES.map((code) => ({ code, name: STATE_NAMES[code] })),
      rows,
      summary: {
        total: rows.length,
        observed: rows.filter((r) => r.isObserved).length,
        computed: rows.filter((r) => r.source === 'computed' && !r.manuallyEdited).length,
        manual: rows.filter((r) => r.manuallyEdited).length,
        imported: rows.filter((r) => r.source === 'imported').length,
        paidAtHolidayRate: rows.filter((r) => r.isObserved && (r.holidayKind === 'public' || r.holidayKind === 'regional')).length,
        needsConfirmation: rows.filter((r) => r.needsConfirmation && !r.manuallyEdited).length,
      },
      generation: { yearsBack: YEARS_BACK, yearsAhead: YEARS_AHEAD, window: yearWindow() },
    };
  }

  /**
   * What the rules WOULD produce, straight from the engine and touching no
   * database at all. The screen uses it to show a council what a recompute is
   * about to do before it does it, and the test suite uses it to check the rules
   * over the wire as well as in process.
   */
  preview(jurisdiction: string | undefined, year: string | number | undefined, own: StateCode): ComputedHoliday[] {
    const state = toStateCode(jurisdiction) ?? own;
    const y = Number(year) || new Date().getFullYear();
    if (!Number.isInteger(y) || y < 1900 || y > 2200) {
      throw new BadRequestException('Pick a year between 1900 and 2200.');
    }
    return holidaysFor(state, y);
  }

  // ===========================================================================
  //  THE RECOMPUTE
  // ===========================================================================
  /**
   * Generate the statutory holidays for a jurisdiction across the rolling window
   * and reconcile them into the register.
   *
   * The whole of the hand-edit protection is in three places, and they are
   * deliberately independent of each other:
   *
   *   (a) `ownedByHand` below — if a person has edited ANY row carrying a given
   *       rule code in a given year, that rule is skipped entirely for that year.
   *       Keyed on the RULE and not on the date, because the interesting case is
   *       somebody who MOVED a computed day: keying on the date would put the
   *       statutory one back beside their version and leave two.
   *
   *   (b) The `WHERE` on the ON CONFLICT DO UPDATE — a row that is manually
   *       edited, or that is no longer source='computed', is not updated. Belt to
   *       (a)'s braces, and the thing that holds if a future caller forgets (a).
   *
   *   (c) The tidy-up delete only ever removes rows that are BOTH computed and
   *       untouched, and only for the years just generated. A row a person added
   *       by hand, a computed row they edited, and a year outside the window (the
   *       further-out years the register shipped with) all survive.
   *
   * Returns a count of what changed, so the job log and the screen can say.
   */
  async recompute(
    council: string,
    user: string | null,
    opts: { jurisdiction?: string; years?: number[]; reason?: string } = {},
  ): Promise<{ jurisdiction: StateCode; years: number[]; inserted: number; updated: number; removed: number; skipped: number; locked?: boolean }> {
    const state = toStateCode(opts.jurisdiction) ?? (await this.jurisdictionOf(council));
    const years = (opts.years?.length ? opts.years : yearWindow())
      .map(Number).filter((y) => Number.isInteger(y) && y >= 1900 && y <= 2200);
    if (!years.length) throw new BadRequestException('No valid years to generate.');

    return this.tenant.withUser(council, user, async (c) => {
      // One instance does this per tick. `pg_try_advisory_xact_lock` (try, not
      // wait) so the losers skip rather than queue up behind the winner; the lock
      // is released by the commit.
      const got = await c.query('SELECT pg_try_advisory_xact_lock($1) AS ok', [PublicHolidaysService.LOCK_KEY]);
      if (!got.rows[0]?.ok) {
        this.log.debug?.(`recompute for ${council} skipped — another instance holds the lock`);
        return { jurisdiction: state, years, inserted: 0, updated: 0, removed: 0, skipped: 0, locked: true };
      }

      // Announce the recompute to the latch trigger in migration 0202, so its own
      // UPDATEs are not mistaken for a person editing the row. Transaction scoped
      // (the `true`), exactly as tenant.withUser sets app.current_user_id.
      await c.query(`SELECT set_config('app.holiday_recompute', 'on', true)`);

      let inserted = 0, updated = 0, removed = 0, skipped = 0;

      for (const year of years) {
        const computed = holidaysFor(state, year);

        // (a) Rules a person has taken over for this year, in this state.
        const ownedByHand = new Set((await c.query<{ rule_code: string }>(
          `SELECT DISTINCT rule_code FROM property.public_holiday
            WHERE jurisdiction = $1 AND date_part('year', holiday_date) = $2
              AND rule_code IS NOT NULL AND manually_edited`, [state, year])).rows.map((r) => r.rule_code));

        const keepRules: string[] = [];
        const keepDates: string[] = [];
        for (const h of computed) {
          if (ownedByHand.has(h.ruleCode)) { skipped++; continue; }
          keepRules.push(h.ruleCode);
          keepDates.push(h.date);
          const r = await c.query<{ inserted: boolean }>(
            `INSERT INTO property.public_holiday
               (jurisdiction, holiday_date, name, holiday_kind, source, rule_code,
                starts_at_time, needs_confirmation, note, created_by, updated_by)
             VALUES ($1, $2, $3, $4, 'computed', $5, $6::time, $7, $8, $9, $9)
             ON CONFLICT (jurisdiction, holiday_date, rule_code) WHERE rule_code IS NOT NULL
             DO UPDATE SET name = EXCLUDED.name,
                           holiday_kind = EXCLUDED.holiday_kind,
                           starts_at_time = EXCLUDED.starts_at_time,
                           needs_confirmation = EXCLUDED.needs_confirmation,
                           note = EXCLUDED.note,
                           updated_by = EXCLUDED.updated_by
               WHERE property.public_holiday.source = 'computed'
                 AND NOT property.public_holiday.manually_edited
             RETURNING (xmax = 0) AS inserted`,
            [state, h.date, h.name, h.kind, h.ruleCode, h.startsAtTime ?? null,
             h.needsConfirmation ?? false, h.note ?? null, user]);
          if (r.rowCount) { if (r.rows[0].inserted) inserted++; else updated++; }
        }

        // (c) Anything this rule set no longer produces for this year — a rule we
        // have since corrected, or a jurisdiction the council has moved away
        // from. Only ever computed-and-untouched rows.
        const del = await c.query(
          `DELETE FROM property.public_holiday h
            WHERE h.jurisdiction = $1
              AND date_part('year', h.holiday_date) = $2
              AND h.source = 'computed'
              AND NOT h.manually_edited
              AND h.rule_code IS NOT NULL
              AND NOT EXISTS (
                    SELECT 1 FROM unnest($3::text[], $4::date[]) AS f(rule_code, holiday_date)
                     WHERE f.rule_code = h.rule_code AND f.holiday_date = h.holiday_date)`,
          [state, year, keepRules, keepDates]);
        removed += del.rowCount ?? 0;
      }

      this.log.log(`Public holidays recomputed for ${council} (${state}, ${years[0]}–${years[years.length - 1]}, ${opts.reason ?? 'manual'}): ${inserted} added, ${updated} refreshed, ${removed} removed, ${skipped} left alone because they were edited by hand.`);
      return { jurisdiction: state, years, inserted, updated, removed, skipped };
    });
  }

  // ===========================================================================
  //  MANUAL ADD / EDIT / SUPPRESS / DELETE
  // ===========================================================================
  /**
   * Add or change one holiday by hand. Always available — no computation, no
   * import and no configuration is required for a council to write down a day
   * their state proclaimed last Tuesday.
   *
   * Saving through here marks the row as edited by hand (via the trigger in
   * migration 0202), which is what takes it permanently out of the recompute's
   * reach.
   */
  async save(council: string, user: string | null, dto: any) {
    const name = String(dto?.name ?? '').trim();
    const date = String(dto?.holidayDate ?? '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new BadRequestException('A public holiday needs a date.');
    if (!name) throw new BadRequestException('A public holiday needs a name.');
    const state = toStateCode(dto?.jurisdiction) ?? (await this.jurisdictionOf(council));
    const kind = ['public', 'bank', 'part_day', 'regional'].includes(dto?.holidayKind) ? dto.holidayKind : 'public';
    const startsAt = kind === 'part_day' && /^\d{2}:\d{2}$/.test(dto?.startsAtTime ?? '') ? dto.startsAtTime : null;
    const region = String(dto?.region ?? '').trim() || null;
    const note = String(dto?.note ?? '').trim() || null;
    const observed = dto?.isObserved !== false;

    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        const r = await c.query(
          `UPDATE property.public_holiday
              SET holiday_date = $2, name = $3, jurisdiction = $4, holiday_kind = $5,
                  starts_at_time = $6::time, region = $7, note = $8, is_observed = $9,
                  updated_by = $10
            WHERE id = $1 RETURNING id`,
          [dto.id, date, name, state, kind, startsAt, region, note, observed, user]);
        if (!r.rowCount) throw new NotFoundException('That public holiday is no longer in the register.');
        return { id: dto.id, manuallyEdited: true };
      }
      const dup = await c.query(
        `SELECT 1 FROM property.public_holiday
          WHERE jurisdiction = $1 AND holiday_date = $2 AND lower(name) = lower($3)`,
        [state, date, name]);
      if (dup.rowCount) {
        throw new BadRequestException(`${STATE_NAMES[state]} already has a holiday called "${name}" on that date.`);
      }
      const r = await c.query<{ id: string }>(
        `INSERT INTO property.public_holiday
           (jurisdiction, holiday_date, name, holiday_kind, source, starts_at_time,
            region, note, is_observed, created_by, updated_by)
         VALUES ($1,$2,$3,$4,'manual',$5::time,$6,$7,$8,$9,$9) RETURNING id`,
        [state, date, name, kind, startsAt, region, note, observed, user]);
      return { id: r.rows[0].id, manuallyEdited: true };
    });
  }

  /**
   * Suppress or restore one holiday WITHOUT deleting it.
   *
   * Deleting a computed row would achieve nothing: the next recompute puts it
   * straight back, and the council would report the bug as "it keeps coming
   * back". Switching it off keeps the row, keeps the decision visible on the
   * register, and — because the trigger latches it — keeps the recompute off it
   * for good.
   */
  async setObserved(council: string, user: string | null, id: string, observed: boolean) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `UPDATE property.public_holiday SET is_observed = $2, updated_by = $3 WHERE id = $1
         RETURNING holiday_date::text AS "holidayDate", name`, [id, observed, user]);
      if (!r.rowCount) throw new NotFoundException('That public holiday is no longer in the register.');
      return { id, isObserved: observed, ...r.rows[0] };
    });
  }

  /** Remove a row outright — for a holiday somebody typed in by mistake. */
  async delete(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`DELETE FROM property.public_holiday WHERE id = $1`, [id]);
      if (!r.rowCount) throw new NotFoundException('That public holiday is no longer in the register.');
      return { deleted: true };
    });
  }

  /** Shared by the import service: one open transaction, marked as a recompute
   *  so the latch trigger does not treat its writes as hand edits. */
  async asRecompute<T>(council: string, user: string | null, fn: (c: PoolClient) => Promise<T>): Promise<T> {
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(`SELECT set_config('app.holiday_recompute', 'on', true)`);
      return fn(c);
    });
  }
}
