import { Body, Controller, Get, Param, Post, Put } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { AddressTypesService } from './address-types.service';

/* =============================================================================
 * STREET, LEVEL AND UNIT TYPES (build 31). Anyone who can see properties can
 * read the lists (property.view); only an administrator changes them
 * (admin.config). See address-types.service.ts.
 * ===========================================================================*/
@PermModule('property')
@Controller('api/address-types')
export class AddressTypesController {
  constructor(private readonly svc: AddressTypesService) {}

  @Get(':list') list(@Council() c: string, @Param('list') list: string) { return this.svc.list(c, list); }
  @RequirePermission('admin.config') @Post(':list') create(@Council() c: string, @ActingUser() u: string | null, @Param('list') list: string, @Body() b: any) { return this.svc.create(c, u || null, list, b); }
  @RequirePermission('admin.config') @Put(':list/:id') update(@Council() c: string, @ActingUser() u: string | null, @Param('list') list: string, @Param('id') id: string, @Body() b: any) { return this.svc.update(c, u || null, list, id, b); }
  @RequirePermission('admin.config') @Post(':list/:id/deactivate') deactivate(@Council() c: string, @ActingUser() u: string | null, @Param('list') list: string, @Param('id') id: string) { return this.svc.setActive(c, u || null, list, id, false); }
  @RequirePermission('admin.config') @Post(':list/:id/activate') activate(@Council() c: string, @ActingUser() u: string | null, @Param('list') list: string, @Param('id') id: string) { return this.svc.setActive(c, u || null, list, id, true); }
}
