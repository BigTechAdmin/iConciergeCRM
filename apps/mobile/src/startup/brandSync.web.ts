import { BRAND_COLOUR, COUNCIL_CODE, COUNCIL_NAME, LOGO_URL, apiBase } from '../config';
import { injectedBrandColour } from '../apiBase';
import { DEFAULT_BRAND } from '../brand';

/* =============================================================================
 * ASK THE COUNCIL'S SERVER FOR ITS COLOUR, NAME AND LOGO, ONCE THE APP IS UP.
 *
 * The app paints from the colour its static server injects, which is fast and
 * works with the API down. But that copy is only as good as the static server:
 * one that cannot reach the API, one started for another council code, or a
 * host that serves the built files on its own, never learns that the council
 * changed its colour in the Brand screen, and the resident app stayed in the
 * old one. So after the first paint the app asks the API itself, remembers the
 * answer on this device, and if it differs from what is on screen repaints by
 * reloading, once. The colours are worked out when the app starts, so a reload
 * is the only way to change all of them together; it happens straight after
 * start, before anybody has typed anything.
 * ===========================================================================*/
export async function confirmBrand(): Promise<void> {
  try {
    const res = await fetch(apiBase() + '/api/brand', { headers: { 'X-Council-Code': COUNCIL_CODE, Accept: 'application/json' }, cache: 'no-store' });
    if (!res.ok) return;
    const b = await res.json();
    if (!b || typeof b.colour !== 'string') return;
    // The CORRECTED colour, exactly what the static server injects, so the two agree.
    const server: string | null = b.set ? String(b.colour).toLowerCase() : null;
    // The council's name and uploaded logo, with the same rules as the static
    // server (brand-source.cjs): "Council" is the placeholder for a council that
    // has not named itself, and an uploaded logo is served by the API, so its
    // path is made absolute against the API address.
    const name: string = typeof b.councilName === 'string' && b.councilName.trim() && b.councilName.trim() !== 'Council' ? b.councilName.trim() : '';
    const rawLogo: string = typeof b.logoUrl === 'string' ? b.logoUrl.trim() : '';
    const logo: string = rawLogo ? (/^https?:\/\//i.test(rawLogo) ? rawLogo : apiBase().replace(/\/+$/, '') + (rawLogo.startsWith('/') ? '' : '/') + rawLogo) : '';
    const ls = (globalThis as any).localStorage;
    const remember: Record<string, string | null> = { colour: server };
    if (name) remember.name = name;
    if (logo) remember.logo = logo;
    ls?.setItem('lgerp.brand.' + COUNCIL_CODE, JSON.stringify(remember));
    const want = (server || injectedBrandColour() || DEFAULT_BRAND).toLowerCase();
    const sameColour = want === String(BRAND_COLOUR).toLowerCase();
    const sameName = !name || name === COUNCIL_NAME;
    const sameLogo = !logo || logo === LOGO_URL;
    if (sameColour && sameName && sameLogo) return;
    // At most one repaint per answer per session, so nothing can loop.
    const mark = [want, name, logo].join('|');
    const ss = (globalThis as any).sessionStorage;
    if (ss?.getItem('lgerp.brand.repainted') === mark) return;
    ss?.setItem('lgerp.brand.repainted', mark);
    (globalThis as any).location?.reload();
  } catch { /* the brand is decoration: the app carries on in the colour it has */ }
}
