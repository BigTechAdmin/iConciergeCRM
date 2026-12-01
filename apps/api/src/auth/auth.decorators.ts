import { SetMetadata, createParamDecorator, ExecutionContext } from '@nestjs/common';

/** Marks a route as open (no authentication required) — e.g. login, health. */
export const IS_PUBLIC = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC, true);

/**
 * Marks a route as reachable while an account is still under a forced password
 * change (`app_user.must_change_password`).
 *
 * The default administrator ships with a documented password and
 * must_change_password = true, but nothing on the server ever looked at the
 * flag: `login` issued a full session token before any change, and `validate`
 * returned the account's complete permission set for it. The only thing that
 * ever enforced the change was the web app choosing to render a form — so one
 * curl against /api/auth/login with the documented default credential produced
 * a working, fully-privileged token for the whole API.
 *
 * The flag is now enforced in AuthGuard: a session belonging to an account that
 * must change its password reaches ONLY the routes carrying this decorator.
 * Those are deliberately the smallest set that lets a person actually complete
 * the change and get out — change the password, see who they are, sign out —
 * because a rule that locks somebody out of changing their own password would
 * be worse than the hole it closes.
 */
export const PASSWORD_CHANGE_ALLOWED = 'passwordChangeAllowed';
export const PasswordChangeAllowed = () => SetMetadata(PASSWORD_CHANGE_ALLOWED, true);

/** Requires the signed-in user to hold a permission (e.g. 'rates.writeoff'). */
export const PERMISSION = 'permission';
export const RequirePermission = (perm: string) => SetMetadata(PERMISSION, perm);

/**
 * Tags a whole controller with a permission "module" (e.g. 'property', 'rates',
 * 'customers'). When a route under it has no explicit @RequirePermission, the
 * guard derives one automatically: `<module>.view` for reads (GET/HEAD) and
 * `<module>.edit` for anything that changes data (POST/PATCH/PUT/DELETE). This
 * means every mutating endpoint is gated by default, while an explicit
 * @RequirePermission on a method still wins for finer control (e.g. rates.refund).
 */
export const PERM_MODULE = 'permModule';
export const PermModule = (mod: string) => SetMetadata(PERM_MODULE, mod);

/**
 * Derives the permission from a different name than the module switch. The
 * debtors screens belong to Financials (switching Financials off switches them
 * off), but their read and process permissions are `receivables.*`, so a
 * council can let somebody work the debtors without the rest of the ledger,
 * or the other way round (WP04.05).
 */
export const PERM_SCOPE = 'permScope';
export const PermScope = (scope: string) => SetMetadata(PERM_SCOPE, scope);

/**
 * Permission families that follow another until a council sets them apart.
 * A role holding no level of its own on `receivables` is read as holding the
 * same level as it holds on finance, which is what every role had before
 * receivables existed. The moment a role is given a level (view, edit, delete,
 * all, or `none` for "no access"), it stands on its own.
 *
 * `approvals` follows `people` the same way. Who may decide a request is the
 * organisation chart's question, answered in the service; this is only who
 * may open the inbox at all. Following People keeps every role as it was,
 * and lets a council give a finance manager the inbox (to approve journals)
 * without the staff records. The special ticks approvals.configure and
 * approvals.override are not levels, so holding them does not stop the
 * inbox following People.
 */
const FOLLOWS: Record<string, string> = { receivables: 'finance', approvals: 'people', pcard: 'finance', budget: 'finance' };
const LEVELS = ['view', 'edit', 'delete', 'none', '*'];
function setsOwnLevel(permissions: string[], mod: string) {
  return LEVELS.some((l) => permissions.includes(`${mod}.${l}`));
}

/** The authenticated user attached to the request by AuthGuard. */
export const CurrentUser = createParamDecorator((_d: unknown, ctx: ExecutionContext) => {
  return ctx.switchToHttp().getRequest().user || null;
});

/** True if a permission set (with '*' and 'module.*' wildcards) grants `required`. */
export function hasPermission(permissions: string[] | undefined, required: string): boolean {
  if (!permissions?.length) return false;
  if (permissions.includes('*') || permissions.includes(required)) return true;
  const mod = required.split('.')[0];
  if (permissions.includes(`${mod}.*`)) return true;
  const parent = FOLLOWS[mod];
  const tier = required.slice(mod.length + 1);
  if (parent && LEVELS.includes(tier) && !setsOwnLevel(permissions, mod)) {
    return hasPermission(permissions, `${parent}.${required.slice(mod.length + 1)}`);
  }
  return false;
}
