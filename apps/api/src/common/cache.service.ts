import { Injectable, Logger } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { TtlCache } from './ttl-cache';

/**
 * Shared read-through cache for the small, hot, rarely-changing reads that every
 * request pays for — grid/entity metadata, role permissions, AI intake config,
 * council settings. At 400 concurrent staff these are the queries the database
 * spends most of its time answering, and none of them change more than a few
 * times a day.
 *
 * Three properties matter, and none of them need Redis:
 *
 *  1. **Bounded and per-process.** Each namespace is a TtlCache with a size cap.
 *  2. **Single-flight.** Concurrent misses for the same key share one loader call,
 *     so a cold cache under load produces ONE database query, not four hundred.
 *  3. **Cross-instance invalidation without a message bus.** `platform.cache_signal`
 *     holds a generation number per namespace. Writers call `bump()`, which both
 *     drops the local copy immediately and increments the row. Every instance
 *     re-reads the signals periodically (MaintenanceService drives this) and drops
 *     any namespace whose generation moved. Propagation is therefore bounded by
 *     the poll interval, and the fallback is always "serve a slightly stale value
 *     for a few seconds", never "serve another tenant's value".
 *
 * Keys are ALWAYS council-scoped. Nothing that varies per end-user or per record
 * belongs in here — see the note on `wrap`.
 */
@Injectable()
export class CacheService {
  private readonly log = new Logger('CacheService');

  /** council -> namespace -> cache */
  private readonly stores = new Map<string, Map<string, TtlCache<any>>>();
  /** council -> namespace -> last-seen generation */
  private readonly generations = new Map<string, Map<string, string>>();
  /** in-flight loaders, so a stampede collapses to one query */
  private readonly inflight = new Map<string, Promise<any>>();
  /** councils we have cached anything for — the set the signal poll refreshes */
  private readonly seen = new Set<string>();

  constructor(private readonly tenant: TenantService) {}

  private store(council: string, ns: string): TtlCache<any> {
    const c = council.toUpperCase();
    let byNs = this.stores.get(c);
    if (!byNs) { byNs = new Map(); this.stores.set(c, byNs); this.seen.add(c); }
    let cache = byNs.get(ns);
    if (!cache) { cache = new TtlCache<any>(2_000); byNs.set(ns, cache); }
    return cache;
  }

  /**
   * Read through the cache. `loader` is called only on a miss, and only once even
   * if many requests miss at the same moment.
   *
   * IMPORTANT — what may be cached here: values that depend only on the council
   * and the key, never on who is asking. Caching anything scoped to a resident
   * (their requests, their properties, their account) would be a privacy defect,
   * because a cache hit would serve one resident's data for another's key if the
   * key were ever wrong. Resident data is fetched per request with its
   * `customer_id` predicate in SQL, and that is deliberate.
   */
  async wrap<T>(council: string, ns: string, key: string, ttlMs: number, loader: () => Promise<T>): Promise<T> {
    if (ttlMs <= 0) return loader();                       // caching disabled for this namespace
    const cache = this.store(council, ns);
    const hit = cache.get(key) as T | undefined;
    if (hit !== undefined) return hit;

    const flightKey = `${council.toUpperCase()}|${ns}|${key}`;
    const existing = this.inflight.get(flightKey);
    if (existing) return existing as Promise<T>;

    const p = (async () => {
      try {
        const value = await loader();
        // `undefined` is the miss sentinel, so never store it; null is fine.
        if (value !== undefined) cache.set(key, value, ttlMs);
        return value;
      } finally {
        this.inflight.delete(flightKey);
      }
    })();
    this.inflight.set(flightKey, p);
    return p;
  }

  /** Drop a namespace locally AND tell the other instances to do the same. */
  async bump(council: string, ns: string): Promise<void> {
    this.invalidateLocal(council, ns);
    try {
      await this.tenant.query(council,
        `INSERT INTO platform.cache_signal (namespace, generation, bumped_at)
              VALUES ($1, 1, now())
         ON CONFLICT (namespace) DO UPDATE SET generation = platform.cache_signal.generation + 1, bumped_at = now()`,
        [ns]);
    } catch (e: any) {
      // A failed signal must never fail the write that triggered it. The local
      // copy is already gone; other instances fall back to their TTL.
      this.log.warn(`cache signal bump failed for ${ns}: ${e.message}`);
    }
  }

  /** Drop a namespace in THIS process only. */
  invalidateLocal(council: string, ns: string): void {
    this.stores.get(council.toUpperCase())?.get(ns)?.clear();
  }

  /** Drop one key in this process only. */
  invalidateKeyLocal(council: string, ns: string, key: string): void {
    this.stores.get(council.toUpperCase())?.get(ns)?.delete(key);
  }

  /**
   * Re-read the generation signals for every council this process has cached
   * anything for, and clear any namespace another instance has bumped. Cheap:
   * one small indexed read per council, on the maintenance interval.
   */
  async refreshSignals(): Promise<void> {
    for (const council of this.seen) {
      let rows: Array<{ namespace: string; generation: string }>;
      try {
        rows = await this.tenant.query(council, `SELECT namespace, generation::text AS generation FROM platform.cache_signal`);
      } catch {
        continue;                                          // DB blip: keep serving from TTL
      }
      let known = this.generations.get(council);
      if (!known) { known = new Map(); this.generations.set(council, known); }
      for (const r of rows) {
        const prev = known.get(r.namespace);
        if (prev !== undefined && prev !== r.generation) {
          this.stores.get(council)?.get(r.namespace)?.clear();
        }
        known.set(r.namespace, r.generation);
      }
    }
  }

  /** Snapshot for the metrics endpoint. */
  stats(): Array<{ council: string; namespace: string; entries: number }> {
    const out: Array<{ council: string; namespace: string; entries: number }> = [];
    for (const [council, byNs] of this.stores) {
      for (const [ns, cache] of byNs) out.push({ council, namespace: ns, entries: cache.size });
    }
    return out;
  }
}

/** Namespace names, kept in one place so a bump and a read can't drift apart. */
export const CACHE_NS = {
  ROLE: 'role',                 // platform.app_role permissions
  GRID_META: 'grid_meta',       // meta.grid_view / grid_column / entity_definition
  COUNCIL: 'council',           // platform.council.settings
  AI_CONFIG: 'ai_config',       // property.sr_ai_config
  SR_TYPES: 'sr_types',         // public service-request types used by the fallback matcher
  SESSION: 'session',           // token hash -> principal (opt-in; see AUTH_SESSION_CACHE_MS)
} as const;

/**
 * TTLs, all env-tunable. Defaults are deliberately conservative: short enough
 * that a configuration change shows up quickly even if the signal poll is
 * delayed, long enough to take the repeated reads off the database.
 */
export const CACHE_TTL = {
  role: Number(process.env.CACHE_ROLE_MS ?? 30_000),
  gridMeta: Number(process.env.CACHE_GRID_META_MS ?? 60_000),
  council: Number(process.env.CACHE_COUNCIL_MS ?? 30_000),
  aiConfig: Number(process.env.CACHE_AI_CONFIG_MS ?? 30_000),
  srTypes: Number(process.env.CACHE_SR_TYPES_MS ?? 60_000),
  /**
   * Session validation. Default 0 = OFF, so token revocation stays immediate,
   * which is the right default for a government system. Turn it on (e.g. 10000)
   * when you scale past a couple of instances and want the auth read off the
   * database: the cost is that a signed-out token keeps working for up to this
   * long on instances that did not process the sign-out. Logout, deactivate and
   * password-reset all bump the signal, so real propagation is usually faster.
   */
  session: Number(process.env.AUTH_SESSION_CACHE_MS ?? 0),
};
