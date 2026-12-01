/* =============================================================================
 * The council's identity, resolved when the app RUNS.
 *
 * ---- WHY -------------------------------------------------------------------
 * A council receives a PREBUILT zip: no Node, no npm, no vite, and on a lot of
 * council networks no internet either. So every question of the form "what does
 * this council look like?" has to be answerable by editing a text file next to
 * the server and restarting it. This module is where those answers arrive.
 *
 * Four things are branded, and only four:
 *
 *   colour  ONE hex. brand.ts derives the other eight tokens from it and
 *           darkens it first if white text could not be read on it.
 *   name    What the staff see on the sign-in panel, in the left menu and in
 *           the browser tab. Unset, it is the product name.
 *   logo    A file the council drops beside the built site. Unset, the app
 *           draws exactly what it draws today.
 *   icon    The browser-tab icon, generated from the colour and the name.
 *
 * Everything else — the neutrals, the danger red, the success green, the
 * warning amber, every status tint — is FIXED, because those carry meaning and
 * they carry the WCAG measurements written out at the top of ui.ts and sold in
 * ACCESSIBILITY.md. A council that could recolour those could break the audit.
 *
 * ---- WHY THE VARIABLES ARE APPLIED HERE AND NOT IN THE CONFIG SCRIPT --------
 * The obvious place is `/lgerp-config.js`, which serve.cjs writes from its own
 * environment and injects as the first thing in <head>. It cannot be, because
 * the DERIVATION lives in brand.ts — TypeScript, in the bundle — and serve.cjs
 * is a dependency-free .cjs file with no build step and no way to import it.
 * The only ways to get the maths into that script are to duplicate ~120 lines
 * of colour arithmetic into serve.cjs (a fourth copy, drifting silently, when
 * the whole point of brand.ts's header is that copies are only safe when
 * something notices drift) or to add a second build output to package.json —
 * a build-graph change to the one script the release gate runs.
 *
 * Applying it here costs nothing, because THERE IS NOTHING TO FLASH. The page's
 * <body> is a single empty <div id="root">; nothing brand-coloured exists in
 * the document until React renders into it. `applyBranding()` is the first
 * statement in main.tsx, before `createRoot().render()`, so the variables are
 * on :root before the first brand-coloured pixel is ever laid out. And for the
 * window before the bundle executes — and for a browser with JavaScript off —
 * index.html declares the shipped teal on :root in its own <style>, so `var()`
 * always resolves to something correct rather than to nothing.
 * ===========================================================================*/
import { useEffect, useState, useSyncExternalStore } from 'react';
import { cssVars } from './ui';
import { deriveBrand, correctBrand, brandCssVars, DEFAULT_BRAND, type BrandTokens } from './brand';

/** The product's own name. The fallback for a council that has not set one. */
export const PRODUCT_NAME = 'iConciergeCRM';

type RuntimeConfig = {
  apiUrl?: string;
  apiPort?: string | number;
  councilCode?: string;
  /** The one colour, exactly as the council typed it. */
  brandColour?: string;
  /** The council's name, for the sign-in panel, the menu and the tab. */
  councilName?: string;
  /** A shorter form for the narrow left menu. Optional. */
  councilShortName?: string;
  /** A file name under the served site, e.g. "logo.png". Never a path. */
  logo?: string;
};

function config(): RuntimeConfig {
  try {
    const w = (globalThis as any)?.window;
    return w && w.__LGERP__ ? (w.__LGERP__ as RuntimeConfig) : {};
  } catch { return {}; }
}

const cfg = config();

/** The nine tokens, derived from the council's colour (or the shipped teal). */
export const BRAND_TOKENS: BrandTokens = deriveBrand(cfg.brandColour || DEFAULT_BRAND);

/**
 * What happened to the colour they asked for.
 *
 * Exposed rather than swallowed because a council that types an amber and gets
 * a darker amber is owed the sentence explaining why — the same reasoning as
 * `correctBrand`'s own note. Nothing here changes a colour silently.
 */
export const BRAND_CORRECTION = correctBrand(cfg.brandColour || DEFAULT_BRAND);

/* ---- Whose council this is, on ANY host ------------------------------------
 * The name and the logo used to arrive ONLY in /lgerp-config.js, which serve.cjs
 * writes. A council that hosts the built site some other way (IIS, nginx, a
 * reverse proxy in front of the API, a hosted copy such as a supplier's demo
 * site) has no serve.cjs, so the sign-in panel said "iConciergeCRM", the menu
 * had no logo and the tab had no council name, while the colour, which was
 * already confirmed with the API, was right. Half a council's identity is the
 * confusing state, so the name and the logo now follow the colour: the API is
 * asked once the app is up, the answer is remembered on this browser so the
 * next visit paints it first, and the screens that draw the name re-render.
 *
 * Applied KEY BY KEY with the same rule as brand-source.cjs, so a launcher host
 * and any other host can never disagree: the API's value wins when it has one,
 * otherwise the config's, otherwise the product's. "Council" is the endpoint's
 * placeholder for a council that has not named itself and is not a name. */
export type CouncilIdentityView = { name: string; shortName: string; logoUrl: string | null };

const IDENTITY_KEY = 'lgerp.identity.' + String(cfg.councilCode || '').toUpperCase();

function safeLogo(raw: string | null | undefined): string | null {
  const v = String(raw || '').trim();
  if (!v) return null;
  if (/^https?:\/\//i.test(v)) return v;
  if (v.startsWith('/') && !v.startsWith('//')) return v;
  if (/[\\/]/.test(v) || v.startsWith('.')) return null;
  return '/' + v;
}

type Remembered = { name?: string; shortName?: string; logoUrl?: string };
function remembered(): Remembered {
  try {
    const raw = (globalThis as any)?.localStorage?.getItem(IDENTITY_KEY);
    const v = raw ? JSON.parse(raw) : null;
    if (!v || typeof v !== 'object') return {};
    const out: Remembered = {};
    if (typeof v.name === 'string' && v.name.trim()) out.name = v.name.trim();
    if (typeof v.shortName === 'string' && v.shortName.trim()) out.shortName = v.shortName.trim();
    if (typeof v.logoUrl === 'string' && safeLogo(v.logoUrl)) out.logoUrl = v.logoUrl.trim();
    return out;
  } catch { return {}; }
}

function resolveIdentity(api: Remembered): CouncilIdentityView {
  const name = api.name || (cfg.councilName || '').trim() || PRODUCT_NAME;
  const shortName = api.shortName || (cfg.councilShortName || '').trim() || name;
  const logoUrl = safeLogo(api.logoUrl) || safeLogo(cfg.logo);
  return { name, shortName, logoUrl };
}

let identity: CouncilIdentityView = resolveIdentity(remembered());
const listeners = new Set<() => void>();

/** The council's name, or the product's. Never empty. Read at start; screens
 *  that draw it use `useCouncilIdentity()` so a later answer reaches them. */
export let COUNCIL_NAME = identity.name;
/** The short form for the 240px menu, falling back to the full name. */
export let COUNCIL_SHORT_NAME = identity.shortName;

export function councilIdentity(): CouncilIdentityView { return identity; }

/** The council's name, short name and logo, re-rendering when the API answers. */
export function useCouncilIdentity(): CouncilIdentityView {
  return useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; },
    () => identity,
    () => identity,
  );
}

/** Apply what GET /api/brand said about the name and logo. Exported for tests. */
/* THE LINE AT THE FOOT OF THE STAFF MENU (11 November, Changes for Claude v1:
   "Allow for copyrights at the bottom of lefthand menu"). The council sets it on
   Council Identity; until it does, the product's own line is shown. */
let MENU_COPYRIGHT: string | null = null;
/** "Powered by iConciergeCRM" under the copyright (Changes v3); shown unless the council turns it off. */
let MENU_POWERED_BY = true;
export function defaultMenuCopyright(year = new Date().getFullYear()): string {
  return `Copyright © ${year} Big Technology Consulting. All Rights Reserved.`;
}
/* THE YEAR IS ALWAYS THIS YEAR (Changes v3, 12 November). A council's own line
   can say {year} where the year goes; a line typed with a year in it ("© 2026
   ...") has that year kept current, so nobody has to edit it every January. */
export function currentYearCopyright(line: string, year = new Date().getFullYear()): string {
  if (line.includes('{year}')) return line.split('{year}').join(String(year));
  return line.replace(/(©|\(c\)|copyright)(\s*)(19|20)\d{2}\b/i, (_m, a: string, sp: string) => `${a}${sp}${year}`);
}
export function useMenuPoweredBy(): boolean {
  return useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; },
    () => MENU_POWERED_BY,
    () => MENU_POWERED_BY,
  );
}
export function useMenuCopyright(): string {
  const v = useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; },
    () => MENU_COPYRIGHT,
    () => MENU_COPYRIGHT,
  );
  return v ? currentYearCopyright(v) : defaultMenuCopyright();
}

export function applyServerIdentity(b: { councilName?: string | null; shortName?: string | null; logoUrl?: string | null; copyright?: string | null; poweredBy?: boolean | null } | null | undefined, apiBase = ''): void {
  if (!b) return;
  const pb = b.poweredBy !== false;
  if (pb !== MENU_POWERED_BY) { MENU_POWERED_BY = pb; for (const l of listeners) { try { l(); } catch { /* one screen must not stop the rest */ } } }
  const cr = typeof b.copyright === 'string' && b.copyright.trim() ? b.copyright.trim() : null;
  if (cr !== MENU_COPYRIGHT) { MENU_COPYRIGHT = cr; for (const l of listeners) { try { l(); } catch { /* one screen must not stop the rest */ } } }
  const name = typeof b.councilName === 'string' && b.councilName.trim() && b.councilName.trim() !== 'Council' ? b.councilName.trim() : '';
  const shortName = typeof b.shortName === 'string' ? b.shortName.trim() : '';
  // An uploaded logo is served by the API, a different origin from this page in
  // the shipped shape, so its path is made absolute against the API address.
  const rawLogo = typeof b.logoUrl === 'string' ? b.logoUrl.trim() : '';
  const logoUrl = rawLogo ? (/^https?:\/\//i.test(rawLogo) ? rawLogo : String(apiBase || '').replace(/\/+$/, '') + (rawLogo.startsWith('/') ? '' : '/') + rawLogo) : '';
  const api: Remembered = {};
  if (name) api.name = name;
  if (shortName) api.shortName = shortName;
  if (logoUrl && safeLogo(logoUrl)) api.logoUrl = logoUrl;
  try { (globalThis as any)?.localStorage?.setItem(IDENTITY_KEY, JSON.stringify(api)); } catch { /* private window: just this visit */ }
  const next = resolveIdentity(api);
  if (next.name === identity.name && next.shortName === identity.shortName && next.logoUrl === identity.logoUrl) return;
  identity = next;
  COUNCIL_NAME = next.name;
  COUNCIL_SHORT_NAME = next.shortName;
  LOGO_URL = next.logoUrl;
  try {
    if (typeof document !== 'undefined') {
      setLink('icon', faviconDataUri(deriveBrand(painted), next.name), 'image/svg+xml');
      if (next.logoUrl) { const probe = new Image(); probe.onload = () => setLink('icon', next.logoUrl!); probe.src = next.logoUrl; }
    }
  } catch { /* decoration */ }
  for (const l of listeners) { try { l(); } catch { /* one screen must not stop the rest */ } }
}

/**
 * The logo's URL, or null.
 *
 * TWO shapes arrive here now, because there are two places a logo can live:
 *
 *   "logo.png"    a file the council dropped beside the static server, which
 *                 serves it from the site root. The original mechanism, still
 *                 supported, and now the offline fallback.
 *
 *   "http://host:3000/api/brand/logo?v=3"
 *                 one UPLOADED in Administration → Council Identity → Brand. It
 *                 is served by the API, which in the shipped Start.bat shape is
 *                 a DIFFERENT ORIGIN from this page — so it has to be absolute,
 *                 and serve.cjs makes it so before it reaches the config.
 *
 * Everything else is refused. A bare name with a separator in it is a request to
 * fetch something else, and only http(s) is accepted for the absolute form so
 * that a `javascript:` or `data:` value could never reach an attribute this
 * module writes into the DOM. serve.cjs already refuses to advertise a logo file
 * it cannot find on disk; this second check is here because `vite dev` has no
 * serve.cjs in front of it.
 */
export let LOGO_URL: string | null = identity.logoUrl;

/** Up to two initials, for the generated tab icon. "LGERP" → "LG". */
function initials(name: string): string {
  const words = name.replace(/[^\p{L}\p{N} ]/gu, ' ').split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'LG';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

/**
 * The browser-tab icon, as a data: URI.
 *
 * The staff app shipped with NO `<link rel="icon">` at all, so every council's
 * tab showed the browser's blank-document glyph — and with a dozen LGERP tabs
 * open, which is a normal morning for a rates officer, none of them could be
 * told apart. A favicon is a FILE, so it cannot read a CSS variable; drawing it
 * from the tokens we have already derived is how it follows the council's
 * colour without the council having to produce an .ico.
 */
function faviconDataUri(tokens: BrandTokens, name: string): string {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">`
    + `<rect width="64" height="64" rx="13" fill="${tokens.brand}"/>`
    + `<text x="32" y="43" text-anchor="middle" font-family="Segoe UI,Helvetica,Arial,sans-serif"`
    + ` font-size="30" font-weight="700" fill="${tokens.brandOn}">${initials(name)}</text>`
    + `</svg>`;
  return 'data:image/svg+xml,' + encodeURIComponent(svg);
}

function setLink(rel: string, href: string, type?: string) {
  let el = document.head.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`);
  if (!el) { el = document.createElement('link'); el.rel = rel; document.head.appendChild(el); }
  if (type) el.type = type;
  el.href = href;
}

/**
 * Put the council on the page. Called once, before React renders.
 *
 * Writing the tokens as INLINE custom properties on <html> beats the :root rule
 * in index.html without depending on which of the two the browser saw first —
 * an element's own style attribute outranks any stylesheet rule of the same
 * property. So the defaults are a genuine floor rather than a race.
 */
/** Set the nine colour variables on the page. Every screen paints through them. */
function setBrandVars(tokens: BrandTokens) {
  const root = document.documentElement;
  for (const decl of brandCssVars(tokens).split(';')) {
    const i = decl.indexOf(':');
    if (i > 0) root.style.setProperty(decl.slice(0, i).trim(), decl.slice(i + 1).trim());
  }
}

let painted = BRAND_TOKENS.brand;

/**
 * Repaint the whole staff app in another colour, now, with no reload.
 *
 * Used twice. The Brand screen calls it the moment a colour is saved, so the
 * officer sees the change rather than being told to reload in half a minute.
 * And the app calls it after start with the API's own answer (see
 * confirmBrandWithServer below), because the colour the static server injected
 * can be stale or missing: a static server that cannot reach the API, one
 * started for another council code, or a host serving the built files on its
 * own. Each of those left a council changing its colour and seeing no change.
 * `null` means the council has no colour of its own: the injected one, or ours.
 */
export function repaintBrand(colour: string | null): void {
  try {
    const tokens = deriveBrand(colour || cfg.brandColour || DEFAULT_BRAND);
    if (tokens.brand === painted) return;
    painted = tokens.brand;
    setBrandVars(tokens);
    setLink('icon', faviconDataUri(tokens, COUNCIL_NAME), 'image/svg+xml');
    const meta = document.head.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (meta) meta.content = tokens.brand;
  } catch { /* decoration; never stops the app */ }
}

/** Ask the API for the council's colour and repaint if it differs. Never throws. */
export async function confirmBrandWithServer(
  read: () => Promise<{ set?: boolean; colour?: string; councilName?: string | null; shortName?: string | null; logoUrl?: string | null }>,
  apiBase = '',
): Promise<void> {
  try {
    const b = await read();
    if (b && typeof b.colour === 'string') repaintBrand(b.set ? b.colour : null);
    if (b && typeof b === 'object') applyServerIdentity(b, apiBase);
  } catch { /* the API is down or starting: keep the colour we have */ }
}

export function applyBranding(): void {
  try {
    setBrandVars(BRAND_TOKENS);

    // The tab: name first, because startTitleSync only appends the screen name
    // once a screen has painted and the sign-in page never has one.
    if (!document.title || document.title === PRODUCT_NAME || /^LGERP\b/.test(document.title)) {
      document.title = COUNCIL_NAME;
    }

    // The icon. A council logo is used as-is when there is one — it is a better
    // answer than initials — with the generated mark as the fallback for both
    // "no logo configured" and "the logo file did not load".
    setLink('icon', faviconDataUri(BRAND_TOKENS, COUNCIL_NAME), 'image/svg+xml');
    if (LOGO_URL) {
      const probe = new Image();
      probe.onload = () => setLink('icon', LOGO_URL!);
      probe.src = LOGO_URL;
    }

    // The browser/OS chrome tint. The DERIVED colour, not the requested one:
    // the platform draws its own white-on-this text over it, which is the exact
    // pair `correctBrand` exists to guarantee.
    let meta = document.head.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (!meta) { meta = document.createElement('meta'); meta.name = 'theme-color'; document.head.appendChild(meta); }
    meta.content = BRAND_TOKENS.brand;
  } catch { /* branding is decoration; it must never stop the app starting */ }
}

/* ---- The logo slot -------------------------------------------------------
 * There is no logo anywhere in the product today, and the honest reason a slot
 * is worth adding is that a council's staff should be able to tell at a glance
 * that this is THEIR system. The rule for it is small and strict: when a logo
 * is configured, draw it; when it is not, or when the file will not load, draw
 * exactly what is drawn today. A broken-image glyph on the sign-in screen would
 * be worse than the absence it replaced, so `onError` removes the element
 * rather than leaving the browser's placeholder on the page. */

/* THE COUNCIL'S LOGO IN PLACE OF ITS CODE, AT THE TOP OF THE MENU (11
   November, Changes for Claude v1: "Allow Council logo to be added to the
   lefthand menu at the top of the screen ... to replace the Council name code,
   Example: BTC's Logo instead of BTC"). With a logo uploaded on Council
   Identity, the logo is drawn and the short name is not; without one, or if
   the image cannot be loaded, the short name is drawn as before. */
export function SidebarCouncilMark({ fallback }: { fallback: string }) {
  const { logoUrl, name } = useCouncilIdentity();
  const { src, failed, onError } = useLogoSrc(logoUrl);
  const { tone, trimmed } = useLogoTone(src && !failed ? src : null);
  if (src && !failed) {
    /* ANY COUNCIL'S LOGO, DRAWN WELL (13 November). Councils upload whatever
       they have: a wide JPEG on a white box, a square crest, a transparent PNG
       in colour, or a white logo meant for a dark background. The logo now
       sits in a fixed slot the width of the menu, scaled to fit inside it
       (never cropped, never stretched) and centred. A logo in colour sits on
       a white plate, so a white JPEG box becomes part of the plate instead of
       a box floating on the menu; a light logo on a transparent background is
       drawn straight onto the menu colour, where it was designed to go. */
    return (
      <div className={`lg-sidebar-logo-slot ${tone === 'light' ? 'lg-sidebar-logo-slot--bare' : ''}`}>
        <img key={trimmed || src} src={trimmed || src} alt={name || fallback} title={name || fallback} className="lg-sidebar-logo" onError={trimmed ? undefined : onError} />
      </div>
    );
  }
  return <div className="lg-fs-xs lg-fw-700 lg-uppercase lg-nowrap lg-app__div-i32" translate="no" title={fallback}>{fallback}</div>;
}

/* Is the logo light (white on transparent, made for a dark background) or
   not? Read from the image's own pixels: fetched as a file so reading them
   does not depend on the server sending cross-origin headers for images. Any
   failure, or an opaque image, gives 'plate', which suits every other logo. */
function useLogoTone(src: string | null): { tone: 'light' | 'plate'; trimmed: string | null } {
  const [tone, setTone] = useState<'light' | 'plate'>('plate');
  /* CENTRED BY WHAT IS DRAWN, NOT BY THE FILE (14 November, Changes for
     Claude v4: "The logo is not centred across the header area"). Most logo
     files carry empty margin of their own, often more on one side than the
     other, so a file centred perfectly in the slot still drew its logo off to
     one side. The empty margin (transparent, or the plain colour of the
     file's own box) is trimmed off here, once, and the trimmed picture is the
     one centred. A file that cannot be read keeps its original. */
  const [trimmed, setTrimmed] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setTone('plate'); setTrimmed(null);
    if (!src || typeof createImageBitmap !== 'function') return;
    (async () => {
      try {
        const blob = await (await fetch(src)).blob();
        const bmp = await createImageBitmap(blob);
        const w = Math.max(1, Math.min(160, bmp.width)), h = Math.max(1, Math.round(bmp.height * (w / bmp.width)));
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        const ctx = c.getContext('2d'); if (!ctx) return;
        ctx.drawImage(bmp, 0, 0, w, h);
        const px = ctx.getImageData(0, 0, w, h).data;
        let seen = 0, clear = 0, lum = 0;
        for (let i = 0; i < px.length; i += 4) {
          if (px[i + 3] < 40) { clear++; continue; }
          seen++; lum += (0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]) / 255;
        }
        const total = seen + clear;
        if (live && total && clear / total > 0.15 && seen && lum / seen > 0.8) setTone('light');
        // ---- trim the empty margin, at up to 800px wide ----
        const W = Math.max(1, Math.min(800, bmp.width)), H = Math.max(1, Math.round(bmp.height * (W / bmp.width)));
        const t = document.createElement('canvas'); t.width = W; t.height = H;
        const tx = t.getContext('2d'); if (!tx) return;
        tx.drawImage(bmp, 0, 0, W, H);
        const d = tx.getImageData(0, 0, W, H).data;
        // The background is what the edge of the file is: transparent, or the
        // colour most of its border shares.
        let edgeClear = 0, edgeN = 0, br = 0, bg = 0, bb = 0;
        const edge = (x: number, y: number) => { const i = (y * W + x) * 4; edgeN++; if (d[i + 3] < 40) edgeClear++; else { br += d[i]; bg += d[i + 1]; bb += d[i + 2]; } };
        for (let x = 0; x < W; x++) { edge(x, 0); edge(x, H - 1); }
        for (let y = 0; y < H; y++) { edge(0, y); edge(W - 1, y); }
        const transparentBg = edgeClear / edgeN > 0.5;
        const solid = edgeN - edgeClear || 1; br /= solid; bg /= solid; bb /= solid;
        const ink = (i: number) => (transparentBg ? d[i + 3] >= 40 : d[i + 3] >= 40 && (Math.abs(d[i] - br) + Math.abs(d[i + 1] - bg) + Math.abs(d[i + 2] - bb)) > 48);
        let x0 = W, y0 = H, x1 = -1, y1 = -1;
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (ink((y * W + x) * 4)) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
        if (x1 < 0) return;
        const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
        if (cw >= W * 0.97 && ch >= H * 0.97) return;   // nothing worth trimming
        const out = document.createElement('canvas'); out.width = cw; out.height = ch;
        const ox = out.getContext('2d'); if (!ox) return;
        ox.drawImage(t, x0, y0, cw, ch, 0, 0, cw, ch);
        if (live) setTrimmed(out.toDataURL('image/png'));
      } catch { /* keep the plate and the file as it is */ }
    })();
    return () => { live = false; };
  }, [src]);
  return { tone, trimmed };
}

/* A LOGO THAT FAILS ONCE IS TRIED AGAIN (11 November, live server: the logo
   was missing from the menu and the sign-in panel on one load and present on
   the next). One failed request, a server restarting during a deploy or a
   connection dropped, used to hide the logo until the page was reloaded. It is
   now asked for once more, two seconds later and past any cache, before the
   council's short name is drawn in its place. */
function useLogoSrc(logoUrl: string | null) {
  const [attempt, setAttempt] = useState<{ url: string | null; n: number; token: number }>({ url: logoUrl, n: 0, token: 0 });
  const cur = attempt.url === logoUrl ? attempt : { url: logoUrl, n: 0, token: 0 };
  const src = !logoUrl ? null : cur.n === 1 ? `${logoUrl}${logoUrl.includes('?') ? '&' : '?'}retry=${cur.token}` : logoUrl;
  const onError = () => {
    if (cur.n === 0) { const token = Date.now() % 100000; setTimeout(() => setAttempt({ url: logoUrl, n: 1, token }), 2000); }
    else setAttempt({ url: logoUrl, n: 2, token: cur.token });
  };
  return { src, failed: cur.n >= 2, onError };
}

export function CouncilLogo({ height = 34, className }: { height?: number; className?: string }) {
  const { logoUrl } = useCouncilIdentity();
  const { src, failed, onError } = useLogoSrc(logoUrl);
  if (!src || failed) return null;
  return (
    <img
      key={src}
      src={src}
      alt=""                       /* decorative: the council's name is beside it in real text */
      className={`lg-block lg-council-logo${className ? ' ' + className : ''}`} style={cssVars({ '--lg-logo-h': `${height}px` })}
      onError={onError}
    />
  );
}
