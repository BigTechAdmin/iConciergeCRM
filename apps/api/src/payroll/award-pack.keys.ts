/* =============================================================================
 * BTC's public keys for award packs (WF-B1). See db/award-pack.js.
 *
 * Only PUBLIC keys are here. A pack that does not check against one of them is
 * refused. Retire a key by removing it in a release; add the new one first so
 * packs signed by either load during the changeover.
 * ========================================================================== */
export const AWARD_PACK_KEYS: Record<string, string> = {
  '2203c05c6467d72a': `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA6rrR89XnCMutLHRLCnV+/DMVOiuvkw5dWH+Ex7C3hhs=
-----END PUBLIC KEY-----`,
};
