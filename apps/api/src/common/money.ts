/* =============================================================================
 * money.ts: ONE ROUNDING RULE FOR MONEY (build 56, remediation plan FIN-03).
 *
 * Sixty-two copies of `round2` had grown across the API, in two different
 * forms. `Math.round(n * 100) / 100` rounds 1.005 to 1.00, because 1.005 is
 * stored in binary as 1.00499999999999989...; the copies that added
 * Number.EPSILON got 1.005 right but not 10.005 or 1234.565. Two officers
 * working the same figure through two modules could arrive a cent apart.
 *
 * The rule, stated once: amounts are rounded to the cent, HALF AWAY FROM ZERO
 * (1.005 -> 1.01, -1.005 -> -1.01, 2.675 -> 2.68), after first reading the
 * product to 15 significant digits so a binary representation error in the
 * last place is not mistaken for the figure. Money is stored as PostgreSQL
 * numeric; this is the rule for the arithmetic done on the way.
 * ===========================================================================*/
export function round2(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  const sign = n < 0 ? -1 : 1;
  const cents = Math.round(Number((Math.abs(n) * 100).toPrecision(15)));
  return (sign * cents) / 100 || 0;
}

/** Whole cents, for comparing amounts without floating error. */
export function toCents(v: unknown): number { return Math.round(round2(v) * 100); }

/** Two amounts equal to the cent. */
export function sameMoney(a: unknown, b: unknown): boolean { return toCents(a) === toCents(b); }

/** Add amounts to the cent, so a long column of figures does not drift. */
export function sumMoney(values: Iterable<unknown>): number {
  let c = 0; for (const v of values) c += toCents(v);
  return c / 100;
}
