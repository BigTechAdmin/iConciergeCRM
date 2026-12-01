import { resolveCouncilContact, type RuntimeContact } from '../apiBase';
import { COUNCIL_NAME, extra } from '../config';

/* =============================================================================
 * HOW A RESIDENT REACHES THEIR COUNCIL.
 *
 * ---- THE DEFECT -----------------------------------------------------------
 *
 * Seventeen places in this app end a sentence with "contact the council" —
 * every dead end, every empty state, every refusal. "Please contact the council
 * and they'll take the details." "Contact the council and they'll link your
 * rates account." And the app contained no phone number, no email address, no
 * street address and no opening hours anywhere at all. A resident told to ring
 * the council had to leave the app to find out how, which for an older resident
 * on a phone is where the journey ends and a phone call to a switchboard
 * begins.
 *
 * The details were not missing from the PRODUCT. A per-council manifest
 * (`councils/<CODE>.json`) has carried `support.phone`, `support.email` and
 * `support.url` all along, and `startup/Bootstrap.tsx` draws them — on the
 * one screen that exists to say the API is unreachable, in a component whose
 * web build (`Bootstrap.web.tsx`) is a pass-through that renders nothing, with
 * `bakedSupport()` on that platform returning `{}`. So the app's only contact
 * details were compiled into a native binary, shown only on a failure, and
 * present in the build every council actually serves as an empty object. Built
 * and unreachable — the defect class this product keeps hitting.
 *
 * ---- WHERE THEY COME FROM NOW ---------------------------------------------
 *
 * Both sources, merged, nothing hand-written:
 *
 *   1. `window.__LGERP__.contact`, which the static server writes out of
 *      brand.json into `/lgerp-config.js` — the same channel that already
 *      carries the API address, the colour, the council's name and the logo,
 *      and the only one a council with a zip and no toolchain can change. This
 *      wins, because it is the one that can be corrected this afternoon.
 *   2. `extra.support` from the council's build manifest, which is what a NATIVE
 *      store build has and what the unreachable screen already quotes. There is
 *      no static server in an .ipa, so this is the whole answer there.
 *
 * ---- AND WHAT IT REFUSES TO DO --------------------------------------------
 *
 * It never invents. A council that has filled in nothing gets an empty result
 * and the Contact screen says so in words, because a placeholder number on a
 * council's app is worse than no number: somebody rings it.
 * ===========================================================================*/

export interface CouncilContact {
  /** The council's own name, or '' when nobody has configured one. */
  councilName: string;
  phone?: string;
  email?: string;
  /** The street or postal address, as typed — newlines and all. */
  address?: string;
  /** Opening hours, as typed. */
  hours?: string;
  /** Their website. */
  web?: string;
}

/** True when there is at least one way of actually reaching somebody. */
export function hasCouncilContact(c: CouncilContact): boolean {
  return !!(c.phone || c.email || c.address || c.hours || c.web);
}

const clean = (v: unknown): string | undefined => {
  const s = typeof v === 'string' ? v.trim() : '';
  return s || undefined;
};

/**
 * Everything the app knows about how to reach this council.
 *
 * Read on render rather than cached at module scope: the runtime config is
 * injected before the bundle evaluates, so there is nothing to wait for, and a
 * plain function is one less thing to be stale if a council ever changes it
 * under a running page.
 */
export function councilContact(): CouncilContact {
  const runtime: RuntimeContact = resolveCouncilContact();
  const baked = (extra?.support && typeof extra.support === 'object') ? extra.support : {};
  return {
    councilName: COUNCIL_NAME,
    phone: clean(runtime.phone) ?? clean(baked.phone),
    email: clean(runtime.email) ?? clean(baked.email),
    address: clean(runtime.address),
    hours: clean(runtime.hours),
    web: clean(runtime.web) ?? clean(baked.url),
  };
}

/**
 * A phone number as a `tel:` URL.
 *
 * Spaces and brackets are how a council writes a number and not part of it, so
 * they are stripped for dialling while the resident keeps reading the number
 * the council published. Anything that is not a digit, a leading plus or one of
 * the characters a phone system actually uses (a `,` pause, a `#` or `*` on an
 * extension) is dropped rather than passed to the dialler.
 */
export function telHref(phone: string): string {
  const digits = phone.replace(/[^\d+,#*]/g, '');
  return `tel:${digits}`;
}
