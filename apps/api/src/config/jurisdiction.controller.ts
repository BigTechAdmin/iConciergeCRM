import { Body, Controller, Delete, Get, HttpCode, Param, Post } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { RequirePermission } from '../auth/auth.decorators';
import { JurisdictionService } from './jurisdiction.service';

/** The state packs (ML-10 to ML-15): what the product assumes for the council's
 *  state, area by area, and the practitioner's check of each. Reading is for
 *  administrators (admin.config), and so is recording a check. */
@Controller('api/config/state-rules')
export class JurisdictionController {
  constructor(private readonly svc: JurisdictionService) {}
  @RequirePermission('admin.config') @Get() current(@Council() c: string) { return this.svc.current(c); }
  @RequirePermission('admin.config') @Get('states') states() { return this.svc.states(); }
  @RequirePermission('admin.config') @Get(':state') forState(@Council() c: string, @Param('state') s: string) { return this.svc.forState(c, s); }
  @RequirePermission('admin.config') @Post(':state/:area/check') @HttpCode(200)
  check(@Council() c: string, @ActingUser() u: string | null, @Param('state') s: string, @Param('area') a: string, @Body() b: any) { return this.svc.recordCheck(c, u || null, s, a, b || {}); }
  @RequirePermission('admin.config') @Delete(':state/:area/check')
  clear(@Council() c: string, @ActingUser() u: string | null, @Param('state') s: string, @Param('area') a: string) { return this.svc.clearCheck(c, u || null, s, a); }
}
