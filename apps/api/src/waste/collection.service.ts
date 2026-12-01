import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

/* =============================================================================
 * WHICH BIN GOES OUT, AND WHEN.
 *
 * The one question this module exists to answer, and the one LGERP could not
 * answer at all until now: the whole of the kerbside data was a free-text word
 * on the property saying "Tuesday".
 *
 * ============================ WHY IT IS COMPUTED =============================
 *
 * Collections are GENERATED from a rule, not stored as rows.
 *
 * The alternative - a row per property per bin per collection - is forty
 * thousand properties times three bins times fifty-two weeks, which is six
 * million rows a year that all have to be regenerated the moment a contractor
 * re-phases a round. Councils that build it that way discover the problem in
 * December, when Christmas moves everything and the regeneration takes out the
 * calendar for a fortnight.
 *
 * A zone's weekday, a cycle anchor and two integers per bin generate the same
 * answer in a millisecond, and re-phasing a round is one UPDATE.
 *
 * What IS stored is the exceptions: `waste_collection_change`. See below.
 *
 * ========================== THE ORDER OF AUTHORITY ===========================
 *
 * Three things decide a date, and they are applied in this order, each
 * overriding the last:
 *
 *   1. THE RULE. The zone's day, the bin's frequency and offset, counted from
 *      the zone's anchor.
 *   2. THE HOLIDAY RULE, where the council has chosen one. A convenience: it
 *      does what the council's published arrangement usually says.
 *   3. THE PUBLISHED CHANGE. `waste_collection_change`, which always wins,
 *      including over the holiday rule.
 *
 * Three is above two on purpose, and it is the part worth not getting wrong. A
 * council publishes a Christmas calendar in November, on a fridge magnet and in
 * a letterbox drop. If the arithmetic disagrees with the fridge magnet, the
 * fridge magnet is right, because that is the one the resident is looking at.
 * ===========================================================================*/

type Row = Record<string, any>;

/** One collection, as a resident reads it. */
export type Collection = {
  date: string;              // ISO date, the day the bin actually goes out
  binTypeId: string;
  code: string;
  name: string;              // "Green lid food and garden organics"
  shortName: string;         // "FOGO"
  lidColour: string;
  lidColourName: string;
  goesIn: string | null;
  keepOut: string | null;
  /** Set only where this differs from the ordinary rule. Both fields together,
   *  because "moved" and "moved from Tuesday because of Anzac Day" are
   *  different messages and only the second one stops a phone call. */
  movedFrom?: string | null;
  changeReason?: string | null;
};

/** What a property gets, and what it is next. */
export type PropertyCollections = {
  propertyId: string;
  address: string | null;
  zone: { id: string; code: string; name: string; weekday: number } | null;
  serviceType: { id: string; code: string; name: string } | null;
  /** The next collection for each bin, soonest first. The answer to "which bin
   *  goes out" in one field, so a screen does not have to reduce a list. */
  next: Collection[];
  /** Everything in the window asked for, in date order. */
  collections: Collection[];
  /** Said out loud rather than returned as an empty list, because "this
   *  property has no kerbside service recorded" and "nothing is collected in
   *  the next fortnight" look identical to a screen and mean opposite things. */
  unserviced: boolean;
  /** Build 36: each bin's day and how often, with its next date, as a council's
   *  own bin day table reads (Rubbish, Wednesday, weekly, next Wednesday 25 November). */
  schedule?: Array<{ binTypeId: string; name: string; shortName: string | null; lidColour: string | null; lidColourName: string | null;
    weekday: number; weekdayName: string; frequencyWeeks: number; weekOffset: number; frequency: string; next: string | null }>;
  /** Build 36: the property's scheduled kerbside clean-up dates, from the start of this year. */
  cleanupDates?: string[];
};
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export function frequencyWords(weeks: number, offset: number): string {
  if (weeks === 1) return 'Weekly';
  if (weeks === 2) return `Fortnightly (week ${offset === 0 ? 'A' : 'B'})`;
  return `Every ${weeks} weeks`;
}

const DAY_MS = 86_400_000;

/** A Date at UTC midnight for an ISO date, so no arithmetic here can be moved
 *  by a timezone. Collection days are calendar days, not instants. */
function d(iso: string | Date): Date {
  if (iso instanceof Date) return new Date(Date.UTC(iso.getUTCFullYear(), iso.getUTCMonth(), iso.getUTCDate()));
  return new Date(`${String(iso).slice(0, 10)}T00:00:00Z`);
}
function iso(x: Date): string { return x.toISOString().slice(0, 10); }

/**
 * TODAY, ON THE COUNCIL'S CALENDAR RATHER THAN ON UTC's.
 *
 * `d(new Date())` reads getUTCFullYear/Month/Date, so it answers with the UTC
 * calendar date whatever the server's timezone is. In Sydney that is YESTERDAY
 * between local midnight and 10 or 11am, depending on daylight saving.
 *
 * Every "is this collection still to come" test in this file is `date < today`,
 * so for those ten hours a collection that happened yesterday still passed, and
 * came back as the resident's NEXT one. The resident app then compares it against
 * the phone's local midnight, gets minus one day, falls through every "tomorrow /
 * in N days" branch and prints a bare past date with no highlight.
 *
 * Which means the app was at its most wrong at exactly the moment it is most
 * used: the morning after collection, when somebody opens it to ask "did I miss
 * it?" and is shown the bin that has already gone out.
 *
 * The venue module pins a timezone for the same class of question and says why.
 * This module is the one that did not. `en-CA` because it formats as YYYY-MM-DD,
 * which is the shape every comparison in this file is written against.
 */
const COUNCIL_TZ = process.env.COUNCIL_TZ || process.env.VENUE_TZ || 'Australia/Sydney';
function todayLocal(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: COUNCIL_TZ }).format(new Date());
  } catch {
    // An unknown timezone name must not take the bin calendar down with it.
    return new Date().toISOString().slice(0, 10);
  }
}
function addDays(x: Date, n: number): Date { return new Date(x.getTime() + n * DAY_MS); }

/** The Monday of the week containing `x`, as the week this arithmetic counts
 *  in. Monday rather than Sunday because a council's "collections run a day
 *  later for the rest of this week" means the working week. */
function weekStart(x: Date): Date {
  const dow = x.getUTCDay();             // 0 = Sunday
  const back = dow === 0 ? 6 : dow - 1;  // Monday = 0 back
  return addDays(x, -back);
}

@Injectable()
export class CollectionService {
  constructor(private readonly tenant: TenantService) {}

  /* =========================================================================
   * THE ENGINE
   * ======================================================================= */

  /**
   * Every collection for one property between two dates.
   *
   * `from` and `to` are inclusive calendar dates. The window is bounded by the
   * council's `calendar_months_ahead` setting rather than by whatever the
   * caller asked for, because this becomes a public endpoint and "give me the
   * year 2140" is otherwise a free denial of service against a generator.
   */
  async forProperty(council: string, propertyId: string, fromIso?: string, toIso?: string): Promise<PropertyCollections> {
    const [p] = await this.tenant.query<any>(council, `
      SELECT p.id, p.formatted_address AS address,
             z.id AS "zoneId", z.code AS "zoneCode", z.name AS "zoneName",
             z.weekday, z.cycle_anchor_date AS "anchor",
             st.id AS "serviceId", st.code AS "serviceCode", st.name AS "serviceName"
        FROM property.property p
        LEFT JOIN property.waste_property_service ps ON ps.property_id = p.id
        LEFT JOIN property.waste_zone z ON z.id = ps.zone_id AND z.is_active
        LEFT JOIN property.waste_service_type st ON st.id = ps.service_type_id AND st.is_active
       WHERE p.id = $1`, [propertyId]);
    if (!p) throw new NotFoundException('Property not found');
    const cleanupDates = (await this.tenant.query<any>(council,
      `SELECT to_char(cleanup_date, 'YYYY-MM-DD') AS d FROM property.waste_cleanup_date
        WHERE property_id = $1 AND cleanup_date >= date_trunc('year', current_date) ORDER BY cleanup_date`, [propertyId]).catch(() => [] as any[])).map((r: any) => r.d);

    const bare: PropertyCollections = {
      propertyId, address: p.address ?? null, zone: null, serviceType: null,
      next: [], collections: [], unserviced: true, schedule: [], cleanupDates,
    };
    if (!p.zoneId || !p.serviceId) return bare;

    const window = await this.window(council, fromIso, toIso);
    const bins = await this.tenant.query<any>(council, `
      SELECT sb.frequency_weeks AS "frequencyWeeks", sb.week_offset AS "weekOffset", sb.weekday AS "binWeekday",
             b.id AS "binTypeId", b.code, b.name, b.short_name AS "shortName",
             b.lid_colour AS "lidColour", b.lid_colour_name AS "lidColourName",
             b.goes_in AS "goesIn", b.keep_out AS "keepOut"
        FROM property.waste_service_bin sb
        JOIN property.waste_bin_type b ON b.id = sb.bin_type_id AND b.is_active
       WHERE sb.service_type_id = $1
       ORDER BY sb.sort_order, b.sort_order`, [p.serviceId]);

    const out: Collection[] = bins.length
      ? await this.generate(council, p, bins, window.from, window.to)
      : [];

    /* The next one per bin, taken from the generated list rather than computed
       a second way. Two code paths that both answer "when is the next FOGO" is
       two answers waiting to disagree. */
    const today = todayLocal();
    const seen = new Set<string>();
    const next: Collection[] = [];
    for (const c of out) {
      if (c.date < today || seen.has(c.binTypeId)) continue;
      seen.add(c.binTypeId); next.push(c);
    }

    return {
      propertyId, address: p.address ?? null,
      zone: { id: p.zoneId, code: p.zoneCode, name: p.zoneName, weekday: Number(p.weekday) },
      serviceType: { id: p.serviceId, code: p.serviceCode, name: p.serviceName },
      next, collections: out, cleanupDates,
      schedule: bins.map((b: any) => {
        const wd = b.binWeekday == null ? Number(p.weekday) : Number(b.binWeekday);
        return { binTypeId: b.binTypeId, name: b.name, shortName: b.shortName ?? null, lidColour: b.lidColour ?? null, lidColourName: b.lidColourName ?? null,
          weekday: wd, weekdayName: WEEKDAYS[wd] || '', frequencyWeeks: Number(b.frequencyWeeks), weekOffset: Number(b.weekOffset),
          frequency: frequencyWords(Number(b.frequencyWeeks), Number(b.weekOffset)), next: next.find((n) => n.binTypeId === b.binTypeId)?.date ?? null };
      }),
      /* A property WITH a zone and a service whose service has no bins on it is
         a configuration mistake, not an unserviced property, and the two must
         not read the same. */
      unserviced: false,
    };
  }

  /** The same, for a zone rather than a property: what the round does. Used by
   *  the staff calendar and by the change screen, which needs to show an
   *  officer which dates they are about to move. */
  async forZone(council: string, zoneId: string, fromIso?: string, toIso?: string): Promise<Row> {
    const [z] = await this.tenant.query<any>(council,
      `SELECT id AS "zoneId", code AS "zoneCode", name AS "zoneName", weekday, cycle_anchor_date AS "anchor"
         FROM property.waste_zone WHERE id = $1`, [zoneId]);
    if (!z) throw new NotFoundException('Collection zone not found');
    const window = await this.window(council, fromIso, toIso);
    /* Every bin on every service type in use in this zone, de-duplicated: two
       service types that both include the red bin produce one red line, because
       a round is a round. */
    const bins = await this.tenant.query<any>(council, `
      SELECT DISTINCT ON (b.id, sb.frequency_weeks, sb.week_offset, sb.weekday)
             sb.frequency_weeks AS "frequencyWeeks", sb.week_offset AS "weekOffset", sb.weekday AS "binWeekday",
             b.id AS "binTypeId", b.code, b.name, b.short_name AS "shortName",
             b.lid_colour AS "lidColour", b.lid_colour_name AS "lidColourName",
             b.goes_in AS "goesIn", b.keep_out AS "keepOut", b.sort_order
        FROM property.waste_property_service ps
        JOIN property.waste_service_bin sb ON sb.service_type_id = ps.service_type_id
        JOIN property.waste_bin_type b ON b.id = sb.bin_type_id AND b.is_active
       WHERE ps.zone_id = $1
       ORDER BY b.id, sb.frequency_weeks, sb.week_offset, sb.weekday, b.sort_order`, [zoneId]);
    const collections = bins.length ? await this.generate(council, z, bins, window.from, window.to) : [];
    return { zone: { id: z.zoneId, code: z.zoneCode, name: z.zoneName, weekday: Number(z.weekday) }, collections };
  }

  /**
   * The arithmetic, then the holiday rule, then the published changes.
   *
   * `z` supplies weekday and anchor; `bins` supply frequency, offset and an
   * optional weekday of their own.
   */
  private async generate(council: string, z: Row, bins: Row[], from: Date, to: Date): Promise<Collection[]> {
    const anchorWeek = weekStart(d(z.anchor));
    const [holidays, changes] = await Promise.all([
      this.holidays(council, from, to),
      this.changes(council, z.zoneId, from, to),
    ]);
    const settings = await this.settings(council);

    const out: Collection[] = [];
    for (const b of bins) {
      const weekday = b.binWeekday == null ? Number(z.weekday) : Number(b.binWeekday);
      const freq = Math.max(1, Number(b.frequencyWeeks) || 1);
      const offset = Number(b.weekOffset) || 0;

      /* Walk weeks, not days. Start from the Monday of the week containing
         `from`, minus one week, so a collection late in the previous week that
         a change has MOVED INTO the window is still found. */
      let w = addDays(weekStart(from), -7);
      const stop = addDays(to, 7);
      while (w <= stop) {
        const weeksSinceAnchor = Math.round((w.getTime() - anchorWeek.getTime()) / (7 * DAY_MS));
        /* `% freq` in JavaScript keeps the sign of the dividend, so a date
           BEFORE the anchor gives a negative remainder and every past week
           misses. `+ freq` before the second modulo is what makes the calendar
           work backwards as well as forwards - which it must, because a
           resident opening last month in the month view is the ordinary case. */
        if (((weeksSinceAnchor % freq) + freq) % freq === offset) {
          // Monday of that week is `w`; weekday 0 = Sunday sits at the END.
          const dayIndex = weekday === 0 ? 6 : weekday - 1;
          const base = addDays(w, dayIndex);
          const moved = this.apply(base, b.binTypeId, holidays, changes, settings.holidayRule);
          if (moved.date && moved.date >= from && moved.date <= to) {
            out.push({
              date: iso(moved.date),
              binTypeId: b.binTypeId, code: b.code, name: b.name, shortName: b.shortName,
              lidColour: b.lidColour, lidColourName: b.lidColourName,
              goesIn: b.goesIn ?? null, keepOut: b.keepOut ?? null,
              movedFrom: moved.movedFrom, changeReason: moved.reason,
            });
          }
        }
        w = addDays(w, 7);
      }
    }
    out.sort((a, x) => (a.date === x.date ? a.shortName.localeCompare(x.shortName) : a.date.localeCompare(x.date)));
    return out;
  }

  /**
   * One base date, put through the holiday rule and then the published changes.
   *
   * Returns `date: null` where the collection does not happen at all, which is
   * a real outcome a council publishes at Christmas and is not the same as a
   * collection that moved.
   */
  private apply(
    base: Date, binTypeId: string,
    holidays: Set<string>, changes: Map<string, Row>, rule: string,
  ): { date: Date | null; movedFrom: string | null; reason: string | null } {
    let date = base;
    let movedFrom: string | null = null;
    let reason: string | null = null;

    /* ---- 2. the holiday rule ---- */
    if (rule !== 'none') {
      if (holidays.has(iso(base))) {
        date = addDays(base, 1);
        movedFrom = iso(base);
        reason = 'Public holiday';
      } else if (rule === 'shift_week') {
        /* "Collections run one day later for the rest of the week." Look back
           through THIS week only: a holiday on Monday moves Thursday, a holiday
           last Friday does not. */
        const mon = weekStart(base);
        for (let x = mon; x < base; x = addDays(x, 1)) {
          if (holidays.has(iso(x))) { date = addDays(base, 1); movedFrom = iso(base); reason = 'Public holiday earlier this week'; break; }
        }
      }
    }

    /* ---- 3. the published change, which always wins ----
       Keyed on the ORIGINAL date, because that is the date an officer is
       looking at when they publish the change and the date on the calendar the
       resident already has. */
    const key = (b: string | null) => `${iso(base)}|${b ?? ''}`;
    const change = changes.get(key(binTypeId)) ?? changes.get(key(null));
    if (change) {
      if (!change.to_date) return { date: null, movedFrom: iso(base), reason: change.reason };
      date = d(change.to_date);
      movedFrom = iso(base);
      reason = change.reason;
    }
    /* A change that lands a collection back on its own day is not a change. */
    if (movedFrom && iso(date) === movedFrom) { movedFrom = null; reason = null; }
    return { date, movedFrom, reason };
  }

  /* =========================================================================
   * THE INPUTS
   * ======================================================================= */

  private async holidays(council: string, from: Date, to: Date): Promise<Set<string>> {
    const s = await this.settings(council);
    if (s.holidayRule === 'none') return new Set();
    try {
      const rows = await this.tenant.query<any>(council, `
        SELECT holiday_date FROM property.public_holiday
         WHERE is_observed AND jurisdiction = $3
           AND holiday_date BETWEEN $1 AND $2`,
        [iso(addDays(from, -7)), iso(addDays(to, 7)), s.holidayJurisdiction]);
      return new Set(rows.map((r: Row) => iso(d(r.holiday_date))));
    } catch {
      /* The holiday table arrives in migration 0160 and the sync is optional.
         A council that has not loaded holidays gets its ordinary calendar, not
         an error: an unshifted bin day is wrong by one day at Easter, and a
         500 is wrong every day. */
      return new Set();
    }
  }

  /** Published changes, keyed `fromDate|binTypeId` with `fromDate|` for a
   *  change that covers every bin. */
  private async changes(council: string, zoneId: string, from: Date, to: Date): Promise<Map<string, Row>> {
    const rows = await this.tenant.query<any>(council, `
      SELECT from_date, to_date, bin_type_id, reason
        FROM property.waste_collection_change
       WHERE (zone_id = $1 OR zone_id IS NULL)
         AND from_date BETWEEN $2 AND $3
       /* A change scoped to THIS zone beats one scoped to every zone, and a
          change scoped to one bin beats one scoped to every bin. Ordering
          least-specific first and letting the Map overwrite is what makes the
          more specific row the one that survives. */
       ORDER BY (zone_id IS NULL) DESC, (bin_type_id IS NULL) DESC`,
      [zoneId, iso(addDays(from, -14)), iso(addDays(to, 14))]);
    const m = new Map<string, Row>();
    for (const r of rows) m.set(`${iso(d(r.from_date))}|${r.bin_type_id ?? ''}`, r);
    return m;
  }

  /* ========================================================================
   * THE COUNCIL'S WASTE SETTINGS, READ ONCE PER BURST RATHER THAN TWENTY TIMES.
   *
   * One row, one council, changed by an administrator perhaps twice a year - and
   * it was re-read on every call. `forProperty` reaches it four times (the
   * window, the holiday rule, the jurisdiction, the months ahead), and the
   * resident home screen calls `forProperty` once per property. So the most
   * visited screen in the product, for a population of a hundred thousand, made
   * up to twenty of these round trips per page view for a value that had not
   * changed since the council was set up.
   *
   * IN-FLIGHT DEDUPLICATION, NOT A TIME-BASED CACHE, and the difference matters.
   * A thirty second cache collapsed the twenty reads and also made a change made
   * by any other means - a direct database edit, a second app instance, a
   * restore - invisible for thirty seconds. That showed up immediately as a test
   * failing over a holiday rule it had just written, and a holiday rule that
   * takes effect "in a bit" on a screen an officer is watching is exactly the
   * kind of behaviour this product spends its comments arguing against.
   *
   * Sharing the promise while it is IN FLIGHT collapses the burst - which is
   * where all twenty of those reads are - and holds nothing at all once it
   * resolves. There is no staleness window, because there is no cache.
   * ====================================================================== */
  private settingsInFlight = new Map<string, Promise<{ holidayRule: string; holidayJurisdiction: string; monthsAhead: number }>>();

  private async settings(council: string): Promise<{ holidayRule: string; holidayJurisdiction: string; monthsAhead: number }> {
    const sharing = this.settingsInFlight.get(council);
    if (sharing) return sharing;
    const run = (async () => {
      try {
        const [s] = await this.tenant.query<any>(council,
          `SELECT holiday_rule AS "holidayRule", holiday_jurisdiction AS "holidayJurisdiction",
                  calendar_months_ahead AS "monthsAhead"
             FROM property.waste_settings WHERE id = 1`);
        return {
          holidayRule: s?.holidayRule || 'none',
          holidayJurisdiction: s?.holidayJurisdiction || 'NSW',
          monthsAhead: Number(s?.monthsAhead) || 14,
        };
      } catch {
        return { holidayRule: 'none', holidayJurisdiction: 'NSW', monthsAhead: 14 };
      }
    })();
    this.settingsInFlight.set(council, run);
    try { return await run; } finally { this.settingsInFlight.delete(council); }
  }

  /**
   * The window actually generated, which is not necessarily the one asked for.
   *
   * Bounded ahead by the council's setting and behind by twelve months. A
   * generator with an unbounded range is a denial of service on an endpoint
   * that is going to be public, and it is cheaper to say no here than to
   * discover it later.
   */
  private async window(council: string, fromIso?: string, toIso?: string): Promise<{ from: Date; to: Date }> {
    const s = await this.settings(council);
    // The council's calendar day, not UTC's - see todayLocal().
    const today = d(todayLocal());
    const from = fromIso ? d(fromIso) : addDays(today, -7);
    let to = toIso ? d(toIso) : addDays(today, 28);
    if (isNaN(from.getTime()) || isNaN(to.getTime())) throw new BadRequestException('Give the dates as YYYY-MM-DD.');
    if (to < from) throw new BadRequestException('The end of the range is before the start of it.');
    const floor = addDays(today, -366);
    const ceiling = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + s.monthsAhead, today.getUTCDate()));
    if (to > ceiling) to = ceiling;
    return { from: from < floor ? floor : from, to };
  }
}
