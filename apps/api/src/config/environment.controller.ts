import { Controller, Get, Req } from '@nestjs/common';
import { Public, RequirePermission } from '../auth/auth.decorators';
import { resolveCouncilCode } from '../common/council.decorator';
import { EnvironmentService } from './environment.service';

/* =============================================================================
 * environment.controller.ts — "which system am I looking at?"
 *
 * TWO ENDPOINTS, AND THEY ARE PROTECTED DIFFERENTLY ON PURPOSE.
 *
 * GET /environment is PUBLIC and unauthenticated, and it has to be.
 *
 *   The staff app draws the "You are logged into the Test environment" band
 *   ACROSS THE SIGN-IN PAGE. That is not a detail — signing in is the single
 *   most common moment for somebody to be in the wrong window, because it is the
 *   moment they have two windows open and are choosing between them. A banner
 *   that only appears after authentication is a banner that appears after the
 *   mistake.
 *
 *   What it discloses is one word: whether this install is production. That is
 *   not a secret from anybody who can reach the login page at all — the port,
 *   the window title and the database name all say it too — and the alternative
 *   is a staff member typing production credentials into a test system, or
 *   worse, doing a day's work in the copy.
 *
 *   It deliberately carries NO council data and no configuration.
 *
 * GET /api/environment/withheld needs `admin.health`, because it is the ledger
 * of what the block stopped — masked recipients, notice titles, timestamps.
 * That is operational evidence, not public information.
 * ===========================================================================*/
@Controller()
export class EnvironmentController {
  constructor(private readonly env: EnvironmentService) {}

  /**
   * The banner's source of truth, for both the staff app and the resident app.
   *
   * The council code is resolved LENIENTLY rather than through the `@Council()`
   * decorator: that decorator throws when the header is missing, and this
   * endpoint has to answer a browser that has not loaded its configuration yet.
   * Without a council we simply cannot consult the database stamp, so the answer
   * carries the process's own environment and says the stamp is unknown — which
   * is exactly what is true.
   */
  @Public()
  @Get('environment')
  async environment(@Req() req: any) {
    const council = resolveCouncilCode(req);
    return this.env.describe(council || null);
  }

  /**
   * What this environment refused to send, with the number in it.
   *
   * A silent block teaches a council that the notification feature works, having
   * never exercised it. This is where "that run would have sent 4,000 emails and
   * sent none" is said out loud.
   */
  @RequirePermission('admin.health')
  @Get('api/environment/withheld')
  async withheld(@Req() req: any) {
    return this.env.withheld(resolveCouncilCode(req));
  }
}
