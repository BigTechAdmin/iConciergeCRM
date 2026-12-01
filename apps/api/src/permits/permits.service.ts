import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { hostedFrom } from '../payments/hosted';
import { TenantService } from '../database/tenant.service';
import { FinanceService } from '../finance/finance.service';
import { NotificationsService } from '../notifications/notifications.service';
/* A permit is refused, cancelled, issued or expires exactly as an application is
 * determined, so it is sentenced by outcome through the same engine — the facts
 * are published (disposal/outcome-facts.ts) and no rules ship, because FA450
 * does not class permits by outcome the way it classes development applications
 * and inventing a rule set would be putting words into a records manager's
 * mouth on a screen that decides destructions. */
import { OutcomeSentencingService } from '../disposal/outcome-sentencing.service';
import { RegisterCount } from '../common/register-cap';
import { GatewayService } from '../payments/gateway.service';
/* For refunding a permit payment. The refund itself (the reversing journal, the
   partial-refund guard, the receipt) is PaymentsService's job and is the same
   code every other module's refund goes through, so a permit refund cannot
   behave differently from a venue one. */
import { PaymentsService } from '../payments/payments.service';

import { round2 } from '../common/money';
/* The row ceiling the permit register applies, named once so the list read and
   the count endpoint beside it cannot drift apart. */
const PERMITS_CAP = 500;


/**
 * WHAT A PERMIT TYPE ASKS FOR, WHEN THE COUNCIL HAS NOT SAID.
 *
 * Migration 0281 put the application form's wording on the permit type itself,
 * and filled it in for the 54 types this product ships. This is the answer for
 * the ones it could not: a type a council invents next year, which no migration
 * has ever seen. Without it a brand new "animals" type would be born asking a
 * resident to describe the works, which is the exact defect that migration
 * exists to delete.
 *
 * Keyed on permit_type.category, because that is the only thing the product
 * genuinely knows about a type it has never seen. The wording is deliberately a
 * step vaguer than the shipped per-type wording: it is a sensible question, not
 * a pretence at knowing which question. An officer opens the type under
 * Permits > Configure permit types and replaces it with the real one, and the
 * editor shows this text as the box's placeholder so they can see what a
 * resident is being asked in the meantime.
 */
export type PermitWording = {
  asksLocation: boolean;
  locationLabel: string; locationHint: string;
  descriptionLabel: string; descriptionHint: string;
  detailsHeading: string;
};
const WORDING_BY_CATEGORY: Record<string, Partial<PermitWording>> = {
  roads:       { locationLabel: 'Where the work will take place', locationHint: 'Street address or the nearest cross street', descriptionLabel: 'What work is being done', descriptionHint: 'The work, and how long it will take', detailsHeading: 'About the works' },
  trade:       { locationLabel: 'Where you will be trading', locationHint: 'The street or public place, and the nearest cross street', descriptionLabel: 'What you are proposing', descriptionHint: 'What you sell or display, and your trading hours', detailsHeading: 'About the trading' },
  health:      { locationLabel: 'Where the premises are', locationHint: 'The address this approval is for', descriptionLabel: 'About the premises', descriptionHint: 'What happens there, and how it is set up', detailsHeading: 'About the premises' },
  environment: { locationLabel: 'Where the work will take place', locationHint: 'The property or place, and the nearest cross street', descriptionLabel: 'What you are proposing', descriptionHint: 'The work, and when you plan to do it', detailsHeading: 'About the work' },
  water:       { locationLabel: 'Where the connection or discharge is', locationHint: 'The property or place it relates to', descriptionLabel: 'What you are proposing', descriptionHint: 'The system, the volumes, and how it is managed', detailsHeading: 'About the system' },
  building:    { locationLabel: 'Where the building work is', locationHint: 'The address this approval is for', descriptionLabel: 'What building work is proposed', descriptionHint: 'The work, the method, and when it will happen', detailsHeading: 'About the work' },
  /* An animal is kept somewhere, and that somewhere is the applicant's own
     address, which the property question already asks for. There is no second
     place to ask about, and asking for one was the reported defect. */
  animals:     { asksLocation: false, descriptionLabel: 'About the animal', descriptionHint: 'The animal, its breed and age, and anything the council should know', detailsHeading: 'About the animal' },
  parks:       { locationLabel: 'Which park or reserve', locationHint: 'The park or reserve, and the part of it you will use', descriptionLabel: 'What you are proposing', descriptionHint: 'What you plan to do there, how many people, and when', detailsHeading: 'About the activity' },
  parking:     { locationLabel: 'Where you need to park', locationHint: 'The street, and the section of it', descriptionLabel: 'Why the permit is needed', descriptionHint: 'The vehicle, and the reason for the permit', detailsHeading: 'About the permit' },
  events:      { locationLabel: 'Where it will be held', locationHint: 'The park, street or public place, and the area you will use', descriptionLabel: 'About the event', descriptionHint: 'What is planned, the times, and how many people you expect', detailsHeading: 'About the event' },
  signage:     { locationLabel: 'Where the sign will go', locationHint: 'The address or public place, and where on it the sign is fixed', descriptionLabel: 'What sign you are proposing', descriptionHint: 'The sign type, its size, and whether it is lit', detailsHeading: 'About the sign' },
  cemetery:    { locationLabel: 'Which cemetery, and which plot', locationHint: 'The cemetery, and the section and plot number if you have it', descriptionLabel: 'What you are applying for', descriptionHint: 'The dates sought, and who is arranging it', detailsHeading: 'About the application' },
};
/* The last resort, for a category nobody has written wording for. Still a
   question a person can answer, and still not about "works". */
const WORDING_FALLBACK: PermitWording = {
  asksLocation: true,
  locationLabel: 'Where the permit applies',
  locationHint: 'The address or place this permit is for',
  descriptionLabel: 'What you are applying for',
  descriptionHint: 'Tell the council what you are proposing, and when',
  detailsHeading: 'About your application',
};

/**
 * The wording a permit type's application form actually uses: the council's own
 * words where they have written them, the category fallback where they have not.
 *
 * Used by BOTH forms — the resident app (through
 * PortalService.permitTypesForResident) and the staff lodgement form (through
 * listTypes, which hands it to PermitsWorkspace) — because an officer taking an
 * application across the counter and a resident lodging it on a phone have to be
 * asked the same question, or the two records do not mean the same thing.
 *
 * asks_location is NULL until somebody decides, and the fallback is then "no
 * free text place question when one of the applicant's own properties is already
 * required, and never for animals". The two columns answer different questions:
 * requires_property asks WHICH OF YOUR PROPERTIES, asks_location asks SOMEWHERE
 * ELSE ENTIRELY, and a type that genuinely wants both (footpath dining outside
 * the premises) says so by setting the column.
 */
export function permitWording(t: any): PermitWording {
  const base = { ...WORDING_FALLBACK, ...(WORDING_BY_CATEGORY[String(t?.category || '')] || {}) };
  const asks = t?.asksLocation == null
    ? (base.asksLocation === false ? false : !t?.requiresProperty)
    : t.asksLocation === true;
  return {
    asksLocation: asks,
    locationLabel: t?.locationLabel || base.locationLabel,
    locationHint: t?.locationHint || base.locationHint,
    descriptionLabel: t?.descriptionLabel || base.descriptionLabel,
    descriptionHint: t?.descriptionHint || base.descriptionHint,
    detailsHeading: t?.detailsHeading || base.detailsHeading,
  };
}

/**
 * Permits & Approvals — a single register for every permit a council issues
 * (roads & public land, health & food, environment, animals, parking, events,
 * s68 approvals, signage, water & plumbing, cemetery, trade). Each permit type
 * is configurable; permits carry a lifecycle, fees (receipted through the one
 * Payments register so they reconcile to the GL), conditions, inspections and
 * configurable custom fields.
 */
@Injectable()
export class PermitsService {
  constructor(private readonly tenant: TenantService, private readonly finance: FinanceService,
              private readonly notifications: NotificationsService,
              private readonly outcomes: OutcomeSentencingService,
              // For taking a card on a permit fee. The gateway is the same one
              // rates and venue hire authorise through, so a council configures
              // one gateway and every card in the product goes to it.
              private readonly gateway: GatewayService,
              private readonly payments: PaymentsService) {}

  /** An amount as a person writes it, for the history and for a message. */
  private money(v: any): string {
    const n = Number(v || 0);
    return `$${n.toFixed(2)}`;
  }

  /** A permit date as a person writes it — "12 March 2026". */
  private longDate(d: any): string {
    if (!d) return '';
    const dt = d instanceof Date ? d : new Date(String(d).slice(0, 10) + 'T00:00:00Z');
    if (isNaN(dt.getTime())) return '';
    return dt.toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  }

  /**
   * Tell the applicant that a decision has been made on their permit.
   *
   * Raised AFTER the transition has committed and OUTSIDE its transaction,
   * deliberately: a notification is a courtesy on top of the thing that actually
   * happened, and a failure to notify must not roll back a permit the applicant
   * has already been told at the counter they hold. (`notifyCustomer` never
   * throws either — it logs and returns.)
   *
   * The topic is `service_requests` rather than a permits topic of its own,
   * because the seeded catalogue has no permits topic and inventing a code here
   * would send the message to a topic that does not exist — `notifyCustomer`
   * looks the code up and, finding nothing, would file the message with no topic
   * at all, outside any preference the resident can see or switch off. A permit
   * decision is a service update on something the resident lodged, which is
   * exactly what `service_requests` covers, so it sits there until the catalogue
   * grows a permits topic.
   */
  /* Not private any more: the parking module sends the renewal notice a month
     before a permit expires, and it has to go out the same way every other
     message about a permit does — through the resident's own notification
     preferences, with the same swallow-and-carry-on behaviour on an
     unattended sweep. A second copy in the parking service would drift. */
  async notifyApplicant(council: string, p: any, headline: string, body: string,
                                ev?: { permitType?: string | null; status?: string | null }) {
    if (!p?.applicantCustomerId) return;
    await this.notifications.notifyCustomer(council, {
      customerId: p.applicantCustomerId,
      categoryCode: 'service_updates',
      topicCode: 'service_requests',
      title: `${p.permitNumber} — ${headline}`,
      body,
      linkScreen: 'PermitDetail',
      linkParams: { id: p.id, reference: p.permitNumber },
      moduleCode: 'permit',
      sourceRecordId: p.id,
      // Every permit transition is ONE event rather than six. A council writing
      // wording for "approved" separately from "refused" would be writing a
      // template per branch of a lifecycle that a council can extend, and the
      // branch it forgot would be the one that sent nothing. The outcome
      // sentence is the part that differs, and it is a merge field.
      eventKey: 'permit.status_changed',
      merge: {
        reference: p.permitNumber,
        permitType: ev?.permitType || 'permit',
        status: ev?.status || headline,
        outcome: body,
      },
    });
  }

  /** A status code as a person writes it: 'under_review' -> 'Under review'. */
  private statusLabel(code: any): string {
    const s = String(code || '').replace(/_/g, ' ').trim();
    return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
  }

  // ---- Dashboard -------------------------------------------------------------
  async summary(council: string) {
    const byStatus = await this.tenant.query<any>(council,
      `SELECT status, count(*)::int AS n FROM property.permit GROUP BY status`);
    const byCategory = await this.tenant.query<any>(council,
      `SELECT t.category, count(*)::int AS n FROM property.permit p JOIN property.permit_type t ON t.id=p.permit_type_id GROUP BY t.category ORDER BY t.category`);
    const expiring = (await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM property.permit WHERE status IN ('active','issued') AND expiry_date IS NOT NULL AND expiry_date <= current_date + 30 AND expiry_date >= current_date`))[0];
    const expired = (await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM property.permit WHERE status IN ('active','issued') AND expiry_date IS NOT NULL AND expiry_date < current_date`))[0];
    const unpaid = (await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(amount),0) AS v, count(*)::int AS n FROM property.permit_fee WHERE NOT is_paid`))[0];
    const total = (await this.tenant.query<any>(council, `SELECT count(*)::int AS n FROM property.permit`))[0];
    const map = (rows: any[]) => rows.reduce((o, r) => { o[r.status || r.category] = r.n; return o; }, {} as any);
    return {
      total: total.n, byStatus: map(byStatus), byCategory: byCategory,
      open: (byStatus.filter((s: any) => ['lodged', 'under_review', 'approved'].includes(s.status)).reduce((s: number, r: any) => s + r.n, 0)),
      active: (byStatus.find((s: any) => s.status === 'active')?.n || 0) + (byStatus.find((s: any) => s.status === 'issued')?.n || 0),
      expiringSoon: expiring.n, expired: expired.n,
      unpaidFees: round2(unpaid.v), unpaidCount: unpaid.n,
    };
  }

  // ---- Permit types (config) -------------------------------------------------
  async listTypes(council: string, opts: { activeOnly?: boolean } = {}) {
    // A type's effective fee comes from the linked fee schedule (current year)
    // where one is linked, otherwise the type's own default fee.
    const rows = await this.tenant.query<any>(council,
      `SELECT t.id, t.code, t.name, t.category, t.description, t.term_months AS "termMonths",
              t.requires_inspection AS "requiresInspection", t.requires_property AS "requiresProperty",
              t.statutory_reference AS "statutoryReference", t.is_active AS "isActive", t.sort_order AS "sortOrder",
              t.asks_location AS "asksLocation", t.location_label AS "locationLabel", t.location_hint AS "locationHint",
              t.description_label AS "descriptionLabel", t.description_hint AS "descriptionHint",
              t.details_heading AS "detailsHeading",
              t.fee_id AS "feeId", f.fee_code AS "feeCode", f.name AS "feeName", f.gl_account_code AS "feeGlAccount",
              COALESCE(sch.amount, t.default_fee) AS "defaultFee"
         FROM property.permit_type t
         LEFT JOIN property.fee f ON f.id=t.fee_id
         LEFT JOIN property.fee_schedule sch ON sch.fee_id=t.fee_id AND sch.financial_year_id=(SELECT id FROM property.financial_year WHERE is_current LIMIT 1)
         ${opts.activeOnly ? 'WHERE t.is_active' : ''} ORDER BY t.category, t.sort_order, t.name`);
    /* The raw columns stay on the row so the type EDITOR can show what the
       council has actually written (NULL there means "not decided", and the
       editor shows the resolved text as a placeholder instead of silently
       saving it). `wording` beside them is what every FORM renders, already
       resolved, so no screen has to carry a copy of the fallback table. */
    for (const t of rows) t.wording = permitWording(t);
    return rows;
  }
  async saveType(council: string, user: string | null, dto: any) {
    if (!dto.name) throw new BadRequestException('A permit type needs a name');
    if (!dto.category) throw new BadRequestException('Choose a category');
    return this.tenant.withUser(council, user, async (c) => {
      const num = (v: any) => v == null || v === '' ? null : Number(v);
      /* Wording the council has not written stays NULL, so `permitWording` can
         go on resolving it from the category. An empty box in the editor
         therefore means "use the sensible default", not "ask the resident an
         unlabelled question". `asksLocation` is the one the editor always
         sends, because it is a tick box and a tick box has no third state: once
         an officer has opened the type, the answer is theirs. */
      const txt = (v: any) => { const s = v == null ? '' : String(v).trim(); return s ? s.slice(0, 200) : null; };
      const wording = [txt(dto.locationLabel), txt(dto.locationHint), txt(dto.descriptionLabel), txt(dto.descriptionHint), txt(dto.detailsHeading)];
      const asks = dto.asksLocation == null ? null : dto.asksLocation === true;
      if (dto.id) {
        await c.query(
          `UPDATE property.permit_type SET name=$2, category=$3, description=$4, default_fee=$5, term_months=$6,
                  requires_inspection=$7, requires_property=$8, statutory_reference=$9, is_active=$10, sort_order=$11, fee_id=$12,
                  asks_location=$13, location_label=$14, location_hint=$15, description_label=$16, description_hint=$17, details_heading=$18 WHERE id=$1`,
          [dto.id, dto.name, dto.category, dto.description || null, Number(dto.defaultFee || 0), num(dto.termMonths),
           dto.requiresInspection === true, dto.requiresProperty === true, dto.statutoryReference || null, dto.isActive !== false, Number(dto.sortOrder || 0), dto.feeId || null,
           asks, ...wording]);
        return { id: dto.id };
      }
      const code = String(dto.code || dto.name).trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 40);
      const r = await c.query(
        `INSERT INTO property.permit_type (code, name, category, description, default_fee, term_months, requires_inspection, requires_property, statutory_reference, is_active, sort_order, fee_id,
                                           asks_location, location_label, location_hint, description_label, description_hint, details_heading)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name RETURNING id`,
        [code, dto.name, dto.category, dto.description || null, Number(dto.defaultFee || 0), num(dto.termMonths),
         dto.requiresInspection === true, dto.requiresProperty === true, dto.statutoryReference || null, dto.isActive !== false, Number(dto.sortOrder || 0), dto.feeId || null,
         asks, ...wording]);
      return { id: r.rows[0].id };
    });
  }

  // ---- Per-type custom fields ------------------------------------------------
  /** The extra fields a permit of this type collects (e.g. Busking → Performance
   *  type). Values live on the permit's custom_data, keyed by the field code. */
  /* Every field, including the ones a council keeps to itself: this is the staff
     view. The resident's view is PortalService, which filters on show_public. */
  listTypeFields(council: string, typeId: string) {
    return this.tenant.query(council,
      `SELECT id, permit_type_id AS "permitTypeId", code, label, field_type AS "fieldType", options,
              required, help_text AS "helpText", show_public AS "showPublic", sort_order AS "sortOrder"
         FROM property.permit_type_field WHERE permit_type_id=$1 ORDER BY sort_order, label`, [typeId]);
  }
  async saveTypeField(council: string, user: string | null, dto: any) {
    if (!dto.permitTypeId) throw new BadRequestException('A field belongs to a permit type');
    if (!dto.label?.trim()) throw new BadRequestException('A field needs a label');
    const fieldType = ['text', 'textarea', 'number', 'date', 'select', 'checkbox'].includes(dto.fieldType) ? dto.fieldType : 'text';
    const options = Array.isArray(dto.options) ? dto.options.map((o: any) => String(o).trim()).filter(Boolean)
      : (typeof dto.options === 'string' ? dto.options.split('\n').map((o: string) => o.trim()).filter(Boolean) : []);
    if (fieldType === 'select' && options.length === 0) throw new BadRequestException('A dropdown field needs at least one option');
    return this.tenant.withUser(council, user, async (c) => {
      /* CREATE and EDIT ask different questions, so they get different rules.
         CREATE: unstated means public, the column's own default. A council that
         has never seen this tick box is asking every field of its residents
         today, and an upgrade is not the moment to start hiding questions from
         them.
         EDIT: unstated means LEAVE IT ALONE. Here the create default is not a
         default at all, it is an override, because the council HAS answered. A
         field deliberately marked office-only was re-published to the resident
         form by any save that did not mention visibility, so an "Inspector notes"
         box written for a building surveyor started being asked of applicants
         after somebody fixed a typo in its label. */
      const showPublicOnCreate = dto.showPublic === false ? false : true;
      if (dto.id) {
        const showPublicOnEdit = dto.showPublic == null ? null : dto.showPublic === true;
        await c.query(`UPDATE property.permit_type_field SET label=$2, field_type=$3, options=$4::jsonb, required=$5, help_text=$6, sort_order=$7, show_public=COALESCE($8, show_public) WHERE id=$1`,
          [dto.id, dto.label.trim(), fieldType, JSON.stringify(options), dto.required === true, dto.helpText || null, Number(dto.sortOrder) || 100, showPublicOnEdit]);
        return { id: dto.id };
      }
      const code = String(dto.code || dto.label).trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
      const dup = (await c.query(`SELECT 1 FROM property.permit_type_field WHERE permit_type_id=$1 AND code=$2`, [dto.permitTypeId, code])).rowCount;
      if (dup) throw new BadRequestException(`A field with code "${code}" already exists on this type.`);
      const r = await c.query(
        `INSERT INTO property.permit_type_field (permit_type_id, code, label, field_type, options, required, help_text, sort_order, show_public)
         VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9) RETURNING id`,
        [dto.permitTypeId, code, dto.label.trim(), fieldType, JSON.stringify(options), dto.required === true, dto.helpText || null, Number(dto.sortOrder) || 100, showPublicOnCreate]);
      return { id: r.rows[0].id, code };
    });
  }
  deleteTypeField(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => { await c.query(`DELETE FROM property.permit_type_field WHERE id=$1`, [id]); return { removed: true }; });
  }

  // ---- Permit register -------------------------------------------------------
  /* One predicate, used by the register and by the count beside it. Two builders
     would eventually disagree, and a register whose heading contradicts its own
     rows teaches officers to trust neither. */
  private permitsWhere(q: { q?: string; category?: string; typeId?: string; status?: string; scope?: string }) {
    const where: string[] = []; const params: any[] = [];
    if (q.typeId) { params.push(q.typeId); where.push(`p.permit_type_id=$${params.length}`); }
    if (q.status) { params.push(q.status); where.push(`p.status=$${params.length}`); }
    if (q.category) { params.push(q.category); where.push(`t.category=$${params.length}`); }
    if (q.scope === 'open') where.push(`p.status IN ('draft','lodged','under_review','approved')`);
    if (q.scope === 'active') where.push(`p.status IN ('active','issued')`);
    if (q.scope === 'expiring') where.push(`p.status IN ('active','issued') AND p.expiry_date IS NOT NULL AND p.expiry_date <= current_date + 30`);
    if (q.q) { params.push(`%${q.q}%`); const i = params.length; where.push(`(p.permit_number ILIKE $${i} OR p.applicant_name ILIKE $${i} OR p.location ILIKE $${i} OR p.description ILIKE $${i} OR t.name ILIKE $${i} OR cust.full_name ILIKE $${i})`); }
    return { wsql: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
  }

  /**
   * How many permits the same filters really match, against the 500 shown.
   *
   * A permit register accumulates and is never archived: footpath dining,
   * hoardings, skip bins, swimming pool certificates and companion animals all
   * land in the same table, and a mid-sized council issues thousands a year. The
   * register returned the most recent 500 and the grid then filtered THOSE in
   * the browser, so an officer checking whether an address already held an
   * approval typed it into the column filter and was told there was none. The
   * consequence of that particular wrong answer is a second permit issued over
   * the top of a live one.
   *
   * Its own endpoint so the register read is unchanged, and a bare count so no
   * row payload is built. The register is also reached with a scope
   * ("expiring", "open"), and the count honours the scope for the same reason
   * the rows do.
   */
  async permitsCount(council: string, q: { q?: string; category?: string; typeId?: string; status?: string; scope?: string } = {}): Promise<RegisterCount> {
    const { wsql, params } = this.permitsWhere(q);
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n
         FROM property.permit p
         JOIN property.permit_type t ON t.id=p.permit_type_id
         LEFT JOIN property.customer cust ON cust.id=p.applicant_customer_id
         ${wsql}`, params);
    return { total: Number(r?.n || 0), cap: PERMITS_CAP };
  }

  listPermits(council: string, q: { q?: string; category?: string; typeId?: string; status?: string; scope?: string } = {}) {
    const { wsql, params } = this.permitsWhere(q);
    return this.tenant.query(council,
      `SELECT p.id, p.permit_number AS "permitNumber", p.status, t.name AS "typeName", t.category,
              COALESCE(cust.full_name, p.applicant_name) AS "applicant",
              COALESCE(p.location, prop.formatted_address) AS "location",
              p.description, p.lodged_date AS "lodgedDate", p.issued_date AS "issuedDate", p.expiry_date AS "expiryDate",
              p.fee_total AS "feeTotal",
              (p.expiry_date IS NOT NULL AND p.expiry_date < current_date AND p.status IN ('active','issued')) AS "isExpired"
         FROM property.permit p
         JOIN property.permit_type t ON t.id=p.permit_type_id
         LEFT JOIN property.customer cust ON cust.id=p.applicant_customer_id
         LEFT JOIN property.property prop ON prop.id=p.property_id
         ${wsql}
        ORDER BY p.created_at DESC LIMIT ${PERMITS_CAP}`, params);
  }

  async getPermit(council: string, id: string) {
    const p = (await this.tenant.query<any>(council,
      `SELECT p.*, p.permit_number AS "permitNumber", p.permit_type_id AS "permitTypeId",
              t.name AS "typeName", t.category, t.requires_inspection AS "requiresInspection", t.requires_property AS "requiresProperty",
              t.statutory_reference AS "statutoryReference", t.term_months AS "termMonths",
              p.applicant_customer_id AS "applicantCustomerId", p.applicant_name AS "applicantName",
              p.property_id AS "propertyId", prop.formatted_address AS "propertyAddress",
              cust.full_name AS "customerName", cust.customer_number AS "customerNumber",
              p.lodged_date AS "lodgedDate", p.decision_date AS "decisionDate", p.issued_date AS "issuedDate",
              p.start_date AS "startDate", p.expiry_date AS "expiryDate", p.refused_reason AS "refusedReason",
              p.fee_total AS "feeTotal", p.holder_reference AS "holderReference", p.custom_data AS "customData"
         FROM property.permit p
         JOIN property.permit_type t ON t.id=p.permit_type_id
         LEFT JOIN property.property prop ON prop.id=p.property_id
         LEFT JOIN property.customer cust ON cust.id=p.applicant_customer_id
        WHERE p.id=$1`, [id]))[0];
    if (!p) throw new NotFoundException('Permit not found');
    p.fees = await this.tenant.query(council,
      `SELECT f.id, f.description, f.amount, f.is_paid AS "isPaid", f.paid_date AS "paidDate",
              f.payment_transaction_id AS "paymentTransactionId", pt.council_receipt AS "paymentReceipt"
         FROM property.permit_fee f LEFT JOIN property.payment_transaction pt ON pt.id=f.payment_transaction_id
        WHERE f.permit_id=$1 ORDER BY f.created_at`, [id]);
    p.conditions = await this.tenant.query(council,
      `SELECT id, condition_number AS "conditionNumber", text FROM property.permit_condition WHERE permit_id=$1 ORDER BY condition_number, created_at`, [id]);
    p.inspections = await this.tenant.query(council,
      `SELECT id, inspection_type AS "inspectionType", scheduled_date AS "scheduledDate", completed_date AS "completedDate",
              outcome, officer_name AS "officerName", notes FROM property.permit_inspection WHERE permit_id=$1 ORDER BY COALESCE(scheduled_date, completed_date), created_at`, [id]);
    // the field definitions for this permit's type, so the detail can render the
    // type-specific inputs against the values held in custom_data
    p.typeFields = await this.listTypeFields(council, p.permitTypeId);
    return p;
  }

  async savePermit(council: string, user: string | null, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const type = dto.permitTypeId ? (await c.query(
        `SELECT t.*, f.gl_account_code AS fee_gl, f.name AS fee_name,
                COALESCE(sch.amount, t.default_fee) AS effective_fee
           FROM property.permit_type t
           LEFT JOIN property.fee f ON f.id=t.fee_id
           LEFT JOIN property.fee_schedule sch ON sch.fee_id=t.fee_id AND sch.financial_year_id=(SELECT id FROM property.financial_year WHERE is_current LIMIT 1)
          WHERE t.id=$1`, [dto.permitTypeId])).rows[0] : null;
      if (!dto.id && !type) throw new BadRequestException('Choose a permit type');
      if (dto.id) {
        await c.query(
          `UPDATE property.permit SET applicant_customer_id=$2, applicant_name=$3, property_id=$4, location=$5,
                  description=$6, holder_reference=$7, notes=$8, updated_by=$9 WHERE id=$1`,
          [dto.id, dto.applicantCustomerId || null, dto.applicantName || null, dto.propertyId || null, dto.location || null,
           dto.description || null, dto.holderReference || null, dto.notes || null, user]);
        return { id: dto.id };
      }
      // The permit fee comes from the linked fee schedule where one is linked
      // (amount + GL revenue account = single source of truth), otherwise the
      // type's own default fee posting to User Charges & Fees (4400).
      const feeAmount = Number(type?.effective_fee || 0);
      const feeGl = type?.fee_gl || '4400';
      const num = (await c.query(`SELECT meta.next_sequence_value('PERMIT_NUMBER') AS v`)).rows[0].v;
      const customData = dto.customData && typeof dto.customData === 'object' ? dto.customData : {};
      const r = await c.query(
        `INSERT INTO property.permit (permit_number, permit_type_id, status, applicant_customer_id, applicant_name, property_id, location, description, holder_reference, notes, lodged_date, fee_total, custom_data, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,current_date,$11,$12::jsonb,$13,$13) RETURNING id`,
        [num, dto.permitTypeId, dto.status || 'lodged', dto.applicantCustomerId || null, dto.applicantName || null,
         dto.propertyId || null, dto.location || null, dto.description || null, dto.holderReference || null, dto.notes || null,
         feeAmount, JSON.stringify(customData), user]);
      const id = r.rows[0].id;
      if (feeAmount > 0) {
        await c.query(`INSERT INTO property.permit_fee (permit_id, description, amount, gl_account_code) VALUES ($1,$2,$3,$4)`,
          [id, type.fee_name ? type.fee_name : `${type.name} fee`, feeAmount, feeGl]);
      }
      return { id, permitNumber: num };
    });
  }

  /** Clone a permit into a new draft with the same details (type, applicant,
   *  property/location, description and conditions) — a fresh number, no fee
   *  receipted and no lifecycle history, ready to lodge. */
  async clonePermit(council: string, user: string | null, sourceId: string) {
    const src = (await this.tenant.query<any>(council,
      `SELECT permit_type_id, applicant_customer_id, applicant_name, property_id, location, description, holder_reference, notes
         FROM property.permit WHERE id=$1`, [sourceId]))[0];
    if (!src) throw new NotFoundException('Permit not found');
    const created: any = await this.savePermit(council, user, {
      permitTypeId: src.permit_type_id, status: 'draft',
      applicantCustomerId: src.applicant_customer_id, applicantName: src.applicant_name,
      propertyId: src.property_id, location: src.location,
      description: src.description, holderReference: src.holder_reference, notes: src.notes,
    });
    return this.tenant.withUser(council, user, async (c) => {
      const conds = (await c.query(`SELECT condition_number, text FROM property.permit_condition WHERE permit_id=$1 ORDER BY condition_number, created_at`, [sourceId])).rows;
      for (const cond of conds) {
        await c.query(`INSERT INTO property.permit_condition (permit_id, condition_number, text) VALUES ($1,$2,$3)`, [created.id, cond.condition_number, cond.text]);
      }
      return { id: created.id, permitNumber: created.permitNumber, clonedFrom: sourceId, conditionsCopied: conds.length };
    });
  }

  // ---- Lifecycle -------------------------------------------------------------
  /**
   * Run one lifecycle transition, then tell the applicant about it.
   *
   * The transition itself is `setStatusInner`, which owns the transaction. The
   * message is raised out here, after that transaction has committed, for the
   * reason set out on `notifyApplicant`. `notify` is a closure rather than a
   * string so each caller can word its own decision and reach the values the
   * patch computed (an expiry date, a refusal reason) — it is handed the permit
   * as it was BEFORE the change and the column patch that was applied, and
   * returns null where that particular transition is not worth a message.
   */
  private async setStatus(
    council: string, user: string | null, id: string, from: string[],
    patch: (c: any, permit: any) => Promise<Record<string, any>>,
    notify?: (before: any, set: Record<string, any>) => { headline: string; body: string } | null,
  ) {
    const res = await this.setStatusInner(council, user, id, from, patch);
    if (notify) {
      const msg = notify(res.before, res.set);
      if (msg) await this.notifyApplicant(council, res.permit, msg.headline, msg.body, {
        permitType: res.before?.type_name || null,
        status: this.statusLabel(res.set?.status || res.before?.status),
      });
    }
    /* THE CLASS CAN FOLLOW THE OUTCOME HERE TOO. Every transition goes through
     * this one funnel, so a council with outcome rules on the permit register
     * gets them applied whatever the transition was, and one without rules pays
     * a single evaluation that matches nothing.
     *
     * After the transaction and never fatal, for the same reasons the planning
     * side gives: the rules read the register to answer what the permit now IS,
     * so they must see the committed row — and a re-sentencing that could not
     * run must not undo a permit the applicant has already been told at the
     * counter they hold. */
    try {
      await this.outcomes.apply(council, user, 'permit', id);
    } catch { /* the permit stands; the file keeps its type mapping */ }
    return { id: res.id, status: res.status };
  }

  private async setStatusInner(council: string, user: string | null, id: string, from: string[], patch: (c: any, permit: any) => Promise<Record<string, any>>) {
    return this.tenant.withUser(council, user, async (c) => {
      const p = (await c.query(`SELECT p.*, t.name AS type_name, t.term_months FROM property.permit p JOIN property.permit_type t ON t.id=p.permit_type_id WHERE p.id=$1`, [id])).rows[0];
      if (!p) throw new NotFoundException('Permit not found');
      if (from.length && !from.includes(p.status)) throw new BadRequestException(`A permit that is "${p.status}" can't take this action.`);
      const set = await patch(c, p);
      const keys = Object.keys(set);
      if (keys.length) {
        const assigns = keys.map((k, i) => `${k}=$${i + 2}`).join(', ');
        await c.query(`UPDATE property.permit SET ${assigns}, updated_by=$${keys.length + 2} WHERE id=$1`, [id, ...keys.map((k) => set[k]), user]);
      }
      // Everything the notification needs, gathered here where the row is already to
      // hand. A permit lodged over the counter for a walk-in has no customer record
      // behind it, and notifyApplicant no-ops on that.
      return {
        id, status: set.status || p.status, before: p, set,
        permit: { id, permitNumber: p.permit_number, applicantCustomerId: p.applicant_customer_id, typeName: p.type_name },
      };
    });
  }
  lodge(council: string, user: string | null, id: string) {
    // Lodging is the applicant's own act (or an officer keying in the form they just
    // handed over), so there is nothing to tell them that they do not already know.
    return this.setStatus(council, user, id, ['draft'], async () => ({ status: 'lodged', lodged_date: new Date().toISOString().slice(0, 10) }));
  }
  review(council: string, user: string | null, id: string) {
    // Internal triage — moving an application onto an assessing officer's desk is
    // not a decision, and announcing it would train people to ignore the ones that are.
    return this.setStatus(council, user, id, ['lodged', 'draft'], async () => ({ status: 'under_review' }));
  }
  approve(council: string, user: string | null, id: string) {
    return this.setStatus(council, user, id, ['lodged', 'under_review'],
      async () => ({ status: 'approved', decision_date: new Date().toISOString().slice(0, 10) }),
      (p) => ({
        headline: 'application approved',
        // Approved is not yet issued: the permit does not authorise anything until it
        // is issued and any fee is paid, and saying so here prevents somebody starting
        // work on the strength of this message.
        body: `Your application for a ${p.type_name || 'permit'} has been approved. It will be issued to you shortly — please do not begin until you have the permit itself.`,
      }));
  }
  /** Issue the permit: sets the start date and computes the expiry from the
   *  type's term (months, defaulting to 12 so an issued permit always carries an
   *  expiry, like iConciergeCRM's Approve). The permit becomes active. This is
   *  also the one-click "Approve" from the register action menu — it can run
   *  straight from a received/lodged permit. */
  issue(council: string, user: string | null, id: string, dto: any = {}) {
    return this.setStatus(council, user, id, ['approved', 'lodged', 'under_review'], async (_c, p) => {
      const start = dto.startDate || new Date().toISOString().slice(0, 10);
      const term = p.term_months != null ? Number(p.term_months) : 12;
      const expiry = dto.expiryDate || (term ? new Date(new Date(start + 'T00:00:00Z').setUTCMonth(new Date(start + 'T00:00:00Z').getUTCMonth() + term)).toISOString().slice(0, 10) : null);
      return { status: 'active', decision_date: p.decision_date || new Date().toISOString().slice(0, 10), issued_date: new Date().toISOString().slice(0, 10), start_date: start, expiry_date: expiry };
    },
    // The dates are the point of an issued permit — when it starts and, above all,
    // when it runs out, because that is the date the holder is policed against.
    (p, set) => ({
      headline: 'permit issued',
      body: `Your ${p.type_name || 'permit'} has been issued and is now active`
        + `${set.start_date ? ` from ${this.longDate(set.start_date)}` : ''}`
        + `${set.expiry_date ? `, and expires on ${this.longDate(set.expiry_date)}` : ''}.`
        + ' Please keep it with you while it is in use.',
    }));
  }
  /** Renew an active/expired permit: extend the expiry by the type's term from
   *  the later of today or the current expiry, and re-activate. */
  renew(council: string, user: string | null, id: string, dto: any = {}) {
    return this.setStatus(council, user, id, ['active', 'issued', 'expired'], async (_c, p) => {
      const term = p.term_months != null ? Number(p.term_months) : null;
      if (!term && !dto.expiryDate) throw new BadRequestException('This permit type has no term — set an expiry date to renew.');
      const base = p.expiry_date && new Date(p.expiry_date) > new Date() ? new Date(p.expiry_date) : new Date();
      const expiry = dto.expiryDate || new Date(base.setUTCMonth(base.getUTCMonth() + (term || 0))).toISOString().slice(0, 10);
      return { status: 'active', expiry_date: expiry };
    },
    (p, set) => ({
      headline: 'permit renewed',
      body: `Your ${p.type_name || 'permit'} has been renewed`
        + `${set.expiry_date ? ` and now expires on ${this.longDate(set.expiry_date)}` : ''}.`,
    }));
  }
  cancel(council: string, user: string | null, id: string, dto: any = {}) {
    return this.setStatus(council, user, id, [],
      async () => ({ status: 'cancelled', refused_reason: dto.reason || null }),
      (p) => ({
        headline: 'permit cancelled',
        // The reason travels with it: a holder who finds their permit cancelled and is
        // told only "cancelled" has to ring the council to find out why.
        body: `Your ${p.type_name || 'permit'} has been cancelled and is no longer valid.`
          + (dto.reason ? ` Reason: ${String(dto.reason).trim()}` : '')
          + ' Please contact the council if you need to discuss it.',
      }));
  }
  /** Refuse a permit. A reason is optional (iConciergeCRM refuses in one click);
   *  when given it is recorded against the permit. */
  refuse(council: string, user: string | null, id: string, dto: any = {}) {
    return this.setStatus(council, user, id, ['lodged', 'under_review', 'approved'],
      async () => ({ status: 'refused', decision_date: new Date().toISOString().slice(0, 10), refused_reason: dto.reason || null }),
      (p) => ({
        headline: 'application refused',
        // A refusal the applicant cannot read the reason for is the same as no
        // decision at all, so the officer's own words are carried through where they
        // gave any, and where they did not the message says how to find out.
        body: `Your application for a ${p.type_name || 'permit'} has been refused.`
          + (dto.reason ? ` Reason: ${String(dto.reason).trim()}` : '')
          + ' Please contact the council if you would like to discuss the decision or reapply.',
      }));
  }
  /** Hard-delete a permit and everything hanging off it (fees, conditions,
   *  inspections). Blocked once any fee has been receipted, so a permit that has
   *  touched the money/GL trail can't vanish — cancel or refuse it instead. */
  async deletePermit(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const p = (await c.query(`SELECT permit_number FROM property.permit WHERE id=$1`, [id])).rows[0];
      if (!p) throw new NotFoundException('Permit not found');
      const paid = (await c.query(`SELECT count(*)::int n FROM property.permit_fee WHERE permit_id=$1 AND is_paid`, [id])).rows[0].n;
      if (paid > 0) throw new BadRequestException('This permit has a receipted fee — cancel or refuse it instead of deleting.');
      await c.query(`DELETE FROM property.permit_fee WHERE permit_id=$1`, [id]);
      await c.query(`DELETE FROM property.permit_condition WHERE permit_id=$1`, [id]);
      await c.query(`DELETE FROM property.permit_inspection WHERE permit_id=$1`, [id]);
      await c.query(`DELETE FROM property.permit WHERE id=$1`, [id]);
      return { deleted: true, permitNumber: p.permit_number };
    });
  }
  /** Delete a permit type. Blocked while any permit references it — deactivate it
   *  instead so the register keeps its history. */
  async deletePermitType(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const t = (await c.query(`SELECT name FROM property.permit_type WHERE id=$1`, [id])).rows[0];
      if (!t) throw new NotFoundException('Permit type not found');
      const used = (await c.query(`SELECT count(*)::int n FROM property.permit WHERE permit_type_id=$1`, [id])).rows[0].n;
      if (used > 0) throw new BadRequestException(`${used} permit(s) use this type — set it inactive instead of deleting it.`);
      await c.query(`DELETE FROM property.permit_type WHERE id=$1`, [id]);
      return { deleted: true, name: t.name };
    });
  }
  /** Bulk sweep: flag active permits whose expiry has passed as expired. */
  async expireOverdue(council: string, user: string | null) {
    const res = await this.tenant.withUser(council, user, async (c) => {
      // RETURNING carries out the details of each permit this sweep expired, so the
      // holders can be told individually once the sweep has committed. Reading them
      // back afterwards would be a race: another run of the sweep, or a renewal,
      // could change the set in between.
      const r = await c.query(
        `UPDATE property.permit p SET status='expired', updated_by=$1
          WHERE p.status IN ('active','issued') AND p.expiry_date IS NOT NULL AND p.expiry_date < current_date
        RETURNING p.id, p.permit_number, p.applicant_customer_id, p.expiry_date,
                  (SELECT t.name FROM property.permit_type t WHERE t.id=p.permit_type_id) AS type_name`, [user]);
      return { expired: r.rowCount, rows: r.rows };
    });
    // Outside the transaction, for the reason given on notifyApplicant. This is an
    // unattended overnight sweep, so it is also the one place where a notification
    // failure has nobody watching: notifyCustomer swallowing its own errors is what
    // stops one bad row from stopping the rest of the run.
    for (const row of res.rows) {
      await this.notifyApplicant(council,
        { id: row.id, permitNumber: row.permit_number, applicantCustomerId: row.applicant_customer_id },
        'permit expired',
        `Your ${row.type_name || 'permit'} expired on ${this.longDate(row.expiry_date)} and is no longer valid.`
        + ' Contact the council to renew it if you still need it.',
        { permitType: row.type_name || null, status: 'Expired' });
    }
    return { expired: res.expired };
  }

  // ---- Fees (receipted through the unified Payments register) ----------------
  async addFee(council: string, user: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      let description = dto.description; let amount = Number(dto.amount || 0); let gl: string | null = null;
      // A fee should come from the adopted Fees & Charges schedule (amount + GL
      // revenue account), not be typed free-hand. A quantity multiplies per-unit fees.
      if (dto.feeId) {
        const fee = (await c.query(
          `SELECT f.name, f.gl_account_code, COALESCE(sch.amount,0) AS amount
             FROM property.fee f
             LEFT JOIN property.fee_schedule sch ON sch.fee_id=f.id AND sch.financial_year_id=(SELECT id FROM property.financial_year WHERE is_current LIMIT 1)
            WHERE f.id=$1`, [dto.feeId])).rows[0];
        if (!fee) throw new BadRequestException('That fee is not in the schedule.');
        const qty = dto.quantity != null && Number(dto.quantity) > 0 ? Number(dto.quantity) : 1;
        description = description || (qty > 1 ? `${fee.name} × ${qty}` : fee.name);
        amount = round2(Number(fee.amount) * qty);
        gl = fee.gl_account_code || '4400';
      }
      if (!description) throw new BadRequestException('Choose a fee from the schedule');
      const r = await c.query(`INSERT INTO property.permit_fee (permit_id, description, amount, gl_account_code) VALUES ($1,$2,$3,$4) RETURNING id`,
        [id, description, amount, gl]);
      await this.recomputeFeeTotal(c, id);
      return { id: r.rows[0].id };
    });
  }
  async removeFee(council: string, user: string | null, feeId: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const fee = (await c.query(`SELECT permit_id, is_paid FROM property.permit_fee WHERE id=$1`, [feeId])).rows[0];
      if (!fee) throw new NotFoundException('Fee not found');
      if (fee.is_paid) throw new BadRequestException('A receipted fee cannot be removed.');
      await c.query(`DELETE FROM property.permit_fee WHERE id=$1`, [feeId]);
      await this.recomputeFeeTotal(c, fee.permit_id);
      return { removed: true };
    });
  }
  /* ===========================================================================
   * PAYING A PERMIT FEE BY CARD, WHICH A RESIDENT CAN NOW DO FOR THEMSELVES.
   *
   * Until this, a permit was the only one of the three money paths in the app
   * that stopped short. A resident could pay their rates and pay for a venue, and
   * for a permit the screen said the fee and then told them to ring the council.
   *
   * ---- WHY THIS LOOKS LIKE RATES AND NOT LIKE VENUE -------------------------
   *
   * Venue hire raises an accounts-receivable invoice and settles it, because a
   * hire is a debt that exists before anybody pays it and may be amended, part
   * paid, refunded and chased. A permit fee is not that shape: it is a fixed
   * statutory amount, raised and receipted, with no debtor account behind it.
   * `markFeePaid` below has always receipted it over the counter, straight to the
   * ledger, and that accounting is correct.
   *
   * So the resident path mirrors RATES: look at what is outstanding, authorise a
   * card for it, and on approval write the same receipt the counter writes, with
   * the card's own details on it. Nothing about how a permit fee reaches the
   * general ledger changes, which is the point — a fee paid in the app and the
   * same fee paid at the counter land in the same place, in the same shape, and
   * reconcile together.
   *
   * ---- WHOLE FEES, NOT PART PAYMENTS ---------------------------------------
   *
   * A permit's outstanding amount is paid in full or not at all. Rates carry a
   * running balance and part payment is ordinary; a permit fee is a price for a
   * thing, and half of it buys nothing. Refusing a part payment is also the only
   * way to keep `permit_fee.is_paid` honest, because that column is a boolean and
   * a half-paid fee has no truthful value for it. An amount sent by a client is
   * CHECKED against the outstanding rather than ignored, so a client that has
   * drifted is told rather than silently charged something else.
   * ========================================================================= */

  /** What the council charges for taking a card, as a percentage.
   *
   *  Read from the venue settings deliberately, rather than given a second home
   *  of its own. It is the council's surcharge for a card taken in the app, and
   *  a product with two numbers for that is a product where they disagree the
   *  first time somebody changes one. If a council ever genuinely needs a
   *  different surcharge for permits, this single method is where it splits. */
  private async cardSurchargePct(council: string): Promise<number> {
    const s = (await this.tenant.query<any>(council,
      `SELECT card_surcharge_pct AS pct FROM property.venue_settings LIMIT 1`).catch(() => [] as any[]))[0];
    const pct = Number(s?.pct);
    return Number.isFinite(pct) && pct > 0 ? pct : 0;
  }

  /* =========================================================================
   *  THE PERMIT'S OWN HISTORY
   *
   *  Permits were the one register in this product with no event trail. That was
   *  survivable while only officers could change a permit, because every change
   *  had a signed-in user behind it. It stops being survivable the moment an
   *  applicant can edit their own application after lodging it: an application
   *  somebody may change after an officer has read it is only safe if the file
   *  says what changed and who changed it.
   *
   *  Deliberately the same shape as property.venue_booking_event, down to the
   *  column names, so the two timelines read the same way. Best-effort, like the
   *  venue one: a history write must never be the thing that fails an edit the
   *  resident has already been told went through.
   * =======================================================================*/
  async logPermitEvent(council: string, user: string | null, permitId: string, eventType: string, detail?: string | null, actorName?: string | null) {
    try {
      await this.tenant.withUser(council, user, async (c) => {
        const me = user ? (await c.query(`SELECT display_name FROM platform.app_user WHERE id=$1`, [user])).rows[0] : null;
        await c.query(
          `INSERT INTO property.permit_event (permit_id, event_type, detail, actor_user_id, actor_name)
           VALUES ($1,$2,$3,$4,$5)`,
          [permitId, eventType, detail ? String(detail).slice(0, 2000) : null, user, me?.display_name || actorName || null]);
      });
    } catch { /* history is best-effort and never fails the thing it records */ }
  }

  /** The activity trail for one permit, newest first. */
  async permitHistory(council: string, id: string) {
    return this.tenant.query<any>(council,
      `SELECT id, event_type AS "eventType", detail, actor_name AS "actor", created_at AS "at"
         FROM property.permit_event WHERE permit_id=$1 ORDER BY created_at DESC, id DESC`, [id]);
  }

  /* =========================================================================
   *  WHETHER THE APPLICANT MAY STILL EDIT THIS APPLICATION
   *
   *  ONE place decides it, because this is the kind of rule that goes wrong by
   *  being written twice: the screen asks the same method the write enforces, so
   *  "the app offered an Edit button and the server refused the edit" is not a
   *  state this can reach.
   *
   *  Two conditions, and the reason for each:
   *
   *    THE FEE IS NOT PAID. Somebody who has paid for a permit has bought the
   *    thing described on it. Letting them then change the description, the
   *    place or the answers would let them pay for one permit and hold another.
   *
   *    THE COUNCIL HAS NOT DECIDED IT. Lodged and under review are both still
   *    "being looked at". Approved, issued, active, refused, cancelled and
   *    expired are all decisions, and a decision is made on the words that were
   *    in front of the officer. Rewriting those words afterwards would leave a
   *    file showing an approval of something nobody approved.
   *
   *  A permit with no fee at all is therefore editable right up to the decision,
   *  which is the whole window it has: there is no payment to close it.
   *
   *  `reason` is what the resident is told, in the second person, because a
   *  refusal with no reason sends them to the telephone, which is the thing this
   *  feature exists to stop.
   * =======================================================================*/
  static readonly APPLICANT_EDITABLE_STATUSES = ['draft', 'lodged', 'under_review'];

  async applicantEditability(council: string, id: string): Promise<{ canEdit: boolean; reason: string | null; status: string; feePaid: boolean }> {
    const p = (await this.tenant.query<any>(council,
      `SELECT p.status,
              (SELECT count(*)::int FROM property.permit_fee f WHERE f.permit_id=p.id AND f.is_paid) AS paid_fees
         FROM property.permit p WHERE p.id=$1`, [id]))[0];
    if (!p) throw new NotFoundException('Permit not found');
    const feePaid = Number(p.paid_fees) > 0;
    if (feePaid) {
      return { canEdit: false, feePaid, status: p.status,
        reason: 'This permit has been paid for, so it can no longer be changed here. Contact the council if something on it is wrong and they will amend it for you.' };
    }
    if (!PermitsService.APPLICANT_EDITABLE_STATUSES.includes(p.status)) {
      const word = p.status === 'cancelled' ? 'cancelled' : 'decided';
      return { canEdit: false, feePaid, status: p.status,
        reason: `The council has already ${word} this application, so it can no longer be changed here. Contact the council if something on it is wrong.` };
    }
    return { canEdit: true, feePaid, status: p.status, reason: null };
  }

  /* =========================================================================
   *  WHETHER THE APPLICANT MAY STILL WITHDRAW THIS APPLICATION
   *
   *  A narrower question than editing, and a different one. Editing is about
   *  the words; withdrawing is about whether the thing exists at all.
   *
   *  THE LINE IS THE ISSUE OF THE PERMIT, not the payment. An application, right
   *  up to and including one the council has approved but not yet issued, is a
   *  request the applicant is entitled to take back: they decided not to do the
   *  works. Once it has been ISSUED it is a live permission, policed against,
   *  possibly with conditions, an inspection booked or a bond held, and handing
   *  it back is a council action rather than a self-service one. So an issued or
   *  active permit says to contact the council, and says why.
   *
   *  A PAID FEE DOES NOT BLOCK IT, which is the deliberate difference from the
   *  edit window. Somebody who has paid and then finds they do not need the
   *  permit is in the situation where withdrawing matters MOST, and a product
   *  that refuses them is a product that sends them to the telephone at exactly
   *  that moment. The money is not quietly kept either: the withdrawal says that
   *  a refund is the council's to make, the officer's screen shows the refund
   *  waiting with the amount on it, and the permit's history records both.
   * =======================================================================*/
  static readonly APPLICANT_WITHDRAWABLE_STATUSES = ['draft', 'lodged', 'under_review', 'approved'];

  async applicantWithdrawability(council: string, id: string): Promise<{ canWithdraw: boolean; reason: string | null; status: string; paidToRefund: number }> {
    const p = (await this.tenant.query<any>(council,
      `SELECT p.status,
              COALESCE((SELECT sum(t.amount - t.refunded_amount) FROM property.payment_transaction t
                         WHERE t.module_code='permits' AND t.source_record_id=p.id
                           AND t.action='payment' AND t.status='approved'), 0) AS paid
         FROM property.permit p WHERE p.id=$1`, [id]))[0];
    if (!p) throw new NotFoundException('Permit not found');
    const paidToRefund = round2(Number(p.paid || 0));
    if (p.status === 'cancelled') {
      return { canWithdraw: false, paidToRefund, status: p.status, reason: 'This application has already been withdrawn.' };
    }
    if (!PermitsService.APPLICANT_WITHDRAWABLE_STATUSES.includes(p.status)) {
      const live = ['issued', 'active'].includes(p.status);
      return { canWithdraw: false, paidToRefund, status: p.status,
        reason: live
          ? 'This permit has been issued, so it can no longer be withdrawn here. Contact the council if you no longer need it and they will cancel it for you.'
          : 'This application can no longer be withdrawn here. Contact the council if you need to discuss it.' };
    }
    return { canWithdraw: true, paidToRefund, status: p.status, reason: null };
  }

  /**
   * The applicant withdraws their own application.
   *
   * It becomes a cancelled permit, which is the status the register already has
   * for "this is not going ahead" and the one the staff cancel uses, so a
   * withdrawn application behaves like a cancelled one everywhere downstream:
   * its fee stops being collectable (`permitFinance.canPay` already refuses a
   * cancelled permit), it drops out of the open work, and it keeps its number
   * and its file.
   *
   * WHO withdrew it is not left to be inferred from the status. The reason
   * recorded on the permit begins with the applicant's own words where they gave
   * any, and the history says "Withdrawn by the applicant" with their name,
   * because "cancelled" on its own does not tell the officer who opens it
   * tomorrow whether the council did this or the resident did.
   */
  async withdrawByApplicant(council: string, user: string | null, id: string, dto: any = {}, actorName?: string | null) {
    const check = await this.applicantWithdrawability(council, id);
    if (!check.canWithdraw) throw new BadRequestException(check.reason || 'This application can no longer be withdrawn.');
    const reason = String(dto?.reason || '').trim().slice(0, 500);
    const out = await this.tenant.withUser(council, user, async (c) => {
      /* Re-checked under the lock, for the same reason the edit is: between the
         screen asking and this arriving, an officer can have issued it. */
      const row = (await c.query(`SELECT status FROM property.permit WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!row) throw new NotFoundException('Permit not found');
      if (row.status === 'cancelled') throw new BadRequestException('This application has already been withdrawn.');
      if (!PermitsService.APPLICANT_WITHDRAWABLE_STATUSES.includes(row.status)) {
        throw new BadRequestException('This permit has been issued, so it can no longer be withdrawn here. Contact the council if you no longer need it and they will cancel it for you.');
      }
      await c.query(
        `UPDATE property.permit SET status='cancelled', refused_reason=$2, updated_by=$3, updated_at=now() WHERE id=$1`,
        [id, `Withdrawn by the applicant${reason ? `: ${reason}` : ''}`, user]);
      return { id, withdrawn: true, paidToRefund: check.paidToRefund };
    });
    await this.logPermitEvent(council, user, id, 'Withdrawn by the applicant',
      (reason || 'No reason given')
      + (check.paidToRefund > 0.005 ? ` · ${this.money(check.paidToRefund)} has been paid and is waiting to be refunded` : ''),
      actorName || null);
    return out;
  }

  /**
   * The APPLICANT edits their own lodged application.
   *
   * Separate from `savePermit` on purpose, and not a thin wrapper over it.
   * savePermit's update branch writes every column from the dto with no COALESCE
   * and does not touch custom_data at all, which is the right shape for a staff
   * form that always posts the whole record and the wrong shape for anything
   * else: a caller that omitted a field would blank it, and a caller that sent
   * intake answers would be silently ignored. This product has a rule about that
   * (a draft edit must never drop a saved field) and this is where it applies
   * hardest, because the thing being edited is somebody's application.
   *
   * So: every field is COALESCEd, and custom_data is MERGED rather than
   * replaced, so an app that posts only the question it changed keeps the other
   * eleven answers.
   *
   * THE WINDOW IS RE-CHECKED INSIDE THE TRANSACTION, with the permit row locked.
   * `applicantEditability` above is what the screen asks, and between the screen
   * asking and the save arriving the fee can be receipted at the counter or an
   * officer can approve it. Checking only outside the transaction would let a
   * save that began a second before an approval land a second after it.
   */
  async editByApplicant(council: string, user: string | null, id: string, dto: any = {}, actorName?: string | null) {
    const changed: string[] = [];
    const out = await this.tenant.withUser(council, user, async (c) => {
      const row = (await c.query(
        `SELECT p.id, p.status, p.location, p.description, p.holder_reference, p.property_id, p.custom_data,
                (SELECT count(*)::int FROM property.permit_fee f WHERE f.permit_id=p.id AND f.is_paid) AS paid_fees
           FROM property.permit p WHERE p.id=$1 FOR UPDATE`, [id])).rows[0];
      if (!row) throw new NotFoundException('Permit not found');
      if (Number(row.paid_fees) > 0) {
        throw new BadRequestException('This permit has been paid for, so it can no longer be changed here. Contact the council if something on it is wrong and they will amend it for you.');
      }
      if (!PermitsService.APPLICANT_EDITABLE_STATUSES.includes(row.status)) {
        const word = row.status === 'cancelled' ? 'cancelled' : 'decided';
        throw new BadRequestException(`The council has already ${word} this application, so it can no longer be changed here. Contact the council if something on it is wrong.`);
      }

      /* The merge, and what counts as "named". `undefined` means the caller did
         not mention the field and the stored value stands. An empty string means
         the resident cleared the box, which is a change and is stored as NULL.
         The two are different answers to different questions and were the whole
         bug in the venue edit path a fortnight ago. */
      const named = (v: any) => v !== undefined;
      const text = (v: any, max: number) => { const s = String(v ?? '').trim(); return s ? s.slice(0, max) : null; };
      const nextLocation = named(dto.location) ? text(dto.location, 300) : row.location;
      const nextDescription = named(dto.description) ? text(dto.description, 2000) : row.description;
      const nextHolderRef = named(dto.holderReference) ? text(dto.holderReference, 100) : row.holder_reference;
      const nextProperty = named(dto.propertyId) ? (dto.propertyId || null) : row.property_id;
      const held = row.custom_data && typeof row.custom_data === 'object' ? row.custom_data : {};
      const nextCustom = dto.customData && typeof dto.customData === 'object' ? { ...held, ...dto.customData } : held;

      if (nextLocation !== row.location) changed.push('location');
      if (nextDescription !== row.description) changed.push('description');
      if (nextHolderRef !== row.holder_reference) changed.push('reference');
      if (String(nextProperty || '') !== String(row.property_id || '')) changed.push('property');
      for (const k of Object.keys(dto.customData && typeof dto.customData === 'object' ? dto.customData : {})) {
        if (String(held[k] ?? '') !== String(nextCustom[k] ?? '')) changed.push(k);
      }

      await c.query(
        `UPDATE property.permit SET location=$2, description=$3, holder_reference=$4, property_id=$5,
                custom_data=$6::jsonb, updated_by=$7, updated_at=now() WHERE id=$1`,
        [id, nextLocation, nextDescription, nextHolderRef, nextProperty, JSON.stringify(nextCustom), user]);
      return { id, changed };
    });
    /* Outside the transaction, because the history is best-effort and must not
       be able to roll back an edit the resident has been told succeeded. Named
       fields only: an officer scanning the file needs to know WHAT the applicant
       changed, and "the applicant edited this" tells them to go and diff it
       themselves. The values are not repeated here; the record holds them. */
    await this.logPermitEvent(council, user, id,
      'Edited by the applicant',
      changed.length ? `Changed: ${changed.join(', ')}` : 'Saved with no changes',
      actorName || null);
    return out;
  }

  /**
   * What is owing on one permit, what has been paid, and whether a card can be
   * taken for it. The staff finance panel and the resident's Pay screen read the
   * same method, so the two can never be looking at different numbers.
   */
  async permitFinance(council: string, id: string) {
    const permit = (await this.tenant.query<any>(council,
      `SELECT p.id, p.permit_number AS "permitNumber", p.status, p.applicant_customer_id AS "applicantCustomerId",
              p.applicant_name AS "applicantName", t.name AS "typeName"
         FROM property.permit p JOIN property.permit_type t ON t.id=p.permit_type_id
        WHERE p.id=$1`, [id]))[0];
    if (!permit) throw new NotFoundException('Permit not found');
    const fees = await this.tenant.query<any>(council,
      `SELECT f.id, f.description, f.amount, f.is_paid AS "isPaid", f.paid_date AS "paidDate"
         FROM property.permit_fee f WHERE f.permit_id=$1 ORDER BY f.created_at`, [id]);
    const payments = await this.tenant.query<any>(council,
      `SELECT t.id, t.council_receipt AS "councilReceipt", t.action, t.status, t.amount,
              t.surcharge_amount AS "surchargeAmount", t.method, t.gateway_code AS "gateway",
              t.card_type AS "cardType", t.card_last4 AS "cardLast4", t.processed_on AS "processedOn",
              /* How much of this payment has already been given back, which is
                 what makes a second refund of the same receipt refusable. */
              t.refunded_amount AS "refundedAmount", (t.amount - t.refunded_amount) AS "refundable",
              t.is_bond AS "isBond", t.notes
         FROM property.payment_transaction t
        WHERE t.module_code='permits' AND t.source_record_id=$1
        ORDER BY t.processed_on DESC`, [id]);
    const outstanding = round2(fees.filter((f) => !f.isPaid).reduce((n, f) => n + Number(f.amount || 0), 0));
    const pct = await this.cardSurchargePct(council);
    /* A cancelled permit's fee is not collected: the thing it was for is not
       happening. Everything else with money owing on it can be paid, including a
       permit still being assessed — councils take the application fee up front,
       which is the commonest permit payment there is. */
    const canPay = permit.status !== 'cancelled' && outstanding > 0.005;
    /* WHAT COULD STILL BE GIVEN BACK. An approved payment carries how much of
       itself has already been refunded, so the refundable figure is the sum of
       what is left on each, and it is not the same as what was paid: a council
       that has already returned half of a $150 fee can return $75 and no more.
       Surcharges are deliberately not refundable here: the card company keeps
       the surcharge, so a council returning it would be out of pocket, which is
       why it is carried on the receipt and out of the journal in the first
       place. The officer can still refund it as an amount if they choose to. */
    const refundable = round2(payments
      .filter((t) => t.action === 'payment' && t.status === 'approved')
      .reduce((n, t) => n + Math.max(0, Number(t.amount || 0) - Number(t.refundedAmount || 0)), 0));
    return {
      permit, fees, payments, outstanding, canPay,
      refundable, canRefund: refundable > 0.005,
      cardSurchargePct: pct,
      surcharge: pct > 0 ? round2(outstanding * pct / 100) : 0,
      totalToCharge: round2(outstanding + (pct > 0 ? round2(outstanding * pct / 100) : 0)),
    };
  }

  /**
   * Give a permit payment back.
   *
   * The refund itself is PaymentsService's, which is the point: the reversing
   * journal, the "this payment has already been refunded" guard, the row lock
   * that stops two officers refunding the same receipt twice, and the receipt
   * number all come from the one place every other module's refund goes
   * through. Nothing about money is re-implemented here.
   *
   * What IS here is the part that belongs to permits: which payment, and what it
   * means for the fee afterwards.
   *
   *   WHICH PAYMENT. The officer can name one, and it is checked to be against
   *   this permit rather than trusted; with none named, the most recent payment
   *   with something left on it is taken, which is the one they mean when a
   *   permit has been paid once.
   *
   *   WHAT IT MEANS FOR THE FEE. A refund of the WHOLE payment reopens the fees
   *   that payment settled: the permit owes again, the register shows it owing,
   *   and the resident can pay it again. A PART refund does not, and that is
   *   deliberate rather than an omission: a permit fee is paid in full, so a
   *   part refund is the council returning some of a settled fee (a pro rata, a
   *   goodwill) and not a fee becoming half unpaid. Marking it unpaid would make
   *   the permit demand the whole fee a second time.
   */
  async refundPayment(council: string, user: string | null, id: string, dto: any = {}) {
    const fin = await this.permitFinance(council, id);
    const candidates = (fin.payments || []).filter((t: any) => t.action === 'payment' && t.status === 'approved'
      && Number(t.amount || 0) - Number(t.refundedAmount || 0) > 0.005);
    if (!candidates.length) throw new BadRequestException('There is nothing left to refund on this permit.');
    let target = candidates[0];                       // permitFinance orders newest first
    if (dto.transactionId) {
      const named = candidates.find((t: any) => String(t.id) === String(dto.transactionId));
      if (!named) throw new NotFoundException('That payment is not one of this permit’s, or has already been refunded.');
      target = named;
    }
    const refund = await this.payments.refund(council, user, target.id, {
      amount: dto.amount != null && dto.amount !== '' ? Number(dto.amount) : undefined,
      reason: dto.reason || `Refund of permit fee — ${fin.permit.permitNumber}`,
    });
    const refunded = round2(Number(refund?.refunded ?? dto.amount ?? target.amount));
    /* "Whole" means the PAYMENT is now fully refunded, not that this one call
       returned the whole of it. Written the second way, a council that gave back
       $20 of a $120 fee and then the remaining $100 had returned every cent and
       the permit still showed as paid: neither call looked like the whole
       payment on its own. What had already gone back is on the transaction, so
       this adds the two. */
    const whole = round2(Number(target.refundedAmount || 0) + refunded) >= round2(Number(target.amount)) - 0.005;
    if (whole) {
      await this.tenant.withUser(council, user, async (c) => {
        await c.query(
          `UPDATE property.permit_fee SET is_paid=false, paid_date=NULL, payment_transaction_id=NULL
            WHERE permit_id=$1 AND payment_transaction_id=$2`, [id, target.id]);
      });
    }
    await this.logPermitEvent(council, user, id, 'Refund issued',
      `${this.money(refunded)} returned against receipt ${target.councilReceipt}`
      + (whole ? ', and the fee is outstanding again' : ', part of the payment')
      + (dto.reason ? ` · ${String(dto.reason).trim().slice(0, 300)}` : ''));
    return { refunded, whole, finance: await this.permitFinance(council, id) };
  }

  /**
   * Take a card for everything outstanding on a permit, and receipt it exactly as
   * the counter would.
   *
   * The card details reach the gateway in memory only. What is stored is what is
   * stored for every other card receipt in this product: the card type and the
   * last four digits, on the receipt. A declined card is recorded as a declined
   * attempt and raises, so the resident is told rather than left looking at an
   * unchanged screen.
   */
  async takeCardPayment(council: string, user: string | null, id: string, dto: any = {}) {
    const fin = await this.permitFinance(council, id);
    if (!fin.canPay) throw new BadRequestException('There is nothing to pay on this permit right now.');
    const owing = fin.outstanding;
    if (dto?.amount != null && dto.amount !== '' && Math.abs(round2(Number(dto.amount)) - owing) > 0.005) {
      throw new BadRequestException(`A permit fee is paid in full. The amount outstanding is $${owing.toFixed(2)}.`);
    }
    const pan = String(dto?.cardNumber || '').replace(/\D/g, '');
    const hosted = hostedFrom(dto);
    if (pan.length < 12 && !hosted.hosted && !hosted.hostedReference) throw new BadRequestException('Enter your card number to pay.');
    const surcharge = fin.surcharge;

    const auth = await this.gateway.authoriseCard(council, {
      gatewayCode: dto.gateway || dto.gatewayCode || undefined,
      amount: round2(owing + surcharge),
      cardNumber: pan, ...hosted, cvn: dto.cvn || dto.cardCvn,
      expiryMonth: dto.expiryMonth, expiryYear: dto.expiryYear,
      cardHolder: dto.cardHolder || fin.permit.applicantName || null,
      crn: fin.permit.permitNumber, reference: fin.permit.permitNumber,
    });
    if (!auth.approved) {
      /* The declined attempt is recorded before it is raised, because "my card was
         refused" is a thing a resident rings about and an officer has to be able
         to see that it reached the bank at all. It is NOT posted to the ledger:
         no money moved. */
      await this.tenant.withUser(council, user, async (c) => {
        const receipt = (await c.query(`SELECT meta.next_sequence_value('PAYMENT_RECEIPT_NUMBER') AS v`)).rows[0].v;
        await c.query(
          `INSERT INTO property.payment_transaction
             (council_receipt, action, status, customer_id, payment_for, regarding, module_code, source_record_id,
              amount, surcharge_amount, gst_amount, is_bond, method, gateway_code, card_type, card_last4,
              gateway_response_code, gateway_response_text, processed_on, created_by)
           VALUES ($1,'payment','declined',$2,$3,$4,'permits',$5,$6,$7,0,false,'card',$8,$9,$10,$11,$12,now(),$13)`,
          [receipt, dto.paidByCustomerId || fin.permit.applicantCustomerId || null,
            `Permit fee — ${fin.permit.permitNumber}`.slice(0, 200), fin.permit.permitNumber, id,
            owing, surcharge, auth.gatewayCode, auth.cardType, auth.cardLast4,
            auth.responseCode, auth.responseText, user]);
      });
      throw new BadRequestException(auth.responseText || 'The card was declined.');
    }

    return this.tenant.withUser(council, user, async (c) => {
      /* Re-read the unpaid fees INSIDE the transaction. Between the finance read
         above and here an officer could have receipted one at the counter, and
         paying it twice is the one outcome a resident would actually notice. */
      const unpaid = (await c.query(
        `SELECT f.id, f.description, f.amount, fe.gl_account_code AS gl
           FROM property.permit_fee f
           LEFT JOIN property.permit p ON p.id=f.permit_id
           LEFT JOIN property.permit_type t ON t.id=p.permit_type_id
           LEFT JOIN property.fee fe ON fe.id=t.fee_id
          WHERE f.permit_id=$1 AND NOT f.is_paid FOR UPDATE OF f`, [id])).rows;
      const amount = round2(unpaid.reduce((n: number, f: any) => n + Number(f.amount || 0), 0));
      if (!(amount > 0.005)) throw new BadRequestException('There is nothing to pay on this permit right now.');

      const receipt = (await c.query(`SELECT meta.next_sequence_value('PAYMENT_RECEIPT_NUMBER') AS v`)).rows[0].v;
      /* One journal for the receipt, with a credit line per fee so each lands on
         the revenue account its own fee is configured against. The surcharge is
         NOT revenue: it is money the council collects and hands to the bank, so it
         is carried on the receipt and out of this journal, exactly as it is for a
         rates card payment. */
      const lines: any[] = [{ accountCode: '1100', debit: amount, credit: 0 }];
      for (const f of unpaid) lines.push({ accountCode: f.gl || '4400', debit: 0, credit: round2(Number(f.amount || 0)) });
      const jr = await this.finance.postSubledgerJournal(c, user, {
        narration: `Receipt ${receipt} — ${fin.permit.permitNumber} — permit fee`.slice(0, 200),
        source: 'payment',
        lines,
      });
      const pt = await c.query(
        `INSERT INTO property.payment_transaction
           (council_receipt, action, status, customer_id, payment_for, regarding, module_code, source_record_id,
            amount, surcharge_amount, gst_amount, is_bond, method, gateway_code, card_type, card_last4,
            auth_code, bank_receipt, bank_trans_no, gateway_response_code, gateway_response_text,
            processed_on, gl_journal_id, notes, created_by)
         VALUES ($1,'payment','approved',$2,$3,$4,'permits',$5,$6,$7,0,false,'card',$8,$9,$10,$11,$12,$13,$14,$15,now(),$16,$17,$18)
         RETURNING id, council_receipt AS "councilReceipt", amount, surcharge_amount AS "surchargeAmount"`,
        [receipt, dto.paidByCustomerId || fin.permit.applicantCustomerId || null,
          `Permit fee — ${fin.permit.permitNumber}`.slice(0, 200), fin.permit.permitNumber, id,
          amount, surcharge, auth.gatewayCode, auth.cardType, auth.cardLast4,
          auth.authCode || null, auth.bankReceipt || null, auth.bankTransNo || null,
          auth.responseCode || null, auth.responseText || null, jr?.id || null,
          dto.notes || null, user]);
      const paymentId = pt.rows[0].id;
      for (const f of unpaid) {
        await c.query(`UPDATE property.permit_fee SET is_paid=true, paid_date=current_date, payment_transaction_id=$2 WHERE id=$1`, [f.id, paymentId]);
      }
      return {
        id: paymentId, councilReceipt: pt.rows[0].councilReceipt,
        permitId: id, permitNumber: fin.permit.permitNumber,
        amount, surcharge, charged: round2(amount + surcharge),
        cardType: auth.cardType, cardLast4: auth.cardLast4,
        authCode: auth.authCode || null, gateway: auth.gatewayCode,
        feesPaid: unpaid.length,
      };
    });
  }

  /** Mark a permit fee paid by recording a receipt in the unified Payments
   *  register (Dr Cash at Bank / Cr User Charges & Fees) — so a permit fee shows
   *  up alongside every other receipt and reconciles to the GL. */
  async markFeePaid(council: string, user: string | null, feeId: string, dto: { paidDate?: string; method?: string; customerId?: string } = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const fee = (await c.query(
        `SELECT f.*, p.permit_number, p.applicant_customer_id, t.name AS type_name
           FROM property.permit_fee f JOIN property.permit p ON p.id=f.permit_id JOIN property.permit_type t ON t.id=p.permit_type_id WHERE f.id=$1`, [feeId])).rows[0];
      if (!fee) throw new NotFoundException('Fee not found');
      if (fee.is_paid) throw new BadRequestException('This fee is already receipted.');
      const amount = round2(fee.amount);
      const revenueAccount = fee.gl_account_code || '4400';   // the fee's linked GL revenue account
      await c.query(`UPDATE property.permit_fee SET is_paid=true, paid_date=COALESCE($2,current_date) WHERE id=$1`, [feeId, dto.paidDate || null]);
      let paymentId: string | null = null;
      if (amount > 0) {
        const receipt = (await c.query(`SELECT meta.next_sequence_value('PAYMENT_RECEIPT_NUMBER') AS v`)).rows[0].v;
        const paymentFor = `Permit fee — ${fee.description}`.slice(0, 200);
        const jr = await this.finance.postSubledgerJournal(c, user, {
          date: dto.paidDate || undefined,
          narration: `Receipt ${receipt} — ${fee.permit_number} — ${fee.description}`.slice(0, 200),
          source: 'payment',
          lines: [
            { accountCode: '1100', debit: amount, credit: 0 },
            { accountCode: revenueAccount, debit: 0, credit: amount },
          ],
        });
        const pt = await c.query(
          `INSERT INTO property.payment_transaction
             (council_receipt, action, status, customer_id, payment_for, regarding, module_code, source_record_id,
              amount, gst_amount, is_bond, method, gateway_code, processed_on, gl_journal_id, created_by)
           VALUES ($1,'payment','approved',$2,$3,$4,'permits',$5,$6,0,false,$7,'COUNTER',COALESCE($8::timestamptz, now()),$9,$10)
           RETURNING id`,
          [receipt, dto.customerId || fee.applicant_customer_id || null, paymentFor, fee.permit_number, fee.permit_id, amount, dto.method || 'other', dto.paidDate || null, jr?.id || null, user]);
        paymentId = pt.rows[0].id;
        await c.query(`UPDATE property.permit_fee SET payment_transaction_id=$2 WHERE id=$1`, [feeId, paymentId]);
      }
      return { id: feeId, paid: true, paymentTransactionId: paymentId };
    });
  }
  private async recomputeFeeTotal(c: any, id: string) {
    await c.query(`UPDATE property.permit SET fee_total=(SELECT COALESCE(sum(amount),0) FROM property.permit_fee WHERE permit_id=$1) WHERE id=$1`, [id]);
  }

  // ---- Conditions ------------------------------------------------------------
  async addCondition(council: string, user: string | null, id: string, dto: any) {
    if (!dto.text) throw new BadRequestException('Enter the condition text');
    return this.tenant.withUser(council, user, async (c) => {
      const nextNo = (await c.query(`SELECT COALESCE(max(condition_number),0)+1 AS n FROM property.permit_condition WHERE permit_id=$1`, [id])).rows[0].n;
      const r = await c.query(`INSERT INTO property.permit_condition (permit_id, condition_number, text) VALUES ($1,$2,$3) RETURNING id`, [id, nextNo, dto.text]);
      return { id: r.rows[0].id, conditionNumber: nextNo };
    });
  }
  removeCondition(council: string, user: string | null, condId: string) {
    return this.tenant.withUser(council, user, async (c) => { await c.query(`DELETE FROM property.permit_condition WHERE id=$1`, [condId]); return { removed: true }; });
  }

  // ---- Inspections -----------------------------------------------------------
  async saveInspection(council: string, user: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        await c.query(`UPDATE property.permit_inspection SET inspection_type=$2, scheduled_date=$3, completed_date=$4, outcome=$5, officer_name=$6, notes=$7 WHERE id=$1`,
          [dto.id, dto.inspectionType || null, dto.scheduledDate || null, dto.completedDate || null, dto.outcome || null, dto.officerName || null, dto.notes || null]);
        return { id: dto.id };
      }
      const r = await c.query(`INSERT INTO property.permit_inspection (permit_id, inspection_type, scheduled_date, completed_date, outcome, officer_name, notes) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [id, dto.inspectionType || null, dto.scheduledDate || null, dto.completedDate || null, dto.outcome || null, dto.officerName || null, dto.notes || null]);
      return { id: r.rows[0].id };
    });
  }
  removeInspection(council: string, user: string | null, inspId: string) {
    return this.tenant.withUser(council, user, async (c) => { await c.query(`DELETE FROM property.permit_inspection WHERE id=$1`, [inspId]); return { removed: true }; });
  }

  // ---- Custom fields ---------------------------------------------------------
  async saveCustomFields(council: string, user: string | null, id: string, customData: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.permit SET custom_data = COALESCE(custom_data,'{}'::jsonb) || $2::jsonb, updated_by=$3 WHERE id=$1 RETURNING custom_data AS "customData"`,
        [id, JSON.stringify(customData || {}), user]);
      if (!r.rows[0]) throw new NotFoundException('Permit not found');
      return r.rows[0];
    });
  }
}
