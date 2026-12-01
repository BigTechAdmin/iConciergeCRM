import React from 'react';
import { AppState, Linking, Platform } from 'react-native';
import { portal } from '../api/portal';
import { useAuth } from '../auth/AuthContext';
import { Ionicons } from '../components/icons';
import type { ResidentNavItem, ResidentNavTarget } from '../api/types';
import type { AppStackParamList } from './types';

/* =============================================================================
 * THE COUNCIL'S OWN MENU, APPLIED TO THIS APP.
 *
 * WHAT WAS WRONG. The labels, the sub-lines, the order and the three home-screen
 * section headings were compiled into the bundle — a fixed MENU array in
 * components/AppHeader.tsx and a fixed set of tiles in screens/HomeScreen.tsx.
 * A council that wanted "Concierge" called "Book an appointment", or wanted one
 * of its own published forms on the home screen rather than two taps down inside
 * Council Forms, needed a NEW BUILD OF THIS APP. On the web PWA that is an
 * export and a repackage. In an App Store build it is a resubmission and a
 * review, which is weeks, for a word.
 *
 * So the wording and the arrangement now come from /api/portal/nav, which serves
 * what a council composed on the staff Navigation screen. This file is the one
 * place that reads it, and it holds three rules worth stating.
 *
 * ---- 1. A DESTINATION IS NEVER TAKEN FROM THE SERVER ----------------------
 *
 * RootNavigator.tsx explains at length why a screen name arriving from outside
 * the app is checked against an allow-list rather than trusted: a crafted
 * `?lgerpPush=` could once put a signed-in resident on a staff screen. A menu
 * typed by staff into a database is outside the app.
 *
 * So MODULE_DESTINATIONS below is this build's own registry, a resident module
 * key maps to a route and an icon HERE, and a 'module' entry from the server
 * carries nothing but the key. A key this build does not know is skipped. That
 * is also what makes an older installed app safe: when the server learns a new
 * module, an app that has never heard of it draws nothing rather than a dead
 * entry.
 *
 * ---- 2. WHAT THE SERVER MAY CHANGE, AND WHAT IT MAY NOT -------------------
 *
 * MAY: the label, the line underneath, which home-screen section it sits in,
 * the order within that section, and whether a council's OWN extra entry
 * appears on the home screen.
 *
 * MAY NOT: whether a built-in module is reachable (that is `modules` on
 * app-config, enforced server-side at every endpoint), or where a built-in
 * module shows (that is `placement`, one answer in one place). A menu is
 * presentation and must never open a door that a switch closed.
 *
 * ---- 3. IT FAILS TO THE APP'S OWN LAYOUT ----------------------------------
 *
 * Every accessor here takes the app's built-in value and returns it unchanged
 * unless a council has said otherwise. A failed request, a council that has
 * never opened the Navigation screen, an old API that has no /nav route at all:
 * all three produce exactly the app as shipped. There is no state in which a
 * resident gets a half-composed menu.
 * ===========================================================================*/

/** What the app can draw, keyed by resident module key. The destination and the
 *  icon live here because only code can supply them; everything else about an
 *  entry can come from the council.
 *
 *  Kept in step with HomeScreen.tsx's tiles and AppHeader.tsx's MENU by
 *  db/residentmoduletest.js, which asserts the three agree with the server's
 *  module catalogue. */
export const MODULE_DESTINATIONS: Record<string, keyof AppStackParamList> = {
  notifications: 'Notifications',
  councillor_requests: 'CouncillorRequests',
  service_requests: 'ServiceRequests',
  council_forms: 'FormsList',
  consultations: 'Consultations',
  permits: 'Permits',
  parking_permits: 'ParkingPermits',
  infringements: 'MyInfringements',
  animals: 'MyAnimals',
  orders: 'MyOrders',
  health: 'MyPremises',
  pools: 'MyPool',
  fire_safety: 'MyFireSafety',
  invoices: 'MyInvoices',
  council_services: 'CouncilServices',
  development_applications: 'DevelopmentApplications',
  appointments: 'Appointments',
  venue_bookings: 'VenueBookings',
  waste_bookings: 'WasteBookings',
  waste_noticeboard: 'WasteNoticeboard',
  rates: 'PayRates',
  properties: 'Properties',
  account: 'Account',
};

/** What a council may say about a built-in module. Nothing here can make a
 *  module reachable or unreachable — see rule 2 above. */
export interface ModuleOverride {
  label?: string;
  sub?: string;
  section?: string;
  order?: number;
}

/** A council's own addition: a published form, or a web link. */
export interface NavExtra {
  id: string;
  label: string;
  sub: string;
  section: string | null;
  order: number;
  icon: keyof typeof Ionicons.glyphMap;
  target: ResidentNavTarget;
}

interface ResidentNavState {
  /** What the council has said about this built-in module, or null. */
  moduleOverride: (key: string) => ModuleOverride | null;
  /** The council's own entries for a place. Ordered. */
  extras: (place: 'home' | 'menu') => NavExtra[];
  /** Re-read the menu now. */
  refresh: () => void;
}

const EMPTY: ResidentNavState = {
  moduleOverride: () => null,
  extras: () => [],
  refresh: () => {},
};

const Ctx = React.createContext<ResidentNavState>(EMPTY);

/* An icon name arrives as a string typed by an administrator. An unknown glyph
   name renders as a blank square in React Native Vector Icons rather than
   throwing, which is worse than a wrong icon: a tile with no picture on it
   reads as a half-loaded screen. So it is checked against THIS build's glyph
   map and falls back to something neutral. */
const FALLBACK_ICON: keyof typeof Ionicons.glyphMap = 'ellipse-outline';
function safeIcon(name: string | null, fallback: keyof typeof Ionicons.glyphMap = FALLBACK_ICON): keyof typeof Ionicons.glyphMap {
  const n = String(name || '').trim();
  if (n && Object.prototype.hasOwnProperty.call(Ionicons.glyphMap, n)) return n as keyof typeof Ionicons.glyphMap;
  return fallback;
}

/* How often the menu is re-read at the most. The app asks on launch and every
   time it comes back to the foreground, and a resident with the app on their
   home screen foregrounds it many times a day — this is not a screen where a
   second request matters, but a request per tab-switch is noise in a council's
   logs for no benefit. A council's change lands within a minute of the next
   time the resident looks at the app, which is what "without repackaging" has
   to mean in practice. */
const MIN_INTERVAL_MS = 60_000;

export function ResidentNavProvider({ children }: { children: React.ReactNode }) {
  const { token } = useAuth();
  const [items, setItems] = React.useState<ResidentNavItem[]>([]);
  const lastAt = React.useRef(0);
  const signedIn = !!token;

  const load = React.useCallback(async (force: boolean) => {
    if (!signedIn) return;
    const now = Date.now();
    if (!force && now - lastAt.current < MIN_INTERVAL_MS) return;
    lastAt.current = now;
    try {
      const r = await portal.nav();
      setItems(Array.isArray(r?.items) ? r.items : []);
    } catch {
      /* The app's own layout stands. Deliberately NOT cleared: a council's
         composition that loaded a minute ago is better than falling back to the
         shipped wording the moment a request fails in a tunnel, which would
         make the menu appear to change by itself. */
    }
  }, [signedIn]);

  // On sign-in, and on sign-out forget the lot: a menu is council-wide rather
  // than personal, but the next person on a shared device should start from the
  // app as shipped until the server answers, not from a stale composition.
  React.useEffect(() => {
    if (signedIn) { lastAt.current = 0; load(true); }
    else { setItems([]); lastAt.current = 0; }
  }, [signedIn, load]);

  /* AND WHEN THE APP COMES BACK. This is the half that makes the feature real.
     The module switches were read once at launch and never again, and a resident
     who has added the app to their home screen does not cold-start it — they
     foreground it. So an administrator's change reached nobody until the resident
     happened to reinstall or sign in again, which is indistinguishable from the
     change not working. AppState's 'active' is the browser's visibilitychange on
     the web build and the real thing on a phone. */
  React.useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') load(false); });
    return () => { try { sub.remove(); } catch { /* older RN returns void */ } };
  }, [load]);

  const value = React.useMemo<ResidentNavState>(() => {
    const overrides = new Map<string, ModuleOverride>();
    const all: NavExtra[] = [];
    const onHome = new Set<string>();
    for (const it of items) {
      const t = it?.target;
      if (!t || !it.label) continue;
      if (t.kind === 'module') {
        /* Only for a module this build can actually reach. A key the server
           knows and this app does not is a council on a newer server than their
           app, and a label with no screen behind it is worse than the shipped
           wording. */
        if (!MODULE_DESTINATIONS[t.key]) continue;
        const o: ModuleOverride = { label: it.label };
        if (it.sub) o.sub = it.sub;
        if (it.section) o.section = it.section;
        if (typeof it.order === 'number') o.order = it.order;
        // Last one wins, and the server orders by sort_order then label, so
        // "last" is stable rather than whatever the planner felt like.
        overrides.set(t.key, o);
        continue;
      }
      const extra: NavExtra = {
        id: it.id,
        label: it.label,
        sub: it.sub || '',
        section: it.section || null,
        order: typeof it.order === 'number' ? it.order : 100,
        icon: safeIcon(it.icon, t.kind === 'url' ? 'open-outline' : 'document-text-outline'),
        target: t,
      };
      all.push(extra);
      if (it.home === true) onHome.add(extra.id);
    }
    const byOrder = (a: NavExtra, b: NavExtra) => (a.order - b.order) || a.label.localeCompare(b.label);
    all.sort(byOrder);
    const homeExtras = all.filter((e) => onHome.has(e.id));
    return {
      moduleOverride: (key: string) => overrides.get(key) || null,
      // Every entry is in the menu; the home screen is the subset somebody
      // ticked. An entry in neither place cannot be reached at all, which looks
      // exactly like the council's change not working, so there is no such
      // state: "not shown" is the Active tick, and it says so.
      extras: (place: 'home' | 'menu') => (place === 'home' ? homeExtras : all),
      refresh: () => { load(true); },
    };
  }, [items, load]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useResidentNav(): ResidentNavState {
  return React.useContext(Ctx);
}

/**
 * Open a council's own entry.
 *
 * A FORM goes to the dynamic renderer, which asks the server for the published
 * definition by key — the same screen Council Forms opens, so a form placed on
 * the home screen and the same form opened from the list are one screen and
 * cannot drift.
 *
 * A WEB LINK OPENS BESIDE THE APP, NEVER INSTEAD OF IT. The product owner's
 * report was a resident tapping a map link and being taken out of the system
 * "with no way to get back", and a council menu full of links to their own
 * website is exactly how that happens at scale. On the web build the PWA
 * navigating itself away is the whole bug, so it is `window.open` with
 * noopener; on a phone it is the system browser, which keeps the app in the task
 * switcher. The scheme was checked server-side and is checked again here,
 * because this is the line that would execute it.
 */
export function openNavExtra(
  navigate: (screen: string, params?: any) => void,
  extra: NavExtra,
): void {
  const t = extra.target;
  if (t.kind === 'form') {
    navigate('DynamicScreen', { key: t.key, title: extra.label });
    return;
  }
  if (t.kind !== 'url') return;
  const url = String(t.url || '').trim();
  if (!/^https?:\/\//i.test(url)) return;
  try {
    if (Platform.OS === 'web') {
      const w = (globalThis as any)?.window;
      if (w && typeof w.open === 'function') { w.open(url, '_blank', 'noopener,noreferrer'); return; }
    }
    void Linking.openURL(url);
  } catch {
    /* A link that will not open is not worth a crash on a menu tap. */
  }
}
