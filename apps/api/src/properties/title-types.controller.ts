import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { TitleTypesService } from './title-types.service';

/** Build 35. Reading title types is property.view; defining them is a council
 *  configuration decision (admin.config), as the other property settings are. */
@PermModule('property')
@Controller('api/property-title-types')
export class TitleTypesController {
  constructor(private readonly svc: TitleTypesService) {}
  @Get() list(@Council() c: string, @Query('active') active?: string) { return this.svc.list(c, active === '1'); }
  @Post('preview') @HttpCode(200) preview(@Body() b: any) { return this.svc.preview(b || {}); }
  @Get(':code') get(@Council() c: string, @Param('code') code: string) { return this.svc.get(c, code); }
  @RequirePermission('admin.config') @Post() @HttpCode(200) save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.save(c, u || null, b || {}); }
}
