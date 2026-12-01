import Constants from 'expo-constants';
import { resolveApiUrl, resolveCouncil, resolveBrandColour, resolveCouncilName, resolveLogoUrl } from './apiBase';
import { DEFAULT_BRAND } from './brand';

/**
 * Runtime configuration, sourced from app.config.ts `extra` (which in turn reads
 * the LGERP_API_URL / LGERP_COUNCIL environment variables). Change where the app
 * points WITHOUT touching code — set the env vars when you start Expo, e.g.
 *
 *   LGERP_API_URL=http://192.168.1.10:3000 LGERP_COUNCIL=DEMO npx expo start
 *
 * The brand travels the same way and for the same reason — see apiBase.ts. On
 * the web build (which is what every council actually runs) the static server
 * wins; the values below are what a NATIVE build has, where there is no static
 * server to inject anything.
 */
type Extra = {
  apiUrl?: string; councilCode?: string; brandColour?: string; councilName?: string;
  /** STORE BUILDS ONLY. A small JSON document on the council's most durable
   *  name — normally their main website — that the app re-reads its CURRENT api
   *  address from. It is what lets a council move the API without a new binary
   *  clearing store review. Absent on the web build, which has a page host to
   *  resolve from and no baked address that can go stale. */
  configUrl?: string;
  /** STORE BUILDS ONLY. Who to ring when the address IS stale. */
  support?: { phone?: string; url?: string; email?: string };
};

export const extra: Extra =
  (Constants.expoConfig?.extra as Extra) ||
  // Fallback for older manifests / bare workflow.
  ((Constants as any).manifest?.extra as Extra) ||
  {};

// Resolved at RUN time, not build time — see apiBase.ts. The value baked in by
// app.config.ts is the last resort, because on the web build it is the one we
// know to be wrong: it names `localhost`, and on a resident's phone `localhost`
// is the phone.
export const API_URL: string = resolveApiUrl(extra.apiUrl || 'http://localhost:3000');
export const COUNCIL_CODE: string = resolveCouncil(extra.councilCode || 'DEMO');

/**
 * The address the app is ACTUALLY talking to, which on a native build is not
 * necessarily the one baked into the binary.
 *
 * `API_URL` above is fixed when this module is first evaluated, and on the web
 * build that is right: the page host is already the answer and it cannot change
 * under the app. A NATIVE build has no page host, so its address is a build
 * constant — and a build constant is exactly the trap apiBase.ts was written to
 * escape, because a council changing their domain would otherwise break every
 * resident's app until a new binary cleared store review.
 *
 * `startup/bootstrap` re-reads the current address from the council's own
 * bootstrap document at launch and calls `setApiUrl` with it. Everything that
 * talks to the API goes through `apiBase()` rather than `API_URL` so that it
 * follows. Nothing else changes: with no bootstrap document, or none that
 * answers, this returns exactly what it always did.
 */
let apiOverride: string | null = null;

export function setApiUrl(url: string | null) {
  const v = String(url || '').trim().replace(/\/+$/, '');
  apiOverride = v || null;
}

export function apiBase(): string {
  return apiOverride || API_URL;
}

/**
 * The council's colour, before derivation. theme.ts turns it into the palette.
 *
 * Exported from here rather than read straight out of `window` in theme.ts so
 * that a native build — which has no window and no static server — still gets
 * whatever the vendor baked in, through exactly the same code path.
 */
export const BRAND_COLOUR: string = resolveBrandColour(extra.brandColour || DEFAULT_BRAND);

/**
 * The council's own name, or '' when nobody has configured one.
 *
 * Empty is a real answer and callers must handle it. The screens that used this
 * before had "Digital City Council" written into them — the DEMO council's name,
 * shipped to every resident of every council that installs this. A blank falls
 * back to "your council", which is true everywhere; another council's name is
 * true in exactly one place.
 */
export const COUNCIL_NAME: string = resolveCouncilName(extra.councilName || '');

/** Where their logo is served from, or null. See apiBase.resolveLogoUrl. */
export const LOGO_URL: string | null = resolveLogoUrl();
