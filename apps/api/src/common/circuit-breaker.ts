/**
 * A minimal circuit breaker plus a concurrency gate, for calls to services we do
 * not control — today the AI intake provider, tomorrow anything else outbound.
 *
 * The problem it solves is specific and worth stating, because it is not
 * "sometimes the provider is slow". When an LLM provider is DOWN, every resident
 * submission still pays the full timeout before falling back to the on-device
 * matcher. On the resident AI path that timeout is paid twice, serially. Multiply
 * by concurrent residents and the API is spending all of its capacity waiting to
 * find out something it already knows.
 *
 * So: count consecutive failures; after `threshold` of them, stop calling for
 * `coolOffMs` and fail instantly, which makes the fallback immediate rather than
 * delayed. After the cool-off let ONE probe through — if it succeeds, close.
 *
 * The gate is the other half: an unbounded number of concurrent outbound calls is
 * both a cost problem (per-token billing) and a stability problem (each one holds
 * a request open). Over the limit we do not queue, we decline — the caller's
 * fallback is a perfectly good answer and a fast one.
 *
 * Per-process, like everything else here. With N instances the effective
 * concurrency is N × limit; size accordingly, and put the authoritative limit at
 * the gateway if the spend matters.
 */
export type BreakerState = 'closed' | 'open' | 'half-open';

export class CircuitBreaker {
  private failures = 0;
  private openedAt = 0;
  private probing = false;
  private active = 0;

  /** Rolling counters, surfaced by /metrics so an outage is visible. */
  readonly counters = { calls: 0, ok: 0, failed: 0, shortCircuited: 0, rejectedBusy: 0 };

  constructor(
    readonly name: string,
    private readonly opts: { threshold?: number; coolOffMs?: number; maxConcurrent?: number } = {},
  ) {}

  private get threshold() { return this.opts.threshold ?? 5; }
  private get coolOffMs() { return this.opts.coolOffMs ?? 30_000; }
  private get maxConcurrent() { return this.opts.maxConcurrent ?? 8; }

  get state(): BreakerState {
    if (this.failures < this.threshold) return 'closed';
    if (Date.now() - this.openedAt >= this.coolOffMs) return 'half-open';
    return 'open';
  }

  /**
   * Run `fn` unless the breaker is open or we are already at the concurrency
   * limit. Returns `null` in those cases — deliberately the same shape the
   * existing AI code already treats as "no answer, use the fallback", so callers
   * need no new error handling.
   */
  async run<T>(fn: () => Promise<T>): Promise<T | null> {
    const state = this.state;
    if (state === 'open') { this.counters.shortCircuited++; return null; }
    if (state === 'half-open') {
      // Exactly one probe at a time; everyone else keeps short-circuiting.
      if (this.probing) { this.counters.shortCircuited++; return null; }
      this.probing = true;
    } else if (this.active >= this.maxConcurrent) {
      this.counters.rejectedBusy++;
      return null;
    }

    this.active++;
    this.counters.calls++;
    try {
      const result = await fn();
      this.failures = 0;
      this.counters.ok++;
      return result;
    } catch (e) {
      this.recordFailure();
      throw e;
    } finally {
      this.active--;
      this.probing = false;
    }
  }

  /**
   * Some callers (the AI path) swallow their own errors and return null rather
   * than throwing, so they report the outcome explicitly.
   */
  recordFailure(): void {
    this.counters.failed++;
    this.failures++;
    if (this.failures === this.threshold) this.openedAt = Date.now();
  }

  recordSuccess(): void { this.failures = 0; }

  snapshot() {
    return { name: this.name, state: this.state, failures: this.failures, active: this.active, ...this.counters };
  }
}
