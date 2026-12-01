import { BadRequestException, ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { hasPermission } from '../auth/auth.decorators';
import { PushService } from '../push/push.service';

/* =============================================================================
 * CRM COMPLIANCE PACK, BUILD 33: what an officer does on one request.
 *
 *  10  Link related requests: related, duplicate of, or caused by. A link shows
 *      on both requests with the other's status, is removed with a reason, and
 *      both are recorded in the history of both requests.
 *  11  Parent and child requests, on the columns requests already have
 *      (group_parent_id and is_group). Triage fills them when it joins a report
 *      to an earlier one; here an officer does it by hand, so the Group
 *      Requests list shows both. Finalising a parent can finalise its open
 *      children (SrService.changeStatus), each customer told under their own
 *      reference.
 *  13  @mentions in internal notes. Only staff who can see requests can be
 *      tagged, a mention is never on a comment the customer sees, and the
 *      tagged officer is told in their staff notifications and by push.
 *  14  A switch on the request that stops automated customer messages, with a
 *      reason. Messages an officer writes still go.
 *  15  Breach reasons: the council's list, and the reason on the request.
 * ===========================================================================*/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const RELATIONSHIPS: Record<string, { label: string; reverse: string }> = {
  related: { label: 'Related to', reverse: 'Related to' },
  duplicate_of: { label: 'Duplicate of', reverse: 'Has a duplicate' },
  caused_by: { label: 'Caused by', reverse: 'Caused' },
};

@Injectable()
export class SrRelatedService {
  constructor(private readonly tenant: TenantService, @Optional() private readonly push?: PushService) {}

  private async history(c: any, id: string, user: string | null, kind: string, note: string, detail: any = null) {
    await c.query(`INSERT INTO property.sr_status_history (request_id, from_status_id, to_status_id, note, changed_by, kind, detail)
                   SELECT id, status_id, status_id, $2, $3, $4, $5::jsonb FROM property.service_request WHERE id=$1`,
      [id, note.slice(0, 1000), user, kind, detail ? JSON.stringify(detail) : null]);
  }
  private async ref(c: any, id: string) {
    const r = (await c.query(`SELECT id, reference_number AS ref FROM property.service_request WHERE id=$1 AND deleted_at IS NULL`, [id])).rows[0];
    if (!r) throw new NotFoundException('There is no such request.');
    return r;
  }

  /** Staff notification and a push. Shared by mentions and anything else in the module that tells an officer. */
  async notifyStaff(council: string, c: any, userId: string, n: { kind: string; title: string; body: string; requestId: string }) {
    await c.query(`INSERT INTO property.staff_notification (user_id, kind, title, body, link_kind, link_id) VALUES ($1,$2,$3,$4,'service_request',$5)`,
      [userId, n.kind, n.title.slice(0, 200), n.body.slice(0, 1000), n.requestId]);
    // Told outside the transaction's fate: a failed push never undoes the note.
    setImmediate(() => { void this.push?.sendToUser(council, userId, { v: 1, title: n.title, body: n.body, url: `/#/sr/${n.requestId}` } as any).catch(() => undefined); });
  }

  // ---- 10. Links ------------------------------------------------------------------
  async links(council: string, id: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT l.id, l.relationship, l.note, l.created_at AS "createdAt", u.display_name AS "createdBy",
              (l.request_id = $1) AS outward,
              o.id AS "otherId", o.reference_number AS "otherReference", st.name AS "otherStatus", st.is_final AS "otherFinal",
              t.name AS "otherType", COALESCE(p.formatted_address, o.location_text) AS "otherLocation"
         FROM property.sr_request_link l
         JOIN property.service_request o ON o.id = CASE WHEN l.request_id = $1 THEN l.other_request_id ELSE l.request_id END
         LEFT JOIN property.sr_status st ON st.id = o.status_id
         LEFT JOIN property.sr_request_type t ON t.id = o.type_id
         LEFT JOIN property.property p ON p.id = o.property_id
         LEFT JOIN platform.app_user u ON u.id = l.created_by
        WHERE (l.request_id = $1 OR l.other_request_id = $1) AND l.removed_at IS NULL
        ORDER BY l.created_at`, [id]);
    return rows.map((r) => ({ ...r, label: r.outward ? RELATIONSHIPS[r.relationship]?.label : RELATIONSHIPS[r.relationship]?.reverse }));
  }

  /** Find the other request by reference, address or customer. */
  async searchForLink(council: string, id: string, q: string) {
    const term = String(q || '').trim();
    if (term.length < 2) return [];
    return this.tenant.query<any>(council,
      `SELECT sr.id, sr.reference_number AS reference, t.name AS type, st.name AS status,
              COALESCE(p.formatted_address, sr.location_text) AS location,
              c.full_name AS customer
         FROM property.service_request sr
         LEFT JOIN property.sr_request_type t ON t.id = sr.type_id
         LEFT JOIN property.sr_status st ON st.id = sr.status_id
         LEFT JOIN property.property p ON p.id = sr.property_id
         LEFT JOIN property.customer c ON c.id = sr.customer_id
        WHERE sr.id <> $1 AND sr.deleted_at IS NULL AND NOT sr.is_draft
          AND (sr.reference_number ILIKE $2 OR p.formatted_address ILIKE $3 OR sr.location_text ILIKE $3
               OR c.full_name ILIKE $3 OR c.business_name ILIKE $3)
        ORDER BY (sr.reference_number ILIKE $2) DESC, sr.received_date DESC LIMIT 20`,
      [id, term.replace(/^SR-/i, '') + '%', `%${term.replace(/[%_]/g, '')}%`]);
  }

  async link(council: string, user: string | null, id: string, dto: any) {
    const rel = String(dto?.relationship || 'related');
    if (!RELATIONSHIPS[rel]) throw new BadRequestException('The relationship is related, duplicate of, or caused by.');
    const other = String(dto?.otherRequestId || '');
    if (!UUID.test(other)) throw new BadRequestException('Choose the other request.');
    if (other === id) throw new BadRequestException('A request cannot be linked to itself.');
    return this.tenant.withUser(council, user, async (c) => {
      const a = await this.ref(c, id), b = await this.ref(c, other);
      const exists = (await c.query(`SELECT 1 FROM property.sr_request_link WHERE removed_at IS NULL AND LEAST(request_id, other_request_id)=LEAST($1::uuid,$2::uuid) AND GREATEST(request_id, other_request_id)=GREATEST($1::uuid,$2::uuid)`, [id, other])).rowCount;
      if (exists) throw new BadRequestException(`${a.ref} and ${b.ref} are already linked.`);
      const note = String(dto?.note || '').trim().slice(0, 500) || null;
      const l = (await c.query(`INSERT INTO property.sr_request_link (request_id, other_request_id, relationship, note, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [id, other, rel, note, user])).rows[0];
      await this.history(c, id, user, 'link', `Linked: ${RELATIONSHIPS[rel].label.toLowerCase()} ${b.ref}${note ? `. ${note}` : ''}`, { linkId: l.id, other: b.ref, relationship: rel });
      await this.history(c, other, user, 'link', `Linked: ${RELATIONSHIPS[rel].reverse.toLowerCase()} ${a.ref}${note ? `. ${note}` : ''}`, { linkId: l.id, other: a.ref, relationship: rel });
      return { id: l.id };
    }).then(async (r) => ({ ...r, links: await this.links(council, id) }));
  }

  async unlink(council: string, user: string | null, id: string, linkId: string, dto: any) {
    const reason = String(dto?.reason || '').trim();
    if (!reason) throw new BadRequestException('Say why the link is being removed. It is recorded in the history of both requests.');
    await this.tenant.withUser(council, user, async (c) => {
      const l = (await c.query(`SELECT * FROM property.sr_request_link WHERE id=$1 AND removed_at IS NULL AND (request_id=$2 OR other_request_id=$2)`, [linkId, id])).rows[0];
      if (!l) throw new NotFoundException('That link is not on this request.');
      await c.query(`UPDATE property.sr_request_link SET removed_at=now(), removed_by=$2, removed_reason=$3 WHERE id=$1`, [linkId, user, reason.slice(0, 500)]);
      const a = await this.ref(c, l.request_id), b = await this.ref(c, l.other_request_id);
      await this.history(c, a.id, user, 'unlink', `Link to ${b.ref} removed: ${reason}`, { linkId, other: b.ref });
      await this.history(c, b.id, user, 'unlink', `Link to ${a.ref} removed: ${reason}`, { linkId, other: a.ref });
    });
    return { ok: true, links: await this.links(council, id) };
  }

  // ---- 11. Parent and children ---------------------------------------------------------
  async family(council: string, id: string) {
    const me = (await this.tenant.query<any>(council, `SELECT group_parent_id, is_group FROM property.service_request WHERE id=$1`, [id]))[0];
    if (!me) throw new NotFoundException('There is no such request.');
    const parent = me.group_parent_id ? (await this.tenant.query<any>(council,
      `SELECT sr.id, sr.reference_number AS reference, st.name AS status, st.is_final AS final, t.name AS type
         FROM property.service_request sr LEFT JOIN property.sr_status st ON st.id=sr.status_id LEFT JOIN property.sr_request_type t ON t.id=sr.type_id WHERE sr.id=$1`, [me.group_parent_id]))[0] || null : null;
    const children = await this.tenant.query<any>(council,
      `SELECT sr.id, sr.reference_number AS reference, st.name AS status, st.is_final AS final, t.name AS type, COALESCE(p.formatted_address, sr.location_text) AS location
         FROM property.service_request sr LEFT JOIN property.sr_status st ON st.id=sr.status_id LEFT JOIN property.sr_request_type t ON t.id=sr.type_id
         LEFT JOIN property.property p ON p.id=sr.property_id
        WHERE sr.group_parent_id=$1 AND sr.deleted_at IS NULL ORDER BY sr.received_date`, [id]);
    return { isParent: me.is_group === true || children.length > 0, parent, children, openChildren: children.filter((x: any) => !x.final).length };
  }

  /** Make this request the parent of others (existing requests become its children). */
  async addChildren(council: string, user: string | null, id: string, dto: any) {
    const ids: string[] = (Array.isArray(dto?.childIds) ? dto.childIds : []).filter((x: any) => UUID.test(String(x)));
    if (!ids.length) throw new BadRequestException('Choose the requests to add as children.');
    await this.tenant.withUser(council, user, async (c) => {
      const p = await this.ref(c, id);
      const pRow = (await c.query(`SELECT group_parent_id FROM property.service_request WHERE id=$1`, [id])).rows[0];
      if (pRow.group_parent_id) throw new BadRequestException(`${p.ref} is itself a child of another request, so it cannot be a parent. Use its parent instead.`);
      for (const cid of ids) {
        if (cid === id) throw new BadRequestException('A request cannot be its own child.');
        const ch = await this.ref(c, cid);
        const cRow = (await c.query(`SELECT group_parent_id, is_group FROM property.service_request WHERE id=$1`, [cid])).rows[0];
        if (cRow.is_group || (await c.query(`SELECT 1 FROM property.service_request WHERE group_parent_id=$1 LIMIT 1`, [cid])).rowCount)
          throw new BadRequestException(`${ch.ref} is a parent of its own requests, so it cannot be a child.`);
        if (cRow.group_parent_id && cRow.group_parent_id !== id) throw new BadRequestException(`${ch.ref} already belongs to another parent. Remove it from that one first.`);
        if (cRow.group_parent_id === id) continue;
        await c.query(`UPDATE property.service_request SET group_parent_id=$2, updated_by=$3 WHERE id=$1`, [cid, id, user]);
        await this.history(c, cid, user, 'parent', `Added as a child of ${p.ref}`, { parent: p.ref });
        await this.history(c, id, user, 'parent', `${ch.ref} added as a child`, { child: ch.ref });
      }
      await c.query(`UPDATE property.service_request SET is_group=true WHERE id=$1`, [id]);
    });
    return this.family(council, id);
  }

  async removeChild(council: string, user: string | null, id: string, childId: string, dto: any) {
    const reason = String(dto?.reason || '').trim();
    if (!reason) throw new BadRequestException('Say why the request is being taken out of the group.');
    await this.tenant.withUser(council, user, async (c) => {
      const p = await this.ref(c, id), ch = await this.ref(c, childId);
      const n = (await c.query(`UPDATE property.service_request SET group_parent_id=NULL, updated_by=$3 WHERE id=$1 AND group_parent_id=$2`, [childId, id, user])).rowCount;
      if (!n) throw new BadRequestException(`${ch.ref} is not a child of ${p.ref}.`);
      await this.history(c, childId, user, 'parent', `Taken out of ${p.ref}: ${reason}`, { parent: p.ref, reason });
      await this.history(c, id, user, 'parent', `${ch.ref} taken out of the group: ${reason}`, { child: ch.ref, reason });
    });
    return this.family(council, id);
  }

  // ---- 13. Mentions --------------------------------------------------------------------
  /** Staff who can be tagged: active, and able to see requests. */
  async mentionable(council: string, q: string) {
    const term = String(q || '').trim();
    const rows = await this.tenant.query<any>(council,
      `SELECT u.id, u.display_name AS name, u.username, platform.user_permissions(u.id, r.permissions) AS perms
         FROM platform.app_user u LEFT JOIN platform.app_role r ON r.id=u.role_id
        WHERE COALESCE(u.is_active, true) AND ($1 = '' OR u.display_name ILIKE $2 OR u.username ILIKE $2)
        ORDER BY u.display_name LIMIT 50`, [term, `%${term.replace(/[%_]/g, '')}%`]);
    return rows.filter((r: any) => hasPermission(Array.isArray(r.perms) ? r.perms : [], 'requests.view')).slice(0, 12).map((r: any) => ({ id: r.id, name: r.name, username: r.username }));
  }

  /** Called inside addComment's transaction: checks, records and notifies each tagged officer. */
  async recordMentions(council: string, c: any, user: string | null, requestId: string, commentId: string, isInternal: boolean, mentionIds: any[], body: string) {
    const ids = Array.from(new Set((Array.isArray(mentionIds) ? mentionIds : []).map(String).filter((x) => UUID.test(x)))).filter((x) => x !== user);
    if (!ids.length) return [];
    if (!isInternal) throw new BadRequestException('Staff can only be mentioned in an internal note, because a mention is never shown to the customer.');
    const rows = (await c.query(
      `SELECT u.id, u.display_name, COALESCE(u.is_active, true) AS active, platform.user_permissions(u.id, r.permissions) AS perms
         FROM platform.app_user u LEFT JOIN platform.app_role r ON r.id=u.role_id WHERE u.id = ANY($1::uuid[])`, [ids])).rows;
    const cannot = rows.filter((r: any) => !r.active || !hasPermission(Array.isArray(r.perms) ? r.perms : [], 'requests.view'));
    if (cannot.length || rows.length !== ids.length)
      throw new ForbiddenException(`${cannot.map((r: any) => r.display_name).join(', ') || 'Someone you tagged'} cannot see service requests, so they cannot be mentioned.`);
    const sr = (await c.query(`SELECT reference_number AS ref FROM property.service_request WHERE id=$1`, [requestId])).rows[0];
    const me = (await c.query(`SELECT display_name FROM platform.app_user WHERE id=$1`, [user])).rows[0]?.display_name || 'A colleague';
    for (const r of rows) {
      await c.query(`INSERT INTO property.sr_comment_mention (comment_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [commentId, r.id]);
      await this.notifyStaff(council, c, r.id, { kind: 'mention', title: `${me} mentioned you on ${sr?.ref || 'a request'}`, body: body.slice(0, 300), requestId });
    }
    return rows.map((r: any) => r.display_name);
  }

  // ---- 14. Automated messages --------------------------------------------------------------
  async setAutoMessages(council: string, user: string | null, id: string, dto: any) {
    const off = dto?.off === true;
    const reason = String(dto?.reason || '').trim();
    if (!reason) throw new BadRequestException(off ? 'Say why automated messages are being stopped for this request.' : 'Say why automated messages are being turned back on.');
    await this.tenant.withUser(council, user, async (c) => {
      const r = (await c.query(`SELECT auto_messages_off FROM property.service_request WHERE id=$1 AND deleted_at IS NULL`, [id])).rows[0];
      if (!r) throw new NotFoundException('There is no such request.');
      if (r.auto_messages_off === off) throw new BadRequestException(off ? 'Automated messages are already off for this request.' : 'Automated messages are already on for this request.');
      await c.query(`UPDATE property.service_request SET auto_messages_off=$2, auto_messages_reason=$3, auto_messages_by=$4, auto_messages_at=now() WHERE id=$1`, [id, off, reason.slice(0, 500), user]);
      await this.history(c, id, user, 'auto_messages', `${off ? 'Automated customer messages stopped' : 'Automated customer messages turned back on'}: ${reason}`, { off, reason });
    });
    return this.autoMessages(council, id);
  }
  async autoMessages(council: string, id: string) {
    const r = (await this.tenant.query<any>(council,
      `SELECT sr.auto_messages_off AS off, sr.auto_messages_reason AS reason, sr.auto_messages_at AS "at", u.display_name AS "by"
         FROM property.service_request sr LEFT JOIN platform.app_user u ON u.id=sr.auto_messages_by WHERE sr.id=$1`, [id]))[0];
    if (!r) throw new NotFoundException('There is no such request.');
    return r;
  }
  /** True when automated messages are off for the request. */
  async autoOff(council: string, id: string): Promise<boolean> {
    return (await this.tenant.query<any>(council, `SELECT auto_messages_off FROM property.service_request WHERE id=$1`, [id]))[0]?.auto_messages_off === true;
  }

  // ---- 15. Breach reasons --------------------------------------------------------------------
  async breachReasons(council: string, all = false) {
    return this.tenant.query<any>(council, `SELECT id, code, label, is_active AS "isActive", sort_order AS "sortOrder" FROM property.sr_breach_reason ${all ? '' : 'WHERE is_active'} ORDER BY sort_order, label`);
  }
  async saveBreachReason(council: string, user: string | null, dto: any) {
    const code = String(dto?.code || '').trim().toUpperCase().replace(/[^A-Z0-9_]/g, '').slice(0, 30);
    const label = String(dto?.label || '').trim().slice(0, 120);
    if (!code || !label) throw new BadRequestException('A breach reason needs a code and wording.');
    await this.tenant.withUser(council, user, (c) => c.query(
      `INSERT INTO property.sr_breach_reason (code, label, is_active, sort_order, updated_by) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (code) DO UPDATE SET label=EXCLUDED.label, is_active=EXCLUDED.is_active, sort_order=EXCLUDED.sort_order, updated_by=EXCLUDED.updated_by, updated_at=now()`,
      [code, label, dto?.isActive !== false, Number.isFinite(Number(dto?.sortOrder)) ? Number(dto.sortOrder) : 50, user]));
    return this.breachReasons(council, true);
  }
  /** Whether a request missed a target, and the setting that decides if a reason is needed. */
  async breachState(c: any, id: string) {
    const r = (await c.query(
      `SELECT (sr.due_date IS NOT NULL AND COALESCE(sr.finalised_date, now()) > sr.due_date) AS resolution,
              (sr.response_due_at IS NOT NULL AND COALESCE(sr.responded_at, now()) > sr.response_due_at) AS response,
              sr.breach_reason_code AS code, sr.breach_reason_text AS text,
              (SELECT breach_reason_mode FROM property.sr_sla_settings WHERE id=1) AS mode
         FROM property.service_request sr WHERE sr.id=$1`, [id])).rows[0];
    return { breached: !!(r?.resolution || r?.response), resolution: !!r?.resolution, response: !!r?.response, code: r?.code || null, text: r?.text || null, mode: r?.mode || 'optional' };
  }
  /** Records the reason (inside the caller's transaction). */
  async putBreachReason(c: any, user: string | null, id: string, code: any, text: any) {
    const reason = (await c.query(`SELECT code, label FROM property.sr_breach_reason WHERE code=$1 AND is_active`, [String(code || '')])).rows[0];
    if (!reason) throw new BadRequestException('Choose a breach reason from the list.');
    const words = String(text || '').trim().slice(0, 1000);
    if (reason.code === 'OTHER' && !words) throw new BadRequestException('Say why, in your own words, when the breach reason is Other.');
    await c.query(`UPDATE property.service_request SET breach_reason_code=$2, breach_reason_text=$3, breach_reason_by=$4, breach_reason_at=now() WHERE id=$1`, [id, reason.code, words || null, user]);
    await this.history(c, id, user, 'breach_reason', `Breach reason: ${reason.label}${words ? `. ${words}` : ''}`, { code: reason.code, text: words || null });
    return reason;
  }
  async setBreachReason(council: string, user: string | null, id: string, dto: any) {
    await this.tenant.withUser(council, user, async (c) => {
      const s = await this.breachState(c, id);
      if (!s.breached) throw new BadRequestException('This request has not missed a service level, so it needs no breach reason.');
      await this.putBreachReason(c, user, id, dto?.code, dto?.text);
    });
    return this.breach(council, id);
  }
  async breach(council: string, id: string) {
    return this.tenant.withUser(council, null, async (c) => {
      const s = await this.breachState(c, id);
      const label = s.code ? (await c.query(`SELECT label FROM property.sr_breach_reason WHERE code=$1`, [s.code])).rows[0]?.label || s.code : null;
      return { ...s, label };
    });
  }
}
