import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { FeesService } from '../fees/fees.service';

/* =============================================================================
 * ANNUAL FIRE SAFETY STATEMENTS.
 *
 * ---- THE FIVE RULES WORTH READING BEFORE CHANGING ANYTHING ----------------
 *
 *   THE COUNCIL RECEIVES THIS DOCUMENT AND DOES NOT WRITE IT. An annual fire
 *   safety statement is issued by the OWNER, on the assessment of an accredited
 *   practitioner the council has never met, and the council's part is to receive
 *   it, check it, keep it and chase the ones that never arrive. There is no
 *   method in this service that produces a statement.
 *
 *   THERE ARE THREE NAMES ON ONE STATEMENT AND THEY ARE THREE DIFFERENT PEOPLE.
 *   The OWNER or their agent issues and signs it. The ACCREDITED PRACTITIONER
 *   assessed the measures and must not be the person who signs. The council's
 *   own officer RECEIVED it. A product with one "signed by" field cannot tell a
 *   statement signed by its own assessor from a proper one, and that is the
 *   commonest defect in a lodged statement.
 *
 *   LOGGING IT AND ACCEPTING IT ARE TWO ACTS. `receive` records what arrived,
 *   whatever is wrong with it, because a council that refused to log a defective
 *   statement would have no record that the owner tried and no date to argue
 *   from. `accept` is where every check bites, and it is a different permission,
 *   because accepting a statement is the council saying this building is
 *   certified for another year.
 *
 *   THE DUE DATE COMES FROM THE LAST ACCEPTED STATEMENT. Not from a calendar
 *   date, which would make half a register overdue on the day a council switched
 *   over. Not from the consent, which would leave a building that lodged late
 *   once permanently behind. And NOT from a returned statement, because a
 *   statement the council did not accept must not buy a building another twelve
 *   months for having lodged something wrong. A building that has never lodged
 *   is overdue from its SCHEDULE, which is how a warehouse conversion with a
 *   2022 construction certificate and no statement shows as three years behind
 *   rather than one.
 *
 *   A SCHEDULE WITH NO MEASURES IS HALF A SCHEDULE. A statement certifies that
 *   each measure can perform to the standard the schedule specifies, so a
 *   building whose measures nobody has keyed cannot have a statement assessed
 *   against anything. The service refuses to accept one, and says what to do.
 * ===========================================================================*/

const KINDS: ReadonlyArray<string> = ['annual', 'supplementary'];
const SOURCES: ReadonlyArray<string> = ['development_consent', 'cdc', 'construction_certificate',
  'fire_safety_order', 'undertaking', 'legacy'];
const STATUSES: ReadonlyArray<string> = ['active', 'demolished', 'no_schedule', 'closed'];
const HOW: ReadonlyArray<string> = ['portal', 'email', 'post', 'counter', 'nsw_planning_portal'];
const CAPACITIES: ReadonlyArray<string> = ['owner', 'agent', 'director', 'strata_committee', 'other'];

@Injectable()
export class FireSafetyService {
  constructor(private readonly tenant: TenantService, private readonly fees: FeesService) {}

  private trim(v: any): string | null {
    const t = String(v ?? '').trim();
    return t ? t : null;
  }

  private async event(c: any, buildingId: string, kind: string, detail: string | null,
                      userId: string | null, officerName: string | null) {
    await c.query(
      `INSERT INTO property.fire_safety_event (building_id, kind, detail, officer_id, officer_name)
       VALUES ($1,$2,$3,$4,$5)`, [buildingId, kind, detail, userId, officerName]);
  }

  /** Recompute when a building's next statement is due. The rule is
   *  `property.fire_safety_next_due()` in migration 0322, with the whole
   *  argument for counting from the last ACCEPTED statement beside it. */
  private async reschedule(c: any, buildingId: string) {
    await c.query(
      `UPDATE property.fire_safety_building
          SET statement_due_on = property.fire_safety_next_due(id), updated_at = now()
        WHERE id = $1`, [buildingId]);
  }

  // ===========================================================================
  // THE REGISTER OF BUILDINGS
  // ===========================================================================
  async list(council: string, q: any = {}) {
    const where: string[] = []; const params: any[] = [];
    if (q.status) { params.push(q.status); where.push(`b.status = $${params.length}`); }
    else where.push(`b.status = 'active'`);
    if (q.source) { params.push(q.source); where.push(`b.schedule_source = $${params.length}`); }
    if (q.buildingClass) { params.push(q.buildingClass); where.push(`b.building_class = $${params.length}`); }
    if (q.customerId) { params.push(q.customerId); where.push(`b.customer_id = $${params.length}`); }
    if (q.propertyId) { params.push(q.propertyId); where.push(`b.property_id = $${params.length}`); }
    if (q.overdue === 'true') where.push(`b.statement_due_on IS NOT NULL AND b.statement_due_on < current_date`);
    if (q.neverLodged === 'true') {
      where.push(`NOT EXISTS (SELECT 1 FROM property.fire_safety_statement s
                               WHERE s.building_id = b.id AND s.accepted_at IS NOT NULL)`);
    }
    if (q.noSchedule === 'true') {
      where.push(`NOT EXISTS (SELECT 1 FROM property.fire_safety_measure m WHERE m.building_id = b.id)`);
    }
    if (this.trim(q.search)) {
      params.push(`%${this.trim(q.search)}%`);
      where.push(`(b.building_number ILIKE $${params.length} OR b.name ILIKE $${params.length}
                   OR b.address_text ILIKE $${params.length} OR b.owner_name ILIKE $${params.length}
                   OR b.managing_agent ILIKE $${params.length} OR b.schedule_reference ILIKE $${params.length}
                   OR prop.formatted_address ILIKE $${params.length})`);
    }
    return this.tenant.query(council,
      `SELECT b.id, b.building_number AS "buildingNumber", b.name, b.status,
              b.address_text AS "addressText", prop.formatted_address AS "propertyAddress",
              b.owner_name AS "ownerName", b.managing_agent AS "managingAgent",
              b.building_class AS "buildingClass", b.schedule_source AS "scheduleSource",
              b.schedule_reference AS "scheduleReference", b.schedule_dated AS "scheduleDated",
              b.statement_due_on AS "statementDueOn",
              (SELECT count(*)::int FROM property.fire_safety_measure m WHERE m.building_id = b.id) AS "measures",
              (SELECT count(*)::int FROM property.fire_safety_measure m
                WHERE m.building_id = b.id AND m.supplementary_months IS NOT NULL) AS "supplementaryMeasures",
              (SELECT max(s.statement_date) FROM property.fire_safety_statement s
                WHERE s.building_id = b.id AND s.kind = 'annual' AND s.accepted_at IS NOT NULL) AS "lastAcceptedOn",
              (SELECT count(*)::int FROM property.fire_safety_statement s
                WHERE s.building_id = b.id AND s.accepted_at IS NULL AND s.returned_at IS NULL) AS "awaitingCheck",
              (SELECT count(*)::int FROM property.fire_safety_statement s
                WHERE s.building_id = b.id AND s.returned_at IS NOT NULL) AS "returned"
         FROM property.fire_safety_building b
         LEFT JOIN property.property prop ON prop.id = b.property_id
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY b.statement_due_on NULLS LAST, b.name
        LIMIT 1000`, params);
  }

  async get(council: string, id: string) {
    const [b] = await this.tenant.query<any>(council,
      `SELECT b.*, prop.formatted_address AS property_address, cu.full_name AS customer_name,
              da.application_number AS da_reference
         FROM property.fire_safety_building b
         LEFT JOIN property.property prop ON prop.id = b.property_id
         LEFT JOIN property.customer cu ON cu.id = b.customer_id
         LEFT JOIN property.da_application da ON da.id = b.da_id
        WHERE b.id = $1`, [id]);
    if (!b) throw new NotFoundException('That building is not on this council’s fire safety register.');
    const [measures, statements, events, settings] = await Promise.all([
      this.tenant.query(council,
        `SELECT id, measure, standard_of_performance AS "standardOfPerformance",
                is_critical AS "isCritical", supplementary_months AS "supplementaryMonths", seq
           FROM property.fire_safety_measure WHERE building_id = $1 ORDER BY seq, measure`, [id]),
      this.tenant.query(council,
        `SELECT s.id, s.statement_number AS "statementNumber", s.kind, s.statement_date AS "statementDate",
                s.assessed_from AS "assessedFrom", s.assessed_to AS "assessedTo",
                s.practitioner_name AS "practitionerName",
                s.practitioner_accreditation AS "practitionerAccreditation",
                s.practitioner_scheme AS "practitionerScheme",
                s.signed_by_name AS "signedByName", s.signed_capacity AS "signedCapacity",
                s.received_at AS "receivedAt", s.received_how AS "receivedHow",
                s.received_by_name AS "receivedByName",
                s.frnsw_copy_confirmed AS "frnswCopyConfirmed", s.frnsw_reference AS "frnswReference",
                s.displayed_confirmed AS "displayedConfirmed",
                s.accepted_at AS "acceptedAt", s.accepted_by_name AS "acceptedByName",
                s.returned_at AS "returnedAt", s.returned_reason AS "returnedReason",
                s.covers_to AS "coversTo", s.detail,
                s.order_id AS "orderId", o.order_number AS "orderNumber",
                s.infringement_id AS "infringementId", inf.notice_number AS "noticeNumber",
                s.fee_charge_id AS "feeChargeId", fc.charge_number AS "chargeNumber",
                (SELECT count(*)::int FROM property.fire_safety_statement_measure sm
                  WHERE sm.statement_id = s.id) AS "measuresNamed"
           FROM property.fire_safety_statement s
           LEFT JOIN property.regulatory_order o ON o.id = s.order_id
           LEFT JOIN property.infringement inf ON inf.id = s.infringement_id
           LEFT JOIN property.fee_charge fc ON fc.id = s.fee_charge_id
          WHERE s.building_id = $1 ORDER BY s.statement_date DESC, s.created_at DESC`, [id]),
      this.tenant.query(council,
        `SELECT kind, detail, officer_name AS "officerName", created_at AS "at"
           FROM property.fire_safety_event WHERE building_id = $1 ORDER BY created_at`, [id]),
      this.tenant.query<any>(council,
        `SELECT statement_months AS "statementMonths", annual_window_days AS "annualWindowDays",
                supplementary_window_days AS "supplementaryWindowDays",
                reminder_lead_days AS "reminderLeadDays", overdue_escalate_days AS "overdueEscalateDays",
                refuse_self_signed AS "refuseSelfSigned", overdue_wording AS "overdueWording",
                portal_fire_safety AS "portalFireSafety", portal_lodgement AS "portalLodgement"
           FROM property.pool_fire_settings WHERE id = 1`),
    ]);
    const lastAccepted = (statements as any[]).find((s) => s.kind === 'annual' && s.acceptedAt) || null;
    return {
      id: b.id, buildingNumber: b.building_number, name: b.name, status: b.status,
      propertyId: b.property_id, propertyAddress: b.property_address, addressText: b.address_text,
      customerId: b.customer_id, customerName: b.customer_name, ownerName: b.owner_name,
      managingAgent: b.managing_agent, agentEmail: b.agent_email,
      buildingClass: b.building_class,
      scheduleSource: b.schedule_source, scheduleReference: b.schedule_reference,
      scheduleDated: b.schedule_dated, daId: b.da_id, daReference: b.da_reference,
      statementDueOn: b.statement_due_on, ceasedOn: b.ceased_on, notes: b.notes,
      measures, statements, events,
      lastAcceptedOn: lastAccepted ? lastAccepted.statementDate : null,
      settings: (settings as any[])[0] || {},
    };
  }

  async create(council: string, userId: string | null, officerName: string | null, dto: any) {
    const name = this.trim(dto.name);
    if (!name) {
      throw new BadRequestException(
        'Give the building a name. It is what an officer, a strata manager and a practitioner all use to find it, '
        + 'and an address alone does not distinguish three buildings on one site.');
    }
    const source = this.trim(dto.scheduleSource) || 'development_consent';
    if (!SOURCES.includes(source)) {
      throw new BadRequestException(
        'A fire safety schedule comes from a development consent, a complying development certificate, a '
        + 'construction certificate, a fire safety order, an undertaking the council accepted, or is a legacy '
        + 'schedule the council holds from before its records were systematic.');
    }
    if (!dto.propertyId && !this.trim(dto.addressText)) {
      throw new BadRequestException('Say where it is: choose a property, or type the address.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const num = (await c.query(`SELECT meta.next_sequence_value('FIRE_BUILDING_NUMBER') AS v`)).rows[0].v;
      const [ins] = (await c.query(
        `INSERT INTO property.fire_safety_building
           (building_number, name, property_id, address_text, customer_id, owner_name,
            managing_agent, agent_email, building_class, schedule_source, schedule_reference,
            schedule_dated, da_id, status, notes, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'active',$14,$15)
         RETURNING id`,
        [num, name, dto.propertyId || null, this.trim(dto.addressText), dto.customerId || null,
         this.trim(dto.ownerName), this.trim(dto.managingAgent), this.trim(dto.agentEmail),
         this.trim(dto.buildingClass), source, this.trim(dto.scheduleReference),
         this.trim(dto.scheduleDated), dto.daId || null, this.trim(dto.notes), userId])).rows;
      const [row] = (await c.query(
        `UPDATE property.fire_safety_building
            SET statement_due_on = property.fire_safety_next_due(id) WHERE id = $1
         RETURNING id, building_number AS "buildingNumber", statement_due_on AS "statementDueOn"`,
        [ins.id])).rows;
      await this.event(c, row.id, 'registered',
        `${name} added to the fire safety register from its `
        + `${source.replace(/_/g, ' ')}${this.trim(dto.scheduleReference) ? ` ${this.trim(dto.scheduleReference)}` : ''}.`
        + (this.trim(dto.scheduleDated)
          ? ` The first statement is due twelve months from the date of the schedule (${this.trim(dto.scheduleDated)}), `
            + 'not from today, so a schedule dated years ago shows as years overdue rather than as newly due.'
          : ' NO DATE WAS GIVEN FOR THE SCHEDULE, so the due date has been counted from today. If the schedule is '
            + 'older than that, enter its date: it is what decides whether this building is already overdue.')
        + ' The measures on the schedule are keyed next: a statement certifies each measure against the standard '
        + 'the schedule specifies, and a building with no measures has nothing for one to be assessed against.',
        userId, officerName);
      return row;
    });
  }

  async update(council: string, userId: string | null, officerName: string | null, id: string, dto: any) {
    const status = this.trim(dto.status);
    if (status && !STATUSES.includes(status)) {
      throw new BadRequestException(
        'A building is active, demolished, recorded as no longer having a schedule, or closed.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [b] = (await c.query(
        `SELECT id, name, status FROM property.fire_safety_building WHERE id = $1 FOR UPDATE`, [id])).rows;
      if (!b) throw new NotFoundException('That building is not on this council’s fire safety register.');
      const ceasing = !!status && status !== 'active' && b.status === 'active';
      if (ceasing && !this.trim(dto.ceasedOn)) {
        throw new BadRequestException(
          'Give the date. The whole file is disposed of from it, and on this register that date is the one record '
          + 'retention question with no obvious answer: the chain of statements is the evidence a building has been '
          + 'maintained continuously since it was built, so it is kept until the building no longer has a schedule '
          + 'rather than seven years after each statement.');
      }
      const reviving = status === 'active' && b.status !== 'active';
      await c.query(
        `UPDATE property.fire_safety_building SET
           name = COALESCE($2, name),
           property_id = CASE WHEN $3::boolean THEN $4::uuid ELSE property_id END,
           address_text = CASE WHEN $5::boolean THEN $6::text ELSE address_text END,
           customer_id = CASE WHEN $7::boolean THEN $8::uuid ELSE customer_id END,
           owner_name = CASE WHEN $9::boolean THEN $10::text ELSE owner_name END,
           managing_agent = CASE WHEN $11::boolean THEN $12::text ELSE managing_agent END,
           agent_email = CASE WHEN $13::boolean THEN $14::text ELSE agent_email END,
           building_class = CASE WHEN $15::boolean THEN $16::text ELSE building_class END,
           schedule_source = COALESCE($17, schedule_source),
           schedule_reference = CASE WHEN $18::boolean THEN $19::text ELSE schedule_reference END,
           schedule_dated = CASE WHEN $20::boolean THEN $21::date ELSE schedule_dated END,
           da_id = CASE WHEN $22::boolean THEN $23::uuid ELSE da_id END,
           status = COALESCE($24, status),
           ceased_on = CASE WHEN $25::boolean THEN $26::date WHEN $27::boolean THEN NULL ELSE ceased_on END,
           notes = CASE WHEN $28::boolean THEN $29::text ELSE notes END,
           updated_at = now()
         WHERE id = $1`,
        [id, this.trim(dto.name),
         dto.propertyId !== undefined, dto.propertyId || null,
         dto.addressText !== undefined, this.trim(dto.addressText),
         dto.customerId !== undefined, dto.customerId || null,
         dto.ownerName !== undefined, this.trim(dto.ownerName),
         dto.managingAgent !== undefined, this.trim(dto.managingAgent),
         dto.agentEmail !== undefined, this.trim(dto.agentEmail),
         dto.buildingClass !== undefined, this.trim(dto.buildingClass),
         this.trim(dto.scheduleSource),
         dto.scheduleReference !== undefined, this.trim(dto.scheduleReference),
         dto.scheduleDated !== undefined, this.trim(dto.scheduleDated),
         dto.daId !== undefined, dto.daId || null,
         status,
         ceasing || (dto.ceasedOn !== undefined && !reviving), this.trim(dto.ceasedOn),
         reviving,
         dto.notes !== undefined, this.trim(dto.notes)]);
      await this.reschedule(c, id);
      if (ceasing) {
        await this.event(c, id, 'ceased',
          `Recorded as ${String(status).replace(/_/g, ' ')} on ${this.trim(dto.ceasedOn)}. It comes off the `
          + 'statement register. The statements already lodged are kept: they are the evidence of what was certified '
          + 'while the building stood, and that is a question somebody can still ask afterwards.',
          userId, officerName);
      } else if (reviving) {
        await this.event(c, id, 'reinstated', 'Put back on the fire safety register.', userId, officerName);
      }
      return { ok: true };
    });
  }

  // ===========================================================================
  // THE SCHEDULE
  // ===========================================================================
  /**
   * Add or correct one measure on the schedule.
   *
   * BOTH HALVES OF A MEASURE ARE REQUIRED, which is the whole of this method's
   * shape. A statement certifies that each measure can perform to a standard NO
   * LESS THAN the one the schedule specifies, so "automatic fire detection and
   * alarm system" with no standard beside it is half a schedule and a statement
   * assessed against it is a statement assessed against nothing.
   *
   * AND A SUPPLEMENTARY INTERVAL BELONGS TO A CRITICAL MEASURE. A product that
   * let an ordinary essential measure carry one would be inventing a statement
   * nobody has to give, which is a council chasing an owner for a document that
   * does not exist.
   */
  async saveMeasure(council: string, userId: string | null, officerName: string | null,
                    buildingId: string, dto: any) {
    const measure = this.trim(dto.measure);
    const standard = this.trim(dto.standardOfPerformance);
    if (!dto.id && !measure) throw new BadRequestException('Name the measure, as the schedule names it.');
    if (!dto.id && !standard) {
      throw new BadRequestException(
        'Give the standard of performance. A statement certifies that each measure can perform to a standard no less '
        + 'than the one the schedule specifies, so a measure with no standard beside it is half a schedule and a '
        + 'statement assessed against it is a statement assessed against nothing.');
    }
    const supp = dto.supplementaryMonths === undefined ? undefined
      : (dto.supplementaryMonths === null || dto.supplementaryMonths === ''
          ? null : Number(dto.supplementaryMonths));
    const critical = dto.isCritical === undefined ? undefined
      : (dto.isCritical === true || dto.isCritical === 'true');
    if (supp !== undefined && supp !== null && !(supp >= 1 && supp <= 11)) {
      throw new BadRequestException(
        'A supplementary interval is shorter than a year, between 1 and 11 months. A measure assessed once a year is '
        + 'covered by the annual statement and needs no interval of its own.');
    }
    if (supp !== undefined && supp !== null && critical === false) {
      throw new BadRequestException(
        'An interval shorter than a year belongs to a CRITICAL measure. Mark the measure critical, or leave the '
        + 'interval blank: a product that put one on an ordinary measure would have the council chasing an owner for '
        + 'a supplementary statement nobody has to give.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [b] = (await c.query(
        `SELECT id, name FROM property.fire_safety_building WHERE id = $1`, [buildingId])).rows;
      if (!b) throw new NotFoundException('That building is not on this council’s fire safety register.');
      if (dto.id) {
        const [m] = (await c.query(
          `SELECT id, is_critical, supplementary_months FROM property.fire_safety_measure
            WHERE id = $1 AND building_id = $2 FOR UPDATE`, [dto.id, buildingId])).rows;
        if (!m) throw new NotFoundException('That measure is not on this building’s schedule.');
        /* The pair rule read off the ROW rather than off the request, because a
           request that only changes one half of it would otherwise leave the
           constraint to answer with its own name. */
        const willBeCritical = critical === undefined ? m.is_critical : critical;
        const willHaveSupp = supp === undefined ? m.supplementary_months : supp;
        if (willHaveSupp !== null && willHaveSupp !== undefined && !willBeCritical) {
          throw new BadRequestException(
            'That measure carries a supplementary interval, so it has to stay critical. Clear the interval first if '
            + 'the council no longer treats it as critical.');
        }
        await c.query(
          `UPDATE property.fire_safety_measure SET
             measure = COALESCE($2, measure),
             standard_of_performance = COALESCE($3, standard_of_performance),
             is_critical = COALESCE($4, is_critical),
             supplementary_months = CASE WHEN $5::boolean THEN $6::int ELSE supplementary_months END,
             seq = COALESCE($7, seq), updated_at = now()
           WHERE id = $1`,
          [dto.id, measure, standard, critical === undefined ? null : critical,
           supp !== undefined, supp ?? null,
           dto.seq === undefined || dto.seq === '' ? null : Number(dto.seq)]);
        return { ok: true, id: dto.id };
      }
      /* THE PAIR RULE ON THE WAY IN, not only on the way through. A new measure
         carrying an interval with no critical flag on the request used to reach
         the table's own CHECK and answer with a 500, because the guard above
         only fired where `isCritical` had been sent as false. A constraint is
         never allowed to be the thing that answers an officer: the rule is
         tested against what will actually be written. */
      if (supp !== undefined && supp !== null && critical !== true) {
        throw new BadRequestException(
          'An interval shorter than a year belongs to a CRITICAL measure. Mark the measure critical as well, or '
          + 'leave the interval blank: a product that put one on an ordinary measure would have the council chasing '
          + 'an owner for a supplementary statement nobody has to give.');
      }
      const [row] = (await c.query(
        `INSERT INTO property.fire_safety_measure
           (building_id, measure, standard_of_performance, is_critical, supplementary_months, seq)
         VALUES ($1,$2,$3,$4,$5, COALESCE($6, (SELECT COALESCE(max(seq), 0) + 10
                                                 FROM property.fire_safety_measure WHERE building_id = $1)))
         RETURNING id`,
        [buildingId, measure, standard, critical === true, supp ?? null,
         dto.seq === undefined || dto.seq === '' ? null : Number(dto.seq)])).rows;
      await this.event(c, buildingId, 'schedule',
        `"${measure}" added to the schedule`
        + (supp ? `, as a critical measure assessed every ${supp} months, so this building owes supplementary `
          + 'statements as well as the annual one.' : '.'),
        userId, officerName);
      return { ok: true, id: row.id };
    });
  }

  async removeMeasure(council: string, userId: string | null, officerName: string | null, measureId: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const [m] = (await c.query(
        `SELECT m.id, m.building_id, m.measure,
                (SELECT count(*)::int FROM property.fire_safety_statement_measure sm
                  WHERE sm.measure_id = m.id) AS named
           FROM property.fire_safety_measure m WHERE m.id = $1`, [measureId])).rows;
      if (!m) throw new NotFoundException('That measure is not on this council’s register.');
      if (Number(m.named) > 0) {
        throw new ConflictException(
          `"${m.measure}" is named on ${m.named} supplementary statement${Number(m.named) === 1 ? '' : 's'} the `
          + 'council has already received, so taking it off the schedule would leave those statements certifying a '
          + 'measure that is not on it. If the schedule has changed, record the new schedule against the building '
          + 'rather than editing the one the statements were assessed against.');
      }
      await c.query(`DELETE FROM property.fire_safety_measure WHERE id = $1`, [measureId]);
      await this.event(c, m.building_id, 'schedule',
        `"${m.measure}" removed from the schedule.`, userId, officerName);
      return { ok: true };
    });
  }

  /** The current schedule for a building, which is the request this register
   *  receives most often: from a purchaser, a strata manager or a practitioner
   *  about to carry out an assessment. */
  async schedule(council: string, buildingId: string) {
    const [b] = await this.tenant.query<any>(council,
      `SELECT b.id, b.building_number, b.name, b.building_class, b.schedule_source,
              b.schedule_reference, b.schedule_dated, b.address_text,
              prop.formatted_address AS property_address
         FROM property.fire_safety_building b
         LEFT JOIN property.property prop ON prop.id = b.property_id
        WHERE b.id = $1`, [buildingId]);
    if (!b) throw new NotFoundException('That building is not on this council’s fire safety register.');
    const measures = await this.tenant.query(council,
      `SELECT measure, standard_of_performance AS "standardOfPerformance",
              is_critical AS "isCritical", supplementary_months AS "supplementaryMonths"
         FROM property.fire_safety_measure WHERE building_id = $1 ORDER BY seq, measure`, [buildingId]);
    return {
      buildingId: b.id, buildingNumber: b.building_number, name: b.name,
      address: b.property_address || b.address_text,
      buildingClass: b.building_class,
      scheduleSource: b.schedule_source, scheduleReference: b.schedule_reference,
      scheduleDated: b.schedule_dated,
      measures, count: (measures as any[]).length,
      supplementary: (measures as any[]).filter((m) => m.supplementaryMonths),
      note: (measures as any[]).length
        ? 'This is what the COUNCIL holds. A schedule is created by the consent, the certificate or the order that '
          + 'brought it into existence, and that document is the authority for it: if this disagrees with the '
          + 'consent, the consent is right and this register is what needs correcting.'
        : 'NO MEASURES ARE RECORDED for this building, so the council cannot say what a statement should certify. '
          + 'The schedule has to be keyed from the document that created it before a statement can be assessed '
          + 'against anything.',
    };
  }

  // ===========================================================================
  // RECEIVING A STATEMENT, AND THEN CHECKING IT
  // ===========================================================================
  /**
   * Log what arrived.
   *
   * THIS METHOD DELIBERATELY ACCEPTS A DEFECTIVE STATEMENT. A council that
   * refused to log one signed by its own assessor, or assessed outside the
   * window, would have no record that the owner lodged anything and no date to
   * argue from, and the owner would reasonably say they had complied. So
   * everything that arrives is recorded, the checks are RUN and REPORTED here as
   * warnings, and `accept` is where they bite.
   *
   * The structural refusals are the two that would make the row meaningless: a
   * supplementary statement that names no measure is a statement about nothing,
   * and a statement dated in the future is not a statement.
   */
  async receive(council: string, userId: string | null, officerName: string | null,
                buildingId: string, dto: any) {
    const kind = this.trim(dto.kind) || 'annual';
    if (!KINDS.includes(kind)) {
      throw new BadRequestException('A fire safety statement is an annual one or a supplementary one.');
    }
    const how = this.trim(dto.receivedHow) || 'email';
    if (!HOW.includes(how)) {
      throw new BadRequestException(
        'Say how it arrived: through the resident app, by email, by post, over the counter, or through the NSW '
        + 'Planning Portal.');
    }
    const capacity = this.trim(dto.signedCapacity);
    if (capacity && !CAPACITIES.includes(capacity)) {
      throw new BadRequestException(
        'A statement is signed by the owner, an agent, a director, the strata committee, or somebody else in a '
        + 'capacity worth naming.');
    }
    const named: string[] = Array.isArray(dto.measureIds) ? dto.measureIds.filter(Boolean) : [];
    if (kind === 'supplementary' && named.length === 0) {
      throw new BadRequestException(
        'A supplementary statement names the critical measures it covers. One that named none would be a statement '
        + 'about nothing, and the council would have no way to tell which interval it satisfied.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [b] = (await c.query(
        `SELECT id, name, building_number, status FROM property.fire_safety_building
          WHERE id = $1 FOR UPDATE`, [buildingId])).rows;
      if (!b) throw new NotFoundException('That building is not on this council’s fire safety register.');
      const [{ future, stated }] = (await c.query(
        `SELECT (COALESCE($1::date, current_date) > current_date) AS future,
                COALESCE($1::date, current_date)::text AS stated`, [this.trim(dto.statementDate)])).rows;
      if (future) {
        throw new BadRequestException(
          `The statement is dated ${stated}, which has not happened yet. A statement certifies an assessment that `
          + 'has already been carried out, and a future date would start the next twelve months from a day nobody '
          + 'has reached.');
      }
      const [s] = (await c.query(`SELECT * FROM property.pool_fire_settings WHERE id = 1`)).rows;
      const num = (await c.query(`SELECT meta.next_sequence_value('FIRE_STATEMENT_NUMBER') AS v`)).rows[0].v;
      const [row] = (await c.query(
        `INSERT INTO property.fire_safety_statement
           (statement_number, building_id, kind, statement_date, assessed_from, assessed_to,
            practitioner_name, practitioner_accreditation, practitioner_scheme,
            signed_by_name, signed_capacity, received_at, received_how, received_by, received_by_name,
            frnsw_copy_confirmed, frnsw_reference, displayed_confirmed, detail, notes, created_by)
         VALUES ($1,$2,$3, COALESCE($4::date, current_date), $5::date, $6::date,
                 $7,$8,$9,$10,$11, COALESCE($12::timestamptz, now()), $13,$14,$15,$16,$17,$18,$19,$20,$14)
         RETURNING id, statement_number AS "statementNumber", statement_date AS "statementDate"`,
        [num, buildingId, kind, this.trim(dto.statementDate),
         this.trim(dto.assessedFrom), this.trim(dto.assessedTo),
         this.trim(dto.practitionerName), this.trim(dto.practitionerAccreditation),
         this.trim(dto.practitionerScheme), this.trim(dto.signedByName), capacity,
         this.trim(dto.receivedAt), how, userId, this.trim(dto.receivedByName) || officerName,
         dto.frnswCopyConfirmed === true || dto.frnswCopyConfirmed === 'true',
         this.trim(dto.frnswReference),
         dto.displayedConfirmed === true || dto.displayedConfirmed === 'true',
         this.trim(dto.detail), this.trim(dto.notes)])).rows;
      for (const mid of named) {
        await c.query(
          `INSERT INTO property.fire_safety_statement_measure (statement_id, measure_id)
           SELECT $1, m.id FROM property.fire_safety_measure m
            WHERE m.id = $2 AND m.building_id = $3
           ON CONFLICT DO NOTHING`, [row.id, mid, buildingId]);
      }
      const warnings = await this.checkStatement(c, row.id, s);
      await this.event(c, buildingId, 'statement',
        `${kind === 'annual' ? 'Annual' : 'Supplementary'} fire safety statement ${row.statementNumber} received `
        + `by ${how.replace(/_/g, ' ')}, dated ${String(row.statementDate).slice(0, 10)}.`
        + (warnings.length
          ? ` LOGGED WITH ${warnings.length} THING${warnings.length === 1 ? '' : 'S'} TO CHECK before it is accepted.`
          : ' Nothing on the face of it is wrong; it still has to be accepted.'),
        userId, officerName);
      return {
        ...row, kind, warnings,
        note: 'Logged. IT IS NOT ACCEPTED YET, and the two are different acts on purpose: a council that refused to '
          + 'log a defective statement would have no record that the owner lodged anything and no date to argue '
          + 'from. The due date does not move until it is accepted.'
          + (warnings.length ? ' Read the things to check first.' : ''),
      };
    });
  }

  /**
   * What is wrong with a statement, on the face of it.
   *
   * Run when it is logged and run again when it is accepted, off the same code,
   * because a council that saw one list on the way in and a different list on
   * the way out would stop trusting either. It returns SENTENCES rather than
   * codes: the person reading them is about to telephone an owner.
   */
  private async checkStatement(c: any, statementId: string, s: any): Promise<string[]> {
    const [st] = (await c.query(
      `SELECT st.*, b.name AS building_name,
              (SELECT count(*)::int FROM property.fire_safety_measure m
                WHERE m.building_id = st.building_id) AS measures,
              (SELECT count(*)::int FROM property.fire_safety_measure m
                WHERE m.building_id = st.building_id AND m.supplementary_months IS NOT NULL) AS critical_measures,
              (SELECT count(*)::int FROM property.fire_safety_statement_measure sm
                WHERE sm.statement_id = st.id) AS named
         FROM property.fire_safety_statement st
         JOIN property.fire_safety_building b ON b.id = st.building_id
        WHERE st.id = $1`, [statementId])).rows;
    const out: string[] = [];
    if (!st) return out;
    const window = Number(st.kind === 'annual'
      ? (s?.annual_window_days ?? 90) : (s?.supplementary_window_days ?? 30));

    if (Number(st.measures) === 0) {
      out.push(
        'The council holds NO MEASURES on this building’s schedule, so there is nothing for this statement to be '
        + 'assessed against. Key the schedule from the consent, the certificate or the order that created it.');
    }
    if (!this.trim(st.practitioner_name)) {
      out.push(
        'No accredited practitioner is named. A statement is given on a practitioner’s assessment, and a statement '
        + 'with nobody named on the assessment is one the council cannot check against the accreditation register.');
    }
    if (!this.trim(st.practitioner_accreditation)) {
      out.push(
        'The practitioner’s accreditation number is not recorded. It is what lets the council check they held the '
        + 'accreditation for these measures on the day, and the register keeps it as it stood rather than as it '
        + 'stands now.');
    }
    if (!this.trim(st.signed_by_name)) {
      out.push('Nobody is recorded as having signed the statement. The owner or their agent signs it.');
    }
    if (this.trim(st.practitioner_name) && this.trim(st.signed_by_name)
        && String(st.practitioner_name).trim().toLowerCase() === String(st.signed_by_name).trim().toLowerCase()) {
      out.push(
        `${st.practitioner_name} is recorded as both the practitioner who assessed the measures AND the person who `
        + 'signed the statement. Those have to be two different people: the assessment and the declaration that the '
        + 'assessment was obtained are separate acts, and one person doing both is the commonest defect in a lodged '
        + 'statement.');
    }
    if (!st.assessed_to) {
      out.push(
        'No assessment date is recorded, so the council cannot tell whether the measures were assessed inside the '
        + 'period before the statement.');
    } else {
      const [{ late }] = (await c.query(
        `SELECT ($1::date - $2::date) > $3::int AS late`,
        [st.statement_date, st.assessed_to, window])).rows;
      if (late) {
        out.push(
          `The assessment finished on ${String(st.assessed_to).slice(0, 10)} and the statement is dated `
          + `${String(st.statement_date).slice(0, 10)}, which is more than the ${window} days this council allows `
          + 'between the two. A statement given long after the assessment is a statement about a building as it was, '
          + 'not as it is.');
      }
    }
    if (st.kind === 'supplementary' && Number(st.named) === 0) {
      out.push('This supplementary statement names no measure, so there is no interval it can be said to satisfy.');
    }
    if (st.kind === 'annual' && Number(st.critical_measures) > 0) {
      out.push(
        `This building has ${st.critical_measures} critical measure${Number(st.critical_measures) === 1 ? '' : 's'} `
        + 'with an interval shorter than a year, so it owes SUPPLEMENTARY statements as well as this one. Check '
        + 'whether they have been given: an annual statement does not stand in for them.');
    }
    if (!st.frnsw_copy_confirmed) {
      out.push(
        'The owner has not told the council they gave a copy to Fire and Rescue NSW. That copy is the OWNER’S '
        + 'obligation rather than the council’s, and this product sends nothing anywhere, so this is a question to '
        + 'ask rather than a failure the council owns.');
    }
    if (!st.displayed_confirmed) {
      out.push(
        'The owner has not confirmed that a copy and the current schedule are displayed in the building. It is a '
        + 'separate obligation from lodging and the only one a member of the public can check for themselves.');
    }
    return out;
  }

  /** Re-run the checks on a statement already logged, without accepting it. */
  async recheck(council: string, statementId: string) {
    const [s] = await this.tenant.query<any>(council,
      `SELECT * FROM property.pool_fire_settings WHERE id = 1`);
    return this.tenant.withUser(council, null, async (c) => {
      const warnings = await this.checkStatement(c, statementId, s);
      if (!warnings) throw new NotFoundException('That statement is not on this council’s register.');
      return { statementId, warnings, clean: warnings.length === 0 };
    });
  }

  async statement(council: string, id: string) {
    const [st] = await this.tenant.query<any>(council,
      `SELECT st.*, b.id AS building, b.name AS building_name, b.building_number,
              b.address_text, b.building_class, b.schedule_reference, b.schedule_dated,
              prop.formatted_address AS property_address,
              o.order_number, o.stage AS order_stage, inf.notice_number,
              fc.charge_number, fc.balance AS charge_balance
         FROM property.fire_safety_statement st
         JOIN property.fire_safety_building b ON b.id = st.building_id
         LEFT JOIN property.property prop ON prop.id = b.property_id
         LEFT JOIN property.regulatory_order o ON o.id = st.order_id
         LEFT JOIN property.infringement inf ON inf.id = st.infringement_id
         LEFT JOIN property.fee_charge fc ON fc.id = st.fee_charge_id
        WHERE st.id = $1`, [id]);
    if (!st) throw new NotFoundException('That statement is not on this council’s register.');
    const [named, allMeasures, settings] = await Promise.all([
      this.tenant.query(council,
        `SELECT m.id, m.measure, m.standard_of_performance AS "standardOfPerformance",
                m.is_critical AS "isCritical", m.supplementary_months AS "supplementaryMonths"
           FROM property.fire_safety_statement_measure sm
           JOIN property.fire_safety_measure m ON m.id = sm.measure_id
          WHERE sm.statement_id = $1 ORDER BY m.seq`, [id]),
      this.tenant.query(council,
        `SELECT id, measure, standard_of_performance AS "standardOfPerformance",
                is_critical AS "isCritical", supplementary_months AS "supplementaryMonths"
           FROM property.fire_safety_measure WHERE building_id = $1 ORDER BY seq`, [st.building_id]),
      this.tenant.query<any>(council, `SELECT * FROM property.pool_fire_settings WHERE id = 1`),
    ]);
    const s = (settings as any[])[0] || {};
    const warnings = await this.tenant.withUser(council, null, (c) => this.checkStatement(c, id, s));
    return {
      id: st.id, statementNumber: st.statement_number, kind: st.kind,
      buildingId: st.building_id, buildingNumber: st.building_number, buildingName: st.building_name,
      address: st.property_address || st.address_text,
      buildingClass: st.building_class,
      scheduleReference: st.schedule_reference, scheduleDated: st.schedule_dated,
      statementDate: st.statement_date, assessedFrom: st.assessed_from, assessedTo: st.assessed_to,
      practitionerName: st.practitioner_name,
      practitionerAccreditation: st.practitioner_accreditation,
      practitionerScheme: st.practitioner_scheme,
      signedByName: st.signed_by_name, signedCapacity: st.signed_capacity,
      receivedAt: st.received_at, receivedHow: st.received_how, receivedByName: st.received_by_name,
      frnswCopyConfirmed: st.frnsw_copy_confirmed, frnswReference: st.frnsw_reference,
      displayedConfirmed: st.displayed_confirmed,
      acceptedAt: st.accepted_at, acceptedByName: st.accepted_by_name,
      returnedAt: st.returned_at, returnedReason: st.returned_reason,
      coversTo: st.covers_to, detail: st.detail, notes: st.notes,
      orderId: st.order_id, orderNumber: st.order_number, orderStage: st.order_stage,
      infringementId: st.infringement_id, noticeNumber: st.notice_number,
      feeChargeId: st.fee_charge_id, chargeNumber: st.charge_number, chargeBalance: st.charge_balance,
      namedMeasures: named, allMeasures,
      warnings,
      settings: {
        statementMonths: s.statement_months, annualWindowDays: s.annual_window_days,
        supplementaryWindowDays: s.supplementary_window_days,
        refuseSelfSigned: s.refuse_self_signed, overdueWording: s.overdue_wording,
      },
    };
  }

  /**
   * Accept the statement.
   *
   * ITS OWN PERMISSION, because accepting one is the council saying this
   * building is certified for another year, and because it is the act that moves
   * the clock: nothing else in this half of the module changes when the next
   * statement is due.
   *
   * THE CHECKS BITE HERE AND NOT ON THE WAY IN, for the reason `receive`
   * explains. The self-signed check is the one that is REFUSED rather than
   * warned about, and it is a council setting: every source agrees the
   * practitioner who assessed the measures must not be the person who signs, and
   * a council that has been accepting them has a register full of statements it
   * would otherwise have to reject retrospectively. So the switch exists and its
   * default is to refuse.
   */
  async accept(council: string, userId: string | null, officerName: string | null,
               statementId: string, dto: any) {
    if (!officerName) {
      throw new BadRequestException('Accepting a statement records who accepted it, so your account needs a name on it.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [st] = (await c.query(
        `SELECT st.*, b.name AS building_name,
                (SELECT count(*)::int FROM property.fire_safety_measure m
                  WHERE m.building_id = st.building_id) AS measures
           FROM property.fire_safety_statement st
           JOIN property.fire_safety_building b ON b.id = st.building_id
          WHERE st.id = $1 FOR UPDATE OF st`, [statementId])).rows;
      if (!st) throw new NotFoundException('That statement is not on this council’s register.');
      if (st.accepted_at) throw new ConflictException(`${st.statement_number} has already been accepted.`);
      if (st.returned_at) {
        throw new ConflictException(
          `${st.statement_number} was returned to the owner on ${String(st.returned_at).slice(0, 10)}, so there is `
          + 'nothing to accept. What the owner lodges in answer is a new statement, and the register has to show both '
          + 'rather than one that changed its mind.');
      }
      const [s] = (await c.query(`SELECT * FROM property.pool_fire_settings WHERE id = 1`)).rows;
      if (Number(st.measures) === 0) {
        throw new ConflictException(
          `The council holds no measures on ${st.building_name}'s schedule, so there is nothing this statement can `
          + 'be assessed against and nothing to accept it on. A statement certifies that each measure performs to '
          + 'the standard the schedule specifies: key the schedule from the consent, the certificate or the order '
          + 'that created it, and then accept.');
      }
      if (s?.refuse_self_signed !== false
          && this.trim(st.practitioner_name) && this.trim(st.signed_by_name)
          && String(st.practitioner_name).trim().toLowerCase()
             === String(st.signed_by_name).trim().toLowerCase()) {
        throw new ConflictException(
          `${st.practitioner_name} is recorded as both the accredited practitioner who assessed the measures and the `
          + 'person who signed the statement, and this council refuses a statement signed by its own assessor. The '
          + 'assessment and the declaration that an assessment was obtained are separate acts. Return it to the '
          + 'owner to sign, or change the setting if your council has decided otherwise.');
      }
      const [row] = (await c.query(
        `UPDATE property.fire_safety_statement
            SET accepted_at = now(), accepted_by = $2, accepted_by_name = $3,
                detail = COALESCE($4, detail),
                covers_to = CASE WHEN kind = 'annual'
                  THEN (statement_date
                        + ((SELECT st2.statement_months FROM property.pool_fire_settings st2 WHERE st2.id = 1)
                           * INTERVAL '1 month'))::date
                  ELSE NULL END,
                updated_at = now()
          WHERE id = $1
         RETURNING covers_to AS "coversTo", kind, statement_number AS "statementNumber"`,
        [statementId, userId, officerName, this.trim(dto?.detail)])).rows;
      if (st.kind === 'annual') await this.reschedule(c, st.building_id);
      const [after] = (await c.query(
        `SELECT statement_due_on FROM property.fire_safety_building WHERE id = $1`, [st.building_id])).rows;
      await this.event(c, st.building_id, 'accepted',
        `${row.statementNumber} accepted by ${officerName}.`
        + (st.kind === 'annual'
          ? ` The next annual statement is due ${after?.statement_due_on}, counted from the date on THIS statement `
            + 'rather than from a calendar date, so a building that lodged late does not stay behind for ever.'
          : ' A supplementary statement does not move the annual due date: it satisfies the interval on the critical '
            + 'measures it names and nothing else.'),
        userId, officerName);
      return {
        ok: true, coversTo: row.coversTo, nextDueOn: after?.statement_due_on || null,
        note: st.kind === 'annual'
          ? `Accepted. The next one is due ${after?.statement_due_on}.`
          : 'Accepted. It satisfies the interval on the measures it names; the annual statement is still owed on its '
            + 'own date.',
      };
    });
  }

  /**
   * Return the statement to the owner.
   *
   * A REASON IS REQUIRED, by a database constraint as well as here. The owner is
   * being told their statement is not accepted and has to be able to do
   * something about it, and "returned" with no reason is a council that has
   * stopped the clock on somebody without telling them why.
   *
   * AND THE DUE DATE DOES NOT MOVE. That is the whole reason the due-date rule
   * counts only ACCEPTED annual statements: a building that lodged something
   * defective must not buy another twelve months for having lodged it.
   */
  async returnStatement(council: string, userId: string | null, officerName: string | null,
                        statementId: string, dto: any) {
    const reason = this.trim(dto.reason);
    if (!reason) {
      throw new BadRequestException(
        'Give the reason. The owner is being told their statement is not accepted and has to be able to do something '
        + 'about it, and a statement returned for no recorded reason is a council stopping somebody’s clock without '
        + 'telling them why.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const [st] = (await c.query(
        `SELECT id, building_id, statement_number, kind, accepted_at, returned_at
           FROM property.fire_safety_statement WHERE id = $1 FOR UPDATE`, [statementId])).rows;
      if (!st) throw new NotFoundException('That statement is not on this council’s register.');
      if (st.accepted_at) {
        throw new ConflictException(
          `${st.statement_number} has been accepted. A statement the council accepted is not unaccepted: if it should `
          + 'not have been, record what the council did about it and require a fresh statement, so the register '
          + 'shows both decisions rather than one that was quietly reversed.');
      }
      if (st.returned_at) throw new ConflictException(`${st.statement_number} has already been returned.`);
      await c.query(
        `UPDATE property.fire_safety_statement
            SET returned_at = now(), returned_reason = $2, updated_at = now() WHERE id = $1`,
        [statementId, reason]);
      await this.reschedule(c, st.building_id);
      const [after] = (await c.query(
        `SELECT statement_due_on FROM property.fire_safety_building WHERE id = $1`, [st.building_id])).rows;
      await this.event(c, st.building_id, 'returned',
        `${st.statement_number} returned to the owner: ${reason} The due date has NOT moved, and is still `
        + `${after?.statement_due_on}: a statement the council did not accept does not buy another twelve months.`,
        userId, officerName);
      return {
        ok: true, stillDueOn: after?.statement_due_on || null,
        note: `Returned, and the due date has not moved. It is still ${after?.statement_due_on}, because a statement `
          + 'the council did not accept must not buy a building another year for having lodged something wrong. '
          + 'Send the owner the reason.',
      };
    });
  }

  /** Record the fire safety order that followed. Given in Orders & Notices. */
  async linkOrder(council: string, userId: string | null, officerName: string | null,
                  statementId: string, dto: any) {
    const ref = this.trim(dto.orderNumber);
    if (!ref) throw new BadRequestException('Give the order number, as it was given in Orders & Notices.');
    return this.tenant.withUser(council, userId, async (c) => {
      const [st] = (await c.query(
        `SELECT id, building_id, statement_number, order_id FROM property.fire_safety_statement
          WHERE id = $1 FOR UPDATE`, [statementId])).rows;
      if (!st) throw new NotFoundException('That statement is not on this council’s register.');
      if (st.order_id) throw new ConflictException('An order is already recorded against this statement.');
      const [o] = (await c.query(
        `SELECT id, order_number, stage FROM property.regulatory_order
          WHERE upper(order_number) = upper($1)`, [ref])).rows;
      if (!o) {
        throw new NotFoundException(
          `No order numbered ${ref} is in the register. A fire safety order is a development control order under `
          + 'Schedule 5 of the Environmental Planning and Assessment Act: give it in Orders & Notices, where the '
          + 'provision is a catalogue row the council has confirmed against the Act and the notice of intention and '
          + 'the period for compliance are part of the process. It is not written from here.');
      }
      await c.query(
        `UPDATE property.fire_safety_statement SET order_id = $2, updated_at = now() WHERE id = $1`,
        [statementId, o.id]);
      await this.event(c, st.building_id, 'order',
        `Order ${o.order_number} was given in connection with ${st.statement_number}.`, userId, officerName);
      return { ok: true, orderNumber: o.order_number, stage: o.stage };
    });
  }

  /** Record the penalty notice. Issued in Penalty Notices. */
  async linkNotice(council: string, userId: string | null, officerName: string | null,
                   statementId: string, dto: any) {
    const ref = this.trim(dto.noticeNumber);
    if (!ref) throw new BadRequestException('Give the penalty notice number, as it was issued in Penalty Notices.');
    return this.tenant.withUser(council, userId, async (c) => {
      const [st] = (await c.query(
        `SELECT id, building_id, statement_number, infringement_id FROM property.fire_safety_statement
          WHERE id = $1 FOR UPDATE`, [statementId])).rows;
      if (!st) throw new NotFoundException('That statement is not on this council’s register.');
      if (st.infringement_id) throw new ConflictException('A penalty notice is already recorded against this statement.');
      const [n] = (await c.query(
        `SELECT id, notice_number FROM property.infringement WHERE upper(notice_number) = upper($1)`, [ref])).rows;
      if (!n) {
        throw new NotFoundException(
          `No penalty notice numbered ${ref} is in the register. Issue it in Penalty Notices first, where the offence `
          + 'catalogue and the amount for the financial year of the offence live.');
      }
      await c.query(
        `UPDATE property.fire_safety_statement SET infringement_id = $2, updated_at = now() WHERE id = $1`,
        [statementId, n.id]);
      await this.event(c, st.building_id, 'penalty',
        `Penalty notice ${n.notice_number} was issued in connection with ${st.statement_number}.`,
        userId, officerName);
      return { ok: true, noticeNumber: n.notice_number };
    });
  }

  /** The council's lodgement fee, where it charges one. */
  async chargeStatement(council: string, userId: string | null, officerName: string | null,
                        statementId: string, dto: any) {
    const feeCode = this.trim(dto.feeCode) || 'FIRE_STATEMENT_LODGEMENT';
    return this.tenant.withUser(council, userId, async (c) => {
      const [st] = (await c.query(
        `SELECT st.id, st.building_id, st.statement_number, st.fee_charge_id,
                b.customer_id, b.name AS building_name
           FROM property.fire_safety_statement st
           JOIN property.fire_safety_building b ON b.id = st.building_id
          WHERE st.id = $1 FOR UPDATE OF st`, [statementId])).rows;
      if (!st) throw new NotFoundException('That statement is not on this council’s register.');
      if (st.fee_charge_id) {
        const [fc] = (await c.query(
          `SELECT charge_number FROM property.fee_charge WHERE id = $1`, [st.fee_charge_id])).rows;
        throw new ConflictException(`This statement has already been charged as ${fc?.charge_number}.`);
      }
      if (!st.customer_id) {
        throw new ConflictException(
          `${st.building_name} is not linked to a record on the customer register, so there is nobody to send the `
          + 'charge to. Link the owner to a customer record on the building first.');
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
        throw new ConflictException('This council has no current financial year, so no charge can be raised.');
      }
      const [sched] = (await c.query(
        `SELECT COALESCE(amount_inc_gst, amount) AS amount FROM property.fee_schedule
          WHERE fee_id = $1 AND financial_year_id = $2`, [fee.id, fy.id])).rows;
      if (!sched || sched.amount === null || sched.amount === undefined) {
        throw new ConflictException(
          `${feeCode} has no amount adopted for ${fy.label || 'this financial year'}, so there is nothing for the `
          + 'charge to be raised at. Most councils take a fire safety statement free of charge and Fire and Rescue '
          + 'NSW charges nothing for its copy, so if your council does not charge either, enter NIL in Fees & '
          + 'Charges under Building & Construction: that is how a council shows the decision was deliberate rather '
          + 'than forgotten.');
      }
      const quote = await this.fees.quoteFee(council, fee.id, 1, fy.id);
      const charge = await this.fees.raiseFeeOn(c, userId, {
        feeId: fee.id, customerId: st.customer_id, moduleCode: 'poolfire', sourceRecordId: st.id,
        regarding: `${st.statement_number} · ${st.building_name} · fire safety statement`,
      }, fy.id, quote);
      await c.query(
        `UPDATE property.fire_safety_statement SET fee_charge_id = $2, updated_at = now() WHERE id = $1`,
        [st.id, charge.id]);
      await this.event(c, st.building_id, 'charged',
        `${charge.chargeNumber} raised for ${st.statement_number}.`, userId, officerName);
      return { ok: true, chargeId: charge.id, chargeNumber: charge.chargeNumber, amount: charge.total };
    });
  }

  // ===========================================================================
  // THE PROGRAMME
  // ===========================================================================
  /**
   * What needs doing.
   *
   * THE GROUP WORTH NAMING IS "NEVER LODGED", and it is the commonest
   * building-compliance failure in the state. It is not the same group as
   * "overdue", because a building whose schedule arrived last month is not
   * overdue and a building whose schedule is dated 2019 and has never lodged is
   * years behind. Counting the due date from the SCHEDULE rather than from a
   * calendar year is what makes the difference visible at all.
   *
   * AND "NO SCHEDULE KEYED" is the group that blocks the council's own work: a
   * statement for one of those cannot be accepted, so an owner can lodge
   * perfectly and the council still cannot sign it off.
   */
  async worklist(council: string) {
    const [s] = await this.tenant.query<any>(council,
      `SELECT reminder_lead_days AS lead, overdue_escalate_days AS escalate,
              statement_months AS months
         FROM property.pool_fire_settings WHERE id = 1`);
    const lead = Number(s?.lead ?? 60);
    const escalate = Number(s?.escalate ?? 28);
    const select = `b.id, b.building_number AS "buildingNumber", b.name,
                    b.address_text AS "addressText", prop.formatted_address AS "propertyAddress",
                    b.owner_name AS "ownerName", b.managing_agent AS "managingAgent",
                    b.agent_email AS "agentEmail", b.statement_due_on AS "statementDueOn"`;
    const from = `FROM property.fire_safety_building b
                  LEFT JOIN property.property prop ON prop.id = b.property_id`;
    const [overdue, escalateNow, dueSoon, neverLodged, awaitingCheck, returned, noSchedule, supplementary] =
      await Promise.all([
        this.tenant.query(council,
          `SELECT ${select}, current_date - b.statement_due_on AS "daysOverdue" ${from}
            WHERE b.status = 'active' AND b.statement_due_on < current_date
            ORDER BY b.statement_due_on LIMIT 300`),
        this.tenant.query(council,
          `SELECT ${select}, current_date - b.statement_due_on AS "daysOverdue" ${from}
            WHERE b.status = 'active' AND b.statement_due_on < current_date - $1::int
            ORDER BY b.statement_due_on LIMIT 300`, [escalate]),
        this.tenant.query(council,
          `SELECT ${select} ${from}
            WHERE b.status = 'active'
              AND b.statement_due_on BETWEEN current_date AND current_date + $1::int
            ORDER BY b.statement_due_on LIMIT 300`, [lead]),
        this.tenant.query(council,
          `SELECT ${select}, b.schedule_dated AS "scheduleDated",
                  b.schedule_reference AS "scheduleReference" ${from}
            WHERE b.status = 'active'
              AND NOT EXISTS (SELECT 1 FROM property.fire_safety_statement s
                               WHERE s.building_id = b.id AND s.kind = 'annual'
                                 AND s.accepted_at IS NOT NULL)
            ORDER BY b.schedule_dated NULLS LAST LIMIT 300`),
        this.tenant.query(council,
          `SELECT s.id AS "statementId", b.id, b.name, s.statement_number AS "statementNumber",
                  s.kind, s.statement_date AS "statementDate", s.received_at AS "receivedAt",
                  s.practitioner_name AS "practitionerName", s.signed_by_name AS "signedByName"
             FROM property.fire_safety_statement s
             JOIN property.fire_safety_building b ON b.id = s.building_id
            WHERE s.accepted_at IS NULL AND s.returned_at IS NULL
            ORDER BY s.received_at LIMIT 300`),
        this.tenant.query(council,
          `SELECT s.id AS "statementId", b.id, b.name, s.statement_number AS "statementNumber",
                  s.returned_at AS "returnedAt", s.returned_reason AS "returnedReason"
             FROM property.fire_safety_statement s
             JOIN property.fire_safety_building b ON b.id = s.building_id
            WHERE s.returned_at IS NOT NULL
              /* OF THE SAME KIND. Without that, a supplementary statement
                 accepted on or after the date of a RETURNED annual one cleared
                 the annual one off this list, and the thing the council was
                 chasing disappeared because the owner had satisfied a
                 six-monthly interval on one measure. A supplementary statement
                 does not replace an annual one. */
              AND NOT EXISTS (SELECT 1 FROM property.fire_safety_statement s2
                               WHERE s2.building_id = s.building_id AND s2.accepted_at IS NOT NULL
                                 AND s2.kind = s.kind
                                 AND s2.statement_date >= s.statement_date)
            ORDER BY s.returned_at LIMIT 300`),
        this.tenant.query(council,
          `SELECT ${select}, b.schedule_source AS "scheduleSource",
                  b.schedule_reference AS "scheduleReference" ${from}
            WHERE b.status = 'active'
              AND NOT EXISTS (SELECT 1 FROM property.fire_safety_measure m WHERE m.building_id = b.id)
            ORDER BY b.name LIMIT 300`),
        /* Buildings with a critical measure on a shorter interval, which owe a
           supplementary statement the annual one does not cover. The interval
           itself is per measure, so this reports the buildings and the shortest
           interval on each rather than inventing a due date the schedule does
           not support. */
        this.tenant.query(council,
          `SELECT ${select}, min(m.supplementary_months) AS "shortestMonths",
                  count(*)::int AS "criticalMeasures",
                  (SELECT max(s2.statement_date) FROM property.fire_safety_statement s2
                    WHERE s2.building_id = b.id AND s2.kind = 'supplementary'
                      AND s2.accepted_at IS NOT NULL) AS "lastSupplementaryOn" ${from}
             JOIN property.fire_safety_measure m ON m.building_id = b.id
              AND m.supplementary_months IS NOT NULL
            WHERE b.status = 'active'
            GROUP BY b.id, b.building_number, b.name, b.address_text, prop.formatted_address,
                     b.owner_name, b.managing_agent, b.agent_email, b.statement_due_on
            ORDER BY min(m.supplementary_months) LIMIT 300`),
      ]);
    return {
      leadDays: lead, escalateDays: escalate, statementMonths: Number(s?.months ?? 12),
      overdue, escalateNow, dueSoon, neverLodged, awaitingCheck, returned, noSchedule, supplementary,
    };
  }

  async summary(council: string) {
    const [counts] = await this.tenant.query<any>(council,
      `SELECT count(*) FILTER (WHERE b.status = 'active')::int AS "active",
              count(*) FILTER (WHERE b.status <> 'active')::int AS "gone",
              count(*) FILTER (WHERE b.status = 'active'
                                 AND b.statement_due_on < current_date)::int AS "overdue",
              count(*) FILTER (WHERE b.status = 'active' AND NOT EXISTS (
                SELECT 1 FROM property.fire_safety_measure m WHERE m.building_id = b.id))::int AS "noSchedule",
              count(*) FILTER (WHERE b.status = 'active' AND NOT EXISTS (
                SELECT 1 FROM property.fire_safety_statement s
                 WHERE s.building_id = b.id AND s.kind = 'annual'
                   AND s.accepted_at IS NOT NULL))::int AS "neverLodged"
         FROM property.fire_safety_building b`);
    const [year] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS "statements",
              count(*) FILTER (WHERE s.kind = 'annual')::int AS "annual",
              count(*) FILTER (WHERE s.kind = 'supplementary')::int AS "supplementaryStatements",
              count(*) FILTER (WHERE s.accepted_at IS NOT NULL)::int AS "accepted",
              count(*) FILTER (WHERE s.returned_at IS NOT NULL)::int AS "returnedStatements",
              count(*) FILTER (WHERE s.accepted_at IS NULL AND s.returned_at IS NULL)::int AS "awaitingCheck",
              count(*) FILTER (WHERE s.frnsw_copy_confirmed)::int AS "frnswConfirmed",
              count(*) FILTER (WHERE s.displayed_confirmed)::int AS "displayConfirmed",
              count(*) FILTER (WHERE s.order_id IS NOT NULL)::int AS "orders",
              count(*) FILTER (WHERE s.infringement_id IS NOT NULL)::int AS "penaltyNotices"
         FROM property.fire_safety_statement s
         JOIN property.financial_year fy ON fy.is_current
        WHERE s.statement_date BETWEEN fy.start_date AND fy.end_date`);
    const bySource = await this.tenant.query(council,
      `SELECT schedule_source AS "scheduleSource", count(*)::int AS n
         FROM property.fire_safety_building WHERE status = 'active'
        GROUP BY 1 ORDER BY 2 DESC`);
    const [measures] = await this.tenant.query<any>(council,
      `SELECT count(*)::int AS "measures",
              count(*) FILTER (WHERE is_critical)::int AS "critical",
              count(*) FILTER (WHERE supplementary_months IS NOT NULL)::int AS "onShortIntervals",
              count(DISTINCT building_id) FILTER (WHERE supplementary_months IS NOT NULL)::int
                AS "buildingsOwingSupplementary"
         FROM property.fire_safety_measure m
        WHERE EXISTS (SELECT 1 FROM property.fire_safety_building b
                       WHERE b.id = m.building_id AND b.status = 'active')`);
    return { ...counts, ...year, ...measures, bySource };
  }

  /** The buildings at one property, for the property file's own panel. */
  async forProperty(council: string, propertyId: string) {
    return this.tenant.query(council,
      `SELECT b.id, b.building_number AS "buildingNumber", b.name, b.status,
              b.building_class AS "buildingClass", b.statement_due_on AS "statementDueOn",
              (b.statement_due_on IS NOT NULL AND b.statement_due_on < current_date) AS overdue,
              (SELECT count(*)::int FROM property.fire_safety_measure m WHERE m.building_id = b.id) AS "measures"
         FROM property.fire_safety_building b
        WHERE b.property_id = $1
        ORDER BY b.status, b.name`, [propertyId]);
  }
}
