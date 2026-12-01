/* =============================================================================
 * portal-identity.service.ts — proving a resident's address, letting them add a
 * second factor if they want one, and asking again before the few things that
 * matter.
 *
 * A council asked how a resident completes multi-factor authentication when
 * they sign in to the resident app. They could not: `portal_account` carried a
 * password hash and a lock-out counter, and every line of MFA in this product
 * was bound to `platform.app_user`, which is staff. Looking at it turned up two
 * more holes underneath, and migration 0295 carries the long version of why all
 * three are here and in this order. This file is the behaviour.
 *
 * ---- THE THREE RULES EVERYTHING BELOW FOLLOWS -------------------------------
 *
 * 1. A SECRET NEVER COMES BACK. The TOTP seed is sealed in the same AES-256-GCM
 *    vault the staff seed uses and is returned to a browser exactly once, at
 *    enrolment, in the QR URI the resident is scanning. After that the only
 *    answers this service gives about it are "on" or "off" and how many
 *    recovery codes are left.
 *
 * 2. A REFUSAL SAYS WHICH THING WAS WRONG, up to the point where saying so
 *    would help somebody who should not be here. "That code has expired" and
 *    "that code is not right" are different problems with different fixes and a
 *    resident is told which. "There is no account with that address" is not
 *    said at all, because it is an account-enumeration oracle and the person
 *    who needs that sentence already knows the answer.
 *
 * 3. A SECOND FACTOR MUST NOT BECOME A LOCKED DOOR. Every resident who turns
 *    this on gets recovery codes at the same moment, in the same response, and
 *    cannot complete enrolment without being shown them. Staff can reset it
 *    from the Customer 360 screen, which is the counter a resident will
 *    actually reach. A council's own residents losing a phone is the ordinary
 *    case, not the exception.
 * ===========================================================================*/
import { BadRequestException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { randomBytes, randomInt } from 'node:crypto';
import { TenantService } from '../database/tenant.service';
import { EmailService } from '../email/email.service';
import { MessageTemplateService } from '../messaging/message-template.service';
import { SECRET, secrets } from '../identity/secret-store';
import { base32Encode, otpauthUri, verifyTotp } from '../identity/totp.util';
import type { PortalPrincipal } from './portal.service';

/** How long a verification code is good for. Long enough to go and find the
 *  email on another device; short enough that one left in an inbox is not a
 *  standing key. */
const VERIFY_MINUTES = 30;
/** Submissions allowed against ONE verification before it is burnt. A six-digit
 *  code with unlimited attempts is a four-digit code. */
const VERIFY_ATTEMPTS = 5;
/** How long a step-up lasts. A resident doing three things in a row should not
 *  be asked three times; one left open on a bus should not still be elevated. */
const STEP_UP_MINUTES = 10;
const MFA_MAX_FAILED = 5;
const MFA_LOCK_MINUTES = 15;
const RECOVERY_CODES = 8;

/**
 * The acts that need a recent re-authentication. Named here, in one list, so
 * the answer to "what is protected" is readable rather than scattered across
 * the endpoints that happen to call for it.
 *
 * THIS LIST IS SHOWN TO THE RESIDENT, in the step-up prompt, as what the
 * question is protecting. So it has to be exactly the acts that are actually
 * gated, and it briefly was not: it also carried
 *
 *     'mfa': 'change your two-factor settings'
 *
 * and nothing anywhere called `assertSteppedUp` with it. Turning two-factor ON
 * is deliberately ungated, because asking somebody to prove themselves before
 * they are allowed to protect their account is a reason not to bother; turning
 * it OFF takes the password IN THE REQUEST, which is stronger than a step-up
 * and immediate rather than a ten-minute window. Neither needs this. A screen
 * that tells a resident their two-factor settings are protected by something
 * that does not protect them is worse than saying nothing.
 */
export const STEP_UP_ACTIONS = {
  'change-email': 'change the email address this account signs in with',
  'direct-debit': 'set up or change a direct debit',
  'payment': 'make a payment',
} as const;
export type StepUpAction = keyof typeof STEP_UP_ACTIONS;

@Injectable()
export class PortalIdentityService {
  constructor(
    private readonly tenant: TenantService,
    private readonly email: EmailService,
    /* So a council can word the covering email itself, like every other email
       this product sends a resident. The CODE is not left to the template: see
       the send below. */
    private readonly templates: MessageTemplateService,
  ) {}

  // =========================================================================
  //  The event log
  // =========================================================================
  /** Records that something happened, never what was typed. See 0295: a log
   *  that holds the thing it protects is a second copy of the risk. */
  private async log(council: string, accountId: string | null, event: string,
                    opts: { email?: string | null; ip?: string | null; userAgent?: string | null; detail?: string | null } = {}) {
    try {
      await this.tenant.query(council,
        `INSERT INTO property.portal_account_event (account_id, email, event, ip, user_agent, detail)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [accountId, opts.email ?? null, event, opts.ip ?? null, (opts.userAgent ?? null)?.slice(0, 300) ?? null, opts.detail ?? null]);
    } catch { /* a log that can fail a sign-in is worse than a gap in the log */ }
  }

  /**
   * The same log, for the sign-in path.
   *
   * `login`, `logout` and `changePassword` live in PortalService, and the
   * events they produce are the ones a resident most needs to see: a sign-in
   * that was not them, a lock-out they did not cause, a password change they
   * did not make. Migration 0295 created this table BECAUSE none of those had
   * ever been recorded anywhere, so leaving them unrecorded would have left the
   * feature's own justification unmet, and the Sign-in & Security screen
   * telling residents to look for a sign-in that was not theirs over a list
   * that could never contain one.
   */
  async record(council: string, accountId: string | null, event: string,
               opts: { email?: string | null; ip?: string | null; userAgent?: string | null; detail?: string | null } = {}) {
    await this.log(council, accountId, event, opts);
  }

  async history(council: string, p: PortalPrincipal) {
    return this.tenant.query(council,
      `SELECT event, at::text AS at, ip, user_agent AS "userAgent", detail
         FROM property.portal_account_event WHERE account_id=$1 ORDER BY at DESC LIMIT 100`, [p.accountId]);
  }

  // =========================================================================
  //  1. PROVING THE ADDRESS
  // =========================================================================
  /**
   * Start a verification. With `newEmail`, this is a CHANGE: the code goes to
   * the new address and the account keeps the old one until the code comes
   * back. That ordering is the whole point. Sending to the new address proves
   * the resident can read it; leaving the account on the old one means a
   * mistyped address cannot lock them out of their own account, and means the
   * council's post keeps arriving somewhere real in the meantime.
   */
  async startVerification(council: string, p: PortalPrincipal, newEmail?: string, ctx: { ip?: string; userAgent?: string; sessionId?: string } = {}) {
    const target = String(newEmail ?? p.email ?? '').trim().toLowerCase();
    if (!target || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(target)) {
      throw new BadRequestException('That does not look like an email address.');
    }
    if (newEmail) {
      /* THE THIRD PROTECTED ACT. Changing the address the account signs in with
         is the one that hands somebody else the account, because the next
         password reset goes to the new address. It is gated here rather than on
         the route, because the SAME route also does a first verification of the
         address the council already holds, which needs no step-up at all: a
         resident proving the address they were given is not changing anything.
         Gating the route would ask for a password to confirm an address the
         council chose, which teaches people to type it at anything. */
      await this.assertSteppedUp(council, p, ctx.sessionId, 'change-email');
      const taken = (await this.tenant.query<any>(council,
        `SELECT 1 FROM property.portal_account WHERE email=$1 AND id<>$2`, [target, p.accountId]))[0];
      /* Said plainly, and this is NOT the enumeration oracle the sign-in page
         must avoid: the person asking is already signed in as themselves, so
         they learn nothing about anybody they could not learn by trying to
         register. Refusing silently here would leave them repeating a change
         that can never work. */
      if (taken) throw new BadRequestException('Another account already uses that email address. Contact the council if you think that is wrong.');
    }

    /* Six digits rather than a link. A link in an email opens in whichever
       browser the mail app chooses, which on a phone is not the one holding
       the resident's session, and the product's own experience of that is the
       "Powered by" footer problem: the resident ends up somewhere that is not
       the app, with no way back. A code is typed into the screen they are
       already looking at. `randomInt` because `Math.random` is not a source
       for anything that grants something. */
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await this.tenant.query(council,
      `UPDATE property.portal_email_verification SET used_at=now()
        WHERE account_id=$1 AND used_at IS NULL`, [p.accountId]);
    await this.tenant.query(council,
      `INSERT INTO property.portal_email_verification (account_id, email, token_hash, expires_at)
       VALUES ($1,$2, crypt($3, gen_salt('bf',10)), now() + ($4 || ' minutes')::interval)`,
      [p.accountId, target, code, String(VERIFY_MINUTES)]);

    /* ---- THE WORDING IS THE COUNCIL'S. THE CODE IS NOT. -------------------
       Every email this product sends a resident can have its wording written
       by the council, and this one is no exception: it is in the message
       catalogue as `portal_account.email_verification`.

       What a council must not be able to do by accident is send a confirmation
       email with no confirmation code in it. Saving a template that simply
       leaves `{code}` out would do exactly that, and the resident would be left
       staring at a code box with nothing to type. So the code block is appended
       to whatever the council wrote UNLESS their wording already places the
       code itself, which is checked against the actual six digits rather than
       against the field name. The council owns every word around it; the
       product guarantees the one thing the email exists to carry. */
    const codeBlock =
      `<p>Your confirmation code is <strong style="font-size:22px;letter-spacing:3px">${code}</strong></p>`
      + `<p>Type it into the app to confirm this address. It expires in ${VERIFY_MINUTES} minutes.</p>`;
    const written = await this.templates
      .render(council, 'portal_account.email_verification',
        { code, expiresInMinutes: VERIFY_MINUTES, email: target })
      .catch(() => null);
    const html = written
      ? (String(written.html || '').includes(code) ? written.html : written.html + codeBlock)
      : codeBlock + '<p>If you did not ask for this, you can ignore this message and nothing will change.</p>';

    await this.email.send(council, {
      to: target,
      subject: written?.subject || 'Confirm your email address',
      html,
    }, { commsBody: `A confirmation code was sent to ${target}.` }).catch(() => {
      /* The code is already stored, so a mail failure must not lose it and must
         not pretend it worked. */
      throw new BadRequestException('The confirmation code could not be sent. Check the address, or contact the council.');
    });

    await this.log(council, p.accountId, 'email_verify_sent', { email: target, ip: ctx.ip, userAgent: ctx.userAgent });
    return { sent: true, to: this.mask(target), expiresInMinutes: VERIFY_MINUTES };
  }

  /** Finish it. On a change, THIS is where the address moves onto the account. */
  async confirmVerification(council: string, p: PortalPrincipal, code: string, ctx: { ip?: string; userAgent?: string } = {}) {
    const submitted = String(code ?? '').replace(/\s/g, '');
    const v = (await this.tenant.query<any>(council,
      `SELECT id, email::text AS email, expires_at AS "expiresAt", attempts,
              (token_hash = crypt($2, token_hash)) AS ok
         FROM property.portal_email_verification
        WHERE account_id=$1 AND used_at IS NULL
        ORDER BY created_at DESC LIMIT 1`, [p.accountId, submitted]))[0];
    if (!v) throw new BadRequestException('There is no confirmation waiting. Ask for a new code.');
    if (new Date(v.expiresAt) <= new Date()) {
      throw new BadRequestException('That code has expired. Ask for a new one.');
    }
    if (Number(v.attempts) >= VERIFY_ATTEMPTS) {
      await this.tenant.query(council, `UPDATE property.portal_email_verification SET used_at=now() WHERE id=$1`, [v.id]);
      throw new BadRequestException('Too many attempts on that code. Ask for a new one.');
    }
    if (!v.ok) {
      await this.tenant.query(council, `UPDATE property.portal_email_verification SET attempts=attempts+1 WHERE id=$1`, [v.id]);
      throw new BadRequestException(`That code is not right. ${VERIFY_ATTEMPTS - Number(v.attempts) - 1} attempt(s) left before you need a new one.`);
    }

    const changed = v.email.toLowerCase() !== String(p.email ?? '').toLowerCase();
    await this.tenant.query(council,
      `UPDATE property.portal_email_verification SET used_at=now() WHERE id=$1`, [v.id]);
    /* ---- THE ADDRESS CAN HAVE BEEN TAKEN SINCE THE CODE WAS SENT -----------
       `startVerification` checks that no other account holds the address, and
       thirty minutes can pass before the code comes back. `portal_account.email`
       is UNIQUE, so the window ends in a constraint violation, which without
       this would reach the resident as "Something went wrong. Please try again"
       over a code that is correct and will never work. */
    try {
      await this.tenant.query(council,
        `UPDATE property.portal_account SET email=$2, email_verified=true, updated_at=now() WHERE id=$1`,
        [p.accountId, v.email]);
    } catch (e: any) {
      if (String(e?.code) === '23505') {
        throw new BadRequestException(
          'Another account has taken that email address since the code was sent. Contact the council if you think that is wrong.');
      }
      throw e;
    }
    await this.log(council, p.accountId, changed ? 'email_changed' : 'email_verified',
      { email: v.email, ip: ctx.ip, userAgent: ctx.userAgent,
        detail: changed ? 'Confirmed and moved onto the account' : 'Confirmed' });
    /* ---- AND A CHANGE OF SIGN-IN ADDRESS ENDS THE OTHER SESSIONS -----------
       The same argument `changePassword` already makes, and it is stronger
       here: the address an account signs in with is where its recovery goes, so
       changing it is the act somebody taking an account over performs. A
       resident who changes it because they think somebody else has been in
       their account must not leave that other session live for a fortnight.
       The caller's own session stays, because they are the one doing it.

       Only on a CHANGE. A first confirmation of the address the council already
       holds alters nothing and would be signing people out of their own phones
       for proving an address. */
    if (changed) {
      await this.tenant.query(council,
        `DELETE FROM property.portal_session
          WHERE account_id=$1 AND id <> COALESCE($2::uuid, '00000000-0000-0000-0000-000000000000'::uuid)`,
        [p.accountId, p.sessionId ?? null]);
    }
    return { verified: true, email: v.email, changed };
  }

  /** Obscured for the "we sent it to…" line, which has to be enough to
   *  recognise and not enough to harvest. */
  private mask(addr: string): string {
    const [user, domain] = String(addr).split('@');
    if (!domain) return '***';
    const head = user.slice(0, Math.min(2, user.length));
    return `${head}${'*'.repeat(Math.max(1, user.length - head.length))}@${domain}`;
  }

  // =========================================================================
  //  2. THE SECOND FACTOR, IF THE RESIDENT WANTS ONE
  // =========================================================================
  async status(council: string, p: PortalPrincipal) {
    const a = (await this.tenant.query<any>(council,
      `SELECT pa.mfa_enabled AS "enabled", pa.mfa_enabled_at AS "enabledAt", pa.email_verified AS "emailVerified",
              pa.email::text AS email,
              (pa.mfa_pending_secret IS NOT NULL) AS "enrolling",
              (SELECT count(*)::int FROM property.portal_recovery_code rc
                WHERE rc.account_id=pa.id AND rc.used_at IS NULL) AS "codesLeft"
         FROM property.portal_account pa WHERE pa.id=$1`, [p.accountId]))[0];
    if (!a) throw new NotFoundException('Account not found');
    return {
      enabled: a.enabled === true,
      enabledAt: a.enabledAt,
      enrolling: a.enrolling === true,
      recoveryCodesLeft: Number(a.codesLeft ?? 0),
      emailVerified: a.emailVerified === true,
      email: a.email,
      /* Said by the server rather than decided by the app, so the two cannot
         disagree about what is optional. */
      required: false,
      note: 'Two-factor sign-in is yours to turn on. The council does not require it.',
    };
  }

  /** Begin enrolment: mint a seed, seal it as PENDING, and hand back the URI
   *  the authenticator scans. Nothing is live until a code proves the resident
   *  really has it on their phone. */
  async beginEnrolment(council: string, p: PortalPrincipal) {
    const a = (await this.tenant.query<any>(council,
      `SELECT mfa_enabled AS "enabled", email::text AS email FROM property.portal_account WHERE id=$1`, [p.accountId]))[0];
    if (!a) throw new NotFoundException('Account not found');
    if (a.enabled) throw new BadRequestException('Two-factor sign-in is already on for this account.');
    const secret = base32Encode(randomBytes(20));
    await this.tenant.query(council,
      `UPDATE property.portal_account SET mfa_pending_secret=$2, updated_at=now() WHERE id=$1`,
      [p.accountId, await secrets.seal(this.tenant, council, SECRET.portalMfaPendingSecret(council, p.accountId), secret)]);
    const councilName = (await this.tenant.query<any>(council, `SELECT name FROM platform.council LIMIT 1`))[0]?.name || 'Council';
    return { secret, otpauth: otpauthUri(a.email, secret, councilName) };
  }

  /**
   * Finish enrolment. The recovery codes are minted HERE and returned in this
   * one response, because a resident who turns on a second factor and is not
   * given a way back is a resident who will lose their account to a lost phone.
   */
  async completeEnrolment(council: string, p: PortalPrincipal, code: string, ctx: { ip?: string; userAgent?: string } = {}) {
    const a = (await this.tenant.query<any>(council,
      `SELECT mfa_pending_secret AS pending, mfa_enabled AS "enabled" FROM property.portal_account WHERE id=$1`, [p.accountId]))[0];
    if (!a?.pending) throw new BadRequestException('Start setting up two-factor sign-in first.');
    if (a.enabled) throw new BadRequestException('Two-factor sign-in is already on for this account.');
    const seed = String(await secrets.read(this.tenant, council, SECRET.portalMfaPendingSecret(council, p.accountId), a.pending) ?? '');
    const hit = seed ? verifyTotp(seed, code) : null;
    if (!hit) throw new BadRequestException('That code is not right. Check your authenticator app and try the current code.');

    const codes = Array.from({ length: RECOVERY_CODES }, () => randomBytes(5).toString('hex').toUpperCase().replace(/(.{4})/g, '$1-').replace(/-$/, ''));
    await this.tenant.query(council,
      `UPDATE property.portal_account
          SET mfa_secret=$2, mfa_pending_secret=NULL, mfa_enabled=true, mfa_enabled_at=now(),
              mfa_last_step=$3, mfa_failed_count=0, mfa_locked_until=NULL, updated_at=now()
        WHERE id=$1`,
      [p.accountId, await secrets.seal(this.tenant, council, SECRET.portalMfaSecret(council, p.accountId), seed), hit.step]);
    await this.tenant.query(council, `DELETE FROM property.portal_recovery_code WHERE account_id=$1`, [p.accountId]);
    for (const c of codes) {
      await this.tenant.query(council,
        `INSERT INTO property.portal_recovery_code (account_id, code_hash) VALUES ($1, crypt($2, gen_salt('bf',10)))`,
        [p.accountId, c]);
    }
    await this.log(council, p.accountId, 'mfa_enabled', { ip: ctx.ip, userAgent: ctx.userAgent });
    return {
      enabled: true,
      recoveryCodes: codes,
      note: 'Keep these somewhere safe. Each one works once, and this is the only time they are shown.',
    };
  }

  /** Turn it off. Needs the current password, because an unattended session
   *  must not be able to remove the protection the session is standing on. */
  async disable(council: string, p: PortalPrincipal, password: string, ctx: { ip?: string; userAgent?: string } = {}) {
    const ok = (await this.tenant.query<any>(council,
      `SELECT (password_hash IS NOT NULL AND password_hash = crypt($2, password_hash)) AS ok
         FROM property.portal_account WHERE id=$1`, [p.accountId, String(password ?? '')]))[0]?.ok;
    if (!ok) throw new UnauthorizedException('That password is not right.');
    await this.tenant.query(council,
      `UPDATE property.portal_account
          SET mfa_enabled=false, mfa_secret=NULL, mfa_pending_secret=NULL, mfa_enabled_at=NULL,
              mfa_last_step=NULL, mfa_failed_count=0, mfa_locked_until=NULL, updated_at=now()
        WHERE id=$1`, [p.accountId]);
    await this.tenant.query(council, `DELETE FROM property.portal_recovery_code WHERE account_id=$1`, [p.accountId]);
    await this.log(council, p.accountId, 'mfa_disabled', { ip: ctx.ip, userAgent: ctx.userAgent });
    return { enabled: false };
  }

  /**
   * The sign-in half. Called by `PortalService.login` once the password is
   * right and before a session exists, so an account with a second factor
   * cannot get a session from a password alone.
   *
   * Returns `null` when there is nothing to do, so the caller's happy path is
   * unchanged for the overwhelming majority of residents who have not turned
   * this on.
   */
  async challengeIfEnrolled(council: string, accountId: string): Promise<{ required: true } | null> {
    const a = (await this.tenant.query<any>(council,
      `SELECT mfa_enabled AS "enabled" FROM property.portal_account WHERE id=$1`, [accountId]))[0];
    return a?.enabled ? { required: true } : null;
  }

  /**
   * Verify a code at sign-in, by TOTP or by one recovery code.
   *
   * The replay rule is the staff one: a code is accepted only for a time step
   * STRICTLY GREATER than the highest already accepted, so a code seen over a
   * shoulder cannot be used a second time inside its own window.
   */
  async verifyAtSignIn(council: string, accountId: string, code: string, ctx: { ip?: string; userAgent?: string } = {}) {
    const a = (await this.tenant.query<any>(council,
      `SELECT mfa_secret AS secret, mfa_last_step AS "lastStep", mfa_failed_count AS failed,
              mfa_locked_until AS "lockedUntil", email::text AS email
         FROM property.portal_account WHERE id=$1 AND mfa_enabled`, [accountId]))[0];
    if (!a) throw new BadRequestException('Two-factor sign-in is not on for this account.');
    if (a.lockedUntil && new Date(a.lockedUntil) > new Date()) {
      throw new UnauthorizedException(`Too many wrong codes. Try again in ${MFA_LOCK_MINUTES} minutes, or use a recovery code.`);
    }

    const submitted = String(code ?? '').replace(/\s/g, '').toUpperCase();
    /* A recovery code is tried FIRST and only when it looks like one, so a
       mistyped six-digit code is never burnt against the recovery list. */
    if (/^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{2}$/.test(submitted)) {
      const rc = (await this.tenant.query<any>(council,
        `SELECT id FROM property.portal_recovery_code
          WHERE account_id=$1 AND used_at IS NULL AND code_hash = crypt($2, code_hash) LIMIT 1`,
        [accountId, submitted]))[0];
      if (rc) {
        await this.tenant.query(council, `UPDATE property.portal_recovery_code SET used_at=now() WHERE id=$1`, [rc.id]);
        await this.tenant.query(council,
          `UPDATE property.portal_account SET mfa_failed_count=0, mfa_locked_until=NULL WHERE id=$1`, [accountId]);
        await this.log(council, accountId, 'mfa_recovery_used', { email: a.email, ip: ctx.ip, userAgent: ctx.userAgent });
        return { ok: true, usedRecoveryCode: true };
      }
    }

    const seed = String(await secrets.read(this.tenant, council, SECRET.portalMfaSecret(council, accountId), a.secret) ?? '');
    const hit = seed ? verifyTotp(seed, submitted) : null;
    if (!hit || (a.lastStep != null && hit.step <= Number(a.lastStep))) {
      const next = (await this.tenant.query<any>(council,
        `UPDATE property.portal_account
            SET mfa_failed_count = mfa_failed_count + 1,
                mfa_locked_until = CASE WHEN mfa_failed_count + 1 >= $2 THEN now() + ($3 || ' minutes')::interval ELSE mfa_locked_until END
          WHERE id=$1 RETURNING mfa_locked_until`, [accountId, MFA_MAX_FAILED, String(MFA_LOCK_MINUTES)]))[0];
      await this.log(council, accountId, 'mfa_failed', { email: a.email, ip: ctx.ip, userAgent: ctx.userAgent });
      if (next?.mfa_locked_until && new Date(next.mfa_locked_until) > new Date()) {
        throw new UnauthorizedException(`Too many wrong codes. Try again in ${MFA_LOCK_MINUTES} minutes, or use a recovery code.`);
      }
      /* The same sentence whether the code was wrong or already used: telling
         somebody their replayed code was "already used" confirms they had a
         real one. */
      throw new UnauthorizedException('That code is not right. Check your authenticator app and use the current code.');
    }
    await this.tenant.query(council,
      `UPDATE property.portal_account SET mfa_last_step=$2, mfa_failed_count=0, mfa_locked_until=NULL WHERE id=$1`,
      [accountId, hit.step]);
    return { ok: true, usedRecoveryCode: false };
  }

  // =========================================================================
  //  3. THE STEP-UP
  // =========================================================================
  /**
   * Re-authenticate. The password always works; a resident with a second
   * factor may use a code instead, which is the faster one on a phone.
   */
  async stepUp(council: string, p: PortalPrincipal, sessionId: string | undefined,
               body: { password?: string; code?: string }, ctx: { ip?: string; userAgent?: string } = {}) {
    if (!sessionId) throw new UnauthorizedException('Sign in again to continue.');
    const a = (await this.tenant.query<any>(council,
      `SELECT mfa_enabled AS "enabled",
              (password_hash IS NOT NULL AND password_hash = crypt($2, password_hash)) AS "passwordOk"
         FROM property.portal_account WHERE id=$1`, [p.accountId, String(body?.password ?? '')]))[0];
    if (!a) throw new NotFoundException('Account not found');

    let ok = body?.password ? a.passwordOk === true : false;
    if (!ok && body?.code && a.enabled) {
      ok = !!(await this.verifyAtSignIn(council, p.accountId, body.code, ctx).catch(() => null));
    }
    if (!ok) {
      await this.log(council, p.accountId, 'step_up_failed', { ip: ctx.ip, userAgent: ctx.userAgent });
      throw new UnauthorizedException(a.enabled
        ? 'That password or code is not right.'
        : 'That password is not right.');
    }
    await this.tenant.query(council,
      `UPDATE property.portal_session SET stepped_up_at=now() WHERE id=$1 AND account_id=$2`, [sessionId, p.accountId]);
    await this.log(council, p.accountId, 'stepped_up', { ip: ctx.ip, userAgent: ctx.userAgent });
    return { ok: true, goodForMinutes: STEP_UP_MINUTES };
  }

  /**
   * The gate every protected act calls. Throws with the ACTION NAMED, because
   * "please re-enter your password" without saying what for is how a
   * re-authentication prompt teaches people to type their password at anything
   * that asks.
   */
  async assertSteppedUp(council: string, p: PortalPrincipal, sessionId: string | undefined, action: StepUpAction) {
    if (!sessionId) throw new UnauthorizedException('Sign in again to continue.');
    const s = (await this.tenant.query<any>(council,
      `SELECT (stepped_up_at IS NOT NULL AND stepped_up_at > now() - ($3 || ' minutes')::interval) AS fresh
         FROM property.portal_session WHERE id=$1 AND account_id=$2`,
      [sessionId, p.accountId, String(STEP_UP_MINUTES)]))[0];
    if (s?.fresh) return;
    throw new ForbiddenException({
      message: `For your security, confirm it is you before you ${STEP_UP_ACTIONS[action]}.`,
      stepUpRequired: true,
      action,
    });
  }

  /** What the app needs to draw the prompt: which ways in are open to this
   *  resident, and whether they are already elevated. */
  async stepUpState(council: string, p: PortalPrincipal, sessionId?: string) {
    const r = (await this.tenant.query<any>(council,
      `SELECT pa.mfa_enabled AS "mfaEnabled",
              (se.stepped_up_at IS NOT NULL AND se.stepped_up_at > now() - ($3 || ' minutes')::interval) AS fresh
         FROM property.portal_account pa
         LEFT JOIN property.portal_session se ON se.id=$2 AND se.account_id=pa.id
        WHERE pa.id=$1`, [p.accountId, sessionId ?? null, String(STEP_UP_MINUTES)]))[0];
    return {
      stepped: r?.fresh === true,
      goodForMinutes: STEP_UP_MINUTES,
      canUsePassword: true,
      canUseCode: r?.mfaEnabled === true,
      protects: STEP_UP_ACTIONS,
    };
  }
}
