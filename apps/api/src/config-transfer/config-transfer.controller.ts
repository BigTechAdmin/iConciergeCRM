import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { CurrentUser, RequirePermission } from '../auth/auth.decorators';
import { ConfigTransferService, SECTIONS } from './config-transfer.service';

/** Configuration promotion between environments (build 33, item 18). Every
 *  route needs admin.config: a package carries roles and their permissions. */
@Controller('api/config-transfer')
export class ConfigTransferController {
  constructor(private readonly svc: ConfigTransferService) {}
  @RequirePermission('admin.config') @Get('sections') sections() { return SECTIONS.map((s) => ({ key: s.key, label: s.label })); }
  @RequirePermission('admin.config') @Get('export') exportPackage(@Council() c: string, @CurrentUser() u: any, @Query('sections') sections?: string) {
    return this.svc.exportPackage(c, u, sections ? String(sections).split(',').filter(Boolean) : undefined);
  }
  @RequirePermission('admin.config') @Post('preview') @HttpCode(200) preview(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.svc.preview(c, u, b?.package); }
  @RequirePermission('admin.config') @Post('import') @HttpCode(200) importPackage(@Council() c: string, @CurrentUser() u: any, @Body() b: any) { return this.svc.importPackage(c, u, b?.package); }
  @RequirePermission('admin.config') @Get('history') history(@Council() c: string) { return this.svc.history(c); }
  @RequirePermission('admin.config') @Post(':id/reverse') @HttpCode(200) reverse(@Council() c: string, @CurrentUser() u: any, @Param('id') id: string) { return this.svc.reverse(c, u, id); }
}
