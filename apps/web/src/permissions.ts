import type { RowAction } from './api';

/**
 * Client-side permission helpers.
 *
 * THE SERVER IS THE GATE. Everything here exists so the UI stops OFFERING work
 * the signed-in officer cannot do — it is not, and must never be treated as, a
 * security control. The API's AuthGuard is what actually refuses the request.
 */

/** True if a permission set (with '*' and 'module.*' wildcards) grants `required`. */
export function grants(perms: string[] | undefined, required: string): boolean {
  if (!required) return true;
  if (!perms?.length) return false;
  if (perms.includes('*') || perms.includes(required)) return true;
  const mod = required.split('.')[0];
  if (perms.includes(`${mod}.*`)) return true;
  /* Receivables follows Finance until a role is given receivables access of
     its own, exactly as the server reads it (auth.decorators.ts, FOLLOWS). */
  const parent = FOLLOWS[mod];
  const tier = required.slice(mod.length + 1);
  if (parent && LEVELS.includes(tier) && !LEVELS.some((l) => perms.includes(`${mod}.${l}`))) return grants(perms, `${parent}.${tier}`);
  return false;
}
const FOLLOWS: Record<string, string> = { receivables: 'finance', approvals: 'people' };
const LEVELS = ['view', 'edit', 'delete', 'none', '*'];

/* ---------------------------------------------------------------------------
 * THE SIGNED-IN OFFICER'S PERMISSIONS, PUBLISHED ONCE.
 *
 * Almost everything in this app is handed the one boolean it needs as a prop,
 * and that stays the rule: it is explicit, it is visible at the call site, and
 * a screen cannot accidentally read a permission it was never meant to care
 * about.
 *
 * The exception this exists for is a LEAF PANEL rendered from many places. The
 * records panel (RecordSentence.tsx) sits inside a development application and
 * inside a service request, each of which reaches it through two or three
 * intermediate components, and it is also opened from the customer screen and
 * from a modal exported for other screens to use. Threading `disposal.edit`
 * through eight signatures that have nothing to do with disposal would put the
 * permission in seven places where it means nothing and one where it does, and
 * the day somebody adds a ninth route to that panel the control silently
 * disappears from it.
 *
 * So App publishes the set once, before it renders anything, and a leaf asks for
 * the ONE permission it needs. Read-only from every consumer: nothing here can
 * grant anything, there is no setter but App's, and, as the header of this file
 * says, the API's AuthGuard is what actually refuses a request. This only stops
 * the UI offering work that would come back 403.
 * ------------------------------------------------------------------------- */
let signedInPermissions: string[] = [];

/** Called by App with the profile's permissions on sign-in and on every reload
 *  of it. Passing undefined (signed out) clears the set, which denies
 *  everything, which is the safe direction. */
export function publishPermissions(perms: string[] | undefined): void {
  signedInPermissions = Array.isArray(perms) ? perms : [];
}

/** Does the signed-in officer hold this permission? For leaf panels only; every
 *  screen that can be handed a prop is handed a prop. */
export function holdsPermission(required: string): boolean {
  return grants(signedInPermissions, required);
}

/**
 * Which permission a metadata-defined grid row action really needs.
 *
 * Row actions come out of `meta.grid_view.row_actions` and were handed straight
 * to the cog menu, so a Read Only user was offered Edit, Delete, Merge, Generate
 * Password and Create Service Request on the Customers and Property registers —
 * and every single one came back 403. This maps an action to the permission the
 * API will actually apply to it, so the menu only shows what will work.
 *
 * Two inputs, in this order of trust:
 *
 *  1. The action's own `permission` string from the metadata. Those are LEGACY
 *     three-part names ("property.property.edit", "property.attachment.add")
 *     that predate the module.tier permission model and match nothing in the
 *     role editor, so they are normalised — first segment as the module, last
 *     segment as the tier, `add` treated as `edit` — and only used when the
 *     result is a tier the model actually knows.
 *
 *  2. Otherwise the action CODE. A row action either reads something (view,
 *     show_*, audit, the sub-record tabs) — in which case seeing the register at
 *     all was already enough — or it writes, and then it needs the write tier of
 *     whichever module owns it. Several actions on the Customers register reach
 *     ACROSS modules (booking waste, logging hardship, raising a service
 *     request), and those need that module's permission, not the customer one:
 *     a customer-service officer with no waste permission should not be shown
 *     "Book a Waste Collection".
 *
 * Returns null when the action needs nothing beyond the module view the register
 * already required.
 */
const READ_ONLY_ACTIONS = new Set([
  'view', 'audit', 'parcels', 'attributes', 'improvements', 'properties',
  'certificates', 'show_communications', 'show_payments',
]);

/** Cross-module row actions: the permission is the OTHER module's, not this one's. */
const CROSS_MODULE_ACTIONS: Record<string, string> = {
  merge: 'customers.merge',
  ai_service_request: 'requests.edit',
  create_service_request: 'requests.edit',
  show_service_requests: 'requests.view',
  book_waste: 'waste.edit',
  show_waste_bookings: 'waste.view',
  create_venue_booking: 'venue.edit',
  show_venue_bookings: 'venue.view',
  book_appointment: 'appointments.edit',
  hardship: 'rates.hardship',
  direct_debit: 'rates.receipt',
};

const KNOWN_TIERS = new Set(['view', 'edit', 'delete']);

export function rowActionPermission(action: RowAction, permModule: string): string | null {
  // (1) An explicit metadata permission, normalised into the module.tier model.
  const raw = (action.permission || '').trim();
  if (raw) {
    const parts = raw.split('.').filter(Boolean);
    if (parts.length >= 2) {
      const mod = parts[0];
      const tier = parts[parts.length - 1] === 'add' ? 'edit' : parts[parts.length - 1];
      if (KNOWN_TIERS.has(tier)) return `${mod}.${tier}`;
    }
  }
  // (2) Otherwise decide from the action code.
  const code = action.code;
  if (CROSS_MODULE_ACTIONS[code]) return CROSS_MODULE_ACTIONS[code];
  if (READ_ONLY_ACTIONS.has(code) || code.startsWith('show_')) return null;
  if (code === 'delete') return `${permModule}.delete`;
  // Anything left mutates the record this register owns.
  return `${permModule}.edit`;
}

/** Filter a metadata row-action list down to what this user can actually do. */
export function allowedRowActions(actions: RowAction[], permModule: string, can: (p: string) => boolean): RowAction[] {
  return actions.filter((a) => {
    const perm = rowActionPermission(a, permModule);
    return !perm || can(perm);
  });
}
