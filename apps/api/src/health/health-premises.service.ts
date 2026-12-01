import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { FeesService } from '../fees/fees.service';

/* =============================================================================
 * FOOD AND HEALTH INSPECTIONS, AND THE RATING SCHEME.
 *
 * ---- THE SIX RULES WORTH READING BEFORE CHANGING ANYTHING -----------------
 *
 *   THE PREMISES IS NOT THE PERMIT. A registration is annual; the premises is
 *   inspected for twenty years through four proprietors and three trading
 *   names. Everything hangs off the premises, and the inspection keeps its own
 *   snapshot of the names so a report about 2019 names the business that was
 *   there in 2019.
 *
 *   THE SCORE IS CALCULATED, NEVER TYPED. `points` is the sum of the items,
 *   `critical_failure` is whether any of them was critical, and the stars
 *   follow from the two through the council's own bands. There is no path in
 *   this service that takes a star rating from a caller.
 *
 *   A CRITICAL FAILURE OVERRIDES THE TOTAL. Two points and one critical failure
 *   is NO GRADE, not five stars. It is the defect this module is built around
 *   and `rate()` below does it in one line that must never become two.
 *
 *   A RATING LASTS UNTIL THE NEXT ONE. There is no expiry to compute: recording
 *   a rating-bearing inspection SUPERSEDES the live rating, and a unique partial
 *   index means the database refuses two live ratings rather than this service
 *   having to remember. A premises that loses its rating has its certificate
 *   returned, which is recorded.
 *
 *   THE REVIEW IS DECIDED BY SOMEBODY ELSE. Not merely a different permission: a
 *   different PERSON, refused by name, because the officer who awarded the score
 *   deciding the review of it is the one thing that makes the review worthless.
 *
 *   THE IMPROVEMENT NOTICE AND THE PROHIBITION ORDER ARE ORDERS. They are given
 *   through the orders module, where the provision is a catalogue row the
 *   council has confirmed against the Act. This service records which order
 *   followed and builds no second path to one.
 * ===========================================================================*/

/** The headings on the standardised assessment, in the order the form has them.
 *  Exported because the staff screen groups by them and the dashboard counts by
 *  them, and two lists would drift. */
export const ASSESSMENT_AREAS: ReadonlyArray<{ code: string; label: string; hint?: string }> = [
  { code: 'legislation', label: 'Food legislation compliance',
    hint: 'Registration, notification, the food safety supervisor, and the records the Code requires to be kept.' },
  { code: 'handling', label: 'Food storage, preparation, handling and display',
    hint: 'Separation of raw and ready-to-eat, protection from contamination, thawing, cooling and reheating.' },
  { code: 'cleaning', label: 'Cleaning and sanitising',
    hint: 'Surfaces, equipment and utensils, and whether sanitising is actually happening rather than being claimed.' },
  { code: 'hygiene', label: 'Food handler hygiene',
    hint: 'Hand washing facilities and their use, clothing, and handling food while unwell.' },
  { code: 'temperature', label: 'Food temperature control',
    hint: 'The one heading that produces most critical failures: potentially hazardous food outside temperature control.' },
  { code: 'maintenance', label: 'Maintenance and construction',
    hint: 'Floors, walls, ceilings, fittings and fixtures, and whether the premises can be cleaned at all.' },
  { code: 'pests', label: 'Pest control', hint: 'Evidence of pests, proofing, and the treatment records.' },
  { code: 'waste', label: 'Waste control', hint: 'Storage and removal of garbage and recycling, and the bin area.' },
];
const AREA = (c: string) => ASSESSMENT_AREAS.find((a) => a.code === c);

/** The kinds of visit that produce a rating. A complaint visit and a follow-up
 *  deliberately do not: a council that re-rated a premises every time somebody
 *  rang up about it would be rating the complaint rather than the premises. */
const RATES: ReadonlyArray<string> = ['routine', 'initial', 'rating_review'];

const KINDS: ReadonlyArray<string> =
  ['routine', 'initial', 're_inspection', 'rating_review', 'complaint', 'follow_up'];
const GROUNDS: ReadonlyArray<string> =
  ['code_interpretation', 'breach_score', 'total_score', 'breach_category'];

@Injectable()
export class HealthPremisesService {
  constructor(private readonly tenant: TenantService, private readonly fees: FeesService) {}

  private trim(v: any): string | null {
    const t = String(v ?? '').trim();
    return t ? t : null;
  }

  private async event(c: any, premisesId: string, kind: string, detail: string | null,
                      userId: string | null, officerName: string | null) {
    await c.query(
      `INSERT INTO property.premises_event (premises_id, kind, detail, officer_id, officer_name)
       VALUES ($1,$2,$3,$4,$5)`, [premisesId, kind, detail, userId, officerName]);
  }

  // ===========================================================================
  // THE SCORE
  // ===========================================================================
  /**
   * Points and a critical flag in, a band out.
   *
   * THE ONE LINE THAT MATTERS IS THE FIRST. A critical failure is no grade
   * whatever the total is, which is what stops a five-star certificate reaching
   * a premises that had cooked chicken at 24 degrees in the window and nothing
   * else wrong. A product that only compared the total against the bands would
   * have awarded it the top rating, and that is not a hypothetical: the bands
   * are generous at the top precisely because the critical rule is doing the
   * work.
   */
  private band(points: number, critical: boolean, s: any): { stars: number; label: string } {
    if (critical) return { stars: 0, label: s.no_grade_label || 'No grade' };
    if (points <= Number(s.five_star_max)) return { stars: 5, label: s.five_star_label || 'Excellent' };
    if (points <= Number(s.four_star_max)) return { stars: 4, label: s.four_star_label || 'Very Good' };
    if (points <= Number(s.three_star_max)) return { stars: 3, label: s.three_star_label || 'Good' };
    return { stars: 0, label: s.no_grade_label || 'No grade' };
  }

  /**
   * Recompute one inspection's score from its own items, on the caller's
   * connection.
   *
   * It reads the council's settings every time rather than caching them,
   * because the bands belong to the scheme the council has adopted and a
   * council that changes them must not thereby silently rewrite the ratings it
   * has already issued: each inspection was scored against the bands as they
   * stood, and only a recomputation moves it.
   *
   * THE CRITICAL FLOOR IS APPLIED HERE AND NOT ON THE ITEM. An item worth the
   * council's critical figure or more is critical whether or not anybody ticked
   * the box, because the figure is what the scheme means by critical and an
   * unticked box is how a serious failure comes to carry a certificate.
   */
  private async rescore(c: any, inspectionId: string): Promise<{ points: number; critical: boolean; stars: number | null; band: string | null }> {
    const [s] = (await c.query(`SELECT * FROM property.premises_settings WHERE id = 1`)).rows;
    const [agg] = (await c.query(
      `SELECT COALESCE(sum(points), 0)::int AS points,
              COALESCE(bool_or(is_critical OR points >= $2::int), false) AS critical
         FROM property.premises_inspection_item WHERE inspection_id = $1`,
      [inspectionId, Number(s?.critical_points ?? 8)])).rows;
    const [insp] = (await c.query(
      `SELECT kind FROM property.premises_inspection WHERE id = $1`, [inspectionId])).rows;
    const rates = RATES.includes(String(insp?.kind)) && s?.rating_scheme_on !== false;
    const points = Number(agg.points);
    const critical = !!agg.critical;
    const b = rates ? this.band(points, critical, s) : null;
    await c.query(
      `UPDATE property.premises_inspection
          SET points = $2, critical_failure = $3, stars = $4, rating_band = $5, updated_at = now()
        WHERE id = $1`, [inspectionId, points, critical, b ? b.stars : null, b ? b.label : null]);
    return { points, critical, stars: b ? b.stars : null, band: b ? b.label : null };
  }

  // ===========================================================================
  // SETTINGS
  // ===========================================================================
  async settings(council: string) {
    const [row] = await this.tenant.query<any>(council,
      `SELECT rating_scheme_on AS "ratingSchemeOn", scheme_name AS "schemeName",
              five_star_max AS "fiveStarMax", four_star_max AS "fourStarMax",
              three_star_max AS "threeStarMax", critical_points AS "criticalPoints",
              five_star_label AS "fiveStarLabel", four_star_label AS "fourStarLabel",
              three_star_label AS "threeStarLabel", no_grade_label AS "noGradeLabel",
              review_window_days AS "reviewWindowDays", review_target_days AS "reviewTargetDays",
              review_inspections_per_year AS "reviewInspectionsPerYear",
              review_inspection_months AS "reviewInspectionMonths",
              default_inspection_months AS "defaultInspectionMonths",
              followup_lead_days AS "followupLeadDays",
              portal_reviews AS "portalReviews",
              publish_wording AS "publishWording", return_wording AS "returnWording"
         FROM property.premises_settings WHERE id = 1`);
    return { ...(row || {}), areas: ASSESSMENT_AREAS };
  }

  /**
   * Save the settings.
   *
   * One parameter per field plus a touch flag, and `UPDATE … RETURNING`. Both
   * are scars from two earlier modules: an unconditional assignment cleared a
   * field nobody was editing, and a read-back through a second connection
   * answered with the values from before the transaction committed.
   *
   * THE BANDS ARE CHECKED AGAINST EACH OTHER HERE rather than being left to the
   * constraint, because a constraint answers with a 500 and a constraint name
   * and this one needs the sentence that says what crossed over.
   */
  async saveSettings(council: string, userId: string | null, dto: any) {
    const num = (v: any) => (v === undefined || v === null || v === '' ? null : Number(v));
    const [cur] = await this.tenant.query<any>(council,
      `SELECT five_star_max AS five, four_star_max AS four, three_star_max AS three
         FROM property.premises_settings WHERE id = 1`);
    const five = num(dto.fiveStarMax) ?? Number(cur?.five ?? 3);
    const four = num(dto.fourStarMax) ?? Number(cur?.four ?? 8);
    const three = num(dto.threeStarMax) ?? Number(cur?.three ?? 15);
    if (!(four > five && three > four)) {
      throw new BadRequestException(
        `The bands have to ascend: five stars up to ${five} points, four stars up to ${four}, three stars up to `
        + `${three}. As entered they cross over, which would give two answers to one score and print the wrong one `
        + 'of the two on a certificate.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [row] = (await c.query(
        `UPDATE property.premises_settings SET
           rating_scheme_on = CASE WHEN $2::boolean THEN $3::boolean ELSE rating_scheme_on END,
           scheme_name = CASE WHEN $4::boolean THEN $5::text ELSE scheme_name END,
           five_star_max = $6, four_star_max = $7, three_star_max = $8,
           critical_points = CASE WHEN $9::boolean THEN $10::int ELSE critical_points END,
           five_star_label = COALESCE($11, five_star_label),
           four_star_label = COALESCE($12, four_star_label),
           three_star_label = COALESCE($13, three_star_label),
           no_grade_label = COALESCE($14, no_grade_label),
           review_window_days = CASE WHEN $15::boolean THEN $16::int ELSE review_window_days END,
           review_target_days = CASE WHEN $17::boolean THEN $18::int ELSE review_target_days END,
           review_inspections_per_year = CASE WHEN $19::boolean THEN $20::int ELSE review_inspections_per_year END,
           review_inspection_months = CASE WHEN $21::boolean THEN $22::int ELSE review_inspection_months END,
           default_inspection_months = CASE WHEN $23::boolean THEN $24::int ELSE default_inspection_months END,
           followup_lead_days = CASE WHEN $25::boolean THEN $26::int ELSE followup_lead_days END,
           portal_reviews = CASE WHEN $27::boolean THEN $28::boolean ELSE portal_reviews END,
           publish_wording = CASE WHEN $29::boolean THEN $30::text ELSE publish_wording END,
           return_wording = CASE WHEN $31::boolean THEN $32::text ELSE return_wording END,
           updated_at = now()
         /* $1 rather than the literal 1, and that is not a style choice. An
            unused parameter is one Postgres cannot infer a type for, so a
            statement that binds $1 and never mentions it fails outright with
            "could not determine data type of parameter $1" — a 500 on every
            save of these settings, which is how this was found. */
         WHERE id = $1
         RETURNING rating_scheme_on AS "ratingSchemeOn", scheme_name AS "schemeName",
                   five_star_max AS "fiveStarMax", four_star_max AS "fourStarMax",
                   three_star_max AS "threeStarMax", critical_points AS "criticalPoints",
                   five_star_label AS "fiveStarLabel", four_star_label AS "fourStarLabel",
                   three_star_label AS "threeStarLabel", no_grade_label AS "noGradeLabel",
                   review_window_days AS "reviewWindowDays", review_target_days AS "reviewTargetDays",
                   review_inspections_per_year AS "reviewInspectionsPerYear",
                   review_inspection_months AS "reviewInspectionMonths",
                   default_inspection_months AS "defaultInspectionMonths",
                   followup_lead_days AS "followupLeadDays", portal_reviews AS "portalReviews",
                   publish_wording AS "publishWording", return_wording AS "returnWording"`,
        [1,
         dto.ratingSchemeOn !== undefined, dto.ratingSchemeOn === true || dto.ratingSchemeOn === 'true',
         dto.schemeName !== undefined, this.trim(dto.schemeName),
         five, four, three,
         dto.criticalPoints !== undefined, num(dto.criticalPoints),
         this.trim(dto.fiveStarLabel), this.trim(dto.fourStarLabel),
         this.trim(dto.threeStarLabel), this.trim(dto.noGradeLabel),
         dto.reviewWindowDays !== undefined, num(dto.reviewWindowDays),
         dto.reviewTargetDays !== undefined, num(dto.reviewTargetDays),
         dto.reviewInspectionsPerYear !== undefined, num(dto.reviewInspectionsPerYear),
         dto.reviewInspectionMonths !== undefined, num(dto.reviewInspectionMonths),
         dto.defaultInspectionMonths !== undefined, num(dto.defaultInspectionMonths),
         dto.followupLeadDays !== undefined, num(dto.followupLeadDays),
         dto.portalReviews !== undefined, dto.portalReviews === true || dto.portalReviews === 'true',
         dto.publishWording !== undefined, this.trim(dto.publishWording),
         dto.returnWording !== undefined, this.trim(dto.returnWording)])).rows;
      return row;
    });
  }

  // ===========================================================================
  // THE RISK CLASSES
  // ===========================================================================
  async riskClasses(council: string, q: any = {}) {
    return this.tenant.query(council,
      `SELECT c.id, c.code, c.name, c.priority_code AS "priorityCode",
              c.inspection_months AS "inspectionMonths", c.guidance,
              c.is_active AS "isActive", c.seq,
              (SELECT count(*)::int FROM property.premises p
                WHERE p.risk_class_id = c.id AND p.status <> 'closed') AS "premisesCount"
         FROM property.premises_risk_class c
        ${q.active === 'all' ? '' : 'WHERE c.is_active'}
        ORDER BY c.seq, c.name`);
  }

  /**
   * Create or correct a risk class.
   *
   * CHANGING THE MONTHS RESCHEDULES EVERY PREMISES IN THE CLASS, and says how
   * many in the response. A council that lengthens a cycle from six months to
   * twelve has just made half its program not due, and it should find that out
   * from the save rather than from the worklist going quiet.
   */
  async saveRiskClass(council: string, userId: string | null, officerName: string | null, dto: any) {
    const name = this.trim(dto.name);
    if (!dto.id && !name) throw new BadRequestException('Give the risk class a name.');
    const months = dto.inspectionMonths === undefined ? undefined
      : (dto.inspectionMonths === null || dto.inspectionMonths === '' ? null : Number(dto.inspectionMonths));
    if (months !== undefined && months !== null && !(months >= 1 && months <= 120)) {
      throw new BadRequestException('The months between inspections is between 1 and 120, or left blank for a class that is not on a cycle.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      let id = dto.id as string | undefined;
      if (!id) {
        const code = (this.trim(dto.code) || name!).toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 40);
        const [dup] = (await c.query(`SELECT name FROM property.premises_risk_class WHERE code = $1`, [code])).rows;
        if (dup) throw new ConflictException(`"${dup.name}" already uses the code ${code}. Give this one a code of its own.`);
        const [row] = (await c.query(
          `INSERT INTO property.premises_risk_class
             (code, name, priority_code, inspection_months, guidance, seq)
           VALUES ($1,$2,$3,$4,$5, COALESCE((SELECT max(seq) + 10 FROM property.premises_risk_class), 10))
           RETURNING id`,
          [code, name, this.trim(dto.priorityCode), months ?? null, this.trim(dto.guidance)])).rows;
        id = row.id;
      } else {
        const [before] = (await c.query(
          `SELECT inspection_months FROM property.premises_risk_class WHERE id = $1 FOR UPDATE`, [id])).rows;
        if (!before) throw new NotFoundException('That risk class is not in this council’s list.');
        await c.query(
          `UPDATE property.premises_risk_class SET
             name = COALESCE($2, name),
             priority_code = CASE WHEN $3::boolean THEN $4::text ELSE priority_code END,
             inspection_months = CASE WHEN $5::boolean THEN $6::int ELSE inspection_months END,
             guidance = CASE WHEN $7::boolean THEN $8::text ELSE guidance END,
             is_active = COALESCE($9, is_active), updated_at = now()
           WHERE id = $1`,
          [id, name, dto.priorityCode !== undefined, this.trim(dto.priorityCode),
           months !== undefined, months ?? null,
           dto.guidance !== undefined, this.trim(dto.guidance),
           dto.isActive === undefined ? null : (dto.isActive === true || dto.isActive === 'true')]);
      }
      /* The reschedule. Only where the months actually changed, and only for
         premises that have no override of their own, because an override is the
         council's decision about one premises and a class change must not
         quietly undo it. */
      let rescheduled = 0;
      if (months !== undefined) {
        const [{ n }] = (await c.query(
          `WITH touched AS (
             UPDATE property.premises p
                SET next_due_on = property.premises_next_due(p.id), updated_at = now()
              WHERE p.risk_class_id = $1 AND p.inspection_months_override IS NULL
                AND p.status <> 'closed'
              RETURNING 1)
           SELECT count(*)::int AS n FROM touched`, [id])).rows;
        rescheduled = Number(n);
      }
      return {
        ok: true, id, rescheduled,
        note: rescheduled
          ? `Saved. ${rescheduled} premises in this class ${rescheduled === 1 ? 'was' : 'were'} rescheduled from the new frequency. `
            + 'Any premises with a frequency of its own was left alone.'
          : 'Saved.',
      };
    });
  }

  // ===========================================================================
  // THE PREMISES REGISTER
  // ===========================================================================
  async list(council: string, q: any = {}) {
    const where: string[] = []; const params: any[] = [];
    if (q.kind) { params.push(q.kind); where.push(`p.premises_kind = $${params.length}`); }
    if (q.status) { params.push(q.status); where.push(`p.status = $${params.length}`); }
    else where.push(`p.status <> 'closed'`);
    if (q.riskClassId) { params.push(q.riskClassId); where.push(`p.risk_class_id = $${params.length}`); }
    if (q.customerId) { params.push(q.customerId); where.push(`p.customer_id = $${params.length}`); }
    if (q.propertyId) { params.push(q.propertyId); where.push(`p.property_id = $${params.length}`); }
    if (q.stars) { params.push(Number(q.stars)); where.push(`live.stars = $${params.length}`); }
    if (q.due === 'true') where.push(`p.next_due_on IS NOT NULL AND p.next_due_on < current_date`);
    if (q.unrated === 'true') where.push(`live.id IS NULL`);
    if (this.trim(q.search)) {
      params.push(`%${this.trim(q.search)}%`);
      where.push(`(p.trading_name ILIKE $${params.length} OR p.premises_number ILIKE $${params.length}
                   OR p.address_text ILIKE $${params.length} OR p.proprietor_name ILIKE $${params.length})`);
    }
    return this.tenant.query(council,
      `SELECT p.id, p.premises_number AS "premisesNumber", p.trading_name AS "tradingName",
              p.premises_kind AS "premisesKind", p.status, p.address_text AS "addressText",
              p.proprietor_name AS "proprietorName", p.next_due_on AS "nextDueOn",
              p.in_rating_scheme AS "inRatingScheme", p.publish_consent AS "publishConsent",
              c.name AS "riskClassName",
              COALESCE(p.inspection_months_override, c.inspection_months) AS "inspectionMonths",
              p.inspection_months_override IS NOT NULL AS "hasOverride",
              live.stars, live.rating_band AS "ratingBand", live.inspected_on AS "ratedOn",
              live.points,
              (SELECT max(i.inspected_on) FROM property.premises_inspection i
                WHERE i.premises_id = p.id) AS "lastInspectedOn",
              (SELECT count(*)::int FROM property.premises_inspection i WHERE i.premises_id = p.id) AS "inspections",
              prop.formatted_address AS "propertyAddress"
         FROM property.premises p
         LEFT JOIN property.premises_risk_class c ON c.id = p.risk_class_id
         LEFT JOIN property.property prop ON prop.id = p.property_id
         LEFT JOIN property.premises_inspection live
                ON live.premises_id = p.id AND live.stars IS NOT NULL AND live.rating_superseded_at IS NULL
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY p.next_due_on NULLS LAST, p.trading_name
        LIMIT 1000`, params);
  }

  async get(council: string, id: string) {
    const [p] = await this.tenant.query<any>(council,
      `SELECT p.*, c.name AS risk_class_name, c.inspection_months AS class_months,
              c.priority_code AS class_priority,
              prop.formatted_address AS property_address,
              cu.full_name AS customer_name,
              pm.permit_number, pm.status AS permit_status, pm.expiry_date AS permit_expiry
         FROM property.premises p
         LEFT JOIN property.premises_risk_class c ON c.id = p.risk_class_id
         LEFT JOIN property.property prop ON prop.id = p.property_id
         LEFT JOIN property.customer cu ON cu.id = p.customer_id
         LEFT JOIN property.permit pm ON pm.id = p.permit_id
        WHERE p.id = $1`, [id]);
    if (!p) throw new NotFoundException('That premises is not on this council’s register.');
    const [inspections, events, settings] = await Promise.all([
      this.tenant.query(council,
        `SELECT i.id, i.inspection_number AS "inspectionNumber", i.kind, i.announced,
                i.inspected_on AS "inspectedOn", i.officer_name AS "officerName",
                i.trading_name AS "tradingName", i.present_name AS "presentName", i.present_role AS "presentRole",
                i.points, i.critical_failure AS "criticalFailure", i.stars, i.rating_band AS "ratingBand",
                i.certificate_issued_at AS "certificateIssuedAt",
                i.certificate_returned_at AS "certificateReturnedAt",
                i.rating_superseded_at AS "ratingSupersededAt",
                i.next_due_on AS "nextDueOn", i.detail,
                i.order_id AS "orderId", o.order_number AS "orderNumber", o.stage AS "orderStage",
                i.infringement_id AS "infringementId", inf.notice_number AS "noticeNumber",
                i.fee_charge_id AS "feeChargeId", fc.charge_number AS "chargeNumber",
                fc.balance AS "chargeBalance", fc.status AS "chargeStatus",
                (SELECT count(*)::int FROM property.premises_inspection_item it
                  WHERE it.inspection_id = i.id) AS "itemCount",
                (SELECT count(*)::int FROM property.premises_rating_review r
                  WHERE r.inspection_id = i.id AND r.decided_at IS NULL) AS "openReviews"
           FROM property.premises_inspection i
           LEFT JOIN property.regulatory_order o ON o.id = i.order_id
           LEFT JOIN property.infringement inf ON inf.id = i.infringement_id
           LEFT JOIN property.fee_charge fc ON fc.id = i.fee_charge_id
          WHERE i.premises_id = $1 ORDER BY i.inspected_on DESC, i.created_at DESC`, [id]),
      this.tenant.query(council,
        `SELECT kind, detail, officer_name AS "officerName", created_at AS "at"
           FROM property.premises_event WHERE premises_id = $1 ORDER BY created_at`, [id]),
      this.settings(council),
    ]);
    const live = (inspections as any[]).find((i) => i.stars !== null && !i.ratingSupersededAt) || null;
    return {
      id: p.id, premisesNumber: p.premises_number, tradingName: p.trading_name,
      premisesKind: p.premises_kind, status: p.status,
      propertyId: p.property_id, propertyAddress: p.property_address, addressText: p.address_text,
      customerId: p.customer_id, customerName: p.customer_name,
      proprietorName: p.proprietor_name, abn: p.abn,
      permitId: p.permit_id, permitNumber: p.permit_number, permitStatus: p.permit_status,
      permitExpiry: p.permit_expiry,
      riskClassId: p.risk_class_id, riskClassName: p.risk_class_name,
      classMonths: p.class_months, classPriority: p.class_priority,
      inspectionMonthsOverride: p.inspection_months_override,
      effectiveMonths: p.inspection_months_override ?? p.class_months,
      inRatingScheme: p.in_rating_scheme, publishConsent: p.publish_consent,
      nextDueOn: p.next_due_on, openedOn: p.opened_on, closedOn: p.closed_on,
      notes: p.notes,
      liveRating: live ? { stars: live.stars, band: live.ratingBand, points: live.points, on: live.inspectedOn } : null,
      inspections, events,
      settings,
    };
  }

  /**
   * Add a premises to the register.
   *
   * THE FIRST ROUTINE INSPECTION IS DUE FROM THE DAY IT OPENS, not a cycle
   * later: a new food business is the one a council most wants to see early,
   * and a product that scheduled it a year out would have the officer arrive
   * after it had been trading for a year.
   */
  async create(council: string, userId: string | null, officerName: string | null, dto: any) {
    const name = this.trim(dto.tradingName);
    if (!name) throw new BadRequestException('Give the premises its trading name, which is the name on the door.');
    const kind = this.trim(dto.premisesKind) || 'food_retail';
    if (!dto.propertyId && !this.trim(dto.addressText)) {
      throw new BadRequestException(
        'Say where it is: choose a property, or type the address. A mobile food vehicle has no property, which is '
        + 'why the address can be typed, but a premises nobody can find is a premises nobody inspects.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [s] = (await c.query(
        `SELECT default_inspection_months FROM property.premises_settings WHERE id = 1`)).rows;
      let months: number | null = null;
      if (dto.riskClassId) {
        const [rc] = (await c.query(
          `SELECT inspection_months FROM property.premises_risk_class WHERE id = $1`, [dto.riskClassId])).rows;
        if (!rc) throw new NotFoundException('That risk class is not in this council’s list.');
        months = rc.inspection_months;
      }
      const override = dto.inspectionMonthsOverride ? Number(dto.inspectionMonthsOverride) : null;
      const num = (await c.query(`SELECT meta.next_sequence_value('PREMISES_NUMBER') AS v`)).rows[0].v;
      const [ins] = (await c.query(
        `INSERT INTO property.premises
           (premises_number, trading_name, premises_kind, property_id, address_text, customer_id,
            proprietor_name, abn, permit_id, risk_class_id, status, opened_on,
            in_rating_scheme, publish_consent, inspection_months_override, notes, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, COALESCE($12::date, current_date),
                 $13,$14,$15,$16,$17)
         RETURNING id`,
        [num, name, kind, dto.propertyId || null, this.trim(dto.addressText), dto.customerId || null,
         this.trim(dto.proprietorName), this.trim(dto.abn), dto.permitId || null,
         dto.riskClassId || null, this.trim(dto.status) || 'active', this.trim(dto.openedOn),
         dto.inRatingScheme === true || dto.inRatingScheme === 'true',
         dto.publishConsent === true || dto.publishConsent === 'true',
         override, this.trim(dto.notes), userId])).rows;
      /* The due date is set by the one rule rather than typed in beside the
         insert, which is how a premises in a class the council deliberately
         keeps OFF the cycle used to come out of here with a due date on it. */
      const [row] = (await c.query(
        `UPDATE property.premises SET next_due_on = property.premises_next_due(id) WHERE id = $1
         RETURNING id, premises_number AS "premisesNumber", next_due_on AS "nextDueOn"`, [ins.id])).rows;
      const [eff] = (await c.query(
        `SELECT property.premises_effective_months($1) AS m`, [row.id])).rows;
      await this.event(c, row.id, 'registered',
        `${name} added to the register.`
        + (eff?.m
          ? ` Routine inspections every ${eff.m} months, the first due from the day it opened, because a new business`
            + ' is the one to see early.'
          : ' It is in a class with no inspection cycle, so it will never become due and will never be overdue. The'
            + ' worklist reports it as one of those rather than hiding it.'),
        userId, officerName);
      return {
        ...row,
        inspectionMonths: eff?.m ?? null,
        classMonths: months ?? null,
        defaultMonths: Number(s?.default_inspection_months ?? 12),
      };
    });
  }

  async update(council: string, userId: string | null, officerName: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      const [p] = (await c.query(
        `SELECT id, trading_name, status, risk_class_id, inspection_months_override
           FROM property.premises WHERE id = $1 FOR UPDATE`, [id])).rows;
      if (!p) throw new NotFoundException('That premises is not on this council’s register.');
      const closing = this.trim(dto.status) === 'closed' && p.status !== 'closed';
      if (closing && !this.trim(dto.closedOn)) {
        throw new BadRequestException(
          'Give the date the premises closed. The whole file is disposed of seven years after that date, so a '
          + 'closure with no date is a file with no retention clock on it.');
      }
      const override = dto.inspectionMonthsOverride === undefined ? undefined
        : (dto.inspectionMonthsOverride === null || dto.inspectionMonthsOverride === ''
            ? null : Number(dto.inspectionMonthsOverride));
      await c.query(
        `UPDATE property.premises SET
           trading_name = COALESCE($2, trading_name),
           premises_kind = COALESCE($3, premises_kind),
           property_id = CASE WHEN $4::boolean THEN $5::uuid ELSE property_id END,
           address_text = CASE WHEN $6::boolean THEN $7::text ELSE address_text END,
           customer_id = CASE WHEN $8::boolean THEN $9::uuid ELSE customer_id END,
           proprietor_name = CASE WHEN $10::boolean THEN $11::text ELSE proprietor_name END,
           abn = CASE WHEN $12::boolean THEN $13::text ELSE abn END,
           permit_id = CASE WHEN $14::boolean THEN $15::uuid ELSE permit_id END,
           risk_class_id = CASE WHEN $16::boolean THEN $17::uuid ELSE risk_class_id END,
           status = COALESCE($18, status),
           closed_on = CASE WHEN $19::boolean THEN $20::date ELSE closed_on END,
           in_rating_scheme = COALESCE($21, in_rating_scheme),
           publish_consent = COALESCE($22, publish_consent),
           inspection_months_override = CASE WHEN $23::boolean THEN $24::int ELSE inspection_months_override END,
           notes = CASE WHEN $25::boolean THEN $26::text ELSE notes END,
           updated_at = now()
         WHERE id = $1`,
        [id, this.trim(dto.tradingName), this.trim(dto.premisesKind),
         dto.propertyId !== undefined, dto.propertyId || null,
         dto.addressText !== undefined, this.trim(dto.addressText),
         dto.customerId !== undefined, dto.customerId || null,
         dto.proprietorName !== undefined, this.trim(dto.proprietorName),
         dto.abn !== undefined, this.trim(dto.abn),
         dto.permitId !== undefined, dto.permitId || null,
         dto.riskClassId !== undefined, dto.riskClassId || null,
         this.trim(dto.status),
         dto.closedOn !== undefined || closing, this.trim(dto.closedOn),
         dto.inRatingScheme === undefined ? null : (dto.inRatingScheme === true || dto.inRatingScheme === 'true'),
         dto.publishConsent === undefined ? null : (dto.publishConsent === true || dto.publishConsent === 'true'),
         override !== undefined, override ?? null,
         dto.notes !== undefined, this.trim(dto.notes)]);
      /* A PREMISES THAT HAS CLOSED COMES OFF THE PROGRAM, and its rating stops
         being a live rating: a certificate on the window of an empty shop is a
         council vouching for a business that is not there. */
      if (closing) {
        await c.query(
          `UPDATE property.premises SET next_due_on = NULL, publish_consent = false WHERE id = $1`, [id]);
        await c.query(
          `UPDATE property.premises_inspection
              SET rating_superseded_at = now(), updated_at = now()
            WHERE premises_id = $1 AND stars IS NOT NULL AND rating_superseded_at IS NULL`, [id]);
        await this.event(c, id, 'closed',
          `Premises closed on ${this.trim(dto.closedOn)}. It comes off the inspection program and its rating is no `
          + 'longer current, because a certificate in the window of an empty shop is the council vouching for a '
          + 'business that is not there.', userId, officerName);
      } else if (dto.riskClassId !== undefined || override !== undefined) {
        await this.reschedule(c, id);
        await this.event(c, id, 'note', 'The inspection frequency for this premises was changed.', userId, officerName);
      }
      return { ok: true };
    });
  }

  /**
   * Recompute when this premises is next due.
   *
   * The rule itself is `property.premises_next_due()`, in migration 0321, with
   * the four-way reasoning written beside it. It is in the database rather than
   * here because FOUR things move this date — adding a premises, inspecting it,
   * changing its class or its own frequency, and changing the months on a class
   * several hundred premises are in — and the last of those is a set-based
   * update over all of them that cannot call a method. Four copies of a rule
   * whose failure mode is silence is four chances for a register to stop
   * producing work.
   */
  private async reschedule(c: any, premisesId: string) {
    await c.query(
      `UPDATE property.premises
          SET next_due_on = property.premises_next_due(id), updated_at = now()
        WHERE id = $1`, [premisesId]);
  }

  // ===========================================================================
  // THE INSPECTION
  // ===========================================================================
  /**
   * Record a visit.
   *
   * It is created with NO ITEMS and therefore a clean score, and the officer
   * adds what they found. That order matters: an inspection that found nothing
   * is the commonest outcome and should take one action, and a form that made an
   * officer tick forty compliant boxes to record a clean premises is a form
   * that gets filled in afterwards from memory.
   *
   * A RATING REVIEW INSPECTION IS REFUSED UNTIL IT IS PAID FOR, because the
   * business asked for it. That is the one condition on a visit in this module
   * and it is the council's own rule, so it is checked against the charge rather
   * than against a tick.
   */
  async inspect(council: string, userId: string | null, officerName: string | null,
                premisesId: string, dto: any) {
    const kind = this.trim(dto.kind) || 'routine';
    if (!KINDS.includes(kind)) {
      throw new BadRequestException('The kind of visit is routine, initial, a re-inspection, a rating review, a complaint visit or a follow-up.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [p] = (await c.query(
        `SELECT p.*, rc.inspection_months AS class_months
           FROM property.premises p
           LEFT JOIN property.premises_risk_class rc ON rc.id = p.risk_class_id
          WHERE p.id = $1 FOR UPDATE OF p`, [premisesId])).rows;
      if (!p) throw new NotFoundException('That premises is not on this council’s register.');
      if (p.status === 'closed') {
        throw new ConflictException(
          `${p.trading_name} is recorded as closed. If it has reopened, change its status first: an inspection of a `
          + 'closed premises is a premises that was never closed.');
      }
      const [s] = (await c.query(`SELECT * FROM property.premises_settings WHERE id = 1`)).rows;
      if (kind === 'rating_review') {
        /* PAID FIRST. The business asked for this one. */
        const paid = this.trim(dto.feeChargeId);
        if (!paid) {
          throw new ConflictException(
            'A rating review inspection is paid for before it happens, because the business asked for it. Raise the '
            + 'rating review fee against them and record the charge here. The rating may also go DOWN as a result, '
            + 'which the business is told before it pays.');
        }
        const [fc] = (await c.query(
          `SELECT charge_number, status, balance FROM property.fee_charge WHERE id = $1`, [paid])).rows;
        if (!fc) throw new NotFoundException('That charge is not in the ledger.');
        if (Number(fc.balance) > 0 && fc.status !== 'waived') {
          throw new ConflictException(
            `${fc.charge_number} still has $${Number(fc.balance).toFixed(2)} outstanding. A rating review inspection `
            + 'is paid for before it happens. Take the payment, or waive the fee deliberately, and then record the '
            + 'visit.');
        }
      }
      const num = (await c.query(`SELECT meta.next_sequence_value('INSPECTION_NUMBER') AS v`)).rows[0].v;
      const months = p.inspection_months_override ?? p.class_months;
      const [row] = (await c.query(
        `INSERT INTO property.premises_inspection
           (inspection_number, premises_id, kind, announced, inspected_on, officer_id, officer_name,
            trading_name, proprietor_name, present_name, present_role, detail, notes,
            fee_charge_id, created_by)
         VALUES ($1,$2,$3,$4, COALESCE($5::date, current_date),$6,$7,$8,$9,$10,$11,$12,$13,$14,$6)
         RETURNING id, inspection_number AS "inspectionNumber"`,
        [num, premisesId, kind,
         dto.announced === true || dto.announced === 'true',
         this.trim(dto.inspectedOn), userId, this.trim(dto.officerName) || officerName,
         p.trading_name, p.proprietor_name,
         this.trim(dto.presentName), this.trim(dto.presentRole),
         this.trim(dto.detail), this.trim(dto.notes), this.trim(dto.feeChargeId)])).rows;
      /* ---- THE ORDER OF THESE THREE IS LOAD-BEARING ----------------------
         SUPERSEDE FIRST, THEN SCORE. `uq_premises_live_rating` is a partial
         unique index on (premises_id) WHERE stars IS NOT NULL AND
         rating_superseded_at IS NULL, and it is not deferred. Scoring the new
         row before clearing the old one therefore puts TWO live ratings in the
         index for the length of one statement, and the second rating-bearing
         inspection a council ever records dies on a constraint name. It did:
         the suite caught it on the second routine visit to the same premises.

         The rule this is the third instance of in this product: when a
         constraint forbids a STATE, the writes have to be ordered so that state
         never exists, not merely so that it is gone by the end of the
         transaction.

         AND IT IS GUARDED ON WHETHER THIS VISIT WILL ACTUALLY RATE, computed
         the same way `rescore` computes it. A council that has switched the
         rating scheme off is a council whose next inspection produces no
         rating, and superseding on it would quietly strip the ratings its
         businesses are still displaying. */
      const willRate = RATES.includes(kind) && s?.rating_scheme_on !== false;
      if (willRate) await this.supersede(c, premisesId, row.id);
      const score = await this.rescore(c, row.id);
      /* A rating-bearing visit also resets the cycle. The supersession above
         happens here rather than when the certificate is issued, because the
         scheme's own rule is that the previous certificate stops being current
         when the next inspection happens, whatever the council then decides to
         print. */
      if (willRate && kind !== 'rating_review') {
        await this.reschedule(c, premisesId);
        const [after] = (await c.query(`SELECT next_due_on FROM property.premises WHERE id = $1`, [premisesId])).rows;
        await c.query(`UPDATE property.premises_inspection SET next_due_on = $2 WHERE id = $1`,
          [row.id, after?.next_due_on || null]);
      }
      await this.event(c, premisesId, 'inspected',
        `${kind.replace('_', ' ')} inspection ${row.inspectionNumber}`
        + (score.stars === null ? ' recorded.' : `: ${score.points} point${score.points === 1 ? '' : 's'}`
          + `${score.critical ? ' WITH A CRITICAL FAILURE' : ''}, ${score.stars === 0 ? 'no grade' : `${score.stars} stars`}.`),
        userId, officerName);
      return {
        ...row, ...score, kind,
        reviewWindowDays: Number(s?.review_window_days ?? 7),
        note: 'Recorded with a clean score. Add what you found: the points and the rating follow from the items and '
          + 'are never typed.',
      };
    });
  }

  /** Mark the previous live rating as superseded by this one, and record that
   *  its certificate is no longer current. */
  private async supersede(c: any, premisesId: string, byInspectionId: string) {
    const [old] = (await c.query(
      `UPDATE property.premises_inspection
          SET rating_superseded_at = now(), rating_superseded_by = $2, updated_at = now()
        WHERE premises_id = $1 AND stars IS NOT NULL AND rating_superseded_at IS NULL AND id <> $2
        RETURNING id, inspection_number, stars, certificate_issued_at`, [premisesId, byInspectionId])).rows;
    return old || null;
  }

  /** What one inspection found, with its items grouped by heading. */
  async inspection(council: string, id: string) {
    const [i] = await this.tenant.query<any>(council,
      `SELECT i.*, p.trading_name AS current_trading_name, p.premises_number, p.id AS premises,
              p.in_rating_scheme, p.address_text, prop.formatted_address AS property_address,
              o.order_number, o.stage AS order_stage, inf.notice_number,
              fc.charge_number, fc.balance AS charge_balance, fc.status AS charge_status
         FROM property.premises_inspection i
         JOIN property.premises p ON p.id = i.premises_id
         LEFT JOIN property.property prop ON prop.id = p.property_id
         LEFT JOIN property.regulatory_order o ON o.id = i.order_id
         LEFT JOIN property.infringement inf ON inf.id = i.infringement_id
         LEFT JOIN property.fee_charge fc ON fc.id = i.fee_charge_id
        WHERE i.id = $1`, [id]);
    if (!i) throw new NotFoundException('That inspection is not on this council’s register.');
    const [items, reviews, settings] = await Promise.all([
      this.tenant.query(council,
        `SELECT id, area_code AS "areaCode", detail, points, is_critical AS "isCritical",
                rectify_by AS "rectifyBy", rectified_on AS "rectifiedOn"
           FROM property.premises_inspection_item WHERE inspection_id = $1
          ORDER BY is_critical DESC, points DESC, created_at`, [id]),
      this.tenant.query(council,
        `SELECT id, requested_at AS "requestedAt", requested_by_name AS "requestedByName", ground,
                submission, decided_at AS "decidedAt", decided_by_name AS "decidedByName",
                outcome, new_stars AS "newStars", new_points AS "newPoints", reasons
           FROM property.premises_rating_review WHERE inspection_id = $1 ORDER BY requested_at`, [id]),
      this.settings(council),
    ]);
    const s: any = settings;
    const closes = i.inspected_on
      ? new Date(new Date(i.inspected_on).getTime() + Number(s.reviewWindowDays || 7) * 86400000)
          .toISOString().slice(0, 10)
      : null;
    return {
      id: i.id, inspectionNumber: i.inspection_number, premisesId: i.premises_id,
      premisesNumber: i.premises_number, currentTradingName: i.current_trading_name,
      inRatingScheme: i.in_rating_scheme,
      address: i.property_address || i.address_text,
      kind: i.kind, announced: i.announced, inspectedOn: i.inspected_on,
      officerName: i.officer_name,
      /* THE SNAPSHOT, SHOWN AS THE SNAPSHOT. Where the business has changed
         hands the screen shows both, because a report that silently used
         today's name would put the current proprietor's business in a story
         about somebody else's. */
      tradingName: i.trading_name, proprietorName: i.proprietor_name,
      nameChanged: !!i.trading_name && i.trading_name !== i.current_trading_name,
      presentName: i.present_name, presentRole: i.present_role,
      points: i.points, criticalFailure: i.critical_failure,
      stars: i.stars, ratingBand: i.rating_band,
      certificateIssuedAt: i.certificate_issued_at,
      certificateReturnedAt: i.certificate_returned_at,
      ratingSupersededAt: i.rating_superseded_at,
      nextDueOn: i.next_due_on, detail: i.detail, notes: i.notes,
      orderId: i.order_id, orderNumber: i.order_number, orderStage: i.order_stage,
      infringementId: i.infringement_id, noticeNumber: i.notice_number,
      feeChargeId: i.fee_charge_id, chargeNumber: i.charge_number,
      chargeBalance: i.charge_balance, chargeStatus: i.charge_status,
      items, reviews,
      areas: ASSESSMENT_AREAS,
      reviewClosesOn: closes,
      reviewOpen: !!closes && closes >= new Date().toISOString().slice(0, 10),
      settings,
    };
  }

  /**
   * Record one thing found, and rescore.
   *
   * THE POINTS COME FROM THE OFFICER AND THE CRITICAL FLAG IS COMPUTED AS WELL
   * AS GIVEN. An item at or above the council's critical figure is critical
   * whatever anybody ticked, which is enforced in `rescore` rather than here so
   * that it also applies to an item edited down afterwards.
   */
  async addItem(council: string, userId: string | null, officerName: string | null,
                inspectionId: string, dto: any) {
    const area = this.trim(dto.areaCode);
    const detail = this.trim(dto.detail);
    if (!area || !AREA(area)) {
      throw new BadRequestException(
        `The heading is one of the assessment's own: ${ASSESSMENT_AREAS.map((a) => a.label).join(', ')}.`);
    }
    if (!detail) {
      throw new BadRequestException(
        'Say what was found. A point scored against a business with nothing written about it is a point nobody can '
        + 'defend on a review, and the review is of the score.');
    }
    const points = Number(dto.points);
    if (!Number.isFinite(points) || points < 0 || points > 100) {
      throw new BadRequestException('Give the points for this item, between 0 and 100.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [i] = (await c.query(
        `SELECT id, premises_id, inspection_number, stars, rating_superseded_at
           FROM property.premises_inspection WHERE id = $1 FOR UPDATE`, [inspectionId])).rows;
      if (!i) throw new NotFoundException('That inspection is not on this council’s register.');
      /* A SUPERSEDED RATING IS HISTORY. Editing the items under an inspection
         whose rating has already been replaced would change a score the council
         published and the business displayed, retrospectively, with no record
         that it had. */
      if (i.rating_superseded_at) {
        throw new ConflictException(
          `${i.inspection_number} has been superseded by a later inspection, so its score is history and is not `
          + 'edited. If what was found then was wrong, record it on the current inspection or on a review.');
      }
      const [open] = (await c.query(
        `SELECT id FROM property.premises_rating_review WHERE inspection_id = $1 AND decided_at IS NULL`,
        [inspectionId])).rows;
      if (open) {
        throw new ConflictException(
          'A review of this score is open. Changing the items under it while the business is waiting for an answer '
          + 'is deciding the review without recording a decision. Decide the review, and the decision is what moves '
          + 'the score.');
      }
      await c.query(
        `INSERT INTO property.premises_inspection_item
           (inspection_id, area_code, detail, points, is_critical, rectify_by)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [inspectionId, area, detail, points,
         dto.isCritical === true || dto.isCritical === 'true', this.trim(dto.rectifyBy)]);
      const score = await this.rescore(c, inspectionId);
      return {
        ok: true, ...score,
        note: score.stars === 0 && score.critical
          ? 'Recorded. THIS IS NOW A CRITICAL FAILURE, so the rating is no grade and no certificate can be issued, '
            + 'whatever the total comes to.'
          : 'Recorded, and the score has been recalculated.',
      };
    });
  }

  async removeItem(council: string, userId: string | null, officerName: string | null, itemId: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const [it] = (await c.query(
        `SELECT i.id, i.inspection_id, i.detail, insp.rating_superseded_at, insp.inspection_number
           FROM property.premises_inspection_item i
           JOIN property.premises_inspection insp ON insp.id = i.inspection_id
          WHERE i.id = $1`, [itemId])).rows;
      if (!it) throw new NotFoundException('That item is not on this council’s register.');
      if (it.rating_superseded_at) {
        throw new ConflictException(
          `${it.inspection_number} has been superseded by a later inspection, so its score is history and is not edited.`);
      }
      await c.query(`DELETE FROM property.premises_inspection_item WHERE id = $1`, [itemId]);
      const score = await this.rescore(c, it.inspection_id);
      return { ok: true, ...score };
    });
  }

  /** The business has put one of the items right. */
  async rectifyItem(council: string, userId: string | null, officerName: string | null,
                    itemId: string, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      const [it] = (await c.query(
        `SELECT i.id, i.inspection_id, insp.premises_id, i.detail
           FROM property.premises_inspection_item i
           JOIN property.premises_inspection insp ON insp.id = i.inspection_id
          WHERE i.id = $1`, [itemId])).rows;
      if (!it) throw new NotFoundException('That item is not on this council’s register.');
      await c.query(
        `UPDATE property.premises_inspection_item
            SET rectified_on = COALESCE($2::date, current_date), updated_at = now() WHERE id = $1`,
        [itemId, this.trim(dto.rectifiedOn)]);
      /* RECTIFYING AN ITEM DOES NOT CHANGE THE SCORE, and that is the point
         worth a comment. The rating records what was found on the day; a
         business that fixes something afterwards has not changed what was found,
         and the way to a better rating is the next inspection. A product that
         moved the score as items were ticked off would let a business talk its
         way to five stars over the telephone. */
      await this.event(c, it.premises_id, 'rectified',
        `Put right: ${it.detail} The score for the inspection is unchanged, because it records what was found on the day.`,
        userId, officerName);
      return {
        ok: true,
        note: 'Recorded. The rating is unchanged: it records what was found on the day, and the way to a better one '
          + 'is the next inspection.',
      };
    });
  }

  /**
   * Issue the certificate.
   *
   * REFUSED FOR NO GRADE, which is the scheme's own rule and the reason the
   * rule exists: a premises that did not reach the pass mark gets no
   * certificate at all, rather than one saying it scored badly.
   */
  async issueCertificate(council: string, userId: string | null, officerName: string | null, inspectionId: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const [i] = (await c.query(
        `SELECT i.*, p.trading_name, p.in_rating_scheme
           FROM property.premises_inspection i JOIN property.premises p ON p.id = i.premises_id
          WHERE i.id = $1 FOR UPDATE OF i`, [inspectionId])).rows;
      if (!i) throw new NotFoundException('That inspection is not on this council’s register.');
      if (!i.in_rating_scheme) {
        throw new ConflictException(
          `${i.trading_name} is not in the rating scheme, so there is no certificate to issue. A premises outside the `
          + 'scheme is still inspected and still scored; what it does not get is a certificate.');
      }
      if (i.stars === null) {
        throw new ConflictException(
          `A ${String(i.kind).replace('_', ' ')} visit does not produce a rating, so there is no certificate to issue.`);
      }
      if (Number(i.stars) === 0) {
        throw new ConflictException(
          'This inspection scored no grade, so no certificate is issued. That is the scheme’s own rule and it is the '
          + 'reason the rule exists: a premises below the pass mark gets no certificate rather than one saying it did '
          + 'badly. The way to a certificate is the next inspection.');
      }
      if (i.rating_superseded_at) {
        throw new ConflictException(
          'This rating has been superseded by a later inspection, so it is no longer the current one and a '
          + 'certificate for it would be out of date the day it was printed.');
      }
      if (i.certificate_issued_at) {
        throw new ConflictException(`The certificate for ${i.inspection_number} was already issued.`);
      }
      await c.query(
        `UPDATE property.premises_inspection SET certificate_issued_at = now(), updated_at = now() WHERE id = $1`,
        [inspectionId]);
      await this.event(c, i.premises_id, 'certificate',
        `Certificate issued for ${i.stars} stars (${i.rating_band}). It is displayed until the next inspection: there `
        + 'is no expiry date on it, because the next inspection is what replaces it.', userId, officerName);
      return {
        ok: true, stars: i.stars, band: i.rating_band,
        note: 'Issued. It is displayed until the next inspection rather than for a term, so there is no expiry date '
          + 'to print on it.',
      };
    });
  }

  /** The business has handed its certificate back, which happens when a later
   *  inspection took the rating away. */
  async returnCertificate(council: string, userId: string | null, officerName: string | null, inspectionId: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const [i] = (await c.query(
        `SELECT id, premises_id, inspection_number, certificate_issued_at, certificate_returned_at
           FROM property.premises_inspection WHERE id = $1 FOR UPDATE`, [inspectionId])).rows;
      if (!i) throw new NotFoundException('That inspection is not on this council’s register.');
      if (!i.certificate_issued_at) throw new ConflictException('No certificate was issued for that inspection.');
      if (i.certificate_returned_at) throw new ConflictException('That certificate is already recorded as returned.');
      await c.query(
        `UPDATE property.premises_inspection SET certificate_returned_at = now(), updated_at = now() WHERE id = $1`,
        [inspectionId]);
      await this.event(c, i.premises_id, 'certificate_returned',
        `The certificate from ${i.inspection_number} was returned.`, userId, officerName);
      return { ok: true };
    });
  }

  /** Link the order that followed: an improvement notice or a prohibition. */
  async linkOrder(council: string, userId: string | null, officerName: string | null,
                  inspectionId: string, dto: any) {
    const ref = this.trim(dto.orderNumber);
    if (!ref) throw new BadRequestException('Give the order number, as it was given in Orders & Notices.');
    return this.tenant.withUser(council, userId, async (c) => {
      const [i] = (await c.query(
        `SELECT id, premises_id, inspection_number, order_id FROM property.premises_inspection
          WHERE id = $1 FOR UPDATE`, [inspectionId])).rows;
      if (!i) throw new NotFoundException('That inspection is not on this council’s register.');
      if (i.order_id) throw new ConflictException('An order is already recorded against this inspection.');
      const [o] = (await c.query(
        `SELECT id, order_number, stage FROM property.regulatory_order
          WHERE upper(order_number) = upper($1)`, [ref])).rows;
      if (!o) {
        throw new NotFoundException(
          `No order numbered ${ref} is in the register. An improvement notice and a prohibition order are regulatory `
          + 'orders: give them in Orders & Notices, where the provision is a catalogue row the council has confirmed '
          + 'against the Act and the notice of intention and the period for compliance are part of the process. They '
          + 'are not written from here.');
      }
      await c.query(`UPDATE property.premises_inspection SET order_id = $2, updated_at = now() WHERE id = $1`,
        [inspectionId, o.id]);
      await this.event(c, i.premises_id, 'order',
        `Order ${o.order_number} was given following ${i.inspection_number}.`, userId, officerName);
      return { ok: true, orderNumber: o.order_number, stage: o.stage };
    });
  }

  /** Link the penalty notice that followed. */
  async linkNotice(council: string, userId: string | null, officerName: string | null,
                   inspectionId: string, dto: any) {
    const ref = this.trim(dto.noticeNumber);
    if (!ref) throw new BadRequestException('Give the penalty notice number, as it was issued in Penalty Notices.');
    return this.tenant.withUser(council, userId, async (c) => {
      const [i] = (await c.query(
        `SELECT id, premises_id, inspection_number, infringement_id FROM property.premises_inspection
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
      await c.query(`UPDATE property.premises_inspection SET infringement_id = $2, updated_at = now() WHERE id = $1`,
        [inspectionId, n.id]);
      await this.event(c, i.premises_id, 'penalty',
        `Penalty notice ${n.notice_number} was issued following ${i.inspection_number}. iConciergeCRM transmits nothing to `
        + 'Revenue NSW, and it does not publish anybody: the NSW Food Authority keeps its own register of penalised '
        + 'businesses and that is the Food Authority’s.', userId, officerName);
      return { ok: true, noticeNumber: n.notice_number };
    });
  }

  /**
   * Refuse a charge whose fee has no figure adopted for this financial year,
   * and say where the figure goes.
   *
   * WHY THIS IS HERE RATHER THAN LEFT TO THE FEE SERVICE. Every fee in this
   * module ships with NO AMOUNT, deliberately: a re-inspection fee and a rating
   * review fee are the council's own adopted fees, and a figure built into a
   * product is one nobody adopted. The fee service's own refusal is correct and
   * is written for somebody standing in Fees & Charges — "this fee has no amount
   * set for the selected year" — which means nothing to an officer who has just
   * come back from a kitchen and pressed "charge the visit". So the refusal is
   * said again here, in the words that tell them what to do and who does it.
   */
  private async assertPriced(c: any, feeId: string, feeCode: string, fy: any): Promise<void> {
    if (!fy?.id) {
      throw new ConflictException(
        'This council has no current financial year, so no charge can be raised against one. Set the year up in '
        + 'Finance before charging anything.');
    }
    const [row] = (await c.query(
      `SELECT COALESCE(fs.amount_inc_gst, fs.amount) AS amount
         FROM property.fee_schedule fs
        WHERE fs.fee_id = $1 AND fs.financial_year_id = $2`, [feeId, fy.id])).rows;
    if (row && row.amount !== null && row.amount !== undefined) return;
    throw new ConflictException(
      `${feeCode} has no amount adopted for ${fy.label || 'this financial year'}, so there is nothing for the charge `
      + 'to be raised at. Every fee in this module ships with no figure on purpose: a re-inspection fee and a rating '
      + 'review fee are the council’s own adopted fees, and an amount built into a product is one nobody adopted. '
      + 'Put this year’s figure against it in Fees & Charges, under Environmental Health & Food, and then charge the '
      + 'visit. The Modules screen counts how many of this module’s fees are ready.');
  }

  /** The fee for a visit the business made necessary, or asked for. */
  async chargeInspection(council: string, userId: string | null, officerName: string | null,
                         inspectionId: string, dto: any) {
    const feeCode = this.trim(dto.feeCode) || 'HEALTH_REINSPECTION';
    return this.tenant.withUser(council, userId, async (c) => {
      const [i] = (await c.query(
        `SELECT i.id, i.premises_id, i.inspection_number, i.fee_charge_id, i.kind,
                p.customer_id, p.trading_name
           FROM property.premises_inspection i JOIN property.premises p ON p.id = i.premises_id
          WHERE i.id = $1 FOR UPDATE OF i`, [inspectionId])).rows;
      if (!i) throw new NotFoundException('That inspection is not on this council’s register.');
      if (i.fee_charge_id) {
        const [fc] = (await c.query(`SELECT charge_number FROM property.fee_charge WHERE id = $1`, [i.fee_charge_id])).rows;
        throw new ConflictException(`This visit has already been charged as ${fc?.charge_number}.`);
      }
      if (!i.customer_id) {
        throw new ConflictException(
          `${i.trading_name} is not linked to a record on the customer register, so there is nobody to send the `
          + 'charge to. Link the proprietor to a customer record on the premises first.');
      }
      const [fee] = (await c.query(
        `SELECT id FROM property.fee WHERE fee_code = $1 AND is_active`, [feeCode])).rows;
      if (!fee) {
        throw new ConflictException(
          `The fee ${feeCode} is not set up in Fees and Charges, so there is nothing for the charge to post against.`);
      }
      const [fy] = (await c.query(`SELECT id, label FROM property.financial_year WHERE is_current LIMIT 1`)).rows;
      await this.assertPriced(c, fee.id, feeCode, fy);
      const quote = await this.fees.quoteFee(council, fee.id, 1, fy?.id);
      const charge = await this.fees.raiseFeeOn(c, userId, {
        feeId: fee.id, customerId: i.customer_id, moduleCode: 'health', sourceRecordId: i.id,
        regarding: `${i.inspection_number} · ${i.trading_name}`,
      }, fy?.id || null, quote);
      await c.query(`UPDATE property.premises_inspection SET fee_charge_id = $2, updated_at = now() WHERE id = $1`,
        [i.id, charge.id]);
      await this.event(c, i.premises_id, 'charged',
        `${charge.chargeNumber} raised for ${i.inspection_number}.`, userId, officerName);
      return { ok: true, chargeId: charge.id, chargeNumber: charge.chargeNumber, amount: charge.total };
    });
  }

  /**
   * Raise the fee for a rating review inspection the business has asked for,
   * BEFORE it happens.
   *
   * Its own method rather than a parameter on the one above, because it is a
   * different transaction: the business is buying a visit it may regret, and
   * the response says so in the words the counter should use.
   */
  async chargeRatingReview(council: string, userId: string | null, officerName: string | null,
                           premisesId: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const [p] = (await c.query(
        `SELECT id, trading_name, customer_id, in_rating_scheme FROM property.premises
          WHERE id = $1 FOR UPDATE`, [premisesId])).rows;
      if (!p) throw new NotFoundException('That premises is not on this council’s register.');
      if (!p.in_rating_scheme) {
        throw new ConflictException(`${p.trading_name} is not in the rating scheme, so there is no rating to review.`);
      }
      if (!p.customer_id) {
        throw new ConflictException(
          `${p.trading_name} is not linked to a record on the customer register, so the fee cannot be raised against `
          + 'anybody. Link the proprietor first.');
      }
      const [s] = (await c.query(
        `SELECT review_inspections_per_year, review_inspection_months FROM property.premises_settings WHERE id = 1`)).rows;
      const limit = Number(s?.review_inspections_per_year ?? 1);
      const [{ used }] = (await c.query(
        `SELECT count(*)::int AS used FROM property.premises_inspection i
           JOIN property.financial_year fy ON fy.is_current
          WHERE i.premises_id = $1 AND i.kind = 'rating_review'
            AND i.inspected_on BETWEEN fy.start_date AND fy.end_date`, [premisesId])).rows;
      if (limit > 0 && Number(used) >= limit) {
        throw new ConflictException(
          `${p.trading_name} has already had ${used} rating review inspection${Number(used) === 1 ? '' : 's'} this `
          + `financial year, and this council allows ${limit}. The next rating comes from the next routine inspection.`);
      }
      const [fee] = (await c.query(
        `SELECT id FROM property.fee WHERE fee_code = 'HEALTH_RATING_REVIEW' AND is_active`)).rows;
      if (!fee) throw new ConflictException('The rating review inspection fee is not set up in Fees and Charges.');
      const [fy] = (await c.query(`SELECT id, label FROM property.financial_year WHERE is_current LIMIT 1`)).rows;
      await this.assertPriced(c, fee.id, 'HEALTH_RATING_REVIEW', fy);
      const quote = await this.fees.quoteFee(council, fee.id, 1, fy?.id);
      const charge = await this.fees.raiseFeeOn(c, userId, {
        feeId: fee.id, customerId: p.customer_id, moduleCode: 'health', sourceRecordId: p.id,
        regarding: `${p.trading_name} · rating review inspection requested by the business`,
      }, fy?.id || null, quote);
      await this.event(c, premisesId, 'review_requested',
        `${p.trading_name} asked for a rating review inspection. ${charge.chargeNumber} raised for `
        + `$${Number(charge.total).toFixed(2)}, payable before the visit.`, userId, officerName);
      return {
        ok: true, chargeId: charge.id, chargeNumber: charge.chargeNumber, amount: charge.total,
        withinMonths: Number(s?.review_inspection_months ?? 3),
        note: 'Raised. The visit happens once this is paid, is unannounced, and has to be within '
          + `${Number(s?.review_inspection_months ?? 3)} months. TELL THE BUSINESS THE RATING MAY GO DOWN: a review `
          + 'that could only help would not be a review, and a business that was not told will say it was not told.',
      };
    });
  }

  // ===========================================================================
  // THE REVIEW OF A SCORE
  // ===========================================================================
  /**
   * A business asks for its score to be looked at again.
   *
   * THE WINDOW RUNS FROM THE INSPECTION, not from the certificate arriving, and
   * the refusal names the date. Four grounds and no fifth, because a product
   * that took free text would be inviting a review it then had to refuse.
   */
  async requestReview(council: string, userId: string | null, officerName: string | null,
                      inspectionId: string, dto: any) {
    const who = this.trim(dto.requestedByName);
    const ground = this.trim(dto.ground);
    const submission = this.trim(dto.submission);
    if (!who) throw new BadRequestException('Name who is asking for the review.');
    if (!ground || !GROUNDS.includes(ground)) {
      throw new BadRequestException(
        'A review is asked for on one of four grounds: how the Code or the Act was interpreted, the score given to '
        + 'one breach, the total score, or the category a breach was put in.');
    }
    if (!submission) {
      throw new BadRequestException('Record what the business says. It is what the council’s reasons will answer.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [i] = (await c.query(
        `SELECT i.*, p.trading_name FROM property.premises_inspection i
           JOIN property.premises p ON p.id = i.premises_id WHERE i.id = $1`, [inspectionId])).rows;
      if (!i) throw new NotFoundException('That inspection is not on this council’s register.');
      if (i.stars === null) {
        throw new ConflictException(
          `${i.inspection_number} did not produce a rating, so there is no score to review.`);
      }
      const [s] = (await c.query(
        `SELECT review_window_days, review_target_days FROM property.premises_settings WHERE id = 1`)).rows;
      const window = Number(s?.review_window_days ?? 7);
      const [{ closes, today }] = (await c.query(
        `SELECT ($1::date + $2::int)::text AS closes, current_date::text AS today`,
        [i.inspected_on, window])).rows;
      if (closes < today) {
        throw new ConflictException(
          `The period for asking the council to review this score closed on ${closes}, ${window} days after the `
          + 'inspection. What the business can do now is ask for a rating review inspection, which it pays for, or '
          + 'wait for the next routine inspection.');
      }
      const [open] = (await c.query(
        `SELECT id FROM property.premises_rating_review WHERE inspection_id = $1 AND decided_at IS NULL`,
        [inspectionId])).rows;
      if (open) {
        throw new ConflictException(
          'A review of this score is already open. Two open reviews are two answers to one question; the one that is '
          + 'open has to be decided first.');
      }
      const [row] = (await c.query(
        `INSERT INTO property.premises_rating_review
           (inspection_id, requested_by_name, ground, submission, customer_id, created_by)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [inspectionId, who, ground, submission, dto.customerId || null, userId])).rows;
      await this.event(c, i.premises_id, 'review_requested',
        `${who} asked for the score on ${i.inspection_number} to be reviewed.`, userId, officerName);
      return {
        ok: true, id: row.id, closesOn: closes, targetDays: Number(s?.review_target_days ?? 10),
        note: `Recorded. The council aims to answer within ${Number(s?.review_target_days ?? 10)} working days. `
          + 'The review may leave the rating unchanged, raise it, or LOWER it.',
      };
    });
  }

  /**
   * Decide a review.
   *
   * THE OFFICER WHO AWARDED THE SCORE CANNOT DECIDE THE REVIEW OF IT, and that
   * is refused BY NAME as well as by permission. A separate permission stops the
   * wrong role; it does not stop the right role being held by the one person who
   * inspected, which in a small council is the likeliest case of all. A review
   * decided by its own author is not a review, and the business would be right
   * to say so.
   *
   * A DECISION THAT CHANGES THE SCORE MOVES IT HERE, on the inspection, rather
   * than by editing the items: the items are what was found and did not change,
   * and the record has to show that the council overturned its own score and
   * why.
   */
  async decideReview(council: string, userId: string | null, officerName: string | null,
                     reviewId: string, dto: any) {
    const outcome = this.trim(dto.outcome);
    const reasons = this.trim(dto.reasons);
    if (!outcome || !['no_change', 'increased', 'decreased'].includes(outcome)) {
      throw new BadRequestException('A review leaves the rating unchanged, raises it, or lowers it.');
    }
    if (!reasons) {
      throw new BadRequestException(
        'Give the reasons. They are sent to the business, they are the whole of the council’s answer to the ground it '
        + 'asked on, and a decision with none is one the business cannot do anything with.');
    }
    if (!officerName) throw new BadRequestException('A review decision records who made it, so your account needs a name on it.');
    return this.tenant.withUser(council, userId, async (c) => {
      const [r] = (await c.query(
        `SELECT r.*, i.id AS insp, i.inspection_number, i.officer_name AS inspecting_officer,
                i.officer_id AS inspecting_officer_id, i.premises_id, i.stars, i.points,
                i.rating_superseded_at, i.certificate_issued_at
           FROM property.premises_rating_review r
           JOIN property.premises_inspection i ON i.id = r.inspection_id
          WHERE r.id = $1 FOR UPDATE OF r`, [reviewId])).rows;
      if (!r) throw new NotFoundException('That review is not on this council’s register.');
      if (r.decided_at) throw new ConflictException('That review has already been decided.');
      /* THE SEPARATION, BY NAME. */
      const sameName = !!r.inspecting_officer
        && String(r.inspecting_officer).trim().toLowerCase() === String(officerName).trim().toLowerCase();
      const sameUser = !!r.inspecting_officer_id && !!userId && r.inspecting_officer_id === userId;
      if (sameName || sameUser) {
        throw new ConflictException(
          `${r.inspecting_officer} carried out the inspection that produced this score, so they cannot decide the `
          + 'review of it. A review decided by the person who awarded the score is not a review, and the business '
          + 'would be right to say so. Somebody else at the council decides this one.');
      }
      let newStars: number | null = null;
      let newPoints: number | null = null;
      if (outcome !== 'no_change') {
        newStars = dto.newStars === undefined || dto.newStars === null || dto.newStars === ''
          ? null : Number(dto.newStars);
        if (newStars === null || ![0, 3, 4, 5].includes(newStars)) {
          throw new BadRequestException('Say what the rating becomes: five, four, three stars, or no grade.');
        }
        if (outcome === 'increased' && newStars <= Number(r.stars)) {
          throw new BadRequestException(
            `The rating is ${r.stars} stars now, so ${newStars} is not an increase. Choose the outcome that matches `
            + 'what the council has decided.');
        }
        if (outcome === 'decreased' && newStars >= Number(r.stars)) {
          throw new BadRequestException(
            `The rating is ${r.stars} stars now, so ${newStars} is not a decrease.`);
        }
        newPoints = dto.newPoints === undefined || dto.newPoints === null || dto.newPoints === ''
          ? null : Number(dto.newPoints);
      }
      await c.query(
        `UPDATE property.premises_rating_review
            SET decided_at = now(), decided_by = $2, decided_by_name = $3,
                outcome = $4, new_stars = $5, new_points = $6, reasons = $7, updated_at = now()
          WHERE id = $1`, [reviewId, userId, officerName, outcome, newStars, newPoints, reasons]);
      if (outcome !== 'no_change') {
        const [s] = (await c.query(`SELECT * FROM property.premises_settings WHERE id = 1`)).rows;
        const label = newStars === 5 ? s.five_star_label : newStars === 4 ? s.four_star_label
          : newStars === 3 ? s.three_star_label : s.no_grade_label;
        /* A rating that falls to no grade takes the certificate with it, which
           the scheme is explicit about: the original is invalid and is returned. */
        await c.query(
          `UPDATE property.premises_inspection
              SET stars = $2, rating_band = $3,
                  points = COALESCE($4::int, points),
                  certificate_issued_at = CASE WHEN $2 = 0 THEN NULL ELSE certificate_issued_at END,
                  updated_at = now()
            WHERE id = $1`, [r.insp, newStars, label, newPoints]);
      }
      await this.event(c, r.premises_id, 'review_decided',
        `Review of the score on ${r.inspection_number} decided by ${officerName}: `
        + `${outcome.replace('_', ' ')}${outcome !== 'no_change' ? ` to ${newStars === 0 ? 'no grade' : `${newStars} stars`}` : ''}. ${reasons}`,
        userId, officerName);
      return {
        ok: true, outcome, newStars,
        note: outcome === 'decreased' && newStars === 0
          ? 'Decided. The rating has fallen to no grade, so the certificate is no longer valid and should be returned.'
          : 'Decided, with the reasons on the record. Send them to the business.',
      };
    });
  }

  // ===========================================================================
  // THE PROGRAM: WHAT IS DUE, AND WHAT IT ADDS UP TO
  // ===========================================================================
  /**
   * What needs doing, in the order a council loses premises.
   *
   * The group worth naming is the LAST: premises whose risk class has no
   * frequency at all. They never become due, which is correct for a class a
   * council deliberately keeps off the cycle and a silent hole for one that was
   * left blank by accident. So they are reported rather than hidden.
   */
  async worklist(council: string) {
    const [s] = await this.tenant.query<any>(council,
      `SELECT followup_lead_days AS lead, review_target_days AS target FROM property.premises_settings WHERE id = 1`);
    const lead = Number(s?.lead ?? 30);
    const select = `p.id, p.premises_number AS "premisesNumber", p.trading_name AS "tradingName",
                    p.address_text AS "addressText", p.next_due_on AS "nextDueOn",
                    c.name AS "riskClassName", prop.formatted_address AS "propertyAddress"`;
    const from = `FROM property.premises p
                  LEFT JOIN property.premises_risk_class c ON c.id = p.risk_class_id
                  LEFT JOIN property.property prop ON prop.id = p.property_id`;
    const [overdue, dueSoon, neverInspected, noFrequency, openReviews, unratedInScheme, uncertificated] =
      await Promise.all([
        this.tenant.query(council,
          `SELECT ${select}, current_date - p.next_due_on AS "daysOverdue" ${from}
            WHERE p.status IN ('active','seasonal') AND p.next_due_on < current_date
            ORDER BY p.next_due_on LIMIT 300`),
        this.tenant.query(council,
          `SELECT ${select} ${from}
            WHERE p.status IN ('active','seasonal')
              AND p.next_due_on BETWEEN current_date AND current_date + $1::int
            ORDER BY p.next_due_on LIMIT 300`, [lead]),
        this.tenant.query(council,
          `SELECT ${select} ${from}
            WHERE p.status IN ('active','seasonal')
              AND NOT EXISTS (SELECT 1 FROM property.premises_inspection i WHERE i.premises_id = p.id)
            ORDER BY p.opened_on NULLS LAST LIMIT 300`),
        this.tenant.query(council,
          `SELECT ${select} ${from}
            WHERE p.status IN ('active','seasonal') AND p.next_due_on IS NULL
            ORDER BY p.trading_name LIMIT 300`),
        this.tenant.query(council,
          `SELECT r.id AS "reviewId", i.id AS "inspectionId", p.id, p.trading_name AS "tradingName",
                  r.requested_at AS "requestedAt", r.requested_by_name AS "requestedByName", r.ground,
                  i.inspection_number AS "inspectionNumber", i.stars,
                  i.officer_name AS "inspectingOfficer"
             FROM property.premises_rating_review r
             JOIN property.premises_inspection i ON i.id = r.inspection_id
             JOIN property.premises p ON p.id = i.premises_id
            WHERE r.decided_at IS NULL ORDER BY r.requested_at LIMIT 300`),
        this.tenant.query(council,
          `SELECT ${select} ${from}
            WHERE p.status IN ('active','seasonal') AND p.in_rating_scheme
              AND NOT EXISTS (SELECT 1 FROM property.premises_inspection i
                               WHERE i.premises_id = p.id AND i.stars IS NOT NULL
                                 AND i.rating_superseded_at IS NULL)
            ORDER BY p.trading_name LIMIT 300`),
        this.tenant.query(council,
          `SELECT i.id AS "inspectionId", p.id, p.trading_name AS "tradingName",
                  i.inspection_number AS "inspectionNumber", i.inspected_on AS "inspectedOn",
                  i.stars, i.rating_band AS "ratingBand"
             FROM property.premises_inspection i JOIN property.premises p ON p.id = i.premises_id
            WHERE i.stars > 0 AND i.rating_superseded_at IS NULL AND i.certificate_issued_at IS NULL
              AND p.in_rating_scheme AND p.status <> 'closed'
            ORDER BY i.inspected_on LIMIT 300`),
      ]);
    return {
      leadDays: lead, reviewTargetDays: Number(s?.target ?? 10),
      overdue, dueSoon, neverInspected, noFrequency, openReviews, unratedInScheme, uncertificated,
    };
  }

  async summary(council: string) {
    const [counts] = await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE p.status IN ('active','seasonal'))::int AS "active",
              count(*) FILTER (WHERE p.status = 'not_trading')::int AS "notTrading",
              count(*) FILTER (WHERE p.status = 'closed')::int AS "closed",
              count(*) FILTER (WHERE p.status IN ('active','seasonal') AND p.premises_kind LIKE 'food%')::int AS "food",
              count(*) FILTER (WHERE p.status IN ('active','seasonal') AND p.premises_kind NOT LIKE 'food%')::int AS "other",
              count(*) FILTER (WHERE p.status IN ('active','seasonal') AND p.next_due_on < current_date)::int AS "overdue",
              count(*) FILTER (WHERE p.status IN ('active','seasonal') AND p.next_due_on IS NULL)::int AS "noFrequency",
              count(*) FILTER (WHERE p.status IN ('active','seasonal') AND p.in_rating_scheme)::int AS "inScheme",
              count(*) FILTER (WHERE p.status IN ('active','seasonal') AND p.publish_consent)::int AS "published"
         FROM property.premises p`);
    const [ratings] = await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE i.stars = 5)::int AS "five",
              count(*) FILTER (WHERE i.stars = 4)::int AS "four",
              count(*) FILTER (WHERE i.stars = 3)::int AS "three",
              count(*) FILTER (WHERE i.stars = 0)::int AS "noGrade",
              count(*) FILTER (WHERE i.certificate_issued_at IS NOT NULL)::int AS "certificates"
         FROM property.premises_inspection i
         JOIN property.premises p ON p.id = i.premises_id
        WHERE i.stars IS NOT NULL AND i.rating_superseded_at IS NULL AND p.status <> 'closed'`);
    const [year] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS "inspections",
              count(*) FILTER (WHERE i.kind = 'routine')::int AS "routine",
              count(*) FILTER (WHERE i.kind = 're_inspection')::int AS "reInspections",
              count(*) FILTER (WHERE i.kind = 'complaint')::int AS "complaintVisits",
              count(*) FILTER (WHERE i.critical_failure)::int AS "criticalFailures",
              count(*) FILTER (WHERE i.order_id IS NOT NULL)::int AS "orders",
              count(*) FILTER (WHERE i.infringement_id IS NOT NULL)::int AS "penaltyNotices"
         FROM property.premises_inspection i
         JOIN property.financial_year fy ON fy.is_current
        WHERE i.inspected_on BETWEEN fy.start_date AND fy.end_date`);
    const [reviews] = await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE r.decided_at IS NULL)::int AS "openReviews",
              count(*) FILTER (WHERE r.outcome = 'increased')::int AS "reviewsUp",
              count(*) FILTER (WHERE r.outcome = 'decreased')::int AS "reviewsDown",
              count(*) FILTER (WHERE r.outcome = 'no_change')::int AS "reviewsUnchanged"
         FROM property.premises_rating_review r`);
    const byArea = await this.tenant.query(council,
      `SELECT it.area_code AS "areaCode", count(*)::int AS n,
              COALESCE(sum(it.points), 0)::int AS points,
              count(*) FILTER (WHERE it.is_critical)::int AS critical
         FROM property.premises_inspection_item it
         JOIN property.premises_inspection i ON i.id = it.inspection_id
         JOIN property.financial_year fy ON fy.is_current
        WHERE i.inspected_on BETWEEN fy.start_date AND fy.end_date
        GROUP BY it.area_code ORDER BY 2 DESC`);
    return {
      ...counts, ...ratings, ...year, ...reviews,
      byArea: (byArea as any[]).map((r) => ({ ...r, label: AREA(r.areaCode)?.label || r.areaCode })),
    };
  }

  /**
   * The figures a council reports on its inspection program, and the list it
   * publishes.
   *
   * BOTH ARE PREPARED AND NEITHER IS SENT. The return is counted off the
   * records so a council is not retyping its own numbers into somebody else's
   * form, and the published list is a list: LGERP has no public face, does not
   * host anything and does not publish anybody. A council takes the list and
   * publishes it through whatever runs its website.
   *
   * THE PUBLISHED LIST CARRIES ONLY WHAT THE PROPRIETOR AGREED TO. A premises
   * without `publish_consent` is not in it, whatever it scored, and a premises
   * that has closed is not in it either.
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
    const [activity] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS "inspections",
              count(DISTINCT i.premises_id)::int AS "premisesInspected",
              count(*) FILTER (WHERE i.kind = 'routine')::int AS "routine",
              count(*) FILTER (WHERE i.kind = 'initial')::int AS "initial",
              count(*) FILTER (WHERE i.kind = 're_inspection')::int AS "reInspections",
              count(*) FILTER (WHERE i.kind = 'complaint')::int AS "complaintVisits",
              count(*) FILTER (WHERE i.kind = 'rating_review')::int AS "ratingReviews",
              count(*) FILTER (WHERE i.critical_failure)::int AS "criticalFailures",
              count(*) FILTER (WHERE i.order_id IS NOT NULL)::int AS "ordersGiven",
              count(*) FILTER (WHERE i.infringement_id IS NOT NULL)::int AS "penaltyNotices"
         FROM property.premises_inspection i
        WHERE i.inspected_on BETWEEN $1::date AND $2::date`, [range.start, range.end]);
    const [register] = await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE status IN ('active','seasonal'))::int AS "onRegister",
              count(*) FILTER (WHERE premises_kind LIKE 'food%' AND status IN ('active','seasonal'))::int AS "foodPremises",
              count(*) FILTER (WHERE opened_on BETWEEN $1::date AND $2::date)::int AS "newThisYear",
              count(*) FILTER (WHERE closed_on BETWEEN $1::date AND $2::date)::int AS "closedThisYear"
         FROM property.premises`, [range.start, range.end]);
    const byKind = await this.tenant.query(council,
      `SELECT premises_kind AS "premisesKind", count(*)::int AS n
         FROM property.premises WHERE status IN ('active','seasonal')
        GROUP BY 1 ORDER BY 2 DESC`);
    const [s] = await this.tenant.query<any>(council,
      `SELECT return_wording AS "returnWording" FROM property.premises_settings WHERE id = 1`);
    return {
      year: range.label, start: range.start, end: range.end,
      ...activity, ...register, byKind,
      returnWording: s?.returnWording || null,
      lodgement:
        'Prepared, not lodged. iConciergeCRM does not transmit anything to the NSW Food Authority or to anybody else: these '
        + 'figures are counted off this council’s own records so that somebody entering them where they are asked for '
        + 'is not retyping them out of a spreadsheet. Check them before they go anywhere.',
    };
  }

  /** The list a council publishes on its own website. Prepared, never published. */
  async publishedList(council: string) {
    const rows = await this.tenant.query(council,
      `SELECT p.premises_number AS "premisesNumber", p.trading_name AS "tradingName",
              COALESCE(prop.formatted_address, p.address_text) AS address,
              i.stars, i.rating_band AS "ratingBand", i.inspected_on AS "ratedOn"
         FROM property.premises p
         JOIN property.premises_inspection i
              ON i.premises_id = p.id AND i.stars IS NOT NULL AND i.rating_superseded_at IS NULL
         LEFT JOIN property.property prop ON prop.id = p.property_id
        WHERE p.status <> 'closed' AND p.in_rating_scheme AND p.publish_consent
          AND i.stars > 0 AND i.certificate_issued_at IS NOT NULL
        ORDER BY p.trading_name`);
    const [s] = await this.tenant.query<any>(council,
      `SELECT publish_wording AS "publishWording", scheme_name AS "schemeName"
         FROM property.premises_settings WHERE id = 1`);
    return {
      rows, count: (rows as any[]).length,
      schemeName: s?.schemeName || null,
      publishWording: s?.publishWording || null,
      /* Said in the response, not only on a screen, because the next person to
         use this endpoint may be a report rather than a person. */
      notice:
        'PREPARED, NOT PUBLISHED. iConciergeCRM has no public face: it does not host anything, it does not expose anything '
        + 'online and it has not published this list. Download it and publish it through whatever runs the council’s '
        + 'website. Only premises whose proprietor has agreed to publication are in it, and a premises with no grade '
        + 'or no certificate is not in it at all.',
    };
  }

  /** The premises at one property, for the property file's own panel. */
  async forProperty(council: string, propertyId: string) {
    return this.tenant.query(council,
      `SELECT p.id, p.premises_number AS "premisesNumber", p.trading_name AS "tradingName",
              p.premises_kind AS "premisesKind", p.status, p.next_due_on AS "nextDueOn",
              live.stars, live.rating_band AS "ratingBand"
         FROM property.premises p
         LEFT JOIN property.premises_inspection live
                ON live.premises_id = p.id AND live.stars IS NOT NULL AND live.rating_superseded_at IS NULL
        WHERE p.property_id = $1
        ORDER BY p.status, p.trading_name`, [propertyId]);
  }
}
