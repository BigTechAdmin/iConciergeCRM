import { BadRequestException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

/**
 * ROLES FROM ENTRA GROUPS (WF-H8; migration 0335).
 *
 * One place that answers "given these groups, which role?", used by the
 * sign-in path (the groups claim in the Entra ID token) and by SCIM
 * provisioning (the groups Entra keeps membership of). Matching is on the
 * group's object id, an app role value, or a SCIM group's name, without case.
 * The lowest priority number wins.
 *
 * Break-glass accounts and service accounts are never changed here.
 */
export interface GroupSettings { groupSync: boolean; groupClaim: string; noGroupAction: 'refuse' | 'keep' }

@Injectable()
export class GroupRolesService {
  private readonly log = new Logger('GroupRoles');
  constructor(private readonly tenant: TenantService) {}

  /* NF08 (build 45): an additional identity provider has its own group switch, claim and refusal rule. */
  async settings(council: string, providerId?: string | null): Promise<GroupSettings> {
    if (providerId) {
      const p = (await this.tenant.query<any>(council, `SELECT group_sync AS "groupSync", group_claim AS "groupClaim", no_group_action AS "noGroupAction" FROM platform.identity_provider WHERE id=$1`, [providerId]))[0];
      return { groupSync: !!p?.groupSync, groupClaim: p?.groupClaim || 'groups', noGroupAction: p?.noGroupAction === 'keep' ? 'keep' : 'refuse' };
    }
    const r = (await this.tenant.query<any>(council,
      `SELECT group_sync AS "groupSync", group_claim AS "groupClaim", no_group_action AS "noGroupAction" FROM platform.sso_config WHERE id=1`))[0];
    return { groupSync: !!r?.groupSync, groupClaim: r?.groupClaim || 'groups', noGroupAction: r?.noGroupAction === 'keep' ? 'keep' : 'refuse' };
  }

  /** The groups and app roles a sign-in token carries. */
  groupsFromClaims(claims: Record<string, any>, claim: string): string[] {
    const out: string[] = [];
    for (const k of [claim, 'groups', 'roles']) {
      const v = claims?.[k];
      if (Array.isArray(v)) for (const g of v) if (g != null && String(g).trim()) out.push(String(g).trim());
    }
    return [...new Set(out)];
  }

  /** The role these groups give, or null when none of them is mapped. */
  /* A mapping that names a provider applies to sign-ins through that provider only; one that names none applies to all. */
  async roleFor(council: string, groups: string[], providerId?: string | null): Promise<{ roleId: string; roleName: string; groupId: string } | null> {
    if (!groups.length) return null;
    const r = (await this.tenant.query<any>(council,
      `SELECT m.role_id::text AS "roleId", r.name AS "roleName", m.group_id AS "groupId"
         FROM platform.sso_group_role m JOIN platform.app_role r ON r.id = m.role_id
        WHERE lower(m.group_id) = ANY($1::text[]) AND (m.provider_id IS NULL OR m.provider_id IS NOT DISTINCT FROM $2::uuid)
        ORDER BY (m.provider_id IS NOT NULL) DESC, m.priority, m.created_at LIMIT 1`, [groups.map((g) => g.toLowerCase()), providerId || null]))[0];
    return r || null;
  }

  /**
   * At sign-in, before any account is linked or created: with group sync on and
   * "refuse" chosen, somebody in none of the mapped groups goes no further.
   */
  async checkBeforeSignIn(council: string, claims: Record<string, any>, providerId?: string | null) {
    const s = await this.settings(council, providerId);
    if (!s.groupSync) return null;
    const groups = this.groupsFromClaims(claims, s.groupClaim);
    const role = await this.roleFor(council, groups, providerId);
    if (!role && s.noGroupAction === 'refuse') {
      throw new ForbiddenException('Your sign-in succeeded, but you are not in any Microsoft Entra group that gives access to LGERP. Ask your administrator to add you to the right group.');
    }
    return role;
  }

  /** Give the account the role its groups say, when that differs. Returns what changed. */
  async apply(council: string, userId: string, role: { roleId: string; roleName: string; groupId: string } | null, actor: string | null, via: 'sso' | 'scim') {
    if (!role) return { changed: false };
    const u = (await this.tenant.query<any>(council,
      `SELECT role_id::text AS "roleId", local_login_always_allowed AS "breakGlass", is_service_account AS "svc" FROM platform.app_user WHERE id=$1`, [userId]))[0];
    if (!u || u.breakGlass || u.svc) return { changed: false };
    if (u.roleId === role.roleId) {
      await this.tenant.withUser(council, actor ?? userId, (c) => c.query(`UPDATE platform.app_user SET role_source='groups' WHERE id=$1 AND role_source <> 'groups'`, [userId]));
      return { changed: false };
    }
    await this.tenant.withUser(council, actor ?? userId, (c) => c.query(
      `UPDATE platform.app_user SET role_id=$2, role_source='groups', updated_at=now() WHERE id=$1`, [userId, role.roleId]));
    await this.tenant.query(council,
      `INSERT INTO platform.login_event (user_id, login_name, full_name, event, user_agent)
       SELECT id, username, display_name, 'role_from_groups', $2 FROM platform.app_user WHERE id=$1`,
      [userId, `${via === 'sso' ? 'Sign-in' : 'SCIM'}: ${role.roleName} from group ${role.groupId}`]).catch(() => {});
    this.log.log(`${council}: ${userId} now holds ${role.roleName} from Entra group ${role.groupId} (${via}).`);
    return { changed: true, roleName: role.roleName };
  }

  // ---- The mapping, as the administration screen edits it -----------------
  list(council: string) {
    return this.tenant.query(council,
      `SELECT m.id, m.group_id AS "groupId", m.group_name AS "groupName", m.role_id AS "roleId", r.name AS "roleName", m.priority, m.provider_id AS "providerId",
              (SELECT name FROM platform.identity_provider p WHERE p.id=m.provider_id) AS "providerName",
              (SELECT count(*)::int FROM platform.app_user u WHERE u.role_id = m.role_id AND u.role_source = 'groups') AS "usersFromGroups"
         FROM platform.sso_group_role m JOIN platform.app_role r ON r.id = m.role_id
        ORDER BY m.priority, lower(coalesce(m.group_name, m.group_id))`);
  }

  async add(council: string, actor: string | null, b: any) {
    const groupId = String(b?.groupId || '').trim();
    if (!groupId) throw new BadRequestException('Give the Entra group\'s object id (or the app role value, or the SCIM group name).');
    if (!b?.roleId) throw new BadRequestException('Choose the LGERP role the group gives.');
    const role = (await this.tenant.query<any>(council, `SELECT permissions FROM platform.app_role WHERE id=$1`, [b.roleId]))[0];
    if (!role) throw new BadRequestException('That role does not exist.');
    const priority = b?.priority === undefined || b?.priority === '' ? 100 : Number(b.priority);
    if (!Number.isInteger(priority) || priority < 0 || priority > 10000) throw new BadRequestException('Priority is a whole number; the lowest wins where a person is in several groups.');
    try {
      return (await this.tenant.withUser(council, actor, (c) => c.query(
        `INSERT INTO platform.sso_group_role (group_id, group_name, role_id, priority, created_by, provider_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [groupId, String(b?.groupName || '').trim() || null, b.roleId, priority, actor, /^[0-9a-f-]{36}$/i.test(String(b?.providerId || '')) ? b.providerId : null]))).rows[0];
    } catch (e: any) {
      if (/uq_sso_group_role_group/.test(String(e?.message))) throw new BadRequestException('That group is already mapped to a role.');
      throw e;
    }
  }

  async remove(council: string, actor: string | null, id: string) {
    await this.tenant.withUser(council, actor, (c) => c.query(`DELETE FROM platform.sso_group_role WHERE id=$1`, [id]));
    return { removed: true };
  }
}
