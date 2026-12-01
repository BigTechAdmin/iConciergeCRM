import { Body, Controller, Get, Param, Post, Res } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, RequirePermission } from '../auth/auth.decorators';
import { SubBrandsService } from './sub-brands.service';

/** Sub-brands (build 44), under Community Engagement. Setting a brand up needs community.brands. */
@PermModule('community')
@Controller('api/sub-brands')
export class SubBrandsController {
  constructor(private readonly svc: SubBrandsService) {}
  @Get() list(@Council() c: string, @ActingUser() u: string | null) { return this.svc.list(c, u || null); }
  @Get('options') options(@Council() c: string, @ActingUser() u: string | null) { return this.svc.options(c, u || null); }
  @Get('staff') @RequirePermission('community.brands') staff(@Council() c: string) { return this.svc.staff(c); }
  @Post() @RequirePermission('community.brands') save(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.save(c, u || null, b || {}); }
  @Post(':id/logo') @RequirePermission('community.brands') logo(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.saveLogo(c, u || null, id, b || {}); }
  @Post(':id/admins') @RequirePermission('community.brands') admins(@Council() c: string, @ActingUser() u: string | null, @Param('id') id: string, @Body() b: any) { return this.svc.setAdmins(c, u || null, id, b?.userIds || []); }
  @Get(':id/logo') async getLogo(@Council() c: string, @Param('id') id: string, @Res() res: any) {
    const l = await this.svc.logo(c, id);
    res.setHeader('Content-Type', l.contentType); res.setHeader('Cache-Control', 'private, max-age=300');
    if (l.contentType === 'image/svg+xml') res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
    res.end(l.data);
  }
}
