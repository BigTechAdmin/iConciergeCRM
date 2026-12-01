import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { FeesService } from '../fees/fees.service';

/* =============================================================================
 * SWIMMING POOL BARRIERS.
 *
 * ---- THE FIVE RULES WORTH READING BEFORE CHANGING ANYTHING ----------------
 *
 *   THE COUNCIL DID NOT WRITE THE CERTIFICATE, OR NOT ALWAYS. An inspection and
 *   its certificate can come from a private certifier, and from the moment the
 *   certifier forwards the notice the council's register has to carry it. So
 *   every inspection records WHO inspected and under what accreditation, as a
 *   snapshot that is never refreshed, because "who said this pool was safe" is
 *   the first question asked after a drowning and the answer has to be the
 *   accreditation that was in force on the day.
 *
 *   A CERTIFICATE ONLY FOLLOWS A COMPLIANT INSPECTION, and that is a database
 *   constraint rather than a screen asking nicely. A certificate on a pool a
 *   child can get into is the worst single record this product could hold.
 *
 *   A CERTIFICATE HAS A TERM, unlike a food premises rating, so the expiry is a
 *   real date and the whole register turns on it. A pool with a current
 *   certificate is a pool the council does not visit; the day it runs out is the
 *   day the pool is due again. That is why `pool_next_due()` counts from the
 *   certificate and not from the inspection.
 *
 *   AN EXEMPTION IS A DECISION WITH ITS OWN PERMISSION AND ITS OWN REVIEW DATE.
 *   It says a pool may lawfully stay as it is. It is the record that gets looked
 *   at after an incident, its grounds are kept in the words they were written
 *   in, and an exempt pool stays on the register with a review date rather than
 *   dropping off it.
 *
 *   NO FIGURE IN HERE IS THIS PRODUCT'S. The term of a certificate, the cycle,
 *   the days an owner gets, the fee and the grace a purchaser gets are all
 *   settings, because the five published council programmes this module was
 *   built against disagree with each other about almost every one of them. See
 *   the header of migration 0322.
 * ===========================================================================*/

/** The reasons a pool gets looked at. The reason matters: a pre-sale inspection
 *  is one somebody asked and paid for and has its own turnaround, and a
 *  complaint inspection has its own clock. */
const REASONS: ReadonlyArray<string> =
  ['program', 'pre_sale', 'pre_lease', 'complaint', 're_inspection', 'request', 'follow_up'];
const OUTCOMES: ReadonlyArray<string> = ['complied', 'not_complied', 'could_not_inspect'];
const KINDS: ReadonlyArray<string> =
  ['in_ground', 'above_ground', 'indoor', 'spa_pool', 'swim_spa', 'portable', 'other'];
const STATUSES: ReadonlyArray<string> =
  ['active', 'filled_in', 'removed', 'not_a_pool', 'demolished'];

@Injectable()
export class PoolsService {
  constructor(private readonly tenant: TenantService, private readonly fees: FeesService) {}

  private trim(v: any): string | null {
    const t = String(v ?? '').trim();
    return t ? t : null;
  }

  private async event(c: any, poolId: string, kind: string, detail: string | null,
                      userId: string | null, officerName: string | null) {
    await c.query(
      `INSERT INTO property.pool_event (pool_id, kind, detail, officer_id, officer_name)
       VALUES ($1,$2,$3,$4,$5)`, [poolId, kind, detail, userId, officerName]);
  }

  /** Recompute when a pool is next due. The rule is
   *  `property.pool_next_due()` in migration 0322, with its reasoning beside
   *  it; it is in the database because one of its four callers is a set-based
   *  update over every pool in a class. */
  private async reschedule(c: any, poolId: string) {
    await c.query(
      `UPDATE property.pool SET next_due_on = property.pool_next_due(id), updated_at = now()
        WHERE id = $1`, [poolId]);
  }

  // ===========================================================================
  // SETTINGS
  // ===========================================================================
  async settings(council: string) {
    const [row] = await this.tenant.query<any>(council,
      `SELECT certificate_months AS "certificateMonths",
              occupation_certificate_months AS "occupationCertificateMonths",
              default_inspection_months AS "defaultInspectionMonths",
              rectify_days AS "rectifyDays", new_owner_days AS "newOwnerDays",
              pre_sale_business_days AS "preSaleBusinessDays", complaint_days AS "complaintDays",
              statement_months AS "statementMonths",
              annual_window_days AS "annualWindowDays",
              supplementary_window_days AS "supplementaryWindowDays",
              reminder_lead_days AS "reminderLeadDays",
              overdue_escalate_days AS "overdueEscalateDays",
              refuse_self_signed AS "refuseSelfSigned",
              portal_pools AS "portalPools", portal_fire_safety AS "portalFireSafety",
              portal_lodgement AS "portalLodgement",
              certificate_wording AS "certificateWording", overdue_wording AS "overdueWording"
         FROM property.pool_fire_settings WHERE id = 1`);
    return row || {};
  }

  /**
   * Save the settings.
   *
   * One parameter per field plus a touch flag, `UPDATE … RETURNING`, and `$1`
   * in the WHERE rather than a literal. All three are scars: an unconditional
   * assignment cleared a field nobody was editing, a read-back through a second
   * connection answered from before the transaction committed, and an unused
   * bind parameter is a statement Postgres cannot prepare at all.
   *
   * THE WINDOW IS CHECKED AGAINST THE CYCLE HERE rather than being left to the
   * constraint, because a constraint answers with its own name. An assessment
   * window longer than the statement cycle would accept an assessment carried
   * out before the previous statement, which is a statement about last year's
   * building.
   */
  async saveSettings(council: string, userId: string | null, dto: any) {
    const num = (v: any) => (v === undefined || v === null || v === '' ? null : Number(v));
    const [cur] = await this.tenant.query<any>(council,
      `SELECT statement_months AS months, annual_window_days AS window
         FROM property.pool_fire_settings WHERE id = 1`);
    const months = num(dto.statementMonths) ?? Number(cur?.months ?? 12);
    const window = num(dto.annualWindowDays) ?? Number(cur?.window ?? 90);
    if (window >= months * 31) {
      throw new BadRequestException(
        `A statement is due every ${months} month${months === 1 ? '' : 's'} and you are allowing an assessment up to `
        + `${window} days before it. That window is longer than the cycle, so a statement could be given on the `
        + 'strength of an assessment carried out before the previous one, which is a statement about last year’s '
        + 'building. Shorten the window, or lengthen the cycle.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [row] = (await c.query(
        `UPDATE property.pool_fire_settings SET
           certificate_months = CASE WHEN $2::boolean THEN $3::int ELSE certificate_months END,
           occupation_certificate_months = CASE WHEN $4::boolean THEN $5::int ELSE occupation_certificate_months END,
           default_inspection_months = CASE WHEN $6::boolean THEN $7::int ELSE default_inspection_months END,
           rectify_days = CASE WHEN $8::boolean THEN $9::int ELSE rectify_days END,
           new_owner_days = CASE WHEN $10::boolean THEN $11::int ELSE new_owner_days END,
           pre_sale_business_days = CASE WHEN $12::boolean THEN $13::int ELSE pre_sale_business_days END,
           complaint_days = CASE WHEN $14::boolean THEN $15::int ELSE complaint_days END,
           statement_months = $16::int,
           annual_window_days = $17::int,
           supplementary_window_days = CASE WHEN $18::boolean THEN $19::int ELSE supplementary_window_days END,
           reminder_lead_days = CASE WHEN $20::boolean THEN $21::int ELSE reminder_lead_days END,
           overdue_escalate_days = CASE WHEN $22::boolean THEN $23::int ELSE overdue_escalate_days END,
           refuse_self_signed = CASE WHEN $24::boolean THEN $25::boolean ELSE refuse_self_signed END,
           portal_pools = CASE WHEN $26::boolean THEN $27::boolean ELSE portal_pools END,
           portal_fire_safety = CASE WHEN $28::boolean THEN $29::boolean ELSE portal_fire_safety END,
           portal_lodgement = CASE WHEN $30::boolean THEN $31::boolean ELSE portal_lodgement END,
           certificate_wording = CASE WHEN $32::boolean THEN $33::text ELSE certificate_wording END,
           overdue_wording = CASE WHEN $34::boolean THEN $35::text ELSE overdue_wording END,
           updated_at = now()
         WHERE id = $1
         RETURNING certificate_months AS "certificateMonths",
                   occupation_certificate_months AS "occupationCertificateMonths",
                   default_inspection_months AS "defaultInspectionMonths",
                   rectify_days AS "rectifyDays", new_owner_days AS "newOwnerDays",
                   pre_sale_business_days AS "preSaleBusinessDays", complaint_days AS "complaintDays",
                   statement_months AS "statementMonths", annual_window_days AS "annualWindowDays",
                   supplementary_window_days AS "supplementaryWindowDays",
                   reminder_lead_days AS "reminderLeadDays",
                   overdue_escalate_days AS "overdueEscalateDays",
                   refuse_self_signed AS "refuseSelfSigned",
                   portal_pools AS "portalPools", portal_fire_safety AS "portalFireSafety",
                   portal_lodgement AS "portalLodgement",
                   certificate_wording AS "certificateWording", overdue_wording AS "overdueWording"`,
        [1,
         dto.certificateMonths !== undefined, num(dto.certificateMonths),
         dto.occupationCertificateMonths !== undefined, num(dto.occupationCertificateMonths),
         dto.defaultInspectionMonths !== undefined, num(dto.defaultInspectionMonths),
         dto.rectifyDays !== undefined, num(dto.rectifyDays),
         dto.newOwnerDays !== undefined, num(dto.newOwnerDays),
         dto.preSaleBusinessDays !== undefined, num(dto.preSaleBusinessDays),
         dto.complaintDays !== undefined, num(dto.complaintDays),
         months, window,
         dto.supplementaryWindowDays !== undefined, num(dto.supplementaryWindowDays),
         dto.reminderLeadDays !== undefined, num(dto.reminderLeadDays),
         dto.overdueEscalateDays !== undefined, num(dto.overdueEscalateDays),
         dto.refuseSelfSigned !== undefined, dto.refuseSelfSigned === true || dto.refuseSelfSigned === 'true',
         dto.portalPools !== undefined, dto.portalPools === true || dto.portalPools === 'true',
         dto.portalFireSafety !== undefined, dto.portalFireSafety === true || dto.portalFireSafety === 'true',
         dto.portalLodgement !== undefined, dto.portalLodgement === true || dto.portalLodgement === 'true',
         dto.certificateWording !== undefined, this.trim(dto.certificateWording),
         dto.overdueWording !== undefined, this.trim(dto.overdueWording)])).rows;
      return row;
    });
  }

  // ===========================================================================
  // THE CLASSES, AND THE ONE TICK THAT MAKES ONE THE ACT'S
  // ===========================================================================
  async classes(council: string, q: any = {}) {
    return this.tenant.query(council,
      `SELECT c.id, c.code, c.name, c.inspection_months AS "inspectionMonths",
              c.is_mandatory AS "isMandatory", c.statutory_basis AS "statutoryBasis",
              c.guidance, c.confirmed_at AS "confirmedAt", c.confirmed_by_name AS "confirmedBy",
              c.is_active AS "isActive", c.seq,
              (SELECT count(*)::int FROM property.pool p
                WHERE p.pool_class_id = c.id AND p.status = 'active') AS "poolCount"
         FROM property.pool_class c
        ${q.active === 'all' ? '' : 'WHERE c.is_active'}
        ORDER BY c.seq, c.name`);
  }

  /**
   * Create or correct a class.
   *
   * `is_mandatory` CANNOT BE SET HERE, and that is the whole shape of this
   * method. A class is one the Act requires only once somebody at the council
   * has read the council's own adopted programme and confirmed the row, which is
   * `confirmClass` below. And correcting the basis CLEARS the confirmation,
   * because what was confirmed was the old citation. Same decision as the order
   * catalogue in 0320.
   *
   * CHANGING THE MONTHS RESCHEDULES EVERY POOL IN THE CLASS, and says how many.
   * A council that lengthens a cycle from three years to five has just made
   * part of its programme not due, and it should find that out from the save
   * rather than from the worklist going quiet.
   */
  async saveClass(council: string, userId: string | null, officerName: string | null, dto: any) {
    const name = this.trim(dto.name);
    if (!dto.id && !name) throw new BadRequestException('Give the class a name.');
    const months = dto.inspectionMonths === undefined ? undefined
      : (dto.inspectionMonths === null || dto.inspectionMonths === '' ? null : Number(dto.inspectionMonths));
    if (months !== undefined && months !== null && !(months >= 1 && months <= 240)) {
      throw new BadRequestException(
        'The months between programme inspections is between 1 and 240, or left blank for a class the council '
        + 'inspects on request or on complaint rather than on a cycle.');
    }
    if (dto.isMandatory !== undefined) {
      throw new BadRequestException(
        'A class is not marked as one the Act requires by editing it. Enter the provision your council’s adopted '
        + 'programme relies on, then CONFIRM the class: the confirmation is what records that a person at the council '
        + 'read the programme and said this row matches it, and the annual report figures are counted off confirmed '
        + 'classes alone.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      let id = dto.id as string | undefined;
      let clearedConfirmation = false;
      if (!id) {
        const code = (this.trim(dto.code) || name!).toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 40);
        const [dup] = (await c.query(`SELECT name FROM property.pool_class WHERE code = $1`, [code])).rows;
        if (dup) throw new ConflictException(`"${dup.name}" already uses the code ${code}. Give this one a code of its own.`);
        const [row] = (await c.query(
          `INSERT INTO property.pool_class (code, name, inspection_months, statutory_basis, guidance, seq)
           VALUES ($1,$2,$3,$4,$5, COALESCE((SELECT max(seq) + 10 FROM property.pool_class), 10))
           RETURNING id`,
          [code, name, months ?? null, this.trim(dto.statutoryBasis), this.trim(dto.guidance)])).rows;
        id = row.id;
      } else {
        const [before] = (await c.query(
          `SELECT statutory_basis, confirmed_at FROM property.pool_class WHERE id = $1 FOR UPDATE`, [id])).rows;
        if (!before) throw new NotFoundException('That class is not in this council’s programme.');
        const newBasis = dto.statutoryBasis !== undefined ? this.trim(dto.statutoryBasis) : undefined;
        clearedConfirmation = !!before.confirmed_at && newBasis !== undefined
          && String(newBasis ?? '') !== String(before.statutory_basis ?? '');
        await c.query(
          `UPDATE property.pool_class SET
             name = COALESCE($2, name),
             inspection_months = CASE WHEN $3::boolean THEN $4::int ELSE inspection_months END,
             statutory_basis = CASE WHEN $5::boolean THEN $6::text ELSE statutory_basis END,
             guidance = CASE WHEN $7::boolean THEN $8::text ELSE guidance END,
             is_active = COALESCE($9, is_active),
             /* THE CONFIRMATION FALLS WITH THE CITATION. What was confirmed was
                the old provision, and a class that kept its tick through a
                change of basis would be a class nobody had checked wearing a
                tick that says somebody did. */
             confirmed_at = CASE WHEN $10::boolean THEN NULL ELSE confirmed_at END,
             confirmed_by = CASE WHEN $10::boolean THEN NULL ELSE confirmed_by END,
             confirmed_by_name = CASE WHEN $10::boolean THEN NULL ELSE confirmed_by_name END,
             is_mandatory = CASE WHEN $10::boolean THEN false ELSE is_mandatory END,
             updated_at = now()
           WHERE id = $1`,
          [id, name, months !== undefined, months ?? null,
           newBasis !== undefined, newBasis ?? null,
           dto.guidance !== undefined, this.trim(dto.guidance),
           dto.isActive === undefined ? null : (dto.isActive === true || dto.isActive === 'true'),
           clearedConfirmation]);
      }
      let rescheduled = 0;
      if (months !== undefined) {
        const [{ n }] = (await c.query(
          `WITH touched AS (
             UPDATE property.pool p
                SET next_due_on = property.pool_next_due(p.id), updated_at = now()
              WHERE p.pool_class_id = $1 AND p.inspection_months_override IS NULL
                AND p.status = 'active'
              RETURNING 1)
           SELECT count(*)::int AS n FROM touched`, [id])).rows;
        rescheduled = Number(n);
      }
      return {
        ok: true, id, rescheduled, confirmationCleared: clearedConfirmation,
        note: (clearedConfirmation
          ? 'Saved, AND THE CONFIRMATION HAS BEEN CLEARED, because what was confirmed was the old provision. '
            + 'Somebody has to read the programme against the new one and confirm the class again. '
          : 'Saved. ')
          + (rescheduled
            ? `${rescheduled} pool${rescheduled === 1 ? '' : 's'} in this class ${rescheduled === 1 ? 'was' : 'were'} `
              + 'rescheduled from the new frequency. Any pool with a frequency of its own was left alone.'
            : ''),
      };
    });
  }

  /**
   * Confirm a class against the council's own adopted programme.
   *
   * A CLASS CANNOT BE CONFIRMED WITHOUT A PROVISION ON IT, for the reason the
   * order catalogue cannot: there is nothing to confirm. And what the
   * confirmation GATES is deliberately narrow. It does not stop the class being
   * used, because a programme that produced no work until somebody ticked a box
   * would be the silent failure this product has already been bitten by. It
   * gates the ASSERTION: the annual report figures under s 428 of the Local
   * Government Act are counted off confirmed classes alone, because a council
   * whose statutory annual report says it inspected 140 premises with more than
   * two dwellings needs that 140 counted off a class somebody checked.
   */
  async confirmClass(council: string, userId: string | null, officerName: string | null, id: string) {
    if (!officerName) {
      throw new BadRequestException('A confirmation records who made it, so your account needs a name on it.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [row] = (await c.query(
        `SELECT id, name, statutory_basis, confirmed_at FROM property.pool_class
          WHERE id = $1 FOR UPDATE`, [id])).rows;
      if (!row) throw new NotFoundException('That class is not in this council’s programme.');
      if (!this.trim(row.statutory_basis)) {
        throw new ConflictException(
          `"${row.name}" has no provision on it, so there is nothing to confirm. Enter the provision your council’s `
          + 'adopted programme relies on for this class, as the Act is in force, and then confirm it. This product '
          + 'does not assert what a council’s programme requires.');
      }
      if (row.confirmed_at) throw new ConflictException(`"${row.name}" has already been confirmed.`);
      await c.query(
        `UPDATE property.pool_class
            SET confirmed_at = now(), confirmed_by = $2, confirmed_by_name = $3,
                is_mandatory = true, updated_at = now()
          WHERE id = $1`, [id, userId, officerName]);
      return {
        ok: true, confirmedBy: officerName,
        note: `"${row.name}" is confirmed against ${row.statutory_basis}. It now counts as a class the Act requires, `
          + 'and its inspections are included in the annual report figures. Correcting the provision later clears '
          + 'this confirmation.',
      };
    });
  }

  // ===========================================================================
  // THE REGISTER
  // ===========================================================================
  async list(council: string, q: any = {}) {
    const where: string[] = []; const params: any[] = [];
    if (q.status) { params.push(q.status); where.push(`p.status = $${params.length}`); }
    else where.push(`p.status = 'active'`);
    if (q.poolKind) { params.push(q.poolKind); where.push(`p.pool_kind = $${params.length}`); }
    if (q.classId) { params.push(q.classId); where.push(`p.pool_class_id = $${params.length}`); }
    if (q.customerId) { params.push(q.customerId); where.push(`p.customer_id = $${params.length}`); }
    if (q.propertyId) { params.push(q.propertyId); where.push(`p.property_id = $${params.length}`); }
    if (q.due === 'true') where.push(`p.next_due_on IS NOT NULL AND p.next_due_on < current_date`);
    if (q.uncertified === 'true') where.push(`live.id IS NULL`);
    if (q.exempt === 'true') where.push(`p.exempt_at IS NOT NULL`);
    if (q.unregistered === 'true') where.push(`COALESCE(btrim(p.state_register_ref), '') = ''`);
    if (this.trim(q.search)) {
      params.push(`%${this.trim(q.search)}%`);
      where.push(`(p.pool_number ILIKE $${params.length} OR p.address_text ILIKE $${params.length}
                   OR p.owner_name ILIKE $${params.length} OR p.state_register_ref ILIKE $${params.length}
                   OR prop.formatted_address ILIKE $${params.length})`);
    }
    return this.tenant.query(council,
      `SELECT p.id, p.pool_number AS "poolNumber", p.pool_kind AS "poolKind", p.status,
              p.address_text AS "addressText", prop.formatted_address AS "propertyAddress",
              p.owner_name AS "ownerName", p.state_register_ref AS "stateRegisterRef",
              p.next_due_on AS "nextDueOn", p.exempt_at AS "exemptAt",
              p.exemption_review_on AS "exemptionReviewOn",
              c.name AS "className", c.is_mandatory AS "classMandatory",
              COALESCE(p.inspection_months_override, c.inspection_months) AS "inspectionMonths",
              live.certificate_number AS "certificateNumber",
              live.certificate_expires_on AS "certificateExpiresOn",
              (live.id IS NOT NULL AND live.certificate_expires_on >= current_date) AS "certificateCurrent",
              /* WHAT THE OLD SYSTEM SAID, carried through as its own fields and
                 never folded in with the real ones. A council on its first
                 fortnight needs the date; nobody should ever be able to read it
                 off a screen as a certificate the council holds. */
              p.legacy_certificate_expires_on AS "legacyCertificateExpiresOn",
              p.legacy_last_inspected_on AS "legacyLastInspectedOn",
              (SELECT max(i.inspected_on) FROM property.pool_inspection i WHERE i.pool_id = p.id) AS "lastInspectedOn",
              (SELECT count(*)::int FROM property.pool_inspection i WHERE i.pool_id = p.id) AS "inspections",
              (SELECT count(*)::int FROM property.pool_inspection i
                 JOIN property.pool_defect d ON d.inspection_id = i.id
                WHERE i.pool_id = p.id AND d.rectified_on IS NULL) AS "openDefects"
         FROM property.pool p
         LEFT JOIN property.pool_class c ON c.id = p.pool_class_id
         LEFT JOIN property.property prop ON prop.id = p.property_id
         LEFT JOIN property.pool_inspection live
                ON live.pool_id = p.id AND live.certificate_issued_at IS NOT NULL
                   AND live.certificate_superseded_at IS NULL
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY p.next_due_on NULLS LAST, p.pool_number
        LIMIT 1000`, params);
  }

  async get(council: string, id: string) {
    const [p] = await this.tenant.query<any>(council,
      `SELECT p.*, c.name AS class_name, c.inspection_months AS class_months,
              c.is_mandatory AS class_mandatory, c.statutory_basis AS class_basis,
              prop.formatted_address AS property_address, cu.full_name AS customer_name
         FROM property.pool p
         LEFT JOIN property.pool_class c ON c.id = p.pool_class_id
         LEFT JOIN property.property prop ON prop.id = p.property_id
         LEFT JOIN property.customer cu ON cu.id = p.customer_id
        WHERE p.id = $1`, [id]);
    if (!p) throw new NotFoundException('That pool is not on this council’s register.');
    const [inspections, events, settings] = await Promise.all([
      this.tenant.query(council,
        `SELECT i.id, i.inspection_number AS "inspectionNumber", i.reason, i.inspected_on AS "inspectedOn",
                i.issued_by AS "issuedBy", i.officer_name AS "officerName",
                i.certifier_name AS "certifierName", i.certifier_accreditation AS "certifierAccreditation",
                i.owner_name AS "ownerName", i.present_name AS "presentName",
                i.outcome, i.significant_risk AS "significantRisk",
                i.certificate_number AS "certificateNumber",
                i.certificate_issued_at AS "certificateIssuedAt",
                i.certificate_expires_on AS "certificateExpiresOn",
                i.certificate_superseded_at AS "certificateSupersededAt",
                i.certificate_void_reason AS "certificateVoidReason",
                i.notice_given_at AS "noticeGivenAt", i.notice_to_council_at AS "noticeToCouncilAt",
                i.rectify_by AS "rectifyBy", i.next_due_on AS "nextDueOn", i.detail,
                i.order_id AS "orderId", o.order_number AS "orderNumber", o.stage AS "orderStage",
                i.infringement_id AS "infringementId", inf.notice_number AS "noticeNumber",
                i.fee_charge_id AS "feeChargeId", fc.charge_number AS "chargeNumber",
                fc.balance AS "chargeBalance",
                (SELECT count(*)::int FROM property.pool_defect d WHERE d.inspection_id = i.id) AS "defectCount",
                (SELECT count(*)::int FROM property.pool_defect d
                  WHERE d.inspection_id = i.id AND d.rectified_on IS NULL) AS "openDefects"
           FROM property.pool_inspection i
           LEFT JOIN property.regulatory_order o ON o.id = i.order_id
           LEFT JOIN property.infringement inf ON inf.id = i.infringement_id
           LEFT JOIN property.fee_charge fc ON fc.id = i.fee_charge_id
          WHERE i.pool_id = $1 ORDER BY i.inspected_on DESC, i.created_at DESC`, [id]),
      this.tenant.query(council,
        `SELECT kind, detail, officer_name AS "officerName", created_at AS "at"
           FROM property.pool_event WHERE pool_id = $1 ORDER BY created_at`, [id]),
      this.settings(council),
    ]);
    const live = (inspections as any[]).find(
      (i) => i.certificateIssuedAt && !i.certificateSupersededAt) || null;
    const today = new Date().toISOString().slice(0, 10);
    return {
      id: p.id, poolNumber: p.pool_number, poolKind: p.pool_kind, status: p.status,
      propertyId: p.property_id, propertyAddress: p.property_address, addressText: p.address_text,
      customerId: p.customer_id, customerName: p.customer_name, ownerName: p.owner_name,
      stateRegisterRef: p.state_register_ref, registeredOn: p.registered_on,
      barrierDetail: p.barrier_detail,
      poolClassId: p.pool_class_id, className: p.class_name, classMonths: p.class_months,
      classMandatory: p.class_mandatory, classBasis: p.class_basis,
      inspectionMonthsOverride: p.inspection_months_override,
      nextDueOn: p.next_due_on, ceasedOn: p.ceased_on,
      legacyCertificateExpiresOn: p.legacy_certificate_expires_on,
      legacyLastInspectedOn: p.legacy_last_inspected_on,
      exemptAt: p.exempt_at, exemptBy: p.exempt_by_name, exemptionGrounds: p.exemption_grounds,
      exemptionReviewOn: p.exemption_review_on,
      notes: p.notes,
      certificate: live
        ? {
          number: live.certificateNumber, issuedAt: live.certificateIssuedAt,
          expiresOn: live.certificateExpiresOn, issuedBy: live.issuedBy,
          certifierName: live.certifierName,
          current: String(live.certificateExpiresOn).slice(0, 10) >= today,
        }
        : null,
      inspections, events, settings,
    };
  }

  /**
   * Add a pool to the register.
   *
   * THE REGISTRATION IS THE OWNER'S AND THIS IS NOT IT. The pool goes on the
   * COUNCIL'S register here, from whatever the owner told the council; the NSW
   * Swimming Pool Register is the state's and this product neither writes to it
   * nor reads it. A pool with no registration reference is still recorded,
   * because a pool the council has found and the owner has not registered is
   * precisely the pool the council needs on a list.
   */
  async create(council: string, userId: string | null, officerName: string | null, dto: any) {
    const kind = this.trim(dto.poolKind) || 'in_ground';
    if (!KINDS.includes(kind)) {
      throw new BadRequestException(
        'The kind of pool is in ground, above ground, indoor, a spa pool, a swim spa, portable, or something else.');
    }
    if (!dto.propertyId && !this.trim(dto.addressText)) {
      throw new BadRequestException(
        'Say where it is: choose a property, or type the address. A pool on a caravan park site or on land the '
        + 'council has not rated is still a pool, which is why the address can be typed, but a pool nobody can find '
        + 'is a pool nobody inspects.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      if (dto.poolClassId) {
        const [cls] = (await c.query(
          `SELECT id FROM property.pool_class WHERE id = $1`, [dto.poolClassId])).rows;
        if (!cls) throw new NotFoundException('That class is not in this council’s programme.');
      }
      const num = (await c.query(`SELECT meta.next_sequence_value('POOL_NUMBER') AS v`)).rows[0].v;
      const [ins] = (await c.query(
        `INSERT INTO property.pool
           (pool_number, property_id, address_text, customer_id, owner_name, state_register_ref,
            registered_on, pool_kind, barrier_detail, pool_class_id, status,
            inspection_months_override, notes, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'active',$11,$12,$13)
         RETURNING id`,
        [num, dto.propertyId || null, this.trim(dto.addressText), dto.customerId || null,
         this.trim(dto.ownerName), this.trim(dto.stateRegisterRef), this.trim(dto.registeredOn),
         kind, this.trim(dto.barrierDetail), dto.poolClassId || null,
         dto.inspectionMonthsOverride ? Number(dto.inspectionMonthsOverride) : null,
         this.trim(dto.notes), userId])).rows;
      const [row] = (await c.query(
        `UPDATE property.pool SET next_due_on = property.pool_next_due(id) WHERE id = $1
         RETURNING id, pool_number AS "poolNumber", next_due_on AS "nextDueOn"`, [ins.id])).rows;
      const [eff] = (await c.query(`SELECT property.pool_effective_months($1) AS m`, [row.id])).rows;
      await this.event(c, row.id, 'registered',
        `Pool added to the council’s register.`
        + (this.trim(dto.stateRegisterRef)
          ? ` The owner gave ${this.trim(dto.stateRegisterRef)} as its reference on the NSW Swimming Pool Register.`
          : ' NO STATE REGISTRATION REFERENCE was recorded. Registration is the owner’s duty, and a certificate of '
            + 'compliance cannot be issued until the pool is registered, so this is the first thing to chase.')
        + (eff?.m
          ? ` Programme inspections every ${eff.m} months.`
          : ' It is in a class with no cycle, so it will never become due and will never be overdue. The worklist '
            + 'reports it as one of those rather than hiding it.'),
        userId, officerName);
      return { ...row, inspectionMonths: eff?.m ?? null, registered: !!this.trim(dto.stateRegisterRef) };
    });
  }

  async update(council: string, userId: string | null, officerName: string | null, id: string, dto: any) {
    const status = this.trim(dto.status);
    if (status && !STATUSES.includes(status)) {
      throw new BadRequestException(
        'A pool is active, filled in, removed, found not to be a pool, or demolished with the building.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [p] = (await c.query(
        `SELECT id, pool_number, status, exempt_at FROM property.pool WHERE id = $1 FOR UPDATE`, [id])).rows;
      if (!p) throw new NotFoundException('That pool is not on this council’s register.');
      const ceasing = !!status && status !== 'active' && p.status === 'active';
      if (ceasing && !this.trim(dto.ceasedOn)) {
        throw new BadRequestException(
          'Give the date it stopped being a pool. The whole file is disposed of seven years after that date, so a '
          + 'pool taken off the register with no date is a file with no retention clock on it. Unlike a food '
          + 'premises, a pool genuinely ends: it is filled in, it is removed, or it was never a pool within the '
          + 'meaning of the Act.');
      }
      const reviving = status === 'active' && p.status !== 'active';
      const override = dto.inspectionMonthsOverride === undefined ? undefined
        : (dto.inspectionMonthsOverride === null || dto.inspectionMonthsOverride === ''
            ? null : Number(dto.inspectionMonthsOverride));
      await c.query(
        `UPDATE property.pool SET
           property_id = CASE WHEN $2::boolean THEN $3::uuid ELSE property_id END,
           address_text = CASE WHEN $4::boolean THEN $5::text ELSE address_text END,
           customer_id = CASE WHEN $6::boolean THEN $7::uuid ELSE customer_id END,
           owner_name = CASE WHEN $8::boolean THEN $9::text ELSE owner_name END,
           state_register_ref = CASE WHEN $10::boolean THEN $11::text ELSE state_register_ref END,
           registered_on = CASE WHEN $12::boolean THEN $13::date ELSE registered_on END,
           pool_kind = COALESCE($14, pool_kind),
           barrier_detail = CASE WHEN $15::boolean THEN $16::text ELSE barrier_detail END,
           pool_class_id = CASE WHEN $17::boolean THEN $18::uuid ELSE pool_class_id END,
           status = COALESCE($19, status),
           ceased_on = CASE WHEN $20::boolean THEN $21::date WHEN $22::boolean THEN NULL ELSE ceased_on END,
           inspection_months_override = CASE WHEN $23::boolean THEN $24::int ELSE inspection_months_override END,
           legacy_certificate_expires_on = CASE WHEN $27::boolean THEN $28::date
                                                ELSE legacy_certificate_expires_on END,
           legacy_last_inspected_on = CASE WHEN $29::boolean THEN $30::date
                                           ELSE legacy_last_inspected_on END,
           notes = CASE WHEN $25::boolean THEN $26::text ELSE notes END,
           updated_at = now()
         WHERE id = $1`,
        [id,
         dto.propertyId !== undefined, dto.propertyId || null,
         dto.addressText !== undefined, this.trim(dto.addressText),
         dto.customerId !== undefined, dto.customerId || null,
         dto.ownerName !== undefined, this.trim(dto.ownerName),
         dto.stateRegisterRef !== undefined, this.trim(dto.stateRegisterRef),
         dto.registeredOn !== undefined, this.trim(dto.registeredOn),
         this.trim(dto.poolKind),
         dto.barrierDetail !== undefined, this.trim(dto.barrierDetail),
         dto.poolClassId !== undefined, dto.poolClassId || null,
         status,
         ceasing || (dto.ceasedOn !== undefined && !reviving), this.trim(dto.ceasedOn),
         reviving,
         override !== undefined, override ?? null,
         dto.notes !== undefined, this.trim(dto.notes),
         dto.legacyCertificateExpiresOn !== undefined, this.trim(dto.legacyCertificateExpiresOn),
         dto.legacyLastInspectedOn !== undefined, this.trim(dto.legacyLastInspectedOn)]);
      await this.reschedule(c, id);
      if (ceasing) {
        /* A POOL THAT HAS GONE TAKES ITS CERTIFICATE WITH IT. A current
           certificate of compliance for a pool that has been filled in is the
           council certifying a barrier around a vegetable garden, and a
           purchaser could be shown it. */
        await c.query(
          `UPDATE property.pool_inspection
              SET certificate_superseded_at = now(),
                  certificate_void_reason = 'The pool was taken off the register: ' || $2, updated_at = now()
            WHERE pool_id = $1 AND certificate_issued_at IS NOT NULL
              AND certificate_superseded_at IS NULL`, [id, status]);
        await this.event(c, id, 'ceased',
          `Recorded as ${String(status).replace('_', ' ')} on ${this.trim(dto.ceasedOn)}. It comes off the `
          + 'inspection programme and any current certificate of compliance is no longer current, because a '
          + 'certificate for a pool that is not there is one a purchaser could be shown.', userId, officerName);
      } else if (reviving) {
        await this.event(c, id, 'reinstated',
          'Put back on the register as an active pool. Nothing it held before is restored: a new inspection is '
          + 'what produces a certificate.', userId, officerName);
      }
      return { ok: true };
    });
  }

  /**
   * Grant an exemption from the barrier requirements.
   *
   * ITS OWN PERMISSION, AND THE REASON IS NOT SENIORITY. It is the one decision
   * in this module that says a pool may lawfully stay as it is, it is the
   * decision a coroner reads, and at most councils it is made by a manager or by
   * resolution rather than by the officer standing at the fence. A separate
   * permission is how a product stops being the thing that made it easy.
   *
   * AND AN EXEMPT POOL DOES NOT LEAVE THE REGISTER. It gets a REVIEW DATE and
   * stays on it, because an exemption is a decision about a barrier and not a
   * decision to stop looking. Circumstances change: the adult occupant whose
   * disability made a barrier unreasonable moves out, and the pool is still
   * there.
   */
  async grantExemption(council: string, userId: string | null, officerName: string | null,
                       id: string, dto: any) {
    const grounds = this.trim(dto.grounds);
    if (!grounds) {
      throw new BadRequestException(
        'Give the grounds. An exemption says a pool may lawfully stay as it is, it is the record that is read after '
        + 'an incident, and "exempt, no reason recorded" is not an answer anybody can give.');
    }
    if (!officerName) {
      throw new BadRequestException('An exemption records who granted it, so your account needs a name on it.');
    }
    const review = this.trim(dto.reviewOn);
    if (!review) {
      throw new BadRequestException(
        'Give the date the exemption is to be reviewed. An exempt pool stays on the register with a review date '
        + 'rather than dropping off it, because the circumstances that made a barrier unreasonable change and the '
        + 'pool does not.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [p] = (await c.query(
        `SELECT id, pool_number, status, exempt_at FROM property.pool WHERE id = $1 FOR UPDATE`, [id])).rows;
      if (!p) throw new NotFoundException('That pool is not on this council’s register.');
      if (p.status !== 'active') {
        throw new ConflictException(
          'That pool is not on the register as an active pool, so there is nothing to exempt.');
      }
      if (p.exempt_at) throw new ConflictException(`${p.pool_number} is already exempt.`);
      await c.query(
        `UPDATE property.pool
            SET exempt_at = now(), exempt_by = $2, exempt_by_name = $3,
                exemption_grounds = $4, exemption_review_on = $5::date, updated_at = now()
          WHERE id = $1`, [id, userId, officerName, grounds, review]);
      await this.reschedule(c, id);
      await this.event(c, id, 'exempt',
        `Exempted from the barrier requirements by ${officerName}, for review on ${review}. Grounds: ${grounds}`,
        userId, officerName);
      return {
        ok: true, reviewOn: review,
        note: 'Granted, and the pool stays on the register with that review date rather than coming off it. The '
          + 'grounds are kept in the words they were written in.',
      };
    });
  }

  /** Take the exemption away, which puts the pool back on the ordinary cycle. */
  async revokeExemption(council: string, userId: string | null, officerName: string | null,
                        id: string, dto: any) {
    const reason = this.trim(dto.reason);
    if (!reason) {
      throw new BadRequestException(
        'Say why the exemption no longer applies. It is the other half of the record somebody reads after an '
        + 'incident.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [p] = (await c.query(
        `SELECT id, pool_number, exempt_at FROM property.pool WHERE id = $1 FOR UPDATE`, [id])).rows;
      if (!p) throw new NotFoundException('That pool is not on this council’s register.');
      if (!p.exempt_at) throw new ConflictException(`${p.pool_number} is not exempt.`);
      await c.query(
        `UPDATE property.pool
            SET exempt_at = NULL, exempt_by = NULL, exempt_by_name = NULL,
                exemption_grounds = NULL, exemption_review_on = NULL, updated_at = now()
          WHERE id = $1`, [id]);
      await this.reschedule(c, id);
      await this.event(c, id, 'exemption_revoked',
        `The exemption was taken away: ${reason} The pool is back on the ordinary inspection cycle.`,
        userId, officerName);
      return { ok: true, note: 'The pool is back on the ordinary cycle and will come up on the worklist.' };
    });
  }

  // ===========================================================================
  // THE INSPECTION, WHICH IS ALSO THE CERTIFICATE
  // ===========================================================================
  /**
   * Record an inspection.
   *
   * ONE ROW, NOT TWO. A certificate of compliance is not a separate act from the
   * inspection that produced it: the visit either results in a certificate or in
   * a notice of non-compliance. Two tables would let a council hold a
   * certificate with no inspection behind it, which is the state that cannot be
   * defended.
   *
   * IT TAKES A CERTIFIER'S INSPECTION TOO, and that is not a convenience. A
   * private certifier inspects and issues, then forwards the notice to the
   * council, and from that moment the council's register has to carry it or the
   * council does not know the pool was looked at. The certifier's name and
   * accreditation are a SNAPSHOT.
   *
   * `could_not_inspect` IS NOT NON-COMPLIANCE. An officer who could not get into
   * the back yard found nothing, and recording that as a failure would put a
   * notice on a pool that may be perfectly safe.
   */
  async inspect(council: string, userId: string | null, officerName: string | null,
                poolId: string, dto: any) {
    const reason = this.trim(dto.reason) || 'program';
    const outcome = this.trim(dto.outcome);
    const by = this.trim(dto.issuedBy) || 'council';
    if (!REASONS.includes(reason)) {
      throw new BadRequestException(
        'The reason for the visit is the programme, a sale, a lease, a complaint, a re-inspection, a request, or a '
        + 'follow-up.');
    }
    if (!outcome || !OUTCOMES.includes(outcome)) {
      throw new BadRequestException(
        'Say what was found: the barrier complied, it did not comply, or the inspection could not be carried out. '
        + 'The third is not a failure: an officer who could not get into the back yard found nothing.');
    }
    if (!['council', 'certifier'].includes(by)) {
      throw new BadRequestException('An inspection is carried out by the council or by a certifier.');
    }
    if (by === 'certifier' && !this.trim(dto.certifierName)) {
      throw new BadRequestException(
        'Name the certifier. "Who said this pool was safe" is the first question asked after a drowning, and an '
        + 'officer of the council who was never there is not an answer to it.');
    }
    const risk = dto.significantRisk === true || dto.significantRisk === 'true';
    if (risk && outcome !== 'not_complied') {
      throw new BadRequestException(
        'A significant risk is a finding about a barrier that does not comply. If the barrier complied there is '
        + 'nothing to record a risk about, and if the inspection could not be carried out nothing was found.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [p] = (await c.query(
        `SELECT p.*, pc.inspection_months AS class_months FROM property.pool p
           LEFT JOIN property.pool_class pc ON pc.id = p.pool_class_id
          WHERE p.id = $1 FOR UPDATE OF p`, [poolId])).rows;
      if (!p) throw new NotFoundException('That pool is not on this council’s register.');
      if (p.status !== 'active') {
        throw new ConflictException(
          `${p.pool_number} is recorded as ${String(p.status).replace('_', ' ')}. If the pool is back, put it on the `
          + 'register as active first: an inspection of a pool that is not there is a pool that was never gone.');
      }
      const [s] = (await c.query(`SELECT * FROM property.pool_fire_settings WHERE id = 1`)).rows;
      const num = (await c.query(`SELECT meta.next_sequence_value('POOL_INSPECTION_NUMBER') AS v`)).rows[0].v;
      /* The rectify date is the council's own period from the day of the visit,
         because no source read states a statutory one: the five programmes name
         no period at all, and the six-week figure in the commentary is a
         CERTIFIER'S FORWARDING period rather than a deadline for the owner. */
      const [{ rectify }] = (await c.query(
        `SELECT CASE WHEN $3::text = 'not_complied'
                     THEN (COALESCE($1::date, current_date) + $2::int)
                END AS rectify`,
        [this.trim(dto.inspectedOn), Number(s?.rectify_days ?? 42), outcome])).rows;
      const [row] = (await c.query(
        `INSERT INTO property.pool_inspection
           (inspection_number, pool_id, reason, inspected_on, issued_by, officer_id, officer_name,
            certifier_name, certifier_accreditation, owner_name, present_name, outcome,
            significant_risk, notice_given_at, notice_to_council_at, rectify_by, detail, notes, created_by)
         VALUES ($1,$2,$3, COALESCE($4::date, current_date), $5,$6,$7,$8,$9,$10,$11,$12,$13,
                 CASE WHEN $12 = 'not_complied' THEN COALESCE($14::timestamptz, now()) END,
                 $15,$16::date,$17,$18,$6)
         RETURNING id, inspection_number AS "inspectionNumber", inspected_on AS "inspectedOn",
                   rectify_by AS "rectifyBy"`,
        [num, poolId, reason, this.trim(dto.inspectedOn), by, userId,
         by === 'council' ? (this.trim(dto.officerName) || officerName) : this.trim(dto.officerName),
         this.trim(dto.certifierName), this.trim(dto.certifierAccreditation),
         /* THE SNAPSHOT of the owner as it stood on the day. */
         p.owner_name, this.trim(dto.presentName), outcome, risk,
         this.trim(dto.noticeGivenAt), this.trim(dto.noticeToCouncilAt), rectify,
         this.trim(dto.detail), this.trim(dto.notes)])).rows;
      await this.reschedule(c, poolId);
      const [after] = (await c.query(`SELECT next_due_on FROM property.pool WHERE id = $1`, [poolId])).rows;
      await c.query(`UPDATE property.pool_inspection SET next_due_on = $2 WHERE id = $1`,
        [row.id, after?.next_due_on || null]);
      await this.event(c, poolId, 'inspected',
        `${reason.replace('_', ' ')} inspection ${row.inspectionNumber}`
        + (by === 'certifier' ? ` by ${this.trim(dto.certifierName)}, a private certifier,` : '')
        + `: ${outcome === 'complied' ? 'the barrier complied'
            : outcome === 'not_complied' ? `the barrier did NOT comply${risk ? ', WITH A SIGNIFICANT RISK' : ''}`
            : 'the inspection could not be carried out, which is not a finding of non-compliance'}.`,
        userId, officerName);
      return {
        ...row, outcome, reason, issuedBy: by, significantRisk: risk,
        rectifyDays: Number(s?.rectify_days ?? 42),
        certificateMonths: Number(s?.certificate_months ?? 36),
        note: outcome === 'complied'
          ? 'Recorded. A certificate of compliance can now be issued from it, which is a separate act and a separate '
            + 'permission.'
          : outcome === 'not_complied'
            ? 'Recorded. Add what did not comply and the steps required: the notice has to state both, and "the fence '
              + 'is non-compliant" is not a notice anybody can act on.'
            : 'Recorded. Nothing was found, so no notice follows and the pool stays due.',
      };
    });
  }

  async inspection(council: string, id: string) {
    const [i] = await this.tenant.query<any>(council,
      `SELECT i.*, p.pool_number, p.id AS pool, p.address_text, p.state_register_ref,
              p.owner_name AS current_owner_name, p.exempt_at,
              prop.formatted_address AS property_address,
              o.order_number, o.stage AS order_stage, inf.notice_number,
              fc.charge_number, fc.balance AS charge_balance, fc.status AS charge_status
         FROM property.pool_inspection i
         JOIN property.pool p ON p.id = i.pool_id
         LEFT JOIN property.property prop ON prop.id = p.property_id
         LEFT JOIN property.regulatory_order o ON o.id = i.order_id
         LEFT JOIN property.infringement inf ON inf.id = i.infringement_id
         LEFT JOIN property.fee_charge fc ON fc.id = i.fee_charge_id
        WHERE i.id = $1`, [id]);
    if (!i) throw new NotFoundException('That inspection is not on this council’s register.');
    const [defects, settings] = await Promise.all([
      this.tenant.query(council,
        `SELECT id, area, what_does_not_comply AS "whatDoesNotComply", steps_required AS "stepsRequired",
                is_significant AS "isSignificant", rectify_by AS "rectifyBy", rectified_on AS "rectifiedOn"
           FROM property.pool_defect WHERE inspection_id = $1
          ORDER BY is_significant DESC, created_at`, [id]),
      this.settings(council),
    ]);
    return {
      id: i.id, inspectionNumber: i.inspection_number, poolId: i.pool_id, poolNumber: i.pool_number,
      address: i.property_address || i.address_text,
      stateRegisterRef: i.state_register_ref,
      reason: i.reason, inspectedOn: i.inspected_on, issuedBy: i.issued_by,
      officerName: i.officer_name,
      certifierName: i.certifier_name, certifierAccreditation: i.certifier_accreditation,
      /* THE SNAPSHOT, SHOWN AS THE SNAPSHOT. Where the pool has changed hands
         the screen shows both, because a certificate that silently used today's
         owner would put the current owner's name on somebody else's inspection. */
      ownerName: i.owner_name, currentOwnerName: i.current_owner_name,
      ownerChanged: !!i.owner_name && i.owner_name !== i.current_owner_name,
      presentName: i.present_name,
      outcome: i.outcome, significantRisk: i.significant_risk,
      certificateNumber: i.certificate_number,
      certificateIssuedAt: i.certificate_issued_at,
      certificateExpiresOn: i.certificate_expires_on,
      certificateSupersededAt: i.certificate_superseded_at,
      certificateVoidReason: i.certificate_void_reason,
      noticeGivenAt: i.notice_given_at, noticeToCouncilAt: i.notice_to_council_at,
      rectifyBy: i.rectify_by, nextDueOn: i.next_due_on, detail: i.detail, notes: i.notes,
      orderId: i.order_id, orderNumber: i.order_number, orderStage: i.order_stage,
      infringementId: i.infringement_id, noticeNumber: i.notice_number,
      feeChargeId: i.fee_charge_id, chargeNumber: i.charge_number,
      chargeBalance: i.charge_balance, chargeStatus: i.charge_status,
      poolExempt: !!i.exempt_at,
      defects, settings,
    };
  }

  /**
   * Record one thing that did not comply.
   *
   * BOTH HALVES ARE REQUIRED. s 22E has the notice state what does not comply
   * AND the steps needed, and "the fence is non-compliant" is not a notice
   * anybody can act on. A compliant inspection has no rows here at all, which is
   * the same decision as the food inspection and for the same reason: a clean
   * pool is the commonest outcome of a day and should take one action.
   */
  async addDefect(council: string, userId: string | null, officerName: string | null,
                  inspectionId: string, dto: any) {
    const area = this.trim(dto.area);
    const what = this.trim(dto.whatDoesNotComply);
    const steps = this.trim(dto.stepsRequired);
    if (!area) throw new BadRequestException('Say which part of the barrier it is about: the gate, the latch, the fence, something climbable beside it.');
    if (!what) throw new BadRequestException('Say what does not comply, specifically enough that somebody else could check it.');
    if (!steps) {
      throw new BadRequestException(
        'Say what has to be done about it. The notice has to state the steps as well as the fault, and an owner given '
        + '"the fence is non-compliant" and nothing else cannot act on it.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [i] = (await c.query(
        `SELECT id, pool_id, inspection_number, outcome, certificate_issued_at, rectify_by
           FROM property.pool_inspection WHERE id = $1 FOR UPDATE`, [inspectionId])).rows;
      if (!i) throw new NotFoundException('That inspection is not on this council’s register.');
      if (i.outcome !== 'not_complied') {
        throw new ConflictException(
          `${i.inspection_number} is recorded as `
          + `${i.outcome === 'complied' ? 'a compliant inspection' : 'an inspection that could not be carried out'}, `
          + 'so there is nothing that did not comply. If something was found, change the outcome of the inspection '
          + 'first: a defect under a compliant inspection is a record that contradicts itself.');
      }
      if (i.certificate_issued_at) {
        throw new ConflictException(
          `A certificate of compliance has been issued from ${i.inspection_number}, so its findings are what the `
          + 'council certified and are not edited. If something was missed, inspect again.');
      }
      await c.query(
        `INSERT INTO property.pool_defect
           (inspection_id, area, what_does_not_comply, steps_required, is_significant, rectify_by)
         VALUES ($1,$2,$3,$4,$5, COALESCE($6::date, $7::date))`,
        [inspectionId, area, what, steps,
         dto.isSignificant === true || dto.isSignificant === 'true',
         this.trim(dto.rectifyBy), i.rectify_by]);
      /* A SIGNIFICANT MATTER MAKES THE WHOLE INSPECTION ONE, because s 22E asks
         the question of the notice rather than of each line, and a certifier
         forwards a significant-risk notice to the council immediately. */
      if (dto.isSignificant === true || dto.isSignificant === 'true') {
        await c.query(
          `UPDATE property.pool_inspection SET significant_risk = true, updated_at = now() WHERE id = $1`,
          [inspectionId]);
        await this.event(c, i.pool_id, 'significant_risk',
          `A SIGNIFICANT RISK was recorded on ${i.inspection_number}: ${what}`, userId, officerName);
      }
      return {
        ok: true,
        note: (dto.isSignificant === true || dto.isSignificant === 'true')
          ? 'Recorded, AND THE INSPECTION NOW CARRIES A SIGNIFICANT RISK. A certifier forwards that notice to the '
            + 'council immediately rather than after the usual period, and a purchaser gets no grace period on it.'
          : 'Recorded, with the steps required as well as the fault.',
      };
    });
  }

  async removeDefect(council: string, userId: string | null, officerName: string | null, defectId: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const [d] = (await c.query(
        `SELECT d.id, d.inspection_id, d.what_does_not_comply, i.certificate_issued_at, i.inspection_number
           FROM property.pool_defect d
           JOIN property.pool_inspection i ON i.id = d.inspection_id
          WHERE d.id = $1`, [defectId])).rows;
      if (!d) throw new NotFoundException('That matter is not on this council’s register.');
      if (d.certificate_issued_at) {
        throw new ConflictException(
          `A certificate was issued from ${d.inspection_number}, so its findings are not edited.`);
      }
      await c.query(`DELETE FROM property.pool_defect WHERE id = $1`, [defectId]);
      const [{ n }] = (await c.query(
        `SELECT count(*)::int AS n FROM property.pool_defect
          WHERE inspection_id = $1 AND is_significant`, [d.inspection_id])).rows;
      if (Number(n) === 0) {
        await c.query(
          `UPDATE property.pool_inspection SET significant_risk = false, updated_at = now() WHERE id = $1`,
          [d.inspection_id]);
      }
      return { ok: true };
    });
  }

  /**
   * The owner has put one of the matters right.
   *
   * IT DOES NOT MAKE THE POOL COMPLIANT, and the response says so. Only an
   * inspection does that, because the whole point of a barrier is that somebody
   * stood at it and tried the gate. A product that let an owner's word close a
   * non-compliance would be a product in which a pool becomes compliant over the
   * telephone, which is the worst available version of this module.
   */
  async rectifyDefect(council: string, userId: string | null, officerName: string | null,
                      defectId: string, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      const [d] = (await c.query(
        `SELECT d.id, d.inspection_id, d.what_does_not_comply, i.pool_id, i.inspection_number
           FROM property.pool_defect d JOIN property.pool_inspection i ON i.id = d.inspection_id
          WHERE d.id = $1`, [defectId])).rows;
      if (!d) throw new NotFoundException('That matter is not on this council’s register.');
      await c.query(
        `UPDATE property.pool_defect SET rectified_on = COALESCE($2::date, current_date), updated_at = now()
          WHERE id = $1`, [defectId, this.trim(dto.rectifiedOn)]);
      const [{ open }] = (await c.query(
        `SELECT count(*)::int AS open FROM property.pool_defect
          WHERE inspection_id = $1 AND rectified_on IS NULL`, [d.inspection_id])).rows;
      await this.event(c, d.pool_id, 'rectified',
        `Reported as put right: ${d.what_does_not_comply} The pool is not compliant until somebody has inspected it `
        + 'again, because the point of a barrier is that a person stood at it and tried the gate.',
        userId, officerName);
      return {
        ok: true, openDefects: Number(open),
        note: Number(open) === 0
          ? 'Recorded, and every matter on that notice is now reported as put right. THE POOL IS STILL NOT '
            + 'COMPLIANT: only an inspection produces a certificate, and the re-inspection is the next step.'
          : `Recorded. ${open} matter${Number(open) === 1 ? '' : 's'} on that notice ${Number(open) === 1 ? 'is' : 'are'} `
            + 'still outstanding, and the pool is not compliant until it has been inspected again.',
      };
    });
  }

  /**
   * Issue the certificate of compliance.
   *
   * FOUR REFUSALS AND EVERY ONE OF THEM IS THE POINT OF THE METHOD.
   *
   *   The inspection must have COMPLIED. This is also a database constraint,
   *   because a certificate on a pool a child can get into is the worst single
   *   record this product could hold.
   *
   *   THE POOL MUST BE REGISTERED. Registration is the owner's duty on the
   *   state's register, and it is the one place the council's own work depends
   *   on it. The module refuses rather than assuming.
   *
   *   The pool must not be EXEMPT. An exemption and a certificate are two
   *   different answers to the same question and a pool cannot carry both.
   *
   *   And there can be ONE live certificate, which the database enforces with a
   *   partial unique index. The supersession therefore happens BEFORE the issue,
   *   never after: migration 0321's own index taught this product that "gone by
   *   commit" is not good enough for a non-deferred index.
   */
  async issueCertificate(council: string, userId: string | null, officerName: string | null,
                         inspectionId: string) {
    if (!officerName) {
      throw new BadRequestException(
        'A certificate records who issued it, so your account needs a name on it. A council inspection is carried '
        + 'out by an authorised officer and the certificate says who.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [i] = (await c.query(
        `SELECT i.*, p.pool_number, p.state_register_ref, p.status AS pool_status, p.exempt_at
           FROM property.pool_inspection i JOIN property.pool p ON p.id = i.pool_id
          WHERE i.id = $1 FOR UPDATE OF i`, [inspectionId])).rows;
      if (!i) throw new NotFoundException('That inspection is not on this council’s register.');
      if (i.certificate_issued_at) {
        throw new ConflictException(`The certificate for ${i.inspection_number} was already issued.`);
      }
      if (i.outcome !== 'complied') {
        throw new ConflictException(
          `${i.inspection_number} is recorded as `
          + `${i.outcome === 'not_complied' ? 'an inspection where the barrier did not comply'
              : 'an inspection that could not be carried out'}, so no certificate of compliance can be issued from `
          + 'it. A certificate says a child cannot get into that pool, and it can only follow somebody standing at '
          + 'the barrier and finding that they could not.');
      }
      if (i.pool_status !== 'active') {
        throw new ConflictException(
          `${i.pool_number} is not on the register as an active pool, so there is nothing to certify.`);
      }
      if (i.exempt_at) {
        throw new ConflictException(
          `${i.pool_number} is exempt from the barrier requirements. An exemption and a certificate of compliance are `
          + 'two different answers to the same question and a pool cannot carry both: if the pool now has a '
          + 'compliant barrier, take the exemption away first.');
      }
      if (!this.trim(i.state_register_ref)) {
        throw new ConflictException(
          `${i.pool_number} has no registration reference on the NSW Swimming Pool Register. Registration is the `
          + 'owner’s duty and it comes before a certificate: record the reference from the owner’s certificate of '
          + 'registration and then issue. This product does not register a pool and does not read that register.');
      }
      /* SUPERSEDE FIRST. See the method comment: the index is not deferred. */
      await c.query(
        `UPDATE property.pool_inspection
            SET certificate_superseded_at = now(), certificate_superseded_by = $2,
                certificate_void_reason = COALESCE(certificate_void_reason,
                  'Replaced by a later certificate of compliance.'), updated_at = now()
          WHERE pool_id = $1 AND certificate_issued_at IS NOT NULL
            AND certificate_superseded_at IS NULL AND id <> $2`, [i.pool_id, inspectionId]);
      const num = (await c.query(`SELECT meta.next_sequence_value('POOL_CERTIFICATE_NUMBER') AS v`)).rows[0].v;
      /* THE TERM RUNS FROM THE INSPECTION, NOT FROM TODAY. A certificate issued
         a fortnight after the visit is a certificate about what the barrier was
         like a fortnight ago, and a council that counted three years from the
         day it got round to printing it would be giving every slow issue a
         fortnight of extra validity. */
      const [row] = (await c.query(
        `UPDATE property.pool_inspection
            SET certificate_number = $2,
                certificate_issued_at = now(),
                certificate_expires_on = ($3::date
                  + ((SELECT s.certificate_months FROM property.pool_fire_settings s WHERE s.id = 1)
                     * INTERVAL '1 month'))::date,
                updated_at = now()
          WHERE id = $1
         RETURNING certificate_number AS "certificateNumber",
                   certificate_expires_on AS "expiresOn"`,
        [inspectionId, num, i.inspected_on])).rows;
      await this.reschedule(c, i.pool_id);
      const [s] = (await c.query(
        `SELECT certificate_months, certificate_wording FROM property.pool_fire_settings WHERE id = 1`)).rows;
      await this.event(c, i.pool_id, 'certificate',
        `Certificate of compliance ${row.certificateNumber} issued by ${officerName} following `
        + `${i.inspection_number}. It runs to ${row.expiresOn} and no further: the pool comes back onto the `
        + 'programme the day it expires.', userId, officerName);
      return {
        ok: true, certificateNumber: row.certificateNumber, expiresOn: row.expiresOn,
        months: Number(s?.certificate_months ?? 36),
        wording: s?.certificate_wording || null,
        note: `Issued. It runs from the date of the INSPECTION rather than today, and expires on ${row.expiresOn}. `
          + 'The pool comes back onto the programme that day, which is how this register finds a pool nobody has '
          + 'looked at for three years.'
          + (s?.certificate_wording ? '' : ' Your council has not entered the wording it puts on a certificate yet.'),
      };
    });
  }

  /**
   * Void a certificate that has not expired.
   *
   * A direction under s 23 invalidates a certificate of compliance, and that is
   * NOT an expiry: the certificate was correct when it was issued and has been
   * overtaken. So the reason is required and is kept in the council's words, and
   * the pool comes straight back onto the programme.
   */
  async voidCertificate(council: string, userId: string | null, officerName: string | null,
                        inspectionId: string, dto: any) {
    const reason = this.trim(dto.reason);
    if (!reason) {
      throw new BadRequestException(
        'Say why the certificate is no longer current. A certificate that stopped being valid for no recorded reason '
        + 'is one a purchaser was shown and a council cannot explain.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [i] = (await c.query(
        `SELECT id, pool_id, inspection_number, certificate_number, certificate_issued_at,
                certificate_superseded_at
           FROM property.pool_inspection WHERE id = $1 FOR UPDATE`, [inspectionId])).rows;
      if (!i) throw new NotFoundException('That inspection is not on this council’s register.');
      if (!i.certificate_issued_at) throw new ConflictException('No certificate was issued from that inspection.');
      if (i.certificate_superseded_at) {
        throw new ConflictException(
          `${i.certificate_number} is already recorded as no longer current.`);
      }
      await c.query(
        `UPDATE property.pool_inspection
            SET certificate_superseded_at = now(), certificate_void_reason = $2, updated_at = now()
          WHERE id = $1`, [inspectionId, reason]);
      await this.reschedule(c, i.pool_id);
      await this.event(c, i.pool_id, 'certificate_void',
        `Certificate ${i.certificate_number} is no longer current: ${reason} The pool is back on the programme.`,
        userId, officerName);
      return {
        ok: true,
        note: 'Recorded, not deleted. The certificate stays on the file with the reason, because a purchaser may '
          + 'have relied on it and the council has to be able to say what it said and when it stopped applying.',
      };
    });
  }

  /** Record the order that followed: a direction under s 23, given in Orders & Notices. */
  async linkOrder(council: string, userId: string | null, officerName: string | null,
                  inspectionId: string, dto: any) {
    const ref = this.trim(dto.orderNumber);
    if (!ref) throw new BadRequestException('Give the order number, as it was given in Orders & Notices.');
    return this.tenant.withUser(council, userId, async (c) => {
      const [i] = (await c.query(
        `SELECT id, pool_id, inspection_number, order_id FROM property.pool_inspection
          WHERE id = $1 FOR UPDATE`, [inspectionId])).rows;
      if (!i) throw new NotFoundException('That inspection is not on this council’s register.');
      if (i.order_id) throw new ConflictException('An order is already recorded against this inspection.');
      const [o] = (await c.query(
        `SELECT id, order_number, stage FROM property.regulatory_order
          WHERE upper(order_number) = upper($1)`, [ref])).rows;
      if (!o) {
        throw new NotFoundException(
          `No order numbered ${ref} is in the register. A direction to the owner of a swimming pool is a regulatory `
          + 'order: give it in Orders & Notices, where the provision is a catalogue row the council has confirmed '
          + 'against the Act and the notice of intention and the period for compliance are part of the process. It '
          + 'is not written from here.');
      }
      await c.query(`UPDATE property.pool_inspection SET order_id = $2, updated_at = now() WHERE id = $1`,
        [inspectionId, o.id]);
      await this.event(c, i.pool_id, 'order',
        `Order ${o.order_number} was given following ${i.inspection_number}. A direction under the Act invalidates a `
        + 'certificate of compliance, so void the certificate as well if one is current.', userId, officerName);
      return { ok: true, orderNumber: o.order_number, stage: o.stage };
    });
  }

  /** Record the penalty notice that followed. Issued in Penalty Notices. */
  async linkNotice(council: string, userId: string | null, officerName: string | null,
                   inspectionId: string, dto: any) {
    const ref = this.trim(dto.noticeNumber);
    if (!ref) throw new BadRequestException('Give the penalty notice number, as it was issued in Penalty Notices.');
    return this.tenant.withUser(council, userId, async (c) => {
      const [i] = (await c.query(
        `SELECT id, pool_id, inspection_number, infringement_id FROM property.pool_inspection
          WHERE id = $1 FOR UPDATE`, [inspectionId])).rows;
      if (!i) throw new NotFoundException('That inspection is not on this council’s register.');
      if (i.infringement_id) throw new ConflictException('A penalty notice is already recorded against this inspection.');
      const [n] = (await c.query(
        `SELECT id, notice_number FROM property.infringement WHERE upper(notice_number) = upper($1)`, [ref])).rows;
      if (!n) {
        throw new NotFoundException(
          `No penalty notice numbered ${ref} is in the register. Issue it in Penalty Notices first, where the offence `
          + 'catalogue and the amount for the financial year of the offence live.');
      }
      await c.query(
        `UPDATE property.pool_inspection SET infringement_id = $2, updated_at = now() WHERE id = $1`,
        [inspectionId, n.id]);
      await this.event(c, i.pool_id, 'penalty',
        `Penalty notice ${n.notice_number} was issued following ${i.inspection_number}.`, userId, officerName);
      return { ok: true, noticeNumber: n.notice_number };
    });
  }

  /** The fee for an inspection. */
  async chargeInspection(council: string, userId: string | null, officerName: string | null,
                         inspectionId: string, dto: any) {
    const feeCode = this.trim(dto.feeCode) || 'POOL_INSPECTION';
    return this.tenant.withUser(council, userId, async (c) => {
      const [i] = (await c.query(
        `SELECT i.id, i.pool_id, i.inspection_number, i.fee_charge_id, i.reason,
                p.customer_id, p.pool_number, p.owner_name
           FROM property.pool_inspection i JOIN property.pool p ON p.id = i.pool_id
          WHERE i.id = $1 FOR UPDATE OF i`, [inspectionId])).rows;
      if (!i) throw new NotFoundException('That inspection is not on this council’s register.');
      if (i.fee_charge_id) {
        const [fc] = (await c.query(
          `SELECT charge_number FROM property.fee_charge WHERE id = $1`, [i.fee_charge_id])).rows;
        throw new ConflictException(`This inspection has already been charged as ${fc?.charge_number}.`);
      }
      if (!i.customer_id) {
        throw new ConflictException(
          `${i.pool_number} is not linked to a record on the customer register, so there is nobody to send the `
          + 'charge to. Link the owner to a customer record on the pool first.');
      }
      const [fee] = (await c.query(
        `SELECT id FROM property.fee WHERE fee_code = $1 AND is_active`, [feeCode])).rows;
      if (!fee) {
        throw new ConflictException(
          `The fee ${feeCode} is not set up in Fees and Charges, so there is nothing for the charge to post against.`);
      }
      const [fy] = (await c.query(
        `SELECT id, label FROM property.financial_year WHERE is_current LIMIT 1`)).rows;
      if (!fy?.id) {
        throw new ConflictException(
          'This council has no current financial year, so no charge can be raised against one.');
      }
      const [sched] = (await c.query(
        `SELECT COALESCE(amount_inc_gst, amount) AS amount FROM property.fee_schedule
          WHERE fee_id = $1 AND financial_year_id = $2`, [fee.id, fy.id])).rows;
      if (!sched || sched.amount === null || sched.amount === undefined) {
        throw new ConflictException(
          `${feeCode} has no amount adopted for ${fy.label || 'this financial year'}. A pool inspection fee is `
          + 'CAPPED by the Regulation and the cap is not something this product knows: it is not stated on any of the '
          + 'published council programmes this module was built against, so shipping a guess at a statutory cap '
          + 'would be inviting a council to overcharge somebody. Put your council’s adopted figure against it in '
          + 'Fees & Charges, under Building & Construction, and then charge the inspection. If your council does not '
          + 'charge for this one, enter nil: that is how a council shows the decision was deliberate.');
      }
      const quote = await this.fees.quoteFee(council, fee.id, 1, fy.id);
      const charge = await this.fees.raiseFeeOn(c, userId, {
        feeId: fee.id, customerId: i.customer_id, moduleCode: 'poolfire', sourceRecordId: i.id,
        regarding: `${i.inspection_number} · ${i.pool_number} · pool barrier inspection`,
      }, fy.id, quote);
      await c.query(`UPDATE property.pool_inspection SET fee_charge_id = $2, updated_at = now() WHERE id = $1`,
        [i.id, charge.id]);
      await this.event(c, i.pool_id, 'charged',
        `${charge.chargeNumber} raised for ${i.inspection_number}.`, userId, officerName);
      return { ok: true, chargeId: charge.id, chargeNumber: charge.chargeNumber, amount: charge.total };
    });
  }

  // ===========================================================================
  // THE QUESTION THE COUNTER IS ASKED MOST
  // ===========================================================================
  /**
   * Can this pool's property be sold or leased?
   *
   * This is its own method because it is its own question, and because the
   * answer is NOT "is there a certificate of compliance". A property with a pool
   * can be sold or leased on any of three bases, and a council that only looked
   * for a certificate would tell a vendor they cannot sell when they can.
   *
   *   A CURRENT CERTIFICATE OF COMPLIANCE. The ordinary case.
   *   A RELEVANT OCCUPATION CERTIFICATE inside the council's own period, which
   *   authorises the use of the pool. A new house with a new pool has one and
   *   has never had a certificate of compliance, and insisting on one would send
   *   a vendor for an inspection they do not need.
   *   A CERTIFICATE OF NON-COMPLIANCE, on a SALE only, which transfers the
   *   obligation: the purchaser gets the council's own grace period from
   *   completion to put the barrier right, UNLESS the certificate identifies a
   *   significant risk, in which case there is no grace at all.
   *
   * The occupation certificate is not something this module holds, so the answer
   * says so rather than guessing: it reports what the POOL register knows and
   * names the other two bases as questions for the vendor's own conveyancer.
   * Answering a legal question this product cannot see the evidence for would be
   * worse than answering the part it can.
   */
  async saleCheck(council: string, poolId: string) {
    const p = await this.get(council, poolId);
    const s: any = p.settings;
    const today = new Date().toISOString().slice(0, 10);
    const live = (p.inspections as any[]).find((i) => i.certificateIssuedAt && !i.certificateSupersededAt) || null;
    const current = !!live && String(live.certificateExpiresOn).slice(0, 10) >= today;
    const nonComplying = (p.inspections as any[]).find((i) => i.outcome === 'not_complied') || null;
    const latest = (p.inspections as any[])[0] || null;
    const bases: Array<{ basis: string; held: boolean | null; detail: string }> = [
      {
        basis: 'A current certificate of compliance',
        held: current,
        detail: current
          ? `${live.certificateNumber}, issued ${String(live.certificateIssuedAt).slice(0, 10)} and current until `
            + `${String(live.certificateExpiresOn).slice(0, 10)}.`
          : live
            ? `${live.certificateNumber} ran out on ${String(live.certificateExpiresOn).slice(0, 10)}. An expired `
              + 'certificate is not a basis for anything.'
            : 'The council has never issued one for this pool.',
      },
      {
        basis: `A relevant occupation certificate less than ${Math.round(Number(s.occupationCertificateMonths) / 12)} years old `
          + 'that authorises the use of the pool',
        held: null,
        detail: 'THIS REGISTER CANNOT ANSWER THIS ONE and does not pretend to. An occupation certificate is issued '
          + 'under the planning legislation by the council or a private certifier and is not held here. A new house '
          + 'with a new pool very often has one and has never had a certificate of compliance, so a vendor told they '
          + 'cannot sell on the strength of this register alone may be being told something untrue. Check the '
          + 'building file.',
      },
      {
        basis: 'A certificate the previous system recorded',
        held: p.legacyCertificateExpiresOn ? null : false,
        detail: p.legacyCertificateExpiresOn
          ? `THE SYSTEM THIS REGISTER WAS LOADED FROM recorded a certificate expiring on `
            + `${String(p.legacyCertificateExpiresOn).slice(0, 10)}, and THIS COUNCIL DOES NOT HOLD THE DOCUMENT `
            + 'here. That date came across as a date and nothing else, which is deliberate: minting a certificate '
            + 'out of a spreadsheet cell would have this register asserting that an officer stood at that gate. It '
            + 'is enough to keep the pool off the programme until then and it is NOT enough to answer a purchaser. '
            + 'Find the certificate in the old system, or inspect.'
          : 'Nothing came across from a previous system for this pool.',
      },
      {
        basis: 'A certificate of non-compliance, on a sale only',
        held: !!nonComplying,
        detail: nonComplying
          ? `${nonComplying.inspectionNumber} on ${String(nonComplying.inspectedOn).slice(0, 10)} found the barrier `
            + 'did not comply'
            + (nonComplying.significantRisk
              ? '. IT IDENTIFIES A SIGNIFICANT RISK, so the purchaser gets NO grace period at all and the barrier has '
                + 'to be put right before the property changes hands.'
              : `. A purchaser would have ${s.newOwnerDays} days from completion to put the barrier right. This basis `
                + 'is available on a SALE and not on a lease.')
          : 'No notice of non-compliance is on this pool’s file.',
      },
    ];
    return {
      poolId: p.id, poolNumber: p.poolNumber, address: p.propertyAddress || p.addressText,
      registered: !!this.trim(p.stateRegisterRef),
      stateRegisterRef: p.stateRegisterRef,
      exempt: !!p.exemptAt,
      canSellOnThisRegister: current,
      canLeaseOnThisRegister: current,
      bases,
      lastInspectedOn: latest ? latest.inspectedOn : null,
      newOwnerDays: Number(s.newOwnerDays),
      note: 'REGISTRATION COMES FIRST AND IS SEPARATE. A property with a pool cannot be sold or leased unless the '
        + 'pool is registered on the NSW Swimming Pool Register, which is the owner’s own duty and not something '
        + 'this product does.'
        + (this.trim(p.stateRegisterRef)
          ? ''
          : ' NO REGISTRATION REFERENCE IS RECORDED HERE, which may mean the owner has not registered or may mean '
            + 'nobody has told the council the number.')
        + ' And this answer is about what the council’s own pool register holds. It is not legal advice and it '
        + 'cannot see the building file, which is where the second basis above lives.',
    };
  }

  // ===========================================================================
  // THE PROGRAMME
  // ===========================================================================
  /**
   * What needs doing.
   *
   * The two groups worth naming are the last two. POOLS THAT NEVER BECOME DUE
   * are correct for a class a council deliberately keeps off the cycle and a
   * silent hole for one left blank by accident, so they are reported rather than
   * hidden. And UNREGISTERED POOLS are the group that blocks the council's own
   * work: a certificate cannot be issued for one, so an officer can inspect it,
   * find it perfect, and still not be able to certify it.
   */
  async worklist(council: string) {
    const [s] = await this.tenant.query<any>(council,
      `SELECT reminder_lead_days AS lead, rectify_days AS rectify
         FROM property.pool_fire_settings WHERE id = 1`);
    const lead = Number(s?.lead ?? 60);
    const select = `p.id, p.pool_number AS "poolNumber", p.address_text AS "addressText",
                    prop.formatted_address AS "propertyAddress", p.owner_name AS "ownerName",
                    p.next_due_on AS "nextDueOn", c.name AS "className"`;
    const from = `FROM property.pool p
                  LEFT JOIN property.pool_class c ON c.id = p.pool_class_id
                  LEFT JOIN property.property prop ON prop.id = p.property_id`;
    const [overdue, dueSoon, expiring, neverInspected, openNotices, unregistered, noFrequency, exemptReview] =
      await Promise.all([
        this.tenant.query(council,
          `SELECT ${select}, current_date - p.next_due_on AS "daysOverdue" ${from}
            WHERE p.status = 'active' AND p.exempt_at IS NULL AND p.next_due_on < current_date
            ORDER BY p.next_due_on LIMIT 300`),
        this.tenant.query(council,
          `SELECT ${select} ${from}
            WHERE p.status = 'active' AND p.exempt_at IS NULL
              AND p.next_due_on BETWEEN current_date AND current_date + $1::int
            ORDER BY p.next_due_on LIMIT 300`, [lead]),
        /* Certificates about to run out, which is the same population as "due
           soon" seen from the owner's side and is what a reminder letter is
           built from. */
        this.tenant.query(council,
          `SELECT ${select}, i.certificate_number AS "certificateNumber",
                  i.certificate_expires_on AS "expiresOn" ${from}
             JOIN property.pool_inspection i ON i.pool_id = p.id
              AND i.certificate_issued_at IS NOT NULL AND i.certificate_superseded_at IS NULL
            WHERE p.status = 'active'
              AND i.certificate_expires_on BETWEEN current_date AND current_date + $1::int
            ORDER BY i.certificate_expires_on LIMIT 300`, [lead]),
        this.tenant.query(council,
          `SELECT ${select} ${from}
            WHERE p.status = 'active'
              AND NOT EXISTS (SELECT 1 FROM property.pool_inspection i WHERE i.pool_id = p.id)
            ORDER BY p.created_at LIMIT 300`),
        this.tenant.query(council,
          `SELECT i.id AS "inspectionId", p.id, p.pool_number AS "poolNumber",
                  p.owner_name AS "ownerName", i.inspection_number AS "inspectionNumber",
                  i.inspected_on AS "inspectedOn", i.rectify_by AS "rectifyBy",
                  i.significant_risk AS "significantRisk",
                  (SELECT count(*)::int FROM property.pool_defect d
                    WHERE d.inspection_id = i.id AND d.rectified_on IS NULL) AS "openDefects"
             FROM property.pool_inspection i JOIN property.pool p ON p.id = i.pool_id
            WHERE i.outcome = 'not_complied' AND i.certificate_issued_at IS NULL
              AND p.status = 'active'
              AND EXISTS (SELECT 1 FROM property.pool_defect d
                           WHERE d.inspection_id = i.id AND d.rectified_on IS NULL)
            ORDER BY i.significant_risk DESC, i.rectify_by NULLS LAST LIMIT 300`),
        this.tenant.query(council,
          `SELECT ${select} ${from}
            WHERE p.status = 'active' AND COALESCE(btrim(p.state_register_ref), '') = ''
            ORDER BY p.pool_number LIMIT 300`),
        this.tenant.query(council,
          `SELECT ${select} ${from}
            WHERE p.status = 'active' AND p.exempt_at IS NULL AND p.next_due_on IS NULL
            ORDER BY p.pool_number LIMIT 300`),
        this.tenant.query(council,
          `SELECT ${select}, p.exemption_review_on AS "reviewOn",
                  p.exemption_grounds AS "grounds", p.exempt_by_name AS "exemptBy" ${from}
            WHERE p.status = 'active' AND p.exempt_at IS NOT NULL
              AND (p.exemption_review_on IS NULL OR p.exemption_review_on <= current_date + $1::int)
            ORDER BY p.exemption_review_on NULLS FIRST LIMIT 300`, [lead]),
      ]);
    return {
      leadDays: lead, rectifyDays: Number(s?.rectify ?? 42),
      overdue, dueSoon, expiring, neverInspected, openNotices, unregistered, noFrequency, exemptReview,
    };
  }

  async summary(council: string) {
    const [counts] = await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE p.status = 'active')::int AS "active",
              count(*) FILTER (WHERE p.status <> 'active')::int AS "gone",
              count(*) FILTER (WHERE p.status = 'active' AND p.exempt_at IS NOT NULL)::int AS "exempt",
              count(*) FILTER (WHERE p.status = 'active' AND p.next_due_on < current_date
                                 AND p.exempt_at IS NULL)::int AS "overdue",
              count(*) FILTER (WHERE p.status = 'active' AND p.next_due_on IS NULL
                                 AND p.exempt_at IS NULL)::int AS "noFrequency",
              count(*) FILTER (WHERE p.status = 'active'
                                 AND COALESCE(btrim(p.state_register_ref), '') = '')::int AS "unregistered",
              count(*) FILTER (WHERE p.status = 'active' AND EXISTS (
                SELECT 1 FROM property.pool_inspection i
                 WHERE i.pool_id = p.id AND i.certificate_issued_at IS NOT NULL
                   AND i.certificate_superseded_at IS NULL
                   AND i.certificate_expires_on >= current_date))::int AS "certified"
         FROM property.pool p`);
    const [year] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS "inspections",
              count(*) FILTER (WHERE i.issued_by = 'council')::int AS "byCouncil",
              count(*) FILTER (WHERE i.issued_by = 'certifier')::int AS "byCertifier",
              count(*) FILTER (WHERE i.outcome = 'complied')::int AS "complied",
              count(*) FILTER (WHERE i.outcome = 'not_complied')::int AS "notComplied",
              count(*) FILTER (WHERE i.outcome = 'could_not_inspect')::int AS "couldNotInspect",
              count(*) FILTER (WHERE i.significant_risk)::int AS "significantRisks",
              count(*) FILTER (WHERE i.certificate_issued_at IS NOT NULL)::int AS "certificatesIssued",
              count(*) FILTER (WHERE i.order_id IS NOT NULL)::int AS "orders",
              count(*) FILTER (WHERE i.infringement_id IS NOT NULL)::int AS "penaltyNotices"
         FROM property.pool_inspection i
         JOIN property.financial_year fy ON fy.is_current
        WHERE i.inspected_on BETWEEN fy.start_date AND fy.end_date`);
    const [classes] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS "classes",
              count(*) FILTER (WHERE confirmed_at IS NOT NULL)::int AS "confirmed",
              count(*) FILTER (WHERE confirmed_at IS NULL)::int AS "unconfirmed"
         FROM property.pool_class WHERE is_active`);
    const byArea = await this.tenant.query(council,
      `SELECT d.area, count(*)::int AS n,
              count(*) FILTER (WHERE d.is_significant)::int AS significant,
              count(*) FILTER (WHERE d.rectified_on IS NULL)::int AS "stillOpen"
         FROM property.pool_defect d
         JOIN property.pool_inspection i ON i.id = d.inspection_id
         JOIN property.financial_year fy ON fy.is_current
        WHERE i.inspected_on BETWEEN fy.start_date AND fy.end_date
        GROUP BY d.area ORDER BY 2 DESC`);
    return { ...counts, ...year, ...classes, byArea };
  }

  /**
   * The figures the annual report carries.
   *
   * COUNTED OFF CONFIRMED CLASSES ALONE, which is the one thing the class
   * confirmation gates. s 428 of the Local Government Act has a council report
   * how many inspections involved tourist and visitor accommodation and how many
   * involved premises with more than two dwellings, and a council whose
   * statutory annual report says 140 needs that 140 counted off a class somebody
   * at the council checked against its own adopted programme. So where nothing
   * is confirmed, this says so rather than returning a figure that looks
   * authoritative and is not.
   *
   * PREPARED, NOT LODGED, like every other return in this product.
   */
  async annualReturn(council: string, year?: string) {
    const y = Number(String(year || '').slice(0, 4));
    const [range] = Number.isFinite(y) && y > 2000
      ? [{ start: `${y}-07-01`, end: `${y + 1}-06-30`, label: `${y}/${String(y + 1).slice(2)}` }]
      : await this.tenant.query<any>(council,
          `SELECT start_date::text AS start, end_date::text AS end, label
             FROM property.financial_year WHERE is_current LIMIT 1`);
    if (!range) {
      throw new BadRequestException('This council has no current financial year, so there is no period to report on.');
    }
    const mandatory = await this.tenant.query<any>(council,
      `SELECT c.id, c.code, c.name, c.statutory_basis AS "statutoryBasis",
              c.confirmed_by_name AS "confirmedBy", c.confirmed_at AS "confirmedAt",
              (SELECT count(*)::int FROM property.pool_inspection i
                 JOIN property.pool p ON p.id = i.pool_id
                WHERE p.pool_class_id = c.id
                  AND i.inspected_on BETWEEN $1::date AND $2::date) AS inspections
         FROM property.pool_class c
        WHERE c.is_mandatory AND c.confirmed_at IS NOT NULL
        ORDER BY c.seq`, [range.start, range.end]);
    const [totals] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS "inspections",
              count(DISTINCT i.pool_id)::int AS "poolsInspected",
              count(*) FILTER (WHERE i.certificate_issued_at IS NOT NULL)::int AS "certificatesOfCompliance",
              count(*) FILTER (WHERE i.outcome = 'not_complied')::int AS "certificatesOfNonCompliance",
              count(*) FILTER (WHERE i.significant_risk)::int AS "significantRisks",
              count(*) FILTER (WHERE i.issued_by = 'certifier')::int AS "byPrivateCertifier"
         FROM property.pool_inspection i
        WHERE i.inspected_on BETWEEN $1::date AND $2::date`, [range.start, range.end]);
    const [register] = await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE status = 'active')::int AS "onRegister",
              count(*) FILTER (WHERE status = 'active' AND exempt_at IS NOT NULL)::int AS "exempt",
              count(*) FILTER (WHERE created_at::date BETWEEN $1::date AND $2::date)::int AS "addedThisYear",
              count(*) FILTER (WHERE ceased_on BETWEEN $1::date AND $2::date)::int AS "ceasedThisYear"
         FROM property.pool`, [range.start, range.end]);
    const [cls] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS n FROM property.pool_class WHERE is_active AND confirmed_at IS NULL`);
    return {
      year: range.label, start: range.start, end: range.end,
      ...totals, ...register,
      mandatory,
      unconfirmedClasses: Number(cls?.n ?? 0),
      mandatoryNote: mandatory.length
        ? `Counted off ${mandatory.length} class${mandatory.length === 1 ? '' : 'es'} this council has confirmed `
          + 'against its own adopted programme.'
        : 'NO CLASS HAS BEEN CONFIRMED, so there is no figure here for the classes the Act requires a council to '
          + 'report on. That is deliberate rather than a gap: this product does not know which of its classes your '
          + 'adopted programme treats as mandatory, the published programmes it was built against disagree with each '
          + 'other about the threshold, and a figure in a statutory annual report has to have been counted off a '
          + 'class somebody read the Act against. Confirm the classes and this fills in.',
      lodgement:
        'Prepared, not lodged. iConciergeCRM transmits nothing to the Office of Local Government, to the NSW Swimming Pool '
        + 'Register or to anybody else: these figures are counted off this council’s own records so that whoever '
        + 'writes the annual report is not retyping them out of a spreadsheet. Check them before they go anywhere.',
    };
  }

  /** The pools at one property, for the property file's own panel. */
  async forProperty(council: string, propertyId: string) {
    return this.tenant.query(council,
      `SELECT p.id, p.pool_number AS "poolNumber", p.pool_kind AS "poolKind", p.status,
              p.next_due_on AS "nextDueOn", p.exempt_at AS "exemptAt",
              live.certificate_number AS "certificateNumber",
              live.certificate_expires_on AS "certificateExpiresOn",
              (live.id IS NOT NULL AND live.certificate_expires_on >= current_date) AS "certificateCurrent"
         FROM property.pool p
         LEFT JOIN property.pool_inspection live
                ON live.pool_id = p.id AND live.certificate_issued_at IS NOT NULL
                   AND live.certificate_superseded_at IS NULL
        WHERE p.property_id = $1
        ORDER BY p.status, p.pool_number`, [propertyId]);
  }
}
