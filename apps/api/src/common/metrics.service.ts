import { Injectable } from '@nestjs/common';

/**
 * In-process metrics, exposed at `/metrics` in Prometheus text format.
 *
 * You cannot tune what you cannot see, and the first question in every capacity
 * incident is the same: which endpoint got slow, and was it the database or us?
 * That needs per-route p95/p99 and database pool saturation, and needs them
 * without adding a metrics library to a package that installs offline.
 *
 * Latency is kept as fixed histogram buckets rather than raw samples: bounded
 * memory regardless of traffic, and the bucket boundaries are the ones that
 * matter for an interactive system (is it under 100ms, under a second, or bad).
 * Route labels come from the Nest handler name, never the URL, so a path
 * containing an id cannot explode the label cardinality.
 */
export const BUCKETS_MS = [5, 10, 25, 50, 100, 250, 500, 1_000, 2_500, 5_000, 10_000, 30_000];

/** One route's timings for one council since the last time they were written down. */
export type PendingTiming = { route: string; count: number; errors: number; totalMs: number; maxMs: number; buckets: number[] };

type RouteStat = {
  count: number;
  errors: number;
  totalMs: number;
  maxMs: number;
  buckets: number[];      // cumulative counts are computed at render time
};

@Injectable()
export class MetricsService {
  private readonly routes = new Map<string, RouteStat>();
  private readonly counters = new Map<string, number>();
  private readonly startedAt = Date.now();

  /** Cap the number of distinct route labels so a bug cannot grow this forever. */
  private static readonly MAX_ROUTES = 500;

  /* Per council, since the last flush: what ops/response-times.service.ts writes
     into each council's own database every few minutes, so response times can
     be reported by the month (BR-E10, WF-H4) and survive a restart. Kept apart
     from `routes` above because that one is process-wide and never reset. */
  private readonly pending = new Map<string, Map<string, PendingTiming>>();

  observeFor(council: string, route: string, ms: number, isError: boolean): void {
    const key = String(council || '').toUpperCase();
    if (!key) return;
    let m = this.pending.get(key);
    if (!m) { if (this.pending.size >= 50) return; m = new Map(); this.pending.set(key, m); }
    let t = m.get(route);
    if (!t) { if (m.size >= MetricsService.MAX_ROUTES) return; t = { route, count: 0, errors: 0, totalMs: 0, maxMs: 0, buckets: new Array(BUCKETS_MS.length + 1).fill(0) }; m.set(route, t); }
    t.count++; if (isError) t.errors++; t.totalMs += ms; if (ms > t.maxMs) t.maxMs = ms;
    let i = 0; while (i < BUCKETS_MS.length && ms > BUCKETS_MS[i]) i++;
    t.buckets[i]++;
  }

  /** Hand over and forget one council's pending timings. */
  takePending(council: string): PendingTiming[] {
    const key = String(council || '').toUpperCase();
    const m = this.pending.get(key);
    if (!m) return [];
    this.pending.delete(key);
    return [...m.values()];
  }

  /** Put timings back after a failed write, so a database hiccup loses nothing. */
  restorePending(council: string, rows: PendingTiming[]): void {
    const key = String(council || '').toUpperCase();
    let m = this.pending.get(key);
    if (!m) { m = new Map(); this.pending.set(key, m); }
    for (const r of rows) {
      const t = m.get(r.route);
      if (!t) { m.set(r.route, { ...r, buckets: [...r.buckets] }); continue; }
      t.count += r.count; t.errors += r.errors; t.totalMs += r.totalMs; t.maxMs = Math.max(t.maxMs, r.maxMs);
      for (let i = 0; i < t.buckets.length; i++) t.buckets[i] += r.buckets[i] || 0;
    }
  }

  observe(route: string, ms: number, isError: boolean): void {
    let s = this.routes.get(route);
    if (!s) {
      if (this.routes.size >= MetricsService.MAX_ROUTES) return;
      s = { count: 0, errors: 0, totalMs: 0, maxMs: 0, buckets: new Array(BUCKETS_MS.length + 1).fill(0) };
      this.routes.set(route, s);
    }
    s.count++;
    if (isError) s.errors++;
    s.totalMs += ms;
    if (ms > s.maxMs) s.maxMs = ms;
    let i = 0;
    while (i < BUCKETS_MS.length && ms > BUCKETS_MS[i]) i++;
    s.buckets[i]++;
  }

  increment(name: string, by = 1): void {
    this.counters.set(name, (this.counters.get(name) ?? 0) + by);
  }

  /**
   * Prometheus exposition format. Extra series (pool saturation, queue depth,
   * breaker state) are passed in by the controller rather than pushed here, so
   * this class stays a plain accumulator with no dependencies of its own.
   */
  render(extra: Array<{ name: string; help: string; type: string; samples: Array<{ labels?: Record<string, string>; value: number }> }> = []): string {
    const out: string[] = [];
    const esc = (v: string) => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ');
    const labels = (l?: Record<string, string>) =>
      l && Object.keys(l).length ? `{${Object.entries(l).map(([k, v]) => `${k}="${esc(v)}"`).join(',')}}` : '';

    out.push('# HELP lgerp_uptime_seconds Seconds since this API instance started.');
    out.push('# TYPE lgerp_uptime_seconds gauge');
    out.push(`lgerp_uptime_seconds ${Math.round((Date.now() - this.startedAt) / 1000)}`);

    out.push('# HELP lgerp_http_requests_total Requests handled, by route.');
    out.push('# TYPE lgerp_http_requests_total counter');
    for (const [route, s] of this.routes) out.push(`lgerp_http_requests_total{route="${esc(route)}"} ${s.count}`);

    out.push('# HELP lgerp_http_errors_total Requests that returned an error status, by route.');
    out.push('# TYPE lgerp_http_errors_total counter');
    for (const [route, s] of this.routes) out.push(`lgerp_http_errors_total{route="${esc(route)}"} ${s.errors}`);

    out.push('# HELP lgerp_http_duration_ms Request duration in milliseconds, by route.');
    out.push('# TYPE lgerp_http_duration_ms histogram');
    for (const [route, s] of this.routes) {
      let cumulative = 0;
      for (let i = 0; i < BUCKETS_MS.length; i++) {
        cumulative += s.buckets[i];
        out.push(`lgerp_http_duration_ms_bucket{route="${esc(route)}",le="${BUCKETS_MS[i]}"} ${cumulative}`);
      }
      cumulative += s.buckets[BUCKETS_MS.length];
      out.push(`lgerp_http_duration_ms_bucket{route="${esc(route)}",le="+Inf"} ${cumulative}`);
      out.push(`lgerp_http_duration_ms_sum{route="${esc(route)}"} ${Math.round(s.totalMs)}`);
      out.push(`lgerp_http_duration_ms_count{route="${esc(route)}"} ${s.count}`);
    }

    for (const [name, value] of this.counters) {
      out.push(`# TYPE lgerp_${name} counter`);
      out.push(`lgerp_${name} ${value}`);
    }

    for (const block of extra) {
      out.push(`# HELP ${block.name} ${esc(block.help)}`);
      out.push(`# TYPE ${block.name} ${block.type}`);
      for (const s of block.samples) out.push(`${block.name}${labels(s.labels)} ${s.value}`);
    }

    return out.join('\n') + '\n';
  }

  /** Compact JSON view, for humans and for the test suite. */
  summary() {
    const routes = [...this.routes.entries()]
      .map(([route, s]) => ({ route, count: s.count, errors: s.errors, avgMs: Math.round(s.totalMs / Math.max(1, s.count)), maxMs: Math.round(s.maxMs) }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 50);
    return {
      uptimeSeconds: Math.round((Date.now() - this.startedAt) / 1000),
      counters: Object.fromEntries(this.counters),
      routes,
    };
  }
}
