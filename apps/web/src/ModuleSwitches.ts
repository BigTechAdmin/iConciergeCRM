import { useEffect, useState } from 'react';
import { api } from './api';
import { moduleSwitchKeyOf } from './Modules';

/* =============================================================================
 * WHICH MODULES THIS COUNCIL RUNS, for the parts of the staff app that draw a
 * menu.
 *
 * One request per browser session, shared by everything that asks. The left
 * menu, the Home tab strip and the global search all need the same answer, they
 * render in different components with no common parent that would naturally own
 * it, and three copies of the same request on every sign-in is the sort of thing
 * nobody notices until a council with a slow link does.
 *
 * ---------------------------------------------------------------------------
 * IT STARTS BY SAYING YES.
 *
 * Until the answer arrives — and if it never arrives — every module is on. The
 * other default is worse in both directions: an officer would watch their menu
 * appear item by item on every sign-in, and a council whose API hiccuped on this
 * one request would be shown a product with nothing in it and would call that
 * an outage. Hiding is presentation; the switch is enforced on the server, so
 * being optimistic here costs a menu entry that answers 403 and says why, not
 * access to anything.
 * ===========================================================================*/

let enabled: Record<string, boolean> | null = null;
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function fetchOnce(): Promise<void> {
  if (!inflight) {
    inflight = api.enabledModules()
      .then((r) => { enabled = r.staff || {}; })
      .catch(() => { enabled = {}; })   // everything on; see the note above
      .finally(() => { inflight = null; listeners.forEach((f) => f()); });
  }
  return inflight;
}

/** Ask again, and tell everything drawing a menu. Called after the switches are
 *  saved, so an administrator sees their own change immediately rather than
 *  being told to sign in again. */
export function refreshEnabledModules(): Promise<void> {
  enabled = null; inflight = null;
  return fetchOnce();
}

/** Is a module from Modules.ts offered in this council. Absent means on. */
export function moduleIsOn(moduleKey: string): boolean {
  const k = moduleSwitchKeyOf(moduleKey);
  if (!k || !enabled) return true;
  return enabled[k] !== false;
}

/**
 * `modOn(moduleKey)` for a component that draws a menu, re-rendering once the
 * answer lands.
 */
export function useEnabledModules(): (moduleKey: string) => boolean {
  const [, bump] = useState(0);
  useEffect(() => {
    const f = () => bump((n) => n + 1);
    listeners.add(f);
    void fetchOnce();
    return () => { listeners.delete(f); };
  }, []);
  return moduleIsOn;
}

/** The same question keyed on a permission like `venue.view`, for the lists that
 *  carry a permission rather than a module key. */
export function permModuleIsOn(perm: string): boolean {
  const k = String(perm || '').split('.')[0];
  if (!k || !enabled) return true;
  return enabled[k] !== false;
}
