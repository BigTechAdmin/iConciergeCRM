import { HttpException, Injectable, Logger } from '@nestjs/common';
import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { TenantService } from '../database/tenant.service';
import { GroupRolesService } from '../identity/group-roles.service';
import { AuthService } from './auth.service';

/**
 * SCIM 2.0 PROVISIONING FROM MICROSOFT ENTRA ID (WF-H8; RFC 7643, RFC 7644;
 * migration 0335).
 *
 * The subset Entra's provisioning service uses: Users (list with a filter,
 * read, create, replace, patch, delete) and Groups (the same, with members),
 * plus the three discovery documents. Entra is given the tenant URL
 * https://<server>/api/scim/<council code>/v2 and a secret token made on the
 * Single Sign-On screen.
 *
 * What it does to LGERP:
 *   - creates or links staff accounts, which have no local password;
 *   - keeps the name and email current;
 *   - active=false, or DELETE, SWITCHES THE ACCOUNT OFF and ends every session.
 *     Nothing is deleted: the person's history and the audit trail stay whole;
 *   - group membership sets the role through the group mapping, when roles
 *     follow Entra groups.
 *
 * Break-glass and service accounts are never changed or switched off by SCIM.
 */
export class ScimError extends HttpException {
  constructor(status: number, detail: string, scimType?: string) {
    super({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], status: String(status), detail, ...(scimType ? { scimType } : {}) }, status);
  }
}
const USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
const GROUP_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Group';
const LIST_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const truthy = (v: any) => v === true || String(v).toLowerCase() === 'true';

@Injectable()
export class ScimService {
  private readonly log = new Logger('SCIM');
  constructor(private readonly tenant: TenantService, private readonly groups: GroupRolesService, private readonly auth: AuthService) {}

  // ---- the token -----------------------------------------------------------
  async newToken(council: string, actor: string | null) {
    const token = 'lgscim_' + randomBytes(32).toString('base64url');
    await this.tenant.withUser(council, actor, (c) => c.query(
      `UPDATE platform.sso_config SET scim_token_hash=$1, scim_token_hint=$2, scim_token_at=now() WHERE id=1`,
      [sha(token), token.slice(-4)]));
    return { token, hint: token.slice(-4), note: 'Shown once. Paste it into Entra as the Secret Token. iConciergeCRM keeps only a hash of it.' };
  }

  async authorise(council: string, header: string | undefined) {
    const m = /^Bearer\s+(.+)$/i.exec(String(header || '').trim());
    let cfg: any;
    try {
      cfg = (await this.tenant.query<any>(council, `SELECT scim_enabled AS "on", scim_token_hash AS "hash" FROM platform.sso_config WHERE id=1`))[0];
    } catch { throw new ScimError(401, 'The token is not valid.'); }
    if (!cfg?.on || !cfg?.hash) throw new ScimError(403, 'SCIM provisioning is not switched on for this council.');
    if (!m) throw new ScimError(401, 'A bearer token is required.');
    const a = Buffer.from(sha(m[1]), 'hex'), b = Buffer.from(cfg.hash, 'hex');
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new ScimError(401, 'The token is not valid.');
  }

  // ---- users ---------------------------------------------------------------
  private userSelect = `SELECT u.id::text, u.username, u.email, u.display_name AS "displayName", u.is_active AS "active",
                               u.scim_external_id AS "externalId", u.created_at AS "createdAt", u.updated_at AS "updatedAt"
                          FROM platform.app_user u`;

  private toUser(base: string, u: any) {
    const [given, ...rest] = String(u.displayName || '').split(' ');
    return {
      schemas: [USER_SCHEMA], id: u.id, externalId: u.externalId || undefined, userName: u.username,
      displayName: u.displayName, name: { formatted: u.displayName, givenName: given || undefined, familyName: rest.join(' ') || undefined },
      active: !!u.active, emails: u.email ? [{ value: u.email, type: 'work', primary: true }] : [],
      meta: { resourceType: 'User', created: u.createdAt, lastModified: u.updatedAt, location: `${base}/Users/${u.id}` },
    };
  }

  private parseFilter(filter: string | undefined, allowed: Record<string, string>) {
    if (!filter) return null;
    const m = /^\s*([A-Za-z.]+)\s+eq\s+"((?:[^"\\]|\\.)*)"\s*$/.exec(filter);
    if (!m || !allowed[m[1]]) throw new ScimError(400, 'Only filters of the form attribute eq "value" on ' + Object.keys(allowed).join(', ') + ' are supported.', 'invalidFilter');
    return { column: allowed[m[1]], value: m[2].replace(/\\(.)/g, '$1') };
  }

  async listUsers(council: string, base: string, q: any) {
    const f = this.parseFilter(q.filter, { userName: 'lower(u.username)', externalId: 'u.scim_external_id', 'emails.value': 'lower(u.email)' });
    const start = Math.max(1, Number(q.startIndex) || 1), count = Math.min(Math.max(0, Number(q.count ?? 100)), 500);
    const where = `WHERE u.is_service_account = false${f ? ` AND ${f.column} = $1` : ''}`;
    const params = f ? [f.column.startsWith('lower') ? f.value.toLowerCase() : f.value] : [];
    const total = Number((await this.tenant.query<any>(council, `SELECT count(*)::int AS n FROM platform.app_user u ${where}`, params))[0].n);
    const rows = await this.tenant.query<any>(council, `${this.userSelect} ${where} ORDER BY u.created_at, u.id OFFSET ${start - 1} LIMIT ${count}`, params);
    return { schemas: [LIST_SCHEMA], totalResults: total, startIndex: start, itemsPerPage: rows.length, Resources: rows.map((u) => this.toUser(base, u)) };
  }

  private async getUserRow(council: string, id: string) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new ScimError(404, 'No such user.');
    const u = (await this.tenant.query<any>(council, `${this.userSelect} WHERE u.id=$1 AND u.is_service_account=false`, [id]))[0];
    if (!u) throw new ScimError(404, 'No such user.');
    return u;
  }
  async getUser(council: string, base: string, id: string) { return this.toUser(base, await this.getUserRow(council, id)); }

  private fieldsFrom(b: any) {
    const email = (Array.isArray(b?.emails) ? (b.emails.find((e: any) => e?.primary) || b.emails[0])?.value : null) || null;
    const display = String(b?.displayName || b?.name?.formatted || [b?.name?.givenName, b?.name?.familyName].filter(Boolean).join(' ') || '').trim();
    return { userName: String(b?.userName || '').trim(), externalId: b?.externalId ? String(b.externalId) : null, email: email ? String(email).trim().toLowerCase() : null, display, active: b?.active === undefined ? true : truthy(b.active) };
  }

  async createUser(council: string, base: string, b: any) {
    const f = this.fieldsFrom(b);
    if (!f.userName) throw new ScimError(400, 'userName is required.', 'invalidValue');
    const existing = (await this.tenant.query<any>(council,
      `SELECT id::text, scim_managed AS managed, is_service_account AS svc, local_login_always_allowed AS bg FROM platform.app_user
        WHERE lower(username)=lower($1) OR ($2::text IS NOT NULL AND lower(email)=lower($2))`, [f.userName, f.email]));
    if (existing.length > 1) throw new ScimError(409, 'More than one iConciergeCRM account matches that user name or email. An administrator must resolve it.', 'uniqueness');
    if (existing[0]?.managed) throw new ScimError(409, 'That user is already provisioned.', 'uniqueness');
    if (existing[0]?.svc || existing[0]?.bg) throw new ScimError(409, 'That account is a service or break-glass account and is not managed by provisioning.', 'uniqueness');
    let id: string;
    if (existing[0]) {
      // An account the council made by hand before provisioning was switched on: linked, not duplicated.
      id = existing[0].id;
      await this.tenant.withUser(council, null, (c) => c.query(
        `UPDATE platform.app_user SET scim_managed=true, scim_external_id=$2, email=COALESCE($3,email), display_name=COALESCE(NULLIF($4,''),display_name), updated_at=now() WHERE id=$1`,
        [id, f.externalId, f.email, f.display]));
    } else {
      id = (await this.tenant.withUser(council, null, async (c) => (await c.query(
        `INSERT INTO platform.app_user (username, email, display_name, role_id, is_active, must_change_password, scim_managed, scim_external_id)
         VALUES ($1,$2,$3,NULL,$4,false,true,$5) RETURNING id::text`,
        [f.userName, f.email, f.display || f.userName, f.active, f.externalId])).rows[0].id));
    }
    await this.event(council, id, 'scim_provisioned', existing[0] ? 'linked an existing account' : 'created');
    if (!f.active) await this.setActive(council, id, false);
    await this.recomputeRole(council, id);
    return this.getUser(council, base, id);
  }

  async replaceUser(council: string, base: string, id: string, b: any) {
    await this.guard(council, id);
    const f = this.fieldsFrom(b);
    await this.tenant.withUser(council, null, (c) => c.query(
      `UPDATE platform.app_user SET username=COALESCE(NULLIF($2,''),username), email=COALESCE($3,email), display_name=COALESCE(NULLIF($4,''),display_name),
              scim_external_id=COALESCE($5,scim_external_id), scim_managed=true, updated_at=now() WHERE id=$1`,
      [id, f.userName, f.email, f.display, f.externalId]));
    await this.setActive(council, id, f.active);
    return this.getUser(council, base, id);
  }

  async patchUser(council: string, base: string, id: string, b: any) {
    await this.guard(council, id);
    const ops = Array.isArray(b?.Operations) ? b.Operations : [];
    if (!ops.length) throw new ScimError(400, 'No operations.', 'invalidSyntax');
    const set: Record<string, any> = {};
    const take = (pathRaw: string, value: any) => {
      const p = String(pathRaw || '').toLowerCase();
      if (p === 'active') set.active = truthy(value);
      else if (p === 'username') set.userName = String(value);
      else if (p === 'displayname' || p === 'name.formatted') set.display = String(value);
      else if (p === 'externalid') set.externalId = String(value);
      else if (p.startsWith('emails')) set.email = String(Array.isArray(value) ? value[0]?.value : value).toLowerCase();
      else if (p === 'name.givenname') set.given = String(value);
      else if (p === 'name.familyname') set.family = String(value);
    };
    for (const op of ops) {
      const kind = String(op?.op || '').toLowerCase();
      if (!['add', 'replace', 'remove'].includes(kind)) throw new ScimError(400, `Unsupported operation ${op?.op}.`, 'invalidSyntax');
      if (kind === 'remove') continue;
      if (op.path) take(op.path, op.value);
      else if (op.value && typeof op.value === 'object') for (const [k, v] of Object.entries(op.value)) take(k, v);
    }
    if (set.given || set.family) {
      const cur = await this.getUserRow(council, id);
      const [g, ...r] = String(cur.displayName || '').split(' ');
      set.display = [set.given ?? g, set.family ?? r.join(' ')].filter(Boolean).join(' ');
    }
    if (set.userName !== undefined || set.display !== undefined || set.email !== undefined || set.externalId !== undefined) {
      await this.tenant.withUser(council, null, (c) => c.query(
        `UPDATE platform.app_user SET username=COALESCE($2,username), display_name=COALESCE($3,display_name), email=COALESCE($4,email),
                scim_external_id=COALESCE($5,scim_external_id), updated_at=now() WHERE id=$1`,
        [id, set.userName ?? null, set.display ?? null, set.email ?? null, set.externalId ?? null]));
    }
    if (set.active !== undefined) await this.setActive(council, id, set.active);
    return this.getUser(council, base, id);
  }

  async deleteUser(council: string, id: string) {
    await this.guard(council, id);
    await this.setActive(council, id, false);
  }

  private async guard(council: string, id: string) {
    const u = (await this.tenant.query<any>(council,
      `SELECT is_service_account AS svc, local_login_always_allowed AS bg FROM platform.app_user WHERE id=$1`, [/^[0-9a-f-]{36}$/i.test(id) ? id : null]))[0];
    if (!u || u.svc) throw new ScimError(404, 'No such user.');
    if (u.bg) throw new ScimError(409, 'That is a break-glass account; provisioning does not change it.', 'mutability');
  }

  /** Switch on or off. Off ends every session at once. */
  private async setActive(council: string, id: string, active: boolean) {
    const cur = (await this.tenant.query<any>(council, `SELECT is_active AS a FROM platform.app_user WHERE id=$1`, [id]))[0];
    if (!cur || cur.a === active) return;
    await this.tenant.withUser(council, null, (c) => c.query(
      `UPDATE platform.app_user SET is_active=$2, deprovisioned_at = CASE WHEN $2 THEN NULL ELSE now() END, updated_at=now() WHERE id=$1`, [id, active]));
    if (!active) await this.auth.endServiceSessions(council, id);
    await this.event(council, id, active ? 'scim_reactivated' : 'scim_deprovisioned', active ? 'switched back on by provisioning' : 'switched off by provisioning; sessions ended');
    this.log.log(`${council}: account ${id} ${active ? 'reactivated' : 'deprovisioned'} by SCIM.`);
  }

  private async event(council: string, id: string, event: string, detail: string) {
    await this.tenant.query(council,
      `INSERT INTO platform.login_event (user_id, login_name, full_name, event, user_agent)
       SELECT id, username, display_name, $2, $3 FROM platform.app_user WHERE id=$1`, [id, event, `SCIM: ${detail}`]).catch(() => {});
  }

  /** The role this account's SCIM groups give, when roles follow groups. */
  private async recomputeRole(council: string, userId: string) {
    const s = await this.groups.settings(council);
    if (!s.groupSync) return;
    const names = (await this.tenant.query<any>(council,
      `SELECT g.display_name AS n, g.external_id AS x FROM platform.scim_group_member m JOIN platform.scim_group g ON g.id=m.group_id WHERE m.user_id=$1`, [userId]))
      .flatMap((r) => [r.n, r.x]).filter(Boolean);
    const role = await this.groups.roleFor(council, names);
    if (role) await this.groups.apply(council, userId, role, null, 'scim');
  }

  // ---- groups --------------------------------------------------------------
  private async toGroup(council: string, base: string, g: any, withMembers = true) {
    const members = withMembers ? await this.tenant.query<any>(council,
      `SELECT u.id::text AS value, u.display_name AS display FROM platform.scim_group_member m JOIN platform.app_user u ON u.id=m.user_id WHERE m.group_id=$1 ORDER BY u.display_name`, [g.id]) : undefined;
    return { schemas: [GROUP_SCHEMA], id: g.id, externalId: g.externalId || undefined, displayName: g.displayName, members,
      meta: { resourceType: 'Group', created: g.createdAt, lastModified: g.updatedAt, location: `${base}/Groups/${g.id}` } };
  }
  private groupSelect = `SELECT id::text, external_id AS "externalId", display_name AS "displayName", created_at AS "createdAt", updated_at AS "updatedAt" FROM platform.scim_group`;

  async listGroups(council: string, base: string, q: any) {
    const f = this.parseFilter(q.filter, { displayName: 'lower(display_name)', externalId: 'external_id' });
    const where = f ? `WHERE ${f.column} = $1` : '';
    const params = f ? [f.column.startsWith('lower') ? f.value.toLowerCase() : f.value] : [];
    const rows = await this.tenant.query<any>(council, `${this.groupSelect} ${where} ORDER BY display_name LIMIT 500`, params);
    const withMembers = !/members/.test(String(q.excludedAttributes || ''));
    const res: any[] = []; for (const g of rows) res.push(await this.toGroup(council, base, g, withMembers));
    return { schemas: [LIST_SCHEMA], totalResults: res.length, startIndex: 1, itemsPerPage: res.length, Resources: res };
  }
  private async groupRow(council: string, id: string) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new ScimError(404, 'No such group.');
    const g = (await this.tenant.query<any>(council, `${this.groupSelect} WHERE id=$1`, [id]))[0];
    if (!g) throw new ScimError(404, 'No such group.');
    return g;
  }
  async getGroup(council: string, base: string, id: string) { return this.toGroup(council, base, await this.groupRow(council, id)); }

  async createGroup(council: string, base: string, b: any) {
    const name = String(b?.displayName || '').trim();
    if (!name) throw new ScimError(400, 'displayName is required.', 'invalidValue');
    if ((await this.tenant.query<any>(council, `SELECT 1 FROM platform.scim_group WHERE lower(display_name)=lower($1)`, [name])).length) throw new ScimError(409, 'A group with that name exists.', 'uniqueness');
    const id = (await this.tenant.withUser(council, null, async (c) => (await c.query(
      `INSERT INTO platform.scim_group (display_name, external_id) VALUES ($1,$2) RETURNING id::text`, [name, b?.externalId || null])).rows[0].id));
    await this.setMembers(council, id, (b?.members || []).map((m: any) => String(m?.value)), 'add');
    return this.getGroup(council, base, id);
  }

  async patchGroup(council: string, id: string, b: any) {
    await this.groupRow(council, id);
    for (const op of (Array.isArray(b?.Operations) ? b.Operations : [])) {
      const kind = String(op?.op || '').toLowerCase();
      const p = String(op?.path || '');
      if (/^displayName$/i.test(p) || (!p && op?.value?.displayName)) {
        const name = String(p ? op.value : op.value.displayName);
        await this.tenant.withUser(council, null, (c) => c.query(`UPDATE platform.scim_group SET display_name=$2, updated_at=now() WHERE id=$1`, [id, name]));
        continue;
      }
      const filtered = /^members\[value eq "([^"]+)"\]$/i.exec(p);
      if (kind === 'remove' && filtered) { await this.setMembers(council, id, [filtered[1]], 'remove'); continue; }
      if (/^members$/i.test(p) || (!p && Array.isArray(op?.value?.members))) {
        const vals = (Array.isArray(op.value) ? op.value : (op.value?.members || [])).map((m: any) => String(m?.value));
        if (kind === 'add') await this.setMembers(council, id, vals, 'add');
        else if (kind === 'remove') await this.setMembers(council, id, vals.length ? vals : null, 'remove');
        else if (kind === 'replace') { await this.setMembers(council, id, null, 'remove'); await this.setMembers(council, id, vals, 'add'); }
      }
    }
  }

  async replaceGroup(council: string, base: string, id: string, b: any) {
    await this.groupRow(council, id);
    if (b?.displayName) await this.tenant.withUser(council, null, (c) => c.query(`UPDATE platform.scim_group SET display_name=$2, external_id=COALESCE($3,external_id), updated_at=now() WHERE id=$1`, [id, String(b.displayName), b?.externalId || null]));
    await this.setMembers(council, id, null, 'remove');
    await this.setMembers(council, id, (b?.members || []).map((m: any) => String(m?.value)), 'add');
    return this.getGroup(council, base, id);
  }

  async deleteGroup(council: string, id: string) {
    await this.groupRow(council, id);
    const members = await this.tenant.query<any>(council, `SELECT user_id::text AS u FROM platform.scim_group_member WHERE group_id=$1`, [id]);
    await this.tenant.withUser(council, null, (c) => c.query(`DELETE FROM platform.scim_group WHERE id=$1`, [id]));
    for (const m of members) await this.recomputeRole(council, m.u);
  }

  /** null with 'remove' clears every member. Each affected person's role is worked out again. */
  private async setMembers(council: string, groupId: string, userIds: string[] | null, how: 'add' | 'remove') {
    let affected: string[] = [];
    if (how === 'remove' && userIds === null) {
      affected = (await this.tenant.query<any>(council, `SELECT user_id::text AS u FROM platform.scim_group_member WHERE group_id=$1`, [groupId])).map((r) => r.u);
      await this.tenant.withUser(council, null, (c) => c.query(`DELETE FROM platform.scim_group_member WHERE group_id=$1`, [groupId]));
    } else {
      const ids = (userIds || []).filter((u) => /^[0-9a-f-]{36}$/i.test(u));
      for (const u of ids) {
        if (how === 'add') await this.tenant.withUser(council, null, (c) => c.query(
          `INSERT INTO platform.scim_group_member (group_id, user_id) SELECT $1, id FROM platform.app_user WHERE id=$2 AND is_service_account=false ON CONFLICT DO NOTHING`, [groupId, u]));
        else await this.tenant.withUser(council, null, (c) => c.query(`DELETE FROM platform.scim_group_member WHERE group_id=$1 AND user_id=$2`, [groupId, u]));
      }
      affected = ids;
    }
    await this.tenant.withUser(council, null, (c) => c.query(`UPDATE platform.scim_group SET updated_at=now() WHERE id=$1`, [groupId]));
    for (const u of affected) await this.recomputeRole(council, u);
  }

  // ---- discovery -----------------------------------------------------------
  serviceProviderConfig() {
    return {
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'],
      patch: { supported: true }, bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
      filter: { supported: true, maxResults: 500 }, changePassword: { supported: false }, sort: { supported: false }, etag: { supported: false },
      authenticationSchemes: [{ type: 'oauthbearertoken', name: 'Bearer token', description: 'The secret token made on the iConciergeCRM Single Sign-On screen.' }],
    };
  }
  resourceTypes() {
    return { schemas: [LIST_SCHEMA], totalResults: 2, Resources: [
      { schemas: ['urn:ietf:params:scim:schemas:core:2.0:ResourceType'], id: 'User', name: 'User', endpoint: '/Users', schema: USER_SCHEMA },
      { schemas: ['urn:ietf:params:scim:schemas:core:2.0:ResourceType'], id: 'Group', name: 'Group', endpoint: '/Groups', schema: GROUP_SCHEMA },
    ] };
  }
}
