/**
 * Connectivity — telling "you are offline" apart from "the server isn't answering".
 *
 * WHY THE DISTINCTION MATTERS AT ALL
 * ----------------------------------
 * A failed `fetch` says only "the request did not come back". It cannot say
 * whether the resident is on a train with no signal or whether the council's
 * API has not finished starting. Those need opposite words, and telling somebody
 * they are offline while they are staring at a working browser is the kind of
 * message that makes a working product feel broken. The staff web app already
 * makes exactly this distinction (see apps/web/src/api.ts); this is the resident
 * app's own version of it, not a copy — the two apps fail in different ways and
 * the staff one has an outbox and a `/health` probe that this one does not.
 *
 * WHAT WE TRUST
 * -------------
 * `navigator.onLine === true` is close to worthless: a captive-portal wifi, a
 * hotel network, a dead router all report "online". A definite `false`, though,
 * is trustworthy — the device knows it has no interface at all. So a `false` is
 * the ONLY thing treated as proof of being offline, and everything else falls
 * back to "we tried to reach the server and could not".
 *
 * WHY NO BACKGROUND POLLING
 * -------------------------
 * There is no timer here and nothing probes the API on a schedule. The app finds
 * out the server is unreachable the same moment the resident does — when a real
 * request fails — and finds out it is reachable again on the next request that
 * succeeds. A poll would burn a phone's battery and mobile data to keep a status
 * bar accurate that nobody is looking at. Quiet and non-blocking was the brief.
 *
 * This module is deliberately free of React, so `api/client.ts` can report a
 * failure without importing anything from the UI.
 */

/** The DOM globals, reached through `globalThis` so this file also type-checks
 *  and runs unchanged on iOS/Android, where there is no `window` at all. */
function dom(): any | null {
  try {
    const w = (globalThis as any)?.window;
    return w && typeof w.addEventListener === 'function' ? w : null;
  } catch {
    return null;
  }
}

type Listener = () => void;
const listeners = new Set<Listener>();
function emit() {
  listeners.forEach((fn) => {
    try { fn(); } catch { /* one bad subscriber must not stop the rest */ }
  });
}

/**
 * Is the device definitely offline?
 *
 * Only a definite `false` from the platform counts. On native there is no
 * `navigator.onLine` (and no NetInfo — adding a dependency for a status bar is
 * not a trade worth making), so this answers `false` and the app relies on the
 * server-unreachable signal instead.
 */
export function isOffline(): boolean {
  try {
    const nav = (globalThis as any)?.navigator;
    return !!nav && nav.onLine === false;
  } catch {
    return false;
  }
}

/** Set when a request fails at the transport level; cleared by any success. */
let serverUnreachable = false;

/**
 * Called by `api/client.ts` on every request outcome.
 *
 * `ok: false` means the fetch itself threw — no response at all. An HTTP error
 * (a 404, a 500, a rejected form) is NOT a connectivity problem: the server
 * answered, so it is reachable, and showing a connectivity bar because somebody
 * mistyped a rates number would be actively misleading.
 */
export function noteApiResult(ok: boolean) {
  if (serverUnreachable === !ok) return;
  serverUnreachable = !ok;
  emit();
}

/** Subscribe to any change in connectivity. Returns an unsubscribe function. */
export function subscribeConnectivity(fn: Listener): () => void {
  listeners.add(fn);

  // Attach the browser listeners once, lazily, and only where they exist.
  ensureDomListeners();
  return () => { listeners.delete(fn); };
}

let domAttached = false;
function ensureDomListeners() {
  if (domAttached) return;
  const w = dom();
  if (!w) return;
  domAttached = true;
  w.addEventListener('online', () => {
    // Coming back online does not prove the council's server is up, but it does
    // make the previous "unreachable" verdict stale evidence. Clear it and let
    // the next real request decide — otherwise a resident who walks back into
    // signal keeps seeing a warning about a server that is perfectly fine.
    serverUnreachable = false;
    emit();
  });
  w.addEventListener('offline', emit);
}

export type Connectivity = {
  /** The device has no connection at all. */
  offline: boolean;
  /** There is a connection, but the council's server did not answer. */
  serverUnreachable: boolean;
};

export function connectivity(): Connectivity {
  const offline = isOffline();
  // Never report both. Offline is the more fundamental explanation and the one
  // the resident can act on; "the server isn't answering" while a phone is in a
  // tunnel is technically true and completely unhelpful.
  return { offline, serverUnreachable: !offline && serverUnreachable };
}
