import { Injectable, OnModuleDestroy, NotFoundException, BadRequestException, Logger } from '@nestjs/common';
import { Pool, PoolClient, types } from 'pg';

// Return DATE columns (OID 1082) as raw 'YYYY-MM-DD' strings rather than JS Date
// objects. pg's default parser builds a Date at LOCAL midnight, which shifts back
// a day when JSON-serialised to UTC on a server that isn't in UTC (a collection
// booked for the 5th coming back as the 4th). These columns are calendar dates,
// not instants, so the string form is both correct and timezone-proof. It is a
// process-wide setting, so registering it once here covers every pool.
types.setTypeParser(1082, (v) => v);

/**
 * TenantService — resolves the correct PostgreSQL connection for a council and
 * maintains one connection pool per council (deployment model: one database per
 * council). Pools are created lazily and cached.
 *
 * Registry resolution order:
 *   1. TENANT_REGISTRY env  -> JSON: [{ "code": "DEMO", "connectionString": "..." }]
 *   2. DATABASE_URL_TEMPLATE -> template with {council} replaced by the lower-cased code
 *   3. DATABASE_URL          -> single-tenant fallback (dev)
 *
 * A control-plane service would normally own this registry; here it is env-driven
 * so the stack boots with zero external dependencies.
 */
@Injectable()
export class TenantService implements OnModuleDestroy {
  private readonly pools = new Map<string, Pool>();
  private readonly registry: Record<string, string> = {};
  private readonly log = new Logger(TenantService.name);
  /** Single-database mode only: the council code read out of platform.council. */
  private derivedCouncil: string | null = null;
  private deriveInFlight: Promise<string | null> | null = null;
  private nextDeriveAt = 0;
  private nextNoCouncilWarnAt = 0;

  constructor() {
    const raw = process.env.TENANT_REGISTRY;
    if (raw) {
      for (const t of JSON.parse(raw) as Array<{ code: string; connectionString: string }>) {
        this.registry[t.code.toUpperCase()] = t.connectionString;
      }
    }
  }

  // A council code becomes part of a database connection string (template mode)
  // and a pool cache key, and it arrives from the untrusted `X-Council-Code`
  // header. Restrict it to a safe identifier charset so it can never inject
  // connection parameters (e.g. `?host=…`) or otherwise cross tenants.
  private assertValidCouncil(council: string): void {
    if (!council || !/^[A-Za-z0-9_-]{1,64}$/.test(council)) {
      throw new BadRequestException('Invalid council code');
    }
  }

  /** Build 40: the connection string this server uses for a council, for a backup
   *  of that council's database. Whichever way it is configured: TENANT_REGISTRY,
   *  DATABASE_URL_TEMPLATE or DATABASE_URL. */
  connectionStringFor(council: string): string { return this.resolveConnectionString(council); }

  private resolveConnectionString(council: string): string {
    this.assertValidCouncil(council);
    const code = council.toUpperCase();
    if (this.registry[code]) return this.registry[code];
    // Fail closed: once a registry is configured, an unknown code must NOT fall
    // through to a template / single-DB fallback (which would silently serve
    // another tenant's or the dev database).
    if (Object.keys(this.registry).length > 0) {
      throw new NotFoundException(`No database configured for council '${council}'`);
    }
    if (process.env.DATABASE_URL_TEMPLATE) {
      return process.env.DATABASE_URL_TEMPLATE.replace('{council}', council.toLowerCase());
    }
    if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
    throw new NotFoundException(`No database configured for council '${council}'`);
  }

  /**
   * The council codes this process knows about without being told by a request.
   * Background work (the job worker, the maintenance sweep, the cache-signal
   * poll) needs a list to iterate, and only the explicit registry can provide
   * one — DATABASE_URL_TEMPLATE mode is open-ended by design, so there we fall
   * back to the default council. Councils reached only via a template are still
   * served normally on the request path; they just need DEFAULT_COUNCIL set, or
   * their own worker process, to get background processing.
   *
   * ---- Why this used to be able to return nothing, silently -----------------
   *
   * `.env.example` lists `DATABASE_URL` as one of three valid strategies, and it
   * is one: every request path resolves through it. But it names no council, so
   * without `TENANT_REGISTRY` or `DEFAULT_COUNCIL` this list came back EMPTY and
   * the job worker and the maintenance sweep looped over nothing, logged
   * nothing, and reported healthy. Migration loads sat at `queued` for ever,
   * notifications never sent, no retention sweep and no session purge ever ran.
   * Shipped installs are fine because setup-windows.ps1 writes both variables —
   * so the only person this reached was somebody following the documentation.
   *
   * Two genuinely different cases, and they get different answers:
   *
   *   • **One database** (`DATABASE_URL`, no template). There is exactly one
   *     council, and the database itself knows its code: `platform.council` is
   *     what every client's `X-Council-Code` has to match. So the code is DERIVED
   *     from it rather than invented — inventing one would be worse than failing,
   *     because the council code also keys the encryption of every stored secret
   *     and a worker running under the wrong code would decrypt none of them.
   *
   *   • **Template mode with no `DEFAULT_COUNCIL`.** The set of councils is
   *     open-ended by design and cannot be derived from anything. Nothing can be
   *     done but say so — loudly, at error level, and again every five minutes.
   *     Silence is what made this invisible for as long as it was.
   */
  councils(): string[] {
    const fromRegistry = Object.keys(this.registry);
    if (fromRegistry.length) return fromRegistry;
    const fallback = (process.env.DEFAULT_COUNCIL || '').trim();
    if (fallback) return [fallback.toUpperCase()];
    if (this.derivedCouncil) return [this.derivedCouncil];
    // Not derived yet, or not derivable. Kick the lookup off in the background —
    // a fresh install reaches here before the database has been migrated — and
    // make sure nobody has to read a metric to discover that nothing is running.
    void this.deriveSingleTenantCouncil();
    this.warnNoBackgroundCouncils();
    return [];
  }

  /**
   * Read the one council's code out of the one database, in single-database
   * mode. Cached on success and retried on a backoff on failure, because on a
   * fresh install this runs before `node db/run.js migrate` has created the
   * table it reads. Never throws: a background lookup that could crash a worker
   * tick would be a worse failure than the one it exists to fix.
   */
  async deriveSingleTenantCouncil(): Promise<string | null> {
    if (this.derivedCouncil) return this.derivedCouncil;
    if (Object.keys(this.registry).length) return null;
    if ((process.env.DEFAULT_COUNCIL || '').trim()) return null;
    // Template mode is open-ended: there is no single council to find.
    if (process.env.DATABASE_URL_TEMPLATE || !process.env.DATABASE_URL) return null;
    if (this.deriveInFlight) return this.deriveInFlight;
    if (Date.now() < this.nextDeriveAt) return null;
    this.nextDeriveAt = Date.now() + 30_000;
    this.deriveInFlight = (async () => {
      const probe = new Pool({ connectionString: process.env.DATABASE_URL, max: 1, connectionTimeoutMillis: 5_000 });
      try {
        // LIMIT 2: if one database somehow holds two councils the code is
        // ambiguous, and a guess would be a wrong guess. Better to say nothing
        // ran than to run one council's background work under another's identity.
        const r = await probe.query(`SELECT code FROM platform.council WHERE is_active ORDER BY created_at LIMIT 2`);
        if (r.rowCount === 1) {
          this.derivedCouncil = String(r.rows[0].code).toUpperCase();
          this.log.warn(
            `Neither TENANT_REGISTRY nor DEFAULT_COUNCIL is set, so background work had no council to run for. `
            + `Using '${this.derivedCouncil}', read from platform.council in the database DATABASE_URL points at. `
            + `Set DEFAULT_COUNCIL=${this.derivedCouncil} to make that explicit — the council code also keys the `
            + `encryption of stored secrets, and it should not be something this process re-infers every boot.`);
        } else if ((r.rowCount ?? 0) > 1) {
          this.log.error(
            `DATABASE_URL points at a database holding more than one council, and neither TENANT_REGISTRY nor `
            + `DEFAULT_COUNCIL is set, so the council code is ambiguous. Background work — the job worker, the `
            + `maintenance sweep, notifications, retention — is NOT running and will not run until one of them `
            + `names the council to run for.`);
        }
      } catch {
        // Almost always "relation platform.council does not exist", on a database
        // that has not been migrated yet. Retried on the backoff above.
      } finally {
        await probe.end().catch(() => undefined);
        this.deriveInFlight = null;
      }
      return this.derivedCouncil;
    })();
    return this.deriveInFlight;
  }

  /** Say — at error level, and keep saying it — that nothing is running. */
  private warnNoBackgroundCouncils(): void {
    if (Date.now() < this.nextNoCouncilWarnAt) return;
    this.nextNoCouncilWarnAt = Date.now() + 300_000;   // every five minutes, indefinitely
    this.log.error(
      'NO COUNCIL IS CONFIGURED FOR BACKGROUND WORK. The API will still serve requests, but the job worker and the '
      + 'maintenance sweep have nothing to iterate: migration loads will sit at "queued" for ever, notifications will '
      + 'never send, and no retention, session or housekeeping sweep will run. '
      + (process.env.DATABASE_URL_TEMPLATE
        ? 'DATABASE_URL_TEMPLATE cannot enumerate its own councils — set DEFAULT_COUNCIL, or set TENANT_REGISTRY, or give each council its own worker process.'
        : 'Set DEFAULT_COUNCIL (or TENANT_REGISTRY) in the environment.'));
  }

  /**
   * The OTHER registry codes that resolve to the same database as `council`.
   * Only the explicit registry can say this; template and single-database
   * modes have one code per database by construction. Used where a value was
   * bound to the code a request arrived under and is read back under another
   * name for the same council (see SecretStore.readOrNull).
   */
  aliasesOf(council: string): string[] {
    const code = String(council || '').toUpperCase();
    const mine = this.registry[code];
    if (!mine) return [];
    return Object.keys(this.registry).filter((c) => c !== code && this.registry[c] === mine);
  }

  /**
   * Cheap liveness check for the readiness probe: can we actually reach this
   * council's database right now? Deliberately its own short timeout — a
   * readiness probe that hangs for 30 seconds is as useless as one that lies.
   */
  async ping(council: string, timeoutMs = 2_000): Promise<boolean> {
    try {
      await Promise.race([
        this.query(council, 'SELECT 1'),
        new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), timeoutMs)),
      ]);
      return true;
    } catch {
      return false;
    }
  }

  /** Pool saturation, for /metrics — the first number to look at under load. */
  poolStats(): Array<{ council: string; total: number; idle: number; waiting: number }> {
    return [...this.pools.entries()].map(([council, p]) => ({
      council, total: p.totalCount, idle: p.idleCount, waiting: p.waitingCount,
    }));
  }

  getPool(council: string): Pool {
    this.assertValidCouncil(council);
    const code = council.toUpperCase();
    let pool = this.pools.get(code);
    if (!pool) {
      pool = new Pool({
        connectionString: this.resolveConnectionString(council),
        // Sized for many councils sharing an app tier while supporting bursts.
        // At high concurrency you run MANY app instances behind a load balancer,
        // each with a bounded pool, in front of a connection pooler (PgBouncer)
        // — so keep per-instance `max` modest; the pooler multiplexes to Postgres.
        max: Number(process.env.PG_POOL_MAX ?? 20),
        idleTimeoutMillis: Number(process.env.PG_IDLE_MS ?? 30_000),
        connectionTimeoutMillis: Number(process.env.PG_CONNECT_MS ?? 10_000),
        // Safety valves so one slow/stuck query can't pin a connection forever
        // under load (a connection held is a connection no one else can use).
        statement_timeout: Number(process.env.PG_STATEMENT_TIMEOUT_MS ?? 30_000),
        query_timeout: Number(process.env.PG_QUERY_TIMEOUT_MS ?? 30_000),
        idle_in_transaction_session_timeout: Number(process.env.PG_IDLE_TX_MS ?? 30_000),
        keepAlive: true,
        application_name: `lgerp-api:${code}`,
      });
      // Don't let a background client error crash the process under load.
      pool.on('error', (err) => new Logger('TenantService').error(`Idle client error (${code}): ${err.message}`));
      this.pools.set(code, pool);
    }
    return pool;
  }

  /** Run a query on the council's pool. */
  async query<T = any>(council: string, text: string, params: any[] = []): Promise<T[]> {
    const res = await this.getPool(council).query(text, params);
    return res.rows as T[];
  }

  /**
   * Run work inside a transaction with the acting user set as a GUC so audit
   * triggers can attribute the change (SET LOCAL app.current_user_id).
   */
  async withUser<T>(council: string, userId: string | null, fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.getPool(council).connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT set_config($1, $2, true)', ['app.current_user_id', userId ?? '']);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async onModuleDestroy() {
    await Promise.all([...this.pools.values()].map((p) => p.end()));
  }
}
