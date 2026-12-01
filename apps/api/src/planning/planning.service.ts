import { Injectable, BadRequestException, NotFoundException, Logger } from '@nestjs/common';
import { hostedFrom } from '../payments/hosted';
import { TenantService } from '../database/tenant.service';
import { AgencyExchangeService } from '../exchange/agency-exchange.service';
import { FinanceService } from '../finance/finance.service';
import { secrets } from '../identity/secret-store';
import { SecretUnavailableError } from '../identity/secret-vault';
// Importing this file is what REGISTERS the planning-portal key as a protected
// secret, so the one-time conversion, the key rotation and the secrets health
// report all cover it. Read planning-secret.ts before changing anything here
// that touches `api_key`.
import { PLANNING_PORTAL_API_KEY } from './planning-secret';
// What the council sent becomes a document on the file. See
// correspondence.service.ts for why a timeline row on its own is not a record of
// a notification, and db/migrations/0226 for the column that links the two.
import { CorrespondenceKind, CorrespondenceService } from '../correspondence/correspondence.service';
import { RegisterCount } from '../common/register-cap';

/* The ceiling the determination register applies, named once so the list read
   and the count endpoint beside it cannot drift apart. */
const REGISTER_CAP = 500;
/* THE CLASS FOLLOWS THE OUTCOME. FA450 classes development applications by what
 * HAPPENED to them — refused, approved subdivision, lapsed, significant — and
 * none of that is knowable when one is lodged, so the moment an application is
 * determined, withdrawn or lapses is the moment its whole file has to be
 * re-sentenced. See disposal/outcome-sentencing.service.ts; the dependency
 * points one way and disposal knows nothing about planning. */
import { OutcomeSentencingService } from '../disposal/outcome-sentencing.service';
/* The card and the refund. Both are the shared services every other module's
   money goes through: nothing about a card, a gateway or a reversing journal is
   re-implemented for planning. */
import { GatewayService } from '../payments/gateway.service';
import { PaymentsService } from '../payments/payments.service';

import { round2 } from '../common/money';
/* =============================================================================
 * PlanningService — Building & Planning / Development Assessment.
 *
 * A unified application register where the TYPE (DA / CDC / CC / OC / Subdivision
 * Certificate / s68 / s4.55 modification) drives the workflow, the NSW statutory
 * assessment clock, notification and fees. The application is lodged against a
 * property + applicant/owner, assessed through referrals / submissions /
 * conditions, and determined onto a public register.
 *
 * The statutory clock is the standout feature: net assessment days = calendar
 * days since lodgement, minus any accrued "stop the clock" days (time spent
 * awaiting further information). It is computed in SQL so a single value is
 * always consistent between the list, the detail and the dashboard watchlist.
 *
 * NSW Planning Portal (ePlanning). INBOUND: `portalIngest` is a real,
 * config-gated endpoint the Portal posts an application to; the PAN and the
 * lodgement source are stored and the application is created or updated
 * idempotently. OUTBOUND (ML-02, 13b): determinations, requests for further
 * information and status changes on an application with a PAN are queued to
 * the Planning Portal connection (exchange/agency-exchange.service.ts), which
 * is off until the council sets it up. Off, nothing is sent back, and the
 * settings screen says so, because a council that believed determinations
 * were flowing back would stop entering them itself.
 * ===========================================================================*/


/** dd/mm/yyyy, or '' — what a NSW council writes on a letter. Dates arrive from
 *  pg as strings (see tenant.service.ts) and may be absent. */
const auDate = (v: any): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(typeof v === 'string' ? v : (v instanceof Date ? v.toISOString() : ''));
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
};

/** How a party's role reads on a letter. The stored codes are for the database;
 *  'Property owner' is for the person holding the page. */
const ROLE_WORDS: Record<string, string> = {
  applicant: 'Applicant', owner: 'Property owner', builder: 'Builder', certifier: 'Certifier',
  surveyor: 'Surveyor', engineer: 'Engineer', architect: 'Architect', objector: 'Submitter', other: 'Interested party',
};

/** SQL expression: net statutory days elapsed, honouring stop-the-clock. */
/* Counted the application's way (migration 0343): calendar days, as NSW counts
   them, or business days from the day after lodgement, as a WA building permit
   is. For a calendar application this is exactly the subtraction it always was. */
const CLOCK_ELAPSED = `GREATEST(0, property.da_clock_days(a.days_basis, a.lodged_date, COALESCE(a.determination_date, current_date))
  - a.clock_stopped_days
  - CASE WHEN a.clock_stopped_since IS NOT NULL AND a.determination_date IS NULL
         THEN property.da_clock_days(a.days_basis, a.clock_stopped_since, current_date) ELSE 0 END)`;

@Injectable()
export class PlanningService {
  /** Retiring a credential is an event a council may have to account for later,
   *  so it is said once, at warn, with the council code. */
  private static readonly log = new Logger('PlanningService');
  constructor(
    private readonly tenant: TenantService,
    private readonly finance: FinanceService,
    private readonly correspondence: CorrespondenceService,
    private readonly outcomes: OutcomeSentencingService,
    private readonly gateway: GatewayService,
    private readonly payments: PaymentsService,
    private readonly exchange: AgencyExchangeService,
  ) {}

  /* ===========================================================================
   * THE PLANNING PORTAL, OUTBOUND (ML-02)
   *
   * An application that came from the Portal (it has a PAN) has its
   * determination, a request for further information and each status change
   * sent back, when the council has switched the Planning Portal connection on
   * under Administration, Integrations. The Portal's reference is stored on the
   * message and a failure is retried and shown on the application.
   * =========================================================================*/
  onModuleInit() {
    this.exchange.onOutcome('da_application', async (council, o) => {
      const what = o.kind === 'rfi' ? 'request for further information' : o.kind === 'status' ? 'status update' : o.kind;
      const note = o.status === 'accepted'
        ? `Sent to the NSW Planning Portal (${what}) and accepted${o.reference ? `, reference ${o.reference}` : ''}.`
        : `The NSW Planning Portal did not accept the ${what}: ${o.message || 'no reason given'}. Send it again from the application.`;
      await this.tenant.withUser(council, null, (c) => c.query(
        `INSERT INTO property.da_status_history (application_id, from_status_id, to_status_id, note, clock_day, changed_by)
         SELECT id, status_id, status_id, $2, NULL, NULL FROM property.da_application WHERE id = $1`, [o.subjectId, note])).catch(() => undefined);
    });
  }
  private async toPortal(council: string, user: string | null, id: string, kind: 'determination' | 'rfi' | 'status', key: string) {
    if (!(await this.exchange.isOn(council, 'planning_portal'))) return null;
    const [a] = await this.tenant.query<any>(council,
      `SELECT a.id, a.application_number, a.portal_reference, a.determination, a.determination_date::text AS determination_date, a.consent_date::text AS consent_date,
              a.lapse_date::text AS lapse_date, s.code AS status_code, s.name AS status_name,
              (SELECT note FROM property.da_status_history h WHERE h.application_id = a.id ORDER BY h.changed_at DESC LIMIT 1) AS last_note
         FROM property.da_application a LEFT JOIN property.da_status s ON s.id = a.status_id WHERE a.id = $1`, [id]).catch(() => [] as any[]);
    if (!a || !a.portal_reference) return null;
    const conditions = kind === 'determination'
      ? await this.tenant.query<any>(council, `SELECT condition_number AS number, category, title, text FROM property.da_condition WHERE application_id=$1 ORDER BY seq`, [id]).catch(() => [] as any[]) : [];
    const payload: any = { portalReference: a.portal_reference, councilReference: a.application_number, status: { code: a.status_code, name: a.status_name } };
    if (kind === 'determination') Object.assign(payload, { determination: a.determination, determinationDate: a.determination_date, consentDate: a.consent_date, lapseDate: a.lapse_date, conditions });
    if (kind === 'rfi') payload.request = a.last_note || 'Additional information requested';
    if (kind === 'status') payload.note = a.last_note || null;
    const q = await this.exchange.enqueue(council, user, { channel: 'planning_portal', kind, subjectType: 'da_application', subjectId: id, subjectLabel: a.application_number, key, payload });
    return q?.id || null;
  }

  /* ---------------------------------------------------------------------------
   * THE OUTCOME IS KNOWN — RE-SENTENCE THE FILE.
   *
   * Called after determination, withdrawal and lapse, and deliberately AFTER the
   * transaction that recorded the outcome has committed: the rules read the
   * register to answer what the application now IS, so they must see the
   * committed row rather than the one being written.
   *
   * NEVER FAILS THE ACTION. A determination is a statutory act with a clock and a
   * notice attached to it; a re-sentencing that could not run — the class list
   * not loaded, an outcome rule pointing at a class somebody switched off — must
   * not undo it or return an error to the officer who determined it. The file
   * stays on its lodgement class, which is where it already was, and the
   * re-sentence can be run again from the record. The failure is logged with the
   * application id so it is findable rather than silent.
   * ------------------------------------------------------------------------ */
  private async resentenceOnOutcome(council: string, user: string | null, applicationId: string): Promise<void> {
    try {
      await this.outcomes.apply(council, user, 'planning_application', applicationId);
    } catch (e: any) {
      PlanningService.log.warn(
        `Outcome sentencing did not run for application ${applicationId} (${council}): ${e?.message ?? e}. `
        + `The file keeps the class its application type is mapped to; re-run it from the record's Records tab.`);
    }
  }

  /* ---------------------------------------------------------------------------
   * WHAT AN OFFICER IS SENDING, AND WHAT IT IS FILED AS.
   *
   * `event` was already on the notify payload and was already ignored. It is now
   * what chooses the council's wording (property.document_template
   * .correspondence_kind, 0228) and the filing category the document is stored
   * under (property.attachment.field_code).
   *
   * The document TYPE is the second half of the classification key
   * (db/migrations/0214), so naming these separately is what lets a council
   * sentence "Notice of determination" differently from "Notification letter" if
   * their authority distinguishes them — and lets them do nothing at all, in
   * which case both inherit the development application's own mapping.
   *
   * An event nobody recognises falls back to a plain notification rather than
   * being refused: the send is the thing that matters, and a council that adds
   * an event to the payload before there is a template for it should still get
   * their notification recorded.
   * ------------------------------------------------------------------------ */
  private static readonly NOTIFY_EVENTS: Record<string, { kind: CorrespondenceKind; documentType: string }> = {
    notification:  { kind: 'da_notification',  documentType: 'Notification letter' },
    determination: { kind: 'da_determination', documentType: 'Notice of determination' },
    info_request:  { kind: 'da_info_request',  documentType: 'Request for further information' },
  };

  // ==========================================================================
  //  Reference data
  // ==========================================================================
  listStatuses(council: string) {
    return this.tenant.query(council,
      `SELECT id, code, name, stage, is_open AS "isOpen", is_final AS "isFinal", stops_clock AS "stopsClock",
              color, sort_order AS "sortOrder"
         FROM property.da_status WHERE is_active ORDER BY sort_order`);
  }
  listReferralBodies(council: string) {
    return this.tenant.query(council,
      `SELECT id, code, name, kind, email, is_concurrence AS "isConcurrence", default_days AS "defaultDays", sort_order AS "sortOrder"
         FROM property.da_referral_body WHERE is_active ORDER BY sort_order, name`);
  }
  listConditionLibrary(council: string, category?: string, includeInactive?: boolean) {
    const params: any[] = []; const where: string[] = [];
    if (!includeInactive) where.push('is_active');
    if (category) { params.push(category); where.push(`category=$${params.length}`); }
    return this.tenant.query(council,
      `SELECT id, code, category, title, text, is_active AS "isActive", sort_order AS "sortOrder"
         FROM property.da_condition_library ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY category, sort_order`, params);
  }
  async saveConditionLibrary(council: string, user: string | null, dto: any) {
    if (!dto.title) throw new BadRequestException('A condition needs a title');
    if (!dto.text) throw new BadRequestException('A condition needs its text');
    const cats = ['general', 'prior_to_cc', 'prior_to_oc', 'during_works', 'ongoing', 'prescribed'];
    const category = cats.includes(dto.category) ? dto.category : 'general';
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        const r = await c.query(
          `UPDATE property.da_condition_library SET code=COALESCE($2,code), category=$3, title=$4, text=$5, is_active=$6, sort_order=$7 WHERE id=$1`,
          [dto.id, dto.code || null, category, dto.title, dto.text, dto.isActive !== false, Number(dto.sortOrder ?? 100)]);
        if (!r.rowCount) throw new NotFoundException('Condition not found');
        return { id: dto.id };
      }
      // auto-generate a code if none supplied (CAT-N)
      let code = dto.code;
      if (!code) {
        const n = Number((await c.query(`SELECT count(*)+1 AS n FROM property.da_condition_library WHERE category=$1`, [category])).rows[0].n);
        code = `${category.toUpperCase().slice(0, 4)}-${n}`;
      }
      if ((await c.query(`SELECT id FROM property.da_condition_library WHERE code=$1`, [code])).rows[0]) throw new BadRequestException('A condition with that code already exists');
      const r = await c.query(
        `INSERT INTO property.da_condition_library (code, category, title, text, is_active, sort_order) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [code, category, dto.title, dto.text, dto.isActive !== false, Number(dto.sortOrder ?? 100)]);
      return { id: r.rows[0].id };
    });
  }
  /** Retire a library condition (soft delete — keeps it linked on past consents). */
  async removeConditionLibrary(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.da_condition_library SET is_active=false WHERE id=$1`, [id]);
      if (!r.rowCount) throw new NotFoundException('Condition not found');
      return { retired: id };
    });
  }

  // ---- application types (catalogue) ----------------------------------------
  listTypes(council: string) {
    return this.tenant.query(council,
      `SELECT t.id, t.code, t.prefix, t.name, t.category, t.statutory_days AS "statutoryDays",
              t.notification_required AS "notificationRequired", t.notification_days AS "notificationDays",
              t.requires_owner_consent AS "requiresOwnerConsent", t.default_fee AS "defaultFee",
              t.description, t.is_active AS "isActive", t.sort_order AS "sortOrder",
              t.jurisdiction, t.days_basis AS "daysBasis", t.advertised_days AS "advertisedDays",
              t.legislation, t.deemed_refusal AS "deemedRefusal",
              (SELECT count(*) FROM property.da_application a WHERE a.type_id=t.id) AS "applicationCount"
         FROM property.da_application_type t ORDER BY t.sort_order, t.name`);
  }
  async saveType(council: string, user: string | null, dto: any) {
    if (!dto.code) throw new BadRequestException('A type needs a code');
    if (!dto.name) throw new BadRequestException('A type needs a name');
    return this.tenant.withUser(council, user, async (c) => {
      if (dto.id) {
        const cur = (await c.query(`SELECT id FROM property.da_application_type WHERE id=$1`, [dto.id])).rows[0];
        if (!cur) throw new NotFoundException('Application type not found');
        await c.query(
          `UPDATE property.da_application_type SET prefix=$2, name=$3, category=$4, statutory_days=$5,
             notification_required=$6, notification_days=$7, requires_owner_consent=$8, default_fee=$9,
             description=$10, is_active=$11, sort_order=$12 WHERE id=$1`,
          [dto.id, dto.prefix || 'DA', dto.name, dto.category || 'development', Number(dto.statutoryDays ?? 40),
           dto.notificationRequired === true, Number(dto.notificationDays ?? 14), dto.requiresOwnerConsent !== false,
           Number(dto.defaultFee ?? 0), dto.description || null, dto.isActive !== false, Number(dto.sortOrder ?? 100)]);
        await this.saveTypeClock(c, dto.id, dto);
        return { id: dto.id };
      }
      const dup = (await c.query(`SELECT id FROM property.da_application_type WHERE code=$1`, [dto.code])).rows[0];
      if (dup) throw new BadRequestException('A type with that code already exists');
      const r = await c.query(
        `INSERT INTO property.da_application_type (code, prefix, name, category, statutory_days, notification_required,
           notification_days, requires_owner_consent, default_fee, description, is_active, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [dto.code, dto.prefix || 'DA', dto.name, dto.category || 'development', Number(dto.statutoryDays ?? 40),
         dto.notificationRequired === true, Number(dto.notificationDays ?? 14), dto.requiresOwnerConsent !== false,
         Number(dto.defaultFee ?? 0), dto.description || null, dto.isActive !== false, Number(dto.sortOrder ?? 100)]);
      await this.saveTypeClock(c, r.rows[0].id, dto);
      return { id: r.rows[0].id };
    });
  }
  /** How a type's clock counts (WP14.12): only what was sent changes, so a screen
      that knows nothing of these leaves them as they were. */
  private async saveTypeClock(c: any, id: string, dto: any) {
    if (dto.daysBasis !== undefined && !['calendar', 'business'].includes(dto.daysBasis)) {
      throw new BadRequestException('A type counts calendar days or business days.');
    }
    if (dto.jurisdiction !== undefined && dto.jurisdiction !== null && dto.jurisdiction !== '' && !['NSW', 'WA'].includes(String(dto.jurisdiction).toUpperCase())) {
      throw new BadRequestException('A type belongs to NSW, to WA, or to every state.');
    }
    const adv = dto.advertisedDays === undefined ? undefined : (dto.advertisedDays === null || dto.advertisedDays === '' ? null : Number(dto.advertisedDays));
    if (adv != null && (!Number.isInteger(adv) || adv < 1)) throw new BadRequestException('The advertised period is a whole number of days.');
    await c.query(
      `UPDATE property.da_application_type SET
         days_basis = COALESCE($2, days_basis),
         advertised_days = CASE WHEN $3::boolean THEN $4::int ELSE advertised_days END,
         legislation = CASE WHEN $5::boolean THEN $6 ELSE legislation END,
         deemed_refusal = COALESCE($7, deemed_refusal),
         jurisdiction = CASE WHEN $8::boolean THEN $9 ELSE jurisdiction END
       WHERE id=$1`,
      [id, dto.daysBasis ?? null, adv !== undefined, adv ?? null, dto.legislation !== undefined, dto.legislation || null,
       typeof dto.deemedRefusal === 'boolean' ? dto.deemedRefusal : null,
       dto.jurisdiction !== undefined, dto.jurisdiction ? String(dto.jurisdiction).toUpperCase() : null]);
  }

  // ==========================================================================
  //  Applications — register + detail
  // ==========================================================================
  listApplications(council: string, opts: { status?: string; typeId?: string; category?: string; stage?: string; q?: string; overdue?: string; open?: string } = {}) {
    const params: any[] = []; const where: string[] = [];
    if (opts.status) { params.push(opts.status); where.push(`s.code=$${params.length}`); }
    if (opts.typeId) { params.push(opts.typeId); where.push(`a.type_id=$${params.length}`); }
    if (opts.category) { params.push(opts.category); where.push(`a.category=$${params.length}`); }
    if (opts.stage) { params.push(opts.stage); where.push(`s.stage=$${params.length}`); }
    if (opts.open === 'true') where.push(`s.is_open`);
    if (opts.q) { params.push(`%${opts.q}%`); where.push(`(a.application_number ILIKE $${params.length} OR a.description ILIKE $${params.length} OR a.applicant_name ILIKE $${params.length} OR a.portal_reference ILIKE $${params.length} OR p.formatted_address ILIKE $${params.length})`); }
    const overdue = opts.overdue === 'true' ? `AND a.determination_date IS NULL AND ${CLOCK_ELAPSED} > a.statutory_days` : '';
    return this.tenant.query(council,
      `SELECT a.id, a.application_number AS "applicationNumber", a.category, a.source, a.portal_reference AS "portalReference",
              a.property_id AS "propertyId", a.applicant_customer_id AS "applicantCustomerId", a.owner_customer_id AS "ownerCustomerId",
              t.code AS "typeCode", t.name AS "typeName", s.code AS "statusCode", s.name AS "statusName",
              s.stage, s.color AS "statusColor", s.is_open AS "isOpen",
              a.description, a.applicant_name AS "applicantName", a.estimated_cost AS "estimatedCost",
              a.lodged_date AS "lodgedDate", a.determination, a.determination_date AS "determinationDate",
              a.officer_name AS "officerName", a.statutory_days AS "statutoryDays",
              p.formatted_address AS "propertyAddress",
              ${CLOCK_ELAPSED} AS "clockElapsed",
              (a.statutory_days - ${CLOCK_ELAPSED}) AS "clockRemaining",
              (a.determination_date IS NULL AND ${CLOCK_ELAPSED} > a.statutory_days) AS "isOverdue"
         FROM property.da_application a
         LEFT JOIN property.da_application_type t ON t.id=a.type_id
         LEFT JOIN property.da_status s ON s.id=a.status_id
         LEFT JOIN property.property p ON p.id=a.property_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ${overdue}
        ORDER BY a.lodged_date DESC NULLS LAST, a.created_at DESC`, params);
  }

  /** Applications recorded against a property (for the Property 360 view). */
  listByProperty(council: string, propertyId: string) {
    return this.tenant.query(council,
      `SELECT a.id, a.application_number AS "applicationNumber", t.name AS "typeName", s.name AS "statusName",
              s.color AS "statusColor", a.description, a.lodged_date AS "lodgedDate", a.determination,
              a.determination_date AS "determinationDate"
         FROM property.da_application a
         LEFT JOIN property.da_application_type t ON t.id=a.type_id
         LEFT JOIN property.da_status s ON s.id=a.status_id
        WHERE a.property_id=$1 OR a.id IN (SELECT application_id FROM property.da_application_property WHERE property_id=$1)
        ORDER BY a.lodged_date DESC NULLS LAST`, [propertyId]);
  }

  async getApplication(council: string, id: string) {
    const a = (await this.tenant.query<any>(council,
      `SELECT a.*, a.application_number AS "applicationNumber", a.portal_reference AS "portalReference",
              a.property_id AS "propertyId", a.applicant_customer_id AS "applicantCustomerId",
              a.owner_customer_id AS "ownerCustomerId", a.applicant_name AS "applicantName", a.owner_consent AS "ownerConsent",
              a.estimated_cost AS "estimatedCost", a.number_of_dwellings AS "numberOfDwellings",
              a.number_of_lots AS "numberOfLots", a.number_of_storeys AS "numberOfStoreys",
              a.lodged_date AS "lodgedDate", a.accepted_date AS "acceptedDate", a.statutory_days AS "statutoryDays",
              a.clock_stopped_days AS "clockStoppedDays", a.clock_stopped_since AS "clockStoppedSince",
              a.notification_start AS "notificationStart", a.notification_end AS "notificationEnd",
              a.determination_date AS "determinationDate", a.consent_date AS "consentDate", a.lapse_date AS "lapseDate",
              a.refusal_reason AS "refusalReason", a.fee_total AS "feeTotal", a.officer_name AS "officerName",
              a.assessing_officer_id AS "assessingOfficerId",
              ${CLOCK_ELAPSED} AS "clockElapsed",
              (a.statutory_days - ${CLOCK_ELAPSED}) AS "clockRemaining",
              (a.determination_date IS NULL AND ${CLOCK_ELAPSED} > a.statutory_days) AS "isOverdue",
              t.code AS "typeCode", t.name AS "typeName", t.category AS "typeCategory",
              t.notification_required AS "notificationRequired", t.requires_owner_consent AS "requiresOwnerConsent",
              s.code AS "statusCode", s.name AS "statusName", s.stage, s.color AS "statusColor",
              s.is_open AS "isOpen", s.is_final AS "isFinal", s.stops_clock AS "statusStopsClock",
              p.formatted_address AS "propertyAddress", p.property_number AS "propertyNumber",
              cust.full_name AS "applicantFullName", own.full_name AS "ownerFullName"
         FROM property.da_application a
         LEFT JOIN property.da_application_type t ON t.id=a.type_id
         LEFT JOIN property.da_status s ON s.id=a.status_id
         LEFT JOIN property.property p ON p.id=a.property_id
         LEFT JOIN property.customer cust ON cust.id=a.applicant_customer_id
         LEFT JOIN property.customer own ON own.id=a.owner_customer_id
        WHERE a.id=$1`, [id]))[0];
    if (!a) throw new NotFoundException('Application not found');
    a.referrals = await this.tenant.query(council,
      `SELECT r.id, r.body_name AS "bodyName", r.kind, r.is_concurrence AS "isConcurrence",
              r.referred_date AS "referredDate", r.due_date AS "dueDate", r.response, r.responded_date AS "respondedDate",
              r.comments, (r.response='pending' AND r.due_date IS NOT NULL AND r.due_date < current_date) AS "isOverdue"
         FROM property.da_referral r WHERE r.application_id=$1 ORDER BY r.referred_date, r.created_at`, [id]);
    a.conditions = await this.tenant.query(council,
      `SELECT id, seq, condition_number AS "conditionNumber", category, title, text
         FROM property.da_condition WHERE application_id=$1 ORDER BY seq`, [id]);
    a.submissions = await this.tenant.query(council,
      `SELECT id, submitter_name AS "submitterName", kind, received_date AS "receivedDate", summary,
              is_petition AS "isPetition", petition_count AS "petitionCount"
         FROM property.da_submission WHERE application_id=$1 ORDER BY received_date, created_at`, [id]);
    a.fees = await this.tenant.query(council,
      `SELECT f.id, f.description, f.amount, f.is_paid AS "isPaid", f.paid_date AS "paidDate",
              f.payment_transaction_id AS "paymentTransactionId", pt.council_receipt AS "paymentReceipt"
         FROM property.da_fee f
         LEFT JOIN property.payment_transaction pt ON pt.id=f.payment_transaction_id
        WHERE f.application_id=$1 ORDER BY f.created_at`, [id]);
    a.history = await this.tenant.query(council,
      `SELECT h.id, fs.name AS "fromStatus", ts.name AS "toStatus", h.note, h.clock_day AS "clockDay",
              h.changed_at AS "changedAt", u.display_name AS "changedBy"
         FROM property.da_status_history h
         LEFT JOIN property.da_status fs ON fs.id=h.from_status_id
         LEFT JOIN property.da_status ts ON ts.id=h.to_status_id
         LEFT JOIN platform.app_user u ON u.id=h.changed_by
        WHERE h.application_id=$1 ORDER BY h.changed_at`, [id]);
    a.properties = await this.tenant.query(council,
      `SELECT ap.id, ap.property_id AS "propertyId", ap.role, p.formatted_address AS "address", p.property_number AS "propertyNumber"
         FROM property.da_application_property ap LEFT JOIN property.property p ON p.id=ap.property_id
        WHERE ap.application_id=$1 ORDER BY (ap.role='subject') DESC, p.property_number`, [id]);
    a.parties = await this.tenant.query(council,
      `SELECT pt.id, pt.role, pt.customer_id AS "customerId", COALESCE(pt.name, c.full_name) AS name,
              pt.licence_number AS "licenceNumber", pt.email, pt.phone, pt.notify_preference AS "notifyPreference",
              pt.is_primary AS "isPrimary", c.customer_number AS "customerNumber",
              /* HOW this party got here. A party an officer typed in and a party
                 a resident claimed through the app are different evidence, and an
                 officer looking at the file is entitled to know which one is in
                 front of them — not least because the second one can be taken off
                 again if it is wrong. */
              pt.added_via AS "addedVia"
         FROM property.da_party pt LEFT JOIN property.customer c ON c.id=pt.customer_id
        WHERE pt.application_id=$1 ORDER BY pt.is_primary DESC, pt.role`, [id]);
    a.inspections = await this.tenant.query(council,
      `SELECT id, inspection_type AS "inspectionType", officer_id AS "officerId", officer_name AS "officerName",
              scheduled_date AS "scheduledDate", completed_date AS "completedDate", outcome, notes
         FROM property.da_inspection WHERE application_id=$1 ORDER BY COALESCE(scheduled_date, completed_date), created_at`, [id]);
    a.appeals = await this.tenant.query(council,
      `SELECT id, appeal_type AS "appealType", lodged_date AS "lodgedDate", court_reference AS "courtReference",
              hearing_date AS "hearingDate", grounds, outcome, outcome_date AS "outcomeDate", notes
         FROM property.da_appeal WHERE application_id=$1 ORDER BY lodged_date`, [id]);
    a.breaches = await this.tenant.query(council,
      `SELECT b.id, b.breach_type AS "breachType", b.description, b.officer_name AS "officerName",
              b.notified_date AS "notifiedDate", b.notice_served_date AS "noticeServedDate",
              b.rectified_date AS "rectifiedDate", b.outcome, b.is_resolved AS "isResolved",
              b.condition_id AS "conditionId", cn.condition_number AS "conditionNumber"
         FROM property.da_breach b LEFT JOIN property.da_condition cn ON cn.id=b.condition_id
        WHERE b.application_id=$1 ORDER BY b.created_at`, [id]);
    /* THE NOTICES SERVED ABOUT EACH BREACH, AND WHO THEY WERE SERVED ON (0231).
     * Two statements for the whole application rather than two per breach: an
     * application with six breaches would otherwise cost twelve round trips to
     * draw one tab. Attached to the breach the officer is already looking at. */
    {
      const notices = await this.breachNotices(council, id);
      for (const b of a.breaches as any[]) {
        b.notices = notices.filter((n: any) => n.breachId === b.id);
        b.noticesServed = b.notices.reduce((t: number, n: any) => t + n.documents, 0);
        b.noticesIncomplete = b.notices.reduce((t: number, n: any) => t + n.incomplete, 0);
      }
    }
    a.checklist = await this.tenant.query(council,
      `SELECT id, label, is_required AS "isRequired", is_satisfied AS "isSatisfied", note, sort_order AS "sortOrder"
         FROM property.da_checklist_item WHERE application_id=$1 ORDER BY sort_order`, [id]);
    a.checklistComplete = !(a.checklist as any[]).some((i: any) => i.isRequired && !i.isSatisfied);
    // Developer-contribution levies raised against this application (s7.11/s7.12),
    // so the linked contributions surface directly on the application read model.
    a.contributions = await this.tenant.query(council,
      `SELECT l.id, l.description, l.basis, l.amount, l.status, l.levied_date AS "leviedDate",
              l.paid_date AS "paidDate", p.code AS "planCode", p.name AS "planName"
         FROM property.contribution_levy l JOIN property.contribution_plan p ON p.id=l.plan_id
        WHERE l.application_id=$1 ORDER BY l.created_at`, [id]);
    return a;
  }

  // ---- Lodgement ------------------------------------------------------------
  /** Lodge a new application. The number is drawn from the shared sequence and
   *  prefixed by the type (DA-2026/0007). The clock starts at the lodged date. */
  async lodge(council: string, user: string | null, dto: any) {
    if (!dto.typeId) throw new BadRequestException('Choose an application type');
    return this.tenant.withUser(council, user, async (c) => {
      const type = (await c.query(`SELECT * FROM property.da_application_type WHERE id=$1`, [dto.typeId])).rows[0];
      if (!type) throw new NotFoundException('Application type not found');
      if (type.requires_owner_consent && dto.ownerConsent === false) {
        throw new BadRequestException('This application type requires the owner\'s consent to lodge.');
      }
      const lodged = dto.lodgedDate || new Date().toISOString().slice(0, 10);
      const num = await this.nextApplicationNumber(c, type.prefix, lodged);
      const lodgedStatus = (await c.query(`SELECT id FROM property.da_status WHERE code='lodged'`)).rows[0];
      const officer = dto.assessingOfficerId
        ? (await c.query(`SELECT display_name FROM platform.app_user WHERE id=$1`, [dto.assessingOfficerId])).rows[0]?.display_name
        : null;
      const r = await c.query(
        `INSERT INTO property.da_application
           (application_number, type_id, category, source, portal_reference, property_id, applicant_customer_id,
            owner_customer_id, applicant_name, owner_consent, description, estimated_cost, number_of_dwellings,
            number_of_lots, number_of_storeys, status_id, assessing_officer_id, officer_name, lodged_date,
            statutory_days, notes, created_by, updated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$22) RETURNING id`,
        [num, dto.typeId, dto.category || type.category, dto.source || 'counter', dto.portalReference || null,
         dto.propertyId || null, dto.applicantCustomerId || null, dto.ownerCustomerId || null,
         dto.applicantName || null, dto.ownerConsent === true, dto.description || null, Number(dto.estimatedCost || 0),
         dto.numberOfDwellings != null ? Number(dto.numberOfDwellings) : null,
         dto.numberOfLots != null ? Number(dto.numberOfLots) : null,
         dto.numberOfStoreys != null ? Number(dto.numberOfStoreys) : null,
         lodgedStatus?.id || null, dto.assessingOfficerId || null, officer || null, lodged,
         Number(type.statutory_days), dto.notes || null, user]);
      const appId = r.rows[0].id;
      // seed the initial fee from the type's default fee (if any)
      if (Number(type.default_fee) > 0) {
        await c.query(`INSERT INTO property.da_fee (application_id, description, amount) VALUES ($1,$2,$3)`,
          [appId, `${type.name} lodgement fee`, Number(type.default_fee)]);
        await c.query(`UPDATE property.da_application SET fee_total=$2 WHERE id=$1`, [appId, Number(type.default_fee)]);
      }
      // additional properties (multi-lot / consolidated sites)
      for (const pid of (dto.additionalPropertyIds || [])) {
        await c.query(`INSERT INTO property.da_application_property (application_id, property_id, role) VALUES ($1,$2,'subject') ON CONFLICT DO NOTHING`, [appId, pid]);
      }
      // seed the party list from the applicant / owner captured at lodgement
      if (dto.applicantCustomerId || dto.applicantName) {
        await c.query(`INSERT INTO property.da_party (application_id, role, customer_id, name, is_primary, notify_preference, created_by) VALUES ($1,'applicant',$2,$3,true,'email',$4)`,
          [appId, dto.applicantCustomerId || null, dto.applicantName || null, user]);
      }
      if (dto.ownerCustomerId) {
        await c.query(`INSERT INTO property.da_party (application_id, role, customer_id, is_primary, notify_preference, created_by) VALUES ($1,'owner',$2,true,'email',$3)`,
          [appId, dto.ownerCustomerId, user]);
      }
      // materialise the lodgement checklist from the templates for this type
      await c.query(
        `INSERT INTO property.da_checklist_item (application_id, template_id, label, is_required, sort_order)
         SELECT $1, tpl.id, tpl.label, tpl.is_required, tpl.sort_order
           FROM property.da_checklist_template tpl
          WHERE tpl.is_active AND (tpl.type_id IS NULL OR tpl.type_id=$2)`, [appId, dto.typeId]);
      // custom-field values captured at lodgement
      if (dto.customData && typeof dto.customData === 'object') {
        await c.query(`UPDATE property.da_application SET custom_data=$2::jsonb WHERE id=$1`, [appId, JSON.stringify(dto.customData)]);
      }
      await c.query(`INSERT INTO property.da_status_history (application_id, to_status_id, note, clock_day, changed_by) VALUES ($1,$2,$3,0,$4)`,
        [appId, lodgedStatus?.id || null, dto.source === 'portal' ? 'Lodged via NSW Planning Portal' : dto.source === 'online' ? 'Lodged online through the council\'s own portal' : 'Application lodged', user]);
      return { id: appId, applicationNumber: num };
    });
  }

  /** Clone an application into a new lodgement with the same details — the same
   *  type, property (and any additional properties), applicant/owner and all
   *  parties, description and figures, and custom fields. It's a fresh lodgement
   *  (new number, the statutory clock restarts); none of the source's assessment
   *  history, referrals, conditions, notification or determination is carried. */
  async cloneApplication(council: string, user: string | null, sourceId: string) {
    const src = (await this.tenant.query<any>(council,
      `SELECT type_id, category, property_id, applicant_customer_id, owner_customer_id, applicant_name, owner_consent,
              description, estimated_cost, number_of_dwellings, number_of_lots, number_of_storeys, assessing_officer_id,
              notes, custom_data
         FROM property.da_application WHERE id=$1`, [sourceId]))[0];
    if (!src) throw new NotFoundException('Application not found');
    // additional (non-primary) subject properties
    const extraProps = (await this.tenant.query<any>(council,
      `SELECT property_id FROM property.da_application_property WHERE application_id=$1 AND property_id IS DISTINCT FROM $2`, [sourceId, src.property_id]))
      .map((r: any) => r.property_id);
    const created: any = await this.lodge(council, user, {
      typeId: src.type_id, category: src.category, source: 'clone',
      propertyId: src.property_id, additionalPropertyIds: extraProps,
      applicantCustomerId: src.applicant_customer_id, ownerCustomerId: src.owner_customer_id,
      applicantName: src.applicant_name, ownerConsent: src.owner_consent === true,
      description: src.description, estimatedCost: src.estimated_cost,
      numberOfDwellings: src.number_of_dwellings, numberOfLots: src.number_of_lots, numberOfStoreys: src.number_of_storeys,
      assessingOfficerId: src.assessing_officer_id, notes: src.notes, customData: src.custom_data || undefined,
    });
    // copy the remaining parties (builder, certifier, surveyor, …) — lodge already
    // seeded the primary applicant + owner, so skip those two to avoid duplicates.
    return this.tenant.withUser(council, user, async (c) => {
      const parties = (await c.query(
        `SELECT role, customer_id, name, licence_number, email, phone, notify_preference, is_primary
           FROM property.da_party
          WHERE application_id=$1 AND NOT (is_primary AND role IN ('applicant','owner'))
          ORDER BY role`, [sourceId])).rows;
      for (const p of parties) {
        await c.query(
          `INSERT INTO property.da_party (application_id, role, customer_id, name, licence_number, email, phone, notify_preference, is_primary, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [created.id, p.role, p.customer_id, p.name, p.licence_number, p.email, p.phone, p.notify_preference, p.is_primary, user]);
      }
      return { id: created.id, applicationNumber: created.applicationNumber, clonedFrom: sourceId, partiesCopied: parties.length, propertiesCopied: extraProps.length };
    });
  }

  private async nextApplicationNumber(c: any, prefix: string, lodged: string) {
    const seq = (await c.query(`SELECT meta.next_sequence_value('DA_APPLICATION_NUMBER') AS n`)).rows[0].n;
    const year = new Date(lodged).getFullYear();
    const padded = String(Number(seq)).padStart(4, '0');
    return `${prefix}-${year}/${padded}`;
  }

  /** Accept a lodged application into assessment (records the acceptance date). */
  async accept(council: string, user: string | null, id: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const a = (await c.query(`SELECT a.*, s.code AS status_code FROM property.da_application a LEFT JOIN property.da_status s ON s.id=a.status_id WHERE a.id=$1`, [id])).rows[0];
      if (!a) throw new NotFoundException('Application not found');
      if (a.status_code !== 'lodged') throw new BadRequestException('Only a lodged application can be accepted.');
      await c.query(`UPDATE property.da_application SET accepted_date=current_date, updated_by=$2 WHERE id=$1 AND accepted_date IS NULL`, [id, user]);
      return this.changeStatusTx(c, user, id, 'under_assessment', 'Accepted and under assessment');
    });
  }

  // ---- Status transitions + the statutory clock -----------------------------
  async changeStatus(council: string, user: string | null, id: string, dto: { status: string; note?: string }) {
    if (!dto.status) throw new BadRequestException('Choose a status');
    const r = await this.tenant.withUser(council, user, async (c) => this.changeStatusTx(c, user, id, dto.status, dto.note));
    await this.toPortal(council, user, id, dto.status === 'awaiting_info' ? 'rfi' : 'status', `${id}:${dto.status}:${Date.now()}`).catch(() => undefined);
    return r;
  }

  /** Core transition. Manages the stop-the-clock accrual: entering a stops_clock
   *  status stamps clock_stopped_since; leaving one accrues the paused days into
   *  clock_stopped_days. Writes a history row stamped with the net clock day. */
  private async changeStatusTx(c: any, user: string | null, id: string, toCode: string, note?: string) {
    const a = (await c.query(
      `SELECT a.*, s.code AS status_code, s.stops_clock AS cur_stops FROM property.da_application a
         LEFT JOIN property.da_status s ON s.id=a.status_id WHERE a.id=$1`, [id])).rows[0];
    if (!a) throw new NotFoundException('Application not found');
    if (a.determination_date) throw new BadRequestException('This application has been determined and its status is final.');
    const to = (await c.query(`SELECT id, code, stops_clock, is_final FROM property.da_status WHERE code=$1`, [toCode])).rows[0];
    if (!to) throw new BadRequestException('Unknown status');
    if (to.is_final) throw new BadRequestException('Use the determination action to reach a final status.');

    const wasStopped = !!a.clock_stopped_since;
    const willStop = to.stops_clock;
    if (wasStopped && !willStop) {
      // resume: accrue the paused span into clock_stopped_days
      await c.query(
        `UPDATE property.da_application
            SET clock_stopped_days = clock_stopped_days + property.da_clock_days(days_basis, clock_stopped_since, current_date),
                clock_stopped_since = NULL WHERE id=$1`, [id]);
    } else if (!wasStopped && willStop) {
      await c.query(`UPDATE property.da_application SET clock_stopped_since = current_date WHERE id=$1`, [id]);
    }
    const clockDay = (await c.query(`SELECT ${CLOCK_ELAPSED} AS d FROM property.da_application a WHERE a.id=$1`, [id])).rows[0].d;
    await c.query(`UPDATE property.da_application SET status_id=$2, updated_by=$3 WHERE id=$1`, [id, to.id, user]);
    await c.query(
      `INSERT INTO property.da_status_history (application_id, from_status_id, to_status_id, note, clock_day, changed_by)
       VALUES ($1,$2,$3,$4,$5,$6)`, [id, a.status_id, to.id, note || null, Number(clockDay), user]);
    return { id, status: toCode, clockDay: Number(clockDay) };
  }

  /** Request further information — stops the clock (moves to awaiting_info). */
  async requestInfo(council: string, user: string | null, id: string, dto: { note?: string } = {}) {
    const r = await this.tenant.withUser(council, user, async (c) =>
      this.changeStatusTx(c, user, id, 'awaiting_info', dto.note || 'Additional information requested'));
    await this.toPortal(council, user, id, 'rfi', `${id}:rfi:${Date.now()}`).catch(() => undefined);
    return r;
  }
  /** Information received — resumes the clock (back to under_assessment). */
  infoReceived(council: string, user: string | null, id: string, dto: { note?: string } = {}) {
    return this.tenant.withUser(council, user, async (c) =>
      this.changeStatusTx(c, user, id, 'under_assessment', dto.note || 'Information received — assessment resumed'));
  }

  /** Put an application on public notification, stamping the exhibition window. */
  async notify(council: string, user: string | null, id: string, dto: { start?: string; days?: number } = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const a = (await c.query(`SELECT a.type_id, t.notification_days FROM property.da_application a LEFT JOIN property.da_application_type t ON t.id=a.type_id WHERE a.id=$1`, [id])).rows[0];
      if (!a) throw new NotFoundException('Application not found');
      const start = dto.start || new Date().toISOString().slice(0, 10);
      const days = Number(dto.days || a.notification_days || 14);
      await c.query(
        `UPDATE property.da_application SET notification_start=$2, notification_end=($2::date + $3::int), updated_by=$4 WHERE id=$1`,
        [id, start, days, user]);
      return this.changeStatusTx(c, user, id, 'on_notification', `On public notification for ${days} days`);
    });
  }

  /** Merge custom-field values into the application (Configure-Fields values). */
  async saveCustomFields(council: string, user: string | null, id: string, customData: any) {
    if (!customData || typeof customData !== 'object') throw new BadRequestException('No custom-field values supplied');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`UPDATE property.da_application SET custom_data = custom_data || $2::jsonb, updated_by=$3 WHERE id=$1`,
        [id, JSON.stringify(customData), user]);
      if (!r.rowCount) throw new NotFoundException('Application not found');
      return { id };
    });
  }

  async assignOfficer(council: string, user: string | null, id: string, dto: { officerId?: string }) {
    return this.tenant.withUser(council, user, async (c) => {
      const name = dto.officerId ? (await c.query(`SELECT display_name FROM platform.app_user WHERE id=$1`, [dto.officerId])).rows[0]?.display_name : null;
      const r = await c.query(`UPDATE property.da_application SET assessing_officer_id=$2, officer_name=$3, updated_by=$4 WHERE id=$1`, [id, dto.officerId || null, name || null, user]);
      if (!r.rowCount) throw new NotFoundException('Application not found');
      return { id, officer: name };
    });
  }

  // ---- Referrals ------------------------------------------------------------
  /**
   * Refer an application to a body for comment or concurrence.
   *
   * THIS IS CORRESPONDENCE, and it used to leave nothing behind but a row in
   * `da_referral`. Referring a development application to the Rural Fire
   * Service, Water NSW or a council's own Health section is the council telling
   * somebody something, on a date, with a date by which an answer is required —
   * and where a referral response is disputed ("we never received it", "you gave
   * us ten days"), the referral row is the council asserting it referred. So the
   * referral request is generated as a document on the application's file and
   * appears on the application's timeline, exactly like a notification.
   *
   * The document is the ONLY thing added: nothing here transmits, exactly as
   * before. What is recorded is what the council sent, which is what an officer
   * is asserting when they record a referral.
   */
  async addReferral(council: string, user: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const app = (await c.query(
        `SELECT a.id, a.application_number, a.description, a.officer_name, t.name AS type_name, p.formatted_address
           FROM property.da_application a
           LEFT JOIN property.da_application_type t ON t.id=a.type_id
           LEFT JOIN property.property p ON p.id=a.property_id
          WHERE a.id=$1`, [id])).rows[0];
      if (!app) throw new NotFoundException('Application not found');
      let body: any = null;
      if (dto.referralBodyId) body = (await c.query(`SELECT * FROM property.da_referral_body WHERE id=$1`, [dto.referralBodyId])).rows[0];
      const name = dto.bodyName || body?.name;
      if (!name) throw new BadRequestException('Choose a referral body');
      const days = Number(dto.days ?? body?.default_days ?? 21);
      const r = await c.query(
        `INSERT INTO property.da_referral (application_id, referral_body_id, body_name, kind, is_concurrence, referred_date, due_date, comments, created_by)
         VALUES ($1,$2,$3,$4,$5,current_date,(current_date + $6::int),$7,$8)
         RETURNING id, referred_date, due_date, is_concurrence`,
        [id, dto.referralBodyId || null, name, dto.kind || body?.kind || 'internal',
         dto.isConcurrence ?? body?.is_concurrence ?? false, days, dto.comments || null, user]);
      const ref = r.rows[0];

      // What was sent, in the words the referral itself carries. Composed here
      // rather than left to the template so that the document says the same
      // thing as the `da_referral` row it came from, whatever a council does to
      // its letterhead.
      const sentOn = /^\d{4}-\d{2}-\d{2}/.test(String(ref.referred_date))
        ? String(ref.referred_date).slice(0, 10)
        : new Date().toISOString().slice(0, 10);
      const subject = `${app.application_number} — referral to ${name}`;
      const message = `${app.application_number} is referred to ${name} for `
        + `${ref.is_concurrence ? 'concurrence' : 'comment'}. A response is requested by ${auDate(ref.due_date)}.`
        + (dto.comments ? `\n\n${dto.comments}` : '');
      // A referral body with an email address was emailed; one without was
      // posted. Recording the channel as the address we hold is the honest
      // reading of what the officer just did.
      const channel = body?.email ? 'email' : 'letter';
      const doc = await this.correspondence.issue(council, c, {
        kind: 'da_referral', entityCode: 'planning_application', recordId: id,
        documentType: 'Referral request', reference: app.application_number,
        recipientName: name, recipientRole: ref.is_concurrence ? 'Concurrence authority' : 'Referral body',
        channel, subject, body: message, sentOn, user,
        merge: {
          propertyAddress: app.formatted_address || '', proposal: app.description || '',
          applicationType: app.type_name || '', officerName: app.officer_name || '',
          referralBody: name, referralDue: auDate(ref.due_date),
        },
      });
      const comm = await c.query(
        `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, attachment_id, created_by)
         VALUES ('da_application',$1,$2,'outbound',$3,$4,$5,$6) RETURNING id`,
        [id, channel, subject, message, doc.attachmentId, user]);
      return { id: ref.id, communicationId: comm.rows[0].id, documentId: doc.attachmentId,
               documentWarning: doc.failure, referredDate: sentOn };
    });
  }
  async respondReferral(council: string, user: string | null, referralId: string, dto: { response: string; comments?: string }) {
    const valid = ['no_objection', 'support', 'conditions', 'object', 'refuse'];
    if (!valid.includes(dto.response)) throw new BadRequestException('Invalid referral response');
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `UPDATE property.da_referral SET response=$2, responded_date=current_date, comments=COALESCE($3,comments) WHERE id=$1`,
        [referralId, dto.response, dto.comments || null]);
      if (!r.rowCount) throw new NotFoundException('Referral not found');
      return { id: referralId, response: dto.response };
    });
  }

  // ---- Conditions of consent ------------------------------------------------
  async addCondition(council: string, user: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const app = (await c.query(`SELECT id FROM property.da_application WHERE id=$1`, [id])).rows[0];
      if (!app) throw new NotFoundException('Application not found');
      let lib: any = null;
      if (dto.libraryId) lib = (await c.query(`SELECT * FROM property.da_condition_library WHERE id=$1`, [dto.libraryId])).rows[0];
      const text = dto.text || lib?.text;
      if (!text) throw new BadRequestException('A condition needs text');
      const seq = Number((await c.query(`SELECT COALESCE(max(seq),0)+1 AS n FROM property.da_condition WHERE application_id=$1`, [id])).rows[0].n);
      const r = await c.query(
        `INSERT INTO property.da_condition (application_id, seq, condition_number, category, title, text, source_condition_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [id, seq, dto.conditionNumber || String(seq), dto.category || lib?.category || 'general', dto.title || lib?.title || null, text, dto.libraryId || null]);
      return { id: r.rows[0].id, seq };
    });
  }
  async removeCondition(council: string, user: string | null, conditionId: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`DELETE FROM property.da_condition WHERE id=$1`, [conditionId]);
      if (!r.rowCount) throw new NotFoundException('Condition not found');
      return { removed: conditionId };
    });
  }

  // ---- Submissions ----------------------------------------------------------
  async addSubmission(council: string, user: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const app = (await c.query(`SELECT id FROM property.da_application WHERE id=$1`, [id])).rows[0];
      if (!app) throw new NotFoundException('Application not found');
      const kind = ['objection', 'support', 'comment'].includes(dto.kind) ? dto.kind : 'objection';
      const r = await c.query(
        `INSERT INTO property.da_submission (application_id, submitter_name, submitter_customer_id, kind, received_date, summary, is_petition, petition_count, created_by)
         VALUES ($1,$2,$3,$4,COALESCE($5,current_date),$6,$7,$8,$9) RETURNING id`,
        [id, dto.submitterName || null, dto.submitterCustomerId || null, kind, dto.receivedDate || null,
         dto.summary || null, dto.isPetition === true, dto.petitionCount != null ? Number(dto.petitionCount) : null, user]);
      return { id: r.rows[0].id };
    });
  }

  // ---- Fees -----------------------------------------------------------------
  async addFee(council: string, user: string | null, id: string, dto: { description?: string; amount?: number; feeId?: string; quantity?: number }) {
    return this.tenant.withUser(council, user, async (c) => {
      const app = (await c.query(`SELECT id FROM property.da_application WHERE id=$1`, [id])).rows[0];
      if (!app) throw new NotFoundException('Application not found');
      let description = dto.description; let amount = Number(dto.amount || 0); let gl: string | null = null;
      // Prefer the adopted Fees & Charges schedule (amount + GL revenue account)
      // over a free-typed fee; a quantity multiplies per-unit fees.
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
      const r = await c.query(`INSERT INTO property.da_fee (application_id, description, amount, gl_account_code) VALUES ($1,$2,$3,$4) RETURNING id`,
        [id, description, amount, gl]);
      await this.recomputeFeeTotal(c, id);
      return { id: r.rows[0].id };
    });
  }
  /** Mark a DA fee paid by recording a receipt in the one unified Payments
   *  register. The payment posts the money to the GL (Dr Cash at Bank, Cr User
   *  Charges & Fees) via the shared 'payment' source — so a DA fee shows up in
   *  the payments register alongside every other receipt and reconciles to the
   *  bank + revenue accounts. All done on one connection so the fee update, the
   *  register row and the GL journal commit (or roll back) together. */
  async markFeePaid(council: string, user: string | null, feeId: string, dto: { paidDate?: string; method?: string; customerId?: string } = {}) {
    return this.tenant.withUser(council, user, async (c) => {
      const fee = (await c.query(
        `SELECT f.*, a.application_number, a.id AS app_id FROM property.da_fee f JOIN property.da_application a ON a.id=f.application_id WHERE f.id=$1`, [feeId])).rows[0];
      if (!fee) throw new NotFoundException('Fee not found');
      if (fee.is_paid) throw new BadRequestException('This fee is already receipted.');
      const amount = round2(Number(fee.amount));
      const revenueAccount = fee.gl_account_code || '4400';   // the fee's linked GL revenue account
      await c.query(`UPDATE property.da_fee SET is_paid=true, paid_date=COALESCE($2,current_date) WHERE id=$1`, [feeId, dto.paidDate || null]);

      let paymentId: string | null = null;
      if (amount > 0) {
        // Statutory planning fees are GST-free — a single Dr 1100 / Cr revenue line pair.
        const receipt = (await c.query(`SELECT meta.next_sequence_value('PAYMENT_RECEIPT_NUMBER') AS v`)).rows[0].v;
        const paymentFor = `Planning fee — ${fee.description}`.slice(0, 200);
        const jr = await this.finance.postSubledgerJournal(c, user, {
          date: dto.paidDate || undefined,
          narration: `Receipt ${receipt} — ${fee.application_number} — ${fee.description}`.slice(0, 200),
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
           VALUES ($1,'payment','approved',$2,$3,$4,'planning',$5,$6,0,false,$7,'COUNTER',COALESCE($8::timestamptz, now()),$9,$10)
           RETURNING id`,
          [receipt, dto.customerId || null, paymentFor, fee.application_number, fee.app_id, amount, dto.method || 'other', dto.paidDate || null, jr?.id || null, user]);
        paymentId = pt.rows[0].id;
        await c.query(`UPDATE property.da_fee SET payment_transaction_id=$2 WHERE id=$1`, [feeId, paymentId]);
      }
      return { id: feeId, paid: true, paymentTransactionId: paymentId };
    });
  }
  /* =========================================================================
   * THE MONEY ON AN APPLICATION
   *
   * Until now a development application fee could only be receipted at the
   * counter, by an officer, with `markFeePaid` above. That was survivable while
   * the only person who could see an application was an officer. It stops being
   * survivable the moment an applicant can watch their own application in the
   * app: a resident who can see "$1,240 outstanding" and cannot pay it has been
   * shown a bill and sent to the telephone, which is worse than not showing it.
   *
   * These three methods are deliberately the SAME SHAPE as the permit ones, down
   * to the names, because a council officer should not have to learn two money
   * paths and a future reader should be able to diff them. What is specific to
   * planning is only which register the fees live in and which revenue account
   * each one lands on.
   * ======================================================================= */

  /** The surcharge a council adds to a card payment, read from the one setting
   *  every module's card path reads. Nothing here chooses a number. */
  private async cardSurchargePct(council: string): Promise<number> {
    const s = (await this.tenant.query<any>(council,
      `SELECT card_surcharge_pct AS pct FROM property.venue_settings LIMIT 1`).catch(() => [] as any[]))[0];
    const pct = Number(s?.pct);
    return Number.isFinite(pct) && pct > 0 ? pct : 0;
  }

  /** What is owed on an application, what has been paid, and what can still be
   *  done about either. */
  async applicationFinance(council: string, id: string) {
    const application = (await this.tenant.query<any>(council,
      `SELECT a.id, a.application_number AS "applicationNumber", a.applicant_name AS "applicantName",
              a.applicant_customer_id AS "applicantCustomerId", a.determination, a.determination_date AS "determinationDate",
              t.name AS "typeName", t.code AS "typeCode"
         FROM property.da_application a JOIN property.da_application_type t ON t.id=a.type_id
        WHERE a.id=$1`, [id]))[0];
    if (!application) throw new NotFoundException('Application not found');
    const fees = await this.tenant.query<any>(council,
      `SELECT f.id, f.description, f.amount, f.is_paid AS "isPaid", f.paid_date AS "paidDate"
         FROM property.da_fee f WHERE f.application_id=$1 ORDER BY f.created_at`, [id]);
    const payments = await this.tenant.query<any>(council,
      `SELECT t.id, t.council_receipt AS "councilReceipt", t.action, t.status, t.amount,
              t.surcharge_amount AS "surchargeAmount", t.method, t.gateway_code AS "gateway",
              t.card_type AS "cardType", t.card_last4 AS "cardLast4", t.processed_on AS "processedOn",
              t.refunded_amount AS "refundedAmount", (t.amount - t.refunded_amount) AS "refundable", t.notes
         FROM property.payment_transaction t
        WHERE t.module_code='planning' AND t.source_record_id=$1
        ORDER BY t.processed_on DESC`, [id]);
    const outstanding = round2(fees.filter((f) => !f.isPaid).reduce((n, f) => n + Number(f.amount || 0), 0));
    const pct = await this.cardSurchargePct(council);
    /* A WITHDRAWN application is not collected on: the thing it was for is not
       happening. A refused one IS — the council did the assessment work, and the
       fee is for the assessment rather than for the answer. That is the rule a
       council would state out loud, so it is the rule here. */
    const canPay = application.determination !== 'withdrawn' && outstanding > 0.005;
    const refundable = round2(payments
      .filter((t) => t.action === 'payment' && t.status === 'approved')
      .reduce((n, t) => n + Math.max(0, Number(t.amount || 0) - Number(t.refundedAmount || 0)), 0));
    return {
      application, fees, payments, outstanding, canPay,
      refundable, canRefund: refundable > 0.005,
      cardSurchargePct: pct,
      surcharge: pct > 0 ? round2(outstanding * pct / 100) : 0,
      totalToCharge: round2(outstanding + (pct > 0 ? round2(outstanding * pct / 100) : 0)),
    };
  }

  /**
   * Take a card for everything outstanding on an application.
   *
   * The card details reach the gateway in memory and nowhere else; what is kept
   * is the card type and the last four digits on the receipt, as for every other
   * card receipt in this product. A declined card is recorded as a declined
   * attempt before it is raised, because "my card was refused" is a thing a
   * resident rings about and an officer has to be able to see that it reached
   * the bank at all.
   */
  async takeCardPayment(council: string, user: string | null, id: string, dto: any = {}) {
    const fin = await this.applicationFinance(council, id);
    if (!fin.canPay) throw new BadRequestException('There is nothing to pay on this application right now.');
    const owing = fin.outstanding;
    if (dto?.amount != null && dto.amount !== '' && Math.abs(round2(Number(dto.amount)) - owing) > 0.005) {
      throw new BadRequestException(`An application fee is paid in full. The amount outstanding is $${owing.toFixed(2)}.`);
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
      cardHolder: dto.cardHolder || fin.application.applicantName || null,
      crn: fin.application.applicationNumber, reference: fin.application.applicationNumber,
    });
    if (!auth.approved) {
      await this.tenant.withUser(council, user, async (c) => {
        const receipt = (await c.query(`SELECT meta.next_sequence_value('PAYMENT_RECEIPT_NUMBER') AS v`)).rows[0].v;
        await c.query(
          `INSERT INTO property.payment_transaction
             (council_receipt, action, status, customer_id, payment_for, regarding, module_code, source_record_id,
              amount, surcharge_amount, gst_amount, is_bond, method, gateway_code, card_type, card_last4,
              gateway_response_code, gateway_response_text, processed_on, created_by)
           VALUES ($1,'payment','declined',$2,$3,$4,'planning',$5,$6,$7,0,false,'card',$8,$9,$10,$11,$12,now(),$13)`,
          [receipt, dto.paidByCustomerId || fin.application.applicantCustomerId || null,
            `Planning fee — ${fin.application.applicationNumber}`.slice(0, 200), fin.application.applicationNumber, id,
            owing, surcharge, auth.gatewayCode, auth.cardType, auth.cardLast4,
            auth.responseCode, auth.responseText, user]);
      });
      throw new BadRequestException(auth.responseText || 'The card was declined.');
    }

    return this.tenant.withUser(council, user, async (c) => {
      /* Re-read the unpaid fees INSIDE the transaction. Between the finance read
         above and here an officer could have receipted one at the counter, and
         paying the same fee twice is the one outcome a resident actually
         notices. */
      const unpaid = (await c.query(
        `SELECT f.id, f.description, f.amount, f.gl_account_code AS gl
           FROM property.da_fee f WHERE f.application_id=$1 AND NOT f.is_paid FOR UPDATE OF f`, [id])).rows;
      const amount = round2(unpaid.reduce((n: number, f: any) => n + Number(f.amount || 0), 0));
      if (!(amount > 0.005)) throw new BadRequestException('There is nothing to pay on this application right now.');

      const receipt = (await c.query(`SELECT meta.next_sequence_value('PAYMENT_RECEIPT_NUMBER') AS v`)).rows[0].v;
      /* One journal, with a credit line per fee so each lands on the revenue
         account its own fee is configured against. Statutory planning fees are
         GST-free. The surcharge is not revenue — the council collects it and
         hands it to the bank — so it rides on the receipt and out of the
         journal, exactly as it does for rates and for permits. */
      const lines: any[] = [{ accountCode: '1100', debit: amount, credit: 0 }];
      for (const f of unpaid) lines.push({ accountCode: f.gl || '4400', debit: 0, credit: round2(Number(f.amount || 0)) });
      const jr = await this.finance.postSubledgerJournal(c, user, {
        narration: `Receipt ${receipt} — ${fin.application.applicationNumber} — planning fee`.slice(0, 200),
        source: 'payment',
        lines,
      });
      const pt = await c.query(
        `INSERT INTO property.payment_transaction
           (council_receipt, action, status, customer_id, payment_for, regarding, module_code, source_record_id,
            amount, surcharge_amount, gst_amount, is_bond, method, gateway_code, card_type, card_last4,
            auth_code, bank_receipt, bank_trans_no, gateway_response_code, gateway_response_text,
            processed_on, gl_journal_id, notes, created_by)
         VALUES ($1,'payment','approved',$2,$3,$4,'planning',$5,$6,$7,0,false,'card',$8,$9,$10,$11,$12,$13,$14,$15,now(),$16,$17,$18)
         RETURNING id, council_receipt AS "councilReceipt"`,
        [receipt, dto.paidByCustomerId || fin.application.applicantCustomerId || null,
          `Planning fee — ${fin.application.applicationNumber}`.slice(0, 200), fin.application.applicationNumber, id,
          amount, surcharge, auth.gatewayCode, auth.cardType, auth.cardLast4,
          auth.authCode || null, auth.bankReceipt || null, auth.bankTransNo || null,
          auth.responseCode || null, auth.responseText || null, jr?.id || null,
          dto.notes || null, user]);
      const paymentId = pt.rows[0].id;
      for (const f of unpaid) {
        await c.query(`UPDATE property.da_fee SET is_paid=true, paid_date=current_date, payment_transaction_id=$2 WHERE id=$1`, [f.id, paymentId]);
      }
      return {
        id: paymentId, councilReceipt: pt.rows[0].councilReceipt,
        applicationId: id, applicationNumber: fin.application.applicationNumber,
        amount, surcharge, charged: round2(amount + surcharge),
        cardType: auth.cardType, cardLast4: auth.cardLast4,
        authCode: auth.authCode || null, gateway: auth.gatewayCode,
        feesPaid: unpaid.length,
      };
    });
  }

  /**
   * Give a planning payment back.
   *
   * The refund itself is PaymentsService's — the reversing journal, the row lock
   * that stops two officers refunding one receipt twice, the already-refunded
   * guard and the receipt number all come from the one place every module's
   * refund goes through. What is here is which payment, and what it means for
   * the fee afterwards.
   *
   * A refund of the WHOLE payment reopens the fees that payment settled, so the
   * application owes again and can be paid again. A PART refund does not: a
   * planning fee is paid in full, so returning some of it is a pro rata or a
   * goodwill rather than a fee becoming half unpaid, and marking it unpaid would
   * make the application demand the whole fee a second time. The permits path
   * learned that from a defect — refunding $20 of $120 and then the remaining
   * $100 returned every cent and left the fee paid — so "whole" here means the
   * payment is now fully refunded, not that this call returned all of it.
   */
  async refundPayment(council: string, user: string | null, id: string, dto: any = {}) {
    const fin = await this.applicationFinance(council, id);
    const candidates = (fin.payments || []).filter((t: any) => t.action === 'payment' && t.status === 'approved'
      && Number(t.amount || 0) - Number(t.refundedAmount || 0) > 0.005);
    if (!candidates.length) throw new BadRequestException('There is nothing left to refund on this application.');
    let target = candidates[0];                       // applicationFinance orders newest first
    if (dto.transactionId) {
      const named = candidates.find((t: any) => String(t.id) === String(dto.transactionId));
      if (!named) throw new NotFoundException('That payment is not one of this application’s, or has already been refunded.');
      target = named;
    }
    const refund = await this.payments.refund(council, user, target.id, {
      amount: dto.amount != null && dto.amount !== '' ? Number(dto.amount) : undefined,
      reason: dto.reason || `Refund of planning fee — ${fin.application.applicationNumber}`,
    });
    const refunded = round2(Number(refund?.refunded ?? dto.amount ?? target.amount));
    const whole = round2(Number(target.refundedAmount || 0) + refunded) >= round2(Number(target.amount)) - 0.005;
    if (whole) {
      await this.tenant.withUser(council, user, async (c) => {
        await c.query(
          `UPDATE property.da_fee SET is_paid=false, paid_date=NULL, payment_transaction_id=NULL
            WHERE application_id=$1 AND payment_transaction_id=$2`, [id, target.id]);
      });
    }
    return { refunded, whole, finance: await this.applicationFinance(council, id) };
  }

  private async recomputeFeeTotal(c: any, id: string) {
    await c.query(`UPDATE property.da_application SET fee_total=(SELECT COALESCE(sum(amount),0) FROM property.da_fee WHERE application_id=$1) WHERE id=$1`, [id]);
  }

  // ---- Determination --------------------------------------------------------
  /** Determine an application: approved / refused / deferred. Approval stamps the
   *  consent + lapse dates (a DA consent lapses 5 years from the consent date in
   *  NSW unless a shorter period is specified). Refusal captures the reason. */
  async determine(council: string, user: string | null, id: string, dto: any) {
    const outcome = dto.determination;
    if (!['approved', 'refused', 'deferred'].includes(outcome)) throw new BadRequestException('Determination must be approved, refused or deferred');
    const result = await this.tenant.withUser(council, user, async (c) => {
      const a = (await c.query(`SELECT a.*, s.is_final FROM property.da_application a LEFT JOIN property.da_status s ON s.id=a.status_id WHERE a.id=$1`, [id])).rows[0];
      if (!a) throw new NotFoundException('Application not found');
      if (a.determination_date) throw new BadRequestException('This application has already been determined.');
      if (outcome === 'refused' && !dto.refusalReason) throw new BadRequestException('A refusal needs a reason.');
      // an approval/deferral cannot proceed while a required checklist item is outstanding
      if (outcome !== 'refused') {
        const outstanding = (await c.query(
          `SELECT label FROM property.da_checklist_item WHERE application_id=$1 AND is_required AND NOT is_satisfied ORDER BY sort_order LIMIT 1`, [id])).rows[0];
        if (outstanding) throw new BadRequestException(`This application is not assessment-ready — the mandatory lodgement requirement "${outstanding.label}" is outstanding. Provide all mandatory items before determining.`);
      }
      // if the clock is currently paused, accrue the final paused span first
      if (a.clock_stopped_since) {
        await c.query(`UPDATE property.da_application SET clock_stopped_days = clock_stopped_days + property.da_clock_days(days_basis, clock_stopped_since, current_date), clock_stopped_since=NULL WHERE id=$1`, [id]);
      }
      const detDate = dto.determinationDate || new Date().toISOString().slice(0, 10);
      const statusCode = outcome === 'approved' ? 'approved' : outcome === 'refused' ? 'refused' : 'deferred';
      const st = (await c.query(`SELECT id FROM property.da_status WHERE code=$1`, [statusCode])).rows[0];
      let consentDate: string | null = null, lapseDate: string | null = null;
      if (outcome === 'approved' || outcome === 'deferred') {
        consentDate = dto.consentDate || detDate;
        const lapseYears = Number(dto.lapseYears || 5);
        lapseDate = dto.lapseDate || (await c.query(`SELECT ($1::date + ($2::int * interval '1 year'))::date AS d`, [consentDate, lapseYears])).rows[0].d;
      }
      const clockDay = (await c.query(`SELECT ${CLOCK_ELAPSED} AS d FROM property.da_application a WHERE a.id=$1`, [id])).rows[0].d;
      // add any determination-time conditions from the library
      for (const libId of (dto.conditionLibraryIds || [])) {
        await this.addConditionTx(c, id, { libraryId: libId });
      }
      await c.query(
        `UPDATE property.da_application
            SET determination=$2, determination_date=$3, determined_by=$4, status_id=$5,
                consent_date=$6, lapse_date=$7, refusal_reason=$8, updated_by=$4 WHERE id=$1`,
        [id, outcome, detDate, user, st?.id || null, consentDate, lapseDate, outcome === 'refused' ? dto.refusalReason : null]);
      await c.query(
        `INSERT INTO property.da_status_history (application_id, from_status_id, to_status_id, note, clock_day, changed_by)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [id, a.status_id, st?.id || null, `Determined: ${outcome}${outcome === 'refused' ? ' — ' + dto.refusalReason : ''}`.slice(0, 400), Number(clockDay), user]);
      return { id, determination: outcome, determinationDate: detDate, consentDate, lapseDate, clockDay: Number(clockDay) };
    });
    // The class follows the outcome. This is the whole point of the feature: the
    // determination is the moment a development file stops being "an application
    // of this type" and becomes "a refused application" or "an approved
    // subdivision", with a different retention behind each.
    await this.resentenceOnOutcome(council, user, id);
    await this.toPortal(council, user, id, 'determination', id).catch(() => undefined);
    return result;
  }
  private async addConditionTx(c: any, id: string, dto: any) {
    let lib: any = null;
    if (dto.libraryId) lib = (await c.query(`SELECT * FROM property.da_condition_library WHERE id=$1`, [dto.libraryId])).rows[0];
    const text = dto.text || lib?.text;
    if (!text) return;
    const seq = Number((await c.query(`SELECT COALESCE(max(seq),0)+1 AS n FROM property.da_condition WHERE application_id=$1`, [id])).rows[0].n);
    await c.query(
      `INSERT INTO property.da_condition (application_id, seq, condition_number, category, title, text, source_condition_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, seq, String(seq), dto.category || lib?.category || 'general', dto.title || lib?.title || null, text, dto.libraryId || null]);
  }

  /** Withdraw an open application (applicant-initiated close). */
  async withdraw(council: string, user: string | null, id: string, dto: { note?: string } = {}) {
    const result = await this.tenant.withUser(council, user, async (c) => {
      const a = (await c.query(`SELECT a.*, s.is_final FROM property.da_application a LEFT JOIN property.da_status s ON s.id=a.status_id WHERE a.id=$1`, [id])).rows[0];
      if (!a) throw new NotFoundException('Application not found');
      if (a.determination_date || a.is_final) throw new BadRequestException('This application is already closed.');
      if (a.clock_stopped_since) {
        await c.query(`UPDATE property.da_application SET clock_stopped_days = clock_stopped_days + property.da_clock_days(days_basis, clock_stopped_since, current_date), clock_stopped_since=NULL WHERE id=$1`, [id]);
      }
      const st = (await c.query(`SELECT id FROM property.da_status WHERE code='withdrawn'`)).rows[0];
      const clockDay = (await c.query(`SELECT ${CLOCK_ELAPSED} AS d FROM property.da_application a WHERE a.id=$1`, [id])).rows[0].d;
      await c.query(`UPDATE property.da_application SET determination='withdrawn', determination_date=current_date, determined_by=$2, status_id=$3, updated_by=$2 WHERE id=$1`, [id, user, st?.id || null]);
      await c.query(`INSERT INTO property.da_status_history (application_id, from_status_id, to_status_id, note, clock_day, changed_by) VALUES ($1,$2,$3,$4,$5,$6)`,
        [id, a.status_id, st?.id || null, dto.note || 'Application withdrawn', Number(clockDay), user]);
      return { id, determination: 'withdrawn' };
    });
    await this.resentenceOnOutcome(council, user, id);
    return result;
  }

  /**
   * RECORD THAT A CONSENT HAS LAPSED.
   *
   * A development consent lapses if the development is not physically commenced
   * within the period on the consent — five years in NSW unless the consent says
   * otherwise. LGERP does not and cannot know whether works commenced, so this is
   * a thing a PERSON records rather than something the system infers: treating a
   * lapse date that has simply passed as a lapse would move every built
   * development in the council from ten years' retention to five, on its fifth
   * birthday, with nothing on any screen to show it. Safety rule 2, applied to
   * the register rather than to the rules.
   *
   * It is not `changeStatus`: that path deliberately refuses a final status and
   * refuses anything at all once an application is determined, and both of those
   * refusals are right. A lapse happens AFTER a determination and IS final.
   */
  async lapse(council: string, user: string | null, id: string, dto: { note?: string; lapsedOn?: string } = {}) {
    const result = await this.tenant.withUser(council, user, async (c) => {
      const a = (await c.query(
        `SELECT a.*, s.code AS status_code FROM property.da_application a
           LEFT JOIN property.da_status s ON s.id = a.status_id WHERE a.id=$1`, [id])).rows[0];
      if (!a) throw new NotFoundException('Application not found');
      if (!a.determination_date) throw new BadRequestException('An application that has not been determined has no consent to lapse.');
      if (a.determination !== 'approved' && a.determination !== 'deferred') {
        throw new BadRequestException(`This application was ${a.determination} — there is no consent to lapse.`);
      }
      if (a.status_code === 'lapsed') throw new BadRequestException('This consent is already recorded as lapsed.');
      const st = (await c.query(`SELECT id FROM property.da_status WHERE code='lapsed'`)).rows[0];
      if (!st) throw new BadRequestException('This council has no "lapsed" application status.');
      const lapsedOn = dto.lapsedOn && /^\d{4}-\d{2}-\d{2}$/.test(dto.lapsedOn) ? dto.lapsedOn : null;
      await c.query(
        `UPDATE property.da_application
            SET status_id=$2, lapse_date=COALESCE($3::date, lapse_date, current_date), updated_by=$4
          WHERE id=$1`, [id, st.id, lapsedOn, user]);
      await c.query(
        `INSERT INTO property.da_status_history (application_id, from_status_id, to_status_id, note, changed_by)
         VALUES ($1,$2,$3,$4,$5)`,
        [id, a.status_id, st.id, (dto.note || 'Consent lapsed').slice(0, 400), user]);
      return { id, status: 'lapsed' };
    });
    await this.resentenceOnOutcome(council, user, id);
    return result;
  }

  // ==========================================================================
  //  Parties (applicant / owner / builder / certifier / …)
  // ==========================================================================
  private async assertApp(c: any, id: string) {
    const a = (await c.query(`SELECT id FROM property.da_application WHERE id=$1`, [id])).rows[0];
    if (!a) throw new NotFoundException('Application not found');
  }
  async addParty(council: string, user: string | null, id: string, dto: any) {
    const role = ['applicant', 'owner', 'builder', 'certifier', 'surveyor', 'engineer', 'architect', 'objector', 'other'].includes(dto.role) ? dto.role : 'other';
    return this.tenant.withUser(council, user, async (c) => {
      await this.assertApp(c, id);
      let name = dto.name || null;
      if (!name && dto.customerId) name = (await c.query(`SELECT full_name FROM property.customer WHERE id=$1`, [dto.customerId])).rows[0]?.full_name || null;
      if (!name && !dto.customerId) throw new BadRequestException('A party needs a name or a linked customer');
      const r = await c.query(
        `INSERT INTO property.da_party (application_id, role, customer_id, name, licence_number, email, phone, notify_preference, is_primary, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [id, role, dto.customerId || null, name, dto.licenceNumber || null, dto.email || null, dto.phone || null,
         ['none', 'email', 'sms', 'post'].includes(dto.notifyPreference) ? dto.notifyPreference : 'none', dto.isPrimary === true, user]);
      return { id: r.rows[0].id };
    });
  }
  async updateParty(council: string, user: string | null, partyId: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `UPDATE property.da_party SET role=COALESCE($2,role), customer_id=$3, name=COALESCE($4,name),
           licence_number=$5, email=$6, phone=$7, notify_preference=COALESCE($8,notify_preference), is_primary=COALESCE($9,is_primary)
         WHERE id=$1`,
        [partyId, dto.role || null, dto.customerId || null, dto.name || null, dto.licenceNumber || null, dto.email || null,
         dto.phone || null, dto.notifyPreference || null, typeof dto.isPrimary === 'boolean' ? dto.isPrimary : null]);
      if (!r.rowCount) throw new NotFoundException('Party not found');
      return { id: partyId };
    });
  }
  async removeParty(council: string, user: string | null, partyId: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`DELETE FROM property.da_party WHERE id=$1`, [partyId]);
      if (!r.rowCount) throw new NotFoundException('Party not found');
      return { removed: partyId };
    });
  }
  /** The parties that would be notified of a change — each defaulted ON unless
   *  their notification preference is 'none'. The UI lets the officer opt any
   *  individual out before sending. */
  async notifyRecipients(council: string, applicationId: string) {
    return this.tenant.query(council,
      `SELECT pt.id AS "partyId", pt.role, COALESCE(pt.name, c.full_name) AS name, pt.customer_id AS "customerId",
              pt.email, pt.phone, pt.notify_preference AS "notifyPreference",
              (pt.notify_preference <> 'none') AS "defaultSelected"
         FROM property.da_party pt LEFT JOIN property.customer c ON c.id=pt.customer_id
        WHERE pt.application_id=$1 ORDER BY pt.is_primary DESC, pt.role`, [applicationId]);
  }
  /**
   * Record notifications to the selected parties (all associated parties are
   * offered by default; the officer can exclude any) AND PRODUCE THE LETTER.
   *
   * ================== WHY A DOCUMENT AND NOT JUST A TIMELINE ROW =============
   *
   * This wrote a `property.communication` row — a subject and a body as text —
   * and a status-history breadcrumb, and that was the entire record of a
   * neighbour notification. Neighbour notification is the part of a development
   * application most likely to be challenged, and the challenge is always "I was
   * never told". "Notified 6 parties: …" is the council's own note that it
   * happened; it is not the letter, does not say what the letter said, and
   * cannot be produced. Every send now generates the document that went out and
   * links it from the timeline row through `communication.attachment_id` (0226),
   * so the file and the timeline point at one object rather than at two accounts
   * of it.
   *
   * ONE DOCUMENT PER RECIPIENT, per send. A council is challenged about one
   * neighbour on one date, and a batch letter would answer with a list that
   * includes them — a weaker answer that also hands the other five neighbours'
   * names to whoever asked. Re-sending produces a SECOND document rather than
   * overwriting the first, because a council that notified twice must be able to
   * show both.
   *
   * ================ WHY A FAILED LETTER DOES NOT FAIL THE NOTIFICATION =======
   *
   * The choice was: refuse the whole call when a letter cannot be rendered, or
   * record the notification with no document and say so.
   *
   * This endpoint does not transmit anything. It RECORDS what an officer has
   * already done — posted, emailed, telephoned, hand-delivered. By the time it
   * is called the neighbour has been told. Refusing would therefore throw away
   * the council's record of a real event because a template row was missing or a
   * file share was down, and the officer's next move would be to write it down
   * somewhere else — which is the drift that made this work necessary.
   *
   * So the notification stands, `attachment_id` stays NULL (0226 made it
   * nullable for exactly this), and the failure is reported three ways: back to
   * the officer in `documentWarning`, on the application's own history, and in
   * the log. A gap that is VISIBLE is a different thing from the silent gap this
   * work exists to close — and it is repairable, because the officer can fix the
   * template and send again, which produces the document.
   */
  async notifyParties(council: string, user: string | null, applicationId: string, dto: { partyIds?: string[]; subject?: string; message?: string; channel?: string; event?: string }) {
    return this.tenant.withUser(council, user, async (c) => {
      const app = (await c.query(
        `SELECT a.application_number, a.description, a.determination, a.determination_date, a.notification_end,
                a.officer_name, t.name AS type_name, p.formatted_address
           FROM property.da_application a
           LEFT JOIN property.da_application_type t ON t.id=a.type_id
           LEFT JOIN property.property p ON p.id=a.property_id
          WHERE a.id=$1`, [applicationId])).rows[0];
      if (!app) throw new NotFoundException('Application not found');
      let parties = (await c.query(
        `SELECT id, role, COALESCE(name,(SELECT full_name FROM property.customer WHERE id=da_party.customer_id)) AS name,
                customer_id, notify_preference FROM property.da_party WHERE application_id=$1`, [applicationId])).rows;
      if (Array.isArray(dto.partyIds)) parties = parties.filter((p: any) => dto.partyIds!.includes(p.id));
      else parties = parties.filter((p: any) => p.notify_preference !== 'none');
      // Nobody to tell is not an event. No communication, no letter, no history
      // row — an empty notification on a file reads as a notification.
      if (!parties.length) return { notified: 0, documents: 0, documentsFailed: 0, documentWarning: null as string | null };
      const subject = dto.subject || `${app.application_number} — update`;
      const body = dto.message || `You are notified of an update to application ${app.application_number}.`;
      const kindOf = (pref: string) => (dto.channel && ['email', 'sms', 'letter', 'notice'].includes(dto.channel)) ? dto.channel : (['email', 'sms', 'letter'].includes(pref) ? (pref === 'post' ? 'letter' : pref) : 'notice');
      const event = PlanningService.NOTIFY_EVENTS[String(dto.event || '').toLowerCase()] ?? PlanningService.NOTIFY_EVENTS.notification;
      const sentOn = new Date().toISOString().slice(0, 10);
      const names: string[] = [];
      let documents = 0; let documentsFailed = 0; let documentWarning: string | null = null;
      for (const p of parties) {
        const kind = kindOf(p.notify_preference);
        const recipient = p.name || p.role;
        // per-party entry on the application timeline
        const commIds: string[] = [(await c.query(
          `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, created_by)
           VALUES ('da_application',$1,$2,'outbound',$3,$4,$5) RETURNING id`,
          [applicationId, kind, `${subject} → ${p.role} ${p.name || ''}`.trim(), body, user])).rows[0].id];
        // and on the customer's own record where the party is a linked customer
        if (p.customer_id) {
          commIds.push((await c.query(
            `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, created_by)
             VALUES ('customer',$1,$2,'outbound',$3,$4,$5) RETURNING id`,
            [p.customer_id, kind, subject, body, user])).rows[0].id);
        }
        /* THE LETTER. Filed against the APPLICATION — not against the party —
         * so it lands on the development application's file and inherits that
         * application type's disposal mapping through disposal.class_for_record.
         * A document filed against a party would be in a register nobody has
         * mapped and would be sentenced by nothing. */
        const doc = await this.correspondence.issue(council, c, {
          kind: event.kind, entityCode: 'planning_application', recordId: applicationId,
          documentType: event.documentType, reference: app.application_number,
          recipientName: recipient, recipientRole: ROLE_WORDS[p.role] || p.role,
          channel: kind, subject, body, sentOn, user,
          merge: {
            propertyAddress: app.formatted_address || '',
            proposal: app.description || '',
            applicationType: app.type_name || '',
            officerName: app.officer_name || '',
            notificationEnds: auDate(app.notification_end),
            determination: app.determination || '',
            determinationDate: auDate(app.determination_date),
            determinationOutcome: app.determination
              ? `${app.determination}${app.determination_date ? ` on ${auDate(app.determination_date)}` : ''}`
              : 'determined',
          },
        });
        if (doc.attachmentId) {
          documents++;
          // BOTH timeline rows point at the SAME document. It is one letter; two
          // copies of it, or one row that knows about it and one that does not,
          // is how a council ends up with two answers to one question.
          await c.query(`UPDATE property.communication SET attachment_id=$2 WHERE id = ANY($1::uuid[])`, [commIds, doc.attachmentId]);
        } else {
          documentsFailed++;
          documentWarning = documentWarning || doc.failure;
        }
        names.push(recipient);
      }
      // a status-history breadcrumb so the notification shows in the app history
      const st = (await c.query(`SELECT status_id FROM property.da_application WHERE id=$1`, [applicationId])).rows[0];
      // The count of letters is on the breadcrumb, and so is the shortfall. An
      // officer reading the history two years later can see that six parties
      // were notified and only five letters were kept, which is the one fact
      // that would otherwise be invisible.
      const note = `Notified ${parties.length} part${parties.length === 1 ? 'y' : 'ies'}: ${names.join(', ')}`
        + (documentsFailed ? ` — ${documentsFailed} letter${documentsFailed === 1 ? '' : 's'} could NOT be generated and ${documentsFailed === 1 ? 'is' : 'are'} not on the file` : '');
      await c.query(
        `INSERT INTO property.da_status_history (application_id, from_status_id, to_status_id, note, changed_by)
         VALUES ($1,$2,$2,$3,$4)`,
        [applicationId, st?.status_id || null, note.slice(0, 400), user]);
      return { notified: parties.length, documents, documentsFailed, documentWarning };
    });
  }

  // ==========================================================================
  //  Properties on the application (subject vs neighbour)
  // ==========================================================================
  async addApplicationProperty(council: string, user: string | null, id: string, dto: { propertyId: string; role?: string }) {
    if (!dto.propertyId) throw new BadRequestException('Choose a property');
    return this.tenant.withUser(council, user, async (c) => {
      await this.assertApp(c, id);
      await c.query(`INSERT INTO property.da_application_property (application_id, property_id, role) VALUES ($1,$2,$3)
                     ON CONFLICT (application_id, property_id) DO UPDATE SET role=EXCLUDED.role`,
        [id, dto.propertyId, dto.role === 'neighbour' ? 'neighbour' : 'subject']);
      return { ok: true };
    });
  }
  async removeApplicationProperty(council: string, user: string | null, linkId: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`DELETE FROM property.da_application_property WHERE id=$1`, [linkId]);
      if (!r.rowCount) throw new NotFoundException('Property link not found');
      return { removed: linkId };
    });
  }

  // ==========================================================================
  //  Inspections
  // ==========================================================================
  async addInspection(council: string, user: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      await this.assertApp(c, id);
      const name = dto.officerId ? (await c.query(`SELECT display_name FROM platform.app_user WHERE id=$1`, [dto.officerId])).rows[0]?.display_name : null;
      const r = await c.query(
        `INSERT INTO property.da_inspection (application_id, inspection_type, officer_id, officer_name, scheduled_date, notes, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [id, dto.inspectionType || 'site', dto.officerId || null, name || null, dto.scheduledDate || null, dto.notes || null, user]);
      return { id: r.rows[0].id };
    });
  }
  async recordInspection(council: string, user: string | null, inspectionId: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `UPDATE property.da_inspection SET completed_date=COALESCE($2,current_date), outcome=$3, notes=COALESCE($4,notes) WHERE id=$1`,
        [inspectionId, dto.completedDate || null, dto.outcome || null, dto.notes || null]);
      if (!r.rowCount) throw new NotFoundException('Inspection not found');
      return { id: inspectionId };
    });
  }
  async removeInspection(council: string, user: string | null, inspectionId: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(`DELETE FROM property.da_inspection WHERE id=$1`, [inspectionId]);
      if (!r.rowCount) throw new NotFoundException('Inspection not found');
      return { removed: inspectionId };
    });
  }

  // ==========================================================================
  //  Appeals / reviews & breaches (enforcement)
  // ==========================================================================
  async addAppeal(council: string, user: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      await this.assertApp(c, id);
      const r = await c.query(
        `INSERT INTO property.da_appeal (application_id, appeal_type, lodged_date, court_reference, hearing_date, grounds, notes, created_by)
         VALUES ($1,$2,COALESCE($3,current_date),$4,$5,$6,$7,$8) RETURNING id`,
        [id, dto.appealType || 'review', dto.lodgedDate || null, dto.courtReference || null, dto.hearingDate || null, dto.grounds || null, dto.notes || null, user]);
      return { id: r.rows[0].id };
    });
  }
  async updateAppeal(council: string, user: string | null, appealId: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `UPDATE property.da_appeal SET appeal_type=COALESCE($2,appeal_type), court_reference=$3, hearing_date=$4,
           grounds=COALESCE($5,grounds), outcome=$6, outcome_date=$7, notes=COALESCE($8,notes) WHERE id=$1`,
        [appealId, dto.appealType || null, dto.courtReference || null, dto.hearingDate || null, dto.grounds || null,
         dto.outcome || null, dto.outcome ? (dto.outcomeDate || new Date().toISOString().slice(0, 10)) : null, dto.notes || null]);
      if (!r.rowCount) throw new NotFoundException('Appeal not found');
      return { id: appealId };
    });
  }
  async addBreach(council: string, user: string | null, id: string, dto: any) {
    if (!dto.description) throw new BadRequestException('A breach needs a description');
    return this.tenant.withUser(council, user, async (c) => {
      await this.assertApp(c, id);
      const r = await c.query(
        `INSERT INTO property.da_breach (application_id, condition_id, breach_type, description, officer_name, notified_date, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [id, dto.conditionId || null, dto.breachType || 'condition', dto.description, dto.officerName || null, dto.notifiedDate || null, user]);
      return { id: r.rows[0].id };
    });
  }
  async updateBreach(council: string, user: string | null, breachId: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const resolved = dto.isResolved === true || !!dto.rectifiedDate;
      const r = await c.query(
        `UPDATE property.da_breach SET breach_type=COALESCE($2,breach_type), description=COALESCE($3,description),
           officer_name=COALESCE($4,officer_name), notified_date=COALESCE($5,notified_date), notice_served_date=$6,
           rectified_date=$7, outcome=$8, is_resolved=$9 WHERE id=$1`,
        [breachId, dto.breachType || null, dto.description || null, dto.officerName || null, dto.notifiedDate || null,
         dto.noticeServedDate || null, dto.rectifiedDate || null, dto.outcome || null, resolved]);
      if (!r.rowCount) throw new NotFoundException('Breach not found');
      return { id: breachId };
    });
  }

  // ==========================================================================
  //  Notices served about a breach (enforcement)
  //
  //  ======================= WHY THIS EXISTS ================================
  //
  //  `property.da_breach` recorded a breach and one bare `notice_served_date`,
  //  and NOTHING about service: not who it was served on, not the address, not
  //  the time, not the method, not who served it. So the correspondence work
  //  (0226–0228) — which turns every other kind of planning letter into a
  //  document on the application's file — generated nothing for enforcement, and
  //  said so. That was the right call and not a good state: a served-notice
  //  document that cannot name who it was served on prints on a council
  //  letterhead, goes on the file, looks like evidence, and proves nothing. Worse
  //  than the honest gap.
  //
  //  0231 models the fact instead of the symptom. A breach has NOTICES (a notice
  //  of intention, then an order, then a penalty notice — each with its own
  //  issue date and requirement), and a notice is SERVED ON PARTIES, plural,
  //  because an order about unauthorised work is routinely served on the owner
  //  AND the occupier and they are not the same person.
  //
  //  ====================== WHAT REFUSES TO GENERATE ========================
  //
  //  `issueBreachNotice` produces one document per SERVED PARTY, and produces
  //  NOTHING for a party whose service record is incomplete — naming, in the
  //  officer's own words, which facts are missing. Partial generation is
  //  deliberate and per-party: each document is one person's evidence, and
  //  refusing to issue the owner's notice because nobody has yet typed the
  //  occupier's address would be punishing the wrong record.
  // ==========================================================================

  /** The methods of service this product will put on a document, and how each
   *  reads to a person holding one. Checked in the schema too (0231): an
   *  unrecognised method on an enforcement document is a document whose legal
   *  effect nobody can state. */
  private static readonly SERVICE_METHODS: Record<string, string> = {
    personal: 'Personal service', post: 'Post', affixed: 'Affixed to the land',
    email: 'Email', agent: 'Service on an agent',
  };
  /** What each kind of notice is called on the paper it generates. */
  private static readonly NOTICE_TYPES: Record<string, string> = {
    intention: 'Notice of intention to give an order', order: 'Order',
    penalty: 'Penalty notice', stop_work: 'Stop work order', notice: 'Notice',
  };
  private static readonly SERVED_ROLES: Record<string, string> = {
    owner: 'the owner of the land', occupier: 'the occupier of the land',
    builder: 'the builder', certifier: 'the certifier', agent: 'the agent',
    other: 'a person with an interest in the land',
  };

  /** Every notice on a breach, with every party served with it. Read by the
   *  Compliance tab and by the generator, and shaped once so the screen and the
   *  document cannot disagree about who was served. */
  private async breachNotices(council: string, applicationId: string) {
    const notices = await this.tenant.query<any>(council,
      `SELECT n.id, n.breach_id AS "breachId", n.notice_type AS "noticeType", n.reference,
              n.issued_date AS "issuedDate", n.requirement, n.comply_by AS "complyBy",
              n.issued_by_name AS "issuedByName", n.notes
         FROM property.da_breach_notice n
         JOIN property.da_breach b ON b.id = n.breach_id
        WHERE b.application_id = $1
        ORDER BY n.issued_date, n.created_at`, [applicationId]);
    if (!notices.length) return notices;
    const service = await this.tenant.query<any>(council,
      `SELECT s.id, s.notice_id AS "noticeId", s.party_id AS "partyId",
              s.served_on_name AS "servedOnName", s.served_on_kind AS "servedOnKind",
              s.served_on_role AS "servedOnRole", s.service_address AS "serviceAddress",
              s.served_date AS "servedDate", s.served_time AS "servedTime", s.method,
              s.served_by_name AS "servedByName", s.attachment_id AS "attachmentId", s.notes
         FROM property.da_breach_service s
        WHERE s.notice_id = ANY($1::uuid[])
        ORDER BY s.created_at`, [notices.map((n: any) => n.id)]);
    for (const n of notices) {
      n.typeLabel = PlanningService.NOTICE_TYPES[n.noticeType] || 'Notice';
      n.service = service.filter((s: any) => s.noticeId === n.id).map((s: any) => ({
        ...s,
        methodLabel: s.method ? (PlanningService.SERVICE_METHODS[s.method] || s.method) : null,
        /* The shortfall, computed in ONE place and shown on the screen before
         * anybody presses the button. An officer finding out what is missing
         * from an error message after asking for a document is an officer who
         * thinks the product is broken. */
        missing: PlanningService.serviceShortfall(s),
      }));
      n.documents = n.service.filter((s: any) => s.attachmentId).length;
      n.incomplete = n.service.filter((s: any) => s.missing.length).length;
    }
    return notices;
  }

  /**
   * WHAT A SERVED-NOTICE DOCUMENT CANNOT BE GENERATED WITHOUT.
   *
   * Not "nice to have". Each of these is a fact somebody will be asked to swear
   * to, and a document that omits one is a document that answers the wrong
   * question:
   *
   *   the address — service is at a PLACE, and an owner interstate and an
   *     occupier on site are served at two different ones;
   *   the date AND the time — an order's compliance period runs from service, so
   *     "sometime on the 4th" is the argument rather than the answer;
   *   the method — personal service, post and affixing are proved differently;
   *   who served it — a notice nobody served is a notice nobody can swear to.
   *
   * The NAME is not on this list because the schema will not store a service row
   * without one (0231): the failure this whole piece of work exists to prevent is
   * a document with a blank recipient, and that is refused a level lower down
   * where it cannot be forgotten.
   */
  private static serviceShortfall(s: any): string[] {
    const missing: string[] = [];
    if (!String(s.serviceAddress ?? '').trim()) missing.push('the address it was served at');
    if (!s.servedDate) missing.push('the date it was served');
    if (!s.servedTime) missing.push('the time it was served');
    if (!String(s.method ?? '').trim()) missing.push('how it was served');
    if (!String(s.servedByName ?? '').trim()) missing.push('who served it');
    return missing;
  }

  async addBreachNotice(council: string, user: string | null, breachId: string, dto: any) {
    const type = PlanningService.NOTICE_TYPES[String(dto.noticeType || 'notice')] ? String(dto.noticeType || 'notice') : 'notice';
    return this.tenant.withUser(council, user, async (c) => {
      const b = (await c.query(`SELECT id FROM property.da_breach WHERE id=$1`, [breachId])).rows[0];
      if (!b) throw new NotFoundException('Breach not found');
      const officer = user ? (await c.query(`SELECT display_name FROM platform.app_user WHERE id=$1`, [user])).rows[0]?.display_name : null;
      const r = await c.query(
        `INSERT INTO property.da_breach_notice
           (breach_id, notice_type, reference, issued_date, requirement, comply_by, issued_by, issued_by_name, notes, created_by)
         VALUES ($1,$2,$3,COALESCE($4,current_date),$5,$6,$7,$8,$9,$7) RETURNING id`,
        [breachId, type, dto.reference || null, dto.issuedDate || null, dto.requirement || null,
         dto.complyBy || null, user, dto.issuedByName || officer || null, dto.notes || null]);
      return { id: r.rows[0].id };
    });
  }

  async updateBreachNotice(council: string, user: string | null, noticeId: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `UPDATE property.da_breach_notice
            SET notice_type = COALESCE($2, notice_type), reference = $3,
                issued_date = COALESCE($4, issued_date), requirement = COALESCE($5, requirement),
                comply_by = $6, issued_by_name = COALESCE($7, issued_by_name), notes = COALESCE($8, notes)
          WHERE id=$1`,
        [noticeId, PlanningService.NOTICE_TYPES[String(dto.noticeType || '')] ? dto.noticeType : null,
         dto.reference || null, dto.issuedDate || null, dto.requirement || null,
         dto.complyBy || null, dto.issuedByName || null, dto.notes || null]);
      if (!r.rowCount) throw new NotFoundException('Notice not found');
      return { id: noticeId };
    });
  }

  /**
   * RECORD THAT A PARTY WAS SERVED — or amend what was recorded.
   *
   * The name is taken from the DA party where one is chosen, as a SNAPSHOT: a
   * party can be renamed or unlinked afterwards, and what was served was served
   * on the name as it stood on the day. That is also why an unlinked occupier is
   * a perfectly ordinary row here rather than a missing foreign key.
   */
  async recordBreachService(council: string, user: string | null, noticeId: string, dto: any) {
    return this.tenant.withUser(council, user, async (c) => {
      const n = (await c.query(
        `SELECT n.id, b.application_id AS app FROM property.da_breach_notice n
           JOIN property.da_breach b ON b.id = n.breach_id WHERE n.id=$1`, [noticeId])).rows[0];
      if (!n) throw new NotFoundException('Notice not found');

      let name = String(dto.servedOnName ?? '').trim();
      let role: string | null = dto.servedOnRole || null;
      if (dto.partyId) {
        const p = (await c.query(
          `SELECT pt.role, COALESCE(pt.name, cu.full_name) AS name
             FROM property.da_party pt LEFT JOIN property.customer cu ON cu.id = pt.customer_id
            WHERE pt.id=$1 AND pt.application_id=$2`, [dto.partyId, n.app])).rows[0];
        if (!p) throw new BadRequestException('That party is not on this application');
        // A SNAPSHOT, taken once. The party can be renamed or unlinked later;
        // what was served was served on the name as it stood that day.
        name = name || String(p.name || '').trim();
        role = role || p.role || null;
      }
      // The one fact the schema will not store without, refused here in words an
      // officer can act on rather than as a constraint violation.
      if (!name) throw new BadRequestException('A service record has to name who the notice was served on.');
      const method = dto.method && PlanningService.SERVICE_METHODS[dto.method] ? dto.method : null;
      const kind = dto.servedOnKind === 'organisation' ? 'organisation' : 'person';

      if (dto.id) {
        /* A SERVICE RECORD THAT HAS ALREADY PRODUCED A DOCUMENT IS NOT EDITABLE.
         *
         * The document says, in the council's name, that this person was served
         * at this address at this time by this method. Changing the facts
         * underneath it would leave a document on the file asserting something
         * the record no longer says — and the document is the half a court sees.
         * Correcting service is therefore a deliberate act: remove the record
         * (which unlinks it; the document already issued stays on the file,
         * because destroying evidence to tidy a screen is not something this
         * product does) and record service again. */
        const existing = (await c.query(
          `SELECT attachment_id FROM property.da_breach_service WHERE id=$1 AND notice_id=$2`, [dto.id, noticeId])).rows[0];
        if (!existing) throw new NotFoundException('Service record not found');
        if (existing.attachment_id) {
          throw new BadRequestException(
            `A served-notice document has already been produced for ${name} from this record, and it is on the application's file. `
            + 'Remove the service record and record service again if it was wrong — the document already issued stays on the file.');
        }
        const r = await c.query(
          `UPDATE property.da_breach_service
              SET party_id=$2, served_on_name=$3, served_on_kind=$4, served_on_role=$5,
                  service_address=$6, served_date=$7, served_time=$8, method=$9, served_by_name=$10,
                  notes=COALESCE($11, notes)
            WHERE id=$1 AND notice_id=$12`,
          [dto.id, dto.partyId || null, name, kind, role, dto.serviceAddress || null,
           dto.servedDate || null, dto.servedTime || null, method, dto.servedByName || null,
           dto.notes || null, noticeId]);
        if (!r.rowCount) throw new NotFoundException('Service record not found');
        await this.syncBreachServedDate(c, noticeId);
        return { id: dto.id };
      }
      let r;
      try {
        r = await c.query(
          `INSERT INTO property.da_breach_service
             (notice_id, party_id, served_on_name, served_on_kind, served_on_role,
              service_address, served_date, served_time, method, served_by_name, notes, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
          [noticeId, dto.partyId || null, name, kind, role, dto.serviceAddress || null,
           dto.servedDate || null, dto.servedTime || null, method, dto.servedByName || null,
           dto.notes || null, user]);
      } catch (e: any) {
        // The two partial unique indexes from 0231. Two rows for one served party
        // is two documents naming one person on two dates, which is exactly the
        // ambiguity a defence is built out of — so it is refused, in words.
        if (e?.code === '23505') {
          throw new BadRequestException(`${name} is already recorded as served with this notice. Amend that record rather than adding a second one.`);
        }
        throw e;
      }
      await this.syncBreachServedDate(c, noticeId);
      return { id: r.rows[0].id };
    });
  }

  async removeBreachService(council: string, user: string | null, serviceId: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const row = (await c.query(`SELECT notice_id FROM property.da_breach_service WHERE id=$1`, [serviceId])).rows[0];
      if (!row) throw new NotFoundException('Service record not found');
      await c.query(`DELETE FROM property.da_breach_service WHERE id=$1`, [serviceId]);
      await this.syncBreachServedDate(c, row.notice_id);
      return { removed: serviceId };
    });
  }

  /**
   * KEEP `da_breach.notice_served_date` TRUE.
   *
   * The column predates this (0081) and is on the Compliance screen, on the
   * enforcement reports and in every council's saved query. Leaving it to be
   * typed by hand beside a table that now knows the answer would produce two
   * dates for one act of service, and the one somebody quotes is whichever they
   * happened to look at. The earliest recorded service across ALL of the
   * breach's notices is the day the breach was first put to somebody, which is
   * what that column has always meant.
   */
  private async syncBreachServedDate(c: { query: any }, noticeId: string) {
    await c.query(
      `UPDATE property.da_breach b
          SET notice_served_date = (
                SELECT min(s.served_date) FROM property.da_breach_service s
                  JOIN property.da_breach_notice n2 ON n2.id = s.notice_id
                 WHERE n2.breach_id = b.id)
        WHERE b.id = (SELECT breach_id FROM property.da_breach_notice WHERE id=$1)`, [noticeId]);
  }

  /**
   * GENERATE THE SERVED-NOTICE DOCUMENTS — one per party, and none for a party
   * whose service cannot be evidenced.
   *
   * Follows `notifyParties` exactly and on purpose: the same CorrespondenceService,
   * the same council template library (0228, extended by 0231), the same
   * `property.communication` timeline row carrying `attachment_id` so the file and
   * the timeline point at ONE object rather than at two accounts of it. There is
   * no second mechanism for enforcement paper, because a second mechanism is a
   * second thing to forget to encrypt, checksum, describe and sentence.
   *
   * The one difference is where it is FILED. A notification letter is filed
   * against the application; this is filed against the NOTICE — a part of the
   * file (records/file-parts.ts) — so a file holding five enforcement documents
   * says which breach each of them was about. It still resolves up to the
   * development application through `records.file_of`, so it appears on the DA's
   * file and is sentenced under the DA's own class.
   *
   * Running it again is safe and produces nothing new for a party who already
   * has a document: `da_breach_service` holds one row per party per notice, so a
   * second run is a request for the same evidence rather than a second act of
   * service, and two documents naming one person for one service is exactly the
   * ambiguity the schema's two partial unique indexes exist to prevent. That is
   * what makes the ordinary workflow work — complete the service record that was
   * refused, press the button again, get the one document that was missing.
   */
  async issueBreachNotice(council: string, user: string | null, noticeId: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const n = (await c.query(
        `SELECT n.id, n.notice_type AS "noticeType", n.reference, n.issued_date AS "issuedDate",
                n.requirement, n.comply_by AS "complyBy", n.issued_by_name AS "issuedByName",
                b.id AS "breachId", b.breach_type AS "breachType", b.description AS "breachDescription",
                b.application_id AS "applicationId"
           FROM property.da_breach_notice n
           JOIN property.da_breach b ON b.id = n.breach_id
          WHERE n.id=$1`, [noticeId])).rows[0];
      if (!n) throw new NotFoundException('Notice not found');
      const app = (await c.query(
        `SELECT a.application_number, a.description, a.officer_name, a.status_id,
                t.name AS type_name, p.formatted_address
           FROM property.da_application a
           LEFT JOIN property.da_application_type t ON t.id=a.type_id
           LEFT JOIN property.property p ON p.id=a.property_id
          WHERE a.id=$1`, [n.applicationId])).rows[0];
      if (!app) throw new NotFoundException('Application not found');

      const rows = (await c.query(
        `SELECT s.id, s.served_on_name, s.served_on_kind, s.served_on_role,
                s.service_address, s.served_date, s.served_time, s.method, s.served_by_name,
                s.attachment_id
           FROM property.da_breach_service s WHERE s.notice_id=$1 ORDER BY s.created_at`, [noticeId])).rows;
      if (!rows.length) {
        // Nobody served is not a document. An "issued" notice on a file with no
        // recipient is precisely the artefact this work exists to prevent.
        return {
          notice: noticeId, documents: 0, alreadyFiled: 0, refused: 0, refusals: [] as any[],
          warning: 'No party is recorded as served with this notice, so there is nothing to produce. '
            + 'Record who it was served on, where, when and how first.',
        };
      }

      const typeLabel = PlanningService.NOTICE_TYPES[n.noticeType] || 'Notice';
      const documentType = `${typeLabel} — served`;
      const names: string[] = [];
      const refusals: Array<{ servedOn: string; missing: string[]; reason: string }> = [];
      let documents = 0; let alreadyFiled = 0; let warning: string | null = null;

      for (const s of rows) {
        /* ONE ACT OF SERVICE, ONE DOCUMENT. A party who already has one is
         * skipped rather than given a second: `da_breach_service` holds one row
         * per party per notice, so re-running this is not a second act of
         * service — it is a request for the same evidence again, and two
         * documents naming one person for one service is exactly the ambiguity
         * the two partial unique indexes exist to prevent. Serving somebody a
         * SECOND time is a second service record (or a second notice), and that
         * produces its own document. */
        if (s.attachment_id) { alreadyFiled++; continue; }
        const shortfall = PlanningService.serviceShortfall({
          serviceAddress: s.service_address, servedDate: s.served_date,
          servedTime: s.served_time, method: s.method, servedByName: s.served_by_name,
        });
        if (shortfall.length) {
          /* REFUSED, AND NOTHING PRODUCED. Not a document with gaps in it: a
           * served-notice document missing the address or the time is one that
           * will be relied on and then fall over, and it is indistinguishable on
           * a file listing from one that is complete. */
          refusals.push({
            servedOn: s.served_on_name,
            missing: shortfall,
            reason: `No document was produced for ${s.served_on_name}: the service record does not say `
              + `${shortfall.join(', ')}. A served notice that cannot evidence how it was served is not evidence.`,
          });
          continue;
        }

        const servedOn = auDate(s.served_date);
        const at = String(s.served_time).slice(0, 5);
        const roleWords = s.served_on_role ? (PlanningService.SERVED_ROLES[s.served_on_role] || s.served_on_role) : null;
        const complyLine = n.complyBy
          ? `You must comply with this notice by ${auDate(n.complyBy)}.`
          : '';
        const body = String(n.requirement || '').trim()
          || `You are served with this ${typeLabel.toLowerCase()} in relation to ${n.breachDescription}.`;

        const doc = await this.correspondence.issue(council, c, {
          kind: 'da_breach_notice',
          // Filed against the NOTICE — see the doc-block. It resolves up to the
          // application and is sentenced under the application's own class.
          entityCode: 'da_breach_notice', recordId: noticeId,
          documentType, reference: app.application_number,
          recipientName: s.served_on_name, recipientRole: roleWords,
          // The METHOD is how it went. 'affixed' is not a delivery preference and
          // the document says so in words.
          channel: s.method,
          subject: `${typeLabel}${n.reference ? ` ${n.reference}` : ''} — ${app.application_number}`,
          body,
          // The date the document carries is the day SERVICE was effected, not
          // the day somebody pressed the button: the compliance period runs from
          // the former and a records date that is neither is worth nothing.
          sentOn: String(s.served_date).slice(0, 10),
          labels: { recipient: 'Served on', date: 'Date served', channel: 'Method of service', verb: 'served on', stamp: 'Served' },
          evidence: [
            { label: 'Notice', value: `${typeLabel}${n.reference ? ` ${n.reference}` : ''}, issued ${auDate(n.issuedDate)}` },
            { label: 'Breach', value: `${String(n.breachType || '').replace(/_/g, ' ')} — ${n.breachDescription}` },
            { label: 'Served at', value: s.service_address },
            { label: 'Time of service', value: at },
            { label: 'Served by', value: s.served_by_name },
            { label: 'Comply by', value: n.complyBy ? auDate(n.complyBy) : '' },
          ],
          merge: {
            propertyAddress: app.formatted_address || '',
            proposal: app.description || '',
            applicationType: app.type_name || '',
            officerName: n.issuedByName || app.officer_name || '',
            noticeTypeLabel: typeLabel,
            noticeReference: n.reference ? `Notice ${n.reference}` : '',
            breachDescription: n.breachDescription || '',
            requirement: body,
            complyByLine: complyLine,
            serviceAddress: s.service_address || '',
            servedDate: servedOn,
            servedTime: at,
            methodLabel: PlanningService.SERVICE_METHODS[s.method] || s.method,
            servedByName: s.served_by_name || '',
          },
          user,
        });

        if (!doc.attachmentId) {
          refusals.push({ servedOn: s.served_on_name, missing: [], reason: doc.failure || 'The document could not be generated.' });
          warning = warning || doc.failure;
          continue;
        }
        documents++;
        names.push(s.served_on_name);
        await c.query(`UPDATE property.da_breach_service SET attachment_id=$2 WHERE id=$1`, [s.id, doc.attachmentId]);

        /* THE TIMELINE, THE SAME WAY THE NOTIFICATION LETTERS DO IT. One row per
         * served party on the APPLICATION, carrying the document, so the history
         * an officer reads and the file they open point at the same object rather
         * than at two accounts of it.
         *
         * ONE ROW, AND NOT ALSO ONE ON THE PERSON'S CUSTOMER RECORD — which is
         * where notifyParties writes its second copy. A notification letter is
         * correspondence in a relationship with a resident and belongs on their
         * timeline; an order about unauthorised work is a record on an
         * ENFORCEMENT file, and copying its wording onto a customer record would
         * put "structure erected without consent" in front of every officer who
         * opens that resident for an unrelated reason, and put a second copy of it
         * somewhere a resident erasure has to find. The file is where it belongs
         * and the file is where it stays. */
        const comm = (await c.query(
          `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, created_by)
           VALUES ('da_application',$1,$2,'outbound',$3,$4,$5) RETURNING id`,
          [n.applicationId, s.method === 'email' ? 'email' : 'notice',
           `${typeLabel} served on ${s.served_on_name}${roleWords ? ` (${roleWords})` : ''}`.slice(0, 300),
           body, user])).rows[0].id;
        await c.query(`UPDATE property.communication SET attachment_id=$2 WHERE id=$1`, [comm, doc.attachmentId]);
      }

      /* THE BREADCRUMB, INCLUDING THE SHORTFALL. An officer reading the history
       * two years later can see that a notice was served on two parties and only
       * one document was kept — the one fact that would otherwise be invisible. */
      const note = documents
        ? `${typeLabel}${n.reference ? ` ${n.reference}` : ''} served on ${documents} part${documents === 1 ? 'y' : 'ies'}: ${names.join(', ')}`
          + (refusals.length ? ` — ${refusals.length} could NOT be evidenced and ${refusals.length === 1 ? 'is' : 'are'} not on the file` : '')
        : `${typeLabel}${n.reference ? ` ${n.reference}` : ''} — no served-notice document could be produced: `
          + `${refusals.length} service record${refusals.length === 1 ? '' : 's'} incomplete`;
      // A run that produced and refused nothing is not an event on the file. An
      // officer pressing the button twice should not leave two identical
      // breadcrumbs in the history of the application.
      if (documents || refusals.length) {
        await c.query(
          `INSERT INTO property.da_status_history (application_id, from_status_id, to_status_id, note, changed_by)
           VALUES ($1,$2,$2,$3,$4)`,
          [n.applicationId, app.status_id || null, note.slice(0, 400), user]);
      }

      return {
        notice: noticeId, documents, alreadyFiled, refused: refusals.length, refusals,
        warning: warning || (refusals.length && !documents
          ? refusals[0].reason
          : refusals.length ? `${refusals.length} served part${refusals.length === 1 ? 'y has' : 'ies have'} no document, because their service record is incomplete.` : null),
      };
    });
  }

  // ==========================================================================
  //  Checklist
  // ==========================================================================
  async setChecklistItem(council: string, user: string | null, itemId: string, dto: { satisfied: boolean; note?: string }) {
    return this.tenant.withUser(council, user, async (c) => {
      const r = await c.query(
        `UPDATE property.da_checklist_item SET is_satisfied=$2, satisfied_by=CASE WHEN $2 THEN $3::uuid ELSE NULL END,
           satisfied_at=CASE WHEN $2 THEN now() ELSE NULL END, note=COALESCE($4,note) WHERE id=$1`,
        [itemId, dto.satisfied === true, user, dto.note || null]);
      if (!r.rowCount) throw new NotFoundException('Checklist item not found');
      return { id: itemId, satisfied: dto.satisfied === true };
    });
  }
  async addChecklistItem(council: string, user: string | null, id: string, dto: { label: string; isRequired?: boolean }) {
    if (!dto.label) throw new BadRequestException('A checklist item needs a label');
    return this.tenant.withUser(council, user, async (c) => {
      await this.assertApp(c, id);
      const ord = Number((await c.query(`SELECT COALESCE(max(sort_order),100)+10 AS n FROM property.da_checklist_item WHERE application_id=$1`, [id])).rows[0].n);
      const r = await c.query(`INSERT INTO property.da_checklist_item (application_id, label, is_required, sort_order) VALUES ($1,$2,$3,$4) RETURNING id`,
        [id, dto.label, dto.isRequired !== false, ord]);
      return { id: r.rows[0].id };
    });
  }

  // ==========================================================================
  //  Related applications & post-consent child certificates
  // ==========================================================================
  /** Create a child certificate (CC / OC / Subdivision …) from a determined DA,
   *  copying the property + parties and linking it back to the parent. */
  async createChildCertificate(council: string, user: string | null, parentId: string, dto: { typeId: string; description?: string }) {
    if (!dto.typeId) throw new BadRequestException('Choose the certificate type');
    return this.tenant.withUser(council, user, async (c) => {
      const parent = (await c.query(`SELECT * FROM property.da_application WHERE id=$1`, [parentId])).rows[0];
      if (!parent) throw new NotFoundException('Parent application not found');
      const type = (await c.query(`SELECT * FROM property.da_application_type WHERE id=$1`, [dto.typeId])).rows[0];
      if (!type) throw new NotFoundException('Certificate type not found');
      const lodged = new Date().toISOString().slice(0, 10);
      const num = await this.nextApplicationNumber(c, type.prefix, lodged);
      const lodgedStatus = (await c.query(`SELECT id FROM property.da_status WHERE code='lodged'`)).rows[0];
      const child = await c.query(
        `INSERT INTO property.da_application
           (application_number, type_id, category, source, property_id, applicant_customer_id, owner_customer_id,
            applicant_name, owner_consent, description, estimated_cost, status_id, lodged_date, statutory_days,
            parent_application_id, created_by, updated_by)
         VALUES ($1,$2,$3,'counter',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15) RETURNING id`,
        [num, dto.typeId, type.category, parent.property_id, parent.applicant_customer_id, parent.owner_customer_id,
         parent.applicant_name, parent.owner_consent, dto.description || `${type.name} pursuant to ${parent.application_number}`,
         parent.estimated_cost, lodgedStatus?.id || null, lodged, type.statutory_days, parentId, user]);
      const childId = child.rows[0].id;
      // copy the parties and materialise the certificate checklist
      await c.query(`INSERT INTO property.da_party (application_id, role, customer_id, name, licence_number, email, phone, notify_preference, is_primary, created_by)
                     SELECT $1, role, customer_id, name, licence_number, email, phone, notify_preference, is_primary, $2 FROM property.da_party WHERE application_id=$3`, [childId, user, parentId]);
      await c.query(`INSERT INTO property.da_checklist_item (application_id, template_id, label, is_required, sort_order)
                     SELECT $1, tpl.id, tpl.label, tpl.is_required, tpl.sort_order FROM property.da_checklist_template tpl
                      WHERE tpl.is_active AND (tpl.type_id IS NULL OR tpl.type_id=$2)`, [childId, dto.typeId]);
      await c.query(`INSERT INTO property.da_status_history (application_id, to_status_id, note, clock_day, changed_by) VALUES ($1,$2,$3,0,$4)`,
        [childId, lodgedStatus?.id || null, `Created from ${parent.application_number}`, user]);
      return { id: childId, applicationNumber: num };
    });
  }
  /** Applications related to this one (parent + siblings + children). */
  async listRelated(council: string, id: string) {
    const a = (await this.tenant.query<any>(council, `SELECT parent_application_id FROM property.da_application WHERE id=$1`, [id]))[0];
    if (!a) throw new NotFoundException('Application not found');
    const rootId = a.parent_application_id || id;
    return this.tenant.query(council,
      `SELECT app.id, app.application_number AS "applicationNumber", t.name AS "typeName", s.name AS "statusName",
              s.color AS "statusColor", app.determination, app.parent_application_id AS "parentApplicationId",
              (app.id=$2) AS "isSelf"
         FROM property.da_application app
         LEFT JOIN property.da_application_type t ON t.id=app.type_id
         LEFT JOIN property.da_status s ON s.id=app.status_id
        WHERE app.id=$1 OR app.parent_application_id=$1 OR app.id=$2 OR app.parent_application_id=$2
        ORDER BY app.parent_application_id NULLS FIRST, app.lodged_date`, [rootId, id]);
  }

  // ==========================================================================
  //  Dashboard, register & statistics
  // ==========================================================================
  async dashboard(council: string) {
    const q = (sql: string, p: any[] = []) => this.tenant.query<any>(council, sql, p);
    const counts = (await q(
      `SELECT
         count(*) FILTER (WHERE s.is_open) AS open,
         count(*) FILTER (WHERE s.code='lodged') AS lodged,
         count(*) FILTER (WHERE s.code='on_notification') AS on_notification,
         count(*) FILTER (WHERE s.stops_clock) AS awaiting_info,
         count(*) FILTER (WHERE a.determination_date IS NULL AND ${CLOCK_ELAPSED} > a.statutory_days) AS overdue,
         count(*) FILTER (WHERE a.determination IS NOT NULL AND a.determination_date >= date_trunc('month', current_date)) AS determined_this_month
       FROM property.da_application a LEFT JOIN property.da_status s ON s.id=a.status_id`))[0];
    // clock watchlist — open apps closest to (or past) their statutory deadline
    const watchlist = await q(
      `SELECT a.id, a.application_number AS "applicationNumber", t.name AS "typeName", s.name AS "statusName", s.color AS "statusColor",
              a.statutory_days AS "statutoryDays", ${CLOCK_ELAPSED} AS "clockElapsed",
              (a.statutory_days - ${CLOCK_ELAPSED}) AS "clockRemaining",
              (${CLOCK_ELAPSED} > a.statutory_days) AS "isOverdue", p.formatted_address AS "propertyAddress"
         FROM property.da_application a
         LEFT JOIN property.da_application_type t ON t.id=a.type_id
         LEFT JOIN property.da_status s ON s.id=a.status_id
         LEFT JOIN property.property p ON p.id=a.property_id
        WHERE a.determination_date IS NULL AND s.is_open
        ORDER BY (a.statutory_days - ${CLOCK_ELAPSED}) ASC LIMIT 12`);
    const overdueReferrals = await q(
      `SELECT r.id, r.body_name AS "bodyName", r.due_date AS "dueDate", a.id AS "applicationId", a.application_number AS "applicationNumber"
         FROM property.da_referral r JOIN property.da_application a ON a.id=r.application_id
        WHERE r.response='pending' AND r.due_date < current_date ORDER BY r.due_date LIMIT 12`);
    const byType = await q(
      `SELECT t.name AS "typeName", count(*) FILTER (WHERE s.is_open) AS open
         FROM property.da_application a LEFT JOIN property.da_application_type t ON t.id=a.type_id
         LEFT JOIN property.da_status s ON s.id=a.status_id GROUP BY t.name, t.sort_order ORDER BY t.sort_order`);
    return {
      openApplications: Number(counts.open || 0),
      lodged: Number(counts.lodged || 0),
      onNotification: Number(counts.on_notification || 0),
      awaitingInfo: Number(counts.awaiting_info || 0),
      overdue: Number(counts.overdue || 0),
      determinedThisMonth: Number(counts.determined_this_month || 0),
      watchlist, overdueReferrals, byType,
    };
  }

  /* The determination register's predicate, shared by the list and the count so
     the two can never disagree about what the filters mean. */
  private registerWhere(opts: { year?: string; determination?: string; q?: string }) {
    const params: any[] = []; const where: string[] = ['a.determination_date IS NOT NULL'];
    if (opts.determination) { params.push(opts.determination); where.push(`a.determination=$${params.length}`); }
    if (opts.year) { params.push(Number(opts.year)); where.push(`EXTRACT(YEAR FROM a.determination_date)=$${params.length}`); }
    if (opts.q) { params.push(`%${opts.q}%`); where.push(`(a.application_number ILIKE $${params.length} OR a.description ILIKE $${params.length} OR (p.formatted_address ILIKE $${params.length} AND NOT EXISTS (SELECT 1 FROM property.customer sx WHERE sx.id=a.applicant_customer_id AND sx.register_suppressed)))`); }
    return { where, params };
  }

  /** The public determination register (finalised applications). */
  register(council: string, opts: { year?: string; determination?: string; q?: string } = {}) {
    const { where, params } = this.registerWhere(opts);
    return this.tenant.query(council,
      `SELECT a.id, a.application_number AS "applicationNumber", t.name AS "typeName", a.description,
              a.determination, a.determination_date AS "determinationDate", a.consent_date AS "consentDate",
              a.lapse_date AS "lapseDate", a.estimated_cost AS "estimatedCost",
              CASE WHEN coalesce(sup.register_suppressed, false) THEN 'Withheld at the applicant''s request' ELSE p.formatted_address END AS "propertyAddress"
         FROM property.da_application a
         LEFT JOIN property.da_application_type t ON t.id=a.type_id
         LEFT JOIN property.property p ON p.id=a.property_id
         LEFT JOIN property.customer sup ON sup.id=a.applicant_customer_id
        WHERE ${where.join(' AND ')} ORDER BY a.determination_date DESC LIMIT ${REGISTER_CAP}`, params);
  }

  /**
   * How many determined applications the filters really match.
   *
   * This register is headed "the public register of determined applications",
   * and a determination register is a statutory disclosure rather than a
   * convenience list: the whole point of it is that anybody can check what
   * council approved. It returned the most recent 500, which on the
   * 20,000-application scale database is a couple of years, and the screen then
   * filtered those 500 in the browser. A neighbour ringing about a consent from
   * 2019, or a councillor checking an approval they had been asked about, was
   * told the register held nothing of the kind. The register was not empty; the
   * search had never reached that far back.
   *
   * Counted in the database over the same predicate. Measured on the scale
   * database at 4.7 ms for the unfiltered count of determined applications
   * (EXPLAIN ANALYZE: one sequential pass, no row payload built), which is a
   * price worth paying once per screen open.
   */
  async registerCount(council: string, opts: { year?: string; determination?: string; q?: string } = {}): Promise<RegisterCount> {
    const { where, params } = this.registerWhere(opts);
    const [r] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n
         FROM property.da_application a
         LEFT JOIN property.property p ON p.id=a.property_id
        WHERE ${where.join(' AND ')}`, params);
    return { total: Number(r?.n || 0), cap: REGISTER_CAP };
  }

  async statistics(council: string) {
    const q = (sql: string, p: any[] = []) => this.tenant.query<any>(council, sql, p);
    // determined applications this FY: median/mean net assessment days, approval rate
    const determined = await q(
      `SELECT a.determination, (a.determination_date - a.lodged_date - a.clock_stopped_days) AS net_days, a.estimated_cost
         FROM property.da_application a
        WHERE a.determination_date IS NOT NULL AND a.determination IN ('approved','refused')`);
    const n = determined.length;
    const approved = determined.filter((d: any) => d.determination === 'approved').length;
    const netDaysList = determined.map((d: any) => Number(d.net_days)).filter((x) => !isNaN(x)).sort((a, b) => a - b);
    const mean = netDaysList.length ? round2(netDaysList.reduce((s, x) => s + x, 0) / netDaysList.length) : 0;
    const median = netDaysList.length ? netDaysList[Math.floor(netDaysList.length / 2)] : 0;
    const totalValue = determined.filter((d: any) => d.determination === 'approved').reduce((s: number, d: any) => s + Number(d.estimated_cost || 0), 0);
    const byMonth = await q(
      `SELECT to_char(date_trunc('month', a.determination_date), 'YYYY-MM') AS month,
              count(*) FILTER (WHERE a.determination='approved') AS approved,
              count(*) FILTER (WHERE a.determination='refused') AS refused
         FROM property.da_application a WHERE a.determination_date IS NOT NULL
          AND a.determination_date >= (current_date - interval '12 months')
        GROUP BY 1 ORDER BY 1`);
    return {
      determinedCount: n,
      approvalRate: n ? round2((approved / n) * 100) : 0,
      meanAssessmentDays: mean,
      medianAssessmentDays: median,
      approvedValue: round2(totalValue),
      byMonth,
    };
  }

  // ==========================================================================
  //  Statutory fee scales + saved quotes
  // ==========================================================================
  listFeeScales(council: string) {
    return this.tenant.query(council,
      `SELECT s.id, s.code, s.name, s.category, s.description, s.is_active AS "isActive",
              (SELECT count(*) FROM property.da_fee_scale_band b WHERE b.scale_id=s.id) AS "bandCount"
         FROM property.da_fee_scale s ORDER BY s.code`);
  }
  async getFeeScale(council: string, id: string) {
    const s = (await this.tenant.query<any>(council,
      `SELECT id, code, name, category, description, is_active AS "isActive" FROM property.da_fee_scale WHERE id=$1`, [id]))[0];
    if (!s) throw new NotFoundException('Fee scale not found');
    s.bands = await this.tenant.query(council,
      `SELECT id, min_cost AS "minCost", max_cost AS "maxCost", base_fee AS "baseFee", rate_per_1000 AS "ratePer1000", sort_order AS "sortOrder"
         FROM property.da_fee_scale_band WHERE scale_id=$1 ORDER BY sort_order, min_cost`, [id]);
    return s;
  }
  async saveFeeScale(council: string, user: string | null, dto: any) {
    if (!dto.code || !dto.name) throw new BadRequestException('A fee scale needs a code and name');
    return this.tenant.withUser(council, user, async (c) => {
      let scaleId = dto.id;
      if (scaleId) {
        await c.query(`UPDATE property.da_fee_scale SET name=$2, category=$3, description=$4, is_active=$5 WHERE id=$1`,
          [scaleId, dto.name, dto.category || null, dto.description || null, dto.isActive !== false]);
      } else {
        if ((await c.query(`SELECT id FROM property.da_fee_scale WHERE code=$1`, [dto.code])).rows[0]) throw new BadRequestException('A scale with that code already exists');
        scaleId = (await c.query(`INSERT INTO property.da_fee_scale (code, name, category, description, is_active) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
          [dto.code, dto.name, dto.category || null, dto.description || null, dto.isActive !== false])).rows[0].id;
      }
      if (Array.isArray(dto.bands)) {
        await c.query(`DELETE FROM property.da_fee_scale_band WHERE scale_id=$1`, [scaleId]);
        let seq = 0;
        for (const b of dto.bands) {
          seq += 10;
          await c.query(`INSERT INTO property.da_fee_scale_band (scale_id, min_cost, max_cost, base_fee, rate_per_1000, sort_order) VALUES ($1,$2,$3,$4,$5,$6)`,
            [scaleId, Number(b.minCost || 0), b.maxCost != null && b.maxCost !== '' ? Number(b.maxCost) : null, Number(b.baseFee || 0), Number(b.ratePer1000 || 0), seq]);
        }
      }
      return { id: scaleId };
    });
  }

  /** Calculate a fee from a scale (by id or matching development category) for a
   *  given estimated cost. Returns the amount and the band that applied. */
  async calculateFee(council: string, opts: { scaleId?: string; category?: string; cost: number }) {
    const cost = Number(opts.cost || 0);
    let scale: any;
    if (opts.scaleId) scale = (await this.tenant.query<any>(council, `SELECT id FROM property.da_fee_scale WHERE id=$1 AND is_active`, [opts.scaleId]))[0];
    if (!scale && opts.category) scale = (await this.tenant.query<any>(council, `SELECT id FROM property.da_fee_scale WHERE category=$1 AND is_active ORDER BY code LIMIT 1`, [opts.category]))[0];
    if (!scale) scale = (await this.tenant.query<any>(council, `SELECT id FROM property.da_fee_scale WHERE is_active ORDER BY (category IS NULL) DESC, code LIMIT 1`))[0];
    if (!scale) throw new BadRequestException('No active fee scale is configured.');
    const band = (await this.tenant.query<any>(council,
      `SELECT * FROM property.da_fee_scale_band WHERE scale_id=$1 AND $2 >= min_cost AND ($2 <= max_cost OR max_cost IS NULL) ORDER BY min_cost DESC LIMIT 1`, [scale.id, cost]))[0];
    if (!band) return { scaleId: scale.id, cost, fee: 0, band: null };
    // base + rate per $1,000 (or part) of cost over the band floor
    const over = Math.max(0, cost - Number(band.min_cost));
    const increments = Math.ceil(round2(over) / 1000);
    const fee = round2(Number(band.base_fee) + Number(band.rate_per_1000) * increments);
    return { scaleId: scale.id, cost, fee, band: { minCost: Number(band.min_cost), maxCost: band.max_cost != null ? Number(band.max_cost) : null, baseFee: Number(band.base_fee), ratePer1000: Number(band.rate_per_1000), increments } };
  }

  /** Prepare and save a fee quote for an application (recallable later). */
  async quoteFee(council: string, user: string | null, applicationId: string, dto: { scaleId?: string; cost?: number; description?: string }) {
    return this.tenant.withUser(council, user, async (c) => {
      const app = (await c.query(`SELECT estimated_cost, category FROM property.da_application WHERE id=$1`, [applicationId])).rows[0];
      if (!app) throw new NotFoundException('Application not found');
      const cost = dto.cost != null ? Number(dto.cost) : Number(app.estimated_cost);
      const calc = await this.calculateFee(council, { scaleId: dto.scaleId, category: app.category, cost });
      const num = (await c.query(`SELECT meta.next_sequence_value('FEE_QUOTE_NUMBER') AS n`)).rows[0].n;
      const r = await c.query(
        `INSERT INTO property.da_fee_quote (quote_number, application_id, scale_id, estimated_cost, computed_fee, description, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [num, applicationId, calc.scaleId, cost, calc.fee, dto.description || 'Development application fee', user]);
      return { id: r.rows[0].id, quoteNumber: num, computedFee: calc.fee, band: calc.band };
    });
  }
  listQuotes(council: string, applicationId: string) {
    return this.tenant.query(council,
      `SELECT id, quote_number AS "quoteNumber", estimated_cost AS "estimatedCost", computed_fee AS "computedFee",
              description, status, created_at AS "createdAt"
         FROM property.da_fee_quote WHERE application_id=$1 ORDER BY created_at DESC`, [applicationId]);
  }
  /** Apply a saved quote to its application as a payable fee. */
  async applyQuote(council: string, user: string | null, quoteId: string) {
    return this.tenant.withUser(council, user, async (c) => {
      const q = (await c.query(`SELECT * FROM property.da_fee_quote WHERE id=$1`, [quoteId])).rows[0];
      if (!q) throw new NotFoundException('Quote not found');
      if (q.status === 'applied') throw new BadRequestException('This quote has already been applied.');
      if (!q.application_id) throw new BadRequestException('This quote is not attached to an application.');
      const fee = await c.query(`INSERT INTO property.da_fee (application_id, description, amount) VALUES ($1,$2,$3) RETURNING id`,
        [q.application_id, `${q.description} (quote ${q.quote_number})`, Number(q.computed_fee)]);
      await c.query(`UPDATE property.da_application SET fee_total=(SELECT COALESCE(sum(amount),0) FROM property.da_fee WHERE application_id=$1) WHERE id=$1`, [q.application_id]);
      await c.query(`UPDATE property.da_fee_quote SET status='applied', applied_fee_id=$2 WHERE id=$1`, [quoteId, fee.rows[0].id]);
      return { id: quoteId, feeId: fee.rows[0].id, amount: Number(q.computed_fee) };
    });
  }

  // ==========================================================================
  //  NSW Planning Portal integration
  // ==========================================================================
  /**
   * The portal settings as the SETTINGS SCREEN may see them.
   *
   * THE KEY IS NEVER IN HERE, and never was — the column has always been
   * projected down to a `hasApiKey` boolean, which is the same shape
   * `GET /api/email/settings` was moved to when it was found returning the SMTP
   * password in clear text. That half was already right; what was wrong was the
   * column itself, which held the key as plain text at rest. See
   * planning-secret.ts.
   *
   * The projection is written out field by field rather than returning the row,
   * so the key cannot come back by accident the next time a column is added to
   * this table. A `SELECT *` here would be one careless edit away from putting
   * the credential on the wire.
   *
   * `keyUnreadable` is the question somebody actually has after restoring a
   * backup onto a new machine — "what do I have to re-enter?" — answered on the
   * page where they would re-enter it, rather than left to be discovered a
   * fortnight later when a portal call fails. It is a boolean about the KEY's
   * state and discloses nothing about its value.
   */
  async getPortalConfig(council: string) {
    /*
     * Convert-once-then-strict, and the ORDER here matters.
     *
     * The one-time sweep that seals an existing council's plaintext runs on the
     * first read or write of ANY protected secret. If we read the row first and
     * ran the sweep second, the very first settings load after an upgrade would
     * hold the plaintext it fetched a moment ago while the sweep replaced it
     * with an envelope — and the readability probe below would then report a
     * perfectly good key as unreadable, exactly once, to the one person most
     * likely to act on it by pasting a new key in. Waiting for the sweep first
     * removes the window rather than tolerating it.
     *
     * A sweep that cannot run at all (an un-migrated database mid-upgrade) must
     * not take the planning settings page down with it: the read below still
     * works, and `secrets.read` returns the stored value as-is in that state.
     */
    await secrets.ensureMigrated(this.tenant, council).catch(() => 'legacy' as const);
    const row = (await this.tenant.query<any>(council,
      `SELECT enabled, api_base AS "apiBase", council_ref AS "councilRef", auto_ingest AS "autoIngest",
              last_sync AS "lastSync", api_key AS "storedKey"
         FROM property.planning_portal_config WHERE id=1`))[0];
    if (!row) return { enabled: false, apiBase: null, councilRef: null, autoIngest: false, lastSync: null, hasApiKey: false, keyUnreadable: false };
    const stored: string | null = row.storedKey ?? null;
    const hasApiKey = !!stored;
    let keyUnreadable = false;
    if (hasApiKey) {
      try {
        await secrets.read(this.tenant, council, PLANNING_PORTAL_API_KEY(council), stored);
      } catch (e) {
        // Only a decryption failure is "unreadable". Anything else — a database
        // error, a missing table — is a real fault and must not be dressed up as
        // a lost key, which would send an administrator hunting for a keyring
        // that is sitting exactly where it should be.
        if (!(e instanceof SecretUnavailableError)) throw e;
        keyUnreadable = true;
      }
    }
    return {
      enabled: row.enabled, apiBase: row.apiBase, councilRef: row.councilRef,
      autoIngest: row.autoIngest, lastSync: row.lastSync,
      hasApiKey, keyUnreadable,
    };
  }

  /**
   * The plaintext key, for the one thing that has a right to it: an outbound
   * call to the NSW Planning Portal on the council's behalf.
   *
   * Nothing calls it yet — the integration is inbound only today (the Portal
   * posts to `portal/ingest`) — and it exists anyway so that the FIRST outbound
   * call has one obvious, correct way to obtain the key and no reason to reach
   * for the column. A credential with no accessor is a credential the next
   * person reads out of the table by hand.
   *
   * `readOrNull`: a key that cannot be decrypted is reported as absent, because
   * the designed, safe state for this integration is "not configured" — the
   * portal ingest is already gated on `enabled` and every other planning
   * function works without it. It must never fall back to sending an `lgs1.`
   * envelope to the Portal as a bearer credential, which is a failed
   * authentication repeated once per call and is how an API account gets
   * suspended.
   */
  async portalApiKey(council: string): Promise<string | null> {
    await secrets.ensureMigrated(this.tenant, council).catch(() => 'legacy' as const);
    const row = (await this.tenant.query<any>(council,
      `SELECT api_key AS "storedKey" FROM property.planning_portal_config WHERE id=1`))[0];
    return secrets.readOrNull(this.tenant, council, PLANNING_PORTAL_API_KEY(council), row?.storedKey ?? null);
  }

  /**
   * Save the portal settings.
   *
   * BLANK MEANS KEEP, which is the same contract as the mail settings and for
   * the same reason: the browser is never sent the key, so it has nothing to
   * send back, and a save that treated the empty box as "clear it" would wipe
   * the credential every time somebody corrected the API base or ticked
   * auto-ingest. That is why removing a key needs its own deliberate action —
   * `clearPortalApiKey` below — rather than being a side effect of an empty
   * field.
   */
  async savePortalConfig(council: string, user: string | null, dto: any) {
    // Sealed OUTSIDE the transaction, and deliberately so: sealing is pure
    // computation plus, at most, the one-time conversion sweep, which takes the
    // same advisory lock this transaction would then be holding. Doing it inside
    // would be one careless refactor away from a self-deadlock.
    const supplied = dto.apiKey != null && String(dto.apiKey).trim() !== '' ? String(dto.apiKey).trim() : null;
    const sealed = supplied
      ? await secrets.seal(this.tenant, council, PLANNING_PORTAL_API_KEY(council), supplied)
      : null;
    return this.tenant.withUser(council, user, async (c) => {
      await c.query(
        `UPDATE property.planning_portal_config
            SET enabled=COALESCE($1,enabled), api_base=$2, council_ref=$3, auto_ingest=COALESCE($4,auto_ingest),
                api_key=CASE WHEN $5::text IS NOT NULL AND $5<>'' THEN $5 ELSE api_key END WHERE id=1`,
        [typeof dto.enabled === 'boolean' ? dto.enabled : null, dto.apiBase || null, dto.councilRef || null,
         typeof dto.autoIngest === 'boolean' ? dto.autoIngest : null, sealed]);
      return this.getPortalConfig(council);
    });
  }

  /**
   * Remove the stored key.
   *
   * "Blank means keep" makes deletion impossible through the save path, so the
   * council that has rotated its Portal credential — or is decommissioning the
   * integration — needs an explicit way to say "there is no key here any more".
   * The same gap was closed on the mail settings with
   * `POST /api/email/settings/clear-secret`; this is the same shape, so a
   * council does not have to learn two ways to retire a credential.
   */
  async clearPortalApiKey(council: string, user: string | null) {
    await this.tenant.withUser(council, user, async (c) => {
      await c.query(`UPDATE property.planning_portal_config SET api_key=NULL WHERE id=1`);
    });
    PlanningService.log.warn(`${council}: the NSW Planning Portal API key was cleared.`);
    return this.getPortalConfig(council);
  }

  /** Ingest an application from a NSW Planning Portal payload. Config-gated: the
   *  portal integration must be enabled. Matches the property by known reference
   *  and creates the application with source='portal', storing the PAN. Idempotent
   *  on the PAN so a re-sent payload updates rather than duplicates. */
  async portalIngest(council: string, user: string | null, payload: any) {
    const cfg = await this.getPortalConfig(council);
    if (!cfg.enabled) throw new BadRequestException('The NSW Planning Portal integration is disabled. Enable it in Planning → Portal settings first.');
    const pan = payload.portalReference || payload.pan || payload.PAN;
    if (!pan) throw new BadRequestException('The portal payload has no PAN reference.');
    // resolve the application type by code (default to DA)
    const typeCode = payload.typeCode || 'DA';
    const type = (await this.tenant.query<any>(council, `SELECT * FROM property.da_application_type WHERE code=$1`, [typeCode]))[0]
      || (await this.tenant.query<any>(council, `SELECT * FROM property.da_application_type WHERE code='DA'`))[0];
    if (!type) throw new BadRequestException('No application type is configured to receive portal applications.');
    // resolve the property by supplied id / number / address if provided
    let propertyId: string | null = null;
    if (payload.propertyId) propertyId = payload.propertyId;
    else if (payload.propertyNumber) propertyId = (await this.tenant.query<any>(council, `SELECT id FROM property.property WHERE property_number=$1 LIMIT 1`, [payload.propertyNumber]))[0]?.id || null;
    else if (payload.address) propertyId = (await this.tenant.query<any>(council, `SELECT id FROM property.property WHERE formatted_address ILIKE $1 ORDER BY formatted_address LIMIT 1`, [`%${payload.address}%`]))[0]?.id || null;

    const existing = (await this.tenant.query<any>(council, `SELECT id FROM property.da_application WHERE portal_reference=$1`, [pan]))[0];
    if (existing) {
      await this.tenant.withUser(council, user, async (c) => {
        await c.query(`UPDATE property.da_application SET description=COALESCE($2,description), estimated_cost=COALESCE($3,estimated_cost), updated_by=$4 WHERE id=$1`,
          [existing.id, payload.description || null, payload.estimatedCost != null ? Number(payload.estimatedCost) : null, user]);
        await c.query(`UPDATE property.planning_portal_config SET last_sync=now() WHERE id=1`);
      });
      return { id: existing.id, portalReference: pan, updated: true };
    }
    const res = await this.lodge(council, user, {
      typeId: type.id, source: 'portal', portalReference: pan, propertyId,
      applicantName: payload.applicantName || null,
      /* `=== true`, matching the schema's DEFAULT false and the counter
         lodgement at line 411. It was `!== false`, so a NSW Planning Portal
         payload from a system that does not send the field arrived recorded as
         HOLDING the landowner's consent. That also slipped the guard in `lodge`,
         which refuses only on an explicit false: a type requiring owner's
         consent accepted an application without it, AND the register asserted
         the box was ticked. Owner's consent is a statutory prerequisite and a
         consent granted without it is challengeable, so the council's own
         record must not be the thing that misleads them. */
      ownerConsent: payload.ownerConsent === true,
      description: payload.description || null, estimatedCost: payload.estimatedCost || 0,
      numberOfDwellings: payload.numberOfDwellings, numberOfLots: payload.numberOfLots,
      numberOfStoreys: payload.numberOfStoreys, lodgedDate: payload.lodgedDate || null,
    });
    await this.tenant.withUser(council, user, async (c) => { await c.query(`UPDATE property.planning_portal_config SET last_sync=now() WHERE id=1`); });
    return { id: res.id, applicationNumber: res.applicationNumber, portalReference: pan, created: true };
  }
}
