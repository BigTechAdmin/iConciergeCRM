import { Injectable, NotFoundException } from '@nestjs/common';
import { TenantService } from '../database/tenant.service';
import { CacheService, CACHE_NS, CACHE_TTL } from '../common/cache.service';
import { createHash } from 'crypto';

/**
 * How long a grid's row COUNT is reused for the same filter set.
 *
 * The count and the rows were issued together on every request, which meant two
 * concurrent database connections and two full filtered scans per page view —
 * and the register grids sit on the 100k-row tables (properties, customers, rate
 * assessments) with a keystroke-driven filter above them. Paging through results
 * or refining a filter re-counted an answer that had not changed.
 *
 * A few seconds of staleness in "1,284 results" is not a correctness problem;
 * the rows themselves are never cached. Set GRID_COUNT_CACHE_MS=0 to switch it
 * off and count on every request as before.
 */
const COUNT_CACHE_MS = Number(process.env.GRID_COUNT_CACHE_MS ?? 15_000);

export interface GridRequest {
  filters?: Record<string, string>;   // { field_code: filterText }
  page?: number;                       // 1-based
  pageSize?: number;
  sort?: string;                       // field_code
  sortDir?: 'asc' | 'desc';
}

interface FieldMeta {
  code: string;
  data_type_code: string;
  storage_kind: 'column' | 'jsonb' | 'virtual';
  storage_column: string | null;
  lookup_set_id: string | null;
  header_label: string;
  query_label: string | null;
  form_label: string;
  is_filterable: boolean;
  is_sortable: boolean;
  filter_operator: string;
  empty_text: string | null;
  format_pattern: string | null;
}

/**
 * DynamicQueryService turns a metadata-defined grid view into a safe,
 * parameterised SQL query. Column-backed fields read real columns; custom
 * fields read the entity's custom_data JSONB bag; lookup fields are resolved to
 * their human label via meta.lookup_value. Every user value is bound, never
 * interpolated; only DB-controlled identifiers (codes/columns) reach the SQL.
 */
@Injectable()
export class DynamicQueryService {
  constructor(private readonly tenant: TenantService, private readonly cache: CacheService) {}

  private ident(name: string): string {
    // defensive: identifiers only ever come from metadata, but validate anyway
    if (!/^[a-z_][a-z0-9_]*$/i.test(name)) throw new Error(`Unsafe identifier: ${name}`);
    return `"${name}"`;
  }
  // A jsonb key spliced into `->>'…'` and a lookup-set UUID spliced into a join
  // predicate both come from metadata, but a hostile admin could plant SQL in
  // them; validate the charset so nothing can break out of the literal.
  private jsonKey(k: string): string {
    if (!/^[A-Za-z0-9_]+$/.test(k)) throw new Error(`Unsafe field code: ${k}`);
    return k;
  }
  private uuidLit(v: string): string {
    if (!/^[0-9a-fA-F-]{36}$/.test(v)) throw new Error(`Unsafe lookup set id: ${v}`);
    return v;
  }

  /** The permission module that governs a grid view (via its entity). Used by
   *  the grid endpoint to require `<module>.view`. Defaults to 'property'. */
  async viewPermissionModule(council: string, gridCode: string): Promise<string> {
    const rows = await this.tenant.query<{ permission_module: string }>(council,
      `SELECT e.permission_module
         FROM meta.grid_view gv JOIN meta.entity_definition e ON e.id = gv.entity_id
        WHERE gv.code = $1`, [gridCode]);
    if (!rows.length) throw new NotFoundException(`Grid view '${gridCode}' not found`);
    return rows[0].permission_module || 'property';
  }

  /**
   * @param opts.maxPageSize raises the normal 200-row ceiling for the CSV export
   *        path. The interactive grid must stay capped — a screen asking for
   *        50,000 rows is a mistake, not a requirement — but the export
   *        legitimately needs the whole filtered set, and the controller used to
   *        ask for 10,000 while this method silently clamped it to 200. Staff
   *        exporting "all customers" received the first 200 with nothing to
   *        indicate the rest were missing.
   */
  async getGrid(council: string, gridCode: string, req: GridRequest, opts: { maxPageSize?: number } = {}) {
    // 1. Load the grid view, its entity, and its columns (+ field config).
    //
    // These two queries described the SHAPE of the grid, not its data, and they
    // ran on every single request — so opening the customer register and typing
    // in the filter box re-read the same metadata once per keystroke, per user.
    // It changes only when an administrator edits the screen in Configure
    // Fields, and that path bumps the cache signal (see MetadataService), so
    // every instance picks the change up promptly.
    const { view, cols } = await this.cache.wrap<{ view: any; cols: FieldMeta[] }>(
      council, CACHE_NS.GRID_META, gridCode, CACHE_TTL.gridMeta, async () => {
        const views = await this.tenant.query(
          council,
          `SELECT gv.id, gv.name, gv.page_size, gv.row_actions, gv.base_filter,
                  e.code AS entity_code, e.schema_name, e.table_name, e.custom_data_column
             FROM meta.grid_view gv
             JOIN meta.entity_definition e ON e.id = gv.entity_id
            WHERE gv.code = $1`,
          [gridCode],
        );
        if (!views.length) throw new NotFoundException(`Grid view '${gridCode}' not found`);
        const columns: FieldMeta[] = await this.tenant.query(
          council,
          `SELECT fd.code, fd.data_type_code, fd.storage_kind, fd.storage_column,
                  fd.lookup_set_id,
                  COALESCE(gc.header_label, fd.query_label, fd.form_label) AS header_label,
                  fd.query_label, fd.form_label,
                  gc.is_filterable, gc.is_sortable, gc.filter_operator,
                  fd.empty_text, fd.format_pattern
             FROM meta.grid_column gc
             JOIN meta.field_definition fd ON fd.id = gc.field_id
            WHERE gc.grid_view_id = $1
            ORDER BY gc.display_order`,
          [views[0].id],
        );
        return { view: views[0], cols: columns };
      });

    const cdc = view.custom_data_column as string; // e.g. 'custom_data'

    // Build the value expression for each column.
    const selects: string[] = [];
    const joins: string[] = [];
    const exprByCode: Record<string, string> = {};
    let joinIdx = 0;

    for (const c of cols) {
      let valueExpr: string;
      const rawExpr =
        c.storage_kind === 'column'
          ? `p.${this.ident(c.storage_column!)}`
          : `p.${this.ident(cdc)}->>'${this.jsonKey(c.code)}'`;

      if (c.data_type_code === 'lookup' && c.lookup_set_id) {
        const a = `lv${joinIdx++}`;
        if (c.storage_kind === 'column') {
          joins.push(`LEFT JOIN meta.lookup_value ${a} ON ${a}.id = ${rawExpr}`);
        } else {
          joins.push(
            `LEFT JOIN meta.lookup_value ${a} ON ${a}.lookup_set_id = '${this.uuidLit(c.lookup_set_id)}' AND ${a}.code = ${rawExpr}`,
          );
        }
        valueExpr = `${a}.label`;
      } else {
        valueExpr = rawExpr;
      }
      exprByCode[c.code] = valueExpr;
      selects.push(`${valueExpr} AS ${this.ident(c.code)}`);
    }

    // 2. WHERE from filters (parameterised).
    const params: any[] = [];
    const where: string[] = [];

    // Base filter from the grid view config (e.g. {"status":"active"}) — column
    // names come from trusted config; values are bound.
    const baseFilter = (view.base_filter ?? {}) as Record<string, any>;
    for (const [col, val] of Object.entries(baseFilter)) {
      // A request can override a base-filter column (e.g. show retired properties
      // with status=inactive) or drop it entirely with the '__all__' sentinel.
      const override = req.filters?.[col];
      if (override === '__all__') continue;
      // "__retired__" on the status column shows everything no longer active
      // (retired/inactive + cancelled) in one view.
      if (col === 'status' && override === '__retired__') { where.push(`p.status IN ('inactive','cancelled')`); continue; }
      const useVal = override != null && override !== '' ? override : val;
      params.push(useVal);
      where.push(`p.${this.ident(col)} = $${params.length}`);
    }
    for (const c of cols) {
      const val = req.filters?.[c.code];
      if (!c.is_filterable || val == null || val === '') continue;
      const expr = exprByCode[c.code];
      const op = c.filter_operator || 'contains';
      if (op === 'equals') {
        params.push(val);
        where.push(`${expr} = $${params.length}`);
      } else if (op === 'startsWith') {
        params.push(`${val}%`);
        where.push(`${expr} ILIKE $${params.length}`);
      } else if (op === 'gte') {
        params.push(val);
        where.push(`${expr} >= $${params.length}`);
      } else if (op === 'lte') {
        params.push(val);
        where.push(`${expr} <= $${params.length}`);
      } else {
        // default 'contains'
        params.push(`%${val}%`);
        where.push(`${expr} ILIKE $${params.length}`);
      }
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

    // 3. Sort + paginate.
    const pageSize = Math.min(req.pageSize ?? view.page_size ?? 20, opts.maxPageSize ?? 200);
    const page = Math.max(req.page ?? 1, 1);
    const offset = (page - 1) * pageSize;

    // Every ORDER BY ends with the primary key. Without a unique tiebreaker,
    // OFFSET paging over rows that share a sort value is not stable: Postgres is
    // free to return them in a different order for page 2 than it did for page
    // 1, so a row can appear twice or be skipped entirely. That is a silent
    // correctness bug, and it gets more likely the more rows share a value —
    // which on a customer register sorted by suburb is most of them.
    let orderSql = 'ORDER BY p.id';
    const sortCol = cols.find((c) => c.code === req.sort && c.is_sortable);
    if (sortCol) {
      const dir = req.sortDir === 'desc' ? 'DESC' : 'ASC';
      orderSql = `ORDER BY ${exprByCode[sortCol.code]} ${dir} NULLS LAST, p.id`;
    }

    const from = `FROM ${this.ident(view.schema_name)}.${this.ident(view.table_name)} p ${joins.join(' ')}`;

    // LIMIT/OFFSET are bound rather than interpolated. They are numeric and were
    // never injectable, but interpolating them gave every page number its own
    // distinct query text — so a grid that 400 staff page through fills the
    // plan cache with hundreds of identical-but-for-a-number statements.
    const rowsSql = `SELECT p.id, ${selects.join(', ')} ${from} ${whereSql} ${orderSql} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
    const countSql = `SELECT count(*)::int AS total ${from} ${whereSql}`;

    // The count depends only on the filters, so it is cached against them and
    // reused while the user pages or refines. Rows are never cached.
    const countKey = `${gridCode}:${createHash('sha1').update(countSql + '|' + JSON.stringify(params)).digest('hex')}`;
    const [rows, total] = await Promise.all([
      this.tenant.query(council, rowsSql, [...params, pageSize, offset]),
      this.cache.wrap<number>(council, CACHE_NS.GRID_META, countKey, COUNT_CACHE_MS, async () =>
        (await this.tenant.query<{ total: number }>(council, countSql, params))[0]?.total ?? 0),
    ]);

    return {
      view: { code: gridCode, name: view.name, rowActions: view.row_actions },
      columns: cols.map((c) => ({
        code: c.code,
        label: c.header_label,
        dataType: c.data_type_code,
        filterable: c.is_filterable,
        sortable: c.is_sortable,
        filterOperator: c.filter_operator,
        emptyText: c.empty_text,
        format: c.format_pattern,
      })),
      rows,
      page,
      pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }
}
