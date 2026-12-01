import { Injectable, Logger, BadRequestException, ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import * as QRCode from 'qrcode';
import { TenantService } from '../database/tenant.service';
import { AuthPolicyService, AuthPolicy } from './auth-policy.service';
import {
  newTotpSecret, otpauthUri, verifyTotp, newRecoveryCodes, normaliseRecoveryCode,
  TOTP_SKEW_STEPS, TOTP_PERIOD_SECONDS, TOTP_DIGITS,
} from './totp.util';
import { SECRET, secrets } from './secret-store';
import { SecretUnavailableError } from './secret-vault';

/* =============================================================================
 * Multi-factor authentication — time-based one-time passwords (RFC 6238).
 *
 * The arithmetic lives in totp.util.ts and is asserted against RFC 6238's own
 * published test vectors. This file is the product rules around it: who has to
 * use it, how enrolment is proved, what happens when the phone is lost, and how
 * it composes with single sign-on.
 * ===========================================================================*/

/** Per-account failure budget for the second factor, mirroring the password
 *  lockout in AuthService. The in-process RateLimitGuard blunts a burst from one
 *  address; this is what survives a restart and covers an attacker rotating
 *  source addresses, because it is counted in the database against the account. */
const MFA_MAX_FAILED = 5;
const MFA_LOCK_MINUTES = 15;

/** How many recovery codes to issue. Ten is enough for the realistic worst case
 *  (a lost phone plus a few fumbled attempts) and few enough to fit on the piece
 *  of paper a person actually puts in a drawer. */
const RECOVERY_CODE_COUNT = 10;

/** A started-but-unfinished enrolment is discarded after this long. It protects
 *  nothing while pending, but a stale pending secret sitting in the row forever
 *  is a credential-shaped thing with no owner. */
const ENROLMENT_TTL_MINUTES = 30;

export interface MfaStatus {
  enabled: boolean;
  /** Is a second factor required of this person by policy, role or their own account? */
  required: boolean;
  requiredBy: string | null;
  pending: boolean;
  recoveryCodesRemaining: number;
  /** ISO date by which enrolment must be completed, when a grace period applies. */
  graceUntil: string | null;
  lockedUntil: string | null;
}

@Injectable()
export class MfaService {
  private readonly log = new Logger('MfaService');

  constructor(private readonly tenant: TenantService, private readonly policy: AuthPolicyService) {}

  // ---- Who has to use it ----------------------------------------------------

  /**
   * The effective requirement for one account, from three independent sources:
   *
   *   * the council-wide policy (auth_policy.mfa_required_all),
   *   * the person's ROLE (app_role.mfa_required) — this is the one that lets a
   *     council require a second factor of anyone who can write off rates or run
   *     a payment file without imposing it on the whole depot, because those
   *     powers already live on the role, and
   *   * the individual account (app_user.mfa_required).
   *
   * Any of the three requires it. There is deliberately no way to exempt an
   * individual from a role or council-wide requirement: an exemption list on a
   * security control is a list of the accounts worth attacking.
   */
  async status(council: string, userId: string): Promise<MfaStatus> {
    const policy = await this.policy.get(council);
    const u = (await this.tenant.query<any>(council,
      `SELECT u.mfa_enabled AS "enabled", u.mfa_required AS "userRequired", u.mfa_pending_secret AS "pending",
              u.mfa_locked_until AS "lockedUntil",
              COALESCE(r.mfa_required, false) AS "roleRequired", r.name AS "roleName",
              (SELECT count(*)::int FROM platform.app_user_recovery_code rc WHERE rc.user_id=u.id AND rc.used_at IS NULL) AS "codesLeft"
         FROM platform.app_user u LEFT JOIN platform.app_role r ON r.id=u.role_id
        WHERE u.id=$1`, [userId]))[0];
    if (!u) throw new NotFoundException('User not found');

    let requiredBy: string | null = null;
    if (u.userRequired) requiredBy = 'this account';
    else if (u.roleRequired) requiredBy = `the ${u.roleName || 'assigned'} role`;
    else if (policy.mfaRequiredAll) requiredBy = 'council policy';

    // A date to put in front of the person, not an enforcement point — and the
    // distinction is deliberate. Enforcement is binary and lives in
    // AuthService.completeSignIn: with mfa_grace_days = 0 the council has said
    // "today", and a person who is required to have a factor and does not gets an
    // enrolment challenge instead of a session. With any grace at all they are
    // let in and nagged. Anchoring a real deadline would need a "the requirement
    // started on…" column per person, and inventing one from the account's
    // creation date would produce deadlines in the past for every existing staff
    // member on the day the policy is switched on — which is a mass lockout
    // dressed up as a grace period. Better to be honest about which of the two
    // states this is.
    const graceUntil = requiredBy && policy.mfaGraceDays > 0
      ? new Date(Date.now() + policy.mfaGraceDays * 86_400_000).toISOString().slice(0, 10)
      : null;

    return {
      enabled: !!u.enabled,
      required: !!requiredBy,
      requiredBy,
      pending: !!u.pending,
      recoveryCodesRemaining: u.codesLeft ?? 0,
      graceUntil: u.enabled ? null : graceUntil,
      lockedUntil: u.lockedUntil ? new Date(u.lockedUntil).toISOString() : null,
    };
  }

  // ---- Enrolment ------------------------------------------------------------

  /**
   * Step one: generate a secret and show it as a QR code.
   *
   * The secret goes into `mfa_pending_secret`, NOT `mfa_secret`, and
   * `mfa_enabled` is untouched. That separation is the whole point: switching
   * MFA on because we displayed a QR code locks out everybody whose camera did
   * not focus, whose authenticator app was not installed, or who closed the tab.
   * The factor becomes real in `confirmEnrolment`, when the person has proved
   * they can generate a code from it.
   */
  async beginEnrolment(council: string, userId: string): Promise<{ secret: string; otpauthUri: string; qrDataUrl: string; digits: number; period: number }> {
    const u = (await this.tenant.query<any>(council,
      `SELECT username, display_name AS "displayName", mfa_enabled AS "enabled" FROM platform.app_user WHERE id=$1 AND is_active`, [userId]))[0];
    if (!u) throw new NotFoundException('User not found');
    if (u.enabled) throw new BadRequestException('Multi-factor authentication is already switched on for this account. Turn it off first if you want to move it to a new device.');

    const secret = newTotpSecret();
    // Encrypted at rest from the moment it exists. A half-finished enrolment's
    // seed is every bit as good to an attacker as a finished one — it becomes
    // the live factor the instant the person types one correct code — so there
    // is no window in which it sits in the database in clear.
    await this.tenant.query(council,
      `UPDATE platform.app_user SET mfa_pending_secret=$2, mfa_pending_at=now() WHERE id=$1`,
      [userId, await secrets.seal(this.tenant, council, SECRET.mfaPendingSecret(council, userId), secret)]);

    const councilName = (await this.tenant.query<any>(council, `SELECT name FROM platform.council LIMIT 1`))[0]?.name || 'LGERP';
    const uri = otpauthUri(u.username, secret, `${councilName} LGERP`);
    // `qrcode` is already a production dependency (rates uses it for BPAY/QR
    // payment slips), so this costs nothing new. A data URL keeps the image in
    // the JSON response — no second authenticated request for an image that
    // encodes a live credential, and nothing written to disk.
    const qrDataUrl = await QRCode.toDataURL(uri, { errorCorrectionLevel: 'M', margin: 1, width: 240 });
    return { secret, otpauthUri: uri, qrDataUrl, digits: TOTP_DIGITS, period: TOTP_PERIOD_SECONDS };
  }

  /**
   * Step two: the person types a code from their app. Only now does the factor
   * become real, and only now are recovery codes issued — they are shown once,
   * here, and never again.
   */
  async confirmEnrolment(council: string, userId: string, code: string): Promise<{ enabled: true; recoveryCodes: string[] }> {
    const u = (await this.tenant.query<any>(council,
      `SELECT mfa_pending_secret AS "pending", mfa_pending_at AS "pendingAt", mfa_enabled AS "enabled"
         FROM platform.app_user WHERE id=$1 AND is_active`, [userId]))[0];
    if (!u) throw new NotFoundException('User not found');
    if (u.enabled) throw new BadRequestException('Multi-factor authentication is already switched on for this account.');
    if (!u.pending) throw new BadRequestException('Start the setup again — no authenticator was being set up for this account.');
    if (u.pendingAt && Date.now() - new Date(u.pendingAt).getTime() > ENROLMENT_TTL_MINUTES * 60_000) {
      await this.tenant.query(council, `UPDATE platform.app_user SET mfa_pending_secret=NULL, mfa_pending_at=NULL WHERE id=$1`, [userId]);
      throw new BadRequestException('That setup has expired. Start again to get a fresh QR code.');
    }

    const pending = await secrets.read(this.tenant, council, SECRET.mfaPendingSecret(council, userId), u.pending);
    if (!pending) throw new BadRequestException('Start the setup again — the code being set up for this account could not be read.');
    const match = verifyTotp(pending, code);
    if (!match) throw new BadRequestException('That code is not right. Check the time on your phone, wait for the next code, and try again.');

    const codes = newRecoveryCodes(RECOVERY_CODE_COUNT);
    /*
     * The seed is RE-SEALED rather than copied across.
     *
     * `SET mfa_secret = mfa_pending_secret` used to be a straight column copy
     * and is now impossible, because each ciphertext is bound to the column it
     * lives in: the additional authenticated data includes `mfa_pending_secret`,
     * so the same bytes sitting in `mfa_secret` would fail tag verification and
     * the person's brand-new authenticator would never work again. That is the
     * binding doing its job — it is exactly the property that stops an attacker
     * moving a seed from a row they control onto somebody else's — so the copy
     * becomes decrypt-then-seal-for-the-new-home.
     */
    const sealedLive = await secrets.seal(this.tenant, council, SECRET.mfaSecret(council, userId), pending);
    await this.tenant.query(council,
      `UPDATE platform.app_user
          SET mfa_secret=$3, mfa_pending_secret=NULL, mfa_pending_at=NULL,
              mfa_enabled=true, mfa_enabled_at=now(), mfa_last_step=$2,
              mfa_failed_count=0, mfa_locked_until=NULL
        WHERE id=$1`, [userId, match.step, sealedLive]);
    await this.replaceRecoveryCodes(council, userId, codes);
    await this.logEvent(council, userId, 'mfa_enabled');
    return { enabled: true, recoveryCodes: codes };
  }

  /** Recovery codes are hashed with pgcrypto bcrypt — the same treatment as a
   *  password, because that is exactly what they are: a string that grants a
   *  session. Regenerating replaces the whole set, so an old printout stops
   *  working the moment a new one is issued. */
  private async replaceRecoveryCodes(council: string, userId: string, codes: string[]): Promise<void> {
    await this.tenant.query(council, `DELETE FROM platform.app_user_recovery_code WHERE user_id=$1`, [userId]);
    for (const c of codes) {
      await this.tenant.query(council,
        `INSERT INTO platform.app_user_recovery_code (user_id, code_hash) VALUES ($1, crypt($2, gen_salt('bf',10)))`, [userId, c]);
    }
  }

  async regenerateRecoveryCodes(council: string, userId: string, code: string): Promise<{ recoveryCodes: string[] }> {
    const v = await this.verifySecondFactor(council, userId, code, { allowRecovery: false });
    if (!v.ok) throw new BadRequestException(v.message);
    const codes = newRecoveryCodes(RECOVERY_CODE_COUNT);
    await this.replaceRecoveryCodes(council, userId, codes);
    return { recoveryCodes: codes };
  }

  /**
   * Switch the factor off. Requires a current code — otherwise anyone who walks
   * up to an unlocked screen can remove the second factor, which makes it a
   * decoration rather than a control. Refused outright when policy requires MFA
   * of this person: the way out of a required factor is an administrator reset,
   * which is audited.
   */
  async disable(council: string, userId: string, code: string): Promise<{ enabled: false }> {
    const st = await this.status(council, userId);
    if (!st.enabled) return { enabled: false };
    if (st.required) {
      throw new ForbiddenException(`Multi-factor authentication is required by ${st.requiredBy}, so it cannot be turned off here. Ask an administrator if you need it reset.`);
    }
    const v = await this.verifySecondFactor(council, userId, code, { allowRecovery: true });
    if (!v.ok) throw new BadRequestException(v.message);
    await this.clearFactor(council, userId, null);
    await this.logEvent(council, userId, 'mfa_disabled');
    return { enabled: false };
  }

  // ---- Verification ---------------------------------------------------------

  /**
   * Check a submitted second factor.
   *
   * Three properties, all of which have to hold at once:
   *
   * REPLAY. A TOTP code is valid for a 90-second window, so "it was right" is
   * not enough — it must not have been accepted before. `mfa_last_step` records
   * the highest time step ever accepted, and the update is conditional
   * (`WHERE mfa_last_step < $2`), so the database decides the winner. Two
   * simultaneous submissions of the same code cannot both succeed, and a code
   * shoulder-surfed or captured from a phishing page is worthless the instant
   * the real user has used it.
   *
   * LOCKOUT. Six digits is a million possibilities, which is not a second factor
   * if it can be tried without limit. Five failures locks the factor for fifteen
   * minutes, counted in the database against the account (the route-level
   * RateLimitGuard covers the per-address burst; this covers the patient
   * attacker with many addresses).
   *
   * RECOVERY CODES. Single-use, checked only when a TOTP code does not match,
   * and spent atomically.
   */
  async verifySecondFactor(
    council: string,
    userId: string,
    submitted: string,
    opts: { allowRecovery?: boolean } = {},
  ): Promise<{ ok: boolean; method?: 'totp' | 'recovery'; message?: string; lockedUntil?: string }> {
    const u = (await this.tenant.query<any>(council,
      `SELECT mfa_enabled AS "enabled", mfa_secret AS "secret", mfa_last_step AS "lastStep",
              mfa_failed_count AS "failed", mfa_locked_until AS "lockedUntil", is_active AS "isActive"
         FROM platform.app_user WHERE id=$1`, [userId]))[0];
    if (!u || !u.isActive) return { ok: false, message: 'Sign in again.' };
    if (!u.enabled || !u.secret) return { ok: false, message: 'Multi-factor authentication is not set up for this account.' };

    if (u.lockedUntil && new Date(u.lockedUntil) > new Date()) {
      return { ok: false, message: `Too many incorrect codes — this account's second factor is locked for ${MFA_LOCK_MINUTES} minutes.`, lockedUntil: new Date(u.lockedUntil).toISOString() };
    }

    /*
     * FAILING CLOSED IS THE WHOLE POINT OF THIS BLOCK.
     *
     * If the seed cannot be decrypted — the keyring was lost when the database
     * was restored onto a new machine, or somebody moved a ciphertext between
     * rows — the tempting behaviours are both catastrophic: treating it as "no
     * factor configured" waves the person straight through with a password
     * alone, and letting the raw ciphertext reach verifyTotp produces codes that
     * match nothing while the system reports a working second factor. Neither
     * failure announces itself. So: refuse, say why, and name the remedy — an
     * administrator reset, which already exists and is already audited.
     */
    let seed: string;
    try {
      seed = String(await secrets.read(this.tenant, council, SECRET.mfaSecret(council, userId), u.secret) ?? '');
    } catch (e) {
      if (!(e instanceof SecretUnavailableError)) throw e;
      this.log.error(`${council}: the second-factor seed for user ${userId} could not be decrypted (${e.detail}). Refusing the sign-in; an administrator must reset the authenticator.`);
      await this.logEvent(council, userId, 'mfa_unreadable', e.detail);
      return { ok: false, message: 'Your authenticator could not be checked on this server. Ask an administrator to reset it for you — do not keep trying codes.' };
    }
    if (!seed) return { ok: false, message: 'Multi-factor authentication is not set up for this account.' };

    const code = String(submitted ?? '').trim();
    const match = verifyTotp(seed, code, { skewSteps: TOTP_SKEW_STEPS });
    if (match) {
      // Replay guard. The UPDATE is the decision, not the SELECT above it.
      const advanced = (await this.tenant.query<any>(council,
        `UPDATE platform.app_user
            SET mfa_last_step=$2, mfa_failed_count=0, mfa_locked_until=NULL
          WHERE id=$1 AND (mfa_last_step IS NULL OR mfa_last_step < $2)
          RETURNING id`, [userId, match.step]))[0];
      if (!advanced) {
        await this.countFailure(council, userId);
        await this.logEvent(council, userId, 'mfa_failed', 'code reused');
        return { ok: false, message: 'That code has already been used. Wait for your app to show the next one.' };
      }
      return { ok: true, method: 'totp' };
    }

    // Recovery code. Only tried when a TOTP code did not match, and only where
    // the caller allows it (turning the factor off with a recovery code is fine;
    // MINTING a new set of recovery codes with one is not, because then a single
    // leaked code becomes ten).
    if (opts.allowRecovery !== false && code) {
      const normalised = normaliseRecoveryCode(code);
      const hit = (await this.tenant.query<any>(council,
        `SELECT id FROM platform.app_user_recovery_code
          WHERE user_id=$1 AND used_at IS NULL AND code_hash = crypt($2, code_hash) LIMIT 1`, [userId, normalised]))[0];
      if (hit) {
        // Spend it atomically — `used_at IS NULL` in the WHERE is what makes it
        // single-use even if the same code is submitted twice at once.
        const spent = (await this.tenant.query<any>(council,
          `UPDATE platform.app_user_recovery_code SET used_at=now() WHERE id=$1 AND used_at IS NULL RETURNING id`, [hit.id]))[0];
        if (spent) {
          await this.tenant.query(council, `UPDATE platform.app_user SET mfa_failed_count=0, mfa_locked_until=NULL WHERE id=$1`, [userId]);
          await this.logEvent(council, userId, 'mfa_recovery');
          return { ok: true, method: 'recovery' };
        }
      }
    }

    const locked = await this.countFailure(council, userId);
    await this.logEvent(council, userId, 'mfa_failed');
    if (locked) return { ok: false, message: `Too many incorrect codes — this account's second factor is locked for ${MFA_LOCK_MINUTES} minutes.` };
    return { ok: false, message: 'That code is not right. Check your authenticator app and try again.' };
  }

  private async countFailure(council: string, userId: string): Promise<boolean> {
    const next = (await this.tenant.query<any>(council,
      `UPDATE platform.app_user
          SET mfa_failed_count = mfa_failed_count + 1,
              mfa_locked_until = CASE WHEN mfa_failed_count + 1 >= $2 THEN now() + ($3 || ' minutes')::interval ELSE mfa_locked_until END
        WHERE id=$1 RETURNING mfa_locked_until AS "lockedUntil"`,
      [userId, MFA_MAX_FAILED, String(MFA_LOCK_MINUTES)]))[0];
    return !!(next?.lockedUntil && new Date(next.lockedUntil) > new Date());
  }

  // ---- Composition with single sign-on --------------------------------------

  /**
   * Did the identity provider already perform multi-factor authentication?
   *
   * DECISION: when the provider says it did, LGERP does not ask again.
   * Challenging somebody for a TOTP code five seconds after Entra ID pushed a
   * number-match prompt to the same phone is not additional security — the two
   * factors are the same factor — and it is the sort of thing that gets a
   * security control switched off entirely.
   *
   * BUT it only applies when the token actually EVIDENCES a second factor. The
   * tempting shortcut is "the sign-in came through SSO, therefore MFA" — that is
   * wrong, because a tenant with conditional access disabled does password-only
   * SSO, and taking that as satisfying the council's MFA requirement silently
   * turns the requirement off for everyone the day federation is enabled.
   *
   * So: `amr` must contain a genuinely multi-factor method, or `acr` must match
   * one the council listed. Absent both, LGERP asks for its own code. And the
   * whole behaviour is a setting (mfa_trust_idp) a council can turn off if their
   * auditor prefers belt and braces.
   */
  idpSatisfiesMfa(policy: AuthPolicy, amr: string[], acr: string | null): boolean {
    if (!policy.mfaTrustIdp) return false;
    if (acr && policy.mfaAcceptedAcr.length && policy.mfaAcceptedAcr.includes(acr)) return true;
    // Values from RFC 8176 plus the ones Entra ID and ADFS actually emit.
    // 'pwd' is deliberately absent — a password is the first factor, not a
    // second one. 'mfa' is the claim that says several were used.
    const MULTI_FACTOR_AMR = new Set(['mfa', 'otp', 'sms', 'tel', 'hwk', 'swk', 'fido', 'face', 'fpt', 'iris', 'retina', 'vbm', 'mca', 'ngcmfa', 'multipleauthn', 'phr', 'phh']);
    return amr.some((m) => MULTI_FACTOR_AMR.has(String(m).toLowerCase()));
  }

  // ---- Administration -------------------------------------------------------

  /**
   * Reset somebody's second factor — the "I have lost my phone" path.
   *
   * This is itself a sensitive act: it removes a security control from an
   * account, and an attacker who can persuade a helpful administrator to do it
   * has defeated the whole mechanism. So it is audited the way migration 0188
   * audits every other access-control change: the write goes through
   * `withUser`, which sets the `app.current_user_id` GUC that the audit trigger
   * reads, and migration 0191 adds `mfa_enabled` to the trigger's WHEN clause so
   * this update actually files a row naming the administrator who did it. It is
   * also recorded in platform.login_event, where an administrator will look.
   */
  async adminReset(council: string, actor: string | null, userId: string): Promise<{ ok: true; displayName: string }> {
    const u = (await this.tenant.query<any>(council,
      `SELECT display_name AS "displayName", mfa_enabled AS "enabled" FROM platform.app_user WHERE id=$1`, [userId]))[0];
    if (!u) throw new NotFoundException('User not found');
    await this.clearFactor(council, userId, actor);
    await this.logEvent(council, userId, 'mfa_reset');
    this.log.warn(`${council}: multi-factor authentication reset for ${u.displayName} by ${actor ?? 'an unidentified administrator'}.`);
    return { ok: true, displayName: u.displayName };
  }

  private async clearFactor(council: string, userId: string, actor: string | null): Promise<void> {
    await this.tenant.withUser(council, actor, (c) => c.query(
      `UPDATE platform.app_user
          SET mfa_enabled=false, mfa_secret=NULL, mfa_pending_secret=NULL, mfa_pending_at=NULL,
              mfa_enabled_at=NULL, mfa_last_step=NULL, mfa_failed_count=0, mfa_locked_until=NULL, mfa_reset_at=now()
        WHERE id=$1`, [userId]));
    await this.tenant.query(council, `DELETE FROM platform.app_user_recovery_code WHERE user_id=$1`, [userId]);
  }

  /** Require (or stop requiring) a second factor of one person. Audited by the
   *  same trigger, via `withUser`. */
  async setUserRequired(council: string, actor: string | null, userId: string, required: boolean) {
    await this.tenant.withUser(council, actor, (c) => c.query(
      `UPDATE platform.app_user SET mfa_required=$2 WHERE id=$1 AND NOT is_service_account`, [userId, required === true]));
    return { id: userId, mfaRequired: required === true };
  }

  /** Require a second factor of everybody holding a role. */
  async setRoleRequired(council: string, actor: string | null, roleId: string, required: boolean) {
    await this.tenant.withUser(council, actor, (c) => c.query(
      `UPDATE platform.app_role SET mfa_required=$2 WHERE id=$1`, [roleId, required === true]));
    return { id: roleId, mfaRequired: required === true };
  }

  /** Administration → System Users overview: who is covered and who is not. */
  listUserFactors(council: string) {
    return this.tenant.query(council,
      `SELECT u.id, u.username, u.display_name AS "displayName",
              u.mfa_enabled AS "mfaEnabled", u.mfa_required AS "mfaRequired",
              COALESCE(r.mfa_required,false) AS "roleMfaRequired",
              u.external_idp AS "externalIdp", u.external_subject IS NOT NULL AS "ssoLinked",
              u.local_login_always_allowed AS "breakGlass",
              (SELECT count(*)::int FROM platform.app_user_recovery_code rc WHERE rc.user_id=u.id AND rc.used_at IS NULL) AS "recoveryCodesRemaining"
         FROM platform.app_user u LEFT JOIN platform.app_role r ON r.id=u.role_id
        WHERE NOT u.is_service_account ORDER BY u.display_name`);
  }

  /** Flag (or unflag) an account as able to sign in with its local password even
   *  under a single-sign-on-only policy. Audited. */
  async setBreakGlass(council: string, actor: string | null, userId: string, allowed: boolean) {
    await this.tenant.withUser(council, actor, (c) => c.query(
      `UPDATE platform.app_user SET local_login_always_allowed=$2 WHERE id=$1 AND NOT is_service_account`, [userId, allowed === true]));
    return { id: userId, breakGlass: allowed === true };
  }

  private async logEvent(council: string, userId: string, event: string, detail?: string): Promise<void> {
    await this.tenant.query(council,
      `INSERT INTO platform.login_event (user_id, login_name, full_name, event, user_agent)
       SELECT id, username, display_name, $2, $3 FROM platform.app_user WHERE id=$1`,
      [userId, event, detail || null]).catch(() => {});
  }
}
