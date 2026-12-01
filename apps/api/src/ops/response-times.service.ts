import { BadRequestException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import * as os from 'os';
import { TenantService } from '../database/tenant.service';
import { MaintenanceService } from '../jobs/maintenance.service';
import { BUCKETS_MS, MetricsService } from '../common/metrics.service';

/* =============================================================================
 * RESPONSE TIMES, BY THE MONTH (WF-H4, BR-E10; migration 0339)
 *
 * Every request is timed already. This writes those timings into the
 * council's own database every maintenance tick, one row per route per hour,
 * and reads them back as a month: how many requests, how many failed, and the
 * 50th, 95th and 99th percentiles, against the 3 second target.
 *
 * The transactions a council asks about by name are listed in KEY with the
 * words a person would use. Every other route is in the report too, slowest
 * first, so nothing slow hides behind the list.
 *
 * A percentile comes from fixed buckets, so it is reported as "at or under"
 * the bucket's upper bound. That is the honest reading of a histogram, and it
 * errs on the slow side: a route reported at or under 1 second may well be
 * faster, never slower.
 * ========================================================================== */

export const TARGET_MS = 3000;
/** Reported for anything in the last, open-ended bucket: over 30 seconds. */
export const OVER = 30001;
export const KEY: Array<{ route: string; label: string; who: 'staff' | 'resident' }> = [
  { route: 'PortalController.venueCalendar', label: 'Resident portal: venue booking calendar', who: 'resident' },
  { route: 'PortalController.serviceRequests', label: 'Resident portal: my service requests', who: 'resident' },
  { route: 'SelfServiceController.summary', label: 'My Workspace: opening it', who: 'staff' },
  { route: 'SelfServiceController.timesheets', label: 'My Workspace: my timesheets', who: 'staff' },
  { route: 'SelfServiceController.saveEntry', label: 'My Workspace: entering time', who: 'staff' },
  { route: 'SelfServiceController.submitTimesheet', label: 'My Workspace: submitting a timesheet', who: 'staff' },
  { route: 'SelfServiceController.payslips', label: 'My Workspace: my payslips', who: 'staff' },
  { route: 'LeaveController.saveRequest', label: 'Leave: requesting leave', who: 'staff' },
  { route: 'LeaveController.decide', label: 'Leave: approving or declining', who: 'staff' },
  { route: 'ApprovalsController.inbox', label: 'Approvals: the inbox', who: 'staff' },
  { route: 'SrController.list', label: 'Service requests: the register', who: 'staff' },
  { route: 'SrController.get', label: 'Service requests: opening one', who: 'staff' },
  { route: 'SrController.save', label: 'Service requests: logging one', who: 'staff' },
  { route: 'CustomersController.search', label: 'Customers: search', who: 'staff' },
  { route: 'PropertiesController.list', label: 'Properties: the register', who: 'staff' },
  { route: 'RatesController.get', label: 'Rates: opening an assessment', who: 'staff' },
  { route: 'VenueController.calendar', label: 'Venues: the bookings calendar', who: 'staff' },
];

/** The percentile from cumulative bucket counts, as the bucket's upper bound. */
export function percentile(buckets: number[], p: number): number | null {
  const total = buckets.reduce((s, n) => s + n, 0);
  if (!total) return null;
  const want = Math.ceil(total * p);
  let run = 0;
  for (let i = 0; i < buckets.length; i++) {
    run += buckets[i];
    if (run >= want) return i < BUCKETS_MS.length ? BUCKETS_MS[i] : OVER;
  }
  return OVER;
}
/** Share of requests at or under the target, counted from whole buckets at or under it. */
function underTarget(buckets: number[]): number | null {
  const total = buckets.reduce((s, n) => s + n, 0);
  if (!total) return null;
  let under = 0;
  for (let i = 0; i < BUCKETS_MS.length && BUCKETS_MS[i] <= TARGET_MS; i++) under += buckets[i];
  return under / total;
}

@Injectable()
export class ResponseTimesService implements OnModuleInit {
  private readonly log = new Logger('ResponseTimes');
  private readonly host = `${os.hostname()}:${process.env.PORT || 3000}`;

  constructor(private readonly tenant: TenantService, private readonly maintenance: MaintenanceService, private readonly metrics: MetricsService) {}

  onModuleInit() {
    this.maintenance.onCouncilTick('response-times', async (council) => { await this.flush(council); });
  }

  /** Add what has been timed since the last tick into this hour's rows. */
  async flush(council: string): Promise<number> {
    const rows = this.metrics.takePending(council);
    if (!rows.length) return 0;
    try {
      await this.tenant.query(council,
        `INSERT INTO platform.response_time_hour (hour, host, route, count, errors, total_ms, max_ms, buckets)
         SELECT date_trunc('hour', now()), $1, x.route, x.count, x.errors, x.total_ms, x.max_ms, x.buckets
           FROM jsonb_to_recordset($2::jsonb) AS x(route text, count int, errors int, total_ms bigint, max_ms int, buckets int[])
         ON CONFLICT (hour, host, route) DO UPDATE SET
           count = response_time_hour.count + EXCLUDED.count,
           errors = response_time_hour.errors + EXCLUDED.errors,
           total_ms = response_time_hour.total_ms + EXCLUDED.total_ms,
           max_ms = GREATEST(response_time_hour.max_ms, EXCLUDED.max_ms),
           buckets = (SELECT array_agg(a + b ORDER BY i) FROM unnest(response_time_hour.buckets, EXCLUDED.buckets) WITH ORDINALITY AS u(a, b, i))`,
        [this.host, JSON.stringify(rows.map((r) => ({ route: r.route, count: r.count, errors: r.errors, total_ms: Math.round(r.totalMs), max_ms: Math.round(r.maxMs), buckets: r.buckets })))]);
      return rows.length;
    } catch (e: any) {
      this.metrics.restorePending(council, rows);
      this.log.warn(`Could not write response times for ${council}: ${e?.message || e}`);
      return 0;
    }
  }

  private monthRange(month?: string) {
    const m = month || new Date().toISOString().slice(0, 7);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) throw new BadRequestException('Month is written YYYY-MM.');
    const from = `${m}-01`;
    const d = new Date(`${from}T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + 1);
    return { month: m, from, to: d.toISOString().slice(0, 10) };
  }

  /** A month of response times: the named transactions, then every route. */
  async report(council: string, month?: string) {
    const r = this.monthRange(month);
    const rows = await this.tenant.query<any>(council,
      `SELECT route, sum(count)::bigint AS count, sum(errors)::bigint AS errors, sum(total_ms)::bigint AS total_ms, max(max_ms) AS max_ms,
              (SELECT array_agg(s ORDER BY i) FROM (SELECT i, sum(b) AS s FROM platform.response_time_hour h2,
                  unnest(h2.buckets) WITH ORDINALITY AS u(b, i)
                 WHERE h2.route = h.route AND h2.hour >= $1::date AND h2.hour < $2::date GROUP BY i) z) AS buckets
         FROM platform.response_time_hour h
        WHERE hour >= $1::date AND hour < $2::date
        GROUP BY route`, [r.from, r.to]);
    const shape = (x: any, label?: string, who?: string) => {
      const b = (x?.buckets || []).map(Number);
      const p95 = percentile(b, 0.95);
      return {
        route: x?.route, label: label || x?.route, who: who || null,
        count: Number(x?.count || 0), errors: Number(x?.errors || 0),
        avgMs: x && Number(x.count) ? Math.round(Number(x.total_ms) / Number(x.count)) : null,
        maxMs: x ? Number(x.max_ms) : null,
        p50: percentile(b, 0.5), p95, p99: percentile(b, 0.99),
        underTarget: underTarget(b),
        meetsTarget: p95 == null ? null : p95 <= TARGET_MS,
      };
    };
    const by = new Map(rows.map((x) => [x.route, x]));
    const key = KEY.map((k) => shape(by.get(k.route) || { route: k.route }, k.label, k.who));
    const all = rows.map((x) => shape(x)).sort((a, b) => (b.p95 ?? 0) - (a.p95 ?? 0) || b.count - a.count);
    const total = rows.reduce((s, x) => s + Number(x.count), 0);
    return {
      month: r.month, targetMs: TARGET_MS, buckets: BUCKETS_MS, requests: total,
      key, routes: all.slice(0, 200),
      slowRoutes: all.filter((x) => x.p95 != null && x.p95 > TARGET_MS && x.count >= 20).length,
    };
  }

  /** The months there is anything recorded for, newest first. */
  async months(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT to_char(date_trunc('month', hour), 'YYYY-MM') AS month, sum(count)::bigint AS requests
         FROM platform.response_time_hour GROUP BY 1 ORDER BY 1 DESC LIMIT 36`);
    return rows.map((x) => ({ month: x.month, requests: Number(x.requests) }));
  }

  /** The monthly report as a document to keep or send. */
  async reportText(council: string, month?: string) {
    const r = await this.report(council, month);
    const ms = (v: number | null) => (v == null ? 'no requests' : v >= OVER ? 'over 30 seconds' : v >= 1000 ? `at or under ${v / 1000} s` : `at or under ${v} ms`);
    const pct = (v: number | null) => (v == null ? '' : `${(v * 100).toFixed(1)}%`);
    const lines = [
      `Response times: ${r.month}`,
      '',
      `Target: the 95th percentile at or under ${TARGET_MS / 1000} seconds.`,
      `Requests measured: ${r.requests.toLocaleString('en-AU')}.`,
      `Routes over target (with 20 or more requests): ${r.slowRoutes}.`,
      'Percentiles are read from fixed timing buckets, so each is the upper bound of the bucket it falls in.',
      '',
      'Named transactions',
      ...r.key.map((k) => `  ${k.label}: ${k.count.toLocaleString('en-AU')} requests; 95th percentile ${ms(k.p95)}; ${pct(k.underTarget)} within 3 s${k.meetsTarget === false ? '; OVER TARGET' : ''}`),
      '',
      'Slowest routes',
      ...r.routes.slice(0, 25).map((x) => `  ${x.route}: ${x.count.toLocaleString('en-AU')} requests; 95th percentile ${ms(x.p95)}; slowest ${x.maxMs} ms`),
    ];
    return { name: `LGERP response times ${r.month}.txt`, body: lines.join('\r\n') + '\r\n' };
  }
}
