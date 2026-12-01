import { Injectable, BadRequestException, Logger } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { TtlCache } from '../common/ttl-cache';

/* =============================================================================
 * platform.auth_policy — the council's authentication rules.
 *
 * One singleton row, read on the sign-in path, so it is cached for a few
 * seconds. Everything in it defaults to today's behaviour: local passwords
 * allowed, no MFA required of anybody.
 * ===========================================================================*/

export interface AuthPolicy {
  localPasswordPolicy: 'allow' | 'sso_only';
  ssoUnreachableGraceMinutes: number;
  mfaRequiredAll: boolean;
  mfaGraceDays: number;
  mfaTrustIdp: boolean;
  mfaAcceptedAcr: string[];
}

const DEFAULT_POLICY: AuthPolicy = {
  localPasswordPolicy: 'allow',
  ssoUnreachableGraceMinutes: 10,
  mfaRequiredAll: false,
  mfaGraceDays: 7,
  mfaTrustIdp: true,
  mfaAcceptedAcr: [],
};

@Injectable()
export class AuthPolicyService {
  private readonly log = new Logger('AuthPolicyService');
  private readonly cache = new TtlCache<AuthPolicy>(64);

  constructor(private readonly tenant: TenantService) {}

  private key(council: string) { return council.toUpperCase(); }

  async get(council: string): Promise<AuthPolicy> {
    const hit = this.cache.get(this.key(council));
    if (hit) return hit;
    let policy = DEFAULT_POLICY;
    try {
      const row = (await this.tenant.query<any>(council,
        `SELECT local_password_policy AS "localPasswordPolicy",
                sso_unreachable_grace_minutes AS "ssoUnreachableGraceMinutes",
                mfa_required_all AS "mfaRequiredAll", mfa_grace_days AS "mfaGraceDays",
                mfa_trust_idp AS "mfaTrustIdp", mfa_accepted_acr AS "mfaAcceptedAcr"
           FROM platform.auth_policy WHERE id=1`))[0];
      if (row) policy = { ...DEFAULT_POLICY, ...row, mfaAcceptedAcr: row.mfaAcceptedAcr || [] };
    } catch {
      // A database that has not run migration 0191 yet must still be able to
      // sign people in. Failing closed here would mean an upgrade that stalls
      // half-way locks everybody out; the defaults are exactly today's rules.
    }
    this.cache.set(this.key(council), policy, 15_000);
    return policy;
  }

  invalidate(council: string) { this.cache.delete(this.key(council)); }

  /**
   * Save the policy.
   *
   * THE ONE RULE WORTH READING: you cannot switch to 'sso_only' unless somebody
   * can still get in without the identity provider.
   *
   * 'sso_only' says "an account linked to the provider must authenticate there".
   * If the provider is misconfigured, its certificate expires, the tenant is
   * migrated, or a firewall rule changes, that setting locks out every staff
   * member INCLUDING every administrator, with no remedy short of somebody with
   * database credentials editing a row by hand — on a system delivered as a zip
   * to a council that may have no vendor on call.
   *
   * So the API refuses to enter that state unless at least one active
   * FULL administrator ('*') either carries local_login_always_allowed or has no
   * federated link at all. That is a door that stays open by construction, and
   * the message says exactly what to do about it.
   *
   * (Two further layers back this up: the policy is suspended automatically
   * while the provider is unreachable — see AuthService.assertLocalPasswordAllowed
   * — and AUTH_SSO_BREAK_GLASS=1 disables it for whoever can restart the
   * service. Three independent layers, because the failure is unrecoverable.)
   */
  async save(council: string, actor: string | null, dto: any): Promise<AuthPolicy> {
    const localPolicy = dto?.localPasswordPolicy === 'sso_only' ? 'sso_only' : 'allow';
    if (localPolicy === 'sso_only') {
      const n = (await this.tenant.query<any>(council,
        `SELECT count(*)::int AS n
           FROM platform.app_user u JOIN platform.app_role r ON r.id = u.role_id
          WHERE u.is_active AND NOT u.is_service_account
            AND '*' = ANY(r.permissions)
            AND (u.local_login_always_allowed OR u.external_subject IS NULL)`))[0].n;
      if (n < 1) {
        throw new BadRequestException(
          'At least one active administrator must be able to sign in without the identity provider before you can require single sign-on. ' +
          'Tick "Always allow local password sign-in" on an administrator account first — otherwise a problem at the provider would lock everybody out permanently.');
      }
    }
    // 0 is meaningful and allowed: "always ask the provider before refusing a
    // password". It costs one metadata fetch per refused sign-in — which only
    // happens for a linked account trying a local password, i.e. rarely — and it
    // detects an outage immediately instead of up to `grace` minutes later. Any
    // higher value is a cache of "the provider was fine a moment ago", which is
    // what keeps a busy morning from making a metadata request per sign-in.
    const grace = Math.max(0, Math.min(120, Number(dto?.ssoUnreachableGraceMinutes ?? 10) || 0));
    const mfaGrace = Math.max(0, Math.min(90, Number(dto?.mfaGraceDays ?? 7) || 0));
    await this.tenant.withUser(council, actor, (c) => c.query(
      `UPDATE platform.auth_policy
          SET local_password_policy=$1, sso_unreachable_grace_minutes=$2,
              mfa_required_all=$3, mfa_grace_days=$4, mfa_trust_idp=$5, mfa_accepted_acr=$6
        WHERE id=1`,
      [localPolicy, grace, dto?.mfaRequiredAll === true, mfaGrace, dto?.mfaTrustIdp !== false,
       Array.isArray(dto?.mfaAcceptedAcr) ? dto.mfaAcceptedAcr.map((s: string) => String(s).trim()).filter(Boolean) : []]));
    this.invalidate(council);
    if (localPolicy === 'sso_only') this.log.warn(`${council}: local password sign-in is now restricted to break-glass accounts (single sign-on required).`);
    return this.get(council);
  }
}
