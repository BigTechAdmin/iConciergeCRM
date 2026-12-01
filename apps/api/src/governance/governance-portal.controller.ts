import { Controller, Get, Param, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { Council } from '../common/council.decorator';
import { Public } from '../auth/auth.decorators';
import { PortalAuthGuard } from '../portal/portal.guard';
import { PortalPublic, PortalUser } from '../portal/portal.decorators';
import { RateLimit } from '../common/rate-limit.guard';
import { inertFileHeaders } from '../common/upload-types';
import { sendInertFileStream } from '../common/file-response';
import { PublishingService } from './publishing.service';
import { CouncillorService } from './councillor.service';
import { PackAttachmentGuard } from './pack-attachment.guard';

/**
 * The outward-facing half of the governance module: the public transparency
 * surface (§3.9, §9) and the councillor's own meeting pack (§5).
 *
 * ---- WHY IT LIVES UNDER /api/portal --------------------------------------
 * Because the resident app and the council website already speak to that prefix,
 * and because a second public authentication surface is a second thing to get
 * wrong. The controller is `@Public()` so the staff guard steps aside, and
 * PortalAuthGuard then applies the SAME rules the rest of the resident portal
 * runs on: `@PortalPublic()` routes need nobody signed in, everything else needs
 * a resident session.
 *
 * ---- THE TWO TIERS, AND THE LINE BETWEEN THEM ----------------------------
 *   ANONYMOUS   Published agendas, published minutes, and the searchable
 *               register of decisions. Every one of these reads a VIEW created
 *               in migration 0205 — v_public_agenda_item, v_public_minute_item,
 *               v_public_resolution — which re-derive confidentiality from the
 *               item AND its report AND the resolution. A confidential item is
 *               not filtered out of these responses; it is not in the source
 *               they are built from.
 *
 *   COUNCILLOR  The meeting pack including confidential items, their own voting
 *               history, their own declared interests, and which of their own
 *               councillor requests became a report or a resolution. Entitlement
 *               is re-read from the database on every request (see
 *               CouncillorService.require) rather than carried on the session,
 *               so a councillor whose term has ended loses the confidential pack
 *               immediately rather than at token expiry.
 *
 * An ordinary resident who calls a councillor route is refused by the server,
 * not by a hidden menu — the same rule the Councillor Requests module already
 * enforces, and for the same reason.
 */
const PUBLIC_READ_RATE = { limit: Number(process.env.PORTAL_QUERY_RATE_LIMIT ?? 240), windowMs: 60_000, scope: 'ip' as const };

@Public()
@UseGuards(PortalAuthGuard)
@Controller('api/portal')
export class GovernancePortalController {
  constructor(
    private readonly publishing: PublishingService,
    private readonly councillors: CouncillorService,
  ) {}

  // =========================================================================
  //  Anonymous — the public record
  // =========================================================================
  @PortalPublic() @RateLimit(PUBLIC_READ_RATE) @Get('meetings')
  meetings(@Council() c: string, @Query() q: any) { return this.publishing.publicMeetings(c, q); }

  @PortalPublic() @RateLimit(PUBLIC_READ_RATE) @Get('meetings/:id')
  meeting(@Council() c: string, @Param('id') id: string) { return this.publishing.publicMeeting(c, id); }

  /** The searchable register of past decisions (§9, §3.9). */
  @PortalPublic() @RateLimit(PUBLIC_READ_RATE) @Get('decisions')
  decisions(@Council() c: string, @Query() q: any) { return this.publishing.decisionRegister(c, q); }

  @PortalPublic() @RateLimit(PUBLIC_READ_RATE) @Get('decisions/:id')
  decision(@Council() c: string, @Param('id') id: string) { return this.publishing.publicDecision(c, id); }

  // =========================================================================
  //  Councillors — a resident session, plus a serving seat
  // =========================================================================
  @Get('councillor/meetings')
  crMeetings(@Council() c: string, @PortalUser() u: any) { return this.councillors.meetings(c, u); }

  @Get('councillor/meetings/:id/pack')
  crPack(@Council() c: string, @PortalUser() u: any, @Param('id') id: string) { return this.councillors.pack(c, u, id); }

  @Get('councillor/voting-history')
  crVotes(@Council() c: string, @PortalUser() u: any) { return this.councillors.votingHistory(c, u); }

  @Get('councillor/interests')
  crInterests(@Council() c: string, @PortalUser() u: any) { return this.councillors.myInterests(c, u); }

  /** §10 both ways: which of MY councillor requests became a report, a
   *  resolution or an action somebody is now accountable for. */
  @Get('councillor/request-outcomes')
  crOutcomes(@Council() c: string, @PortalUser() u: any) { return this.councillors.requestOutcomes(c, u); }
}

/**
 * THE ONE ROUTE IN THIS PRODUCT THAT HANDS A BROWSER A CLOSED-SESSION DOCUMENT.
 *
 * It sits in its own controller because it is the only route here that is reached
 * WITHOUT a bearer token: the resident app's web build opens a file by browser
 * navigation, and a navigation cannot carry an Authorization header. So it is
 * guarded by PackAttachmentGuard — a session OR a short-lived signed ticket, and
 * the ticket says who is asking and nothing more — rather than by
 * PortalAuthGuard, which requires a bearer for everything that is not one of the
 * four resident photo routes. A route sitting under PortalAuthGuard and marked
 * exempt from it so a second guard could act would be two guards where a reader
 * can only see one. See pack-attachment-ticket.ts for the whole argument.
 *
 * The PATH IS UNDER /api, which is not decoration: apps/mobile/pwa/sw.js refuses
 * to cache any path that is `/api` or starts with `/api/`, and that refusal is
 * what the pack screen's promise — nothing written to the device's store — relies
 * on for the document as well as for the pack. `inertFileHeaders` adds
 * `Cache-Control: private, no-store` on top of it, so neither the service worker
 * nor the browser's own HTTP cache keeps a copy.
 *
 * WHY THE INERT HEADERS AND NOT `inline`. Because a closed-session attachment is
 * an uploaded file, and an uploaded file rendered inline becomes a page at the
 * serving origin — the argument is written out in common/upload-types.ts and
 * nothing about a councillor makes it less true. The consequence is honest and
 * has to be said on the screen rather than hidden: `attachment` means the
 * browser SAVES the file, so opening a document is the one act in this app that
 * takes a closed-session paper out of it. That is the councillor's own deliberate
 * act, announced in words beside the control before they touch it; what the app
 * still does not do is write anything anywhere by itself.
 *
 * `describe` names the attachment id and not the FILE NAME. It reaches the log
 * only when a read fails after the headers have gone, and "Tender T26-14
 * evaluation matrix.pdf" in an operator's log file is a disclosure of exactly the
 * kind this route exists to control.
 */
@Public()
@UseGuards(PackAttachmentGuard)
@Controller('api/portal')
export class CouncillorPackAttachmentController {
  constructor(private readonly councillors: CouncillorService) {}

  /* Scoped by IP rather than by user: a request carrying a ticket has no session
     for the limiter to key on, so a user-scoped limit would bucket every ticketed
     download in the council together. The limit is the ordinary portal read rate;
     a councillor opens a handful of documents per pack. */
  @RateLimit(PUBLIC_READ_RATE)
  @Get('councillor/attachments/:id')
  async crAttachment(@Council() c: string, @PortalUser() u: any, @Param('id') id: string, @Res() res: Response) {
    /* Metadata first, and the bytes second. Everything that decides whether this
       caller may have the file — a serving seat, property.gov_may_read_pack, and
       the public test for a non-member — has run by the time this returns, and
       `body()` is the first thing that touches a bytea, a share or a bucket. */
    const a = await this.councillors.packAttachment(c, u, id);
    const body = await a.body();
    if (body.kind === 'stream') {
      // body.size is what the STORE reported (stat, or the bucket's own
      // Content-Length), never the row's remembered byte_size — see the note on
      // sendInertFileStream about why a wrong length is worse than none.
      await sendInertFileStream(res, a.contentType, a.fileName, body.stream, `pack attachment ${id}`, body.size);
      return;
    }
    res.set(inertFileHeaders(a.contentType, a.fileName));
    res.send(body.data);
  }
}
