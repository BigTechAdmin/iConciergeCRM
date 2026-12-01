import { Injectable, BadRequestException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';
import { EntityWriterService } from '../write/entity-writer.service';
import { parseDelimited, csvCell as sharedCsvCell } from '../migration/csv';

/**
 * ImportsService — title/LPI particulars import.
 *
 * The parse + column mapping are DATA-DRIVEN: a source_format defines the
 * delimiter/header/match key, and field_mapping defines how each source column
 * maps to a target (parcel.lpi_lot_id, parcel.title.lot/plan, parcel.land_area,
 * or owner.name). Rows are matched to parcels by the jurisdiction match key
 * (NSW: LPI Lot ID) and applied; each row's outcome is recorded on the batch.
 */
/* The address in its parts (build 35). Street Type is the register's
   abbreviation (St, Rd, Ave) on export and is matched by name, abbreviation,
   code or alias on import. */
export const PROPERTY_ADDRESS_FIELDS = [
  { code: 'unit_number', label: 'Unit Number', required: false, hint: 'e.g. 3' },
  { code: 'house_number_from', label: 'House Number', required: false, hint: 'e.g. 12' },
  { code: 'house_number_to', label: 'House Number To', required: false, hint: 'For a range such as 12-14' },
  { code: 'house_number_suffix', label: 'House Number Suffix', required: false, hint: 'e.g. A' },
  { code: 'street_name', label: 'Street Name', required: false, hint: 'The street’s name without its type, e.g. Poplar' },
  { code: 'street_type', label: 'Street Type', required: false, hint: 'e.g. Ave, St, Rd (or Avenue, Street, Road)' },
  { code: 'suburb', label: 'Suburb', required: false, hint: 'Used with the street name and type to find the street' },
  { code: 'postcode', label: 'Post Code', required: false, hint: 'Used when two suburbs share a name' },
];
const ADDRESS_CODES = PROPERTY_ADDRESS_FIELDS.map((f) => f.code);

@Injectable()
export class ImportsService {
  constructor(
    private readonly tenant: TenantService,
    private readonly writer: EntityWriterService,
  ) {}

  /** The permission module that governs a given entity (so imports/exports of
   *  another module's data require THAT module's permission, not 'property'). */
  async permModule(council: string, entity: string): Promise<string> {
    if (entity === 'street' || entity === 'suburb' || entity === 'property') return 'property';
    const r = await this.tenant.query<{ permission_module: string }>(council,
      `SELECT permission_module FROM meta.entity_definition WHERE code=$1`, [entity]);
    return r[0]?.permission_module || 'property';
  }

  /**
   * Generic record import for ANY module (Property, Streets, Suburbs, and any
   * future module). Each row is a { fieldCode: value } object already mapped by
   * the import wizard. Records are created through the same metadata-driven
   * EntityWriter used by the on-screen forms, so every validation, default,
   * lookup resolution and calculated field behaves identically. Each row
   * succeeds or fails independently and the outcome is reported per row.
   */
  async importRecords(
    council: string,
    userId: string | null,
    dto: { entity: string; rows: Array<Record<string, any>> },
  ) {
    if (!dto?.entity) throw new BadRequestException('No target module specified');
    if (!Array.isArray(dto.rows) || !dto.rows.length) throw new BadRequestException('No rows to import');

    // Registers use reference tables (street type, suburb) that must be
    // resolved by name — they can't go straight through the generic writer.
    if (dto.entity === 'street') return this.importStreetRows(council, dto.rows);
    if (dto.entity === 'suburb') return this.importSuburbRows(council, dto.rows);
    // Property import matches/generates the property number and can create a title.
    if (dto.entity === 'property') return this.importPropertyRows(council, userId, dto.rows);

    // physical home of the entity comes from metadata, nothing hardcoded
    const ent = await this.tenant.query<{ schema_name: string; table_name: string; name: string }>(
      council,
      `SELECT schema_name, table_name, name FROM meta.entity_definition WHERE code=$1`, [dto.entity]);
    if (!ent.length) throw new BadRequestException(`Unknown module "${dto.entity}"`);
    const { schema_name, table_name } = ent[0];

    const errors: Array<{ row: number; message: string }> = [];
    let created = 0;
    for (let i = 0; i < dto.rows.length; i++) {
      const payload = dto.rows[i] || {};
      if (!this.hasData(payload)) continue;
      try {
        await this.writer.create(council, userId, dto.entity, schema_name, table_name, payload);
        created++;
      } catch (e: any) {
        errors.push({ row: i + 1, message: this.errMsg(e) });
      }
    }
    return { entity: dto.entity, total: dto.rows.length, created, failed: errors.length, errors };
  }

  private hasData(p: Record<string, any>) {
    return Object.values(p).some((v) => v !== null && v !== undefined && String(v).trim() !== '');
  }
  private errMsg(e: any) {
    return String(e?.response?.errors?.join('; ') || e?.response?.message || e?.message || 'Failed');
  }

  /**
   * The importable target fields for a module, used by the Import wizard to
   * offer the correct "Imports into" options. Registers expose their real
   * reference fields (Street Type, Suburb); other modules derive their fields
   * from metadata (writable, non-derived, non-auto-numbered).
   */
  async getImportSchema(council: string, entity: string) {
    if (entity === 'street') {
      return { entity, label: 'Street', fields: [
        { code: 'name', label: 'Street Name', required: true },
        { code: 'streetType', label: 'Street Type', required: false, hint: 'Name or abbreviation, e.g. Avenue or AVE' },
        { code: 'suburb', label: 'Suburb', required: true, hint: 'Matched by name (uses Post Code if given); created if new' },
        { code: 'postcode', label: 'Post Code', required: false, hint: 'Used to match or create the suburb' },
        { code: 'state', label: 'State', required: false, hint: 'Defaults to NSW' },
      ] };
    }
    if (entity === 'suburb') {
      return { entity, label: 'Suburb', fields: [
        { code: 'name', label: 'Suburb Name', required: true },
        { code: 'postcode', label: 'Post Code', required: true },
        { code: 'state', label: 'State', required: false, hint: 'Defaults to NSW' },
      ] };
    }
    const ent = await this.tenant.query<{ name: string }>(council, `SELECT name FROM meta.entity_definition WHERE code=$1`, [entity]);
    if (!ent.length) throw new BadRequestException(`Unknown module "${entity}"`);
    const fields = await this.tenant.query<{ code: string; label: string; required: boolean; hint: string | null }>(
      council,
      `SELECT fd.code, fd.form_label AS label, fd.is_mandatory AS required, fd.hint_text AS hint
         FROM meta.field_definition fd
         JOIN meta.entity_definition e ON e.id = fd.entity_id AND e.code = $1
        WHERE fd.is_visible AND NOT fd.is_readonly AND NOT fd.is_calculated AND NOT fd.auto_increment
        ORDER BY fd.display_order, fd.form_label`, [entity]);

    if (entity === 'property') {
      // Property number is the match/generate key; Lot/Plan/Title Type create the title.
      const number = { code: 'property_number', label: 'Property Number', required: false, hint: 'Match an existing property by its number, or leave blank to auto-generate a new one' };
      const title = [
        { code: 'lot', label: 'Lot', required: false, hint: 'With Plan, creates the property’s title/parcel' },
        { code: 'plan', label: 'Plan (DP/SP number)', required: false, hint: 'e.g. 245113' },
        { code: 'title_type', label: 'Title Type', required: false, hint: 'The title type code, for example DP, SP, COMPANY, VOL_FOLIO or LOT_SEC_POR_SH (Properties, Title Types lists them)' },
        /* Build 35: every field of any title type, as code=value pairs. */
        { code: 'title_fields', label: 'Title Fields', required: false, hint: 'All the title’s fields, e.g. lot=144; section=22; portion=37o9; sheet=61' },
      ];
      /* Build 35 (Changes for Claude version 5): the address in its parts, with
         the street type, so a file exported here and imported again finds the
         same street in the register exactly. */
      const address = PROPERTY_ADDRESS_FIELDS;
      return { entity, label: ent[0].name, fields: [number, ...fields, ...address, ...title] };
    }
    return { entity, label: ent[0].name, fields };
  }

  /** One example value per field code, so a downloaded template shows a council
   *  exactly how to fill it in — including bringing a property's TITLE and its
   *  DETAILS in on the one row (Lot/Plan/Title Type sit alongside the address). */
  private exampleFor(entity: string, code: string): string {
    const P: Record<string, string> = {
      property_number: '',                        // blank → auto-generate
      formatted_address: '12 Example Street, Sampletown NSW 2480',
      property_description: 'Single dwelling on a standard lot',
      // The `classification` field is bound to the PROPERTY_CLASSIFICATION
      // lookup set, which holds LEP ZONES (R1, R2, E1, E4, RURAL, SP2). The
      // example here used to say 'Residential', which is in no lookup set at
      // all — so an operator who filled in the downloaded template got "not one
      // of ours" on the very row we gave them.
      property_name: '', classification: 'R2', valuation_number: '1234567',
      rate_assessment_number: '', land_value_est: '450000', ward: 'Central', locality: 'Sampletown',
      lga: 'Example Shire', parish: 'Sampletown', county: 'Example', state: 'NSW', country: 'Australia',
      section: '', portion: '', lot: '12', plan: 'DP245113', title_type: 'DP',
      unit_number: '', house_number_from: '12', house_number_to: '', house_number_suffix: '', street_name: 'Example', street_type: 'St', suburb: 'Sampletown', postcode: '2480',
      title_fields: 'lot=12; plan=245113',
    };
    const S: Record<string, string> = { name: 'Example Street', streetType: 'Street', suburb: 'Sampletown', postcode: '2480', state: 'NSW' };
    const SUB: Record<string, string> = { name: 'Sampletown', postcode: '2480', state: 'NSW' };
    const C: Record<string, string> = { full_name: 'Jane Citizen', first_name: 'Jane', last_name: 'Citizen', kind: 'person', email: 'jane@example.com', mobile: '0400 000 000', postal_address: 'PO Box 12, Sampletown NSW 2480' };
    const map = entity === 'property' ? P : entity === 'street' ? S : entity === 'suburb' ? SUB : entity === 'customer' ? C : {};
    return map[code] ?? '';
  }

  private csvCell(v: string) { return sharedCsvCell(v); }

  /** A downloadable CSV template for a module: a header row of field labels plus
   *  one worked example row. Councils fill it in and load it back via Import. */
  async template(council: string, entity: string) {
    const schema = await this.getImportSchema(council, entity);
    const header = schema.fields.map((f) => this.csvCell(f.label)).join(',');
    const example = schema.fields.map((f) => this.csvCell(this.exampleFor(entity, f.code))).join(',');
    return { entity, filename: `${entity}-import-template.csv`, content: `${header}\n${example}\n` };
  }

  /**
   * Export every record of a module as a CSV whose columns are EXACTLY the import
   * template's columns — including any custom fields added via the Field Designer.
   * This guarantees a clean round-trip (export → edit → import) and that custom
   * fields are always present in the export, regardless of the on-screen grid.
   */
  async exportRecords(council: string, entity: string) {
    const schema = await this.getImportSchema(council, entity);
    /* EVERY FIELD, ALWAYS (Changes for Claude version 8): "The export function should always be
       updated to include any additional fields." The import columns come first, so the file still
       goes back in through Import unchanged, then every other field the module holds: fields a
       council has hidden from the form, read-only and worked-out ones, and for a property what
       comes from its parcels, its owners and its kerbside service. Nothing has to remember to add
       a new field here: a field added to the module is in the next export. */
    const exportOnly = await this.exportOnlyFields(council, entity, new Set(schema.fields.map((f) => f.code)));
    const allFields = [...schema.fields, ...exportOnly];
    const codes = allFields.map((f) => f.code);
    const header = allFields.map((f) => this.csvCell(f.label)).join(',');

    // Registers (street/suburb) are exported from their own tables.
    if (entity === 'street') {
      const rows = await this.tenant.query<any>(council,
        `SELECT s.name, st.name AS street_type, su.name AS suburb, su.postcode, su.state
           FROM property.street s LEFT JOIN property.street_type st ON st.id=s.street_type_id
           LEFT JOIN property.suburb su ON su.id=s.suburb_id ORDER BY s.name`);
      const body = rows.map((r) => [r.name, r.street_type, r.suburb, r.postcode, r.state].map((v) => this.csvCell(String(v ?? ''))).join(',')).join('\n');
      return { entity, filename: `${entity}-export.csv`, content: `${header}\n${body}\n` };
    }
    if (entity === 'suburb') {
      const rows = await this.tenant.query<any>(council, `SELECT name, postcode, state FROM property.suburb ORDER BY name, postcode`);
      const body = rows.map((r) => [r.name, r.postcode, r.state].map((v) => this.csvCell(String(v ?? ''))).join(',')).join('\n');
      return { entity, filename: `${entity}-export.csv`, content: `${header}\n${body}\n` };
    }

    // Metadata-driven entities: read column fields (resolving lookups to their
    // label) + custom_data jsonb fields, described by field_definition.
    const ent = (await this.tenant.query<{ schema_name: string; table_name: string }>(council,
      `SELECT schema_name, table_name FROM meta.entity_definition WHERE code=$1`, [entity]))[0];
    if (!ent) throw new BadRequestException(`Unknown module "${entity}"`);
    const defs = await this.tenant.query<any>(council,
      `SELECT fd.code, fd.storage_kind, fd.storage_column, fd.lookup_set_id
         FROM meta.field_definition fd JOIN meta.entity_definition e ON e.id=fd.entity_id AND e.code=$1`, [entity]);
    const defByCode = new Map(defs.map((d) => [d.code, d]));
    // lookup id → label (one map for all sets)
    const lookupMap = new Map<string, string>();
    for (const lv of await this.tenant.query<any>(council, `SELECT id, code, label FROM meta.lookup_value`)) lookupMap.set(lv.id, lv.label ?? lv.code);

    const rows = await this.tenant.query<any>(council, `SELECT * FROM ${ent.schema_name}.${ent.table_name} ORDER BY created_at LIMIT 20000`);

    // For property: prefetch the primary parcel's lot/plan/title-type per property.
    const parcelByProp = new Map<string, any>();
    if (entity === 'property') {
      for (const p of await this.tenant.query<any>(council,
        `SELECT DISTINCT ON (pp.property_id) pp.property_id, pa.title_fields, tt.code AS title_type
           FROM property.property_parcel pp JOIN property.parcel pa ON pa.id=pp.parcel_id AND pa.status='active'
           LEFT JOIN property.title_type tt ON tt.id=pa.title_type_id ORDER BY pp.property_id, pp.relationship`)) parcelByProp.set(p.property_id, p);
    }
    /* Build 35: each property's street, its type and its suburb. */
    const streetById = new Map<string, any>();
    if (entity === 'property') {
      for (const st of await this.tenant.query<any>(council,
        `SELECT s.id, s.name, COALESCE(t.abbreviation, t.name) AS type, su.name AS suburb, su.postcode
           FROM property.street s LEFT JOIN property.street_type t ON t.id=s.street_type_id LEFT JOIN property.suburb su ON su.id=s.suburb_id`)) streetById.set(st.id, st);
    }

    /* Build 38: what a property's export carries beyond its own fields. */
    const derived = new Map<string, any>();
    if (entity === 'property') {
      for (const d of await this.tenant.query<any>(council,
        `SELECT p.id,
                (SELECT string_agg(pa.formatted_title, '; ' ORDER BY pp.relationship, pa.parcel_number) FROM property.property_parcel pp JOIN property.parcel pa ON pa.id = pp.parcel_id AND pa.status = 'active' WHERE pp.property_id = p.id) AS parcels,
                (SELECT count(*)::int FROM property.property_parcel pp JOIN property.parcel pa ON pa.id = pp.parcel_id AND pa.status = 'active' WHERE pp.property_id = p.id) AS parcel_count,
                (SELECT sum(pa.land_area) FROM property.property_parcel pp JOIN property.parcel pa ON pa.id = pp.parcel_id AND pa.status = 'active' WHERE pp.property_id = p.id) AS land_area,
                (SELECT string_agg(DISTINCT zv.code, '; ') FROM property.property_parcel pp JOIN property.parcel pa ON pa.id = pp.parcel_id AND pa.status = 'active' JOIN meta.lookup_value zv ON zv.id = pa.zoning_id WHERE pp.property_id = p.id) AS parcel_zoning,
                (SELECT string_agg(pa.lpi_lot_id, '; ') FROM property.property_parcel pp JOIN property.parcel pa ON pa.id = pp.parcel_id AND pa.status = 'active' WHERE pp.property_id = p.id AND pa.lpi_lot_id IS NOT NULL) AS lpi_lot_ids,
                (SELECT c.full_name FROM property.property_role r JOIN property.customer c ON c.id = r.customer_id WHERE r.property_id = p.id AND r.is_primary AND r.is_current LIMIT 1) AS primary_owner,
                CASE WHEN p.geometry->>'type' = 'Point' THEN p.geometry->'coordinates'->>1 END AS latitude,
                CASE WHEN p.geometry->>'type' = 'Point' THEN p.geometry->'coordinates'->>0 END AS longitude
           FROM property.property p`)) derived.set(d.id, d);
      const kerb = await this.tenant.query<any>(council,
        `SELECT DISTINCT ON (ps.property_id) ps.property_id, z.name AS zone, st.name AS service
           FROM property.waste_property_service ps LEFT JOIN property.waste_zone z ON z.id = ps.zone_id
           LEFT JOIN property.waste_service_type st ON st.id = ps.service_type_id
          ORDER BY ps.property_id, ps.effective_from DESC NULLS LAST`).catch(() => []);
      for (const k of kerb) { const d = derived.get(k.property_id); if (d) { d.collection_zone_name = k.zone; d.collection_service = k.service; } }
    }

    const valueFor = (row: any, code: string): string => {
      if (entity === 'property' && code.startsWith('x_')) {
        const d = derived.get(row.id) || {};
        const v = code === 'x_status' ? row.status : code === 'x_created' ? (row.created_at ? new Date(row.created_at).toISOString().slice(0, 10) : '') : d[code.slice(2)];
        return v == null ? '' : String(v);
      }
      if (entity === 'property' && ['building_name', 'level_number', 'block_number', 'unit_prefix', 'unit_suffix', 'landgate_valuation_number'].includes(code)) return row[code] ?? '';
      if (entity === 'property') {
        if (code === 'property_number') return row.property_number ?? '';
        if (code === 'lot' || code === 'plan') return parcelByProp.get(row.id)?.title_fields?.[code] ?? '';
        if (code === 'title_type') return parcelByProp.get(row.id)?.title_type ?? '';
        if (code === 'title_fields') {
          const tf = parcelByProp.get(row.id)?.title_fields || {};
          return Object.entries(tf).filter(([, v]) => v != null && String(v) !== '').map(([k, v]) => `${k}=${v}`).join('; ');
        }
        if (['unit_number', 'house_number_from', 'house_number_to', 'house_number_suffix'].includes(code)) return row[code] ?? '';
        if (code === 'street_name') return streetById.get(row.street_id)?.name ?? '';
        if (code === 'street_type') return streetById.get(row.street_id)?.type ?? '';
        if (code === 'suburb') return streetById.get(row.street_id)?.suburb ?? '';
        if (code === 'postcode') return streetById.get(row.street_id)?.postcode ?? '';
      }
      const d = defByCode.get(code);
      if (!d) return '';
      if (d.storage_kind === 'jsonb') { const v = row.custom_data?.[code]; return v == null ? '' : String(v); }
      const raw = row[d.storage_column || code];
      if (raw == null) return '';
      if (d.lookup_set_id) return lookupMap.get(raw) ?? String(raw);   // resolve lookup id → label
      return String(raw);
    };

    const body = rows.map((row) => codes.map((code) => this.csvCell(valueFor(row, code))).join(',')).join('\n');
    return { entity, filename: `${entity}-export.csv`, content: `${header}\n${body}\n` };
  }

  /** Build 38: the fields an export carries beyond the import columns. Every field the module's
   *  metadata defines (hidden, read-only or worked out included), then for a property the address
   *  parts the form keeps and what comes from its parcels, owners and kerbside service. */
  private async exportOnlyFields(council: string, entity: string, have: Set<string>): Promise<Array<{ code: string; label: string; required: boolean }>> {
    if (entity === 'street' || entity === 'suburb') return [];
    const rest = (await this.tenant.query<{ code: string; label: string }>(council,
      `SELECT fd.code, fd.form_label AS label FROM meta.field_definition fd JOIN meta.entity_definition e ON e.id = fd.entity_id AND e.code = $1
        ORDER BY fd.display_order, fd.form_label`, [entity])).filter((f) => !have.has(f.code)).map((f) => ({ ...f, required: false }));
    if (entity !== 'property') return rest;
    const more = [
      { code: 'building_name', label: 'Building Name' }, { code: 'level_number', label: 'Level Number' }, { code: 'block_number', label: 'Block Number' },
      { code: 'unit_prefix', label: 'Unit Prefix' }, { code: 'unit_suffix', label: 'Unit Suffix' }, { code: 'landgate_valuation_number', label: 'Landgate Valuation Number' },
      { code: 'x_parcels', label: 'All Parcels (Titles)' }, { code: 'x_parcel_count', label: 'Number of Parcels' }, { code: 'x_land_area', label: 'Total Land Area (m2)' },
      { code: 'x_parcel_zoning', label: 'Parcel Zoning' }, { code: 'x_lpi_lot_ids', label: 'LPI Lot IDs' }, { code: 'x_primary_owner', label: 'Primary Owner' },
      { code: 'x_collection_zone_name', label: 'Collection Zone (kerbside)' }, { code: 'x_collection_service', label: 'Collection Service' },
      { code: 'x_latitude', label: 'Latitude' }, { code: 'x_longitude', label: 'Longitude' }, { code: 'x_status', label: 'Status' }, { code: 'x_created', label: 'Created' },
    ].filter((f) => !have.has(f.code)).map((f) => ({ ...f, required: false }));
    return [...rest, ...more];
  }

  /** Import streets, resolving Street Type + Suburb by name (creating the
   *  suburb when it doesn't exist and a post code is supplied). */
  private async importStreetRows(council: string, rows: Array<Record<string, any>>) {
    const errors: Array<{ row: number; message: string }> = [];
    let created = 0;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i] || {};
      if (!this.hasData(r)) continue;
      const s = (k: string) => String(r[k] ?? '').trim();
      try {
        const name = s('name');
        if (!name) throw new BadRequestException('Street name is required');
        const subName = s('suburb');
        if (!subName) throw new BadRequestException('Suburb is required');
        const postcode = s('postcode');

        // find (or create) the suburb
        let suburbId: string;
        const found = await this.tenant.query<{ id: string }>(council,
          `SELECT id FROM property.suburb WHERE lower(name)=lower($1) AND ($2='' OR postcode=$2)
            ORDER BY (postcode=$2) DESC LIMIT 1`, [subName, postcode]);
        if (found.length) suburbId = found[0].id;
        else {
          if (!postcode) throw new BadRequestException(`Suburb "${subName}" not found — add a Post Code column to create it`);
          const ins = await this.tenant.query<{ id: string }>(council,
            `INSERT INTO property.suburb (name, postcode, state) VALUES ($1,$2,COALESCE(NULLIF($3,''),'NSW'))
             ON CONFLICT (name, postcode, state) DO UPDATE SET name=EXCLUDED.name RETURNING id`,
            [subName, postcode, s('state')]);
          suburbId = ins[0].id;
        }

        // Resolve the street type. It is OPTIONAL, and a blank cell — or a file
        // with no Street Type column at all, which is the ordinary shape of a
        // legacy extract — leaves it NULL. That is not an edge case: "The
        // Esplanade" has no type either.
        let streetTypeId: string | null = null;
        const st = s('streetType');
        if (st) {
          const t = await this.tenant.query<{ id: string }>(council,
            `SELECT id FROM property.street_type WHERE lower(name)=lower($1) OR lower(abbreviation)=lower($1) OR lower(code)=lower($1) OR lower($1) = ANY(aliases) ORDER BY is_active DESC LIMIT 1`, [st]);
          if (!t.length) throw new BadRequestException(`Street type "${st}" not recognised`);
          streetTypeId = t[0].id;
        }

        // The duplicate check IS this ON CONFLICT — there is no pre-read, so
        // nothing can slip between the look and the insert. It only actually
        // detects a typeless street because uq_street_name_type_suburb is NULLS
        // NOT DISTINCT (0242): under plain UNIQUE semantics two NULL street types
        // were distinct, the arbiter never matched, the branch below was
        // unreachable, and re-uploading a street file — the ordinary response to
        // a partly-failed import — created a second complete set of typeless
        // streets and reported every one of them as created.
        const insSt = await this.tenant.query<{ id: string }>(council,
          `INSERT INTO property.street (name, street_type_id, suburb_id) VALUES ($1,$2,$3)
           ON CONFLICT (name, street_type_id, suburb_id) DO NOTHING RETURNING id`, [name, streetTypeId, suburbId]);
        if (insSt.length) created++;
        else throw new BadRequestException('That street already exists');
      } catch (e: any) {
        errors.push({ row: i + 1, message: this.errMsg(e) });
      }
    }
    return { entity: 'street', total: rows.length, created, failed: errors.length, errors };
  }

  /**
   * Import properties. If a Property Number is supplied it matches an existing
   * property (and updates it); otherwise a number is generated. Lot/Plan/Title
   * Type columns (optional) create the property's title/parcel so imported
   * properties aren't left title-less.
   */
  private async importPropertyRows(council: string, userId: string | null, rows: Array<Record<string, any>>) {
    const errors: Array<{ row: number; message: string }> = [];
    let created = 0, updated = 0;
    const unmatchedStreets: string[] = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i] || {};
      if (!this.hasData(r)) continue;
      const s = (k: string) => String(r[k] ?? '').trim();
      try {
        const pnum = s('property_number');
        const lot = s('lot'), plan = s('plan'), titleType = s('title_type');
        const titleFields = this.parseTitleFields(s('title_fields'));
        const addr: Record<string, string> = {};
        for (const k of ADDRESS_CODES) addr[k] = s(k);
        // property fields for the writer (strip the parcel-only and address helper columns)
        const payload: Record<string, any> = { ...r };
        delete payload.lot; delete payload.plan; delete payload.title_type; delete payload.title_fields;
        for (const k of ADDRESS_CODES) delete payload[k];
        /* Build 35: a row that gives the address in parts and not as one line still has an
           address to save; the street register then composes the formatted one. */
        if (!String(payload.formatted_address ?? payload.address ?? '').trim() && addr.street_name) {
          const num = [addr.house_number_from, addr.house_number_to ? `-${addr.house_number_to}` : '', addr.house_number_suffix].join('');
          payload.formatted_address = [`${addr.unit_number ? `${addr.unit_number}/` : ''}${num}`.trim(), addr.street_name, addr.street_type, addr.suburb, addr.postcode]
            .filter((x) => String(x || '').trim()).join(' ');
        }

        let propertyId: string;
        if (pnum) {
          const ex = await this.tenant.query<{ id: string }>(council, `SELECT id FROM property.property WHERE property_number=$1`, [pnum]);
          if (ex.length) {
            const upd = { ...payload }; delete upd.property_number; // number is the match key, not updated
            await this.writer.update(council, userId, 'property', 'property', 'property', ex[0].id, upd);
            propertyId = ex[0].id; updated++;
          } else {
            // Honour the explicit external property number supplied in the import.
            const res: any = await this.writer.create(council, userId, 'property', 'property', 'property', payload, undefined, { allowAuto: true });
            propertyId = res.id; created++;
          }
        } else {
          const p2 = { ...payload }; delete p2.property_number;
          const res: any = await this.writer.create(council, userId, 'property', 'property', 'property', p2);
          propertyId = res.id; created++;
        }

        if (addr.street_name) {
          const res = await this.applyAddressParts(council, userId, propertyId, addr);
          if (!res.matched) unmatchedStreets.push(`row ${i + 1}: ${res.label}`);
        }
        if (lot || plan || Object.keys(titleFields).length) await this.createTitleForProperty(council, userId, propertyId, lot, plan, titleType, titleFields);
      } catch (e: any) {
        errors.push({ row: i + 1, message: this.errMsg(e) });
      }
    }
    return { entity: 'property', total: rows.length, created, updated, failed: errors.length, errors,
      /* Build 35: rows whose street is not in the register keep the address as written. */
      unmatchedStreets, streetNote: unmatchedStreets.length ? `${unmatchedStreets.length} row(s) named a street that is not in the register, so their address was kept as written. Add the street under Streets and import again to link it.` : null };
  }

  /** "lot=144; section=22; portion=37o9" as an object. */
  private parseTitleFields(text: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const part of String(text || '').split(/[;|]/)) {
      const m = /^\s*([a-zA-Z][a-zA-Z0-9_]*)\s*[=:]\s*(.+?)\s*$/.exec(part);
      if (m) out[m[1].toLowerCase()] = m[2];
    }
    return out;
  }

  /** The street matched in the register by name, type and suburb, and the number and unit set beside it. */
  private async applyAddressParts(council: string, userId: string | null, propertyId: string, a: Record<string, string>) {
    const label = [a.street_name, a.street_type, a.suburb].filter(Boolean).join(' ');
    const rows = await this.tenant.query<any>(council,
      `SELECT s.id FROM property.street s
         LEFT JOIN property.street_type t ON t.id=s.street_type_id
         LEFT JOIN property.suburb su ON su.id=s.suburb_id
        WHERE lower(s.name)=lower($1)
          AND ($2 = '' OR lower(t.name)=lower($2) OR lower(t.abbreviation)=lower($2) OR lower(t.code)=lower($2) OR lower($2) = ANY(t.aliases))
          AND ($3 = '' OR lower(su.name)=lower($3))
          AND ($4 = '' OR su.postcode=$4)
        ORDER BY (t.id IS NOT NULL) DESC LIMIT 2`, [a.street_name, a.street_type || '', a.suburb || '', a.postcode || '']);
    if (rows.length !== 1) return { matched: false, label: rows.length ? `${label} (more than one street matches; add the suburb or post code)` : `${label} (not in the register)` };
    await this.tenant.withUser(council, userId, (c) => c.query(
      `UPDATE property.property SET street_id=$2, unit_number=NULLIF($3,''), house_number_from=NULLIF($4,''), house_number_to=NULLIF($5,''), house_number_suffix=NULLIF($6,''), updated_by=$7 WHERE id=$1`,
      [propertyId, rows[0].id, a.unit_number || '', a.house_number_from || '', a.house_number_to || '', a.house_number_suffix || '', userId]));
    return { matched: true, label };
  }

  /** Create a title/parcel for a property (only if it has none yet). */
  private async createTitleForProperty(council: string, userId: string | null, propertyId: string, lot: string, plan: string, titleTypeCode: string, extra: Record<string, string> = {}) {
    return this.tenant.withUser(council, userId, async (c) => {
      const has = await c.query(
        `SELECT 1 FROM property.property_parcel pp JOIN property.parcel pa ON pa.id=pp.parcel_id AND pa.status='active' WHERE pp.property_id=$1 LIMIT 1`, [propertyId]);
      if (has.rowCount) return; // already has a title
      const code = (titleTypeCode || 'DP').toUpperCase();
      const tt = (await c.query(`SELECT id FROM property.title_type WHERE code=$1`, [code])).rows[0]
              || (await c.query(`SELECT id FROM property.title_type WHERE code='DP'`)).rows[0];
      if (!tt) throw new BadRequestException('No title type configured');
      const parcelNumber = (await c.query(`SELECT meta.next_sequence_value('PARCEL_NUMBER') AS v`)).rows[0].v;
      const parcelId = (await c.query(
        `INSERT INTO property.parcel (parcel_number, title_type_id, title_fields, jurisdiction, created_by, updated_by)
         VALUES ($1,$2,$3,'NSW',$4,$4) RETURNING id`,
        [parcelNumber, tt.id, JSON.stringify({ ...(lot ? { lot } : {}), ...(plan ? { plan } : {}), ...extra }), userId])).rows[0].id;
      await c.query(`INSERT INTO property.property_parcel (property_id, parcel_id, relationship) VALUES ($1,$2,'primary')`, [propertyId, parcelId]);
    });
  }

  /** Import suburbs (name + post code + optional state). */
  private async importSuburbRows(council: string, rows: Array<Record<string, any>>) {
    const errors: Array<{ row: number; message: string }> = [];
    let created = 0;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i] || {};
      if (!this.hasData(r)) continue;
      const s = (k: string) => String(r[k] ?? '').trim();
      try {
        const name = s('name'); const postcode = s('postcode');
        if (!name) throw new BadRequestException('Suburb name is required');
        if (!postcode) throw new BadRequestException('Post code is required');
        const ins = await this.tenant.query<{ id: string }>(council,
          `INSERT INTO property.suburb (name, postcode, state) VALUES ($1,$2,COALESCE(NULLIF($3,''),'NSW'))
           ON CONFLICT (name, postcode, state) DO NOTHING RETURNING id`, [name, postcode, s('state')]);
        if (ins.length) created++;
        else throw new BadRequestException('That suburb already exists');
      } catch (e: any) {
        errors.push({ row: i + 1, message: this.errMsg(e) });
      }
    }
    return { entity: 'suburb', total: rows.length, created, failed: errors.length, errors };
  }

  getFormats(council: string) {
    return this.tenant.query(council,
      `SELECT id, code, name, jurisdiction, kind, delimiter, has_header AS "hasHeader", match_key_field AS "matchKeyField"
         FROM imports.source_format ORDER BY jurisdiction, name`);
  }

  listBatches(council: string) {
    return this.tenant.query(council,
      `SELECT b.id, b.jurisdiction, b.kind, b.source_file_name AS "fileName", b.status,
              b.row_count AS "rowCount", b.matched_count AS "matchedCount", b.error_count AS "errorCount",
              b.received_at AS "receivedAt", sf.name AS "format"
         FROM imports.import_batch b LEFT JOIN imports.source_format sf ON sf.id=b.source_format_id
        ORDER BY b.received_at DESC LIMIT 50`);
  }

  getBatchRows(council: string, batchId: string) {
    return this.tenant.query(council,
      `SELECT row_number AS "rowNumber", match_key AS "matchKey", status, error_message AS "error", raw
         FROM imports.import_row WHERE batch_id=$1 ORDER BY row_number`, [batchId]);
  }

  async importTitleParticulars(council: string, userId: string | null, dto: { sourceFormatCode: string; content: string; fileName?: string; createUnmatched?: boolean }) {
    if (!dto.content?.trim()) throw new BadRequestException('No content to import');

    return this.tenant.withUser(council, userId, async (c) => {
      const fmtRes = await c.query(`SELECT * FROM imports.source_format WHERE code=$1`, [dto.sourceFormatCode]);
      if (!fmtRes.rowCount) throw new BadRequestException(`Unknown source format ${dto.sourceFormatCode}`);
      const fmt = fmtRes.rows[0];
      const maps = (await c.query(`SELECT source_field, target_entity, target_field FROM imports.field_mapping WHERE source_format_id=$1 AND is_active`, [fmt.id])).rows;

      // Parse with THE parser (apps/api/src/migration/csv.ts). This used to split
      // the whole file on /\r?\n/ and only then look for quotes, so a line break
      // inside a quoted field — an owner name typed over two lines, an address
      // note, a legal description — ended the row early and shifted every
      // following row by one column. The load reported success; the register was
      // wrong from that row on. A CSV is a character stream, not a list of lines.
      const delim = fmt.delimiter || ',';
      const parsed = parseDelimited(dto.content, delim);
      if (!parsed.headers.length) throw new BadRequestException('No data rows found');
      let header: string[];
      let dataRows: string[][];
      if (fmt.has_header) { header = parsed.headers; dataRows = parsed.rows; }
      else { header = maps.map((m) => m.source_field); dataRows = [parsed.headers, ...parsed.rows]; }

      const batch = (await c.query(
        `INSERT INTO imports.import_batch (source_format_id, jurisdiction, kind, source_file_name, status, created_by)
         VALUES ($1,$2,$3,$4,'processing',$5) RETURNING id`,
        [fmt.id, fmt.jurisdiction, fmt.kind, dto.fileName ?? null, userId])).rows[0];

      let matched = 0, created = 0, unmatched = 0, errors = 0;
      let rowNo = 0;
      for (const cells of dataRows) {
        rowNo++;
        const raw: Record<string, string> = {};
        header.forEach((h, i) => { raw[h] = cells[i] ?? ''; });
        const matchKey = raw[fmt.match_key_field];
        let status = 'unmatched', errMsg: string | null = null, matchedParcel: string | null = null;
        try {
          if (!matchKey) { status = 'error'; errMsg = 'Row has no LPI Lot ID (match key)'; errors++; }
          else {
            // Lot ID is unique per parcel, but check defensively for ambiguity.
            const par = await c.query(`SELECT id FROM property.parcel WHERE lpi_lot_id=$1 AND status='active'`, [matchKey]);
            if (par.rowCount && par.rowCount > 1) { status = 'error'; errMsg = `Ambiguous: ${par.rowCount} parcels share LPI Lot ID ${matchKey}`; errors++; }
            else if (par.rowCount === 1) {
              matchedParcel = par.rows[0].id as string;
              await this.applyRow(c, userId, matchedParcel!, raw, maps);
              status = 'applied'; matched++;
            } else if (dto.createUnmatched) {
              matchedParcel = await this.createParcelFromRow(c, userId, matchKey, raw, maps);
              status = 'created'; created++;
            } else { status = 'unmatched'; unmatched++; }
          }
        } catch (e: any) { status = 'error'; errMsg = e.message; errors++; }
        await c.query(
          `INSERT INTO imports.import_row (batch_id, row_number, raw, match_key, matched_parcel_id, status, error_message)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [batch.id, rowNo, JSON.stringify(raw), matchKey ?? null, matchedParcel, status, errMsg]);
      }

      const finalStatus = errors ? 'partially_completed' : 'completed';
      await c.query(
        `UPDATE imports.import_batch SET status=$2, row_count=$3, matched_count=$4, error_count=$5, processed_at=now() WHERE id=$1`,
        [batch.id, finalStatus, rowNo, matched + created, errors]);

      return { batchId: batch.id, total: rowNo, matched, created, unmatched, errors, status: finalStatus };
    });
  }

  /** Apply one mapped row to a matched parcel (and its property, for owners). */
  private async applyRow(c: PoolClient, userId: string | null, parcelId: string, raw: Record<string, string>, maps: any[]) {
    const titleFields: Record<string, string> = {};
    const cols: Record<string, any> = {};
    let ownerName: string | null = null;

    for (const m of maps) {
      const val = raw[m.source_field];
      if (val == null || val === '') continue;
      if (m.target_entity === 'parcel') {
        if (m.target_field === 'lpi_lot_id') cols.lpi_lot_id = val;
        else if (m.target_field === 'land_area') cols.land_area = Number(val) || null;
        else if (m.target_field.startsWith('title.')) titleFields[m.target_field.slice(6)] = val;
      } else if (m.target_entity === 'owner' && m.target_field === 'name') {
        ownerName = val;
      }
    }

    const sets: string[] = []; const p: any[] = [parcelId];
    for (const [k, v] of Object.entries(cols)) { p.push(v); sets.push(`${k}=$${p.length}`); }
    if (Object.keys(titleFields).length) { p.push(JSON.stringify(titleFields)); sets.push(`title_fields = title_fields || $${p.length}::jsonb`); }
    if (userId) { p.push(userId); sets.push(`updated_by=$${p.length}`); }
    if (sets.length) await c.query(`UPDATE property.parcel SET ${sets.join(', ')} WHERE id=$1`, p);

    if (ownerName) {
      const prop = await c.query(`SELECT property_id FROM property.property_parcel WHERE parcel_id=$1 LIMIT 1`, [parcelId]);
      if (prop.rowCount) await this.setOwner(c, prop.rows[0].property_id, ownerName);
    }
  }

  /** Replace the current owner of a property with the named customer (find-or-create). */
  private async setOwner(c: PoolClient, propertyId: string, ownerName: string) {
    let cust = await c.query(`SELECT id FROM property.customer WHERE full_name=$1 LIMIT 1`, [ownerName]);
    const customerId = cust.rowCount ? cust.rows[0].id
      : (await c.query(`INSERT INTO property.customer (full_name, kind) VALUES ($1,'person') RETURNING id`, [ownerName])).rows[0].id;
    await c.query(`UPDATE property.property_role SET is_current=false, end_date=current_date WHERE property_id=$1 AND role='owner' AND is_current`, [propertyId]);
    await c.query(`INSERT INTO property.property_role (property_id, customer_id, role, ownership_share) VALUES ($1,$2,'owner',1.0)`, [propertyId, customerId]);
  }

  /**
   * Create a brand-new parcel + property for an unmatched LPI Lot ID. The parcel
   * gets a system-generated, guaranteed-unique parcel_number; the LPI Lot ID is
   * stored as the external key. Returns the new parcel id.
   */
  private async createParcelFromRow(c: PoolClient, userId: string | null, lotId: string, raw: Record<string, string>, maps: any[]): Promise<string> {
    const titleFields: Record<string, string> = {};
    let area: number | null = null; let ownerName: string | null = null; let classification: string | null = null;
    for (const m of maps) {
      const val = raw[m.source_field]; if (val == null || val === '') continue;
      if (m.target_entity === 'parcel') {
        if (m.target_field === 'land_area') area = Number(val) || null;
        else if (m.target_field.startsWith('title.')) titleFields[m.target_field.slice(6)] = val;
      } else if (m.target_entity === 'owner' && m.target_field === 'name') ownerName = val;
      else if (m.target_entity === 'property' && m.target_field === 'classification') classification = val;
    }
    const parcelNumber = (await c.query(`SELECT meta.next_sequence_value('PARCEL_NUMBER') AS v`)).rows[0].v;
    const dp = (await c.query(`SELECT id FROM property.title_type WHERE code='DP'`)).rows[0]?.id ?? null;
    const parcelId = (await c.query(
      `INSERT INTO property.parcel (parcel_number, title_type_id, title_fields, land_area, lpi_lot_id, jurisdiction, created_by, updated_by)
       VALUES ($1,$2,$3,$4,$5,'NSW',$6,$6) RETURNING id`,
      [parcelNumber, dp, JSON.stringify(titleFields), area, lotId, userId])).rows[0].id;

    // resolve classification (code or label) if the row supplied one
    let classificationId: string | null = null;
    if (classification) {
      const lv = await c.query(
        `SELECT lv.id FROM meta.lookup_value lv JOIN meta.lookup_set ls ON ls.id=lv.lookup_set_id
          WHERE ls.code='PROPERTY_CLASSIFICATION' AND (lv.code=$1 OR lower(lv.label)=lower($1)) LIMIT 1`, [classification]);
      classificationId = lv.rows[0]?.id ?? null;
    }
    const propNumber = (await c.query(`SELECT property.formatted_number('property', meta.next_sequence_value('PROPERTY_NUMBER')::text) AS v`)).rows[0].v;
    // LPI title particulars carry no street address — use the title as a clear
    // placeholder that flags an address still needs to be added.
    const addr = titleFields.lot && titleFields.plan
      ? `Lot ${titleFields.lot} DP ${titleFields.plan} (address to be added)`
      : `LPI Lot ${lotId} (address to be added)`;
    const propertyId = (await c.query(
      `INSERT INTO property.property (property_number, formatted_address, classification_id, created_by, updated_by) VALUES ($1,$2,$3,$4,$4) RETURNING id`,
      [propNumber, addr, classificationId, userId])).rows[0].id;
    await c.query(`INSERT INTO property.property_parcel (property_id, parcel_id, relationship) VALUES ($1,$2,'primary')`, [propertyId, parcelId]);
    if (ownerName) await this.setOwner(c, propertyId, ownerName);
    return parcelId;
  }
}
