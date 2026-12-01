/**
 * A tiny, dependency-free TTL cache with a hard size bound.
 *
 * Why hand-rolled rather than a library: the delivered package excludes
 * node_modules and is installed on a council's own machine, sometimes without
 * general internet access, so every new runtime dependency is a deployment risk.
 * This is ~60 lines and does exactly what the hot paths need.
 *
 * Bounded by construction: entries carry an expiry, expired entries are dropped
 * on read, and when the map exceeds `max` the oldest-inserted entries are evicted
 * (JS Map preserves insertion order, so the first keys are the oldest). That
 * makes it safe to key by anything user-influenced — a flood of distinct keys
 * costs memory up to the bound and no further.
 *
 * Per-process by design. Cross-instance invalidation is handled a level up by
 * CacheService's generation signal (see cache.service.ts); this class is the
 * storage primitive only.
 */
export class TtlCache<V> {
  private readonly entries = new Map<string, { v: V; exp: number }>();

  constructor(private readonly max = 5_000) {}

  get(key: string): V | undefined {
    const e = this.entries.get(key);
    if (!e) return undefined;
    if (e.exp <= Date.now()) { this.entries.delete(key); return undefined; }
    return e.v;
  }

  set(key: string, value: V, ttlMs: number): void {
    if (ttlMs <= 0) return;                       // a zero/negative TTL means "don't cache"
    // Re-inserting moves the key to the end of the iteration order, so a hot key
    // is not evicted just because it was first seen a long time ago.
    if (this.entries.has(key)) this.entries.delete(key);
    this.entries.set(key, { v: value, exp: Date.now() + ttlMs });
    if (this.entries.size > this.max) this.evict();
  }

  delete(key: string): void { this.entries.delete(key); }

  /** Drop every key beginning with `prefix` (used for targeted invalidation). */
  deletePrefix(prefix: string): void {
    for (const k of this.entries.keys()) if (k.startsWith(prefix)) this.entries.delete(k);
  }

  clear(): void { this.entries.clear(); }

  get size(): number { return this.entries.size; }

  /** Drop expired entries first; if still over budget, drop oldest-inserted. */
  private evict(): void {
    const now = Date.now();
    for (const [k, e] of this.entries) if (e.exp <= now) this.entries.delete(k);
    if (this.entries.size <= this.max) return;
    const excess = this.entries.size - this.max;
    let i = 0;
    for (const k of this.entries.keys()) {
      this.entries.delete(k);
      if (++i >= excess) break;
    }
  }
}
