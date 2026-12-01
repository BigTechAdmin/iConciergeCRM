import React, { useEffect } from 'react';
import { confirmBrand } from './brandSync';

/* =============================================================================
 * The web build's Bootstrap: nothing at all, on purpose.
 *
 * Metro resolves this in place of `Bootstrap.tsx` for
 * `expo export --platform web`, which is the artefact every council serves
 * today. The PWA resolves its API address from the page it was served by
 * (apiBase.ts), so it has no baked address that can go stale, nothing to look up
 * at start-up and no named-failure screen to render — a web resident who cannot
 * reach the API is already told so by the connectivity strip and by the screen
 * that was loading.
 *
 * Keeping the native version out of this bundle is deliberate: the exported PWA
 * should not carry a start-up round trip, a cache and a failure screen for a
 * problem only a store binary has.
 * ========================================================================== */

export function Bootstrap({ children }: { children: React.ReactNode }) {
  // The council's colour, confirmed with its own server once the app is up.
  useEffect(() => { confirmBrand(); }, []);
  return <>{children}</>;
}
