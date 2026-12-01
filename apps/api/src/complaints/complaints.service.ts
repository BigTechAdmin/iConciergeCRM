/* =============================================================================
 * complaints.service.ts: complaints, compliments and suggestions (CRM-02).
 *
 * Migration 0442 says why this is a register of its own. The rules held here:
 *
 * 1. RESTRICTED COMPLAINTS are read through property.complaint_can_read and
 *    nothing else: the list, the detail, the documents and the search all ask
 *    it. A restricted complaint a user may not read is a 404, never a 403, so
 *    its existence is not confirmed to them.
 * 2. TIMEFRAMES come from complaint_settings and the business-hours calendar
 *    (0441): acknowledge within so long, resolve within so long, an internal
 *    review within so long. The sweep records each breach once.
 * 3. A RESIDENT only ever reaches their own complaints (portal methods take the
 *    signed-in customer id and every query is scoped to it), never sees an
 *    internal note, never sees the name of a staff member complained about or
 *    the officer handling it, and sees the outcome only once it has been sent.
 * 4. ACKNOWLEDGEMENT is automatic when the council has it switched on: a
 *    complaint from the app is acknowledged the moment it is lodged, through
 *    the same notification fan-out every other resident message uses, so the
 *    resident's own channel preferences and the council's wording apply.
 * ===========================================================================*/
import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { NotificationsService } from '../notifications/notifications.service';
import { EmailService } from '../email/email.service';
import { MaintenanceService } from '../jobs/maintenance.service';
import { hasPermission } from '../auth/auth.decorators';

export const KINDS = ['complaint', 'compliment', 'suggestion'] as const;
const CHANNELS = ['app', 'portal', 'phone', 'email', 'counter', 'letter', 'staff', 'webform'];
const OUTCOMES = ['upheld', 'partly_upheld', 'not_upheld', 'resolved', 'withdrawn', 'noted'];
const UNITS = ['business_hours', 'business_days', 'calendar_hours', 'calendar_days'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const KIND_LABEL: Record<string, string> = { complaint: 'Complaint', compliment: 'Compliment', suggestion: 'Suggestion' };
export const OUTCOME_LABEL: Record<string, string> = {
  upheld: 'Upheld', partly_upheld: 'Partly upheld', not_upheld: 'Not upheld', resolved: 'Resolved', withdrawn: 'Withdrawn', noted: 'Noted with thanks',
};

function esc(s: any): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function emails(v: any): string[] {
  const list = Array.isArray(v) ? v : String(v ?? '').split(/[,;\s]+/);
  return [...new Set(list.map((x) => String(x || '').trim().toLowerCase()).filter((x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x)))];
}
function uuidOrNull(v: any): string | null {
  return v && UUID.test(String(v)) ? String(v) : null;
}

export interface Actor { id: string | null; permissions?: string[]; displayName?: string; username?: string }

@Injectable()
export class ComplaintsService implements OnModuleInit {
  private readonly log = new Logger('Complaints');
  constructor(
    private readonly tenant: TenantService,
    private readonly notifications: NotificationsService,
    private readonly email: EmailService,
    private readonly maintenance: MaintenanceService,
  ) {}

  onModuleInit() {
    this.maintenance.onCouncilTick('complaints.sweep', async (council) => { await this.sweep(council); });
  }

  private restricted(user: Actor | null) { return hasPermission(user?.permissions, 'complaints.restricted'); }

  // ===========================================================================
  //  CONFIGURATION
  // ===========================================================================
  async config(council: string) {
    const categories = await this.tenant.query(council,
      `SELECT c.id, c.code, c.name, c.description, c.applies_to AS "appliesTo", c.is_restricted AS "isRestricted", c.is_public AS "isPublic",
              c.org_unit_id AS "orgUnitId", c.action_group_id AS "actionGroupId", c.is_active AS "isActive", c.sort_order AS "sortOrder"
         FROM property.complaint_category c ORDER BY c.sort_order, c.name`);
    const stages = await this.tenant.query(council,
      `SELECT code, name, public_name AS "publicName", sort_order AS "sortOrder", is_optional AS "isOptional", is_active AS "isActive"
         FROM property.complaint_stage ORDER BY sort_order`);
    const bodies = await this.tenant.query(council,
      `SELECT id, name, jurisdiction, email, website, is_active AS "isActive" FROM property.complaint_external_body ORDER BY sort_order, name`);
    const settings = (await this.tenant.query<any>(council,
      `SELECT calendar_id AS "calendarId", ack_amount::float AS "ackAmount", ack_unit AS "ackUnit", resolve_amount::float AS "resolveAmount",
              resolve_unit AS "resolveUnit", review_amount::float AS "reviewAmount", review_unit AS "reviewUnit",
              auto_acknowledge AS "autoAcknowledge", breach_emails AS "breachEmails"
         FROM property.complaint_settings WHERE id=1`))[0];
    return { categories, stages, bodies, settings, kinds: KINDS, outcomes: OUTCOMES.map((o) => ({ code: o, name: OUTCOME_LABEL[o] })) };
  }

  async saveCategory(council: string, user: string | null, dto: any) {
    const name = String(dto?.name ?? '').trim();
    if (!name) throw new BadRequestException('Give the category a name.');
    const code = String(dto?.code ?? name).trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
    const applies = (Array.isArray(dto?.appliesTo) ? dto.appliesTo : ['complaint']).filter((k: string) => (KINDS as readonly string[]).includes(k));
    if (!applies.length) throw new BadRequestException('A category applies to complaints, compliments, suggestions, or a mix.');
    const args = [code, name, dto?.description ?? null, applies, dto?.isRestricted === true, dto?.isPublic !== false,
      uuidOrNull(dto?.orgUnitId), uuidOrNull(dto?.actionGroupId), dto?.isActive !== false, Number(dto?.sortOrder) || 100];
    return this.tenant.withUser(council, user, async (c) => {
      try {
        if (dto?.id) {
          const r = await c.query(
            `UPDATE property.complaint_category SET code=$2, name=$3, description=$4, applies_to=$5, is_restricted=$6, is_public=$7,
                    org_unit_id=$8, action_group_id=$9, is_active=$10, sort_order=$11, updated_at=now() WHERE id=$1 RETURNING id`, [dto.id, ...args]);
          if (!r.rowCount) throw new NotFoundException('Category not found');
          return { id: dto.id };
        }
        return { id: (await c.query(
          `INSERT INTO property.complaint_category (code, name, description, applies_to, is_restricted, is_public, org_unit_id, action_group_id, is_active, sort_order)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`, args)).rows[0].id };
      } catch (e: any) {
        if (String(e?.code) === '23505') throw new BadRequestException('There is already a category with that code.');
        throw e;
      }
    });
  }

  async saveStage(council: string, user: string | null, code: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const cur = (await c.query(`SELECT * FROM property.complaint_stage WHERE code=$1`, [code])).rows[0];
      if (!cur) throw new NotFoundException('Stage not found');
      if (dto?.isActive === false && !cur.is_optional) throw new BadRequestException('Only Internal review and Referred to external body can be switched off.');
      await c.query(`UPDATE property.complaint_stage SET name=COALESCE($2,name), public_name=COALESCE($3,public_name), is_active=COALESCE($4,is_active) WHERE code=$1`,
        [code, dto?.name ? String(dto.name).trim() : null, dto?.publicName ? String(dto.publicName).trim() : null, typeof dto?.isActive === 'boolean' ? dto.isActive : null]);
      return { ok: true };
    });
  }

  async saveBody(council: string, user: string | null, dto: any) {
    const name = String(dto?.name ?? '').trim();
    if (!name) throw new BadRequestException('Give the external body a name.');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto?.id) {
        await c.query(`UPDATE property.complaint_external_body SET name=$2, jurisdiction=$3, email=$4, website=$5, is_active=$6 WHERE id=$1`,
          [dto.id, name, dto.jurisdiction ?? null, dto.email ?? null, dto.website ?? null, dto.isActive !== false]);
        return { id: dto.id };
      }
      return { id: (await c.query(`INSERT INTO property.complaint_external_body (name, jurisdiction, email, website) VALUES ($1,$2,$3,$4) RETURNING id`,
        [name, dto.jurisdiction ?? null, dto.email ?? null, dto.website ?? null])).rows[0].id };
    });
  }

  async saveSettings(council: string, user: string | null, dto: any) {
    const amt = (v: any) => (v === undefined || v === null || v === '' ? null : (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : (() => { throw new BadRequestException('A timeframe is a number of zero or more.'); })()));
    const unit = (v: any) => (v === undefined || v === null || v === '' ? null : (UNITS.includes(String(v)) ? String(v) : (() => { throw new BadRequestException('Choose business hours, business days, calendar hours or calendar days.'); })()));
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `UPDATE property.complaint_settings SET
            calendar_id=CASE WHEN $1 THEN $2::uuid ELSE calendar_id END,
            ack_amount=COALESCE($3, ack_amount), ack_unit=COALESCE($4, ack_unit),
            resolve_amount=COALESCE($5, resolve_amount), resolve_unit=COALESCE($6, resolve_unit),
            review_amount=COALESCE($7, review_amount), review_unit=COALESCE($8, review_unit),
            auto_acknowledge=COALESCE($9, auto_acknowledge), breach_emails=COALESCE($10, breach_emails),
            updated_at=now(), updated_by=$11 WHERE id=1`,
        [dto?.calendarId !== undefined, uuidOrNull(dto?.calendarId), amt(dto?.ackAmount), unit(dto?.ackUnit), amt(dto?.resolveAmount), unit(dto?.resolveUnit),
         amt(dto?.reviewAmount), unit(dto?.reviewUnit), typeof dto?.autoAcknowledge === 'boolean' ? dto.autoAcknowledge : null,
         dto?.breachEmails !== undefined ? emails(dto.breachEmails) : null, user]);
      return { ok: true };
    });
  }

  /** Staff who can be chosen as the handling officer, the staff member a
   *  complaint is about, or a named manager. Names only. */
  async staff(council: string) {
    return this.tenant.query(council,
      `SELECT id, COALESCE(display_name, username) AS name FROM platform.app_user
        WHERE is_active AND NOT COALESCE(is_service_account, false) ORDER BY 2 LIMIT 2000`);
  }

  // ===========================================================================
  //  THE REGISTER
  // ===========================================================================
  private readonly SELECT = `
    c.id, c.reference_number AS reference, c.kind, c.subject, c.description, c.expected_result AS "expectedResult", c.stage, st.name AS "stageName", st.public_name AS "stagePublicName",
    c.category_id AS "categoryId", cat.name AS "categoryName", c.is_restricted AS "isRestricted",
    c.customer_id AS "customerId", cu.full_name AS "customerName", c.property_id AS "propertyId", p.formatted_address AS "propertyAddress",
    c.service_request_id AS "serviceRequestId", sr.reference_number AS "serviceRequestReference",
    c.staff_user_id AS "staffUserId", COALESCE(c.staff_name, su.display_name) AS "staffName",
    c.org_unit_id AS "orgUnitId", ou.name AS "orgUnitName", c.action_group_id AS "actionGroupId", ag.name AS "actionGroupName",
    c.officer_user_id AS "officerUserId", ou2.display_name AS "officerName",
    c.channel, c.lodged_by AS "lodgedBy", c.received_at AS "receivedAt", c.ack_due_at AS "ackDueAt", c.acknowledged_at AS "acknowledgedAt",
    c.due_at AS "dueAt", c.closed_at AS "closedAt", c.outcome, c.findings, c.remedy, c.root_cause AS "rootCause",
    c.outcome_at AS "outcomeAt", c.outcome_sent_at AS "outcomeSentAt", c.parent_id AS "parentId", pc.reference_number AS "parentReference",
    c.is_review AS "isReview", c.referred_body_id AS "referredBodyId", eb.name AS "referredBodyName", c.referred_at AS "referredAt",
    c.referral_note AS "referralNote", c.contact_name AS "contactName", c.contact_email AS "contactEmail", c.contact_phone AS "contactPhone",
    (c.closed_at IS NULL AND c.due_at IS NOT NULL AND c.due_at < now()) AS overdue,
    (c.acknowledged_at IS NULL AND c.ack_due_at IS NOT NULL AND c.ack_due_at < now()) AS "ackOverdue"`;
  private readonly FROM = `
    FROM property.complaint c
    LEFT JOIN property.complaint_stage st ON st.code = c.stage
    LEFT JOIN property.complaint_category cat ON cat.id = c.category_id
    LEFT JOIN property.customer cu ON cu.id = c.customer_id
    LEFT JOIN property.property p ON p.id = c.property_id
    LEFT JOIN property.service_request sr ON sr.id = c.service_request_id
    LEFT JOIN platform.app_user su ON su.id = c.staff_user_id
    LEFT JOIN platform.app_user ou2 ON ou2.id = c.officer_user_id
    LEFT JOIN property.sr_org_unit ou ON ou.id = c.org_unit_id
    LEFT JOIN property.sr_action_group ag ON ag.id = c.action_group_id
    LEFT JOIN property.complaint pc ON pc.id = c.parent_id
    LEFT JOIN property.complaint_external_body eb ON eb.id = c.referred_body_id`;

  async list(council: string, user: Actor, q: any) {
    const where: string[] = [`c.deleted_at IS NULL`, `property.complaint_can_read(c.id, $1, $2)`];
    const args: any[] = [uuidOrNull(user?.id), this.restricted(user)];
    const add = (sql: string, v: any) => { args.push(v); where.push(sql.replace('?', '$' + args.length)); };
    if (q?.kind && (KINDS as readonly string[]).includes(q.kind)) add('c.kind = ?', q.kind);
    if (q?.stage) add('c.stage = ?', String(q.stage));
    if (uuidOrNull(q?.categoryId)) add('c.category_id = ?', q.categoryId);
    if (uuidOrNull(q?.customerId)) add('c.customer_id = ?', q.customerId);
    if (uuidOrNull(q?.serviceRequestId)) add('c.service_request_id = ?', q.serviceRequestId);
    if (q?.scope === 'open') where.push('c.closed_at IS NULL');
    if (q?.scope === 'overdue') where.push('c.closed_at IS NULL AND c.due_at < now()');
    if (q?.scope === 'mine') add('c.officer_user_id = ?', uuidOrNull(user?.id));
    if (q?.q) add(`(c.reference_number ILIKE ? OR c.subject ILIKE $${args.length} OR cu.full_name ILIKE $${args.length})`, `%${String(q.q).trim()}%`);
    const rows = await this.tenant.query(council,
      `SELECT ${this.SELECT} ${this.FROM} WHERE ${where.join(' AND ')} ORDER BY c.received_at DESC LIMIT 500`, args);
    return { rows, cap: 500 };
  }

  async get(council: string, user: Actor, id: string) {
    if (!uuidOrNull(id)) throw new NotFoundException('Complaint not found');
    const row = (await this.tenant.query<any>(council,
      `SELECT ${this.SELECT} ${this.FROM} WHERE c.id=$1 AND property.complaint_can_read(c.id, $2, $3)`, [id, uuidOrNull(user?.id), this.restricted(user)]))[0];
    if (!row) throw new NotFoundException('Complaint not found');
    const [notes, actions, history, reviews, access, events] = await Promise.all([
      this.tenant.query(council, `SELECT id, body, is_internal AS "isInternal", author_kind AS "authorKind", author_name AS "authorName", created_at AS "createdAt"
                                     FROM property.complaint_note WHERE complaint_id=$1 ORDER BY created_at`, [id]),
      this.tenant.query(council, `SELECT a.id, a.description, a.owner_user_id AS "ownerUserId", COALESCE(a.owner_name, u.display_name) AS "ownerName",
                                         a.due_date::text AS "dueDate", a.done_at AS "doneAt"
                                    FROM property.complaint_action a LEFT JOIN platform.app_user u ON u.id=a.owner_user_id
                                   WHERE a.complaint_id=$1 ORDER BY a.due_date NULLS LAST, a.created_at`, [id]),
      this.tenant.query(council, `SELECT h.from_stage AS "fromStage", h.to_stage AS "toStage", h.note, h.changed_at AS "changedAt", u.display_name AS "changedBy"
                                    FROM property.complaint_stage_history h LEFT JOIN platform.app_user u ON u.id=h.changed_by
                                   WHERE h.complaint_id=$1 ORDER BY h.changed_at`, [id]),
      this.tenant.query(council, `SELECT id, reference_number AS reference, stage, outcome, received_at AS "receivedAt", due_at AS "dueAt", closed_at AS "closedAt"
                                    FROM property.complaint WHERE parent_id=$1 AND deleted_at IS NULL ORDER BY received_at`, [id]),
      this.tenant.query(council, `SELECT a.user_id AS "userId", u.display_name AS "name", a.granted_at AS "grantedAt"
                                    FROM property.complaint_access a LEFT JOIN platform.app_user u ON u.id=a.user_id WHERE a.complaint_id=$1`, [id]),
      this.tenant.query(council, `SELECT kind, due_at AS "dueAt", fired_at AS "firedAt" FROM property.complaint_event WHERE complaint_id=$1 ORDER BY fired_at`, [id]),
    ]);
    const communications = await this.tenant.query(council,
      `SELECT id, kind, direction, subject, body, occurred_at AS "occurredAt", attachment_id AS "attachmentId"
         FROM property.communication WHERE entity_code='complaint' AND record_id=$1 ORDER BY occurred_at DESC`, [id]);
    return { ...row, notes, actions, history, reviews, access, events, communications };
  }

  private async targets(c: any, start: string, kind: 'ack' | 'resolve' | 'review') {
    const s = (await c.query(`SELECT * FROM property.complaint_settings WHERE id=1`)).rows[0];
    const cal = s?.calendar_id || null;
    const amount = kind === 'ack' ? s?.ack_amount : kind === 'resolve' ? s?.resolve_amount : s?.review_amount;
    const unit = kind === 'ack' ? s?.ack_unit : kind === 'resolve' ? s?.resolve_unit : s?.review_unit;
    const due = (await c.query(`SELECT property.sla_due($1::timestamptz, $2, $3, COALESCE($4::uuid, property.sla_default_calendar())) AS d`, [start, amount, unit, cal])).rows[0].d;
    return { due, calendarId: cal, auto: s?.auto_acknowledge !== false };
  }

  /** Lodge a complaint, compliment or suggestion. `by` says who and how. */
  async create(council: string, actor: Actor | null, dto: any, by: { lodgedBy: 'customer' | 'staff'; channel?: string; customerId?: string | null }) {
    const kind = (KINDS as readonly string[]).includes(dto?.kind) ? dto.kind : 'complaint';
    const subject = String(dto?.subject ?? '').trim().slice(0, 200);
    const description = String(dto?.description ?? '').trim().slice(0, 8000);
    /* "What is your expected result?" (9 November testing list): what the
       person wants to come of it, asked on a complaint, a compliment and a
       suggestion alike, kept in its own column so an officer reads it apart
       from the story. Migration 0464. */
    const expectedResult = String(dto?.expectedResult ?? '').trim().slice(0, 2000) || null;
    if (!subject && !description) throw new BadRequestException('Tell us what it is about.');
    const channel = CHANNELS.includes(String(by.channel || dto?.channel)) ? String(by.channel || dto.channel) : (by.lodgedBy === 'customer' ? 'app' : 'staff');
    const customerId = by.lodgedBy === 'customer' ? by.customerId : uuidOrNull(dto?.customerId);
    const out = await this.tenant.withUser(council, actor?.id ?? null, async (c) => {
      const cat = uuidOrNull(dto?.categoryId)
        ? (await c.query(`SELECT * FROM property.complaint_category WHERE id=$1 AND is_active`, [dto.categoryId])).rows[0] : null;
      if (dto?.categoryId && !cat) throw new BadRequestException('That category is not available.');
      if (cat && by.lodgedBy === 'customer' && !cat.is_public) throw new BadRequestException('That category is not available.');
      if (cat && !(cat.applies_to || []).includes(kind)) throw new BadRequestException(`That category is not used for a ${kind}.`);
      const isRestricted = cat?.is_restricted === true || (by.lodgedBy === 'staff' && dto?.isRestricted === true);
      const ref = (await c.query(`SELECT meta.next_sequence_value('COMPLAINT_REFERENCE') AS n`)).rows[0].n;
      const now = new Date().toISOString();
      const ack = await this.targets(c, now, 'ack');
      const resolve = kind === 'compliment' ? { due: null } : await this.targets(c, now, 'resolve');
      /* A property, a request and a staff member only from the officer side.
         A resident's own property link would be theirs to give, but which
         property they mean is for the officer to confirm. */
      let propertyId: string | null = null, srId: string | null = null;
      if (by.lodgedBy === 'staff') {
        propertyId = uuidOrNull(dto?.propertyId);
        srId = uuidOrNull(dto?.serviceRequestId);
      } else if (uuidOrNull(dto?.serviceRequestId)) {
        // A resident may say which of THEIR OWN requests it is about, and only that.
        srId = (await c.query(`SELECT id FROM property.service_request WHERE id=$1 AND customer_id=$2 AND deleted_at IS NULL`, [dto.serviceRequestId, customerId])).rows[0]?.id || null;
      }
      const r = await c.query(
        `INSERT INTO property.complaint (reference_number, kind, category_id, subject, description, customer_id, property_id, service_request_id,
            staff_user_id, staff_name, org_unit_id, action_group_id, officer_user_id, stage, channel, lodged_by, is_restricted, received_at,
            ack_due_at, due_at, calendar_id, contact_name, contact_email, contact_phone, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'received',$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$24) RETURNING id`,
        [ref, kind, cat?.id || null, subject || description.slice(0, 80), description || null, customerId || null, propertyId, srId,
         by.lodgedBy === 'staff' ? uuidOrNull(dto?.staffUserId) : null, by.lodgedBy === 'staff' ? (dto?.staffName ? String(dto.staffName).slice(0, 120) : null) : null,
         (by.lodgedBy === 'staff' ? uuidOrNull(dto?.orgUnitId) : null) || cat?.org_unit_id || null,
         (by.lodgedBy === 'staff' ? uuidOrNull(dto?.actionGroupId) : null) || cat?.action_group_id || null,
         by.lodgedBy === 'staff' ? uuidOrNull(dto?.officerUserId) : null,
         channel, by.lodgedBy, isRestricted, now, ack.due, resolve.due, ack.calendarId,
         dto?.contactName ? String(dto.contactName).slice(0, 120) : null, dto?.contactEmail ? String(dto.contactEmail).slice(0, 200) : null,
         dto?.contactPhone ? String(dto.contactPhone).slice(0, 40) : null, actor?.id ?? null]);
      const id = r.rows[0].id;
      if (expectedResult) await c.query(`UPDATE property.complaint SET expected_result=$2 WHERE id=$1`, [id, expectedResult]);
      await c.query(`INSERT INTO property.complaint_stage_history (complaint_id, from_stage, to_stage, note, changed_by) VALUES ($1,NULL,'received',$2,$3)`,
        [id, by.lodgedBy === 'customer' ? `Lodged by the customer (${channel})` : `Lodged by staff (${channel})`, actor?.id ?? null]);
      return { id, reference: ref, auto: ack.auto };
    });
    let acknowledged = false;
    if (out.auto) {
      acknowledged = await this.acknowledge(council, actor, out.id, { automatic: true }).then(() => true).catch((e) => {
        this.log.warn(`Automatic acknowledgement of ${out.reference} failed: ${e?.message || e}`); return false;
      });
    }
    return { id: out.id, reference: out.reference, acknowledged };
  }

  /** Acknowledge: moves to Acknowledged and tells the customer. */
  async acknowledge(council: string, actor: Actor | null, id: string, opts: { automatic?: boolean } = {}) {
    const row = await this.tenant.withUser(council, actor?.id ?? null, async (c) => {
      const cur = (await c.query(`SELECT * FROM property.complaint WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`, [id])).rows[0];
      if (!cur) throw new NotFoundException('Complaint not found');
      if (cur.acknowledged_at) return null;
      await c.query(`UPDATE property.complaint SET acknowledged_at=now(), stage=CASE WHEN stage='received' THEN 'acknowledged' ELSE stage END, updated_at=now(), updated_by=$2 WHERE id=$1`, [id, actor?.id ?? null]);
      if (cur.stage === 'received') {
        await c.query(`INSERT INTO property.complaint_stage_history (complaint_id, from_stage, to_stage, note, changed_by) VALUES ($1,'received','acknowledged',$2,$3)`,
          [id, opts.automatic ? 'Acknowledged automatically' : 'Acknowledged', actor?.id ?? null]);
      }
      return cur;
    });
    if (!row) return { ok: true, already: true };
    await this.tellCustomer(council, row, 'complaint.acknowledged',
      `${row.reference_number}: we have your ${KIND_LABEL[row.kind].toLowerCase()}`,
      row.kind === 'compliment'
        ? 'Thank you for taking the time to tell us. We will pass it on.'
        : `We have received your ${KIND_LABEL[row.kind].toLowerCase()} and will look into it. Your reference is ${row.reference_number}.`);
    return { ok: true };
  }

  private async tellCustomer(council: string, row: any, eventKey: string, title: string, body: string) {
    if (!row.customer_id) return;
    try {
      const due = row.due_at ? new Date(row.due_at).toLocaleDateString('en-AU', { timeZone: 'Australia/Sydney', day: 'numeric', month: 'long', year: 'numeric' }) : '';
      await this.notifications.notifyCustomer(council, {
        customerId: row.customer_id, categoryCode: 'service_updates', topicCode: null as any,
        title, body, linkScreen: 'ComplaintDetail', linkParams: { id: row.id, reference: row.reference_number },
        moduleCode: 'complaint', sourceRecordId: row.id, eventKey,
        merge: { reference: row.reference_number, kind: KIND_LABEL[row.kind], subject: row.subject, dueDate: due, message: body },
      });
    } catch (e: any) { this.log.warn(`Could not tell the customer about ${row.reference_number}: ${e?.message || e}`); }
  }

  private async load(c: any, user: Actor, id: string) {
    const ok = (await c.query(`SELECT property.complaint_can_read($1, $2, $3) AS ok`, [id, uuidOrNull(user?.id), this.restricted(user)])).rows[0]?.ok;
    if (!ok) throw new NotFoundException('Complaint not found');
    return (await c.query(`SELECT * FROM property.complaint WHERE id=$1 FOR UPDATE`, [id])).rows[0];
  }

  async update(council: string, user: Actor, id: string, dto: any) {
    return this.tenant.withUser(council, user.id, async (c) => {
      const cur = await this.load(c, user, id);
      const sets: string[] = []; const args: any[] = [id];
      const put = (col: string, v: any) => { args.push(v); sets.push(`${col}=$${args.length}`); };
      if (dto.subject !== undefined) put('subject', String(dto.subject).trim().slice(0, 200) || cur.subject);
      if (dto.description !== undefined) put('description', dto.description ? String(dto.description).slice(0, 8000) : null);
      if (dto.expectedResult !== undefined) put('expected_result', dto.expectedResult ? String(dto.expectedResult).slice(0, 2000) : null);
      if (dto.categoryId !== undefined) {
        const cat = uuidOrNull(dto.categoryId) ? (await c.query(`SELECT * FROM property.complaint_category WHERE id=$1`, [dto.categoryId])).rows[0] : null;
        put('category_id', cat?.id || null);
        if (cat?.is_restricted) put('is_restricted', true);
      }
      if (dto.isRestricted !== undefined) {
        if (!this.restricted(user) && dto.isRestricted === false && cur.is_restricted) {
          throw new ForbiddenException('Only a Complaints Officer can lift the restriction on a complaint.');
        }
        put('is_restricted', dto.isRestricted === true);
      }
      for (const [k, col] of [['customerId', 'customer_id'], ['propertyId', 'property_id'], ['serviceRequestId', 'service_request_id'],
        ['staffUserId', 'staff_user_id'], ['orgUnitId', 'org_unit_id'], ['actionGroupId', 'action_group_id'], ['officerUserId', 'officer_user_id']] as const) {
        if (dto[k] !== undefined) put(col, uuidOrNull(dto[k]));
      }
      if (dto.staffName !== undefined) put('staff_name', dto.staffName ? String(dto.staffName).slice(0, 120) : null);
      if (!sets.length) return { ok: true };
      args.push(user.id); sets.push(`updated_by=$${args.length}`, 'updated_at=now()');
      await c.query(`UPDATE property.complaint SET ${sets.join(', ')} WHERE id=$1`, args);
      return { ok: true };
    });
  }

  async changeStage(council: string, user: Actor, id: string, dto: any) {
    const to = String(dto?.stage || '');
    let tell: any = null;
    const res = await this.tenant.withUser(council, user.id, async (c) => {
      const cur = await this.load(c, user, id);
      const st = (await c.query(`SELECT * FROM property.complaint_stage WHERE code=$1`, [to])).rows[0];
      if (!st) throw new BadRequestException('Unknown stage.');
      if (!st.is_active) throw new BadRequestException(`${st.name} is switched off for this council.`);
      if (cur.stage === to) return { ok: true };
      if (cur.closed_at && to !== 'closed') throw new BadRequestException('This complaint is closed. Start an internal review instead of reopening it.');
      if (to === 'outcome' && !cur.outcome) throw new BadRequestException('Record the outcome and findings first.');
      if (to === 'referred') throw new BadRequestException('Use Refer to an external body, which records who it went to.');
      if (to === 'internal_review') throw new BadRequestException('Use Start an internal review, which opens the review with its own timeframe.');
      if (to === 'closed' && cur.kind === 'complaint' && !cur.outcome) throw new BadRequestException('A complaint cannot be closed without an outcome.');
      await c.query(
        `UPDATE property.complaint SET stage=$2,
            acknowledged_at=CASE WHEN $2 <> 'received' THEN COALESCE(acknowledged_at, now()) ELSE acknowledged_at END,
            closed_at=CASE WHEN $2='closed' THEN now() ELSE closed_at END, updated_at=now(), updated_by=$3 WHERE id=$1`, [id, to, user.id]);
      await c.query(`INSERT INTO property.complaint_stage_history (complaint_id, from_stage, to_stage, note, changed_by) VALUES ($1,$2,$3,$4,$5)`,
        [id, cur.stage, to, dto?.note ? String(dto.note).slice(0, 2000) : null, user.id]);
      tell = { ...cur, stage: to, stageName: st.public_name };
      return { ok: true };
    });
    if (tell && dto?.notifyCustomer !== false) {
      await this.tellCustomer(council, tell, 'complaint.updated', `${tell.reference_number}: ${tell.stageName}`,
        dto?.publicNote ? String(dto.publicNote).slice(0, 1000) : `Your ${KIND_LABEL[tell.kind].toLowerCase()} is now: ${tell.stageName}.`);
    }
    return res;
  }

  async recordOutcome(council: string, user: Actor, id: string, dto: any) {
    const outcome = String(dto?.outcome || '');
    if (!OUTCOMES.includes(outcome)) throw new BadRequestException('Choose an outcome.');
    const findings = String(dto?.findings ?? '').trim();
    let sendRow: any = null;
    await this.tenant.withUser(council, user.id, async (c) => {
      const cur = await this.load(c, user, id);
      if (cur.kind === 'complaint' && !findings) throw new BadRequestException('Write the findings: what was looked at and what was found.');
      await c.query(
        `UPDATE property.complaint SET outcome=$2, findings=$3, remedy=$4, root_cause=$5, outcome_at=now(),
            stage=CASE WHEN stage IN ('received','acknowledged','investigation') THEN 'outcome' ELSE stage END,
            acknowledged_at=COALESCE(acknowledged_at, now()), updated_at=now(), updated_by=$6 WHERE id=$1`,
        [id, outcome, findings || null, dto?.remedy ? String(dto.remedy).slice(0, 4000) : null, dto?.rootCause ? String(dto.rootCause).slice(0, 2000) : null, user.id]);
      if (['received', 'acknowledged', 'investigation'].includes(cur.stage)) {
        await c.query(`INSERT INTO property.complaint_stage_history (complaint_id, from_stage, to_stage, note, changed_by) VALUES ($1,$2,'outcome',$3,$4)`,
          [id, cur.stage, `Outcome: ${OUTCOME_LABEL[outcome]}`, user.id]);
      }
      if (dto?.sendToCustomer === true) sendRow = (await c.query(`SELECT * FROM property.complaint WHERE id=$1`, [id])).rows[0];
    });
    if (sendRow) await this.sendOutcome(council, user, id);
    return { ok: true };
  }

  async sendOutcome(council: string, user: Actor, id: string) {
    const row = await this.tenant.withUser(council, user.id, async (c) => {
      const cur = await this.load(c, user, id);
      if (!cur.outcome) throw new BadRequestException('There is no outcome to send yet.');
      await c.query(`UPDATE property.complaint SET outcome_sent_at=now(), updated_at=now(), updated_by=$2 WHERE id=$1`, [id, user.id]);
      return cur;
    });
    const body = `Outcome: ${OUTCOME_LABEL[row.outcome]}.` + (row.remedy ? ` ${row.remedy}` : '')
      + (row.kind === 'complaint' ? ' If you are not satisfied, you can ask the council for an internal review.' : '');
    await this.tellCustomer(council, row, 'complaint.outcome', `${row.reference_number}: outcome`, body);
    return { ok: true };
  }

  async addNote(council: string, user: Actor, id: string, dto: any) {
    const body = String(dto?.body ?? '').trim();
    if (!body) throw new BadRequestException('Write the note.');
    const isInternal = dto?.isInternal !== false;
    const row = await this.tenant.withUser(council, user.id, async (c) => {
      const cur = await this.load(c, user, id);
      await c.query(`INSERT INTO property.complaint_note (complaint_id, body, is_internal, author_kind, author_user_id, author_name) VALUES ($1,$2,$3,'staff',$4,$5)`,
        [id, body.slice(0, 8000), isInternal, user.id, user.displayName || user.username || null]);
      return cur;
    });
    if (!isInternal) await this.tellCustomer(council, row, 'complaint.updated', `${row.reference_number}: a message from the council`, body.slice(0, 1000));
    return { ok: true };
  }

  async saveAction(council: string, user: Actor, id: string, dto: any) {
    const description = String(dto?.description ?? '').trim();
    return this.tenant.withUser(council, user.id, async (c) => {
      await this.load(c, user, id);
      if (dto?.actionId) {
        const r = await c.query(
          `UPDATE property.complaint_action SET description=COALESCE(NULLIF($3,''), description), owner_user_id=$4, owner_name=$5, due_date=$6,
                  done_at=CASE WHEN $7::boolean THEN COALESCE(done_at, now()) ELSE NULL END, updated_at=now()
            WHERE id=$2 AND complaint_id=$1 RETURNING id`,
          [id, dto.actionId, description, uuidOrNull(dto.ownerUserId), dto.ownerName ?? null, dto.dueDate || null, dto.done === true]);
        if (!r.rowCount) throw new NotFoundException('Action not found');
        return { id: dto.actionId };
      }
      if (!description) throw new BadRequestException('Describe the improvement action.');
      return { id: (await c.query(
        `INSERT INTO property.complaint_action (complaint_id, description, owner_user_id, owner_name, due_date, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [id, description.slice(0, 2000), uuidOrNull(dto?.ownerUserId), dto?.ownerName ?? null, dto?.dueDate || null, user.id])).rows[0].id };
    });
  }

  /** An internal review: a linked complaint of its own, with its own timeframe and outcome. */
  async startReview(council: string, user: Actor, id: string, dto: any) {
    return this.tenant.withUser(council, user.id, async (c) => {
      const cur = await this.load(c, user, id);
      const st = (await c.query(`SELECT is_active FROM property.complaint_stage WHERE code='internal_review'`)).rows[0];
      if (!st?.is_active) throw new BadRequestException('Internal review is switched off for this council.');
      if (cur.kind !== 'complaint') throw new BadRequestException('Only a complaint can be reviewed.');
      if (cur.is_review) throw new BadRequestException('This is already a review. Refer it to an external body if it needs to go further.');
      if (!cur.outcome) throw new BadRequestException('A complaint is reviewed after its outcome has been decided.');
      const open = (await c.query(`SELECT 1 FROM property.complaint WHERE parent_id=$1 AND closed_at IS NULL AND deleted_at IS NULL`, [id])).rows[0];
      if (open) throw new BadRequestException('There is already an internal review open for this complaint.');
      const now = new Date().toISOString();
      const t = await this.targets(c, now, 'review');
      const ref = (await c.query(`SELECT meta.next_sequence_value('COMPLAINT_REFERENCE') AS n`)).rows[0].n;
      const reason = String(dto?.reason ?? '').trim();
      const r = await c.query(
        `INSERT INTO property.complaint (reference_number, kind, category_id, subject, description, customer_id, property_id, service_request_id,
            staff_user_id, staff_name, org_unit_id, action_group_id, officer_user_id, stage, channel, lodged_by, is_restricted, received_at,
            acknowledged_at, due_at, calendar_id, parent_id, is_review, created_by, updated_by)
         SELECT $2, 'complaint', category_id, 'Internal review: ' || subject, $3, customer_id, property_id, service_request_id,
                staff_user_id, staff_name, org_unit_id, action_group_id, $4, 'internal_review', 'staff', 'staff', is_restricted, $5,
                $5, $6, calendar_id, id, true, $7, $7
           FROM property.complaint WHERE id=$1 RETURNING id`,
        [id, ref, reason || null, uuidOrNull(dto?.reviewerUserId), now, t.due, user.id]);
      const rid = r.rows[0].id;
      await c.query(`INSERT INTO property.complaint_access (complaint_id, user_id, granted_by) SELECT $2, user_id, $3 FROM property.complaint_access WHERE complaint_id=$1 ON CONFLICT DO NOTHING`, [id, rid, user.id]);
      await c.query(`INSERT INTO property.complaint_stage_history (complaint_id, from_stage, to_stage, note, changed_by) VALUES ($1,NULL,'internal_review',$2,$3)`,
        [rid, `Internal review of ${cur.reference_number}${reason ? ': ' + reason.slice(0, 500) : ''}`, user.id]);
      await c.query(`UPDATE property.complaint SET stage='internal_review', closed_at=NULL, updated_at=now(), updated_by=$2 WHERE id=$1`, [id, user.id]);
      await c.query(`INSERT INTO property.complaint_stage_history (complaint_id, from_stage, to_stage, note, changed_by) VALUES ($1,$2,'internal_review',$3,$4)`,
        [id, cur.stage, `Internal review opened as ${ref}`, user.id]);
      return { id: rid, reference: ref, dueAt: t.due };
    });
  }

  async refer(council: string, user: Actor, id: string, dto: any) {
    return this.tenant.withUser(council, user.id, async (c) => {
      const cur = await this.load(c, user, id);
      const st = (await c.query(`SELECT is_active FROM property.complaint_stage WHERE code='referred'`)).rows[0];
      if (!st?.is_active) throw new BadRequestException('Referral to an external body is switched off for this council.');
      const body = uuidOrNull(dto?.bodyId) ? (await c.query(`SELECT * FROM property.complaint_external_body WHERE id=$1 AND is_active`, [dto.bodyId])).rows[0] : null;
      if (!body) throw new BadRequestException('Choose the external body it was referred to.');
      await c.query(`UPDATE property.complaint SET stage='referred', referred_body_id=$2, referred_at=now(), referral_note=$3, updated_at=now(), updated_by=$4 WHERE id=$1`,
        [id, body.id, dto?.note ? String(dto.note).slice(0, 2000) : null, user.id]);
      await c.query(`INSERT INTO property.complaint_stage_history (complaint_id, from_stage, to_stage, note, changed_by) VALUES ($1,$2,'referred',$3,$4)`,
        [id, cur.stage, `Referred to ${body.name}`, user.id]);
      return { ok: true };
    });
  }

  async grantAccess(council: string, user: Actor, id: string, userId: string, grant: boolean) {
    if (!uuidOrNull(userId)) throw new BadRequestException('Choose a user.');
    return this.tenant.withUser(council, user.id, async (c) => {
      await this.load(c, user, id);
      if (grant) await c.query(`INSERT INTO property.complaint_access (complaint_id, user_id, granted_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [id, userId, user.id]);
      else await c.query(`DELETE FROM property.complaint_access WHERE complaint_id=$1 AND user_id=$2`, [id, userId]);
      return { ok: true };
    });
  }

  async canRead(council: string, user: Actor, id: string): Promise<boolean> {
    if (!uuidOrNull(id)) return false;
    return (await this.tenant.query<any>(council, `SELECT property.complaint_can_read($1,$2,$3) AS ok`, [id, uuidOrNull(user?.id), this.restricted(user)]))[0]?.ok === true;
  }

  // ===========================================================================
  //  THE SWEEP: each breach once
  // ===========================================================================
  async sweep(council: string) {
    const s = (await this.tenant.query<any>(council, `SELECT breach_emails FROM property.complaint_settings WHERE id=1`))[0];
    let n = 0;
    for (const [kind, due, cond] of [
      ['ack_breach', 'c.ack_due_at', 'c.acknowledged_at IS NULL'],
      ['resolve_breach', 'c.due_at', 'c.closed_at IS NULL AND c.outcome_at IS NULL'],
    ] as const) {
      const rows = await this.tenant.query<any>(council,
        `SELECT c.id, c.reference_number AS reference, c.kind, c.subject, ${due}::text AS due, c.is_restricted AS "isRestricted", u.email AS "officerEmail"
           FROM property.complaint c LEFT JOIN platform.app_user u ON u.id = c.officer_user_id
          WHERE c.deleted_at IS NULL AND ${cond} AND ${due} IS NOT NULL AND ${due} <= now()
            AND NOT EXISTS (SELECT 1 FROM property.complaint_event e WHERE e.complaint_id=c.id AND e.kind=$1 AND e.due_at=${due})
          LIMIT 500`, [kind]);
      for (const r of rows) {
        const to = emails([...(s?.breach_emails || []), r.officerEmail]);
        const ins = await this.tenant.query<any>(council,
          `INSERT INTO property.complaint_event (complaint_id, kind, due_at, recipients) VALUES ($1,$2,$3,$4)
           ON CONFLICT (complaint_id, kind, due_at) DO NOTHING RETURNING id`, [r.id, kind, r.due, to]);
        if (!ins.length) continue;
        n++;
        const what = kind === 'ack_breach' ? 'has not been acknowledged in time' : 'is past its resolution timeframe';
        /* A restricted complaint's email names only the reference, so a
           mailbox shared with people outside the restriction learns nothing. */
        const subject = `${r.reference} ${what}`;
        const html = `<p>${esc(KIND_LABEL[r.kind])} <b>${esc(r.reference)}</b> ${esc(what)}.</p>`
          + (r.isRestricted ? '' : `<p>${esc(r.subject)}</p>`)
          + `<p>Open Complaints and Feedback to deal with it.</p>`;
        for (const addr of to) {
          await this.email.sendQueued(council, { to: addr, subject, html }, { logComms: false, dedupeKey: `complaint:${r.id}:${kind}:${r.due}:${addr}` })
            .catch((e) => this.log.warn(`Breach email for ${r.reference} not queued: ${e?.message || e}`));
        }
      }
    }
    return { breaches: n };
  }

  // ===========================================================================
  //  REPORT AND DASHBOARD
  // ===========================================================================
  async report(council: string, user: Actor, q: any) {
    const from = /^\d{4}-\d{2}-\d{2}$/.test(String(q?.from || '')) ? q.from : null;
    const to = /^\d{4}-\d{2}-\d{2}$/.test(String(q?.to || '')) ? q.to : null;
    /* Restricted complaints are COUNTED for everybody (the numbers are not
       personal), but only listed for those who may read them. */
    const scope = `c.deleted_at IS NULL
      AND ($1::date IS NULL OR c.received_at >= ($1::date::timestamp AT TIME ZONE property.council_timezone()))
      AND ($2::date IS NULL OR c.received_at <  (($2::date + 1)::timestamp AT TIME ZONE property.council_timezone()))`;
    const args = [from, to];
    const totals = (await this.tenant.query<any>(council,
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE kind='complaint' AND NOT is_review)::int AS complaints,
              count(*) FILTER (WHERE kind='compliment')::int AS compliments,
              count(*) FILTER (WHERE kind='suggestion')::int AS suggestions,
              count(*) FILTER (WHERE closed_at IS NULL)::int AS open,
              count(*) FILTER (WHERE closed_at IS NULL AND due_at < now())::int AS overdue,
              count(*) FILTER (WHERE ack_due_at IS NOT NULL AND acknowledged_at IS NOT NULL AND acknowledged_at <= ack_due_at)::int AS "ackOnTime",
              count(*) FILTER (WHERE ack_due_at IS NOT NULL AND (acknowledged_at > ack_due_at OR (acknowledged_at IS NULL AND ack_due_at < now())))::int AS "ackLate",
              count(*) FILTER (WHERE due_at IS NOT NULL AND outcome_at IS NOT NULL AND outcome_at <= due_at)::int AS "resolvedOnTime",
              count(*) FILTER (WHERE due_at IS NOT NULL AND (outcome_at > due_at OR (outcome_at IS NULL AND due_at < now())))::int AS "resolvedLate",
              count(*) FILTER (WHERE is_review)::int AS "internalReviews",
              count(*) FILTER (WHERE referred_body_id IS NOT NULL)::int AS "externalReferrals"
         FROM property.complaint c WHERE ${scope}`, args))[0];
    const group = (key: string, label: string) => this.tenant.query<any>(council,
      `SELECT ${label} AS name, count(*)::int AS count,
              count(*) FILTER (WHERE c.kind='complaint')::int AS complaints, count(*) FILTER (WHERE c.kind='compliment')::int AS compliments,
              count(*) FILTER (WHERE c.kind='suggestion')::int AS suggestions,
              count(*) FILTER (WHERE c.due_at IS NOT NULL AND c.outcome_at IS NOT NULL AND c.outcome_at <= c.due_at)::int AS "onTime",
              count(*) FILTER (WHERE c.due_at IS NOT NULL AND (c.outcome_at > c.due_at OR (c.outcome_at IS NULL AND c.due_at < now())))::int AS late
         FROM property.complaint c
         LEFT JOIN property.complaint_category cat ON cat.id = c.category_id
         LEFT JOIN property.sr_org_unit ou ON ou.id = c.org_unit_id
         LEFT JOIN property.complaint_external_body eb ON eb.id = c.referred_body_id
        WHERE ${scope} ${key === 'body' ? 'AND c.referred_body_id IS NOT NULL' : ''} GROUP BY 1 ORDER BY 2 DESC, 1`, args);
    const [byKind, byCategory, byServiceArea, byReferral] = await Promise.all([
      group('kind', `c.kind`), group('category', `COALESCE(cat.name, 'No category')`), group('area', `COALESCE(ou.name, 'No service area')`), group('body', `eb.name`),
    ]);
    const byOutcome = await this.tenant.query<any>(council,
      `SELECT c.outcome AS code, count(*)::int AS count FROM property.complaint c WHERE ${scope} AND c.outcome IS NOT NULL GROUP BY 1 ORDER BY 2 DESC`, args);
    const actions = (await this.tenant.query<any>(council,
      `SELECT count(*)::int AS total, count(*) FILTER (WHERE a.done_at IS NOT NULL)::int AS done,
              count(*) FILTER (WHERE a.done_at IS NULL AND a.due_date < current_date)::int AS overdue
         FROM property.complaint_action a JOIN property.complaint c ON c.id = a.complaint_id WHERE ${scope}`, args))[0];
    const pct = (a: number, b: number) => (a + b ? Math.round((1000 * a) / (a + b)) / 10 : null);
    return {
      from, to,
      totals: { ...totals, ackOnTimePercent: pct(totals.ackOnTime, totals.ackLate), resolvedOnTimePercent: pct(totals.resolvedOnTime, totals.resolvedLate) },
      byKind: byKind.map((r) => ({ ...r, label: KIND_LABEL[r.name] || r.name })), byCategory, byServiceArea, byReferral,
      byOutcome: byOutcome.map((r) => ({ ...r, name: OUTCOME_LABEL[r.code] || r.code })), actions,
    };
  }

  // ===========================================================================
  //  THE RESIDENT SIDE. Every method takes the signed-in customer id.
  // ===========================================================================
  async publicCategories(council: string, kind?: string) {
    return this.tenant.query(council,
      `SELECT id, name, description, applies_to AS "appliesTo" FROM property.complaint_category
        WHERE is_active AND is_public AND ($1::text IS NULL OR $1 = ANY(applies_to)) ORDER BY sort_order, name`,
      [kind && (KINDS as readonly string[]).includes(kind) ? kind : null]);
  }

  private readonly PUBLIC_SELECT = `
    c.id, c.reference_number AS reference, c.kind, c.subject, c.description, c.expected_result AS "expectedResult", c.stage, st.public_name AS "stageName",
    cat.name AS "categoryName", c.received_at AS "receivedAt", c.acknowledged_at AS "acknowledgedAt", c.due_at AS "dueAt", c.closed_at AS "closedAt",
    c.is_review AS "isReview", sr.reference_number AS "serviceRequestReference",
    CASE WHEN c.outcome_sent_at IS NOT NULL THEN c.outcome END AS outcome,
    CASE WHEN c.outcome_sent_at IS NOT NULL THEN c.remedy END AS remedy,
    CASE WHEN c.outcome_sent_at IS NOT NULL THEN c.findings END AS findings,
    c.outcome_sent_at AS "outcomeSentAt"`;

  async portalList(council: string, customerId: string) {
    const rows = await this.tenant.query<any>(council,
      `SELECT ${this.PUBLIC_SELECT}
         FROM property.complaint c LEFT JOIN property.complaint_stage st ON st.code=c.stage
         LEFT JOIN property.complaint_category cat ON cat.id=c.category_id
         LEFT JOIN property.service_request sr ON sr.id=c.service_request_id AND sr.customer_id=c.customer_id
        WHERE c.customer_id=$1 AND c.deleted_at IS NULL ORDER BY c.received_at DESC LIMIT 200`, [customerId]);
    return rows.map((r) => ({ ...r, kindLabel: KIND_LABEL[r.kind], outcomeLabel: r.outcome ? OUTCOME_LABEL[r.outcome] : null }));
  }

  async portalGet(council: string, customerId: string, id: string) {
    if (!uuidOrNull(id)) throw new NotFoundException('Not found');
    const row = (await this.tenant.query<any>(council,
      `SELECT ${this.PUBLIC_SELECT}
         FROM property.complaint c LEFT JOIN property.complaint_stage st ON st.code=c.stage
         LEFT JOIN property.complaint_category cat ON cat.id=c.category_id
         LEFT JOIN property.service_request sr ON sr.id=c.service_request_id AND sr.customer_id=c.customer_id
        WHERE c.id=$1 AND c.customer_id=$2 AND c.deleted_at IS NULL`, [id, customerId]))[0];
    if (!row) throw new NotFoundException('Not found');
    /* Shared notes only, and the council's own words: never the name of the
       officer who wrote one. */
    const notes = await this.tenant.query(council,
      `SELECT id, body, CASE WHEN author_kind='customer' THEN 'You' ELSE 'Council' END AS author, created_at AS "createdAt"
         FROM property.complaint_note WHERE complaint_id=$1 AND is_internal=false ORDER BY created_at`, [id]);
    const history = await this.tenant.query(council,
      `SELECT st.public_name AS stage, h.changed_at AS "changedAt"
         FROM property.complaint_stage_history h JOIN property.complaint_stage st ON st.code=h.to_stage
        WHERE h.complaint_id=$1 ORDER BY h.changed_at`, [id]);
    return { ...row, kindLabel: KIND_LABEL[row.kind], outcomeLabel: row.outcome ? OUTCOME_LABEL[row.outcome] : null, notes, history };
  }

  async portalAddInfo(council: string, customerId: string, id: string, dto: any) {
    const body = String(dto?.body ?? '').trim();
    if (!body) throw new BadRequestException('Write what you would like to add.');
    const row = (await this.tenant.query<any>(council,
      `SELECT c.id, c.closed_at, c.officer_user_id, c.reference_number, u.email AS "officerEmail"
         FROM property.complaint c LEFT JOIN platform.app_user u ON u.id=c.officer_user_id
        WHERE c.id=$1 AND c.customer_id=$2 AND c.deleted_at IS NULL`, [id, customerId]))[0];
    if (!row) throw new NotFoundException('Not found');
    if (row.closed_at) throw new BadRequestException('This has been closed. If you are not satisfied with the outcome, you can ask for a review.');
    await this.tenant.withUser(council, null, (c) => c.query(
      `INSERT INTO property.complaint_note (complaint_id, body, is_internal, author_kind, author_name) VALUES ($1,$2,false,'customer','Customer')`,
      [id, body.slice(0, 8000)]));
    if (row.officerEmail) {
      await this.email.sendQueued(council, { to: row.officerEmail, subject: `${row.reference_number}: the customer added information`,
        html: `<p>The customer added information to <b>${esc(row.reference_number)}</b>. Open Complaints and Feedback to read it.</p>` }, { logComms: false })
        .catch(() => undefined);
    }
    return { ok: true };
  }
}
