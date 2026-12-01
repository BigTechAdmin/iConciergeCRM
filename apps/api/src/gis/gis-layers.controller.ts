import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { Perms } from '../common/perms.decorator';
import { RequirePermission } from '../auth/auth.decorators';
import { GisLayersService } from './gis-layers.service';

/**
 * The council's ArcGIS layers (WP14.03, WP14.10, WP14.11).
 *
 * No @PermModule: a property layer and an asset layer belong to different
 * modules, so the service checks the module of each layer and each kind of
 * record. Setting a layer up is property.edit, as the GIS address settings are.
 * Every route still needs a signed-in staff user.
 */
@Controller('api/gis/layers')
export class GisLayersController {
  constructor(private readonly svc: GisLayersService) {}

  @Get() list(@Council() c: string) { return this.svc.list(c); }
  @Post() @RequirePermission('property.edit')
  save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.save(c, u || null, b || {}); }
  /* A read sent as a POST because an area is too long for a query string. */
  @Post('select') @HttpCode(200)
  select(@Council() c: string, @Perms() p: string[], @Body() b: any) { return this.svc.select(c, p, b || {}); }
  @Get(':key/features')
  features(@Council() c: string, @Perms() p: string[], @Param('key') k: string, @Query('bbox') bbox: string) { return this.svc.features(c, p, k, bbox); }
  @Post(':key/sync')
  sync(@Council() c: string, @ActingUser() u: string | null, @Perms() p: string[], @Param('key') k: string, @Body() b: any) { return this.svc.sync(c, u || null, p, k, b || {}); }
  @Get(':key/runs') runs(@Council() c: string, @Param('key') k: string) { return this.svc.runs(c, k); }
  @Delete(':key') @RequirePermission('property.edit')
  remove(@Council() c: string, @ActingUser() u: string | null, @Param('key') k: string) { return this.svc.remove(c, u || null, k); }
}
