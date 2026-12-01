import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { TenantService } from '../database/tenant.service';

export type JobRow = {
  id: string;
  queue: string;
  payload: any;
  attempts: number;
  maxAttempts: number;
};

/**
 * "Retrying this will produce the same answer."
 *
 * A queue retries because most failures are about the MOMENT — a dropped
 * connection, a lock timeout, a worker killed mid-job. Some are about the WORK,
 * and those must stop on the first attempt: a migration file refused by its gate
 * (an unbalanced opening trial balance, a reporting-line cycle) is refused
 * identically every time, and retrying it three times means the operator watches
 * their refused load appear to start running again, twice, after they have
 * already been told no.
 *
 * A symbol on the error rather than a subclass of it, so any handler can mark
 * any error — including one it is re-throwing from a library — without that
 * error having to inherit from something in this file. `Symbol.for` so a marker
 * set in one module is seen in another even if the two ended up with separate
 * copies of this module.
 */
const PERMANENT = Symbol.for('lgerp.job.permanentFailure');

/** Mark an error as one no retry can fix. Returns the same error, so it reads
 *  naturally at the throw site: `throw permanentFailure(e)`. */
export function permanentFailure<E>(e: E): E {
  try { (e as any)[PERMANENT] = true; } catch { /* frozen error: fall back to the flag below */ }
  return e;
}

export const isPermanentFailure = (e: unknown): boolean => !!(e as any)?.[PERMANENT];

/**
 * A durable background job queue backed by `platform.job`.
 *
 * Why Postgres and not Redis/BullMQ: LGERP is delivered as a zip that installs
 * against a council's own PostgreSQL, sometimes on a machine with no general
 * internet access. A queue that requires standing up another server would simply
 * not be used, and unused infrastructure protects nothing. Using the database we
 * already have means the queue is backed up, restored, replicated and failed
 * over with everything else, and it costs no new dependency.
 *
 * Correctness comes from `FOR UPDATE ... SKIP LOCKED`, the standard competing-
 * consumers pattern: every instance can run a worker, each claim locks exactly
 * one row, and workers never block each other or hand out the same job twice.
 *
 * Delivery is at-least-once. Handlers must therefore be safe to run twice — for
 * email that means the worst case is a duplicate message, which is the right
 * trade against silently losing one.
 */
@Injectable()
export class JobService {
  private readonly log = new Logger('JobService');

  /** Identifies this process in `locked_by`, so the reaper can explain itself. */
  readonly instanceId = `${process.env.INSTANCE_ID || require('os').hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;

  constructor(private readonly tenant: TenantService) {}

  /**
   * Add a job. `dedupeKey` gives at-most-one-pending semantics via a partial
   * unique index — enqueueing the same key again while one is still queued or
   * running is a no-op rather than an error, which is what you want for
   * "send the nightly summary" style work.
   */
  async enqueue(
    council: string,
    queue: string,
    payload: any,
    opts: { runAt?: Date; maxAttempts?: number; priority?: number; dedupeKey?: string; userId?: string | null } = {},
  ): Promise<{ id: string | null; deduped: boolean }> {
    const rows = await this.tenant.query<{ id: string }>(council,
      `INSERT INTO platform.job (queue, payload, run_at, max_attempts, priority, dedupe_key, created_by)
            VALUES ($1, $2::jsonb, COALESCE($3, now()), $4, $5, $6, $7)
       ON CONFLICT DO NOTHING
         RETURNING id`,
      [queue, JSON.stringify(payload ?? {}), opts.runAt ?? null, opts.maxAttempts ?? 5,
       opts.priority ?? 100, opts.dedupeKey ?? null, opts.userId ?? null]);
    if (!rows[0]) return { id: null, deduped: true };
    return { id: rows[0].id, deduped: false };
  }

  /**
   * Enqueue MANY jobs in one statement.
   *
   * The notification fan-out enqueued one job per recipient per channel, each
   * one awaited in turn, inside the HTTP request that raised the notice.
   * Measured at 0.72 to 0.86 ms per enqueue and perfectly linear, so a
   * council-wide notice to forty thousand residents was thirty seconds of
   * sequential round trips for email alone and about ninety with text and push
   * added. The request times out at thirty; the loop carries on invisibly; the
   * message is already marked sent, so the staff member is told it failed and
   * cannot retry it, and pressing the button again is the obvious thing to do.
   *
   * The queue was never the problem. This is the same INSERT it already does,
   * given every row at once, which is what a set-based database is for.
   * `ON CONFLICT DO NOTHING` keeps the dedupe key doing its job, so a retried
   * batch still cannot send anybody the same thing twice.
   */
  async enqueueMany(
    council: string,
    queue: string,
    items: Array<{ payload: any; dedupeKey?: string | null }>,
    opts: { runAt?: Date; maxAttempts?: number; priority?: number; userId?: string | null } = {},
  ): Promise<number> {
    if (!items.length) return 0;
    /* Chunked, because one statement with forty thousand rows of parameters is a
       different kind of problem from forty thousand statements and not obviously
       a better one: every driver has a parameter ceiling, and a chunk that fails
       leaves the chunks before it committed, which for an idempotent enqueue is
       exactly the recovery behaviour we want. */
    const CHUNK = 500;
    let inserted = 0;
    for (let i = 0; i < items.length; i += CHUNK) {
      const slice = items.slice(i, i + CHUNK);
      const params: any[] = [queue, opts.runAt ?? null, opts.maxAttempts ?? 5, opts.priority ?? 100, opts.userId ?? null];
      const values = slice.map((it, n) => {
        params.push(JSON.stringify(it.payload ?? {}), it.dedupeKey ?? null);
        return `($1, $${params.length - 1}::jsonb, COALESCE($2, now()), $3, $4, $${params.length}, $5)`;
      }).join(',');
      const rows = await this.tenant.query<{ id: string }>(council,
        `INSERT INTO platform.job (queue, payload, run_at, max_attempts, priority, dedupe_key, created_by)
         VALUES ${values} ON CONFLICT DO NOTHING RETURNING id`, params);
      inserted += rows.length;
    }
    return inserted;
  }

  /**
   * Claim up to `limit` due jobs for this instance. The UPDATE ... FROM (SELECT
   * ... FOR UPDATE SKIP LOCKED) form does the select and the claim in one
   * statement, so there is no window in which another worker could take the same
   * row.
   */
  async claim(council: string, queues: string[], limit: number): Promise<JobRow[]> {
    if (!queues.length || limit <= 0) return [];
    return this.tenant.query<JobRow>(council,
      `UPDATE platform.job j
          SET status = 'running', locked_at = now(), locked_by = $3, attempts = j.attempts + 1
         FROM (
              SELECT id FROM platform.job
               WHERE status = 'queued' AND queue = ANY($1) AND run_at <= now()
               ORDER BY priority, run_at
               LIMIT $2
                 FOR UPDATE SKIP LOCKED
         ) AS due
        WHERE j.id = due.id
    RETURNING j.id, j.queue, j.payload, j.attempts, j.max_attempts AS "maxAttempts"`,
      [queues, limit, this.instanceId]);
  }

  async complete(council: string, id: string, result?: any): Promise<void> {
    await this.tenant.query(council,
      `UPDATE platform.job
          SET status='done', finished_at=now(), locked_at=NULL, locked_by=NULL, last_error=NULL, result=$2::jsonb
        WHERE id=$1`,
      [id, JSON.stringify(result ?? null)]);
  }

  /**
   * Record a failure. Retries use exponential backoff with a ceiling; once
   * attempts are exhausted the row moves to 'failed', which is the dead-letter
   * state — kept, not deleted, so someone can see what went wrong and retry it.
   *
   * `permanent` skips the remaining attempts entirely. It is not an optimisation:
   * a handler that has DECIDED (a migration file refused by its gate) will decide
   * the same way every time, and the retries are visible to whoever is watching
   * the work — see `permanentFailure` above.
   */
  async fail(council: string, job: JobRow, error: string, opts: { permanent?: boolean } = {}): Promise<void> {
    const exhausted = opts.permanent === true || job.attempts >= job.maxAttempts;
    const backoffSec = Math.min(3600, Math.round(Math.pow(2, job.attempts) * 5));
    await this.tenant.query(council,
      exhausted
        ? `UPDATE platform.job SET status='failed', finished_at=now(), locked_at=NULL, locked_by=NULL, last_error=$2 WHERE id=$1`
        : `UPDATE platform.job SET status='queued', locked_at=NULL, locked_by=NULL, last_error=$2,
                  run_at = now() + ($3 || ' seconds')::interval
            WHERE id=$1`,
      exhausted ? [job.id, error.slice(0, 4000)] : [job.id, error.slice(0, 4000), String(backoffSec)]);
    if (exhausted) {
      this.log.error(opts.permanent
        ? `Job ${job.id} (${job.queue}) was refused on attempt ${job.attempts} and will not be retried: ${error}`
        : `Job ${job.id} (${job.queue}) failed permanently after ${job.attempts} attempts: ${error}`);
    }
  }

  /**
   * Return jobs stuck in 'running' to the queue. A worker that is killed
   * mid-job — a deploy, an OOM, a power cut — leaves its claim behind; without
   * this the job would never run again.
   */
  /**
   * "This worker is still alive."
   *
   * THE BUG THIS FIXES. `locked_at` was written once, at claim time, and never
   * touched again — so `reapStale` below was not measuring "the worker stopped",
   * it was measuring "the job started a while ago". Any job that legitimately
   * runs longer than JOB_STALE_MS (five minutes by default) was therefore
   * returned to the queue WHILE STILL RUNNING, and a second worker picked it up
   * and ran it concurrently.
   *
   * That is not theoretical and it is not harmless. `migration.load` over a real
   * council's document corpus runs for HOURS: two workers would read and store
   * the same files at the same time, during a cutover, which is the single worst
   * moment in the product's life to duplicate work. The queue's own contract —
   * "delivery is at-least-once, handlers must be safe to run twice" — is about a
   * crashed worker being retried afterwards, not about two workers racing inside
   * one job.
   *
   * So the worker now breathes: `locked_at` is refreshed while the handler runs,
   * and `reapStale` reclaims a job only when the breathing stops. The `locked_by`
   * predicate matters as much as the timestamp — if this job HAS already been
   * reaped and re-claimed by someone else, we no longer own it, this returns
   * false, and the caller can say so rather than quietly fighting over the row.
   */
  async heartbeat(council: string, id: string): Promise<boolean> {
    const rows = await this.tenant.query<{ ok: boolean }>(council,
      `UPDATE platform.job
          SET locked_at = now()
        WHERE id = $1 AND status = 'running' AND locked_by = $2
    RETURNING true AS ok`,
      [id, this.instanceId]);
    return rows.length > 0;
  }

  /**
   * Reclaim jobs whose worker stopped breathing.
   *
   * `locked_at` is refreshed by `heartbeat` for as long as a handler is running,
   * so "older than olderThanMs" now means what it always read like: nothing has
   * been heard from that worker since. Before the heartbeat existed this reaped
   * long-running jobs mid-flight — see the comment on `heartbeat`.
   */
  async reapStale(council: string, olderThanMs: number): Promise<number> {
    const rows = await this.tenant.query<{ n: string }>(council,
      `WITH reaped AS (
         UPDATE platform.job
            SET status='queued', locked_at=NULL, locked_by=NULL,
                last_error = COALESCE(last_error, '') || ' [reclaimed: worker did not finish]'
          WHERE status='running' AND locked_at < now() - ($1 || ' milliseconds')::interval
          RETURNING 1)
       SELECT count(*)::text AS n FROM reaped`, [String(olderThanMs)]);
    return Number(rows[0]?.n ?? 0);
  }

  /** Retention: finished jobs are evidence for a while, then noise. */
  async purgeFinished(council: string, olderThanDays: number): Promise<number> {
    const rows = await this.tenant.query<{ n: string }>(council,
      `WITH gone AS (
         DELETE FROM platform.job
          WHERE status='done' AND finished_at < now() - ($1 || ' days')::interval
          RETURNING 1)
       SELECT count(*)::text AS n FROM gone`, [String(olderThanDays)]);
    return Number(rows[0]?.n ?? 0);
  }

  /** Queue depth by status — the number that tells you if workers are keeping up. */
  async stats(council: string): Promise<Array<{ queue: string; status: string; n: number }>> {
    return this.tenant.query(council,
      `SELECT queue, status, count(*)::int AS n
         FROM platform.job
        WHERE status IN ('queued','running','failed')
     GROUP BY queue, status
     ORDER BY queue, status`);
  }
}
