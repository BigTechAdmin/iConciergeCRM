import { Injectable, NotFoundException, BadRequestException, ConflictException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

/**
 * Read/detail access for a single property, assembling the record plus its
 * parcels/titles, attributes and improvements with lookup labels resolved.
 */
@Injectable()
export class PropertiesService {
  constructor(private readonly tenant: TenantService) {}

  async getOne(council: string, id: string) {
    const rows = await this.tenant.query(
      council,
      `SELECT p.id, p.property_number AS "propertyNumber", p.formatted_address AS "address",
              p.property_name AS "propertyName", p.rate_assessment_number AS "rateAssessmentNumber",
              p.status, p.custom_data AS "customData", p.geometry,
              cls.label AS "classification", cls.code AS "classificationCode",
              jsonb_build_object(
                'buildingName', p.building_name,
                'unitTypeId', p.unit_type_id, 'unitPrefix', p.unit_prefix, 'unitNumber', p.unit_number, 'unitSuffix', p.unit_suffix,
                'unitEndPrefix', p.unit_end_prefix, 'unitEndNumber', p.unit_end_number, 'unitEndSuffix', p.unit_end_suffix,
                'levelTypeId', p.level_type_id, 'levelNumber', p.level_number,
                'housePrefix', p.house_prefix, 'houseNumberFrom', p.house_number_from, 'houseSuffix', p.house_number_suffix,
                'houseEndPrefix', p.house_end_prefix, 'houseNumberTo', p.house_number_to, 'houseEndSuffix', p.house_end_suffix,
                'streetId', p.street_id, 'streetLabel', st.full_name, 'blockNumber', p.block_number
              ) AS "addressParts"
         FROM property.property p
         LEFT JOIN meta.lookup_value cls ON cls.id = p.classification_id
         LEFT JOIN property.street st ON st.id = p.street_id
        WHERE p.id = $1`,
      [id],
    );
    if (!rows.length) throw new NotFoundException('Property not found');
    const property = rows[0];

    property.parcels = await this.tenant.query(
      council,
      `SELECT par.id, par.parcel_number AS "parcelNumber", par.formatted_title AS "title",
              par.lpi_lot_id AS "lpiLotId", par.jurisdiction, par.land_area AS "landArea",
              tt.name AS "titleType", tt.code AS "titleTypeCode",
              (tt.kind IN ('strata','part_strata') OR par.strata_transaction_id IS NOT NULL) AS "isStrata",
              pp.relationship
         FROM property.property_parcel pp
         JOIN property.parcel par ON par.id = pp.parcel_id
         LEFT JOIN property.title_type tt ON tt.id = par.title_type_id
        WHERE pp.property_id = $1`,
      [id],
    );

    property.attributes = await this.tenant.query(
      council,
      `SELECT a.id, lv.label AS "attribute", a.message, a.print_on_certificate AS "printOnCertificate",
              a.start_date AS "startDate", a.end_date AS "endDate"
         FROM property.property_attribute a
         JOIN meta.lookup_value lv ON lv.id = a.attribute_value_id
        WHERE a.property_id = $1`,
      [id],
    );

    property.improvements = await this.tenant.query(
      council,
      `SELECT i.id, it.label AS "type", cm.label AS "constructionMaterial",
              cond.label AS "condition", i.year_built AS "yearBuilt", i.floor_area AS "floorArea"
         FROM property.improvement i
         LEFT JOIN meta.lookup_value it ON it.id = i.improvement_type_id
         LEFT JOIN meta.lookup_value cm ON cm.id = i.construction_material_id
         LEFT JOIN meta.lookup_value cond ON cond.id = i.condition_id
        WHERE i.property_id = $1`,
      [id],
    );

    // Cross-module links: owners/ratepayers (Customer module) + assessments (Rates)
    property.roles = await this.tenant.query(
      council,
      `SELECT r.role, r.ownership_share AS "ownershipShare", c.full_name AS "customer",
              c.customer_number AS "customerNumber"
         FROM property.property_role r
         JOIN property.customer c ON c.id = r.customer_id
        WHERE r.property_id = $1 AND r.is_current
        ORDER BY r.role`,
      [id],
    );

    /* Build 37: the owners each named once (every parcel's owners, and a linked
       registered title's proprietors), and each parcel's zoning. */
    property.ownerNames = (await this.tenant.query<any>(council, `SELECT property.owner_names($1) AS n`, [id]))[0]?.n || null;
    property.parcelZoning = await this.tenant.query(council,
      `SELECT pa.formatted_title AS "title", zv.label AS "zoning"
         FROM property.property_parcel pp JOIN property.parcel pa ON pa.id = pp.parcel_id AND pa.status = 'active'
         LEFT JOIN meta.lookup_value zv ON zv.id = pa.zoning_id
        WHERE pp.property_id = $1 ORDER BY pa.land_area DESC NULLS LAST, pa.parcel_number`, [id]);

    property.assessments = await this.tenant.query(
      council,
      `SELECT assessment_number AS "assessmentNumber", rateable_value AS "rateableValue",
              rating_category AS "ratingCategory", balance
         FROM property.rate_assessment WHERE property_id = $1 AND is_active`,
      [id],
    );

    return property;
  }

  /**
   * Resolve the linked trio — rate assessment ↔ property ↔ customer (owner /
   * ratepayer) — from ANY one of them, so a form that picks one can auto-fill the
   * others. Given an assessment we return its property + ratepayer; given a
   * property we return its owner(s) + any active assessment; given a customer we
   * return their current property + that property's assessment. Best-effort: any
   * link that can't be resolved is returned null.
   */
  async resolveLinks(council: string, input: { assessmentId?: string; propertyId?: string; customerId?: string }) {
    const q = <T = any>(sql: string, params: any[]) => this.tenant.query<T>(council, sql, params);
    let assessmentId = input.assessmentId || null;
    let propertyId = input.propertyId || null;
    let customerId = input.customerId || null;
    let assessment: any = null;

    if (assessmentId) {
      assessment = (await q(`SELECT id, assessment_number AS "number", property_id AS "propertyId", ratepayer_customer_id AS "customerId" FROM property.rate_assessment WHERE id=$1`, [assessmentId]))[0] || null;
      if (assessment) { propertyId = propertyId || assessment.propertyId; customerId = customerId || assessment.customerId; }
    }
    // customer (no property yet) → their current / primary property
    if (!propertyId && customerId) {
      const cp = (await q<any>(`SELECT property_id AS "propertyId" FROM property.property_role WHERE customer_id=$1 AND is_current ORDER BY is_primary DESC, role LIMIT 1`, [customerId]))[0];
      if (cp) propertyId = cp.propertyId;
    }
    let property: any = null; let owners: any[] = [];
    if (propertyId) {
      property = (await q(`SELECT id, formatted_address AS address, property_number AS "propertyNumber" FROM property.property WHERE id=$1`, [propertyId]))[0] || null;
      owners = await q<any>(`SELECT r.customer_id AS "customerId", c.full_name AS name, c.customer_number AS "customerNumber", r.is_primary AS "isPrimary"
                               FROM property.property_role r JOIN property.customer c ON c.id=r.customer_id
                              WHERE r.property_id=$1 AND r.role='owner' AND r.is_current ORDER BY r.is_primary DESC, c.full_name`, [propertyId]);
      if (!customerId && owners.length) customerId = owners[0].customerId;
      if (!assessment) {
        const a = (await q<any>(`SELECT id, assessment_number AS "number" FROM property.rate_assessment WHERE property_id=$1 AND is_active ORDER BY created_at LIMIT 1`, [propertyId]))[0];
        if (a) assessment = a;
      }
    }
    let customer: any = null;
    if (customerId) {
      customer = (await q(`SELECT id, full_name AS name, customer_number AS "customerNumber", email, phone, kind FROM property.customer WHERE id=$1`, [customerId]))[0] || null;
    }
    // Suggest an ownership type from what we know: an organisation ratepayer →
    // company; more than one current owner on the property → joint; otherwise sole.
    let ownership: string | null = null;
    if (customer?.kind === 'organisation') ownership = 'company';
    else if (owners.length > 1) ownership = 'joint';
    else if (owners.length === 1 || customer) ownership = 'sole';
    return { assessment, property, customer, owners, ownership };
  }

  /** Retire a property: hide it from the active register, reversibly (keeps
   *  everything for audit/history; restore puts it back). */
  async retire(council: string, userId: string | null, id: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const r = await c.query(
        `UPDATE property.property SET status='inactive', updated_by=$2 WHERE id=$1 AND status='active' RETURNING id`, [id, userId]);
      if (!r.rowCount) {
        const ex = await c.query(`SELECT status FROM property.property WHERE id=$1`, [id]);
        if (!ex.rowCount) throw new NotFoundException('Property not found');
        throw new BadRequestException(`Property is already ${ex.rows[0].status}.`);
      }
      return { retired: id };
    });
  }

  /**
   * Cancel a property: the record was raised in error and is not land the
   * council rates. Heavier than retiring, and reversible by restore.
   *
   * THROUGH withUser, LIKE ITS TWO NEIGHBOURS, and that is the whole of this
   * change. It ran on `tenant.query`, which opens no transaction and sets no
   * `app.current_user_id`, so the audit trigger wrote the cancellation with
   * `changed_by` NULL. Retiring a property named the officer, creating one named
   * the officer, and cancelling one — the heaviest of the three — was the single
   * act on the register that nobody could be asked about. It showed on the
   * property's own audit screen as a status change by nobody.
   */
  async cancel(council: string, userId: string | null, id: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const r = await c.query(
        `UPDATE property.property SET status='cancelled', updated_by=$2 WHERE id=$1 AND status <> 'cancelled' RETURNING id`,
        [id, userId]);
      if (!r.rowCount) {
        const ex = await c.query(`SELECT status FROM property.property WHERE id=$1`, [id]);
        if (!ex.rowCount) throw new NotFoundException('Property not found');
        throw new BadRequestException('Property is already cancelled.');
      }
      return { cancelled: id };
    });
  }

  /** Put a retired or cancelled property back on the active register. */
  async restore(council: string, userId: string | null, id: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const r = await c.query(
        `UPDATE property.property SET status='active', updated_by=$2 WHERE id=$1 AND status <> 'active' RETURNING id`,
        [id, userId]);
      if (!r.rowCount) {
        const ex = await c.query(`SELECT status FROM property.property WHERE id=$1`, [id]);
        if (!ex.rowCount) throw new NotFoundException('Property not found');
        // Said rather than swallowed. A screen that reports "restored" for a
        // property that was never off the register teaches an officer that the
        // button does nothing, which is how a real failure goes unnoticed.
        throw new BadRequestException('Property is already on the active register.');
      }
      return { restored: id };
    });
  }

  /**
   * Records that stand in the way of permanently deleting a property, in the
   * order an officer wants to read them: the ones that must never be destroyed
   * first, the live business second.
   *
   * Every entry is a child the DATABASE refuses to give up — either RESTRICT
   * (migration 0243: a certificate, and the letters and notices filed against
   * the land) or NO ACTION as it always was (a service request, an application,
   * a booking). The database is the thing that actually stops the delete; this
   * list exists so that what the officer sees is "2 issued certificates
   * (s.10.7 planning / s.603 rates) and 1 development application are in the
   * way" rather than a raw 23503 naming a constraint.
   *
   * Not in the list, deliberately: `imports.import_row.matched_property_id` and
   * `property.parcel_transaction_output.property_id`, which remove() nulls a few
   * lines below — they are pointers at the property, not records about it, and
   * clearing one destroys nothing.
   */
  private static readonly DELETE_BLOCKERS: ReadonlyArray<{ table: string; column: string; label: string; plural: string }> = [
    { table: 'property.certificate', column: 'property_id', label: 'issued certificate (s.10.7 planning / s.603 rates)', plural: 'issued certificates (s.10.7 planning / s.603 rates)' },
    { table: 'property.document', column: 'property_id', label: 'letter or notice filed against the property', plural: 'letters and notices filed against the property' },
    { table: 'property.service_request', column: 'property_id', label: 'service request', plural: 'service requests' },
    { table: 'property.da_application', column: 'property_id', label: 'development application', plural: 'development applications' },
    { table: 'property.da_application_property', column: 'property_id', label: 'development application site link', plural: 'development application site links' },
    { table: 'property.venue_booking', column: 'property_id', label: 'venue booking', plural: 'venue bookings' },
    { table: 'property.waste_booking', column: 'property_id', label: 'waste booking', plural: 'waste bookings' },
    { table: 'property.waste_noticeboard', column: 'property_id', label: 'waste noticeboard entry', plural: 'waste noticeboard entries' },
  ];

  /**
   * Permanently delete a property and everything owned by it. Refuses if it
   * still has CURRENT owners/ratepayers (a live property) unless force=true,
   * and refuses ALWAYS if a record the council must keep hangs off it.
   * Cascade FKs remove parcels-links/roles/attributes/improvements/valuations;
   * we null the non-cascade references and delete attachments + orphaned parcels.
   */
  async remove(council: string, userId: string | null, id: string, force = false) {
    return this.tenant.withUser(council, userId, async (c) => {
      const ex = await c.query(`SELECT id, formatted_address FROM property.property WHERE id=$1::uuid`, [id]);
      if (!ex.rowCount) throw new NotFoundException('Property not found');

      if (!force) {
        const live = await c.query(`SELECT count(*)::int AS n FROM property.property_role WHERE property_id=$1::uuid AND is_current`, [id]);
        if (live.rows[0].n > 0) {
          throw new ConflictException({ message: `This property still has ${live.rows[0].n} current owner/occupier link(s). Remove them, or confirm permanent deletion.`, currentLinks: live.rows[0].n });
        }
      }

      /* The blocker count runs for a FORCED delete too, and that is the point of
       * it. `force` means "yes, I know this property still has a current owner
       * link, delete it anyway" — an officer's judgement about a duplicate
       * record. It has never meant, and must not come to mean, "destroy the
       * certificates". A statutory record is not somebody's to confirm away, so
       * there is no flag here that gets past this. */
      const blockers: Array<{ record: string; count: number }> = [];
      for (const b of PropertiesService.DELETE_BLOCKERS) {
        const n = (await c.query(`SELECT count(*)::int AS n FROM ${b.table} WHERE ${b.column}=$1::uuid`, [id])).rows[0].n as number;
        if (n > 0) blockers.push({ record: `${n} ${n === 1 ? b.label : b.plural}`, count: n });
      }
      if (blockers.length) {
        throw new ConflictException({
          message:
            `This property cannot be permanently deleted — ${blockers.map((b) => b.record).join(', ')} ` +
            `${blockers.length === 1 && blockers[0].count === 1 ? 'is' : 'are'} recorded against it, and deleting the property would destroy ` +
            `${blockers.length === 1 && blockers[0].count === 1 ? 'it' : 'them'}. Retire the property instead — it stays in the register marked inactive, ` +
            `and everything recorded against it stays readable.`,
          blockers,
        });
      }

      // parcels linked to this property (for orphan cleanup after delete)
      const parcels = await c.query(`SELECT parcel_id FROM property.property_parcel WHERE property_id=$1::uuid`, [id]);
      const parcelIds: string[] = parcels.rows.map((r: any) => r.parcel_id);

      // null the references that don't cascade, then remove polymorphic attachments
      await c.query(`UPDATE imports.import_row SET matched_property_id=NULL WHERE matched_property_id=$1::uuid`, [id]);
      await c.query(`UPDATE property.parcel_transaction_output SET property_id=NULL WHERE property_id=$1::uuid`, [id]);
      await c.query(`DELETE FROM property.attachment WHERE entity_code='property' AND record_id=$1`, [String(id)]);

      /* Delete the property. What cascades with it, in full, because a comment
       * that lists only some of it is how three statutory records came to be
       * destroyed without anybody noticing: property_parcel, property_role,
       * improvement, property_attribute, valuation and rate_assessment_property.
       * `dangerous_dog` survives with its property link cleared (SET NULL — the
       * declaration is about the dog), and `rate_assessment`, `permit`,
       * `customer_direct_debit` and `portal_property_claim` survive the same
       * way. Everything else refuses, and was counted above. */
      await c.query(`DELETE FROM property.property WHERE id=$1::uuid`, [id]);

      // best-effort: remove parcels that are now orphaned and unreferenced
      let parcelsRemoved = 0;
      for (const pid of parcelIds) {
        const refs = await c.query(
          `SELECT (SELECT count(*) FROM property.property_parcel WHERE parcel_id=$1::uuid)
                + (SELECT count(*) FROM property.parcel_transaction_input WHERE parcel_id=$1::uuid)
                + (SELECT count(*) FROM property.parcel_transaction_output WHERE parcel_id=$1::uuid)
                + (SELECT count(*) FROM imports.import_row WHERE matched_parcel_id=$1::uuid) AS n`, [pid]);
        if (Number(refs.rows[0].n) === 0) {
          await c.query(`DELETE FROM property.parcel WHERE id=$1::uuid`, [pid]);
          parcelsRemoved++;
        }
      }
      return { deleted: id, address: ex.rows[0].formatted_address, parcelsRemoved };
    });
  }
}
