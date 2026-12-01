import { Body, Controller, Get, Post, Patch, Delete, Param, Query, Req, Res, HttpCode, UnauthorizedException, ForbiddenException } from '@nestjs/common';
import { CSRF_HEADER, corsPolicy, originAllowed, readCookie, requestIsSecure, sessionCookieHeader, sessionCookieName, sessionCookiesEnabled } from '../common/transport-policy';
import { environment } from '../config/environment';
import { Council } from '../common/council.decorator';
import { AuthService } from './auth.service';
import { Public, PasswordChangeAllowed, RequirePermission, CurrentUser } from './auth.decorators';
import { RateLimit } from '../common/rate-limit.guard';

/**
 * Sign-in is unauthenticated and costs a bcrypt verification INSIDE the database
 * — so it burns a pooled connection and database CPU, not app-tier CPU, and you
 * cannot add API instances to make it cheaper. It was protected only by an
 * in-memory per-username counter, and a credential-stuffing run spreads across
 * usernames, so that counter never fired and every attempt reached pgcrypto:
 * the cheapest way to saturate the database from the outside.
 *
 * The per-IP cap here is deliberately generous — invisible to real users and to
 * the test suites, while cutting an automated run by orders of magnitude. The
 * authoritative limit for an internet-facing deployment still belongs at the
 * gateway/WAF, which can see all instances at once.
 */
const LOGIN_RATE = { limit: Number(process.env.AUTH_LOGIN_RATE_LIMIT ?? 100), windowMs: 60_000, scope: 'ip' as const };

@Controller('api/auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public() @RateLimit(LOGIN_RATE) @Post('login')
  login(@Council() c: string, @Body() b: any, @Req() req: any) {
    return this.auth.login(c, b?.username, b?.password, req.headers['user-agent']);
  }
  // The three routes below stay reachable while an account is still under a
  // forced password change — see PasswordChangeAllowed. Everything else in the
  // API answers 403 for such a session.
  @PasswordChangeAllowed() @Get('me') me(@CurrentUser() u: any) { return u; }
  /** Mint a short-lived ticket for a file/print/export link opened in a new tab,
   *  so the long-lived session token never appears in a URL. */
  @Get('download-ticket') downloadTicket(@Council() c: string, @CurrentUser() u: any) {
    return this.auth.mintDownloadTicket(c, u.id);
  }
  @PasswordChangeAllowed() @Post('logout') logout(@Council() c: string, @Req() req: any, @Res({ passthrough: true }) res: any) {
    const auth = req.headers['authorization'] as string | undefined;
    const token = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : undefined;
    /* Build 56: signing out also clears the session cookie. */
    res.setHeader('Set-Cookie', sessionCookieHeader(sessionCookieName(c), null, { secure: requestIsSecure(req), maxAgeSeconds: 0 }));
    return this.auth.logout(c, token || '');
  }

  /* ---- Build 56 (remediation plan SEC-03): the session in an HttpOnly cookie ----
   * See common/transport-policy.ts. ADOPT puts the signed-in session (the Bearer
   * token on this request) into an HttpOnly cookie scoped to /api/auth; RESTORE
   * gives the token back to the staff app after a reload, from the cookie, only
   * with the CSRF header and from an allowed origin. The staff app then holds the
   * token in memory and never in localStorage. SESSION_COOKIES=off turns both
   * off, and the staff app falls back to keeping the token as before. */
  @PasswordChangeAllowed() @Post('session/adopt') @HttpCode(200)
  adoptSession(@Council() c: string, @Req() req: any, @Res({ passthrough: true }) res: any) {
    if (!sessionCookiesEnabled()) return { cookie: false, reason: 'Session cookies are switched off on this server (SESSION_COOKIES=off).' };
    if (String(req.headers[CSRF_HEADER] || '') !== '1') throw new ForbiddenException('The session request is missing its CSRF header.');
    const auth = req.headers['authorization'] as string | undefined;
    const token = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    if (!token) throw new UnauthorizedException('Not signed in');
    const maxAge = Number(process.env.SESSION_COOKIE_MAX_AGE || 12 * 3600);
    res.setHeader('Set-Cookie', sessionCookieHeader(sessionCookieName(c), token, { secure: requestIsSecure(req), maxAgeSeconds: maxAge }));
    return { cookie: true };
  }
  @Public() @RateLimit(LOGIN_RATE) @Post('session') @HttpCode(200)
  async restoreSession(@Council() c: string, @Req() req: any, @Res({ passthrough: true }) res: any) {
    if (!sessionCookiesEnabled()) throw new UnauthorizedException('Session cookies are switched off on this server.');
    if (String(req.headers[CSRF_HEADER] || '') !== '1') throw new ForbiddenException('The session request is missing its CSRF header.');
    const origin = req.headers.origin as string | undefined;
    const host = (process.env.TRUST_PROXY && req.headers['x-forwarded-host']) || req.headers.host || '';
    if (origin && !originAllowed(origin, String(host).split(',')[0].trim(), corsPolicy(), environment().isProduction)) throw new ForbiddenException('This origin may not restore a session.');
    const name = sessionCookieName(c);
    const token = readCookie(req, name);
    const user = token ? await this.auth.validate(c, token) : null;
    if (!token || !user) {
      res.setHeader('Set-Cookie', sessionCookieHeader(name, null, { secure: requestIsSecure(req), maxAgeSeconds: 0 }));
      throw new UnauthorizedException('Not signed in');
    }
    return { token };
  }
  @PasswordChangeAllowed() @Post('change-password') changePassword(@Council() c: string, @CurrentUser() u: any, @Body() b: any) {
    return this.auth.changePassword(c, u.id, b?.oldPassword, b?.newPassword);
  }

  /**
   * The password rules — and, optionally, a verdict on one candidate.
   *
   * ONE ROUTE, DELIBERATELY, and the reason is a product one rather than a
   * tidiness one. `db/securitytest.js` runs a census over every route this
   * application registers and requires anything reachable without a session to
   * be named in its OPEN_BY_DESIGN list with a written reason — so a new public
   * route is a reviewed edit rather than a decorator nobody notices. That is a
   * mechanism worth keeping cheap: two routes here would have meant two
   * entries, so the rules and the meter share one.
   *
   * POST rather than GET for the same reason a password never goes in a URL: a
   * query string is logged by every proxy, appears in browser history and rides
   * along in a Referer header. Send `{}` for the rules alone.
   *
   * PUBLIC because the two screens that need it have no session — resident
   * registration, and the staff forced-change step at first sign-in — and
   * because a rule kept secret is a rule people discover by failing. It
   * discloses no secret: the blocklist's SIZE, never its contents.
   *
   * RATE LIMITED harder than sign-in, which is the part worth thinking about.
   * Unthrottled, this is a free oracle for pruning a password list before ever
   * touching the sign-in endpoint. It answers from memory — no bcrypt, no reuse
   * lookup, see PasswordStore.strength — so it is cheap for us; the cap is there
   * to stop it being cheap for somebody else. Sixty a minute per address is far
   * more than a debounced form will ever ask for.
   */
  @Public() @RateLimit({ limit: Number(process.env.AUTH_PASSWORD_CHECK_RATE_LIMIT ?? 60), windowMs: 60_000, scope: 'ip' })
  @Post('password-check')
  async passwordCheck(@Council() c: string, @Body() b: any) {
    const policy = await this.auth.passwordPolicy(c);
    const candidate = typeof b?.password === 'string' ? b.password : null;
    if (candidate === null) return { policy };
    return {
      policy,
      strength: await this.auth.passwordStrength(c, candidate,
        Array.isArray(b?.identifiers) ? b.identifiers.filter((x: any) => typeof x === 'string').slice(0, 5) : []),
    };
  }
}

@Controller('api')
export class UsersController {
  constructor(private readonly auth: AuthService) {}

  @Get('roles') @RequirePermission('admin.users') roles(@Council() c: string) { return this.auth.listRoles(c); }
  // The acting user is threaded through every one of these because migration
  // 0188 audits the access-control tables, and the audit trigger reads the
  // actor from the session GUC that only `withUser` sets. Without it the
  // history would record every role grant as having been made by nobody.
  @Post('roles') @RequirePermission('admin.users') saveRole(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.auth.saveRole(c, b, u?.id || null); }
  @Get('users') @RequirePermission('admin.users') users(@Council() c: string) { return this.auth.listUsers(c); }
  @Post('users') @RequirePermission('admin.users') saveUser(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.auth.saveUser(c, u?.id || null, b); }
  /** Complete the password-policy transition deliberately: ask everybody whose
   *  password predates it to choose a new one at their next sign-in. Body
   *  `{ all: true }` widens it to every account. See
   *  AuthService.requirePasswordChangeForAll for why this is a button rather
   *  than something the upgrade does on its own. */
  @Post('users/require-password-change') @RequirePermission('admin.users')
  requirePasswordChange(@Council() c: string, @CurrentUser() u: any, @Body() b: any) {
    return this.auth.requirePasswordChangeForAll(c, u?.id || null, { onlyLegacy: b?.all !== true });
  }
  /** The staff record a sign-in opens in My Workspace (crm-2026-11-05c). */
  @Get('staff-records') @RequirePermission('admin.users') staffRecords(@Council() c: string, @Query('q') q?: string) { return this.auth.staffRecordChoices(c, q); }
  @Post('users/:id/staff-record') @RequirePermission('admin.users') linkStaffRecord(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.auth.linkStaffRecord(c, u?.id || null, id, b || {}); }
  @Post('users/:id/reset-password') @RequirePermission('admin.users') resetPw(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.auth.resetPassword(c, id, b?.password, u?.id || null); }
  @Patch('users/:id/active') @RequirePermission('admin.users') setActive(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string, @Body() b: any) { return this.auth.setActive(c, id, b?.isActive !== false, u?.id || null); }
  @Delete('users/:id') @RequirePermission('admin.users') deleteUser(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string) { return this.auth.deleteUser(c, u?.id || null, id); }
  @Get('login-events') @RequirePermission('admin.users') loginEvents(@Council() c: string, @Query('q') q?: string, @Query('limit') limit?: string) { return this.auth.loginEvents(c, { q, limit: Number(limit) || 200 }); }
  @Get('online-users') @RequirePermission('admin.users') onlineUsers(@Council() c: string) { return this.auth.onlineUsers(c); }
}
