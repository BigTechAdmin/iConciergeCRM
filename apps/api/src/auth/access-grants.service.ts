import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { CacheService, CACHE_NS, CACHE_TTL } from '../common/cache.service';

/**
 * TEMPORARY ACCESS (WP04.05).
 *
 * Somebody acting in another role for a while (a revenue officer covering the
 * rates team leader during leave, say) needs that role's permissions for the
 * dates they are acting and not a day longer. Before this, the only way was to
 * change their role and remember to change it back, which is how access is
 * left behind.
 *
 * A grant lends a role to a user for a date range, with a reason. Every
 * sign-in path reads permissions through platform.user_permissions(), which
 * adds the roles lent to the user today, so a grant starts and ends on its
 * date without anything having to run. It can be revoked early, with a reason.
 *
 * Two rules:
 *   - nobody lends a role to themselves, because an administrator who could
 *     would have every role whenever they liked, with a reason they wrote;
 *   - a grant is at most a year, because a grant longer than that is a role
 *     change, and should be made as one.
 */
@Injectable()
export class AccessGrantsService {
  constructor(private readonly tenant: TenantService, private readonly cache: CacheService) {}

  private async bumpSessions(council: string) {
    if (CACHE_TTL.session > 0) await this.cache.bump(council, CACHE_NS.SESSION).catch(() => undefined);
  }

  private readonly cols = `
      g.id, g.user_id AS "userId", u.display_name AS "userName", u.username,
      g.role_id AS "roleId", r.name AS "roleName", g.starts_on::text AS "startsOn", g.ends_on::text AS "endsOn",
      g.reason, COALESCE(gb.display_name, g.granted_by) AS "grantedBy", g.created_at AS "createdAt",
      g.revoked_at AS "revokedAt", COALESCE(rb.display_name, g.revoked_by) AS "revokedBy", g.revoke_reason AS "revokeReason",
      CASE WHEN g.revoked_at IS NOT NULL THEN 'revoked'
           WHEN current_date < g.starts_on THEN 'upcoming'
           WHEN current_date > g.ends_on THEN 'ended'
           ELSE 'active' END AS "state"`;
  private readonly from = `
      FROM platform.access_grant g
      JOIN platform.app_user u ON u.id = g.user_id
      JOIN platform.app_role r ON r.id = g.role_id
      LEFT JOIN platform.app_user gb ON gb.id::text = g.granted_by
      LEFT JOIN platform.app_user rb ON rb.id::text = g.revoked_by`;

  /** Every grant for one person, newest first. */
  forUser(council: string, userId: string) {
    return this.tenant.query(council, `SELECT ${this.cols} ${this.from} WHERE g.user_id::text = $1 ORDER BY g.starts_on DESC, g.created_at DESC`, [userId]);
  }

  /** Every grant active today or still to start, for review; or all of them. */
  list(council: string, scope?: string) {
    const where = scope === 'all' ? '' : `WHERE g.revoked_at IS NULL AND g.ends_on >= current_date`;
    return this.tenant.query(council, `SELECT ${this.cols} ${this.from} ${where} ORDER BY g.ends_on, u.display_name LIMIT 1000`);
  }

  async grant(council: string, actor: string | null, userId: string, body: any) {
    const reason = String(body?.reason || '').trim();
    const startsOn = String(body?.startsOn || '').slice(0, 10);
    const endsOn = String(body?.endsOn || '').slice(0, 10);
    if (!body?.roleId) throw new BadRequestException('Choose the role to lend.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startsOn) || !/^\d{4}-\d{2}-\d{2}$/.test(endsOn)) throw new BadRequestException('Give the first and last day the access applies.');
    if (endsOn < startsOn) throw new BadRequestException('The last day is before the first day.');
    if (reason.length < 5) throw new BadRequestException('Say why, for example who they are acting for. It is what an auditor reads.');
    if (actor && actor === userId) throw new ForbiddenException('You cannot lend a role to yourself. Another administrator has to.');
    const id = await this.tenant.withUser(council, actor, async (c) => {
      const u = (await c.query(`SELECT id, role_id, is_active, is_service_account FROM platform.app_user WHERE id::text=$1`, [userId])).rows[0];
      if (!u) throw new NotFoundException('User not found');
      if (u.is_service_account) throw new BadRequestException('A service account cannot be lent a role.');
      if (!u.is_active) throw new BadRequestException('That user is inactive. Reactivate them first.');
      const r = (await c.query(`SELECT id, name FROM platform.app_role WHERE id::text=$1`, [body.roleId])).rows[0];
      if (!r) throw new BadRequestException('That role does not exist.');
      if (String(u.role_id) === String(r.id)) throw new BadRequestException(`They already hold ${r.name}.`);
      const past = (await c.query(`SELECT $1::date < current_date AS p, $2::date > $1::date + 366 AS long`, [startsOn, endsOn])).rows[0];
      if (past.p) throw new BadRequestException('The first day is in the past. Access cannot be given backwards.');
      if (past.long) throw new BadRequestException('Temporary access is at most a year. For longer, change their role.');
      return (await c.query(
        `INSERT INTO platform.access_grant (user_id, role_id, starts_on, ends_on, reason, granted_by)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [u.id, r.id, startsOn, endsOn, reason, actor])).rows[0].id;
    });
    await this.bumpSessions(council);
    return (await this.tenant.query(council, `SELECT ${this.cols} ${this.from} WHERE g.id=$1`, [id]))[0];
  }

  async revoke(council: string, actor: string | null, id: string, body: any) {
    const reason = String(body?.reason || '').trim();
    if (reason.length < 3) throw new BadRequestException('Say why the access is ending early.');
    const done = await this.tenant.withUser(council, actor, async (c) => (await c.query(
      `UPDATE platform.access_grant SET revoked_at=now(), revoked_by=$2, revoke_reason=$3
        WHERE id::text=$1 AND revoked_at IS NULL AND ends_on >= current_date RETURNING id`, [id, actor, reason])).rowCount);
    if (!done) throw new BadRequestException('That access has already ended or been revoked.');
    await this.bumpSessions(council);
    return (await this.tenant.query(council, `SELECT ${this.cols} ${this.from} WHERE g.id::text=$1`, [id]))[0];
  }
}
