import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { FeesService } from '../fees/fees.service';

/* =============================================================================
 * REGULATORY ORDERS AND NOTICES — the instrument that compels, and the module
 * that is mostly refusals.
 *
 * An order is not a letter. It tells a person to do something, it starts a
 * period, it is appealable to the Land and Environment Court, and if it is not
 * complied with the council may do the work and bill them for it. Every one of
 * those gives somebody a ground to have the order set aside, so this file reads
 * as a list of things it will not do. The sentences are the point: an officer
 * who is refused is told what is missing and why it matters.
 *
 * ---- THE SIX WORTH READING BEFORE CHANGING ANYTHING ----------------------
 *
 *   AN ORDER CANNOT BE GIVEN FROM A CATALOGUE ROW NOBODY HAS CONFIRMED, and a
 *   row cannot be confirmed without a provision on it. This product does not
 *   assert what a council's power is. A citation that is wrong is an order set
 *   aside, provisions are renumbered by amending Acts, and the only person who
 *   can say what the Act now says is somebody at the council reading it. So the
 *   catalogue ships unconfirmed, confirming is one tick, and EDITING THE
 *   PROVISION OF A CONFIRMED ROW CLEARS THE CONFIRMATION, because what was
 *   confirmed was the old citation.
 *
 *   THE RECIPIENT IS TOLD FIRST, OR THE ORDER IS NOT GIVEN. A notice of
 *   intention, its period run out, and the representations considered, before
 *   the order. Two exceptions, both real: a catalogue row the council has
 *   marked exempt, and an emergency, which demands its grounds in writing.
 *
 *   THE REPRESENTATIONS ARE CONSIDERED BEFORE THE DECISION, not after it, and
 *   the decision is one of three: give it as proposed, give it modified, or do
 *   not give it. The third is a recorded outcome here because it is the one a
 *   council is asked about and the one a product usually has nowhere to put.
 *
 *   THE REASONS GO WITH THE ORDER. The Land and Environment Court has held an
 *   order lacking sufficient reasons to be unlawful, and reasons that merely
 *   recite the circumstances enlivening the power are at the edge of sufficient
 *   (McCudden v Cowra Shire Council [2016] NSWLEC 14). So the reasons are
 *   demanded at the moment the order is given, and the screen says what they
 *   are for.
 *
 *   A PERIOD IS EXTENDED, NEVER SHORTENED. Giving somebody less time than they
 *   have already been given is a fresh order without a fresh notice.
 *
 *   THE COUNCIL DOES NOT GET ONTO THE LAND FROM HERE. LGERP does not go to
 *   court and does not enter anybody's land. Section 200 of the Local
 *   Government Act prevents a council entering residential premises, and in
 *   Bobolas v Waverley Council [2012] NSWCA 126 the entry was authorised by
 *   orders the Land and Environment Court made under s678(10). This product
 *   records which basis the council had and refuses to let the file say the
 *   entry was lawful when the file does not say why.
 * ===========================================================================*/

/** What a council may find when it goes and looks, and what each finding does
 *  to the order's own compliance state. `could_not_inspect` deliberately
 *  changes NOTHING: an officer who could not get to the back yard has found
 *  nothing, and recording that as non-compliance is how a council comes to
 *  prosecute on an inspection that never happened. */
const FINDINGS: Record<string, string | null> = {
  complied: 'complied',
  part_complied: 'part_complied',
  not_complied: 'not_complied',
  could_not_inspect: null,
};

@Injectable()
export class OrdersService {
  constructor(private readonly tenant: TenantService, private readonly fees: FeesService) {}

  private trim(v: any): string | null {
    const t = String(v ?? '').trim();
    return t ? t : null;
  }

  private async event(c: any, orderId: string, kind: string, detail: string | null,
                      userId: string | null, officerName: string | null) {
    await c.query(
      `INSERT INTO property.order_event (order_id, kind, detail, officer_id, officer_name)
       VALUES ($1,$2,$3,$4,$5)`, [orderId, kind, detail, userId, officerName]);
  }

  // ===========================================================================
  // SETTINGS
  // ===========================================================================
  async settings(council: string) {
    const [row] = await this.tenant.query<any>(council,
      `SELECT default_representation_days AS "defaultRepresentationDays",
              representation_floor_days AS "representationFloorDays",
              default_comply_days AS "defaultComplyDays",
              followup_lead_days AS "followupLeadDays",
              portal_representations AS "portalRepresentations",
              appeal_window_days AS "appealWindowDays",
              appeal_wording AS "appealWording",
              recovery_wording AS "recoveryWording"
         FROM property.order_settings WHERE id = 1`);
    return row || {};
  }

  /**
   * Save the settings.
   *
   * ONE PARAMETER PER FIELD PLUS A TOUCH FLAG, and `UPDATE … RETURNING` rather
   * than a read afterwards. Both of those are scars. Writing
   * `appeal_window_days = $n` unconditionally meant that saving the pound
   * telephone number cleared the appeal window, which is the defect this
   * product has now shipped twice in two modules; and reading the row back
   * through a second connection answered with the values from before the
   * transaction committed.
   */
  async saveSettings(council: string, userId: string | null, dto: any) {
    const num = (v: any) => (v === undefined || v === null || v === '' ? null : Number(v));
    const def = num(dto.defaultRepresentationDays);
    /* THE FLOOR IS READ FROM THE ROW WHERE THE SAVE DOES NOT CARRY ONE, which
       is the common case: somebody edits the default on its own. Comparing only
       the two values the request happened to send left the pair to a database
       constraint, and a constraint answers with a 500 and a constraint name
       rather than with the sentence that says what to do about it. */
    const [cur] = await this.tenant.query<any>(council,
      `SELECT representation_floor_days AS floor, default_representation_days AS def
         FROM property.order_settings WHERE id = 1`);
    const floor = num(dto.representationFloorDays) ?? Number(cur?.floor ?? 7);
    const effectiveDefault = def ?? Number(cur?.def ?? 14);
    if (effectiveDefault < floor) {
      throw new BadRequestException(
        `A default period for representations of ${effectiveDefault} days is below this council’s own floor of `
        + `${floor} days. Raise the default, or lower the floor deliberately: the floor is what stops a notice giving `
        + 'somebody a period nobody could answer in, which is the ground an order is set aside on.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [row] = (await c.query(
        `UPDATE property.order_settings SET
           default_representation_days = CASE WHEN $8::boolean THEN $1::int ELSE default_representation_days END,
           representation_floor_days   = CASE WHEN $9::boolean THEN $2::int ELSE representation_floor_days END,
           default_comply_days         = CASE WHEN $10::boolean THEN $3::int ELSE default_comply_days END,
           followup_lead_days          = CASE WHEN $11::boolean THEN $4::int ELSE followup_lead_days END,
           portal_representations      = CASE WHEN $12::boolean THEN $5::boolean ELSE portal_representations END,
           appeal_window_days          = CASE WHEN $13::boolean THEN $6::int ELSE appeal_window_days END,
           appeal_wording              = CASE WHEN $14::boolean THEN $7::text ELSE appeal_wording END,
           recovery_wording            = CASE WHEN $15::boolean THEN $16::text ELSE recovery_wording END,
           updated_at = now()
         WHERE id = 1
         RETURNING default_representation_days AS "defaultRepresentationDays",
                   representation_floor_days AS "representationFloorDays",
                   default_comply_days AS "defaultComplyDays",
                   followup_lead_days AS "followupLeadDays",
                   portal_representations AS "portalRepresentations",
                   appeal_window_days AS "appealWindowDays",
                   appeal_wording AS "appealWording",
                   recovery_wording AS "recoveryWording"`,
        [def, floor, num(dto.defaultComplyDays), num(dto.followupLeadDays),
         dto.portalRepresentations === true || dto.portalRepresentations === 'true',
         num(dto.appealWindowDays), this.trim(dto.appealWording),
         dto.defaultRepresentationDays !== undefined, dto.representationFloorDays !== undefined,
         dto.defaultComplyDays !== undefined, dto.followupLeadDays !== undefined,
         dto.portalRepresentations !== undefined, dto.appealWindowDays !== undefined,
         dto.appealWording !== undefined, dto.recoveryWording !== undefined,
         this.trim(dto.recoveryWording)])).rows;
      return row;
    });
  }

  // ===========================================================================
  // THE CATALOGUE
  // ===========================================================================
  async types(council: string, q: any = {}) {
    const where: string[] = []; const params: any[] = [];
    if (q.act) { params.push(q.act); where.push(`t.act = $${params.length}`); }
    if (q.confirmed === 'true') where.push(`t.confirmed_at IS NOT NULL`);
    if (q.confirmed === 'false') where.push(`t.confirmed_at IS NULL`);
    if (q.active !== 'all') where.push(`t.is_active`);
    return this.tenant.query(council,
      `SELECT t.id, t.code, t.name, t.act, t.provision, t.requires_what AS "requiresWhat",
              t.circumstances, t.notice_required AS "noticeRequired",
              t.notice_exemption AS "noticeExemption",
              t.default_representation_days AS "defaultRepresentationDays",
              t.default_comply_days AS "defaultComplyDays",
              t.delegated_to AS "delegatedTo", t.guidance,
              t.confirmed_at AS "confirmedAt", t.confirmed_by_name AS "confirmedByName",
              t.is_active AS "isActive", t.seq,
              (SELECT count(*)::int FROM property.regulatory_order o WHERE o.order_type_id = t.id) AS "orderCount"
         FROM property.order_type t
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY t.act, t.seq, t.name`, params);
  }

  /**
   * Create or correct a catalogue row.
   *
   * CORRECTING THE PROVISION CLEARS THE CONFIRMATION. What a person confirmed
   * was that a particular citation was right; a new citation has not been
   * confirmed by anybody, and leaving the old tick on it would make the module's
   * one real safeguard decorative. Said out loud in the response so the officer
   * knows they have to tick it again rather than discovering it when an order
   * is refused.
   */
  async saveType(council: string, userId: string | null, officerName: string | null, dto: any) {
    const name = this.trim(dto.name);
    if (!dto.id && !name) throw new BadRequestException('Give the order type a name.');
    const act = this.trim(dto.act) || 'lg_act';
    if (!['lg_act', 'epa_act', 'other'].includes(act)) {
      throw new BadRequestException('The Act is the Local Government Act, the Environmental Planning and Assessment Act, or another Act.');
    }
    const noticeRequired = dto.noticeRequired === undefined ? true
      : (dto.noticeRequired === true || dto.noticeRequired === 'true');
    const exemption = this.trim(dto.noticeExemption);
    if (!noticeRequired && !exemption) {
      throw new BadRequestException(
        'Say under what this kind of order is exempt from the notice of intention. '
        + 'An exemption nobody can name is an exemption nobody can defend if the order is challenged.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      if (!dto.id) {
        const code = (this.trim(dto.code) || name!).toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 40);
        const [dup] = (await c.query(`SELECT name FROM property.order_type WHERE code = $1`, [code])).rows;
        if (dup) throw new ConflictException(`"${dup.name}" already uses the code ${code}. Give this one a code of its own.`);
        const [row] = (await c.query(
          `INSERT INTO property.order_type
             (code, name, act, provision, requires_what, circumstances, notice_required, notice_exemption,
              default_representation_days, default_comply_days, delegated_to, guidance, seq)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,
                   COALESCE((SELECT max(seq) + 10 FROM property.order_type), 10))
           RETURNING id, code`,
          [code, name, act, this.trim(dto.provision), this.trim(dto.requiresWhat), this.trim(dto.circumstances),
           noticeRequired, exemption,
           dto.defaultRepresentationDays ? Number(dto.defaultRepresentationDays) : null,
           dto.defaultComplyDays ? Number(dto.defaultComplyDays) : null,
           this.trim(dto.delegatedTo), this.trim(dto.guidance)])).rows;
        return { ok: true, id: row.id, code: row.code, confirmed: false,
          note: 'Added, and not yet confirmed. An order cannot be given from this type until somebody has checked its provision against the Act and confirmed it.' };
      }
      const [before] = (await c.query(
        `SELECT provision, act, confirmed_at FROM property.order_type WHERE id = $1 FOR UPDATE`, [dto.id])).rows;
      if (!before) throw new NotFoundException('That order type is not in this council’s catalogue.');
      const newProvision = dto.provision !== undefined ? this.trim(dto.provision) : before.provision;
      const provisionChanged = dto.provision !== undefined && (newProvision || '') !== (before.provision || '');
      const actChanged = dto.act !== undefined && act !== before.act;
      const clears = !!before.confirmed_at && (provisionChanged || actChanged);
      await c.query(
        `UPDATE property.order_type SET
           name = COALESCE($2, name),
           act = $3,
           provision = CASE WHEN $4::boolean THEN $5::text ELSE provision END,
           requires_what = CASE WHEN $6::boolean THEN $7::text ELSE requires_what END,
           circumstances = CASE WHEN $8::boolean THEN $9::text ELSE circumstances END,
           notice_required = $10,
           notice_exemption = $11,
           default_representation_days = CASE WHEN $12::boolean THEN $13::int ELSE default_representation_days END,
           default_comply_days = CASE WHEN $14::boolean THEN $15::int ELSE default_comply_days END,
           delegated_to = CASE WHEN $16::boolean THEN $17::text ELSE delegated_to END,
           guidance = CASE WHEN $18::boolean THEN $19::text ELSE guidance END,
           is_active = COALESCE($20, is_active),
           confirmed_at = CASE WHEN $21::boolean THEN NULL ELSE confirmed_at END,
           confirmed_by = CASE WHEN $21::boolean THEN NULL ELSE confirmed_by END,
           confirmed_by_name = CASE WHEN $21::boolean THEN NULL ELSE confirmed_by_name END,
           updated_at = now()
         WHERE id = $1`,
        [dto.id, name, act,
         dto.provision !== undefined, newProvision,
         dto.requiresWhat !== undefined, this.trim(dto.requiresWhat),
         dto.circumstances !== undefined, this.trim(dto.circumstances),
         noticeRequired, exemption,
         dto.defaultRepresentationDays !== undefined,
         dto.defaultRepresentationDays ? Number(dto.defaultRepresentationDays) : null,
         dto.defaultComplyDays !== undefined,
         dto.defaultComplyDays ? Number(dto.defaultComplyDays) : null,
         dto.delegatedTo !== undefined, this.trim(dto.delegatedTo),
         dto.guidance !== undefined, this.trim(dto.guidance),
         dto.isActive === undefined ? null : (dto.isActive === true || dto.isActive === 'true'),
         clears]);
      return {
        ok: true, id: dto.id, confirmationCleared: clears,
        note: clears
          ? 'Saved. THE CONFIRMATION HAS BEEN CLEARED, because what was confirmed was the provision you have just changed. Check the new one against the Act and confirm it again before giving an order from this type.'
          : 'Saved.',
      };
    });
  }

  /**
   * Confirm that a catalogue row's citation is right.
   *
   * The one act in this module that is a council saying what its own power is,
   * which is why it needs a provision on the row and why the name of whoever
   * ticked it is kept.
   */
  async confirmType(council: string, userId: string | null, officerName: string | null, id: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const [t] = (await c.query(
        `SELECT id, name, provision, act, confirmed_at FROM property.order_type WHERE id = $1 FOR UPDATE`, [id])).rows;
      if (!t) throw new NotFoundException('That order type is not in this council’s catalogue.');
      if (!this.trim(t.provision)) {
        throw new BadRequestException(
          `"${t.name}" has no provision on it, so there is nothing to confirm. `
          + 'Enter the provision from the Act as in force first: it is printed on every order given under this type, '
          + 'and an order that names the wrong provision is an order that can be set aside.');
      }
      if (!officerName) {
        throw new BadRequestException('A confirmation records who made it, so your account needs a name on it.');
      }
      await c.query(
        `UPDATE property.order_type
            SET confirmed_at = now(), confirmed_by = $2, confirmed_by_name = $3, updated_at = now()
          WHERE id = $1`, [id, userId, officerName]);
      return { ok: true, confirmedBy: officerName, provision: t.provision };
    });
  }

  // ===========================================================================
  // THE REGISTER
  // ===========================================================================
  async list(council: string, q: any = {}) {
    const where: string[] = []; const params: any[] = [];
    if (q.stage) { params.push(q.stage); where.push(`o.stage = $${params.length}`); }
    if (q.compliance) { params.push(q.compliance); where.push(`o.compliance = $${params.length}`); }
    if (q.act) { params.push(q.act); where.push(`o.act = $${params.length}`); }
    if (q.orderTypeId) { params.push(q.orderTypeId); where.push(`o.order_type_id = $${params.length}`); }
    if (q.propertyId) { params.push(q.propertyId); where.push(`o.property_id = $${params.length}`); }
    if (q.customerId) { params.push(q.customerId); where.push(`o.customer_id = $${params.length}`); }
    if (q.overdue === 'true') {
      where.push(`o.stage = 'given' AND COALESCE(o.extended_to, o.comply_by) < current_date
                  AND COALESCE(o.compliance, 'pending') <> 'complied'`);
    }
    if (this.trim(q.search)) {
      params.push(`%${this.trim(q.search)}%`);
      where.push(`(o.order_number ILIKE $${params.length} OR o.recipient_name ILIKE $${params.length}
                   OR o.location_text ILIKE $${params.length})`);
    }
    return this.tenant.query(council,
      `SELECT o.id, o.order_number AS "orderNumber", o.stage, o.compliance, o.act, o.provision,
              o.recipient_name AS "recipientName", o.recipient_kind AS "recipientKind",
              o.recipient_role AS "recipientRole", o.location_text AS "locationText",
              o.intention_served_at AS "intentionServedAt",
              o.representations_close_on AS "representationsCloseOn",
              o.given_at AS "givenAt", o.comply_by AS "complyBy", o.extended_to AS "extendedTo",
              COALESCE(o.extended_to, o.comply_by) AS "effectiveComplyBy",
              o.is_emergency AS "isEmergency", o.appeal_lodged_at AS "appealLodgedAt",
              o.appeal_outcome AS "appealOutcome",
              t.name AS "orderTypeName", t.code AS "orderTypeCode",
              p.formatted_address AS "propertyAddress",
              (SELECT count(*)::int FROM property.order_representation r WHERE r.order_id = o.id) AS "representations",
              (SELECT count(*)::int FROM property.order_representation r
                WHERE r.order_id = o.id AND r.considered_at IS NULL) AS "unconsidered",
              (SELECT COALESCE(sum(COALESCE(fc.balance, 0)), 0) FROM property.order_work w
                 JOIN property.fee_charge fc ON fc.id = w.fee_charge_id
                WHERE w.order_id = o.id AND fc.status IN ('outstanding','part_paid')) AS outstanding
         FROM property.regulatory_order o
         JOIN property.order_type t ON t.id = o.order_type_id
         LEFT JOIN property.property p ON p.id = o.property_id
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY COALESCE(o.given_at, o.intention_served_at, o.created_at) DESC
        LIMIT 500`, params);
  }

  async get(council: string, id: string) {
    const [o] = await this.tenant.query<any>(council,
      `SELECT o.*, t.name AS order_type_name, t.code AS order_type_code,
              t.notice_required, t.notice_exemption, t.guidance,
              t.default_comply_days, t.default_representation_days,
              p.formatted_address AS property_address,
              cu.full_name AS customer_name,
              i.notice_number AS infringement_number
         FROM property.regulatory_order o
         JOIN property.order_type t ON t.id = o.order_type_id
         LEFT JOIN property.property p ON p.id = o.property_id
         LEFT JOIN property.customer cu ON cu.id = o.customer_id
         LEFT JOIN property.infringement i ON i.id = o.infringement_id
        WHERE o.id = $1`, [id]);
    if (!o) throw new NotFoundException('That order is not in this council’s register.');
    const [reps, svc, insp, work, events, settings] = await Promise.all([
      this.tenant.query(council,
        `SELECT id, made_by_name AS "madeByName", channel, made_at AS "madeAt", detail,
                is_late AS "isLate", considered_at AS "consideredAt",
                considered_by_name AS "consideredByName", consideration_note AS "considerationNote"
           FROM property.order_representation WHERE order_id = $1 ORDER BY made_at`, [id]),
      this.tenant.query(council,
        `SELECT id, what, served_on_name AS "servedOnName", served_on_kind AS "servedOnKind",
                served_on_role AS "servedOnRole", service_address AS "serviceAddress",
                served_date AS "servedDate", served_time AS "servedTime", method,
                served_by_name AS "servedByName", attachment_id AS "attachmentId", notes
           FROM property.order_service WHERE order_id = $1 ORDER BY served_date NULLS LAST, created_at`, [id]),
      this.tenant.query(council,
        `SELECT id, inspected_on AS "inspectedOn", officer_name AS "officerName", found, detail,
                next_inspection_on AS "nextInspectionOn"
           FROM property.order_inspection WHERE order_id = $1 ORDER BY inspected_on DESC`, [id]),
      this.tenant.query(council,
        `SELECT w.id, w.description, w.carried_out_on AS "carriedOutOn", w.carried_out_by AS "carriedOutBy",
                w.entry_basis AS "entryBasis", w.court_order_reference AS "courtOrderReference",
                w.court_order_date AS "courtOrderDate", w.consent_from_name AS "consentFromName",
                w.consent_given_on AS "consentGivenOn", w.cost, w.fee_charge_id AS "feeChargeId",
                fc.charge_number AS "chargeNumber", fc.balance, fc.status AS "chargeStatus",
                w.assessment_txn_id AS "rateTxnId", ra.assessment_number AS "rateAssessmentNumber"
           FROM property.order_work w
           LEFT JOIN property.fee_charge fc ON fc.id = w.fee_charge_id
           LEFT JOIN property.assessment_transaction atx ON atx.id = w.assessment_txn_id
           LEFT JOIN property.rate_assessment ra ON ra.id = atx.assessment_id
          WHERE w.order_id = $1 ORDER BY w.carried_out_on DESC`, [id]),
      this.tenant.query(council,
        `SELECT kind, detail, officer_name AS "officerName", created_at AS "at"
           FROM property.order_event WHERE order_id = $1 ORDER BY created_at`, [id]),
      this.settings(council),
    ]);
    return {
      id: o.id, orderNumber: o.order_number, stage: o.stage, compliance: o.compliance,
      orderTypeId: o.order_type_id, orderTypeName: o.order_type_name, orderTypeCode: o.order_type_code,
      act: o.act, provision: o.provision, requiresWhat: o.requires_what,
      noticeRequired: o.notice_required, noticeExemption: o.notice_exemption, guidance: o.guidance,
      defaultComplyDays: o.default_comply_days, defaultRepresentationDays: o.default_representation_days,
      propertyId: o.property_id, propertyAddress: o.property_address, locationText: o.location_text,
      customerId: o.customer_id, customerName: o.customer_name,
      recipientName: o.recipient_name, recipientKind: o.recipient_kind,
      recipientRole: o.recipient_role, recipientAddress: o.recipient_address,
      grounds: o.grounds, terms: o.terms, reasons: o.reasons,
      isEmergency: o.is_emergency, emergencyGrounds: o.emergency_grounds,
      intentionServedAt: o.intention_served_at, representationsCloseOn: o.representations_close_on,
      proposedTerms: o.proposed_terms, proposedComplyBy: o.proposed_comply_by,
      representationOutcome: o.representation_outcome,
      representationDecidedAt: o.representation_decided_at,
      modificationDetail: o.modification_detail,
      givenAt: o.given_at, givenByName: o.given_by_name, complyBy: o.comply_by,
      extendedTo: o.extended_to, extensionReason: o.extension_reason,
      effectiveComplyBy: o.extended_to || o.comply_by,
      compliedAt: o.complied_at, complianceDetail: o.compliance_detail,
      withdrawnAt: o.withdrawn_at, withdrawalReason: o.withdrawal_reason,
      revokedAt: o.revoked_at, revocationReason: o.revocation_reason,
      notGivenAt: o.not_given_at, notGivenReason: o.not_given_reason,
      appealLodgedAt: o.appeal_lodged_at, appealOutcome: o.appeal_outcome, appealDetail: o.appeal_detail,
      serviceRequestId: o.service_request_id, daId: o.da_id,
      infringementId: o.infringement_id, infringementNumber: o.infringement_number,
      notes: o.notes,
      representations: reps, service: svc, inspections: insp, work,
      events,
      appealWindowDays: (settings as any).appealWindowDays || null,
      appealWording: (settings as any).appealWording || null,
      recoveryWording: (settings as any).recoveryWording || null,
    };
  }

  /**
   * Open a matter.
   *
   * It starts at the proposal stage with no order given, and the Act, the
   * provision and the "to do what" are SNAPSHOT off the catalogue here and
   * never refreshed. A council that corrects a citation next year must not
   * thereby change what a document served last year said.
   */
  async open(council: string, userId: string | null, officerName: string | null, dto: any) {
    const name = this.trim(dto.recipientName);
    if (!dto.orderTypeId) throw new BadRequestException('Choose the kind of order this is.');
    if (!name) throw new BadRequestException('Name the person or body the order would be given to. An order addressed to nobody is not an order.');
    if (!this.trim(dto.grounds)) {
      throw new BadRequestException(
        'Set out the circumstances relied on. They are what enlivens the power, what the recipient answers in '
        + 'representations, and what a court asks for first.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [t] = (await c.query(
        `SELECT id, name, act, provision, requires_what, is_active FROM property.order_type WHERE id = $1`,
        [dto.orderTypeId])).rows;
      if (!t) throw new NotFoundException('That order type is not in this council’s catalogue.');
      if (!t.is_active) throw new BadRequestException(`"${t.name}" has been switched off in the catalogue.`);
      const num = (await c.query(`SELECT meta.next_sequence_value('ORDER_NUMBER') AS v`)).rows[0].v;
      const [row] = (await c.query(
        `INSERT INTO property.regulatory_order
           (order_number, order_type_id, stage, act, provision, requires_what,
            property_id, location_text, customer_id, recipient_name, recipient_kind, recipient_role,
            recipient_address, grounds, proposed_terms, notes, service_request_id, da_id, created_by)
         VALUES ($1,$2,'intention',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
         RETURNING id, order_number AS "orderNumber"`,
        [num, t.id, t.act, t.provision, t.requires_what,
         dto.propertyId || null, this.trim(dto.locationText), dto.customerId || null,
         name, this.trim(dto.recipientKind) || 'person', this.trim(dto.recipientRole),
         this.trim(dto.recipientAddress), this.trim(dto.grounds), this.trim(dto.proposedTerms),
         this.trim(dto.notes), dto.serviceRequestId || null, dto.daId || null, userId])).rows;
      await this.event(c, row.id, 'created', `Matter opened: ${t.name}.`, userId, officerName);
      return { ok: true, id: row.id, orderNumber: row.orderNumber };
    });
  }

  /** Correct the matter while it is still a proposal. */
  async update(council: string, userId: string | null, officerName: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      const [o] = (await c.query(
        `SELECT id, order_number, stage FROM property.regulatory_order WHERE id = $1 FOR UPDATE`, [id])).rows;
      if (!o) throw new NotFoundException('That order is not in this council’s register.');
      if (o.stage !== 'intention') {
        throw new ConflictException(
          `${o.order_number} is at the "${o.stage}" stage. The matter is no longer a proposal, so its grounds and `
          + 'terms are the record of what was served and are not edited. Extend it, revoke it, or record what happened.');
      }
      await c.query(
        `UPDATE property.regulatory_order SET
           property_id = CASE WHEN $2::boolean THEN $3::uuid ELSE property_id END,
           location_text = CASE WHEN $4::boolean THEN $5::text ELSE location_text END,
           customer_id = CASE WHEN $6::boolean THEN $7::uuid ELSE customer_id END,
           recipient_name = COALESCE($8, recipient_name),
           recipient_kind = COALESCE($9, recipient_kind),
           recipient_role = CASE WHEN $10::boolean THEN $11::text ELSE recipient_role END,
           recipient_address = CASE WHEN $12::boolean THEN $13::text ELSE recipient_address END,
           grounds = COALESCE($14, grounds),
           proposed_terms = CASE WHEN $15::boolean THEN $16::text ELSE proposed_terms END,
           proposed_comply_by = CASE WHEN $17::boolean THEN $18::date ELSE proposed_comply_by END,
           notes = CASE WHEN $19::boolean THEN $20::text ELSE notes END,
           service_request_id = CASE WHEN $21::boolean THEN $22::uuid ELSE service_request_id END,
           updated_at = now()
         WHERE id = $1`,
        [id,
         dto.propertyId !== undefined, dto.propertyId || null,
         dto.locationText !== undefined, this.trim(dto.locationText),
         dto.customerId !== undefined, dto.customerId || null,
         this.trim(dto.recipientName), this.trim(dto.recipientKind),
         dto.recipientRole !== undefined, this.trim(dto.recipientRole),
         dto.recipientAddress !== undefined, this.trim(dto.recipientAddress),
         this.trim(dto.grounds),
         dto.proposedTerms !== undefined, this.trim(dto.proposedTerms),
         dto.proposedComplyBy !== undefined, this.trim(dto.proposedComplyBy),
         dto.notes !== undefined, this.trim(dto.notes),
         dto.serviceRequestId !== undefined, dto.serviceRequestId || null]);
      return { ok: true };
    });
  }

  // ===========================================================================
  // THE NOTICE OF INTENTION
  // ===========================================================================
  /**
   * Serve the notice of intention, and open the period for representations.
   *
   * The notice has to carry the proposed terms, the period for compliance and a
   * statement that the person may make representations. Under the EP&A Act that
   * is Schedule 5 clause 8; the Local Government Act has its own equivalent. So
   * the proposed terms are demanded here rather than when the order is given:
   * a notice that does not say what is coming is a notice nobody can answer.
   *
   * THE PERIOD IS CHECKED AGAINST THE COUNCIL'S OWN FLOOR. A council that gives
   * somebody two days to respond has not given them an opportunity, and the
   * floor is the council's own figure rather than one this product invented.
   */
  async serveIntention(council: string, userId: string | null, officerName: string | null, id: string, dto: any) {
    const terms = this.trim(dto.proposedTerms);
    if (!terms) {
      throw new BadRequestException(
        'The notice has to set out the terms of the order the council proposes to give. A notice that does not say '
        + 'what is coming is a notice the person cannot make representations about.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [o] = (await c.query(
        `SELECT o.*, t.default_representation_days, t.notice_required
           FROM property.regulatory_order o JOIN property.order_type t ON t.id = o.order_type_id
          WHERE o.id = $1 FOR UPDATE OF o`, [id])).rows;
      if (!o) throw new NotFoundException('That order is not in this council’s register.');
      if (o.stage !== 'intention') {
        throw new ConflictException(
          `${o.order_number} is at the "${o.stage}" stage. A notice of intention comes before the order, not after it.`);
      }
      if (o.intention_served_at) {
        throw new ConflictException(
          `A notice of intention was already served on ${new Date(o.intention_served_at).toISOString().slice(0, 10)} `
          + `and the period for representations closes on ${o.representations_close_on}. `
          + 'Serving a second one would restart a period the recipient is already inside; serve the notice on another '
          + 'party instead, or extend the period.');
      }
      const [s] = (await c.query(
        `SELECT default_representation_days, representation_floor_days FROM property.order_settings WHERE id = 1`)).rows;
      const days = Number(dto.representationDays)
        || Number(o.default_representation_days)
        || Number(s?.default_representation_days) || 14;
      const floor = Number(s?.representation_floor_days) || 7;
      if (days < floor) {
        throw new BadRequestException(
          `${days} days is less than the ${floor} days this council has set as the shortest period it will give for `
          + 'representations. A period nobody could answer in is the ground the order is set aside on. '
          + 'Lower the floor in Order Settings if the council means to.');
      }
      const [row] = (await c.query(
        `UPDATE property.regulatory_order
            SET intention_served_at = now(),
                representations_close_on = current_date + $2::int,
                proposed_terms = $3,
                proposed_comply_by = COALESCE($4::date, proposed_comply_by),
                updated_at = now()
          WHERE id = $1
          RETURNING representations_close_on AS "representationsCloseOn"`,
        [id, days, terms, this.trim(dto.proposedComplyBy)])).rows;
      /* The service record, where the officer gave us the details of it. The
         notice is a document served on a person, and the date it was served is
         what the period runs from. */
      if (this.trim(dto.servedOnName)) {
        await c.query(
          `INSERT INTO property.order_service
             (order_id, what, served_on_name, served_on_kind, served_on_role, service_address,
              served_date, method, served_by_name, created_by)
           VALUES ($1,'intention',$2,$3,$4,$5,$6,$7,$8,$9)`,
          [id, this.trim(dto.servedOnName), this.trim(dto.servedOnKind) || 'person',
           this.trim(dto.servedOnRole) || o.recipient_role, this.trim(dto.serviceAddress) || o.recipient_address,
           this.trim(dto.servedDate) || null, this.trim(dto.method), officerName, userId]);
      }
      await this.event(c, id, 'intention_served',
        `Notice of intention served. Representations close on ${row.representationsCloseOn}.`, userId, officerName);
      return {
        ok: true, representationsCloseOn: row.representationsCloseOn, representationDays: days,
        noticeRequired: o.notice_required,
      };
    });
  }

  /** Extend the period for representations. Outwards only, same as the
   *  compliance period: a period shortened after a person has been told it is a
   *  period they never had. */
  async extendRepresentations(council: string, userId: string | null, officerName: string | null, id: string, dto: any) {
    const to = this.trim(dto.closeOn);
    if (!to) throw new BadRequestException('Give the new date the period for representations closes on.');
    return this.tenant.withUser(council, userId, async (c) => {
      const [o] = (await c.query(
        `SELECT order_number, stage, representations_close_on FROM property.regulatory_order WHERE id = $1 FOR UPDATE`,
        [id])).rows;
      if (!o) throw new NotFoundException('That order is not in this council’s register.');
      if (o.stage !== 'intention') throw new ConflictException(`${o.order_number} is no longer at the proposal stage.`);
      if (!o.representations_close_on) throw new ConflictException('No notice of intention has been served, so there is no period to extend.');
      if (to <= String(o.representations_close_on).slice(0, 10)) {
        throw new BadRequestException(
          `The period already closes on ${String(o.representations_close_on).slice(0, 10)}. A period can be made `
          + 'longer and not shorter: taking back time a person has already been given is a fresh notice, not an extension.');
      }
      await c.query(
        `UPDATE property.regulatory_order SET representations_close_on = $2::date, updated_at = now() WHERE id = $1`,
        [id, to]);
      await this.event(c, id, 'note',
        `The period for representations was extended to ${to}.`
        + (this.trim(dto.reason) ? ` ${this.trim(dto.reason)}` : ''), userId, officerName);
      return { ok: true, representationsCloseOn: to };
    });
  }

  // ===========================================================================
  // REPRESENTATIONS
  // ===========================================================================
  /**
   * Record what the person said.
   *
   * LATE IS RECORDED, NOT REFUSED. A representation that arrives after the
   * period closed is still a thing the person said, and whether to consider it
   * is the council's decision. A product that declined to keep it would be
   * deciding that for them, and the council would have nothing to show when
   * asked why it was not considered.
   */
  async addRepresentation(council: string, userId: string | null, officerName: string | null, id: string, dto: any) {
    const who = this.trim(dto.madeByName);
    const detail = this.trim(dto.detail);
    if (!who) throw new BadRequestException('Name the person who made the representation.');
    if (!detail) {
      throw new BadRequestException(
        'Record what they said. A representation with no content on it is a note saying somebody rang, and it is not '
        + 'something the council can show it considered.');
    }
    const channel = this.trim(dto.channel) || 'post';
    if (!['counter', 'post', 'email', 'telephone', 'portal', 'in_person'].includes(channel)) {
      throw new BadRequestException('How it was made is at the counter, by post, by email, by telephone, in the resident app, or in person.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [o] = (await c.query(
        `SELECT order_number, stage, representations_close_on FROM property.regulatory_order WHERE id = $1`, [id])).rows;
      if (!o) throw new NotFoundException('That order is not in this council’s register.');
      if (o.stage === 'given') {
        throw new ConflictException(
          `${o.order_number} has already been given. Representations are made before an order, and what the recipient `
          + 'has now is an appeal to the Land and Environment Court. Record the appeal instead, or if the council is '
          + 'reconsidering, revoke the order and say why.');
      }
      if (['withdrawn', 'not_given', 'revoked', 'set_aside'].includes(o.stage)) {
        throw new ConflictException(`${o.order_number} is finished at the "${o.stage}" stage.`);
      }
      const [row] = (await c.query(
        `INSERT INTO property.order_representation
           (order_id, made_by_name, channel, made_at, detail, is_late, customer_id, created_by)
         VALUES ($1,$2,$3,COALESCE($4::timestamptz, now()),$5,
                 ($6::date IS NOT NULL AND COALESCE($4::timestamptz, now())::date > $6::date),
                 $7,$8)
         RETURNING id, is_late AS "isLate"`,
        [id, who, channel, this.trim(dto.madeAt), detail, o.representations_close_on,
         dto.customerId || null, userId])).rows;
      await this.event(c, id, 'representation',
        `Representation received from ${who}${row.isLate ? ', after the period closed' : ''}.`, userId, officerName);
      return { ok: true, id: row.id, isLate: row.isLate };
    });
  }

  /** Record that a representation was considered, and what was made of it. */
  async considerRepresentation(council: string, userId: string | null, officerName: string | null,
                               repId: string, dto: any) {
    const note = this.trim(dto.note);
    if (!note) {
      throw new BadRequestException(
        'Say what was made of it. "Considered" with nothing beside it is the record that cannot answer the one '
        + 'question an appeal asks, which is what the council did with what the person said.');
    }
    if (!officerName) throw new BadRequestException('A consideration records who made it, so your account needs a name on it.');
    return this.tenant.withUser(council, userId, async (c) => {
      const [r] = (await c.query(
        `SELECT id, order_id, made_by_name, considered_at FROM property.order_representation WHERE id = $1 FOR UPDATE`,
        [repId])).rows;
      if (!r) throw new NotFoundException('That representation is not on this council’s register.');
      await c.query(
        `UPDATE property.order_representation
            SET considered_at = now(), considered_by = $2, considered_by_name = $3,
                consideration_note = $4, updated_at = now()
          WHERE id = $1`, [repId, userId, officerName, note]);
      await this.event(c, r.order_id, 'considered',
        `Representation from ${r.made_by_name} considered. ${note}`, userId, officerName);
      return { ok: true };
    });
  }

  /**
   * The decision after representations: give it as proposed, give it modified,
   * or do not give it at all.
   *
   * All three are the decision the Act contemplates (EP&A Act Schedule 5 clause
   * 15), and the module refuses to record any of them while something the
   * person said has not been considered. That order of operations is the whole
   * protection: a council that decides first and reads afterwards has not
   * considered anything.
   */
  async decideRepresentations(council: string, userId: string | null, officerName: string | null, id: string, dto: any) {
    const outcome = this.trim(dto.outcome);
    if (!outcome || !['as_proposed', 'modified', 'not_given'].includes(outcome)) {
      throw new BadRequestException(
        'The decision is to give the order as proposed, to give it in modified terms, or not to give it at all.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [o] = (await c.query(
        `SELECT order_number, stage FROM property.regulatory_order WHERE id = $1 FOR UPDATE`, [id])).rows;
      if (!o) throw new NotFoundException('That order is not in this council’s register.');
      if (o.stage !== 'intention') {
        throw new ConflictException(`${o.order_number} is at the "${o.stage}" stage, so this decision has already been made.`);
      }
      const [{ n }] = (await c.query(
        `SELECT count(*)::int AS n FROM property.order_representation
          WHERE order_id = $1 AND considered_at IS NULL`, [id])).rows;
      if (Number(n) > 0) {
        throw new ConflictException(
          `${n} representation${Number(n) === 1 ? '' : 's'} on this matter ${Number(n) === 1 ? 'has' : 'have'} not been `
          + 'considered yet. Consider them first: a decision recorded before the council has read what the person said '
          + 'is the ground the order is set aside on, and the record would show the decision came first.');
      }
      if (outcome === 'modified' && !this.trim(dto.modificationDetail)) {
        throw new BadRequestException(
          'Say what changed. The recipient was shown the terms the council proposed and is entitled to know the order '
          + 'they are getting is not that one.');
      }
      if (outcome === 'not_given' && !this.trim(dto.reason)) {
        throw new BadRequestException('Say why no order is being given. It is the council’s answer to whoever reported the matter.');
      }
      if (outcome === 'not_given') {
        await c.query(
          `UPDATE property.regulatory_order
              SET stage = 'not_given', representation_outcome = 'not_given',
                  representation_decided_at = now(), representation_decided_by = $2,
                  not_given_at = now(), not_given_reason = $3, updated_at = now()
            WHERE id = $1`, [id, userId, this.trim(dto.reason)]);
        await this.event(c, id, 'not_given',
          `Representations considered. No order is given. ${this.trim(dto.reason)}`, userId, officerName);
        return { ok: true, stage: 'not_given' };
      }
      await c.query(
        `UPDATE property.regulatory_order
            SET representation_outcome = $2, representation_decided_at = now(),
                representation_decided_by = $3, modification_detail = $4, updated_at = now()
          WHERE id = $1`, [id, outcome, userId, this.trim(dto.modificationDetail)]);
      await this.event(c, id, 'decided',
        outcome === 'modified'
          ? `Representations considered. The order will be given in modified terms. ${this.trim(dto.modificationDetail)}`
          : 'Representations considered. The order will be given in the terms proposed.',
        userId, officerName);
      return { ok: true, outcome };
    });
  }

  // ===========================================================================
  // GIVING THE ORDER
  // ===========================================================================
  /**
   * Give the order. The statutory decision, and the one with the most refusals
   * in front of it.
   *
   * In order: the catalogue row has to have been confirmed; the terms and the
   * reasons have to be there; a notice of intention has to have been served and
   * its period closed, unless the type is exempt or this is an emergency; and
   * anything the person said has to have been considered and decided on.
   */
  async give(council: string, userId: string | null, officerName: string | null, id: string, dto: any) {
    const terms = this.trim(dto.terms);
    const reasons = this.trim(dto.reasons);
    if (!reasons) {
      throw new BadRequestException(
        'An order has to carry its reasons, and they go on it at the moment it is given rather than afterwards. '
        + 'Say why the council decided to give this order, not only what made it available: the Land and Environment '
        + 'Court has held an order lacking sufficient reasons to be unlawful, and reasons that only recite the '
        + 'circumstances are at the edge of sufficient.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [o] = (await c.query(
        `SELECT o.*, t.name AS type_name, t.notice_required, t.notice_exemption, t.confirmed_at,
                t.default_comply_days, t.provision AS type_provision
           FROM property.regulatory_order o JOIN property.order_type t ON t.id = o.order_type_id
          WHERE o.id = $1 FOR UPDATE OF o`, [id])).rows;
      if (!o) throw new NotFoundException('That order is not in this council’s register.');
      if (o.stage !== 'intention') {
        throw new ConflictException(
          o.stage === 'given'
            ? `${o.order_number} has already been given. Extend it, revoke it, or record what happened.`
            : `${o.order_number} is finished at the "${o.stage}" stage.`);
      }
      /* THE CONFIRMATION. See the header. */
      if (!o.confirmed_at) {
        throw new ConflictException(
          `"${o.type_name}" has not been confirmed in the order catalogue, so no order can be given under it yet. `
          + 'Somebody at the council has to check the provision against the Act as in force and confirm the type: the '
          + 'provision is printed on the order, and an order naming the wrong provision can be set aside. '
          + 'Companion Animals aside, this is the only place in iConciergeCRM that asks a council to tick something before it '
          + 'can work, and the reason is that this product will not assert what your power is.');
      }
      if (!terms && !this.trim(o.terms) && !this.trim(o.proposed_terms)) {
        throw new BadRequestException(
          'Set out what the recipient must do or stop doing. Without the operative words the document is a letterhead '
          + 'and a date, and there is nothing to be complied with.');
      }
      const emergency = dto.isEmergency === true || dto.isEmergency === 'true' || o.is_emergency === true;
      const emergencyGrounds = this.trim(dto.emergencyGrounds) || this.trim(o.emergency_grounds);
      if (emergency && !emergencyGrounds) {
        throw new BadRequestException(
          'An emergency order skips the notice of intention, so the emergency itself is the whole of the council’s '
          + 'answer to why the recipient was never told. Set out the grounds in writing.');
      }
      /* THE NOTICE OF INTENTION, and the two ways past it. */
      if (o.notice_required && !emergency) {
        if (!o.intention_served_at) {
          throw new ConflictException(
            `No notice of intention has been served on ${o.order_number}, and "${o.type_name}" is marked as requiring `
            + 'one. Serve the notice and let the period run, or, if this is an emergency, give the order on the '
            + 'emergency path and set out the grounds. An order given without a notice the Act required is an order '
            + 'set aside on appeal, with the council paying the costs of the appeal.');
        }
        const close = String(o.representations_close_on || '').slice(0, 10);
        const today = (await c.query(`SELECT current_date::text AS d`)).rows[0].d;
        if (close && close >= today) {
          throw new ConflictException(
            `The period for representations on ${o.order_number} is still open until ${close}. Giving the order inside `
            + 'it means the recipient was told they could respond and then overtaken, which is worse than never '
            + 'having told them. Wait for the period, or give the order on the emergency path if that is what this is.');
        }
      }
      /* ANYTHING THEY SAID HAS TO HAVE BEEN DEALT WITH. */
      const [{ unconsidered }] = (await c.query(
        `SELECT count(*)::int AS unconsidered FROM property.order_representation
          WHERE order_id = $1 AND considered_at IS NULL`, [id])).rows;
      if (Number(unconsidered) > 0) {
        throw new ConflictException(
          `${unconsidered} representation${Number(unconsidered) === 1 ? '' : 's'} on this matter `
          + `${Number(unconsidered) === 1 ? 'has' : 'have'} not been considered. The council has to consider what the `
          + 'person said before it gives the order, and the record has to show it in that order.');
      }
      const [{ reps }] = (await c.query(
        `SELECT count(*)::int AS reps FROM property.order_representation WHERE order_id = $1`, [id])).rows;
      if (Number(reps) > 0 && !o.representation_outcome) {
        throw new ConflictException(
          'Representations were made on this matter and the decision on them has not been recorded. Record whether '
          + 'the order is being given as proposed, in modified terms, or not at all, and then give it.');
      }
      const [s] = (await c.query(`SELECT default_comply_days FROM property.order_settings WHERE id = 1`)).rows;
      const days = Number(dto.complyDays) || Number(o.default_comply_days) || Number(s?.default_comply_days) || 28;
      const complyBy = this.trim(dto.complyBy);
      const [row] = (await c.query(
        `UPDATE property.regulatory_order
            SET stage = 'given', compliance = 'pending',
                terms = COALESCE($2, terms, proposed_terms),
                reasons = $3,
                is_emergency = $4, emergency_grounds = $5,
                given_at = now(), given_by = $6, given_by_name = $7,
                comply_by = COALESCE($8::date, current_date + $9::int),
                updated_at = now()
          WHERE id = $1
          RETURNING comply_by AS "complyBy", terms`,
        [id, terms, reasons, emergency, emergencyGrounds, userId, officerName, complyBy, days])).rows;
      await this.event(c, id, 'given',
        `Order given${emergency ? ' on the emergency path' : ''}. To be complied with by ${row.complyBy}.`,
        userId, officerName);
      if (emergency) {
        await this.event(c, id, 'note',
          `Given without a notice of intention, on these grounds: ${emergencyGrounds}`, userId, officerName);
      }
      return {
        ok: true, orderNumber: o.order_number, complyBy: row.complyBy, isEmergency: emergency,
        provision: o.provision,
        note: 'The order is given. Serve it, and record the service: the period to comply runs from service and the '
          + 'council’s own file is what proves it.',
      };
    });
  }

  /** Extend the period for compliance. Outwards only. */
  async extend(council: string, userId: string | null, officerName: string | null, id: string, dto: any) {
    const to = this.trim(dto.extendedTo);
    const reason = this.trim(dto.reason);
    if (!to) throw new BadRequestException('Give the new date for compliance.');
    if (!reason) throw new BadRequestException('Say why the period is being extended. It is a decision, and the council is asked about it.');
    return this.tenant.withUser(council, userId, async (c) => {
      const [o] = (await c.query(
        `SELECT order_number, stage, comply_by, extended_to FROM property.regulatory_order WHERE id = $1 FOR UPDATE`,
        [id])).rows;
      if (!o) throw new NotFoundException('That order is not in this council’s register.');
      if (o.stage !== 'given') {
        throw new ConflictException(`${o.order_number} has not been given, so there is no period to extend.`);
      }
      const current = String(o.extended_to || o.comply_by).slice(0, 10);
      if (to <= current) {
        throw new BadRequestException(
          `This order already has to be complied with by ${current}. A period is extended and never shortened: `
          + 'giving somebody less time than they have already been given is a fresh order, and a fresh order needs a '
          + 'fresh notice of intention.');
      }
      await c.query(
        `UPDATE property.regulatory_order
            SET extended_to = $2::date, extension_reason = $3, updated_at = now() WHERE id = $1`,
        [id, to, reason]);
      await this.event(c, id, 'extended', `Period for compliance extended to ${to}. ${reason}`, userId, officerName);
      return { ok: true, extendedTo: to };
    });
  }

  /** Withdraw a notice of intention before any order is given. */
  async withdraw(council: string, userId: string | null, officerName: string | null, id: string, dto: any) {
    const reason = this.trim(dto.reason);
    if (!reason) throw new BadRequestException('Say why the notice is being withdrawn.');
    return this.tenant.withUser(council, userId, async (c) => {
      const [o] = (await c.query(
        `SELECT order_number, stage FROM property.regulatory_order WHERE id = $1 FOR UPDATE`, [id])).rows;
      if (!o) throw new NotFoundException('That order is not in this council’s register.');
      if (o.stage === 'given') {
        throw new ConflictException(
          `${o.order_number} has been given, so it is revoked rather than withdrawn. The two are different acts: a `
          + 'notice of intention is withdrawn before it becomes anything, and an order that exists is revoked.');
      }
      if (o.stage !== 'intention') throw new ConflictException(`${o.order_number} is already finished at the "${o.stage}" stage.`);
      await c.query(
        `UPDATE property.regulatory_order
            SET stage = 'withdrawn', withdrawn_at = now(), withdrawal_reason = $2, updated_at = now()
          WHERE id = $1`, [id, reason]);
      await this.event(c, id, 'withdrawn', `Notice of intention withdrawn. ${reason}`, userId, officerName);
      return { ok: true };
    });
  }

  /** Revoke an order that has been given. */
  async revoke(council: string, userId: string | null, officerName: string | null, id: string, dto: any) {
    const reason = this.trim(dto.reason);
    if (!reason) {
      throw new BadRequestException(
        'Say why the order is being revoked. An order that stops existing with nothing said is what the next person '
        + 'given one asks about, and it is the pattern an auditor looks at first.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [o] = (await c.query(
        `SELECT order_number, stage FROM property.regulatory_order WHERE id = $1 FOR UPDATE`, [id])).rows;
      if (!o) throw new NotFoundException('That order is not in this council’s register.');
      if (o.stage !== 'given') {
        throw new ConflictException(
          o.stage === 'intention'
            ? `${o.order_number} has not been given yet, so withdraw the notice of intention instead.`
            : `${o.order_number} is already finished at the "${o.stage}" stage.`);
      }
      await c.query(
        `UPDATE property.regulatory_order
            SET stage = 'revoked', revoked_at = now(), revocation_reason = $2, updated_at = now()
          WHERE id = $1`, [id, reason]);
      await this.event(c, id, 'revoked', `Order revoked. ${reason}`, userId, officerName);
      return { ok: true, note: 'Revoked. Tell the recipient in writing, and record the service of the revocation.' };
    });
  }

  // ===========================================================================
  // SERVICE
  // ===========================================================================
  /**
   * Record the service of a document on a party.
   *
   * One row per party per document, which is the whole reason this is a table
   * and not four columns: the owner and the occupier of one lot are two people
   * and both may have to be served.
   */
  async recordService(council: string, userId: string | null, officerName: string | null, id: string, dto: any) {
    const who = this.trim(dto.servedOnName);
    const what = this.trim(dto.what) || 'order';
    if (!who) throw new BadRequestException('Name the party the document was served on.');
    if (!['intention', 'order', 'extension', 'revocation'].includes(what)) {
      throw new BadRequestException('The document served is the notice of intention, the order, an extension, or a revocation.');
    }
    const method = this.trim(dto.method);
    if (method && !['personal', 'post', 'affixed', 'email', 'agent'].includes(method)) {
      throw new BadRequestException('Service is personal, by post, by affixing, by email, or on an agent.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [o] = (await c.query(
        `SELECT order_number, stage, revoked_at, extended_to FROM property.regulatory_order WHERE id = $1`, [id])).rows;
      if (!o) throw new NotFoundException('That order is not in this council’s register.');
      if (what === 'order' && o.stage !== 'given' && o.stage !== 'revoked' && o.stage !== 'set_aside') {
        throw new ConflictException(
          `${o.order_number} has not been given, so there is no order to have served. Record the service of the notice `
          + 'of intention instead.');
      }
      if (what === 'revocation' && !o.revoked_at) {
        throw new ConflictException(`${o.order_number} has not been revoked, so there is no revocation to serve.`);
      }
      if (what === 'extension' && !o.extended_to) {
        throw new ConflictException(`${o.order_number} has no extension recorded, so there is nothing to serve.`);
      }
      const [row] = (await c.query(
        `INSERT INTO property.order_service
           (order_id, what, served_on_name, served_on_kind, served_on_role, service_address,
            served_date, served_time, method, served_by_name, notes, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [id, what, who, this.trim(dto.servedOnKind) || 'person', this.trim(dto.servedOnRole),
         this.trim(dto.serviceAddress), this.trim(dto.servedDate), this.trim(dto.servedTime),
         method, this.trim(dto.servedByName) || officerName, this.trim(dto.notes), userId])).rows;
      await this.event(c, id, 'served',
        `${what === 'intention' ? 'Notice of intention' : what === 'order' ? 'Order' : what === 'extension' ? 'Extension' : 'Revocation'}`
        + ` served on ${who}${method ? ` (${method})` : ''}.`, userId, officerName);
      return { ok: true, id: row.id };
    });
  }

  async removeService(council: string, userId: string | null, officerName: string | null, serviceId: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const [s] = (await c.query(
        `SELECT id, order_id, served_on_name FROM property.order_service WHERE id = $1`, [serviceId])).rows;
      if (!s) throw new NotFoundException('That service record is not on this council’s register.');
      await c.query(`DELETE FROM property.order_service WHERE id = $1`, [serviceId]);
      await this.event(c, s.order_id, 'note',
        `A service record naming ${s.served_on_name} was removed as entered in error.`, userId, officerName);
      return { ok: true };
    });
  }

  // ===========================================================================
  // INSPECTION AND COMPLIANCE
  // ===========================================================================
  /**
   * Record what an officer found when they went and looked.
   *
   * The finding sets the order's own compliance state, WITH ONE EXCEPTION:
   * `could_not_inspect` changes nothing. An officer who could not get to the
   * back yard has found nothing at all, and a product that wrote that down as
   * non-compliance would be handing a council a prosecution brief resting on an
   * inspection that never happened.
   */
  async addInspection(council: string, userId: string | null, officerName: string | null, id: string, dto: any) {
    const found = this.trim(dto.found);
    if (!found || !(found in FINDINGS)) {
      throw new BadRequestException(
        'The finding is complied, partly complied, not complied, or could not inspect.');
    }
    if (found !== 'complied' && !this.trim(dto.detail)) {
      throw new BadRequestException(
        'Say what was found. A finding of anything short of full compliance is the evidence the next step rests on, '
        + 'and "not complied" on its own cannot be relied on months later.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [o] = (await c.query(
        `SELECT order_number, stage FROM property.regulatory_order WHERE id = $1 FOR UPDATE`, [id])).rows;
      if (!o) throw new NotFoundException('That order is not in this council’s register.');
      if (o.stage !== 'given') {
        throw new ConflictException(
          `${o.order_number} has not been given, so there is nothing yet to have been complied with.`);
      }
      await c.query(
        `INSERT INTO property.order_inspection
           (order_id, inspected_on, officer_id, officer_name, found, detail, next_inspection_on, created_by)
         VALUES ($1, COALESCE($2::date, current_date), $3, $4, $5, $6, $7, $8)`,
        [id, this.trim(dto.inspectedOn), userId, this.trim(dto.officerName) || officerName,
         found, this.trim(dto.detail), this.trim(dto.nextInspectionOn), userId]);
      const compliance = FINDINGS[found];
      if (compliance) {
        await c.query(
          `UPDATE property.regulatory_order
              SET compliance = $2,
                  complied_at = CASE WHEN $2 = 'complied' THEN now() ELSE complied_at END,
                  compliance_detail = $3,
                  updated_at = now()
            WHERE id = $1`, [id, compliance, this.trim(dto.detail)]);
      }
      await this.event(c, id, found === 'complied' ? 'complied' : 'inspected',
        found === 'could_not_inspect'
          ? `Could not inspect. ${this.trim(dto.detail)} The order’s own state is unchanged, because nothing was found.`
          : `Inspected and found ${found.replace('_', ' ')}. ${this.trim(dto.detail) || ''}`.trim(),
        userId, officerName);
      return { ok: true, compliance: compliance || 'unchanged' };
    });
  }

  // ===========================================================================
  // THE WORK THE COUNCIL DID ITSELF
  // ===========================================================================
  /**
   * Record work the council carried out because the order was not complied
   * with, and how it got onto the land.
   *
   * THE REFUSAL IS THE POINT. Section 200 of the Local Government Act prevents
   * a council from entering residential premises, and in Bobolas v Waverley
   * Council the entry was authorised by orders of the Land and Environment
   * Court. So a council recording work at a property the register says is
   * RESIDENTIAL, on the basis that the premises are not residential, is
   * refused: it is the one answer the council's own data contradicts. Consent
   * and a court order are both accepted and both have to be named.
   */
  async recordWork(council: string, userId: string | null, officerName: string | null, id: string, dto: any) {
    const description = this.trim(dto.description);
    const basis = this.trim(dto.entryBasis);
    if (!description) {
      throw new BadRequestException(
        'Describe the work that was carried out. A cost with no description of the work behind it is an invoice the '
        + 'recipient will not pay and the council cannot defend.');
    }
    if (!basis || !['consent', 'court_order', 'not_residential', 'public_land'].includes(basis)) {
      throw new BadRequestException(
        'Say how the council got onto the land: with the occupier’s consent, under an order of the Land and '
        + 'Environment Court, because the premises are not residential, or because the work was on public land.');
    }
    if (basis === 'court_order' && !this.trim(dto.courtOrderReference)) {
      throw new BadRequestException(
        'Give the reference of the court order that authorised the entry. iConciergeCRM does not obtain one and cannot know '
        + 'it exists; the reference is the council’s own evidence that the entry was lawful.');
    }
    if (basis === 'consent' && !this.trim(dto.consentFromName)) {
      throw new BadRequestException('Name who consented to the council coming on, and when they did.');
    }
    const cost = Number(dto.cost);
    if (!Number.isFinite(cost) || cost < 0) throw new BadRequestException('Give what the work cost.');
    return this.tenant.withUser(council, userId, async (c) => {
      const [o] = (await c.query(
        /* WHAT THE REGISTER SAYS ABOUT THE LAND. `classification_id` is the
           property's planning zone, which is the closest thing this product
           holds to "are these premises residential": a zone of R1 to R5, or any
           zone whose label says residential. It is evidence rather than proof,
           which is why the refusal below NAMES the zone instead of asserting
           the conclusion, and tells the officer to correct the zone if it is
           the zone that is wrong. */
        `SELECT o.order_number, o.stage, o.compliance, o.property_id,
                lv.code AS zone_code, lv.label AS zone_label,
                (lv.code ~ '^R[0-9]' OR lv.label ILIKE '%residential%') AS zone_residential,
                p.formatted_address
           FROM property.regulatory_order o
           LEFT JOIN property.property p ON p.id = o.property_id
           LEFT JOIN meta.lookup_value lv ON lv.id = p.classification_id
          WHERE o.id = $1 FOR UPDATE OF o`, [id])).rows;
      if (!o) throw new NotFoundException('That order is not in this council’s register.');
      if (o.stage !== 'given') {
        throw new ConflictException(
          `${o.order_number} has not been given. A council carries out work because an order was not complied with, `
          + 'and there is no order here yet.');
      }
      if (o.compliance === 'complied') {
        throw new ConflictException(
          `${o.order_number} is recorded as complied with, so there was nothing left for the council to do. `
          + 'If the compliance finding was wrong, record a further inspection first.');
      }
      /* THE ONE ANSWER THE COUNCIL'S OWN DATA CONTRADICTS. */
      if (basis === 'not_residential' && o.zone_residential === true) {
        throw new ConflictException(
          `The property register puts ${o.formatted_address || 'this property'} in zone `
          + `${o.zone_code}${o.zone_label ? ` (${o.zone_label})` : ''}, so "the premises are not residential" is not a `
          + 'basis the council can rely on here. Section 200 of the Local Government Act prevents a council entering '
          + 'residential premises: record the occupier’s consent, or the reference of the order of the Land and '
          + 'Environment Court that authorised the entry. If it is the zone on the property record that is wrong, '
          + 'correct it there rather than around it.');
      }
      const [row] = (await c.query(
        `INSERT INTO property.order_work
           (order_id, description, carried_out_on, carried_out_by, entry_basis,
            court_order_reference, court_order_date, consent_from_name, consent_given_on, cost, notes, created_by)
         VALUES ($1,$2,COALESCE($3::date, current_date),$4,$5,$6,$7,$8,$9,$10,$11,$12)
         RETURNING id`,
        [id, description, this.trim(dto.carriedOutOn), this.trim(dto.carriedOutBy), basis,
         this.trim(dto.courtOrderReference), this.trim(dto.courtOrderDate),
         this.trim(dto.consentFromName), this.trim(dto.consentGivenOn), cost,
         this.trim(dto.notes), userId])).rows;
      await this.event(c, id, 'work',
        `The council carried out the work itself: ${description} Entry: `
        + (basis === 'court_order' ? `under order of the Land and Environment Court ${this.trim(dto.courtOrderReference)}.`
          : basis === 'consent' ? `with the consent of ${this.trim(dto.consentFromName)}.`
          : basis === 'public_land' ? 'the work was on public land.'
          : 'the premises are not residential.'),
        userId, officerName);
      return { ok: true, id: row.id, cost };
    });
  }

  /**
   * Raise the charge that recovers what the work cost.
   *
   * At the amount the work ACTUALLY cost, not from a fee schedule, because this
   * is a debt for work done rather than an adopted fee. The fee row exists so
   * the charge lands in a module on the Fees and Charges screen and so the GST
   * treatment is the council's decision; `raiseFeeOn` reads that treatment off
   * the fee itself, which is why the quote built here does not try to decide it.
   */
  async raiseWorkCharge(council: string, userId: string | null, officerName: string | null,
                        workId: string, dto: any = {}) {
    return this.tenant.withUser(council, userId, async (c) => {
      const [w] = (await c.query(
        `SELECT w.id, w.order_id, w.description, w.cost, w.fee_charge_id, w.assessment_txn_id,
                o.order_number, o.customer_id, o.recipient_name
           FROM property.order_work w JOIN property.regulatory_order o ON o.id = w.order_id
          WHERE w.id = $1 FOR UPDATE OF w`, [workId])).rows;
      if (!w) throw new NotFoundException('That work record is not on this council’s register.');
      if (w.fee_charge_id) {
        const [fc] = (await c.query(
          `SELECT charge_number, balance FROM property.fee_charge WHERE id = $1`, [w.fee_charge_id])).rows;
        throw new ConflictException(
          `This work has already been charged as ${fc?.charge_number}, with $${Number(fc?.balance || 0).toFixed(2)} `
          + 'outstanding. Raising a second charge would bill the recipient twice for one lot of work.');
      }
      if (w.assessment_txn_id) {
        throw new ConflictException(
          'This work has already been put on the rates. Charging the person as well would recover it twice.');
      }
      if (Number(w.cost) <= 0) {
        throw new BadRequestException(
          'The work is recorded as costing nothing, so there is nothing to recover. Enter what it cost first.');
      }
      if (!w.customer_id) {
        throw new ConflictException(
          `The cost is recovered from the person the order was given to, and ${w.recipient_name} is not linked to a `
          + 'record on the customer register. A debt with nobody on it cannot be sent, receipted or chased. Link the '
          + 'recipient to a customer record on the order first.');
      }
      const [fee] = (await c.query(
        `SELECT id, gst_treatment FROM property.fee WHERE fee_code = 'ORD_WORK_RECOVERY' AND is_active`)).rows;
      if (!fee) {
        throw new ConflictException(
          'The fee "Recovery of the cost of work carried out by the council" is not set up in Fees and Charges, so '
          + 'there is nothing for the charge to post against.');
      }
      const [fy] = (await c.query(
        `SELECT id FROM property.financial_year WHERE is_current LIMIT 1`)).rows;
      const cost = Number(w.cost);
      const charge = await this.fees.raiseFeeOn(c, userId, {
        feeId: fee.id,
        customerId: w.customer_id,
        moduleCode: 'orders',
        sourceRecordId: w.id,
        regarding: `${w.order_number} · recovery of the cost of work carried out by the council`,
      }, fy?.id || null, {
        feeId: fee.id, name: 'Recovery of the cost of work carried out by the council',
        feeKind: 'flat', unitLabel: null, unitAmount: cost, quantity: 1,
        total: cost, gstAmount: 0, netAmount: cost, isBond: false,
      } as any);
      await c.query(`UPDATE property.order_work SET fee_charge_id = $2, updated_at = now() WHERE id = $1`,
        [w.id, charge.id]);
      await this.event(c, w.order_id, 'charged',
        `The cost of the work, $${cost.toFixed(2)}, was raised as charge ${charge.chargeNumber} against `
        + `${w.recipient_name}.`, userId, officerName);
      return { ok: true, chargeId: charge.id, chargeNumber: charge.chargeNumber, amount: cost };
    });
  }

  // ===========================================================================
  // THE APPEAL, AND THE FOLLOW-UP PENALTY NOTICE
  // ===========================================================================
  /**
   * Record an appeal to the Land and Environment Court, and what came of it.
   *
   * Recorded, never decided here. An appeal against an order is heard in Class
   * 1 of the Court's jurisdiction and nothing about it happens in this product;
   * what the council needs is to know the order is under appeal and what the
   * Court did with it, because an order set aside stops being an order.
   */
  async recordAppeal(council: string, userId: string | null, officerName: string | null, id: string, dto: any) {
    const outcome = this.trim(dto.outcome);
    if (outcome && !['upheld', 'set_aside', 'varied', 'withdrawn'].includes(outcome)) {
      throw new BadRequestException('The outcome of an appeal is upheld, set aside, varied or withdrawn.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [o] = (await c.query(
        `SELECT order_number, stage FROM property.regulatory_order WHERE id = $1 FOR UPDATE`, [id])).rows;
      if (!o) throw new NotFoundException('That order is not in this council’s register.');
      /* THERE HAS TO HAVE BEEN AN ORDER. A proposal, a withdrawn notice and a
         matter the council decided not to proceed with have all produced
         nothing for anybody to appeal against, and recording an appeal on one
         of them would put a court case on a file that has no order in it. */
      if (['intention', 'withdrawn', 'not_given'].includes(o.stage)) {
        throw new ConflictException(
          o.stage === 'intention'
            ? `${o.order_number} has not been given, so there is nothing to appeal against yet. What the recipient has `
              + 'at this stage is the right to make representations.'
            : `No order was ever given on ${o.order_number} (it is recorded as "${o.stage}"), so there is nothing to `
              + 'appeal against. What the recipient had at that stage was the right to make representations.');
      }
      await c.query(
        `UPDATE property.regulatory_order
            SET appeal_lodged_at = COALESCE($2::date, appeal_lodged_at, current_date),
                appeal_outcome = COALESCE($3, appeal_outcome),
                appeal_detail = COALESCE($4, appeal_detail),
                stage = CASE WHEN $3 = 'set_aside' THEN 'set_aside' ELSE stage END,
                updated_at = now()
          WHERE id = $1`, [id, this.trim(dto.lodgedAt), outcome, this.trim(dto.detail)]);
      await this.event(c, id, 'appeal',
        outcome
          ? `Appeal ${outcome.replace('_', ' ')}.${this.trim(dto.detail) ? ` ${this.trim(dto.detail)}` : ''}`
          : 'An appeal was lodged in the Land and Environment Court against this order.',
        userId, officerName);
      return { ok: true, stage: outcome === 'set_aside' ? 'set_aside' : o.stage };
    });
  }

  /**
   * Link the penalty notice that followed a failure to comply.
   *
   * THE NOTICE IS NOT ISSUED FROM HERE, deliberately. A penalty notice carries
   * an offence from the catalogue, an amount set by regulation for the financial
   * year of the offence, and a service date that starts a statutory clock; all
   * of that lives in Penalty Notices and issuing one from this module would be
   * a second path to the same instrument, which is how two modules come to
   * disagree about what was served. So the notice is issued there and recorded
   * here by its own number.
   */
  async linkInfringement(council: string, userId: string | null, officerName: string | null, id: string, dto: any) {
    const ref = this.trim(dto.noticeNumber);
    if (!ref) throw new BadRequestException('Give the number of the penalty notice, as it was issued in Penalty Notices.');
    return this.tenant.withUser(council, userId, async (c) => {
      const [o] = (await c.query(
        `SELECT order_number, stage, infringement_id FROM property.regulatory_order WHERE id = $1 FOR UPDATE`,
        [id])).rows;
      if (!o) throw new NotFoundException('That order is not in this council’s register.');
      if (o.stage !== 'given') {
        throw new ConflictException(
          `${o.order_number} has not been given, so there is no failure to comply for a penalty notice to be about.`);
      }
      if (o.infringement_id) {
        throw new ConflictException(
          'A penalty notice is already recorded against this order. One failure to comply is one offence, and a second '
          + 'notice for it would be a second notice for the same thing.');
      }
      const [n] = (await c.query(
        `SELECT id, notice_number FROM property.infringement WHERE upper(notice_number) = upper($1)`, [ref])).rows;
      if (!n) {
        throw new NotFoundException(
          `No penalty notice numbered ${ref} is in the register. Issue it in Penalty Notices first: the amount comes `
          + 'from the offence catalogue for the financial year of the offence, and it is not a figure to be typed here.');
      }
      const [taken] = (await c.query(
        `SELECT order_number FROM property.regulatory_order WHERE infringement_id = $1 AND id <> $2`, [n.id, id])).rows;
      if (taken) {
        throw new ConflictException(`${n.notice_number} is already recorded against order ${taken.order_number}.`);
      }
      await c.query(`UPDATE property.regulatory_order SET infringement_id = $2, updated_at = now() WHERE id = $1`,
        [id, n.id]);
      await this.event(c, id, 'penalty',
        `Penalty notice ${n.notice_number} was issued for the failure to comply with this order. `
        + 'iConciergeCRM does not transmit anything to Revenue NSW; the notice is enforced from Penalty Notices.',
        userId, officerName);
      return { ok: true, noticeNumber: n.notice_number };
    });
  }

  // ===========================================================================
  // THE WORKLIST AND THE DASHBOARD
  // ===========================================================================
  /**
   * What needs doing, in the order a council loses matters.
   *
   * Every row here is a matter that will quietly go wrong if nobody looks at
   * it: a representations period that has closed with no decision on it, an
   * order whose compliance date has passed, an inspection that was booked, and
   * work the council paid for and never billed anybody for. That last one is
   * the one councils actually lose money on.
   */
  async worklist(council: string) {
    const [s] = await this.tenant.query<any>(council,
      `SELECT followup_lead_days AS lead FROM property.order_settings WHERE id = 1`);
    const lead = Number(s?.lead ?? 7);
    const [periodClosed, dueSoon, overdue, inspectionsDue, unbilled, unconsidered] = await Promise.all([
      this.tenant.query(council,
        `SELECT o.id, o.order_number AS "orderNumber", o.recipient_name AS "recipientName",
                o.location_text AS "locationText", o.representations_close_on AS "closedOn",
                t.name AS "orderTypeName"
           FROM property.regulatory_order o JOIN property.order_type t ON t.id = o.order_type_id
          WHERE o.stage = 'intention' AND o.representations_close_on IS NOT NULL
            AND o.representations_close_on < current_date
          ORDER BY o.representations_close_on LIMIT 200`),
      this.tenant.query(council,
        `SELECT o.id, o.order_number AS "orderNumber", o.recipient_name AS "recipientName",
                o.location_text AS "locationText",
                COALESCE(o.extended_to, o.comply_by) AS "complyBy", t.name AS "orderTypeName"
           FROM property.regulatory_order o JOIN property.order_type t ON t.id = o.order_type_id
          WHERE o.stage = 'given' AND COALESCE(o.compliance, 'pending') <> 'complied'
            AND COALESCE(o.extended_to, o.comply_by) BETWEEN current_date AND current_date + $1::int
          ORDER BY 5 LIMIT 200`, [lead]),
      this.tenant.query(council,
        `SELECT o.id, o.order_number AS "orderNumber", o.recipient_name AS "recipientName",
                o.location_text AS "locationText", o.compliance,
                COALESCE(o.extended_to, o.comply_by) AS "complyBy",
                current_date - COALESCE(o.extended_to, o.comply_by) AS "daysOverdue",
                t.name AS "orderTypeName"
           FROM property.regulatory_order o JOIN property.order_type t ON t.id = o.order_type_id
          WHERE o.stage = 'given' AND COALESCE(o.compliance, 'pending') <> 'complied'
            AND COALESCE(o.extended_to, o.comply_by) < current_date
          ORDER BY 6 LIMIT 200`),
      this.tenant.query(council,
        `SELECT DISTINCT ON (o.id) o.id, o.order_number AS "orderNumber", o.recipient_name AS "recipientName",
                i.next_inspection_on AS "nextInspectionOn", t.name AS "orderTypeName"
           FROM property.order_inspection i
           JOIN property.regulatory_order o ON o.id = i.order_id
           JOIN property.order_type t ON t.id = o.order_type_id
          WHERE i.next_inspection_on IS NOT NULL AND i.next_inspection_on <= current_date + $1::int
            AND o.stage = 'given' AND COALESCE(o.compliance, 'pending') <> 'complied'
          ORDER BY o.id, i.next_inspection_on LIMIT 200`, [lead]),
      this.tenant.query(council,
        `SELECT w.id AS "workId", o.id, o.order_number AS "orderNumber", o.recipient_name AS "recipientName",
                w.description, w.cost, w.carried_out_on AS "carriedOutOn"
           FROM property.order_work w JOIN property.regulatory_order o ON o.id = w.order_id
          WHERE w.fee_charge_id IS NULL AND w.cost > 0
          ORDER BY w.carried_out_on LIMIT 200`),
      this.tenant.query(council,
        `SELECT o.id, o.order_number AS "orderNumber", r.id AS "representationId",
                r.made_by_name AS "madeByName", r.made_at AS "madeAt", r.is_late AS "isLate"
           FROM property.order_representation r
           JOIN property.regulatory_order o ON o.id = r.order_id
          WHERE r.considered_at IS NULL AND o.stage = 'intention'
          ORDER BY r.made_at LIMIT 200`),
    ]);
    return { leadDays: lead, periodClosed, dueSoon, overdue, inspectionsDue, unbilled, unconsidered };
  }

  async summary(council: string) {
    const [counts] = await this.tenant.query<any>(council,
      /* Every column qualified. Nothing is joined here, but the habit is what
         stopped the companion animals dashboard from shipping broken. */
      `SELECT count(*) FILTER (WHERE o.stage = 'intention')::int AS "proposed",
              count(*) FILTER (WHERE o.stage = 'intention' AND o.intention_served_at IS NOT NULL
                               AND o.representations_close_on >= current_date)::int AS "periodOpen",
              count(*) FILTER (WHERE o.stage = 'given')::int AS "given",
              count(*) FILTER (WHERE o.stage = 'given' AND COALESCE(o.compliance,'pending') <> 'complied'
                               AND COALESCE(o.extended_to, o.comply_by) < current_date)::int AS "overdue",
              count(*) FILTER (WHERE o.stage = 'given' AND o.compliance = 'complied')::int AS "complied",
              count(*) FILTER (WHERE o.stage = 'not_given')::int AS "notGiven",
              count(*) FILTER (WHERE o.stage = 'withdrawn')::int AS "withdrawn",
              count(*) FILTER (WHERE o.stage = 'revoked')::int AS "revoked",
              count(*) FILTER (WHERE o.stage = 'set_aside')::int AS "setAside",
              count(*) FILTER (WHERE o.is_emergency)::int AS "emergency",
              count(*) FILTER (WHERE o.appeal_lodged_at IS NOT NULL AND o.appeal_outcome IS NULL)::int AS "underAppeal"
         FROM property.regulatory_order o`);
    const [cat] = await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE t.is_active)::int AS "types",
              count(*) FILTER (WHERE t.is_active AND t.confirmed_at IS NOT NULL)::int AS "typesConfirmed",
              count(*) FILTER (WHERE t.is_active AND t.confirmed_at IS NULL)::int AS "typesUnconfirmed"
         FROM property.order_type t`);
    const [money] = await this.tenant.query<any>(council,
      `SELECT COALESCE(sum(w.cost), 0) AS "workCost",
              COALESCE(sum(COALESCE(fc.balance, 0)) FILTER (WHERE fc.status IN ('outstanding','part_paid')), 0)
                AS outstanding,
              count(*) FILTER (WHERE w.fee_charge_id IS NULL AND w.cost > 0)::int AS "unbilled"
         FROM property.order_work w
         LEFT JOIN property.fee_charge fc ON fc.id = w.fee_charge_id`);
    const [reps] = await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE r.considered_at IS NULL)::int AS "unconsidered",
              count(*) FILTER (WHERE r.is_late)::int AS "late"
         FROM property.order_representation r`);
    return { ...counts, ...cat, ...money, ...reps };
  }

  /** The orders against one property, for the property file's own panel. */
  async forProperty(council: string, propertyId: string) {
    return this.tenant.query(council,
      `SELECT o.id, o.order_number AS "orderNumber", o.stage, o.compliance,
              o.recipient_name AS "recipientName", o.given_at AS "givenAt",
              COALESCE(o.extended_to, o.comply_by) AS "complyBy", t.name AS "orderTypeName"
         FROM property.regulatory_order o JOIN property.order_type t ON t.id = o.order_type_id
        WHERE o.property_id = $1
        ORDER BY COALESCE(o.given_at, o.intention_served_at, o.created_at) DESC`, [propertyId]);
  }
}
