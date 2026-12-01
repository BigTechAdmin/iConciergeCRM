import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { JobService, isPermanentFailure } from './job.service';
import { JobRegistry } from './job.registry';

/**
 * Polls `platform.job` and runs due work.
 *
 * Every API instance runs a worker; `SKIP LOCKED` in the claim query means they
 * cooperate rather than collide, so throughput scales with the app tier and no
 * leader election is needed here (unlike the periodic maintenance sweep, which
 * genuinely must run once — see MaintenanceService).
 *
 * Three properties chosen deliberately:
 *
 *  - **Bounded concurrency.** A worker claims at most JOB_BATCH jobs per tick and
 *    awaits them all before the next tick. Slow work therefore slows the queue,
 *    not the API — it can never open an unbounded number of outbound calls.
 *  - **It never throws into the event loop.** Every tick is wrapped; a database
 *    outage pauses the worker and it resumes on its own.
 *  - **It is trivially disableable.** JOB_WORKER=false leaves the queue populated
 *    for a dedicated worker process to drain, which is how you would run it once
 *    the app tier is autoscaled and you want jobs off the request-serving nodes.
 */
@Injectable()
export class JobWorkerService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('JobWorker');
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopped = false;

  /** Rolling counters for /metrics. */
  readonly counters = { claimed: 0, completed: 0, failed: 0 };

  private readonly enabled = (process.env.JOB_WORKER ?? 'true') !== 'false';
  private readonly intervalMs = Number(process.env.JOB_POLL_MS ?? 2_000);
  private readonly batch = Number(process.env.JOB_BATCH ?? 5);
  /**
   * How often a running handler tells the queue it is still alive.
   *
   * Must be COMFORTABLY SHORTER than JOB_STALE_MS (MaintenanceService's reap
   * window, 5 minutes by default) or the reaper takes a live job away again —
   * which is the exact bug the heartbeat exists to fix. The check on bootstrap
   * below refuses to be quiet about a configuration where that is true.
   */
  private readonly heartbeatMs = Number(process.env.JOB_HEARTBEAT_MS ?? 30_000);

  constructor(
    private readonly tenant: TenantService,
    private readonly jobs: JobService,
    private readonly registry: JobRegistry,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.enabled) { this.log.log('Job worker disabled (JOB_WORKER=false).'); return; }
    // A heartbeat slower than the reap window is worse than no heartbeat: it
    // looks like protection and provides none. Say so loudly rather than let a
    // council discover it during a cutover.
    const staleMs = Number(process.env.JOB_STALE_MS ?? 300_000);
    if (this.heartbeatMs * 2 >= staleMs) {
      this.log.warn(
        `JOB_HEARTBEAT_MS (${this.heartbeatMs}) is not comfortably shorter than JOB_STALE_MS (${staleMs}). `
        + 'A job running longer than the reap window can be handed to a second worker while the first is still running. '
        + 'Set JOB_HEARTBEAT_MS to at most a third of JOB_STALE_MS.');
    }
    // Bootstrap rather than module init: every feature module has registered its
    // handlers by now, so the first tick already knows every queue.
    this.schedule();
  }

  onModuleDestroy(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  private schedule(): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => { void this.tick().finally(() => this.schedule()); }, this.intervalMs);
    // Do not hold the process open for the sake of the poll timer.
    this.timer.unref?.();
  }

  private async tick(): Promise<void> {
    if (this.running || this.stopped) return;
    const queues = this.registry.queues();
    if (!queues.length) return;
    this.running = true;
    try {
      for (const council of this.tenant.councils()) {
        let claimed: Awaited<ReturnType<JobService['claim']>>;
        try {
          claimed = await this.jobs.claim(council, queues, this.batch);
        } catch (e: any) {
          // Database unavailable, or the job table not migrated yet on this
          // council. Neither is worth a stack trace every two seconds.
          this.log.debug?.(`claim failed for ${council}: ${e.message}`);
          continue;
        }
        if (!claimed.length) continue;
        this.counters.claimed += claimed.length;
        await Promise.all(claimed.map((job) => this.run(council, job)));
      }
    } finally {
      this.running = false;
    }
  }

  private async run(council: string, job: Awaited<ReturnType<JobService['claim']>>[number]): Promise<void> {
    const handler = this.registry.get(job.queue);
    if (!handler) {
      await this.jobs.fail(council, job, `No handler registered for queue '${job.queue}'`).catch(() => undefined);
      return;
    }
    // Breathe for as long as the handler runs. Without this, `locked_at` stays
    // at the claim time and MaintenanceService reaps any job still going after
    // JOB_STALE_MS — handing a live `migration.load` over a council's document
    // corpus to a SECOND worker, mid-cutover, while the first is still writing.
    // See JobService.heartbeat.
    let lost = false;
    const beat = setInterval(() => {
      void this.jobs.heartbeat(council, job.id)
        .then((held) => {
          if (!held && !lost) {
            lost = true;
            // We no longer own this row: it was reaped and re-claimed. Nothing
            // here can stop the handler, but the operator must not be told a
            // silent duplicate is normal.
            this.log.warn(`Job ${job.id} (${job.queue}) was reclaimed by another worker while still running here.`);
          }
        })
        .catch(() => undefined);
    }, this.heartbeatMs);
    beat.unref?.();
    try {
      /* The handler's failure and the RECORDING of its success are two different
         events, and they used to share a catch. `complete()` was awaited inside
         the try, so a database blip while writing "this job finished" landed in
         the catch below and marked a job FAILED that had in fact done its work -
         and a retried job that has already sent an email, written a file or
         posted a journal is the one outcome the dedupe key cannot save you from.
         The work either happened or it did not, and only the handler knows. */
      const result = await handler({ council, payload: job.payload, attempt: job.attempts });
      this.counters.completed++;
      try {
        await this.jobs.complete(council, job.id, result);
      } catch (e: any) {
        // Left claimed rather than marked failed. The reaper will pick it up, and
        // a handler that is properly idempotent - which is the contract here - can
        // run again safely. Marking it failed would guarantee a second run with
        // the failure recorded as the reason, which is the worse of the two.
        this.log.error(`Job ${job.id} (${job.queue}) finished its work but could not be recorded as complete: ${e?.message || e}`);
      }
    } catch (e: any) {
      this.counters.failed++;
      // A handler that has DECIDED — a migration file refused by its gate — is
      // not retried. Everything else keeps the backoff it has always had. See
      // `permanentFailure` in job.service.ts for why the distinction is a
      // marker on the error rather than a rule about which queue it came from.
      await this.jobs.fail(council, job, e?.message || String(e), { permanent: isPermanentFailure(e) })
        .catch(() => undefined);
    } finally {
      clearInterval(beat);
    }
  }
}
