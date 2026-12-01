/* =============================================================================
 * ONE FIELD, ONE NAME.
 *
 * `SELECT v.*, v.hourly_rate AS "hourlyRate", …` is a convenient way to write a
 * query and it puts EVERY aliased column on the wire twice: once as the
 * database spells it and once as the API spells it. The venue list was carrying
 * thirty-one fields twice per row, which is bigger than it needs to be and,
 * worse, ambiguous: a client looking at `hourly_rate` and `hourlyRate` on the
 * same object has no way to know which one the product considers true, and the
 * answer turned out to be neither consistently — the camelCase one is overlaid
 * afterwards with the fee-module price, so the snake_case twin beside it is the
 * raw column and quietly WRONG.
 *
 * This drops the snake_case key only when its camelCase twin is present on the
 * same object. That is the narrow, safe rule:
 *
 *   · it never removes a column that has no alias, so nothing a query meant to
 *     return can disappear by writing `SELECT t.*`;
 *   · it never invents a key, so it cannot be the reason a client starts
 *     getting something new;
 *   · it only ever removes the one that was shadowed, which by construction
 *     carries the same value or a stale version of it.
 *
 * It is NOT applied to every query in the product. A route returning snake_case
 * keys with no camelCase twin is a different problem — a response shape nobody
 * ever mapped — and silently renaming those would change what a client reads
 * rather than removing a duplicate of what it already reads. Those are counted
 * and held by db/apishapetest.js, which names every one of them.
 *
 * AND IT IS APPLIED AT THE CONTROLLER, NOT INSIDE THE SERVICE, which the gate
 * taught rather than the design: applying it in the service broke the resident
 * venue view, because that code reads `v.application_fee` off the same row and
 * that particular column has no overlay, so reading the raw one was correct and
 * merely inconsistent. The duplication is a defect in the RESPONSE — it is where
 * a client has to choose between two names — so the response is where it is
 * removed, and service code that reads its own rows is left alone.
 * ===========================================================================*/

const camelOf = (k: string) => k.replace(/_([a-z0-9])/g, (_m, c: string) => String(c).toUpperCase());

/** Drop every `snake_case` key whose `camelCase` twin is on the same object. */
export function oneNamePerField<T>(row: T): T {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return row;
  const obj = row as Record<string, unknown>;
  for (const k of Object.keys(obj)) {
    if (!k.includes('_')) continue;
    const camel = camelOf(k);
    if (camel !== k && Object.prototype.hasOwnProperty.call(obj, camel)) delete obj[k];
  }
  return row;
}

/** The same, over a list. Mutates in place and hands the list back. */
export function oneNamePerFieldAll<T>(rows: T[]): T[] {
  for (const r of rows) oneNamePerField(r);
  return rows;
}
