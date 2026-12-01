import { createParamDecorator, ExecutionContext } from '@nestjs/common';

/**
 * The signed-in user's permission list, as the guard attached it.
 *
 * WHY A ROUTE WOULD WANT THIS. Almost every route in this product is gated by
 * `@RequirePermission(…)`, which is the right shape: either you may call it or
 * you may not. A few routes are different, because the permission decides what
 * is IN THE ANSWER rather than whether there is one.
 *
 * The case this exists for is the contractor performance comment. A contract
 * record is readable by any contract officer, and the frank note somebody wrote
 * about a named contractor's site supervisor is not. Hiding it on screen is not
 * an answer: the field is still in the response body and still in the browser's
 * network log, and the next screen built off the same endpoint will draw it. So
 * the service strips it, and the route has to be able to tell it whether to.
 *
 * Use `hasPermission` from auth.decorators to test what comes back, so there is
 * one matcher in the product and a wildcard grant means the same thing here as
 * it does in the guard.
 */
export const Perms = createParamDecorator((_data: unknown, ctx: ExecutionContext): string[] => {
  const req = ctx.switchToHttp().getRequest();
  const perms = req.user?.permissions;
  return Array.isArray(perms) ? perms : [];
});
