import { CanActivate, ExecutionContext, HttpException, HttpStatus, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createHash } from 'crypto';

/**
 * Lightweight, dependency-free rate limiting for abuse-prone endpoints —
 * especially the UNAUTHENTICATED public surfaces (resident registration, public
 * consultation views, comment/response submission) and the sensitive staff
 * actions (Send SMS, Generate Password).
 *
 * Decorate a handler with `@RateLimit({ limit, windowMs, scope })` and this
 * global guard enforces a per-instance sliding window. Like the portal login
 * throttle it is best-effort and per-process: behind a load balancer the
 * authoritative limiting belongs at the gateway/WAF or a shared store (Redis) —
 * see SCALING.md. The key map is size-bounded so a flood of distinct keys can
 * never leak memory.
 *
 * Keying:
 *   scope 'ip'   (default) → council : route : client IP     (for public routes)
 *   scope 'user'           → council : route : principal id   (for signed-in routes)
 */
export type RateLimitOpts = { limit: number; windowMs?: number; scope?: 'ip' | 'user' };
export const RATE_LIMIT_KEY = 'rateLimit';
export const RateLimit = (opts: RateLimitOpts) => SetMetadata(RATE_LIMIT_KEY, opts);

function clientIp(req: any): string {
  // req.ip is populated by Express (respecting `trust proxy` when configured).
  // Fall back to the raw socket address; never trust a client-supplied header
  // unless the platform has been explicitly told to trust its proxy.
  return (req.ip as string) || req.socket?.remoteAddress || 'unknown';
}

/**
 * Identify the caller for a 'user'-scoped limit WITHOUT a database lookup.
 *
 * This guard is global, and Nest runs global guards before controller-scoped
 * ones — so neither `req.user` (set by the global AuthGuard, which is registered
 * after this one) nor `req.portal` (set by the controller-scoped PortalAuthGuard)
 * exists yet. The previous code read those properties, found them undefined, and
 * silently fell back to a client-supplied `x-acting-user` header: every
 * user-scoped limit in the system was therefore either unkeyed or trivially
 * evaded by rotating a header value.
 *
 * The bearer token is available on the raw request before any guard has run, is
 * stable for the life of a session, and cannot be set to another person's bucket
 * without holding their token. We key on a hash of it — the token itself never
 * enters the map, so a heap dump is not a session-stealing opportunity.
 *
 * One session per limit rather than one user per limit: a staff member signed in
 * on a laptop and a phone gets two buckets. That is a deliberate, minor
 * loosening in exchange for keying that is correct and free.
 */
function principalKey(req: any): string {
  const auth = req.headers?.authorization;
  if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) {
    const token = auth.slice(7).trim();
    if (token) return 's:' + createHash('sha256').update(token).digest('hex').slice(0, 32);
  }
  // Guards that HAVE run (route-scoped) may have populated these; use them if so.
  if (req.portal?.accountId) return 'p:' + req.portal.accountId;
  if (req.user?.id) return 'u:' + req.user.id;
  return 'ip:' + clientIp(req);
}

@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  private hits = new Map<string, number[]>();
  private static readonly MAX_KEYS = 50_000;

  canActivate(ctx: ExecutionContext): boolean {
    const cfg = this.reflector.get<RateLimitOpts | undefined>(RATE_LIMIT_KEY, ctx.getHandler());
    if (!cfg) return true;   // only guards annotated routes
    const req = ctx.switchToHttp().getRequest();
    const now = Date.now();
    const win = cfg.windowMs ?? 60_000;

    const council = (req.headers['x-council-code'] as string) || process.env.DEFAULT_COUNCIL || '-';
    const route = `${ctx.getClass().name}.${ctx.getHandler().name}`;
    const who = cfg.scope === 'user' ? principalKey(req) : clientIp(req);
    const key = `${council}:${route}:${who}`;

    // Size-bound the map: drop keys with no recent hits; if still over budget under
    // a sustained flood of fresh keys, reset rather than grow unbounded.
    if (this.hits.size > RateLimitGuard.MAX_KEYS) {
      for (const [k, ts] of this.hits) if (!ts.some((t) => now - t < win)) this.hits.delete(k);
      if (this.hits.size > RateLimitGuard.MAX_KEYS) this.hits.clear();
    }

    const recent = (this.hits.get(key) || []).filter((t) => now - t < win);
    recent.push(now);
    this.hits.set(key, recent);
    if (recent.length > cfg.limit) {
      throw new HttpException('Too many requests — please slow down and try again shortly.', HttpStatus.TOO_MANY_REQUESTS);
    }
    return true;
  }
}
