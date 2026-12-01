import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';
import { AttachmentStorageService } from '../storage/attachment-storage.service';
import { RecordMetadataService } from '../records/record-metadata.service';
import { createHash, randomUUID } from 'node:crypto';

/** Everything behind the Property cog: sub-collections, location, audit, suggest. */
@Injectable()
export class PropertyDetailService {
  constructor(private readonly tenant: TenantService, private readonly storage: AttachmentStorageService,
              private readonly records: RecordMetadataService) {}

  private async lookupId(c: PoolClient, setCode: string, code: string): Promise<string | null> {
    if (!code) return null;
    const r = await c.query(
      `SELECT lv.id FROM meta.lookup_value lv JOIN meta.lookup_set ls ON ls.id=lv.lookup_set_id
        WHERE ls.code=$1 AND lv.code=$2`, [setCode, code]);
    if (!r.rowCount) throw new BadRequestException(`Unknown ${setCode} value "${code}"`);
    return r.rows[0].id;
  }

  // ---- Address typeahead over the council register --------------------------
  /**
   * Quick address find: split the typed text into a number part + street text,
   * match the street against the register, and return ready-to-apply candidates
   * (street id + the number part) so one click fills the structured address.
   */
  async quickFind(council: string, q: string) {
    q = (q || '').trim();
    if (q.length < 2) return [];
    // pull a leading number token (unit/house, e.g. "5/12-14A") off the front
    const m = q.match(/^\s*((?:unit|u|shop|suite|se)\s*)?([0-9][0-9A-Za-z/\- ]*?)\s+([A-Za-z].*)$/i);
    let numberPart = '', streetText = q;
    if (m && /[0-9]/.test(m[2])) { numberPart = m[2].trim(); streetText = m[3].trim(); }
    const rows = await this.tenant.query(council,
      `SELECT s.id AS "streetId",
              (s.name || ' ' || COALESCE(st.abbreviation,'') || ', ' || su.name || ' ' || su.postcode) AS "streetLabel",
              (CASE WHEN $1 ILIKE '%'||su.name||'%' THEN 1 ELSE 0 END) AS sub_match
         FROM property.street s
         JOIN property.suburb su ON su.id = s.suburb_id
         LEFT JOIN property.street_type st ON st.id = s.street_type_id
        WHERE s.is_active AND ($1 ILIKE '%'||s.name||'%' OR s.name ILIKE '%'||$1||'%')
        ORDER BY sub_match DESC, length(s.name) DESC, s.name LIMIT 8`, [streetText]);
    return rows.map((r: any) => ({
      streetId: r.streetId, streetLabel: r.streetLabel, numberPart,
      label: numberPart ? `${numberPart} ${r.streetLabel}` : r.streetLabel,
    }));
  }

  /* Street search for the property form (10 November). It matched the WHOLE
   * typed text against the street name OR the suburb, so "Poplar Ave
   * Elizabeth Hills" (street, type and suburb, the way an address is written)
   * found nothing at all and the officer could not set the street. Each word
   * typed now has to appear somewhere in the street's name, its type (written
   * out or abbreviated), its suburb or its postcode, in any order. */
  async suggestAddress(council: string, q: string) {
    const words = String(q || '').toLowerCase().replace(/[,]/g, ' ').split(/\s+/).filter(Boolean)
      // A house number typed into the street box is not part of the street.
      .filter((w) => !/^\d{1,3}[a-z]?$/.test(w)).slice(0, 6);
    if (!words.length || String(q).trim().length < 2) return [];
    const params = words.map((w) => `%${w.replace(/[%_\\]/g, '\\$&')}%`);
    const streetHay = `lower(s.name || ' ' || COALESCE(st.name,'') || ' ' || COALESCE(st.abbreviation,'') || ' ' || su.name || ' ' || COALESCE(su.postcode,''))`;
    const streetWhere = params.map((_, i) => `${streetHay} LIKE $${i + 1}`).join(' AND ');
    const propWhere = params.map((_, i) => `lower(p.formatted_address) LIKE $${i + 1}`).join(' AND ');
    return this.tenant.query(council,
      `SELECT DISTINCT ON (label) label, street_id AS "streetId", suburb, postcode FROM (
          SELECT (s.name || ' ' || COALESCE(st.abbreviation,'') || ', ' || su.name || ' ' || su.postcode) AS label,
                 s.id AS street_id, su.name AS suburb, su.postcode, 0 AS rank
            FROM property.street s
            JOIN property.suburb su ON su.id = s.suburb_id
            LEFT JOIN property.street_type st ON st.id = s.street_type_id
           WHERE ${streetWhere}
          UNION
          SELECT p.formatted_address AS label, p.street_id, NULL, NULL, 1
            FROM property.property p
           WHERE ${propWhere} AND p.status='active' AND p.street_id IS NOT NULL
        ) x
        ORDER BY label LIMIT 12`, params);
  }

  /* ===========================================================================
   * ONE PRIMARY OWNER, SETTLED IN ONE PLACE.
   *
   * The primary owner is the person the council writes to: it is what the
   * DataWorks extract's PRIMARY_OWNER column is, and what every
   * `ORDER BY is_primary DESC` in rates and customers is ordering by. A unique
   * partial index (`uq_property_primary_owner`) already says there is at most
   * one per property. Nothing said there should be AT LEAST one while the
   * property has a current owner, and nothing cleared the flag off an owner who
   * had stopped being one — so two things were true at once on any property
   * whose ownership had changed:
   *
   *   • the flag stayed on the PREVIOUS owner, who is no longer current, and
   *   • the new owner was not primary, so the extract's PRIMARY_OWNER was blank.
   *
   * A settlement is the commonest transaction a property register handles, and
   * it put the council's own "who do we write to" answer out of date and then
   * left it empty. So every path that ends, adds or transfers an ownership link
   * finishes here, and the rule is written once:
   *
   *   1. a primary flag on a link that is no longer current is cleared;
   *   2. if no CURRENT owner is primary and there is at least one, promote the
   *      one with the largest ownership share, then the earliest start date.
   *
   * Deterministic rather than clever: a council with three equal co-owners gets
   * the one who has been on the title longest, every time, rather than whichever
   * row the planner happened to return.
   * ======================================================================== */
  private async settlePrimaryOwner(c: PoolClient, propertyId: string): Promise<void> {
    await c.query(
      `UPDATE property.property_role SET is_primary=false
        WHERE property_id=$1 AND is_primary AND NOT (is_current AND role='owner')`, [propertyId]);
    const held = await c.query(
      `SELECT 1 FROM property.property_role WHERE property_id=$1 AND is_primary LIMIT 1`, [propertyId]);
    if (held.rowCount) return;
    await c.query(
      `UPDATE property.property_role SET is_primary=true
        WHERE id = (SELECT id FROM property.property_role
                     WHERE property_id=$1 AND role='owner' AND is_current
                     ORDER BY ownership_share DESC NULLS LAST, start_date ASC NULLS FIRST, id
                     LIMIT 1)`, [propertyId]);
  }

  /* ===========================================================================
   * AND THE RATE NOTICE HAS SOMEBODY'S NAME ON IT.
   *
   * `property.rate_assessment` is created by a database trigger the moment a
   * property is inserted (migration 0007), with `ratepayer_customer_id` NULL
   * because at that instant nobody owns it yet. Nothing ever went back and
   * filled it in. The seeded demonstration register has ratepayers because the
   * seed sets them by hand; EVERY property a council creates after go-live had
   * an assessment with no ratepayer on it, for ever, and the arrears list, the
   * notice run and the direct-debit screen all print that blank.
   *
   * So the ratepayer follows the owner — but only where the council has not said
   * otherwise, because the ratepayer is NOT always the owner: a Crown lessee, a
   * managing agent and a life tenant are all legitimately somebody else, and
   * overwriting a deliberate choice on every ownership edit would be a worse
   * fault than the blank. Two cases only:
   *
   *   • the ratepayer is NULL — nobody has decided, so the owner it is;
   *   • the ratepayer is one of the owners whose link this very transaction just
   *     ended — it was tracking the owner, and the owner has just changed.
   *
   * A third party the council typed in deliberately is in neither case and is
   * left alone.
   * ======================================================================== */
  private async followRatepayer(c: PoolClient, propertyId: string, endedCustomerIds: string[] = []): Promise<number> {
    const primary = (await c.query(
      `SELECT customer_id FROM property.property_role
        WHERE property_id=$1 AND is_primary AND is_current AND role='owner' LIMIT 1`, [propertyId])).rows[0];
    if (!primary) return 0;
    const r = await c.query(
      `UPDATE property.rate_assessment
          SET ratepayer_customer_id=$2
        WHERE property_id=$1
          AND status IN ('active','proposed')
          AND (ratepayer_customer_id IS NULL OR ratepayer_customer_id = ANY($3::uuid[]))
          AND ratepayer_customer_id IS DISTINCT FROM $2`,
      [propertyId, primary.customer_id, endedCustomerIds]);
    return r.rowCount || 0;
  }

  // ---- Location -------------------------------------------------------------
  async setLocation(council: string, userId: string | null, id: string, lat: number, lng: number) {
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw new BadRequestException('lat/lng required');
    /* A map pin is set by dragging, but it is also set by typing, and by an
       import that put the columns the wrong way round. Latitude 400 was stored
       without a word, and the property then drew nowhere — which looks like a
       map fault rather than a data fault, and is the sort of thing a council
       chases for a week. The range is the globe rather than NSW on purpose: a
       council near a border, or testing with a point elsewhere, is not wrong,
       and a bound that says "not on Earth" is the one nobody has to argue with. */
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      throw new BadRequestException(
        `That location is not on Earth (latitude ${lat}, longitude ${lng}). `
        + 'Latitude runs from -90 to 90 and longitude from -180 to 180. '
        + 'Somewhere in New South Wales reads about -33 latitude, 151 longitude.');
    }
    return this.tenant.withUser(council, userId, async (c) => {
      const geom = JSON.stringify({ type: 'Point', coordinates: [lng, lat] });
      const r = await c.query(`UPDATE property.property SET geometry=$2::jsonb, updated_by=$3 WHERE id=$1 RETURNING id, geometry`,
        [id, geom, userId]);
      if (!r.rowCount) throw new BadRequestException('Property not found');
      return r.rows[0];
    });
  }

  // ---- Attributes / messages ------------------------------------------------
  listAttributes(council: string, id: string) {
    return this.tenant.query(council,
      `SELECT a.id, lv.code AS "attributeCode", lv.label AS "attribute", a.message,
              a.print_on_certificate AS "printOnCertificate", a.start_date AS "startDate", a.end_date AS "endDate",
              a.amount, a.subfield_values AS "subfieldValues",
              c.fields AS "configFields", c.has_amount AS "hasAmount", c.amount_label AS "amountLabel",
              a.parcel_id AS "parcelId", par.formatted_title AS "parcel"
         FROM property.property_attribute a
         JOIN meta.lookup_value lv ON lv.id = a.attribute_value_id
         LEFT JOIN property.parcel par ON par.id = a.parcel_id
         LEFT JOIN property.property_attribute_type_config c ON c.attribute_value_id = a.attribute_value_id
        WHERE a.property_id=$1 ORDER BY a.start_date DESC NULLS LAST`, [id]);
  }
  addAttribute(council: string, userId: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      const avId = await this.lookupId(c, 'PROPERTY_ATTRIBUTE', dto.attributeCode);
      const parcelId = await this.parcelOf(c, id, dto.parcelId);   // build 37: one parcel, or the whole property
      const r = await c.query(
        `INSERT INTO property.property_attribute (property_id, attribute_value_id, message, print_on_certificate, start_date, end_date, amount, subfield_values, created_by, parcel_id)
         VALUES ($1,$2,$3,$4,COALESCE($5,current_date),$6,$7,$8,$9,$10) RETURNING id`,
        [id, avId, dto.message ?? null, !!dto.printOnCertificate, dto.startDate ?? null, dto.endDate ?? null,
         dto.amount != null && dto.amount !== '' ? Number(dto.amount) : null,
         dto.subfieldValues ? JSON.stringify(dto.subfieldValues) : null, userId, parcelId]);
      return r.rows[0];
    });
  }

  /** The sub-field structure configured for an attribute type (for the capture
   *  form + certificate rendering). */
  async attributeConfig(council: string, attributeCode: string) {
    const r = (await this.tenant.query<any>(council,
      `SELECT c.has_amount AS "hasAmount", c.amount_label AS "amountLabel", c.fields
         FROM property.property_attribute_type_config c
         JOIN meta.lookup_value lv ON lv.id=c.attribute_value_id
         JOIN meta.lookup_set ls ON ls.id=lv.lookup_set_id
        WHERE ls.code='PROPERTY_ATTRIBUTE' AND lv.code=$1`, [attributeCode]))[0];
    return r || { hasAmount: false, amountLabel: null, fields: [] };
  }
  /** All attribute types + their configured sub-field structure (config screen). */
  listAttributeTypes(council: string) {
    return this.tenant.query(council,
      `SELECT lv.code, lv.label, COALESCE(c.has_amount,false) AS "hasAmount", c.amount_label AS "amountLabel", COALESCE(c.fields,'[]'::jsonb) AS fields
         FROM meta.lookup_value lv JOIN meta.lookup_set ls ON ls.id=lv.lookup_set_id
         LEFT JOIN property.property_attribute_type_config c ON c.attribute_value_id=lv.id
        WHERE ls.code='PROPERTY_ATTRIBUTE' AND lv.is_active ORDER BY lv.sort_order, lv.label`);
  }
  saveAttributeConfig(council: string, userId: string | null, attributeCode: string, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      const avId = await this.lookupId(c, 'PROPERTY_ATTRIBUTE', attributeCode);
      if (!avId) throw new BadRequestException(`Unknown attribute ${attributeCode}`);
      const slug = (s: string) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30) || 'field';
      const fields = Array.isArray(dto.fields) ? dto.fields.filter((f: any) => f?.label).slice(0, 4)
        .map((f: any) => ({ code: String(f.code || slug(f.label)), label: String(f.label), kind: ['text', 'coded', 'date', 'number'].includes(f.kind) ? f.kind : 'text', lookupSetCode: f.lookupSetCode || undefined })) : [];
      await c.query(
        `INSERT INTO property.property_attribute_type_config (attribute_value_id, has_amount, amount_label, fields)
         VALUES ($1,$2,$3,$4) ON CONFLICT (attribute_value_id) DO UPDATE SET has_amount=EXCLUDED.has_amount, amount_label=EXCLUDED.amount_label, fields=EXCLUDED.fields`,
        [avId, dto.hasAmount === true, dto.amountLabel || null, JSON.stringify(fields)]);
      return { ok: true };
    });
  }
  /* A DELETE THAT MATCHED NOTHING IS NOT A DELETE, and must not report one.
     All four of these said `{ deleted: <id> }` with a 200 whatever was there,
     so an officer pressing Remove on a screen somebody else had already cleaned
     up was told it worked. The parcel delete alongside them has refused this
     since it was written; these four are brought into line with it. */
  deleteAttribute(council: string, userId: string | null, attrId: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const r = await c.query(`DELETE FROM property.property_attribute WHERE id=$1`, [attrId]);
      if (!r.rowCount) throw new NotFoundException('That attribute is no longer on this property — it may already have been removed.');
      return { deleted: attrId };
    });
  }

  /** Apply one or more attributes to many properties at once (bulk). */
  bulkAddAttribute(council: string, userId: string | null,
                   dto: { propertyIds: string[];
                          attributes?: Array<{ attributeCode: string; message?: string; printOnCertificate?: boolean }>;
                          attributeCode?: string; message?: string; printOnCertificate?: boolean }) {
    // accept either a list of attributes or the single-attribute shape
    const attrs = (dto.attributes?.length ? dto.attributes
                   : dto.attributeCode ? [{ attributeCode: dto.attributeCode, message: dto.message, printOnCertificate: dto.printOnCertificate }]
                   : []).filter((a) => a.attributeCode);
    if (!attrs.length) throw new BadRequestException('Choose at least one attribute to apply');
    if (!dto.propertyIds?.length) throw new BadRequestException('No properties selected');
    return this.tenant.withUser(council, userId, async (c) => {
      const resolved = [] as Array<{ id: string | null; a: any }>;
      for (const a of attrs) resolved.push({ id: await this.lookupId(c, 'PROPERTY_ATTRIBUTE', a.attributeCode), a });
      let applied = 0;
      for (const pid of dto.propertyIds) {
        for (const r of resolved) {
          await c.query(
            `INSERT INTO property.property_attribute (property_id, attribute_value_id, message, print_on_certificate, start_date, created_by)
             VALUES ($1,$2,$3,$4,current_date,$5)`,
            [pid, r.id, r.a.message ?? null, !!r.a.printOnCertificate, userId]);
          applied++;
        }
      }
      return { applied, properties: dto.propertyIds.length, attributes: attrs.length };
    });
  }

  // ---- Improvements / Buildings ---------------------------------------------
  listImprovements(council: string, id: string) {
    return this.tenant.query(council,
      `SELECT i.id, it.label AS "type", it.code AS "typeCode",
              cl.label AS "classification", cl.code AS "classificationCode",
              st.label AS "subType", st.code AS "subTypeCode",
              cm.label AS "constructionMaterial", cm.code AS "constructionMaterialCode",
              lm.label AS "liningMaterial", lm.code AS "liningMaterialCode",
              ce.label AS "ceilingMaterial", ce.code AS "ceilingMaterialCode",
              qs.label AS "qualityOfStyle", qs.code AS "qualityOfStyleCode",
              cond.label AS "condition", cond.code AS "conditionCode", i.year_built AS "yearBuilt", i.floor_area AS "floorArea", i.description,
              i.storeys, i.footprint, bu.label AS "buildingUse", bu.code AS "buildingUseCode",
              oc.label AS "occupancyClass", oc.code AS "occupancyClassCode", i.accessible, i.demolished, i.demolition_date AS "demolitionDate"
         FROM property.improvement i
         LEFT JOIN meta.lookup_value it ON it.id=i.improvement_type_id
         LEFT JOIN meta.lookup_value cl ON cl.id=i.classification_id
         LEFT JOIN meta.lookup_value st ON st.id=i.sub_type_id
         LEFT JOIN meta.lookup_value cm ON cm.id=i.construction_material_id
         LEFT JOIN meta.lookup_value lm ON lm.id=i.lining_material_id
         LEFT JOIN meta.lookup_value ce ON ce.id=i.ceiling_material_id
         LEFT JOIN meta.lookup_value qs ON qs.id=i.quality_of_style_id
         LEFT JOIN meta.lookup_value cond ON cond.id=i.condition_id
         LEFT JOIN meta.lookup_value bu ON bu.id=i.building_use_id
         LEFT JOIN meta.lookup_value oc ON oc.id=i.occupancy_class_id
        WHERE i.property_id=$1 ORDER BY i.demolished, i.created_at`, [id]);
  }
  addImprovement(council: string, userId: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      const r = await c.query(
        `INSERT INTO property.improvement
           (property_id, improvement_type_id, classification_id, sub_type_id, construction_material_id, lining_material_id,
            ceiling_material_id, quality_of_style_id, condition_id, year_built, floor_area, description,
            storeys, footprint, building_use_id, occupancy_class_id, accessible, demolished, demolition_date)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) RETURNING id`,
        [id, await this.lookupId(c, 'IMPROVEMENT_TYPE', dto.typeCode),
         dto.classificationCode ? await this.lookupId(c, 'IMPROVEMENT_CLASSIFICATION', dto.classificationCode) : null,
         dto.subTypeCode ? await this.lookupId(c, 'IMPROVEMENT_SUB_TYPE', dto.subTypeCode) : null,
         dto.constructionMaterialCode ? await this.lookupId(c, 'CONSTRUCTION_MATERIAL', dto.constructionMaterialCode) : null,
         dto.liningMaterialCode ? await this.lookupId(c, 'LINING_MATERIAL', dto.liningMaterialCode) : null,
         dto.ceilingMaterialCode ? await this.lookupId(c, 'CEILING_MATERIAL', dto.ceilingMaterialCode) : null,
         dto.qualityOfStyleCode ? await this.lookupId(c, 'QUALITY_OF_STYLE', dto.qualityOfStyleCode) : null,
         dto.conditionCode ? await this.lookupId(c, 'IMPROVEMENT_CONDITION', dto.conditionCode) : null,
         dto.yearBuilt ?? null, dto.floorArea ?? null, dto.description ?? null,
         dto.storeys ?? null, dto.footprint ?? null,
         dto.buildingUseCode ? await this.lookupId(c, 'BUILDING_USE', dto.buildingUseCode) : null,
         dto.occupancyClassCode ? await this.lookupId(c, 'NCC_CLASS', dto.occupancyClassCode) : null,
         dto.accessible ?? null, !!dto.demolished, dto.demolitionDate || null]);
      return r.rows[0];
    });
  }
  deleteImprovement(council: string, userId: string | null, impId: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const r = await c.query(`DELETE FROM property.improvement WHERE id=$1`, [impId]);
      if (!r.rowCount) throw new NotFoundException('That building record is no longer on this property — it may already have been removed.');
      return { deleted: impId };
    });
  }

  // ---- Ownership (roles ↔ customers) ---------------------------------------
  listRoles(council: string, id: string) {
    return this.tenant.query(council,
      `SELECT r.id, r.role, r.ownership_share AS "ownershipShare", r.ownership_type AS "ownershipType",
              r.purchase_date AS "purchaseDate", r.sale_price AS "salePrice", r.start_date AS "startDate", r.is_current AS "isCurrent",
              r.is_primary AS "isPrimary", c.id AS "customerId", c.full_name AS "customer", c.customer_number AS "customerNumber",
              r.parcel_id AS "parcelId", par.formatted_title AS "parcel"
         FROM property.property_role r JOIN property.customer c ON c.id=r.customer_id
         LEFT JOIN property.parcel par ON par.id = r.parcel_id
        WHERE r.property_id=$1 ORDER BY r.is_primary DESC, r.is_current DESC, r.role`, [id]);
  }

  /** Mark one ownership link as the primary owner (clears any other primary). */
  async setPrimaryRole(council: string, userId: string | null, roleId: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const row = (await c.query(
        `SELECT property_id, is_current, role FROM property.property_role WHERE id=$1`, [roleId])).rows[0];
      if (!row) throw new NotFoundException('That ownership link is no longer on this property.');
      /* The primary owner is who the council writes to, so it has to be somebody
         it can still write to. Naming a former owner is how a rate notice goes
         to the person who sold the house. */
      if (!row.is_current) throw new BadRequestException('That owner link has ended, so it cannot be the primary owner. Record the current owner first.');
      if (row.role !== 'owner') throw new BadRequestException('Only an owner can be the primary owner. This link is recorded as a different role.');
      await c.query(`UPDATE property.property_role SET is_primary=false WHERE property_id=$1 AND is_primary`, [row.property_id]);
      await c.query(`UPDATE property.property_role SET is_primary=true WHERE id=$1`, [roleId]);
      return { primary: roleId };
    });
  }
  addRole(council: string, userId: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      // Prefer linking an EXISTING customer (chosen from the typeahead). Fall back
      // to find-or-create by name so a new contact can still be added inline.
      let customerId: string;
      if (dto.customerId) {
        const ex = await c.query(`SELECT id FROM property.customer WHERE id=$1`, [dto.customerId]);
        if (!ex.rowCount) throw new BadRequestException('Chosen customer not found');
        customerId = ex.rows[0].id;
      } else {
        let cust = await c.query(`SELECT id FROM property.customer WHERE full_name=$1 AND is_active LIMIT 1`, [dto.customerName]);
        if (cust.rowCount) customerId = cust.rows[0].id;
        else {
          // customer kind is person/organisation — infer it for company-like roles/ownership
          const orgRole = ['commercial_tenant', 'government', 'community', 'mortgagee', 'trustee'].includes(dto.role);
          const orgOwn = ['COMPANY', 'TRUST', 'GOVT', 'OC', 'ABORIGINAL', 'COMMTITLE'].includes(dto.ownershipType);
          const kind = dto.kind === 'organisation' || dto.kind === 'person' ? dto.kind : (orgRole || orgOwn ? 'organisation' : 'person');
          const num = await c.query(`SELECT meta.next_sequence_value('CUSTOMER_NUMBER') AS v`);
          const ins = await c.query(`INSERT INTO property.customer (customer_number, full_name, kind) VALUES ($1,$2,$3) RETURNING id`,
            [num.rows[0].v, dto.customerName, kind]);
          customerId = ins.rows[0].id;
        }
      }
      // A primary owner is exclusive — clear any existing primary first.
      if (dto.isPrimary) await c.query(`UPDATE property.property_role SET is_primary=false WHERE property_id=$1 AND is_primary`, [id]);
      let parcelId = await this.parcelOf(c, id, dto.parcelId);   // build 37: an owner of one parcel, or of the whole property
      /* Build 38: ownership is held on land parcels. An owner of a property of one parcel owns that parcel. */
      if (!parcelId && (dto.role || 'owner') === 'owner') {
        const only = (await c.query(`SELECT pp.parcel_id FROM property.property_parcel pp JOIN property.parcel pa ON pa.id = pp.parcel_id AND pa.status = 'active' WHERE pp.property_id = $1`, [id])).rows;
        if (only.length === 1) parcelId = only[0].parcel_id;
      }
      const r = await c.query(
        `INSERT INTO property.property_role
           (property_id, customer_id, role, ownership_share, ownership_type, purchase_date, sale_price, transfer_date, land_registry_ref, is_primary, parcel_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [id, customerId, dto.role || 'owner', dto.ownershipShare ?? null, dto.ownershipType ?? null,
         dto.purchaseDate || null, dto.salePrice ?? null, dto.transferDate || null, dto.landRegistryRef ?? null, !!dto.isPrimary, parcelId]);
      // The first owner of a property is the primary one without anybody having
      // to tick a box for it, which is what stops a register full of properties
      // the council has no "who do we write to" answer for.
      await this.settlePrimaryOwner(c, id);
      await this.followRatepayer(c, id);
      return r.rows[0];
    });
  }
  endRole(council: string, userId: string | null, roleId: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const r = await c.query(
        `UPDATE property.property_role SET is_current=false, end_date=current_date
          WHERE id=$1 AND is_current RETURNING property_id, customer_id`, [roleId]);
      if (!r.rowCount) {
        const ex = await c.query(`SELECT is_current FROM property.property_role WHERE id=$1`, [roleId]);
        if (!ex.rowCount) throw new NotFoundException('That ownership link is no longer on this property.');
        throw new BadRequestException('That link has already ended.');
      }
      // Ending the primary owner's link left the flag on them: a former owner
      // marked as the person to write to, and no current one.
      if (r.rows[0].property_id) {   // build 38: an owner of a parcel in no property has no property to settle
        await this.settlePrimaryOwner(c, r.rows[0].property_id);
        await this.followRatepayer(c, r.rows[0].property_id, [r.rows[0].customer_id]);
      }
      return { ended: roleId };
    });
  }

  /**
   * Change of ownership in one step: end the current owner(s) and record the new
   * owner with the settlement/transfer detail together (a proper transfer, not
   * two separate edits).
   */
  transferOwnership(council: string, userId: string | null, propertyId: string, dto: any) {
    if (!dto?.newOwnerName) throw new BadRequestException('Enter the new owner');
    const effective = dto.transferDate || null;
    return this.tenant.withUser(council, userId, async (c) => {
      // 1) retire the current owners (unless told to keep them, e.g. adding a co-owner)
      let ended = 0;
      let endedCustomerIds: string[] = [];
      /* Build 37: a transfer of ONE parcel. The owners of that parcel end; an owner
         of the whole property keeps every other parcel, so their whole-property
         link becomes one link per remaining parcel before the sold one ends. */
      const parcelId = await this.parcelOf(c, propertyId, dto.parcelId);
      if (dto.endCurrent !== false && parcelId) {
        const whole = (await c.query(`SELECT * FROM property.property_role WHERE property_id=$1 AND role='owner' AND is_current AND parcel_id IS NULL`, [propertyId])).rows;
        const others = (await c.query(`SELECT pp.parcel_id FROM property.property_parcel pp JOIN property.parcel pa ON pa.id=pp.parcel_id AND pa.status='active' WHERE pp.property_id=$1 AND pp.parcel_id <> $2`, [propertyId, parcelId])).rows.map((x: any) => x.parcel_id);
        for (const w of whole) {
          // The whole-property link ends first, so the primary owner flag can pass to its first remaining parcel.
          await c.query(`UPDATE property.property_role SET is_current=false, end_date=COALESCE($2, current_date), is_primary=false WHERE id=$1`, [w.id, effective]);
          let first = true;
          for (const other of others) {
            await c.query(
              `INSERT INTO property.property_role (property_id, customer_id, role, ownership_share, ownership_type, purchase_date, sale_price, transfer_date, land_registry_ref, start_date, is_primary, parcel_id)
               VALUES ($1,$2,'owner',$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
              [propertyId, w.customer_id, w.ownership_share, w.ownership_type, w.purchase_date, w.sale_price, w.transfer_date, w.land_registry_ref, w.start_date, !!w.is_primary && first, other]);
            first = false;
          }
        }
        const r = await c.query(
          `UPDATE property.property_role SET is_current=false, end_date=COALESCE($3, current_date)
            WHERE property_id=$1 AND role='owner' AND is_current AND parcel_id=$2 RETURNING customer_id`, [propertyId, parcelId, effective]);
        ended = (r.rowCount || 0) + whole.length;
        endedCustomerIds = r.rows.map((x: any) => x.customer_id).filter((id: string) => !whole.some((w) => w.customer_id === id && others.length));
      } else if (dto.endCurrent !== false) {
        const r = await c.query(
          `UPDATE property.property_role SET is_current=false, end_date=COALESCE($2, current_date)
            WHERE property_id=$1 AND role='owner' AND is_current RETURNING customer_id`, [propertyId, effective]);
        ended = r.rowCount || 0;
        endedCustomerIds = r.rows.map((x: any) => x.customer_id);
      }
      // 2) link an existing customer (typeahead) or find-or-create by name
      let customerId: string;
      if (dto.customerId) {
        const ex = await c.query(`SELECT id FROM property.customer WHERE id=$1`, [dto.customerId]);
        if (!ex.rowCount) throw new BadRequestException('Chosen customer not found');
        customerId = ex.rows[0].id;
      } else {
        let cust = await c.query(`SELECT id FROM property.customer WHERE full_name=$1 AND is_active LIMIT 1`, [dto.newOwnerName]);
        if (cust.rowCount) customerId = cust.rows[0].id;
        else {
          const orgOwn = ['COMPANY', 'TRUST', 'GOVT', 'OC', 'ABORIGINAL', 'COMMTITLE'].includes(dto.ownershipType);
          const num = await c.query(`SELECT meta.next_sequence_value('CUSTOMER_NUMBER') AS v`);
          const ins = await c.query(`INSERT INTO property.customer (customer_number, full_name, kind) VALUES ($1,$2,$3) RETURNING id`,
            [num.rows[0].v, dto.newOwnerName, orgOwn ? 'organisation' : 'person']);
          customerId = ins.rows[0].id;
        }
      }
      // 3) record the new owner with the transfer detail
      const ins = await c.query(
        `INSERT INTO property.property_role
           (property_id, customer_id, role, ownership_share, ownership_type, purchase_date, sale_price, transfer_date, land_registry_ref, start_date, parcel_id)
         VALUES ($1,$2,'owner',$3,$4,$5,$6,$7,$8,COALESCE($9,current_date),$10) RETURNING id`,
        [propertyId, customerId, dto.ownershipShare ?? null, dto.ownershipType ?? null,
         dto.purchaseDate || effective, dto.salePrice ?? null, effective, dto.landRegistryRef ?? null, effective, parcelId]);
      /* A settlement is the commonest thing this register does, and it was the
         transaction that broke the "who do we write to" answer: the flag stayed
         on the seller and the buyer did not get it, so the DataWorks extract's
         PRIMARY_OWNER came out blank for every property that had ever changed
         hands. */
      await this.settlePrimaryOwner(c, propertyId);
      // …and the rate notice goes to the buyer rather than to a blank, or to the
      // person who sold the house. Only where it was tracking an owner this
      // settlement just ended: a ratepayer the council typed in deliberately is
      // left where it is.
      const ratepayerMoved = await this.followRatepayer(c, propertyId, endedCustomerIds);
      const primary = (await c.query(
        `SELECT id FROM property.property_role WHERE property_id=$1 AND is_primary`, [propertyId])).rows[0];
      return {
        transferred: ins.rows[0].id, previousOwnersEnded: ended,
        primaryOwner: primary?.id ?? null, assessmentsRebilled: ratepayerMoved,
      };
    });
  }

  // ---- Valuations -----------------------------------------------------------
  listValuations(council: string, id: string) {
    return this.tenant.query(council,
      `SELECT id, source, valuation_type AS "valuationType", land_value AS "landValue",
              capital_improved_value AS "capitalImprovedValue", site_value AS "siteValue",
              annual_value AS "annualValue", rental_value AS "rentalValue",
              effective_date AS "effectiveDate", vg_reference AS "vgReference", is_current AS "isCurrent", notes
         FROM property.valuation WHERE property_id=$1 ORDER BY effective_date DESC NULLS LAST, created_at DESC`, [id]);
  }
  addValuation(council: string, userId: string | null, id: string, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      const num = (v: any) => (v === '' || v === undefined || v === null ? null : Number(v));
      // The insert defaults is_current to true (dto.isCurrent !== false), so the
      // "clear the others" step must use the SAME condition — otherwise adding a
      // valuation without explicitly ticking Current leaves TWO current rows.
      if (dto.isCurrent !== false) await c.query(`UPDATE property.valuation SET is_current=false WHERE property_id=$1`, [id]);
      const r = await c.query(
        `INSERT INTO property.valuation
           (property_id, source, valuation_type, land_value, capital_improved_value, site_value, annual_value, rental_value, effective_date, vg_reference, is_current, notes, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
        [id, dto.source ?? null, dto.valuationType ?? 'general', num(dto.landValue), num(dto.capitalImprovedValue), num(dto.siteValue),
         num(dto.annualValue), num(dto.rentalValue), dto.effectiveDate || null, dto.vgReference ?? null, dto.isCurrent !== false, dto.notes ?? null, userId]);
      return r.rows[0];
    });
  }
  /**
   * Remove a valuation, and do not leave the property without a current one.
   *
   * The current valuation is what a rate is struck on. Deleting it used to clear
   * the row and stop: a property with four years of valuations behind it was
   * left with four rows and none of them current, and the next thing to ask
   * "what is this land worth" got nothing. The officer's act was "remove the
   * valuation I keyed by mistake", and what they meant by it was obviously "go
   * back to the one before" — so that is what happens, and the response says so
   * by name rather than leaving it to be noticed.
   */
  deleteValuation(council: string, userId: string | null, valuationId: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      const was = (await c.query(
        `DELETE FROM property.valuation WHERE id=$1 RETURNING property_id, is_current`, [valuationId])).rows[0];
      if (!was) throw new NotFoundException('That valuation is no longer on this property — it may already have been removed.');
      if (!was.is_current) return { deleted: valuationId, promoted: null };
      const next = (await c.query(
        `UPDATE property.valuation SET is_current=true
          WHERE id = (SELECT id FROM property.valuation WHERE property_id=$1
                       ORDER BY effective_date DESC NULLS LAST, created_at DESC LIMIT 1)
        RETURNING id, effective_date AS "effectiveDate"`, [was.property_id])).rows[0];
      return { deleted: valuationId, promoted: next || null };
    });
  }

  // ---- Parcels & titles -----------------------------------------------------
  listParcels(council: string, id: string) {
    return this.tenant.query(council,
      `SELECT par.id, par.parcel_number AS "parcelNumber", par.formatted_title AS "title",
              tt.name AS "titleType", tt.code AS "titleTypeCode", par.title_fields AS "titleFields",
              par.lpi_lot_id AS "lpiLotId", par.land_area AS "landArea", par.unit_entitlement AS "unitEntitlement",
              par.status, sv.code AS "statusTypeCode", sv.label AS "statusType", pp.relationship,
              /* Build 37: each parcel's own zoning, its owners, its attributes, its strata scheme and its registered title. */
              zv.code AS "zoningCode", zv.label AS "zoning",
              par.land_title_id AS "landTitleId", lt.title_ref AS "landTitleRef",
              st.plan_type AS "schemePlanType", st.plan_number AS "schemePlan", ps.plan_type AS "parentSchemePlanType", ps.plan_number AS "parentSchemePlan",
              (SELECT string_agg(DISTINCT c.full_name, ' & ') FROM property.property_role r JOIN property.customer c ON c.id = r.customer_id
                WHERE r.property_id = pp.property_id AND r.is_current AND r.role = 'owner' AND (r.parcel_id = par.id OR r.parcel_id IS NULL)) AS "owners",
              (SELECT string_agg(DISTINCT COALESCE(c.full_name, tp.name), ' & ') FROM property.land_title_proprietor tp LEFT JOIN property.customer c ON c.id = tp.customer_id
                WHERE tp.title_id = par.land_title_id AND tp.ended_dealing_id IS NULL) AS "registeredProprietors",
              (SELECT count(*)::int FROM property.property_attribute a WHERE a.parcel_id = par.id) AS "attributes"
         FROM property.property_parcel pp
         JOIN property.parcel par ON par.id=pp.parcel_id
         LEFT JOIN property.title_type tt ON tt.id=par.title_type_id
         LEFT JOIN meta.lookup_value sv ON sv.id=par.status_type_id
         LEFT JOIN meta.lookup_value zv ON zv.id=par.zoning_id
         LEFT JOIN property.land_title lt ON lt.id=par.land_title_id
         LEFT JOIN property.parcel_transaction st ON st.id=par.strata_transaction_id
         LEFT JOIN property.parcel_transaction ps ON ps.id=st.parent_transaction_id
        WHERE pp.property_id=$1 ORDER BY pp.relationship, par.parcel_number`, [id]);
  }

  // ---- Edit a parcel's title details (authorised users) ---------------------
  async updateParcel(council: string, userId: string | null, parcelId: string, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      let ttId: string | null = null;
      if (dto.titleTypeCode) {
        const t = await c.query(`SELECT id FROM property.title_type WHERE code=$1`, [dto.titleTypeCode]);
        if (!t.rowCount) throw new BadRequestException(`Unknown title type ${dto.titleTypeCode}`);
        ttId = t.rows[0].id;
      }
      let titleFields: string | null = null;
      if (dto.titleFields && typeof dto.titleFields === 'object') {
        const typeId = ttId || (await c.query(`SELECT title_type_id FROM property.parcel WHERE id=$1`, [parcelId])).rows[0]?.title_type_id || null;
        titleFields = JSON.stringify(typeId ? await this.titleFieldsFor(c, typeId, dto.titleFields) : dto.titleFields);
      }
      let statusTypeId: string | null = null;
      if (dto.statusTypeCode) {
        statusTypeId = await this.lookupId(c, 'PARCEL_STATUS_TYPE', dto.statusTypeCode);
        if (!statusTypeId) throw new BadRequestException(`Unknown parcel status type ${dto.statusTypeCode}`);
      }
      /* Build 37: the parcel's own zoning ('' clears it) and, on Norfolk Island, its registered title. */
      const zoningSet = dto.zoningCode !== undefined;
      const zoningId = zoningSet && dto.zoningCode ? await this.zoningId(c, dto.zoningCode) : null;
      const titleSet = dto.landTitleId !== undefined;
      const landTitleId = titleSet && dto.landTitleId ? await this.landTitleId(c, dto.landTitleId) : null;
      const r = await c.query(
        `UPDATE property.parcel SET
            zoning_id     = CASE WHEN $8 THEN $9::uuid ELSE zoning_id END,
            land_title_id = CASE WHEN $10 THEN $11::uuid ELSE land_title_id END,
            title_type_id = COALESCE($2, title_type_id),
            title_fields  = COALESCE($3::jsonb, title_fields),
            land_area     = COALESCE($4, land_area),
            lpi_lot_id    = COALESCE($5, lpi_lot_id),
            status_type_id = COALESCE($7, status_type_id),
            updated_by    = $6
          WHERE id=$1 RETURNING id, formatted_title AS "title"`,
        [parcelId, ttId, titleFields, dto.landArea ?? null, dto.lpiLotId ?? null, userId, statusTypeId, zoningSet, zoningId, titleSet, landTitleId]);
      if (!r.rowCount) throw new BadRequestException('Parcel not found');
      return r.rows[0];
    });
  }

  /** Build 37: a zoning (the council's planning classification list) by code. */
  private async zoningId(c: any, code: string): Promise<string> {
    const r = await c.query(`SELECT lv.id FROM meta.lookup_value lv JOIN meta.lookup_set ls ON ls.id=lv.lookup_set_id WHERE ls.code='PROPERTY_CLASSIFICATION' AND lv.code=$1 AND lv.is_active`, [code]);
    if (!r.rowCount) throw new BadRequestException(`"${code}" is not a zoning on the council's list.`);
    return r.rows[0].id;
  }
  /** Build 37: a registered title (land titles register) by id or title reference. */
  private async landTitleId(c: any, ref: string): Promise<string> {
    const r = await c.query(`SELECT id FROM property.land_title WHERE (id::text = $1 OR lower(title_ref) = lower($1)) AND status = 'current'`, [String(ref)]);
    if (!r.rowCount) throw new BadRequestException(`There is no current registered title ${ref}.`);
    return r.rows[0].id;
  }
  /** Build 37: a parcel of this property, or a plain refusal. */
  private async parcelOf(c: any, propertyId: string, parcelId: any): Promise<string | null> {
    if (!parcelId) return null;
    const r = await c.query(`SELECT 1 FROM property.property_parcel WHERE property_id=$1 AND parcel_id=$2`, [propertyId, String(parcelId)]);
    if (!r.rowCount) throw new BadRequestException('That parcel is not part of this property.');
    return String(parcelId);
  }

  /** The values a parcel of this title type keeps: its own fields only, the required ones present. */
  private async titleFieldsFor(c: any, typeId: string, values: Record<string, any>) {
    const fields = (await c.query(`SELECT code, label, is_required FROM property.title_type_field WHERE title_type_id=$1 ORDER BY display_order`, [typeId])).rows;
    if (!fields.length) return values;
    const out: Record<string, string> = {};
    for (const f of fields) {
      const v = String(values?.[f.code] ?? '').trim();
      if (v) out[f.code] = v.slice(0, 60);
      else if (f.is_required) throw new BadRequestException(`Enter the ${f.label} for this title.`);
    }
    return out;
  }

  /** Create a new parcel/title and link it to a property (Lot/Plan/DP etc.). */
  async addParcel(council: string, userId: string | null, propertyId: string, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      const made = await this.createParcel(c, userId, dto);
      const existing = await c.query(`SELECT count(*)::int AS n FROM property.property_parcel WHERE property_id=$1`, [propertyId]);
      const rel = existing.rows[0].n === 0 ? 'primary' : 'associated';
      await c.query(`INSERT INTO property.property_parcel (property_id, parcel_id, relationship) VALUES ($1,$2,$3)`, [propertyId, made.id, rel]);
      return made;
    });
  }

  /** A new land parcel with its title, area, zoning and registered title (build 38: shared by a property's
   *  Parcels & Titles tab and the Land Parcels register, where a parcel is made before any property). */
  private async createParcel(c: any, userId: string | null, dto: any): Promise<{ id: string; parcelNumber: string; title: string }> {
    {
      let ttId: string | null = null;
      if (dto.titleTypeCode) {
        const t = await c.query(`SELECT id FROM property.title_type WHERE code=$1`, [dto.titleTypeCode]);
        if (!t.rowCount) throw new BadRequestException(`Unknown title type ${dto.titleTypeCode}`);
        ttId = t.rows[0].id;
      }
      const num = (await c.query(`SELECT meta.next_sequence_value('PARCEL_NUMBER') AS v`)).rows[0].v;
      let titleFields: any = {};
      if (dto.lot) titleFields.lot = String(dto.lot).trim();
      if (dto.plan) titleFields.plan = String(dto.plan).trim();
      if (dto.section) titleFields.section = String(dto.section).trim();
      /* Build 35: the fields of whichever title type was chosen (Lot, Section,
         Portion, Sheet, Volume, Folio...), checked against what that type asks for. */
      if (dto.titleFields && typeof dto.titleFields === 'object') titleFields = { ...titleFields, ...dto.titleFields };
      if (ttId) titleFields = await this.titleFieldsFor(c, ttId, titleFields);
      let statusTypeId: string | null = null;
      if (dto.statusTypeCode) {
        statusTypeId = await this.lookupId(c, 'PARCEL_STATUS_TYPE', dto.statusTypeCode);
        if (!statusTypeId) throw new BadRequestException(`Unknown parcel status type ${dto.statusTypeCode}`);
      }
      const zoningId = dto.zoningCode ? await this.zoningId(c, dto.zoningCode) : null;
      const landTitleId = dto.landTitleId ? await this.landTitleId(c, dto.landTitleId) : null;
      const pr = await c.query(
        `INSERT INTO property.parcel (parcel_number, title_type_id, title_fields, land_area, lpi_lot_id, status_type_id, jurisdiction, created_by, updated_by, zoning_id, land_title_id)
         VALUES ($1,$2,$3::jsonb,$4,$5,$7,'NSW',$6,$6,$8,$9) RETURNING id, formatted_title AS "title"`,
        [num, ttId, JSON.stringify(titleFields), dto.landArea != null && dto.landArea !== '' ? Number(dto.landArea) : null,
         dto.lpiLotId || null, userId, statusTypeId, zoningId, landTitleId]);
      return { id: pr.rows[0].id, parcelNumber: num, title: pr.rows[0].title };
    }
  }

  /* ---- THE LAND PARCELS REGISTER (build 38, Changes for Claude version 8) ----------------------
     Ownership belongs to land parcels. A parcel can be made on its own, its owners recorded
     against it, and a property created later from one parcel or several. */
  listLandParcels(council: string, q: { status?: string; search?: string; limit?: any }) {
    const limit = Math.min(Math.max(Number(q.limit) || 2000, 1), 5000);
    const params: any[] = [];
    const where: string[] = [];
    if (q.search) { params.push(`%${String(q.search).trim()}%`); where.push(`(par.formatted_title ILIKE $${params.length} OR par.parcel_number ILIKE $${params.length} OR par.lpi_lot_id ILIKE $${params.length})`); }
    params.push(limit);
    return this.tenant.query(council,
      `SELECT par.id, par.parcel_number AS "parcelNumber", par.formatted_title AS "title", tt.name AS "titleType", tt.code AS "titleTypeCode",
              par.title_fields AS "titleFields", par.lpi_lot_id AS "lpiLotId", par.land_area AS "landArea", par.status,
              zv.code AS "zoningCode", zv.label AS "zoning", lt.title_ref AS "landTitleRef", par.land_title_id AS "landTitleId",
              property.parcel_owner_names(par.id) AS "owners",
              prop.id AS "propertyId", prop.formatted_address AS "property", prop.property_number AS "propertyNumber", prop.status AS "propertyStatus",
              par.created_at AS "createdAt"
         FROM property.parcel par
         LEFT JOIN property.title_type tt ON tt.id = par.title_type_id
         LEFT JOIN meta.lookup_value zv ON zv.id = par.zoning_id
         LEFT JOIN property.land_title lt ON lt.id = par.land_title_id
         LEFT JOIN LATERAL (SELECT p.id, p.formatted_address, p.property_number, p.status FROM property.property_parcel pp JOIN property.property p ON p.id = pp.property_id
                             WHERE pp.parcel_id = par.id ORDER BY (p.status = 'active') DESC, p.created_at DESC LIMIT 1) prop ON true
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY par.created_at DESC LIMIT $${params.length}`, params);
  }

  async landParcel(council: string, id: string) {
    const row = (await this.tenant.query<any>(council,
      `SELECT par.id, par.parcel_number AS "parcelNumber", par.formatted_title AS "title", tt.code AS "titleTypeCode", tt.name AS "titleType",
              par.title_fields AS "titleFields", par.lpi_lot_id AS "lpiLotId", par.land_area AS "landArea", par.status,
              zv.code AS "zoningCode", zv.label AS "zoning", lt.title_ref AS "landTitleRef",
              property.parcel_owner_names(par.id) AS "ownerNames"
         FROM property.parcel par LEFT JOIN property.title_type tt ON tt.id = par.title_type_id
         LEFT JOIN meta.lookup_value zv ON zv.id = par.zoning_id LEFT JOIN property.land_title lt ON lt.id = par.land_title_id
        WHERE par.id = $1`, [id]))[0];
    if (!row) throw new NotFoundException('That land parcel is not on the register.');
    row.properties = await this.tenant.query(council,
      `SELECT p.id, p.formatted_address AS "address", p.property_number AS "propertyNumber", p.status, pp.relationship
         FROM property.property_parcel pp JOIN property.property p ON p.id = pp.property_id WHERE pp.parcel_id = $1 ORDER BY p.status, p.formatted_address`, [id]);
    row.owners = await this.tenant.query(council,
      `SELECT r.id, r.role, r.ownership_share AS "ownershipShare", r.ownership_type AS "ownershipType", r.purchase_date AS "purchaseDate",
              r.start_date AS "startDate", r.end_date AS "endDate", r.is_current AS "isCurrent", r.is_primary AS "isPrimary",
              r.parcel_id IS NULL AS "wholeProperty", c.id AS "customerId", c.full_name AS "customer", c.customer_number AS "customerNumber"
         FROM property.property_role r JOIN property.customer c ON c.id = r.customer_id
        WHERE r.role = 'owner' AND (r.parcel_id = $1 OR (r.parcel_id IS NULL AND r.property_id IN (SELECT property_id FROM property.property_parcel WHERE parcel_id = $1)))
        ORDER BY r.is_current DESC, r.is_primary DESC, c.full_name`, [id]);
    return row;
  }

  createLandParcel(council: string, userId: string | null, dto: any) {
    return this.tenant.withUser(council, userId, async (c) => {
      const made = await this.createParcel(c, userId, dto);
      for (const o of Array.isArray(dto.owners) ? dto.owners : []) await this.addParcelOwnerIn(c, made.id, o);
      return made;
    });
  }

  addParcelOwner(council: string, userId: string | null, parcelId: string, dto: any) {
    return this.tenant.withUser(council, userId, (c) => this.addParcelOwnerIn(c, parcelId, dto));
  }

  /** An owner of one land parcel. If the parcel is part of a property the owner link carries that
   *  property too, so rates, notices and the property's owners see it exactly as before. */
  private async addParcelOwnerIn(c: any, parcelId: string, dto: any) {
    const par = (await c.query(`SELECT id FROM property.parcel WHERE id = $1`, [parcelId])).rows[0];
    if (!par) throw new NotFoundException('That land parcel is not on the register.');
    let customerId: string | null = null;
    if (dto?.customerId) {
      const ex = await c.query(`SELECT id FROM property.customer WHERE id = $1`, [dto.customerId]);
      if (!ex.rowCount) throw new BadRequestException('Chosen customer not found');
      customerId = ex.rows[0].id;
    } else if (dto?.customerName && String(dto.customerName).trim()) {
      const name = String(dto.customerName).trim();
      const ex = await c.query(`SELECT id FROM property.customer WHERE full_name = $1 AND is_active LIMIT 1`, [name]);
      if (ex.rowCount) customerId = ex.rows[0].id;
      else {
        const orgOwn = ['COMPANY', 'TRUST', 'GOVT', 'OC', 'ABORIGINAL', 'COMMTITLE'].includes(dto.ownershipType);
        const num = await c.query(`SELECT meta.next_sequence_value('CUSTOMER_NUMBER') AS v`);
        customerId = (await c.query(`INSERT INTO property.customer (customer_number, full_name, kind) VALUES ($1,$2,$3) RETURNING id`,
          [num.rows[0].v, name, dto.kind === 'organisation' || orgOwn ? 'organisation' : 'person'])).rows[0].id;
      }
    }
    if (!customerId) throw new BadRequestException('Choose the owner, or type a new owner\'s name.');
    const prop = (await c.query(
      `SELECT pp.property_id FROM property.property_parcel pp JOIN property.property p ON p.id = pp.property_id
        WHERE pp.parcel_id = $1 ORDER BY (p.status = 'active') DESC LIMIT 1`, [parcelId])).rows[0]?.property_id || null;
    const dup = await c.query(`SELECT 1 FROM property.property_role WHERE parcel_id = $1 AND customer_id = $2 AND role = 'owner' AND is_current`, [parcelId, customerId]);
    if (dup.rowCount) throw new BadRequestException('That person is already a current owner of this parcel.');
    const r = await c.query(
      `INSERT INTO property.property_role (property_id, parcel_id, customer_id, role, ownership_share, ownership_type, purchase_date, transfer_date, land_registry_ref, is_primary)
       VALUES ($1,$2,$3,'owner',$4,$5,$6,$7,$8,false) RETURNING id`,
      [prop, parcelId, customerId, dto.ownershipShare ?? null, dto.ownershipType ?? null, dto.purchaseDate || null, dto.transferDate || null, dto.landRegistryRef ?? null]);
    if (prop) { await this.settlePrimaryOwner(c, prop); await this.followRatepayer(c, prop); }
    return r.rows[0];
  }

  /** A property made from one land parcel or several (build 38). The property itself is created by the
   *  property form, as any other; this joins the parcels to it, the first as the primary parcel. Each
   *  parcel's owners come with it, the property takes its largest parcel's zoning, and the owners'
   *  names are the distinct names across every parcel. */
  linkParcels(council: string, userId: string | null, propertyId: string, dto: any) {
    const ids: string[] = Array.isArray(dto?.parcelIds) ? dto.parcelIds.map(String) : [];
    if (!ids.length) throw new BadRequestException('Choose at least one land parcel.');
    return this.tenant.withUser(council, userId, async (c) => {
      const p = await c.query(`SELECT id FROM property.property WHERE id = $1`, [propertyId]);
      if (!p.rowCount) throw new NotFoundException('That property is not on the register.');
      let n = (await c.query(`SELECT count(*)::int AS n FROM property.property_parcel WHERE property_id = $1`, [propertyId])).rows[0].n;
      const linked: string[] = [];
      for (const id of ids) {
        const par = (await c.query(`SELECT id, formatted_title, status FROM property.parcel WHERE id = $1`, [id])).rows[0];
        if (!par) throw new BadRequestException('One of the chosen land parcels is no longer on the register.');
        if (par.status !== 'active') throw new BadRequestException(`${par.formatted_title || 'That parcel'} has been retired, so a property cannot be made from it.`);
        const inUse = (await c.query(
          `SELECT p.formatted_address FROM property.property_parcel pp JOIN property.property p ON p.id = pp.property_id
            WHERE pp.parcel_id = $1 AND p.status = 'active' AND p.id <> $2 LIMIT 1`, [id, propertyId])).rows[0];
        if (inUse) throw new BadRequestException(`${par.formatted_title || 'That parcel'} is already part of ${inUse.formatted_address || 'another property'}.`);
        const ins = await c.query(
          `INSERT INTO property.property_parcel (property_id, parcel_id, relationship) SELECT $1, $2, $3
            WHERE NOT EXISTS (SELECT 1 FROM property.property_parcel WHERE property_id = $1 AND parcel_id = $2)`,
          [propertyId, id, n === 0 ? 'primary' : 'associated']);
        if (ins.rowCount) { n++; linked.push(id); }
      }
      await this.settlePrimaryOwner(c, propertyId);
      await this.followRatepayer(c, propertyId);
      return { linked: linked.length };
    });
  }

  // ---- Attachments (stored in DB by default; honours per-field storage) -----
  listAttachments(council: string, id: string) {
    return this.tenant.query(council,
      `SELECT id, file_name AS "fileName", mime_type AS "mimeType", byte_size AS "byteSize", storage, created_at AS "createdAt"
         FROM property.attachment WHERE entity_code='property' AND record_id=$1 ORDER BY created_at DESC`, [id]);
  }
  async addAttachment(council: string, userId: string | null, id: string, dto: any) {
    const maxBytes = 10 * 1024 * 1024;
    const buf = Buffer.from(dto.contentBase64 || '', 'base64');
    if (!dto.fileName || !buf.length) throw new BadRequestException('fileName and file content are required');
    if (buf.length > maxBytes) throw new BadRequestException('File exceeds the 10 MB limit');
    // The second writer into property.attachment (the other is
    // attachments.service.ts). It hardcoded storage='database', so a council
    // that configured a file share got their record attachments on it and their
    // PROPERTY attachments — title searches, survey plans, correspondence, all
    // with owners' names through them, and precisely the pile a scanned-document
    // migration lands in — in the database regardless. The id is minted here so
    // the ciphertext is bound to its row (storage/blob-crypto.ts).
    const attId = randomUUID();
    const placed = await this.storage.put(
      { council, table: 'property.attachment', column: 'content', rowKey: attId }, 'doc', buf,
      dto.mimeType || 'application/octet-stream');
    return this.tenant.withUser(council, userId, async (c) => {
      const r = await c.query(
        `INSERT INTO property.attachment (id, entity_code, record_id, file_name, mime_type, byte_size, checksum_sha256, storage, storage_path, storage_sealed, content, uploaded_by)
         VALUES ($1,'property',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [attId, id, dto.fileName, dto.mimeType || 'application/octet-stream', buf.length,
         // The plaintext checksum, for the same reason as the other writer —
         // see attachments.service.ts. The disposal register cannot identify
         // what it destroyed without one.
         createHash('sha256').update(buf).digest('hex'),
         placed.storage, placed.key, placed.sealedKeyId, placed.inline, userId]);
      // The second writer into property.attachment describes its documents on
      // the same terms as the first. This screen writes no `field_code`, so
      // there is no document type and the register's DEFAULT classification is
      // what applies — which is the case the `document_type IS NULL` row in the
      // class map exists for. The title still composes properly, because the
      // property's formatted address is a subject worth having.
      await this.records.capture(council, {
        blobTable: 'property.attachment', blobColumn: 'content', rowId: attId,
        registerCode: 'property', registeredBy: userId, metadataSource: 'captured', client: c,
      });
      return r.rows[0];
    });
  }
  deleteAttachment(council: string, userId: string | null, attId: string) {
    return this.tenant.withUser(council, userId, async (c) => {
      // Where the bytes live, read before the row that points at them goes.
      const a = (await c.query(`SELECT storage, storage_path FROM property.attachment WHERE id=$1`, [attId])).rows[0];
      if (!a) throw new NotFoundException('That document is no longer on this property — it may already have been removed.');
      await c.query(`DELETE FROM property.attachment WHERE id=$1`, [attId]);
      await this.storage.remove(a.storage, a.storage_path);
      return { deleted: attId };
    });
  }

  // ---- Audit history (property + its parcels) -------------------------------
  auditHistory(council: string, id: string) {
    return this.tenant.query(council,
      `SELECT al.entity_table AS "entity", al.action, al.changed_at AS "changedAt", al.changed_keys AS "changedKeys",
              u.display_name AS "user"
         FROM audit.audit_log al
         LEFT JOIN platform.app_user u ON u.id = al.changed_by
        WHERE (al.entity_table='property' AND al.record_id=$1::text)
           OR (al.entity_table IN ('parcel','property_attribute','improvement','valuation','property_role','attachment','certificate','communication')
               AND al.record_id IN (
                 SELECT parcel_id::text FROM property.property_parcel WHERE property_id=$1::uuid
                 UNION SELECT id::text FROM property.property_attribute WHERE property_id=$1::uuid
                 UNION SELECT id::text FROM property.improvement    WHERE property_id=$1::uuid
                 UNION SELECT id::text FROM property.valuation       WHERE property_id=$1::uuid
                 UNION SELECT id::text FROM property.property_role   WHERE property_id=$1::uuid
                 UNION SELECT id::text FROM property.certificate     WHERE property_id=$1::uuid
                 UNION SELECT id::text FROM property.communication   WHERE entity_code='property' AND record_id=$1::uuid
                 UNION SELECT id::text FROM property.attachment      WHERE entity_code='property' AND record_id=$1::uuid))
        ORDER BY al.changed_at DESC LIMIT 100`, [id]);
  }
}
