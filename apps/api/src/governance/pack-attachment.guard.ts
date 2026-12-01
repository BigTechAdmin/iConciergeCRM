import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { PortalService } from '../portal/portal.service';
import { resolveCouncilCode } from '../common/council.decorator';
import { verifyPackAttachmentTicket } from './pack-attachment-ticket';

/**
 * WHO IS ASKING for a document attached to a report, and nothing more than that.
 *
 * Two ways in, because the resident app has two builds and they cannot use the
 * same one:
 *
 *   a bearer token   the native builds, and anything that can set a header. The
 *                    token is validated by PortalService exactly as
 *                    PortalAuthGuard validates it, so an expired or disabled
 *                    session is refused here for the same reason and with the
 *                    same words.
 *   a signed ticket  the web PWA, where the file is opened by a browser
 *                    NAVIGATION and a navigation cannot carry a header. See
 *                    pack-attachment-ticket.ts for why a ticket rather than a
 *                    blob or a token in the URL.
 *
 * WHAT THIS GUARD DOES NOT DO, AND MUST NEVER DO. It does not decide whether the
 * caller may read the attachment. It establishes identity, puts the customer id
 * on the request, and stops. The entitlement is property.gov_may_read_pack,
 * asked by the handler, against the meeting the attachment's own report belongs
 * to, on every request. A guard that also answered "and they are entitled"
 * would be a second copy of the rule in the one place a reader would not think
 * to look for it.
 *
 * ---- WHY THIS IS NOT A FOURTH PREFIX IN PortalAuthGuard -------------------
 *
 * It very nearly should be, and a later reader weighing that should know the
 * argument. That guard already dispatches four ticket shapes for the four photo
 * routes, and a fifth beside them would put every signed link in the product in
 * one place. What kept this one separate is that the four photo tickets are all
 * the same KIND of thing — a resident's own photograph, on a record whose
 * ownership the handler then re-checks — while this one is the only signed link
 * in the product to a closed-session document, and the check that follows it is
 * not an ownership test but the module's entitlement function. Keeping it beside
 * that function, in the module whose rulings it serves, means the two are read
 * together. If a sixth signed link ever arrives for a governance record, it
 * belongs here rather than there for the same reason.
 *
 * The route this guards is `@Public()` to the staff guard (a councillor is a
 * resident, not staff) and is deliberately NOT under the portal controller's
 * PortalAuthGuard: a route that needed one guard to stand aside so another could
 * act would be two guards where the reader can see only one.
 */
@Injectable()
export class PackAttachmentGuard implements CanActivate {
  constructor(private readonly portal: PortalService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest();
    const council = resolveCouncilCode(req);
    if (!council) throw new UnauthorizedException('Not signed in');

    const auth = req.headers['authorization'] as string | undefined;
    const bearer = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : undefined;
    if (bearer) {
      const principal = await this.portal.validate(council, bearer).catch(() => null);
      if (!principal) throw new UnauthorizedException('Your session has expired — please sign in again');
      req.portal = principal;
      return true;
    }

    // GET only, and only with a signature over this council, this customer and
    // THIS attachment. The id comes from the path rather than the query so a
    // ticket cannot be presented for a document it was not minted for.
    if (req.method === 'GET') {
      const customerId = verifyPackAttachmentTicket(council, String(req.params?.id || ''), String(req.query?.t || ''));
      if (customerId) {
        // Identity only — the same shape PortalAuthGuard puts on the request for
        // a ticketed photo, with the same empty session fields, because a ticket
        // carries none of a session's flags.
        req.portal = { accountId: '', customerId, email: '', name: '' };
        return true;
      }
    }
    throw new UnauthorizedException('Not signed in');
  }
}
