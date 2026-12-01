import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { RequirePermission } from '../auth/auth.decorators';
import { AccessReviewService } from './access-review.service';

/**
 * Access reviews (WP04.19, WP04.22), for user administrators. The reviews
 * themselves are decided by managers in the Approvals inbox.
 *
 *   GET  /api/access-reviews            needing action (?scope=pending|all)
 *   GET  /api/access-reviews/report     every active sign-in, flagged
 *   POST /api/access-reviews/run        process changes now ({ round: true } raises a round as well)
 *   POST /api/access-reviews/:id/action record what was done
 */
@Controller('api/access-reviews')
export class AccessReviewController {
  constructor(private readonly svc: AccessReviewService) {}

  @Get() @RequirePermission('admin.users')
  list(@Council() c: string, @Query('scope') scope?: string) { return this.svc.list(c, scope); }

  @Get('report') @RequirePermission('admin.users')
  report(@Council() c: string) { return this.svc.report(c); }

  /* Processes the changes waiting, and with { round: true } raises a periodic
     round now as well. */
  @Post('run') @RequirePermission('admin.users')
  run(@Council() c: string, @Body() b: any = {}) { return this.svc.run(c, b?.round === true); }

  @Post(':id/action') @RequirePermission('admin.users')
  action(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.action(c, u || null, id, b); }
}
