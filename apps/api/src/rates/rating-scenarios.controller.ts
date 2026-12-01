import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { RatingScenariosService } from './rating-scenarios.service';

/** Rating scenarios (M06 WP01.05, WP01.06). Modelling is rates.view and
 *  rates.edit; applying a scenario to billing is rates configuration. */
@PermModule('rates')
@Controller('api/rates/scenarios')
export class RatingScenariosController {
  constructor(private readonly svc: RatingScenariosService) {}

  @Get() list(@Council() c: string) { return this.svc.list(c); }
  @Post() create(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.create(c, u || null, b || {}); }
  @Get('compare') compare(@Council() c: string, @Query('ids') ids?: string) { return this.svc.compare(c, String(ids || '').split(',').filter(Boolean)); }
  @Get(':id') get(@Council() c: string, @Param('id') id: string) { return this.svc.get(c, id); }
  @Patch(':id') update(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.update(c, u || null, id, b || {}); }
  @Get(':id/results') results(@Council() c: string, @Param('id') id: string) { return this.svc.results(c, id); }
  @Get(':id/sensitivity') sensitivity(@Council() c: string, @Param('id') id: string, @Query('variable') v: string, @Query('steps') steps?: string) {
    return this.svc.sensitivity(c, id, v, steps ? steps.split(',').map(Number) : undefined);
  }
  @Get(':id/projection') projection(@Council() c: string, @Param('id') id: string) { return this.svc.projection(c, id); }
  @Post(':id/apply') @HttpCode(200) @RequirePermission('rates.config')
  apply(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.apply(c, u || null, id); }
  @Post(':id/archive') @HttpCode(200) archive(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string) { return this.svc.archive(c, u || null, id); }
}
