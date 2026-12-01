import { BadRequestException, Injectable, Logger, NotFoundException, OnApplicationBootstrap } from '@nestjs/common';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';
import { MaintenanceService } from '../jobs/maintenance.service';
import { ApprovalsService } from './approvals.service';
import { ApprovalAuthorityService } from './approval-authority.service';

/**
 * ACCESS REVIEWS (WP04.19, WP04.22).
 *
 * Two triggers, one review:
 *
 *   - PERIODIC. Every so many days (a council setting, off until set), each
 *     active person's manager is asked to confirm that their access is right
 *     for what they do now.
 *   - ON CHANGE. The moment a person's role changes, or they move position,
 *     the database queues a review (migration 0330), so permissions left over
 *     from the job they used to do are looked at by the manager of the job
 *     they do now, rather than waiting for the next periodic round.
 *
 * The review is an approval request routed to the person's manager, so it
 * arrives where everything else does, is reminded and escalated like
 * everything else, and is decided by the org chart's rules: approve means the
 * access is right, decline means it needs to change. NOTHING IS REMOVED
 * AUTOMATICALLY. A review that says change is needed is listed for a user
 * administrator, who makes the change and marks it done. A person with no
 * staff profile has no manager to ask, so their review is listed for a user
 * administrator directly.
 *
 * The access review report puts every active sign-in on one page with the
 * things worth asking about: holds everything, no staff profile, not signed
 * in for 90 days, temporary access, role or position changed since the last
 * confirmed review, a review that said change is needed.
 */
@Injectable()
export class AccessReviewService implements OnApplicationBootstrap {
  private readonly log = new Logger('AccessReviews');
  private readonly lastRun = new Map<string, number>();

  constructor(
    private readonly tenant: TenantService,
    private readonly approvals: ApprovalsService,
    private readonly authority: ApprovalAuthorityService,
    private readonly maintenance: MaintenanceService,
  ) {}

  /* Rides the maintenance tick, at most every ten minutes per council: the
     queue of changed roles and positions first, then a periodic round if one
     is due. */
  onApplicationBootstrap(): void {
    this.maintenance.onCouncilTick('access.reviews', async (council) => {
      const now = Date.now();
      if (now - (this.lastRun.get(council) || 0) < 10 * 60 * 1000) return;
      this.lastRun.set(council, now);
      await this.run(council, false).catch((e) => this.log.warn(`Access reviews for ${council}: ${e?.message || e}`));
    });
  }

  /** Process the queue, and raise a periodic round if it is due (or forced). */
  async run(council: string, force: boolean) {
    let mail: any[] = [];
    const out = await this.tenant.withUser(council, null, async (c) => {
      const lock = (await c.query(`SELECT pg_try_advisory_xact_lock(hashtext('access.reviews')) AS ok`)).rows[0];
      if (!lock?.ok) return { fromChanges: 0, periodic: 0, skipped: 0 };
      let fromChanges = 0; let periodic = 0; let skipped = 0;
      const queued = (await c.query(
        `SELECT id, user_id::text AS user_id, reason, detail FROM property.access_review_queue
          WHERE processed_at IS NULL ORDER BY queued_at LIMIT 500 FOR UPDATE SKIP LOCKED`)).rows;
      for (const q of queued) {
        const r = await this.raise(c, council, q.user_id, q.reason, q.detail);
        if (r.raised) fromChanges++; else skipped++;
        mail.push(...r.mail);
        await c.query(`UPDATE property.access_review_queue SET processed_at = now() WHERE id=$1`, [q.id]);
      }
      const s = await this.authority.settings(council, c);
      const due = s.accessReviewEveryDays != null
        && (!s.lastAccessReviewAt || Date.now() - Date.parse(s.lastAccessReviewAt) >= s.accessReviewEveryDays * 86400000);
      if (force || due) {
        const users = (await c.query(
          `SELECT id::text FROM platform.app_user WHERE is_active AND NOT is_service_account ORDER BY display_name`)).rows;
        for (const u of users) {
          const r = await this.raise(c, council, u.id, 'periodic', null);
          if (r.raised) periodic++; else skipped++;
          mail.push(...r.mail);
        }
        await this.authority.markAccessReviewRun(c);
      }
      return { fromChanges, periodic, skipped };
    });
    if (mail.length) await this.approvals.sendRaised(council, mail);
    return out;
  }

  /**
   * One review for one person. A periodic round skips anybody with a review
   * still waiting; a change of role or position replaces the waiting one, so
   * it goes to the right manager.
   */
  private async raise(c: PoolClient, council: string, userId: string, reason: string, detail: string | null): Promise<{ raised: boolean; mail: any[] }> {
    const u = (await c.query(
      `SELECT u.id, u.display_name, u.username, r.name AS role_name,
              platform.user_permissions(u.id, r.permissions) AS perms,
              e.id::text AS employee_id, trim(coalesce(e.preferred_name, e.first_name) || ' ' || e.last_name) AS employee_name,
              e.position_id::text AS position_id, p.title AS position_title
         FROM platform.app_user u
         LEFT JOIN platform.app_role r ON r.id = u.role_id
         LEFT JOIN property.employee e ON e.app_user_id = u.id AND e.status <> 'terminated'
         LEFT JOIN property.position p ON p.id = e.position_id
        WHERE u.id = $1 AND u.is_active AND NOT u.is_service_account
        LIMIT 1`, [userId])).rows[0];
    if (!u) return { raised: false, mail: [] };
    const waiting = (await c.query(
      `SELECT id, approval_id FROM property.access_review WHERE user_id=$1 AND status='pending' LIMIT 1`, [userId])).rows[0];
    if (waiting) {
      /* A periodic round does not raise a second review. A CHANGE does: the
         review waiting was routed to the manager of the job the person used
         to do, and the point of WP04.22 is that the manager of the job they
         do now looks at it. The old one is withdrawn, saying why. */
      if (reason === 'periodic') return { raised: false, mail: [] };
      if (waiting.approval_id) await this.approvals.withdrawWithin(c, waiting.approval_id, null, `Replaced by a new review: ${detail || reason}`);
      await c.query(`UPDATE property.access_review SET status='withdrawn', decided_at=now(), note=$2 WHERE id=$1`, [waiting.id, `Replaced by a new review after a change. ${detail || ''}`.trim()]);
    }
    const name = u.employee_name || u.display_name || u.username;
    const perms: string[] = u.perms || [];
    const grants = (await c.query(
      `SELECT r.name, g.ends_on::text AS ends FROM platform.access_grant g JOIN platform.app_role r ON r.id = g.role_id
        WHERE g.user_id=$1 AND g.revoked_at IS NULL AND current_date BETWEEN g.starts_on AND g.ends_on`, [userId])).rows;
    const why = reason === 'periodic' ? 'Periodic access review.'
      : reason === 'role_change' ? 'Their role has changed.' : 'They have moved position.';
    const lines = [
      `${why}${detail ? ` ${detail}` : ''}`,
      `${name}${u.position_title ? `, ${u.position_title}` : ''}, signs in as ${u.username} with the role ${u.role_name || '(none)'}.`,
      perms.includes('*') ? 'This role can do everything in iConciergeCRM.' : `It can: ${summarise(perms)}.`,
      grants.length ? `Also lent for now: ${grants.map((g: any) => `${g.name} until ${g.ends}`).join('; ')}.` : '',
      'Approve if this access is right for what they do now. Decline, saying what should change, if it is not; a user administrator will make the change.',
    ].filter(Boolean);
    let approvalId: string | null = null; let mail: any[] = [];
    if (u.employee_id && u.position_id) {
      const raised = await this.approvals.raiseWithin(c, council, null, {
        kind: 'access_review', title: `Access review: ${name}`, detail: lines.join('\n'), requesterEmployeeId: u.employee_id,
      });
      approvalId = raised.result.id; mail = raised.mail;
    }
    await c.query(
      `INSERT INTO property.access_review (user_id, employee_id, reason, detail, role_name, permissions, approval_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [userId, u.employee_id || null, reason, lines.join('\n'), u.role_name || null, perms, approvalId]);
    return { raised: true, mail };
  }

  /** Reviews for a user administrator: waiting with no manager, needing change, or all. */
  list(council: string, scope?: string) {
    const where = scope === 'all' ? '' : scope === 'pending'
      ? `WHERE ar.status = 'pending'`
      : `WHERE (ar.status = 'change_needed' AND ar.actioned_at IS NULL) OR (ar.status = 'pending' AND ar.approval_id IS NULL)`;
    return this.tenant.query(council,
      `SELECT ar.id, ar.user_id AS "userId", u.display_name AS "userName", u.username, ar.reason, ar.detail, ar.role_name AS "roleName",
              ar.status, ar.created_at AS "createdAt", ar.decided_at AS "decidedAt", ar.note,
              COALESCE(db.display_name, ar.decided_by::text) AS "decidedBy", ar.actioned_at AS "actionedAt",
              a.reference AS "approvalReference", (ar.approval_id IS NULL) AS "noManager"
         FROM property.access_review ar
         JOIN platform.app_user u ON u.id = ar.user_id
         LEFT JOIN platform.app_user db ON db.id = ar.decided_by
         LEFT JOIN property.approval_request a ON a.id = ar.approval_id
        ${where}
        ORDER BY ar.created_at DESC LIMIT 1000`);
  }

  /**
   * A user administrator records what they did: the change a manager asked
   * for has been made, or a person with no manager has been checked.
   */
  async action(council: string, user: string | null, id: string, body: any) {
    const note = String(body?.note || '').trim();
    if (note.length < 3) throw new BadRequestException('Say what was done, for example the role it was changed to.');
    return this.tenant.withUser(council, user, async (c) => {
      const r = (await c.query(`SELECT id, status, approval_id FROM property.access_review WHERE id::text=$1 FOR UPDATE`, [id])).rows[0];
      if (!r) throw new NotFoundException('Access review not found');
      if (r.status === 'change_needed') {
        await c.query(`UPDATE property.access_review SET actioned_at=now(), actioned_by=$2, note=concat_ws(' ', note, $3::text) WHERE id=$1`, [r.id, user, `Done: ${note}`]);
      } else if (r.status === 'pending' && !r.approval_id) {
        await c.query(`UPDATE property.access_review SET status='confirmed', decided_at=now(), decided_by=$2, note=$3, actioned_at=now(), actioned_by=$2 WHERE id=$1`, [r.id, user, note]);
      } else {
        throw new BadRequestException('That review is with the person\'s manager, or already finished.');
      }
      return { ok: true };
    });
  }

  /** Every active sign-in, with what is worth asking about it. */
  async report(council: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT u.id, u.display_name AS "displayName", u.username, r.name AS "roleName",
              platform.user_permissions(u.id, r.permissions) AS permissions,
              u.last_login_at AS "lastLogin",
              e.id AS "employeeId", trim(coalesce(e.preferred_name, e.first_name) || ' ' || e.last_name) AS "employeeName",
              p.title AS "positionTitle", mp.title AS "managerPosition",
              (SELECT count(*)::int FROM platform.access_grant g WHERE g.user_id = u.id AND g.revoked_at IS NULL AND current_date BETWEEN g.starts_on AND g.ends_on) AS "temporaryRoles",
              lr.status AS "lastReviewStatus", lr.decided_at AS "lastReviewedAt", lr.created_at AS "lastReviewRaisedAt",
              (SELECT max(q.queued_at) FROM property.access_review_queue q WHERE q.user_id = u.id) AS "lastChangeAt"
         FROM platform.app_user u
         LEFT JOIN platform.app_role r ON r.id = u.role_id
         LEFT JOIN property.employee e ON e.app_user_id = u.id AND e.status <> 'terminated'
         LEFT JOIN property.position p ON p.id = e.position_id
         LEFT JOIN property.position mp ON mp.id = p.reports_to_id
         LEFT JOIN LATERAL (SELECT ar.status, ar.decided_at, ar.created_at FROM property.access_review ar
                             WHERE ar.user_id = u.id ORDER BY ar.created_at DESC LIMIT 1) lr ON true
        WHERE u.is_active AND NOT u.is_service_account
        ORDER BY u.display_name`);
    return rows.map((x: any) => {
      const flags: string[] = [];
      const perms: string[] = x.permissions || [];
      if (perms.includes('*')) flags.push('Can do everything');
      if (!x.employeeId) flags.push('No staff profile, so no manager reviews it');
      const idle = x.lastLogin ? (Date.now() - new Date(x.lastLogin).getTime()) / 86400000 : null;
      if (idle == null) flags.push('Has never signed in');
      else if (idle > 90) flags.push(`Not signed in for ${Math.floor(idle)} days`);
      if (x.temporaryRoles > 0) flags.push('Has temporary access');
      if (x.lastChangeAt && (!x.lastReviewedAt || new Date(x.lastChangeAt) > new Date(x.lastReviewedAt))) flags.push('Role or position changed since the last review');
      if (x.lastReviewStatus === 'change_needed') flags.push('Last review said the access needs to change');
      if (!x.lastReviewStatus) flags.push('Never reviewed');
      return { ...x, permissionCount: perms.length, permissions: undefined, flags };
    });
  }
}

/** A short, readable summary of a permission list for a manager. */
function summarise(perms: string[]): string {
  const mods = new Map<string, string[]>();
  for (const p of perms) {
    const [m, t] = p.split('.');
    if (!mods.has(m)) mods.set(m, []);
    mods.get(m)!.push(t);
  }
  const out: string[] = [];
  for (const [m, ts] of mods) {
    const lvl = ts.includes('*') ? 'everything' : ts.includes('delete') ? 'read, change and delete' : ts.includes('edit') ? 'read and change' : ts.includes('view') ? 'read' : '';
    const extra = ts.filter((t) => !['view', 'edit', 'delete', '*', 'none'].includes(t));
    out.push(`${m}${lvl ? ` (${lvl}${extra.length ? `, plus ${extra.join(', ')}` : ''})` : extra.length ? ` (${extra.join(', ')})` : ''}`);
  }
  return out.join('; ') || 'nothing';
}
