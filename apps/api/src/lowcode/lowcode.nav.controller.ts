import { Body, Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CurrentUser, PermModule } from '../auth/auth.decorators';
import { LowcodeNavService } from './lowcode.nav.service';

/** Navigation DESIGNER (admin, `lowcode` permission). */
@PermModule('lowcode')
@Controller('api/meta/nav')
export class LowcodeNavController {
  constructor(private readonly svc: LowcodeNavService) {}
  @Get() list(@Council() c: string) { return this.svc.list(c); }
  /* The parts of the resident app an entry can be pointed at, so the designer's
     picker is drawn from the catalogue the server validates against rather than
     from a second copy of it typed into the screen. Declared ABOVE the ':id'
     routes it shares a prefix with — Nest matches in declaration order, and a
     literal segment registered after a parameter one is never reached. */
  @Get('resident-modules') residentModules() { return this.svc.residentModules(); }
  @Post() save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.save(c, u || null, b); }
  @Delete(':id') remove(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.remove(c, u || null, id); }
}

/**
 * Navigation RUNTIME (any authenticated staff) — the active menu items THIS
 * viewer could open.
 *
 * No @PermModule, deliberately: every signed-in officer has a menu, and a
 * permission on the shell's own request would leave a role with no navigation at
 * all rather than with a shorter one. What the route does not do any more is name
 * a list the viewer would be refused — the signed-in user's permission set goes
 * into the service, which resolves each item's data source and drops the ones the
 * query runtime would turn away. See the long note on LowcodeNavService.runtime:
 * the filter is the same test the run applies, and it costs no extra query.
 */
@Controller('api/meta/runtime/nav')
export class LowcodeNavRuntimeController {
  constructor(private readonly svc: LowcodeNavService) {}
  @Get() nav(@Council() c: string, @CurrentUser() u: any) { return this.svc.runtime(c, u?.permissions || []); }
}
