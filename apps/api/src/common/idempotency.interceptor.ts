import { CallHandler, ExecutionContext, Injectable, NestInterceptor, ConflictException } from '@nestjs/common';
import { Observable, of } from 'rxjs';
import { concatMap, catchError } from 'rxjs/operators';
import { TenantService } from '../database/tenant.service';

/**
 * IdempotencyInterceptor — the server side of offline-safe writes.
 *
 * When the client (web app or native mobile) replays a queued mutation from its
 * offline outbox, it carries the `Idempotency-Key` it generated when the action
 * was first taken. This interceptor makes replays safe:
 *
 *   - the FIRST time a key is seen, it claims the key (`processing`), runs the
 *     handler, and stores the response (`completed`);
 *   - a REPLAY of a completed key returns the STORED response without running the
 *     handler again — so a write can never double-post, however many times a
 *     flaky link makes the client retry;
 *   - a replay that arrives while the first is still in flight gets 409 so the
 *     client simply retries a moment later.
 *
 * Only mutating verbs with a key are touched; everything else passes straight
 * through, so nothing that exists today changes behaviour unless a key is sent.
 *
 * ## The key is scoped to the caller, and that is a security property
 *
 * The key is a value the CLIENT chooses, the stored `response_body` is whatever
 * the handler returned, and the replay path hands that stored body back to
 * whoever presents the key. Stored under the bare key, an idempotency record is
 * therefore a BEARER TOKEN for somebody else's response: a resident who
 * presented another resident's key was handed their service request — its id,
 * its reference number, everything the create call answered with — and their own
 * write silently never happened, because the server believed it had already run
 * it. Two residents whose apps happened to mint the same key would have done the
 * same thing to each other by accident.
 *
 * So the stored key is `<principal>|<key>`, and the principal comes from the
 * request, never from the body: the resident's customer id, or the staff user
 * id, or `anon` for the routes that have no session yet. Nest runs guards BEFORE
 * interceptors, so both principals are already attached by the time this runs.
 * Two people can now use the same key for their own writes without ever seeing
 * each other's, and a replay still works exactly as before for the person who
 * made the original call — which is the whole point of the feature.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(private readonly tenant: TenantService) {}

  private static readonly MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
  // Keys older than this are pruned opportunistically — replays happen soon
  // after reconnecting, so a completed key is only needed for a short window.
  private static readonly PRUNE_DAYS = 7;

  async intercept(ctx: ExecutionContext, next: CallHandler): Promise<Observable<any>> {
    const req = ctx.switchToHttp().getRequest();
    const res = ctx.switchToHttp().getResponse();
    const method = String(req.method || 'GET').toUpperCase();
    const rawKey = req.headers['idempotency-key'] || req.headers['x-idempotency-key'];
    const key = Array.isArray(rawKey) ? rawKey[0] : rawKey;

    if (!key || !IdempotencyInterceptor.MUTATING.has(method)) return next.handle();

    const council = (req.headers['x-council-code'] as string) || process.env.DEFAULT_COUNCIL;
    // No tenant to record against → behave exactly as before (no idempotency).
    if (!council) return next.handle();
    // A key must look like a token we issued; ignore anything abusive so a
    // malformed header can never poison the table.
    if (typeof key !== 'string' || key.length < 8 || key.length > 200) return next.handle();

    const path = String(req.originalUrl || req.url || '').split('?')[0];
    const actingUser = req.user?.id && /^[0-9a-f-]{36}$/i.test(req.user.id) ? req.user.id : null;

    // Who is asking. `req.portal` is set by PortalAuthGuard (a resident),
    // `req.user` by the staff AuthGuard; both are controller/global guards, which
    // Nest runs before interceptors. Neither is ever read from the request body,
    // so a caller cannot nominate somebody else's namespace.
    const principal = req.portal?.customerId ? `c:${req.portal.customerId}`
      : actingUser ? `u:${actingUser}`
        // No session (registration, sign-in). Anonymous callers share a namespace,
        // which is safe because they cannot receive each other's replays without
        // also guessing each other's randomly minted keys — and the routes that
        // reach here with no session return no personal data to replay.
        : 'anon';
    const storedKey = `${principal}|${key}`;

    // Try to CLAIM the key atomically. INSERT … ON CONFLICT DO NOTHING means
    // exactly one concurrent request wins the claim; the others see no inserted
    // row and fall through to read the existing record.
    let claimed = false;
    try {
      const ins = await this.tenant.query<any>(council,
        `INSERT INTO platform.idempotency_key (key, method, path, status, acting_user)
         VALUES ($1,$2,$3,'processing',$4) ON CONFLICT (key) DO NOTHING RETURNING key`,
        [storedKey, method, path, actingUser]);
      claimed = ins.length > 0;
    } catch {
      // If the idempotency store is unavailable for any reason, never block the
      // actual request — fall back to normal (at-least-once) behaviour.
      return next.handle();
    }

    if (!claimed) {
      const existing = (await this.tenant.query<any>(council,
        `SELECT status, response_status AS "responseStatus", response_body AS "responseBody" FROM platform.idempotency_key WHERE key=$1`, [storedKey]))[0];
      if (existing?.status === 'completed') {
        // Replay: return the stored outcome, do NOT run the handler again.
        res.status(existing.responseStatus || 200);
        if (typeof res.setHeader === 'function') res.setHeader('Idempotent-Replay', 'true');
        return of(existing.responseBody);
      }
      // Still processing elsewhere — ask the client to retry shortly.
      throw new ConflictException('This action is already being processed — please try again in a moment.');
    }

    // We own the key: run the handler once, then persist its result.
    this.prune(council);
    return next.handle().pipe(
      // concatMap, NOT tap. tap's callback may be declared async but rxjs never
      // awaits it, so the response went back to the client while the row was
      // still 'processing'. An offline outbox replays the moment the link comes
      // back, which is precisely that window: the replay found 'processing' and
      // was answered 409 "already being processed", on a write that had in fact
      // finished. Self-healing, because the client retries, but it is a spurious
      // failure on the one feature whose whole promise is that a retry is safe,
      // and under load it is reproducible (the release gate caught it).
      // concatMap sequences the completion write INTO the response stream, so
      // the client cannot learn the write succeeded before the key says so.
      concatMap(async (body) => {
        const status = res.statusCode || (method === 'POST' ? 201 : 200);
        try {
          await this.tenant.query(council,
            `UPDATE platform.idempotency_key SET status='completed', response_status=$2, response_body=$3, completed_at=now() WHERE key=$1`,
            [storedKey, status, body === undefined ? null : JSON.stringify(body)]);
        } catch { /* best-effort: the write itself already succeeded */ }
        return body;
      }),
      catchError((err) => {
        const status = Number(err?.status) || 500;
        /* The handler's OWN response, not a sentence pulled out of it. The
           stored body used to be rebuilt as `{ message }`, which quietly threw
           away every other field a refusal carries — and one of them is now
           load-bearing: a 403 that says `stepUpRequired` is what tells the app
           to ask for the password rather than print the message as an error. A
           replay that dropped it turned an answerable question into a dead
           end. */
        const body = (err?.response && typeof err.response === 'object')
          ? err.response
          : { message: err?.response?.message || err?.message || 'Request failed' };

        /* ---- NOT EVERY 4xx IS A DETERMINISTIC REJECTION ------------------
         * This used to store every 4xx, reasoning that a request which failed
         * once will always fail and the client should be told so without the
         * handler running again. That is true of a malformed body, and it is
         * exactly wrong for the refusals whose whole purpose is to say "do
         * this one thing and send it again":
         *
         *   403 + stepUpRequired  confirm your password, then retry
         *   401                   sign in, then retry
         *   409                   something was in the way, try in a moment
         *   429                   you are going too fast, try in a moment
         *
         * The retry after a step-up carries a byte-for-byte identical body, so
         * the client reuses the same key — and the stored refusal was replayed
         * at it for ever. Measured in a browser: a resident confirmed their
         * password, the direct debit was submitted again, and the server handed
         * back the refusal it had cached three seconds earlier without ever
         * running the handler. The prompt reappeared and the mandate could
         * never be set up.
         *
         * Releasing the key for these is safe in the way that matters: a write
         * that was refused created nothing, so there is nothing a second run
         * could duplicate. Every other 4xx is still stored, so a genuinely
         * malformed replay is still answered without touching the database. */
        const inviteToRetry = status === 401 || status === 409 || status === 429
          || (status === 403 && (body as any)?.stepUpRequired === true);
        const finish = status >= 400 && status < 500 && !inviteToRetry
          ? this.tenant.query(council, `UPDATE platform.idempotency_key SET status='completed', response_status=$2, response_body=$3, completed_at=now() WHERE key=$1`,
              [storedKey, status, JSON.stringify(body)])
          : this.tenant.query(council, `DELETE FROM platform.idempotency_key WHERE key=$1`, [storedKey]);
        return finish.catch(() => undefined).then(() => { throw err; }) as any;
      }),
    );
  }

  /** Best-effort, fire-and-forget prune of stale keys (keeps the table bounded). */
  private prune(council: string) {
    this.tenant.query(council,
      `DELETE FROM platform.idempotency_key WHERE created_at < now() - ($1 || ' days')::interval`,
      [String(IdempotencyInterceptor.PRUNE_DAYS)]).catch(() => undefined);
  }
}
