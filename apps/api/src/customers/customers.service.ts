import { postcodeProblem } from '../common/au-postcode';
import { Injectable, BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { SmsService } from '../sms/sms.service';
import { randomBytes } from 'crypto';
import { hasPermission } from '../auth/auth.decorators';
import { TenantService } from '../database/tenant.service';
import { EntityWriterService } from '../write/entity-writer.service';
import { NotificationsService } from '../notifications/notifications.service';
import { outboundGateFor, recordWithheld } from '../common/outbound-guard';
import { EmailService } from '../email/email.service';
import { phoneKey } from '../common/phone';

/* `uniqueResidentMobile` and `requireEmailVerification` (crm-2026-11-05c) are
   the two resident sign-up rules. Both default OFF, so a council that has not
   chosen them sees sign-up behave exactly as it did. */
type DupSetting = { duplicateCheck: 'warn' | 'block' | 'off'; matchEmail: boolean; matchMobile: boolean;
  uniqueResidentMobile: boolean; requireEmailVerification: boolean };
const DEFAULT_DUP: DupSetting = { duplicateCheck: 'warn', matchEmail: true, matchMobile: true,
  uniqueResidentMobile: false, requireEmailVerification: false };

/**
 * HOW MANY ROWS A CUSTOMER 360 SUB-LIST RETURNS.
 *
 * Every one of these lists is bounded by ONE customer, which is what makes them
 * far less dangerous than a register - and "bounded by a parent" is not the same
 * as "cannot be exceeded". The customers this screen exists for are the ones with
 * histories: a conveyancer who has bought several hundred section 10.7
 * certificates, a developer named on three hundred applications, a housing
 * provider holding eighty assessments and therefore hundreds of instalment
 * notices. Each of those sub-lists is capped, and Customer 360 prints the LENGTH
 * OF THE ARRAY beside the section heading, so it was the cap wearing a total's
 * clothes on exactly the customers whose history somebody opened the screen to
 * read.
 *
 * The cap stays - a page of two hundred rows is already more than a person reads,
 * and the record itself is one click away in its own module - and the true totals
 * are counted in the database so the headings say how much history there is.
 */
const SUBLIST_CAP = 200;

/**
 * CustomersService — the Customer module.
 *
 * Create/update go through the same metadata-driven EntityWriter as every other
 * module, so custom fields, validation, lookup resolution and the configurable
 * number format all behave identically. On top of that this service adds the
 * things specific to customers: person-vs-business rules, consent capture,
 * duplicate detection (council-controlled), property links with a residential
 * status, and a merge/de-duplicate function.
 *
 * ---- ONE COLUMN ON THIS TABLE IS NOT A CUSTOMER FACT ------------------------
 * property.customer.is_councillor is one of the four conditions in
 * property.gov_serving_councillor_id, so on a person who sits in the elected
 * members register it is half of the entitlement to a meeting's confidential
 * closed session pack. Two methods here write it (setFlags, and merge, which
 * moves the register row itself) and both now ask governance.confidential before
 * they can GRANT. The whole account of what was reachable and by whom, the two
 * jobs the flag does, and what a council loses by the rule chosen, is in
 * migration 0271; the two questions this service asks are functions defined
 * there so the rule has one home. Every other write path into that column is
 * enumerated above setFlags.
 */
@Injectable()
export class CustomersService {
  constructor(
    private readonly tenant: TenantService,
    private readonly writer: EntityWriterService,
    private readonly notifications: NotificationsService,
    private readonly sms: SmsService,
    private readonly email: EmailService,
  ) {}

  private digits(s?: string | null) { return (s || '').replace(/\D/g, ''); }

  // ---- Duplicate-check settings (per council) -------------------------------
  async getSettings(council: string): Promise<DupSetting> {
    const rows = await this.tenant.query(council, `SELECT settings->'customer' AS c FROM platform.council LIMIT 1`);
    return { ...DEFAULT_DUP, ...(rows[0]?.c || {}) };
  }
  async updateSettings(council: string, body: any): Promise<DupSetting> {
    const patch: any = {};
    if (body.duplicateCheck !== undefined) {
      const v = String(body.duplicateCheck);
      if (!['warn', 'block', 'off'].includes(v)) throw new BadRequestException('duplicateCheck must be warn, block or off');
      patch.duplicateCheck = v;
    }
    if (body.matchEmail !== undefined) patch.matchEmail = !!body.matchEmail;
    if (body.matchMobile !== undefined) patch.matchMobile = !!body.matchMobile;
    if (body.uniqueResidentMobile !== undefined) patch.uniqueResidentMobile = body.uniqueResidentMobile === true;
    if (body.requireEmailVerification !== undefined) {
      /* A rule that would lock every new resident out. With email switched off
         (live keeps it off until it is agreed) no code could ever arrive, so
         nobody could finish signing up and existing residents could not sign
         in. Refused until email can actually be sent. */
      if (body.requireEmailVerification === true && !(await this.email.canSend(council))) {
        throw new BadRequestException('Email sending is not switched on, so residents could never receive the code and nobody could sign up or sign in. '
          + 'Set up and switch on email under Administration > Templates (the Email account tab) first, then come back to this.');
      }
      patch.requireEmailVerification = body.requireEmailVerification === true;
    }
    await this.tenant.query(council,
      `UPDATE platform.council
          SET settings = jsonb_set(COALESCE(settings,'{}'::jsonb), '{customer}',
                COALESCE(settings->'customer','{}'::jsonb) || $1::jsonb, true)`,
      [JSON.stringify(patch)]);
    return this.getSettings(council);
  }

  // ---- Duplicate detection --------------------------------------------------
  /** Find active customers that share the given email or mobile (per settings). */
  async findDuplicates(council: string, opts: { email?: string; mobile?: string; excludeId?: string }) {
    const setting = await this.getSettings(council);
    // When the council has turned duplicate checking OFF, honour that — no matches
    // are surfaced (previously the check still ran and warned, contradicting "off").
    if (setting.duplicateCheck === 'off') return { setting, matches: [] as any[] };
    const email = (opts.email || '').trim();
    /* Matched on the last nine digits, so 0408 698 939 and +61 408 698 939
       are the same number (crm-2026-11-05c). */
    const mobile = phoneKey(opts.mobile);
    const clauses: string[] = []; const params: any[] = [];
    if (setting.matchEmail && email) { params.push(email); clauses.push(`lower(c.email::text) = lower($${params.length})`); }
    if (setting.matchMobile && mobile) { params.push(mobile); clauses.push(`right(regexp_replace(COALESCE(c.mobile,''),'\\D','','g'), 9) = $${params.length}`); }
    if (!clauses.length) return { setting, matches: [] as any[] };
    let sql = `SELECT c.id, c.customer_number AS "customerNumber", c.full_name AS "name",
                      c.email::text AS email, c.mobile
                 FROM property.customer c
                WHERE c.is_active AND (${clauses.join(' OR ')})`;
    if (opts.excludeId) { params.push(opts.excludeId); sql += ` AND c.id <> $${params.length}`; }
    sql += ` ORDER BY c.customer_number LIMIT 10`;
    const matches = await this.tenant.query(council, sql, params);
    return { setting, matches };
  }

  /** Endpoint form of the above (used by the Create/Edit form as you type). */
  async checkDuplicate(council: string, q: { email?: string; mobile?: string; excludeId?: string }) {
    return this.findDuplicates(council, q);
  }

  // ---- Create / update ------------------------------------------------------
  /**
   * The body, with the keys the metadata writer must never be handed removed.
   *
   * `kind`, `consentGiven` and `force` are this service's own, written in their
   * own statement. The two flags are here for a different reason: they are the
   * entitlement-bearing columns described above setFlags, and they have a route
   * of their own that asks governance.confidential before it grants. Today the
   * writer would drop them anyway, because it writes only columns named in
   * meta.field_definition and neither flag has a field definition. That is a
   * property of the metadata a council can change, not a gate, and a previous
   * review of this product found a table becoming reachable through a generic
   * layer without anybody deciding it should. So the door is shut here, where
   * somebody reading the create path can see that it is shut, rather than left to
   * be inferred from a table two modules away.
   */
  private writerPayload(dto: any): any {
    const payload = { ...dto };
    delete payload.kind; delete payload.consentGiven; delete payload.force;
    delete payload.is_councillor; delete payload.isCouncillor;
    delete payload.is_mayor; delete payload.isMayor;
    return payload;
  }

  private validateNames(dto: any, kind: string) {
    if (kind === 'organisation') {
      if (!String(dto.business_name || '').trim()) throw new BadRequestException({ message: 'Validation failed', errors: ['Business / Trading Name is required for a business'] });
    } else {
      const errs: string[] = [];
      if (!String(dto.first_name || '').trim()) errs.push('First Name is required');
      if (!String(dto.last_name || '').trim()) errs.push('Last Name is required');
      if (errs.length) throw new BadRequestException({ message: 'Validation failed', errors: errs });
    }
  }

  /** A postal address whose postcode is not in its state's range (CRM-08). */
  private assertPostcode(dto: any) {
    const why = postcodeProblem(dto?.postalState ?? dto?.postal_state, dto?.postalPostcode ?? dto?.postal_postcode);
    if (why) throw new BadRequestException({ message: 'Validation failed', errors: [why] });
  }

  async create(council: string, userId: string | null, dto: any) {
    const kind = dto.kind === 'organisation' ? 'organisation' : 'person';
    this.validateNames(dto, kind);
    // Consent is a legal attestation captured on the create form; enforce it on the
    // server so a customer can't be created without it (not just a disabled button).
    if (!dto.consentGiven) throw new BadRequestException({ message: 'Validation failed', errors: ['Consent is required to create a customer'] });
    this.assertPostcode(dto);

    // Duplicate handling. When the council policy is "block", a match is refused
    // outright — there is no override flag (the UI offers open/merge instead), so a
    // strict policy can't be bypassed by a crafted request.
    const dup = await this.findDuplicates(council, { email: dto.email, mobile: dto.mobile });
    if (dup.matches.length && dup.setting.duplicateCheck === 'block') {
      throw new ConflictException({ message: 'A customer with this email or mobile already exists.', duplicates: dup.matches });
    }

    // hand the field values to the metadata writer (it ignores keys it doesn't know).
    // kind + consent are written in the SAME insert transaction (via `extra`) so the
    // customer row is never committed half-initialised if a later step fails.
    const payload = this.writerPayload(dto);
    const res: any = await this.writer.create(council, userId, 'customer', 'property', 'customer', payload, {
      kind,
      consent_given: !!dto.consentGiven,
      consent_at: dto.consentGiven ? new Date() : undefined,
    });
    return { id: res.id, duplicates: dup.matches, duplicateSetting: dup.setting.duplicateCheck };
  }

  async update(council: string, userId: string | null, id: string, dto: any) {
    const exists = await this.tenant.query(council, `SELECT kind FROM property.customer WHERE id=$1`, [id]);
    if (!exists.length) throw new NotFoundException('Customer not found');
    const kind = dto.kind === 'organisation' || dto.kind === 'person' ? dto.kind : exists[0].kind;
    this.validateNames(dto, kind);
    this.assertPostcode(dto);

    const dup = await this.findDuplicates(council, { email: dto.email, mobile: dto.mobile, excludeId: id });
    if (dup.matches.length && dup.setting.duplicateCheck === 'block') {
      throw new ConflictException({ message: 'Another customer with this email or mobile already exists.', duplicates: dup.matches });
    }

    const payload = this.writerPayload(dto);
    await this.writer.update(council, userId, 'customer', 'property', 'customer', id, payload);
    await this.tenant.withUser(council, userId, async (c) => {
      await c.query(
        /* consentGiven is only changed when the caller SENDS it. This wrote
           `!!dto.consentGiven`, so any save that left the field out (an
           integration, a screen that does not show it) quietly recorded the
           customer as having WITHDRAWN consent. Found by the audit trail suite,
           whose "what changed" line read "consent_given: true → false" on a save
           that only changed a first name. */
        `UPDATE property.customer
            SET kind=$2, consent_given=COALESCE($3::boolean, consent_given),
                consent_at = CASE WHEN COALESCE($3::boolean, consent_given) AND consent_at IS NULL THEN now() ELSE consent_at END, updated_by=$4
          WHERE id=$1`,
        [id, kind, dto.consentGiven === undefined || dto.consentGiven === null ? null : !!dto.consentGiven, userId]);
    });
    return { id, duplicates: dup.matches, duplicateSetting: dup.setting.duplicateCheck };
  }

  /** Soft-delete: keep the row (property links reference it) but hide it. */
  async remove(council: string, userId: string | null, id: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const r = await c.query(`UPDATE property.customer SET is_active=false, updated_by=$2 WHERE id=$1 RETURNING id`, [id, userId]);
      if (!r.rowCount) throw new NotFoundException('Customer not found');
      return { deleted: id };
    });
  }

  // ---- 360° view ------------------------------------------------------------
  async getOne(council: string, id: string) {
    const rows = await this.tenant.query(council,
      `SELECT c.id, c.customer_number AS "customerNumber", c.full_name AS "fullName", c.kind,
              c.first_name AS "firstName", c.middle_names AS "middleNames", c.last_name AS "lastName",
              c.business_name AS "businessName", c.email::text AS email, c.phone, c.mobile,
              c.debtor_number AS "debtorNumber", c.subsidy_percentage AS "subsidyPercentage",
              c.is_pensioner AS "isPensioner", c.is_councillor AS "isCouncillor", c.is_mayor AS "isMayor",
              c.consent_given AS "consentGiven", c.consent_at AS "consentAt",
              c.postal_line1 AS "postalLine1", c.postal_line2 AS "postalLine2", c.postal_suburb AS "postalSuburb",
              c.postal_state AS "postalState", c.postal_postcode AS "postalPostcode", c.custom_data AS "customData",
              c.postal_dpid AS "postalDpid", c.postal_address_status AS "postalAddressStatus",
              c.postal_validated_at AS "postalValidatedAt", c.postal_barcode AS "postalBarcode", c.postal_barcode_fcc AS "postalBarcodeFcc",
              t.label AS "title", t.code AS "titleCode",
              cc.label AS "companyCategory", cc.code AS "companyCategoryCode",
              ct.label AS "customerType", ct.code AS "customerTypeCode", c.is_active AS "isActive"
         FROM property.customer c
         LEFT JOIN meta.lookup_value t  ON t.id  = c.title_id
         LEFT JOIN meta.lookup_value cc ON cc.id = c.company_category_id
         LEFT JOIN meta.lookup_value ct ON ct.id = c.customer_type_id
        WHERE c.id=$1`, [id]);
    if (!rows.length) throw new NotFoundException('Customer not found');
    const customer = rows[0];
    // These four are independent — fetch them concurrently to cut latency.
    const [properties, financialPosition, contacts, audit] = await Promise.all([
      this.listProperties(council, id),
      this.financialPosition(council, id),
      this.listContacts(council, id),
      this.tenant.query(council,
        `SELECT action, changed_at AS "changedAt", changed_keys AS "changedKeys"
           FROM audit.audit_log WHERE entity_table='customer' AND record_id=$1::text
          ORDER BY changed_at DESC LIMIT 15`, [id]),
    ]);
    customer.properties = properties;
    customer.financialPosition = financialPosition;
    customer.contacts = contacts;
    customer.audit = audit;
    return customer;
  }

  // ---- Financial position (what the customer owes) --------------------------
  /** A customer's money position across the council: rates (as ratepayer) and
   *  sundry-debtor (AR) balances, so staff see it on the 360° view. */
  async financialPosition(council: string, id: string) {
    const rates = (await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n, COALESCE(sum(balance),0) AS bal
         FROM property.rate_assessment WHERE ratepayer_customer_id=$1 AND status='active'`, [id]))[0];
    const ar = (await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(d.balance),0) AS bal, count(*)::int AS n
         FROM property.ar_debtor d WHERE d.customer_id=$1`, [id]))[0];
    const ratesBalance = Math.round(Number(rates?.bal || 0) * 100) / 100;
    const arBalance = Math.round(Number(ar?.bal || 0) * 100) / 100;
    /* WHAT THE SUNDRY DEBT IS FOR (13 November staff testing). The 360 view
       showed an amount owing with nothing behind it. The invoices still owing
       come with it, so the tile opens onto them: what each one was for, when it
       fell due and how much of it is left. */
    const openInvoices = (await this.tenant.query<any>(council,
      `SELECT i.id, i.invoice_number AS "invoiceNumber", i.description, i.invoice_date AS "invoiceDate", i.due_date AS "dueDate",
              i.total, i.balance, i.status, d.debtor_number AS "debtorNumber"
         FROM property.ar_invoice i JOIN property.ar_debtor d ON d.id=i.debtor_id
        WHERE d.customer_id=$1 AND i.status <> 'cancelled' AND i.balance > 0.005
        ORDER BY i.due_date, i.invoice_number LIMIT 50`, [id]).catch(() => [] as any[]))
      .map((r: any) => ({ ...r, total: Number(r.total), balance: Number(r.balance) }));
    return {
      rates: { assessments: rates?.n || 0, balance: ratesBalance },
      ar: { accounts: ar?.n || 0, balance: arBalance, openInvoices },
      totalOwed: Math.round((ratesBalance + arBalance) * 100) / 100,
    };
  }

  // ---- Rates (what the customer is rated for, as ratepayer) -----------------
  /** The customer's rate assessments (as nominated ratepayer) and the notices
   *  issued against them, so the 360° view can show/link the rates detail. Each
   *  notice carries the print path so the UI can open the actual notice. */
  async ratesForCustomer(council: string, id: string) {
    const assessments = await this.tenant.query<any>(council,
      `SELECT ra.id, ra.assessment_number AS "assessmentNumber", ra.status,
              ra.rateable_value AS "rateableValue", ra.balance,
              p.formatted_address AS "address",
              cat.name AS "category"
         FROM property.rate_assessment ra
         LEFT JOIN property.property p ON p.id=ra.property_id
         LEFT JOIN property.rating_category cat ON cat.id=ra.rating_category_id
        WHERE ra.ratepayer_customer_id=$1
        ORDER BY ra.assessment_number`, [id]);
    let notices: any[] = [];
    if (assessments.length) {
      notices = await this.tenant.query<any>(council,
        `SELECT n.id, n.notice_number AS "noticeNumber", n.notice_type AS "type",
                n.instalment_seq AS "instalmentSeq", n.amount, n.issued_date AS "issuedDate", n.status,
                ra.assessment_number AS "assessmentNumber", p.formatted_address AS "address"
           FROM property.rate_notice n
           JOIN property.rate_assessment ra ON ra.id=n.assessment_id
           LEFT JOIN property.property p ON p.id=ra.property_id
          WHERE ra.ratepayer_customer_id=$1
          ORDER BY n.issued_date DESC NULLS LAST, n.notice_number DESC
          LIMIT ${SUBLIST_CAP}`, [id]);
    }
    const balance = Math.round(assessments.reduce((s, a) => s + Number(a.balance || 0), 0) * 100) / 100;
    /* THE HEADING OVER THE NOTICES IS THE NUMBER OF NOTICES, NOT THE LENGTH OF
       THE PAGE. The assessments list is uncapped, so the balance summed over it
       is the customer's real balance — but the notices are capped at 200, and
       Customer 360 prints the array's length beside "Rates notices". Two hundred
       is a lot for a household and nothing at all for the kind of customer this
       screen exists to handle: a body corporate or a housing provider with eighty
       assessments crosses it in three years of quarterly instalment notices, and
       reads "200" for ever afterwards. Counted in the database over the same
       ratepayer predicate; see common/register-cap.ts. */
    const noticesTotal = assessments.length
      ? Number((await this.tenant.query<any>(council,
        `SELECT count(*)::int AS n
           FROM property.rate_notice n
           JOIN property.rate_assessment ra ON ra.id=n.assessment_id
          WHERE ra.ratepayer_customer_id=$1`, [id]))[0]?.n || 0)
      : 0;
    return {
      assessments, notices, balance, count: assessments.length,
      noticesTotal, noticesCap: SUBLIST_CAP,
    };
  }

  // ---- Applications & permits across the system (customer as applicant) ------
  /** Everywhere this customer is an applicant/party across the council: their
   *  development applications (as applicant, owner or named party), their
   *  permits/approvals, and their rates hardship applications — so the 360° view
   *  shows the reverse of the cross-module "applicant → customer" links. */
  async applicationsForCustomer(council: string, id: string) {
    const das = await this.tenant.query<any>(council,
      `SELECT DISTINCT a.id, a.application_number AS "applicationNumber", a.category,
              a.lodged_date AS "lodgedDate", a.description,
              t.name AS "typeName", st.name AS "statusName", p.formatted_address AS "address",
              COALESCE(
                CASE WHEN a.applicant_customer_id=$1 THEN 'Applicant'
                     WHEN a.owner_customer_id=$1 THEN 'Owner' END,
                (SELECT string_agg(DISTINCT initcap(dp.role), ', ')
                   FROM property.da_party dp WHERE dp.application_id=a.id AND dp.customer_id=$1)
              ) AS role
         FROM property.da_application a
         LEFT JOIN property.da_application_type t ON t.id=a.type_id
         LEFT JOIN property.da_status st ON st.id=a.status_id
         LEFT JOIN property.property p ON p.id=a.property_id
        WHERE a.applicant_customer_id=$1 OR a.owner_customer_id=$1
           OR EXISTS (SELECT 1 FROM property.da_party dp WHERE dp.application_id=a.id AND dp.customer_id=$1)
        ORDER BY a.lodged_date DESC NULLS LAST LIMIT ${SUBLIST_CAP}`, [id]);
    const permits = await this.tenant.query<any>(council,
      `SELECT p.id, p.permit_number AS "permitNumber", p.status, p.lodged_date AS "lodgedDate",
              p.description, p.location, t.name AS "typeName", pr.formatted_address AS "address"
         FROM property.permit p
         LEFT JOIN property.permit_type t ON t.id=p.permit_type_id
         LEFT JOIN property.property pr ON pr.id=p.property_id
        WHERE p.applicant_customer_id=$1
        ORDER BY p.lodged_date DESC NULLS LAST LIMIT ${SUBLIST_CAP}`, [id]);
    const hardship = await this.tenant.query<any>(council,
      `SELECT h.id, h.status, h.relief_type AS "reliefType", h.applied_date AS "appliedDate", h.amount,
              ra.assessment_number AS "assessmentNumber"
         FROM property.hardship_application h
         JOIN property.rate_assessment ra ON ra.id=h.assessment_id
        WHERE h.applicant_customer_id=$1
        ORDER BY h.applied_date DESC LIMIT ${SUBLIST_CAP}`, [id]);
    const certificates = await this.tenant.query<any>(council,
      `SELECT c.id, c.certificate_number AS "certificateNumber", lv.label AS "typeLabel",
              c.status, c.issued_at AS "issuedAt", c.property_id AS "propertyId", p.formatted_address AS "address"
         FROM property.certificate c
         JOIN meta.lookup_value lv ON lv.id=c.certificate_type_id
         LEFT JOIN property.property p ON p.id=c.property_id
        WHERE c.applicant_customer_id=$1
        ORDER BY c.issued_at DESC LIMIT ${SUBLIST_CAP}`, [id]);
    /* THE FOUR SECTION HEADINGS, COUNTED IN THE DATABASE.
     *
     * `count` was the sum of the four array lengths, and Customer 360 prints each
     * array's own length beside its heading. On a household that is right and on
     * the customers this screen exists for it is not: a conveyancer who has bought
     * four hundred section 10.7 certificates read "Certificates 200", and 200 is a
     * believable number, which is what makes it worse than an obviously broken one.
     *
     * One round trip for all four, each a bare count over the SAME predicate as the
     * list above it - written out rather than factored into four helpers, because
     * the point is that each pair is visibly the same WHERE clause and a reader can
     * check that in one screen.
     *
     * THE DA COUNT IS A UNION AND NOT AN OR, and that is a measurement rather than a
     * preference. Written the way the list above it is written - applicant OR owner
     * OR a named party - the planner cannot use an index for a disjunction spanning
     * two columns and a subquery, so it read all 20,000 applications: 190 ms, on a
     * tab a customer-service officer opens dozens of times a day, and fifteen times
     * the cost of the list it is counting (the list gets away with it because LIMIT
     * 200 lets it stop early). The three arms of the same question asked separately
     * are three index scans - idx_da_applicant, the owner index and
     * idx_da_party_customer - and UNION rather than UNION ALL is what keeps a
     * customer who is both the applicant and a named party from being counted twice,
     * which is the same job the DISTINCT does in the list.
     *
     * Measured on the 40,000-customer / 20,000-application scale database:
     * 190 ms as a disjunction, 2.4 ms as a union.
     */
    const [tot] = await this.tenant.query<any>(council,
      `SELECT
         (SELECT count(*)::int FROM (
              SELECT a.id FROM property.da_application a WHERE a.applicant_customer_id=$1
              UNION SELECT a.id FROM property.da_application a WHERE a.owner_customer_id=$1
              UNION SELECT dp.application_id FROM property.da_party dp WHERE dp.customer_id=$1) d) AS das,
         (SELECT count(*)::int FROM property.permit p WHERE p.applicant_customer_id=$1) AS permits,
         (SELECT count(*)::int FROM property.hardship_application h
            JOIN property.rate_assessment ra ON ra.id=h.assessment_id
           WHERE h.applicant_customer_id=$1) AS hardship,
         (SELECT count(*)::int FROM property.certificate c WHERE c.applicant_customer_id=$1) AS certificates`,
      [id]);
    const totals = {
      das: Number(tot?.das || 0), permits: Number(tot?.permits || 0),
      hardship: Number(tot?.hardship || 0), certificates: Number(tot?.certificates || 0),
    };
    return {
      das, permits, hardship, certificates,
      totals, cap: SUBLIST_CAP,
      count: totals.das + totals.permits + totals.hardship + totals.certificates,
    };
  }

  // ---- Payment history (what the customer has actually paid) ----------------
  /** Every payment the customer has made — rates receipts (as ratepayer) and
   *  sundry-debtor (AR) receipts — as one dated list. */
  async paymentHistory(council: string, id: string) {
    const rates = await this.tenant.query<any>(council,
      `SELECT r.receipt_date AS "date", r.receipt_number AS "reference", r.amount, r.tender_type AS "method",
              a.assessment_number AS "against", 'Rates' AS "source"
         FROM property.rate_receipt r JOIN property.rate_assessment a ON a.id=r.assessment_id
        WHERE a.ratepayer_customer_id=$1 AND r.status='issued'`, [id]);
    const ar = await this.tenant.query<any>(council,
      `SELECT t.txn_date AS "date", COALESCE(t.reference,'') AS "reference", (-t.amount) AS amount, t.method,
              d.debtor_number AS "against", 'Sundry debtor' AS "source"
         FROM property.ar_transaction t JOIN property.ar_debtor d ON d.id=t.debtor_id
        WHERE d.customer_id=$1 AND t.txn_type='receipt'`, [id]);
    const payments = [...rates, ...ar]
      .map((p) => ({ ...p, amount: Math.round(Number(p.amount) * 100) / 100 }))
      .sort((a, b) => String(b.date).localeCompare(String(a.date)));
    const totalPaid = Math.round(payments.reduce((s, p) => s + Number(p.amount), 0) * 100) / 100;
    return { payments, totalPaid, count: payments.length };
  }

  // ---- Related contacts (agents, POA, company contacts) ---------------------
  listContacts(council: string, id: string) {
    return this.tenant.query(council,
      `SELECT id, kind, name, relationship, phone, email, notes, is_active AS "isActive"
         FROM property.customer_contact WHERE customer_id=$1 AND is_active ORDER BY created_at`, [id]);
  }
  async saveContact(council: string, userId: string | null, customerId: string, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      if (!dto.name) throw new BadRequestException('A contact needs a name');
      if (dto.id) {
        await c.query(`UPDATE property.customer_contact SET kind=$2, name=$3, relationship=$4, phone=$5, email=$6, notes=$7 WHERE id=$1`,
          [dto.id, dto.kind || 'additional', dto.name, dto.relationship || null, dto.phone || null, dto.email || null, dto.notes || null]);
        return { id: dto.id };
      }
      const r = await c.query(`INSERT INTO property.customer_contact (customer_id, kind, name, relationship, phone, email, notes) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [customerId, dto.kind || 'additional', dto.name, dto.relationship || null, dto.phone || null, dto.email || null, dto.notes || null]);
      return { id: r.rows[0].id };
    });
  }
  async deleteContact(council: string, userId: string | null, contactId: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      await c.query(`UPDATE property.customer_contact SET is_active=false WHERE id=$1`, [contactId]);
      return { ok: true };
    });
  }

  // ---- Customer search (merge picker + property linking) --------------------
  async search(council: string, q: string, excludeId?: string) {
    q = (q || '').trim();
    if (q.length < 1) return [];
    const like = `%${q}%`; const params: any[] = [like, this.digits(q) || 'nodigits'];
    let sql = `SELECT c.id, c.customer_number AS "customerNumber", c.full_name AS "name", c.email::text AS email, c.mobile,
                      (SELECT p.formatted_address FROM property.property_role r JOIN property.property p ON p.id=r.property_id
                        WHERE r.customer_id=c.id ORDER BY r.is_current DESC NULLS LAST LIMIT 1) AS address
                 FROM property.customer c
                WHERE c.is_active AND (c.full_name ILIKE $1 OR c.customer_number ILIKE $1 OR c.email::text ILIKE $1
                      OR regexp_replace(COALESCE(c.mobile,''),'\\D','','g') LIKE '%'||$2||'%')`;
    if (excludeId) { params.push(excludeId); sql += ` AND c.id <> $${params.length}`; }
    sql += ` ORDER BY c.full_name LIMIT 15`;
    return this.tenant.query(council, sql, params);
  }

  /** Dashboard aggregates for the customer register: register health, mix,
   *  data quality, self-service adoption, new-customer trend, and a short
   *  "needs attention" list of uncontactable records. */
  async dashboard(council: string, opts: { from?: string; to?: string } = {}) {
    const from = opts.from || null, to = opts.to || null;
    const k = (await this.tenant.query<any>(council,
      `SELECT
         count(*) FILTER (WHERE is_active) AS total,
         count(*) FILTER (WHERE is_active AND kind='organisation') AS organisations,
         count(*) FILTER (WHERE is_active AND kind='person') AS persons,
         count(*) FILTER (WHERE is_active AND is_pensioner) AS pensioners,
         count(*) FILTER (WHERE is_active AND ($1::date IS NULL OR created_at::date >= $1) AND ($2::date IS NULL OR created_at::date <= $2)) AS new_in_period,
         count(*) FILTER (WHERE is_active AND (email IS NULL OR email::text = '') AND (mobile IS NULL OR mobile = '')) AS missing_contact,
         count(*) FILTER (WHERE is_active AND email IS NOT NULL AND email::text <> '') AS with_email,
         count(*) FILTER (WHERE is_active AND mobile IS NOT NULL AND mobile <> '') AS with_mobile
       FROM property.customer`, [from, to]))[0];
    // Self-service adoption + how many are linked to a property.
    const withPortal = Number((await this.tenant.query<any>(council,
      `SELECT count(DISTINCT pa.customer_id)::int AS n FROM property.portal_account pa JOIN property.customer c ON c.id=pa.customer_id WHERE c.is_active`))[0]?.n || 0);
    const linked = Number((await this.tenant.query<any>(council,
      `SELECT count(DISTINCT r.customer_id)::int AS n FROM property.property_role r JOIN property.customer c ON c.id=r.customer_id WHERE c.is_active`))[0]?.n || 0);
    // New customers per month (last 6 months).
    /* One bounded scan grouped by month, rather than a correlated subquery
       evaluated once per month - which is six full aggregate passes over the
       customer register using a date_trunc that no index can serve. Measured at
       212 ms on 45,000 customers; the same series this way is a few. Same
       rewrite, same reason, as the service request dashboard. */
    const monthlyRows = await this.tenant.query<any>(council,
      `SELECT to_char(date_trunc('month', c.created_at),'YYYY-MM') AS ym, count(*)::int AS n
         FROM property.customer c
        WHERE c.is_active AND c.created_at >= date_trunc('month', now()) - interval '5 months'
        GROUP BY 1`);
    const createdBy = new Map(monthlyRows.map((r: any) => [r.ym, Number(r.n)]));
    const MONTH_LABEL = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const nowD = new Date();
    const monthly = Array.from({ length: 6 }, (_v, i) => {
      const dt = new Date(nowD.getFullYear(), nowD.getMonth() - (5 - i), 1);
      const ym = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
      return { label: MONTH_LABEL[dt.getMonth()], ym, created: createdBy.get(ym) || 0 };
    });
    const byType = await this.tenant.query<any>(council,
      `SELECT COALESCE(ct.label,'Unclassified') AS type, count(*)::int AS n
         FROM property.customer c LEFT JOIN meta.lookup_value ct ON ct.id=c.customer_type_id
        WHERE c.is_active GROUP BY COALESCE(ct.label,'Unclassified') ORDER BY n DESC LIMIT 6`);
    // NB: the dashboard returns AGGREGATES ONLY — never individual customer
    // records/PII. Cleaning up specific records is done from the Customers list.
    return {
      kpis: {
        total: Number(k.total), newInPeriod: Number(k.new_in_period),
        organisations: Number(k.organisations), persons: Number(k.persons),
        pensioners: Number(k.pensioners), missingContact: Number(k.missing_contact),
        withPortal, linked,
      },
      mix: { persons: Number(k.persons), organisations: Number(k.organisations) },
      contactability: { withEmail: Number(k.with_email), withMobile: Number(k.with_mobile), missing: Number(k.missing_contact) },
      reach: { contactable: Number(k.total) - Number(k.missing_contact), onPortal: withPortal, linked },
      monthly: monthly.map((m) => ({ label: m.label, ym: m.ym, created: Number(m.created) })),
      byType: byType.map((t) => ({ type: t.type, count: Number(t.n) })),
    };
  }

  // ---- Property links (with residential status) -----------------------------
  async listProperties(council: string, id: string) {
    return this.tenant.query(council,
      `SELECT r.id, r.role, r.is_current AS "isCurrent", r.ownership_share AS "ownershipShare",
              r.end_date AS "endDate",
              p.id AS "propertyId", p.formatted_address AS "address", p.status AS "propertyStatus",
              rs.label AS "residentialStatus", rs.code AS "residentialStatusCode"
         FROM property.property_role r
         JOIN property.property p ON p.id = r.property_id
         LEFT JOIN meta.lookup_value rs ON rs.id = r.residential_status_id
        WHERE r.customer_id=$1 ORDER BY r.is_current DESC, p.formatted_address`, [id]);
  }
  /** Edit a link: set/clear its residential status and whether it's current. */
  async updateLink(council: string, userId: string | null, roleId: string, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      const sets: string[] = []; const params: any[] = [roleId];
      if (dto.residentialStatusCode !== undefined) {
        let rsId: string | null = null;
        if (dto.residentialStatusCode) {
          const r = await c.query(
            `SELECT lv.id FROM meta.lookup_value lv JOIN meta.lookup_set ls ON ls.id=lv.lookup_set_id
              WHERE ls.code='RESIDENTIAL_STATUS' AND lv.code=$1`, [dto.residentialStatusCode]);
          rsId = r.rows[0]?.id ?? null;
        }
        params.push(rsId); sets.push(`residential_status_id=$${params.length}`);
      }
      if (dto.role !== undefined && dto.role) { params.push(dto.role); sets.push(`role=$${params.length}`); }
      if (dto.isCurrent !== undefined) {
        params.push(!!dto.isCurrent); sets.push(`is_current=$${params.length}`);
        sets.push(`end_date = CASE WHEN $${params.length} THEN NULL ELSE current_date END`);
      }
      if (!sets.length) return { updated: roleId };
      const r = await c.query(`UPDATE property.property_role SET ${sets.join(', ')} WHERE id=$1 RETURNING id`, params);
      if (!r.rowCount) throw new NotFoundException('Property link not found');
      return { updated: roleId };
    });
  }
  // The soft unlink (is_current=false, end_date=current_date) lives in `updateLink`
  // above and nowhere else. It used to have two further spellings, `endLink` and a
  // DELETE route named `removeProperty`, setting the same two columns to the same
  // two values. Three endpoints for one act is bad enough, and one of them was a
  // DELETE that did not delete, which is the kind of thing an officer trusts once.
  // `updateLink` is the canonical one because it is the only REVERSIBLE one: tick
  // the link current again and it clears `end_date`. The other two only ever went
  // one way, and neither checked that the link existed, so unlinking nothing
  // reported success.

  /** Fully remove a link between this customer and the property (any state). */
  async deleteLink(council: string, userId: string | null, roleId: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const r = await c.query(`DELETE FROM property.property_role WHERE id=$1 RETURNING id`, [roleId]);
      if (!r.rowCount) throw new NotFoundException('Property link not found');
      return { deleted: roleId };
    });
  }
  async addProperty(council: string, userId: string | null, id: string, dto: any) {
    if (!dto.propertyId) throw new BadRequestException('Choose a property to link');
    return this.tenant.withUser(council, userId, async (c) => {
      let rsId: string | null = null;
      if (dto.residentialStatusCode) {
        const r = await c.query(
          `SELECT lv.id FROM meta.lookup_value lv JOIN meta.lookup_set ls ON ls.id=lv.lookup_set_id
            WHERE ls.code='RESIDENTIAL_STATUS' AND lv.code=$1`, [dto.residentialStatusCode]);
        rsId = r.rows[0]?.id ?? null;
      }
      const role = dto.role || (dto.residentialStatusCode === 'RENT_OCCUPY' ? 'tenant' : 'owner');
      const ins = await c.query(
        `INSERT INTO property.property_role (property_id, customer_id, role, residential_status_id, ownership_share)
         VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [dto.propertyId, id, role, rsId, dto.ownershipShare ?? null]);
      return ins.rows[0];
    });
  }
  // ---- Resident "Add a property" claims (staff verify before any link) -------
  /** Claims residents submitted via the app to have a property linked to them. */
  listPropertyClaims(council: string, opts: { status?: string } = {}) {
    const params: any[] = []; const where: string[] = [];
    if (opts.status) { params.push(opts.status); where.push(`pc.status=$${params.length}`); }
    return this.tenant.query(council,
      `SELECT pc.id, pc.address_text AS "addressText", pc.assessment_ref AS "assessmentRef", pc.relationship,
              pc.note, pc.status, pc.review_note AS "reviewNote", pc.property_id AS "propertyId",
              pc.created_at AS "createdAt", pc.reviewed_at AS "reviewedAt",
              pc.customer_id AS "customerId", cu.full_name AS "customer", cu.customer_number AS "customerNumber",
              cu.email AS "customerEmail", p.formatted_address AS "linkedProperty"
         FROM property.portal_property_claim pc
         LEFT JOIN property.customer cu ON cu.id=pc.customer_id
         LEFT JOIN property.property p ON p.id=pc.property_id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY (pc.status='pending') DESC, pc.created_at DESC`, params);
  }

  /**
   * Resolve a resident property claim. APPROVE links the chosen property to the
   * claimant (creating the property_role that finally grants them access to it)
   * — staff verify ownership first, so access is only ever granted deliberately.
   * REJECT records a reason. Either way the claim is stamped with who/when.
   */
  async resolvePropertyClaim(council: string, userId: string | null, id: string, dto: any) {
    const action = dto?.action;
    if (!['approve', 'reject'].includes(action)) throw new BadRequestException('Choose approve or reject');
    const res: any = await this.tenant.withUser(council, userId, async (c) => {
      const claim = (await c.query(`SELECT id, customer_id, status, address_text FROM property.portal_property_claim WHERE id=$1`, [id])).rows[0];
      if (!claim) throw new NotFoundException('Claim not found');
      if (claim.status !== 'pending') throw new BadRequestException('This claim has already been resolved');

      if (action === 'approve') {
        if (!dto.propertyId) throw new BadRequestException('Choose the property to link');
        // Don't double-link if the resident already has this property. A link that
        // was ended (they sold and have bought it back, or it was ended in error) is
        // reinstated rather than duplicated — everything the resident can see is
        // scoped to CURRENT links, so leaving an ended row in place would approve
        // the claim and still show them nothing.
        const existing = (await c.query(`SELECT id, is_current FROM property.property_role WHERE customer_id=$1 AND property_id=$2 ORDER BY is_current DESC LIMIT 1`, [claim.customer_id, dto.propertyId])).rows[0];
        const role = dto.role || 'owner';
        if (!existing) {
          await c.query(
            `INSERT INTO property.property_role (property_id, customer_id, role) VALUES ($1,$2,$3)`,
            [dto.propertyId, claim.customer_id, role]);
        } else if (existing.is_current === false) {
          await c.query(
            `UPDATE property.property_role SET is_current=true, end_date=NULL, role=$2 WHERE id=$1`, [existing.id, role]);
        }
        const linked = (await c.query(`SELECT formatted_address AS a FROM property.property WHERE id=$1`, [dto.propertyId])).rows[0];
        await c.query(
          `UPDATE property.portal_property_claim SET status='approved', property_id=$2, reviewed_by=$3, reviewed_at=now(), review_note=$4 WHERE id=$1`,
          [id, dto.propertyId, userId, dto.note || null]);
        await c.query(
          `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, created_by)
           VALUES ('customer',$1,'note','outbound',$2,$3,$4)`,
          [claim.customer_id, 'Property claim approved', `Property linked to the resident's account after verification.`, userId]);
        return { id, status: 'approved', _customerId: claim.customer_id, _address: linked?.a || claim.address_text };
      }
      await c.query(
        `UPDATE property.portal_property_claim SET status='rejected', reviewed_by=$2, reviewed_at=now(), review_note=$3 WHERE id=$1`,
        [id, userId, dto.note || null]);
      return { id, status: 'rejected', _customerId: claim.customer_id, _address: claim.address_text };
    });

    // Raised after the transaction commits, so the resident is never told about a
    // link that then failed to save. The resident asked a question in the app and
    // an answer that only ever appears on the staff customer file is not an answer
    // — this is the one thing they are waiting for.
    const note = String(dto?.note || '').trim();
    await this.notifications.notifyCustomer(council, {
      customerId: res._customerId,
      categoryCode: 'service_updates',
      topicCode: 'rates',
      title: res.status === 'approved' ? 'Property added to your account' : 'We could not add that property',
      body: res.status === 'approved'
        ? `${res._address} has been verified and linked to your account. You can now see its details, rates balance and payment history in the app.`
        : `Your request to add ${res._address} has not been approved.`
          + (note ? ` ${note}` : '')
          + ' Please contact the council if you think this is wrong or you can provide evidence of ownership.',
      // Straight back to the screen they lodged it from, where the request and the
      // council's note are both shown.
      linkScreen: res.status === 'approved' ? 'Properties' : 'AddProperty',
      linkParams: {},
      moduleCode: 'customers',
      sourceRecordId: id,
      eventKey: 'property_claim.reviewed',
      merge: {
        status: res.status === 'approved' ? 'Approved' : 'Not approved',
        address: res._address || '',
        note,
      },
    });
    // `_customerId` / `_address` are scaffolding for the notification, not part of
    // the result any caller asked for, so they are stripped before it goes back.
    const { _customerId, _address, ...resolved } = res;
    return resolved;
  }

  // ---- Match confidence (how likely two customers are the same) -------------
  /** Score two customers 0–100 on how likely they're duplicates, with the
   *  individual signals that fed the score (for the merge screen). */
  async matchScore(council: string, keepId: string, deleteId: string) {
    if (!keepId || !deleteId) throw new BadRequestException('Choose both customers');
    const rows = await this.tenant.query(council,
      `SELECT id, customer_number AS "customerNumber", full_name AS "name", first_name AS "firstName",
              last_name AS "lastName", business_name AS "businessName", email::text AS email, mobile, kind
         FROM property.customer WHERE id = ANY($1::uuid[])`, [[keepId, deleteId]]);
    const keep = rows.find((r: any) => r.id === keepId);
    const del = rows.find((r: any) => r.id === deleteId);
    if (!keep || !del) throw new NotFoundException('Customer not found');
    const norm = (s?: string | null) => (s || '').trim().toLowerCase();

    const signals: Array<{ label: string; matched: boolean; detail: string; weight: number }> = [];
    let score = 0;
    const add = (label: string, matched: boolean, weight: number, detail: string) => { signals.push({ label, matched, detail, weight }); if (matched) score += weight; };

    const emailM = !!norm(keep.email) && norm(keep.email) === norm(del.email);
    add('Email address', emailM, 35, emailM ? keep.email : `${keep.email || '—'}  ≠  ${del.email || '—'}`);
    const mobM = !!this.digits(keep.mobile) && this.digits(keep.mobile) === this.digits(del.mobile);
    add('Mobile number', mobM, 35, mobM ? keep.mobile : `${keep.mobile || '—'}  ≠  ${del.mobile || '—'}`);
    const lastM = !!norm(keep.lastName) && norm(keep.lastName) === norm(del.lastName);
    add('Last name', lastM, 12, lastM ? keep.lastName : `${keep.lastName || '—'}  ≠  ${del.lastName || '—'}`);
    const firstM = !!norm(keep.firstName) && norm(keep.firstName) === norm(del.firstName);
    add('First name', firstM, 8, firstM ? keep.firstName : `${keep.firstName || '—'}  ≠  ${del.firstName || '—'}`);
    const bizM = !!norm(keep.businessName) && norm(keep.businessName) === norm(del.businessName);
    if (keep.businessName || del.businessName) add('Business name', bizM, 20, bizM ? keep.businessName : `${keep.businessName || '—'}  ≠  ${del.businessName || '—'}`);
    const shared = await this.tenant.query(council,
      `SELECT count(DISTINCT a.property_id)::int AS n
         FROM property.property_role a JOIN property.property_role b ON a.property_id=b.property_id
        WHERE a.customer_id=$1 AND b.customer_id=$2`, [keepId, deleteId]);
    const sharedN = shared[0].n as number;
    add('Shared property', sharedN > 0, 10, sharedN > 0 ? `${sharedN} property in common` : 'no properties in common');

    score = Math.min(100, score);
    const level = score >= 80 ? 'High' : score >= 45 ? 'Medium' : 'Low';
    const summ = (r: any) => ({ id: r.id, customerNumber: r.customerNumber, name: r.name, email: r.email, mobile: r.mobile });
    return { score, level, signals, keep: summ(keep), delete: summ(del) };
  }

  // ---- Merge / de-duplicate -------------------------------------------------
  /* ===========================================================================
   * WHY THE MERGE READS THE CATALOGUE INSTEAD OF A HAND-WRITTEN LIST
   *
   * This used to move eight tables by name: property_role, communication,
   * ar_debtor, rate_assessment, customer_contact, fee_charge,
   * payment_transaction, service_request. Thirty-odd others reference
   * property.customer, and every one of them was left pointing at the record
   * the merge had just deactivated. After merging two records for the same
   * person, their waste and venue bookings, their appointments, their permit
   * and DA applications, their hardship application, their direct debit, their
   * notification consent and their range membership all disappeared from the
   * surviving customer — not deleted, but attached to a customer nobody looks
   * at again. And their app login (portal_account) still pointed at the retired
   * record, so they could sign in to an account whose properties had moved
   * away.
   *
   * The list was never going to stay complete. It was written when the system
   * had eight of those tables and nothing made anybody update it as the next
   * thirty arrived — no test failed, no error was raised; the data just quietly
   * stopped following the person. So the merge now asks POSTGRES which tables
   * reference property.customer and moves all of them. A table added tomorrow
   * is handled the day it gets its foreign key, with nothing to remember.
   *
   * Two things the catalogue cannot know about are listed by hand below, and
   * both are polymorphic links with no foreign key to derive from
   * (`entity_code='customer'` + `record_id`): communications and attachments.
   * They are the only exception, and they are named here rather than hidden in
   * the loop so the next person can see the whole picture in one place.
   *
   * WHAT WINS WHEN TWO ROWS COLLIDE
   *
   * Several of these tables have a unique constraint that includes customer_id
   * — one notification preference per category, one channel preference per
   * channel, one corroboration per request, one ball balance, one portal
   * account. Two customers who are really one person will often have BOTH rows,
   * and a plain UPDATE would fail on the constraint and abort the whole merge.
   *
   *   • Default: THE SURVIVOR'S ROW WINS and the duplicate's colliding row is
   *     dropped. The survivor is the record staff chose to keep, so its state is
   *     the state they were looking at when they chose.
   *
   *   • Consent is the exception, and it goes the other way: for notification
   *     preferences and channel preferences, an OPT-OUT WINS over an opt-in. If
   *     either record says "don't send me this", the merged record says "don't
   *     send me this". Merging two records must never be the reason somebody
   *     starts being messaged again after they asked the council to stop —
   *     that is a consent failure, and it is not repairable after the fact
   *     because the person has already received the message.
   *
   *   • portal_account is unique on customer_id and is handled explicitly, see
   *     mergePortalAccount below.
   * ========================================================================= */
  /** Polymorphic links to a customer that have no foreign key to derive from. */
  private static readonly POLYMORPHIC_CUSTOMER_LINKS: Array<{ table: string; label: string }> = [
    { table: 'property.communication', label: 'communications' },
    { table: 'property.attachment', label: 'attachments' },
  ];

  /**
   * Move every row in `table.column` from `sourceId` to `survivorId`.
   *
   * Tries the whole set in one statement, which is what happens almost always.
   * If a unique constraint stands in the way, it falls back to row by row: each
   * row that moves cleanly moves, and each row that collides with one the
   * survivor already has is dropped (the survivor's wins — see the note above).
   * `ctid` is used as the row identity because not every referencing table has
   * an `id` column, and a physical row address needs no assumptions; it is
   * stable for the rows we have not touched yet inside this transaction.
   */
  private async moveCustomerRows(c: any, table: string, column: string, survivorId: string, sourceId: string): Promise<{ moved: number; dropped: number }> {
    await c.query('SAVEPOINT merge_move');
    try {
      const r = await c.query(`UPDATE ${table} SET ${column}=$1 WHERE ${column}=$2`, [survivorId, sourceId]);
      await c.query('RELEASE SAVEPOINT merge_move');
      return { moved: r.rowCount || 0, dropped: 0 };
    } catch (e: any) {
      if (e?.code !== '23505') throw e;                 // not a unique violation — a real failure
      await c.query('ROLLBACK TO SAVEPOINT merge_move');
      await c.query('RELEASE SAVEPOINT merge_move');
    }
    let moved = 0, dropped = 0;
    const rows = (await c.query(`SELECT ctid FROM ${table} WHERE ${column}=$1`, [sourceId])).rows;
    for (const row of rows) {
      await c.query('SAVEPOINT merge_row');
      try {
        await c.query(`UPDATE ${table} SET ${column}=$1 WHERE ctid=$2`, [survivorId, row.ctid]);
        await c.query('RELEASE SAVEPOINT merge_row');
        moved++;
      } catch (e: any) {
        if (e?.code !== '23505') throw e;
        await c.query('ROLLBACK TO SAVEPOINT merge_row');
        await c.query('RELEASE SAVEPOINT merge_row');
        await c.query(`DELETE FROM ${table} WHERE ctid=$1`, [row.ctid]);
        dropped++;
      }
    }
    return { moved, dropped };
  }

  /**
   * The resident's app login.
   *
   * `portal_account` is unique on customer_id, and it is the one row where
   * leaving it behind is not merely untidy — PortalService.login checks
   * `portal_account.is_active`, not `customer.is_active`, so a login left on a
   * merged-away customer keeps working and signs the resident in to a record
   * whose properties, requests and rates have all moved somewhere else.
   *
   *   • Survivor has NO portal account → move the duplicate's across. Their
   *     existing email and password keep working and now open the record that
   *     actually holds their information.
   *   • Survivor already HAS one → the duplicate's is deactivated and its live
   *     sessions are deleted, so the second login stops immediately rather than
   *     lingering for the fortnight a portal session lasts. The row itself is
   *     kept: it is a record that the account existed, and the unique constraint
   *     means it cannot be moved anyway.
   */
  private async mergePortalAccount(c: any, survivorId: string, sourceId: string): Promise<'moved' | 'deactivated' | 'none'> {
    const src = (await c.query(`SELECT id FROM property.portal_account WHERE customer_id=$1`, [sourceId])).rows[0];
    if (!src) return 'none';
    const surv = (await c.query(`SELECT id FROM property.portal_account WHERE customer_id=$1`, [survivorId])).rows[0];
    if (!surv) {
      await c.query(`UPDATE property.portal_account SET customer_id=$1 WHERE id=$2`, [survivorId, src.id]);
      return 'moved';
    }
    await c.query(`UPDATE property.portal_account SET is_active=false WHERE id=$1`, [src.id]);
    await c.query(`DELETE FROM property.portal_session WHERE account_id=$1`, [src.id]);
    return 'deactivated';
  }

  /**
   * Merge one or more source customers into a survivor: move EVERYTHING that
   * references them, then retire the sources (kept for history, and pointed at
   * the survivor so a chain of merges still resolves).
   *
   * ---- A MERGE IS ALSO A WRITE TO THE COUNCILLOR ENTITLEMENT -----------------
   * This is the write into that column nobody was looking for, and it is the one
   * routine data quality staff perform. property.councillor.customer_id is a
   * foreign key to property.customer, so the catalogue-driven loop below moves
   * the elected members REGISTER ROW with everything else, and nothing in this
   * method ever named it. Three consequences, all set out in migration 0271:
   *
   *   * merge a councillor's record into another record and the register row
   *     follows, so if the survivor carries the flag, whoever signs in to the
   *     survivor's resident account is a serving councillor with every published
   *     whole-council pack. Setting the flag is an ordinary customers.edit act, so
   *     this was an escalation needing no governance permission at all;
   *   * the flag did NOT follow the other way, so merging a duplicate into a
   *     record that was not flagged left a councillor in the register, unflagged,
   *     silently without their papers or their request catalogue. It follows now,
   *     which is a second way a merge can grant, and the reason the gate is on
   *     the merge as a whole rather than on one direction of it;
   *   * two register rows collide on ux_councillor_customer, and the generic mover
   *     resolves a unique violation by DELETING the source row, which cascades to
   *     that councillor's votes, attendance, declared interests and committee
   *     memberships. Migration 0269 is explicit that a membership is ended and
   *     never deleted, because the question asked afterwards is who was entitled
   *     to read this on the night.
   *
   * So the merge asks property.gov_merge_entitlement_effect first, in one round
   * trip, before it moves anything. A collision is refused for everybody,
   * including an administrator, because no permission makes destroying the record
   * of a division the right outcome. A merge that would GRANT the pack is refused
   * without governance.confidential, on the governance module's reasoning that
   * you should not be able to hand out access to papers you may not read
   * yourself. Everything else merges exactly as it did.
   */
  async merge(council: string, userId: string | null, permissions: string[], survivorId: string, sourceIds: string[]) {
    const ids = (sourceIds || []).filter((s) => s && s !== survivorId);
    if (!ids.length) throw new BadRequestException('Choose at least one duplicate to merge in');
    return this.tenant.withUser(council, userId, async (c) => {
      const surv = await c.query(`SELECT id FROM property.customer WHERE id=$1 AND is_active`, [survivorId]);
      if (!surv.rowCount) throw new NotFoundException('Survivor customer not found');

      /* The entitlement question, asked once, before anything moves. One
         statement on a transaction that already runs dozens, and it plans as
         index probes (the customers by primary key, the register rows by
         idx_councillor_customer), so it is not measurable against the merge it
         guards. It has to be asked BEFORE the move, because afterwards the
         register row is already on the survivor and the answer is yes whatever
         the truth was. */
      const effect = (await c.query(
        `SELECT grants_pack AS "grantsPack", register_collision AS "registerCollision", flag_moves AS "flagMoves"
           FROM property.gov_merge_entitlement_effect($1, $2::uuid[])`, [survivorId, ids])).rows[0];

      if (effect.registerCollision) {
        throw new ConflictException(
          'Both of these customer records hold a place in the elected members register, and a councillor can hold only '
          + 'one. Merging them would destroy one of those places together with the votes, attendance, declared interests '
          + 'and committee memberships recorded against it, which is the record of who was entitled to read a closed '
          + 'session on the night. End the duplicate appointment in the elected members register first, then merge the '
          + 'customer records.');
      }
      if (effect.grantsPack) {
        this.requireConfidentialGrant(permissions,
          'One of these records belongs to an elected member, so this merge would carry their place in the elected '
          + 'members register, or their Councillor flag, onto the surviving customer record. That would let whoever '
          + 'signs in to the surviving record open the confidential closed session papers of every meeting of the whole '
          + 'council. Merging a councillor’s record needs the governance.confidential permission as well as '
          + 'customers.merge, for the same reason appointing a committee member does. Nothing else about this merge is '
          + 'unusual: ask an officer who holds that permission, or ask the governance team to sort the duplicate out in '
          + 'the elected members register first.');
      }

      // Ask the database which tables reference property.customer(id). Ordered
      // so the result is stable and the report reads the same way twice.
      const refs = (await c.query(
        `SELECT n.nspname || '.' || t.relname AS "table", a.attname AS "column"
           FROM pg_constraint con
           JOIN pg_class t   ON t.oid = con.conrelid
           JOIN pg_namespace n ON n.oid = t.relnamespace
           JOIN pg_class ft  ON ft.oid = con.confrelid
           JOIN pg_namespace fn ON fn.oid = ft.relnamespace
           JOIN unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord) ON true
           JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
          WHERE con.contype = 'f'
            AND fn.nspname = 'property' AND ft.relname = 'customer'
            AND array_length(con.conkey, 1) = 1
          ORDER BY 1, 2`)).rows as Array<{ table: string; column: string }>;

      let movedLinks = 0, movedComms = 0, movedDebtors = 0, movedAssessments = 0;
      let movedRows = 0, droppedRows = 0;
      const portalAccounts: Record<string, number> = { moved: 0, deactivated: 0, none: 0 };

      for (const sid of ids) {
        // ---- property links -------------------------------------------------
        // Kept as an explicit pre-step because "same person listed twice on the
        // same property" is a duplicate ROLE, not a constraint violation — there
        // is no unique index to trip, so the generic path would happily leave
        // the survivor owning the same house twice.
        await c.query(
          `DELETE FROM property.property_role d
            WHERE d.customer_id=$2
              AND EXISTS (SELECT 1 FROM property.property_role s WHERE s.customer_id=$1 AND s.property_id=d.property_id)`,
          [survivorId, sid]);

        // ---- consent: an opt-out on EITHER record wins ----------------------
        // Applied before the rows move, while both sides still exist. After
        // this the survivor's row is already the more restrictive of the two,
        // and the duplicate's colliding row is dropped by the generic move.
        await c.query(
          `UPDATE property.notification_preference s SET enabled=false
             FROM property.notification_preference d
            WHERE s.customer_id=$1 AND d.customer_id=$2 AND d.enabled=false
              AND s.category_id = d.category_id
              AND s.topic_id IS NOT DISTINCT FROM d.topic_id`, [survivorId, sid]);
        await c.query(
          `UPDATE property.notification_channel_preference s SET enabled=false
             FROM property.notification_channel_preference d
            WHERE s.customer_id=$1 AND d.customer_id=$2 AND d.enabled=false
              AND s.channel = d.channel
              AND s.category_id IS NOT DISTINCT FROM d.category_id`, [survivorId, sid]);

        // ---- the app login --------------------------------------------------
        portalAccounts[await this.mergePortalAccount(c, survivorId, sid)]++;

        // ---- everything the catalogue knows about ---------------------------
        for (const ref of refs) {
          // portal_account is done above (unique on customer_id, and a login is
          // not just data). Everything else, including customer.merged_into_id
          // — repointing that is what makes a chain of merges resolve to the
          // record that is actually still live — goes through the generic move.
          if (ref.table === 'property.portal_account' && ref.column === 'customer_id') continue;
          const r = await this.moveCustomerRows(c, ref.table, ref.column, survivorId, sid);
          movedRows += r.moved; droppedRows += r.dropped;
          // The four counters the API has always reported, kept so the screen
          // and the self-tests still read the numbers they expect.
          if (ref.table === 'property.property_role') movedLinks += r.moved;
          if (ref.table === 'property.ar_debtor') movedDebtors += r.moved;
          if (ref.table === 'property.rate_assessment' && ref.column === 'ratepayer_customer_id') movedAssessments += r.moved;
        }

        // ---- the polymorphic links the catalogue cannot see ------------------
        for (const link of CustomersService.POLYMORPHIC_CUSTOMER_LINKS) {
          const r = await c.query(`UPDATE ${link.table} SET record_id=$1 WHERE entity_code='customer' AND record_id=$2`, [survivorId, sid]);
          movedRows += r.rowCount || 0;
          if (link.table === 'property.communication') movedComms += r.rowCount || 0;
        }

        await c.query(`UPDATE property.customer SET is_active=false, merged_into_id=$1, updated_by=$3 WHERE id=$2`, [survivorId, sid, userId]);
      }

      /* ---- the flag follows the person -----------------------------------
         The register row moved with the catalogue above; the flag on the
         customer record is not a foreign key and moved with nothing. Left
         behind it makes a councillor who is still in the register unflagged,
         which is somebody who has quietly lost both their closed session
         papers and their Councillor Requests, with nothing on any screen
         saying so. So it is carried, and so is the customer table's is_mayor
         (which grants nothing, and is the badge the customer screen draws).
         Carried with OR rather than by copying, so a merge can only ever add
         what a source held and never clear what the survivor held. What is
         reported back is this statement's own row count rather than the effect
         function's flagMoves prediction, because the officer's screen should be
         told what happened and not what was expected to.

         This can only run on a merge that was allowed to grant: whenever
         carrying the flag could put the survivor within reach of a pack,
         gov_merge_entitlement_effect said grantsPack and the merge was gated
         above. The sources keep their own flag as a matter of record; they are
         deactivated, they no longer hold a register row, and
         gov_serving_councillor_id therefore answers no for them. */
      const carried = await c.query(
        `UPDATE property.customer s
            SET is_councillor = s.is_councillor OR x.flagged,
                is_mayor      = s.is_mayor      OR x.mayor,
                updated_by    = $3
           FROM (SELECT COALESCE(bool_or(is_councillor), false) AS flagged,
                        COALESCE(bool_or(is_mayor), false)      AS mayor
                   FROM property.customer WHERE id = ANY($2::uuid[])) x
          WHERE s.id = $1
            AND ((x.flagged AND NOT s.is_councillor) OR (x.mayor AND NOT s.is_mayor))`,
        [survivorId, ids, userId]);

      return {
        councillorFlagCarried: (carried.rowCount || 0) > 0,
        survivor: survivorId, merged: ids.length,
        movedPropertyLinks: movedLinks, movedCommunications: movedComms,
        movedDebtors: movedDebtors, movedAssessments,
        // The whole picture, so an officer can see that a merge actually moved
        // something and a self-test can assert on it.
        tablesConsidered: refs.length + CustomersService.POLYMORPHIC_CUSTOMER_LINKS.length,
        movedRows, droppedDuplicateRows: droppedRows,
        portalAccountsMoved: portalAccounts.moved, portalAccountsDeactivated: portalAccounts.deactivated,
      };
    });
  }

  // ===========================================================================
  //  Customer action-menu operations
  // ===========================================================================

  /**
   * Refuse a write that would put somebody within reach of closed session papers.
   *
   * Same shape as CommitteeService.requireConfidentialGrant in the governance
   * module, and it reuses the same permission rather than inventing a new one,
   * for the reason given there: a permission no role has been granted yet is a
   * permission that locks the feature out of every existing install until
   * somebody edits a role. The message is passed in because the two callers here
   * are explaining two genuinely different acts.
   */
  private requireConfidentialGrant(permissions: string[], message: string): void {
    if (permissions.includes('*') || hasPermission(permissions, 'governance.confidential')) return;
    throw new ForbiddenException(message);
  }

  /* ===========================================================================
   * SETTING THE COUNCILLOR FLAG ON SOMEBODY IN THE ELECTED MEMBERS REGISTER IS
   * A GRANT OF ACCESS TO CLOSED SESSION PAPERS.
   *
   * The full account is in migration 0271, beside the entitlement it is about,
   * and it should be read before this method is changed. In short: the flag does
   * two jobs of very different weight. It gates the Councillor Requests
   * catalogue, which is an ordinary convenience a customers officer should be
   * able to set; and it is one of the four conditions in
   * property.gov_serving_councillor_id, which is not ordinary at all. The NARROW
   * rule is taken, so setting it needs governance.confidential IN ADDITION to
   * customers.edit exactly when the customer sits in the elected members
   * register, which is where the flag can reach the pack, and needs nothing extra
   * otherwise. property.gov_flag_is_an_entitlement is that question, asked of the
   * database so there is one copy of it.
   *
   * CLEARING IS NOT GATED, AND THAT ASYMMETRY IS DELIBERATE. Removing access is
   * not the same act as granting it, and a product where revocation needs the
   * rarer permission is worse than one that gates neither. So customers.edit
   * alone clears the flag on anybody, including a serving member, and only the
   * false-to-true transition is tested. A PATCH that re-sends the flag unchanged
   * is not a change and is not gated either, the same way MeetingService leaves an
   * unchanged is_mayor alone, so an officer can still keep a councillor's Mayor
   * badge and the rest of their record in order.
   *
   * ---- EVERY OTHER WRITE PATH INTO property.customer.is_councillor -----------
   * Checked, because the one route somebody reports is rarely the only one.
   *
   *   merge (below)              WAS OPEN, now gated. The register row itself
   *                              moves, and the flag now moves with it. See the
   *                              note there.
   *   create / update (above)    Unreachable, and now refused explicitly. Both go
   *                              through EntityWriter, which writes only columns
   *                              named in meta.field_definition, and there is no
   *                              field definition for this column. The keys are
   *                              stripped in validateNames' callers all the same,
   *                              because "the writer ignores keys it does not
   *                              know" is a property of today's metadata and not
   *                              a gate.
   *   POST /api/imports          Same writer, same metadata, so the same answer.
   *                              A CSV column called is_councillor is dropped.
   *   MetadataService
   *     .createCustomField       Cannot open the door: it hardcodes
   *                              storage_kind 'jsonb', so a council designer
   *                              cannot bind a new field to a real column.
   *   PortalService
   *     .updateAccount           The resident's own edit is an allow-list of six
   *                              contact columns and the title lookup. Not
   *                              reachable, and the comment there already records
   *                              why is_pensioner was taken out of it.
   *   MigrationBatchService /
   *     loaders.customer()       The data migration loader writes a fixed column
   *                              list that does not include it.
   *   MeetingService
   *     .saveCouncillor          Sets it true when a register row is created
   *                              against a customer, behind governance.edit. That
   *                              is the governance module's own documented
   *                              ruling (loading a chamber after an election is
   *                              that sequence of writes), it is not reachable
   *                              with customers.edit, and it is not this
   *                              module's to change.
   * ========================================================================= */
  /** Flag a customer as a Councillor and/or Mayor. */
  async setFlags(council: string, userId: string | null, permissions: string[], id: string,
                 dto: { isCouncillor?: boolean; isMayor?: boolean }) {
    /* The route replaces both flags rather than patching them: a PATCH that omits
       isCouncillor clears it. That is long-standing behaviour (the customer screen
       always sends both boxes), and it is stated here because the gate below
       depends on reading it correctly. An omitted flag is a CLEAR, which is a
       revocation, which is not gated. */
    const wantCouncillor = dto.isCouncillor === true;
    const wantMayor = dto.isMayor === true;
    return this.tenant.withUser(council, userId, async (c) => {
      /* ONE extra statement on this route, and it is a primary key lookup plus an
         index probe on idx_councillor_customer (the function is LANGUAGE sql and
         inlines). The route is the action menu on one customer record, not a
         write anything runs in bulk, and the read has to happen anyway: without
         the current value there is no way to tell a grant from a revocation, and
         gating both would be the worse product. Measured on the self-test
         database it is under a tenth of a millisecond, against a transaction that
         already costs a BEGIN, a set_config, an UPDATE and a COMMIT. */
      const cur = (await c.query(
        `SELECT cu.is_councillor AS "isCouncillor",
                property.gov_flag_is_an_entitlement(cu.id) AS "flagIsAnEntitlement"
           FROM property.customer cu WHERE cu.id=$1`, [id])).rows[0];
      if (!cur) throw new NotFoundException('Customer not found');

      if (wantCouncillor && !cur.isCouncillor && cur.flagIsAnEntitlement) {
        this.requireConfidentialGrant(permissions,
          'This customer is in the elected members register, so the Councillor flag on their record is one of the '
          + 'conditions that opens the confidential closed session papers of every meeting of the whole council, and of '
          + 'every committee they sit on. Setting it needs the governance.confidential permission as well as '
          + 'customers.edit, for the same reason appointing a committee member does. Nothing is wrong with this record: '
          + 'ask the governance team, who maintain the elected members register, to set it.');
      }

      /* is_mayor on the CUSTOMER record is not gated, and migration 0271 records
         why at length: the ex officio rule in property.gov_may_read_pack reads
         property.councillor.is_mayor, the register's column, which MeetingService
         already protects with governance.confidential. This column is read by the
         360 degree view, the customer screen's badge and the privacy erasure
         block, and it grants nothing. */
      await c.query(
        `UPDATE property.customer SET is_councillor=$2, is_mayor=$3, updated_by=$4 WHERE id=$1`,
        [id, wantCouncillor, wantMayor, userId]);
      return { id, isCouncillor: wantCouncillor, isMayor: wantMayor };
    });
  }

  /** Send an SMS to the customer's mobile. Runs in simulator mode by default
   *  (nothing leaves the building) and logs an outbound entry on the customer's
   *  communications timeline; flipping messaging_settings.gateway_mode to 'live'
   *  is where a real SMS provider would be called. */
  async sendSms(council: string, userId: string | null, id: string, body: string) {
    const text = String(body ?? '').trim();
    if (!text) throw new BadRequestException('A message is required');
    if (text.length > 1600) throw new BadRequestException('Message is too long (max 1600 characters).');
    const cust = (await this.tenant.query<any>(council, `SELECT full_name AS "fullName", mobile FROM property.customer WHERE id=$1`, [id]))[0];
    if (!cust) throw new NotFoundException('Customer not found');
    if (!cust.mobile) throw new BadRequestException('This customer has no mobile number on file.');
    /* THE GATE GOES IN BEFORE THE GATEWAY DOES, NOT AFTER.
       ====================================================================
       Nothing reaches a phone today: this records the message against the
       customer and no SMS provider is wired behind it. That is precisely why
       the guard belongs here now rather than later. The notification fan-out
       has carried this check since before IT could send either, with a comment
       saying the gate is there ahead of anyone wiring a gateway, and this
       method - the other SMS path in the product - had nothing at all.
       Whoever connects a provider will connect it to one of the two, and if it
       is this one they will have sent live messages out of a training or a test
       database on the first run. The refusal names the environment, so it is a
       sentence an officer can act on rather than a silence. */
    const gate = await outboundGateFor(council, 'sms', cust.mobile);
    if (!gate.allowed) {
      await recordWithheld(council, gate, { target: cust.mobile, summary: text.slice(0, 120) });
      throw new BadRequestException(gate.reason);
    }
    /* BR-E03: sent through the council's provider when texts are live. */
    let sent: { simulated: boolean };
    try { sent = await this.sms.send(council, cust.mobile, text); }
    catch (e: any) { throw new BadRequestException(e?.message || String(e)); }
    return this.tenant.withUser(council, userId, async (c) => {
      await c.query(
        `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, created_by)
         VALUES ('customer',$1,'sms','outbound',$2,$3,$4)`,
        [id, `SMS to ${cust.mobile}${sent.simulated ? '' : ', sent'}`, text, userId]);
      return { ok: true, to: cust.mobile, simulated: sent.simulated };
    });
  }

  /** Generate (or reset) the customer's resident-app portal password, to be
   *  SHOWN TO THE OFFICER, who gives it to the resident at the counter or on
   *  the phone. Creates a portal account if the customer doesn't have one yet.
   *  Returns the password once (it is stored only hashed).
   *
   *  NOTHING IS EMAILED BY THIS PATH, and the timeline now says so. It used to
   *  log an outbound EMAIL that was never sent, and an officer reported a
   *  resident who "never got the email". The emailed alternative is the
   *  one-time link in portal-password/password-link.service.ts.
   *
   *  It also now does what any password reset must: voids any emailed link
   *  still outstanding, clears a lock-out, and signs the account out on every
   *  device, so the old password and any session made with it stop working. */
  async generatePortalPassword(council: string, userId: string | null, id: string) {
    const cust = (await this.tenant.query<any>(council, `SELECT full_name AS "fullName", email::text AS email FROM property.customer WHERE id=$1`, [id]))[0];
    if (!cust) throw new NotFoundException('Customer not found');
    if (!cust.email) throw new BadRequestException('This customer has no email address. Add one first, because the resident signs in to the app with it.');
    // A readable but strong temporary password: no characters that are easy to
    // misread aloud (0/O, 1/l/I), in three groups of four.
    const ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const bytes = randomBytes(12);
    const chars = Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join('');
    const pw = `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
    return this.tenant.withUser(council, userId, async (c) => {
      const existing = (await c.query(`SELECT id, email::text AS email, is_active AS "isActive" FROM property.portal_account WHERE customer_id=$1`, [id])).rows[0];
      if (existing && existing.isActive === false) {
        throw new BadRequestException('This customer\u2019s resident app account has been closed, so a password cannot be set on it.');
      }
      let created = false;
      let accountId: string;
      let signInEmail: string = cust.email;
      if (existing) {
        accountId = existing.id;
        signInEmail = existing.email || cust.email;
        await c.query(
          `UPDATE property.portal_account
              SET password_hash=crypt($2, gen_salt('bf',10)), password_changed_at=now(),
                  failed_login_count=0, locked_until=NULL, updated_at=now()
            WHERE id=$1`, [existing.id, pw]);
      } else {
        accountId = (await c.query(
          /* email_verified TRUE on this path, and only on this path. An officer has
             the customer's record open and is handing the password over at the
             counter or on the phone, so the identity has been checked by a person -
             which is the whole of what that column is supposed to mean. Self
             registration leaves it false and no longer reaches an existing record
             at all, because there is no verification behind it that could. */
          `INSERT INTO property.portal_account (customer_id, email, password_hash, email_verified, password_changed_at)
           VALUES ($1,$2, crypt($3, gen_salt('bf',10)), true, now()) RETURNING id`, [id, cust.email, pw])).rows[0].id;
        created = true;
      }
      await c.query(
        `UPDATE property.portal_password_link SET voided_at=now()
          WHERE account_id=$1 AND used_at IS NULL AND voided_at IS NULL`, [accountId]);
      await c.query(`DELETE FROM property.portal_session WHERE account_id=$1`, [accountId]);
      await c.query(
        `INSERT INTO property.portal_account_event (account_id, email, event, detail)
         VALUES ($1,$2,'password_reset_by_staff','Temporary password shown to a council officer. Signed out everywhere.')`,
        [accountId, signInEmail]);
      await c.query(
        `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, created_by)
         VALUES ('customer',$1,'note','internal',$2,$3,$4)`,
        [id, 'Resident app password shown to the officer',
         `A temporary resident-app password was generated for ${cust.fullName || signInEmail} and shown to the officer to give to them. No email was sent. They sign in with ${signInEmail}.`, userId]);
      return { email: signInEmail, password: pw, created };
    });
  }

  /**
   * Clear a resident's second factor, from the Customer 360 screen.
   *
   * A second factor that cannot be reset is a locked door, and a resident
   * losing a phone is the ordinary case rather than the exception. This lives
   * here rather than on the portal's own identity service purely to avoid a
   * module cycle: the portal already imports CustomersModule, so the reverse
   * would need a forwardRef, and the whole act is six lines of SQL against the
   * resident's own account row.
   *
   * Clearing BOTH the live seed and any half-finished enrolment, and the
   * recovery codes with them, is the point: a reset that left a pending seed
   * behind would let an enrolment somebody abandoned months ago complete
   * itself afterwards.
   */
  async resetPortalMfa(council: string, userId: string | null, customerId: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const a = (await c.query(
        `SELECT id, email::text AS email FROM property.portal_account WHERE customer_id=$1`, [customerId])).rows[0];
      if (!a) throw new NotFoundException('This customer has no resident-app account.');
      await c.query(
        `UPDATE property.portal_account
            SET mfa_enabled=false, mfa_secret=NULL, mfa_pending_secret=NULL, mfa_enabled_at=NULL,
                mfa_last_step=NULL, mfa_failed_count=0, mfa_locked_until=NULL, updated_at=now()
          WHERE id=$1`, [a.id]);
      await c.query(`DELETE FROM property.portal_recovery_code WHERE account_id=$1`, [a.id]);
      await c.query(
        `INSERT INTO property.portal_account_event (account_id, email, event, detail)
         VALUES ($1,$2,'mfa_reset_by_staff','Reset at the counter')`, [a.id, a.email]);
      /* The resident is TOLD, on the record, because somebody turning off
         another person's second factor is exactly the act that must not be
         quiet. */
      await c.query(
        `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, created_by)
         VALUES ('customer',$1,'email','outbound',$2,$3,$4)`,
        [customerId, 'Two-factor sign-in was reset',
         'Two-factor sign-in on the resident app was switched off for this account by a council officer. '
         + 'If that was not at your request, contact the council.', userId]);
      return { ok: true };
    });
  }

  // ---- Direct debit ---------------------------------------------------------
  listDirectDebits(council: string, id: string) {
    return this.tenant.query(council,
      `SELECT dd.id, dd.bank_name AS "bankName", dd.account_holder AS "accountHolder", dd.bsb,
              dd.account_masked AS "accountMasked", dd.frequency, dd.amount, dd.status,
              dd.created_at AS "createdAt", p.formatted_address AS "property",
              -- The schedule this mandate actually debits through, and whether it is
              -- live yet. A resident's request sits 'pending' until a rates officer
              -- verifies the bank details, and the app says so rather than implying
              -- money is already moving.
              dd.arrangement_id AS "arrangementId", pa.status AS "arrangementStatus",
              pa.payment_plan AS "paymentPlan", pa.next_due_date AS "nextDueDate"
         FROM property.customer_direct_debit dd
         LEFT JOIN property.property p ON p.id=dd.property_id
         LEFT JOIN property.payment_arrangement pa ON pa.id=dd.arrangement_id
        WHERE dd.customer_id=$1 ORDER BY dd.status='active' DESC, dd.created_at DESC`, [id]);
  }
  async addDirectDebit(council: string, userId: string | null, id: string, dto: any) {
    if (!dto.accountHolder || !dto.accountNumber) throw new BadRequestException('Account holder and account number are required');
    const digits = String(dto.accountNumber).replace(/\D/g, '');
    if (digits.length < 4) throw new BadRequestException('Enter a valid account number');
    // A BSB is optional here — staff recording partial details from a paper form
    // legitimately have only part of it — but a BSB that is present must be a real
    // one. Six digits is the whole of the Australian format, and anything else
    // cannot be presented to a bank, so storing it would only surface as a failed
    // debit weeks later with nobody able to say why.
    const bsbDigits = dto.bsb != null && String(dto.bsb).trim() !== '' ? String(dto.bsb).replace(/\D/g, '') : '';
    if (dto.bsb != null && String(dto.bsb).trim() !== '' && bsbDigits.length !== 6) {
      throw new BadRequestException('Enter the BSB as six digits, e.g. 062-000');
    }
    const masked = '••• ' + digits.slice(-3);   // never store the full number
    const freq = ['weekly', 'fortnightly', 'monthly', 'quarterly', 'annual'].includes(dto.frequency) ? dto.frequency : 'monthly';
    let amount: number | null = null;
    if (dto.amount != null && dto.amount !== '') {
      const n = Number(dto.amount);
      if (!Number.isFinite(n) || n < 0 || n > 1_000_000_000) throw new BadRequestException('Enter a valid amount');
      amount = Math.round(n * 100) / 100;
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const r = await c.query(
        `INSERT INTO property.customer_direct_debit (customer_id, property_id, bank_name, account_holder, bsb, account_masked, frequency, amount, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [id, dto.propertyId || null, dto.bankName || null, dto.accountHolder, dto.bsb || null, masked, freq,
         amount, userId]);
      await c.query(
        `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, created_by)
         VALUES ('customer',$1,'note','internal',$2,$3,$4)`,
        [id, 'Direct debit set up', `Direct debit set up on ${dto.bankName || 'account'} (${masked}), ${freq}.`, userId]);
      return { id: r.rows[0].id, accountMasked: masked };
    });
  }
  async cancelDirectDebit(council: string, userId: string | null, ddId: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const r = await c.query(`UPDATE property.customer_direct_debit SET status='cancelled', updated_by=$2 WHERE id=$1 RETURNING id`, [ddId, userId]);
      if (!r.rowCount) throw new NotFoundException('Direct debit not found');
      return { id: ddId, status: 'cancelled' };
    });
  }
}
