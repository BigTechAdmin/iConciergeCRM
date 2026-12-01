import { API_URL, COUNCIL_NAME, extra, setApiUrl } from '../config';
import { storeGet, storeSet } from '../util/storage';

/* =============================================================================
 * THE ADDRESS IN THE BINARY — the app's half.
 *
 * `apps/mobile/councils/resolve.cjs` and NATIVE-RELEASE.md set out the problem
 * and the three defences. The short version: a native app has no page host to
 * work its API address out from, so the address is a build constant, and a
 * council changing their domain would otherwise break every resident's app
 * until a new binary cleared store review.
 *
 *   1. WHAT IS BAKED IS A NAME, NOT AN ADDRESS. Enforced by the manifest
 *      validator, and it is the defence that covers the common case: moving
 *      hosts, providers or data centres becomes a CNAME.
 *   2. A BOOTSTRAP DOCUMENT. `extra.configUrl` names a small JSON file on the
 *      council's most durable name — normally their main website, deliberately
 *      NOT the ERP host — that this file re-reads the CURRENT address from. It
 *      is for the day the ERP host itself is the thing that changed.
 *   3. A NAMED FAILURE, NEVER A SPINNER. If nothing answers, the app says which
 *      council it is, which address it tried and who to ring — see Bootstrap.tsx.
 *
 * This file is (2), and it is written so that (2) failing costs nothing. It is
 * an OPTIMISTIC LOOKUP with a short deadline over a value the app already has:
 *
 *   * no `configUrl` in the build          → the baked address, immediately;
 *   * the document does not answer         → the last one that worked, then the
 *                                            baked address;
 *   * the document answers something odd   → ignored, and it is logged nowhere
 *                                            the resident has to read;
 *   * the whole thing throws               → the baked address.
 *
 * There is no arrangement of failures in which this blocks start-up.
 *
 * WHY THE ANSWER IS CACHED. The bootstrap document exists for the day the ERP
 * host moved. If the council's website is also down that morning, an app that
 * only ever consulted the document would fall back to the address that is now
 * wrong. The last address that actually answered is a better guess than the one
 * compiled in a year ago, so it is kept and tried first among the fallbacks.
 *
 * WHAT IT WILL NOT DO. It will not follow a bootstrap document to a plain http
 * address on a store build. That document is fetched over the network; if it
 * could downgrade the app to http, an attacker who could rewrite it could read
 * every resident's session. https in, https out — the only exception is a
 * development build whose baked address is already http, where there is nothing
 * to downgrade.
 * ========================================================================== */

/** Where the resolved address is remembered between launches. */
const CACHE_KEY = 'lgerp.api.resolved';

/** The bootstrap document. Deliberately the SAME shape `serve.cjs` injects into
 *  the PWA as `window.__LGERP__`, so there is one contract and not two. */
type BootstrapDocument = { apiUrl?: string; councilCode?: string };

export type BootstrapResult = {
  /** 'ready' — an address answered. 'unreachable' — none did. */
  phase: 'ready' | 'unreachable';
  /** The address in use (or the last one tried, when unreachable). */
  apiUrl: string;
  /** Where it came from, for the About screen and for a support call. */
  source: 'bootstrap' | 'remembered' | 'baked';
  /** Every address that was tried, in order, so a failure can name them. */
  tried: string[];
  councilName: string;
  support: { phone?: string; url?: string; email?: string };
};

/** Whatever the store build baked in, for the failure screen to quote. */
export function bakedSupport(): { phone?: string; url?: string; email?: string } {
  const s = extra?.support;
  return s && typeof s === 'object' ? s : {};
}

/** A fetch with a hard deadline that never rejects into a caller. */
async function fetchWithin(url: string, ms: number, init?: RequestInit): Promise<Response | null> {
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = setTimeout(() => { try { ctl?.abort(); } catch { /* nothing to do */ } }, ms);
  try {
    return await fetch(url, { ...(init || {}), signal: ctl?.signal as any });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Is this an address the app is allowed to move to?
 *
 * `baked` is the comparison, not a fixed rule: a store build's baked address is
 * https (the manifest validator refuses anything else), so a store build can
 * only ever be moved to another https address. A development build pointed at a
 * laptop is http and may be moved to http, because there is nothing there to
 * downgrade.
 */
export function isAcceptableApiUrl(candidate: string, baked: string): boolean {
  let u: URL, b: URL;
  try { u = new URL(candidate); } catch { return false; }
  try { b = new URL(baked); } catch { return false; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
  if (u.protocol === 'http:' && b.protocol === 'https:') return false;
  return !!u.hostname;
}

/** Ask the council's bootstrap document where the API is today. */
async function readBootstrapDocument(configUrl: string, baked: string, timeoutMs: number): Promise<string | null> {
  const res = await fetchWithin(configUrl, timeoutMs, { headers: { Accept: 'application/json' } });
  if (!res || !res.ok) return null;
  let doc: BootstrapDocument | null = null;
  try { doc = (await res.json()) as BootstrapDocument; } catch { return null; }
  const url = String(doc?.apiUrl || '').trim().replace(/\/+$/, '');
  if (!url || !isAcceptableApiUrl(url, baked)) return null;
  return url;
}

/**
 * Is anything actually there?
 *
 * `/health` is the right probe and not `/api/...`: it is a static answer with no
 * database and no data, it is open by design (securitytest.js names it), and it
 * is what the two static servers already ask for at start-up. A resident who is
 * simply offline lands here too, and gets the same named screen — which is the
 * correct answer for them as well, because "we cannot reach the council" is what
 * has happened either way.
 */
async function reachable(apiUrl: string, timeoutMs: number): Promise<boolean> {
  const res = await fetchWithin(`${apiUrl}/health`, timeoutMs);
  return !!res && res.ok;
}

/**
 * Work out where the API is, and prove something is there.
 *
 * Called once, from Bootstrap.tsx, before the navigator mounts. It resolves in
 * at most `documentTimeoutMs + probeTimeoutMs × candidates`, and every one of
 * those has a ceiling, so there is no arrangement of a slow network that leaves
 * a resident looking at a spinner for ever.
 */
export async function runBootstrap(opts: {
  documentTimeoutMs?: number; probeTimeoutMs?: number;
} = {}): Promise<BootstrapResult> {
  const documentTimeoutMs = opts.documentTimeoutMs ?? 4_000;
  const probeTimeoutMs = opts.probeTimeoutMs ?? 6_000;
  const baked = API_URL;
  const support = bakedSupport();
  const councilName = COUNCIL_NAME;

  const candidates: Array<{ url: string; source: BootstrapResult['source'] }> = [];
  const push = (url: string | null | undefined, source: BootstrapResult['source']) => {
    const v = String(url || '').trim().replace(/\/+$/, '');
    if (v && !candidates.some((c) => c.url === v)) candidates.push({ url: v, source });
  };

  // 1. What the council says TODAY. First, because it is the only one of the
  //    three that can be corrected without a store submission.
  const configUrl = String(extra?.configUrl || '').trim();
  if (configUrl) {
    try { push(await readBootstrapDocument(configUrl, baked, documentTimeoutMs), 'bootstrap'); } catch { /* optional by design */ }
  }
  // 2. The last address that actually worked — a better guess than a constant
  //    compiled a year ago, and the one that matters on the morning the
  //    council's website is down as well.
  try { push(await storeGet(CACHE_KEY), 'remembered'); } catch { /* storage is optional too */ }
  // 3. What was baked in. Always last, always present.
  push(baked, 'baked');

  const tried: string[] = [];
  for (const c of candidates) {
    tried.push(c.url);
    if (await reachable(c.url, probeTimeoutMs)) {
      setApiUrl(c.url);
      if (c.source !== 'baked') { try { await storeSet(CACHE_KEY, c.url); } catch { /* best effort */ } }
      return { phase: 'ready', apiUrl: c.url, source: c.source, tried, councilName, support };
    }
  }

  // Nothing answered. The app still points at the best candidate rather than
  // nothing at all, so that "Try again" has somewhere to try — and so that a
  // resident whose phone was simply in a lift is one tap from working.
  const best = candidates[0] || { url: baked, source: 'baked' as const };
  setApiUrl(best.url);
  return { phase: 'unreachable', apiUrl: best.url, source: best.source, tried, councilName, support };
}
