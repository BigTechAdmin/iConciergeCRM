import { Injectable, BadRequestException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { CacheService, CACHE_NS } from '../common/cache.service';

/** Defensive guard for a SQL identifier interpolated (not bound) into a query.
 *  These names come from trusted meta.* tables, but we validate anyway so a bad
 *  or hostile metadata value can never reach SQL as-is. */
function sqlIdent(name: string | null | undefined): string {
  if (!name || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new BadRequestException('Invalid field storage configuration.');
  }
  return name;
}

/**
 * Serves the field-configuration metadata that the web and mobile clients use
 * to render forms and grids. Nothing about a field is hardcoded in the clients;
 * they read it all from here.
 */
@Injectable()
export class MetadataService {
  constructor(private readonly tenant: TenantService, private readonly cache: CacheService) {}

  /**
   * Grid shape — views, columns, field definitions — is read on every grid
   * request and is now cached, so any change made through Configure Fields or
   * the screen designer has to tell the other instances to re-read it. Called
   * from each write path below. A failure here is swallowed: a column label that
   * is a few seconds stale must never fail an administrator's save.
   */
  private async invalidateGridMeta(council: string): Promise<void> {
    await this.cache.bump(council, CACHE_NS.GRID_META).catch(() => undefined);
  }

  /** Full field configuration for an entity, including UI presentation rules.
   *  `includeHidden` returns hidden fields too (for the in-context screen designer). */
  async getFields(council: string, entityCode: string, includeHidden = false) {
    const fields = await this.tenant.query(
      council,
      `SELECT fd.id, fd.code, fd.data_type_code AS "dataType", fd.storage_kind AS "storageKind",
              fd.is_custom AS "isCustom", fd.is_system AS "isSystem",
              fd.form_label AS "formLabel", fd.query_label AS "queryLabel", fd.field_group AS "fieldGroup",
              fd.is_mandatory AS "mandatory", fd.is_readonly AS "readonly", fd.is_visible AS "visible",
              fd.display_order AS "displayOrder",
              fd.initial_value AS "initialValue",
              fd.is_calculated AS "calculated", fd.calculation_expression AS "calculationExpression",
              fd.format_pattern AS "format", fd.format_error_message AS "formatError",
              fd.empty_text AS "emptyText", fd.list_empty_text AS "listEmptyText", fd.hint_text AS "hint",
              fd.input_mask AS "inputMask",
              fd.validation_regex AS "validationRegex", fd.validation_error_message AS "validationError",
              fd.min_value AS "minValue", fd.max_value AS "maxValue",
              fd.min_length AS "minLength", fd.max_length AS "maxLength",
              fd.auto_increment AS "autoIncrement",
              fd.lookup_set_id AS "lookupSetId",
              fd.file_max_bytes AS "fileMaxBytes", fd.file_allowed_types AS "fileAllowedTypes",
              fd.file_storage AS "fileStorage",
              ls.code AS "lookupSetCode",
              EXISTS (SELECT 1 FROM meta.grid_column gc
                        JOIN meta.grid_view gv ON gv.id = gc.grid_view_id AND gv.entity_id = e.id AND gv.is_default
                       WHERE gc.field_id = fd.id) AS "inGrid"
         FROM meta.field_definition fd
         JOIN meta.entity_definition e ON e.id = fd.entity_id AND e.code = $1
         LEFT JOIN meta.lookup_set ls ON ls.id = fd.lookup_set_id
        WHERE ($2 OR fd.is_visible)
        ORDER BY fd.display_order, fd.form_label`,
      [entityCode, includeHidden],
    );

    const rules = await this.tenant.query(
      council,
      `SELECT r.field_id AS "fieldId", r.name, r.condition_expression AS "condition",
              r.style, r.priority
         FROM meta.ui_presentation_rule r
         JOIN meta.field_definition fd ON fd.id = r.field_id
         JOIN meta.entity_definition e ON e.id = fd.entity_id AND e.code = $1
        WHERE r.is_active
        ORDER BY r.priority DESC`,
      [entityCode],
    );

    const rulesByField: Record<string, any[]> = {};
    for (const r of rules) (rulesByField[r.fieldId] ??= []).push(r);
    for (const f of fields as any[]) f.presentationRules = rulesByField[f.id] ?? [];

    return { entity: entityCode, fields };
  }

  /** Values of a lookup set, for populating dropdowns. */
  async getLookup(council: string, setCode: string) {
    return this.tenant.query(
      council,
      `SELECT lv.code, lv.label, lv.parent_value_id AS "parentId", p.code AS "parentCode",
              lv.sort_order AS "sortOrder", lv.attributes
         FROM meta.lookup_value lv
         JOIN meta.lookup_set ls ON ls.id = lv.lookup_set_id AND ls.code = $1
         LEFT JOIN meta.lookup_value p ON p.id = lv.parent_value_id
        WHERE lv.is_active
        ORDER BY lv.sort_order, lv.label`,
      [setCode],
    );
  }

  /** All values in a lookup set INCLUDING inactive ones (for maintenance screens). */
  async listLookupValues(council: string, setCode: string) {
    return this.tenant.query(
      council,
      `SELECT lv.code, lv.label, lv.sort_order AS "sortOrder", lv.is_active AS "isActive"
         FROM meta.lookup_value lv
         JOIN meta.lookup_set ls ON ls.id = lv.lookup_set_id AND ls.code = $1
        ORDER BY lv.sort_order, lv.label`,
      [setCode],
    );
  }

  /** Rename or activate/deactivate a lookup value (e.g. maintain an attribute). */
  async updateLookupValue(council: string, setCode: string, code: string, dto: { label?: string; isActive?: boolean }) {
    return this.tenant.withUser(council, null, async (c) => {
      const ls = await c.query(`SELECT id FROM meta.lookup_set WHERE code=$1`, [setCode]);
      if (!ls.rowCount) throw new BadRequestException(`Unknown list "${setCode}"`);
      const sets: string[] = []; const vals: any[] = [];
      if (dto.label !== undefined) { if (!String(dto.label).trim()) throw new BadRequestException('A name is required'); vals.push(dto.label); sets.push(`label=$${vals.length}`); }
      if (dto.isActive !== undefined) { vals.push(!!dto.isActive); sets.push(`is_active=$${vals.length}`); }
      if (!sets.length) return { code };
      vals.push(ls.rows[0].id, code);
      const r = await c.query(
        `UPDATE meta.lookup_value SET ${sets.join(', ')} WHERE lookup_set_id=$${vals.length - 1} AND code=$${vals.length} RETURNING code, label, is_active AS "isActive"`, vals);
      if (!r.rowCount) throw new BadRequestException('Value not found');
      return r.rows[0];
    });
  }

  /**
   * Update an existing field's editable settings (label, hint, required, group,
   * and whether it shows as a column). Type and code are fixed once created.
   * Works for both custom and built-in fields (that's the "changeable labels"
   * requirement).
   */
  async updateField(council: string, entity: string, code: string, dto: any) {
    return this.tenant.withUser(council, null, async (c) => {
      const ent = await c.query(`SELECT id FROM meta.entity_definition WHERE code=$1`, [entity]);
      if (!ent.rowCount) throw new BadRequestException(`Unknown entity ${entity}`);
      const entityId = ent.rows[0].id;
      const fd = await c.query(`SELECT id, is_readonly, is_calculated FROM meta.field_definition WHERE entity_id=$1 AND code=$2`, [entityId, code]);
      if (!fd.rowCount) throw new BadRequestException(`Field "${code}" not found`);
      const fieldId = fd.rows[0].id;

      const sets: string[] = []; const vals: any[] = [];
      const put = (col: string, v: any) => { vals.push(v); sets.push(`${col}=$${vals.length}`); };
      if (dto.label !== undefined && String(dto.label).trim()) { put('form_label', dto.label); put('query_label', dto.queryLabel ?? dto.label); }
      if (dto.hint !== undefined) put('hint_text', dto.hint || null);
      // a read-only/derived/calculated field can't be made mandatory to enter
      if (dto.mandatory !== undefined && !fd.rows[0].is_readonly && !fd.rows[0].is_calculated) put('is_mandatory', !!dto.mandatory);
      if (dto.fieldGroup !== undefined) put('field_group', dto.fieldGroup || null);
      // In-context screen designer: show/hide and reorder elements on the screen.
      if (dto.visible !== undefined) put('is_visible', !!dto.visible);
      if (dto.displayOrder !== undefined) put('display_order', this.numOrNull(dto.displayOrder));
      // the full field-configuration set (all optional, all data-driven)
      if (dto.initialValue !== undefined) put('initial_value', dto.initialValue || null);
      if (dto.emptyText !== undefined) put('empty_text', dto.emptyText || null);
      if (dto.format !== undefined) put('format_pattern', dto.format || null);
      if (dto.formatError !== undefined) put('format_error_message', dto.formatError || null);
      if (dto.inputMask !== undefined) put('input_mask', dto.inputMask || null);
      if (dto.validationRegex !== undefined) put('validation_regex', dto.validationRegex || null);
      if (dto.validationError !== undefined) put('validation_error_message', dto.validationError || null);
      if (dto.minValue !== undefined) put('min_value', this.numOrNull(dto.minValue));
      if (dto.maxValue !== undefined) put('max_value', this.numOrNull(dto.maxValue));
      if (dto.minLength !== undefined) put('min_length', this.numOrNull(dto.minLength));
      if (dto.maxLength !== undefined) put('max_length', this.numOrNull(dto.maxLength));
      if (sets.length) { vals.push(fieldId); await c.query(`UPDATE meta.field_definition SET ${sets.join(', ')} WHERE id=$${vals.length}`, vals); }

      if (dto.addToGrid !== undefined) {
        const gv = await c.query(`SELECT id FROM meta.grid_view WHERE entity_id=$1 AND is_default LIMIT 1`, [entityId]);
        if (gv.rowCount) {
          if (dto.addToGrid) {
            const ord = await c.query(`SELECT COALESCE(MAX(display_order),0)+10 AS n FROM meta.grid_column WHERE grid_view_id=$1`, [gv.rows[0].id]);
            await c.query(`INSERT INTO meta.grid_column (grid_view_id, field_id, display_order, is_filterable, is_sortable, filter_operator)
                           VALUES ($1,$2,$3,true,true,'contains') ON CONFLICT (grid_view_id, field_id) DO NOTHING`, [gv.rows[0].id, fieldId, ord.rows[0].n]);
          } else {
            await c.query(`DELETE FROM meta.grid_column WHERE grid_view_id=$1 AND field_id=$2`, [gv.rows[0].id, fieldId]);
          }
        }
      }
      await this.invalidateGridMeta(council);
      return { code };
    });
  }

  /**
   * Delete a CUSTOM field — but only when it is not in use. "In use" means at
   * least one record of the entity has a value stored for it. System/built-in
   * fields can never be deleted; neither can a custom field that holds data
   * (the officer must clear those values first). Cleans up the field's grid
   * columns and, for a lookup-type field, its dedicated option list.
   */
  async deleteField(council: string, entity: string, code: string) {
    return this.tenant.withUser(council, null, async (c) => {
      const ent = (await c.query(
        `SELECT e.id AS entity_id, e.schema_name, e.table_name FROM meta.entity_definition e WHERE e.code=$1`, [entity])).rows[0];
      if (!ent) throw new BadRequestException(`Unknown entity ${entity}`);
      const fd = (await c.query(
        `SELECT id, storage_kind, storage_column, is_custom, is_system, lookup_set_id, form_label
           FROM meta.field_definition WHERE entity_id=$1 AND code=$2`, [ent.entity_id, code])).rows[0];
      if (!fd) throw new BadRequestException(`Field "${code}" not found`);
      if (fd.is_system || !fd.is_custom)
        throw new BadRequestException(`"${fd.form_label}" is a built-in field and can't be deleted. Only custom fields you added can be removed.`);

      // In-use check: is any record actually storing a value for this field?
      let inUse = 0;
      if (fd.storage_kind === 'jsonb') {
        inUse = Number((await c.query(
          `SELECT count(*)::int AS n FROM ${sqlIdent(ent.schema_name)}.${sqlIdent(ent.table_name)}
            WHERE custom_data ? $1 AND NULLIF(btrim(custom_data->>$1), '') IS NOT NULL`, [code])).rows[0].n);
      } else if (fd.storage_kind === 'column' && fd.storage_column) {
        inUse = Number((await c.query(
          `SELECT count(*)::int AS n FROM ${sqlIdent(ent.schema_name)}.${sqlIdent(ent.table_name)} WHERE "${sqlIdent(fd.storage_column)}" IS NOT NULL`)).rows[0].n);
      }
      if (inUse > 0)
        throw new BadRequestException(`"${fd.form_label}" is in use on ${inUse} record${inUse === 1 ? '' : 's'} and can't be deleted. Clear its value on those records first, then delete it.`);

      // Safe to remove: drop grid columns, the field, and any dedicated option list.
      await c.query(`DELETE FROM meta.grid_column WHERE field_id=$1`, [fd.id]);
      await c.query(`DELETE FROM meta.field_definition WHERE id=$1`, [fd.id]);
      if (fd.lookup_set_id) {
        const others = await c.query(`SELECT 1 FROM meta.field_definition WHERE lookup_set_id=$1 LIMIT 1`, [fd.lookup_set_id]);
        if (!others.rowCount) await c.query(`DELETE FROM meta.lookup_set WHERE id=$1`, [fd.lookup_set_id]);
      }
      await this.invalidateGridMeta(council);
      return { deleted: code };
    });
  }

  /**
   * Add a value to a lookup set at runtime (e.g. define a new property
   * attribute). The set must already exist. A code is derived from the label if
   * one isn't supplied. Idempotent on (set, code).
   */
  async addLookupValue(council: string, setCode: string, dto: { label: string; code?: string }) {
    const label = String(dto?.label || '').trim();
    if (!label) throw new BadRequestException('A name is required');
    const code = String(dto.code || label).trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48) || 'VALUE';
    return this.tenant.withUser(council, null, async (c) => {
      const ls = await c.query(`SELECT id FROM meta.lookup_set WHERE code=$1`, [setCode]);
      if (!ls.rowCount) throw new BadRequestException(`Unknown list "${setCode}"`);
      const setId = ls.rows[0].id;
      const nextOrd = await c.query(`SELECT COALESCE(MAX(sort_order),0)+10 AS n FROM meta.lookup_value WHERE lookup_set_id=$1`, [setId]);
      await c.query(
        `INSERT INTO meta.lookup_value (lookup_set_id, code, label, sort_order)
         VALUES ($1,$2,$3,$4)
         ON CONFLICT (lookup_set_id, code) DO UPDATE SET label=EXCLUDED.label, is_active=true`,
        [setId, code, label, nextOrd.rows[0].n]);
      return { code, label };
    });
  }

  /**
   * Create a custom field on an entity at runtime. Stored in the entity's
   * custom_data JSONB bag and described by a new field_definition — so it renders
   * everywhere exactly like a built-in field. Optionally creates a lookup list
   * and adds the field as a column on the default grid.
   */
  /** All configurable number formats (sequences) with a preview of the next value. */
  async getSequences(council: string) {
    return this.tenant.query(
      council,
      `SELECT code, name, prefix, suffix, next_value AS "nextValue", increment_by AS "incrementBy",
              min_digits AS "minDigits", reset_scope AS "resetScope",
              prefix || CASE WHEN min_digits > 0 THEN lpad(next_value::text, min_digits, '0') ELSE next_value::text END || suffix AS "preview"
         FROM meta.sequence_generator ORDER BY name`);
  }

  /** Update a number format (prefix/suffix/padding/next value/increment). */
  async updateSequence(council: string, code: string, dto: any) {
    return this.tenant.withUser(council, null, async (c) => {
      const sets: string[] = []; const vals: any[] = [];
      const put = (col: string, v: any) => { vals.push(v); sets.push(`${col}=$${vals.length}`); };
      if (dto.name !== undefined && String(dto.name).trim()) put('name', dto.name);
      if (dto.prefix !== undefined) put('prefix', dto.prefix || '');
      if (dto.suffix !== undefined) put('suffix', dto.suffix || '');
      if (dto.nextValue !== undefined) put('next_value', Math.max(1, Math.floor(Number(dto.nextValue) || 1)));
      if (dto.incrementBy !== undefined) put('increment_by', Math.max(1, Math.floor(Number(dto.incrementBy) || 1)));
      if (dto.minDigits !== undefined) put('min_digits', Math.max(0, Math.min(20, Math.floor(Number(dto.minDigits) || 0))));
      if (dto.resetScope !== undefined) put('reset_scope', dto.resetScope || null);
      if (!sets.length) return { code };
      vals.push(code);
      const r = await c.query(`UPDATE meta.sequence_generator SET ${sets.join(', ')}, updated_at=now() WHERE code=$${vals.length} RETURNING code`, vals);
      if (!r.rowCount) throw new BadRequestException(`Number format "${code}" not found`);
      return r.rows[0];
    });
  }

  private numOrNull(v: any): number | null {
    if (v === undefined || v === null || String(v).trim() === '') return null;
    const n = Number(v); return isNaN(n) ? null : n;
  }

  async createCustomField(council: string, entity: string, dto: any) {
    const code = String(dto.code || '').trim();
    if (!/^[a-z][a-z0-9_]{1,48}$/.test(code)) throw new BadRequestException('code must be lower_snake_case, starting with a letter');
    if (!dto.label) throw new BadRequestException('label is required');
    const validTypes = ['string', 'integer', 'decimal', 'money', 'boolean', 'date', 'datetime', 'html', 'lookup'];
    const dataType = validTypes.includes(dto.dataType) ? dto.dataType : 'string';

    return this.tenant.withUser(council, null, async (c) => {
      const ent = await c.query(`SELECT id FROM meta.entity_definition WHERE code=$1`, [entity]);
      if (!ent.rowCount) throw new BadRequestException(`Unknown entity ${entity}`);
      const entityId = ent.rows[0].id;

      const dup = await c.query(`SELECT 1 FROM meta.field_definition WHERE entity_id=$1 AND code=$2`, [entityId, code]);
      if (dup.rowCount) throw new BadRequestException(`Field "${code}" already exists`);

      let lookupSetId: string | null = null;
      if (dataType === 'lookup') {
        const setCode = `${entity.toUpperCase()}_${code.toUpperCase()}`;
        const ls = await c.query(`INSERT INTO meta.lookup_set (code, name) VALUES ($1,$2) ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name RETURNING id`,
          [setCode, dto.label]);
        lookupSetId = ls.rows[0].id;
        for (const [i, opt] of (dto.options || []).entries())
          await c.query(`INSERT INTO meta.lookup_value (lookup_set_id, code, label, sort_order) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
            [lookupSetId, opt.code || opt.label, opt.label, (i + 1) * 10]);
      }

      const ord = await c.query(`SELECT COALESCE(MAX(display_order),100)+10 AS n FROM meta.field_definition WHERE entity_id=$1`, [entityId]);
      const calculated = !!dto.calculated && !!dto.calculationExpression;
      const fd = await c.query(
        `INSERT INTO meta.field_definition
           (entity_id, code, data_type_code, storage_kind, is_custom, is_system, form_label, query_label,
            field_group, is_mandatory, hint_text, lookup_set_id, display_order,
            is_calculated, calculation_language, calculation_expression, is_readonly,
            initial_value, empty_text, format_pattern, format_error_message, input_mask,
            validation_regex, validation_error_message, min_value, max_value, min_length, max_length)
         VALUES ($1,$2,$3,'jsonb',true,false,$4,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,
            $14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24) RETURNING id`,
        [entityId, code, dataType, dto.label, dto.fieldGroup || 'Additional Information', !!dto.mandatory, dto.hint ?? null, lookupSetId, ord.rows[0].n,
         calculated, calculated ? 'expr' : null, calculated ? dto.calculationExpression : null, calculated,
         dto.initialValue || null, dto.emptyText || null, dto.format || null, dto.formatError || null, dto.inputMask || null,
         dto.validationRegex || null, dto.validationError || null, this.numOrNull(dto.minValue), this.numOrNull(dto.maxValue),
         this.numOrNull(dto.minLength), this.numOrNull(dto.maxLength)]);

      if (dto.addToGrid) {
        await c.query(
          `INSERT INTO meta.grid_column (grid_view_id, field_id, display_order, is_filterable, is_sortable, filter_operator)
           SELECT gv.id, $2, $3, true, true, 'contains' FROM meta.grid_view gv
            WHERE gv.entity_id=$1 AND gv.is_default LIMIT 1
           ON CONFLICT DO NOTHING`, [entityId, fd.rows[0].id, ord.rows[0].n]);
      }
      await this.invalidateGridMeta(council);
      return { id: fd.rows[0].id, code, dataType };
    });
  }

  /** Which fields are (and aren't) columns on a grid view — for the column manager. */
  async getGridColumnConfig(council: string, viewCode: string) {
    const gv = await this.tenant.query(council,
      `SELECT gv.id AS grid_id, e.id AS entity_id, e.code AS entity FROM meta.grid_view gv
         JOIN meta.entity_definition e ON e.id=gv.entity_id WHERE gv.code=$1`, [viewCode]);
    if (!gv.length) throw new BadRequestException(`Grid view ${viewCode} not found`);
    const inGrid = new Set((await this.tenant.query(council,
      `SELECT fd.code FROM meta.grid_column gc JOIN meta.field_definition fd ON fd.id=gc.field_id WHERE gc.grid_view_id=$1`, [gv[0].grid_id]))
      .map((r: any) => r.code));
    const fields = await this.tenant.query(council,
      `SELECT code, form_label AS "formLabel", query_label AS "queryLabel", data_type_code AS "dataType"
         FROM meta.field_definition WHERE entity_id=$1 AND is_visible ORDER BY display_order`, [gv[0].entity_id]);
    return { view: viewCode, entity: gv[0].entity, fields: fields.map((f: any) => ({ ...f, inGrid: inGrid.has(f.code) })) };
  }

  addGridColumn(council: string, viewCode: string, fieldCode: string) {
    return this.tenant.withUser(council, null, async (c) => {
      const gv = await c.query(`SELECT id, entity_id FROM meta.grid_view WHERE code=$1`, [viewCode]);
      if (!gv.rowCount) throw new BadRequestException('Grid view not found');
      const fd = await c.query(`SELECT id FROM meta.field_definition WHERE entity_id=$1 AND code=$2`, [gv.rows[0].entity_id, fieldCode]);
      if (!fd.rowCount) throw new BadRequestException('Field not found');
      const ord = await c.query(`SELECT COALESCE(MAX(display_order),0)+10 AS n FROM meta.grid_column WHERE grid_view_id=$1`, [gv.rows[0].id]);
      await c.query(
        `INSERT INTO meta.grid_column (grid_view_id, field_id, display_order, is_filterable, is_sortable, filter_operator)
         VALUES ($1,$2,$3,true,true,'contains') ON CONFLICT (grid_view_id, field_id) DO NOTHING`,
        [gv.rows[0].id, fd.rows[0].id, ord.rows[0].n]);
      await this.invalidateGridMeta(council);
      return { added: fieldCode };
    });
  }

  removeGridColumn(council: string, viewCode: string, fieldCode: string) {
    return this.tenant.withUser(council, null, async (c) => {
      await c.query(
        `DELETE FROM meta.grid_column gc USING meta.grid_view gv, meta.field_definition fd
          WHERE gc.grid_view_id=gv.id AND gc.field_id=fd.id AND gv.code=$1 AND fd.code=$2`, [viewCode, fieldCode]);
      await this.invalidateGridMeta(council);
      return { removed: fieldCode };
    });
  }

  /** Configurable title types for dropdowns (Type 1 - Torrens, etc.). */
  async getTitleTypes(council: string) {
    /* Build 35: each type carries its fields and template, so a form asks for
       exactly what that title is made of (Lot, Section, Portion, Sheet...). */
    const types = await this.tenant.query<any>(council,
      `SELECT id, code, name, type_number AS "typeNumber", kind, is_strata AS "isStrata", jurisdiction,
              format_template AS "template", example,
              CASE WHEN type_number IS NULL THEN name ELSE ('Type ' || type_number::text || ' - ' || name) END AS label
         FROM property.title_type WHERE is_active ORDER BY type_number NULLS LAST, name`);
    const fields = await this.tenant.query<any>(council,
      `SELECT f.title_type_id AS "typeId", f.code, f.label, f.is_required AS "required" FROM property.title_type_field f
         JOIN property.title_type t ON t.id=f.title_type_id AND t.is_active ORDER BY f.display_order, f.code`);
    return types.map((t) => ({ ...t, fields: fields.filter((f) => f.typeId === t.id).map(({ typeId, ...f }) => f) }));
  }

  /** All grid views available for an entity (or all entities). */
  async getGridViews(council: string, entityCode?: string) {
    return this.tenant.query(
      council,
      `SELECT gv.code, gv.name, gv.is_default AS "isDefault", gv.page_size AS "pageSize",
              gv.row_actions AS "rowActions", e.code AS "entity"
         FROM meta.grid_view gv
         JOIN meta.entity_definition e ON e.id = gv.entity_id
        WHERE ($1::text IS NULL OR e.code = $1)
        ORDER BY gv.name`,
      [entityCode ?? null],
    );
  }
}
