import { Body, Controller, Get, Header, Param, Post, Query } from '@nestjs/common';
import { Council } from '../../common/council.decorator';
import { ActingUser } from '../../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../../auth/auth.decorators';
import { HoldService } from './hold.service';
import { DisposalDueService } from './disposal-due.service';
import { DisposalRunService } from './disposal-run.service';
import { DisposalErasureService } from './disposal-erasure.service';
import { certificateCsv, certificateHtml } from './disposal-certificate';
import { TenantService } from '../../database/tenant.service';

/* =============================================================================
 * HOLDS, DISPOSAL RUNS AND THE DISPOSAL REGISTER.
 *
 *   GET  /api/disposal/holds                    every hold, released ones included
 *   POST /api/disposal/holds                    place one
 *   GET  /api/disposal/holds/:id                one, with what it is stopping
 *   POST /api/disposal/holds/:id/release        release (never delete)
 *
 *   GET  /api/disposal/due                      the records officer's working screen
 *   POST /api/disposal/runs/preview             what a run over this filter would take
 *   POST /api/disposal/runs                     propose one (snapshots the items)
 *   GET  /api/disposal/runs                     every run
 *   GET  /api/disposal/runs/:id                 one, with its items — safe to poll
 *   POST /api/disposal/runs/:id/authorise       a DIFFERENT officer approves it
 *   POST /api/disposal/runs/:id/cancel
 *   POST /api/disposal/runs/:id/execute         queue the destruction
 *   POST /api/disposal/runs/:id/retry-failed
 *   GET  /api/disposal/runs/:id/certificate.csv
 *   GET  /api/disposal/runs/:id/certificate.html
 *
 *   GET  /api/disposal/erasure-conflicts           erasure requests waiting on a retention
 *   GET  /api/disposal/erasure-conflicts/:customerId
 *
 * ============================ THE PERMISSIONS ===============================
 *
 * `@PermModule('disposal')` gives reads `disposal.view` and writes
 * `disposal.edit`, which is right for looking at the due list. The four actions
 * that are not ordinary work each carry their own, and the split is the control
 * itself rather than decoration:
 *
 *   disposal.hold       place or release a hold. Releasing one makes records
 *                       destroyable again, so it is not the same authority as
 *                       running a disposal — and deliberately not held by the
 *                       same person, for the same reason privacy.hold is not
 *                       held by the privacy officer.
 *   disposal.propose    build the list.
 *   disposal.authorise  approve it. The service refuses an authorisation by the
 *                       officer who proposed it: the two-person rule.
 *   disposal.execute    carry it out.
 *
 * NOTHING HERE IS REACHABLE BY A RESIDENT. There is no portal route and there
 * must never be one: these endpoints list document titles across every register
 * — which is to say property addresses and people's names — and one of them
 * destroys records irreversibly.
 * ===========================================================================*/

@PermModule('disposal')
@Controller('api/disposal')
export class DisposalRunController {
  constructor(
    private readonly holds: HoldService,
    private readonly due: DisposalDueService,
    private readonly runs: DisposalRunService,
    private readonly erasure: DisposalErasureService,
    private readonly tenant: TenantService,
  ) {}

  // ---- Holds ---------------------------------------------------------------
  @Get('holds') listHolds(@Council() c: string, @Query('active') active?: string) {
    return this.holds.list(c, { active: active === 'true' });
  }

  @Post('holds') @RequirePermission('disposal.hold')
  placeHold(@Council() c: string, @ActingUser() u: string | null, @Body() dto: any) {
    return this.holds.place(c, u, dto);
  }

  @Get('holds/:id') getHold(@Council() c: string, @Param('id') id: string) { return this.holds.getOne(c, id); }

  @Post('holds/:id/release') @RequirePermission('disposal.hold')
  releaseHold(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() dto: any) {
    return this.holds.release(c, u, id, dto);
  }

  // ---- The due list --------------------------------------------------------
  @Get('due') dueList(@Council() c: string, @Query() q: any) {
    return this.due.list(c, {
      registerCode: q.register, authorityNumber: q.authority, classId: q.classId,
      dueBefore: q.dueBefore, category: q.category,
      horizonDays: q.horizonDays ? Number(q.horizonDays) : null,
      limit: q.limit ? Number(q.limit) : null,
    });
  }

  // ---- Runs ----------------------------------------------------------------
  // POST rather than GET even though it writes nothing: the filter is a body,
  // and a preview of what would be destroyed is not something to leave in a
  // browser history or a proxy log as a query string.
  @Post('runs/preview') @RequirePermission('disposal.propose')
  preview(@Council() c: string, @Body() dto: any) { return this.runs.preview(c, dto?.filter || dto || {}); }

  @Post('runs') @RequirePermission('disposal.propose')
  propose(@Council() c: string, @ActingUser() u: string | null, @Body() dto: any) {
    return this.runs.propose(c, u, dto);
  }

  @Get('runs') listRuns(@Council() c: string, @Query('state') state?: string) { return this.runs.list(c, { state }); }
  /* How many runs there really are. The register above returns the newest 200 and
     the grid filtered THOSE in the browser — on the least deletable records in the
     product: a run is an authorised destruction under a retention authority, with a
     certificate and two officers' names on it, and it is what an auditor or the
     State Archives asks to see years later by date. The old run somebody has gone
     looking for is exactly the one off the end of the register.
     Separate endpoint, called once per screen open; see common/register-cap.ts.
     DECLARED BEFORE 'runs/:id', which would otherwise take "count" for a run id
     and answer with a 404 about a run nobody asked for. */
  @Get('runs/count') runsCount(@Council() c: string, @Query('state') state?: string) { return this.runs.listCount(c, { state }); }

  @Get('runs/:id') getRun(@Council() c: string, @Param('id') id: string) { return this.runs.getOne(c, id); }

  @Post('runs/:id/authorise') @RequirePermission('disposal.authorise')
  authorise(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() dto: any) {
    return this.runs.authorise(c, u, id, dto);
  }

  @Post('runs/:id/cancel') @RequirePermission('disposal.propose')
  cancel(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() dto: any) {
    return this.runs.cancel(c, u, id, dto);
  }

  @Post('runs/:id/execute') @RequirePermission('disposal.execute')
  execute(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.runs.execute(c, u, id);
  }

  @Post('runs/:id/retry-failed') @RequirePermission('disposal.execute')
  retry(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) {
    return this.runs.retryFailed(c, u, id);
  }

  // ---- The certificate -----------------------------------------------------
  @Get('runs/:id/certificate.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  async certificateCsv(@Council() c: string, @Param('id') id: string) {
    const run = await this.runs.getOne(c, id);
    return certificateCsv(run as any, run.items as any);
  }

  @Get('runs/:id/certificate.html')
  @Header('Content-Type', 'text/html; charset=utf-8')
  async certificateHtml(@Council() c: string, @Param('id') id: string) {
    const run = await this.runs.getOne(c, id);
    const name = (await this.tenant.query<{ name: string }>(c, `SELECT name FROM platform.council LIMIT 1`))[0]?.name;
    return certificateHtml(run as any, run.items as any, name || 'Council');
  }

  // ---- The privacy interaction --------------------------------------------
  @Get('erasure-conflicts') waiting(@Council() c: string) { return this.erasure.waiting(c); }

  @Get('erasure-conflicts/:customerId')
  conflicts(@Council() c: string, @Param('customerId') id: string) { return this.erasure.conflicts(c, id); }
}
