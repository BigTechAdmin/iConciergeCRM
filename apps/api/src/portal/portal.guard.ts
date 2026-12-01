import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PortalService } from './portal.service';
import { PORTAL_PUBLIC, PORTAL_TICKET_OK } from './portal.decorators';
import { resolveCouncilCode } from '../common/council.decorator';

/**
 * Controller-level guard for the resident self-service portal. The portal
 * controller is marked `@Public()` so the GLOBAL staff AuthGuard lets it through
 * (residents are NOT staff and hold no staff session); this guard then enforces
 * a valid PORTAL session token instead, and attaches the resident principal to
 * `req.portal`. Routes marked `@PortalPublic()` (register / login) are exempt.
 */
@Injectable()
export class PortalAuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly portal: PortalService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const isOpen = this.reflector.getAllAndOverride<boolean>(PORTAL_PUBLIC, [ctx.getHandler(), ctx.getClass()]);
    if (isOpen) {
      // A public route still ATTACHES the resident when one happens to be
      // signed in, so a page anybody may read can also answer "…and here is
      // where YOU are up to with it". The consultations hub forced this: it is
      // open to visitors, so its handler was never told who was reading, so it
      // could not report that the reader had already subscribed — and the app
      // therefore offered "Subscribe to updates" to someone already subscribed,
      // whose next tap silently unsubscribed them. Identity here is a bonus and
      // never a requirement: a missing or expired token leaves the principal
      // null and the route behaves exactly as it did before.
      await this.attachOptionalResident(ctx.switchToHttp().getRequest());
      return true;
    }

    const req = ctx.switchToHttp().getRequest();
    const council = resolveCouncilCode(req);
    if (!council) throw new UnauthorizedException('Not signed in');
    const auth = req.headers['authorization'] as string | undefined;
    const bearer = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : undefined;

    // No bearer token, but this is a GET for an image the resident was handed a
    // signed link to (see PortalTicketAllowed). The ticket establishes IDENTITY
    // only — the handler still re-checks ownership against the database, so a
    // ticket can never reach a record its holder does not own.
    if (!bearer && req.method === 'GET' &&
        this.reflector.getAllAndOverride<boolean>(PORTAL_TICKET_OK, [ctx.getHandler(), ctx.getClass()])) {
      const id = String(req.params?.id || '');
      const ticket = String(req.query?.t || '');
      // Four ticket shapes, distinguished by their prefix — and, more
      // importantly, by the domain baked into what each one signs — so a ticket
      // issued for one kind of record can never be replayed as another. A
      // noticeboard listing is deliberately public to signed-in residents, so its
      // ticket carries no customer; a service-request photo, a councillor-request
      // photo and a waste-booking photo are private, so their tickets name the
      // customer AND the handler re-checks ownership against the database before
      // returning a byte. The councillor handler additionally re-checks that the
      // holder is still an elected member, reading the customer record — a ticket
      // establishes identity and carries none of a session's flags.
      if (ticket.startsWith('nb.')) {
        if (this.portal.verifyNoticeboardTicket(council, id, ticket)) {
          req.portal = { accountId: '', customerId: '', email: '', name: '' };
          return true;
        }
      } else {
        const customerId = ticket.startsWith('wb.')
          ? this.portal.verifyWasteBookingTicket(council, id, ticket)
          : ticket.startsWith('cr.')
            ? this.portal.verifyCouncillorPhotoTicket(council, id, ticket)
            : this.portal.verifyPhotoTicket(council, id, ticket);
        if (customerId) {
          req.portal = { accountId: '', customerId, email: '', name: '' };
          return true;
        }
      }
    }
    if (!bearer) throw new UnauthorizedException('Not signed in');
    const principal = await this.portal.validate(council, bearer).catch(() => null);
    if (!principal) throw new UnauthorizedException('Your session has expired — please sign in again');
    req.portal = principal;
    return true;
  }

  /** Best-effort identity for a route that does not require it. Never throws
   *  and never blocks the request — an unrecognised token simply leaves the
   *  request anonymous. */
  private async attachOptionalResident(req: any) {
    const council = resolveCouncilCode(req);
    const auth = req.headers?.['authorization'] as string | undefined;
    const bearer = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : undefined;
    if (!council || !bearer) return;
    req.portal = await this.portal.validate(council, bearer).catch(() => null);
  }
}
