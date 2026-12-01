import { useEffect, useRef, useState } from 'react';
import { MapConfig, api } from './api';
import { brandHex, cssVars, cssPx } from './ui';
import './styles/screens/batch1.css';

/**
 * MapView renders a location and (optionally) lets the user click to set it.
 * Provider is driven by council config: free OpenStreetMap/Leaflet by default,
 * Google Maps when a Google API key is configured. Both libraries load from a
 * CDN at runtime, so there is no build-time dependency and no key is required
 * to see a working map.
 */
declare global { interface Window { L?: any; google?: any; } }

/**
 * WHY THIS LOADER REJECTS, AND WHY THAT MATTERS MORE THAN IT SOUNDS.
 *
 * The install is offline by design — Setup.bat needs no internet — but the map
 * is not: OpenStreetMap tiles and this library both come off the network. That
 * is a documented trade-off and not the defect.
 *
 * The defect was that a council whose firewall blocks unpkg.com got NO SIGNAL.
 * `onload` was the only handler, so a blocked or failed load left this promise
 * pending for ever, `await ensureLeaflet()` never returned, and the map div
 * stayed a blank white rectangle under the words "Location (-30.5122,
 * 151.6655)". Nothing in the console an officer would look at, nothing on the
 * screen, no note — on the asset drawer, the waste run plan and the venues map
 * alike. What a council reports is "the maps are broken", and the true cause —
 * one hostname their proxy does not allow — is invisible from the screen.
 *
 * The Google branch below already did this correctly: it has an `onerror`, it
 * rejects with a sentence an administrator can act on, and the caller shows it.
 * So the fix is to make the free branch behave like the paid one rather than to
 * invent anything: fail, say so, and let the caller put a sentence where the
 * empty box was.
 *
 * The TIMEOUT is here for the same reason and catches the worse case. A proxy
 * that blackholes a request rather than resetting it produces neither `onload`
 * nor `onerror`, and without a bound this promise would hang exactly as before.
 *
 * The rejection is CACHED (leafletFailed), so a screen that re-renders does not
 * queue another 20-second wait and another <script> tag on every keystroke.
 */
const LEAFLET_LOAD_TIMEOUT_MS = 20_000;
/* THE MAP LIBRARY IS PART OF THE APP (build 26, staff testing 16 November: "I
 * don't even know what's happening here", on a computer that WAS online). The
 * library used to come from unpkg.com, and the staff web server's own security
 * policy allows scripts from this app and nowhere else (script-src 'self', see
 * apps/web/serve.cjs), so the browser refused it on every machine, online or
 * not. It now ships inside the build under /vendor/leaflet (Leaflet 1.9.4, BSD
 * licence, LICENSE.txt beside it), the same way the Inter font does, and the
 * policy stays as strict as it was. Only the street tiles still come from the
 * internet; when they cannot be fetched the screens draw a plain plan. */
export const LEAFLET_UNREACHABLE =
  'The street map could not be loaded. The streets come from OpenStreetMap over the internet, ' +
  'so a council computer with no internet access, or a proxy that does not allow tile.openstreetmap.org, ' +
  'will not show them. Everything else on this screen is unaffected.';
const LEAFLET_BASE = '/vendor/leaflet/';
/** Points the default marker at the images shipped beside the library. */
function withImages(L: any) { try { L.Icon.Default.imagePath = LEAFLET_BASE + 'images/'; } catch { /* older build */ } return L; }

/** Calls `onFailed` once when the street tiles clearly cannot be fetched: several
 *  tiles have failed and not one has loaded. The markers are still drawn, but on a
 *  grey square nobody can read, so the screens swap to their plain plan. */
export function watchTiles(layer: any, onFailed: () => void) {
  let loaded = 0, failed = 0, told = false;
  layer.on('tileload', () => { loaded++; });
  layer.on('tileerror', () => { failed++; if (!told && loaded === 0 && failed >= 4) { told = true; onFailed(); } });
}

let leafletPromise: Promise<any> | null = null;
let leafletFailed = false;
/* Build 46 (Changes for Claude version 11): the map tiles. OpenStreetMap's own servers now
   refuse the old a/b/c subdomains and any request that does not say which site it comes from,
   and they are a volunteer service with a fair-use policy. Tiles come from the address the
   council sets in GIS Integration (its own tile server or a commercial provider), and from
   tile.openstreetmap.org, without subdomains, until it sets one. */
const DEFAULT_TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
let tileTemplate = DEFAULT_TILES;
let tileAttribution = '© OpenStreetMap contributors';
let tilePromise: Promise<void> | null = null;
let tileProvider: 'google' | 'osm' = 'osm';
let tileReason: string | null = null;
/** Which tiles the maps draw, and why not Google when Google was chosen. */
export const mapTiles = () => ({ provider: tileProvider, reason: tileReason });
/** A link that opens a point in the council's chosen map (build 53). */
export const mapLink = (lat: number | string, lng: number | string) => tileProvider === 'google'
  ? `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`
  : `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=17/${lat}/${lng}`;
/** Learn the chosen map early, so links drawn before any map are right. */
export const loadMapChoice = () => loadTileTemplate();
/** The tile address every Leaflet map in the staff app uses. */
export const osmTileUrl = () => tileTemplate;
export const osmAttribution = () => tileAttribution;
function loadTileTemplate(): Promise<void> {
  if (!tilePromise) {
    tilePromise = Promise.race([
      Promise.all([api.config().catch(() => null), api.mapTilesInfo().catch(() => null)]).then(([c, g]: any[]) => {
        /* Build 53: with Google Maps chosen, every map draws Google's tiles, through the
           council's server; otherwise the council's own tile server, or OpenStreetMap. */
        if (g?.provider === 'google' && g.tileUrl) { tileTemplate = api.apiBase() + g.tileUrl; tileAttribution = g.attribution || 'Map data © Google'; tileProvider = 'google'; return; }
        tileReason = g?.reason || null;
        const t = String(c?.maps?.tileUrl || '').trim();
        if (/^https:\/\/[^\s]+\{z\}[^\s]*\{x\}[^\s]*\{y\}/.test(t)) { tileTemplate = t; tileAttribution = String(c?.maps?.tileAttribution || '').trim() || tileAttribution; }
      }),
      new Promise<void>((r) => setTimeout(r, 6000)),
    ]);
  }
  return tilePromise;
}

/* Build 46: the library and the council's tile address arrive together, so the
   first map drawn already uses the configured tiles. */
export function ensureLeaflet(): Promise<any> {
  if (window.L) return loadTileTemplate().then(() => window.L);
  if (leafletFailed) return Promise.reject(new Error(LEAFLET_UNREACHABLE));
  if (leafletPromise) return leafletPromise;
  leafletPromise = new Promise((resolve, reject) => {
    // Failure is recorded once, for every caller, so the next map on the screen
    // shows the message immediately instead of waiting out its own timeout.
    const failed = () => { leafletFailed = true; leafletPromise = null; reject(new Error(LEAFLET_UNREACHABLE)); };
    const timer = setTimeout(failed, LEAFLET_LOAD_TIMEOUT_MS);
    if (!document.getElementById('leaflet-css')) {
      const css = document.createElement('link');
      css.id = 'leaflet-css';
      css.rel = 'stylesheet'; css.href = LEAFLET_BASE + 'leaflet.css';
      document.head.appendChild(css);
    }
    const s = document.createElement('script');
    s.id = 'leaflet-js';
    s.src = LEAFLET_BASE + 'leaflet.js';
    s.onload = () => {
      clearTimeout(timer);
      // A 200 that is not the library (a captive portal or a proxy error page
      // served with a 200) loads happily and defines nothing. Treat it as the
      // failure it is rather than handing the caller `undefined` to crash on.
      if (window.L) resolve(loadTileTemplate().then(() => withImages(window.L), () => withImages(window.L))); else failed();
    };
    s.onerror = () => { clearTimeout(timer); failed(); };
    document.head.appendChild(s);
  });
  return leafletPromise;
}

// Google calls window.gm_authFailure asynchronously when the MAP fails to
// authorise (e.g. Maps JavaScript API not enabled) — even after the script has
// loaded. Components (MapView) subscribe so they can fall back to OpenStreetMap
// instead of showing Google's error box.
const authFailListeners = new Set<() => void>();
export function onGoogleAuthFail(fn: () => void) { authFailListeners.add(fn); return () => { authFailListeners.delete(fn); }; }

const googlePromises: Record<string, Promise<any> | undefined> = {};
/** The origins Google's own guide lists for the Maps JavaScript API, for a policy someone has to edit. */
export const GOOGLE_SCRIPT_ORIGINS = "'unsafe-eval' https://maps.googleapis.com https://*.googleapis.com https://*.gstatic.com https://*.google.com https://*.ggpht.com https://*.googleusercontent.com blob:";
/** Why the page's policy blocked Google: an older web server, or a second policy in front of it. */
export async function googleBlockReason(violated: string): Promise<string> {
  let serve = ''; let header = '';
  try {
    const r = await fetch(window.location.origin + '/', { cache: 'no-store', credentials: 'same-origin' });
    serve = r.headers.get('x-lgerp-serve') || '';
    header = r.headers.get('content-security-policy') || '';
  } catch { /* the explanation below still holds */ }
  if (!serve || Number(serve) < 46) {
    return 'The page is served by an older copy of the staff web server (serve.cjs), whose policy does not allow Google; replacing the app build alone does not change it. '
      + 'Install this build\u2019s deploy\\release.sh on the server once and deploy again (from build 46 the web server travels with the build), or copy apps/web/serve.cjs to the server and restart the staff service. '
      + 'Locally, close the website window, start it again with Start.bat, and reload.';
  }
  const policies = header.split(/,(?=\s*(?:default-src|script-src|img-src|connect-src|frame-ancestors|base-uri|object-src|style-src))/i);
  const blocking = policies.find((p) => /script-src/i.test(p) && !/maps\.googleapis\.com/i.test(p)) || violated;
  return 'The staff web server allows Google, but a second security policy is added in front of it, usually by the web proxy (for example an nginx "add_header Content-Security-Policy" line). '
    + `Remove that line, or add these to its script-src: ${GOOGLE_SCRIPT_ORIGINS}. The policy that blocked it: ${String(blocking).slice(0, 300)}`;
}

export function ensureGoogle(key: string): Promise<any> {
  if (window.google?.maps) return Promise.resolve(window.google);
  const existing = googlePromises[key];
  if (existing) return existing;
  googlePromises[key] = new Promise((resolve, reject) => {
    // Google reports key/billing/referrer problems by calling this global (and
    // logging the precise reason — e.g. InvalidKeyMapError, ApiNotActivatedMapError,
    // RefererNotAllowedMapError — to the browser console).
    (window as any).gm_authFailure = () => {
      authFailListeners.forEach((fn) => { try { fn(); } catch { /* ignore */ } });
      reject(new Error(`Google rejected the API key. Open the browser console (F12) for the exact reason. Common causes: the key is wrong, this website (${window.location.origin}) isn’t on the key’s allowed websites, billing isn’t enabled, or the required APIs aren’t turned on.`));
    };
    const s = document.createElement('script');
    // Classic loader (no loading=async): when onload fires the full API — including
    // google.maps.Map and the google.maps.places namespace — is populated. (The
    // async loader defers modules and only exposes importLibrary, which is what
    // broke Places before.)
    s.src = `https://maps.googleapis.com/maps/api/js?key=${key}&libraries=places&v=weekly`;
    s.async = true;
    s.onload = () => (window.google?.maps ? resolve(window.google) : reject(new Error('Google Maps loaded but didn’t initialise — see the browser console (F12).')));
    /* Build 40 (Changes for Claude version 10): say WHICH of the two it was. A page security
       policy that blocks the script fires this event first; a network or firewall failure
       does not. */
    let blockedBy: string | null = null;
    let policy = '';
    const onViolation = (e: any) => {
      if (/google|gstatic/i.test(String(e?.blockedURI || ''))) {
        // The key is part of the address; it is never repeated on the screen.
        blockedBy = `${e.violatedDirective || 'script-src'} ${String(e.blockedURI).replace(/([?&]key=)[^&]+/, '$1…')}`;
        policy = String(e.originalPolicy || '');
      }
    };
    document.addEventListener('securitypolicyviolation', onViolation);
    s.onerror = () => {
      document.removeEventListener('securitypolicyviolation', onViolation);
      if (!blockedBy) {
        reject(new Error(`Couldn’t reach Google Maps: the browser could not download https://maps.googleapis.com/maps/api/js from this computer. Open that address in a new tab; if it does not open, a firewall, proxy or browser extension is blocking Google, and IT need to allow maps.googleapis.com and maps.gstatic.com.`));
        return;
      }
      /* Build 46 (Changes for Claude version 11): "still not working". The page's policy is
         set by whatever served the page, not by this build: the staff web server (serve.cjs)
         or something in front of it. Ask the server which, and say what to change. */
      googleBlockReason(policy).then((why) => reject(new Error(`Couldn’t reach Google Maps: this page’s security policy blocked it (${blockedBy}). ${why}`)));
    };
    s.addEventListener('load', () => document.removeEventListener('securitypolicyviolation', onViolation));
    document.head.appendChild(s);
  });
  return googlePromises[key]!;
}

/**
 * Return the Places library in a way that works no matter how the Maps script
 * loaded: prefer the modern importLibrary('places') when it exists, otherwise
 * fall back to the classic google.maps.places namespace (populated by
 * libraries=places). Polls briefly in case the module is still settling.
 */
export async function getPlacesLib(g: any): Promise<any> {
  if (typeof g?.maps?.importLibrary === 'function') {
    try { const lib = await g.maps.importLibrary('places'); if (lib?.AutocompleteSuggestion) return lib; } catch { /* fall through */ }
  }
  for (let i = 0; i < 30; i++) {
    if (g?.maps?.places?.AutocompleteSuggestion) return g.maps.places;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('“Places API (New)” isn’t available on this key. In Google Cloud enable “Places API (New)” (it’s separate from the old “Places API”), then reload.');
}

export function MapView({ config, lat, lng, onPick, height = 240 }: {
  config: MapConfig; lat?: number | null; lng?: number | null; onPick?: (lat: number, lng: number) => void; height?: number;
}) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<any>(null);
  const marker = useRef<any>(null);
  const [usingGoogle, setUsingGoogle] = useState(config.provider === 'google' && !!config.googleApiKey);
  const [note, setNote] = useState<string | null>(null);
  const [googleFailed, setGoogleFailed] = useState(false);
  // Distinct from `note`: `note` explains a DOWNGRADE (Google failed, you are
  // looking at OpenStreetMap) and sits under a working map. `mapFailed` means
  // there is no map at all, and the box has to say so instead of being empty.
  const [mapFailed, setMapFailed] = useState(false);
  const wantGoogle = config.provider === 'google' && !!config.googleApiKey && !googleFailed;
  const center = { lat: lat ?? config.defaultCenter.lat, lng: lng ?? config.defaultCenter.lng };

  // If Google asynchronously reports an auth failure (e.g. Maps JavaScript API
  // not enabled on the key), drop to OpenStreetMap instead of Google's error box.
  useEffect(() => onGoogleAuthFail(() => {
    setGoogleFailed(true);
    setNote('The map couldn’t load from Google — usually the “Maps JavaScript API” isn’t enabled on the key (address search uses a different API). Showing OpenStreetMap instead.');
  }), []);

  useEffect(() => {
    let cancelled = false;
    const initGoogle = (g: any) => {
      map.current = new g.maps.Map(el.current, { center, zoom: config.defaultZoom, mapTypeControl: false, streetViewControl: false });
      if (lat != null && lng != null) marker.current = new g.maps.Marker({ position: center, map: map.current });
      if (onPick) map.current.addListener('click', (e: any) => {
        const p = { lat: e.latLng.lat(), lng: e.latLng.lng() };
        if (!marker.current) marker.current = new g.maps.Marker({ map: map.current });
        marker.current.setPosition(p); onPick(p.lat, p.lng);
      });
    };
    const initLeaflet = (L: any) => {
      map.current = L.map(el.current).setView([center.lat, center.lng], config.defaultZoom);
      L.tileLayer(osmTileUrl(), { attribution: osmAttribution(), maxZoom: 19 }).addTo(map.current);
      if (lat != null && lng != null) marker.current = L.circleMarker([lat, lng], { radius: 9, color: brandHex(), fillColor: brandHex(), fillOpacity: .9 }).addTo(map.current);
      if (onPick) map.current.on('click', (e: any) => {
        const p = e.latlng;
        if (!marker.current) marker.current = L.circleMarker([p.lat, p.lng], { radius: 9, color: brandHex(), fillColor: brandHex(), fillOpacity: .9 }).addTo(map.current);
        else marker.current.setLatLng([p.lat, p.lng]);
        onPick(p.lat, p.lng);
      });
      setTimeout(() => map.current?.invalidateSize(), 100);
    };
    (async () => {
      // Fresh container each (re)init — Google maps don't self-remove, so on a
      // fallback we must clear their DOM before Leaflet takes over the div.
      if (el.current) el.current.innerHTML = '';
      map.current = null; marker.current = null;
      if (wantGoogle) {
        try {
          const g = await ensureGoogle(config.googleApiKey);
          if (cancelled || !el.current) return;
          initGoogle(g); setUsingGoogle(true); return;
        } catch (e: any) {
          setUsingGoogle(false);
          setNote('Google Maps could not load (check the key’s enabled APIs + allowed referrers). Showing OpenStreetMap.');
        }
      }
      try {
        const L = await ensureLeaflet();
        if (cancelled || !el.current) return;
        initLeaflet(L);
        setMapFailed(false);
      } catch (e: any) {
        // Say it on the screen. An empty bordered rectangle where a map should
        // be is the single most confusing thing this component can render: it
        // looks like data that has not arrived, not like a network the council
        // controls, so nobody goes and looks at the proxy.
        if (cancelled) return;
        setMapFailed(true);
        setNote(e?.message || LEAFLET_UNREACHABLE);
      }
    })();
    // DELIBERATE: tearing down a map on unmount. There is nobody left to tell.
    return () => { cancelled = true; if (map.current?.remove) { try { map.current.remove(); } catch {} } map.current = null; marker.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantGoogle, config.googleApiKey, googleFailed]);

  // reflect external lat/lng changes onto the marker
  useEffect(() => {
    if (!map.current || lat == null || lng == null) return;
    if (usingGoogle && window.google) {
      if (!marker.current) marker.current = new window.google.maps.Marker({ map: map.current });
      marker.current.setPosition({ lat, lng }); map.current.setCenter({ lat, lng });
    } else if (window.L) {
      if (!marker.current) marker.current = window.L.circleMarker([lat, lng], { radius: 9, color: brandHex(), fillColor: brandHex(), fillOpacity: .9 }).addTo(map.current);
      else marker.current.setLatLng([lat, lng]);
      map.current.setView([lat, lng]);
    }
  }, [lat, lng, usingGoogle]);

  return (
    <div>
      {/* The div is kept mounted either way — Leaflet needs the same element to
          exist when a later render succeeds — and the message is laid OVER it,
          so the empty rectangle is never what an officer is left looking at. */}
      <div className="lg-w-full lg-map-view__box-relative lg-map-view__div-i1" style={cssVars({ '--lg-map-view-i1-height': cssPx(height) })}>
        <div ref={el} className="lg-w-full lg-map-view__box-h-bordered" />
        {mapFailed && (
          <div className="lg-flex lg-items-center lg-justify-center lg-p-4 lg-text-center lg-fs-sm lg-text-muted lg-map-view__box-absolute-bg-grey-50-7">{LEAFLET_UNREACHABLE}</div>
        )}
      </div>
      {note && !mapFailed && <div className="lg-fs-xs lg-mt-1 lg-map-view__box-orange-700-5">{note}</div>}
    </div>
  );
}
