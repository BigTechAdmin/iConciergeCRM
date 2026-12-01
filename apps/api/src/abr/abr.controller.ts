import { Body, Controller, ForbiddenException, Get, Param, Patch, Query, UseGuards } from '@nestjs/common';
import { Council } from '../common/council.decorator';
import { ActingUser } from '../common/acting-user.decorator';
import { PermModule, Public, RequirePermission } from '../auth/auth.decorators';
import { RateLimit } from '../common/rate-limit.guard';
import { PortalAuthGuard } from '../portal/portal.guard';
import { PortalUser } from '../portal/portal.decorators';
import { AbrService } from './abr.service';

/** Staff: look an ABN up on a customer, and set the lookup up (admin.config). */
@PermModule('customers')
@Controller('api/abr')
export class AbrController {
  constructor(private readonly svc: AbrService) {}

  @Get('abn/:abn') byAbn(@Council() c: string, @Param('abn') abn: string) { return this.svc.byAbn(c, abn); }
  @Get('search') byName(@Council() c: string, @Query('name') name: string) { return this.svc.byName(c, name); }

  @RequirePermission('admin.config')
  @Get('settings') settings(@Council() c: string) { return this.svc.settings(c); }

  @RequirePermission('admin.config')
  @Patch('settings') update(@Council() c: string, @ActingUser() u: string | null, @Body() b: any) { return this.svc.updateSettings(c, u || null, b); }
}

/* The resident app: the same lookup, for a signed-in resident filling in their
   own business details. Throttled per resident, because each call reaches the
   register in the council's name. */
const ABR_RATE = { limit: Number(process.env.PORTAL_ABR_RATE_LIMIT ?? 30), windowMs: 60_000, scope: 'user' as const };

@Public()
@UseGuards(PortalAuthGuard)
@Controller('api/portal')
export class PortalAbrController {
  constructor(private readonly svc: AbrService) {}
  private me(u: any) { if (!u?.customerId) throw new ForbiddenException('Sign in to look up an ABN.'); }

  @RateLimit(ABR_RATE) @Get('abn/:abn') byAbn(@Council() c: string, @PortalUser() u: any, @Param('abn') abn: string) { this.me(u); return this.svc.byAbn(c, abn); }
  @RateLimit(ABR_RATE) @Get('abn-search') byName(@Council() c: string, @PortalUser() u: any, @Query('name') name: string) { this.me(u); return this.svc.byName(c, name); }
}
