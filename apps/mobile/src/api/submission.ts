/**
 * Per-SUBMISSION idempotency for the resident app. The staff web app carries the
 * same logic in apps/web/src/submission.ts — the two apps build separately and
 * share no package, so this is a deliberate copy rather than an import.
 *
 * The server has had an idempotency layer for a while, and it works: a replayed
 * write with the same `Idempotency-Key` returns the stored response instead of
 * creating a second record. But the client minted a FRESH key on every call to
 * `req()`, which means it only ever protected against the outbox replaying a
 * write whose response was lost. It did nothing about the far more common case:
 * a person clicking Submit twice. Two clicks are two calls, two keys, two
 * records — and on the resident app, which sent no key at all, the same double
 * tap on a phone did the same thing.
 *
 * The fix is to make the key stable per logical submission rather than per HTTP
 * call, WITHOUT having to touch every form in the application:
 *
 *  1. **In-flight collapse.** If an identical mutation is already running, the
 *     second caller is handed the SAME promise. A click while the first request
 *     is still in the air is a double-click by definition — there is no case
 *     where the user meant two. This alone catches almost all of them, and it is
 *     unambiguously correct.
 *
 *  2. **Short replay window.** If an identical mutation completed moments ago,
 *     the same key is reused so the SERVER recognises the replay and returns
 *     what it returned the first time. This catches the second click that lands
 *     just after the first response, which is common on a slow connection where
 *     the user has already decided nothing happened.
 *
 * "Identical" is a signature over method, path and a sample of the body. The
 * body is sampled rather than hashed whole because resident submissions carry
 * multi-megabyte base64 photos and hashing those on every request would be a
 * real cost for no benefit — length plus the head and tail already distinguishes
 * two genuinely different submissions, while a double-tap produces a byte-for-
 * byte identical body.
 *
 * A form that wants explicit control can still pass its own key.
 */

/** How long after a completed write an identical one is treated as a replay. */
const REPLAY_WINDOW_MS = 6_000;

/** How much of the body to sample into the signature. */
const HEAD = 1024;
const TAIL = 256;

/** FNV-1a. Not cryptographic — this only has to separate different bodies. */
function hash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

export function signature(method: string, path: string, body: string | null): string {
  const b = body ?? '';
  const sample = b.length <= HEAD + TAIL ? b : b.slice(0, HEAD) + '…' + b.slice(-TAIL);
  return `${method} ${path} ${b.length} ${hash(sample)}`;
}

const inFlight = new Map<string, Promise<any>>();
const recent = new Map<string, { key: string; at: number }>();

/** Drop expired replay entries. Called on every mutation; the map stays small. */
function sweep(now: number): void {
  if (recent.size < 64) return;
  for (const [k, v] of recent) if (now - v.at > REPLAY_WINDOW_MS) recent.delete(k);
}

/**
 * The idempotency key to send for this mutation: the one used moments ago for an
 * identical write, or a fresh one.
 */
export function keyForSubmission(sig: string, mint: () => string): string {
  const now = Date.now();
  sweep(now);
  const prev = recent.get(sig);
  if (prev && now - prev.at <= REPLAY_WINDOW_MS) return prev.key;
  const key = mint();
  recent.set(sig, { key, at: now });
  return key;
}

/** Note that this signature's write finished, so the replay window runs from now. */
export function markCompleted(sig: string, key: string): void {
  recent.set(sig, { key, at: Date.now() });
}

/**
 * Forget this signature, so the next identical write mints a FRESH key.
 *
 * Called when a mutation was refused. The replay window exists to stop a double
 * tap creating two records, and a refused write created none: there is nothing
 * for it to protect, and holding the key is actively harmful on the one retry
 * that matters. The step-up is the case that found it. A resident submits a
 * direct debit, the server refuses with "confirm it is you", they type their
 * password, and the app sends the SAME body again — byte for byte, which is
 * precisely the shape this window treats as a double tap. The retry went out
 * under the first key and the server replayed the refusal at it.
 *
 * The server no longer stores that class of refusal either (see
 * apps/api/src/common/idempotency.interceptor.ts). Both halves are fixed,
 * because either one alone leaves the other able to resurrect it.
 */
export function forgetSubmission(sig: string): void {
  recent.delete(sig);
}

/**
 * Run `fn` unless an identical mutation is already in flight, in which case the
 * caller joins that one. The entry is cleared when the request settles, so a
 * genuine second submission a moment later proceeds normally.
 */
export function collapseInFlight<T>(sig: string, fn: () => Promise<T>): Promise<T> {
  const existing = inFlight.get(sig);
  if (existing) return existing as Promise<T>;
  const p = fn().finally(() => { inFlight.delete(sig); });
  inFlight.set(sig, p);
  return p;
}

/** Test/diagnostic hook. */
export function _resetSubmissionState(): void { inFlight.clear(); recent.clear(); }

/**
 * A fresh idempotency key. `crypto.randomUUID` is not guaranteed in every React
 * Native runtime, so fall back to a random-plus-time value — this only has to be
 * unique enough that two submissions never collide, not unguessable.
 */
export function newIdemKey(): string {
  const c: any = (globalThis as any).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}-${Math.random().toString(36).slice(2, 10)}`;
}
