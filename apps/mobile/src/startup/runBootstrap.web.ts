import { API_URL, COUNCIL_NAME } from '../config';

/* =============================================================================
 * The web build does not have this problem, so it does not pay for the answer.
 *
 * Metro resolves `bootstrap.web.ts` in place of `bootstrap.ts` for
 * `expo export --platform web`, which is what every council actually runs today.
 * The PWA has no baked address that can go stale: `apiBase.ts` resolves the API
 * at RUN time out of `window.__LGERP__` (written by the static server from its
 * own environment) or out of the page's own host. A council changing their
 * domain is already a non-event there — the page moves and the API address moves
 * with it — which is precisely the property a native binary cannot have and the
 * bootstrap document exists to reconstruct.
 *
 * So there is nothing to look up, nothing to cache and nothing to fall back to,
 * and this file exists to say that rather than to run a network round trip on
 * every load of the resident portal to reach the same conclusion. Keeping the
 * native version out of the web bundle is the point: `expo export --platform
 * web` must stay the artefact every council serves, and it should not carry code
 * for a problem it does not have.
 * ========================================================================== */

export type BootstrapResult = {
  phase: 'ready' | 'unreachable';
  apiUrl: string;
  source: 'bootstrap' | 'remembered' | 'baked';
  tried: string[];
  councilName: string;
  support: { phone?: string; url?: string; email?: string };
};

export function bakedSupport(): { phone?: string; url?: string; email?: string } { return {}; }

/** Always `ready`, immediately, with no network call. The web build's failure to
 *  reach the API is reported where it always has been: by the connectivity strip
 *  (OfflineBar) and by the screen that was trying to load something. */
export async function runBootstrap(): Promise<BootstrapResult> {
  return { phase: 'ready', apiUrl: API_URL, source: 'baked', tried: [API_URL], councilName: COUNCIL_NAME, support: {} };
}
