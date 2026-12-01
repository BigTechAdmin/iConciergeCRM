import { BadRequestException, Injectable } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';

/**
 * Property-tools service:
 *  - Adjoining-owner notifications: given a subject property and a set of
 *    affected/adjoining properties, generate owner + occupier letters into each
 *    property's communications timeline (map-driven selection; no PostGIS — the
 *    caller supplies the affected list from a search / map multi-select).
 *  - Legacy flat-file extracts: pipe-delimited exports for external mapping,
 *    building/development, companion-animal and DataWorks records systems.
 */
@Injectable()
export class PropertyToolsService {
  constructor(private readonly tenant: TenantService) {}

  /** Search properties by address or number, returning ids (for map multi-select). */
  async searchProperties(council: string, q: string) {
    q = (q || '').trim();
    if (q.length < 2) return [];
    return this.tenant.query(council,
      `SELECT p.id, p.property_number AS "propertyNumber", p.formatted_address AS "address"
         FROM property.property p
        WHERE p.status='active'
          AND (p.formatted_address ILIKE '%'||$1||'%' OR p.property_number ILIKE '%'||$1||'%')
        ORDER BY p.formatted_address LIMIT 15`, [q]);
  }

  // ---- Adjoining-owner notifications ---------------------------------------
  /** Owners + occupiers of the given properties, for a notification preview. */
  async recipientsFor(council: string, propertyIds: string[]) {
    if (!propertyIds?.length) return [];
    return this.tenant.query(council,
      `SELECT p.id AS "propertyId", p.property_number AS "propertyNumber", p.formatted_address AS "address",
              c.id AS "customerId", c.full_name AS "owner",
              COALESCE(NULLIF(c.postal_line1,''), p.formatted_address) AS "postalLine1",
              c.postal_line2 AS "postalLine2", c.postal_suburb AS "postalSuburb",
              c.postal_state AS "postalState", c.postal_postcode AS "postalPostcode"
         FROM property.property p
         LEFT JOIN property.property_role r ON r.property_id=p.id AND r.is_current AND r.role='owner'
         LEFT JOIN property.customer c ON c.id=r.customer_id
        WHERE p.id = ANY($1::uuid[])
        ORDER BY p.formatted_address, c.full_name`, [propertyIds]);
  }

  /** Merge a letter body with the recipient's fields. */
  private mergeBody(template: string, r: any, subjectAddress: string) {
    return String(template || '')
      .replace(/\{\{\s*owner\s*\}\}/gi, r.owner || 'Property Owner/Occupier')
      .replace(/\{\{\s*address\s*\}\}/gi, r.address || '')
      .replace(/\{\{\s*subject_address\s*\}\}/gi, subjectAddress || '')
      .replace(/\{\{\s*property_number\s*\}\}/gi, r.propertyNumber || '');
  }

  /**
   * Generate adjoining-owner notification letters. For each affected property we
   * write a "letter" communication (to the owner, and optionally the occupier).
   */
  async notifyAdjoining(council: string, userId: string | null, dto: {
    subjectPropertyId?: string; affectedPropertyIds: string[];
    subject: string; body: string; includeOccupier?: boolean; reference?: string;
  }) {
    if (!dto.affectedPropertyIds?.length) throw new BadRequestException('Select at least one affected property');
    if (!dto.subject?.trim()) throw new BadRequestException('A letter subject is required');
    const subj = dto.subjectPropertyId
      ? (await this.tenant.query<any>(council, `SELECT formatted_address AS a FROM property.property WHERE id=$1`, [dto.subjectPropertyId]))[0]?.a || ''
      : '';
    const recips = await this.recipientsFor(council, dto.affectedPropertyIds);
    return this.tenant.withUser(council, userId, async (c) => {
      let letters = 0; const generated: any[] = [];
      for (const r of recips) {
        const body = this.mergeBody(dto.body, r, subj);
        const ref = dto.reference ? ` [${dto.reference}]` : '';
        // owner letter
        await c.query(
          `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, occurred_at, created_by)
           VALUES ('property',$1,'letter','outbound',$2,$3, now(), $4)`,
          [r.propertyId, `${dto.subject}${ref}`, `To the Owner: ${r.owner || 'Owner'}\n\n${body}`, userId]);
        letters++;
        if (dto.includeOccupier) {
          await c.query(
            `INSERT INTO property.communication (entity_code, record_id, kind, direction, subject, body, occurred_at, created_by)
             VALUES ('property',$1,'letter','outbound',$2,$3, now(), $4)`,
            [r.propertyId, `${dto.subject} (Occupier)${ref}`, `To the Occupier\n\n${body}`, userId]);
          letters++;
        }
        generated.push({ propertyId: r.propertyId, address: r.address, owner: r.owner });
      }
      return { letters, properties: recips.length, generated };
    });
  }

  // ---- Legacy flat-file extracts (pipe-delimited) --------------------------
  /* The footer is appended by `pipe` itself rather than by each caller, so a new
     extract cannot be added without it. */
  private pipe(rows: any[][], header: string[]): string {
    const esc = (v: any) => (v == null ? '' : String(v).replace(/[|\r\n]+/g, ' ').trim());
    const lines = [header.join('|'), ...rows.map((r) => r.map(esc).join('|'))];
    return lines.join('\n') + '\n' + this.extractFooter(rows.length);
  }

  /** Parcels for external mapping (GIS / IntraMaps): lot/plan, area, centroid. */
  /* ========================================================================
   * THE LEGACY EXTRACTS ARE BOUNDED, AND SAY SO IN THE FILE.
   *
   * Each of these read every property, every owner and seven lookup joins into a
   * JavaScript array and then concatenated the lot into ONE STRING held whole in
   * heap, returned synchronously from the request. At forty thousand properties
   * that is a multi-megabyte string built in a request thread; at eighty
   * thousand, against a thirty second statement timeout, it is a coin flip.
   *
   * A hard bound with the truth written into the file is the honest answer for a
   * flat-file extract nobody streams: a council that hits it has outgrown the
   * format and needs the records export, which IS a properly batched background
   * job and is the model these should follow if they ever need to grow.
   * ====================================================================== */
  private static readonly EXTRACT_MAX = Number(process.env.EXTRACT_MAX_ROWS ?? 100_000);

  /** Appended when the bound was reached, so the file never silently lies about
   *  being the whole register. A comment line, because every consumer of these
   *  formats ignores a line it does not recognise and none of them would accept
   *  a short file with no explanation. */
  private extractFooter(rowCount: number): string {
    return rowCount >= PropertyToolsService.EXTRACT_MAX
      ? `\n# TRUNCATED: this extract stops at ${PropertyToolsService.EXTRACT_MAX.toLocaleString('en-AU')} rows, which is the most this format is built to carry.\n`
        + `# It is NOT the whole register. Use Records export for a complete set.\n`
      : '';
  }

  async extractParcels(council: string): Promise<string> {
    const rows = await this.tenant.query<any>(council,
      `SELECT par.parcel_number, par.title_fields->>'lot' AS lot, par.title_fields->>'plan' AS plan,
              tt.code AS title_type, par.land_area, par.formatted_title, par.status,
              sv.code AS status_type, p.property_number, p.formatted_address,
              p.geometry->'coordinates'->>1 AS lat, p.geometry->'coordinates'->>0 AS lng
         FROM property.parcel par
         LEFT JOIN property.title_type tt ON tt.id=par.title_type_id
         LEFT JOIN meta.lookup_value sv ON sv.id=par.status_type_id
         LEFT JOIN property.property_parcel pp ON pp.parcel_id=par.id
         LEFT JOIN property.property p ON p.id=pp.property_id
        ORDER BY par.parcel_number LIMIT ${PropertyToolsService.EXTRACT_MAX}`);
    return this.pipe(
      rows.map((r) => [r.parcel_number, r.lot, r.plan, r.title_type, r.land_area, r.formatted_title, r.status, r.status_type, r.property_number, r.formatted_address, r.lat, r.lng]),
      ['PARCEL_NO', 'LOT', 'PLAN', 'TITLE_TYPE', 'LAND_AREA', 'TITLE', 'STATUS', 'STATUS_TYPE', 'PROPERTY_NO', 'ADDRESS', 'LAT', 'LNG']);
  }

  /** Building / development extract: improvements with characteristics. */
  async extractBuildings(council: string): Promise<string> {
    const rows = await this.tenant.query<any>(council,
      `SELECT p.property_number, p.formatted_address, it.label AS type, cl.label AS classification,
              st.label AS sub_type, bu.label AS building_use, oc.code AS ncc_class,
              cm.label AS construction, i.year_built, i.floor_area, i.storeys,
              CASE WHEN i.demolished THEN 'DEMOLISHED' ELSE 'EXISTING' END AS status
         FROM property.improvement i
         JOIN property.property p ON p.id=i.property_id
         LEFT JOIN meta.lookup_value it ON it.id=i.improvement_type_id
         LEFT JOIN meta.lookup_value cl ON cl.id=i.classification_id
         LEFT JOIN meta.lookup_value st ON st.id=i.sub_type_id
         LEFT JOIN meta.lookup_value bu ON bu.id=i.building_use_id
         LEFT JOIN meta.lookup_value oc ON oc.id=i.occupancy_class_id
         LEFT JOIN meta.lookup_value cm ON cm.id=i.construction_material_id
        ORDER BY p.property_number LIMIT ${PropertyToolsService.EXTRACT_MAX}`);
    return this.pipe(
      rows.map((r) => [r.property_number, r.formatted_address, r.type, r.classification, r.sub_type, r.building_use, r.ncc_class, r.construction, r.year_built, r.floor_area, r.storeys, r.status]),
      ['PROPERTY_NO', 'ADDRESS', 'TYPE', 'CLASSIFICATION', 'SUB_TYPE', 'BUILDING_USE', 'NCC_CLASS', 'CONSTRUCTION', 'YEAR_BUILT', 'FLOOR_AREA', 'STOREYS', 'STATUS']);
  }

  /** Companion-animal / owner extract: current owner + postal address per property. */
  async extractOwners(council: string): Promise<string> {
    const rows = await this.tenant.query<any>(council,
      `SELECT p.property_number, p.formatted_address, c.customer_number, c.full_name,
              c.mobile, c.email, c.postal_line1, c.postal_suburb, c.postal_state, c.postal_postcode
         FROM property.property p
         JOIN property.property_role r ON r.property_id=p.id AND r.is_current AND r.role='owner'
         JOIN property.customer c ON c.id=r.customer_id
        ORDER BY p.property_number, c.full_name LIMIT ${PropertyToolsService.EXTRACT_MAX}`);
    return this.pipe(
      rows.map((r) => [r.property_number, r.formatted_address, r.customer_number, r.full_name, r.mobile, r.email, r.postal_line1, r.postal_suburb, r.postal_state, r.postal_postcode]),
      ['PROPERTY_NO', 'ADDRESS', 'CUSTOMER_NO', 'OWNER', 'MOBILE', 'EMAIL', 'POSTAL_LINE1', 'SUBURB', 'STATE', 'POSTCODE']);
  }

  /** DataWorks / records extract: property + assessment + primary owner key set. */
  async extractDataworks(council: string): Promise<string> {
    const rows = await this.tenant.query<any>(council,
      `SELECT p.property_number, p.formatted_address, p.rate_assessment_number,
              cls.label AS classification, p.status,
              (SELECT c.full_name FROM property.property_role r JOIN property.customer c ON c.id=r.customer_id
                 WHERE r.property_id=p.id AND r.is_current AND r.is_primary LIMIT 1) AS primary_owner
         FROM property.property p
         LEFT JOIN meta.lookup_value cls ON cls.id=p.classification_id
        ORDER BY p.property_number LIMIT ${PropertyToolsService.EXTRACT_MAX}`);
    return this.pipe(
      rows.map((r) => [r.property_number, r.formatted_address, r.rate_assessment_number, r.classification, r.status, r.primary_owner]),
      ['PROPERTY_NO', 'ADDRESS', 'ASSESSMENT_NO', 'CLASSIFICATION', 'STATUS', 'PRIMARY_OWNER']);
  }

  extract(council: string, kind: string): Promise<string> {
    switch (kind) {
      case 'parcels': return this.extractParcels(council);
      case 'buildings': return this.extractBuildings(council);
      case 'owners': return this.extractOwners(council);
      case 'dataworks': return this.extractDataworks(council);
      default: throw new BadRequestException(`Unknown extract "${kind}"`);
    }
  }
}
