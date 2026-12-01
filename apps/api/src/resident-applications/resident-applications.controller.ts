import { BadRequestException, Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { CurrentUser, PermModule } from '../auth/auth.decorators';
import { ResidentApplicationsService } from './resident-applications.service';

/* =============================================================================
 * APPLICATIONS FROM THE RESIDENT APP, THE OFFICER'S QUEUES (16 November 2026).
 *
 * One controller per owning module, so each queue is behind that module's own
 * permissions (view to read, edit to approve or decline, derived from
 * @PermModule): Companion Animals, Pool & Fire Safety, Food & Health. They sit
 * under their own path rather than inside each module's controller, so no
 * `:id` route of a module can swallow them.
 * ===========================================================================*/
const who = (me: any): string | null => me?.displayName || me?.username || null;

@Controller('api/resident-applications/animals')
@PermModule('animals')
export class AnimalApplicationsController {
  constructor(private readonly svc: ResidentApplicationsService) {}
  @Get() list(@Council() c: string, @Query('status') status?: string) { return this.svc.list(c, 'animals', status); }
  @Get(':id') one(@Council() c: string, @Param('id') id: string) { return this.svc.get(c, 'animals', id); }
  @Post(':id/approve') approve(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) { return this.svc.approve(c, 'animals', u || null, who(me), id, b); }
  @Post(':id/decline') decline(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.decline(c, 'animals', u || null, id, b); }
}

/** Pools and fire safety buildings share the Pool & Fire Safety permissions. */
@Controller('api/resident-applications/poolfire')
@PermModule('poolfire')
export class PoolFireApplicationsController {
  constructor(private readonly svc: ResidentApplicationsService) {}
  private static q(queue: string) { if (queue !== 'pools' && queue !== 'fire') throw new BadRequestException('The queue is pools or fire.'); return queue; }
  @Get(':queue') list(@Council() c: string, @Param('queue') queue: string, @Query('status') status?: string) { return this.svc.list(c, PoolFireApplicationsController.q(queue), status); }
  @Get(':queue/:id') one(@Council() c: string, @Param('queue') queue: string, @Param('id') id: string) { return this.svc.get(c, PoolFireApplicationsController.q(queue), id); }
  @Post(':queue/:id/approve') approve(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('queue') queue: string, @Param('id') id: string, @Body() b: any) { return this.svc.approve(c, PoolFireApplicationsController.q(queue), u || null, who(me), id, b); }
  @Post(':queue/:id/decline') decline(@Council() c: string, @ActingUser() u: string | null, @Param('queue') queue: string, @Param('id') id: string, @Body() b: any) { return this.svc.decline(c, PoolFireApplicationsController.q(queue), u || null, id, b); }
}

@Controller('api/resident-applications/premises')
@PermModule('health')
export class PremisesApplicationsController {
  constructor(private readonly svc: ResidentApplicationsService) {}
  @Get() list(@Council() c: string, @Query('status') status?: string) { return this.svc.list(c, 'premises', status); }
  @Get(':id') one(@Council() c: string, @Param('id') id: string) { return this.svc.get(c, 'premises', id); }
  @Post(':id/approve') approve(@Council() c: string, @ActingUser() u: string | null, @CurrentUser() me: any, @Param('id') id: string, @Body() b: any) { return this.svc.approve(c, 'premises', u || null, who(me), id, b); }
  @Post(':id/decline') decline(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.decline(c, 'premises', u || null, id, b); }
}
