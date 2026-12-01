import { Controller, ForbiddenException, Get, Header, HttpCode, Query, Res, Headers, Logger } from '@nestjs/common';
import { transportFaults } from './transport-policy';
import { createHash, timingSafeEqual } from 'node:crypto';
import { Public } from '../auth/auth.decorators';
import { TenantService } from '../database/tenant.service';
import { CacheService } from './cache.service';
import { MetricsService } from './metrics.service';
import { JobService } from '../jobs/job.service';
import { JobWorkerService } from '../jobs/job.worker';
import { MaintenanceService } from '../jobs/maintenance.service';
import { AI_BREAKER } from '../servicerequests/ai.breaker';
import { APP_BUILD } from '../version';
import { AttachmentStorageService } from '../storage/attachment-storage.service';
import { environmentSummary } from '../config/environment';
import { blockedConnectionCount } from './outbound-guard';

/**
 * The operational endpoints a load balancer and a monitoring system need.
 *
 * `/health` (defined in app.module.ts) stays exactly as it was: a static
 * liveness answer, no dependencies, always cheap. Deliberately separate from:
 *
 * `/ready` — readiness. It actually touches the database. This distinction is
 * not pedantry: with only a static /health behind a load balancer, an instance
 * whose database connection has died still answers 200, so the balancer keeps
 * routing to it and every request it receives fails. You lose a fraction of all
 * traffic and nothing reports an outage. Point the load balancer's target-group
 * health check at /ready and the orchestrator's liveness probe at /health.
 *
 * `/metrics` — Prometheus exposition. Request rate, error rate and latency
 * histogram per route, plus the three numbers that actually predict trouble:
 * database pool saturation, job queue depth, and AI provider breaker state.
 */
@Controller()
export class OpsController {
  /** Cache the readiness answer briefly so probe traffic can't itself load the DB. */
  private lastReady = { at: 0, ok: false, detail: [] as Array<{ council: string; ok: boolean }> };

  constructor(
    private readonly tenant: TenantService,
    private readonly metrics: MetricsService,
    private readonly cache: CacheService,
    private readonly jobs: JobService,
    private readonly worker: JobWorkerService,
    private readonly maintenance: MaintenanceService,
    private readonly attachments: AttachmentStorageService,
  ) {}

  /**
   * Readiness: can this instance actually serve requests? Returns 503 when it
   * cannot, which is the signal a load balancer acts on.
   *
   * With several councils configured, readiness means "at least one council's
   * database is reachable" rather than "all are". An instance that can still
   * serve four of five councils should stay in rotation; taking it out would
   * make a single council's database problem into a total outage.
   */
  @Public()
  @Get('ready')
  async ready(@Res({ passthrough: true }) res: any) {
    const now = Date.now();
    const ttl = Number(process.env.READY_CACHE_MS ?? 1_000);
    if (now - this.lastReady.at > ttl) {
      const councils = this.tenant.councils();
      const detail = councils.length
        ? await Promise.all(councils.map(async (c) => ({ council: c, ok: await this.tenant.ping(c, Number(process.env.READY_TIMEOUT_MS ?? 2_000)) })))
        : [];
      // No councils configured at all is a misconfiguration, not readiness.
      this.lastReady = { at: now, ok: detail.length > 0 && detail.some((d) => d.ok), detail };
    }

    /*
     * THE ATTACHMENT STORE.
     *
     * Once bytes can live on a file share or in a bucket, that store is a
     * dependency this process has and nothing was watching. A share that
     * unmounts currently shows up as a resident clicking their own photograph
     * and being handed whatever error the filesystem produced — which is the
     * definition of a fault a resident finds first. So it is REPORTED here, by
     * name, with the location in it, and probed with a real write-and-read-back
     * rather than a directory stat (a mount that has gone read-only passes a
     * stat and fails an upload). The probe is cached inside the service, so
     * load-balancer traffic cannot turn readiness into a load test on the share.
     *
     * It does NOT fail readiness by default, and that is a deliberate trade
     * rather than an oversight. Every instance shares the same store, so a store
     * outage would take every instance out of rotation at once — converting
     * "photographs are unavailable" into "the council has no system", including
     * rates, requests, payments and everything else that does not touch a file.
     * A council that would genuinely rather shed traffic than serve a
     * half-working system sets READY_REQUIRE_ATTACHMENT_STORE=true and gets the
     * 503; either way Administration → System Health goes red and the watchdog
     * emails, which is what actually gets it fixed.
     */
    const attachments = await this.attachments.probe();
    const attachmentsFatal = attachments.ok === false && process.env.READY_REQUIRE_ATTACHMENT_STORE === 'true';

    const ok = this.lastReady.ok && !attachmentsFatal;
    if (!ok) res.status(503);
    return {
      status: ok ? 'ready' : 'not-ready',
      build: APP_BUILD,
      // Which environment is answering, beside the build stamp, for the same
      // reason the build stamp is here: with a production and a test system
      // running side by side on one machine, "which one did I just check?" is a
      // question a probe answer should never leave open.
      ...environmentSummary(),
      // Non-zero means the outbound backstop has actually refused connections —
      // proof that the block is doing something rather than merely installed.
      blockedConnections: blockedConnectionCount(),
      /* Build 56: how many transport or secret faults start-up found (TLS, the
         database password). Only the count, unauthenticated; System Health says which. */
      securityFaults: transportFaults().length,
      /* WHAT AN UNAUTHENTICATED PROBE IS TOLD, and what it is not.
       *
       * This route is on securitytest's OPEN_BY_DESIGN list, justified there as
       * "readiness probe - touches the database but returns only up/down". It did
       * not: it also returned the attachment store's LOCATION, which is the file
       * share path or the bucket name, and the store's own error text. On the
       * plain launcher the API listens on every interface so a resident's phone
       * can reach the resident app, which meant anybody on the LAN could read a
       * council's storage path without signing in to anything.
       *
       * The council CODES stay, deliberately, and the difference is worth stating
       * so nobody "tightens" this later by reflex. A council code is the tenant
       * identifier the resident app puts in an X-Council-Code header on every
       * single request, so it is not a secret from anybody who can reach this
       * route at all, and the probe's real job is to say which tenants this
       * instance is actually serving. db/hardeningtest.js and db/releasecheck.js
       * both hold it to that, and they are right to: an instance that has silently
       * stopped seeing a council is exactly the fault a readiness probe exists to
       * surface.
       *
       * What went is the pair that says nothing about readiness and everything
       * about the council's infrastructure. Both are still available in full at
       * Administration -> System Health and in the watchdog email, which know who
       * is asking. */
      councils: this.lastReady.detail,
      attachments: {
        store: attachments.kind,
        ok: attachments.ok,
        // Says plainly whether an unreachable store is being counted against
        // readiness on THIS instance, so nobody has to infer it from the status.
        blocksReadiness: process.env.READY_REQUIRE_ATTACHMENT_STORE === 'true',
      },
      ts: new Date().toISOString(),
    };
  }

  /**
   * Prometheus metrics. Protected by METRICS_TOKEN when set; left open when it
   * is not, so the single-machine pilot keeps working with no configuration.
   * Set the token before the API is reachable from anywhere but localhost —
   * route labels and queue depth are not secrets, but they are reconnaissance.
   */
  @Public()
  @Get('metrics')
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  async prometheus(@Headers('authorization') auth?: string, @Query('token') token?: string) {
    this.assertMetricsAllowed(auth, token);
    const extra = await this.extraSeries();
    return this.metrics.render(extra);
  }

  /** The same numbers as JSON — easier to eyeball, and what the test suite reads. */
  @Public()
  @Get('metrics.json')
  @HttpCode(200)
  async metricsJson(@Headers('authorization') auth?: string, @Query('token') token?: string) {
    this.assertMetricsAllowed(auth, token);
    const councils = this.tenant.councils();
    const queues = await Promise.all(councils.map(async (c) => ({ council: c, queues: await this.jobs.stats(c).catch(() => []) })));
    return {
      build: APP_BUILD,
      ...environmentSummary(),
      instance: this.jobs.instanceId,
      ...this.metrics.summary(),
      pools: this.tenant.poolStats(),
      caches: this.cache.stats(),
      jobs: { worker: this.worker.counters, maintenance: this.maintenance.counters, queues },
      breakers: [AI_BREAKER.snapshot()],
    };
  }

  /**
   * Three things were wrong here, and each is small on its own.
   *
   * 1. **`!==` on a secret is a timing oracle.** String comparison stops at the
   *    first differing byte, so the time it takes to fail leaks how much of the
   *    prefix was right. It is a slow attack over a network and an easy one on a
   *    LAN, and `timingSafeEqual` costs nothing.
   * 2. **The token was accepted as a QUERY PARAMETER**, which is the one place a
   *    secret must never travel: query strings are written to proxy logs, browser
   *    history and referrer headers, so a scrape URL pasted into a monitoring
   *    tool spreads the credential to every hop. `Authorization: Bearer …` is the
   *    correct carrier and every scraper supports it. The query form is still
   *    accepted, because a council may already have a Prometheus job configured
   *    that way and breaking their monitoring to fix a leak they have not had yet
   *    is the wrong trade — but it is deprecated, warned about once, and should
   *    be removed in a later build.
   * 3. **Unset means open.** That stays, because it is the documented default and
   *    changing it would break single-machine installs that scrape locally — but
   *    it is warned about at startup and is on the go-live list.
   */
  private static warnedQueryToken = false;

  private assertMetricsAllowed(auth?: string, token?: string): void {
    const expected = process.env.METRICS_TOKEN;
    if (!expected) return;
    const bearer = /^Bearer\s+(.+)$/i.exec(String(auth || ''))?.[1];
    if (!bearer && token && !OpsController.warnedQueryToken) {
      OpsController.warnedQueryToken = true;
      new Logger('Metrics').warn(
        'A metrics token was supplied as a ?token= query parameter. Query strings end up in proxy logs, ' +
        'browser history and referrer headers. Send it as "Authorization: Bearer <token>" instead.');
    }
    const supplied = bearer ?? token ?? '';
    // Compare in constant time. Hash both sides first so the comparison is over
    // equal-length buffers whatever was supplied — timingSafeEqual throws on a
    // length mismatch, and that throw would itself be the length oracle.
    const a = createHash('sha256').update(supplied).digest();
    const b = createHash('sha256').update(expected).digest();
    if (!timingSafeEqual(a, b)) throw new ForbiddenException('Metrics are protected.');
  }

  private async extraSeries() {
    const pools = this.tenant.poolStats();
    const councils = this.tenant.councils();
    const queueRows: Array<{ council: string; queue: string; status: string; n: number }> = [];
    for (const c of councils) {
      for (const r of await this.jobs.stats(c).catch(() => [])) queueRows.push({ council: c, ...r });
    }
    const breaker = AI_BREAKER.snapshot();
    const stateNum = breaker.state === 'closed' ? 0 : breaker.state === 'half-open' ? 1 : 2;
    return [
      { name: 'lgerp_db_pool_connections', help: 'Database connections held by this instance.', type: 'gauge',
        samples: pools.map((p) => ({ labels: { council: p.council, state: 'total' }, value: p.total })) },
      { name: 'lgerp_db_pool_idle', help: 'Idle database connections.', type: 'gauge',
        samples: pools.map((p) => ({ labels: { council: p.council }, value: p.idle })) },
      { name: 'lgerp_db_pool_waiting', help: 'Requests queued waiting for a database connection. Sustained non-zero means the pool is the bottleneck.', type: 'gauge',
        samples: pools.map((p) => ({ labels: { council: p.council }, value: p.waiting })) },
      { name: 'lgerp_jobs', help: 'Background jobs by queue and status.', type: 'gauge',
        samples: queueRows.map((r) => ({ labels: { council: r.council, queue: r.queue, status: r.status }, value: r.n })) },
      { name: 'lgerp_ai_breaker_state', help: 'AI provider circuit breaker: 0 closed, 1 half-open, 2 open.', type: 'gauge',
        samples: [{ value: stateNum }] },
      { name: 'lgerp_ai_calls_total', help: 'Calls attempted against the AI provider.', type: 'counter',
        samples: [{ value: breaker.calls }] },
      { name: 'lgerp_ai_short_circuited_total', help: 'AI calls skipped because the breaker was open (the on-device matcher answered instead).', type: 'counter',
        samples: [{ value: breaker.shortCircuited }] },
    ];
  }
}
