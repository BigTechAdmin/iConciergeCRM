import { BadRequestException } from '@nestjs/common';
import type { LoaderContext, LookupIndex, MappedRow } from './loader.types';
import { lookupIndex } from './loaders';

/* =============================================================================
 * loaders.shared.ts — the four helpers every register loader turned out to need.
 *
 * They were written three times before this file existed: once in
 * loaders.council-registers.ts and once each in the first two of the module
 * loader files below it. Three copies of "is this one of the values this column
 * takes" is three chances for one of them to word the refusal differently, and
 * the refusal IS the product on a migration screen: an operator reading
 * "invalid value" goes and asks somebody, and an operator reading "the values
 * it takes are lawn, monumental, niche_wall" fixes the column.
 * ===========================================================================*/

/** A fixed set of values, as a lookup index, so the value-mapping screen can
 *  offer them and the resolver can accept them from the same object. */
export const fixedIndex = (values: readonly string[], source: string): LookupIndex =>
  lookupIndex(values.map((v) => ({ id: v, code: v, label: v })), source);

/**
 * One of a fixed set, or a refusal that NAMES THE SET.
 *
 * `fallback` is for a column a council's extract legitimately does not have:
 * a plot type, a charge frequency, a contract state. Without one the column is
 * required, and the message says so with the list beside it.
 */
export function oneOf(raw: string, allowed: readonly string[], label: string, fallback?: string): string {
  const v = String(raw ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!v) {
    if (fallback !== undefined) return fallback;
    throw new BadRequestException(`${label} is required. The values it takes are: ${allowed.join(', ')}.`);
  }
  const hit = allowed.find((a) => a === v);
  if (!hit) {
    throw new BadRequestException(
      `"${raw}" is not one of the values ${label} takes. The list is: ${allowed.join(', ')}.`);
  }
  return hit;
}

/**
 * A code the council supplied, kept as they wrote it bar whitespace and case,
 * or minted from the name.
 *
 * Every file in a family points at this, so it has to be stable and it has to
 * be THEIRS. A minted code is a last resort and is derived from the name
 * deterministically, so the same name in two files mints the same code and the
 * second file finds the first one's row rather than making another.
 */
export function codeOrMint(given: string, name: string, what: string): string {
  const supplied = String(given ?? '').trim().toUpperCase().replace(/\s+/g, '_');
  if (supplied) return supplied.slice(0, 40);
  const minted = String(name ?? '').trim().toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
  if (!minted) throw new BadRequestException(`A ${what} needs either a code or a name to make one from`);
  return minted;
}

/**
 * Resolve one row of a register this file depends on, by a code or a number the
 * council supplied, caching the answer for the rest of the chunk.
 *
 * THE MESSAGE IS THE POINT. A miss here is the single hardest kind of migration
 * bug to diagnose from the wrong message: "load X first" when X is loaded and
 * the code is simply spelled differently. So the refusal quotes the value as it
 * appeared in the file, names the register it was looked for in, and names the
 * step that loads it.
 */
export async function resolveRef(
  ctx: LoaderContext, cache: Map<string, string>,
  sql: string, raw: string,
  what: string, loadFirst: string,
): Promise<string> {
  const key = String(raw ?? '').trim().toLowerCase();
  if (!key) throw new BadRequestException(`${what} is required`);
  const hit = cache.get(key);
  if (hit) return hit;
  const r = (await ctx.c.query(sql, [key])).rows[0];
  if (!r) {
    throw new BadRequestException(
      `Nothing in the ${what} register carries "${raw}". Load ${loadFirst} before this file, `
      + 'or correct the column: a value that is simply spelled differently reads exactly like a register that was never loaded.');
  }
  cache.set(key, r.id as string);
  return r.id as string;
}

/** The same, for a reference a row may legitimately not carry. */
export async function optionalRef(
  ctx: LoaderContext, cache: Map<string, string>,
  sql: string, raw: string,
  what: string, loadFirst: string,
): Promise<string | null> {
  if (!String(raw ?? '').trim()) return null;
  return resolveRef(ctx, cache, sql, raw, what, loadFirst);
}

/* =============================================================================
 * ONE SQL TRAP WORTH WRITING DOWN, because it cost an afternoon and the symptom
 * points nowhere near the cause.
 *
 *     INSERT INTO property.water_tariff (..., excess_rate, ...)
 *     VALUES (..., COALESCE($6, 0), ...)
 *
 * fails with `invalid input syntax for type integer: "2.65"`, on a column that
 * is `numeric`. Postgres infers an untyped parameter's type from its context,
 * and the context here is `COALESCE($6, 0)` — where `0` is an INTEGER literal.
 * So $6 is an integer parameter, the driver sends "2.65", and the server
 * refuses it. The column type never enters into it.
 *
 * The error arrives as a CHUNK failure with no row errors against it, which
 * reads exactly like a database fault rather than a type the loader chose, and
 * the money that triggers it is usually the one value in the file with cents.
 *
 * So: any `COALESCE($n, <numeric literal>)` in a loader casts the parameter —
 * `COALESCE($6::numeric, 0)`. `COALESCE($n, column)` is safe, because the
 * column supplies the type.
 * ===========================================================================*/

/** A Y/N cell, with an explicit default for the blank a council's extract has. */
export const boolCell = (ctx: LoaderContext, row: MappedRow, field: string, dflt = false): boolean => {
  const raw = ctx.cell(row, field);
  if (raw === '') return dflt;
  return /^(y|yes|true|t|1)$/i.test(raw);
};
