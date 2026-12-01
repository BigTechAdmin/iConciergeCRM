import { BadRequestException } from '@nestjs/common';
import { toIsoDate } from './csv';
import type { ApplyOutcome, LoaderDefinition, LoaderField, MappedRow, ResolvedRow } from './loader.types';

/* =============================================================================
 * EVERY FILLABLE FIELD, IN EVERY SET UP YOUR COUNCIL FILE (build 39,
 * Changes for Claude version 9).
 *
 * "The export templates and import files ... must include all the available
 * fillable fields for each table to assist in performing complete data
 * migrations."
 *
 * Each loader names the fields it understands, with their lookups and their
 * rules. What a loader did not name was simply not in its file. This adds, to
 * every loader that writes one table, a column for every other field of that
 * table a person could fill in: text, numbers, dates and yes/no. They come
 * after the loader's own columns in the template, are matched by their heading
 * like any other, and are written to the record as given once the loader has
 * created or found it. A blank cell changes nothing, so a file that leaves them
 * out loads exactly as before.
 *
 * Left out, deliberately: the record's own id and its bookkeeping (created,
 * updated, by whom), links to other records (an id means nothing to a council's
 * file; the loader's own lookup columns are how a link is made, and each says
 * which file it links to), computed and generated columns, and bulk binary,
 * JSON, geometry and search columns. A column the loader already fills under
 * its own name is not offered twice.
 * ===========================================================================*/

export type TableColumn = { name: string; type: string; nullable: boolean; generated: boolean;
  /** Build 50: the record a link column points at, and the column of that record a file names it by. */
  link?: { table: string; by: string } | null };

const SYSTEM = new Set(['id', 'created_at', 'updated_at', 'created_by', 'updated_by', 'row_version', 'custom_data', 'search_vector', 'tsv', 'geometry']);
const snake = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^a-zA-Z0-9]+/g, '_').toLowerCase();
const human = (col: string) => col.split('_').map((w, i) => (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w)).join(' ')
  .replace(/\bId\b/g, 'ID').replace(/\bAbn\b/i, 'ABN').replace(/\bGst\b/i, 'GST').replace(/\bSla\b/i, 'SLA').replace(/\bUrl\b/i, 'URL');
export const EXTRA_PREFIX = 'x_';

function kindOf(type: string): LoaderField['kind'] | null {
  const t = type.toLowerCase();
  if (/^(text|character varying|varchar|character|char|citext)/.test(t)) return 'text';
  if (/^(integer|bigint|smallint|numeric|real|double precision|decimal)/.test(t)) return 'number';
  if (t === 'boolean') return 'boolean';
  if (t === 'date' || t.startsWith('timestamp')) return 'date';
  return null;   // uuid, jsonb, bytea, arrays, tsvector, geometry, intervals...
}

/** The extra fields for a loader, from its table's columns. */
const SENSITIVE = /(cause|password|passcode|secret|token|api_key|_hash$|mfa_|tax_file|tfn|bank_account|bsb|card_number|medical|diagnos|criminal|passport)/i;
/* Build 50: what a record's own workings produce, never written from a file. A
   balance is the sum of the ledger behind it and is brought across as an
   opening balance through its own step; a journal, an approval or an invoice
   is made by the product when the thing it records happens. */
const DERIVED = /^(balance|subtotal|gst|total|row_version|merged_into_id|erased_at|erasure_requested_at)$|_journal_id$|^approval_id$|_invoice_id$|_batch_id$|^import_batch$|^form_submission_id$|_synced_at$|^sharepoint_|^last_assigned_|^failed_login_count$|^locked_until$|^last_login_at$/;
/** A link column is offered under the name of the record it points at. */
const linkBase = (col: string) => col.replace(/_id$/, '');

export function extraFields(loader: LoaderDefinition, cols: TableColumn[]): Array<LoaderField & { column: string; colType: string }> {
  const taken = new Set<string>();
  for (const f of loader.fields) {
    taken.add(snake(f.code)); taken.add(snake(f.label));
    for (const a of f.aliases ?? []) taken.add(snake(a));
    // a field "fooCode" or "fooId" fills the link foo_id
    taken.add(snake(f.code).replace(/_(code|name|number)$/, '_id'));
  }
  if (loader.keyColumn) taken.add(loader.keyColumn);
  /* Build 50: what the loader's own columns are called, squashed, so an extra
     column is never offered under a heading one of them already answers to
     ("Lease (reference)" beside the loader's own "Lease Reference"). */
  const squash = (x: string) => String(x).toLowerCase().replace(/[^a-z0-9]+/g, '');
  const headings = new Set<string>();
  for (const f of loader.fields) for (const n of [f.code, f.label, ...(f.aliases ?? [])]) headings.add(squash(n));
  const skip = new Set((loader as any).extraExclude ?? []);
  const out: Array<LoaderField & { column: string; colType: string }> = [];
  for (const c of cols) {
    if (SYSTEM.has(c.name) || c.generated || skip.has(c.name) || taken.has(c.name)) continue;
    /* Columns written only through their own guarded route (a cause of death is
       gated on registers.sensitive), and credentials, are never offered here. */
    if (SENSITIVE.test(c.name) || DERIVED.test(c.name)) continue;
    /* Build 50 (Changes v13): A LINK IS A RELATIONSHIP, AND A COMPLETE MIGRATION
       CARRIES ITS RELATIONSHIPS. A link column the loader does not fill itself is
       offered as the other record's own code or number (a customer by Customer
       Number, an officer by username), resolved on the way in and refused, with
       the value, when it matches nothing or more than one record. */
    if (c.type === 'uuid') {
      if (!c.link || taken.has(linkBase(c.name)) || taken.has(linkBase(c.name) + '_number') || taken.has(linkBase(c.name) + '_code')) continue;
      /* A loader field named after the same record (parentJobNumber, leaseReference)
         is the loader's own way of making this link. */
      const base = linkBase(c.name);
      if ([...taken].some((t) => t.startsWith(base + '_'))) continue;
      if (headings.has(squash(`${human(base)} ${c.link.by}`)) || headings.has(squash(base))) continue;
      out.push({
        code: EXTRA_PREFIX + c.name, column: c.name, colType: 'uuid', kind: 'text', label: `${human(linkBase(c.name))} (${c.link.by.replace(/_/g, ' ')})`,
        hint: `The linked record's ${c.link.by.replace(/_/g, ' ')}, as it is in ${c.link.table.replace(/^[a-z]+\./, '').replace(/_/g, ' ')}. Load that file first. Blank keeps what is there.`,
        link: c.link,
      } as any);
      continue;
    }
    const kind = kindOf(c.type);
    if (!kind) continue;
    if (headings.has(squash(human(c.name))) || headings.has(squash(c.name))) continue;
    out.push({
      code: EXTRA_PREFIX + c.name, column: c.name, colType: c.type, kind,
      label: human(c.name),
      hint: kind === 'boolean' ? 'Y or N. Written to the record as given; blank keeps what is there.'
        : kind === 'date' ? 'A date, in the file\'s date format. Written to the record as given; blank keeps what is there.'
        : 'Written to the record as given; blank keeps what is there.',
    });
  }
  return out;
}

function coerce(f: { label: string; kind?: string; colType: string }, raw: string, dateFormat: any): any {
  const v = raw.trim();
  if (f.colType === 'uuid') return v;          // resolved against the linked register in validate
  if (f.kind === 'number') {
    const n = Number(v.replace(/[$,\s]/g, ''));
    if (!Number.isFinite(n)) throw new BadRequestException(`${f.label}: "${raw}" is not a number`);
    if (/^(integer|bigint|smallint)/.test(f.colType) && !Number.isInteger(n)) throw new BadRequestException(`${f.label}: "${raw}" must be a whole number`);
    return n;
  }
  if (f.kind === 'boolean') {
    if (/^(y|yes|true|1|t)$/i.test(v)) return true;
    if (/^(n|no|false|0|f)$/i.test(v)) return false;
    throw new BadRequestException(`${f.label}: "${raw}" should be Y or N`);
  }
  if (f.kind === 'date') {
    const d = toIsoDate(v, dateFormat);
    if (!d) throw new BadRequestException(`${f.label}: "${raw}" is not a date`);
    return d;
  }
  return v;
}

/** The loader with its table's other fillable columns added. A loader without a table, or one
 *  whose apply does not return the id of the row it wrote, is returned unchanged. */
export function withExtras(loader: LoaderDefinition, cols: TableColumn[]): LoaderDefinition {
  if (!loader.table || !cols.some((c) => c.name === 'id')) return loader;
  const extras = extraFields(loader, cols);
  if (!extras.length) return loader;
  const byCode = new Map(extras.map((e) => [e.code, e]));
  const table = loader.table;
  /* One lookup per distinct value per batch, not one per row. */
  const linkCache = new Map<string, string | null | 'many'>();
  const wrapped: LoaderDefinition = {
    ...loader,
    fields: [...loader.fields, ...extras.map(({ column: _c, colType: _t, ...f }) => f)],
    sample: loader.sample ? [...loader.sample, ...extras.map(() => '')] : undefined,
    async validate(ctx, row: MappedRow, prep) {
      const r: ResolvedRow & { __extras?: Record<string, any> } = await loader.validate(ctx, row, prep);
      const set: Record<string, any> = {};
      for (const [code, f] of byCode) {
        const raw = String(row.cells?.[code] ?? '').trim();
        if (!raw) continue;
        const link = (f as any).link as TableColumn['link'];
        if (link) {
          const k = `${ctx.batchId}|${link.table}|${link.by}|${raw.toLowerCase()}`;
          let id = linkCache.get(k);
          if (id === undefined) {
            const r = await ctx.c.query(`SELECT id::text AS id FROM ${link.table} WHERE lower(btrim(${link.by}::text)) = lower($1) LIMIT 2`, [raw]);
            id = r.rows.length === 1 ? r.rows[0].id : r.rows.length > 1 ? 'many' : null;
            if (linkCache.size > 50000) linkCache.clear();
            linkCache.set(k, id ?? null);
          }
          if (id === null) throw new BadRequestException(`${f.label}: "${raw}" is not in ${link.table.replace(/^[a-z]+\./, '').replace(/_/g, ' ')}. Load that file first, or correct the value.`);
          if (id === 'many') throw new BadRequestException(`${f.label}: "${raw}" matches more than one record, so it cannot say which one is meant.`);
          set[f.column] = id;
          continue;
        }
        set[f.column] = coerce(f, raw, (ctx.options as any)?.dateFormat);
      }
      if (Object.keys(set).length) r.__extras = set;
      return r;
    },
    async apply(ctx, rows, prep, existing) {
      const outcomes: ApplyOutcome[] = await loader.apply(ctx, rows, prep, existing);
      const byLine = new Map(rows.map((r) => [r.line, r as ResolvedRow & { __extras?: Record<string, any> }]));
      for (const o of outcomes) {
        const set = byLine.get(o.line)?.__extras;
        if (!set || !o.id || (o.action !== 'insert' && o.action !== 'update')) continue;
        const cols2 = Object.keys(set);
        /* Build 50: what these columns held before, so an undo puts them back
           on a record the load only updated (an inserted record is removed
           whole). And a value the database refuses (a status outside its list,
           say) is reported on the row rather than taking the chunk down. */
        if (o.action === 'update') {
          const before = (await ctx.c.query(`SELECT ${cols2.map((c) => `"${c}"`).join(', ')} FROM ${table} WHERE id = $1`, [o.id])).rows[0];
          if (before && !ctx.preview) ctx.record(table, o.id, 'update', before);
        }
        await ctx.c.query('SAVEPOINT lg_extras');
        try {
          await ctx.c.query(`UPDATE ${table} SET ${cols2.map((c, i) => `"${c}" = $${i + 2}`).join(', ')} WHERE id = $1`, [o.id, ...cols2.map((c) => set[c])]);
          await ctx.c.query('RELEASE SAVEPOINT lg_extras');
        } catch (e: any) {
          await ctx.c.query('ROLLBACK TO SAVEPOINT lg_extras');
          o.note = [o.note, `The record loaded, but its other columns were not written: ${String(e?.message || e).slice(0, 200)}`].filter(Boolean).join(' ');
        }
      }
      return outcomes;
    },
  };
  return wrapped;
}

/* =============================================================================
 * EXPORT WHAT IS ALREADY THERE (build 50, Changes v13)
 *
 * Every step offers "Export current ...": the records already in the register,
 * in the step's own file layout, so the export is the template filled in. A
 * council checks what is loaded, corrects it in Excel and loads it back, and a
 * re-load updates each record on its natural key rather than adding it twice.
 *
 * Each column of the file is found in the table by its name: the field's own
 * code, the loader's key column for the natural key, the column a link field
 * fills (shown as the linked record's code or number) and the extra columns by
 * the column they carry. A column the register has nothing for is left blank.
 * ===========================================================================*/
export function exportColumns(loader: LoaderDefinition, cols: TableColumn[]): Array<{ label: string; sql: string | null }> {
  const byName = new Map(cols.map((c) => [c.name, c]));
  const used = new Set<string>();
  const linkSql = (c: TableColumn) => c.link ? `(SELECT l.${c.link.by}::text FROM ${c.link.table} l WHERE l.id = t."${c.name}")` : null;
  const out: Array<{ label: string; sql: string | null }> = [];
  for (const f of loader.fields) {
    let col: TableColumn | undefined;
    if (f.code.startsWith(EXTRA_PREFIX)) col = byName.get(f.code.slice(EXTRA_PREFIX.length));
    else {
      const sc = snake(f.code);
      const cands = [sc, snake(f.label), ...(f.aliases ?? []).map(snake)];
      if (loader.naturalKey?.field === f.code && loader.keyColumn) cands.unshift(loader.keyColumn);
      const base = sc.replace(/_(code|name|number|ref|reference|legacy_ref)$/, '');
      cands.push(`${base}_id`, `${sc}_id`);
      for (const k of cands) { const c = byName.get(k); if (c && !used.has(c.name)) { col = c; break; } }
      if (!col) col = cols.find((c) => !used.has(c.name) && sc.length > 3 && c.name.endsWith('_' + sc));
    }
    if (!col) { out.push({ label: f.label, sql: null }); continue; }
    used.add(col.name);
    if (col.type === 'uuid') { out.push({ label: f.label, sql: linkSql(col) }); continue; }
    if (col.type === 'date') { out.push({ label: f.label, sql: `to_char(t."${col.name}", 'DD/MM/YYYY')` }); continue; }
    if (col.type === 'boolean') { out.push({ label: f.label, sql: `CASE WHEN t."${col.name}" THEN 'Y' WHEN NOT t."${col.name}" THEN 'N' END` }); continue; }
    if (/^(json|jsonb|bytea|ARRAY|tsvector|USER-DEFINED)/i.test(col.type)) { out.push({ label: f.label, sql: col.type.startsWith('json') ? `t."${col.name}"::text` : null }); continue; }
    out.push({ label: f.label, sql: `t."${col.name}"::text` });
  }
  return out;
}
