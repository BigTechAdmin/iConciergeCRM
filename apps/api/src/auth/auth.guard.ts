import { CanActivate, ExecutionContext, Injectable, UnauthorizedException, ForbiddenException, ServiceUnavailableException, HttpException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthService } from './auth.service';
import { IS_PUBLIC, PASSWORD_CHANGE_ALLOWED, PERMISSION, PERM_MODULE, PERM_SCOPE, hasPermission } from './auth.decorators';
import { resolveCouncilCode } from '../common/council.decorator';
import { ModulesService } from '../config/modules.service';

/**
 * Global guard: every request must carry a valid session token (except routes
 * marked @Public, e.g. login and health). The token comes from the
 * `Authorization: Bearer …` header, or a `?token=` query param for links opened
 * in a new tab (printable notices, CSV exports). Routes marked
 * @RequirePermission(…) additionally check the signed-in user's permissions.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  private static readonly clientHits = new Map<string, number[]>();

  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthService,
    private readonly modules: ModulesService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()]);
    if (isPublic) return true;

    const req = ctx.switchToHttp().getRequest();
    const council = resolveCouncilCode(req);
    const auth = req.headers['authorization'] as string | undefined;
    const bearer = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : undefined;
    if (!council) throw new UnauthorizedException('Not signed in');

    // Primary path: the session bearer token. Secondary path (for links opened
    // in a new browser tab — print/export/file downloads): a short-lived, signed
    // download ticket in `?dl=`, honoured ONLY for safe read requests so a leaked
    // URL can never mutate data. The long-lived session token is never accepted
    // from the URL.
    const method = String(req.method || 'GET').toUpperCase();
    const isRead = method === 'GET' || method === 'HEAD';
    const dl = req.query?.dl as string | undefined;
    /* ====================================================================
     * "I DO NOT KNOW THIS TOKEN" AND "I COULD NOT READ THE SESSION TABLE" ARE
     * NOT THE SAME ANSWER, AND THIS USED TO GIVE THEM THE SAME ONE.
     *
     * `validate()` reads platform.app_session. Every failure of that read - the
     * database stopped, the pool exhausted, a statement timeout, a table missing
     * after a half-applied upgrade - was flattened by `.catch(() => null)` into
     * "no user", which was then worded as an expired session.
     *
     * So the way a council experiences PostgreSQL going down mid-morning is:
     * every screen in the staff app throws every officer to the sign-in page
     * saying their session expired; they sign in; the sign-in box says
     * "Something went wrong. Please try again". Nothing anywhere on the screen
     * contains the word DATABASE, and the browser then unmounts the workspace, so
     * whatever they were typing is gone too.
     *
     * A 503 with the actual reason costs nothing and is the difference between an
     * officer ringing IT with "the database is down" and ringing them with "it
     * keeps logging me out".
     * ================================================================== */
    let user: any = null;
    let unreachable = false;
    const known = async (p: Promise<any>) => {
      try { return await p; } catch (e: any) {
        /* ANY HttpException is a DELIBERATE ANSWER and is not this.
           The first version of this tested for Unauthorized and Forbidden, which
           was too narrow: the tenant layer refuses a forged or unknown council
           code with a BadRequest or a NotFound, thrown while resolving the pool
           the session lookup needs, and those were then reported to an attacker
           probing council codes as "LGERP cannot reach its database" - which is
           both wrong and a small disclosure about the state of the server.
           An HttpException means a piece of this product decided something. Only
           what is left - a connection refused, a pool timeout, a missing table -
           is the machinery underneath having failed. */
        if (e instanceof HttpException) return null;
        unreachable = true;
        return null;
      }
    };
    if (bearer) {
      user = await known(this.auth.validate(council, bearer));
    } else if (dl && isRead) {
      user = await known(this.auth.validateDownloadTicket(council, dl));
    }
    if (!user && unreachable) {
      throw new ServiceUnavailableException(
        'iConciergeCRM cannot reach its database, so it cannot check who you are. You have not been signed out. '
        + 'Check that the PostgreSQL service is running on this server, then try again.');
    }
    if (!user) throw new UnauthorizedException(bearer || dl ? 'Session expired — please sign in again' : 'Not signed in');
    req.user = user;

    /* AN INTEGRATION CLIENT'S THROUGHPUT LIMIT (0331). Requests per minute,
       per client, per server, as published in the OpenAPI document. Over it,
       429 with Retry-After, which every HTTP client library understands. */
    if (user.integration) {
      const limit = user.integration.rateLimit;
      const now = Date.now();
      const key = `${council}:${user.integration.clientId}`;
      const hits = (AuthGuard.clientHits.get(key) || []).filter((t) => now - t < 60_000);
      const res = ctx.switchToHttp().getResponse();
      if (hits.length >= limit) {
        const retry = Math.max(1, Math.ceil((60_000 - (now - hits[0])) / 1000));
        res?.setHeader?.('Retry-After', String(retry));
        res?.setHeader?.('X-RateLimit-Limit', String(limit));
        res?.setHeader?.('X-RateLimit-Remaining', '0');
        throw new HttpException({ statusCode: 429, error: 'Too Many Requests', message: `This integration client is limited to ${limit} requests a minute. Try again in ${retry} seconds.` }, 429);
      }
      hits.push(now);
      AuthGuard.clientHits.set(key, hits);
      res?.setHeader?.('X-RateLimit-Limit', String(limit));
      res?.setHeader?.('X-RateLimit-Remaining', String(Math.max(0, limit - hits.length)));
    }

    // A forced password change is a SERVER rule, not a screen.
    //
    // The default administrator ships with a documented password and
    // must_change_password = true. Until now that flag was read only by the
    // browser: the API issued a full session token at login and honoured it for
    // every route, so the documented default credential yielded a
    // fully-privileged token to anyone willing to use curl instead of the web
    // app. The flag now actually gates the session.
    //
    // The allow-list is the smallest set that lets somebody finish the change
    // and leave: POST /api/auth/change-password (the whole point),
    // GET /api/auth/me (the app asks who it is talking to) and
    // POST /api/auth/logout (they must always be able to walk away). Anything
    // else answers 403 with a message that says what to do — never 401, which
    // the clients treat as "session expired" and would send them back to a
    // login that succeeds and lands them in the same place.
    if (user.mustChange) {
      const allowed = this.reflector.getAllAndOverride<boolean>(PASSWORD_CHANGE_ALLOWED, [ctx.getHandler(), ctx.getClass()]);
      if (!allowed) {
        throw new ForbiddenException('You must change your password before you can use the system.');
      }
    }

    // An explicit @RequirePermission wins; otherwise derive one from the
    // controller's @PermModule tag + the HTTP verb (reads → .view, writes → .edit)
    // so every mutating endpoint is gated by default.
    let required = this.reflector.getAllAndOverride<string>(PERMISSION, [ctx.getHandler(), ctx.getClass()]);
    const mod = this.reflector.getAllAndOverride<string>(PERM_MODULE, [ctx.getHandler(), ctx.getClass()]);
    const scope = this.reflector.getAllAndOverride<string>(PERM_SCOPE, [ctx.getHandler(), ctx.getClass()]);

    /* ====================================================================
     * A MODULE SWITCHED OFF HAS TO BE OFF, NOT MERELY HIDDEN.
     *
     * The staff app hides the menu entries of a module a council has switched
     * off. Hiding is a presentation decision and this is not: an officer with a
     * bookmark, an old tab, a saved report pointing at the module, or curl,
     * would otherwise still be working inside a module the council believes it
     * has turned off, and still writing records into it. The resident side
     * learned this already — its switches are asserted in the service, not
     * drawn in the app — and this is the same rule applied to the other app.
     *
     * It sits HERE because @PermModule is the only thing that already knows
     * which module a route belongs to. Deriving it any other way (a path
     * prefix, a controller name) would leave routes that fell through the
     * derivation answering happily inside a module that is off, which is the
     * failure this exists to prevent.
     *
     * The message names the module and says who can turn it back on, because
     * "forbidden" on a screen that worked yesterday reads as a broken product
     * rather than as a decision somebody made.
     *
     * It is checked BEFORE the permission, so an officer who has neither is
     * told the useful thing: the module is off for everybody, not that they
     * personally lack a permission they would gain nothing by being granted.
     * ================================================================== */
    if (mod && !(await this.modules.staffOn(council, mod))) {
      throw new ForbiddenException(
        `${this.modules.staffLabel(mod)} is switched off for this council. `
        + 'An administrator can switch it back on under Administration, Modules.',
      );
    }

    if (!required) {
      if (mod) {
        // Access tiers per module: reads need <mod>.view, ordinary writes need
        // <mod>.edit, and DELETE needs <mod>.delete — so a role can be granted
        // "add & edit" WITHOUT the power to delete. A module Administrator
        // (<mod>.*) covers all three via the wildcard. An explicit
        // @RequirePermission on a route still wins over this derivation.
        const method = String(req.method || 'GET').toUpperCase();
        const tier = method === 'DELETE' ? 'delete'
          : (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') ? 'view'
          : 'edit';
        required = `${scope || mod}.${tier}`;
      }
    }
    if (required && !hasPermission(user.permissions, required)) {
      throw new ForbiddenException(`You don't have permission to do this (${required} required)`);
    }
    return true;
  }
}
