import { Injectable, Logger, UnauthorizedException, BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { randomBytes, createHash, createHmac, timingSafeEqual } from 'crypto';
import { TenantService } from '../database/tenant.service';
import { CacheService, CACHE_NS, CACHE_TTL } from '../common/cache.service';
import { staffDownloadTicketKey } from '../common/ticket-keys';
import { TtlCache } from '../common/ttl-cache';
import { MfaService } from '../identity/mfa.service';
import { AuthPolicyService } from '../identity/auth-policy.service';
import { OidcService, SsoIdentity } from '../identity/oidc.service';
import { passwords } from '../identity/password-store';

const SESSION_HOURS = 12;
// A sign-in that has passed the FIRST factor but not yet the second holds one of
// these instead of a session token. Five minutes is long enough to find a phone
// and read a code, short enough that leaving it on a screen is not a session.
const MFA_CHALLENGE_SECONDS = 300;
// Short-lived "download ticket" for file/print/export links opened outside fetch
// (a new browser tab), so the long-lived session token never travels in a URL.
// The ticket is a signed council|user|expiry, good for a few minutes, and the
// guard only honours it for GET requests (never a state change).
const DOWNLOAD_TICKET_SECONDS = 300;
/** The domain word every staff download ticket signs, so its purpose travels
 *  inside the signature rather than being inferred from where it turned up. */
const TICKET_DOMAIN = 'dl';
// Failed-login lockout: after MAX_FAILED wrong passwords the account is locked
// for LOCK_MINUTES. A successful sign-in resets the counter.
const MAX_FAILED = 5;
const LOCK_MINUTES = 15;
// Lightweight in-memory throttle: cap login attempts per key (council:username)
// within a sliding window, to blunt rapid brute-force bursts on a single instance.
const THROTTLE_MAX = 20;
const THROTTLE_WINDOW_MS = 60_000;
// The throttle map is keyed by a value the caller controls (the username they
// typed), so it MUST be size-bounded, or a run through a dictionary of usernames
// grows it without limit on an unauthenticated endpoint. Its two siblings (the
// resident login throttle and RateLimitGuard) were bounded; this one was not.
const THROTTLE_MAX_KEYS = 50_000;
// How often a session's last_seen_at is actually written. Every authenticated
// request used to issue this UPDATE — a second database round trip and a real
// row write, with the WAL and autovacuum churn that implies, on a small hot
// table — for a column whose only consumer ("who is online") works to a
// 15-minute window. Writing once a minute carries the same information.
const LAST_SEEN_WRITE_MS = Number(process.env.SESSION_TOUCH_MS ?? 60_000);

/**
 * Staff authentication + role-based access control. Passwords are hashed and
 * verified with pgcrypto (bcrypt) inside the database, so a plaintext password
 * is never handled here. Sessions are opaque bearer tokens; only a SHA-256 hash
 * of the token is stored, so the token can't be recovered from the database.
 */
@Injectable()
export class AuthService {
  private readonly log = new Logger('AuthService');

  constructor(
    private readonly tenant: TenantService,
    private readonly cache: CacheService,
    private readonly mfa: MfaService,
    private readonly policy: AuthPolicyService,
    private readonly oidc: OidcService,
  ) {
    // A multi-node deployment with a per-process ticket secret is a silent,
    // baffling failure: download and print links minted by one node fail
    // verification on every other node, so roughly (N-1)/N of them break with no
    // error that points at the cause. Say so at startup rather than leaving it
    // to be discovered in production.
    if (!process.env.DOWNLOAD_TICKET_SECRET) {
      this.log.warn(
        'DOWNLOAD_TICKET_SECRET is not set — a random per-process secret is in use. ' +
        'That is fine on a single machine, but if you run more than one API instance you MUST set the ' +
        'same value on every one of them or downloads, prints and exports will fail intermittently.');
    }
  }

  private hashToken(token: string) { return createHash('sha256').update(token).digest('hex'); }

  /**
   * Per-session note of when we last wrote last_seen_at, so the write can be
   * coalesced. Bounded, and losing it costs one extra write per session.
   */
  private readonly lastSeenWrites = new TtlCache<number>(50_000);

  /* HMAC key for STAFF download tickets, derived under its own domain label so it
     can never equal the resident media key however a council fills in its
     environment file. See apps/api/src/common/ticket-keys.ts, which explains why
     that stopped being a comment and became a derivation. Set
     DOWNLOAD_TICKET_SECRET in a multi-node deployment so every node can verify
     the others' tickets; otherwise a per-process random is fine, because a ticket
     lives a few minutes. */
  private readonly ticketSecret = staffDownloadTicketKey;

  private b64url(b: Buffer) { return b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }

  /** Mint a short-lived, GET-only ticket bound to this council + user. */
  mintDownloadTicket(council: string, userId: string): { ticket: string; expiresIn: number } {
    const exp = Math.floor(Date.now() / 1000) + DOWNLOAD_TICKET_SECONDS;
    /* `dl|` SAYS WHAT THIS TICKET IS FOR, inside what gets signed. It used to sign
       `COUNCIL|uid|exp` with no domain word, which is the one credential family in
       this product that resolves a STAFF principal with permissions from a URL
       parameter, and the only one that carried no statement of its own purpose.
       Every resident ticket tags itself (`nb|`, `wb|`, `cr|`, `gpa|`). This one
       now does too, so a message from another family cannot be mistaken for this
       one on its content as well as being unable to verify under this key. */
    const payload = this.b64url(Buffer.from(`${TICKET_DOMAIN}|${council.toUpperCase()}|${userId}|${exp}`, 'utf8'));
    const sig = this.b64url(createHmac('sha256', this.ticketSecret).update(payload).digest());
    return { ticket: `${payload}.${sig}`, expiresIn: DOWNLOAD_TICKET_SECONDS };
  }

  /** Verify a download ticket. Returns the bound user (with permissions) or null. */
  async validateDownloadTicket(council: string, ticket: string) {
    if (!ticket || ticket.indexOf('.') < 0) return null;
    const [payload, sig] = ticket.split('.');
    const expected = this.b64url(createHmac('sha256', this.ticketSecret).update(payload).digest());
    // constant-time compare
    const a = Buffer.from(sig || ''), b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    let decoded: string;
    try { decoded = Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'); } catch { return null; }
    const [domain, tc, uid, expStr] = decoded.split('|');
    if (domain !== TICKET_DOMAIN) return null;                     // not a staff download ticket
    if (!tc || !uid || !expStr) return null;
    if (tc !== council.toUpperCase()) return null;                 // ticket is council-bound
    if (Number(expStr) * 1000 < Date.now()) return null;           // expired
    const rows = await this.tenant.query<any>(council,
      `SELECT u.id, u.username, u.display_name AS "displayName", u.must_change_password AS "mustChange",
              r.code AS "roleCode", r.name AS "roleName", platform.user_permissions(u.id, r.permissions) AS permissions
         FROM platform.app_user u LEFT JOIN platform.app_role r ON r.id=u.role_id
        WHERE u.id=$1 AND u.is_active AND u.is_service_account=false`, [uid]);
    if (!rows[0]) return null;
    return { ...this.publicUser(rows[0]), permissions: rows[0].permissions || [] };
  }

  // Sliding-window in-memory attempt counter, keyed by council:username.
  private attempts = new Map<string, number[]>();
  private throttle(key: string) {
    const now = Date.now();
    // Size-bound before inserting: drop keys with no recent attempts, and if a
    // sustained flood of fresh usernames is still over budget, reset rather than
    // grow. Matches the behaviour of the portal throttle and RateLimitGuard.
    if (this.attempts.size > THROTTLE_MAX_KEYS) {
      for (const [k, ts] of this.attempts) if (!ts.some((t) => now - t < THROTTLE_WINDOW_MS)) this.attempts.delete(k);
      if (this.attempts.size > THROTTLE_MAX_KEYS) this.attempts.clear();
    }
    const recent = (this.attempts.get(key) || []).filter((t) => now - t < THROTTLE_WINDOW_MS);
    recent.push(now);
    this.attempts.set(key, recent);
    if (recent.length > THROTTLE_MAX) {
      throw new UnauthorizedException('Too many attempts — please wait a minute and try again.');
    }
  }

  async login(council: string, username: string, password: string, userAgent?: string) {
    if (!username || !password) throw new BadRequestException('Enter a username and password');
    this.throttle(`${council}:${username}`);
    const u = (await this.tenant.query<any>(council,
      `SELECT u.id, u.username, u.display_name AS "displayName", u.is_active AS "isActive", u.must_change_password AS "mustChange",
              u.locked_until AS "lockedUntil",
              (u.password_hash IS NOT NULL AND u.password_hash = crypt($2, u.password_hash)) AS "ok",
              u.mfa_enabled AS "mfaEnabled", u.external_subject IS NOT NULL AS "ssoLinked",
              u.local_login_always_allowed AS "breakGlass", u.password_changed_at AS "passwordChangedAt",
              r.code AS "roleCode", r.name AS "roleName", platform.user_permissions(u.id, r.permissions) AS permissions
         FROM platform.app_user u LEFT JOIN platform.app_role r ON r.id=u.role_id
        WHERE (u.username = $1 OR u.email = $1) AND u.is_service_account = false
        /* A USERNAME MATCH ALWAYS WINS.
         *
         * People sign in with their EMAIL ADDRESS, because that is the thing
         * they know. "Username" is a concept this product invented, and an
         * officer set up with a short username who types their full email
         * address instead was told "Incorrect username or
         * password" — which is true and useless, and is indistinguishable from
         * a forgotten password. Both columns are citext and both are UNIQUE, so
         * at most two rows can match and only one of them can be the username.
         *
         * Ordering by the username match, and taking one row, is what makes
         * this safe rather than merely convenient: if somebody's EMAIL happens
         * to equal somebody else's USERNAME, the username owns it. Nobody can
         * shadow another account by choosing an email address, which is the
         * whole reason this is not simply an OR. */
        ORDER BY (u.username = $1) DESC
        LIMIT 1`, [username, password]))[0];
    /* Build 34 (CRM compliance pack item 22): a failed sign-in is a sign-in
       event too. It goes on the sign-in report beside the successful ones and is
       forwarded to the council's SIEM. The name as typed, and the account when
       one matched; never the password. */
    const failed = () => this.tenant.query(council,
      `INSERT INTO platform.login_event (user_id, login_name, full_name, event, user_agent) VALUES ($1,$2,$3,'login_failed',$4)`,
      [u?.id || null, String(username).slice(0, 120), u?.displayName || null, userAgent || null]).catch(() => undefined);
    // Account locked? (checked before the password so a locked account can't be probed)
    if (u && u.lockedUntil && new Date(u.lockedUntil) > new Date()) {
      await failed();
      throw new UnauthorizedException(`Too many failed attempts — this account is locked for ${LOCK_MINUTES} minutes. Try again later or ask an administrator to reset it.`);
    }
    if (!u || !u.ok) {
      await failed();
      // Wrong password (or unknown user): count the failure and lock at the threshold.
      if (u) {
        const next = (await this.tenant.query<any>(council,
          `UPDATE platform.app_user
              SET failed_login_count = failed_login_count + 1,
                  locked_until = CASE WHEN failed_login_count + 1 >= $2 THEN now() + ($3 || ' minutes')::interval ELSE locked_until END
            WHERE id=$1 RETURNING failed_login_count, locked_until`,
          [u.id, MAX_FAILED, String(LOCK_MINUTES)]))[0];
        if (next?.locked_until && new Date(next.locked_until) > new Date()) {
          throw new UnauthorizedException(`Too many failed attempts — this account is now locked for ${LOCK_MINUTES} minutes.`);
        }
      }
      throw new UnauthorizedException('Incorrect username or password');
    }
    if (!u.isActive) throw new UnauthorizedException('This account has been deactivated');
    // Successful sign-in — clear any accumulated failures / lock.
    await this.tenant.query(council, `UPDATE platform.app_user SET failed_login_count=0, locked_until=NULL WHERE id=$1`, [u.id]);
    // The password was right. Whether it is ALLOWED is a separate question when
    // the council has federated sign-in and set "single sign-on only".
    await this.assertLocalPasswordAllowed(council, u);
    return this.completeSignIn(council, u, userAgent, { via: 'password' });
  }

  /* ===========================================================================
   * Single sign-on and multi-factor authentication.
   *
   * Everything below is inert on an install with neither configured, which is
   * the default and remains today's behaviour exactly: `assertLocalPasswordAllowed`
   * returns immediately when the policy is 'allow', and `completeSignIn` mints a
   * session with the same shape it always did when no factor is enrolled.
   * ======================================================================== */

  /**
   * Refuse a local password ONLY where a council has deliberately said to, and
   * only where refusing cannot lock the whole council out.
   *
   * The four escape hatches, in the order they are checked:
   *
   *  1. Policy is 'allow' (the default) — nothing to do, and no extra query on
   *     the sign-in path beyond one cached policy read.
   *  2. AUTH_SSO_BREAK_GLASS=1 in the environment — for whoever can restart the
   *     service. This is the last resort that does not need a database client.
   *  3. The account is flagged local_login_always_allowed, or has no federated
   *     identity at all. AuthPolicyService.save refuses to enter 'sso_only'
   *     unless at least one active administrator is in this position, so this
   *     door is open by construction.
   *  4. The identity provider is UNREACHABLE. This is the one that will
   *     actually be used, and the reasoning is worth stating plainly: if Entra
   *     ID's certificate expires, or a firewall change on a Friday afternoon
   *     blocks outbound 443, then enforcing 'sso_only' means nobody at the
   *     council — not one person — can sign in to the system that runs their
   *     rates, payroll and service requests, and the only fix is hand-editing a
   *     database row. Weighed against that, the risk admitted by falling back is
   *     an attacker who ALREADY holds a valid local password AND can take the
   *     provider offline. The fallback is recorded in platform.login_event as
   *     'sso_only_suspended' and warned in the log, so it is visible rather than
   *     silent, which is the difference between a designed degradation and a
   *     hole.
   */
  private async assertLocalPasswordAllowed(council: string, u: any): Promise<void> {
    const policy = await this.policy.get(council);
    if (policy.localPasswordPolicy !== 'sso_only') return;
    if (process.env.AUTH_SSO_BREAK_GLASS === '1') return;
    if (u.breakGlass || !u.ssoLinked) return;

    const reachable = await this.oidc.providerReachable(council, policy.ssoUnreachableGraceMinutes).catch(() => false);
    if (!reachable) {
      this.log.warn(`${council}: the identity provider is unreachable — accepting local password sign-in for ${u.username} so the council is not locked out.`);
      await this.tenant.query(council,
        `INSERT INTO platform.login_event (user_id, login_name, full_name, event, user_agent)
         SELECT id, username, display_name, 'sso_only_suspended', 'identity provider unreachable' FROM platform.app_user WHERE id=$1`, [u.id]).catch(() => {});
      return;
    }
    throw new ForbiddenException('This council requires staff to sign in with single sign-on. Use the sign-in button rather than a password.');
  }

  /**
   * The last step of every sign-in, password or federated: decide whether a
   * second factor is still owed, and either issue a session or a challenge.
   */
  private async completeSignIn(
    council: string,
    u: any,
    userAgent: string | undefined,
    opts: { via: 'password' | 'sso'; identity?: SsoIdentity },
  ) {
    const policy = await this.policy.get(council);
    const status = await this.mfa.status(council, u.id);

    // Has the identity provider already done a second factor? If so, asking for
    // a TOTP code as well is theatre — see MfaService.idpSatisfiesMfa for why
    // this is evidence-based rather than "it came through SSO, so it counts".
    const idpDidMfa = opts.via === 'sso' && opts.identity
      ? this.mfa.idpSatisfiesMfa(policy, opts.identity.amr, opts.identity.acr)
      : false;

    if (status.enabled && !idpDidMfa) {
      if (status.lockedUntil && new Date(status.lockedUntil) > new Date()) {
        throw new UnauthorizedException('Too many incorrect authentication codes — this account is locked for a few minutes.');
      }
      // First factor passed, second not yet. No session token is issued: what
      // comes back is a short-lived challenge that reaches nothing except the
      // second-factor endpoints.
      return {
        mfaRequired: true,
        mfaToken: this.mintChallenge(council, u.id, opts.via),
        expiresIn: MFA_CHALLENGE_SECONDS,
        recoveryAvailable: status.recoveryCodesRemaining > 0,
        user: { displayName: u.displayName },
      };
    }

    // Required but not enrolled. With a grace period (the default) they are let
    // in and nagged; with mfa_grace_days = 0 the council has said "today", and
    // the sign-in produces an enrolment challenge instead of a session.
    if (status.required && !status.enabled && !idpDidMfa && policy.mfaGraceDays === 0) {
      return {
        mfaEnrolmentRequired: true,
        mfaToken: this.mintChallenge(council, u.id, opts.via),
        expiresIn: MFA_CHALLENGE_SECONDS,
        requiredBy: status.requiredBy,
        user: { displayName: u.displayName },
      };
    }

    const token = await this.createSession(council, u.id, userAgent, opts.via === 'sso' ? 'sso_login' : 'login');
    return {
      token,
      user: {
        ...this.publicUser(u),
        // Purely advisory, for the nag banner. Absent (undefined) on an install
        // with no MFA policy, so the response is byte-identical to today's.
        ...(status.required && !status.enabled ? { mfaEnrolmentDue: true, mfaRequiredBy: status.requiredBy, mfaGraceUntil: status.graceUntil } : {}),
        ...(opts.via === 'sso' ? { viaSso: true } : {}),
      },
    };
  }

  /** Mint the session row + bearer token. One place, used by password sign-in,
   *  federated sign-in and second-factor completion alike. */
  /**
   * A bearer token for an integration client's service account (0331). Short
   * lived, by the client's own setting, and not a sign-in: no login event, and
   * the account's last sign-in is not touched (the client records its own
   * last use).
   */
  async issueServiceToken(council: string, userId: string, minutes: number): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    await this.tenant.query(council,
      `INSERT INTO platform.app_session (user_id, token_hash, expires_at, user_agent)
       VALUES ($1,$2, now() + make_interval(mins => $3::int), 'integration client')`, [userId, this.hashToken(token), Math.round(minutes)]);
    return token;
  }

  /** End every token a service account holds, when its client is revoked or its secret rotated. */
  async endServiceSessions(council: string, userId: string) {
    await this.tenant.query(council, `DELETE FROM platform.app_session WHERE user_id=$1`, [userId]);
    await this.revokeCachedSessions(council);
  }

  private async createSession(council: string, userId: string, userAgent: string | undefined, event: string): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    await this.tenant.query(council,
      `INSERT INTO platform.app_session (user_id, token_hash, expires_at, user_agent)
       VALUES ($1,$2, now() + ($3 || ' hours')::interval, $4)`, [userId, this.hashToken(token), String(SESSION_HOURS), userAgent || null]);
    await this.tenant.query(council, `UPDATE platform.app_user SET last_login_at=now() WHERE id=$1`, [userId]);
    await this.tenant.query(council,
      `INSERT INTO platform.login_event (user_id, login_name, full_name, event, user_agent)
       SELECT id, username, display_name, $2, $3 FROM platform.app_user WHERE id=$1`, [userId, event, userAgent || null]).catch(() => {});
    return token;
  }

  /**
   * A "first factor done, second factor owed" ticket.
   *
   * Signed rather than stored, using the same HMAC secret as download tickets
   * (DOWNLOAD_TICKET_SECRET, with the same multi-node caveat the constructor
   * already warns about). It is NOT a session: nothing in the API accepts it as
   * a bearer token, AuthGuard never sees it, and the only code that verifies it
   * is `redeemChallenge` below. Signed rather than stored because a half-finished
   * sign-in that leaves a database row behind is a row that has to be swept, and
   * five minutes of validity does not need durability.
   *
   * The payload is prefixed 'MFA' where a download ticket carries the council
   * code, so the two can never be confused for one another by either verifier.
   */
  private mintChallenge(council: string, userId: string, via: 'password' | 'sso'): string {
    const exp = Math.floor(Date.now() / 1000) + MFA_CHALLENGE_SECONDS;
    const payload = this.b64url(Buffer.from(`MFA|${council.toUpperCase()}|${userId}|${via}|${exp}`, 'utf8'));
    const sig = this.b64url(createHmac('sha256', this.ticketSecret).update(payload).digest());
    return `${payload}.${sig}`;
  }

  /** Verify a challenge ticket and return the user it belongs to. */
  redeemChallenge(council: string, challenge: string): { userId: string; via: 'password' | 'sso' } | null {
    if (!challenge || challenge.indexOf('.') < 0) return null;
    const [payload, sig] = challenge.split('.');
    const expected = this.b64url(createHmac('sha256', this.ticketSecret).update(payload).digest());
    const a = Buffer.from(sig || ''), b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    let decoded: string;
    try { decoded = Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'); } catch { return null; }
    const [tag, tc, uid, via, expStr] = decoded.split('|');
    if (tag !== 'MFA' || !tc || !uid || !expStr) return null;
    if (tc !== council.toUpperCase()) return null;
    if (Number(expStr) * 1000 < Date.now()) return null;
    return { userId: uid, via: via === 'sso' ? 'sso' : 'password' };
  }

  /** Second half of a two-factor sign-in: a valid code turns the challenge into
   *  a real session. */
  async completeMfaLogin(council: string, challenge: string, code: string, userAgent?: string) {
    const redeemed = this.redeemChallenge(council, challenge);
    if (!redeemed) throw new UnauthorizedException('That sign-in has expired. Please sign in again.');
    const v = await this.mfa.verifySecondFactor(council, redeemed.userId, code, { allowRecovery: true });
    if (!v.ok) throw new UnauthorizedException(v.message || 'That code is not right.');
    const u = await this.loadPrincipal(council, redeemed.userId);
    if (!u) throw new UnauthorizedException('Please sign in again.');
    const token = await this.createSession(council, u.id, userAgent, redeemed.via === 'sso' ? 'sso_login' : 'login');
    return { token, user: this.publicUser(u), usedRecoveryCode: v.method === 'recovery' };
  }

  /**
   * Mint the session at the end of a FORCED ENROLMENT.
   *
   * The person held a first-factor challenge, had no second factor, and has just
   * proved a brand-new one by completing enrolment. There is nothing left to
   * check: re-verifying the code they just used would hit the replay guard (the
   * enrolment consumed that time step) and refuse a sign-in that has, in fact,
   * satisfied both factors.
   */
  async sessionAfterEnrolment(council: string, redeemed: { userId: string; via: 'password' | 'sso' }, userAgent?: string) {
    const u = await this.loadPrincipal(council, redeemed.userId);
    if (!u || !u.isActive) throw new UnauthorizedException('Please sign in again.');
    const token = await this.createSession(council, u.id, userAgent, redeemed.via === 'sso' ? 'sso_login' : 'login');
    return { token, user: this.publicUser(u) };
  }

  /** Finish an OIDC round trip: the identity is already verified and resolved to
   *  a user by OidcService; from here it is an ordinary sign-in. */
  async loginWithSso(council: string, identity: SsoIdentity, userAgent?: string) {
    const u = await this.loadPrincipal(council, identity.userId);
    if (!u) throw new UnauthorizedException('That account is no longer available.');
    if (!u.isActive) throw new UnauthorizedException('This account has been deactivated');
    await this.tenant.query(council, `UPDATE platform.app_user SET failed_login_count=0, locked_until=NULL WHERE id=$1`, [u.id]);
    return this.completeSignIn(council, u, userAgent, { via: 'sso', identity });
  }

  /** The columns every sign-in path needs, by user id. */
  private async loadPrincipal(council: string, userId: string) {
    return (await this.tenant.query<any>(council,
      `SELECT u.id, u.username, u.display_name AS "displayName", u.is_active AS "isActive", u.must_change_password AS "mustChange",
              u.mfa_enabled AS "mfaEnabled", u.external_subject IS NOT NULL AS "ssoLinked",
              u.local_login_always_allowed AS "breakGlass", u.password_changed_at AS "passwordChangedAt",
              r.code AS "roleCode", r.name AS "roleName", platform.user_permissions(u.id, r.permissions) AS permissions
         FROM platform.app_user u LEFT JOIN platform.app_role r ON r.id=u.role_id
        WHERE u.id=$1 AND u.is_service_account=false`, [userId]))[0] ?? null;
  }

  /**
   * Validate a bearer token; returns the user + permissions, or null.
   *
   * This runs on EVERY authenticated request, so it is the single most executed
   * query in the system — at 400 concurrent staff it was two database round
   * trips per request (a three-table join plus a row UPDATE), which is most of
   * the authentication cost and a meaningful share of total load. Two changes:
   *
   *  - `last_seen_at` is written at most once per minute per session instead of
   *    on every request (see LAST_SEEN_WRITE_MS).
   *  - The lookup itself can optionally be cached (AUTH_SESSION_CACHE_MS,
   *    default 0 = off). It is off by default on purpose: caching it means a
   *    signed-out or deactivated token keeps working for up to the TTL on
   *    instances that did not handle the sign-out, and immediate revocation is
   *    the right default for a system holding residents' data. Turn it on when
   *    you scale out and have measured that you need it.
   */
  async validate(council: string, token: string) {
    if (!token) return null;
    const hash = this.hashToken(token);
    const load = async () => {
      const rows = await this.tenant.query<any>(council,
        `SELECT u.id, u.username, u.display_name AS "displayName", u.is_active AS "isActive", u.must_change_password AS "mustChange",
                u.password_changed_at AS "passwordChangedAt",
                r.code AS "roleCode", r.name AS "roleName", platform.user_permissions(u.id, r.permissions) AS permissions, s.id AS "sessionId",
                u.is_service_account AS "svc", ic.id AS "clientId", ic.rate_limit_per_minute AS "rateLimit", ic.name AS "clientName"
           FROM platform.app_session s
           JOIN platform.app_user u ON u.id=s.user_id
           LEFT JOIN platform.app_role r ON r.id=u.role_id
           LEFT JOIN platform.integration_client ic ON ic.app_user_id = u.id AND ic.revoked_at IS NULL
          WHERE s.token_hash=$1 AND s.expires_at > now() AND u.is_active
            -- A service account's token is only good while its client is (0331).
            AND (NOT u.is_service_account OR ic.id IS NOT NULL)`, [hash]);
      return rows[0] ?? null;
    };
    const row = CACHE_TTL.session > 0
      ? await this.cache.wrap<any>(council, CACHE_NS.SESSION, hash, CACHE_TTL.session, load)
      : await load();
    if (!row) return null;
    this.touchSession(council, row.sessionId);
    return {
      ...this.publicUser(row), permissions: row.permissions || [],
      ...(row.svc ? { integration: { clientId: row.clientId, name: row.clientName, rateLimit: Number(row.rateLimit) || 120 } } : {}),
    };
  }

  /**
   * Write last_seen_at at most once per LAST_SEEN_WRITE_MS per session. Still
   * fire-and-forget: nobody's request should fail because a presence timestamp
   * could not be written.
   */
  private touchSession(council: string, sessionId: string): void {
    if (!sessionId) return;
    const key = `${council.toUpperCase()}:${sessionId}`;
    if (this.lastSeenWrites.get(key)) return;
    this.lastSeenWrites.set(key, Date.now(), LAST_SEEN_WRITE_MS);
    this.tenant.query(council, `UPDATE platform.app_session SET last_seen_at=now() WHERE id=$1`, [sessionId]).catch(() => {});
  }

  /**
   * Drop cached session state after a revocation. A no-op when session caching
   * is off; when it is on, this makes revocation immediate on THIS instance and
   * bumps the shared signal so the others follow within their poll interval.
   */
  private async revokeCachedSessions(council: string): Promise<void> {
    if (CACHE_TTL.session <= 0) return;
    await this.cache.bump(council, CACHE_NS.SESSION).catch(() => undefined);
  }

  async logout(council: string, token: string) {
    if (token) {
      const hash = this.hashToken(token);
      await this.tenant.query(council,
        `INSERT INTO platform.login_event (user_id, login_name, full_name, event)
         SELECT u.id, u.username, u.display_name, 'logout' FROM platform.app_session s JOIN platform.app_user u ON u.id=s.user_id WHERE s.token_hash=$1`, [hash]).catch(() => {});
      await this.tenant.query(council, `DELETE FROM platform.app_session WHERE token_hash=$1`, [hash]);
      // Signing out must actually sign you out, including on instances that
      // never saw this request.
      this.cache.invalidateKeyLocal(council, CACHE_NS.SESSION, hash);
      await this.revokeCachedSessions(council);
    }
    return { ok: true };
  }

  /**
   * The person choosing their OWN password. This is the strict path: the full
   * policy, including the checks against their own name and sign-in details and
   * against every password this account has used before.
   *
   * ORDER MATTERS. The current password is verified BEFORE the new one is
   * assessed. The other way round, `POST /auth/change-password` with a wrong
   * `oldPassword` becomes an oracle that tells an unauthenticated-ish caller
   * whether a candidate string has ever been used on this account — which is
   * precisely the thing the reuse history must never leak.
   */
  async changePassword(council: string, userId: string, oldPassword: string, newPassword: string) {
    const u = (await this.tenant.query<any>(council,
      `SELECT username, email::text AS email, display_name AS "displayName",
              (password_hash = crypt($2, password_hash)) AS ok
         FROM platform.app_user WHERE id=$1`, [userId, oldPassword]))[0];
    if (!u?.ok) throw new BadRequestException('Current password is incorrect');
    await passwords.assertAcceptable(this.tenant, council,
      { kind: 'staff', id: userId, identifiers: [u.username, u.email, u.displayName] }, newPassword);
    await this.tenant.query(council,
      `UPDATE platform.app_user SET password_hash=crypt($2, gen_salt('bf',10)), must_change_password=false,
              password_changed_at=now() WHERE id=$1`, [userId, newPassword]);
    // After the write, so the history can only ever record a password that was
    // actually stored.
    await passwords.recordChange(this.tenant, council, { kind: 'staff', id: userId, identifiers: [] });
    // must_change_password is now enforced by AuthGuard, and it rides on the
    // cached principal. Without this bump, a council running with session
    // caching switched on would keep the person pinned to the change-password
    // route for the rest of the TTL AFTER they had successfully changed it —
    // which looks exactly like the change not having worked.
    await this.revokeCachedSessions(council);
    return { ok: true };
  }

  // ---- User & role administration -------------------------------------------
  listRoles(council: string) {
    return this.tenant.query(council, `SELECT id, code, name, description, permissions, is_system AS "isSystem", mfa_required AS "mfaRequired",
             COALESCE((SELECT array_agg(s.code_prefix ORDER BY s.code_prefix) FROM platform.role_gl_scope s WHERE s.role_id = r.id), '{}'::text[]) AS "accountRanges",
             COALESCE((SELECT array_agg(s.code_prefix ORDER BY s.code_prefix) FROM platform.role_cost_centre_scope s WHERE s.role_id = r.id), '{}'::text[]) AS "costCentreRanges"
        FROM platform.app_role r ORDER BY name`);
  }
  listUsers(council: string) {
    return this.tenant.query(council,
      // The SSO / MFA columns ride along here rather than on a second endpoint:
      // the users grid is where an administrator asks "is this person covered?",
      // and a separate call would mean the two lists could disagree. They are
      // all booleans and default false, so an install with neither feature
      // configured sees the same grid it always did.
      `SELECT u.id, u.username, u.email, u.display_name AS "displayName", u.is_active AS "isActive", u.must_change_password AS "mustChange",
              u.last_login_at AS "lastLogin", r.id AS "roleId", r.name AS "roleName", r.code AS "roleCode",
              u.mfa_enabled AS "mfaEnabled", u.mfa_required AS "mfaRequired", COALESCE(r.mfa_required,false) AS "roleMfaRequired",
              u.external_subject IS NOT NULL AS "ssoLinked", u.external_idp AS "externalIdp",
              u.local_login_always_allowed AS "breakGlass",
              -- Roles lent to this person today (temporary access, migration 0328).
              COALESCE((SELECT array_agg(gr.name || ' until ' || to_char(g.ends_on, 'DD/MM/YYYY') ORDER BY gr.name)
                          FROM platform.access_grant g JOIN platform.app_role gr ON gr.id = g.role_id
                         WHERE g.user_id = u.id AND g.revoked_at IS NULL AND current_date BETWEEN g.starts_on AND g.ends_on), '{}'::text[]) AS "temporaryRoles",
              -- When the password was last chosen, and whether it predates the
              -- policy at all. NOT an expiry: nothing forces a change on a
              -- timer. It is what lets an administrator see who has not yet
              -- chosen one under the current rules, and answer their ISMS's
              -- question about password age without anybody being made to
              -- rotate one.
              u.password_changed_at AS "passwordChangedAt",
              (u.password_changed_at IS NULL) AS "passwordPredatesPolicy",
              -- The staff record this sign-in opens in My Workspace (crm-2026-11-05c).
              se.id AS "employeeId", se.employee_number AS "employeeNumber",
              NULLIF(trim(concat(se.first_name,' ',se.last_name)),'') AS "employeeName"
         FROM platform.app_user u LEFT JOIN platform.app_role r ON r.id=u.role_id
         LEFT JOIN LATERAL (SELECT e.id, e.employee_number, e.first_name, e.last_name FROM property.employee e
                             WHERE e.app_user_id = u.id AND e.status <> 'terminated' ORDER BY e.employee_number LIMIT 1) se ON true
        WHERE u.is_service_account=false ORDER BY u.display_name`);
  }

  /* =========================================================================
   * WHICH STAFF RECORD A SIGN-IN BELONGS TO (crm-2026-11-05c).
   *
   * My Workspace shows payslips, leave, roster and reviews for the employee
   * whose app_user_id is the signed-in user. Until this build the only thing
   * that ever set that link was the demonstration data, which tied the demo
   * administrator to Tomas Leung (E0110). A council that loaded the demo data
   * had an administrator looking at somebody else's workspace and no screen to
   * change it.
   *
   * The link decides whose payslips a person can read, so it sits with user
   * administration (admin.users), it is one-to-one in both directions, and a
   * terminated employee cannot be linked. The employee table's audit trigger
   * records each change against the administrator who made it.
   * ======================================================================= */
  staffRecordChoices(council: string, q?: string) {
    const term = String(q || '').trim();
    return this.tenant.query(council,
      `SELECT e.id, e.employee_number AS "employeeNumber",
              NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS name,
              e.email, p.title AS "positionTitle",
              e.app_user_id AS "linkedUserId", u.display_name AS "linkedUserName"
         FROM property.employee e
         LEFT JOIN property.position p ON p.id = e.position_id
         LEFT JOIN platform.app_user u ON u.id = e.app_user_id
        WHERE e.status <> 'terminated'
          AND ($1 = '' OR concat_ws(' ', e.first_name, e.last_name, e.employee_number, e.email) ILIKE '%' || $1 || '%')
        ORDER BY e.last_name, e.first_name LIMIT 50`, [term]);
  }

  async linkStaffRecord(council: string, actor: string | null, userId: string, dto: any) {
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!UUID.test(String(userId || ''))) throw new NotFoundException('User not found');
    const employeeId = dto?.employeeId ? String(dto.employeeId) : null;
    if (employeeId && !UUID.test(employeeId)) throw new NotFoundException('Staff record not found');
    return this.tenant.withUser(council, actor, async (c) => {
      const user = (await c.query(`SELECT id, display_name FROM platform.app_user WHERE id=$1 AND is_service_account=false`, [userId])).rows[0];
      if (!user) throw new NotFoundException('User not found');
      let target: any = null;
      if (employeeId) {
        target = (await c.query(
          `SELECT e.id, e.status, e.app_user_id, NULLIF(trim(concat(e.first_name,' ',e.last_name)),'') AS name, u.display_name AS linked
             FROM property.employee e LEFT JOIN platform.app_user u ON u.id = e.app_user_id WHERE e.id=$1`, [employeeId])).rows[0];
        if (!target) throw new NotFoundException('Staff record not found');
        if (target.status === 'terminated') throw new BadRequestException(`${target.name} has left the council, so their record cannot be linked to a sign-in.`);
        if (target.app_user_id && target.app_user_id !== userId && dto?.replace !== true) {
          throw new BadRequestException(`${target.name} is already linked to the sign-in "${target.linked || 'another user'}". `
            + 'Unlink it there first, or confirm that this sign-in should take it over.');
        }
      }
      // One record per sign-in: release whatever this sign-in held before.
      await c.query(`UPDATE property.employee SET app_user_id = NULL WHERE app_user_id = $1 AND ($2::uuid IS NULL OR id <> $2)`, [userId, employeeId]);
      if (employeeId) await c.query(`UPDATE property.employee SET app_user_id = $1 WHERE id = $2`, [userId, employeeId]);
      return { userId, employeeId, employeeName: target?.name || null };
    });
  }
  /* Every write below runs through `withUser`, not `query`.
   *
   * Migration 0188 audits these tables — who was given which role, when, and by
   * whom. `audit.log_change_ex` reads the acting user from the session GUC
   * `app.current_user_id`, and only `withUser` sets it. Run through plain
   * `query` these writes would still be audited, but every single access-control
   * change in the history would be attributed to nobody, which answers the
   * "when" and drops the "who" — the half an auditor is actually asking for. */
  async saveUser(council: string, actor: string | null, dto: any) {
    if (dto.id) {
      await this.tenant.withUser(council, actor, (c) => c.query(
        `UPDATE platform.app_user SET display_name=$2, email=$3, role_id=$4, is_active=$5 WHERE id=$1 AND is_service_account=false`,
        [dto.id, dto.displayName || dto.username, dto.email || `${dto.username}@council.local`, dto.roleId || null, dto.isActive !== false]));
      return { id: dto.id };
    }
    if (!dto.username) throw new BadRequestException('Enter a username');
    /*
     * An administrator-set initial password is a HAND-OVER SECRET, not this
     * person's password: `must_change_password` (enforced by AuthGuard) means it
     * stops working the moment they first sign in. So the length floor and the
     * common-password blocklist apply — nobody gets to hand out `Password1` —
     * but the "must not resemble your own name" checks do not, because they
     * would only make an administrator retype a throwaway string while a new
     * starter waits. See PasswordStore.assertAcceptable for the full reasoning.
     *
     * `mustChangePassword: false` is the documented opt-out for an integration
     * login. It is worth noting that such an account keeps its administrator-set
     * password permanently, which is why the floor and the blocklist still apply
     * to it rather than being skipped along with the rest.
     */
    await passwords.assertAcceptable(this.tenant, council,
      { kind: 'staff', id: null, identifiers: [dto.username, dto.email, dto.displayName] },
      String(dto.password ?? ''), { enforceContext: false });
    const exists = (await this.tenant.query<any>(council, `SELECT 1 FROM platform.app_user WHERE username=$1`, [dto.username]))[0];
    if (exists) throw new BadRequestException('That username is already taken');
    /*
     * A new account must change its password on first use — the administrator
     * chose that password and knows it, so until the person replaces it, it is
     * a shared secret rather than an identity. AuthGuard now ENFORCES this, so
     * it is a real restriction and not a hint to the browser.
     *
     * `mustChangePassword: false` is the deliberate opt-out, for the one case
     * where the rule does not fit: an integration or service login that nobody
     * will ever sign into interactively, and which would otherwise be created
     * permanently unable to do anything. It has to be asked for explicitly —
     * the default, and the answer to a blank field, is true.
     */
    const mustChange = dto.mustChangePassword !== false;
    const ins = await this.tenant.withUser(council, actor, async (c) => (await c.query(
      `INSERT INTO platform.app_user (username, email, display_name, password_hash, role_id, is_active, must_change_password)
       VALUES ($1,$2,$3, crypt($4, gen_salt('bf',10)), $5, true, $6) RETURNING id`,
      [dto.username, dto.email || `${dto.username}@council.local`, dto.displayName || dto.username, dto.password, dto.roleId || null, mustChange])).rows);
    await passwords.recordChange(this.tenant, council, { kind: 'staff', id: ins[0].id, identifiers: [] });
    return { id: ins[0].id };
  }
  /** An administrator resetting somebody else's password — the "I am locked
   *  out" path. Same reasoning as `saveUser`: a temporary hand-over secret, so
   *  the floor and blocklist apply and the personal checks do not. */
  async resetPassword(council: string, userId: string, newPassword: string, actor: string | null = null) {
    await passwords.assertAcceptable(this.tenant, council,
      { kind: 'staff', id: null, identifiers: [] }, String(newPassword ?? ''), { enforceContext: false });
    const r = await this.tenant.withUser(council, actor, async (c) => (await c.query(
      `UPDATE platform.app_user SET password_hash=crypt($2, gen_salt('bf',10)), must_change_password=true, failed_login_count=0, locked_until=NULL,
              password_changed_at=now() WHERE id=$1 AND is_service_account=false RETURNING id`, [userId, newPassword])).rows);
    if (!r.length) throw new NotFoundException('User not found');
    await passwords.recordChange(this.tenant, council, { kind: 'staff', id: userId, identifiers: [] });
    // sign the user out everywhere
    await this.tenant.query(council, `DELETE FROM platform.app_session WHERE user_id=$1`, [userId]);
    await this.revokeCachedSessions(council);
    return { ok: true };
  }
  async setActive(council: string, userId: string, active: boolean, actor: string | null = null) {
    await this.tenant.withUser(council, actor, (c) => c.query(
      `UPDATE platform.app_user SET is_active=$2 WHERE id=$1 AND is_service_account=false`, [userId, active]));
    if (!active) {
      await this.tenant.query(council, `DELETE FROM platform.app_session WHERE user_id=$1`, [userId]);
      await this.revokeCachedSessions(council);
    }
    return { id: userId, isActive: active };
  }
  /**
   * THE ACCOUNTS A ROLE MAY JOURNAL TO (WP04.02). A list of account code
   * prefixes; none means the role is not limited. Sent only when the caller
   * means to change it, for the same reason as permissions below.
   */
  private cleanRanges(raw: any): string[] | undefined {
    if (raw === undefined || raw === null) return undefined;
    if (!Array.isArray(raw)) throw new BadRequestException('Account ranges are a list of account code prefixes.');
    const out = Array.from(new Set(raw.map((x: any) => String(x || '').trim()).filter(Boolean)));
    for (const p of out) {
      if (!/^[A-Za-z0-9][A-Za-z0-9.\-]{0,39}$/.test(p)) throw new BadRequestException(`"${p}" is not an account code prefix. Use the start of an account code, for example 4 or 4110.`);
    }
    return out as string[];
  }
  private async writeRanges(c: any, roleId: string, ranges: string[] | undefined, actor: string | null) {
    if (ranges === undefined) return;
    await c.query(`DELETE FROM platform.role_gl_scope WHERE role_id=$1 AND NOT (code_prefix = ANY($2::text[]))`, [roleId, ranges]);
    for (const p of ranges) {
      await c.query(`INSERT INTO platform.role_gl_scope (role_id, code_prefix, created_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [roleId, p, actor]);
    }
  }

  /** WP03.10: the cost centres a role may code a requisition or order to. */
  private async writeCostCentreRanges(c: any, roleId: string, ranges: string[] | undefined, actor: string | null) {
    if (ranges === undefined) return;
    await c.query(`DELETE FROM platform.role_cost_centre_scope WHERE role_id=$1 AND NOT (code_prefix = ANY($2::text[]))`, [roleId, ranges]);
    for (const p of ranges) {
      await c.query(`INSERT INTO platform.role_cost_centre_scope (role_id, code_prefix, created_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [roleId, p, actor]);
    }
  }

  async saveRole(council: string, dto: any, actor: string | null = null) {
    const ranges = this.cleanRanges(dto.accountRanges);
    const ccRanges = this.cleanRanges(dto.costCentreRanges);
    if (dto.id) {
      // `mfa_required` rides on the ordinary role save (COALESCE so a caller that
      // does not know about the column cannot silently clear it). The role is
      // where the powers that warrant a second factor already live — writing off
      // rates, running a payment file — so requiring it per role is the setting
      // a council actually wants, rather than all-or-nothing.
      await this.tenant.withUser(council, actor, async (c) => { await c.query(
        // `permissions` is COALESCE'd for the same reason `mfa_required` beside
        // it is, and the reason is written above: a caller that does not know
        // about a column must not silently clear it. Renaming a role without
        // resending the array used to strip every permission from it. It can
        // only ever remove access, never grant it, which is why it is the mild
        // member of this family, but a role emptied by a rename is a lockout.
        `UPDATE platform.app_role SET name=$2, description=$3, permissions=COALESCE($4, permissions), mfa_required=COALESCE($5, mfa_required) WHERE id=$1`,
        [dto.id, dto.name, dto.description || null, dto.permissions === undefined ? null : (dto.permissions || []), typeof dto.mfaRequired === 'boolean' ? dto.mfaRequired : null]);
        await this.writeRanges(c, dto.id, ranges, actor); await this.writeCostCentreRanges(c, dto.id, ccRanges, actor); });
      // Permissions are carried on every cached principal, so a role change has
      // to reach the other instances promptly — otherwise an administrator
      // removes an access right and it keeps working for a while.
      await this.cache.bump(council, CACHE_NS.ROLE).catch(() => undefined);
      await this.revokeCachedSessions(council);
      return { id: dto.id };
    }
    const code = String(dto.name || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
    if (!code) throw new BadRequestException('Enter a role name');
    const ins = await this.tenant.withUser(council, actor, async (c) => {
      const rows = (await c.query(
        `INSERT INTO platform.app_role (code, name, description, permissions) VALUES ($1,$2,$3,$4) RETURNING id`,
        [code, dto.name, dto.description || null, dto.permissions || []])).rows;
      await this.writeRanges(c, rows[0].id, ranges, actor);
      await this.writeCostCentreRanges(c, rows[0].id, ccRanges, actor);
      return rows;
    });
    return { id: ins[0].id };
  }

  /** Permanently delete a staff account. Guarded: you can't delete a service
   *  account, your own account, or the last remaining full-access administrator. */
  async deleteUser(council: string, actorId: string | null, userId: string) {
    const u = (await this.tenant.query<any>(council,
      `SELECT u.id, u.display_name AS "displayName", u.is_service_account AS "svc", r.permissions
         FROM platform.app_user u LEFT JOIN platform.app_role r ON r.id=u.role_id WHERE u.id=$1`, [userId]))[0];
    if (!u) throw new NotFoundException('User not found');
    if (u.svc) throw new BadRequestException('A system service account cannot be deleted.');
    if (actorId && actorId === userId) throw new BadRequestException('You cannot delete the account you are signed in with.');
    const isAdmin = Array.isArray(u.permissions) && u.permissions.includes('*');
    if (isAdmin) {
      // `permissions` is text[], not jsonb — the `?` operator has no text[]
      // overload, so this guard used to raise rather than protect, and the error
      // it raised looked like an unrelated failure. `= ANY(...)` is the array
      // membership test that was meant.
      const admins = (await this.tenant.query<any>(council,
        `SELECT count(*)::int n FROM platform.app_user u JOIN platform.app_role r ON r.id=u.role_id
          WHERE u.is_active AND u.is_service_account=false AND '*' = ANY(r.permissions)`))[0].n;
      if (admins <= 1) throw new BadRequestException('This is the last administrator — assign another administrator before deleting it.');
    }
    await this.tenant.withUser(council, actorId, (c) => c.query(
      `DELETE FROM platform.app_user WHERE id=$1 AND is_service_account=false`, [userId]));
    await this.revokeCachedSessions(council);
    return { deleted: true, displayName: u.displayName };
  }

  /**
   * The rules, as a screen may state them BEFORE somebody types. Public: it
   * contains no secret (the blocklist's SIZE is disclosed, never its contents),
   * and the sign-in screen needs it while nobody is signed in.
   */
  passwordPolicy(council: string) { return passwords.describe(this.tenant, council); }

  /**
   * Score a candidate password. Drives the strength meter in both apps.
   *
   * Yes, this sends a password-in-progress to the server. It is the same channel
   * the real password is about to travel on, over the same TLS, to the same
   * process — so it discloses nothing new — and it buys the one property that
   * matters: the meter and the server share ONE implementation and can never
   * disagree. A meter that says "Strong" about something the server then refuses
   * teaches people to distrust the meter. Nothing is logged and nothing is
   * stored; the clients debounce so it is not a request per keystroke.
   */
  passwordStrength(council: string, password: string, identifiers: string[] = []) {
    return passwords.strength(this.tenant, council, String(password ?? ''), { identifiers });
  }

  /**
   * "Everybody chooses a new password, now."
   *
   * The deliberate, auditable way to complete the transition described in
   * `publicUser`, for a council whose ISMS says every credential must have been
   * set under the current policy by a given date. It is an explicit act by an
   * administrator rather than something an upgrade does to them — the same
   * change applied silently by a migration would be a mass lockout that nobody
   * chose and nobody could explain.
   *
   * Service accounts are excluded (they have nobody to do the changing) and so
   * is the person pressing the button, who would otherwise be locked into the
   * change-password screen mid-way through administering the system.
   */
  async requirePasswordChangeForAll(council: string, actorId: string | null, opts: { onlyLegacy?: boolean } = {}) {
    const rows = await this.tenant.withUser(council, actorId, async (c) => (await c.query(
      `UPDATE platform.app_user SET must_change_password=true
        WHERE is_service_account=false AND is_active AND NOT must_change_password
          AND ($1::uuid IS NULL OR id <> $1::uuid)
          -- onlyLegacy is the sane default a council actually wants: ask the
          -- people whose password predates the policy, and leave alone anyone
          -- who has already chosen one under it.
          AND ($2::boolean = false OR password_changed_at IS NULL)
        RETURNING id`, [actorId, opts.onlyLegacy !== false])).rows);
    await this.revokeCachedSessions(council);
    this.log.warn(`${council}: ${rows.length} staff account(s) must now choose a new password (requested by ${actorId ?? 'an unidentified administrator'}).`);
    return { required: rows.length };
  }

  /** Login / logout event log, most recent first, optionally filtered by login name. */
  loginEvents(council: string, opts: { q?: string; limit?: number } = {}) {
    const params: any[] = []; let where = '';
    if (opts.q) { params.push(`%${opts.q}%`); where = `WHERE login_name ILIKE $1`; }
    params.push(Math.min(Number(opts.limit) || 200, 1000));
    return this.tenant.query(council,
      `SELECT id, login_name AS "loginName", full_name AS "fullName", event, at::text AS "at", ip, user_agent AS "userAgent"
         FROM platform.login_event ${where} ORDER BY at DESC LIMIT $${params.length}`, params);
  }

  /** Staff with a live session (seen within the last 15 minutes and not expired). */
  onlineUsers(council: string) {
    return this.tenant.query(council,
      `SELECT DISTINCT ON (u.id) u.id, u.username, u.display_name AS "displayName", r.name AS "roleName",
              s.last_seen_at AS "lastSeen", s.created_at AS "sessionStarted", s.user_agent AS "userAgent"
         FROM platform.app_session s
         JOIN platform.app_user u ON u.id=s.user_id
         LEFT JOIN platform.app_role r ON r.id=u.role_id
        WHERE s.expires_at > now() AND s.last_seen_at > now() - interval '15 minutes' AND u.is_active
        ORDER BY u.id, s.last_seen_at DESC`);
  }

  private publicUser(u: any) {
    return {
      id: u.id, username: u.username, displayName: u.displayName, role: u.roleCode, roleName: u.roleName, mustChange: !!u.mustChange,
      /*
       * HOW EXISTING ACCOUNTS TRANSITION TO THE NEW PASSWORD RULES.
       *
       * They are not forced, and they are not locked out. All we hold is a
       * bcrypt hash, so there is no way to tell whether somebody's existing
       * password would pass the new rules — and forcing four hundred staff to
       * change on the morning of an upgrade is a help-desk outage that also
       * pushes people towards the worst password the rules will accept.
       *
       * Instead: a password set before migration 0195 has a NULL
       * `password_changed_at`, and that fact is surfaced here as one advisory
       * flag. The sign-in screen shows a single line offering to change it; the
       * users grid shows an administrator who has not yet. Nothing is blocked,
       * and the flag disappears the moment the person changes their password —
       * at which point the full policy applies, which is the transition.
       *
       * Absent (undefined) once a password has been set under the policy, so
       * the response shape is unchanged for everybody who has.
       */
      ...(u.passwordChangedAt == null ? { passwordPredatesPolicy: true } : {}),
    };
  }
}
