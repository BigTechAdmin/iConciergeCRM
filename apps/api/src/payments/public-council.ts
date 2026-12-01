/* =============================================================================
 * public-council.ts — which council code an UNAUTHENTICATED caller is allowed
 * to name.
 *
 * Two surfaces in this module take the council from the URL path instead of from
 * the `X-Council-Code` header: the bank posting a payment result, and the
 * payment frame on a council's website. Neither sends a header, and
 * `resolveCouncilCode` is right to fail closed rather than guess for them.
 *
 * Deriving the tenant from the Host header instead would be worse than either,
 * because the Host header is chosen by whoever is making the request.
 *
 * So the code comes from the path, and it is checked against the deployment's
 * own registry BEFORE it is used for anything. Without that check these
 * endpoints would hand an arbitrary string to the tenant resolver, and would
 * also tell whoever asked which council codes exist by the shape of their
 * failures.
 *
 * One copy, used by both, because two copies of a tenant check are two chances
 * for one of them to be the lenient one.
 * ===========================================================================*/

export function isRegisteredCouncil(code: string): boolean {
  const want = String(code || '').trim().toUpperCase();
  /* The same shape every council code in this product has. Checked before the
     registry so a code full of punctuation is refused on its face rather than
     string-compared against the registry's entries. */
  if (!want || want.length > 32 || !/^[A-Z0-9][A-Z0-9_-]*$/.test(want)) return false;
  const raw = process.env.TENANT_REGISTRY;
  /* No registry at all is a development or single-council install, where the
     default council is the only answer there is. */
  if (!raw) return want === String(process.env.DEFAULT_COUNCIL || '').trim().toUpperCase();
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return false;
    return arr.some((t: any) => String(t?.code || '').trim().toUpperCase() === want);
  } catch {
    return false;
  }
}
