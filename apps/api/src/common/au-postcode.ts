/* =============================================================================
 * Australian postcodes by state (CRM-08).
 *
 * Australia Post allocates postcodes in ranges per state and territory. A
 * postal address that says VIC with a 2xxx postcode is a typing mistake, and
 * a letter sent to it comes back. The ranges below are the published
 * allocation, including the PO box and large-volume-receiver ranges.
 * ===========================================================================*/
const RANGES: Record<string, Array<[number, number]>> = {
  NSW: [[1000, 1999], [2000, 2599], [2619, 2899], [2921, 2999]],
  ACT: [[200, 299], [2600, 2618], [2900, 2920]],
  VIC: [[3000, 3999], [8000, 8999]],
  QLD: [[4000, 4999], [9000, 9999]],
  SA: [[5000, 5799], [5800, 5999]],
  WA: [[6000, 6797], [6800, 6999]],
  TAS: [[7000, 7799], [7800, 7999]],
  NT: [[800, 899], [900, 999]],
};

/** Null when the postcode suits the state (or either is not given), else the
 *  sentence to show. */
export function postcodeProblem(state: any, postcode: any): string | null {
  const st = String(state ?? '').trim().toUpperCase();
  const pc = String(postcode ?? '').trim();
  if (!st || !pc || !RANGES[st]) return null;
  if (!/^\d{3,4}$/.test(pc)) return `A postcode is four digits. "${pc}" is not one.`;
  const n = Number(pc);
  if (RANGES[st].some(([a, b]) => n >= a && n <= b)) return null;
  return `${pc} is not a ${st} postcode. Check the state and the postcode.`;
}
