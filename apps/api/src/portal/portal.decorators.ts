import { SetMetadata, createParamDecorator, ExecutionContext } from '@nestjs/common';

/**
 * Marks a portal route as not needing a portal session — e.g. register / login.
 * (The route is still `@Public()` to the staff guard; this exempts it from the
 * PortalAuthGuard as well.)
 */
export const PORTAL_PUBLIC = 'portalPublic';
export const PortalPublic = () => SetMetadata(PORTAL_PUBLIC, true);

/**
 * Marks a read-only route that may ALSO be reached with a short-lived signed
 * photo ticket instead of the session bearer token.
 *
 * This exists because a browser <img> cannot send an Authorization header, so an
 * image referenced by URL cannot use the resident's session. The alternatives
 * were to inline every photo into the JSON response — which is what made the
 * "my requests" payload scale with the megabytes a resident had uploaded rather
 * than with the number of rows — or to put the fortnight-long session token in
 * the URL, where it would land in browser history, proxy logs and referrer
 * headers.
 *
 * A ticket is GET-only, expires in minutes, and is bound to one council +
 * customer + record. It is never authority on its own: the handler still checks
 * that the customer owns the record before returning anything.
 */
export const PORTAL_TICKET_OK = 'portalTicketOk';
export const PortalTicketAllowed = () => SetMetadata(PORTAL_TICKET_OK, true);

/**
 * The authenticated RESIDENT (portal principal) attached to the request by
 * PortalAuthGuard: { accountId, customerId, email, name }. Every self-service
 * query is scoped to this principal's customerId, so a resident can only ever
 * see or change their own data.
 */
export const PortalUser = createParamDecorator((_d: unknown, ctx: ExecutionContext) => {
  return ctx.switchToHttp().getRequest().portal || null;
});
