import { CircuitBreaker } from '../common/circuit-breaker';

/**
 * One breaker for the AI intake provider, shared by every caller.
 *
 * A module-level singleton rather than a provider because two independent code
 * paths call the same external service — SrService.llmComplete (staff intake and
 * the resident AI create/extract) and KbService (article generation) — and they
 * must share failure state. If they each had their own, a provider outage would
 * be discovered twice and the resident path would keep paying full timeouts
 * while the staff path had already given up.
 *
 * Tunable because the right numbers depend on the deployment: with several API
 * instances the effective concurrency is instances × AI_MAX_CONCURRENT, and it
 * is the total that runs up the provider bill.
 */
export const AI_BREAKER = new CircuitBreaker('ai', {
  threshold: Number(process.env.AI_BREAKER_THRESHOLD ?? 5),
  coolOffMs: Number(process.env.AI_BREAKER_COOLOFF_MS ?? 30_000),
  maxConcurrent: Number(process.env.AI_MAX_CONCURRENT ?? 8),
});
