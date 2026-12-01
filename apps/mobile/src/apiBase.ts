/**
 * Where the API lives — resolved when the app RUNS, not when it was built.
 *
 * This file exists because of a defect that made the shipped resident app
 * unusable to every resident. `app.config.ts` bakes `LGERP_API_URL` into the
 * bundle at export time, defaulting to `http://localhost:3000`. On a phone,
 * `localhost` is the phone — so the app could only ever talk to an API running
 * on the same device, which for the resident PWA means the council's own PC.
 * Nobody could use it from anywhere else, and changing it meant re-running
 * `expo export`, which needs the Expo toolchain and an internet connection.
 *
 * The fix is to stop treating the address as a build constant. In order:
 *
 *   1. `window.__LGERP__.apiUrl`, served by the static server as a tiny
 *      `/lgerp-config.js` it writes from its own environment. This is the knob a
 *      council's IT turns — one environment variable, no rebuild, and it is what
 *      makes a reverse proxy or a real hostname possible.
 *   2. Otherwise, the page's own host with the API's port. The resident opened
 *      the app at `http://192.168.1.5:8081`, so the API is almost certainly at
 *      `http://192.168.1.5:3000` — which is exactly right on a council LAN and
 *      still right on the machine running both. Guessing the host the page came
 *      from is a far better default than naming a host that is only correct in
 *      one place.
 *   3. Otherwise the build-time value. That is the native path, where there is
 *      no page and no static server, and it is also the last resort on web.
 *
 * `apiPort` lets a council that has moved the API off 3000 say so without a
 * rebuild; `apiUrl` overrides the whole thing including the scheme, which is
 * what TLS behind a proxy needs.
 */

type RuntimeConfig = {
  apiUrl?: string;
  apiPort?: string | number;
  councilCode?: string;
  /** The ONE colour the council chose. Derived into nine tokens by brand.ts. */
  brandColour?: string;
  /** Their name, for the sign-in screen, the home screen and the About screen. */
  councilName?: string;
  /** A URL the static server serves their logo from, or absent for no logo. */
  logo?: string;
  /**
   * How a resident reaches this council: the phone number, the email address,
   * the street address and the opening hours, exactly as the council typed
   * them. Every key is optional, and an absent one means "this council has not
   * said" — a real answer, which the Contact screen has to draw as nothing at
   * all rather than as an empty row.
   */
  contact?: RuntimeContact;
};

/** The council's own contact details, as the static server injects them. */
export type RuntimeContact = {
  phone?: string;
  email?: string;
  address?: string;
  hours?: string;
  web?: string;
};

const trim = (u: string) => u.replace(/\/+$/, '');

function fromWindow(): RuntimeConfig | null {
  try {
    const w = (globalThis as any)?.window;
    return w && w.__LGERP__ ? (w.__LGERP__ as RuntimeConfig) : null;
  } catch { return null; }
}

/**
 * `buildTime` is what `app.config.ts` baked in. It wins on native (there is no
 * page to infer from) and loses on web to anything the server or the page can
 * tell us, because on web the baked value is the one we know to be wrong.
 */
export function resolveApiUrl(buildTime: string): string {
  const cfg = fromWindow();
  if (cfg?.apiUrl) return trim(String(cfg.apiUrl));

  try {
    const loc = (globalThis as any)?.window?.location;
    if (loc && loc.protocol && loc.hostname) {
      // A page served from file:// or about: has no useful host to borrow.
      if (loc.protocol === 'http:' || loc.protocol === 'https:') {
        if (cfg?.apiPort) return trim(`${loc.protocol}//${loc.hostname}:${cfg.apiPort}`);
        // No port on the page means it is on 80 or 443 — i.e. somebody has put a
        // reverse proxy in front, and behind a proxy the API is served from the
        // SAME origin rather than from a port of its own. Borrowing the whole
        // origin is right here; appending :3000 would break the one deployment
        // shape a council's IT is most likely to build.
        if (!loc.port) return trim(`${loc.protocol}//${loc.host}`);
        return trim(`${loc.protocol}//${loc.hostname}:3000`);
      }
    }
  } catch { /* not a browser — fall through */ }

  return trim(buildTime || 'http://localhost:3000');
}

/** The council code, overridable the same way and for the same reason. */
export function resolveCouncil(buildTime: string): string {
  return fromWindow()?.councilCode || buildTime || 'DEMO';
}

/* ---------------------------------------------------------------------------
 * THE BRAND — the same channel, and the same argument.
 *
 * A council buys this and wants their own colour and their own name on it. They
 * cannot have either by rebuilding, for exactly the reason above: they were sold
 * a prebuilt zip, and there is no Expo, no Metro and often no internet on the
 * machine it runs on. So the brand is resolved the way the API address is —
 * at RUN time, out of a channel that already exists.
 *
 * The ordering is the same three tiers, minus the middle one. There is nothing
 * about the page's own address that hints at a council's colour, so it goes:
 *
 *   1. `window.__LGERP__`, from the `/lgerp-config.js` the static server writes
 *      out of brand.json or its environment. This is the knob a council turns.
 *   2. The build-time value baked by app.config.ts, which is what a NATIVE build
 *      has (there is no static server in an .apk) and what a vendor would set to
 *      cut a per-council binary.
 *   3. Nothing, and the product's own teal is what shows.
 *
 * WHY THIS IS READ AT MODULE SCOPE AND WHY THAT IS SAFE. theme.ts calls this
 * while it is being evaluated, and 56 StyleSheet.create() calls read theme.ts's
 * output at THEIR module scope. That only works because serve.cjs injects
 * `<script src="/lgerp-config.js">` as the first tag in <head> — not deferred,
 * so it runs during parse — while the Expo bundle is a `<script defer>` at the
 * end of <body> and cannot run until parsing is finished. `window.__LGERP__` is
 * therefore populated before the first module of the bundle evaluates. It is the
 * same guarantee config.ts already depends on for API_URL, and it is what lets
 * 966 `colors.*` references follow the council with no refactor and no flash.
 * ------------------------------------------------------------------------- */

/** The council's chosen colour, or `buildTime` when they have not chosen one. */
export function resolveBrandColour(buildTime: string): string {
  // What the council's own server last said, when this device has asked it (see
  // startup/brandSync.web.ts). It outranks the copy the static server injected,
  // because that copy can be stale or missing: a static server that cannot
  // reach the API, one started for a different council code, or a host that
  // serves the built files without serve.cjs at all. Each of those left a
  // council changing its colour in the Brand screen and seeing no change here.
  const remembered = rememberedBrand(resolveCouncil('DEMO'));
  if (remembered && remembered.colour) return remembered.colour;
  const c = fromWindow()?.brandColour;
  return (typeof c === 'string' && c.trim()) ? c.trim() : buildTime;
}

/** The brand the council's API last gave this device, or null if it never has.
 *  `colour: null` is a real answer: the council has no colour of its own. */
export function rememberedBrand(council: string): { colour: string | null; name?: string; logo?: string } | null {
  try {
    const ls = (globalThis as any)?.localStorage;
    const raw = ls ? ls.getItem('lgerp.brand.' + council) : null;
    if (!raw) return null;
    const v = JSON.parse(raw);
    const colour = typeof v?.colour === 'string' && /^#[0-9a-f]{6}$/i.test(v.colour) ? v.colour : null;
    const out: { colour: string | null; name?: string; logo?: string } = { colour };
    // The name and the logo travel with the colour for the same reason: a host
    // that serves the built files without serve.cjs injects none of them.
    if (typeof v?.name === 'string' && v.name.trim()) out.name = v.name.trim();
    if (typeof v?.logo === 'string' && /^https?:\/\//i.test(v.logo.trim())) out.logo = v.logo.trim();
    return out;
  } catch { return null; }
}

/** The colour the static server put on the page, before anything remembered. */
export function injectedBrandColour(): string | null {
  const c = fromWindow()?.brandColour;
  return typeof c === 'string' && c.trim() ? c.trim() : null;
}

/** The council's name. Empty string when nobody has said — never a guess, and
 *  never another council's name. */
export function resolveCouncilName(buildTime: string): string {
  const r = rememberedBrand(resolveCouncil('DEMO'));
  if (r && r.name) return r.name;
  const n = fromWindow()?.councilName;
  return ((typeof n === 'string' && n.trim()) ? n.trim() : (buildTime || '')).trim();
}

/**
 * Where the council's logo is served from, or null.
 *
 * Returned exactly as the server gave it, which is now one of two shapes:
 *
 *   /pwa/logo.png       a file the council dropped beside the static server, and
 *                       served by the same server that served this page. It must
 *                       stay root-relative — making it absolute would mean
 *                       guessing an origin, and guessing wrong puts a broken
 *                       image on the resident's home screen.
 *   http://host:3000/api/brand/logo?v=3
 *                       one UPLOADED in the staff Brand screen. The API is a
 *                       different origin from this page in the shipped shape, so
 *                       serve.cjs has already made it absolute, using the API
 *                       address it resolves anyway.
 *
 * Either way the rule is the same, and it is why this function is three lines:
 * whichever server produced the value knows where the bytes are, and this one
 * does not.
 */
export function resolveLogoUrl(buildTime?: string): string | null {
  // An uploaded logo the council's API told this device about outranks the
  // injected one, exactly as the colour does (see resolveBrandColour).
  const r = rememberedBrand(resolveCouncil('DEMO'));
  if (r && r.logo) return r.logo;
  const l = fromWindow()?.logo;
  const v = (typeof l === 'string' && l.trim()) ? l.trim() : (buildTime || '').trim();
  return v || null;
}

/**
 * The council's contact details, from the same channel and for the same reason
 * as everything else here.
 *
 * A resident who cannot reach their council has no app at all, and seventeen
 * screens in this one end a sentence with "contact the council" while the app
 * itself held no phone number, no email address, no street address and no
 * opening hours anywhere. They are configuration, not code: they are on the
 * council's letterhead, they change when a service centre moves, and a council
 * has a zip rather than a toolchain — so they arrive at run time in
 * `/lgerp-config.js` beside the colour and the name, and a council edits them
 * in brand.json in Notepad.
 *
 * Returns only what the council has actually typed. Every field is optional and
 * an empty one is dropped rather than returned blank, because the caller's job
 * is to draw nothing where there is nothing — not a row reading "Phone" with an
 * empty space, and never the word "undefined".
 */
export function resolveCouncilContact(): RuntimeContact {
  const c = fromWindow()?.contact;
  if (!c || typeof c !== 'object') return {};
  const out: RuntimeContact = {};
  for (const k of ['phone', 'email', 'address', 'hours', 'web'] as const) {
    const v = (c as any)[k];
    if (typeof v === 'string' && v.trim()) out[k] = v.trim();
  }
  return out;
}
