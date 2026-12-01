import { Injectable, BadRequestException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { TenantService } from '../database/tenant.service';
import { evaluateExpression } from '../common/expr';

/** Defensive guard for a SQL identifier (column/table/schema name) that is
 *  interpolated rather than bound. These names come from trusted metadata, not
 *  request input, but we validate anyway so a bad/hostile metadata value can
 *  never reach SQL as-is. Returns the safely-quotable identifier or throws. */
function sqlIdent(name: string | null | undefined): string {
  if (!name || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new BadRequestException('Invalid field storage configuration.');
  }
  return name;
}

interface FieldDef {
  code: string;
  data_type_code: string;
  storage_kind: 'column' | 'jsonb' | 'virtual';
  storage_column: string | null;
  is_mandatory: boolean;
  is_readonly: boolean;
  is_calculated: boolean;
  calc_expr: string | null;
  auto_increment: boolean;
  sequence_code: string | null;
  lookup_set_id: string | null;
  initial_value: string | null;
  validation_regex: string | null;
  validation_error_message: string | null;
  min_length: number | null;
  max_length: number | null;
  min_value: number | null;
  max_value: number | null;
  form_label: string;
}

/**
 * EntityWriter — a metadata-driven create/update engine. It reads
 * meta.field_definition for the entity and applies every configured rule:
 * mandatory, initial values (with tokens), regex + length + range validation,
 * auto-increment numbering, and correct storage (real column vs custom_data
 * JSONB, with lookup codes resolved to ids for column-backed lookups).
 * Nothing about the fields is hardcoded here.
 */
@Injectable()
export class EntityWriterService {
  constructor(private readonly tenant: TenantService) {}

  private async fieldDefs(council: string, entity: string): Promise<FieldDef[]> {
    return this.tenant.query<FieldDef>(
      council,
      `SELECT fd.code, fd.data_type_code, fd.storage_kind, fd.storage_column,
              fd.is_mandatory, fd.is_readonly, fd.is_calculated, fd.calculation_expression AS calc_expr, fd.auto_increment,
              sg.code AS sequence_code, fd.lookup_set_id, fd.initial_value,
              fd.validation_regex, fd.validation_error_message,
              fd.min_length, fd.max_length, fd.min_value, fd.max_value, fd.form_label
         FROM meta.field_definition fd
         JOIN meta.entity_definition e ON e.id = fd.entity_id AND e.code = $1
         LEFT JOIN meta.sequence_generator sg ON sg.id = fd.sequence_id`,
      [entity],
    );
  }

  private resolveInitial(raw: string, userId: string | null): string {
    return raw
      .replace('{TODAY}', new Date().toISOString().slice(0, 10))
      .replace('{NOW}', new Date().toISOString())
      .replace('{USER}', userId ?? '')
      .replace('{COUNCIL}', '');
  }

  /** Parse a wide range of yes/no representations to a boolean, or null if it
   *  isn't recognisably a Yes/No value (so a Yes/No field can reject bad input). */
  private parseBool(value: any): boolean | null {
    if (value === true || value === false) return value;
    const s = String(value).trim().toLowerCase();
    if (['true', 'yes', 'y', '1', 'on', 'checked'].includes(s)) return true;
    if (['false', 'no', 'n', '0', 'off', 'unchecked', ''].includes(s)) return false;
    return null;
  }

  private validateOne(def: FieldDef, value: any): string | null {
    if (value === null || value === undefined || value === '') {
      return def.is_mandatory ? `${def.form_label} is required` : null;
    }
    // A Yes/No field only accepts yes/no values — never arbitrary text.
    if (def.data_type_code === 'boolean' && this.parseBool(value) === null) {
      return `${def.form_label} must be Yes or No`;
    }
    const s = String(value);
    if (def.data_type_code === 'integer' || def.data_type_code === 'decimal' || def.data_type_code === 'money') {
      if (isNaN(Number(s))) return `${def.form_label} must be a number`;
      if (def.min_value != null && Number(s) < Number(def.min_value)) return `${def.form_label} is below the minimum`;
      if (def.max_value != null && Number(s) > Number(def.max_value)) return `${def.form_label} is above the maximum`;
    }
    if (def.data_type_code === 'date' && isNaN(Date.parse(s))) return `${def.form_label} must be a valid date`;
    if (def.min_length != null && s.length < def.min_length) return `${def.form_label} is too short`;
    if (def.max_length != null && s.length > def.max_length) return `${def.form_label} is too long`;
    if (def.validation_regex) {
      try {
        if (!new RegExp(def.validation_regex).test(s)) return def.validation_error_message || `${def.form_label} is invalid`;
      } catch { /* ignore bad stored regex */ }
    }
    return null;
  }

  /** Resolve a lookup code (or label) to its lookup_value id within a set. */
  private async resolveLookupId(c: PoolClient, lookupSetId: string, codeOrId: string): Promise<string | null> {
    // already a uuid?
    if (/^[0-9a-f-]{36}$/i.test(codeOrId)) return codeOrId;
    // match by code OR label (case-insensitive) so imports can use either — a
    // CSV export shows labels, so re-importing one must accept the label too.
    const r = await c.query(
      `SELECT id FROM meta.lookup_value
        WHERE lookup_set_id=$1 AND (code = $2 OR lower(label) = lower($2)) ORDER BY (code=$2) DESC LIMIT 1`,
      [lookupSetId, codeOrId]);
    if (!r.rowCount) throw new BadRequestException(`Unknown lookup value "${codeOrId}"`);
    return r.rows[0].id;
  }

  /**
   * Create a row for `entity` from `payload`. Returns the new row's id.
   * `numberField`/`numberColumn` name the auto-increment identifier (e.g. property_number).
   */
  async create(council: string, userId: string | null, entity: string, schema: string, table: string, payload: Record<string, any>, extra?: Record<string, any>, opts?: { allowAuto?: boolean }) {
    const defs = await this.fieldDefs(council, entity);
    return this.tenant.withUser(council, userId, async (c) => {
      const columns: Record<string, any> = {};
      const custom: Record<string, any> = {};
      const errors: string[] = [];

      for (const def of defs) {
        if (def.storage_kind === 'virtual' || def.is_calculated) continue;
        let value = payload[def.code];
        // Readonly / auto-increment fields are system-populated only — never accept
        // a client-supplied value on create (mirrors update(), which skips them), so
        // a caller can't set e.g. customer_number or a trigger-composed full_name.
        // Exception: a trusted import (opts.allowAuto) may supply an explicit
        // auto-increment *identifier* (e.g. an external property number, which is
        // both readonly and auto_increment). A pure readonly field with no sequence
        // (e.g. a composed full_name) stays locked regardless.
        const provided = value !== undefined && value !== null && String(value).trim() !== '';
        if (def.auto_increment) {
          if (!(opts?.allowAuto && provided)) value = undefined;
        } else if (def.is_readonly) {
          value = undefined;
        }

        // auto-increment identifier
        if ((value === undefined || value === null || value === '') && def.auto_increment && def.sequence_code) {
          const seq = await c.query('SELECT meta.next_sequence_value($1) AS v', [def.sequence_code]);
          value = seq.rows[0].v;
        }
        // initial value
        if ((value === undefined || value === null || value === '') && def.initial_value) {
          value = this.resolveInitial(def.initial_value, userId);
        }

        const err = this.validateOne(def, value);
        if (err) { errors.push(err); continue; }
        if (value === undefined || value === null || value === '') continue;

        // lookup resolution for column-backed lookups
        if (def.data_type_code === 'lookup' && def.storage_kind === 'column' && def.lookup_set_id) {
          value = await this.resolveLookupId(c, def.lookup_set_id, String(value));
        }
        // Yes/No fields are always stored as a real boolean, never a string.
        if (def.data_type_code === 'boolean') value = this.parseBool(value);

        if (def.storage_kind === 'column') columns[def.storage_column!] = value;
        else custom[def.code] = value;
      }

      if (errors.length) throw new BadRequestException({ message: 'Validation failed', errors });

      // Caller-supplied raw column values (e.g. a customer's kind/consent) — written
      // in THIS transaction so the row is never left half-initialised on failure.
      if (extra) for (const [k, v] of Object.entries(extra)) { if (v !== undefined) columns[k] = v; }

      const cols = Object.keys(columns);
      cols.push('custom_data');
      const vals = [...Object.values(columns), JSON.stringify(custom)];
      if (userId) { cols.push('created_by', 'updated_by'); vals.push(userId, userId); }
      const placeholders = vals.map((_, i) => `$${i + 1}`);
      // custom_data placeholder must cast to jsonb
      const customIdx = Object.keys(columns).length; // position of custom_data
      placeholders[customIdx] = `$${customIdx + 1}::jsonb`;

      const sql = `INSERT INTO ${sqlIdent(schema)}.${sqlIdent(table)} (${cols.map((x) => `"${sqlIdent(x)}"`).join(',')})
                   VALUES (${placeholders.join(',')}) RETURNING id`;
      const res = await c.query(sql, vals);
      await this.recomputeCalculated(c, defs, schema, table, res.rows[0].id);
      return res.rows[0];
    });
  }

  /** Recompute all calculated fields for a row against its current values. */
  private async recomputeCalculated(c: PoolClient, defs: FieldDef[], schema: string, table: string, id: string) {
    const calc = defs.filter((d) => d.is_calculated && d.calc_expr);
    if (!calc.length) return;
    const row = (await c.query(`SELECT * FROM ${sqlIdent(schema)}.${sqlIdent(table)} WHERE id=$1`, [id])).rows[0];
    if (!row) return;
    const vars: Record<string, number> = {};
    for (const [k, v] of Object.entries(row)) { if (k === 'custom_data') continue; const n = Number(v as any); if (!isNaN(n)) vars[k] = n; }
    for (const [k, v] of Object.entries(row.custom_data || {})) { const n = Number(v as any); if (!isNaN(n)) vars[k] = n; }
    for (const d of defs) if (d.storage_kind === 'column' && d.storage_column && row[d.storage_column] != null) { const n = Number(row[d.storage_column]); if (!isNaN(n)) vars[d.code] = n; }

    const colUpd: Record<string, any> = {}; const custUpd: Record<string, any> = {};
    for (const d of calc) {
      const val = evaluateExpression(d.calc_expr!, vars);
      if (val == null) continue;
      if (d.storage_kind === 'column' && d.storage_column) colUpd[d.storage_column] = val; else custUpd[d.code] = val;
      vars[d.code] = val;
    }
    const sets: string[] = []; const p: any[] = [];
    for (const [col, v] of Object.entries(colUpd)) { p.push(v); sets.push(`"${sqlIdent(col)}"=$${p.length}`); }
    if (Object.keys(custUpd).length) { p.push(JSON.stringify(custUpd)); sets.push(`custom_data = custom_data || $${p.length}::jsonb`); }
    if (!sets.length) return;
    p.push(id);
    await c.query(`UPDATE ${schema}.${table} SET ${sets.join(', ')} WHERE id=$${p.length}`, p);
  }

  /** Update columns + merge custom_data for an existing row. */
  async update(council: string, userId: string | null, entity: string, schema: string, table: string, id: string, payload: Record<string, any>) {
    const defs = await this.fieldDefs(council, entity);
    return this.tenant.withUser(council, userId, async (c) => {
      const sets: string[] = [];
      const vals: any[] = [];
      const custom: Record<string, any> = {};
      const errors: string[] = [];

      for (const def of defs) {
        if (!(def.code in payload)) continue;
        if (def.storage_kind === 'virtual' || def.is_calculated || def.is_readonly || def.auto_increment) continue;
        let value = payload[def.code];
        const err = this.validateOne(def, value);
        if (err) { errors.push(err); continue; }

        if (def.data_type_code === 'lookup' && def.storage_kind === 'column' && def.lookup_set_id && value) {
          value = await this.resolveLookupId(c, def.lookup_set_id, String(value));
        }
        // Yes/No fields are always stored as a real boolean, never a string.
        if (def.data_type_code === 'boolean') value = this.parseBool(value);

        if (def.storage_kind === 'column') {
          vals.push(value === '' ? null : value);
          sets.push(`"${sqlIdent(def.storage_column)}" = $${vals.length}`);
        } else {
          custom[def.code] = value;
        }
      }
      if (errors.length) throw new BadRequestException({ message: 'Validation failed', errors });

      if (Object.keys(custom).length) {
        vals.push(JSON.stringify(custom));
        sets.push(`custom_data = custom_data || $${vals.length}::jsonb`);
      }
      if (userId) { vals.push(userId); sets.push(`updated_by = $${vals.length}`); }
      // Nothing to write, but calculated fields may still depend on the row's
      // current column values (e.g. a balance-driven estimate) — recompute anyway.
      if (!sets.length) { await this.recomputeCalculated(c, defs, schema, table, id); return { id }; }

      vals.push(id);
      const sql = `UPDATE ${schema}.${table} SET ${sets.join(', ')} WHERE id = $${vals.length} RETURNING id`;
      const res = await c.query(sql, vals);
      if (!res.rowCount) throw new BadRequestException('Record not found');
      await this.recomputeCalculated(c, defs, schema, table, id);
      return res.rows[0];
    });
  }
}
