import { BadRequestException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { TenantService } from '../database/tenant.service';
import { AuthService } from '../auth/auth.service';

/**
 * INTEGRATION CLIENTS (WP17.06, WP17.11, migration 0331).
 *
 * A council system (the integration database, Power BI's refresh, a pool
 * inspection tool, the council's own resident portal) signs in with OAuth 2.0
 * client credentials and is given a short-lived bearer token for the same
 * REST API the staff app uses. It acts as a SERVICE ACCOUNT holding a role,
 * so what it can read, create, update and delete is exactly that role's
 * permissions, and everything it writes is in the audit trail under its own
 * name. No database access is needed, and none is given.
 *
 * The secret is generated here, shown once, and held only as a bcrypt hash.
 * Rotating it or revoking the client ends every token it holds at once.
 */
@Injectable()
export class IntegrationClientsService {
  constructor(private readonly tenant: TenantService, private readonly auth: AuthService) {}

  private readonly cols = `
      ic.id, ic.name, ic.client_id AS "clientId", ic.secret_hint AS "secretHint", ic.purpose,
      ic.rate_limit_per_minute AS "rateLimitPerMinute", ic.token_minutes AS "tokenMinutes",
      ic.created_at AS "createdAt", COALESCE(cb.display_name, ic.created_by) AS "createdBy",
      ic.secret_rotated_at AS "secretRotatedAt", iu.last_used_at AS "lastUsedAt", COALESCE(iu.tokens_issued, 0)::int AS "tokensIssued",
      ic.revoked_at AS "revokedAt", COALESCE(rb.display_name, ic.revoked_by) AS "revokedBy",
      u.id AS "serviceAccountId", u.username AS "serviceAccount", r.id AS "roleId", r.name AS "roleName"`;
  private readonly from = `
      FROM platform.integration_client ic
      JOIN platform.app_user u ON u.id = ic.app_user_id
      LEFT JOIN platform.integration_client_use iu ON iu.client_id = ic.id
      LEFT JOIN platform.app_role r ON r.id = u.role_id
      LEFT JOIN platform.app_user cb ON cb.id::text = ic.created_by
      LEFT JOIN platform.app_user rb ON rb.id::text = ic.revoked_by`;

  list(council: string) {
    return this.tenant.query(council, `SELECT ${this.cols} ${this.from} ORDER BY ic.revoked_at NULLS FIRST, ic.name`);
  }

  private newSecret() { return randomBytes(30).toString('base64url'); }

  async create(council: string, actor: string | null, body: any) {
    const name = String(body?.name || '').trim();
    if (name.length < 3) throw new BadRequestException('Give the client a name that says which system it is, for example "Integration database".');
    if (!body?.roleId) throw new BadRequestException('Choose the role it acts with. Its access is exactly that role\'s permissions.');
    const rate = body?.rateLimitPerMinute == null ? 120 : Number(body.rateLimitPerMinute);
    const mins = body?.tokenMinutes == null ? 60 : Number(body.tokenMinutes);
    if (!(rate >= 1 && rate <= 6000)) throw new BadRequestException('The rate limit is between 1 and 6,000 requests a minute.');
    if (!(mins >= 5 && mins <= 1440)) throw new BadRequestException('A token lasts between 5 and 1,440 minutes.');
    const secret = this.newSecret();
    const clientId = `lgerp_${randomBytes(10).toString('hex')}`;
    const id = await this.tenant.withUser(council, actor, async (c) => {
      const role = (await c.query(`SELECT id, permissions FROM platform.app_role WHERE id::text=$1`, [body.roleId])).rows[0];
      if (!role) throw new BadRequestException('That role does not exist.');
      if ((role.permissions || []).includes('*')) {
        throw new BadRequestException('An integration client cannot act as a full administrator. Make a role with only the access the system needs.');
      }
      const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30) || 'client';
      const username = `svc_${slug}_${randomBytes(3).toString('hex')}`;
      const u = (await c.query(
        `INSERT INTO platform.app_user (username, email, display_name, password_hash, role_id, is_active, must_change_password, is_service_account)
         VALUES ($1, $2, $3, crypt($4, gen_salt('bf', 10)), $5, true, false, true) RETURNING id`,
        [username, `${username}@integration.local`, `${name} (integration)`, this.newSecret(), role.id])).rows[0];
      return (await c.query(
        `INSERT INTO platform.integration_client (app_user_id, name, client_id, secret_hash, secret_hint, purpose, rate_limit_per_minute, token_minutes, created_by)
         VALUES ($1,$2,$3, crypt($4, gen_salt('bf', 10)), $5, $6, $7, $8, $9) RETURNING id`,
        [u.id, name, clientId, secret, secret.slice(-4), body?.purpose || null, Math.round(rate), Math.round(mins), actor])).rows[0].id;
    });
    const row = (await this.tenant.query<any>(council, `SELECT ${this.cols} ${this.from} WHERE ic.id=$1`, [id]))[0];
    return { ...row, clientSecret: secret, secretShownOnce: true };
  }

  async update(council: string, actor: string | null, id: string, body: any) {
    await this.tenant.withUser(council, actor, async (c) => {
      const ic = (await c.query(`SELECT id, app_user_id FROM platform.integration_client WHERE id::text=$1 AND revoked_at IS NULL`, [id])).rows[0];
      if (!ic) throw new NotFoundException('Integration client not found, or revoked.');
      if (body?.rateLimitPerMinute !== undefined) {
        const rate = Number(body.rateLimitPerMinute);
        if (!(rate >= 1 && rate <= 6000)) throw new BadRequestException('The rate limit is between 1 and 6,000 requests a minute.');
        await c.query(`UPDATE platform.integration_client SET rate_limit_per_minute=$2 WHERE id=$1`, [ic.id, Math.round(rate)]);
      }
      if (body?.tokenMinutes !== undefined) {
        const mins = Number(body.tokenMinutes);
        if (!(mins >= 5 && mins <= 1440)) throw new BadRequestException('A token lasts between 5 and 1,440 minutes.');
        await c.query(`UPDATE platform.integration_client SET token_minutes=$2 WHERE id=$1`, [ic.id, Math.round(mins)]);
      }
      if (body?.roleId !== undefined) {
        const role = (await c.query(`SELECT id, permissions FROM platform.app_role WHERE id::text=$1`, [body.roleId])).rows[0];
        if (!role) throw new BadRequestException('That role does not exist.');
        if ((role.permissions || []).includes('*')) throw new BadRequestException('An integration client cannot act as a full administrator.');
        await c.query(`UPDATE platform.app_user SET role_id=$2 WHERE id=$1`, [ic.app_user_id, role.id]);
      }
      if (body?.purpose !== undefined) await c.query(`UPDATE platform.integration_client SET purpose=$2 WHERE id=$1`, [ic.id, body.purpose || null]);
    });
    return (await this.tenant.query<any>(council, `SELECT ${this.cols} ${this.from} WHERE ic.id::text=$1`, [id]))[0];
  }

  async rotate(council: string, actor: string | null, id: string) {
    const secret = this.newSecret();
    const userId = await this.tenant.withUser(council, actor, async (c) => {
      const r = (await c.query(
        `UPDATE platform.integration_client SET secret_hash = crypt($2, gen_salt('bf', 10)), secret_hint=$3, secret_rotated_at=now()
          WHERE id::text=$1 AND revoked_at IS NULL RETURNING app_user_id`, [id, secret, secret.slice(-4)])).rows[0];
      if (!r) throw new NotFoundException('Integration client not found, or revoked.');
      return r.app_user_id;
    });
    await this.auth.endServiceSessions(council, userId);
    const row = (await this.tenant.query<any>(council, `SELECT ${this.cols} ${this.from} WHERE ic.id::text=$1`, [id]))[0];
    return { ...row, clientSecret: secret, secretShownOnce: true };
  }

  async revoke(council: string, actor: string | null, id: string) {
    const userId = await this.tenant.withUser(council, actor, async (c) => {
      const r = (await c.query(
        `UPDATE platform.integration_client SET revoked_at=now(), revoked_by=$2 WHERE id::text=$1 AND revoked_at IS NULL RETURNING app_user_id`, [id, actor])).rows[0];
      if (!r) throw new NotFoundException('Integration client not found, or already revoked.');
      await c.query(`UPDATE platform.app_user SET is_active=false WHERE id=$1`, [r.app_user_id]);
      return r.app_user_id;
    });
    await this.auth.endServiceSessions(council, userId);
    return { ok: true };
  }

  /**
   * THE TOKEN ENDPOINT, RFC 6749 section 4.4. Errors are the standard OAuth
   * ones, so a client library reports them properly: invalid_request,
   * unsupported_grant_type, invalid_client.
   */
  async token(council: string, body: any, authorization?: string) {
    let clientId = body?.client_id; let secret = body?.client_secret;
    if (typeof authorization === 'string' && authorization.toLowerCase().startsWith('basic ')) {
      try {
        const [a, b] = Buffer.from(authorization.slice(6).trim(), 'base64').toString('utf8').split(':');
        clientId = decodeURIComponent(a || ''); secret = decodeURIComponent(b || '');
      } catch { /* falls through to invalid_client */ }
    }
    if (body?.grant_type !== 'client_credentials') {
      throw new HttpException({ error: body?.grant_type ? 'unsupported_grant_type' : 'invalid_request', error_description: 'Only grant_type=client_credentials is supported.' }, 400);
    }
    if (!clientId || !secret) throw new HttpException({ error: 'invalid_request', error_description: 'client_id and client_secret are required.' }, 400);
    const ic = (await this.tenant.query<any>(council,
      `SELECT ic.id, ic.app_user_id, ic.token_minutes, r.permissions
         FROM platform.integration_client ic
         JOIN platform.app_user u ON u.id = ic.app_user_id
         LEFT JOIN platform.app_role r ON r.id = u.role_id
        WHERE ic.client_id = $1 AND ic.revoked_at IS NULL AND u.is_active
          AND ic.secret_hash = crypt($2, ic.secret_hash)`, [String(clientId), String(secret)]))[0];
    if (!ic) throw new HttpException({ error: 'invalid_client', error_description: 'The client id or secret is wrong, or the client has been revoked.' }, 401);
    const token = await this.auth.issueServiceToken(council, ic.app_user_id, ic.token_minutes);
    await this.tenant.query(council,
      `INSERT INTO platform.integration_client_use (client_id, last_used_at, tokens_issued) VALUES ($1, now(), 1)
       ON CONFLICT (client_id) DO UPDATE SET last_used_at = now(), tokens_issued = platform.integration_client_use.tokens_issued + 1`, [ic.id]);
    return { access_token: token, token_type: 'Bearer', expires_in: ic.token_minutes * 60, scope: (ic.permissions || []).join(' ') };
  }
}
